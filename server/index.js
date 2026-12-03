// Collabxx server entry point: serves the React front end, the REST API under /api,
// uploaded files under /uploads and Socket.io for real-time features, all on one port.
const path = require('path');
const fs = require('fs');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { createDb } = require('./db');
const { loadSecret } = require('./security');
const createApi = require('./api');
const attachRealtime = require('./realtime');
const seed = require('./seed');
const { openBrowser, listenWithFallback } = require('./launch');

const ROOT = path.resolve(__dirname, '..'); // same for server/ and the bundled dist/
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT) || 3000;

const COLLECTIONS = ['users', 'universities', 'waitlist', 'projects', 'tasks', 'messages', 'files', 'hackathons', 'teams', 'submissions', 'scores'];

const db = createDb(path.join(DATA_DIR, 'db.json'), COLLECTIONS);
if (process.argv.includes('--reset') || db.users.count() === 0) {
  seed(db, UPLOADS_DIR);
  db.flush();
  console.log('  Demo data loaded.');
}

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: true, credentials: true } });

const google = { clientId: process.env.GOOGLE_CLIENT_ID, clientSecret: process.env.GOOGLE_CLIENT_SECRET, publicUrl: process.env.PUBLIC_URL };
const api = createApi({ db, secret: loadSecret(DATA_DIR), uploadsDir: UPLOADS_DIR, io, google });
attachRealtime(io, { db, ...api });

app.disable('x-powered-by');
app.use((req, res, next) => {
  // allow the front end to be hosted elsewhere (e.g. Vercel) and still call this API
  res.setHeader('Access-Control-Allow-Origin', req.headers.origin || '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use(express.json({ limit: '2mb' }));
app.use('/api', api.router);
app.use('/uploads', express.static(UPLOADS_DIR, { maxAge: '7d' }));
app.use(express.static(PUBLIC_DIR, { index: false, maxAge: '1h' }));
// single-page app: every other route returns index.html and React Router takes over
app.get(/^(?!\/(api|uploads|socket\.io)\/).*/, (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'index.html')));

if (!fs.existsSync(path.join(PUBLIC_DIR, 'index.html'))) {
  console.error(`Front end not found in ${PUBLIC_DIR}`);
  process.exit(1);
}

listenWithFallback(server, PORT, (port) => {
  const url = `http://localhost:${port}`;
  console.log(`
  ┌──────────────────────────────────────────────┐
  │  Collabxx is running:  ${url.padEnd(22)}│
  ├──────────────────────────────────────────────┤
  │  Demo logins                                 │
  │   student  tameem@collabxx.dev  / demo123    │
  │   admin    admin@collabxx.dev   / admin123   │
  │   judge    judge@collabxx.dev   / judge123   │
  │                                              │
  │  Press Ctrl+C to stop.                       │
  └──────────────────────────────────────────────┘`);
  if (!process.env.NO_OPEN && !process.argv.includes('--no-open')) openBrowser(url);
});
