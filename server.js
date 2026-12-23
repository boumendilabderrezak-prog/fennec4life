// Serveur de mise en relation : la vidéo passe en direct entre navigateurs (WebRTC).
// Rien n'est écrit sur disque. Un live n'existe qu'en mémoire.
const express = require('express');
const app = express();
const server = require('http').createServer(app);
const io = require('socket.io')(server);
app.use(express.static(__dirname + '/public'));

const lives = new Map(); // id du diffuseur -> { id, title, viewers }
const update = () => io.emit('lives', [...lives.values()].map(l => ({ id: l.id, title: l.title, viewers: l.viewers.size })));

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
  s.on('start', title => {
    lives.set(s.id, { id: s.id, title: String(title || 'Live sans titre').slice(0, 60), viewers: new Set() });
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
  s.on('leave', leave);
  s.on('stop', end);
  s.on('disconnect', () => { leave(); end(); });
});
server.listen(process.env.PORT || 3000, () => console.log('fennec4life : http://localhost:' + (process.env.PORT || 3000)));
