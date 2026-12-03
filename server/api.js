// Collabxx REST API. Rebuilt to match exactly what the original front end calls.
const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { hashPassword, verifyPassword, signToken, verifyToken } = require('./security');

module.exports = function createApi({ db, secret, uploadsDir, io, basePath = '', google = {}, demoGoogleEmail = 'tameem@collabxx.dev' }) {
  const r = express.Router();
  const TOKEN_TTL = 60 * 60 * 24 * 30; // 30 days

  // ---------- helpers ----------
  const S = (v) => (v == null ? v : String(v));
  const fail = (res, status, message, extra = {}) => res.status(status).json({ message, ...extra });
  const wrap = (fn) => (req, res, next) => {
    try {
      const out = fn(req, res, next);
      if (out && typeof out.catch === 'function') out.catch(next);
    } catch (e) {
      next(e);
    }
  };
  const rx = (s) => new RegExp(String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  const page = (q) => {
    const p = Math.max(1, parseInt(q.page, 10) || 1);
    const l = Math.min(100, Math.max(1, parseInt(q.limit, 10) || 20));
    return { p, l, skip: (p - 1) * l };
  };
  const newest = (a, b) => (a.createdAt < b.createdAt ? 1 : -1);

  const uniLite = (id) => {
    const u = db.universities.byId(id);
    return u ? { _id: u._id, name: u.name, domain: u.domain, logo: u.logo || null, location: u.location || '' } : null;
  };
  const pubUser = (u) => {
    if (!u) return null;
    const { password, ...rest } = u;
    return { ...rest, university: rest.university ? uniLite(rest.university) : null };
  };
  const userRef = (id) => pubUser(db.users.byId(id));

  const popProject = (p) =>
    p && {
      ...p,
      owner: userRef(p.owner),
      members: p.members.map((m) => ({ ...m, user: userRef(m.user) })).filter((m) => m.user),
      pendingRequests: p.pendingRequests.map(userRef).filter(Boolean),
    };
  const popTask = (t) => t && { ...t, assignedTo: userRef(t.assignedTo), createdBy: userRef(t.createdBy) };
  const popMessage = (m) => m && { ...m, sender: userRef(m.sender) };
  const popFile = (f) => f && { ...f, uploadedBy: userRef(f.uploadedBy) };
  const popTeam = (t) =>
    t && {
      ...t,
      leader: userRef(t.leader),
      members: t.members.map((m) => ({ ...m, user: userRef(m.user) })).filter((m) => m.user),
      invites: (t.invites || []).map(userRef).filter(Boolean),
    };
  const teamLite = (id) => {
    const t = db.teams.byId(id);
    return t ? { _id: t._id, name: t.name, members: t.members } : null;
  };
  const popHackathon = (h) =>
    h && {
      ...h,
      judges: h.judges.map(userRef).filter(Boolean),
      participatingUniversities: (h.participatingUniversities || []).map(uniLite).filter(Boolean),
      winners: (h.winners || []).map((w) => ({ ...w, team: teamLite(w.team) })),
      createdBy: userRef(h.createdBy),
      teamCount: db.teams.count((t) => t.hackathon === h._id),
    };
  const popSubmission = (s) => s && { ...s, team: popTeam(db.teams.byId(s.team)) };

  const isMember = (p, uid) => p.members.some((m) => m.user === S(uid));
  const isOwner = (p, uid) => p.owner === S(uid);

  // ---------- merit ----------
  const computeMerit = (uid) => {
    const projectCompletions = db.projects.count((p) => p.status === 'completed' && isMember(p, uid));
    const tasksCompleted = db.tasks.count((t) => t.status === 'done' && t.assignedTo === uid);
    const myTeams = db.teams.find((t) => t.members.some((m) => m.user === uid));
    const hackathonParticipations = myTeams.length;
    const teamIds = new Set(myTeams.map((t) => t._id));
    const hackathonWins = db.hackathons
      .all()
      .reduce((n, h) => n + (h.winners || []).filter((w) => teamIds.has(S(w.team))).length, 0);
    const meritBreakdown = { projectCompletions, tasksCompleted, hackathonParticipations, hackathonWins };
    const meritScore = projectCompletions * 50 + tasksCompleted * 5 + hackathonParticipations * 25 + hackathonWins * 100;
    return { meritScore, meritBreakdown };
  };
  const recalcUser = (uid) => {
    const u = db.users.byId(uid);
    if (u) db.users.update(u, computeMerit(u._id));
    return u;
  };
  const recalcAll = () => db.users.all().forEach((u) => recalcUser(u._id));
  recalcAll();

  // ---------- auth middleware ----------
  const currentUser = (req) => {
    const h = req.headers.authorization || '';
    const tok = h.startsWith('Bearer ') ? h.slice(7) : null;
    const body = verifyToken(tok, secret);
    if (!body) return null;
    const u = db.users.byId(body.id);
    return u && u.isActive !== false ? u : null;
  };
  const auth = (req, res, next) => {
    const u = currentUser(req);
    if (!u) return fail(res, 401, 'Not authorized');
    req.user = u;
    next();
  };
  const optionalAuth = (req, _res, next) => {
    req.user = currentUser(req);
    next();
  };
  const role = (...roles) => (req, res, next) =>
    roles.includes(req.user.role) ? next() : fail(res, 403, 'Access denied');
  const admin = [auth, role('admin')];
  const tokenFor = (u) => signToken({ id: u._id }, secret, TOKEN_TTL);

  // ---------- uploads ----------
  fs.mkdirSync(uploadsDir, { recursive: true });
  const upload = multer({
    storage: multer.diskStorage({
      destination: uploadsDir,
      filename: (_req, file, cb) =>
        cb(null, `${Date.now()}-${crypto.randomBytes(4).toString('hex')}${path.extname(file.originalname).slice(0, 12)}`),
    }),
    limits: { fileSize: 25 * 1024 * 1024 },
  });
  const fileUrl = (f) => `${basePath}/uploads/${f.filename}`;

  // =====================================================================
  // AUTH
  // =====================================================================
  r.post('/auth/register', wrap((req, res) => {
    const { name, email, password, universityId } = req.body || {};
    if (!name || !email || !password) return fail(res, 400, 'Name, email and password are required');
    if (String(password).length < 6) return fail(res, 400, 'Password must be at least 6 characters');
    const em = String(email).trim().toLowerCase();
    if (db.users.findOne((u) => u.email === em)) return fail(res, 400, 'Email already registered');

    let uni = null;
    if (universityId) {
      uni = db.universities.byId(universityId);
      if (!uni || uni.isActive === false) return fail(res, 400, 'University not found');
    }
    const full = uni && uni.currentStudentCount >= uni.maxStudents;
    const user = db.users.insert({
      name: String(name).trim(),
      email: em,
      password: hashPassword(password),
      role: 'student',
      avatar: null,
      bio: '',
      skills: [],
      university: full ? null : uni ? uni._id : null,
      waitlistStatus: full ? 'pending' : 'approved',
      isActive: true,
      meritScore: 0,
      meritBreakdown: { projectCompletions: 0, tasksCompleted: 0, hackathonParticipations: 0, hackathonWins: 0 },
    });
    if (full) {
      db.waitlist.insert({ user: user._id, university: uni._id, status: 'pending', meritScoreAtEntry: 0, adminNote: '' });
      return res.status(201).json({
        waitlisted: true,
        message: `${uni.name} is at full capacity. You have been added to the waitlist.`,
      });
    }
    if (uni) db.universities.update(uni, { currentStudentCount: uni.currentStudentCount + 1 });
    res.status(201).json({ token: tokenFor(user), user: pubUser(user) });
  }));

  r.post('/auth/login', wrap((req, res) => {
    const { email, password } = req.body || {};
    const u = db.users.findOne((x) => x.email === String(email || '').trim().toLowerCase());
    if (!u || !verifyPassword(password, u.password)) return fail(res, 401, 'Invalid credentials');
    if (u.waitlistStatus === 'pending')
      return fail(res, 403, 'Your account is pending waitlist approval.', { waitlisted: true });
    if (u.waitlistStatus === 'rejected') return fail(res, 403, 'Your application was not approved.');
    if (u.isActive === false) return fail(res, 403, 'Your account has been deactivated');
    db.users.update(u, { lastLogin: new Date().toISOString() });
    res.json({ token: tokenFor(u), user: pubUser(u) });
  }));

  // ---- Google sign-in ----
  // With GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET set, this is the standard OAuth 2.0
  // authorization-code flow: redirect to Google, exchange the code server-side, then
  // find or create the user by email. Without credentials (offline, or the hosted
  // in-browser demo) there is no Google to talk to, so "Continue with Google" opens a
  // small demo sign-in page instead: enter any email to sign in or create an account.
  const googleOn = !!(google.clientId && google.clientSecret);
  const googleRedirect = (req) => `${google.publicUrl || `${req.protocol}://${req.get('host')}`}${basePath}/api/auth/google/callback`;
  const toCallback = (res, q) => res.redirect(`/auth/callback?${new URLSearchParams(q)}`);
  const blankMerit = () => ({ projectCompletions: 0, tasksCompleted: 0, hackathonParticipations: 0, hackathonWins: 0 });
  const findOrCreate = ({ email, name, googleId = null, avatar = null }) => {
    let u = db.users.findOne((x) => x.email === email);
    if (!u) {
      u = db.users.insert({
        name: name || email.split('@')[0], email, password: null, googleId, role: 'student', avatar, bio: '', skills: [],
        university: null, waitlistStatus: 'approved', isActive: true, meritScore: 0, meritBreakdown: blankMerit(),
      });
    }
    if (u.isActive === false) return null;
    db.users.update(u, { ...(googleId ? { googleId } : {}), lastLogin: new Date().toISOString() });
    return u;
  };

  r.get('/auth/google', (req, res) => {
    if (!googleOn) return res.redirect('/api/auth/google/demo');
    const q = new URLSearchParams({ client_id: google.clientId, redirect_uri: googleRedirect(req), response_type: 'code', scope: 'openid email profile', prompt: 'select_account' });
    res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${q}`);
  });

  const esc = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const demoPage = (error = '', email = '', name = '') => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in · Collabxx</title><style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:20px;background:#0b1120;color:#cbd5e1;font:15px/1.5 system-ui,-apple-system,Segoe UI,sans-serif}
.card{width:100%;max-width:400px;background:#111827;border:1px solid #1f2937;border-radius:16px;padding:28px}
h1{margin:0 0 6px;color:#fff;font-size:20px}p{margin:0 0 18px;color:#94a3b8;font-size:14px}
label{display:block;margin:14px 0 6px;font-size:13px;color:#cbd5e1}input{width:100%;padding:11px 12px;border-radius:10px;border:1px solid #334155;background:#0b1120;color:#fff;font-size:15px}
input:focus{outline:2px solid #3b82f6;border-color:transparent}button{width:100%;margin-top:20px;padding:12px;border:0;border-radius:10px;background:#3b82f6;color:#fff;font-weight:600;font-size:15px;cursor:pointer}
.err{margin:12px 0 0;padding:10px 12px;border-radius:10px;background:#3b1219;color:#fca5a5;font-size:13px}.alt{display:block;margin-top:16px;text-align:center;color:#93c5fd;font-size:13px;text-decoration:none}
</style></head><body><form class="card" method="get" action="${basePath}/api/auth/google/demo/continue">
<h1>Sign in with your email</h1><p>Demo mode: Google sign-in needs Google OAuth keys, so here you can use any email address. A new email creates your account automatically.</p>
${error ? `<div class="err">${esc(error)}</div>` : ''}
<label for="email">Email</label><input id="email" name="email" type="email" required autocomplete="email" placeholder="you@gmail.com" value="${esc(email)}" autofocus>
<label for="name">Your name <span style="color:#64748b">(for new accounts)</span></label><input id="name" name="name" autocomplete="name" placeholder="e.g. Tameem Khan" value="${esc(name)}">
<button type="submit">Continue</button><a class="alt" href="${basePath}/api/auth/google/demo/continue?email=${encodeURIComponent(demoGoogleEmail)}">Use the demo account (${esc(demoGoogleEmail)})</a>
<a class="alt" href="${basePath}/login" style="margin-top:8px;color:#64748b">Back to sign in</a></form></body></html>`;

  r.get('/auth/google/demo', (_req, res) => (googleOn ? res.redirect('/api/auth/google') : res.send(demoPage())));
  r.get('/auth/google/demo/continue', (req, res) => {
    if (googleOn) return res.redirect('/api/auth/google');
    const email = String(req.query.email || '').trim().toLowerCase();
    const name = String(req.query.name || '').trim().slice(0, 80);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).send(demoPage('Please enter a valid email address.', email, name));
    const u = findOrCreate({ email, name });
    if (!u) return res.status(403).send(demoPage('This account has been deactivated.', email, name));
    toCallback(res, { token: tokenFor(u) });
  });

  r.get('/auth/google/callback', wrap(async (req, res) => {
    if (!googleOn || !req.query.code) return toCallback(res, { error: req.query.error || 'google_failed' });
    const tok = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code: req.query.code, client_id: google.clientId, client_secret: google.clientSecret, redirect_uri: googleRedirect(req), grant_type: 'authorization_code' }),
    }).then((x) => x.json());
    if (!tok.access_token) return toCallback(res, { error: 'google_failed' });
    const info = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: `Bearer ${tok.access_token}` } }).then((x) => x.json());
    if (!info.email || info.email_verified === false) return toCallback(res, { error: 'google_failed' });
    const u = findOrCreate({ email: String(info.email).toLowerCase(), name: info.name, googleId: info.sub, avatar: info.picture || null });
    if (!u) return toCallback(res, { error: 'account_deactivated' });
    toCallback(res, { token: tokenFor(u) });
  }));

  r.get('/auth/me', auth, (req, res) => res.json(pubUser(req.user)));

  r.put('/auth/profile', auth, wrap((req, res) => {
    const { name, bio, skills } = req.body || {};
    const patch = {};
    if (typeof name === 'string' && name.trim()) patch.name = name.trim();
    if (typeof bio === 'string') patch.bio = bio.slice(0, 500);
    if (Array.isArray(skills)) patch.skills = skills.map(String).slice(0, 20);
    res.json(pubUser(db.users.update(req.user, patch)));
  }));

  r.put('/auth/password', auth, wrap((req, res) => {
    const { currentPassword, newPassword } = req.body || {};
    // accounts made with "Continue with Google" have no password yet: they can set one without a current password
    if (req.user.password && !verifyPassword(currentPassword, req.user.password)) return fail(res, 400, 'Current password is incorrect');
    if (!newPassword || String(newPassword).length < 6) return fail(res, 400, 'Password must be at least 6 characters');
    db.users.update(req.user, { password: hashPassword(newPassword) });
    res.json({ message: 'Password updated' });
  }));

  r.post('/auth/avatar', auth, upload.any(), wrap((req, res) => {
    const f = (req.files || [])[0];
    if (!f) return fail(res, 400, 'No file uploaded');
    if (!/^image\//.test(f.mimetype)) return fail(res, 400, 'Please upload an image');
    const u = db.users.update(req.user, { avatar: fileUrl(f) });
    res.json({ avatar: u.avatar, user: pubUser(u) });
  }));

  // =====================================================================
  // PROJECTS
  // =====================================================================
  r.get('/projects', auth, (req, res) => {
    const { search } = req.query;
    let list = db.projects.find((p) => p.isPublic || isMember(p, req.user._id));
    if (search) {
      const re = rx(search);
      list = list.filter((p) => re.test(p.title) || re.test(p.description) || p.tags.some((t) => re.test(t)));
    }
    res.json(list.sort(newest).map(popProject));
  });

  r.get('/projects/my', auth, (req, res) => {
    res.json(db.projects.find((p) => isMember(p, req.user._id) || isOwner(p, req.user._id)).sort(newest).map(popProject));
  });

  r.get('/projects/:id', auth, (req, res) => {
    const p = db.projects.byId(req.params.id);
    if (!p) return fail(res, 404, 'Project not found');
    if (!p.isPublic && !isMember(p, req.user._id) && req.user.role !== 'admin')
      return fail(res, 403, 'This project is private');
    res.json(popProject(p));
  });

  r.post('/projects', auth, wrap((req, res) => {
    const { title, description, tags, coverColor, isPublic } = req.body || {};
    if (!title || !String(title).trim()) return fail(res, 400, 'Title is required');
    if (!description || !String(description).trim()) return fail(res, 400, 'Description is required');
    const p = db.projects.insert({
      title: String(title).trim(),
      description: String(description).trim(),
      tags: Array.isArray(tags) ? tags.map((t) => String(t).toLowerCase()).slice(0, 8) : [],
      coverColor: coverColor || '#3B82F6',
      isPublic: isPublic !== false,
      status: 'active',
      owner: req.user._id,
      members: [{ user: req.user._id, role: 'owner', joinedAt: new Date().toISOString() }],
      pendingRequests: [],
    });
    res.status(201).json(popProject(p));
  }));

  const ownedProject = (req, res) => {
    const p = db.projects.byId(req.params.id);
    if (!p) return fail(res, 404, 'Project not found'), null;
    if (!isOwner(p, req.user._id) && req.user.role !== 'admin') return fail(res, 403, 'Only the project owner can do this'), null;
    return p;
  };

  r.put('/projects/:id', auth, wrap((req, res) => {
    const p = ownedProject(req, res);
    if (!p) return;
    const b = req.body || {};
    const patch = {};
    for (const k of ['title', 'description', 'coverColor']) if (typeof b[k] === 'string') patch[k] = b[k];
    if (typeof b.isPublic === 'boolean') patch.isPublic = b.isPublic;
    if (['active', 'completed', 'archived'].includes(b.status)) patch.status = b.status;
    if (Array.isArray(b.tags)) patch.tags = b.tags.map(String).slice(0, 8);
    db.projects.update(p, patch);
    if (patch.status) p.members.forEach((m) => recalcUser(m.user));
    res.json(popProject(p));
  }));

  const deleteProjectCascade = (id) => {
    const members = (db.projects.byId(id)?.members || []).map((m) => m.user);
    db.projects.remove((p) => p._id === id);
    db.tasks.remove((t) => t.project === id);
    db.messages.remove((m) => m.project === id);
    for (const f of db.files.find((f) => f.project === id)) fs.rm(path.join(uploadsDir, f.filename), { force: true }, () => {});
    db.files.remove((f) => f.project === id);
    members.forEach(recalcUser);
  };

  r.delete('/projects/:id', auth, wrap((req, res) => {
    const p = ownedProject(req, res);
    if (!p) return;
    deleteProjectCascade(p._id);
    res.json({ message: 'Project deleted' });
  }));

  r.post('/projects/:id/join', auth, wrap((req, res) => {
    const p = db.projects.byId(req.params.id);
    if (!p) return fail(res, 404, 'Project not found');
    const uid = req.user._id;
    if (isMember(p, uid)) return fail(res, 400, 'You are already a member');
    if (p.pendingRequests.includes(uid)) return fail(res, 400, 'Join request already sent');
    db.projects.update(p, { pendingRequests: [...p.pendingRequests, uid] });
    res.json({ message: 'Join request sent' });
  }));

  r.put('/projects/:id/accept/:userId', auth, wrap((req, res) => {
    const p = ownedProject(req, res);
    if (!p) return;
    const uid = req.params.userId;
    if (!p.pendingRequests.includes(uid)) return fail(res, 400, 'No pending request from this user');
    const members = isMember(p, uid) ? p.members : [...p.members, { user: uid, role: 'member', joinedAt: new Date().toISOString() }];
    db.projects.update(p, { members, pendingRequests: p.pendingRequests.filter((x) => x !== uid) });
    res.json(popProject(p));
  }));

  r.put('/projects/:id/reject/:userId', auth, wrap((req, res) => {
    const p = ownedProject(req, res);
    if (!p) return;
    db.projects.update(p, { pendingRequests: p.pendingRequests.filter((x) => x !== req.params.userId) });
    res.json(popProject(p));
  }));

  r.delete('/projects/:id/leave', auth, wrap((req, res) => {
    const p = db.projects.byId(req.params.id);
    if (!p) return fail(res, 404, 'Project not found');
    if (isOwner(p, req.user._id)) return fail(res, 400, 'The owner cannot leave the project. Delete it instead.');
    if (!isMember(p, req.user._id)) return fail(res, 400, 'You are not a member');
    db.projects.update(p, { members: p.members.filter((m) => m.user !== req.user._id) });
    recalcUser(req.user._id);
    res.json({ message: 'Left project' });
  }));

  r.delete('/projects/:id/members/:userId', auth, wrap((req, res) => {
    const p = ownedProject(req, res);
    if (!p) return;
    if (req.params.userId === p.owner) return fail(res, 400, 'Cannot remove the owner');
    db.projects.update(p, { members: p.members.filter((m) => m.user !== req.params.userId) });
    recalcUser(req.params.userId);
    res.json({ message: 'Member removed' });
  }));

  // member-only guard for project sub-resources
  const projectForMember = (req, res, id) => {
    const p = db.projects.byId(id);
    if (!p) return fail(res, 404, 'Project not found'), null;
    if (!isMember(p, req.user._id) && req.user.role !== 'admin') return fail(res, 403, 'Members only'), null;
    return p;
  };

  // =====================================================================
  // TASKS
  // =====================================================================
  const STATUSES = ['todo', 'doing', 'done'];
  const PRIORITIES = ['low', 'medium', 'high'];

  r.get('/tasks/project/:projectId', auth, (req, res) => {
    const p = projectForMember(req, res, req.params.projectId);
    if (!p) return;
    res.json(db.tasks.find((t) => t.project === p._id).sort((a, b) => a.order - b.order).map(popTask));
  });

  r.put('/tasks/reorder/bulk', auth, wrap((req, res) => {
    const items = Array.isArray(req.body?.tasks) ? req.body.tasks : [];
    const touched = new Set();
    for (const it of items) {
      const t = db.tasks.byId(it.id || it._id);
      if (!t) continue;
      const p = db.projects.byId(t.project);
      if (!p || !isMember(p, req.user._id)) continue;
      const patch = { order: Number(it.order) || 0 };
      if (STATUSES.includes(it.status)) patch.status = it.status;
      db.tasks.update(t, patch);
      if (t.assignedTo) touched.add(t.assignedTo);
    }
    touched.forEach(recalcUser);
    res.json({ message: 'Order saved' });
  }));

  r.post('/tasks', auth, wrap((req, res) => {
    const b = req.body || {};
    const p = projectForMember(req, res, b.projectId);
    if (!p) return;
    if (!b.title || !String(b.title).trim()) return fail(res, 400, 'Title is required');
    const status = STATUSES.includes(b.status) ? b.status : 'todo';
    const t = db.tasks.insert({
      project: p._id,
      title: String(b.title).trim(),
      description: b.description || '',
      status,
      priority: PRIORITIES.includes(b.priority) ? b.priority : 'medium',
      assignedTo: b.assignedTo || null,
      dueDate: b.dueDate || null,
      order: db.tasks.count((x) => x.project === p._id && x.status === status),
      createdBy: req.user._id,
    });
    if (t.assignedTo) recalcUser(t.assignedTo);
    res.status(201).json(popTask(t));
  }));

  r.put('/tasks/:id', auth, wrap((req, res) => {
    const t = db.tasks.byId(req.params.id);
    if (!t) return fail(res, 404, 'Task not found');
    if (!projectForMember(req, res, t.project)) return;
    const b = req.body || {};
    const before = t.assignedTo;
    const patch = {};
    if (typeof b.title === 'string' && b.title.trim()) patch.title = b.title.trim();
    if (typeof b.description === 'string') patch.description = b.description;
    if (STATUSES.includes(b.status)) patch.status = b.status;
    if (PRIORITIES.includes(b.priority)) patch.priority = b.priority;
    if ('assignedTo' in b) patch.assignedTo = b.assignedTo || null;
    if ('dueDate' in b) patch.dueDate = b.dueDate || null;
    db.tasks.update(t, patch);
    [before, t.assignedTo].filter(Boolean).forEach(recalcUser);
    res.json(popTask(t));
  }));

  r.delete('/tasks/:id', auth, wrap((req, res) => {
    const t = db.tasks.byId(req.params.id);
    if (!t) return fail(res, 404, 'Task not found');
    if (!projectForMember(req, res, t.project)) return;
    db.tasks.remove((x) => x._id === t._id);
    if (t.assignedTo) recalcUser(t.assignedTo);
    res.json({ message: 'Task deleted' });
  }));

  // =====================================================================
  // MESSAGES & FILES
  // =====================================================================
  r.get('/messages/project/:projectId', auth, (req, res) => {
    const p = projectForMember(req, res, req.params.projectId);
    if (!p) return;
    const limit = Math.min(500, parseInt(req.query.limit, 10) || 100);
    let list = db.messages.find((m) => m.project === p._id);
    if (req.query.before) list = list.filter((m) => m.createdAt < req.query.before);
    list.sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
    res.json(list.slice(-limit).map(popMessage));
  });

  r.get('/files/project/:projectId', auth, (req, res) => {
    const p = projectForMember(req, res, req.params.projectId);
    if (!p) return;
    res.json(db.files.find((f) => f.project === p._id).sort(newest).map(popFile));
  });

  r.post('/files/project/:projectId', auth, upload.single('file'), wrap((req, res) => {
    const p = projectForMember(req, res, req.params.projectId);
    if (!p) return req.file && fs.rm(req.file.path, { force: true }, () => {});
    if (!req.file) return fail(res, 400, 'No file uploaded');
    const f = db.files.insert({
      project: p._id,
      originalName: req.file.originalname,
      filename: req.file.filename,
      url: fileUrl(req.file),
      size: req.file.size,
      mimeType: req.file.mimetype,
      uploadedBy: req.user._id,
    });
    res.status(201).json(popFile(f));
  }));

  r.delete('/files/:id', auth, wrap((req, res) => {
    const f = db.files.byId(req.params.id);
    if (!f) return fail(res, 404, 'File not found');
    const p = db.projects.byId(f.project);
    const allowed = f.uploadedBy === req.user._id || (p && isOwner(p, req.user._id)) || req.user.role === 'admin';
    if (!allowed) return fail(res, 403, 'Not allowed');
    db.files.remove((x) => x._id === f._id);
    fs.rm(path.join(uploadsDir, f.filename), { force: true }, () => {});
    res.json({ message: 'File deleted' });
  }));

  // =====================================================================
  // ADMIN
  // =====================================================================
  r.get('/admin/stats', ...admin, (_req, res) => {
    res.json({
      stats: {
        users: db.users.count(),
        projects: db.projects.count(),
        tasks: db.tasks.count(),
        messages: db.messages.count(),
        files: db.files.count(),
        hackathons: db.hackathons.count(),
        universities: db.universities.count(),
      },
      recentUsers: [...db.users.all()].sort(newest).slice(0, 5).map(pubUser),
      recentProjects: [...db.projects.all()].sort(newest).slice(0, 5).map(popProject),
    });
  });

  r.get('/admin/users', ...admin, (req, res) => {
    const { p, l, skip } = page(req.query);
    let list = [...db.users.all()];
    if (req.query.search) {
      const re = rx(req.query.search);
      list = list.filter((u) => re.test(u.name) || re.test(u.email));
    }
    list.sort(newest);
    res.json({ users: list.slice(skip, skip + l).map(pubUser), total: list.length, page: p });
  });

  r.put('/admin/users/:id', ...admin, wrap((req, res) => {
    const u = db.users.byId(req.params.id);
    if (!u) return fail(res, 404, 'User not found');
    const b = req.body || {};
    const patch = {};
    if (typeof b.isActive === 'boolean') patch.isActive = b.isActive;
    if (['student', 'mentor', 'judge', 'admin'].includes(b.role)) patch.role = b.role;
    if (u._id === req.user._id && (patch.isActive === false || (patch.role && patch.role !== 'admin')))
      return fail(res, 400, 'You cannot demote or deactivate yourself');
    res.json(pubUser(db.users.update(u, patch)));
  }));

  r.delete('/admin/users/:id', ...admin, wrap((req, res) => {
    const id = req.params.id;
    if (id === req.user._id) return fail(res, 400, 'You cannot delete yourself');
    if (!db.users.byId(id)) return fail(res, 404, 'User not found');
    db.projects.find((p) => p.owner === id).forEach((p) => deleteProjectCascade(p._id));
    for (const p of db.projects.all())
      db.projects.update(p, { members: p.members.filter((m) => m.user !== id), pendingRequests: p.pendingRequests.filter((x) => x !== id) });
    db.waitlist.remove((w) => w.user === id);
    db.users.remove((u) => u._id === id);
    res.json({ message: 'User deleted' });
  }));

  r.get('/admin/projects', ...admin, (req, res) => {
    const { p, l, skip } = page(req.query);
    let list = [...db.projects.all()];
    if (req.query.search) {
      const re = rx(req.query.search);
      list = list.filter((x) => re.test(x.title) || re.test(x.description));
    }
    list.sort(newest);
    res.json({ projects: list.slice(skip, skip + l).map(popProject), total: list.length, page: p });
  });

  r.delete('/admin/projects/:id', ...admin, wrap((req, res) => {
    if (!db.projects.byId(req.params.id)) return fail(res, 404, 'Project not found');
    deleteProjectCascade(req.params.id);
    res.json({ message: 'Project deleted' });
  }));

  r.post('/admin/merit/recalculate/:userId', ...admin, wrap((req, res) => {
    const u = recalcUser(req.params.userId);
    if (!u) return fail(res, 404, 'User not found');
    res.json(pubUser(u));
  }));

  // =====================================================================
  // UNIVERSITIES & WAITLIST
  // =====================================================================
  const withCount = (u) => ({
    ...u,
    currentStudentCount: db.users.count((x) => x.university === u._id),
  });

  r.get('/universities', optionalAuth, (req, res) => {
    const all = req.user?.role === 'admin' ? db.universities.all() : db.universities.find((u) => u.isActive !== false);
    res.json([...all].sort(newest).map(withCount));
  });

  r.get('/universities/:id', optionalAuth, (req, res) => {
    const u = db.universities.byId(req.params.id);
    if (!u) return fail(res, 404, 'University not found');
    res.json({ ...withCount(u), students: db.users.find((x) => x.university === u._id).map(pubUser) });
  });

  r.post('/universities', ...admin, wrap((req, res) => {
    const b = req.body || {};
    if (!b.name || !String(b.name).trim()) return fail(res, 400, 'Name is required');
    if (db.universities.findOne((u) => u.name.toLowerCase() === String(b.name).trim().toLowerCase()))
      return fail(res, 400, 'A university with this name already exists');
    const u = db.universities.insert({
      name: String(b.name).trim(),
      domain: b.domain || '',
      maxStudents: Math.max(1, parseInt(b.maxStudents, 10) || 100),
      currentStudentCount: 0,
      description: b.description || '',
      location: b.location || '',
      logo: null,
      isActive: true,
    });
    res.status(201).json(withCount(u));
  }));

  r.put('/universities/:id', ...admin, wrap((req, res) => {
    const u = db.universities.byId(req.params.id);
    if (!u) return fail(res, 404, 'University not found');
    const b = req.body || {};
    const patch = {};
    for (const k of ['name', 'domain', 'description', 'location']) if (typeof b[k] === 'string') patch[k] = b[k];
    if (b.maxStudents != null) patch.maxStudents = Math.max(1, parseInt(b.maxStudents, 10) || u.maxStudents);
    if (typeof b.isActive === 'boolean') patch.isActive = b.isActive;
    res.json(withCount(db.universities.update(u, patch)));
  }));

  r.delete('/universities/:id', ...admin, wrap((req, res) => {
    const u = db.universities.byId(req.params.id);
    if (!u) return fail(res, 404, 'University not found');
    db.universities.update(u, { isActive: false });
    res.json({ message: 'University deactivated' });
  }));

  r.post('/universities/:id/logo', ...admin, upload.any(), wrap((req, res) => {
    const u = db.universities.byId(req.params.id);
    const f = (req.files || [])[0];
    if (!u) return fail(res, 404, 'University not found');
    if (!f) return fail(res, 400, 'No file uploaded');
    res.json(withCount(db.universities.update(u, { logo: fileUrl(f) })));
  }));

  const popEntry = (w) => ({ ...w, user: userRef(w.user), university: uniLite(w.university) });

  r.get('/waitlist', ...admin, (req, res) => {
    let list = [...db.waitlist.all()];
    if (req.query.status) list = list.filter((w) => w.status === req.query.status);
    list.sort(newest);
    res.json({ entries: list.map(popEntry), total: list.length });
  });

  r.post('/waitlist/:id/approve', ...admin, wrap((req, res) => {
    const w = db.waitlist.byId(req.params.id);
    if (!w) return fail(res, 404, 'Entry not found');
    if (w.status !== 'pending') return fail(res, 400, 'Entry already processed');
    const u = db.users.byId(w.user);
    if (u) db.users.update(u, { waitlistStatus: 'approved', university: w.university });
    db.waitlist.update(w, { status: 'approved', processedAt: new Date().toISOString(), processedBy: req.user._id });
    res.json(popEntry(w));
  }));

  r.post('/waitlist/:id/reject', ...admin, wrap((req, res) => {
    const w = db.waitlist.byId(req.params.id);
    if (!w) return fail(res, 404, 'Entry not found');
    const u = db.users.byId(w.user);
    if (u) db.users.update(u, { waitlistStatus: 'rejected' });
    db.waitlist.update(w, { status: 'rejected', adminNote: req.body?.adminNote || '', processedAt: new Date().toISOString() });
    res.json(popEntry(w));
  }));

  // =====================================================================
  // HACKATHONS
  // =====================================================================
  const H_STATUS = ['upcoming', 'active', 'judging', 'completed'];
  const getHack = (req, res) => {
    const h = db.hackathons.byId(req.params.id);
    if (!h) return fail(res, 404, 'Hackathon not found'), null;
    return h;
  };
  const myTeamIn = (hid, uid) => db.teams.findOne((t) => t.hackathon === hid && t.members.some((m) => m.user === uid));
  const leaderboard = (hid) =>
    db.submissions
      .find((s) => s.hackathon === hid)
      .sort((a, b) => (b.totalScore ?? -1) - (a.totalScore ?? -1))
      .map(popSubmission);
  const emitHack = (hid, ev, payload) => io && io.to(`hackathon:${hid}`).emit(ev, payload);

  r.get('/hackathons', auth, (req, res) => {
    let list = [...db.hackathons.all()];
    if (req.query.status) list = list.filter((h) => h.status === req.query.status);
    if (req.query.status === 'judging' && req.user.role === 'judge')
      list = list.filter((h) => h.judges.includes(req.user._id));
    res.json(list.sort((a, b) => (a.startDate < b.startDate ? 1 : -1)).map(popHackathon));
  });

  r.get('/hackathons/:id', auth, (req, res) => {
    const h = getHack(req, res);
    if (h) res.json(popHackathon(h));
  });

  const hackFields = (b, base = {}) => {
    const out = {};
    for (const k of ['title', 'description', 'coverColor', 'startDate', 'endDate', 'submissionDeadline'])
      if (typeof b[k] === 'string' && b[k]) out[k] = b[k];
    for (const k of ['minTeamSize', 'maxTeamSize']) if (b[k] != null) out[k] = Math.max(1, parseInt(b[k], 10) || base[k] || 1);
    if (Array.isArray(b.prizes))
      out.prizes = b.prizes
        .filter((p) => p && String(p.title || '').trim())
        .map((p, i) => ({ place: Number(p.place) || i + 1, title: String(p.title).trim(), description: p.description || '' }));
    if (Array.isArray(b.participatingUniversities)) out.participatingUniversities = b.participatingUniversities.map(String);
    return out;
  };

  r.post('/hackathons', ...admin, wrap((req, res) => {
    const b = req.body || {};
    const f = hackFields(b);
    if (!f.title) return fail(res, 400, 'Title is required');
    if (!f.startDate || !f.endDate) return fail(res, 400, 'Start and end dates are required');
    const h = db.hackathons.insert({
      description: '',
      coverColor: '#8B5CF6',
      submissionDeadline: f.endDate,
      minTeamSize: 1,
      maxTeamSize: 4,
      prizes: [],
      participatingUniversities: [],
      ...f,
      status: 'upcoming',
      judges: [],
      winners: [],
      createdBy: req.user._id,
    });
    res.status(201).json(popHackathon(h));
  }));

  r.put('/hackathons/:id', ...admin, wrap((req, res) => {
    const h = getHack(req, res);
    if (!h) return;
    db.hackathons.update(h, hackFields(req.body || {}, h));
    res.json(popHackathon(h));
  }));

  r.delete('/hackathons/:id', ...admin, wrap((req, res) => {
    const h = getHack(req, res);
    if (!h) return;
    const members = db.teams.find((t) => t.hackathon === h._id).flatMap((t) => t.members.map((m) => m.user));
    db.hackathons.remove((x) => x._id === h._id);
    db.teams.remove((t) => t.hackathon === h._id);
    db.submissions.remove((s) => s.hackathon === h._id);
    db.scores.remove((s) => s.hackathon === h._id);
    members.forEach(recalcUser);
    res.json({ message: 'Hackathon deleted' });
  }));

  r.put('/hackathons/:id/status', ...admin, wrap((req, res) => {
    const h = getHack(req, res);
    if (!h) return;
    const { status } = req.body || {};
    if (!H_STATUS.includes(status)) return fail(res, 400, 'Invalid status');
    db.hackathons.update(h, { status });
    emitHack(h._id, 'hackathon:status:change', { hackathonId: h._id, status });
    res.json(popHackathon(h));
  }));

  r.post('/hackathons/:id/judges', ...admin, wrap((req, res) => {
    const h = getHack(req, res);
    if (!h) return;
    const u = db.users.byId(req.body?.userId);
    if (!u) return fail(res, 404, 'User not found');
    if (!h.judges.includes(u._id)) db.hackathons.update(h, { judges: [...h.judges, u._id] });
    if (u.role === 'student') db.users.update(u, { role: 'judge' });
    res.json(popHackathon(h));
  }));

  r.delete('/hackathons/:id/judges/:userId', ...admin, wrap((req, res) => {
    const h = getHack(req, res);
    if (!h) return;
    db.hackathons.update(h, { judges: h.judges.filter((j) => j !== req.params.userId) });
    res.json(popHackathon(h));
  }));

  r.post('/hackathons/:id/winners', ...admin, wrap((req, res) => {
    const h = getHack(req, res);
    if (!h) return;
    const winners = (Array.isArray(req.body?.winners) ? req.body.winners : [])
      .map((w, i) => ({ place: Number(w.place) || i + 1, team: S(w.team?._id || w.team || w.teamId) }))
      .filter((w) => db.teams.byId(w.team));
    db.hackathons.update(h, { winners, status: 'completed' });
    db.teams.find((t) => t.hackathon === h._id).forEach((t) => t.members.forEach((m) => recalcUser(m.user)));
    const pop = popHackathon(h);
    emitHack(h._id, 'hackathon:winners:announced', { hackathonId: h._id, winners: pop.winners });
    res.json(pop);
  }));

  // ---- teams ----
  r.get('/hackathons/:id/teams', auth, (req, res) => {
    const h = getHack(req, res);
    if (h) res.json(db.teams.find((t) => t.hackathon === h._id).map(popTeam));
  });

  r.get('/hackathons/:id/teams/my', auth, (req, res) => {
    const h = getHack(req, res);
    if (h) res.json(popTeam(myTeamIn(h._id, req.user._id)) || null);
  });

  r.post('/hackathons/:id/teams', auth, wrap((req, res) => {
    const h = getHack(req, res);
    if (!h) return;
    if (!['upcoming', 'active'].includes(h.status)) return fail(res, 400, 'Team registration is closed');
    const name = String(req.body?.name || '').trim();
    if (!name) return fail(res, 400, 'Team name is required');
    if (myTeamIn(h._id, req.user._id)) return fail(res, 400, 'You are already in a team for this hackathon');
    if (db.teams.findOne((t) => t.hackathon === h._id && t.name.toLowerCase() === name.toLowerCase()))
      return fail(res, 400, 'Team name already taken');
    const t = db.teams.insert({
      hackathon: h._id,
      name,
      leader: req.user._id,
      members: [{ user: req.user._id, role: 'leader', joinedAt: new Date().toISOString() }],
      invites: [],
      hasSubmitted: false,
    });
    recalcUser(req.user._id);
    res.status(201).json(popTeam(t));
  }));

  const getTeam = (req, res, h) => {
    const t = db.teams.byId(req.params.teamId);
    if (!t || t.hackathon !== h._id) return fail(res, 404, 'Team not found'), null;
    return t;
  };

  r.post('/hackathons/:id/teams/:teamId/invite', auth, wrap((req, res) => {
    const h = getHack(req, res);
    const t = h && getTeam(req, res, h);
    if (!t) return;
    if (t.leader !== req.user._id) return fail(res, 403, 'Only the team leader can invite');
    const uid = S(req.body?.userId);
    if (!db.users.byId(uid)) return fail(res, 404, 'User not found');
    if (myTeamIn(h._id, uid)) return fail(res, 400, 'User is already in a team');
    if (t.members.length >= h.maxTeamSize) return fail(res, 400, 'Team is full');
    if (!t.invites.includes(uid)) db.teams.update(t, { invites: [...t.invites, uid] });
    res.json(popTeam(t));
  }));

  r.post('/hackathons/:id/teams/:teamId/accept', auth, wrap((req, res) => {
    const h = getHack(req, res);
    const t = h && getTeam(req, res, h);
    if (!t) return;
    const uid = req.user._id;
    if (!t.invites.includes(uid)) return fail(res, 400, 'No invite found');
    if (myTeamIn(h._id, uid)) return fail(res, 400, 'You are already in a team');
    if (t.members.length >= h.maxTeamSize) return fail(res, 400, 'Team is full');
    db.teams.update(t, {
      invites: t.invites.filter((x) => x !== uid),
      members: [...t.members, { user: uid, role: 'member', joinedAt: new Date().toISOString() }],
    });
    recalcUser(uid);
    res.json(popTeam(t));
  }));

  r.post('/hackathons/:id/teams/:teamId/decline', auth, wrap((req, res) => {
    const h = getHack(req, res);
    const t = h && getTeam(req, res, h);
    if (!t) return;
    db.teams.update(t, { invites: t.invites.filter((x) => x !== req.user._id) });
    res.json({ message: 'Invite declined' });
  }));

  r.delete('/hackathons/:id/teams/:teamId/leave', auth, wrap((req, res) => {
    const h = getHack(req, res);
    const t = h && getTeam(req, res, h);
    if (!t) return;
    const uid = req.user._id;
    const members = t.members.filter((m) => m.user !== uid);
    if (members.length === t.members.length) return fail(res, 400, 'You are not in this team');
    if (members.length === 0) {
      db.teams.remove((x) => x._id === t._id);
      db.submissions.remove((s) => s.team === t._id);
    } else {
      const leader = t.leader === uid ? members[0].user : t.leader;
      db.teams.update(t, { members: members.map((m) => (m.user === leader ? { ...m, role: 'leader' } : m)), leader });
    }
    recalcUser(uid);
    res.json({ message: 'Left team' });
  }));

  // ---- submissions & scoring ----
  const canJudge = (h, u) => u.role === 'admin' || h.judges.includes(u._id);

  r.get('/hackathons/:id/submissions', auth, (req, res) => {
    const h = getHack(req, res);
    if (!h) return;
    if (!canJudge(h, req.user)) return fail(res, 403, 'Judges only');
    res.json(db.submissions.find((s) => s.hackathon === h._id).map(popSubmission));
  });

  r.get('/hackathons/:id/submissions/my', auth, (req, res) => {
    const h = getHack(req, res);
    if (!h) return;
    const t = myTeamIn(h._id, req.user._id);
    const s = t && db.submissions.findOne((x) => x.team === t._id);
    res.json(popSubmission(s) || null);
  });

  const subFields = (b) => {
    const out = {};
    for (const k of ['title', 'description', 'repoUrl', 'demoUrl']) if (typeof b[k] === 'string') out[k] = b[k].trim();
    if (Array.isArray(b.techStack)) out.techStack = b.techStack.map(String).filter(Boolean);
    return out;
  };

  r.post('/hackathons/:id/submissions', auth, wrap((req, res) => {
    const h = getHack(req, res);
    if (!h) return;
    if (h.status !== 'active') return fail(res, 400, 'Submissions are not open');
    if (h.submissionDeadline && new Date(h.submissionDeadline) < new Date()) return fail(res, 400, 'The submission deadline has passed');
    const t = myTeamIn(h._id, req.user._id);
    if (!t) return fail(res, 400, 'You need a team to submit');
    if (t.members.length < (h.minTeamSize || 1)) return fail(res, 400, `Teams need at least ${h.minTeamSize} members`);
    if (db.submissions.findOne((s) => s.team === t._id)) return fail(res, 400, 'Your team has already submitted');
    const f = subFields(req.body || {});
    if (!f.title) return fail(res, 400, 'Title is required');
    const s = db.submissions.insert({
      hackathon: h._id,
      team: t._id,
      submittedBy: req.user._id,
      title: '',
      description: '',
      repoUrl: '',
      demoUrl: '',
      techStack: [],
      ...f,
      totalScore: null,
      submittedAt: new Date().toISOString(),
    });
    db.teams.update(t, { hasSubmitted: true });
    res.status(201).json(popSubmission(s));
  }));

  r.put('/hackathons/:id/submissions/:submissionId', auth, wrap((req, res) => {
    const h = getHack(req, res);
    if (!h) return;
    const s = db.submissions.byId(req.params.submissionId);
    if (!s || s.hackathon !== h._id) return fail(res, 404, 'Submission not found');
    const t = db.teams.byId(s.team);
    if (!t || !t.members.some((m) => m.user === req.user._id)) return fail(res, 403, 'Not your submission');
    if (h.status !== 'active') return fail(res, 400, 'Submissions are closed');
    res.json(popSubmission(db.submissions.update(s, subFields(req.body || {}))));
  }));

  r.get('/hackathons/:id/scores', auth, (req, res) => {
    const h = getHack(req, res);
    if (!h) return;
    res.json(db.scores.find((s) => s.hackathon === h._id && s.judge === req.user._id));
  });

  r.post('/hackathons/:id/scores', auth, wrap((req, res) => {
    const h = getHack(req, res);
    if (!h) return;
    if (!canJudge(h, req.user)) return fail(res, 403, 'Judges only');
    if (h.status !== 'judging') return fail(res, 400, 'This hackathon is not in judging');
    const b = req.body || {};
    const sub = db.submissions.byId(b.submissionId);
    if (!sub || sub.hackathon !== h._id) return fail(res, 404, 'Submission not found');
    const clamp = (v) => Math.max(0, Math.min(10, Number(v) || 0));
    const scores = {
      innovation: clamp(b.scores?.innovation),
      technicality: clamp(b.scores?.technicality),
      presentation: clamp(b.scores?.presentation),
      impact: clamp(b.scores?.impact),
    };
    const total = scores.innovation + scores.technicality + scores.presentation + scores.impact;
    let sc = db.scores.findOne((s) => s.submission === sub._id && s.judge === req.user._id);
    if (sc) db.scores.update(sc, { scores, total, feedback: b.feedback || '' });
    else sc = db.scores.insert({ hackathon: h._id, submission: sub._id, judge: req.user._id, scores, total, feedback: b.feedback || '' });
    const all = db.scores.find((s) => s.submission === sub._id);
    db.submissions.update(sub, { totalScore: all.reduce((n, s) => n + s.total, 0) / all.length, judgeCount: all.length });
    emitHack(h._id, 'hackathon:leaderboard:update', { hackathonId: h._id, leaderboard: leaderboard(h._id) });
    res.json(sc);
  }));

  r.get('/hackathons/:id/leaderboard', auth, (req, res) => {
    const h = getHack(req, res);
    if (h) res.json(leaderboard(h._id));
  });

  // =====================================================================
  // MERIT
  // =====================================================================
  const meritList = (filter, limit) =>
    db.users
      .find((u) => u.role !== 'admin' && u.isActive !== false && u.waitlistStatus !== 'pending' && filter(u))
      .sort((a, b) => (b.meritScore || 0) - (a.meritScore || 0))
      .slice(0, limit)
      .map(pubUser);

  r.get('/merit/leaderboard', auth, (req, res) => {
    res.json({ users: meritList(() => true, Math.min(200, parseInt(req.query.limit, 10) || 50)) });
  });

  r.get('/merit/leaderboard/university/:id', auth, (req, res) => {
    const uni = uniLite(req.params.id);
    if (!uni) return fail(res, 404, 'University not found');
    res.json({ university: uni, users: meritList((u) => u.university === uni._id, parseInt(req.query.limit, 10) || 50) });
  });

  r.get('/merit/me', auth, (req, res) => {
    const u = recalcUser(req.user._id);
    const ranked = meritList(() => true, 10000);
    const rank = ranked.findIndex((x) => x._id === u._id) + 1 || null;
    res.json({ meritScore: u.meritScore, meritBreakdown: u.meritBreakdown, rank });
  });

  r.post('/merit/recalculate/all', ...admin, (_req, res) => {
    recalcAll();
    res.json({ message: 'Merit recalculated for all users' });
  });

  r.post('/merit/recalculate/:userId', ...admin, (req, res) => {
    const u = recalcUser(req.params.userId);
    if (!u) return fail(res, 404, 'User not found');
    res.json(pubUser(u));
  });

  r.get('/health', (_req, res) => res.json({ status: 'ok', app: 'collabxx' }));

  r.use((req, res) => fail(res, 404, `Route not found: ${req.method} ${req.originalUrl}`));
  // eslint-disable-next-line no-unused-vars
  r.use((err, _req, res, _next) => {
    if (err instanceof multer.MulterError) return fail(res, 400, err.message);
    if (err.type === 'entity.parse.failed') return fail(res, 400, 'Invalid JSON');
    console.error(err);
    fail(res, 500, 'Server error');
  });

  return { router: r, pubUser, popMessage, verify: (tok) => verifyToken(tok, secret), isMember };
};
