// Demo data so the app is ready to show the moment it starts.
// Run `npm run reset` to wipe everything and load this again.
const fs = require('fs');
const path = require('path');
const { hashPassword } = require('./security');

const day = 864e5;
const at = (offsetDays, hour = 10) => {
  const d = new Date(Date.now() + offsetDays * day);
  d.setHours(hour, 0, 0, 0);
  return d.toISOString();
};

module.exports = function seed(db, uploadsDir, basePath = '') {
  for (const c of ['users', 'universities', 'waitlist', 'projects', 'tasks', 'messages', 'files', 'hackathons', 'teams', 'submissions', 'scores'])
    db[c].remove(() => true);

  // ---- universities ----
  const uni = (name, domain, location, maxStudents, description) =>
    db.universities.insert({ name, domain, location, maxStudents, currentStudentCount: 0, description, logo: null, isActive: true, createdAt: at(-120) });
  const tech = uni('Riverside Institute of Technology', 'rit.edu', 'Bengaluru, India', 200, 'Engineering and computer science campus.');
  const city = uni('Metro City University', 'mcu.edu', 'Hyderabad, India', 150, 'Arts, science and commerce.');
  const small = uni('Northfield College', 'northfield.edu', 'Pune, India', 3, 'Small college: at capacity, so new sign-ups join the waitlist.');

  // ---- users ----
  const blank = { projectCompletions: 0, tasksCompleted: 0, hackathonParticipations: 0, hackathonWins: 0 };
  const user = (name, email, password, role, university, skills, bio, daysAgo) =>
    db.users.insert({
      name, email, password: hashPassword(password), role, avatar: null, bio, skills,
      university: university ? university._id : null, waitlistStatus: 'approved', isActive: true,
      meritScore: 0, meritBreakdown: { ...blank }, createdAt: at(-daysAgo),
    });

  const admin = user('Platform Admin', 'admin@collabxx.dev', 'admin123', 'admin', null, [], 'Keeps Collabxx running.', 110);
  const tameem = user('Tameem Khan', 'tameem@collabxx.dev', 'demo123', 'student', tech, ['Go', 'Node.js', 'React', 'MongoDB', 'Socket.io'], 'Backend developer. I like building real-time systems and APIs.', 100);
  const priya = user('Priya Sharma', 'priya@collabxx.dev', 'demo123', 'student', tech, ['React', 'Tailwind', 'Figma'], 'Front-end and UI design.', 90);
  const arjun = user('Arjun Mehta', 'arjun@collabxx.dev', 'demo123', 'student', tech, ['Python', 'FastAPI', 'ML'], 'Data and machine learning.', 85);
  const sara = user('Sara Ali', 'sara@collabxx.dev', 'demo123', 'student', city, ['Flutter', 'Firebase'], 'Mobile developer.', 70);
  const rohan = user('Rohan Das', 'rohan@collabxx.dev', 'demo123', 'student', city, ['Java', 'Spring Boot', 'PostgreSQL'], 'Backend and databases.', 60);
  const neha = user('Neha Verma', 'neha@collabxx.dev', 'demo123', 'student', small, ['DevOps', 'Docker'], '', 40);
  const kabir = user('Kabir Rao', 'kabir@collabxx.dev', 'demo123', 'student', small, ['C++', 'DSA'], '', 38);
  const meera = user('Meera Iyer', 'meera@collabxx.dev', 'demo123', 'student', small, ['UX research'], '', 35);
  const judge = user('Dr. Anita Rao', 'judge@collabxx.dev', 'judge123', 'judge', null, ['Product', 'Architecture'], 'Industry mentor and hackathon judge.', 95);
  user('Mentor Ritu', 'mentor@collabxx.dev', 'demo123', 'mentor', city, ['Career guidance', 'System design'], 'Mentor for student teams.', 80);

  // a waitlisted applicant for the admin to approve
  const pending = db.users.insert({
    name: 'Vikram Joshi', email: 'vikram@collabxx.dev', password: hashPassword('demo123'), role: 'student', avatar: null, bio: '',
    skills: ['JavaScript'], university: null, waitlistStatus: 'pending', isActive: true, meritScore: 0, meritBreakdown: { ...blank }, createdAt: at(-2),
  });
  db.waitlist.insert({ user: pending._id, university: small._id, status: 'pending', meritScoreAtEntry: 0, adminNote: '', createdAt: at(-2) });

  for (const u of db.universities.all())
    db.universities.update(u, { currentStudentCount: db.users.count((x) => x.university === u._id) });

  // ---- projects ----
  const member = (u, role = 'member', d = -60) => ({ user: u._id, role, joinedAt: at(d) });
  const project = (owner, title, description, tags, coverColor, status, members, pendingRequests, daysAgo, isPublic = true) =>
    db.projects.insert({
      title, description, tags, coverColor, isPublic, status, owner: owner._id,
      members: [member(owner, 'owner', -daysAgo), ...members], pendingRequests: pendingRequests.map((u) => u._id), createdAt: at(-daysAgo),
    });

  const campus = project(tameem, 'Campus Connect',
    'A real-time platform that lets students find teammates, manage tasks on a Kanban board and chat with their team.',
    ['react', 'nodejs', 'socket.io', 'mongodb'], '#3B82F6', 'active', [member(priya), member(arjun)], [rohan], 45);
  const ledger = project(tameem, 'Expense Splitter API',
    'REST API in Go for splitting shared expenses between friends, with JWT auth and settlement suggestions.',
    ['go', 'rest-api', 'postgresql'], '#10B981', 'completed', [member(rohan)], [], 80);
  const study = project(priya, 'StudyBuddy',
    'Pomodoro timer and shared study rooms for remote study sessions.',
    ['react', 'firebase'], '#EC4899', 'active', [member(sara)], [], 30);
  project(arjun, 'Placement Predictor',
    'Machine learning model that estimates placement chances from academic and skills data.',
    ['python', 'ml', 'fastapi'], '#F59E0B', 'active', [], [], 20);
  project(sara, 'Campus Eats',
    'Mobile app for ordering from campus canteens with live order tracking.',
    ['flutter', 'firebase'], '#8B5CF6', 'completed', [member(rohan)], [], 75);

  // ---- tasks ----
  const task = (p, title, status, priority, assignee, order, due, description = '') =>
    db.tasks.insert({ project: p._id, title, description, status, priority, assignedTo: assignee ? assignee._id : null, dueDate: due == null ? null : at(due), order, createdBy: p.owner });
  task(campus, 'Design database schema', 'done', 'high', tameem, 0, -30, 'Users, projects, tasks, messages and files.');
  task(campus, 'JWT authentication', 'done', 'high', tameem, 1, -25);
  task(campus, 'Landing page UI', 'done', 'medium', priya, 2, -20);
  task(campus, 'Kanban drag and drop', 'doing', 'high', priya, 0, 3, 'Persist the new order with one bulk request.');
  task(campus, 'Socket.io chat with typing indicator', 'doing', 'medium', tameem, 1, 5);
  task(campus, 'File uploads for teams', 'todo', 'medium', arjun, 0, 10);
  task(campus, 'Email notifications', 'todo', 'low', null, 1, null);
  task(campus, 'Write API docs', 'todo', 'low', tameem, 2, -1);
  task(ledger, 'Settlement algorithm', 'done', 'high', tameem, 0, -60);
  task(ledger, 'PostgreSQL migrations', 'done', 'medium', rohan, 1, -58);
  task(study, 'Timer component', 'doing', 'medium', priya, 0, 4);
  task(study, 'Shared rooms', 'todo', 'high', sara, 0, 12);

  // ---- chat ----
  const chat = [
    [priya, 'Pushed the new landing page, can someone review?', -3, 9],
    [tameem, 'Looks great! I will review it after lunch.', -3, 10],
    [arjun, 'I can take the file upload task this week.', -2, 15],
    [tameem, 'Perfect. Uploads are capped at 25 MB, files are stored per project.', -2, 16],
    [priya, 'Drag and drop is almost done, reorder saves in one request now.', -1, 11],
    [tameem, 'Nice, that keeps the board fast even with lots of tasks.', -1, 12],
  ];
  for (const [u, content, d, h] of chat) db.messages.insert({ project: campus._id, sender: u._id, content, type: 'text', fileUrl: null, fileName: null, createdAt: at(d, h) });

  // ---- a shared file ----
  fs.mkdirSync(uploadsDir, { recursive: true });
  const fname = 'seed-api-notes.md';
  fs.writeFileSync(path.join(uploadsDir, fname), '# Campus Connect API notes\n\n- Auth: JWT (Bearer token)\n- Real-time: Socket.io rooms per project\n- Files: stored per project, 25 MB limit\n');
  db.files.insert({ project: campus._id, originalName: 'api-notes.md', filename: fname, url: `${basePath}/uploads/${fname}`, size: fs.statSync(path.join(uploadsDir, fname)).size, mimeType: 'text/markdown', uploadedBy: tameem._id, createdAt: at(-4) });

  // ---- hackathons ----
  const prizes = [
    { place: 1, title: '₹50,000 + internship interviews', description: 'Winning team' },
    { place: 2, title: '₹25,000', description: 'Runner-up' },
    { place: 3, title: '₹10,000', description: 'Second runner-up' },
  ];
  const hack = (title, description, status, start, end, coverColor, judges) =>
    db.hackathons.insert({
      title, description, coverColor, status, startDate: at(start), endDate: at(end), submissionDeadline: at(end, 18),
      minTeamSize: 1, maxTeamSize: 4, prizes, participatingUniversities: [tech._id, city._id], judges: judges.map((j) => j._id),
      winners: [], createdBy: admin._id, createdAt: at(start - 20),
    });
  const team = (h, name, people, hasSubmitted = false) =>
    db.teams.insert({
      hackathon: h._id, name, leader: people[0]._id,
      members: people.map((u, i) => ({ user: u._id, role: i === 0 ? 'leader' : 'member', joinedAt: h.startDate })), invites: [], hasSubmitted,
    });
  const submit = (h, t, title, description, techStack) =>
    db.submissions.insert({ hackathon: h._id, team: t._id, submittedBy: t.leader, title, description, repoUrl: 'https://github.com/', demoUrl: '', techStack, totalScore: null, submittedAt: h.submissionDeadline });
  const score = (h, s, j, innovation, technicality, presentation, impact) => {
    const total = innovation + technicality + presentation + impact;
    db.scores.insert({ hackathon: h._id, submission: s._id, judge: j._id, scores: { innovation, technicality, presentation, impact }, total, feedback: 'Solid work.' });
    db.submissions.update(s, { totalScore: total, judgeCount: 1 });
  };

  // completed, with winners
  const past = hack('CodeSprint 2026', 'A 48-hour hackathon on tools for students.', 'completed', -50, -48, '#3B82F6', [judge]);
  const t1 = team(past, 'Null Pointers', [tameem, priya], true);
  const t2 = team(past, 'Byte Club', [sara, rohan], true);
  score(past, submit(past, t1, 'AttendEase', 'Face-recognition attendance with a live dashboard.', ['Python', 'OpenCV', 'React']), judge, 9, 9, 8, 9);
  score(past, submit(past, t2, 'BusTrack', 'Live campus bus tracking.', ['Flutter', 'Node.js']), judge, 8, 7, 8, 8);
  db.hackathons.update(past, { winners: [{ place: 1, team: t1._id }, { place: 2, team: t2._id }] });

  // judging: the judge account has something to score
  const judging = hack('GreenTech Challenge', 'Build something that helps the planet.', 'judging', -6, -1, '#10B981', [judge]);
  const t3 = team(judging, 'Carbon Cutters', [arjun, rohan], true);
  const t4 = team(judging, 'Leaf It To Us', [priya, sara], true);
  submit(judging, t3, 'FootprintAI', 'Estimates your carbon footprint from receipts.', ['Python', 'FastAPI']);
  submit(judging, t4, 'ReCycle', 'Find the nearest recycling point by item.', ['React', 'Maps API']);

  // active and upcoming: students can create teams and submit
  hack('FinTech Hack Week', 'Ideas for personal finance and payments. Submissions open now.', 'active', -2, 5, '#F59E0B', [judge]);
  hack('AI for Education', 'Use AI to make learning better. Registration opens soon.', 'upcoming', 14, 16, '#8B5CF6', []);
};
