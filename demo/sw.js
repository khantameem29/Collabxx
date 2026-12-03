// Service worker that runs the real Collabxx backend (server/*.js) inside the
// browser. It answers /api requests, serves uploads and relays real-time events
// between open tabs, so the hosted demo needs no server at all.
const fs = require('fs');
const express = require('express');
const { createDb } = require('../server/db');
const { loadSecret } = require('./shims/security');
const createApi = require('../server/api');
const attachRealtime = require('../server/realtime');
const seed = require('../server/seed');

const BASE = new URL(self.registration.scope).pathname.replace(/\/$/, ''); // e.g. "/collabxx"
const COLLECTIONS = ['users', 'universities', 'waitlist', 'projects', 'tasks', 'messages', 'files', 'hackathons', 'teams', 'submissions', 'scores'];
let app = null;

// ---------- Socket.io-compatible server over postMessage ----------
function createIoServer() {
  const sockets = new Map();
  const rooms = new Map();
  const middleware = [];
  const handlers = {};
  const deliver = (s, event, args) => s && self.clients.get(s.clientId).then((c) => c && c.postMessage({ __io: 1, sid: s.id, event, args }));
  const roomMembers = (room) => [...(rooms.get(room) || [])].map((id) => sockets.get(id)).filter(Boolean);

  const io = {
    use: (fn) => middleware.push(fn),
    on: (ev, fn) => (handlers[ev] = fn),
    emit: (ev, ...args) => sockets.forEach((s) => deliver(s, ev, args)),
    to: (room) => ({ emit: (ev, ...args) => roomMembers(room).forEach((s) => deliver(s, ev, args)) }),
    known: (sid) => sockets.has(sid),
    connect(clientId, sid, auth) {
      const listeners = {};
      const s = {
        id: sid,
        clientId,
        handshake: { auth: auth || {} },
        data: {},
        rooms: new Set(),
        on: (ev, fn) => (listeners[ev] = fn),
        emit: (ev, ...args) => deliver(s, ev, args),
        join: (r) => { s.rooms.add(r); if (!rooms.has(r)) rooms.set(r, new Set()); rooms.get(r).add(sid); },
        leave: (r) => { s.rooms.delete(r); rooms.get(r)?.delete(sid); },
        to: (room) => ({ emit: (ev, ...args) => roomMembers(room).filter((x) => x.id !== sid).forEach((x) => deliver(x, ev, args)) }),
        broadcast: { emit: (ev, ...args) => sockets.forEach((x) => x.id !== sid && deliver(x, ev, args)) },
        _listeners: listeners,
      };
      let i = 0;
      const next = (err) => {
        if (err) return deliver(s, 'connect_error', [{ message: err.message }]);
        const mw = middleware[i++];
        if (mw) return mw(s, next);
        sockets.set(sid, s);
        deliver(s, 'connect', []);
        handlers.connection && handlers.connection(s);
      };
      next();
    },
    event(sid, ev, args) {
      const s = sockets.get(sid);
      const fn = s && s._listeners[ev];
      if (fn) fn(...(args || []));
    },
    disconnect(sid) {
      const s = sockets.get(sid);
      if (!s) return;
      sockets.delete(sid);
      s.rooms.forEach((r) => rooms.get(r)?.delete(sid));
      s._listeners.disconnect && s._listeners.disconnect('client namespace disconnect');
    },
  };
  return io;
}

// ---------- start-up: load data from IndexedDB, seed on first visit ----------
async function boot() {
  await fs.__load('collabxx-demo');
  const db = createDb('/data/db.json', COLLECTIONS);
  if (db.users.count() === 0) {
    seed(db, '/data/uploads', BASE);
    db.flush();
  }
  const io = createIoServer();
  const api = createApi({ db, secret: loadSecret('/data'), uploadsDir: '/data/uploads', io, basePath: BASE });
  attachRealtime(io, { db, ...api });
  app = { api, io, db };
}
let ready = boot();

async function reset() {
  await ready;
  app.db.flush();
  await fs.__wipe();
  ready = boot();
  await ready;
  await fs.__persist();
}

// ---------- request handling ----------
async function handleApi(request, url) {
  await ready;
  const req = {
    method: request.method,
    path: url.pathname.slice(BASE.length + 4) || '/',
    originalUrl: url.pathname.slice(BASE.length) + url.search,
    query: Object.fromEntries(url.searchParams),
    headers: Object.fromEntries([...request.headers].map(([k, v]) => [k.toLowerCase(), v])),
    params: {},
    body: {},
  };
  const type = req.headers['content-type'] || '';
  try {
    if (type.includes('application/json')) {
      const text = await request.text();
      req.body = text ? JSON.parse(text) : {};
    } else if (type.includes('multipart/form-data')) {
      const form = await request.formData();
      req._files = [];
      for (const [k, v] of form.entries()) {
        if (typeof v === 'string') req.body[k] = v;
        else req._files.push({ fieldname: k, originalname: v.name, mimetype: v.type || 'application/octet-stream', size: v.size, buffer: new Uint8Array(await v.arrayBuffer()) });
      }
    }
  } catch {
    return new Response(JSON.stringify({ message: 'Invalid request body' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
  }
  const res = express.createResponse(BASE);
  const response = await app.api.router.handle(req, res);
  fs.__persist();
  return response;
}

async function serveUpload(pathname) {
  await ready;
  const name = decodeURIComponent(pathname.slice(BASE.length + '/uploads/'.length));
  const data = fs.__get(`/data/uploads/${name}`);
  if (data == null) return new Response('Not found', { status: 404 });
  const f = app.db.files.findOne((x) => x.filename === name);
  return new Response(data, { headers: { 'Content-Type': (f && f.mimeType) || 'application/octet-stream' } });
}

async function serveShell(request) {
  const url = `${BASE}/index.html`;
  const cache = await caches.open('collabxx-shell');
  try {
    const res = await fetch(url, { cache: 'no-cache' });
    if (res.ok) cache.put(url, res.clone());
    return res;
  } catch {
    return (await cache.match(url)) || fetch(request);
  }
}

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(BASE + '/')) return;
  const p = url.pathname;
  if (p.startsWith(BASE + '/api/')) return e.respondWith(handleApi(e.request, url));
  if (p.startsWith(BASE + '/uploads/')) return e.respondWith(serveUpload(p));
  const isFile = /\.[a-z0-9]+$/i.test(p);
  if (e.request.mode === 'navigate' && !isFile) return e.respondWith(serveShell(e.request));
});

self.addEventListener('message', (e) => {
  const m = e.data || {};
  const clientId = e.source && e.source.id;
  e.waitUntil(
    (async () => {
      if (m.type === 'claim') return self.clients.claim();
      if (m.type === 'reset') {
        await reset();
        return e.source && e.source.postMessage({ type: 'reset:done' });
      }
      if (!m.__io) return;
      await ready;
      const io = app.io;
      if (m.type === 'connect') return io.connect(clientId, m.sid, m.auth);
      if (!io.known(m.sid)) return e.source && e.source.postMessage({ __io: 1, sid: m.sid, event: '__reconnect' });
      if (m.type === 'emit') io.event(m.sid, m.event, m.args);
      else if (m.type === 'disconnect') io.disconnect(m.sid);
      await fs.__persist();
    })()
  );
});
