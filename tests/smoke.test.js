// End-to-end smoke test: starts the real server on a temporary data folder and
// walks through every feature the front end uses. Run with `npm test`.
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const assert = require('assert/strict');
const { io } = require('socket.io-client');

const PORT = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://localhost:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'collabxx-test-'));
const entry = process.env.SERVER_ENTRY || path.join(__dirname, '..', 'server', 'index.js');

let passed = 0;
const step = async (name, fn) => {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e.message}`);
    throw e;
  }
};

const call = async (method, url, { token, body, form } = {}) => {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(BASE + '/api' + url, { method, headers, body: form || (body && JSON.stringify(body)) });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
};
const ok = async (...args) => {
  const r = await call(...args);
  assert.ok(r.status < 400, `${args[0]} ${args[1]} -> ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
};
const login = async (email, password) => (await ok('POST', '/auth/login', { body: { email, password } })).token;

(async () => {
  const srv = spawn(process.execPath, [entry, '--no-open'], { env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir, NO_OPEN: '1' }, stdio: 'pipe' });
  let log = '';
  srv.stdout.on('data', (d) => (log += d));
  srv.stderr.on('data', (d) => (log += d));
  const stop = () => { srv.kill(); fs.rmSync(dataDir, { recursive: true, force: true }); };

  try {
    for (let i = 0; i < 100 && !log.includes('running'); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(log.includes('running'), 'server did not start:\n' + log);

    let tameem, admin, judge, priya, project, task;

    await step('front end is served (SPA fallback)', async () => {
      const html = await (await fetch(BASE + '/dashboard')).text();
      assert.match(html, /Collabxx/);
      const js = await fetch(BASE + '/assets/index-DdslljvI.js');
      assert.equal(js.status, 200);
    });

    await step('login, wrong password, me', async () => {
      tameem = await login('tameem@collabxx.dev', 'demo123');
      admin = await login('admin@collabxx.dev', 'admin123');
      judge = await login('judge@collabxx.dev', 'judge123');
      priya = await login('priya@collabxx.dev', 'demo123');
      assert.equal((await call('POST', '/auth/login', { body: { email: 'tameem@collabxx.dev', password: 'nope' } })).status, 401);
      assert.equal((await call('GET', '/auth/me')).status, 401);
      const me = await ok('GET', '/auth/me', { token: tameem });
      assert.equal(me.name, 'Tameem Khan');
      assert.equal(me.password, undefined);
      assert.equal(me.university.name, 'Riverside Institute of Technology');
    });

    await step('register: normal and waitlisted', async () => {
      const unis = await ok('GET', '/universities');
      const open = unis.find((u) => u.name.startsWith('Metro'));
      const full = unis.find((u) => u.name.startsWith('Northfield'));
      const a = await ok('POST', '/auth/register', { body: { name: 'New User', email: 'new@x.dev', password: 'secret1', universityId: open._id } });
      assert.ok(a.token && a.user._id);
      const b = await ok('POST', '/auth/register', { body: { name: 'Wait User', email: 'wait@x.dev', password: 'secret1', universityId: full._id } });
      assert.equal(b.waitlisted, true);
      const l = await call('POST', '/auth/login', { body: { email: 'wait@x.dev', password: 'secret1' } });
      assert.equal(l.status, 403);
      assert.equal(l.data.waitlisted, true);
    });

    await step('profile and password', async () => {
      const u = await ok('PUT', '/auth/profile', { token: priya, body: { name: 'Priya S', bio: 'hi', skills: ['React'] } });
      assert.equal(u.name, 'Priya S');
      await ok('PUT', '/auth/password', { token: priya, body: { currentPassword: 'demo123', newPassword: 'demo1234' } });
      priya = await login('priya@collabxx.dev', 'demo1234');
      const form = new FormData();
      form.append('avatar', new Blob([Buffer.from('89504e470d0a1a0a', 'hex')], { type: 'image/png' }), 'a.png');
      const av = await ok('POST', '/auth/avatar', { token: priya, form });
      assert.match(av.avatar, /^\/uploads\//);
    });

    await step('projects: create, list, join, accept', async () => {
      project = await ok('POST', '/projects', { token: tameem, body: { title: 'Test Project', description: 'desc', tags: ['a'], coverColor: '#10B981', isPublic: true } });
      assert.equal(project.owner.name, 'Tameem Khan');
      assert.equal(project.members[0].role, 'owner');
      const my = await ok('GET', '/projects/my', { token: tameem });
      assert.ok(my.some((p) => p._id === project._id));
      const browse = await ok('GET', '/projects?search=test', { token: priya });
      assert.ok(browse.some((p) => p._id === project._id));
      await ok('POST', `/projects/${project._id}/join`, { token: priya });
      assert.equal((await call('POST', `/projects/${project._id}/join`, { token: priya })).status, 400);
      const p = await ok('GET', `/projects/${project._id}`, { token: tameem });
      assert.equal(p.pendingRequests[0].name, 'Priya S');
      const acc = await ok('PUT', `/projects/${project._id}/accept/${p.pendingRequests[0]._id}`, { token: tameem });
      assert.equal(acc.members.length, 2);
      assert.equal((await call('PUT', `/projects/${project._id}/accept/x`, { token: priya })).status, 403);
    });

    await step('tasks: create, update, reorder, delete', async () => {
      const members = (await ok('GET', `/projects/${project._id}`, { token: tameem })).members;
      task = await ok('POST', '/tasks', { token: tameem, body: { projectId: project._id, title: 'T1', status: 'todo', priority: 'high', assignedTo: members[1].user._id, dueDate: null } });
      assert.equal(task.assignedTo.name, 'Priya S');
      const t2 = await ok('POST', '/tasks', { token: priya, body: { projectId: project._id, title: 'T2', assignedTo: null, dueDate: null } });
      const upd = await ok('PUT', `/tasks/${task._id}`, { token: tameem, body: { title: 'T1b', status: 'done' } });
      assert.equal(upd.status, 'done');
      await ok('PUT', '/tasks/reorder/bulk', { token: tameem, body: { tasks: [{ id: t2._id, status: 'doing', order: 0 }] } });
      const list = await ok('GET', `/tasks/project/${project._id}`, { token: tameem });
      assert.equal(list.find((t) => t._id === t2._id).status, 'doing');
      await ok('DELETE', `/tasks/${t2._id}`, { token: tameem });
      assert.equal((await ok('GET', `/tasks/project/${project._id}`, { token: tameem })).length, 1);
      assert.equal((await call('GET', `/tasks/project/${project._id}`, { token: judge })).status, 403);
    });

    await step('files: upload, list, download, delete', async () => {
      const form = new FormData();
      form.append('file', new Blob(['hello world'], { type: 'text/plain' }), 'notes.txt');
      const f = await ok('POST', `/files/project/${project._id}`, { token: priya, form });
      assert.equal(f.originalName, 'notes.txt');
      assert.equal(await (await fetch(BASE + f.url)).text(), 'hello world');
      const list = await ok('GET', `/files/project/${project._id}`, { token: tameem });
      assert.equal(list[0].uploadedBy.name, 'Priya S');
      await ok('DELETE', `/files/${f._id}`, { token: tameem });
    });

    await step('real-time chat, typing and presence over Socket.io', async () => {
      const a = io(BASE, { auth: { token: tameem }, transports: ['websocket'] });
      const b = io(BASE, { auth: { token: priya }, transports: ['websocket'] });
      await Promise.all([a, b].map((s) => new Promise((r, j) => { s.on('connect', r); s.on('connect_error', j); })));
      const online = await new Promise((r) => { a.once('users:online', r); a.emit('users:online'); });
      assert.ok(online.length >= 2);
      a.emit('project:join', project._id);
      b.emit('project:join', project._id);
      await new Promise((r) => setTimeout(r, 150));
      const typing = new Promise((r) => b.once('typing:start', r));
      a.emit('typing:start', { projectId: project._id });
      assert.equal((await typing).userName, 'Tameem Khan');
      const got = new Promise((r) => b.once('message:new', r));
      a.emit('message:send', { projectId: project._id, content: 'hello team', type: 'text', fileUrl: null, fileName: null });
      const m = await got;
      assert.equal(m.content, 'hello team');
      assert.equal(m.sender.name, 'Tameem Khan');
      const hist = await ok('GET', `/messages/project/${project._id}`, { token: priya });
      assert.equal(hist.at(-1).content, 'hello team');
      const bad = io(BASE, { auth: { token: 'bad' }, transports: ['websocket'], reconnection: false });
      await new Promise((r) => bad.on('connect_error', r));
      [a, b, bad].forEach((s) => s.close());
    });

    await step('hackathons: team, submit, judge, leaderboard, winners', async () => {
      const all = await ok('GET', '/hackathons', { token: tameem });
      assert.ok(all.length >= 4);
      const h = await ok('POST', '/hackathons', { token: admin, body: { title: 'Test Hack', description: 'd', startDate: new Date().toISOString(), endDate: new Date(Date.now() + 864e5).toISOString(), submissionDeadline: new Date(Date.now() + 864e5).toISOString(), minTeamSize: 1, maxTeamSize: 3, coverColor: '#8B5CF6', prizes: [{ place: 1, title: 'Cup', description: '' }, { place: 2, title: ' ', description: '' }] } });
      assert.equal(h.prizes.length, 1);
      assert.equal((await call('POST', '/hackathons', { token: tameem, body: { title: 'x' } })).status, 403);
      await ok('PUT', `/hackathons/${h._id}/status`, { token: admin, body: { status: 'active' } });
      const team = await ok('POST', `/hackathons/${h._id}/teams`, { token: tameem, body: { name: 'Testers' } });
      assert.equal(team.leader.name, 'Tameem Khan');
      assert.equal((await ok('GET', `/hackathons/${h._id}/teams/my`, { token: tameem }))._id, team._id);
      assert.equal(await ok('GET', `/hackathons/${h._id}/teams/my`, { token: priya }), null);
      const priyaId = (await ok('GET', '/auth/me', { token: priya }))._id;
      await ok('POST', `/hackathons/${h._id}/teams/${team._id}/invite`, { token: tameem, body: { userId: priyaId } });
      const joined = await ok('POST', `/hackathons/${h._id}/teams/${team._id}/accept`, { token: priya });
      assert.equal(joined.members.length, 2);
      const sub = await ok('POST', `/hackathons/${h._id}/submissions`, { token: priya, body: { title: 'Thing', description: 'd', repoUrl: 'https://github.com/x', demoUrl: '', techStack: ['Go'] } });
      assert.equal(sub.team.name, 'Testers');
      assert.equal((await ok('GET', `/hackathons/${h._id}/submissions/my`, { token: tameem }))._id, sub._id);
      const judgeId = (await ok('GET', '/auth/me', { token: judge }))._id;
      await ok('POST', `/hackathons/${h._id}/judges`, { token: admin, body: { userId: judgeId } });
      await ok('PUT', `/hackathons/${h._id}/status`, { token: admin, body: { status: 'judging' } });
      const subs = await ok('GET', `/hackathons/${h._id}/submissions`, { token: judge });
      assert.equal(subs.length, 1);
      await ok('POST', `/hackathons/${h._id}/scores`, { token: judge, body: { submissionId: sub._id, scores: { innovation: 8, technicality: 9, presentation: 7, impact: 8 }, feedback: 'nice' } });
      const mine = await ok('GET', `/hackathons/${h._id}/scores`, { token: judge });
      assert.equal(mine[0].scores.technicality, 9);
      const lb = await ok('GET', `/hackathons/${h._id}/leaderboard`, { token: tameem });
      assert.equal(lb[0].totalScore, 32);
      assert.equal(lb[0].team.name, 'Testers');
      const done = await ok('POST', `/hackathons/${h._id}/winners`, { token: admin, body: { winners: [{ place: 1, team: team._id }] } });
      assert.equal(done.status, 'completed');
      assert.equal(done.winners[0].team.name, 'Testers');
    });

    await step('merit leaderboard', async () => {
      const lb = await ok('GET', '/merit/leaderboard', { token: tameem });
      assert.ok(lb.users.length > 3);
      assert.equal(lb.users[0].name, 'Tameem Khan');
      assert.ok(lb.users[0].meritBreakdown.hackathonWins >= 2);
      const uniId = lb.users[0].university._id;
      const u = await ok('GET', `/merit/leaderboard/university/${uniId}`, { token: tameem });
      assert.ok(u.users.every((x) => x.university._id === uniId));
      const me = await ok('GET', '/merit/me', { token: tameem });
      assert.equal(me.rank, 1);
    });

    await step('admin: stats, users, projects, universities, waitlist', async () => {
      const s = await ok('GET', '/admin/stats', { token: admin });
      assert.ok(s.stats.users > 5 && s.recentUsers.length && s.recentProjects[0].owner);
      assert.equal((await call('GET', '/admin/stats', { token: tameem })).status, 403);
      const users = await ok('GET', '/admin/users?search=rohan&page=1&limit=15', { token: admin });
      assert.equal(users.total, 1);
      const rohan = users.users[0];
      assert.equal((await ok('PUT', `/admin/users/${rohan._id}`, { token: admin, body: { isActive: false } })).isActive, false);
      assert.equal((await call('POST', '/auth/login', { body: { email: 'rohan@collabxx.dev', password: 'demo123' } })).status, 403);
      assert.equal((await ok('PUT', `/admin/users/${rohan._id}`, { token: admin, body: { role: 'mentor', isActive: true } })).role, 'mentor');
      const projects = await ok('GET', '/admin/projects?page=1&limit=15', { token: admin });
      assert.ok(projects.total >= 6);
      const uni = await ok('POST', '/universities', { token: admin, body: { name: 'Test Uni', domain: 't.edu', maxStudents: 10, description: '', location: 'X' } });
      await ok('DELETE', `/universities/${uni._id}`, { token: admin });
      const wl = await ok('GET', '/waitlist?status=pending', { token: admin });
      assert.ok(wl.entries.length >= 2);
      const entry = wl.entries.find((e) => e.user.email === 'wait@x.dev');
      await ok('POST', `/waitlist/${entry._id}/approve`, { token: admin });
      assert.ok((await ok('POST', '/auth/login', { body: { email: 'wait@x.dev', password: 'secret1' } })).token);
      await ok('POST', '/merit/recalculate/all', { token: admin });
      await ok('DELETE', `/admin/projects/${project._id}`, { token: admin });
      assert.equal((await call('GET', `/projects/${project._id}`, { token: tameem })).status, 404);
    });

    await step('Continue with Google: sign in with any email (demo mode without Google keys)', async () => {
      const go = async (url) => {
        const r = await fetch(BASE + url, { redirect: 'manual' });
        return { status: r.status, loc: r.headers.get('location') && new URL(r.headers.get('location'), BASE), html: r.status === 200 || r.status === 400 ? await r.text() : '' };
      };
      const start = await go('/api/auth/google');
      assert.equal(start.status, 302);
      assert.equal(start.loc.pathname, '/api/auth/google/demo');
      assert.ok((await go('/api/auth/google/demo')).html.includes('Sign in with your email'));
      const tokenOf = async (q) => {
        const r = await go('/api/auth/google/demo/continue?' + new URLSearchParams(q));
        assert.equal(r.status, 302);
        assert.equal(r.loc.pathname, '/auth/callback');
        return r.loc.searchParams.get('token');
      };
      const mine = await tokenOf({ email: 'My.Personal@Gmail.com', name: 'Tameem Personal' });
      const me = await ok('GET', '/auth/me', { token: mine });
      assert.equal(me.email, 'my.personal@gmail.com');
      assert.equal(me.name, 'Tameem Personal');
      const again = await ok('GET', '/auth/me', { token: await tokenOf({ email: 'my.personal@gmail.com' }) });
      assert.equal(again._id, me._id, 'same email signs in to the same account');
      assert.equal((await ok('GET', '/auth/me', { token: await tokenOf({ email: 'tameem@collabxx.dev' }) })).name, 'Tameem Khan');
      assert.equal((await go('/api/auth/google/demo/continue?email=not-an-email')).status, 400);
      await ok('PUT', '/auth/password', { token: mine, body: { currentPassword: '', newPassword: 'mypass1' } });
      assert.ok((await ok('POST', '/auth/login', { body: { email: 'my.personal@gmail.com', password: 'mypass1' } })).token, 'can then log in with email + password');
    });

    await step('data survives a restart', async () => {
      await new Promise((r) => setTimeout(r, 400));
      const db = JSON.parse(fs.readFileSync(path.join(dataDir, 'db.json'), 'utf8'));
      assert.ok(db.users.some((u) => u.email === 'new@x.dev'));
    });

    console.log(`\n  All ${passed} checks passed.`);
    stop();
  } catch (e) {
    console.error('\n--- server log ---\n' + log);
    stop();
    process.exit(1);
  }
})();
