const $ = id => document.getElementById(id);
let token = localStorage.getItem('token') || '', me = null, lives = [], view = 'home', stream = null, live = false, peers = {};
const socket = io({ auth: cb => cb({ token }) });
const config = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };

function el(tag, props = {}, ...kids) { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; }
function toast(t) { $('toast').textContent = T(t); $('toast').hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => $('toast').hidden = true, 4000); }
async function api(path, body) {
  const r = await fetch('/api/' + path, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', Authorization: token }, body: body && JSON.stringify(body) });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error);
  return data;
}
async function shrink(file, w, h) {
  if (!file) return '';
  const img = await createImageBitmap(file), c = el('canvas', { width: w, height: h }), k = Math.max(w / img.width, h / img.height);
  c.getContext('2d').drawImage(img, (w - img.width * k) / 2, (h - img.height * k) / 2, img.width * k, img.height * k);
  return c.toDataURL('image/jpeg', .75);
}
const avatar = (u, cls = 'av') => el('img', { className: cls, src: u.avatar || 'icon-192.png', alt: '' });
const userRow = u => el('button', { className: 'row', onclick: () => profile(u.id) }, avatar(u), el('span', {}, `@${u.username} #${u.id}` + (lives.some(l => l.uid === u.id) ? ' 🔴' : '')));
const card = l => el('button', { className: 'card', onclick: () => watch(l) },
  el('img', { src: l.thumb || (l.type === 'yt' ? `https://i.ytimg.com/vi/${l.ref}/hqdefault.jpg` : 'logo.png'), alt: '' }),
  el('div', {}, el('b', {}, '🔴 ' + l.title), el('br'), `@${l.username}` + (l.type === 'cam' ? ` · ${l.viewers} 👁` : ` · ${l.type === 'yt' ? 'YouTube' : l.type}`)));
function field(label, props, tag = 'input') { const input = el(tag, props); return [el('label', {}, label, input), input]; }
function show(...nodes) { $('view').replaceChildren(...nodes); }
function open(v) {
  view = v;
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
  views[v]().catch(e => toast(e.message));
}
const views = {
  async home() {
    const others = lives.filter(l => l.id !== socket.id);
    show(el('h2', {}, T('En direct')), others.length ? el('div', { className: 'grid' }, ...others.map(card)) : el('p', {}, T('Aucun live pour le moment.')));
  },
  async subs() {
    if (!me) return open('profile');
    const list = await api('following');
    if (view !== 'subs') return;
    const btn = el('button', { className: 'go', textContent: T('Activer les notifications'), onclick: () => enablePush().catch(e => toast(e.message)) });
    show(el('h2', {}, T('Abonnements')), btn, el('p'), ...(list.length ? list.map(userRow) : [el('p', {}, T('Vous ne suivez personne.'))]));
  },
  async search() {
    const out = el('div'), input = el('input', { placeholder: '@nom ou #numéro' });
    let n = 0;
    input.oninput = async () => {
      const mine = ++n, list = await api('search?q=' + encodeURIComponent(input.value.replace('@', '')));
      if (mine === n) out.replaceChildren(...list.map(userRow));
    };
    show(el('div', { className: 'col' }, el('h2', {}, T('Recherche')), input, out)); input.oninput();
  },
  async profile() {
    if (!me) {
      const [a, user] = field(T('Nom de compte (@)'), { autocomplete: 'username', maxLength: 21 });
      const [b, pass] = field(T('Mot de passe (8 caractères minimum)'), { type: 'password' });
      const send = path => async () => {
        try { const r = await api(path, { username: user.value, password: pass.value }); localStorage.setItem('token', r.token); location.reload(); }
        catch (e) { toast(e.message); }
      };
      return show(el('div', { className: 'col' }, el('h2', {}, T('Votre compte')), el('button', { textContent: '⚙️ ' + T('Paramètres'), onclick: () => open('settings') }), a, b,
        el('button', { className: 'go', textContent: T('Se connecter'), onclick: send('login') }),
        el('button', { textContent: T('Créer un compte'), onclick: send('register') })));
    }
    const [a, file] = field(T('Photo de profil'), { type: 'file', accept: 'image/*' });
    const [b, bio] = field('Bio', { value: me.bio, maxLength: 160, rows: 3 }, 'textarea');
    show(el('div', { className: 'col center' }, avatar(me, 'av big'), el('h2', {}, `@${me.username} #${me.id}`), el('button', { textContent: '⚙️ ' + T('Paramètres'), onclick: () => open('settings') }), a, b,
      el('button', { className: 'go', textContent: T('Enregistrer'), onclick: async () => {
        try { await api('me', { bio: bio.value, avatar: await shrink(file.files[0], 160, 160) }); me = await api('me'); toast(T('Profil enregistré')); open('profile'); }
        catch (e) { toast(e.message); }
      } }),
      el('button', { className: 'stop', textContent: T('Se déconnecter'), onclick: async () => {
        const sub = await (await navigator.serviceWorker?.getRegistration())?.pushManager.getSubscription();
        await api('logout', { endpoint: sub?.endpoint }).catch(() => {});
        localStorage.removeItem('token'); location.reload();
      } })));
  },
  async settings() {
    const [a, sel] = field(T('Langue'), {}, 'select');
    LANGS.forEach(([v, t]) => sel.add(new Option(t, v, false, v === lang)));
    sel.onchange = () => { localStorage.setItem('lang', sel.value); location.reload(); };
    const toggle = (text, key) => el('label', { className: 'row' }, el('input', { type: 'checkbox', checked: localStorage.getItem(key) === '1', onchange: e => { localStorage.setItem(key, e.target.checked ? '1' : ''); prefs(); } }), T(text));
    const intro = el('label', { className: 'row' }, el('input', { type: 'checkbox', checked: localStorage.getItem('noIntro') !== '1', onchange: e => localStorage.setItem('noIntro', e.target.checked ? '' : '1') }), T('Afficher l’intro'));
    const box = el('div', { className: 'col' }, el('h2', {}, T('Paramètres')), a, intro, toggle('Masquer le chat', 'noChat'));
    if (me) {
      const [b, old] = field(T('Mot de passe actuel'), { type: 'password' });
      const [c, pass] = field(T('Nouveau mot de passe'), { type: 'password' });
      let sure = false;
      box.append(el('button', { textContent: T('Activer les notifications'), onclick: () => enablePush().catch(e => toast(e.message)) }), b, c,
        el('button', { className: 'go', textContent: T('Changer le mot de passe'), onclick: () => api('password', { old: old.value, pass: pass.value }).then(() => toast('Mot de passe modifié')).catch(e => toast(e.message)) }),
        el('button', { className: 'stop', textContent: T('Supprimer mon compte'), onclick: e => {
          if (!sure) { sure = true; e.target.textContent = T('Appuyez encore pour confirmer'); return; }
          api('delete', { old: old.value }).then(() => { localStorage.removeItem('token'); location.reload(); }).catch(err => toast(err.message));
        } }));
    }
    box.append(el('p', {}, T('À propos : les lives ne sont pas enregistrés par l’application.')));
    show(box);
  },
  async go() {
    if (!me) return open('profile');
    const [a, title] = field(T('Titre du live'), { maxLength: 60 });
    const [b, mode] = field(T('Source'), {}, 'select');
    [['cam', T('Caméra')], ['screen', T('Écran (PC)')], ['yt', 'YouTube'], ['twitch', 'Twitch'], ['kick', 'Kick']].forEach(([v, t]) => mode.add(new Option(t, v)));
    const [c, ref] = field(T('Lien ou nom de chaîne'), {});
    c.hidden = true; mode.onchange = () => c.hidden = ['cam', 'screen'].includes(mode.value);
    const [d, thumb] = field(T('Miniature (facultatif)'), { type: 'file', accept: 'image/*' });
    show(el('div', { className: 'col' }, el('h2', {}, T('Lancer un live')), a, b, c, d,
      el('button', { className: 'go', textContent: T('Démarrer'), onclick: () => start(mode.value, title.value, ref.value.trim(), thumb.files[0]).catch(() => toast('Impossible de démarrer (caméra ou image refusée).')) })));
  }
};
async function profile(id) {
  view = 'user';
  const u = await api('user/' + id), mine = lives.find(l => l.uid === u.id);
  const follow = el('button', { className: u.following ? '' : 'go', textContent: u.following ? T('Abonné ✓') : T('Suivre'), onclick: async () => {
    if (!me) return open('profile');
    await api('follow/' + id, { on: !u.following }); profile(id);
  } });
  show(el('div', { className: 'col center' }, avatar(u, 'av big'), el('h2', {}, `@${u.username} #${u.id}`), el('p', {}, u.bio), el('p', {}, `${u.followers} ${T(T('abonnés'))}`),
    ...(me?.id === u.id ? [] : [follow]), ...(mine ? [card(mine)] : [])));
}

function room(on, status, button) {
  $('room').hidden = !on; $('view').hidden = $('nav').hidden = on;
  if (on) { $('log').replaceChildren(); $('status').textContent = status; $('quit').textContent = button; }
}
function player(type, ref, muted) {
  if (type === 'cam' || type === 'screen') {
    const v = el('video', { autoplay: true, playsInline: true, controls: true, muted });
    $('stage').replaceChildren(v); return v;
  }
  const src = type === 'yt' ? `https://www.youtube.com/embed/${ref}?autoplay=1&playsinline=1`
    : type === 'twitch' ? `https://player.twitch.tv/?channel=${ref}&parent=${location.hostname}`
    : `https://player.kick.com/${ref}`;
  const f = el('iframe', { src, allow: 'autoplay; fullscreen; encrypted-media', allowFullscreen: true, referrerPolicy: 'strict-origin-when-cross-origin' });
  $('stage').replaceChildren(f);
}
async function start(mode, title, text, file) {
  let type = mode, ref = '';
  if (mode === 'yt') ref = text.match(/(?:v=|youtu\.be\/|live\/|embed\/)([\w-]{11})/)?.[1];
  if (mode === 'twitch' || mode === 'kick') ref = text.replace(/\/+$/, '').split('/').pop().replace('@', '');
  if (ref === undefined || (['yt', 'twitch', 'kick'].includes(mode) && !/^[\w-]{3,30}$/.test(ref))) return toast(T('Lien ou nom de chaîne invalide.'));
  const thumb = await shrink(file, 480, 270);
  if (mode === 'cam' || mode === 'screen') {
    stream = mode === 'screen' ? await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true })
      : await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
    type = 'cam';
  }
  live = true; room(true, T('🔴 Vous êtes en direct'), T('Terminer le live'));
  const v = player(type, ref, true);
  if (stream) { v.srcObject = stream; stream.getVideoTracks()[0].onended = () => $('quit').click(); }
  socket.emit('start', { title, type, ref, thumb });
}
function watch(l) {
  room(true, `${l.title} — @${l.username}`, T('Quitter'));
  player(l.type, l.ref, false);
  socket.emit('watch', l.id);
}
function home() {
  Object.keys(peers).forEach(close);
  stream?.getTracks().forEach(t => t.stop()); stream = null; live = false;
  $('stage').replaceChildren(); room(false); open('home');
}
async function enablePush() {
  if (!('PushManager' in window) || await Notification.requestPermission() !== 'granted') return toast('Notifications refusées ou non disponibles.');
  const reg = await navigator.serviceWorker.ready, { key } = await api('key');
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await api('push', { sub }); toast('Notifications activées');
}
function close(id) { peers[id]?.close(); delete peers[id]; }
function peer(id) {
  const p = peers[id] = new RTCPeerConnection(config);
  p.onicecandidate = e => e.candidate && socket.emit('signal', { to: id, data: { ice: e.candidate } });
  p.ontrack = e => { const v = document.querySelector('#stage video'); if (v) v.srcObject = e.streams[0]; };
  return p;
}
socket.on('viewer', async id => {
  if (!stream) return;
  const p = peer(id);
  stream.getTracks().forEach(t => p.addTrack(t, stream));
  await p.setLocalDescription(await p.createOffer());
  socket.emit('signal', { to: id, data: { sdp: p.localDescription } });
});
socket.on('signal', async ({ from, data }) => {
  const p = peers[from] || peer(from);
  if (data.ice) return p.addIceCandidate(data.ice).catch(() => {});
  await p.setRemoteDescription(data.sdp);
  if (data.sdp.type === 'offer') {
    await p.setLocalDescription(await p.createAnswer());
    socket.emit('signal', { to: from, data: { sdp: p.localDescription } });
  }
});
socket.on('left', close);
socket.on('lives', l => { lives = l; if (view === 'home') open('home'); });
socket.on('notify', toast);
socket.on('chat', m => { $('log').append(el('p', {}, el('b', {}, m.name + ' : '), m.text)); $('log').scrollTop = $('log').scrollHeight; });
socket.on('ended', () => { home(); toast(T('Ce live est terminé.')); });
socket.on('disconnect', () => { if (!$('room').hidden) { home(); toast(T('Connexion perdue.')); } });
$('quit').onclick = () => { socket.emit(live ? 'stop' : 'leave'); home(); };
$('chat').onsubmit = e => { e.preventDefault(); if (!me) return toast(T('Connectez-vous pour écrire.')); socket.emit('chat', $('msg').value); $('msg').value = ''; };
document.querySelectorAll('nav button').forEach(b => b.onclick = () => open(b.dataset.v));

navigator.serviceWorker?.register('sw.js');
(async () => { if (token) try { me = await api('me'); } catch { token = ''; localStorage.removeItem('token'); } open('home'); })();
function prefs() { document.body.classList.toggle('nochat', localStorage.getItem('noChat') === '1'); }
prefs();
document.querySelectorAll('nav small').forEach((s, i) => s.textContent = T(['Accueil', 'Abonnements', 'Recherche', 'Profil'][i]));
if (localStorage.getItem('noIntro') === '1') $('intro').remove();
else { $('intro').onclick = () => $('intro').remove(); setTimeout(() => $('intro')?.remove(), 3000); }
