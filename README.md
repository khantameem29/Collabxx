# Collabxx — Together we build.

A student project collaboration hub: teams find each other, plan work on a Kanban
board, chat in real time, share files, compete in hackathons judged by mentors and
climb a merit leaderboard.

**Runs anywhere, offline, in one click.** No cloud database, no paid hosting, nothing
that expires. Clone it, double-click `start.bat` (or run `./start.sh`) and it opens in
the browser with demo data already loaded.

**▶ Live demo: [khantameem29.github.io/collabxx/](https://khantameem29.github.io/collabxx/)**: log in with `tameem@collabxx.dev` / `demo123`.

---

## Quick start

| | |
|---|---|
| Windows | double-click **`start.bat`** |
| macOS / Linux | `./start.sh` |
| Any OS | `node dist/server.cjs` |

The only requirement is **Node.js 18+** ([nodejs.org](https://nodejs.org)). No `npm install`
is needed to run it: the server is pre-bundled into one file, `dist/server.cjs`.
If port 3000 is busy it moves to the next free port.

### Demo logins

| Role | Email | Password | Try this |
|---|---|---|---|
| Student | `tameem@collabxx.dev` | `demo123` | Dashboard → *Campus Connect* → Kanban, Chat, Files |
| Admin | `admin@collabxx.dev` | `admin123` | Admin Panel: stats, users, waitlist approval, universities, merit |
| Judge | `judge@collabxx.dev` | `judge123` | Judge Panel → score *GreenTech Challenge* submissions |

Other students (`priya@`, `arjun@`, `sara@`, `rohan@` … `@collabxx.dev`) all use `demo123`.
Open a second browser window (or a private window) as Priya to show **real-time chat
and typing indicators** between two users.

To start over with fresh demo data: `reset-demo.bat` on Windows, or `./start.sh --reset` on macOS/Linux.

---

## Features

- **Auth & roles**: register and log in with JWT; roles are student, mentor, judge and admin.
- **University capacity & waitlist**: when a university is full, new sign-ups go to a waitlist that admins approve or reject.
- **Projects**: public and private projects, join requests, accept or reject, member management.
- **Kanban board**: drag and drop across To Do, In Progress and Done. The new order is saved in **one bulk request**.
- **Real-time chat** (Socket.io): per-project rooms, typing indicators, online presence.
- **File sharing**: uploads of up to 25 MB per file, stored per project, with download and delete permissions.
- **Hackathons**: lifecycle *upcoming → active → judging → completed*, teams with invites, submissions, judge scoring on four criteria, live leaderboard and winner announcement.
- **Merit system**: score = 50 × completed projects + 5 × tasks done + 25 × hackathon participations + 100 × wins, with a global and per-university leaderboard.
- **Admin panel**: platform stats, user activation and roles, projects, universities, waitlist, recalculating merit.

---

## Architecture

```mermaid
flowchart LR
  B[Browser<br/>React 18 + Vite SPA] -- REST /api (JWT) --> E[Express API]
  B -- WebSocket (JWT) --> S[Socket.io]
  E --> D[(JSON store<br/>data/db.json)]
  S --> D
  E --> U[[data/uploads/]]
  subgraph "One Node.js process · one port"
    E
    S
    St[Static files: React build]
  end
  B -- GET / --> St
```

| Layer | Tech | Where |
|---|---|---|
| Front end | React 18, Vite, Tailwind, Framer Motion, React Router, Axios, socket.io-client | `public/` (production build) |
| REST API | Node.js, Express | `server/api.js` |
| Real time | Socket.io rooms (`project:<id>`, `hackathon:<id>`) | `server/realtime.js` |
| Auth | JWT HS256 and scrypt password hashing, both with Node's built-in `crypto` | `server/security.js` |
| Storage | In-memory collections, written atomically to `data/db.json` | `server/db.js` |
| Demo data | Seeder | `server/seed.js` |
| Tests | End-to-end smoke test (REST and WebSocket) | `tests/smoke.test.js` |

### Request flow example: moving a card on the Kanban board
1. React updates the board optimistically, so it feels instant.
2. It sends `PUT /api/tasks/reorder/bulk` with `[{ id, status, order }]` for every card whose position changed.
3. The server checks that the user is a member of each task's project, saves the changes and recalculates merit for the affected assignees.
4. If the request fails, the UI shows a toast and reloads the board from the server.

### Real-time chat flow
1. The client connects with `io(origin, { auth: { token } })`. The server verifies the JWT in a Socket.io middleware.
2. Opening a project emits `project:join`. The server checks membership, then puts the socket in the `project:<id>` room.
3. `message:send` is saved, then broadcast to the room as `message:new`.
4. `typing:start` and `typing:stop` go to everyone in the room except the sender. Presence is tracked per user with a connection counter, so two open tabs still count as one user online.

---

## Design decisions (and trade-offs)

| Decision | Why | Trade-off / how it scales |
|---|---|---|
| **JSON-file store instead of MongoDB** | The app must run offline, anywhere, for free, with zero setup. The first version used a cloud database on a free tier that expired. | Single process, data in memory. All data access goes through `db.js` (`find`, `insert`, `update`, `remove`), so swapping in MongoDB or PostgreSQL changes one module, not the routes. |
| **One process serves UI, API and WebSockets** | One command, one port, no CORS problems, works on any laptop. | CORS is still enabled, so the front end can be hosted separately, for example on Vercel. |
| **Bundled server (`dist/server.cjs`, esbuild)** | Runs with no `npm install` and no internet: important for demos. | Rebuild with `npm run build` after changing `server/`. |
| **JWT in `Authorization` header** | Stateless; the same token secures REST and Socket.io. | The secret is generated once and stored in `data/.jwt-secret`, or set with the `JWT_SECRET` environment variable. |
| **scrypt via Node `crypto`** | Memory-hard hashing with no native add-ons, so nothing fails to compile on a new machine. | |
| **Atomic writes (temp file + rename), debounced 150 ms** | A crash mid-write cannot corrupt the database; bursts of changes become one write. | |
| **Merit computed from source data** | Always consistent and explainable; recalculated when tasks, projects or hackathons change. | |

---

## API reference (all under `/api`)

<details><summary>Show all endpoints</summary>

| Area | Endpoints |
|---|---|
| Auth | `POST /auth/register` · `POST /auth/login` · `GET /auth/me` · `PUT /auth/profile` · `PUT /auth/password` · `POST /auth/avatar` |
| Projects | `GET /projects?search=` · `GET /projects/my` · `GET/PUT/DELETE /projects/:id` · `POST /projects` · `POST /projects/:id/join` · `PUT /projects/:id/accept/:userId` · `PUT /projects/:id/reject/:userId` · `DELETE /projects/:id/leave` · `DELETE /projects/:id/members/:userId` |
| Tasks | `GET /tasks/project/:projectId` · `POST /tasks` · `PUT/DELETE /tasks/:id` · `PUT /tasks/reorder/bulk` |
| Chat & files | `GET /messages/project/:projectId` · `GET/POST /files/project/:projectId` · `DELETE /files/:id` |
| Hackathons | `GET/POST /hackathons` · `GET/PUT/DELETE /hackathons/:id` · `PUT /hackathons/:id/status` · `POST /hackathons/:id/judges` · `DELETE /hackathons/:id/judges/:userId` · `POST /hackathons/:id/winners` |
| Teams | `GET /hackathons/:id/teams` · `GET /hackathons/:id/teams/my` · `POST /hackathons/:id/teams` · `POST …/teams/:teamId/invite\|accept\|decline` · `DELETE …/teams/:teamId/leave` |
| Judging | `GET/POST /hackathons/:id/submissions` · `GET …/submissions/my` · `PUT …/submissions/:id` · `GET/POST /hackathons/:id/scores` · `GET /hackathons/:id/leaderboard` |
| Merit | `GET /merit/leaderboard` · `GET /merit/leaderboard/university/:id` · `GET /merit/me` · `POST /merit/recalculate/:userId\|all` |
| Universities | `GET/POST /universities` · `GET/PUT/DELETE /universities/:id` · `POST /universities/:id/logo` |
| Admin | `GET /admin/stats` · `GET /admin/users` · `PUT/DELETE /admin/users/:id` · `GET /admin/projects` · `DELETE /admin/projects/:id` · `GET /waitlist` · `POST /waitlist/:id/approve\|reject` |

Socket.io events. **Client → server:** `users:online`, `project:join`, `project:leave`,
`hackathon:join`, `hackathon:leave`, `message:send`, `typing:start`, `typing:stop`.
**Server → client:** `users:online`, `user:online`, `user:offline`, `message:new`,
`typing:start`, `typing:stop`, `hackathon:status:change`, `hackathon:leaderboard:update`,
`hackathon:winners:announced`.

Errors always look like `{ "message": "..." }` with a matching HTTP status
(400 validation, 401 not logged in, 403 not allowed, 404 not found).
</details>

---

## Signing in with Google / any email

- **Demo mode (default):** "Continue with Google" opens a small sign-in page where you
  enter **any email**. A new email creates an account on the spot; the same email
  signs back in to it. You can then set a password in Settings to also log in with
  email + password. Normal **Register** with any email works too.
- **Real Google sign-in:** create an OAuth client in Google Cloud Console (type *Web
  application*, redirect URI `http://localhost:3000/api/auth/google/callback`), then start
  the server with `GOOGLE_CLIENT_ID=… GOOGLE_CLIENT_SECRET=… npm start`. The server then
  runs the standard OAuth 2.0 authorization-code flow (`server/api.js`, `/auth/google`).
  Set `PUBLIC_URL` if the app is served from another address.

## How the live demo works (no server to expire)

The hosted demo is static files on GitHub Pages, but it runs **this repo's real backend code**:

1. `demo/build.js` bundles `server/api.js`, `server/seed.js` and the rest of `server/` into a **service worker** with esbuild. Small stand-ins replace the Node-only parts: an Express-style router, an `fs` kept in memory and saved to IndexedDB, and a pure-JS SHA-256 for password hashing and JWTs.
2. The service worker intercepts the front end's `/collabxx/api/*` requests and answers them locally, so the React app can't tell it isn't talking to a server.
3. Each visitor gets their own demo data in their browser, and it survives reloads. After one visit the demo also **works offline**, and it can be added to a phone's home screen like an app (iPhone: Safari → Share → *Add to Home Screen*). The **reset data** link in the demo badge restores the original demo data.

Real-time chat, typing indicators and presence work between tabs of the same browser: open the project chat in two tabs. Socket.io's client is swapped for a small stand-in (`demo/demo-io.js`) that sends the same events to the service worker with `postMessage`; the service worker passes them to the unchanged `server/realtime.js`. Uploads are stored in IndexedDB too.

Rebuild it with `npm run build:demo`. Output goes to `demo-dist/collabxx/`; copy that folder to any static host.

---

## Optional: host the full server (Render)

To run the real Node server online instead of the in-browser demo, the repo includes `render.yaml`:

1. Sign in at [render.com](https://render.com) with GitHub.
2. Click **New → Blueprint**, pick this repository, then click **Apply**.
3. Wait about 2 minutes. Render gives you a URL like `https://collabxx-xxxx.onrender.com`.

It's the same single bundled file you run locally: no database to provision, nothing to
expire. On the free plan the service sleeps after 15 idle minutes; the first visit after
that takes about 50 seconds while it wakes, and it reloads the demo data. Demo login: `tameem@collabxx.dev` / `demo123`.

---

## Development

```bash
npm install        # only needed to change the server code
npm run dev        # restarts on changes (server/index.js)
npm test           # end-to-end test: REST + WebSocket, 12 scenarios
npm run build      # re-bundle into dist/server.cjs
```

Environment variables (all optional): `PORT` (default 3000), `DATA_DIR` (default `./data`),
`JWT_SECRET`, `NO_OPEN=1` (don't open a browser).

### Project history
The front end was first deployed on Vercel, with a backend and cloud database on a free
Railway tier. When that tier expired, the hosted backend was lost, along with the
original source code. `public/` holds the original production build of the front end,
recovered from the live Vercel deployment. The backend in this repository was **rebuilt
in December 2026** against that front end's exact API contract. It was also redesigned to
be self-contained, so the project can never go offline again.

---
Tameem Khan · [Portfolio](https://khantameem29.github.io) · [GitHub](https://github.com/khantameem29)
