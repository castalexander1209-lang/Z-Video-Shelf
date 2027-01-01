'use strict';
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e };
const btn = (text, fn, cls = 'btn', label) => { const b = el('button', cls, text); b.type = 'button'; b.onclick = fn; if (label) { b.setAttribute('aria-label', label); b.title = label } return b };

let S = { items: [], playlists: [], layouts: [], folders: [], settings: {}, jobs: {}, tools: {} };
let photos = [], view = 'all', shown = 0, selecting = false, dragging = null, lastSig = '', timer, anyOn = false, anyLoud = false;
const open = new Set(), picked = new Set();
const PAGE = 120;

/* The profile this window is for. Other windows can be for another one at the same time. */
let prof = null; try { prof = sessionStorage.getItem('profile') } catch { }
const profileHeader = () => prof === null ? {} : { 'X-Profile': prof || 'main' };
function setProf(id) { prof = id; try { sessionStorage.setItem('profile', id) } catch { } }
async function api(name, body = {}) {
  let r;
  try { r = await fetch('/api/' + name, { method: 'POST', headers: { 'Content-Type': 'application/json', ...profileHeader() }, body: JSON.stringify(body) }) }
  catch { throw Error('Z Video Shelf has stopped. Close this window and start it again.') }
  const d = await r.json();
  if (r.status === 401) { location.reload(); throw Error('Locked') }
  if (!r.ok) throw Error(d.error || 'Something went wrong.');
  return d;
}
const act = async (name, body) => { try { const d = await api(name, body); await refresh(); tell('changed'); return d } catch (e) { toast(e.message) } };

async function refresh() {
  clearTimeout(timer);
  const was = S?.profile; S = await api('state'); if (prof !== S.profile) setProf(S.profile); if (was !== undefined && was !== S.profile) leaveProfile(was); if (!$('setDlg').open) paint(S.settings.theme); document.documentElement.style.setProperty('--round', (S.settings.corners || 0) + 'px');
  const jobs = Object.values(S.jobs);
  const sig = JSON.stringify([S.shelf, S.photoEdits, S.profile, S.profiles, S.settings.showAll, S.items, S.playlists, S.layouts, S.folders, S.tools.ready, Object.entries(S.jobs).map(([k, j]) => [k, j.state])]);
  if (sig !== lastSig && !dragging) { lastSig = sig; draw() }
  document.querySelectorAll('[data-job]').forEach(e => { const j = S.jobs[e.dataset.job]; if (j && j.state === 'running') e.textContent = working(e.dataset.job, j) });
  if ($('setDlg').open) { drawTools(); drawPhone() } makePictures();
  everyPanel().forEach(p => { dress(p); const m = p.screen.querySelector('video'), v = item(p.ref.slice(2)); if (m && v) m.loop = loops(p, v) });
  if (S.tools.busy || S.phone?.busy || jobs.some(j => j.state !== 'error') || S.items.some(v => v.status === 'pending'))
    timer = setTimeout(() => refresh().catch(e => toast(e.message)), 1000);
}

/* ---------- profiles ---------- */
/* Another profile is another library. Every window puts away what it had open from the one being left, and brings back
   what it had open the last time in the other: the players where they were, the section, and how far down it was. */
const parked = new Map();
async function leaveProfile(was) {
  parked.set(was, { panels: panels.map(packed), view, places: new Map(places).set(view, { top: $('library').scrollTop, shown, search: $('search').value }), lastSource, openedLayout, arranged, fitting: { ...fitting, main: null }, slots, slot });
  dragging = null; closeHere(); closeClipper(); for (const d of ['viewer', 'editDlg']) if ($(d).open) $(d).close(); [...panels].forEach(closePanel);
  const now = S.profile, k = parked.get(now); setSelecting(false); tried.clear(); photos = []; places.clear(); k?.places.forEach((v, n) => places.set(n, v));
  lastSource = k?.lastSource || ''; if (k) view = k.view.startsWith('pl:') && !S.playlists.some(p => 'pl:' + p.id === k.view) ? 'all' : k.view; else if (view !== 'work') view = 'all';
  slots = k?.slots || []; slot = k?.slot || { state: null }; if (stayOnPage) { view = 'work'; stayOnPage = false }
  const at = places.get(view) || { top: 0, shown: PAGE, search: '' }; shown = at.shown; $('search').value = view === 'work' ? '' : at.search;
  await rescan(); if (S.profile !== now || !k) return;
  if (k.panels.length && !panels.length) { loadPanels(k.panels); arranged = k.arranged; fitting = k.fitting; openedLayout = k.openedLayout; if (!arranged) tile(); drawTop(); drawSide() }
  if (view !== 'work') $('library').scrollTop = at.top;
}
async function useProfile(body, stay) {
  try {
    stayOnPage = !!stay && body.id !== S.profile;
    const known = parked.has(body.id), r = await api('profile', body); setProf(r.id); await refresh(); tell('changed');
    tell('profile', { id: r.id }); if (view === 'work' && !known && !stay) go('all'); // the other windows of this page come along
  } catch (e) { toast(e.message) }
}
const profileName = id => S.profiles.find(p => p.id === id)?.name || '';
/* Things from a window of another profile are copied into this one. Gives back what they are called here. */
async function bring(refs) {
  refs = refs.filter(r => typeof r === 'string'); if (refs.every(thing)) return refs; await refresh(); const away = refs.filter(r => !thing(r)); if (!away.length) return refs;
  const r = await api('adopt', { refs: away }); await refresh(); if (!refs.every(x => thing(r.places[x] || x))) photos = (await api('scan')).photos; tell('changed');
  const n = r.copied.length; if (n) setTimeout(() => toast((n === 1 ? 'Copied' : n + ' copied') + ' to “' + profileName(S.profile) + '”', 'Move instead', async () => {
    try { for (const id of r.copied) await api('delete', { id }); tell('changed'); toast('Moved out of “' + r.from + '”') } catch (e) { toast(e.message) } }), 900);
  return refs.map(x => r.places[x] || x).filter(thing);
}
const FROM = 'application/x-zvs-from-', foreign = e => e.dataTransfer.types.some(t => t.startsWith(FROM) && t !== FROM + (S.profile || 'main'));
const otherProfiles = () => S.profiles.filter(p => p.id !== S.profile);
function profileMenu(at) {
  const now = S.profiles.find(p => p.id === S.profile), others = otherProfiles();
  menu(at, [others.length && 'Switch to', ...others.map(p => [p.name, () => useProfile({ id: p.id })]), others.length && 'Open in a second window', ...others.map(p => [p.name, () => newWindow([], { profile: p.id, home: true })]), 'Profiles',
    ['New profile…', async () => { const n = await ask('New profile', 'It starts empty, with its own videos, playlists, tags and saved pages. “' + now.name + '” stays as it is.', '', [['Create']]); if (n) useProfile({ do: 'new', name: n }) }],
    ['Rename “' + now.name + '”…', async () => { const n = await ask('Rename profile', '', now.name, [['Save']]); if (n) act('profile', { do: 'rename', id: now.id, name: n }) }],
    ...others.map(p => ['Delete “' + p.name + '”…', async () => { if (await ask('Delete “' + p.name + '”?', 'Only a profile with nothing in its library can be deleted.', null, [['Delete', true]])) act('profile', { do: 'delete', id: p.id }) }])]);
}
const moveMenu = (at, ids, done) => menu(at, ['Move to', ...otherProfiles().map(p => [p.name, async () => { if (await act('profile', { do: 'move', id: p.id, ids })) { toast('Moved to ' + p.name); done?.() } }])]);

/* ---------- opening without the page ---------- */
/* One player over the library. It is a panel like those on the page, but on its own and always as large as fits. */
let quick = null;
const everyPanel = () => quick ? [...panels, quick] : panels;
const openItem = (t, list) => t.img ? openViewer(t.ref, list) : S.settings.open === 'here' ? openHere(t.ref, list) : play([t.ref]);
function openHere(ref, list) {
  closeHere(); const refs = list.filter(t => !t.img).map(t => t.ref), d = $('quick');
  const p = quick = { ref, solo: true, queue: refs, i: refs.indexOf(ref), time: 0, paused: false, rate: 1, ratio: 16 / 9, x: .3, y: .3, w: .4, h: .4 };
  p.el = el('section', 'panel solo'); p.bar = el('div', 'bar'); p.screen = el('div', 'screen'); p.el.append(p.screen, p.bar);
  p.el.onclick = e => { if (!e.target.closest('button,input,.ctl,.bar,.msg,.xnote')) tap(p) };
  p.el.onpointerleave = () => { p.el.classList.remove('live'); if (document.activeElement?.tagName === 'IFRAME') d.focus() };
  d.prepend(p.el); d.showModal(); d.focus(); fitHere(); show(p);
}
function closeHere() { const p = quick; if (!p) return; quick = null; clearTimeout(p.timer); clearTimeout(p.check); p.dead = true; if (clipper?.p === p) closeClipper(); p.el.remove(); if ($('quick').open) $('quick').close() }
function fitHere() {
  const p = quick; if (!p) return; const W = innerWidth * .94, H = innerHeight * .92, w = p.ratio ? Math.min(W, H * p.ratio) : Math.min(W, 640), h = p.ratio ? w / p.ratio : H;
  Object.assign(p.el.style, { width: w + 'px', height: h + 'px' }); p.el.classList.toggle('small', w < 330);
}
addEventListener('resize', fitHere);
$('quick').onclose = closeHere; $('quick').onclick = e => { if (e.target === $('quick')) closeHere() };
$('quick').onkeydown = e => {
  if (!quick || e.target.matches('input:not([type=range]),textarea,select')) return;
  if (e.key === ' ' && !e.target.matches('button:focus-visible')) { e.preventDefault(); if (!e.repeat) tap(quick) }
  if (!e.target.matches('input') && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); step(quick, e.key === 'ArrowLeft' ? -1 : 1) }
};

/* ---------- several windows ---------- */
/* A page can cover several windows, called its screens. Every window shares one library, and players can be
   dragged from one window to another. */
const channel = new BroadcastChannel('zvs'), me = crypto.randomUUID(), peers = new Map();
let started = false, mine = { n: 0, group: crypto.randomUUID(), part: 0 };
const tell = (what, extra) => channel.postMessage({ what, from: me, ...mine, profile: prof, view: viewport(), dpr: devicePixelRatio, on: anyOn, loud: anyLoud, ...extra });
const team = () => [{ id: me, ...mine }, ...[...peers].map(([id, p]) => ({ id, ...p })).filter(p => p.group === mine.group)].sort((a, b) => a.part - b.part);
const workName = p => { const all = [...peers.values(), mine].filter(x => x.group === p.group); return 'Page ' + p.n + (all.length > 1 ? ', screen ' + (all.map(x => x.part).sort((a, b) => a - b).indexOf(p.part) + 1) : '') };
const windowName = w => workName(w) + (w.profile != null && w.profile !== S.profile ? ' · ' + profileName(w.profile) : '');
const otherWindows = () => [...peers].sort((a, b) => a[1].n - b[1].n || a[1].part - b[1].part);

/* Where this window's contents sit on the desktop. The frame's size is learned from the mouse. */
let frame = null;
addEventListener('pointermove', e => { if (e.isTrusted) frame = [e.screenX - e.clientX - screenX, e.screenY - e.clientY - screenY] }, true);
function viewport() { const side = (outerWidth - innerWidth) / 2, f = frame || [side, outerHeight - innerHeight - side]; return { x: screenX + f[0], y: screenY + f[1], w: innerWidth, h: innerHeight } }

channel.onmessage = ({ data: d }) => {
  if (d.to && d.to !== me) return;
  if (d.what === 'lock' || (d.what === 'unlocked' && !$('gate').hidden)) return location.reload();
  if (d.what === 'bye') { peers.delete(d.from); return started && drawTop() }
  if (d.what === 'who' && started) tell('here', { to: d.from });
  if (d.n) {
    const was = peers.get(d.from); if (!was) watchFor(d.from); peers.set(d.from, { n: d.n, group: d.group, part: d.part, view: d.view, dpr: d.dpr, on: d.on, loud: d.loud, profile: d.profile });
    if (started && (!was || was.n !== d.n || was.group !== d.group || was.part !== d.part)) drawTop(); else if (started) labelPlay();
  }
  if (!started) return;
  if (d.what === 'updating') return waitForUpdate(d.version);
  if (d.what === 'changed') refresh().catch(() => { });
  if (d.what === 'profile' && d.group === mine.group && d.id !== prof) { stayOnPage = view === 'work'; setProf(d.id); refresh().catch(() => { }) }
  if (d.what === 'free') freeFile(d.id, true);
  if (d.what === 'drag') dropping(d.active);
  if (d.what === 'ghost') ghost(d);
  if (d.what === 'offer') { offer = { id: d.id, from: d.from }; setTimeout(() => { if (offer?.id === d.id) offer = null }, 1500) }
  if (d.what === 'settled' && offer?.id === d.id) offer = null;
  if (d.what === 'claim') settle?.(d.id, d.from, { cx: d.cx, cy: d.cy });
  if (d.what === 'control' && d.group === mine.group) controlAll(d.go);
  if (d.what === 'mute' && d.group === mine.group) muteAll(d.quiet);
  if (d.what === 'shift' && d.group === mine.group) shiftAll(d.by, d.last);
  if (d.what === 'full') expectFull();
  if (d.what === 'fullask') askFull();
  if (d.what === 'collect') tell('collected', { to: d.from, ...snapshot() });
  if (d.what === 'collected') collected.push(d);
  if (d.what === 'load') { putAway(); slot = { state: null }; [...panels].forEach(closePanel); refresh().then(() => { loadPanels(d.panels); go('work') }) }
  if (d.what === 'open') { ghost({}); refresh().then(() => bring(d.panels.map(p => p.ref))).then(refs => { go('work'); loadPanels(refs.length === d.panels.length ? d.panels.map((p, i) => ({ ...p, ref: refs[i] })) : d.panels) }).catch(e => toast(e.message)) }
};
addEventListener('pagehide', () => tell('bye'));
/* A closing window can't always say so. But each holds a lock for as long as it exists, and the others wait for it. */
navigator.locks?.request('zvs-' + me, () => new Promise(() => { }));
const watchFor = id => navigator.locks?.request('zvs-' + id, () => { if (peers.delete(id) && started) drawTop() });
/* Handing a dragged player over. While the button is down only the first window hears the mouse, so on release it
   offers the player to all, and whichever window the mouse turns out to be over claims it. That needs no screen
   coordinates, which can't be relied on between monitors with different scaling. */
let offer = null, settle = null;
const claim = e => { if (!offer || !e.isTrusted) return; const o = offer; offer = null; tell('claim', { to: o.from, id: o.id, cx: e.clientX, cy: e.clientY }) };
for (const n of ['pointermove', 'pointerover', 'mousemove']) addEventListener(n, claim, true);
function handOver(p, back, hold, target) {
  const id = crypto.randomUUID(), b = boxOf(p); let wait;
  const finish = (to, place) => {
    settle = null; clearTimeout(wait); tell('settled', { id }); if (!to) tell('ghost');
    if (!to || p.dead) return p.dead || back();
    tell('open', { to, panels: [{ ...alone(p), ...place }] }); closePanel(p);
  };
  settle = (got, from, at) => { if (got === id) finish(from, { drop: { ...at, fx: hold.x, fy: hold.y, w: b.w * devicePixelRatio, h: b.h * devicePixelRatio } }) };
  tell('offer', { id });
  wait = setTimeout(() => target ? finish(target.id, { box: target.box }) : finish(), 450);
}
async function joinWindows(as) {
  tell('who'); await new Promise(r => setTimeout(r, 250));
  if (as) mine = as; else { const used = new Set([...peers.values()].map(p => p.n)); mine.n = 1; while (used.has(mine.n)) mine.n++ }
  started = true; tell('here');
  let last = ''; setInterval(() => { const v = JSON.stringify(viewport()); if (v !== last) { last = v; tell('here') } }, 700);
}
const panelPaused = p => { const m = p.screen.querySelector('video'); return m ? m.paused && (!m.autoplay || !!m.dataset.began) : p.on === false };
/* What a player needs to carry on in another window. */
const packed = p => ({ ref: p.ref, queue: p.queue, i: p.i, time: position(p) || 0, paused: panelPaused(p), sound: p.sound, loop: p.loop, rate: p.rate, angle: p.angle, force: p.force, rect: { x: p.x, y: p.y, w: p.w, h: p.h } });
const alone = p => { const { rect, ...x } = packed(p); return x };
async function newWindow(list, more) { try { await api('window', { panels: list, ...more }); return true } catch (e) { toast(e.message) } }
async function popOut() { const all = [...panels]; if (await newWindow(all.map(packed))) all.forEach(closePanel) }
async function extend() {
  // With permission, the new window can go straight to a monitor this page isn't using yet.
  let bounds; const parts = team();
  try {
    if (screen.isExtended && window.getScreenDetails) {
      const d = await getScreenDetails(), used = parts.map(p => p.id === me ? viewport() : p.view);
      const free = d.screens.find(s => !used.some(v => { const x = v.x + v.w / 2, y = v.y + v.h / 2; return x >= s.left && x < s.left + s.width && y >= s.top && y < s.top + s.height }));
      if (free) bounds = { x: free.availLeft, y: free.availTop, w: free.availWidth, h: free.availHeight };
    }
  } catch { }
  if (await newWindow([], { as: { n: mine.n, group: mine.group, part: Math.max(...parts.map(p => p.part)) + 1 }, bounds }))
    toast(bounds ? 'This page now covers another monitor. Drag players across.' : 'Move the new window to your other monitor, then drag players across.');
}
function sendMenu(anchor, p) {
  menu(anchor, ['Move this player to', ...otherWindows().map(([id, w]) => [windowName(w), () => { tell('open', { to: id, panels: [alone(p)] }); closePanel(p) }]),
    ['A new window', async () => { if (await newWindow([alone(p)])) closePanel(p) }]]);
}
function setWide(on) { $('app').classList.toggle('wide', on); $('sideBtn').textContent = on ? 'Show menu' : 'Hide menu' }
$('sideBtn').onclick = () => setWide(!$('app').classList.contains('wide'));

/* ---------- small pieces ---------- */
let toastTimer;
/* While a dialog is open, the browser ignores clicks on everything outside it, so menus and messages move into it. */
function bringAlong(e) { const home = [...document.querySelectorAll('dialog[open]')].at(-1) || document.body; if (e.parentNode !== home) { if (e.matches(':popover-open')) e.hidePopover(); home.append(e) } return e }
function toast(msg, label, fn) {
  const t = bringAlong($('toast')), b = t.querySelector('button');
  t.querySelector('span').textContent = msg; b.hidden = !label; b.textContent = label || '';
  b.onclick = () => { t.hidePopover(); fn() };
  if (t.matches(':popover-open')) t.hidePopover();
  t.showPopover(); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.matches(':popover-open') && t.hidePopover(), label ? 10000 : 5500);
}
function menu(anchor, entries) {
  const m = bringAlong($('menu')); m.replaceChildren(...entries.filter(Boolean).map(e => {
    if (typeof e === 'string') return el('p', '', e);
    const b = btn(e[0], () => { m.hidePopover(); e[1]() }, ''); b.setAttribute('role', 'menuitem'); return b }));
  const r = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : anchor;
  // Placed first, so the menu does not flash in the wrong spot.
  m.style.left = m.style.top = '0'; m.showPopover();
  m.style.left = Math.max(8, Math.min(r.left, innerWidth - m.offsetWidth - 8)) + 'px';
  m.style.top = (r.bottom + m.offsetHeight + 8 < innerHeight ? r.bottom + 4 : Math.max(8, r.top - m.offsetHeight - 4)) + 'px';
  m.querySelector('button')?.focus();
}
$('menu').onkeydown = e => {
  if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
  e.preventDefault(); const b = [...$('menu').querySelectorAll('button')], i = b.indexOf(document.activeElement);
  b[(i + (e.key === 'ArrowDown' ? 1 : -1) + b.length) % b.length]?.focus();
};
/* Ask for some text (input is a string) or a choice between buttons (input is null). */
function ask(title, text, input, choices) {
  return new Promise(done => {
    const d = $('askDlg'), i = $('askInput'); let answer = null;
    $('askH').textContent = title; $('askText').textContent = text || ''; $('askText').hidden = !text;
    i.hidden = input == null; i.value = input || '';
    $('askRow').replaceChildren(btn('Cancel', () => d.close()), ...choices.map(([label, value], n) => {
      const b = btn(label, null, n === choices.length - 1 ? 'btn go' : 'btn');
      b.type = 'submit'; b.onclick = () => { answer = input == null ? value : i.value.trim() }; return b }));
    d.onclose = () => done(answer); d.showModal(); if (input != null) i.select();
  });
}
document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => b.closest('dialog').close());

/* ---------- things and what is on screen ---------- */
const clock = (t, fine) => { t = Math.max(0, fine ? Math.round(t * 10) / 10 : Math.round(t)); const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = (t % 60).toFixed(fine ? 1 : 0).padStart(fine ? 4 : 2, '0'); return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + s };
const seconds = text => { const p = text.trim().split(':').map(Number); return text.trim() && p.length < 4 && p.every(n => n >= 0) ? p.reduce((a, n) => a * 60 + n, 0) : NaN };
const working = (id, j) => (item(id)?.clipOf ? 'Making clip: ' : 'Downloading: ') + j.pct + '%';
const item = id => S.items.find(v => v.id === id);
function thing(ref) {
  const id = ref.slice(2);
  if (ref[0] === 'v') { const v = item(id); return v && { ref, v, title: v.title || v.url || 'Untitled', pic: v.thumb && '/thumbs/' + v.thumb, img: v.image && (v.hasFile ? '/media/' + id : v.thumb && '/thumbs/' + v.thumb) } }
  const p = photos.find(p => p.id === id); return p && photoThing(p);
}
const photoThing = p => ({ ref: 'p:' + p.id, p, title: p.name, pic: smallPhoto(p), img: '/photo/' + p.id + '?' + p.when });
const smallPhoto = p => (p.small ? '/photo-small/' : '/photo/') + p.id + '?' + p.when + (p.turned ? '&' + p.turned : '');
const onReddit = v => /(^|\.)(reddit\.com|redd\.it)$/.test(v.site);
const onX = v => /(^|\.)(x|twitter)\.com$/.test(v.site);
const KINDS = [['video', 'Videos'], ['gif', 'GIFs'], ['audio', 'Audio'], ['photo', 'Photos']];
const VIEWS = [['all', 'All', () => true], ['vid', 'Videos', v => v.kind === 'video'], ['gif', 'GIFs', v => v.kind === 'gif'], ['audio', 'Audio', v => v.kind === 'audio'], ['photos', 'Photos', v => v.kind === 'photo'], ['src', 'Sources', () => false],
  ['fav', 'Favorites', v => v.fav], ['new', 'Not watched', v => !v.watched && !v.clipOf && !v.image], ['clips', 'Clips', v => v.clipOf], ['dl', 'Downloaded', v => v.hasFile && !v.clipOf && !v.linked]];
/* Pictures from the chosen folders are listed by what they are too. */
const isGif = p => /\.gif$/i.test(p.name);
const folderPhotos = id => id === 'gif' ? photos.filter(isGif) : id === 'photos' ? photos.filter(p => !isGif(p)) : [];
/* Where an item came from. A clip counts with the video it was cut from. */
const SITES = { 'x.com': 'Twitter', 'reddit.com': 'Reddit', 'youtube.com': 'YouTube', 'vimeo.com': 'Vimeo', 'tiktok.com': 'TikTok', 'instagram.com': 'Instagram', 'facebook.com': 'Facebook', 'twitch.tv': 'Twitch', 'dailymotion.com': 'Dailymotion', 'soundcloud.com': 'SoundCloud', local: 'This computer' };
const SAME = { 'twitter.com': 'x.com', 'redd.it': 'reddit.com', 'youtu.be': 'youtube.com', 'fb.watch': 'facebook.com', 'dai.ly': 'dailymotion.com' };
function sourceOf(v) {
  if (!v.url) { const from = v.clipOf && item(v.clipOf); return from ? sourceOf(from) : 'local' }
  const parts = (v.site || '').split('.'), site = parts.slice(/^(co|com|net|org|ac|gov)$/.test(parts.at(-2)) && parts.at(-1).length === 2 ? -3 : -2).join('.'); return SAME[site] || site || 'local';
}
function sources() { const m = new Map(); S.items.forEach(v => { const k = sourceOf(v); m.set(k, (m.get(k) || 0) + 1) }); return [...m].map(([id, n]) => ({ id, n, name: SITES[id] || id })).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)) }
let lastSource = '';
const source = () => { const all = sources(), want = view.slice(4); return (all.find(s => s.id === want) || all[0])?.id };
/* The types in a mixed tab can be turned off, and each tab remembers its own. */
const kindOf = t => t.v ? t.v.kind : isGif(t.p) ? 'gif' : 'photo';
const oneKind = () => ['vid', 'gif', 'audio', 'photos'].includes(view);
const tabKey = () => view.startsWith('src') ? 'src' : view;
const offHere = () => oneKind() ? [] : view === 'all' ? look.off : look.offs?.[tabKey()] || [];
const setOff = off => setLook(view === 'all' ? { off } : { offs: { ...look.offs, [tabKey()]: off } });
const playlist = () => view === 'shelf' ? S.shelf : view.startsWith('pl:') && S.playlists.find(p => p.id === view.slice(3));

function current(everyKind) {
  look ??= { ...defaults, ...S.settings.view };
  const q = $('search').value.toLowerCase().split(/\s+/).filter(Boolean), pl = playlist();
  let list;
  if (view === 'photos') list = [...S.items.filter(v => v.kind === 'photo').map(v => thing('v:' + v.id)), ...folderPhotos('photos').map(photoThing)];
  else if (pl) list = pl.refs.map(thing).filter(Boolean);
  else {
    const f = view.startsWith('tag:') ? v => v.tags.some(t => t.toLowerCase() === view.slice(4).toLowerCase()) : view.startsWith('src:') ? (s => v => sourceOf(v) === s)(source()) : (VIEWS.find(x => x[0] === view) || VIEWS[0])[2];
    list = [...S.items.filter(f).map(v => thing('v:' + v.id)), ...folderPhotos(view).map(photoThing)];
  }
  if (everyKind) return list;
  const off = offHere(); if (off.length) list = list.filter(t => !off.includes(kindOf(t)));
  return q.length ? list.filter(t => {
    const s = (t.v ? [t.v.title, t.v.description, t.v.note, t.v.author, t.v.url, ...t.v.tags] : [t.title, t.p.folder]).join(' ').toLowerCase();
    return q.every(w => s.includes(w)) }) : list;
}
const allTags = () => { const m = new Map(); S.items.forEach(v => v.tags.forEach(t => { const k = t.toLowerCase(), h = m.get(k) || { name: t, n: 0 }; h.n++; m.set(k, h) })); return [...m.values()].sort((a, b) => a.name.localeCompare(b.name)) };

const places = new Map();
function go(v) {
  if (v === 'src') v = 'src:' + lastSource; if (v.startsWith('src:')) { const was = view; view = v; lastSource = source() || ''; view = was; v = 'src:' + lastSource }
  if (view === v) return draw();
  // Each section keeps its place: how far down it was, how much was showing, and any search.
  if (view !== 'work') places.set(view, { top: $('library').scrollTop, shown, search: $('search').value });
  const was = places.get(v) || { top: 0, shown: PAGE, search: '' }; setSelecting(false);
  view = v; if (v !== 'work') { shown = was.shown; $('search').value = was.search } draw(); if (v !== 'work') $('library').scrollTop = was.top;
  if (v === 'photos') rescan();
}
async function rescan() { try { photos = (await api('scan')).photos; draw() } catch (e) { toast(e.message) } }

/* ---------- drawing ---------- */
function draw() { drawSide(); drawTop(); if (view !== 'work') drawGrid(); else drawShelf() }
function drawSide() {
  const side = $('side'), at = side.scrollTop;
  // A drop is lost if the button under the mouse is replaced, so while dragging only the marking changes.
  if (dragging && side.children.length) return side.querySelectorAll('.nav').forEach(b => { if (view === 'work') b.id === 'workNav' ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current') });
  const nav = (id, name, n) => { const b = btn('', () => go(id), 'nav'); b.append(el('span', '', name)); if (n != null) b.append(el('span', '', n)); if (view === id || id === 'src' && view.startsWith('src:')) b.setAttribute('aria-current', 'page'); return b };
  const head = (text, fn, label) => { const h = el('h2', '', text); if (fn) h.append(btn('+', fn, '', label)); return h };
  const brand = el('div', 'brand'), logo = el('img'); logo.src = '/icon.png'; logo.alt = ''; logo.width = 32; logo.height = 32; brand.append(logo, 'Z Video Shelf');
  const who = btn('', () => profileMenu(who), 'nav profile'); who.append(el('span', '', S.profiles.find(p => p.id === S.profile).name), el('span', '', '▾')); who.setAttribute('aria-haspopup', 'menu'); who.setAttribute('aria-label', 'Profile: ' + who.firstChild.textContent);
  // Drop a card on "Page" to open it, or hold it there to see the page and choose a spot.
  const work = nav('work', 'Page', panels.length || null); work.id = 'workNav'; let hold;
  work.ondragover = e => { if (dragging) { e.preventDefault(); work.classList.add('drop'); if (view !== 'work') hold ??= setTimeout(() => go('work'), 600) } };
  work.ondragleave = e => { if (work.contains(e.relatedTarget)) return; clearTimeout(hold); hold = null; work.classList.remove('drop') };
  work.ondrop = e => { e.preventDefault(); clearTimeout(hold); play(dragging) };
  const onto = (b, p) => {
    b.ondragover = e => { if (dragging || visiting(e)) { e.preventDefault(); e.stopPropagation(); clearTimeout(turning); turning = null; b.classList.add('drop') } };
    b.ondragleave = () => b.classList.remove('drop');
    b.ondrop = async e => { e.preventDefault(); e.stopPropagation(); b.classList.remove('drop'); const r = dragging || carried(e); dragging = null; try { addTo(p, await bring(r)) } catch (x) { toast(x.message) } }; return b };
  const out = [brand, who, work, onto(nav('shelf', 'Shelf', S.shelf.refs.length), S.shelf), ...VIEWS.map(([id, name, f]) => nav(id, name, id === 'src' ? null : S.items.filter(f).length + folderPhotos(id).length))];
  out.push(head('Playlists', () => newPlaylist([]), 'New playlist'));
  S.playlists.forEach(p => {
    out.push(onto(nav('pl:' + p.id, p.name, p.refs.length), p)) });
  if (!S.playlists.length) out.push(el('p', 'hint', 'None yet'));
  const tags = allTags();
  if (tags.length) out.push(head('Tags'), ...tags.map(t => nav('tag:' + t.name, t.name, t.n)));
  const heading = head('Saved pages', () => panels.length || team().length > 1 ? saveLayout() : toast('Open some videos on the page first, then save how they are arranged.'), 'Save this page');
  out.push(heading, ...S.layouts.map(l => {
    const b = nav('', l.name, l.panels.length), options = at => menu(at, [['Open', () => openLayout(l)], [(l.screens || []).length > 1 ? 'Open all windows full screen' : 'Open full screen', () => openLayout(l, true)], ['Open in a new window', () => newWindow([], { layout: l.id })],
      (panels.length || team().length > 1) && ['Replace with what is open now', async () => { if (await ask('Replace “' + l.name + '”?', 'It will be saved the way the page looks now.', null, [['Replace', true]])) saveLayout(l.name) }],
      ['Rename…', async () => { const n = await ask('Rename saved page', '', l.name, [['Save']]); if (n) act('rename-layout', { id: l.id, name: n }) }],
      ['Delete…', async () => { if (await ask('Delete “' + l.name + '”?', 'Your videos stay in the library.', null, [['Delete', true]])) act('delete-layout', { id: l.id }) }]]);
    if (view === 'work' && openedLayout === l.id) b.setAttribute('aria-current', 'page');
    b.onclick = () => openLayout(l); b.oncontextmenu = e => { e.preventDefault(); options({ left: e.clientX, top: e.clientY, bottom: e.clientY }) };
    const row = el('div', 'saved'), more = btn('⋯', () => options(more), '', 'Options for ' + l.name); row.append(b, more); return row }));
  if (!S.layouts.length) out.push(el('p', 'hint', 'None yet'));
  const end = el('div', 'end'); if (update) end.append(btn('Update to ' + update, installUpdate, 'nav update')); end.append(btn('Settings', openSettings, 'nav'));
  if (S.hasPassword) end.append(btn('Lock', async () => { await api('lock').catch(() => { }); tell('lock'); location.reload() }, 'nav'));
  out.push(end); side.replaceChildren(...out); side.scrollTop = at;
}
function drawTop() {
  const pl = playlist(), work = view === 'work', acts = [];
  $('library').hidden = work; $('app').classList.toggle('working', work); $('work').hidden = !work; $('search').hidden = $('selBtn').hidden = work;
  $('addBtn').hidden = work;
  const name = peers.size ? workName(mine) : 'Page'; document.title = peers.size ? name + ' - Z Video Shelf' : 'Z Video Shelf';
  $('heading').textContent = work ? name + (S.profiles.length > 1 ? ' · ' + profileName(S.profile) : '') : view === 'photos' ? 'Photos' : pl ? pl.name : view.startsWith('tag:') ? view.slice(4) : view.startsWith('src:') ? 'Sources' : (VIEWS.find(x => x[0] === view) || VIEWS[0])[1];
  if (work) {
    $('count').textContent = '';
    const any = panels.length || team().length > 1, now = S.layouts.find(l => l.id === openedLayout); if (now) $('heading').textContent += ' · ' + now.name;
    const sav = any && btn('Save', () => now ? menu(sav, [['Save changes to “' + now.name + '”', () => saveLayout(now.name)], ['Save as a new page…', () => saveLayout()]]) : saveLayout());
    const lay = (panels.length || S.layouts.length) && btn('More', () => menu(lay, [panels.length && ['Close all videos', () => { [...panels].forEach(closePanel) }],
      S.layouts.length && 'Open saved page', ...S.layouts.map(l => [l.name, () => openLayout(l)]), S.layouts.length && 'Open it full screen', ...S.layouts.map(l => [l.name, () => openLayout(l, true)])]));
    const win = btn('Windows', () => menu(win, [['Extend this page to another window', extend], ['Start a separate page', () => newWindow([])], team().length > 1 && ['All windows full screen', () => fullAll()], panels.length && ['Move everything to a new window', popOut]]));
    if (panels.length || team().length > 1) { const b = btn('Play all', playAll, 'btn go'); b.id = 'playAll'; acts.push(b, muteButton(), shiftSlider()) }
    if (panels.length) { const b = btn('Autofit', autofit); b.title = 'Fit everything in this window. Click again for the next arrangement, or with Shift for the one before.'; acts.push(b) }
    const sh = btn('Shelf', () => showShelf($('shelf').hidden)); sh.setAttribute('aria-pressed', !$('shelf').hidden);
    const pg = btn('Pages', () => pagesMenu(pg)); pg.title = 'Turn this window into another page. Page Up and Page Down go through them.';
    acts.push(...[pg, sh, sav, win, lay].filter(Boolean));
    acts.push(btn(document.fullscreenElement ? 'Leave full screen' : 'Full screen', bareScreen));
  }
  if (pl) {
    const m = btn('More', () => menu(m, pl === S.shelf ? [['Take everything off the Shelf', () => act('playlist', { id: 'shelf', refs: [] })]] : [
      ['Rename…', async () => { const n = await ask('Rename playlist', '', pl.name, [['Save']]); if (n) act('playlist', { id: pl.id, name: n }) }],
      ['Delete playlist…', async () => { if (await ask('Delete “' + pl.name + '”?', 'Everything in it stays in your library.', null, [['Delete', true]])) { view = 'all'; act('delete-playlist', { id: pl.id }) } }]]));
    if (pl.refs.length) acts.push(btn('Play in order', () => play(pl.refs, true)), btn('Open together', () => play(pl.refs)));
    acts.push(m);
  }
  if (!work) acts.push(btn('Open a new page', () => newWindow([])));
  if (view === 'photos') { const f = btn('Folders', () => folderMenu(f)); acts.push(f) }
  if (work) acts.push(btn('Close window', closeWindow));
  const held = $('viewActs').querySelector('.shift input:active'); if (!held) $('viewActs').replaceChildren(...acts); labelPlay();
  $('stageEmpty').hidden = !!panels.length; $('app').classList.toggle('bare', work && document.fullscreenElement === document.documentElement);
}
const measure = new IntersectionObserver(seen => {
  const now = seen.filter(e => e.isIntersecting).map(e => e.target), short = now.map(m => { const d = m.previousElementSibling; return !d.classList.contains('open') && d.scrollHeight <= d.clientHeight + 1 });
  now.forEach((m, i) => { measure.unobserve(m); m.style.visibility = ''; m.hidden = short[i] });
}, { root: $('library'), rootMargin: '600px' });
/* Cards differ in height, so each goes under the column that is shortest so far. */
let lanes = { cards: [], n: 0 };
const lanesFor = g => Math.max(1, Math.floor((g.clientWidth + 18) / (parseFloat(g.style.getPropertyValue('--size')) + 18)));
function inLanes(g, cards) {
  const n = lanesFor(g), cols = Array.from({ length: n }, () => el('div', 'lane')), full = cols.map(() => 0), width = g.clientWidth / n || 260; lanes = { cards, n };
  cards.forEach(c => { const k = full.indexOf(Math.min(...full)); cols[k].append(c); full[k] += width / (parseFloat(c.querySelector('.pic')?.style.getPropertyValue('--r')) || 16 / 9) + 150 }); g.replaceChildren(...cols);
}
new ResizeObserver(() => { const g = $('grid'); if (g.className === 'details' && lanes.cards.length && g.clientWidth && lanesFor(g) !== lanes.n && !dragging) inLanes(g, lanes.cards) }).observe($('grid'));
function drawGrid() {
  look ??= { ...defaults, ...S.settings.view };
  const all = current(), pl = playlist(), g = $('grid'), list = look.hide && view !== 'photos' ? all.filter(t => t.pic || (t.v && t.v.status === 'pending')) : all;
  const make = view === 'photos' ? photoTile : { details: card, pictures: pictureTile, names: nameRow }[look.mode];
  g.className = view === 'photos' ? 'photos' : look.mode; g.style.setProperty('--size', gridSize(look.size)); drawViewBar(all.length - list.length);
  const limit = S.settings.showAll ? Infinity : shown || PAGE;
  const cards = list.slice(0, limit).map(t => view === 'photos' ? photoTile(t, list) : make(t, pl, list)); g.className === 'details' ? inLanes(g, cards) : g.replaceChildren(...cards);
  $('more').replaceChildren(...(list.length > limit ? [btn('Show more', () => { shown = (shown || PAGE) + PAGE; drawGrid() })] : []));
  // Whether a description needs "Show more" is only measured for cards that come into view, because measuring is slow.
  measure.disconnect(); g.querySelectorAll('[data-more]').forEach(m => { m.style.visibility = 'hidden'; measure.observe(m) });
  $('count').textContent = list.length ? list.length + (view === 'photos' ? (list.length === 1 ? ' photo' : ' photos') : list.length === 1 ? ' item' : ' items') : '';
  const e = $('empty'); e.hidden = !!list.length; e.replaceChildren();
  if (!list.length) {
    const [a, b] = !$('search').value && offHere().length && current(true).length ? ['Nothing to show', 'Turn on more types above to see the rest.'] : all.length ? ['Everything here is hidden', 'None of these items has a picture. Turn off “Hide items without a picture” to see them.'] : $('search').value ? ['No matches', 'Try a different search.'] : view === 'photos' ? ['No photos yet', S.folders.length ? 'There are no pictures in the folders you picked.' : 'Choose a folder of photos. They stay where they are.']
      : pl === S.shelf ? ['The Shelf is empty', 'Drag cards onto “Shelf” on the left to set them aside. Page windows can show the Shelf beside the videos.']
      : pl ? ['This playlist is empty', 'Drag cards onto its name on the left, or use “Add to playlist” in a card’s More menu.']
      : S.items.length ? ['Nothing here yet', 'Items appear here as you mark, tag or download them.'] : ['Your shelf is empty', 'Choose “Add new” to paste links or pick files, or drop files here.'];
    e.append(el('strong', '', a), b);
    if (view === 'photos' && !S.folders.length && !$('search').value) { const r = el('div'); r.style.marginTop = '16px'; r.append(btn('Choose a folder…', addFolder, 'btn go')); e.append(r) }
  }
  drawSelBar();
}
/* The shape of every small picture that was shown, so that next time the gallery is in place at once. */
const shapes = new Map(); try { JSON.parse(localStorage.getItem('shapes') || '[]').forEach(([k, r]) => shapes.set(k, r)) } catch { }
let shapesTimer;
function learn(src, i) {
  const r = Math.round(i.naturalWidth / i.naturalHeight * 1000) / 1000, key = src.split('?')[0].replace('/photo-small/', '/photo/'), box = i.closest('[data-shape]'); if (!(r > 0)) return; if (box) shape(box, r);
  if (shapes.get(key) === r) return; shapes.delete(key); shapes.set(key, r); clearTimeout(shapesTimer); shapesTimer = setTimeout(() => { try { localStorage.setItem('shapes', JSON.stringify([...shapes].slice(-6000))) } catch { } }, 1500);
}
/* Extremely long or tall ones are trimmed a little, or they would be too thin to see. */
const shape = (box, r) => box.style.setProperty('--r', Math.min(3, Math.max(.45, r)));
function shapeOf(box, src, usual) { const r = src && shapes.get(src.split('?')[0].replace('/photo-small/', '/photo/')); box.dataset.shape = ''; shape(box, r || usual); return !!r }
function picture(src) { const i = el('img'); i.src = src; i.alt = ''; i.loading = 'lazy'; i.decoding = 'async'; i.draggable = false; i.onload = () => { i.classList.toggle('tall', i.naturalHeight > i.naturalWidth); learn(src, i) }; return i }
function tapped(ref, fn) { return () => { if (!selecting) return fn(); picked.has(ref) ? picked.delete(ref) : picked.add(ref); drawGrid() } }
function makeDraggable(c, t, pl) {
  c.draggable = true;
  c.ondragstart = e => { dragging = picked.has(t.ref) ? [...picked] : [t.ref]; e.dataTransfer.effectAllowed = 'copyMove'; e.dataTransfer.setData('text/plain', t.title); e.dataTransfer.setData(CARDS, JSON.stringify(dragging)); e.dataTransfer.setData(FROM + (S.profile || 'main'), '1'); dropping(true); tell('drag', { active: true }) };
  c.ondragend = () => { dragging = null; dropping(false); drawSide(); tell('drag', { active: false }); document.querySelectorAll('.before,.drop').forEach(x => x.classList.remove('before', 'drop')); refresh().catch(() => { }) };
  if (!pl) return;
  c.ondragover = e => { if (dragging && !dragging.includes(t.ref)) { e.preventDefault(); c.classList.add('before') } };
  c.ondragleave = () => c.classList.remove('before');
  c.ondrop = e => { if (!dragging) return; e.preventDefault(); e.stopPropagation(); const r = dragging; dragging = null; const rest = pl.refs.filter(x => !r.includes(x)); rest.splice(rest.indexOf(t.ref), 0, ...r); act('playlist', { id: pl.id, refs: rest }) };
}
/* Cards can be dropped on a page in any window. Players must not catch the mouse meanwhile. */
const CARDS = 'application/x-z-video-shelf';
const dropping = on => $('stage').classList.toggle('dropping', on);
const carried = e => { try { const r = JSON.parse(e.dataTransfer.getData(CARDS)); return Array.isArray(r) ? r : [] } catch { return [] } };
async function dropCards(e) {
  const refs = carried(e), spot = { clientX: e.clientX, clientY: e.clientY, shelf: !!e.target.closest?.('#shelf') }; try { openAt(await bring(refs), spot) } catch (x) { toast(x.message) }
}
/* Opens things on the page, around where the mouse let go of them. */
function openAt(refs, e) {
  if (e.shelf || e.target?.closest?.('#shelf')) return toShelf(refs);
  refs = refs.filter(r => typeof r === 'string' && thing(r)).slice(0, 12); const s = $('stage').getBoundingClientRect(), w = refs.length > 1 ? .28 : .36, h = w * s.width * 9 / 16 / s.height;
  refs.forEach((ref, i) => addPanel(ref, panels.length || refs.length === 1 ? { rect: { x: (e.clientX - s.left) / s.width - w / 2 + i * .03, y: (e.clientY - s.top) / s.height - h / 2 + i * .04, w, h } } : {}));
  drawTop(); drawSide();
}
$('work').ondragover = e => { if (e.dataTransfer.types.includes(CARDS)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy' } };
$('work').ondrop = e => { if (!e.dataTransfer.types.includes(CARDS)) return; e.preventDefault(); e.stopPropagation(); dropCards(e) };
/* Cards from another window can be dropped anywhere in this one. If it is showing the library, it turns to its page. */
const visiting = e => started && !dragging && e.dataTransfer?.types.includes(CARDS) && !document.querySelector('dialog[open]');
let turning = null;
addEventListener('dragover', e => {
  if (!visiting(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy';
  // From another profile, the library takes them in. From the same one they are in it already, so this opens them.
  if (view !== 'work' && foreign(e)) { $('dropHint').hidden = false; clearTimeout(hintTimer); hintTimer = setTimeout(() => { $('dropHint').hidden = true }, 250); return }
  if (view !== 'work') turning ??= setTimeout(() => { turning = null; go('work') }, 350) });
addEventListener('dragleave', e => { if (!e.relatedTarget) { clearTimeout(turning); turning = null } });
addEventListener('drop', e => { if (e.defaultPrevented || !visiting(e)) return; clearTimeout(turning); turning = null; e.preventDefault();
  if (view !== 'work' && foreign(e)) { const pl = playlist(); bring(carried(e)).then(refs => { if (pl && refs.length) act('playlist', { id: pl.id, add: refs }) }).catch(x => toast(x.message)); return }
  if (view !== 'work') go('work'); dropCards(e) });
const canGet = v => v.url && !v.hasFile && !v.clipOf && !S.jobs[v.id];
/* Every view has the same menu; the ones without buttons on the card get those choices here too. */
function fullMenu(t, pl) {
  const v = t.v;
  return [v && [v.fav ? 'Remove from favorites' : 'Add to favorites', () => act('update', { id: v.id, fav: !v.fav })], v && ['Edit…', () => edit(v)],
    v && canGet(v) && ['Download', () => download(v)], ...cardMenu(t, pl)].filter(Boolean);
}
function pictureTile(t, pl, list) {
  const c = el('article', 'card' + (picked.has(t.ref) ? ' sel' : '')), start = tapped(t.ref, () => openItem(t, list));
  const pic = btn('', start, 'pic', t.title); shapeOf(c, t.pic, 16 / 9); if (t.pic) pic.append(picture(t.pic)); else { pic.classList.add('none'); pic.textContent = t.title }
  if (selecting) pic.setAttribute('aria-pressed', picked.has(t.ref));
  const more = btn('⋯', () => menu(more, fullMenu(t, pl)), '', 'More'), over = el('div', 'over'); over.append(el('b', '', t.title), more);
  c.append(pic, over); c.oncontextmenu = e => { e.preventDefault(); menu({ left: e.clientX, top: e.clientY, bottom: e.clientY }, fullMenu(t, pl)) }; makeDraggable(c, t, pl); return c;
}
function nameRow(t, pl, list) {
  const c = el('div', 'name' + (picked.has(t.ref) ? ' sel' : '')), a = btn(t.title, tapped(t.ref, () => openItem(t, list)), ''), more = btn('⋯', () => menu(more, fullMenu(t, pl)), 'more', 'More for ' + t.title);
  a.title = t.title; if (selecting) a.setAttribute('aria-pressed', picked.has(t.ref));
  c.append(a, more); c.oncontextmenu = e => { e.preventDefault(); menu({ left: e.clientX, top: e.clientY, bottom: e.clientY }, fullMenu(t, pl)) }; makeDraggable(c, t, pl); return c;
}
/* How the library is shown. Kept with the settings, so it is the same next time. */
let look = null, lookTimer;
const defaults = { mode: 'details', size: 260, hide: false, off: [], offs: {} };
function setLook(change, quiet) { look = { ...look, ...change }; clearTimeout(lookTimer); lookTimer = setTimeout(() => api('settings', { view: look }).then(() => { S.settings.view = look }).catch(e => toast(e.message)), 400); if (!quiet) drawGrid() }
const gridSize = n => Math.max(view !== 'photos' && look.mode === 'details' ? 190 : 90, n) + 'px';
function drawViewBar(hidden) {
  const box = $('tools'), photo = view === 'photos', seg = el('div', 'seg'), parts = [];
  if (box.contains(document.activeElement) && document.activeElement.type === 'range') return; // don't pull the slider out of the hand
  if (view.startsWith('src:')) {
    const g = el('div', 'tabs'), now = source(); g.setAttribute('role', 'group'); g.setAttribute('aria-label', 'Source');
    sources().forEach(s => { const b = btn('', () => go('src:' + s.id), ''); b.append(s.name, el('span', '', s.n)); b.setAttribute('aria-pressed', s.id === now); g.append(b) }); parts.push(g);
  }
  if (!photo) { [['details', 'Details'], ['pictures', 'Pictures'], ['names', 'Names']].forEach(([m, n]) => { const b = btn(n, () => setLook({ mode: m }), ''); b.setAttribute('aria-pressed', look.mode === m); seg.append(b) }); parts.push(seg) }
  if (photo || look.mode !== 'names') { const l = el('label', '', 'Size'), i = el('input'); i.type = 'range'; i.min = 90; i.max = 640; i.step = 10; i.value = look.size;
    i.oninput = () => { const g = $('grid'); g.style.setProperty('--size', gridSize(i.value)); if (g.className === 'details' && lanesFor(g) !== lanes.n) inLanes(g, lanes.cards); setLook({ size: +i.value }, true) }; i.onchange = () => { i.blur(); drawGrid() }; l.append(i); parts.push(l) }
  if (!photo) { const l = el('label'), i = el('input'); i.type = 'checkbox'; i.checked = look.hide; i.onchange = () => setLook({ hide: i.checked }); l.append(i, 'Hide items without a picture' + (hidden ? ` (${hidden} hidden)` : '')); parts.push(l) }
  if (!photo) {
    const l = el('div', 'openin'), s = el('div', 'seg'); l.setAttribute('role', 'group'); l.setAttribute('aria-label', 'Open videos in'); l.append('Open videos', s);
    [['workspace', 'On the page'], ['here', 'Here']].forEach(([k, n]) => { const b = btn(n, () => act('settings', { open: k }).then(drawGrid), ''); b.setAttribute('aria-pressed', (S.settings.open || 'workspace') === k); s.append(b) }); parts.push(l);
  }
  const off = offHere(), here = new Set(oneKind() ? [] : current(true).map(kindOf)), kinds = KINDS.filter(([k]) => here.has(k));
  if (kinds.length > 1 || kinds.some(([k]) => off.includes(k))) {
    const g = el('div', 'kinds'); g.setAttribute('role', 'group'); g.setAttribute('aria-label', 'Show'); g.append(el('span', '', 'Show'));
    kinds.forEach(([k, name]) => { const on = !off.includes(k), b = btn(name, () => setOff(on ? [...off, k] : off.filter(x => x !== k)), ''); b.setAttribute('aria-pressed', on); g.append(b) }); parts.push(g);
  }
  box.replaceChildren(...parts);
}
function card(t, pl, list) {
  const v = t.v, c = el('article', 'card' + (picked.has(t.ref) ? ' sel' : ''));
  const start = tapped(t.ref, () => openItem(t, list));
  const pic = btn('', start, 'pic'); pic.tabIndex = -1; shapeOf(pic, t.pic, 16 / 9); pic.setAttribute('aria-hidden', 'true');
  if (t.pic) pic.append(picture(t.pic)); else pic.textContent = v && v.status === 'pending' ? 'Getting preview…' : v ? v.site : '';
  const badge = v ? [{ audio: 'Audio', photo: 'Photo', gif: 'GIF' }[v.kind], v.clipOf ? 'Clip ' + clock(v.end - v.start) : v.hasFile && v.url && 'Downloaded', v.watched && 'Watched'].filter(Boolean).join(' · ') : isGif(t.p) ? 'GIF' : 'Photo';
  if (badge) pic.append(el('span', 'badge', badge));
  const b = el('div', 'body'), h = el('h2'), a = btn(t.title, start, ''); if (selecting) a.setAttribute('aria-pressed', picked.has(t.ref));
  h.append(a); b.append(h);
  const f = el('div', 'acts');
  if (v) {
    const from = v.clipOf && item(v.clipOf);
    b.append(el('p', 'by', v.clipOf ? 'Clip from ' + (from ? from.title || from.url : v.site) : [v.author, v.site].filter(Boolean).join(' · ')));
    if (v.description) {
      const d = el('p', 'desc' + (open.has(v.id) ? ' open' : ''), v.description); b.append(d);
      const m = btn(open.has(v.id) ? 'Show less' : 'Show more', () => { const o = d.classList.toggle('open'); o ? open.add(v.id) : open.delete(v.id); m.textContent = o ? 'Show less' : 'Show more' }, 'link'); m.dataset.more = ''; b.append(m);
    }
    if (v.status === 'failed') { const p = el('p', 'job', 'Couldn’t get a preview. '); p.append(btn('Try again', () => act('retry', { id: v.id }), 'link')); b.append(p) }
    if (v.note) b.append(el('p', 'note', v.note));
    if (v.tags.length) { const g = el('div', 'tags'); v.tags.forEach(x => g.append(btn(x, () => go('tag:' + x), ''))); b.append(g) }
    const j = S.jobs[v.id];
    if (j) {
      const s = el('span', '', j.state === 'queued' ? (v.clipOf ? 'Waiting to make clip' : 'Waiting to download') : j.state === 'running' ? working(v.id, j) : (v.clipOf ? 'Couldn’t make the clip. ' : 'Download failed. ') + j.error); s.dataset.job = v.id;
      const p = el('p', 'job'); p.append(s, ' ', ...(j.state === 'error' ? [btn('Try again', () => v.clipOf ? act('remake', { id: v.id }) : download(v), 'link'), ' ', btn('Dismiss', () => act('cancel', { id: v.id }), 'link')] : [btn('Cancel', () => act('cancel', { id: v.id }), 'link')])); b.append(p);
    }
    if (v.clipOf && !v.hasFile && !j) { const p = el('p', 'job', 'This clip’s file is missing. '); p.append(btn('Make it again', () => act('remake', { id: v.id }), 'link')); b.append(p) }
    const fav = btn(v.fav ? '♥' : '♡', () => act('update', { id: v.id, fav: !v.fav }), 'fav', 'Favorite'); fav.setAttribute('aria-pressed', v.fav);
    f.append(fav); if (canGet(v)) f.append(btn('Download', () => download(v), 'link'));
    f.append(btn('Edit', () => edit(v), 'link'));
  }
  const more = btn('More', () => menu(more, cardMenu(t, pl)), 'link'); more.setAttribute('aria-haspopup', 'menu');
  f.append(more); b.append(f); c.append(pic, b); makeDraggable(c, t, pl); return c;
}
function cardMenu(t, pl) {
  const v = t.v, move = by => { const r = [...pl.refs], i = r.indexOf(t.ref), n = i + by; if (n < 0 || n >= r.length) return; r.splice(i, 1); r.splice(n, 0, t.ref); act('playlist', { id: pl.id, refs: r }) };
  return [...otherWindows().map(([id, w]) => ['Open in ' + windowName(w), () => { tell('open', { to: id, panels: [{ ref: t.ref }] }); toast('Opened in ' + windowName(w)) }]),
    !t.img && (S.settings.open === 'here' ? ['Open on the page', () => play([t.ref])] : ['Open here', () => openHere(t.ref, [t])]),
    ['Open in a new window', () => newWindow([{ ref: t.ref }])],
    v && v.url && !v.thumb && ['Look for a picture again', () => findPicture(v)],
    t.img && ['Crop and edit…', () => openEditor(t.ref)],
    !S.shelf.refs.includes(t.ref) && ['Put on the Shelf', () => toShelf([t.ref])],
    ['Add to playlist…', () => choosePlaylist([t.ref])],
    pl && ['Move earlier', () => move(-1)], pl && ['Move later', () => move(1)],
    pl && [pl === S.shelf ? 'Take off the Shelf' : 'Remove from this playlist', () => act('playlist', { id: pl.id, refs: pl.refs.filter(r => r !== t.ref) })],
    v && [v.watched ? 'Mark as not watched' : 'Mark as watched', () => act('update', { id: v.id, watched: !v.watched })],
    v && v.url && ['Open the website', () => window.open(v.url, '_blank', 'noopener')],
    v && v.clipOf && item(v.clipOf) && ['Open the full video here', () => { go('work'); addPanel('v:' + v.clipOf, { time: v.start }) }],
    v && v.hasFile && v.url && !v.clipOf && ['Delete the downloaded file…', async () => { if (await ask('Delete the downloaded file?', 'The card stays, and you can download it again.', null, [['Delete file', true]])) { freeFile(v.id); act('delete-file', { id: v.id }) } }],
    v && S.profiles.length > 1 && ['Move to another profile…', () => moveMenu({ left: innerWidth / 2 - 100, top: innerHeight / 3, bottom: innerHeight / 3 }, [v.id])],
    v && ['Remove from library…', () => removeItem(v)]].filter(Boolean);
}
async function removeItem(v) {
  let file = false;
  if (v.hasFile && !v.linked) { const a = await ask('Remove “' + (v.title || v.url) + '”?', (v.clipOf ? 'This clip has its own file.' : v.url ? 'It has a downloaded file.' : 'The app has its own copy of this file.') + ' Deleting the file can’t be undone.', null, [['Keep the file', 'keep'], ['Delete the file too', 'file']]); if (!a) return; file = a === 'file' }
  if (file) freeFile(v.id);
  if (await act('delete', { id: v.id, file })) toast(v.linked ? 'Removed. Your file is still where it was.' : 'Removed', 'Undo', () => act('restore', { id: v.id }));
}
/* Windows can't delete a file while it is playing. */
function freeFile(id, heard) { if (!heard) tell('free', { id }); everyPanel().filter(p => p.ref === 'v:' + id).forEach(p => { const m = p.screen.querySelector('video'); if (m) { m.pause(); m.removeAttribute('src'); m.load() } closePanel(p) }) }

/* ---------- selecting several ---------- */
function setSelecting(on) { selecting = on; if (!on) picked.clear(); $('selBtn').setAttribute('aria-pressed', on); $('selBtn').textContent = on ? 'Done' : 'Select' }
$('selBtn').onclick = () => { setSelecting(!selecting); drawGrid() };
function drawSelBar() {
  const bar = $('selBar'); bar.hidden = !selecting; if (!selecting) return;
  const refs = [...picked], vids = refs.filter(r => r[0] === 'v').map(r => r.slice(2)), done = () => { setSelecting(false); draw() };
  const all = btn('Select all', () => { current().forEach(t => picked.add(t.ref)); drawGrid() });
  bar.replaceChildren(el('span', '', refs.length ? refs.length + ' selected' : 'Click items to select them'), all);
  if (refs.length) bar.append(btn('Open together', () => { done(); play(refs) }), btn('Put on the Shelf', async () => { await toShelf(refs); done() }), btn('Add to playlist', () => choosePlaylist(refs, done)));
  if (vids.length) { const kind = btn('Set type', () => menu(kind, KINDS.filter(k => k[0] !== 'photo').map(([k, name]) => [name, async () => { try { for (const id of vids) if (!item(id)?.image) await api('update', { id, kind: k }); await refresh(); tell('changed'); done() } catch (e) { toast(e.message) } }]))); bar.append(kind) }
  if (vids.length && S.profiles.length > 1) { const to = btn('Move to profile', () => moveMenu(to, vids, done)); bar.append(to) }
  if (vids.length) bar.append(btn('Add tags', async () => { const t = await ask('Add tags', 'Separate tags with commas.', '', [['Add']]); if (t) { await act('tag', { ids: vids, tags: t.split(',') }); done() } }));
}

/* ---------- playlists ---------- */
async function newPlaylist(refs) { const n = await ask('New playlist', '', '', [['Create']]); if (n && await act('playlist', { name: n, add: refs })) { if (refs.length) toast('Added to “' + n + '”'); return true } }
async function addTo(p, refs) { if (await act('playlist', { id: p.id, add: refs })) toast(`Added to “${p.name}”`) }
function choosePlaylist(refs, then = () => { }) {
  const r = { left: innerWidth / 2 - 130, top: innerHeight / 3, bottom: innerHeight / 3 };
  menu(r, ['Add to playlist', ...S.playlists.map(p => [p.name, async () => { await addTo(p, refs); then() }]), ['New playlist…', async () => { if (await newPlaylist(refs)) then() }]]);
}

/* ---------- page ---------- */
/* A panel is nothing but its picture. Its place is kept as fractions of the stage, and the picture is fitted inside
   that place at its own proportions. The title and controls lie on top while the mouse is over it. */
const stage = $('stage'), panels = []; let arranged = false, topZ = 1;
const GRIPS = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
function boxOf(p) {
  const W = stage.clientWidth, H = stage.clientHeight, a = p.max ? { x: 0, y: 0, w: 1, h: 1 } : p, bw = a.w * W, bh = a.h * H;
  if (p.max && p.ratio && p.angle) { // turned, so its corners have to fit
    const g = p.angle * Math.PI / 180, c = Math.abs(Math.cos(g)), s = Math.abs(Math.sin(g)), h = Math.min(W / (c * p.ratio + s), H / (s * p.ratio + c)), w = h * p.ratio; return { l: (W - w) / 2, t: (H - h) / 2, w, h };
  }
  if (!p.ratio) return { l: a.x * W, t: a.y * H, w: bw, h: bh };
  const w = Math.min(bw, bh * p.ratio), h = w / p.ratio; return { l: a.x * W + (bw - w) / 2, t: a.y * H + (bh - h) / 2, w, h };
}
function place(p) { if (!stage.clientWidth) return; const b = boxOf(p); Object.assign(p.el.style, { left: b.l + 'px', top: b.t + 'px', width: b.w + 'px', height: b.h + 'px', transform: p.angle ? `rotate(${p.angle}deg)` : '' }); p.el.classList.toggle('small', b.w < 330) }
function setBox(p, b) { const W = stage.clientWidth, H = stage.clientHeight; Object.assign(p, { x: b.l / W, y: b.t / H, w: b.w / W, h: b.h / H }); place(p) }
/* ratio is width divided by height; null lets the panel be any shape. */
function setRatio(p, ratio) { if (ratio > 0) { p.natural = ratio; dress(p) } else reshape(p, ratio) }
function reshape(p, ratio) { if (p.dead || ratio === p.ratio || (ratio !== null && !(ratio > 0 && isFinite(ratio)))) return; p.ratio = ratio; if (p.solo) return fitHere(); arranged ? place(p) : tile() }
/* A player can be turned to any angle. On its side it takes up the space of its turned shape. */
const onSide = p => p.angle % 180 === 90 || p.angle % 180 === -90, swapped = b => ({ l: b.l + (b.w - b.h) / 2, t: b.t + (b.h - b.w) / 2, w: b.h, h: b.w });
const shownBox = p => onSide(p) ? swapped(boxOf(p)) : boxOf(p), setShown = (p, b) => setBox(p, onSide(p) ? swapped(b) : b);
function spin(p, angle) { p.angle = (Math.round(angle * 10) / 10 % 360 + 360) % 360; arranged = true; place(p) }
const raise = p => { p.el.style.zIndex = ++topZ };
new ResizeObserver(() => arranged ? panels.forEach(place) : tile()).observe(stage);

function play(refs, inOrder) {
  refs = refs.filter(thing); if (!refs.length) return; go('work');
  if (inOrder) return void addPanel(refs[0], { queue: refs });
  const fresh = refs.filter(r => !panels.some(p => p.ref === r && !p.queue));
  if (!fresh.length) raise(panels.find(p => p.ref === refs[0]));
  fresh.slice(0, 12).forEach(r => addPanel(r));
  if (fresh.length > 12) toast('Opened the first 12. More than that at once gets very slow.');
}
function addPanel(ref, { queue, rect, i = 0, time = 0, paused = false, sound, loop, rate = 1, angle = 0, force } = {}) {
  const p = { ref, queue, i, time, paused, sound, loop, rate, angle, force, x: 0, y: 0, w: .4, h: .4, ratio: 16 / 9 };
  p.el = el('section', 'panel'); p.bar = el('div', 'bar'); p.screen = el('div', 'screen'); p.el.tabIndex = 0;
  p.el.append(p.screen, p.bar, ...GRIPS.map(g => { const e = el('div', 'grip ' + g); e.onpointerdown = ev => ev.shiftKey ? cropHere(ev, p, g) : grab(ev, p, g); return e }));
  p.el.onpointerdown = e => { raise(p); if (!e.target.closest('button,input,.grip,.ctl')) e.shiftKey ? cropHere(e, p) : grab(e, p, 'move') };
  p.el.ondblclick = e => { if (!e.shiftKey && S.settings.dblclick !== false && !e.target.closest('button,input,.ctl')) fill(p) };
  // An embedded player gets the mouse after a click, and gives it back when the mouse leaves.
  p.el.onpointerleave = () => { p.el.classList.remove('live'); if (document.activeElement?.tagName === 'IFRAME') { document.activeElement.blur(); focus() } };
  p.el.onkeydown = e => {
    if (e.target !== p.el) return; if (e.key.toLowerCase() === 'r' && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); return spin(p, p.angle + (e.shiftKey ? -90 : 90)) }
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]; if (!d) return;
    e.preventDefault(); arranged = true; const b = boxOf(p);
    if (e.shiftKey) { const k = 1 + (d[0] || -d[1]) * .05; if (b.w * k > 120) { b.w *= k; b.h *= k } } else { b.l += d[0] * 15; b.t += d[1] * 15 }
    setBox(p, inReach(b)) };
  panels.push(p); stage.append(p.el); raise(p);
  if (rect) { p.x = rect.x; p.y = rect.y; p.w = rect.w; p.h = rect.h; arranged = true; place(p) }
  else if (!arranged) tile();
  else { const n = panels.length % 6; p.x = .05 + n * .05; p.y = .05 + n * .06; place(p) }
  show(p); drawTop(); drawSide(); return p;
}
function loadPanels(list) {
  let gone = 0;
  list.forEach(x => {
    if (!thing(x.ref)) return gone++;
    if (!x.box && !x.drop) return void addPanel(x.ref, x);
    // Placed after opening, because the top bar can change height when the first player arrives.
    const p = addPanel(x.ref, { ...x, rect: { x: 0, y: 0, w: .4, h: .4 } }), s = stage.getBoundingClientRect(), d = x.drop, k = x.box; if (d) { d.w /= devicePixelRatio; d.h /= devicePixelRatio }
    if (d) { p.ratio = d.w / d.h; setBox(p, inReach({ l: d.cx - s.left - d.fx * d.w, t: d.cy - s.top - d.fy * d.h, w: d.w, h: d.h })) }
    else { p.ratio = k.w / k.h; setBox(p, inReach({ l: k.l - s.left, t: k.t - s.top, w: k.w, h: k.h })) } });
  drawTop(); drawSide(); if (gone) toast(gone + (gone === 1 ? ' item is' : ' items are') + ' no longer in your library.');
}
function closePanel(p) {
  if (p.dead) return; if (p.solo) return closeHere(); clearTimeout(p.timer); clearTimeout(p.check); p.dead = true; if (clipper?.p === p) closeClipper();
  p.el.remove(); panels.splice(panels.indexOf(p), 1); if (!panels.length) { arranged = false; fitting = freshFit(); openedLayout = '' } else if (!arranged) tile(); drawSide(); drawTop();
}
function fill(p) { p.max = !p.max; raise(p); place(p) }
/* ---------- autofit ---------- */
/* Every arrangement takes the pictures' proportions (rs) and a space, and gives boxes that don't overlap. */
const GAP = 6;
const covered = boxes => boxes.reduce((a, b) => a + b.w * b.h, 0);
const biggest = list => list.reduce((a, b) => covered(b) > covered(a) + 1 ? b : a);
const turned = boxes => boxes.map(b => ({ l: b.t, t: b.l, w: b.h, h: b.w }));
/* Rows in which every picture has the same height, as large as they fit. */
function inRows(rs, W, H) {
  const n = rs.length, ways = []; let best = null, most = -1;
  if (n < 11) for (let bits = 0; bits < 1 << n - 1; bits++) { const rows = [[0]]; for (let i = 1; i < n; i++) bits >> i - 1 & 1 ? rows.push([i]) : rows.at(-1).push(i); ways.push(rows) }
  else { // too many to try them all, so only rows of about the same length
    const total = rs.reduce((a, b) => a + b);
    for (let count = 1; count <= n; count++) { const rows = [[]]; let sum = 0; rs.forEach((r, i) => { if (rows.length < count && rows.at(-1).length && sum + r / 2 > total * rows.length / count) rows.push([]); rows.at(-1).push(i); sum += r }); ways.push(rows) }
  }
  for (const rows of ways) {
    const hs = rows.map(row => Math.max(1, W - GAP * (row.length + 1)) / row.reduce((a, i) => a + rs[i], 0)), k = Math.min(1, Math.max(1, H - GAP * (rows.length + 1)) / hs.reduce((a, b) => a + b));
    const area = rows.reduce((a, row, j) => a + (hs[j] * k) ** 2 * row.reduce((x, i) => x + rs[i], 0), 0); if (area > most + 1) { most = area; best = { rows, hs: hs.map(h => h * k) } }
  }
  const out = []; let t = (H - best.hs.reduce((a, b) => a + b) - GAP * (best.rows.length - 1)) / 2;
  best.rows.forEach((row, j) => { const h = best.hs[j]; let l = (W - row.reduce((a, i) => a + rs[i] * h, 0) - GAP * (row.length - 1)) / 2; row.forEach(i => { out[i] = { l, t, w: rs[i] * h, h }; l += rs[i] * h + GAP }); t += h + GAP });
  return out;
}
const inColumns = (rs, W, H) => turned(inRows(rs.map(r => 1 / r), H, W));
/* Equal spaces, each picture in the middle of its own. */
function inGrid(rs, W, H) {
  const n = rs.length, tries = [];
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols), cw = (W - GAP * (cols + 1)) / cols, ch = (H - GAP * (rows + 1)) / rows; if (cw < 20 || ch < 20) continue;
    tries.push(rs.map((r, i) => { const row = Math.floor(i / cols), inRow = row === rows - 1 ? n - row * cols : cols, w = Math.min(cw, ch * r), h = w / r;
      return { l: (W - inRow * (cw + GAP) + GAP) / 2 + (i % cols) * (cw + GAP) + (cw - w) / 2, t: GAP + row * (ch + GAP) + (ch - h) / 2, w, h } }));
  }
  return tries.length ? biggest(tries) : inRows(rs, W, H);
}
/* One picture as the main one, with the others in a strip to its right. */
function oneLarge(rs, W, H, main) {
  const rest = rs.map((_, i) => i).filter(i => i !== main); if (!rest.length) return inRows(rs, W, H);
  let best = null, most = -1;
  for (let share = .12; share < .56; share += .04) {
    const strip = W * share, r = rs[main], w = Math.min(W - strip - GAP, (H - 2 * GAP) * r), h = w / r, small = rest.map(i => rs[i]), side = biggest([inRows(small, strip, H), inColumns(small, strip, H)]);
    const largest = Math.max(...side.map(b => b.w * b.h)), score = covered(side) + w * h * 1.5 - (largest * 1.6 > w * h ? 1e9 : 0); if (best && score <= most) continue;
    const from = Math.min(...side.map(b => b.l)), wide = Math.max(...side.map(b => b.l + b.w)) - from, l = (W - w - GAP - wide) / 2, out = []; most = score;
    out[main] = { l, t: (H - h) / 2, w, h }; side.forEach((b, k) => { out[rest[k]] = { ...b, l: b.l - from + l + w + GAP } }); best = out;
  }
  return best;
}
const below = (rs, W, H, main) => turned(oneLarge(rs.map(r => 1 / r), H, W, main)), evenly = (rs, W, H) => biggest([inRows(rs, W, H), inColumns(rs, W, H)]);
const flipped = (make, way) => (rs, W, H, main) => make(rs, W, H, main).map(b => way === 'l' ? { ...b, l: W - b.l - b.w } : { ...b, t: H - b.t - b.h });
const FITS = [
  ['best fit', (rs, W, H) => {
    // One large and several small is only better when it covers clearly more.
    const even = evenly(rs, W, H), uneven = rs.length < 9 && rs.length > 2 ? biggest(rs.flatMap((_, i) => [oneLarge(rs, W, H, i), below(rs, W, H, i)])) : even; return covered(uneven) > covered(even) * 1.12 ? uneven : even }],
  ['one large, the rest beside it', oneLarge], ['one large, the rest below it', below],
  ['rows', inRows], ['columns', inColumns], ['even grid', inGrid],
  ['one large, the rest on its left', flipped(oneLarge, 'l')], ['one large, the rest above it', flipped(below, 't')]];
/* Any number of further arrangements: the window is split in two, each part again, and so on until every picture has a
   place. Every split is random, but from a fixed start, so the same videos always give the same arrangements. */
function dice(seed) { return () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 } }
function randomSplit(n, roll, loose) {
  const order = Array.from({ length: n }, (_, i) => i); for (let i = n - 1; i > 0; i--) { const k = Math.floor(roll() * (i + 1)); [order[i], order[k]] = [order[k], order[i]] }
  // Loose ones may also have a picture smaller than its place. That gives few videos more variety.
  const build = list => { if (list.length === 1) return { i: list[0], size: loose && (n === 1 || roll() < .6) ? .4 + roll() * .55 : 1, x: Math.floor(roll() * 3) / 2, y: Math.floor(roll() * 3) / 2 }; const k = 1 + Math.floor(roll() * (list.length - 1)); return { stacked: roll() < .5, a: build(list.slice(0, k)), b: build(list.slice(k)) } };
  return build(order);
}
/* Gives every picture its proportions exactly. The height of a part is always k times its width plus c. */
const fromSplit = tree => (rs, W, H) => {
  const out = [], measure = t => {
    if (!t.a) return { t, k: 1 / rs[t.i], c: 0 }; const a = measure(t.a), b = measure(t.b);
    if (t.stacked) return { t, a, b, k: a.k + b.k, c: a.c + b.c + GAP }; const k = 1 / (1 / a.k + 1 / b.k); return { t, a, b, k, c: k * (a.c / a.k + b.c / b.k - GAP) };
  };
  const put = (m, l, t, w) => {
    const h = m.k * w + m.c, x = m.t; if (!m.a) { out[x.i] = { l: l + w * (1 - x.size) * x.x, t: t + h * (1 - x.size) * x.y, w: w * x.size, h: h * x.size }; return }
    if (x.stacked) { put(m.a, l, t, w); put(m.b, l, t + m.a.k * w + m.a.c + GAP, w) } else { const wa = (h - m.a.c) / m.a.k; put(m.a, l, t, wa); put(m.b, l + wa + GAP, t, w - wa - GAP) }
  };
  const m = measure(tree), w = Math.min(W - 2 * GAP, (H - 2 * GAP - m.c) / m.k); put(m, (W - w) / 2, (H - m.k * w - m.c) / 2, w); return out;
};
/* The first so many arrangements for these pictures, without any that look the same. */
function arrangements(rs, W, H, main, count) {
  const seen = new Set(), list = [], unseen = boxes => { const k = boxes.map(b => [b.l, b.t, b.w, b.h].map(x => Math.round(x / W * 50))).join(); return !seen.has(k) && seen.add(k) };
  for (const [name, make] of FITS) { if (list.length === count) return list; const boxes = make(rs, W, H, main); if (unseen(boxes)) list.push({ name, make, boxes }) }
  const roll = dice(rs.length), more = [], want = count - list.length;
  // Those that cover the most come first, as long as no picture gets tiny.
  const gather = (tries, loose) => { for (let i = 0; i < tries && more.length < want * 4 + 1500; i++) { const make = fromSplit(randomSplit(rs.length, roll, loose)), boxes = make(rs, W, H); if (!boxes.every(b => b.w > 24 && b.h > 24) || !unseen(boxes)) continue;
    const all = covered(boxes); more.push({ name: '', make, boxes, score: all / W / H + .25 * Math.min(1, Math.min(...boxes.map(b => b.w * b.h)) * rs.length / all) }) } };
  if (!want) return list; gather(want * 8 + 3000, false); if (more.length < want * 2) gather(want * 40 + 1500, true);
  // Mirror images, with every picture the same size as in one before, move down the list a little each time.
  const twins = new Map(); more.sort((a, b) => b.score - a.score).forEach(x => { const k = x.boxes.map(b => Math.round(b.w / W * 25)).join(), n = twins.get(k) || 0; twins.set(k, n + 1); x.score -= n * .05 });
  return [...list, ...more.sort((a, b) => b.score - a.score).slice(0, want)];
}
const freshFit = () => ({ at: -1, n: 0, make: null }), ratios = () => panels.map(p => onSide(p) ? 1 / (p.ratio || 1) : p.ratio || 1);
let fitting = freshFit(), plan = null;
const mainAt = () => Math.max(0, panels.indexOf(fitting.main));
function tile() {
  if (!panels.length || !stage.clientWidth) return; if (fitting.n !== panels.length) fitting = freshFit();
  (fitting.make || evenly)(ratios(), stage.clientWidth, stage.clientHeight, mainAt()).forEach((b, i) => { panels[i].max = false; setShown(panels[i], b) });
}
/* Each click shows the next arrangement, and a click with Shift the one before. */
function autofit(e) {
  if (!panels.length || !stage.clientWidth) return; const W = stage.clientWidth, H = stage.clientHeight, rs = ratios(), count = S.settings.fits || 6;
  // Those at an odd angle go to the nearest straight one.
  const leaning = panels.filter(p => p.angle % 90); leaning.forEach(p => { p.angle = Math.round(p.angle / 90) * 90 % 360; arranged = true });
  // The large one is the player that was used last.
  fitting = { ...fitting, main: panels.reduce((a, b) => +b.el.style.zIndex > +a.el.style.zIndex ? b : a) };
  const key = JSON.stringify([W, H, count, mainAt(), rs.map(r => r.toFixed(3))]); if (plan?.key !== key) plan = { key, list: arrangements(rs, W, H, mainAt(), count) };
  const list = plan.list, n = list.length, by = e?.shiftKey ? -1 : 1, now = panels.map(shownBox), same = boxes => boxes.every((x, i) => ['l', 't', 'w', 'h'].every(k => Math.abs(x[k] - now[i][k]) < W * .01));
  let at = arranged || fitting.n !== panels.length || panels.some(p => p.max) ? 0 : (Math.max(fitting.at, by < 0 ? 0 : -1) + by + n) % n; if (!leaning.length && same(list[at].boxes)) at = (at + by + n) % n;
  fitting = { ...fitting, at, n: panels.length, make: list[at].make }; arranged = false; tile(); toast(n > 1 ? `Autofit ${at + 1} of ${n}` + (list[at].name && ': ' + list[at].name) : 'Fitted to the window');
}
/* Some of the picture always stays where it can be grabbed. */
const inReach = b => { const W = stage.clientWidth, H = stage.clientHeight; b.l = Math.min(W - 40, Math.max(40 - b.w, b.l)); b.t = Math.min(H - 40, Math.max(40 - b.h, b.t)); return b };
/* What arrives from another window while a player is dragged over this one: its picture, or an outline. */
let ghostPicture = '';
function ghost(d) {
  const g = $('ghost'); if (d.picture !== undefined) ghostPicture = d.picture;
  if (!d.box) { g.hidden = true; ghostPicture = ''; return }
  if (view !== 'work') { if (!d.over) return; go('work') }
  g.hidden = false; g.className = ghostPicture ? '' : 'outline'; const image = ghostPicture ? `url("${ghostPicture}")` : ''; if (g.dataset.image !== image) { g.style.backgroundImage = image; g.dataset.image = image }
  const s = stage.getBoundingClientRect(); Object.assign(g.style, { left: d.box.l - s.left + 'px', top: d.box.t - s.top + 'px', width: d.box.w + 'px', height: d.box.h + 'px', transform: d.angle ? `rotate(${d.angle}deg)` : '' });
}
/* A still of a player, for the window it is dragged to. Sites don't let their players be copied, so those use the thumbnail. */
function still(p) {
  const t = thing(p.ref), m = p.screen.querySelector('video,img'); if (S.settings.drag === 'outline') return '';
  try {
    const w = m.videoWidth || m.naturalWidth, h = m.videoHeight || m.naturalHeight; if (!w) throw 0;
    return drawn(m, w, h, editOf(p.ref), 900).toDataURL(m.src.startsWith('blob:') ? 'image/png' : 'image/jpeg', .75);
  } catch { return t?.pic || '' }
}
/* Where every window's page is on the desktop: l and t in desktop units, k units to one of the page's own pixels.
   Windows itself is asked for real pixels. Until it answers, or elsewhere, the browser's numbers have to do. */
function desktop() {
  const v = viewport(), map = { me: { l: v.x, t: v.y, k: 1 }, others: otherWindows().map(([id, w]) => ({ id, l: w.view.x, t: w.view.y, w: w.view.w, h: w.view.h, k: 1, above: w.view.w * w.view.h < v.w * v.h * .85 })) };
  api('desktop').then(({ windows }) => {
    const at = w => windows.find(x => x.title === workName(w) + ' - Z Video Shelf'), own = at(mine); if (!own) return;
    map.me = { l: own.l, t: own.t, k: devicePixelRatio };
    const z = x => windows.indexOf(x); // the front one comes first
    map.others = otherWindows().map(([id, w]) => { const x = at(w); return x && { id, ...x, k: w.dpr || 1, z: z(x), above: z(x) < z(own) } }).filter(Boolean).sort((a, b) => a.z - b.z);
  }).catch(() => { });
  return map;
}
/* Where a part b of a turned box o has to be, so that it covers the same spot once it is turned about its own middle. */
function around(o, b, a) {
  const x = b.l + b.w / 2 - o.l - o.w / 2, y = b.t + b.h / 2 - o.t - o.h / 2, cx = o.l + o.w / 2 + x * Math.cos(a) - y * Math.sin(a), cy = o.t + o.h / 2 + x * Math.sin(a) + y * Math.cos(a);
  return { l: cx - b.w / 2, t: cy - b.h / 2, w: b.w, h: b.h };
}
/* Dragging the turn button turns a player freely, and a click turns it a quarter. */
function turnButton(p) {
  const b = btn('⟳', null, 'turn', 'Turn'); b.title = 'Click to turn a quarter. Drag to turn freely.'; let dragged = false;
  b.onclick = e => { if (!dragged) spin(p, Math.round(p.angle / 90) * 90 + (e.shiftKey ? -90 : 90)); dragged = false };
  b.onpointerdown = e => {
    if (e.button) return; e.preventDefault(); e.stopPropagation(); raise(p); dragged = false; b.setPointerCapture(e.pointerId);
    const s = stage.getBoundingClientRect(), o = boxOf(p), at = m => Math.atan2(m.clientY - s.top - o.t - o.h / 2, m.clientX - s.left - o.l - o.w / 2) * 180 / Math.PI, from = at(e), was = p.angle;
    b.onpointermove = m => {
      if (!dragged && Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) < 5) return; if (!dragged) { dragged = true; p.el.classList.add('turning') }
      let a = was + at(m) - from; const step = m.shiftKey ? 15 : 90, near = Math.round(a / step) * step; if (m.shiftKey || Math.abs(a - near) < 4) a = near; spin(p, a);
    };
    b.onpointerup = b.onpointercancel = () => { b.onpointermove = null; p.el.classList.remove('turning'); if (dragged) setTimeout(() => { dragged = false }) };
  };
  return b;
}
/* With Shift, dragging over a picture or video keeps only that part, dragging an edge trims it, and a click opens the editor. */
function cropHere(e, p, how) {
  if (e.button) return; e.preventDefault(); e.stopPropagation(); const t = thing(p.ref), m = p.screen.querySelector(':scope>video,:scope>img');
  if (!m || !p.natural || !canEdit(p, t)) return toast(t?.v?.kind === 'audio' ? 'There is no picture to crop.' : 'This website’s own player can’t be cropped. Use ⋯ to switch to the app’s player.');
  const s = stage.getBoundingClientRect(), o = boxOf(p), a = p.angle * Math.PI / 180, limit = v => Math.min(1, Math.max(0, v)), el2 = el('div', 'cutting');
  const at = m => { const x = m.clientX - s.left - o.l - o.w / 2, y = m.clientY - s.top - o.t - o.h / 2; return [limit((x * Math.cos(a) + y * Math.sin(a)) / o.w + .5), limit((y * Math.cos(a) - x * Math.sin(a)) / o.h + .5)] }, [x0, y0] = at(e);
  let cut = null;
  const move = m => {
    if (!cut && Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) < 6) return; if (!cut) { p.screen.append(el2); stage.classList.add('cropping') } const [x, y] = at(m);
    let l = 0, r = 1, n = 0, b = 1; if (!how) { l = Math.min(x0, x); r = Math.max(x0, x); n = Math.min(y0, y); b = Math.max(y0, y) }
    else { if (how.includes('w')) l = Math.min(x, .95); if (how.includes('e')) r = Math.max(x, .05); if (how.includes('n')) n = Math.min(y, .95); if (how.includes('s')) b = Math.max(y, .05) }
    cut = { x: l, y: n, w: r - l, h: b - n }; Object.assign(el2.style, { left: l * 100 + '%', top: n * 100 + '%', width: cut.w * 100 + '%', height: cut.h * 100 + '%' });
  };
  const stop = () => { removeEventListener('pointermove', move, true); removeEventListener('pointerup', up, true); removeEventListener('pointercancel', stop, true); removeEventListener('keydown', esc, true); el2.remove(); stage.classList.remove('cropping') };
  const esc = k => { if (k.key === 'Escape') { k.preventDefault(); k.stopPropagation(); stop() } };
  const up = async () => {
    stop(); if (!cut) return openEditor(p.ref, p); if (cut.w * o.w < 24 || cut.h * o.h < 24) return toast('That part is too small.');
    const was = editOf(p.ref), c = was.crop || WHOLE, before = { x: p.x, y: p.y, w: p.w, h: p.h, max: p.max }, put = edit => act('edit', { ref: p.ref, edit });
    if (!await put({ ...was, crop: { x: c.x + cut.x * c.w, y: c.y + cut.y * c.h, w: cut.w * c.w, h: cut.h * c.h } }) || p.dead) return;
    // What is left stays where it was.
    arranged = true; p.max = false; setBox(p, around(o, { l: o.l + cut.x * o.w, t: o.t + cut.y * o.h, w: cut.w * o.w, h: cut.h * o.h }, a));
    toast('Cropped. The file itself is unchanged.', 'Undo', async () => { if (await put(was) && !p.dead) { Object.assign(p, before); place(p) } });
  };
  addEventListener('pointermove', move, true); addEventListener('pointerup', up, true); addEventListener('pointercancel', stop, true); addEventListener('keydown', esc, true);
}
function grab(e, p, how) {
  if (e.button || (p.max && how !== 'move') || document.fullscreenElement === p.el) return;
  e.preventDefault(); e.stopPropagation(); raise(p); p.el.focus({ preventScroll: true });
  const W = stage.clientWidth, H = stage.clientHeight, o = boxOf(p), sx = e.clientX, sy = e.clientY, r = p.ratio, el = p.el;
  const near = panels.filter(q => q !== p).map(shownBox), xs = [0, W, ...near.flatMap(b => [b.l, b.l + b.w])], ys = [0, H, ...near.flatMap(b => [b.t, b.t + b.h])];
  const snap = (v, at) => { let b = v, d = 9; at.forEach(a => { if (Math.abs(a - v) < d) { d = Math.abs(a - v); b = a } }); return b };
  let moved = false, target = null, away = false; const area = stage.getBoundingClientRect(), hold = { x: (sx - area.left - o.l) / o.w, y: (sy - area.top - o.t) / o.h };
  const desk = how === 'move' && peers.size ? desktop() : null, told = new Set(), outline = S.settings.drag === 'outline'; let picture;
  // Another window that lies over this one, at the mouse.
  const covering = m => { if (!desk) return null; const { l, t, k } = desk.me, x = l + m.clientX * k, y = t + m.clientY * k; return desk.others.find(o => o.above && x >= o.l && x < o.l + o.w && y >= o.t && y < o.t + o.h) || null };
  // Shows the player in each window it reaches into, and returns the one under the mouse.
  const reach = (m, b) => {
    const { l, t, k } = desk.me, s = stage.getBoundingClientRect(), box = { l: l + (s.left + b.l) * k, t: t + (s.top + b.t) * k, w: b.w * k, h: b.h * k }, x = l + m.clientX * k, y = t + m.clientY * k, top = covering(m); let under = null;
    for (const o of desk.others) {
      const over = away && (!top || o === top) && x >= o.l && x < o.l + o.w && y >= o.t && y < o.t + o.h, near = box.l < o.l + o.w && box.l + box.w > o.l && box.t < o.t + o.h && box.t + box.h > o.t;
      if (!over && !near) { if (told.delete(o.id)) tell('ghost', { to: o.id }); continue }
      const there = { l: (box.l - o.l) / o.k, t: (box.t - o.t) / o.k, w: box.w / o.k, h: box.h / o.k }; if (over && !under) under = { id: o.id, box: there };
      picture ??= still(p); tell('ghost', { to: o.id, box: there, angle: p.angle, over, ...(told.has(o.id) ? {} : { picture }) }); told.add(o.id);
    }
    return under;
  };
  const move = m => {
    let dx = m.clientX - sx, dy = m.clientY - sy;
    if (!moved) { if (Math.hypot(dx, dy) < 5 || p.max) return; moved = true; arranged = true; el.setPointerCapture(e.pointerId); stage.classList.add('moving') }
    if (how === 'move') {
      const b = { l: o.l + dx, t: o.t + dy, w: o.w, h: o.h }, outside = m.clientX < 0 || m.clientY < 0 || m.clientX >= innerWidth || m.clientY >= innerHeight;
      away = outside || !!covering(m); if (!$('shelf').hidden) { const s = $('shelf').getBoundingClientRect(); $('shelf').classList.toggle('drop', !away && m.clientX < s.right && m.clientY > s.top) }
      const l = snap(b.l, xs), rr = snap(b.l + b.w, xs), t = snap(b.t, ys), bb = snap(b.t + b.h, ys);
      b.l = l !== b.l ? l : rr - b.w; b.t = t !== b.t ? t : bb - b.h; setBox(p, away && peers.size ? b : inReach(b));
      if (desk) { target = reach(m, boxOf(p)); el.classList.toggle('leaving', !!target && outline) } return;
    }
    // On a turned player, the edges are followed in its own directions.
    const a = p.angle * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a); if (a) { [dx, dy] = [dx * cos + dy * sin, dy * cos - dx * sin]; xs.length = ys.length = 0 }
    const E = how.includes('e'), Wst = how.includes('w'), S = how.includes('s'), N = how.includes('n');
    let w = E ? snap(o.l + o.w + dx, xs) - o.l : Wst ? o.l + o.w - snap(o.l + dx, xs) : o.w, h = S ? snap(o.t + o.h + dy, ys) - o.t : N ? o.t + o.h - snap(o.t + dy, ys) : o.h;
    if (r) { // keep the proportions, following whichever direction was pulled further
      const byWidth = (E || Wst) && (!(S || N) || Math.abs(w - o.w) >= Math.abs(h - o.h) * r);
      w = Math.max(byWidth ? w : h * r, 120, 70 * r); h = w / r;
    } else { w = Math.max(w, 200); h = Math.max(h, 120) }
    const b = { l: Wst ? o.l + o.w - w : o.l, t: N ? o.t + o.h - h : o.t, w, h };
    setBox(p, inReach(a ? around(o, b, a) : b));
  };
  const up = m => {
    removeEventListener('pointermove', move, true); removeEventListener('pointerup', up, true); removeEventListener('pointercancel', up, true);
    stage.classList.remove('moving'); el.classList.remove('leaving');
    // A player dropped on the Shelf is put away there.
    const sh = $('shelf').getBoundingClientRect(); $('shelf').classList.remove('drop');
    if (moved && how === 'move' && m.type === 'pointerup' && !away && !$('shelf').hidden && m.clientX < sh.right && m.clientY > sh.top) { toShelf([p.ref]); setBox(p, o); return closePanel(p) }
    if (away && how === 'move' && peers.size) { const back = () => setBox(p, inReach({ ...boxOf(p) })); if (m.type === 'pointerup') return handOver(p, back, hold, target); tell('ghost'); setBox(p, o) }
    else if (told.size) tell('ghost');
    if (!moved && how === 'move' && m.type === 'pointerup' && !e.target.closest('.bar')) tap(p);
  };
  addEventListener('pointermove', move, true); addEventListener('pointerup', up, true); addEventListener('pointercancel', up, true);
}
/* Said on the player itself, so it is clear which ones Play all can't reach. */
function offerSwitch(p) {
  if (p.screen.querySelector('.xnote')) return; const n = el('div', 'xnote stay', 'The buttons for all videos can’t reach this website’s player.');
  n.append(btn('Switch to the app’s player', () => switchPlayer(p), ''), btn('Dismiss', () => n.remove(), '')); p.screen.append(n); setTimeout(() => n.remove(), 12000);
}
async function switchPlayer(p) { if (S.tools.ready || await getTools()) { p.force = 'app'; p.time = position(p) || 0; show(p) } }
/* Moves every video by the same number of seconds. While the slider is held, only files follow along; websites get the
   final position, because each move makes them fetch again. */
let shifting = null;
function shiftAll(by, last) {
  shifting ??= new Map(panels.map(p => [p, position(p)]));
  for (const [p, from] of shifting) {
    if (p.dead || from === null) continue; const m = p.screen.querySelector('video'), f = p.screen.querySelector('iframe');
    if (m && m.duration) { const to = Math.min(Math.max(0, from + by), Math.max(0, (isFinite(m.duration) ? m.duration : Infinity) - .1)); if (last) m.currentTime = to; else if (m.src.includes('/media/') && !m.seeking) m.currentTime = to }
    else if (f && last) { const to = Math.max(0, from + by), home = new URL(f.src).origin; p.at = to;
      if (home === YT) f.contentWindow.postMessage(JSON.stringify({ event: 'command', func: 'seekTo', args: [to, true] }), YT);
      if (home === VIMEO) f.contentWindow.postMessage(JSON.stringify({ method: 'setCurrentTime', value: to }), VIMEO) }
  }
  if (last) shifting = null;
}
/* Gentle near the middle and faster towards the ends: up to five minutes either way. */
function shiftSlider() {
  const box = el('label', 'shift'), i = el('input'), out = el('span', '', '±0:00'); box.title = 'Rewind or forward every video'; i.type = 'range'; i.min = -100; i.max = 100; i.value = 0; i.setAttribute('aria-label', 'Rewind or forward every video');
  const by = () => { const x = i.value / 100; return Math.sign(x) * Math.round(x * x * 300) }, send = last => { const s = by(); shiftAll(s, last); tell('shift', { by: s, last }) };
  i.oninput = () => { const s = by(); out.textContent = s ? (s < 0 ? '−' : '+') + clock(Math.abs(s)) : '±0:00'; send(false) };
  i.onchange = () => { send(true); i.value = 0; out.textContent = '±0:00'; i.blur() };
  box.append(i, out); return box;
}
async function closeWindow() { const title = document.title; window.close(); await new Promise(r => setTimeout(r, 400)); await api('close-window', { title }).catch(() => { }); setTimeout(() => toast('Close this window with Alt+F4.'), 1500) }
/* Space plays or pauses the video under the mouse, or all of them when the mouse isn't on one. */
let spaceUsed = false;
addEventListener('keydown', e => {
  if (e.key !== ' ' || e.ctrlKey || e.altKey || e.metaKey || view !== 'work' || $('app').hidden || document.querySelector('dialog[open],#menu:popover-open')) return;
  const t = e.target; if (t.matches('textarea,select,input:not([type=range])') || t.matches('button:focus-visible')) return;
  e.preventDefault(); spaceUsed = true; if (e.repeat || !panels.length && team().length < 2) return;
  const p = panels.find(p => p.el.matches(':hover')) || panels.find(p => p.el.matches(':focus-visible')); p ? tap(p) : playAll();
}, true);
addEventListener('keyup', e => { if (e.key === ' ' && spaceUsed) { spaceUsed = false; e.preventDefault() } }, true);
function tap(p) { if (p.screen.querySelector('video')) control(p, !isOn(p)); else if (p.screen.querySelector('iframe')) p.el.classList.add('live') }
/* Clicking inside an embedded player should bring its panel forward too. */
addEventListener('blur', () => setTimeout(() => { const p = panels.find(p => p.el.contains(document.activeElement)); if (p) raise(p) }));

/* Players that can be controlled from here: files, YouTube and Vimeo. Other sites keep that to themselves. */
const YT = 'https://www.youtube.com', VIMEO = 'https://player.vimeo.com';
function control(p, go) {
  const m = p.screen.querySelector('video'), f = p.screen.querySelector('iframe');
  if (m) { go ? start(p, m) : m.pause(); return true }
  if (!f) return null; const home = new URL(f.src).origin;
  if (home === YT) f.contentWindow.postMessage(JSON.stringify({ event: 'command', func: go ? 'playVideo' : 'pauseVideo', args: [] }), YT);
  else if (home === VIMEO) f.contentWindow.postMessage(JSON.stringify({ method: go ? 'play' : 'pause' }), VIMEO);
  else return false;
  return true;
}
/* Starts a video and makes sure it really moves. One that is stuck gets loaded again at the same point. */
function start(p, m) {
  const from = m.ended ? 0 : m.currentTime, turn = p.turn; clearTimeout(p.check);
  m.play().catch(e => { if (e.name === 'NotAllowedError' && !p.dead) { m.muted = true; m.play().then(() => toast('The browser only allowed a video to start without sound. Use its speaker button.')).catch(() => { }) } });
  // Waiting for data is not being stuck, so a slow site gets longer.
  const look = tries => { p.check = setTimeout(() => {
    if (p.dead || turn !== p.turn || !p.el.contains(m) || m.paused || m.ended || m.seeking || Math.abs(m.currentTime - from) > .05) return;
    if (tries) return look(tries - 1);
    if (Date.now() - (p.renewed || 0) < 20000) return message(p, thing(p.ref), 'This video stopped arriving.'); // it was just tried
    p.renewed = Date.now(); p.fresh = true; p.time = m.currentTime; p.paused = false; show(p) }, 2500) };
  look(m.currentSrc.includes('/stream/') ? 9 : 2);
}
/* Seconds into the video, or null when the site doesn't say. */
function position(p) { const m = p.screen.querySelector('video'); if (m) return m.readyState ? m.currentTime : p.want || 0; return p.screen.querySelector('iframe') ? p.at ?? null : 0 }
/* Whether it is playing, asked of the video itself where there is one, so a note kept here can't go out of date. */
/* Each player gets its video through one of several ports, because a browser only makes six connections to any one. */
let ports = [], nextPort = 0;
const through = src => ports.length && src.startsWith('/') ? 'http://127.0.0.1:' + ports[nextPort++ % ports.length] + src : src;
const isOn = p => { const m = p.screen.querySelector('video'); return m ? !m.paused && !m.ended : !!p.on };
const setOn = (p, on) => { p.on = on; p.el.classList.toggle('on', on); labelPlay() };
const teamOn = () => panels.some(isOn) || team().some(w => w.id !== me && w.on);
function labelPlay() {
  const on = panels.some(isOn), loud = panels.some(isLoud); if (on !== anyOn || loud !== anyLoud) { anyOn = on; anyLoud = loud; if (started) tell('here') }
  const q = $('muteAll'); if (q) q.textContent = teamLoud() ? 'Mute all' : 'Unmute all';
  const b = $('playAll'); if (b) b.textContent = teamOn() ? 'Pause all' : 'Play all';
}
/* Muting keeps each video's own volume, so unmuting brings back what was set. */
const reachable = p => { const f = p.screen.querySelector('iframe'); return !!p.screen.querySelector('video') || (f && [YT, VIMEO].includes(new URL(f.src).origin)) };
const isLoud = p => { const m = p.screen.querySelector('video'); return m ? !m.muted : reachable(p) && !p.sound?.muted };
const teamLoud = () => panels.some(isLoud) || team().some(w => w.id !== me && w.loud);
function muteAll(quiet) {
  for (const p of panels) {
    const m = p.screen.querySelector('video'), f = p.screen.querySelector('iframe'); if (m) { m.muted = quiet; continue }
    if (!reachable(p)) { offerSwitch(p); continue }
    p.sound = { volume: p.sound?.volume || 1, muted: quiet };
    if (new URL(f.src).origin === YT) f.contentWindow.postMessage(JSON.stringify({ event: 'command', func: quiet ? 'mute' : 'unMute', args: [] }), YT);
    else f.contentWindow.postMessage(JSON.stringify({ method: 'setVolume', value: quiet ? 0 : p.sound.volume }), VIMEO);
  }
  labelPlay();
}
function muteButton() { const b = btn('Mute all', () => { const quiet = teamLoud(); tell('mute', { quiet }); muteAll(quiet) }); b.id = 'muteAll'; return b }
let toldLimits = false;
function playAll() {
  const go = !teamOn(); tell('control', { go }); controlAll(go);
}
function controlAll(go) {
  const left = panels.filter(p => control(p, go) === false), n = left.length; left.forEach(offerSwitch);
  if (n && !toldLimits) { toldLimits = true; toast((n === 1 ? 'One video uses its website’s player, which' : n + ' videos use their websites’ players, which') + ' the app can’t control. Switch them to the app’s player to include them.') }
}

function step(p, by) { const n = p.i + by; if (!p.queue || p.dead || n < 0 || n >= p.queue.length) return; p.i = n; p.ref = p.queue[n]; thing(p.ref) ? show(p) : step(p, by) }
/* ---------- how pictures and videos are shown ---------- */
/* Crops and adjustments are kept with the item and applied while showing it, so the file stays as it is.
   First comes the picture, turned and straightened in a frame it always fills. The crop is a part of that frame. */
const PLAIN = { light: 100, contrast: 100, color: 100, warm: 0, sharp: 0, blur: 0, tilt: 0, rot: 0, fx: 1, fy: 1, bg: '', bgTol: 0, bgAll: false }, WHOLE = { x: 0, y: 0, w: 1, h: 1 };
function editOf(ref) { if (ref[0] === 'p') return { ...PLAIN, ...S.photoEdits?.[ref.slice(2)] }; const v = item(ref.slice(2)); return { ...PLAIN, ...v?.edit, color: v?.color ?? 100 } }
const shaped = (ratio, e) => { const c = e.crop || WHOLE; return (e.rot % 180 ? 1 / ratio : ratio) * c.w / c.h };
/* Straightening zooms in just enough to leave no empty corners. */
const cover = (e, ratio) => { const a = Math.abs(e.tilt) * Math.PI / 180, r = e.rot % 180 ? 1 / ratio : ratio; return Math.cos(a) + Math.sin(a) * Math.max(r, 1 / r) };
/* blur is the unit of a hundredth of the shown width. */
function filterOf(e, unit) {
  const f = []; if (e.light !== 100) f.push(`brightness(${e.light}%)`); if (e.contrast !== 100) f.push(`contrast(${e.contrast}%)`); if (e.color !== 100) f.push(`saturate(${e.color}%)`);
  if (e.warm || e.sharp) {
    const id = 'look' + (e.warm + 100) + '-' + e.sharp; let box = $('looks');
    if (!box) { document.body.insertAdjacentHTML('beforeend', '<svg id="looks" width="0" height="0" style="position:absolute" aria-hidden="true"></svg>'); box = $('looks') }
    if (!$(id)) { const w = e.warm / 400, a = e.sharp / 100; box.insertAdjacentHTML('beforeend', `<filter id="${id}" x="0" y="0" width="1" height="1" color-interpolation-filters="sRGB"><feColorMatrix values="${1 + w} 0 0 0 0 0 1 0 0 0 0 0 ${1 - w} 0 0 0 0 0 1 0"/>${a ? `<feConvolveMatrix order="3" preserveAlpha="true" edgeMode="duplicate" kernelMatrix="0 ${-a} 0 ${-a} ${1 + 4 * a} ${-a} 0 ${-a} 0"/>` : ''}</filter>`) }
    f.push(`url(#${id})`);
  }
  if (e.blur) f.push(`blur(${unit(e.blur * .02)})`); return f.join(' ');
}
/* ---------- plain backgrounds ---------- */
/* Which background to take away from a photo, as "color strength everywhere". Nothing for videos and moving pictures. */
const stillPhoto = t => !!t?.img && (t.v ? t.v.kind === 'photo' : !isGif(t.p));
function cutFor(t, e) {
  if (!stillPhoto(t) || e.bg === 'keep') return ''; const all = S.settings.bg || 'off', color = e.bg || (all === 'off' ? '' : 'auto-' + all); return color && [color, e.bgTol || S.settings.bgTol || 40, e.bgAll ? 1 : 0].join(' ');
}
/* Takes away the white or black that reaches in from the edges, or all of it. Returns nothing when the photo has no such
   background. What is half background, like the rim of a soft edge, gets half see-through and loses the color. */
function cutOut(src, w, h, how, max = 2600) {
  let [color, strength, all] = how.split(' '); const top = 8 + strength * 1.2, low = top * .35, k = Math.min(1, max / Math.max(w, h)), W = Math.max(1, Math.round(w * k)), H = Math.max(1, Math.round(h * k));
  const c = el('canvas'); c.width = W; c.height = H; const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(src, 0, 0, W, H); const img = x.getImageData(0, 0, W, H), d = img.data, n = W * H;
  const white = i => 255 - Math.min(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]), black = i => Math.max(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]);
  const rim = []; for (let i = 0; i < W; i++) rim.push(i, n - W + i); for (let i = 1; i < H - 1; i++) rim.push(i * W, i * W + W - 1);
  if (color.startsWith('auto')) { // most of the rim has to be that color
    const share = far => rim.reduce((a, i) => a + (d[i * 4 + 3] > 128 && far(i) < top), 0) / rim.length, want = color.slice(5), a = want === 'black' ? 0 : share(white), b = want === 'white' ? 0 : share(black); if (Math.max(a, b) < .5) return null; color = a >= b ? 'white' : 'black';
  }
  const far = color === 'white' ? white : black, base = color === 'white' ? 255 : 0, seen = new Uint8Array(n), queue = new Uint32Array(n); let end = 0;
  const add = i => { if (!seen[i] && far(i) < top) { seen[i] = 1; queue[end++] = i } };
  if (+all) for (let i = 0; i < n; i++) add(i); else { rim.forEach(add); for (let at = 0; at < end; at++) { const i = queue[at], m = i % W; if (m) add(i - 1); if (m < W - 1) add(i + 1); if (i >= W) add(i - W); if (i < n - W) add(i + W) } }
  const next = i => { const m = i % W, l = []; if (m) l.push(i - 1); if (m < W - 1) l.push(i + 1); if (i >= W) l.push(i - W); if (i < n - W) l.push(i + W); return l };
  // The rim of the subject is mixed with the background. Going in from it finds the subject's own color, and coming back
  // out each pixel gets that color, as see-through as it was mixed. An outline of another color isn't a mix, so it stays.
  const layers = [[], [], [], []], deep = new Uint8Array(n); let edge = []; for (let at = 0; at < end; at++) edge.push(...next(queue[at]).filter(i => !seen[i]));
  for (let k = 0; k < 4; k++) { const more = []; for (const i of edge) if (!deep[i]) { deep[i] = k + 1; layers[k].push(i); more.push(...next(i).filter(j => !seen[j] && !deep[j])) } edge = more }
  const own = new Map(), done = new Set(), far3 = f => color === 'white' ? 255 - Math.min(...f) : Math.max(...f); layers[3].forEach(i => own.set(i, [d[i * 4], d[i * 4 + 1], d[i * 4 + 2]]));
  const settle = i => {
    const from = next(i).find(j => own.has(j)); if (from === undefined) return false; const f = own.get(from), a = Math.min(1, far(i) / Math.max(1, far3(f))), q = i * 4;
    if (Math.abs(a * f[0] + (1 - a) * base - d[q]) + Math.abs(a * f[1] + (1 - a) * base - d[q + 1]) + Math.abs(a * f[2] + (1 - a) * base - d[q + 2]) > 60) { own.set(i, [d[q], d[q + 1], d[q + 2]]); return true }
    own.set(i, f); done.add(i); fixed.push([q, f, a]); return true;
  }, fixed = [];
  for (let k = 2; k >= 0; k--) layers[k].forEach(settle);
  let ring = layers[0]; for (let k = 0; k < 3; k++) { const more = new Set(); for (const i of ring) for (const j of next(i)) if (seen[j] === 1) { seen[j] = 2; more.add(j) } ring = [...more].filter(i => far(i) > low * .5 && settle(i)) }
  for (let at = 0; at < end; at++) {
    const i = queue[at] * 4, a = Math.max(0, (far(queue[at]) - low) / (top - low)); if (done.has(queue[at])) continue; d[i + 3] *= a; if (a > .02) for (let j = i; j < i + 3; j++) d[j] = (d[j] - (1 - a) * base) / a;
  }
  for (const [q, f, a] of fixed) { d[q] = f[0]; d[q + 1] = f[1]; d[q + 2] = f[2]; d[q + 3] *= a }
  x.putImageData(img, 0, 0); return c;
}
/* One at a time, and kept for when the same photo is opened again. */
const cuts = new Map(); let cutting = Promise.resolve();
function cutPicture(src, how) {
  const key = src + ' ' + how; if (!cuts.has(key)) {
    cuts.set(key, cutting = cutting.catch(() => { }).then(async () => { const i = await loaded(src), c = cutOut(i, i.naturalWidth, i.naturalHeight, how); await new Promise(r => setTimeout(r)); return c ? URL.createObjectURL(await new Promise(r => c.toBlob(r))) : src }));
    if (cuts.size > 60) { const [old, job] = cuts.entries().next().value; cuts.delete(old); job.then(u => u.startsWith('blob:') && URL.revokeObjectURL(u), () => { }) }
  }
  return cuts.get(key);
}
function background(p, m) {
  const t = thing(p.ref), how = cutFor(t, editOf(p.ref)); if (!t?.img || (m.dataset.cut || '') === how) return; m.dataset.cut = how; const same = () => m.dataset.cut === how && m.isConnected;
  if (!how) { m.src = t.img; return } cutPicture(t.img, how).then(u => { if (same() && m.src !== u) m.src = u }).catch(() => { });
}
/* Applies it to a player, whatever it is showing. Players from websites only get the colors. */
function dress(p) {
  const e = editOf(p.ref), m = p.screen.querySelector(':scope>video,:scope>img,:scope>iframe'), site = p.el.classList.contains('embed'), moved = !site && !!(e.crop || e.rot || e.tilt || e.fx < 0 || e.fy < 0);
  p.el.classList.toggle('edited', moved || !!e.blur); if (!m) { if (p.natural) reshape(p, p.natural); return } if (m.tagName === 'IMG') background(p, m); const st = m.style; st.filter = filterOf(e, n => n + 'cqw');
  if (moved && p.natural) {
    const c = e.crop || WHOLE, k = cover(e, p.natural), side = e.rot % 180, W = 100 / c.w, H = 100 / c.h;
    Object.assign(st, { left: (.5 - c.x) * W + '%', top: (.5 - c.y) * H + '%', width: side ? H + 'cqh' : W + '%', height: side ? W + 'cqw' : H + '%', maxWidth: 'none', transform: `translate(-50%,-50%) scale(${e.fx * k},${e.fy * k}) rotate(${e.rot + e.tilt}deg)` });
  } else Object.assign(st, { left: '', top: '', width: '', height: '', transform: '' });
  if (p.natural) { reshape(p, site ? p.natural : shaped(p.natural, e)); p.el.style.setProperty('--ratio', p.ratio || 1) }
}
/* The same, drawn: for the editor, small pictures and saved copies. */
function drawn(src, w, h, e, max = Infinity, whole = false) {
  const side = e.rot % 180, W = side ? h : w, H = side ? w : h, crop = e.crop || WHOLE, c = whole ? WHOLE : crop, k = Math.min(1, max / Math.max(W * c.w, H * c.h)), can = el('canvas'), x = can.getContext('2d'), z = cover(e, w / h);
  can.width = Math.max(1, Math.round(W * c.w * k)); can.height = Math.max(1, Math.round(H * c.h * k)); x.imageSmoothingQuality = 'high';
  const f = filterOf(e, n => n / 100 * W * crop.w * k + 'px'); if (f) x.filter = f;
  x.scale(k, k); x.translate((.5 - c.x) * W, (.5 - c.y) * H); x.scale(e.fx * z, e.fy * z); x.rotate((e.rot + e.tilt) * Math.PI / 180); x.drawImage(src, -w / 2, -h / 2, w, h); return can;
}
const COLORS = [120, 100, 90, 80, 70, 60, 50, 40, 0];
/* Whether a player repeats: what was chosen on it, or else the setting. A list being played in order moves on instead. */
const loops = (p, v) => p.loop ?? (!!v && (!p.queue || !!p.solo) && (v.kind === 'gif' || !!S.settings.loop && v.kind !== 'audio'));
const sawAll = v => { if (v && !item(v.id)?.watched) act('update', { id: v.id, watched: true }) };
function ended(p, v) {
  sawAll(v); if (p.dead) return;
  const f = p.screen.querySelector('iframe'), home = f && new URL(f.src).origin;
  if (f && loops(p, v)) {
    const say = x => f.contentWindow.postMessage(JSON.stringify(x), home);
    if (home === YT) { say({ event: 'command', func: 'seekTo', args: [0, true] }); say({ event: 'command', func: 'playVideo', args: [] }) } else { say({ method: 'setCurrentTime', value: 0 }); say({ method: 'play' }) } return;
  }
  if (p.solo) return; if (S.settings.loop && p.queue && p.i === p.queue.length - 1 && v?.kind !== 'audio') p.i = -1; step(p, 1);
}

function panelMenu(anchor, p, t) {
  const m = p.screen.querySelector('video');
  menu(anchor, [m && t.v.kind !== 'audio' || (t.v && t.v.url && !m) ? ['Use this frame as thumbnail', () => useFrame(p)] : null,
    canEdit(p, t) && [t.img ? 'Crop and edit…' : 'Crop and adjust…', () => openEditor(p.ref, p)],
    t.v && !t.v.image && ['Make a clip…', () => openClipper(p)],
    m && [m.loop ? 'Stop repeating' : 'Repeat', () => { p.loop = m.loop = !m.loop }],
    m && ['Speed: ' + m.playbackRate + '×', () => menu(anchor, ['Speed', ...[.25, .5, .75, 1, 1.25, 1.5, 2].map(s => [s + '×', () => { m.playbackRate = s }])])],
    t.v && t.v.kind !== 'audio' && ['Color: ' + (item(t.v.id)?.color ?? 100) + '%', () => menu(anchor, ['Color of this video', ...COLORS.map(c => [c ? c + '%' + (c === 100 ? ' (as it is)' : '') : 'Black and white', () => act('update', { id: t.v.id, color: c })])])],
    t.v && t.v.url && !t.v.hasFile && p.el.classList.contains('embed') && ['Switch to the app’s player', () => switchPlayer(p)],
    m && m.src.includes('/stream/') && ['Switch to the site’s player', () => { p.force = 'site'; show(p) }],
    !S.shelf.refs.includes(p.ref) && ['Put on the Shelf', () => toShelf([p.ref])],
    !p.solo && p.angle && ['Turn back straight', () => spin(p, 0)],
    p.solo ? ['Open on the page', () => { const x = alone(p); closeHere(); go('work'); addPanel(x.ref, { ...x, queue: undefined, i: 0 }) }] : ['Move to another window…', () => sendMenu(anchor, p)],
    ['Full screen', () => p.el.requestFullscreen().catch(() => toast('Full screen isn’t available here.'))],
    t.v && t.v.url && ['Open the website', () => window.open(t.v.url, '_blank', 'noopener')]]);
}
/* Our own controls, so that the picture itself can be dragged. */
function mediaControls(p, m) {
  const c = el('div', 'ctl'), b = btn('', () => control(p, m.paused), '', 'Play'), at = el('span', '', '0:00'), seek = el('input'), mute = btn('', () => { m.muted = !m.muted }, '', 'Mute'), vol = el('input');
  for (const [i, label, max] of [[seek, 'Position', 1000], [vol, 'Volume', 100]]) { i.type = 'range'; i.min = 0; i.max = max; i.setAttribute('aria-label', label) }
  seek.className = 'seek'; vol.className = 'vol'; seek.value = 0; let held = false;
  const draw = () => { b.textContent = m.paused ? '▶' : '❚❚'; b.setAttribute('aria-label', m.paused ? 'Play' : 'Pause'); mute.textContent = m.muted || !m.volume ? '🔇' : '🔊'; mute.setAttribute('aria-label', m.muted ? 'Unmute' : 'Mute'); vol.value = m.muted ? 0 : m.volume * 100;
    at.textContent = clock(m.currentTime) + ' / ' + (isFinite(m.duration) ? clock(m.duration) : '–'); if (!held && m.duration) seek.value = m.currentTime / m.duration * 1000; seek.setAttribute('aria-valuetext', at.textContent) };
  seek.oninput = () => { held = true; if (m.duration) m.currentTime = seek.value / 1000 * m.duration }; seek.onchange = () => { held = false };
  vol.oninput = () => { m.volume = vol.value / 100; m.muted = false };
  ['timeupdate', 'play', 'pause', 'volumechange', 'loadedmetadata', 'seeked'].forEach(n => m.addEventListener(n, draw)); draw();
  c.append(b, seek, at, mute, vol); return c;
}
async function show(p) {
  clearTimeout(p.timer); const t = thing(p.ref), turn = p.turn = (p.turn || 0) + 1; if (!t) return;
  if (clipper?.p === p) closeClipper();
  p.el.setAttribute('aria-label', t.title); p.at = undefined; p.el.classList.remove('live', 'embed'); p.soundSet = false; clearTimeout(p.check);
  const at = p.want = p.time, still = p.paused; p.on = still ? false : undefined; p.el.classList.remove('on'); labelPlay(); p.time = 0; p.paused = false;
  const title = el('b', '', (p.queue && !p.solo ? `${p.i + 1}/${p.queue.length} · ` : '') + t.title), more = btn('⋯', () => panelMenu(more, p, t), '', 'More'); title.title = t.title;
  p.bar.replaceChildren(title, ...(p.queue && p.queue.length > 1 ? [btn('‹', () => step(p, -1), '', 'Previous'), btn('›', () => step(p, 1), '', 'Next')] : []), ...(p.solo ? [] : [turnButton(p)]), more, p.solo ? btn('⤢', () => p.el.requestFullscreen().catch(() => { }), '', 'Full screen') : btn('⤢', () => fill(p), '', 'Fill the page'), btn('✕', () => closePanel(p), '', p.solo ? 'Close (Esc)' : 'Close'));
  const local = src => {
    const m = el('video'); m.autoplay = !still; m.playsInline = true; if (t.pic) m.poster = t.pic;
    // An old player can still report in after it was replaced; it must not speak for the new one.
    const current = () => p.el.contains(m); m.onplay = () => { m.dataset.began = 1; if (current()) setOn(p, true) }; m.onpause = () => current() && setOn(p, false);
    if (p.sound) { m.volume = p.sound.volume; m.muted = p.sound.muted } m.onvolumechange = () => { p.sound = { volume: m.volume, muted: m.muted }; if (current()) labelPlay() };
    m.loop = loops(p, t.v); let near = false; m.addEventListener('timeupdate', () => { if (m.loop && !near && t.v.kind !== 'gif' && m.currentTime > m.duration - .6) { near = true; if (current()) sawAll(t.v) } }); m.defaultPlaybackRate = m.playbackRate = p.rate; m.onratechange = () => { p.rate = m.playbackRate };
    m.onended = () => ended(p, t.v); m.onerror = () => {
      if (!m.getAttribute('src')) return; if (!src.startsWith('/stream/')) return message(p, t, 'This file won’t play here.');
      // Addresses of streamed videos run out after a while. Ask for a new one, once.
      if (Date.now() - (p.renewed || 0) > 60000) { p.renewed = Date.now(); p.fresh = true; p.time = m.currentTime || at; p.paused = m.paused && m.readyState > 0; show(p) } else message(p, t, 'The site stopped sending this video.') };
    m.onloadedmetadata = () => { if (at) m.currentTime = at; if (m.videoWidth) setRatio(p, m.videoWidth / m.videoHeight) };
    m.onresize = () => { if (m.videoWidth) setRatio(p, m.videoWidth / m.videoHeight) }; if (src.startsWith('/')) m.crossOrigin = 'use-credentials'; m.preload = 'auto'; m.src = through(src);
    p.screen.replaceChildren(m, ...(t.v.kind === 'audio' && !t.pic ? [el('div', 'sound', t.title)] : []), mediaControls(p, m));
    if (t.v.kind === 'audio') { if (t.pic) { const i = new Image(); i.onload = () => setRatio(p, i.naturalWidth / i.naturalHeight); i.src = t.pic } else setRatio(p, 16 / 9) }
  };
  if (t.img) {
    const i = el('img'); i.onload = () => { if (turn === p.turn) setRatio(p, i.naturalWidth / i.naturalHeight) }; i.src = t.img; i.alt = t.title; i.draggable = false;
    p.screen.replaceChildren(i); if (p.queue) p.timer = setTimeout(() => step(p, 1), 8000); return;
  }
  if (t.v.hasFile) return local('/media/' + t.v.id);
  if (t.v.clipOf) return message(p, t, 'This clip’s file isn’t ready or is missing.');
  if (!t.v.url) return message(p, t, 'This file has been moved or deleted.');
  p.screen.replaceChildren(el('div', 'msg', 'Opening…'));
  let r, why = ''; try { r = await api('player', { id: t.v.id }) } catch (e) { r = { type: 'none' } }
  // The app's own player: when the site has none, for videos on X, or because the person prefers it. YouTube and Vimeo
  // players already do what the app needs, and music widgets show more than sound.
  const site = r.type === 'embed' ? new URL(r.src).hostname : '', keep = /(^|\.)(youtube\.com|vimeo\.com|spotify\.com|soundcloud\.com|podcasts\.apple\.com)$/.test(site);
  const own = p.force ? p.force === 'app' : r.type === 'none' || site === 'platform.twitter.com' || site === 'embed.reddit.com' || (S.settings.player === 'app' && !keep);
  if (own && r.type !== 'media' && S.tools.ready) {
    if (!p.dead && turn === p.turn) p.screen.replaceChildren(el('div', 'msg', 'Finding the video…'));
    try { r = await api('stream', { id: t.v.id, fresh: !!p.fresh }); p.fresh = false } catch (e) { why = e.message }
  }
  p.why = why;
  if (p.dead || turn !== p.turn) return;
  if (r.kind && t.v.kind !== r.kind) { t.v.kind = r.kind; refresh().catch(() => { }) }
  if (r.type === 'media') { opened(t.v); return local(r.src) }
  // Reddit's own version is a whole post with buttons around it, so it is only shown when asked for, or when there is no video.
  if (site === 'embed.reddit.com' && !p.force && !/no video in this post/.test(why)) return message(p, t, !S.tools.ready ? 'Reddit videos need the download tools.' : why || 'Reddit didn’t give the app this video.');
  if (r.type === 'none') return message(p, t, S.tools.ready ? 'The app couldn’t play this link. ' + why : 'The app couldn’t find this site’s player. With the download tools, it can usually play the video itself.');
  const src = new URL(r.src), f = el('iframe'), shield = el('div', 'shield'); f.title = t.title; shield.title = 'Drag to move. Click to use the player.';
  // No pop-ups, and no taking over the app window.
  f.sandbox = 'allow-scripts allow-same-origin allow-forms allow-presentation';
  f.allow = 'autoplay; fullscreen; encrypted-media; picture-in-picture'; f.referrerPolicy = 'strict-origin-when-cross-origin';
  if (src.origin === YT || src.origin === VIMEO) {
    p.at = at; if (!still) src.searchParams.set('autoplay', 1);
    if (at) src.origin === YT ? src.searchParams.set('start', Math.floor(at)) : src.hash = 't=' + Math.floor(at) + 's';
  }
  if (src.origin === YT) f.onload = () => f.contentWindow.postMessage('{"event":"listening","id":1,"channel":"widget"}', YT);
  // Posts and music players have no fixed shape; short videos are tall.
  setRatio(p, /platform\.twitter|embed\.reddit|soundcloud|spotify|podcasts\.apple|mixcloud|instagram/.test(src.hostname) ? null : /tiktok/.test(src.hostname) || /\/shorts\//.test(t.v.url) ? 9 / 16 : 16 / 9);
  f.src = src.href; p.screen.replaceChildren(f, shield); p.el.classList.add('embed', 'live'); dress(p);
  if (src.hostname === 'platform.twitter.com') p.timer = setTimeout(() => { if (!p.dead && turn === p.turn) xNote(p, t, 'Not showing? ' + (why || 'X hides some posts from people who aren’t signed in, such as age-restricted ones.')) }, 6000);
  if (src.hostname === 'embed.reddit.com') p.timer = setTimeout(() => { if (!p.dead && turn === p.turn) xNote(p, t, 'Not showing? ' + (why || 'Reddit hides some posts from people who aren’t signed in.')) }, 6000);
}
addEventListener('message', e => {
  if (e.origin === 'https://platform.twitter.com' && /rendered|resize/.test(JSON.stringify(e.data))) { const p = everyPanel().find(p => p.screen.querySelector('iframe')?.contentWindow === e.source); if (p && !/signed in|sign-in/.test(p.why || '')) { clearTimeout(p.timer); p.screen.querySelector('.xnote')?.remove() } return }
  if (e.origin !== YT && e.origin !== VIMEO) return;
  const p = everyPanel().find(p => p.screen.querySelector('iframe')?.contentWindow === e.source); if (!p) return;
  let d; try { d = typeof e.data === 'string' ? JSON.parse(e.data) : e.data } catch { return }
  if (e.origin === VIMEO) {
    if (d.event === 'ready') { if (p.sound) e.source.postMessage(JSON.stringify({ method: 'setVolume', value: p.sound.muted ? 0 : p.sound.volume }), VIMEO); ['play', 'pause', 'timeupdate', 'ended', 'volumechange'].forEach(value => e.source.postMessage(JSON.stringify({ method: 'addEventListener', value }), VIMEO)); ['getVideoWidth', 'getVideoHeight'].forEach(method => e.source.postMessage(JSON.stringify({ method }), VIMEO)) }
    if (d.method === 'getVideoWidth') p.vw = d.value; if (d.method === 'getVideoHeight') p.vh = d.value; if (d.method && p.vw && p.vh) setRatio(p, p.vw / p.vh);
    if (d.event === 'timeupdate') p.at = d.data.seconds; if (d.event === 'volumechange') { p.sound = { volume: d.data.volume || p.sound?.volume || 1, muted: !d.data.volume }; labelPlay() }
    if (d.event === 'play' || d.event === 'pause') setOn(p, d.event === 'play');
    if (d.event === 'ended') { setOn(p, false); ended(p, item(p.ref.slice(2))) }
    return;
  }
  if (typeof d.info?.currentTime === 'number') p.at = d.info.currentTime;
  if (typeof d.info?.volume === 'number') {
    if (p.sound && !p.soundSet) { const say = (func, ...args) => e.source.postMessage(JSON.stringify({ event: 'command', func, args }), YT); say('setVolume', p.sound.volume * 100); say(p.sound.muted ? 'mute' : 'unMute') }
    else p.sound = { volume: d.info.volume / 100, muted: !!d.info.muted }; p.soundSet = true; labelPlay();
  }
  const state = d.event === 'onStateChange' ? d.info : d.info?.playerState;
  if (state === 1 || state === 2 || state === 0) setOn(p, state === 1);
  if (state === 1) p.ran = true; if (state === 0 && p.ran) { p.ran = false; ended(p, item(p.ref.slice(2))) }
});
function xNote(p, t, text) {
  if (p.screen.querySelector('.xnote')) return; const n = el('div', 'xnote' + (/signed in|sign-in/.test(t.v.url && p.why || '') ? ' stay' : ''), text);
  n.append(btn('Open the website', () => window.open(t.v.url, '_blank', 'noopener'), ''), /signed in/.test(text) && S.signin === 'off' ? btn('Use my sign-in…', signinSettings, '') : btn('Try downloading it', () => download(t.v), ''), btn('Dismiss', () => n.remove(), '')); p.screen.append(n);
}
function message(p, t, text) {
  const m = el('div', 'msg', text), r = el('div');
  if (/signed in|sign-in/.test(text) && S.signin === 'off') r.append(btn('Use my sign-in…', signinSettings, 'btn go'));
  if (t.v.url && !S.tools.ready) r.append(btn('Get the download tools', async () => { if (await getTools()) show(p) }, 'btn go'));
  else if (canGet(t.v)) r.append(btn('Download it', () => download(t.v), 'btn go'));
  if (onReddit(t.v)) r.append(btn('Try again', () => { p.fresh = true; show(p) }), btn('Show the Reddit post', () => { p.force = 'site'; show(p) }));
  if (t.v.url) r.append(btn('Open the website', () => window.open(t.v.url, '_blank', 'noopener'))); m.append(r); p.screen.replaceChildren(m);
}

/* ---------- frames and clips ---------- */
/* The downloaded copy in this player, or null after saying what to do first. */
function ownCopy(p, why, streamOk) {
  const v = item(p.ref.slice(2)), m = p.screen.querySelector('video');
  if (streamOk && m && m.src.includes('/stream/')) return m;
  if (!v.hasFile) { v.clipOf || !v.url ? toast('This file is missing.') : toast(why + ', this has to be downloaded first.', 'Download', () => download(v)); return null }
  if (!m || !m.src.includes('/media/')) { p.time = position(p) || 0; show(p); toast('Switched to your downloaded copy. Choose this again when it’s ready.'); return null }
  return m;
}
async function useFrame(p) {
  const v = item(p.ref.slice(2)), m = ownCopy(p, 'To pick a frame', true); if (!m) return;
  if (!m.videoWidth) return toast('Wait for the picture to appear, then try again.');
  const k = Math.min(1, 960 / m.videoWidth), c = el('canvas'); c.width = m.videoWidth * k; c.height = m.videoHeight * k;
  c.getContext('2d').drawImage(m, 0, 0, c.width, c.height);
  if (await act('update', { id: v.id, frame: c.toDataURL('image/jpeg', .88).split(',')[1] })) toast('Thumbnail updated');
}
let clipper = null;
function closeClipper() { if (!clipper) return; clearInterval(clipper.tick); clipper.form.remove(); clipper = null }
function openClipper(p) {
  closeClipper(); const m = ownCopy(p, 'To make a clip'); if (!m) return;
  if (!m.duration) return toast('Wait for it to load, then try again.');
  const v = item(p.ref.slice(2)), form = el('form', 'clip'), err = el('div', 'err'), me = clipper = { p, form, tick: 0 }; err.setAttribute('role', 'alert');
  const nextName = () => (v.title || 'Clip') + ' – clip ' + (S.items.filter(x => x.clipOf === v.id).length + 1), name = el('input'); name.value = nextName();
  const from = Math.min(m.currentTime, Math.max(0, m.duration - 1));
  const field = (text, value) => { const l = el('label', '', text), i = el('input'); i.value = clock(value, true); i.setAttribute('aria-label', text + ' time'); l.append(i, btn('Set here', () => { i.value = clock(m.currentTime, true) }, '', text + ': use the current point')); return [l, i] };
  const [a, ai] = field('Start', from), [b, bi] = field('End', Math.min(m.duration, from + 10)), nl = el('label', 'name', 'Name'); nl.append(name);
  const range = () => { const s = seconds(ai.value), e = Math.min(seconds(bi.value), m.duration); if (!(e - s >= .2)) { err.textContent = 'The end has to come after the start. Times look like 1:23.5'; return null } err.textContent = ''; return [s, e] };
  const preview = () => { const r = range(); if (!r) return; clearInterval(me.tick); m.currentTime = r[0]; m.play();
    // Checked often, because the browser's own time updates are too coarse to stop neatly.
    me.tick = setInterval(() => { if (m.currentTime >= r[1] || m.ended) { m.pause(); clearInterval(me.tick) } }, 30) };
  const save = btn('Save clip', null, 'go'); save.type = 'submit';
  form.append(a, b, nl, btn('Preview', preview, ''), save, btn('Done', closeClipper, ''), err);
  form.onsubmit = async e => { e.preventDefault(); const r = range(); if (!r) return; save.disabled = true;
    try { await api('clip', { id: v.id, start: r[0], end: r[1], title: name.value }); await refresh(); tell('changed'); toast('Making your clip', 'Show clips', () => go('clips')); name.value = nextName() }
    catch (x) { err.textContent = x.message } save.disabled = false };
  (p.solo ? $('quick') : stage).append(form);
}

/* ---------- layouts ---------- */
let collected = [], openedLayout = '';
const snapshot = () => ({ panels: panels.map(packed), unsure: panels.filter(p => position(p) === null).length, desk: { x: screenX, y: screenY, w: outerWidth, h: outerHeight } });
async function saveLayout(name) {
  const n = name || await ask('Save page', 'This keeps what is open, where it is, the point each video is at, and its volume. Using a name you already have replaces that one.', '', [['Save']]); if (!n) return;
  const others = team().filter(w => w.id !== me); collected = []; others.forEach(w => tell('collect', { to: w.id }));
  for (let i = 0; i < 20 && collected.length < others.length; i++) await new Promise(r => setTimeout(r, 50));
  const all = [{ from: me, part: mine.part, ...snapshot() }, ...collected].sort((a, b) => a.part - b.part);
  const list = all.flatMap((w, screen) => w.panels.map(({ ref, time, paused, sound, loop, rate, angle, rect }) => ({ ref, time, paused, sound, loop: loop === false ? 'off' : !!loop, rate, angle, ...rect, screen })));
  const real = (await api('desktop').catch(() => ({}))).windows || [];
  const screens = all.map(w => { const r = real.find(x => x.title === titleOf(w.from)); return { ...w.desk, ...(r && { cx: r.l + r.w / 2, cy: r.t + r.h / 2 }) } });
  const done = await act('layout', { name: n, panels: list, screens }); if (done) {
    openedLayout = done.id; drawSide();
    const u = all.reduce((a, w) => a + w.unsure, 0); drawTop();
    toast('Page saved' + (all.length > 1 ? ' across ' + all.length + ' windows' : '') + (u ? `. ${u === 1 ? 'One player’s site doesn’t' : u + ' players’ sites don’t'} share the current point, so ${u === 1 ? 'it' : 'they'} will start from the beginning.` : ', with each video’s current point'));
  }
}
/* One window can turn from page to page without being closed, or leaving full screen. The ones it was on are put away
   with everything that was open there, and come back as they were. */
let slots = [], slot = { state: null }, stayOnPage = false;
const putAway = () => { slot.state = panels.length ? { panels: panels.map(packed), openedLayout, arranged, fitting: { ...fitting, main: null } } : null; if (slot.state && !slots.includes(slot)) slots.push(slot); slots = slots.filter(s => s.state) };
const layoutPanels = (l, k = null) => l.panels.filter(p => k === null || (p.screen || 0) === k).map(({ ref, time, paused, sound, loop, rate, angle, x, y, w, h }) => ({ ref, time, paused, sound, loop: loop === 'off' ? false : loop || undefined, rate, angle, rect: { x, y, w, h } }));
const wide1 = l => (l.screens || []).length < 2, savedAs = s => S.layouts.find(l => l.id === (s === slot ? openedLayout : s.state?.openedLayout));
function slotName(s) { const l = savedAs(s), list = s === slot ? panels : s.state?.panels || []; if (l) return l.name; const t = list.length && thing(list[0].ref)?.title; return t ? 'Unsaved: ' + (t.length > 34 ? t.slice(0, 32) + '…' : t) + (list.length > 1 ? ` and ${list.length - 1} more` : '') : 'Empty page' }
function turnTo(to) {
  if (to === slot) return; go('work'); putAway(); [...panels].forEach(closePanel); slot = to; const k = to.state;
  if (k) { loadPanels(k.panels); arranged = k.arranged; fitting = k.fitting || freshFit(); openedLayout = k.openedLayout; if (!arranged) tile() }
  drawTop(); drawSide(); toast(slotName(slot));
}
const turnToSaved = l => { const known = slots.find(s => s !== slot && savedAs(s) === l); known ? turnTo(known) : wide1(l) ? turnTo({ state: { panels: layoutPanels(l), openedLayout: l.id, arranged: true } }) : openLayout(l) };
/* Every page this window can show by itself: the unsaved ones, then the saved ones. */
function ring() { const open = [...new Set([...slots, slot])]; return [...open.filter(s => !savedAs(s) && (s === slot || s.state)).map(s => ({ now: s === slot, name: slotName(s), go: () => turnTo(s) })), ...S.layouts.filter(wide1).map(l => ({ now: savedAs(slot) === l, name: l.name, go: () => turnToSaved(l) }))] }
function pagesMenu(at) {
  const list = ring().filter(x => !x.now), wide = S.layouts.filter(l => !wide1(l) && savedAs(slot) !== l);
  menu(at, [list.length && 'Turn this window into', ...list.map(x => [x.name, x.go]), wide.length && 'Uses more than one window', ...wide.map(l => [l.name, () => openLayout(l)]), 'New', ['Empty page', () => turnTo({ state: null })],
    otherProfiles().length && 'Pages of another profile', ...otherProfiles().map(p => [p.name, () => useProfile({ id: p.id }, true)])]);
}
addEventListener('keydown', e => {
  if (e.key !== 'PageDown' && e.key !== 'PageUp' || view !== 'work' || e.ctrlKey || e.altKey || e.target.matches?.('input,select,textarea') || $('shelf').contains(e.target) || document.querySelector('dialog[open]')) return;
  const all = ring(), at = all.findIndex(x => x.now); if (all.length < 2) return; e.preventDefault(); if (!e.repeat) all[((at < 0 ? 0 : at) + (e.key === 'PageDown' ? 1 : -1) + all.length) % all.length].go();
});
async function openLayout(l, full) {
  const count = Math.max(1, (l.screens || []).length), sets = Array.from({ length: count }, () => []), wins = team();
  go('work');
  l.panels.forEach(({ ref, time, paused, sound, loop, rate, angle, screen = 0, x, y, w, h }) => sets[Math.min(screen, count - 1)].push({ ref, time, paused, sound, loop: loop === 'off' ? false : loop || undefined, rate, angle, rect: { x, y, w, h } }));
  if (openedLayout !== l.id) { slots = slots.filter(s => savedAs(s) !== l || s === slot); putAway(); slot = { state: null } }
  let part = Math.max(...wins.map(w => w.part));
  wins.forEach((w, k) => { if (w.id === me) { [...panels].forEach(closePanel); loadPanels(sets[k] || []); openedLayout = l.id; drawTop(); drawSide() } else tell('load', { to: w.id, panels: sets[k] || [] }) });
  for (let k = wins.length; k < count; k++) await newWindow(sets[k], { as: { n: mine.n, group: mine.group, part: ++part }, bounds: l.screens[k] });
  if (!full) return;
  for (let i = 0; i < 150 && team().length < count; i++) await new Promise(r => setTimeout(r, 100));
  await fullAll(Array.from({ length: count }, (_, k) => { const s = (l.screens || [])[k]; return s && { x: s.cx ?? s.x + s.w / 2, y: s.cy ?? s.y + s.h / 2 } }));
}

/* ---------- downloads ---------- */
/* Offers the download tools and waits for them. */
async function getTools() {
  if (!S.tools.busy) {
    if (!await ask('Get the download tools?', 'They let the app download videos, and play them itself when a site’s player can’t be used. This fetches two free tools, yt-dlp and FFmpeg, from their official GitHub pages (about 230 MB) and checks they are genuine.', null, [['Get them', true]])) return false;
    if (!await act('tools')) return false;
  }
  toast('Getting the tools. This can take a few minutes.'); while (S.tools.busy) await new Promise(r => setTimeout(r, 1000));
  if (S.tools.error) toast(S.tools.error); return S.tools.ready;
}
async function download(v) {
  if (v.image) { if (await act('download', { id: v.id })) toast('Download started'); return }
  if (S.tools.busy) return toast('Still getting the download tools. Try again when they’re ready.');
  if (!S.tools.ready) {
    if (await ask('Get the download tools?', 'Downloading uses two free tools, yt-dlp and FFmpeg. This fetches them from their official GitHub pages (about 230 MB) and checks they are genuine.', null, [['Get them', true]])) {
      wanted.push(v.id); if (await act('tools')) toast('Getting the tools. Your download starts by itself afterwards.'); watchTools() }
    return;
  }
  if (await act('download', { id: v.id })) toast('Download started');
}
const wanted = [];
async function watchTools() {
  while (S.tools.busy) await new Promise(r => setTimeout(r, 1000));
  if (S.tools.error) { wanted.length = 0; return toast(S.tools.error) }
  if (S.tools.ready) for (const id of wanted.splice(0)) await act('download', { id });
}

/* ---------- photos ---------- */
function photoTile(t, list) {
  const b = btn('', tapped(t.ref, () => openViewer(t.ref, list)), 'pic photo card' + (picked.has(t.ref) ? ' sel' : ''), t.title), i = picture(t.pic); b.append(i);
  shapeOf(b, t.pic, 1.5); i.onload = () => { learn(t.pic, i); if (t.p && !t.p.small) shrink(t.p, i) };
  if (selecting) b.setAttribute('aria-pressed', picked.has(t.ref));
  if (t.v) b.oncontextmenu = e => { e.preventDefault(); menu({ left: e.clientX, top: e.clientY, bottom: e.clientY }, fullMenu(t)) };
  makeDraggable(b, t); return b;
}
/* Make a small copy the first time, so big photo folders open quickly later. */
function shrink(p, i) {
  if (p.small || p.busy) return; p.busy = true;
  const k = Math.min(1, 400 / Math.min(i.naturalWidth, i.naturalHeight)), c = el('canvas'); c.width = i.naturalWidth * k; c.height = i.naturalHeight * k;
  const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(i, 0, 0, c.width, c.height);
  api('photo-thumb', { id: p.id, data: c.toDataURL('image/jpeg', .8).split(',')[1] }).then(() => { p.small = true }, () => { });
}
let vList = [], vAt = 0;
function openViewer(ref, list) { vList = list.filter(t => t.img); vAt = vList.findIndex(t => t.ref === ref); $('viewer').showModal(); drawViewer() }
async function drawViewer() {
  const t = vList[vAt], e = editOf(t.ref), i = $('viewImg'), how = cutFor(t, e), asIs = !how && JSON.stringify(e) === JSON.stringify(PLAIN); i.src = t.img; $('viewer').classList.toggle('cut', !!how);
  if (!asIs) loaded(t.img).then(m => { if (vList[vAt] === t && $('viewer').open) { const c = how && cutOut(m, m.naturalWidth, m.naturalHeight, how); i.src = drawn(c || m, m.naturalWidth, m.naturalHeight, e, 2600).toDataURL(c ? 'image/png' : 'image/jpeg', .92) } }).catch(() => { });
  $('viewImg').alt = $('vName').textContent = t.title; $('vPrev').disabled = !vAt; $('vNext').disabled = vAt === vList.length - 1 }
const vMove = n => { if (vList[vAt + n]) { vAt += n; drawViewer() } };
$('vPrev').onclick = () => vMove(-1); $('vNext').onclick = () => vMove(1);
$('viewer').onkeydown = e => { if (e.key === 'ArrowLeft') vMove(-1); if (e.key === 'ArrowRight') vMove(1) };
$('vEdit').onclick = () => openEditor(vList[vAt].ref);
$('vWork').onclick = () => { $('viewer').close(); play([vList[vAt].ref]) };
$('vList').onclick = () => { $('viewer').close(); choosePlaylist([vList[vAt].ref]) };
async function pickFolder(title) {
  const r = await api('pick');
  return r.typed ? ask(title, 'Paste the full folder address, for example C:\\Users\\you\\Pictures', '', [['Use folder']]) : r.path;
}
async function addFolder() { try { const path = await pickFolder('Choose a photo folder'); if (!path) return; photos = (await api('add-folder', { path })).photos; await refresh(); draw() } catch (e) { toast(e.message) } }
function folderMenu(b) {
  menu(b, [['Add a folder…', addFolder], ['Check for new photos', rescan], ...S.folders.map(f => ['Stop showing ' + f, async () => { try { photos = (await api('remove-folder', { path: f })).photos; await refresh(); draw() } catch (e) { toast(e.message) } }])]);
}

/* ---------- the editor ---------- */
const loaded = src => new Promise((done, fail) => { const i = new Image(); i.onload = () => done(i); i.onerror = () => fail(Error('The picture could not be opened.')); i.src = src });
const canEdit = (p, t) => !!(t.img || t.v?.kind !== 'audio' && p.screen.querySelector('video'));
const SLIDERS = [['light', 'Brightness', 30, 170], ['contrast', 'Contrast', 30, 170], ['color', 'Color', 0, 200], ['warm', 'Warmth', -100, 100], ['sharp', 'Sharpness', 0, 100], ['blur', 'Blur', 0, 100]];
const LOOKS = [['None', {}], ['Vivid', { contrast: 112, color: 135 }], ['Soft', { light: 106, contrast: 86, color: 92 }], ['Warm', { warm: 50, color: 108 }], ['Cool', { warm: -50 }], ['Faded', { light: 110, contrast: 76, color: 70 }], ['Old', { color: 30, warm: 90, contrast: 92 }], ['Black and white', { color: 0, contrast: 112 }]];
const SHAPES = [['Free', 0], ['Original', -1], ['1:1', 1], ['4:3', 4 / 3], ['3:2', 3 / 2], ['16:9', 16 / 9], ['3:4', 3 / 4], ['2:3', 2 / 3], ['9:16', 9 / 16]];
async function openEditor(ref, p) {
  const t = thing(ref), d = $('editDlg'); if (!t || d.open) return; let src, w, h;
  try {
    if (t.img) { src = await loaded(t.img); w = src.naturalWidth; h = src.naturalHeight }
    else { const m = p.screen.querySelector('video'); w = m.videoWidth; h = m.videoHeight; if (!w) return toast('Wait for the picture to appear, then try again.'); src = drawn(m, w, h, PLAIN); src.getContext('2d').getImageData(0, 0, 1, 1) }
  } catch (x) { return toast(x.name === 'SecurityError' ? 'This website doesn’t let its video be edited here. Download it first.' : x.message) }
  // Editing uses a smaller one, so that the sliders keep up.
  const small = Math.max(w, h) > 1600 ? drawn(src, w, h, PLAIN, 1600) : src, sw = small.width, sh = small.height;
  let base = small, cutNow = ''; const still = stillPhoto(t), recut = () => { const how = cutFor(t, e); if (how !== cutNow) { cutNow = how; base = how && cutOut(small, sw, sh, how) || small } };
  let e = editOf(ref), mode = 'crop', shape = 0, held = false; const past = [], keep = () => { past.push(JSON.stringify(e)); undo.disabled = false };
  const area = el('div', 'edArea'), side = el('div', 'edSide'), box = el('div', 'edCrop'), hold = el('div', 'edHold');
  const frame = () => { const q = e.rot % 180; return [q ? h : w, q ? w : h] };
  const put = () => { const c = e.crop || WHOLE; Object.assign(box.style, { left: c.x * 100 + '%', top: c.y * 100 + '%', width: c.w * 100 + '%', height: c.h * 100 + '%' }); const [W, H] = frame(); size.textContent = Math.round(c.w * W) + ' × ' + Math.round(c.h * H) };
  const draw = () => {
    recut(); hold.classList.toggle('see', base !== small); const c = drawn(base, sw, sh, e, 1600, mode === 'crop'); c.setAttribute('role', 'img'); c.setAttribute('aria-label', 'Preview'); hold.replaceChildren(c, ...(mode === 'crop' ? [box] : []));
    const k = Math.min((area.clientWidth - 40) / c.width, (area.clientHeight - 40) / c.height); hold.style.width = c.width * k + 'px'; hold.style.height = c.height * k + 'px'; put();
  };
  /* The crop, as left, top, right and bottom, in parts of the frame. */
  const want = () => { const [W, H] = frame(); return shape === -1 ? W / H : shape };
  const setCrop = c => { e.crop = c.w > .999 && c.h > .999 ? undefined : c; put() };
  const fitShape = () => { const a = want(); if (!a) return; const [W, H] = frame(), q = a * H / W, cw = Math.min(1, q), ch = cw / q; setCrop({ x: (1 - cw) / 2, y: (1 - ch) / 2, w: cw, h: ch }) };
  function resize(how, dx, dy, o) {
    const limit = (v, a, b) => Math.min(b, Math.max(a, v)), min = .03;
    if (!how) return setCrop({ ...o, x: limit(o.x + dx, 0, 1 - o.w), y: limit(o.y + dy, 0, 1 - o.h) });
    let l = o.x, top = o.y, r = o.x + o.w, b = o.y + o.h;
    if (how.includes('w')) l = limit(l + dx, 0, r - min); if (how.includes('e')) r = limit(r + dx, l + min, 1); if (how.includes('n')) top = limit(top + dy, 0, b - min); if (how.includes('s')) b = limit(b + dy, top + min, 1);
    const a = want(); if (a) {
      const [W, H] = frame(), q = a * H / W, mx = o.x + o.w / 2, my = o.y + o.h / 2, roomX = how.includes('w') ? r : how.includes('e') ? 1 - l : 2 * Math.min(mx, 1 - mx), roomY = how.includes('n') ? b : how.includes('s') ? 1 - top : 2 * Math.min(my, 1 - my);
      let cw = how === 'n' || how === 's' ? (b - top) * q : how.length === 2 ? Math.max(r - l, (b - top) * q) : r - l; cw = Math.min(cw, roomX, roomY * q); const ch = cw / q;
      if (how.includes('w')) l = r - cw; else if (how.includes('e')) r = l + cw; else { l = mx - cw / 2; r = l + cw } if (how.includes('n')) top = b - ch; else if (how.includes('s')) b = top + ch; else { top = my - ch / 2; b = top + ch }
    }
    setCrop({ x: l, y: top, w: r - l, h: b - top });
  }
  box.tabIndex = 0; box.setAttribute('role', 'group'); box.setAttribute('aria-label', 'Crop. Arrow keys move it, and with Shift change its size.'); ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].forEach(k => { const g = el('i', k); g.dataset.how = k; box.append(g) });
  box.onpointerdown = ev => { if (ev.button) return; ev.preventDefault(); box.focus(); box.setPointerCapture(ev.pointerId); const o = { ...(e.crop || WHOLE) }, how = ev.target.dataset.how || '', x = ev.clientX, y = ev.clientY; let first = true;
    box.onpointermove = m => { if (first) { keep(); first = false } resize(how, (m.clientX - x) / hold.clientWidth, (m.clientY - y) / hold.clientHeight, o) }; box.onpointerup = box.onpointercancel = () => { box.onpointermove = null } };
  box.onkeydown = ev => { const by = { ArrowLeft: [-.01, 0], ArrowRight: [.01, 0], ArrowUp: [0, -.01], ArrowDown: [0, .01] }[ev.key]; if (!by) return; ev.preventDefault(); keep(); resize(ev.shiftKey ? by[0] ? 'e' : 's' : '', ...by, { ...(e.crop || WHOLE) }) };
  const turn = by => { keep(); const c = e.crop; e.rot = (e.rot + by * e.fx * e.fy + 360) % 360; if (c) e.crop = by > 0 ? { x: 1 - c.y - c.h, y: c.x, w: c.h, h: c.w } : { x: c.y, y: 1 - c.x - c.w, w: c.h, h: c.w }; if (shape > 0) { shape = 1 / shape; if (!SHAPES.some(s => Math.abs(s[1] - shape) < .01)) shape = 0 } panel(); draw() };
  const flip = k => { keep(); e[k] *= -1; const c = e.crop; if (c) e.crop = k === 'fx' ? { ...c, x: 1 - c.x - c.w } : { ...c, y: 1 - c.y - c.h }; draw() };
  const slider = (k, name, low, high) => { const l = el('label', 'edRow'), i = el('input'), n = el('span'); i.type = 'range'; i.min = low; i.max = high; i.step = k === 'tilt' ? .5 : 1; i.value = e[k]; const tell = () => { n.textContent = k === 'tilt' ? i.value + '°' : i.value - PLAIN[k] }; tell(); i.setAttribute('aria-label', name);
    i.oninput = () => { if (!held) { keep(); held = true } e[k] = +i.value; tell(); draw() }; i.onchange = () => { held = false }; i.ondblclick = () => { keep(); i.value = e[k] = PLAIN[k]; tell(); draw() }; l.append(el('span', '', name), i, n); return l };
  const row = (...b) => { const x = el('div', 'edBtns'); x.append(...b); return x }, pick = (name, on, fn) => { const b = btn(name, fn); b.setAttribute('aria-pressed', on); return b }, size = el('span', 'edSize');
  const backPart = () => {
    const all = { off: 'keep', white: 'remove white', black: 'remove black', both: 'remove white or black' }[S.settings.bg || 'off'], l = el('label', 'edRow'), i = el('input'), n = el('span'), inside = el('label', 'check'), tick = el('input');
    i.type = 'range'; i.min = 1; i.max = 100; i.value = e.bgTol || S.settings.bgTol || 40; n.textContent = i.value; i.setAttribute('aria-label', 'Strength'); l.append(el('span', '', 'Strength'), i, n);
    i.oninput = () => { if (!held) { keep(); held = true } e.bgTol = +i.value; n.textContent = i.value; clearTimeout(backPart.t); backPart.t = setTimeout(draw, 60) }; i.onchange = () => { held = false };
    tick.type = 'checkbox'; tick.checked = e.bgAll; tick.onchange = () => { keep(); e.bgAll = tick.checked; draw() }; inside.append(tick, 'Also inside the picture, such as gaps and letters');
    return [el('h3', '', 'Background'), row(...[['', 'As in Settings (' + all + ')'], ['keep', 'Keep it'], ['white', 'Remove white'], ['black', 'Remove black']].map(([v, name]) => pick(name, e.bg === v, () => { keep(); e.bg = v; panel(); draw() }))), l, inside, el('p', '', 'More strength also takes shadows and off-white or dark gray. If part of the subject goes too, use less.')];
  };
  const panel = () => {
    const tabs = row(pick('Crop and turn', mode === 'crop', () => { mode = 'crop'; panel(); draw() }), pick('Colors', mode === 'look', () => { mode = 'look'; panel(); draw() }), ...(still ? [pick('Background', mode === 'back', () => { mode = 'back'; panel(); draw() })] : [])); tabs.classList.add('edTabs');
    side.replaceChildren(tabs, ...(mode === 'crop' ? [el('h3', '', 'Shape'), row(...SHAPES.map(([n, v]) => pick(n, Math.abs(shape - v) < .001, () => { keep(); shape = v; fitShape(); panel(); draw() }))), size, el('h3', '', 'Turn'), row(btn('↺ Left', () => turn(-90)), btn('↻ Right', () => turn(90)), btn('⇆ Mirror', () => flip('fx')), btn('⇅ Upside down', () => flip('fy'))), slider('tilt', 'Straighten', -45, 45)]
      : mode === 'back' ? backPart() : [el('h3', '', 'Look'), row(...LOOKS.map(([n, v]) => pick(n, SLIDERS.every(([k]) => e[k] === (v[k] ?? PLAIN[k])), () => { keep(); SLIDERS.forEach(([k]) => { e[k] = v[k] ?? PLAIN[k] }); panel(); draw() }))), el('h3', '', 'Adjust'), ...SLIDERS.map(a => slider(...a))]));
  };
  const undo = btn('Undo', () => { if (past.length) { e = JSON.parse(past.pop()); undo.disabled = !past.length; panel(); draw() } }); undo.disabled = true;
  const reset = btn('Start over', () => { keep(); e = { ...PLAIN }; shape = 0; panel(); draw() }), plain = () => JSON.stringify({ ...e, crop: undefined }) === JSON.stringify(PLAIN) && !e.crop;
  const done = btn('Save', async () => {
    done.disabled = true; if (!await act('edit', { ref, edit: plain() ? null : e })) { done.disabled = false; return }
    // The small picture in the library should look the same. One that is only known from its small picture is left alone.
    try {
      if (t.p) { const p2 = photos.find(x => x.id === t.p.id), c = drawn(src, w, h, e, 700); await api('photo-thumb', { id: t.p.id, data: c.toDataURL('image/jpeg', .85).split(',')[1] }); if (p2) { p2.small = true; p2.turned = Date.now() } draw2() }
      else if (t.img && t.v.hasFile) await act('update', { id: t.v.id, frame: drawn(src, w, h, e, 960).toDataURL('image/jpeg', .88).split(',')[1] });
    } catch { } d.close(); toast(plain() ? 'Shown as it is again' : 'Saved. The original file is unchanged.'); if ($('viewer').open) drawViewer();
  }, 'btn go');
  const draw2 = () => { if (view !== 'work') drawGrid() };
  const copy = btn(t.img ? 'Save as a new picture' : 'Save this frame as a picture', async () => {
    copy.disabled = true;
    try {
      const how = cutFor(t, e), cut = how && cutOut(src, w, h, how, 6000), png = !!cut || !/\.jpe?g$/i.test(t.p?.name || '') && t.v?.kind === 'photo' && /\.png(\?|$)/i.test(t.v.url || ''), blob = await new Promise(r => drawn(cut || src, w, h, e).toBlob(r, png ? 'image/png' : 'image/jpeg', .94)); if (!blob) throw Error('That picture is too large to save.');
      const pl = playlist(), r = await sendFile(new File([blob], (t.title.replace(/\.\w{3,4}$/, '').slice(0, 70) || 'Picture') + (t.img ? ' (edited)' : ' (frame)') + (png ? '.png' : '.jpg')), pl ? pl.id : '', () => { }); d.close(); await filesAdded(r); if (view === 'work' && r.ids.length) play(r.ids.map(id => 'v:' + id));
    } catch (x) { toast(x.message) } copy.disabled = false;
  });
  const foot = el('div', 'edFoot'); foot.append(undo, reset, copy, btn('Cancel', () => d.close()), done); area.append(hold);
  const head = el('div', 'edHead'); head.append(el('h2', '', 'Edit'), el('span', '', t.title)); d.replaceChildren(head, area, side, foot); panel(); bringAlong(d); d.showModal(); draw();
  const watch = new ResizeObserver(() => draw()); watch.observe(area); d.onclose = () => { watch.disconnect(); d.replaceChildren() };
  d.onkeydown = ev => { if (ev.ctrlKey && ev.key.toLowerCase() === 'z') { ev.preventDefault(); undo.click() } ev.stopPropagation() };
}

/* ---------- the Shelf ---------- */
/* Every profile has one: things set aside for later. On a page it can stand beside the videos, and there it can
   also show any other part of the library to drag from. Whether it is open, and its width, are kept for next time. */
const kept = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v) } catch { } return null };
let shelfFrom = 'shelf', shelfFind = '', shelfSig = '', shelfMore = 0;
async function toShelf(refs) { const fresh = refs.filter(r => !S.shelf.refs.includes(r)); if (!fresh.length) return toast('Already on the Shelf'); if (await act('playlist', { id: 'shelf', add: fresh })) toast(fresh.length === 1 ? 'Put on the Shelf' : fresh.length + ' put on the Shelf') }
function showShelf(on) { $('shelf').hidden = $('shelfGrip').hidden = !on; kept('shelf', on ? 1 : 0); drawTop(); drawShelf() }
/* What another section has, without going there. */
function listOf(v) { const was = view; view = v; try { return current(true) } finally { view = was } }
function drawShelf() {
  const box = $('shelf'); if (box.hidden || dragging) return;
  const from = [['shelf', 'Shelf'], ...VIEWS.filter(v => v[0] !== 'src').map(([id, n]) => [id, n])], sites = sources().map(s => ['src:' + s.id, s.name]), lists = S.playlists.map(p => ['pl:' + p.id, p.name]), tags = allTags().map(t => ['tag:' + t.name, t.name]);
  if (![...from, ...sites, ...lists, ...tags].some(x => x[0] === shelfFrom)) shelfFrom = 'shelf';
  const words = shelfFind.toLowerCase().split(/\s+/).filter(Boolean), all = listOf(shelfFrom).filter(t => words.every(w => (t.title + ' ' + (t.v ? t.v.tags.join(' ') + ' ' + t.v.author : '')).toLowerCase().includes(w))), list = all.slice(0, PAGE * (1 + shelfMore));
  const sig = JSON.stringify([shelfFrom, shelfFind, all.length, from, sites, lists, tags, list.map(t => [t.ref, t.title, t.pic])]); if (sig === shelfSig && box.firstChild) return; shelfSig = sig;
  let head = box.querySelector('.shTop'); if (!head) {
    head = el('div', 'shTop'); const pick = el('select'), find = el('input'); pick.setAttribute('aria-label', 'What to show here'); find.type = 'search'; find.placeholder = 'Search'; find.setAttribute('aria-label', 'Search here');
    pick.onchange = () => { shelfFrom = pick.value; shelfMore = 0; drawShelf(); box.querySelector('.shList').scrollTop = 0 }; find.oninput = () => { shelfFind = find.value; shelfMore = 0; drawShelf() };
    head.append(pick, btn('✕', () => showShelf(false), '', 'Close the Shelf'), find); box.append(head, el('div', 'shList'));
  }
  const pick = head.querySelector('select'), group = (name, l) => { if (!l.length) return []; const g = el('optgroup'); g.label = name; g.append(...l.map(opt)); return [g] }, opt = ([id, n]) => { const o = el('option', '', n); o.value = id; return o };
  pick.replaceChildren(...from.slice(0, 1).map(opt), ...group('Library', from.slice(1)), ...group('Sources', sites), ...group('Playlists', lists), ...group('Tags', tags)); pick.value = shelfFrom;
  const own = shelfFrom === 'shelf' ? S.shelf : null, grid = box.querySelector('.shList'), at = grid.scrollTop;
  grid.replaceChildren(...list.map(t => shelfTile(t, own)), ...(all.length > list.length ? [btn('Show more', () => { shelfMore++; drawShelf() }, 'btn')] : []));
  if (!list.length) grid.append(el('p', '', words.length ? 'No matches.' : own ? 'Drag things here from your other tabs, from the page, or from a web page. Then drag them out when you want them.' : 'Nothing here yet.')); grid.scrollTop = at;
}
function shelfTile(t, own) {
  const c = el('article', 'shTile'), pic = btn('', () => play([t.ref]), 'pic', t.title); c.title = t.title; if (t.pic) pic.append(picture(t.pic)); else { pic.classList.add('none'); pic.textContent = t.title }
  c.append(pic, el('span', '', t.title)); if (own) c.append(btn('✕', () => act('playlist', { id: 'shelf', refs: own.refs.filter(r => r !== t.ref) }), 'off', 'Take “' + t.title + '” off the Shelf'));
  c.oncontextmenu = e => { e.preventDefault(); menu({ left: e.clientX, top: e.clientY, bottom: e.clientY }, fullMenu(t, own)) }; makeDraggable(c, t, own); return c;
}
{
  const box = $('shelf'), grip = $('shelfGrip'), width = w => { w = Math.round(Math.min(innerWidth * .5, Math.max(150, w))); box.style.width = w + 'px'; grip.setAttribute('aria-valuenow', w); return w };
  width(+kept('shelfWidth') || 230); if (kept('shelf') === '1') box.hidden = grip.hidden = false;
  grip.onpointerdown = e => { e.preventDefault(); grip.setPointerCapture(e.pointerId); const from = e.clientX - box.offsetWidth; grip.onpointermove = m => width(m.clientX - from); grip.onpointerup = grip.onpointercancel = () => { grip.onpointermove = null; kept('shelfWidth', box.offsetWidth) } };
  grip.onkeydown = e => { const by = { ArrowLeft: -20, ArrowRight: 20 }[e.key]; if (by) { e.preventDefault(); kept('shelfWidth', width(box.offsetWidth + by)) } };
  box.addEventListener('dragover', () => box.classList.add('drop')); box.addEventListener('dragleave', e => { if (!box.contains(e.relatedTarget)) box.classList.remove('drop') }); addEventListener('drop', () => box.classList.remove('drop'), true); addEventListener('dragend', () => box.classList.remove('drop'), true);
}

/* ---------- add and edit ---------- */
$('addBtn').onclick = () => { $('addErr').textContent = ''; $('addDlg').showModal(); $('addText').focus() };
$('mediaBtn').onclick = async () => {
  try {
    const pl = playlist(), to = pl ? pl.id : ''; let r = await api('pick-files', { playlist: to });
    if (r.typed) { const text = await ask('Add files', 'Paste the full address of a file, for example C:\\Users\\you\\Videos\\trip.mp4', '', [['Add']]); if (!text) return; r = await api('add-paths', { text, playlist: to }) }
    if (r.added || r.duplicates || r.skipped.length) { $('addDlg').close(); await filesAdded(r) }
  } catch (e) { $('addErr').textContent = e.message }
};
async function filesAdded(r) {
  await refresh(); tell('changed');
  toast([(r.added ? 'Added ' + r.added : 'Nothing new'), r.duplicates && r.duplicates + ' already in your library', r.skipped.length && 'can’t play ' + r.skipped.slice(0, 3).join(', ') + (r.skipped.length > 3 ? ` and ${r.skipped.length - 3} more` : '')].filter(Boolean).join(' · '));
  return r;
}
/* Files dropped on the window are copied, because the browser doesn't say where they came from. */
function sendFile(f, to, progress) {
  return new Promise((done, fail) => {
    const x = new XMLHttpRequest(); x.open('POST', '/api/upload?name=' + encodeURIComponent(f.name) + '&playlist=' + to); x.setRequestHeader('X-Z-Video-Shelf', '1'); Object.entries(profileHeader()).forEach(h => x.setRequestHeader(...h)); x.setRequestHeader('Content-Type', 'application/octet-stream');
    x.upload.onprogress = e => progress(e.loaded / e.total); x.onerror = () => fail(Error('Could not copy ' + f.name + '.'));
    x.onload = () => { let d = {}; try { d = JSON.parse(x.responseText) } catch { } x.status === 200 ? done(d) : fail(Error(d.error || 'Could not copy ' + f.name + '.')) }; x.send(f);
  });
}
const KNOWN = /\.(mp4|m4v|webm|mov|ogv|mkv|mp3|m4a|aac|ogg|oga|opus|wav|flac|jpe?g|png|gif|webp|avif|bmp)$/i;
async function dropFiles(files, spot) {
  const pl = playlist(), to = spot?.shelf ? 'shelf' : pl ? pl.id : '', inWork = view === 'work', sum = { added: 0, duplicates: 0, skipped: [], ids: [] };
  for (const [n, f] of [...files].entries()) {
    if (!KNOWN.test(f.name)) { sum.skipped.push(f.name); continue }
    const say = k => toast(`Copying ${f.name}${files.length > 1 ? ` (${n + 1} of ${files.length})` : ''}: ${Math.round(k * 100)}%`); let last = 0; say(0);
    try { const r = await sendFile(f, to, k => { if (Date.now() - last > 400) { last = Date.now(); say(k) } }); sum.added += r.added; sum.ids.push(...r.ids) } catch (e) { toast(e.message); await new Promise(r => setTimeout(r, 2500)) }
  }
  await filesAdded(sum); if (inWork && view === 'work' && sum.ids.length) openAt(sum.ids.map(id => 'v:' + id), spot);
}
/* Pictures, and links, can also be dragged in from a web page in any browser. */
let fromHere = false; addEventListener('dragstart', () => { fromHere = true }, true); addEventListener('dragend', () => { fromHere = false }, true);
const droppable = e => { const t = e.dataTransfer?.types; return !!t && !dragging && !fromHere && !$('app').hidden && !t.includes(CARDS) && (t.includes('Files') || t.includes('text/uri-list') && !e.target.closest?.('input,textarea')) };
/* What was dragged from a page: the picture's address and name, and where it links to. */
function fromPage(data) {
  const uri = (data.getData('text/uri-list') || '').split(/\r?\n/).find(x => /^(https?|data):/i.test(x)) || '';
  const img = new DOMParser().parseFromString(data.getData('text/html') || '', 'text/html').querySelector('img');
  let src = img?.getAttribute('src') || ''; if (src.startsWith('//')) src = 'https:' + src; if (!/^(https?|data:image\/)/i.test(src)) src = '';
  if (!src && (/^data:image\//i.test(uri) || /\.(jpe?g|png|gif|webp|avif)(\?|$)/i.test(uri))) src = uri;
  return src.startsWith(location.origin) ? null : { src, title: img?.getAttribute('alt') || '', link: /^http/i.test(uri) ? uri : '' };
}
async function dropFromPage({ src, title, link }, files, spot) {
  const pl = playlist(), to = spot?.shelf ? 'shelf' : pl ? pl.id : '', inWork = view === 'work';
  try {
    const open = r => { if (inWork && view === 'work' && r.ids.length) openAt(r.ids.map(id => 'v:' + id), spot) };
    const byLink = async () => { const r = await api('add', { text: link, playlist: to }); await refresh(); tell('changed'); open(r); toast(r.added ? 'Added the link' : r.duplicates ? 'Already in your library' : 'That can’t be added.') };
    if (!src) return await byLink();
    toast('Getting the picture…'); const r = await filesAdded(await api('add-image', { src, title, playlist: to })); open(r);
    // A video's picture on a website is usually a link to that video.
    if (link && link.split('#')[0] !== src.split('#')[0] && r.ids.length) toast(r.added ? 'Added the picture' : 'That picture is already in your library', 'Use its link instead', async () => {
      try { if (r.added) { everyPanel().filter(p => p.ref === 'v:' + r.ids[0]).forEach(closePanel); await api('delete', { id: r.ids[0], file: true }) } await byLink() } catch (e) { toast(e.message) } });
  } catch (e) { files.length ? dropFiles(files, spot) : toast(e.message) } // some browsers also hand over the picture itself
}
let hintTimer;
addEventListener('dragover', e => { if (!droppable(e)) return; e.preventDefault(); e.dataTransfer.dropEffect = e.dataTransfer.effectAllowed === 'link' ? 'link' : 'copy'; $('dropHint').hidden = false; dropping(true); clearTimeout(hintTimer); hintTimer = setTimeout(() => { $('dropHint').hidden = true; dropping(false) }, 250) });
addEventListener('drop', e => {
  if (!droppable(e)) return; e.preventDefault(); if ($('addDlg').open) $('addDlg').close();
  const files = [...e.dataTransfer.files], page = e.dataTransfer.types.includes('text/uri-list') || e.dataTransfer.types.includes('text/html') ? fromPage(e.dataTransfer) : {};
  const spot = { clientX: e.clientX, clientY: e.clientY, shelf: !!e.target.closest?.('#shelf') }; if (page === null) return; if (page.src || page.link) return dropFromPage(page, files.filter(f => KNOWN.test(f.name)), spot);
  const text = files.find(f => /\.txt$/i.test(f.name)); if (text && files.length === 1) { $('addBtn').click(); readLinks(text) } else if (files.length) dropFiles(files, spot);
});

/* Items with a file but no picture get one here: a frame from the video, or a small copy of the photo. */
const tried = new Set(); let making = false;
/* Sites that turned out to need a sign-in: their other cards wait until one of their videos plays. */
const shut = new Set();
const shutName = v => onReddit(v) ? 'reddit' : v.site;
function opened(v) { if (!shut.delete(shutName(v))) return; for (const o of S.items) if (shutName(o) === shutName(v)) tried.delete(o.id); makePictures() }
async function makePictures() {
  if (making) return; making = true;
  try {
    for (;;) {
      const v = S.items.find(v => v.hasFile && !v.thumb && v.kind !== 'audio' && !S.jobs[v.id] && !tried.has(v.id)); if (!v) break; tried.add(v.id);
      const frame = await firstFrame(v, '/media/' + v.id).catch(() => null); if (frame) await api('update', { id: v.id, frame }).then(() => refresh()).then(() => tell('changed'));
    }
    // X and Reddit show pictures only through the download tool, by the same way its videos play. One post at a time, each at most weekly.
    while (S.tools.ready && !S.tools.busy) {
      const v = S.items.find(v => (onX(v) || onReddit(v)) && !v.hasFile && !v.thumb && v.status !== 'pending' && !tried.has(v.id) && !shut.has(shutName(v)) && Date.now() / 1000 - (v.looked || 0) > 604800); if (!v) break;
      await findPicture(v, true);
    }
  } catch { } making = false;
}
async function findPicture(v, quiet) {
  tried.add(v.id); if (!S.tools.ready) return quiet || toast('This needs the download tools. You can get them in Settings.');
  if (!quiet) toast('Looking for a picture…'); let why = '';
  try {
    const r = await api('stream', { id: v.id }); await new Promise(x => setTimeout(x, 2500)); await refresh(); // the site's own picture may arrive by itself
    if (!item(v.id)?.thumb) { const frame = await firstFrame(v, r.src).catch(() => null); if (frame && !item(v.id)?.thumb) { await api('update', { id: v.id, frame }); await refresh() } }
    tell('changed');
  } catch (e) { why = e.message }
  if (/signed in|sign-in/i.test(why)) shut.add(shutName(v)); else if (!item(v.id)?.thumb) await api('looked', { id: v.id }).catch(() => { });
  if (!quiet) toast(item(v.id)?.thumb ? 'Picture added' : why || 'No picture could be found.');
}
function firstFrame(v, src) {
  return new Promise((done, fail) => {
    const photo = v.image, m = photo ? new Image() : el('video'), stop = setTimeout(() => { m.src = ''; fail() }, 25000);
    const shoot = (w, h) => { clearTimeout(stop); if (!w) return fail(); const k = Math.min(1, 960 / Math.max(w, h)), c = el('canvas'); c.width = w * k; c.height = h * k; const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(m, 0, 0, c.width, c.height); done(c.toDataURL('image/jpeg', .85).split(',')[1]); if (!photo) { m.removeAttribute('src'); m.load() } };
    m.onerror = () => { clearTimeout(stop); fail() };
    if (photo) m.onload = () => shoot(m.naturalWidth, m.naturalHeight);
    else { m.muted = true; m.preload = 'auto'; m.onloadeddata = () => { m.onloadeddata = null; m.onseeked = () => shoot(m.videoWidth, m.videoHeight); m.currentTime = Math.min(5, (m.duration || 10) * .1) } }
    if (!photo) m.crossOrigin = 'use-credentials'; m.src = photo ? src : through(src);
  });
}
$('fileBtn').onclick = () => $('file').click();
$('file').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) readLinks(f) };
async function readLinks(f) {
  const buf = await f.arrayBuffer(), u = new Uint8Array(buf);
  const t = new TextDecoder(u[0] === 255 && u[1] === 254 ? 'utf-16le' : u[0] === 254 && u[1] === 255 ? 'utf-16be' : 'utf-8').decode(buf);
  if (t.includes('\0') || t.startsWith('PK')) { $('addErr').textContent = 'Can’t read that kind of file. Open it, copy the text, and paste it here.'; return }
  $('addErr').textContent = ''; $('addText').value = ($('addText').value.trim() + '\n' + t).trim() }
$('addForm').onsubmit = async e => {
  e.preventDefault();
  try {
    const pl = playlist(), r = await api('add', { text: $('addText').value, playlist: pl ? pl.id : '' });
    if (!r.added && !r.duplicates) { $('addErr').textContent = 'No links found. Links usually start with https://'; return }
    $('addText').value = ''; $('addDlg').close(); $('search').value = ''; if (!pl) view = 'all'; lastSig = ''; await refresh(); tell('changed');
    toast((r.added ? 'Added ' + r.added : 'Nothing new') + (r.duplicates ? ' · skipped ' + r.duplicates + ' already in your library' : ''));
  } catch (x) { $('addErr').textContent = x.message } };
let editing;
function edit(v) {
  editing = v.id; $('eTitle').value = v.title; $('eDesc').value = v.description; $('eNote').value = v.note; $('eTags').value = v.tags.join(', '); $('eKind').value = v.kind; $('eKind').closest('label').hidden = v.image; $('eImg').value = ''; $('editErr').textContent = '';
  $('tagList').replaceChildren(...allTags().map(t => { const o = el('option'); o.value = t.name; return o })); $('editDlg').showModal();
}
$('editForm').onsubmit = async e => {
  e.preventDefault();
  try { await api('update', { id: editing, title: $('eTitle').value, description: $('eDesc').value, note: $('eNote').value, tags: $('eTags').value.split(','), kind: item(editing)?.image ? undefined : $('eKind').value, image: $('eImg').value }); $('editDlg').close(); await refresh(); tell('changed') }
  catch (x) { $('editErr').textContent = x.message } };

/* ---------- full screen ---------- */
/* The page fills the monitor, and its top bar appears when the mouse touches the top edge. */
async function bareScreen() {
  if (document.fullscreenElement) return document.exitFullscreen();
  try { await document.documentElement.requestFullscreen(); toast('Move the mouse to the top edge for the options. Press Esc to leave full screen.') } catch { toast('Full screen isn’t available here.') }
}
document.onfullscreenchange = () => { if (document.fullscreenElement) $('fullAsk').hidden = true; drawTop() };
/* Every window of the page at once, each on its own monitor. A browser allows full screen only after a key or a
   click in that very window, so the program moves each window into place and presses a key in it. */
let wantFull = false;
const titleOf = id => peers.size ? workName(id === me ? mine : peers.get(id) || mine) + ' - Z Video Shelf' : 'Z Video Shelf';
async function fullAll(places = []) {
  const wins = team().slice(0, places.length || undefined), others = wins.filter(w => w.id !== me);
  others.forEach(w => tell('full', { to: w.id })); await expectFull(); await new Promise(r => setTimeout(r, 600));
  const { done } = await api('spread', { windows: wins.map((w, k) => ({ title: titleOf(w.id), ...places[k] })) }).catch(() => ({ done: 0 }));
  if (done) await new Promise(r => setTimeout(r, 700)); else if (wantFull) await document.documentElement.requestFullscreen().then(() => { wantFull = false }).catch(() => { });
  askFull(); others.forEach(w => tell('fullask', { to: w.id }));
}
async function expectFull() { wantFull = true; if (view !== 'work') go('work'); if (document.fullscreenElement) await document.exitFullscreen().catch(() => { }) }
function askFull() { if (wantFull && !document.fullscreenElement) $('fullAsk').hidden = false; wantFull = false }
addEventListener('keydown', e => { if (e.key !== 'F24' || !wantFull) return; e.preventDefault(); wantFull = false; document.documentElement.requestFullscreen().catch(() => { wantFull = true }) }, true);
$('fullAsk').onclick = () => { $('fullAsk').hidden = true; document.documentElement.requestFullscreen().catch(() => toast('Full screen isn’t available here.')) };

/* ---------- colors ---------- */
const THEMES = {
  Light: ['#eef1f0', '#ffffff', '#17211f', '#0b6b5b', '#dde3e1'], Dark: ['#121817', '#1c2423', '#e8eeec', '#5fd0ba', '#0b0f0e'],
  Black: ['#000000', '#161616', '#f2f2f2', '#8ab4f8', '#000000'], Midnight: ['#10162a', '#1a2340', '#e6ebfa', '#8fb0ff', '#090d1b'],
  Plum: ['#1f1424', '#2d1f34', '#f3e8f5', '#e39bf0', '#140c18'], Forest: ['#16201a', '#213028', '#e9f1e6', '#a5d46a', '#0d140f'],
  Sand: ['#f3ece0', '#fffaf1', '#33261a', '#92450f', '#e3d7c4'], Rose: ['#fbeef0', '#ffffff', '#3a1820', '#a82648', '#f0d9de'],
};
const PARTS = [['Background', 'bg'], ['Cards', 'card'], ['Text', 'ink'], ['Buttons and links', 'go'], ['Page', 'stage']];
const light = c => { const [r, g, b] = [1, 3, 5].map(i => { const v = parseInt(c.slice(i, i + 2), 16) / 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4 }); return .2126 * r + .7152 * g + .0722 * b };
const contrast = (a, b) => { const [x, y] = [light(a), light(b)].sort((m, n) => n - m); return (x + .05) / (y + .05) };
function paint(theme) {
  const style = document.documentElement.style, c = theme && theme.colors; style.cssText = `--round:${S.settings.corners || 0}px`;
  try { c ? localStorage.setItem('theme', JSON.stringify(theme)) : localStorage.removeItem('theme') } catch { }
  if (!c || c.length !== 5) return;
  PARTS.forEach(([, k], i) => style.setProperty('--' + k, c[i]));
  const [bg, card, ink, accent] = c, dark = light(bg) < .2, mix = (a, n, b) => `color-mix(in srgb, ${a} ${n}%, ${b})`;
  const more = { side: mix(bg, 94, ink), dim: mix(ink, 72, bg), line: mix(bg, 82, ink), hole: mix(bg, 90, ink), on: contrast(accent, '#ffffff') >= contrast(accent, '#000000') ? '#ffffff' : '#000000', note: dark ? '#3a331a' : '#fff3c9', noteink: dark ? '#f1e2a8' : '#4d3f0c', heart: dark ? '#ff8a80' : '#b3261e' };
  Object.entries(more).forEach(([k, v]) => style.setProperty('--' + k, v)); style.colorScheme = dark ? 'dark' : 'light';
}
try { paint(JSON.parse(localStorage.getItem('theme'))) } catch { }
function colorSettings() {
  const box = el('div'), row = el('div', 'themes'), pick = el('div', 'pickers'), warn = el('p'); let theme = S.settings.theme || null, wait;
  const save = () => { clearTimeout(wait); wait = setTimeout(() => act('settings', { theme }), 350) };
  const start = () => THEMES[matchMedia('(prefers-color-scheme:dark)').matches ? 'Dark' : 'Light'];
  const set = t => { theme = t; paint(theme); draw(); save() };
  const draw = () => {
    row.replaceChildren(...[['Match Windows', null], ...Object.entries(THEMES)].map(([name, c]) => {
      const b = btn('', () => set(c && { name, colors: c }), 'theme'), s = el('span', 'swatch'); (c || start()).slice(0, 4).forEach(x => { const i = el('i'); i.style.background = x; s.append(i) });
      b.append(s, name); b.setAttribute('aria-pressed', (theme ? theme.name : 'Match Windows') === name); return b }));
    const c = theme ? theme.colors : start();
    if (pick.children.length) [...pick.querySelectorAll('input')].forEach((i, n) => { if (i !== document.activeElement) i.value = c[n] });
    else pick.append(...PARTS.map(([name], n) => { const l = el('label', '', name), i = el('input'); i.type = 'color'; i.value = c[n]; i.oninput = () => { const now = [...(theme ? theme.colors : start())]; now[n] = i.value; set({ name: 'Custom', colors: now }) }; l.prepend(i); return l }));
    const bad = contrast(c[0], c[2]) < 4.5 || contrast(c[1], c[2]) < 4.5 ? 'Text' : contrast(c[1], c[3]) < 3 ? 'Links' : ''; warn.textContent = bad ? bad + ' may be hard to read with these colors.' : 'Pick a scheme, or change any color to make your own.';
  };
  draw(); box.append(row, pick, warn); return box;
}

/* ---------- updates ---------- */
let update = '';
async function checkUpdate(asked) {
  try { const r = await api('check-update'); update = r.newer ? r.latest : ''; drawSide(); if (asked && !r.newer) toast('You have the newest version, ' + r.current + '.'); return r.newer }
  catch (e) { if (asked) toast(e.message) }
}
async function installUpdate() {
  if (!await ask('Update to version ' + update + '?', 'The app closes its players and restarts by itself. Your library, downloads and password are not touched.', null, [['Update', true]])) return;
  try {
    const { version } = await api('update-app'); tell('updating', { version }); await waitForUpdate(version);
  } catch (e) { toast(e.message) }
}
async function waitForUpdate(version) {
  clearTimeout(timer); [...panels].forEach(closePanel); toast('Updating. This takes a few seconds.');
  for (let i = 0; i < 40; i++) {
    await new Promise(r => setTimeout(r, 500));
    try { if ((await (await fetch('/api/ping')).json()).version === version) return location.replace('/') } catch { }
  }
  toast('The update is in place. Close this window and open Z Video Shelf again.');
}

/* ---------- settings ---------- */
function openSettings() {
  const b = $('setBody'), line = (text, ...x) => { const d = el('div', 'line'); d.append(el('span', '', text), ...x); return d };
  const q = el('select'); q.setAttribute('aria-label', 'Best download quality');
  [[480, '480p'], [720, '720p'], [1080, '1080p'], [2160, '4K']].forEach(([v, t]) => { const o = el('option', '', t); o.value = v; q.append(o) });
  q.value = S.settings.quality; q.onchange = () => act('settings', { quality: +q.value });
  const fits = el('input'); fits.type = 'number'; fits.min = 1; fits.max = 999; fits.className = 'number'; fits.value = S.settings.fits || 6; fits.setAttribute('aria-label', 'Number of Autofit arrangements');
  fits.onchange = () => { const n = Math.min(999, Math.max(1, Math.round(+fits.value) || 6)); fits.value = n; act('settings', { fits: n }) };
  const strength = el('input'); strength.type = 'range'; strength.min = 1; strength.max = 100; strength.className = 'strength'; strength.value = S.settings.bgTol || 40; strength.setAttribute('aria-label', 'How much of the background to remove'); strength.onchange = () => act('settings', { bgTol: +strength.value });
  const choice = (key, options, now, as = String) => { const s = el('select'); s.setAttribute('aria-label', { showAll: 'Show every item at once', corners: 'Corners of videos', drag: 'Shown while dragging', dblclick: 'Double-click to fill the page', loop: 'Repeat videos when they finish', front: 'Keep smaller pages in front', cardColors: 'Let the graphics card change video colors', bg: 'Remove plain backgrounds from photos' }[key]); options.forEach(([v, t]) => { const o = el('option', '', t); o.value = v; s.append(o) }); s.value = now; s.onchange = () => act('settings', { [key]: as(s.value) }); return s };
  const who = el('select'); who.setAttribute('aria-label', 'Player for videos from websites'); [['site', 'The site’s player'], ['app', 'The app’s player']].forEach(([v, t]) => { const o = el('option', '', t); o.value = v; who.append(o) });
  who.value = S.settings.player || 'site'; who.onchange = async () => { await act('settings', { player: who.value }); if (who.value === 'app' && !S.tools.ready) getTools() };
  const inputs = ['Current password', 'New password'].map(t => { const l = el('label', '', t), i = el('input', 'secret'); i.type = 'text'; i.autocomplete = 'off'; i.spellcheck = false; l.append(i); return [l, i] });
  const pw = el('form'), err = el('div', 'err'); err.setAttribute('role', 'alert');
  if (S.hasPassword) pw.append(inputs[0][0]); pw.append(inputs[1][0], err);
  const go = btn(S.hasPassword ? 'Change password' : 'Set password', null); go.type = 'submit'; pw.append(go);
  if (S.hasPassword) pw.append(' ', btn('Turn password off', () => change('')));
  const change = async password => { try { await api('password', { old: inputs[0][1].value, password }); await refresh(); draw(); $('setDlg').close(); toast(password ? 'Password saved' : 'Password turned off') } catch (e) { err.textContent = e.message } };
  pw.onsubmit = e => { e.preventDefault(); inputs[1][1].value ? change(inputs[1][1].value) : err.textContent = 'Type a new password first.' };
  const t = el('div'); t.id = 'toolLine';
  b.replaceChildren(el('h3', '', 'Colors'), colorSettings(), el('h3', '', 'Downloads'), line('Best quality', q),
    line('Saved in ' + S.settings.downloadDir, btn('Open', () => act('open-downloads')), btn('Change…', async () => { try { const path = await pickFolder('Choose a download folder'); if (path) { await act('settings', { path }); openSettings() } } catch (e) { toast(e.message) } })), t,
    el('h3', '', 'Password'), el('p', '', 'This locks the app. It doesn’t encrypt files, so someone using your Windows account could still open downloads from their folder.'), pw,
    el('h3', '', 'Library'), line('Show every item at once, without “Show more”', choice('showAll', [['off', 'Off'], ['on', 'On']], S.settings.showAll ? 'on' : 'off', v => v === 'on')), el('p', '', 'With thousands of items, scrolling and opening sections may get slower.'),
    el('h3', '', 'Page'), line('Corners of videos', choice('corners', [[0, 'Square'], [8, 'Slightly rounded'], [18, 'Rounded']], S.settings.corners || 0, Number)),
    line('Repeat videos when they finish', choice('loop', [['on', 'On'], ['off', 'Off']], S.settings.loop ? 'on' : 'off', v => v === 'on')),
    line('Keep smaller pages in front', choice('front', [['on', 'On'], ['off', 'Off']], S.settings.front === false ? 'off' : 'on', v => v === 'on')),
    el('p', '', 'A smaller window in front of a bigger one stays there when you click the bigger one, so you can drag things onto it. Full screen still covers everything.'),
    line('Remove plain backgrounds from photos', choice('bg', [['off', 'Off'], ['white', 'White'], ['black', 'Black'], ['both', 'White and black']], S.settings.bg || 'off')),
    line('How much to remove', strength), el('p', '', 'For photos on the page whose edges are mostly white or black. The files stay as they are. Crop and edit has the same for a single photo.'),
    line('Let the graphics card change video colors', choice('cardColors', [['on', 'On'], ['off', 'Off']], S.settings.cardColors ? 'on' : 'off', v => v === 'on')),
    el('p', '', 'Off keeps colors true: no HDR or video enhancement from the card. A change here takes effect once all of the app’s windows are closed and it is opened again.'),
    line('Number of Autofit arrangements', fits),
    line('Double-click a video to fill the page', choice('dblclick', [['on', 'On'], ['off', 'Off']], S.settings.dblclick === false ? 'off' : 'on', v => v === 'on')),
    line('While dragging to another window, show', choice('drag', [['picture', 'The picture'], ['outline', 'A dashed outline']], S.settings.drag || 'picture')),
    el('h3', '', 'Playing videos from websites'), line('Use', who), el('p', '', 'The app’s player shows only the picture, and works with Play all, saved positions and dragging. It takes a few seconds longer to start and needs the download tools. YouTube and Vimeo always use their own.'),
    signinPart(),
    phonePart(),
    el('h3', '', 'Site players'), line(S.players ? S.players + ' extra site players added' : 'Add players for more sites from a file', btn('Choose a file…', () => $('playersFile').click())),
    el('h3', '', 'Updates'), line('Version ' + S.version, btn('Check for updates', async () => { if (await checkUpdate(true)) { $('setDlg').close(); installUpdate() } })),
    el('h3', '', 'First version'), line('Bring in a list from the old Video Shelf', btn('Choose its folder…', async () => { try { const path = await pickFolder('Choose the old Video Shelf folder'); if (path) { const r = await api('import', { path }); await refresh(); toast('Added ' + r.added) } } catch (e) { toast(e.message) } })));
  drawTools(); if (!$('setDlg').open) $('setDlg').showModal();
}
/* ---------- phone ---------- */
/* A QR code (version 5, low error correction, one fixed mask), enough for an address of up to 106 characters. */
function qr(text) {
  const bytes = [...new TextEncoder().encode(text)], N = 37, D = 108, E = 26; if (bytes.length > 106) return null;
  const bits = []; const put = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push(v >> i & 1) }; put(4, 4); put(bytes.length, 8); bytes.forEach(b => put(b, 8)); put(0, Math.min(4, D * 8 - bits.length)); while (bits.length % 8) bits.push(0);
  const data = []; for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2)); for (let i = 0; data.length < D; i++) data.push(i % 2 ? 0x11 : 0xEC);
  const exp = [], log = []; for (let i = 0, x = 1; i < 255; i++) { exp[i] = x; log[x] = i; x <<= 1; if (x > 255) x ^= 0x11D } const mul = (a, b) => a && b ? exp[(log[a] + log[b]) % 255] : 0;
  let gen = [1]; for (let i = 0; i < E; i++) { const g = Array(gen.length + 1).fill(0); gen.forEach((c, k) => { g[k] ^= c; g[k + 1] ^= mul(c, exp[i]) }); gen = g }
  const rest = [...data, ...Array(E).fill(0)]; for (let i = 0; i < D; i++) { const f = rest[i]; if (f) gen.forEach((c, k) => { rest[i + k] ^= mul(c, f) }) } const all = [...data, ...rest.slice(D)];
  const m = Array.from({ length: N }, () => Array(N).fill(null)), set = (r, c, v) => { if (r >= 0 && c >= 0 && r < N && c < N) m[r][c] = v };
  for (const [r0, c0] of [[0, 0], [0, N - 7], [N - 7, 0]]) for (let r = -1; r < 8; r++) for (let c = -1; c < 8; c++) { const d = Math.max(Math.abs(r - 3), Math.abs(c - 3)); set(r0 + r, c0 + c, d < 4 && d !== 2 ? 1 : 0) }
  for (let r = -2; r < 3; r++) for (let c = -2; c < 3; c++) m[30 + r][30 + c] = Math.max(Math.abs(r), Math.abs(c)) === 1 ? 0 : 1;
  for (let i = 8; i < N - 8; i++) m[6][i] = m[i][6] = i % 2 ? 0 : 1; m[N - 8][8] = 1;
  let f = 1 << 3; let rem = f << 10; for (let i = 14; i >= 10; i--) if (rem >> i & 1) rem ^= 0x537 << (i - 10); const fmt = (f << 10 | rem) ^ 0x5412, F = i => fmt >> i & 1;
  for (let i = 0; i < 6; i++) { m[i][8] = F(i); m[8][5 - i] = F(9 + i) } m[7][8] = F(6); m[8][8] = F(7); m[8][7] = F(8); for (let i = 0; i < 8; i++) m[8][N - 1 - i] = F(i); for (let i = 8; i < 15; i++) m[N - 15 + i][8] = F(i);
  let k = 0; for (let c = N - 1, up = true; c > 0; c -= 2, up = !up) { if (c === 6) c--; for (let i = 0; i < N; i++) { const r = up ? N - 1 - i : i; for (const x of [c, c - 1]) if (m[r][x] === null) { const b = k < all.length * 8 ? all[k >> 3] >> (7 - k % 8) & 1 : 0; k++; m[r][x] = b ^ ((r + x) % 2 === 0 ? 1 : 0) } } }
  const cv = el('canvas', 'qr'), S = 6; cv.width = cv.height = (N + 8) * S; const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height); g.fillStyle = '#000'; m.forEach((row, r) => row.forEach((v, c) => { if (v) g.fillRect((c + 4) * S, (r + 4) * S, S, S) })); return cv;
}
function phonePart() {
  const box = el('div'); box.id = 'phone'; box.append(el('h3', '', 'Phone')); const body = el('div'); body.id = 'phoneBody'; box.append(body); setTimeout(drawPhone); return box;
}
function drawPhone() {
  const b = $('phoneBody'), p = S.phone; if (!b || !p) return; const sig = JSON.stringify([p, S.hasPassword]); if (b.dataset.sig === sig) return; b.dataset.sig = sig;
  const line = (text, ...x) => { const d = el('div', 'line'); d.append(el('span', '', text), ...x); return d }, url = 'https://' + p.host, set = body => act('phone', body).then(drawPhone);
  if (p.on && !p.busy) {
    const start = el('input'); start.type = 'checkbox'; start.checked = p.startup; start.onchange = () => act('startup', { on: start.checked }); const l = el('label', 'check'); l.append(start, 'Start with Windows, without a window');
    b.replaceChildren(line('On, for your own devices only', btn('Turn off', () => set({ on: false }))), ...(p.error ? [el('p', 'err', p.error)] : []), el('p', '', 'On your iPhone, open Tailscale and connect. Then scan this with the camera, or open the address in Safari. To keep it as an app, tap Share, then Add to Home Screen.'), qr(url) || '', line(url, btn('Copy', () => navigator.clipboard.writeText(url).then(() => toast('Copied')))),
      el('p', '', 'The app now keeps running after you close its window, so your phone can reach it. Your computer has to be on and awake.'), l, line('Stop the app completely', btn('Quit', async () => { if (await ask('Quit Z Video Shelf?', 'Your phone can’t reach it until you open it again.', null, [['Quit', true]])) { await api('quit').catch(() => { }); closeWindow() } })));
    return;
  }
  const steps = el('p', '', 'Use your library on your iPhone, at home or away. Your computer does the work, and Tailscale, a free private network between your own devices, connects the two. Nothing is opened to the internet.');
  if (p.busy) b.replaceChildren(steps, line(p.visit ? 'Tailscale needs your approval, once. After approving, come back here.' : 'Setting up…', ...(p.visit ? [btn('Approve in the browser', () => window.open(p.visit, '_blank', 'noopener'), 'btn go')] : []), btn('Cancel', () => set({ on: false }))));
  else if (!p.installed) b.replaceChildren(steps, line('1. Install Tailscale on this computer and on your iPhone, and sign in to both with the same account.', btn('Get Tailscale', () => window.open('https://tailscale.com/download', '_blank', 'noopener'))), line('2. Then come back here.', btn('Check again', async () => { await refresh(); drawPhone(); if (!S.phone.installed) toast('Tailscale isn’t installed here yet.') })));
  else b.replaceChildren(steps, ...(p.error ? [el('p', 'err', p.error)] : []), line(S.hasPassword ? 'Off' : 'Set a password below first. Phone access needs one.', ...(S.hasPassword ? [btn('Turn on', () => set({ on: true }), 'btn go')] : [])));
}
function signinSettings() { openSettings(); $('signin').scrollIntoView({ block: 'center' }) }
function signinPart() {
  const box = el('div'), now = { off: 'Not used', firefox: 'Using your sign-ins from Firefox', file: 'Using a cookies file' }[S.signin], pick = el('input'); box.id = 'signin';
  pick.type = 'file'; pick.accept = '.txt'; pick.hidden = true;
  const set = async (choice, text) => { try { await api('signin', { choice, text }); await refresh(); tell('changed'); openSettings(); toast(choice === 'off' ? 'Sign-in removed from the app.' : 'Done. Open the video again to try it.') } catch (e) { toast(e.message) } };
  pick.onchange = async () => { if (pick.files[0]) set('file', await pick.files[0].text()) };
  const state = el('p'); state.hidden = true; if (S.signin !== 'off') api('signin-check').then(({ sites }) => { state.hidden = false; state.textContent = sites.map(([n, ok]) => n + ': ' + (ok ? 'signed in' : 'not signed in')).join(' · ') }).catch(() => { });
  const row = el('div', 'line'); row.append(el('span', '', now), ...(S.signin === 'off' ? [btn('Use Firefox', () => set('firefox')), btn('Use a cookies file…', () => pick.click())] : [btn('Stop using it', () => set('off'))]), pick);
  box.append(el('h3', '', 'Videos that need you to sign in'), el('p', '', 'X and some other sites show certain videos, such as age-restricted ones, only to people who are signed in. The app can use your own sign-in for those. The simplest way is to sign in to the site once in Firefox, then choose Use Firefox. Chrome and Edge don’t allow this. Reddit now asks this for all its videos.'), row, state,
    el('p', '', 'It is used only on the sites that ask for it, and only from this computer. A cookies file works like a password, so don’t share it. Sites may limit accounts that are used by other programs.'));
  return box;
}
function drawTools() {
  const t = $('toolLine'), k = S.tools, d = el('div', 'line'); if (!t) return;
  const sig = JSON.stringify(k); if (t.dataset.sig === sig) return; t.dataset.sig = sig;
  d.append(el('span', '', k.busy ? k.text : k.error || (k.ready ? 'Download tools are ready. If a site stops downloading, update them.' : 'Download tools are not installed (about 230 MB).')));
  if (!k.busy) d.append(btn(k.ready ? 'Update' : 'Get them', () => act('tools', { update: k.ready })));
  t.replaceChildren(d);
}
$('playersFile').onchange = async e => { const f = e.target.files[0]; if (!f) return; const text = await f.text(); e.target.value = ''; const r = await act('players', { text }); if (r) { openSettings(); toast('Added ' + r.count + ' site players') } };
$('search').oninput = () => { shown = PAGE; drawGrid() };

/* ---------- opening ---------- */
async function begin() {
  $('gate').hidden = true; $('app').hidden = false; const token = new URLSearchParams(location.search).get('w'), start = token ? await api('handoff', { token }) : {}; if (start.profile !== undefined) setProf(start.profile);
  await refresh(); try { photos = (await api('scan')).photos } catch { }
  if (start.bounds) try { moveTo(start.bounds.x, start.bounds.y); resizeTo(start.bounds.w, start.bounds.h) } catch { }
  await joinWindows(start.as); draw(); if (S.tools.busy) watchTools(); setWide(!!token && !start.home); checkUpdate();
  if (token && !start.home) {
    go('work'); const l = start.layout && S.layouts.find(l => l.id === start.layout);
    l ? openLayout(l) : loadPanels(start.panels || []);
  }
}
(async () => {
  const a = await (await fetch('/api/auth')).json(); ports = a.ports || []; nextPort = Math.floor(Math.random() * (ports.length || 1));
  // Says so when anything was saved, for instance from a phone.
  let soon; new EventSource(through('/events')).onmessage = () => { if (!started) return; clearTimeout(soon); soon = setTimeout(() => refresh().catch(() => { }), 300) };
  if (a.unlocked) return begin();
  $('gate').hidden = false; $('gateAgain').hidden = $('gateSkip').hidden = !a.setup;
  $('gateText').textContent = a.setup ? 'Choose a password. You’ll type it each time you open the app.' : 'Type your password to open your library.';
  $('gateGo').textContent = a.setup ? 'Set password' : 'Open'; $('gatePass').focus();
  const enter = async (name, password) => { try { await api(name, { password }); $('gatePass').value = $('gatePass2').value = ''; tell('unlocked'); await begin() } catch (e) { $('gateErr').textContent = e.message; $('gatePass').select() } };
  $('gateForm').onsubmit = e => {
    e.preventDefault(); $('gateErr').textContent = ''; const p = $('gatePass').value;
    if (a.setup && (p.length < 4 || p !== $('gatePass2').value)) { $('gateErr').textContent = p.length < 4 ? 'Use at least 4 characters.' : 'The two passwords don’t match.'; return }
    enter(a.setup ? 'setup' : 'login', p) };
  $('gateSkip').onclick = () => enter('setup', '');
})();
