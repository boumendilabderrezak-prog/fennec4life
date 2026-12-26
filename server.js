// Serveur de mise en relation : la vidéo passe en direct entre navigateurs (WebRTC).
// Rien n'est écrit sur disque. Un live n'existe qu'en mémoire.
const express = require('express');
const app = express();
const server = require('http').createServer(app);
const io = require('socket.io')(server);
app.use(express.static(__dirname + '/public'));

const lives = new Map(); // id du diffuseur -> { id, title, viewers }
const update = () => io.emit('lives', [...lives.values()].map(l => ({ id: l.id, title: l.title, yt: l.yt, viewers: l.viewers.size })));

io.on('connection', s => {
  let watching = null;
  const leave = () => {
    const l = lives.get(watching);
    if (l && l.viewers.delete(s.id)) { io.to(l.id).emit('left', s.id); update(); }
    watching = null;
  };
  const end = () => {
    const l = lives.get(s.id);
    if (!l) return;
    l.viewers.forEach(v => io.to(v).emit('ended'));
    lives.delete(s.id); // suppression automatique
    update();
  };
  update();
  s.on('start', m => {
    const yt = /^[\w-]{11}$/.test(m?.yt) ? m.yt : null;
    lives.set(s.id, { id: s.id, title: String(m?.title || 'Live sans titre').slice(0, 60), yt, viewers: new Set() });
    update();
  });
  s.on('watch', id => {
    leave();
    const l = lives.get(id);
    if (!l) return s.emit('ended');
    watching = id; l.viewers.add(s.id);
    io.to(id).emit('viewer', s.id); update();
  });
  s.on('signal', m => {
    if (!m || !(watching === m.to || lives.get(s.id)?.viewers.has(m.to))) return;
    io.to(m.to).emit('signal', { from: s.id, data: m.data });
  });
  let last = 0; // chat relayé, jamais enregistré
  s.on('chat', m => {
    const id = lives.has(s.id) ? s.id : watching, l = lives.get(id);
    if (!l || !m?.text || Date.now() - last < 1000) return;
    last = Date.now();
    io.to([id, ...l.viewers]).emit('chat', { name: String(m.name || 'Invité').slice(0, 20), text: String(m.text).slice(0, 200) });
  });
  s.on('leave', leave);
  s.on('stop', end);
  s.on('disconnect', () => { leave(); end(); });
});
server.listen(process.env.PORT || 3000, () => console.log('fennec4life : http://localhost:' + (process.env.PORT || 3000)));
