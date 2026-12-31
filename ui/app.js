'use strict';
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e };
const btn = (text, fn, cls = 'btn', label) => { const b = el('button', cls, text); b.type = 'button'; b.onclick = fn; if (label) { b.setAttribute('aria-label', label); b.title = label } return b };

let S = { items: [], playlists: [], layouts: [], folders: [], settings: {}, jobs: {}, tools: {} };
let photos = [], view = 'all', shown = 0, selecting = false, dragging = null, lastSig = '', timer;
const open = new Set(), picked = new Set();
const PAGE = 120;

async function api(name, body = {}) {
  let r;
  try { r = await fetch('/api/' + name, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) }
  catch { throw Error('Z Video Shelf has stopped. Close this window and start it again.') }
  const d = await r.json();
  if (r.status === 401) { location.reload(); throw Error('Locked') }
  if (!r.ok) throw Error(d.error || 'Something went wrong.');
  return d;
}
const act = async (name, body) => { try { const d = await api(name, body); await refresh(); tell('changed'); return d } catch (e) { toast(e.message) } };

async function refresh() {
  clearTimeout(timer);
  S = await api('state');
  const jobs = Object.values(S.jobs);
  const sig = JSON.stringify([S.items, S.playlists, S.layouts, S.folders, S.tools.ready, Object.entries(S.jobs).map(([k, j]) => [k, j.state])]);
  if (sig !== lastSig && !dragging) { lastSig = sig; draw() }
  document.querySelectorAll('[data-job]').forEach(e => { const j = S.jobs[e.dataset.job]; if (j && j.state === 'running') e.textContent = working(e.dataset.job, j) });
  if ($('setDlg').open) drawTools();
  if (S.tools.busy || jobs.some(j => j.state !== 'error') || S.items.some(v => v.status === 'pending'))
    timer = setTimeout(() => refresh().catch(e => toast(e.message)), 1000);
}

/* ---------- several windows ---------- */
/* Each window has its own workspace. They share one library and can pass players to each other. */
const channel = new BroadcastChannel('zvs'), me = crypto.randomUUID(), peers = new Map(); let myNumber = 0;
const tell = (what, extra) => channel.postMessage({ what, from: me, n: myNumber, ...extra });
const workName = n => 'Workspace ' + n;
channel.onmessage = ({ data: d }) => {
  if (d.to && d.to !== me) return;
  if (d.what === 'lock' || (d.what === 'unlocked' && !$('gate').hidden)) return location.reload();
  if (d.what === 'bye') { peers.delete(d.from); return started && drawTop() }
  if (d.what === 'who' && myNumber) tell('here', { to: d.from });
  if (d.n) { const known = peers.get(d.from); peers.set(d.from, d.n); if (known !== d.n && started) drawTop() }
  if (!started) return;
  if (d.what === 'updating') return waitForUpdate(d.version);
  if (d.what === 'changed') refresh().catch(() => { });
  if (d.what === 'free') freeFile(d.id, true);
  if (d.what === 'open') refresh().then(() => { d.panels.forEach(x => thing(x.ref) && addPanel(x.ref, x)); go('work') });
};
addEventListener('pagehide', () => tell('bye'));
let started = false;
async function joinWindows() {
  tell('who'); await new Promise(r => setTimeout(r, 250));
  const used = new Set(peers.values()); myNumber = 1; while (used.has(myNumber)) myNumber++;
  started = true; tell('here');
}
const otherWindows = () => [...peers].sort((a, b) => a[1] - b[1]);
/* What a player needs to carry on in another window. */
function packed(p) { return { ref: p.ref, queue: p.queue, i: p.i, time: position(p) || 0, paused: p.on === false, rect: { x: p.x, y: p.y, w: p.w, h: p.h } } }
async function newWindow(list) { try { await api('window', { panels: list }); return true } catch (e) { toast(e.message) } }
async function popOut() { const all = [...panels]; if (await newWindow(all.map(packed))) all.forEach(closePanel) }
function sendMenu(anchor, p) {
  const alone = () => { const { rect, ...x } = packed(p); return x };
  menu(anchor, ['Move this player to', ...otherWindows().map(([id, n]) => [workName(n), () => { tell('open', { to: id, panels: [alone()] }); closePanel(p) }]),
    ['A new window', async () => { if (await newWindow([alone()])) closePanel(p) }]]);
}
function setWide(on) { $('app').classList.toggle('wide', on); $('sideBtn').textContent = on ? 'Show menu' : 'Hide menu' }
$('sideBtn').onclick = () => setWide(!$('app').classList.contains('wide'));

/* ---------- small pieces ---------- */
let toastTimer;
function toast(msg, label, fn) {
  const t = $('toast'), b = t.querySelector('button');
  t.querySelector('span').textContent = msg; b.hidden = !label; b.textContent = label || '';
  b.onclick = () => { t.hidePopover(); fn() };
  if (t.matches(':popover-open')) t.hidePopover();
  t.showPopover(); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.matches(':popover-open') && t.hidePopover(), label ? 10000 : 5500);
}
function menu(anchor, entries) {
  const m = $('menu'); m.replaceChildren(...entries.filter(Boolean).map(e => {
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
  if (ref[0] === 'v') { const v = item(id); return v && { ref, v, title: v.title || v.url, pic: v.thumb && '/thumbs/' + v.thumb } }
  const p = photos.find(p => p.id === id); return p && { ref, p, title: p.name, pic: smallPhoto(p) };
}
const smallPhoto = p => (p.small ? '/photo-small/' : '/photo/') + p.id + '?' + p.when;
const VIEWS = [['all', 'All', () => true], ['fav', 'Favorites', v => v.fav], ['new', 'Not watched', v => !v.watched && !v.clipOf],
  ['clips', 'Clips', v => v.clipOf], ['audio', 'Audio', v => v.kind === 'audio'], ['dl', 'Downloaded', v => v.hasFile && !v.clipOf]];
const playlist = () => view.startsWith('pl:') && S.playlists.find(p => p.id === view.slice(3));

function current() {
  const q = $('search').value.toLowerCase().split(/\s+/).filter(Boolean), pl = playlist();
  let list;
  if (view === 'photos') list = photos.map(p => ({ ref: 'p:' + p.id, p, title: p.name, pic: smallPhoto(p) }));
  else if (pl) list = pl.refs.map(thing).filter(Boolean);
  else {
    const f = view.startsWith('tag:') ? v => v.tags.some(t => t.toLowerCase() === view.slice(4).toLowerCase()) : (VIEWS.find(x => x[0] === view) || VIEWS[0])[2];
    list = S.items.filter(f).map(v => thing('v:' + v.id));
  }
  return q.length ? list.filter(t => {
    const s = (t.v ? [t.v.title, t.v.description, t.v.note, t.v.author, t.v.url, ...t.v.tags] : [t.title, t.p.folder]).join(' ').toLowerCase();
    return q.every(w => s.includes(w)) }) : list;
}
const allTags = () => { const m = new Map(); S.items.forEach(v => v.tags.forEach(t => { const k = t.toLowerCase(), h = m.get(k) || { name: t, n: 0 }; h.n++; m.set(k, h) })); return [...m.values()].sort((a, b) => a.name.localeCompare(b.name)) };

function go(v) {
  if (view !== v) { $('search').value = ''; $('library').scrollTop = 0; setSelecting(false) }
  view = v; shown = PAGE; draw();
  if (v === 'photos') rescan();
}
async function rescan() { try { photos = (await api('scan')).photos; draw() } catch (e) { toast(e.message) } }

/* ---------- drawing ---------- */
function draw() { drawSide(); drawTop(); if (view !== 'work') drawGrid() }
function drawSide() {
  const side = $('side'), at = side.scrollTop;
  const nav = (id, name, n) => { const b = btn('', () => go(id), 'nav'); b.append(el('span', '', name)); if (n != null) b.append(el('span', '', n)); if (view === id) b.setAttribute('aria-current', 'page'); return b };
  const head = (text, fn, label) => { const h = el('h2', '', text); if (fn) h.append(btn('+', fn, '', label)); return h };
  const brand = el('div', 'brand'), logo = el('img'); logo.src = '/icon.png'; logo.alt = ''; logo.width = 32; logo.height = 32; brand.append(logo, 'Z Video Shelf');
  const out = [brand, nav('work', 'Workspace', panels.length || null), ...VIEWS.map(([id, name, f]) => nav(id, name, S.items.filter(f).length)), nav('photos', 'Photos', photos.length)];
  out.push(head('Playlists', () => newPlaylist([]), 'New playlist'));
  S.playlists.forEach(p => {
    const b = nav('pl:' + p.id, p.name, p.refs.length);
    b.ondragover = e => { if (dragging) { e.preventDefault(); b.classList.add('drop') } };
    b.ondragleave = () => b.classList.remove('drop');
    b.ondrop = e => { e.preventDefault(); const r = dragging; dragging = null; addTo(p, r) };
    out.push(b) });
  if (!S.playlists.length) out.push(el('p', 'hint', 'None yet'));
  const tags = allTags();
  if (tags.length) out.push(head('Tags'), ...tags.map(t => nav('tag:' + t.name, t.name, t.n)));
  const end = el('div', 'end'); if (update) end.append(btn('Update to ' + update, installUpdate, 'nav update')); end.append(btn('Settings', openSettings, 'nav'));
  if (S.hasPassword) end.append(btn('Lock', async () => { await api('lock').catch(() => { }); tell('lock'); location.reload() }, 'nav'));
  out.push(end); side.replaceChildren(...out); side.scrollTop = at;
}
function drawTop() {
  const pl = playlist(), work = view === 'work', acts = [];
  $('library').hidden = work; $('work').hidden = !work; $('search').hidden = $('selBtn').hidden = work;
  $('addBtn').hidden = work || view === 'photos';
  const name = peers.size ? workName(myNumber) : 'Workspace'; document.title = peers.size ? name + ' - Z Video Shelf' : 'Z Video Shelf';
  $('heading').textContent = work ? name : view === 'photos' ? 'Photos' : pl ? pl.name : view.startsWith('tag:') ? view.slice(4) : (VIEWS.find(x => x[0] === view) || VIEWS[0])[1];
  if (work) {
    $('count').textContent = '';
    const lay = btn('Layouts', () => menu(lay, [
      panels.length && ['Save this layout…', saveLayout],
      ...S.layouts.flatMap(l => [['Open “' + l.name + '”', () => openLayout(l)],
        ['Open “' + l.name + '” in a new window', () => newWindow(l.panels.map(({ ref, time, paused, ...rect }) => ({ ref, time, paused, rect })))]]),
      ...S.layouts.map(l => ['Delete “' + l.name + '”', async () => { if (await ask('Delete the layout “' + l.name + '”?', 'Your videos stay in the library.', null, [['Delete', true]])) act('delete-layout', { id: l.id }) }]),
      !panels.length && !S.layouts.length && 'Open some videos, then save how they are arranged.']));
    acts.push(lay, btn('New workspace', () => newWindow([])));
    if (panels.length) acts.push(btn('Pop out', popOut));
    if (panels.length) { const b = btn('Play all', playAll, 'btn go'); b.id = 'playAll'; acts.unshift(b) }
    if (panels.length) acts.push(btn('Tidy up', () => { arranged = false; tile() }), btn('Close all', () => { [...panels].forEach(closePanel) }));
  }
  if (pl) {
    const m = btn('More', () => menu(m, [
      ['Rename…', async () => { const n = await ask('Rename playlist', '', pl.name, [['Save']]); if (n) act('playlist', { id: pl.id, name: n }) }],
      ['Delete playlist…', async () => { if (await ask('Delete “' + pl.name + '”?', 'Everything in it stays in your library.', null, [['Delete', true]])) { view = 'all'; act('delete-playlist', { id: pl.id }) } }]]));
    if (pl.refs.length) acts.push(btn('Play in order', () => play(pl.refs, true)), btn('Open together', () => play(pl.refs)));
    acts.push(m);
  }
  if (view === 'photos') { const f = btn('Folders', () => folderMenu(f)); acts.push(f) }
  $('viewActs').replaceChildren(...acts); labelPlay();
  $('stageEmpty').hidden = !!panels.length;
}
function drawGrid() {
  const list = current(), pl = playlist(), g = $('grid');
  g.className = view === 'photos' ? 'photos' : '';
  g.replaceChildren(...list.slice(0, shown || PAGE).map(t => view === 'photos' ? photoTile(t, list) : card(t, pl, list)));
  $('more').replaceChildren(...(list.length > (shown || PAGE) ? [btn('Show more', () => { shown = (shown || PAGE) + PAGE; drawGrid() })] : []));
  g.querySelectorAll('[data-more]').forEach(m => { const d = m.previousElementSibling; if (!d.classList.contains('open') && d.scrollHeight <= d.clientHeight + 1) m.hidden = true });
  $('count').textContent = list.length ? list.length + (view === 'photos' ? (list.length === 1 ? ' photo' : ' photos') : list.length === 1 ? ' item' : ' items') : '';
  const e = $('empty'); e.hidden = !!list.length; e.replaceChildren();
  if (!list.length) {
    const [a, b] = $('search').value ? ['No matches', 'Try a different search.'] : view === 'photos' ? ['No photos yet', S.folders.length ? 'There are no pictures in the folders you picked.' : 'Choose a folder of photos. They stay where they are.']
      : pl ? ['This playlist is empty', 'Drag cards onto its name on the left, or use “Add to playlist” in a card’s More menu.']
      : S.items.length ? ['Nothing here yet', 'Items appear here as you mark, tag or download them.'] : ['Your shelf is empty', 'Choose “Add new” to paste links or pick a file with links in it.'];
    e.append(el('strong', '', a), b);
    if (view === 'photos' && !S.folders.length) { const r = el('div'); r.style.marginTop = '16px'; r.append(btn('Choose a folder…', addFolder, 'btn go')); e.append(r) }
  }
  drawSelBar();
}
function picture(src) { const i = el('img'); i.src = src; i.alt = ''; i.loading = 'lazy'; i.decoding = 'async'; i.draggable = false; i.onload = () => i.classList.toggle('tall', i.naturalHeight > i.naturalWidth); return i }
function tapped(ref, fn) { return () => { if (!selecting) return fn(); picked.has(ref) ? picked.delete(ref) : picked.add(ref); drawGrid() } }
function makeDraggable(c, t, pl) {
  c.draggable = true;
  c.ondragstart = e => { dragging = picked.has(t.ref) ? [...picked] : [t.ref]; e.dataTransfer.effectAllowed = 'copyMove'; e.dataTransfer.setData('text/plain', t.title) };
  c.ondragend = () => { dragging = null; document.querySelectorAll('.before,.drop').forEach(x => x.classList.remove('before', 'drop')); refresh().catch(() => { }) };
  if (!pl) return;
  c.ondragover = e => { if (dragging && !dragging.includes(t.ref)) { e.preventDefault(); c.classList.add('before') } };
  c.ondragleave = () => c.classList.remove('before');
  c.ondrop = e => { e.preventDefault(); const r = dragging; dragging = null; const rest = pl.refs.filter(x => !r.includes(x)); rest.splice(rest.indexOf(t.ref), 0, ...r); act('playlist', { id: pl.id, refs: rest }) };
}
function card(t, pl, list) {
  const v = t.v, c = el('article', 'card' + (picked.has(t.ref) ? ' sel' : ''));
  const start = tapped(t.ref, () => v ? play([t.ref]) : openViewer(t.ref, list));
  const pic = btn('', start, 'pic'); pic.tabIndex = -1; pic.setAttribute('aria-hidden', 'true');
  if (t.pic) pic.append(picture(t.pic)); else pic.textContent = v && v.status === 'pending' ? 'Getting preview…' : v ? v.site : '';
  const badge = v ? [v.kind === 'audio' && 'Audio', v.clipOf ? 'Clip ' + clock(v.end - v.start) : v.hasFile && 'Downloaded', v.watched && 'Watched'].filter(Boolean).join(' · ') : 'Photo';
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
    f.append(fav); if (!v.hasFile && !j && !v.clipOf) f.append(btn('Download', () => download(v), 'link'));
    f.append(btn('Edit', () => edit(v), 'link'));
  }
  const more = btn('More', () => menu(more, cardMenu(t, pl)), 'link'); more.setAttribute('aria-haspopup', 'menu');
  f.append(more); b.append(f); c.append(pic, b); makeDraggable(c, t, pl); return c;
}
function cardMenu(t, pl) {
  const v = t.v, move = by => { const r = [...pl.refs], i = r.indexOf(t.ref), n = i + by; if (n < 0 || n >= r.length) return; r.splice(i, 1); r.splice(n, 0, t.ref); act('playlist', { id: pl.id, refs: r }) };
  return [...otherWindows().map(([id, n]) => ['Open in ' + workName(n), () => { tell('open', { to: id, panels: [{ ref: t.ref }] }); toast('Opened in ' + workName(n)) }]),
    ['Open in a new window', () => newWindow([{ ref: t.ref }])],
    ['Add to playlist…', () => choosePlaylist([t.ref])],
    pl && ['Move earlier', () => move(-1)], pl && ['Move later', () => move(1)],
    pl && ['Remove from this playlist', () => act('playlist', { id: pl.id, refs: pl.refs.filter(r => r !== t.ref) })],
    v && [v.watched ? 'Mark as not watched' : 'Mark as watched', () => act('update', { id: v.id, watched: !v.watched })],
    v && ['Open the website', () => window.open(v.url, '_blank', 'noopener')],
    v && v.clipOf && item(v.clipOf) && ['Open the full video here', () => { addPanel('v:' + v.clipOf, { time: v.start }); go('work') }],
    v && v.hasFile && !v.clipOf && ['Delete the downloaded file…', async () => { if (await ask('Delete the downloaded file?', 'The card stays, and you can download it again.', null, [['Delete file', true]])) { freeFile(v.id); act('delete-file', { id: v.id }) } }],
    v && ['Remove from library…', () => removeItem(v)]].filter(Boolean);
}
async function removeItem(v) {
  let file = false;
  if (v.hasFile) { const a = await ask('Remove “' + (v.title || v.url) + '”?', (v.clipOf ? 'This clip has its own file.' : 'It has a downloaded file.') + ' Deleting the file can’t be undone.', null, [['Keep the file', 'keep'], ['Delete the file too', 'file']]); if (!a) return; file = a === 'file' }
  if (file) freeFile(v.id);
  if (await act('delete', { id: v.id, file })) toast('Removed', 'Undo', () => act('restore', { id: v.id }));
}
/* Windows can't delete a file while it is playing. */
function freeFile(id, heard) { if (!heard) tell('free', { id }); panels.filter(p => p.ref === 'v:' + id).forEach(p => { const m = p.screen.querySelector('video'); if (m) { m.pause(); m.removeAttribute('src'); m.load() } closePanel(p) }) }

/* ---------- selecting several ---------- */
function setSelecting(on) { selecting = on; if (!on) picked.clear(); $('selBtn').setAttribute('aria-pressed', on); $('selBtn').textContent = on ? 'Done' : 'Select' }
$('selBtn').onclick = () => { setSelecting(!selecting); drawGrid() };
function drawSelBar() {
  const bar = $('selBar'); bar.hidden = !selecting; if (!selecting) return;
  const refs = [...picked], vids = refs.filter(r => r[0] === 'v').map(r => r.slice(2)), done = () => { setSelecting(false); draw() };
  const all = btn('Select all', () => { current().forEach(t => picked.add(t.ref)); drawGrid() });
  bar.replaceChildren(el('span', '', refs.length ? refs.length + ' selected' : 'Click items to select them'), all);
  if (refs.length) bar.append(btn('Open together', () => { done(); play(refs) }), btn('Add to playlist', () => choosePlaylist(refs, done)));
  if (vids.length) bar.append(btn('Add tags', async () => { const t = await ask('Add tags', 'Separate tags with commas.', '', [['Add']]); if (t) { await act('tag', { ids: vids, tags: t.split(',') }); done() } }));
}

/* ---------- playlists ---------- */
async function newPlaylist(refs) { const n = await ask('New playlist', '', '', [['Create']]); if (n && await act('playlist', { name: n, add: refs })) { if (refs.length) toast('Added to “' + n + '”'); return true } }
async function addTo(p, refs) { if (await act('playlist', { id: p.id, add: refs })) toast(`Added to “${p.name}”`) }
function choosePlaylist(refs, then = () => { }) {
  const r = { left: innerWidth / 2 - 130, top: innerHeight / 3, bottom: innerHeight / 3 };
  menu(r, ['Add to playlist', ...S.playlists.map(p => [p.name, async () => { await addTo(p, refs); then() }]), ['New playlist…', async () => { if (await newPlaylist(refs)) then() }]]);
}

/* ---------- workspace ---------- */
const stage = $('stage'), panels = []; let arranged = false, topZ = 1;
const GRIPS = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];
const place = p => Object.assign(p.el.style, { left: p.x * 100 + '%', top: p.y * 100 + '%', width: p.w * 100 + '%', height: p.h * 100 + '%' });
const raise = p => { p.el.style.zIndex = ++topZ };

function play(refs, inOrder) {
  refs = refs.filter(thing); if (!refs.length) return;
  if (inOrder) addPanel(refs[0], { queue: refs });
  else {
    const fresh = refs.filter(r => !panels.some(p => p.ref === r && !p.queue)), room = fresh.slice(0, 12);
    if (!fresh.length) raise(panels.find(p => p.ref === refs[0]));
    room.forEach(r => addPanel(r));
    if (fresh.length > 12) toast('Opened the first 12. More than that at once gets very slow.');
  }
  go('work');
}
function addPanel(ref, { queue, rect, i = 0, time = 0, paused = false } = {}) {
  const p = { ref, queue, i, time, paused, x: 0, y: 0, w: .42, h: .46 };
  p.el = el('section', 'panel'); p.bar = el('div', 'bar'); p.screen = el('div', 'screen'); p.el.tabIndex = 0;
  p.el.append(p.bar, p.screen, ...GRIPS.map(g => { const e = el('div', 'grip ' + g); e.onpointerdown = ev => grab(ev, p, g); return e }));
  p.bar.onpointerdown = e => { if (!e.target.closest('button')) grab(e, p, 'move') };
  p.bar.ondblclick = e => { if (!e.target.closest('button')) p.el.classList.toggle('max') };
  p.el.addEventListener('pointerdown', () => raise(p), true);
  p.el.onkeydown = e => {
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!d || e.target !== p.el) return; e.preventDefault(); arranged = true;
    if (e.shiftKey) { p.w = Math.min(1 - p.x, Math.max(.15, p.w + d[0] * .02)); p.h = Math.min(1 - p.y, Math.max(.15, p.h + d[1] * .02)) }
    else { p.x = Math.min(1 - p.w, Math.max(0, p.x + d[0] * .02)); p.y = Math.min(1 - p.h, Math.max(0, p.y + d[1] * .02)) }
    place(p) };
  panels.push(p); stage.append(p.el); raise(p);
  if (rect) { Object.assign(p, rect); arranged = true; place(p) }
  else if (!arranged) tile();
  else { const n = panels.length % 6; p.x = .05 + n * .05; p.y = .05 + n * .06; place(p) }
  show(p); return p;
}
function closePanel(p) { clearTimeout(p.timer); p.dead = true; p.stopPreview?.(); p.el.remove(); panels.splice(panels.indexOf(p), 1); if (!panels.length) arranged = false; else if (!arranged) tile(); drawSide(); drawTop() }
function tile() {
  const n = panels.length; if (!n) return;
  const W = stage.clientWidth || innerWidth - 220, H = stage.clientHeight || innerHeight - 65; let best = [0, 1];
  for (let c = 1; c <= n; c++) { const r = Math.ceil(n / c), w = Math.min(W / c, (H / r - 34) * 16 / 9); if (w > best[0]) best = [w, c] }
  const c = best[1], r = Math.ceil(n / c), gx = 6 / W, gy = 6 / H;
  panels.forEach((p, i) => { const row = Math.floor(i / c), inRow = row === r - 1 ? n - c * (r - 1) : c; Object.assign(p, { x: (i % c) / inRow + gx, y: row / r + gy, w: 1 / inRow - 2 * gx, h: 1 / r - 2 * gy }); p.el.classList.remove('max'); place(p) });
}
function grab(e, p, how) {
  if (e.button || p.el.classList.contains('max')) return;
  e.preventDefault(); p.el.focus({ preventScroll: true }); const t = e.currentTarget; t.setPointerCapture(e.pointerId); stage.classList.add('moving');
  const W = stage.clientWidth, H = stage.clientHeight, o = { l: p.x * W, t: p.y * H, r: (p.x + p.w) * W, b: (p.y + p.h) * H }, sx = e.clientX, sy = e.clientY;
  const others = panels.filter(q => q !== p), xs = [0, W, ...others.flatMap(q => [q.x * W, (q.x + q.w) * W])], ys = [0, H, ...others.flatMap(q => [q.y * H, (q.y + q.h) * H])];
  const snap = (v, at) => { let b = v, d = 9; at.forEach(a => { if (Math.abs(a - v) < d) { d = Math.abs(a - v); b = a } }); return b };
  t.onpointermove = m => {
    arranged = true; const dx = m.clientX - sx, dy = m.clientY - sy; let { l, t: tp, r, b } = o;
    if (how === 'move') {
      const w = r - l, h = b - tp; l += dx; tp += dy;
      const s = snap(l, xs), s2 = snap(l + w, xs), u = snap(tp, ys), u2 = snap(tp + h, ys);
      l = s !== l ? s : s2 - w; tp = u !== tp ? u : u2 - h;
      // Always keep part of the title bar in reach.
      l = Math.min(W - 80, Math.max(80 - w, l)); tp = Math.min(H - 34, Math.max(0, tp)); r = l + w; b = tp + h;
    } else {
      if (how.includes('e')) r = Math.min(W, Math.max(l + 220, snap(r + dx, xs)));
      if (how.includes('w')) l = Math.max(0, Math.min(r - 220, snap(l + dx, xs)));
      if (how.includes('s')) b = Math.min(H, Math.max(tp + 150, snap(b + dy, ys)));
      if (how.includes('n')) tp = Math.max(0, Math.min(b - 150, snap(tp + dy, ys)));
    }
    Object.assign(p, { x: l / W, y: tp / H, w: (r - l) / W, h: (b - tp) / H }); place(p) };
  t.onpointerup = t.onpointercancel = () => { t.onpointermove = t.onpointerup = t.onpointercancel = null; stage.classList.remove('moving') };
}
/* Clicking inside an embedded player should bring its panel forward too. */
addEventListener('blur', () => setTimeout(() => { const p = panels.find(p => p.el.contains(document.activeElement)); if (p) raise(p) }));

/* Players that can be controlled from here: files, YouTube and Vimeo. Other sites keep that to themselves. */
const YT = 'https://www.youtube.com', VIMEO = 'https://player.vimeo.com';
function control(p, go) {
  const m = p.screen.querySelector('video'), f = p.screen.querySelector('iframe');
  if (m) { go ? m.play().catch(() => { }) : m.pause(); return true }
  if (!f) return null; const home = new URL(f.src).origin;
  if (home === YT) f.contentWindow.postMessage(JSON.stringify({ event: 'command', func: go ? 'playVideo' : 'pauseVideo', args: [] }), YT);
  else if (home === VIMEO) f.contentWindow.postMessage(JSON.stringify({ method: go ? 'play' : 'pause' }), VIMEO);
  else return false;
  return true;
}
/* Seconds into the video, or null when the site doesn't say. */
function position(p) { const m = p.screen.querySelector('video'); if (m) return m.readyState ? m.currentTime : p.want || 0; return p.screen.querySelector('iframe') ? p.at ?? null : 0 }
const setOn = (p, on) => { p.on = on; labelPlay() };
function labelPlay() { const b = $('playAll'); if (b) b.textContent = panels.some(p => p.on) ? 'Pause all' : 'Play all' }
let toldLimits = false;
function playAll() {
  const go = !panels.some(p => p.on), n = panels.map(p => control(p, go)).filter(x => x === false).length;
  if (n && !toldLimits) { toldLimits = true; toast((n === 1 ? 'One player' : n + ' players') + ' can’t be controlled from here because the site doesn’t allow it. Downloaded copies can.') }
}

function step(p, by) { const n = p.i + by; if (!p.queue || p.dead || n < 0 || n >= p.queue.length) return; p.i = n; p.ref = p.queue[n]; thing(p.ref) ? show(p) : step(p, by) }
function ended(p, v) { if (v && !v.watched) act('update', { id: v.id, watched: true }); step(p, 1) }

async function show(p) {
  clearTimeout(p.timer); const t = thing(p.ref), turn = p.turn = (p.turn || 0) + 1; if (!t) return;
  p.el.setAttribute('aria-label', t.title); p.stopPreview?.(); p.el.querySelector('.clip')?.remove(); p.at = undefined;
  const at = p.want = p.time, still = p.paused; p.on = still ? false : undefined; labelPlay(); p.time = 0; p.paused = false;
  const bar = [el('b', '', (p.queue ? `${p.i + 1}/${p.queue.length} · ` : '') + t.title)]; bar[0].title = t.title;
  if (p.queue) bar.push(btn('Previous', () => step(p, -1), ''), btn('Next', () => step(p, 1), ''));
  if (t.v && t.v.kind === 'video') bar.push(btn('Use this frame', () => useFrame(p), '', 'Use this frame as the thumbnail'));
  if (t.v) bar.push(btn('Clip', () => clipStrip(p), '', 'Make a clip'));
  const send = btn('Move to…', () => sendMenu(send, p), '', 'Move this player to another window'); bar.push(send);
  bar.push(btn('⤢', () => p.el.classList.toggle('max'), '', 'Fill the workspace'), btn('✕', () => closePanel(p), '', 'Close'));
  p.bar.replaceChildren(...bar);
  const local = src => { const m = el('video'); m.controls = true; m.autoplay = !still; m.onplay = () => setOn(p, true); m.onpause = () => setOn(p, false); m.playsInline = true; if (t.pic) m.poster = t.pic; m.src = src; if (at) m.onloadedmetadata = () => { m.currentTime = at }; m.onended = () => ended(p, t.v); m.onerror = () => { if (m.getAttribute('src')) message(p, t, 'This file won’t play here.') }; return m };
  if (t.p) { const i = el('img'); i.src = '/photo/' + t.p.id + '?' + t.p.when; i.alt = t.title; i.draggable = false; p.screen.replaceChildren(i); if (p.queue) p.timer = setTimeout(() => step(p, 1), 8000); return }
  if (t.v.hasFile) return p.screen.replaceChildren(local('/media/' + t.v.id));
  if (t.v.clipOf) return message(p, t, 'This clip’s file isn’t ready or is missing.');
  p.screen.replaceChildren(el('div', 'msg', 'Opening…'));
  let r; try { r = await api('player', { id: t.v.id }) } catch (e) { r = { type: 'none' } }
  if (p.dead || turn !== p.turn) return;
  if (r.type === 'media') return p.screen.replaceChildren(local(r.src));
  if (r.type === 'none') return message(p, t, 'This site doesn’t offer a player for other apps.');
  const src = new URL(r.src);
  const f = el('iframe'); f.title = t.title;
  // No pop-ups, and no taking over the app window.
  f.sandbox = 'allow-scripts allow-same-origin allow-forms allow-presentation';
  f.allow = 'autoplay; fullscreen; encrypted-media; picture-in-picture'; f.referrerPolicy = 'strict-origin-when-cross-origin';
  if (src.origin === YT || src.origin === VIMEO) {
    p.at = at; if (!still) src.searchParams.set('autoplay', 1);
    if (at) src.origin === YT ? src.searchParams.set('start', Math.floor(at)) : src.hash = 't=' + Math.floor(at) + 's';
  }
  if (src.origin === YT) f.onload = () => f.contentWindow.postMessage('{"event":"listening","id":1,"channel":"widget"}', YT);
  f.src = src.href; p.screen.replaceChildren(f);
}
addEventListener('message', e => {
  if (e.origin !== YT && e.origin !== VIMEO) return;
  const p = panels.find(p => p.screen.querySelector('iframe')?.contentWindow === e.source); if (!p) return;
  let d; try { d = typeof e.data === 'string' ? JSON.parse(e.data) : e.data } catch { return }
  if (e.origin === VIMEO) {
    if (d.event === 'ready') ['play', 'pause', 'timeupdate', 'ended'].forEach(value => e.source.postMessage(JSON.stringify({ method: 'addEventListener', value }), VIMEO));
    if (d.event === 'timeupdate') p.at = d.data.seconds;
    if (d.event === 'play' || d.event === 'pause') setOn(p, d.event === 'play');
    if (d.event === 'ended') { setOn(p, false); ended(p, item(p.ref.slice(2))) }
    return;
  }
  if (typeof d.info?.currentTime === 'number') p.at = d.info.currentTime;
  const state = d.event === 'onStateChange' ? d.info : d.info?.playerState;
  if (state === 1 || state === 2 || state === 0) setOn(p, state === 1);
  if (state === 1) p.ran = true; if (state === 0 && p.ran) { p.ran = false; ended(p, item(p.ref.slice(2))) }
});
function message(p, t, text) {
  const m = el('div', 'msg', text), r = el('div');
  if (!t.v.hasFile && !t.v.clipOf) r.append(btn('Download it', () => download(t.v), 'btn go'));
  r.append(btn('Open the website', () => window.open(t.v.url, '_blank', 'noopener'))); m.append(r); p.screen.replaceChildren(m);
}
/* The downloaded copy in this player, or null after saying what to do first. */
function ownCopy(p, why) {
  const v = item(p.ref.slice(2)), m = p.screen.querySelector('video');
  if (!v.hasFile) { v.clipOf ? toast('This clip’s file is missing.') : toast(why + ', this has to be downloaded first.', 'Download', () => download(v)); return null }
  if (!m || !m.src.includes('/media/')) { p.time = position(p) || 0; show(p); toast('Switched to your downloaded copy. Click the button again when it’s ready.'); return null }
  return m;
}
function clipStrip(p) {
  const old = p.el.querySelector('.clip'); if (old) { p.stopPreview?.(); return old.remove() }
  const m = ownCopy(p, 'To make a clip'); if (!m) return;
  if (!m.duration) return toast('Wait for it to load, then try again.');
  const v = item(p.ref.slice(2)), form = el('form', 'clip'), err = el('div', 'err'); err.setAttribute('role', 'alert');
  const n = S.items.filter(x => x.clipOf === v.id).length + 1, name = el('input'); name.value = (v.title || 'Clip') + ' – clip ' + n;
  const from = Math.min(m.currentTime, Math.max(0, m.duration - 1));
  const field = (text, value) => { const l = el('label', '', text), i = el('input'); i.value = clock(value, true); i.setAttribute('aria-label', text + ' time'); l.append(i, btn('Set here', () => { i.value = clock(m.currentTime, true) }, '', text + ': use the current point')); return [l, i] };
  const [a, ai] = field('Start', from), [b, bi] = field('End', Math.min(m.duration, from + 10)), nl = el('label', 'name', 'Name'); nl.append(name);
  const range = () => { const s = seconds(ai.value), e = Math.min(seconds(bi.value), m.duration); if (!(e - s >= .2)) { err.textContent = 'The end has to come after the start. Times look like 1:23.5'; return null } err.textContent = ''; return [s, e] };
  const preview = () => { const r = range(); if (!r) return; p.stopPreview?.(); m.currentTime = r[0]; m.play();
    // Checked often, because the browser's own time updates are too coarse to stop neatly.
    const tick = setInterval(() => { if (m.currentTime >= r[1] || m.ended) { m.pause(); p.stopPreview() } }, 30); p.stopPreview = () => { clearInterval(tick); p.stopPreview = null } };
  const save = btn('Save clip', null, 'go'); save.type = 'submit';
  form.append(a, b, nl, btn('Preview', preview, ''), save, btn('Done', () => clipStrip(p), ''), err);
  form.onsubmit = async e => { e.preventDefault(); const r = range(); if (!r) return; save.disabled = true;
    try { await api('clip', { id: v.id, start: r[0], end: r[1], title: name.value }); await refresh(); tell('changed'); toast('Making your clip', 'Show clips', () => go('clips')); name.value = (v.title || 'Clip') + ' – clip ' + (S.items.filter(x => x.clipOf === v.id).length + 1) }
    catch (x) { err.textContent = x.message } save.disabled = false };
  p.el.append(form);
}
async function useFrame(p) {
  const v = item(p.ref.slice(2)), m = ownCopy(p, 'To pick a frame'); if (!m) return;
  if (!m.videoWidth) return toast('Wait for the picture to appear, then try again.');
  const k = Math.min(1, 960 / m.videoWidth), c = el('canvas'); c.width = m.videoWidth * k; c.height = m.videoHeight * k;
  c.getContext('2d').drawImage(m, 0, 0, c.width, c.height);
  if (await act('update', { id: v.id, frame: c.toDataURL('image/jpeg', .88).split(',')[1] })) toast('Thumbnail updated');
}
async function saveLayout() {
  const n = await ask('Save layout', 'Using a name you already have replaces that layout.', '', [['Save']]);
  if (n && await act('layout', { name: n, panels: panels.map(p => ({ ref: p.ref, x: p.x, y: p.y, w: p.w, h: p.h, time: position(p) || 0, paused: p.on === false })) })) {
    const n = panels.filter(p => position(p) === null).length; drawTop();
    toast(n ? `Layout saved. ${n === 1 ? 'One player’s site doesn’t' : n + ' players’ sites don’t'} share the current point, so ${n === 1 ? 'it' : 'they'} will start from the beginning.` : 'Layout saved, with each video’s current point') }
}
function openLayout(l) {
  [...panels].forEach(closePanel); let gone = 0;
  l.panels.forEach(({ ref, time, paused, ...rect }) => thing(ref) ? addPanel(ref, { rect, time, paused }) : gone++);
  draw(); if (gone) toast(gone + (gone === 1 ? ' item is' : ' items are') + ' no longer in your library.');
}

/* ---------- downloads ---------- */
async function download(v) {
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
  i.onload = null; if (!t.p.small) i.onload = () => shrink(t.p, i);
  if (selecting) b.setAttribute('aria-pressed', picked.has(t.ref));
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
function openViewer(ref, list) { vList = list.filter(t => t.p); vAt = vList.findIndex(t => t.ref === ref); $('viewer').showModal(); drawViewer() }
function drawViewer() { const t = vList[vAt]; $('viewImg').src = '/photo/' + t.p.id + '?' + t.p.when; $('viewImg').alt = $('vName').textContent = t.title; $('vPrev').disabled = !vAt; $('vNext').disabled = vAt === vList.length - 1 }
const vMove = n => { if (vList[vAt + n]) { vAt += n; drawViewer() } };
$('vPrev').onclick = () => vMove(-1); $('vNext').onclick = () => vMove(1);
$('viewer').onkeydown = e => { if (e.key === 'ArrowLeft') vMove(-1); if (e.key === 'ArrowRight') vMove(1) };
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

/* ---------- add and edit ---------- */
$('addBtn').onclick = () => { $('addErr').textContent = ''; $('addDlg').showModal(); $('addText').focus() };
$('fileBtn').onclick = () => $('file').click();
$('file').onchange = async e => {
  const f = e.target.files[0]; if (!f) return; const buf = await f.arrayBuffer(), u = new Uint8Array(buf);
  const t = new TextDecoder(u[0] === 255 && u[1] === 254 ? 'utf-16le' : u[0] === 254 && u[1] === 255 ? 'utf-16be' : 'utf-8').decode(buf); e.target.value = '';
  if (t.includes('\0') || t.startsWith('PK')) { $('addErr').textContent = 'Can’t read that kind of file. Open it, copy the text, and paste it here.'; return }
  $('addErr').textContent = ''; $('addText').value = ($('addText').value.trim() + '\n' + t).trim() };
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
  editing = v.id; $('eTitle').value = v.title; $('eDesc').value = v.description; $('eNote').value = v.note; $('eTags').value = v.tags.join(', '); $('eKind').value = v.kind; $('eImg').value = ''; $('editErr').textContent = '';
  $('tagList').replaceChildren(...allTags().map(t => { const o = el('option'); o.value = t.name; return o })); $('editDlg').showModal();
}
$('editForm').onsubmit = async e => {
  e.preventDefault();
  try { await api('update', { id: editing, title: $('eTitle').value, description: $('eDesc').value, note: $('eNote').value, tags: $('eTags').value.split(','), kind: $('eKind').value, image: $('eImg').value }); $('editDlg').close(); await refresh(); tell('changed') }
  catch (x) { $('editErr').textContent = x.message } };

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
  const inputs = ['Current password', 'New password'].map(t => { const l = el('label', '', t), i = el('input', 'secret'); i.type = 'text'; i.autocomplete = 'off'; i.spellcheck = false; l.append(i); return [l, i] });
  const pw = el('form'), err = el('div', 'err'); err.setAttribute('role', 'alert');
  if (S.hasPassword) pw.append(inputs[0][0]); pw.append(inputs[1][0], err);
  const go = btn(S.hasPassword ? 'Change password' : 'Set password', null); go.type = 'submit'; pw.append(go);
  if (S.hasPassword) pw.append(' ', btn('Turn password off', () => change('')));
  const change = async password => { try { await api('password', { old: inputs[0][1].value, password }); await refresh(); draw(); $('setDlg').close(); toast(password ? 'Password saved' : 'Password turned off') } catch (e) { err.textContent = e.message } };
  pw.onsubmit = e => { e.preventDefault(); inputs[1][1].value ? change(inputs[1][1].value) : err.textContent = 'Type a new password first.' };
  const t = el('div'); t.id = 'toolLine';
  b.replaceChildren(el('h3', '', 'Downloads'), line('Best quality', q),
    line('Saved in ' + S.settings.downloadDir, btn('Open', () => act('open-downloads')), btn('Change…', async () => { try { const path = await pickFolder('Choose a download folder'); if (path) { await act('settings', { path }); openSettings() } } catch (e) { toast(e.message) } })), t,
    el('h3', '', 'Password'), el('p', '', 'This locks the app. It doesn’t encrypt files, so someone using your Windows account could still open downloads from their folder.'), pw,
    el('h3', '', 'Site players'), line(S.players ? S.players + ' extra site players added' : 'Add players for more sites from a file', btn('Choose a file…', () => $('playersFile').click())),
    el('h3', '', 'Updates'), line('Version ' + S.version, btn('Check for updates', async () => { if (await checkUpdate(true)) { $('setDlg').close(); installUpdate() } })),
    el('h3', '', 'First version'), line('Bring in a list from the old Video Shelf', btn('Choose its folder…', async () => { try { const path = await pickFolder('Choose the old Video Shelf folder'); if (path) { const r = await api('import', { path }); await refresh(); toast('Added ' + r.added) } } catch (e) { toast(e.message) } })));
  drawTools(); if (!$('setDlg').open) $('setDlg').showModal();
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
async function begin() { $('gate').hidden = true; $('app').hidden = false; await refresh(); try { photos = (await api('scan')).photos } catch { } 
  await joinWindows(); draw(); if (S.tools.busy) watchTools();
  const token = new URLSearchParams(location.search).get('w'); setWide(!!token); checkUpdate();
  if (token) {
    const { panels: list } = await api('handoff', { token }); go('work');
    list.forEach(x => thing(x.ref) && addPanel(x.ref, x)); draw();
  }
}
(async () => {
  new EventSource('/events');
  const a = await (await fetch('/api/auth')).json();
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
