// Socket.io-client stand-in for the hosted demo. It talks to the service worker
// over postMessage; every open tab of the demo shares one "server", so chat,
// typing indicators and presence work across tabs in real time.
(function () {
  var sw = navigator.serviceWorker;
  if (!sw) return;
  sw.startMessages && sw.startMessages();

  window.__demoIo = function (_url, opts) {
    var sid = Math.random().toString(36).slice(2) + Date.now().toString(36);
    var listeners = {};
    var rooms = {};
    var closed = false;
    var post = function (msg) {
      msg.__io = 1;
      msg.sid = sid;
      if (sw.controller) sw.controller.postMessage(msg);
    };
    var fire = function (ev, args) {
      (listeners[ev] || []).slice().forEach(function (fn) { fn.apply(null, args || []); });
    };
    var connect = function () {
      post({ type: 'connect', auth: (opts && opts.auth) || {} });
      Object.keys(rooms).forEach(function (k) { post({ type: 'emit', event: rooms[k][0], args: [rooms[k][1]] }); });
    };
    var onMessage = function (e) {
      var d = e.data;
      if (!d || !d.__io || d.sid !== sid || closed) return;
      if (d.event === '__reconnect') return connect();
      if (d.event === 'connect') socket.connected = true;
      fire(d.event, d.args);
    };
    sw.addEventListener('message', onMessage);
    var heartbeat = setInterval(function () { post({ type: 'emit', event: '__ping', args: [] }); }, 15000);
    var bye = function () { post({ type: 'disconnect' }); };
    window.addEventListener('pagehide', bye);

    var socket = {
      id: sid,
      connected: false,
      on: function (ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); return socket; },
      off: function (ev, fn) { listeners[ev] = (listeners[ev] || []).filter(function (f) { return f !== fn; }); return socket; },
      emit: function (ev) {
        var args = Array.prototype.slice.call(arguments, 1);
        var m = /^(project|hackathon):(join|leave)$/.exec(ev);
        if (m) {
          var key = m[1] + ':' + args[0];
          if (m[2] === 'join') rooms[key] = [ev, args[0]];
          else delete rooms[key];
        }
        post({ type: 'emit', event: ev, args: args });
        return socket;
      },
      disconnect: function () {
        if (closed) return socket;
        bye();
        closed = true;
        socket.connected = false;
        clearInterval(heartbeat);
        sw.removeEventListener('message', onMessage);
        window.removeEventListener('pagehide', bye);
        fire('disconnect', ['io client disconnect']);
        return socket;
      },
    };
    socket.close = socket.disconnect;
    setTimeout(connect, 0);
    return socket;
  };
})();
