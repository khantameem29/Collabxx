// Real-time layer (Socket.io): project chat, typing indicators, online presence
// and live hackathon updates.
module.exports = function attachRealtime(io, { db, verify, popMessage, isMember }) {
  const online = new Map(); // userId -> number of open connections

  io.use((socket, next) => {
    const body = verify(socket.handshake.auth?.token);
    const user = body && db.users.byId(body.id);
    if (!user || user.isActive === false) return next(new Error('Not authorized'));
    socket.data.userId = user._id;
    next();
  });

  io.on('connection', (socket) => {
    const uid = socket.data.userId;
    const me = () => db.users.byId(uid);
    socket.join(`user:${uid}`);
    online.set(uid, (online.get(uid) || 0) + 1);
    if (online.get(uid) === 1) socket.broadcast.emit('user:online', { userId: uid });

    socket.on('users:online', () => socket.emit('users:online', [...online.keys()]));

    socket.on('project:join', (projectId) => {
      const p = db.projects.byId(projectId);
      if (p && isMember(p, uid)) socket.join(`project:${p._id}`);
    });
    socket.on('project:leave', (projectId) => socket.leave(`project:${projectId}`));
    socket.on('hackathon:join', (id) => db.hackathons.byId(id) && socket.join(`hackathon:${id}`));
    socket.on('hackathon:leave', (id) => socket.leave(`hackathon:${id}`));

    socket.on('message:send', (payload = {}) => {
      const { projectId, content, type = 'text', fileUrl = null, fileName = null } = payload;
      const p = db.projects.byId(projectId);
      const text = String(content || '').trim();
      if (!p || !isMember(p, uid) || (!text && !fileUrl)) return;
      const msg = db.messages.insert({
        project: p._id,
        sender: uid,
        content: text.slice(0, 5000),
        type: ['text', 'file', 'image'].includes(type) ? type : 'text',
        fileUrl,
        fileName,
      });
      io.to(`project:${p._id}`).emit('message:new', popMessage(msg));
    });

    socket.on('typing:start', ({ projectId } = {}) => {
      const u = me();
      if (u) socket.to(`project:${projectId}`).emit('typing:start', { userId: uid, userName: u.name, avatar: u.avatar });
    });
    socket.on('typing:stop', ({ projectId } = {}) => socket.to(`project:${projectId}`).emit('typing:stop', { userId: uid }));

    socket.on('disconnect', () => {
      const n = (online.get(uid) || 1) - 1;
      if (n <= 0) {
        online.delete(uid);
        io.emit('user:offline', { userId: uid });
      } else online.set(uid, n);
    });
  });
};
