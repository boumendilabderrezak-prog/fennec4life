const express = require('express'), crypto = require('crypto'), bcrypt = require('bcryptjs'), webpush = require('web-push'), { Pool } = require('pg');
if (!process.env.DATABASE_URL) { console.error('Ajoutez la variable DATABASE_URL (base PostgreSQL) sur Render.'); process.exit(1); }
const db = new Pool({ connectionString: process.env.DATABASE_URL });
db.on('error', e => console.error(e.message));
const q = async (sql, v) => (await db.query(sql, v)).rows;
const app = express(), server = require('http').createServer(app), io = require('socket.io')(server, { maxHttpBufferSize: 3e5 });
app.set('trust proxy', 1);
app.use(express.json({ limit: '200kb' }));
app.use(express.static(__dirname + '/Public', { dotfiles: 'allow' }));

const lives = new Map(); // en mémoire seulement : un live terminé disparaît
const image = (s, max) => typeof s === 'string' && s.length < max && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(s) ? s : '';
const userOf = async t => t ? (await q('select u.id,u.username,u.bio,u.avatar from sessions s join users u on u.id=s.uid where token=$1', [String(t)]))[0] : null;
const route = (method, path, auth, fn) => app[method]('/api/' + path, async (req, res) => {
  try {
    req.user = await userOf(req.headers.authorization);
    if (auth && !req.user) return res.status(401).json({ error: 'Connectez-vous.' });
    res.json(await fn(req) || { ok: true });
  } catch (e) {
    if (!e.public) console.error(e);
    res.status(400).json({ error: e.public ? e.message : 'Erreur du serveur.' });
  }
});
const fail = m => { throw Object.assign(new Error(m), { public: true }); };

const tries = new Map();
setInterval(() => tries.clear(), 600000);
function limit(req) { const n = (tries.get(req.ip) || 0) + 1; tries.set(req.ip, n); if (n > 20) fail('Trop d’essais. Réessayez dans 10 minutes.'); }
async function session(id) {
  const token = crypto.randomBytes(32).toString('hex');
  await q('insert into sessions values($1,$2)', [token, id]);
  return { token, user: await userOf(token) };
}
route('post', 'register', false, async req => {
  limit(req);
  const name = String(req.body.username || '').toLowerCase().replace(/^@/, ''), pass = String(req.body.password || '');
  if (!/^[a-z0-9_.]{3,20}$/.test(name)) fail('Nom : 3 à 20 caractères (lettres, chiffres, _ ou .).');
  if (pass.length < 8) fail('Mot de passe : 8 caractères minimum.');
  // vérification avant insertion, pour ne pas sauter de numéro #
  if ((await q('select 1 from users where username=$1', [name])).length) fail('Ce nom est déjà pris.');
  const [u] = await q('insert into users(username,pass) values($1,$2) returning id', [name, await bcrypt.hash(pass, 10)]);
  return session(u.id);
});
route('post', 'login', false, async req => {
  limit(req);
  const [u] = await q('select id,pass from users where username=$1', [String(req.body.username || '').toLowerCase().replace(/^@/, '')]);
  if (!u || !await bcrypt.compare(String(req.body.password || ''), u.pass)) fail('Nom ou mot de passe incorrect.');
  return session(u.id);
});
route('get', 'me', true, async req => req.user);
route('post', 'me', true, async req => {
  const avatar = image(req.body.avatar, 80000) || req.user.avatar;
  await q('update users set bio=$1,avatar=$2 where id=$3', [String(req.body.bio || '').slice(0, 160), avatar, req.user.id]);
});
route('post', 'logout', true, async req => {
  await q('delete from pushes where endpoint=$1 and uid=$2', [String(req.body.endpoint || ''), req.user.id]);
  await q('delete from sessions where token=$1', [req.headers.authorization]);
});
async function check(req) {
  limit(req);
  const [u] = await q('select pass from users where id=$1', [req.user.id]);
  if (!await bcrypt.compare(String(req.body.old || ''), u.pass)) fail('Nom ou mot de passe incorrect.');
}
route('post', 'password', true, async req => {
  await check(req);
  const pass = String(req.body.pass || '');
  if (pass.length < 8) fail('Mot de passe (8 caractères minimum)');
  await q('update users set pass=$1 where id=$2', [await bcrypt.hash(pass, 10), req.user.id]);
  await q('delete from sessions where uid=$1 and token<>$2', [req.user.id, req.headers.authorization]);
});
route('post', 'delete', true, async req => {
  await check(req);
  const id = req.user.id;
  for (const sql of ['delete from sessions where uid=$1', 'delete from pushes where uid=$1', 'delete from follows where uid=$1 or target=$1', 'delete from users where id=$1']) await q(sql, [id]);
  for (const s of await io.in('u' + id).fetchSockets()) s.disconnect(true);
});
route('get', 'search', false, async req => {
  const s = String(req.query.q || '').toLowerCase().trim();
  if (/^#\d{1,9}$/.test(s)) return q('select id,username,avatar from users where id=$1', [+s.slice(1)]);
  return q('select id,username,avatar from users where username like $1 order by id limit 20', ['%' + s.replace(/[^a-z0-9_.]/g, '') + '%']);
});
route('get', 'user/:id', false, async req => {
  const id = parseInt(req.params.id) || 0;
  const [u] = await q('select id,username,bio,avatar,(select count(*)::int from follows where target=$1) followers from users where id=$1', [id]);
  if (!u) fail('Compte introuvable.');
  u.following = !!req.user && (await q('select 1 from follows where uid=$1 and target=$2', [req.user.id, id])).length > 0;
  return u;
});
route('post', 'follow/:id', true, async req => {
  const id = parseInt(req.params.id) || 0;
  if (id === req.user.id) fail('Vous ne pouvez pas vous suivre.');
  if (req.body.on) await q('insert into follows select $1,id from users where id=$2 on conflict do nothing', [req.user.id, id]);
  else await q('delete from follows where uid=$1 and target=$2', [req.user.id, id]);
});
route('get', 'following', true, req => q('select u.id,u.username,u.avatar from follows f join users u on u.id=f.target where f.uid=$1 order by u.username', [req.user.id]));
let publicKey = '';
route('get', 'key', false, async () => ({ key: publicKey }));
route('post', 'push', true, async req => {
  const sub = req.body.sub, url = new URL(String(sub?.endpoint));
  if (url.protocol !== 'https:' || !/(^|\.)(fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com)$/.test(url.hostname)) fail('Notifications non prises en charge.');
  await q('insert into pushes values($1,$2,$3) on conflict(endpoint) do update set uid=$2,sub=$3', [sub.endpoint, req.user.id, JSON.stringify(sub)]);
});

const list = () => [...lives.values()].map(({ viewers, ...l }) => ({ ...l, viewers: viewers.size }));
const update = () => io.emit('lives', list());
async function notify(l) {
  const followers = await q('select uid from follows where target=$1', [l.uid]);
  followers.forEach(f => io.to('u' + f.uid).emit('notify', `@${l.username} est en live : ${l.title}`));
  const subs = await q('select p.endpoint,p.sub from pushes p join follows f on f.uid=p.uid where f.target=$1', [l.uid]);
  for (const s of subs) webpush.sendNotification(JSON.parse(s.sub), JSON.stringify({ title: `🔴 @${l.username} est en live`, body: l.title }))
    .catch(e => { if (e.statusCode === 404 || e.statusCode === 410) q('delete from pushes where endpoint=$1', [s.endpoint]).catch(() => {}); });
}
const notified = new Map();
io.use(async (s, next) => { try { s.user = await userOf(s.handshake.auth.token); next(); } catch (e) { next(e); } });
io.on('connection', s => {
  let watching = null, last = 0;
  if (s.user) s.join('u' + s.user.id);
  const leave = () => {
    const l = lives.get(watching);
    if (l && l.viewers.delete(s.id)) { io.to(l.id).emit('left', s.id); update(); }
    watching = null;
  };
  const end = () => {
    const l = lives.get(s.id);
    if (!l) return;
    l.viewers.forEach(v => io.to(v).emit('ended'));
    lives.delete(s.id); update();
  };
  s.emit('lives', list());
  s.on('start', m => {
    if (!s.user) return;
    const type = ['cam', 'yt', 'twitch', 'kick'].includes(m?.type) ? m.type : 'cam';
    const ref = type === 'cam' ? '' : String(m?.ref || '');
    if (type !== 'cam' && !/^[\w-]{3,30}$/.test(ref)) return;
    const l = { id: s.id, uid: s.user.id, username: s.user.username, title: String(m?.title || 'Live sans titre').slice(0, 60), type, ref, thumb: image(m?.thumb, 90000), viewers: new Set() };
    lives.set(s.id, l); update();
    if (Date.now() - (notified.get(l.uid) || 0) > 600000) { notified.set(l.uid, Date.now()); notify(l).catch(console.error); }
  });
  s.on('watch', id => {
    leave();
    const l = lives.get(id);
    if (!l) return s.emit('ended');
    watching = id; l.viewers.add(s.id);
    if (l.type === 'cam') io.to(id).emit('viewer', s.id);
    update();
  });
  s.on('signal', m => {
    if (!m || !(watching === m.to || lives.get(s.id)?.viewers.has(m.to))) return;
    io.to(m.to).emit('signal', { from: s.id, data: m.data });
  });
  s.on('chat', text => {
    const id = lives.has(s.id) ? s.id : watching, l = lives.get(id);
    if (!s.user || !l || !text || Date.now() - last < 1000) return;
    last = Date.now();
    io.to([id, ...l.viewers]).emit('chat', { name: '@' + s.user.username, text: String(text).slice(0, 200) });
  });
  s.on('leave', leave);
  s.on('stop', end);
  s.on('disconnect', () => { leave(); end(); });
});

(async () => {
  await q(`create table if not exists users(id serial primary key, username text unique not null, pass text not null, bio text not null default '', avatar text not null default '');
    create table if not exists sessions(token text primary key, uid int not null);
    create table if not exists follows(uid int, target int, primary key(uid,target));
    create table if not exists pushes(endpoint text primary key, uid int not null, sub text not null);
    create table if not exists conf(k text primary key, v text not null)`);
  await q("insert into conf values('vapid',$1) on conflict do nothing", [JSON.stringify(webpush.generateVAPIDKeys())]);
  const keys = JSON.parse((await q("select v from conf where k='vapid'"))[0].v);
  publicKey = keys.publicKey;
  webpush.setVapidDetails(process.env.RENDER_EXTERNAL_URL || 'https://fennec4life.onrender.com', keys.publicKey, keys.privateKey);
  server.listen(process.env.PORT || 3000, () => console.log('fennec4life prêt'));
})().catch(e => { console.error(e); process.exit(1); });
