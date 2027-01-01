'use strict';
/* The phone's own page. It shares the library with the computer, which does the finding and downloading. */
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e };
const btn = (text, fn, cls) => { const b = el('button', cls, text); b.type = 'button'; b.onclick = fn; return b };
const clock = t => { t = Math.max(0, Math.round(t || 0)); const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = String(t % 60).padStart(2, '0'); return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + s };
let S = { items: [], playlists: [], settings: {}, jobs: {}, tools: {} }, photos = [], view = 'all', shown = 60, list = [], timer;

let prof = null; try { prof = localStorage.getItem('profile') } catch { }
function setProf(id) { prof = id; try { localStorage.setItem('profile', id) } catch { } }
async function api(name, body = {}) {
  let r; try { r = await fetch('/api/' + name, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(prof === null ? {} : { 'X-Profile': prof || 'main' }) }, body: JSON.stringify(body) }) }
  catch { throw Error('Can’t reach your computer. Check that it is on, and that Tailscale is connected on both devices.') }
  if (r.status === 401) { gate(); throw Error('Type your password again.') }
  let d = {}; try { d = await r.json() } catch { } if (!r.ok) throw Error(r.status === 502 ? 'Z Video Shelf isn’t running on your computer.' : d.error || 'Something went wrong.'); return d;
}
let toastTimer; function toast(text) { const t = $('toast'); t.textContent = text; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true }, 4500) }
const act = async (name, body, said) => { try { const r = await api(name, body); await refresh(); if (said) toast(said); return r } catch (e) { toast(e.message) } };
async function refresh() {
  clearTimeout(timer); const was = S.profile; S = await api('state'); if (prof !== S.profile) setProf(S.profile); if (was !== undefined && was !== S.profile) { view = 'all'; lastSource = ''; shown = 60; photos = []; api('scan').then(r => { photos = r.photos; draw() }).catch(() => { }) } paint(S.settings.theme); draw();
  if (S.items.some(v => v.status === 'pending') || Object.values(S.jobs).some(j => j.state !== 'error')) timer = setTimeout(() => refresh().catch(() => { }), 2500);
}
function paint(theme) {
  const st = document.documentElement.style, c = theme && theme.colors; st.cssText = ''; if (!c || c.length !== 5) return;
  const [bg, card, ink, go] = c, lum = x => { const [r, g, b] = [1, 3, 5].map(i => { const v = parseInt(x.slice(i, i + 2), 16) / 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4 }); return .2126 * r + .7152 * g + .0722 * b };
  const mix = (a, n, b) => `color-mix(in srgb, ${a} ${n}%, ${b})`;
  Object.entries({ bg, card, ink, go, dim: mix(ink, 72, bg), line: mix(bg, 82, ink), hole: mix(bg, 90, ink), on: lum(go) > .18 ? '#000' : '#fff' }).forEach(([k, v]) => st.setProperty('--' + k, v)); st.colorScheme = lum(bg) < .2 ? 'dark' : 'light';
}

/* ---------- library ---------- */
const isGif = p => /\.gif$/i.test(p.name);
const VIEWS = [['all', 'All', () => true], ['video', 'Videos', v => v.kind === 'video'], ['gif', 'GIFs', v => v.kind === 'gif'], ['audio', 'Audio', v => v.kind === 'audio'], ['photos', 'Photos', v => v.kind === 'photo'], ['fav', 'Favorites', v => v.fav], ['src', 'Sources', () => false], ['clips', 'Clips', v => v.clipOf], ['new', 'Not watched', v => !v.watched && !v.clipOf && !v.image], ['dl', 'Downloaded', v => v.hasFile && !v.clipOf]];
const SITES = { 'x.com': 'Twitter', 'reddit.com': 'Reddit', 'youtube.com': 'YouTube', 'vimeo.com': 'Vimeo', 'tiktok.com': 'TikTok', 'instagram.com': 'Instagram', 'facebook.com': 'Facebook', 'twitch.tv': 'Twitch', 'dailymotion.com': 'Dailymotion', 'soundcloud.com': 'SoundCloud', local: 'On the computer' };
const SAME = { 'twitter.com': 'x.com', 'redd.it': 'reddit.com', 'youtu.be': 'youtube.com', 'fb.watch': 'facebook.com', 'dai.ly': 'dailymotion.com' };
function sourceOf(v) {
  if (!v.url) { const from = v.clipOf && S.items.find(o => o.id === v.clipOf); return from ? sourceOf(from) : 'local' }
  const parts = (v.site || '').split('.'), site = parts.slice(/^(co|com|net|org|ac|gov)$/.test(parts.at(-2)) && parts.at(-1).length === 2 ? -3 : -2).join('.'); return SAME[site] || site || 'local';
}
function sources() { const m = new Map(); S.items.forEach(v => { const k = sourceOf(v); m.set(k, (m.get(k) || 0) + 1) }); return [...m].map(([id, n]) => ({ id, n, name: SITES[id] || id })).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)) }
let lastSource = '';
const source = () => { const all = sources(); return (all.find(s => s.id === lastSource) || all[0])?.id };
const ofItem = v => ({ ref: 'v:' + v.id, v, title: v.title || v.url || 'Untitled', pic: v.thumb && '/thumbs/' + v.thumb, img: v.image && (v.hasFile ? '/media/' + v.id : v.thumb && '/thumbs/' + v.thumb) });
const ofPhoto = p => ({ ref: 'p:' + p.id, p, title: p.name, pic: (p.small ? '/photo-small/' : '/photo/') + p.id + '?' + p.when, img: '/photo/' + p.id + '?' + p.when });
function thing(ref) { const id = ref.slice(2); if (ref[0] === 'v') { const v = S.items.find(v => v.id === id); return v && ofItem(v) } const p = photos.find(p => p.id === id); return p && ofPhoto(p) }
const heading = () => view.startsWith('pl:') ? S.playlists.find(p => p.id === view.slice(3))?.name : view.startsWith('tag:') ? view.slice(4) : null;
function current() {
  const q = $('search').value.toLowerCase().split(/\s+/).filter(Boolean); let l;
  if (view.startsWith('pl:')) l = (S.playlists.find(p => p.id === view.slice(3))?.refs || []).map(thing).filter(Boolean);
  else if (view.startsWith('tag:')) l = S.items.filter(v => v.tags.some(t => t.toLowerCase() === view.slice(4).toLowerCase())).map(ofItem);
  else if (view === 'src') l = (s => S.items.filter(v => sourceOf(v) === s))(source()).map(ofItem);
  else l = [...S.items.filter((VIEWS.find(x => x[0] === view) || VIEWS[0])[2]).map(ofItem), ...(view === 'photos' ? photos.filter(p => !isGif(p)) : view === 'gif' ? photos.filter(isGif) : []).map(ofPhoto)];
  return q.length ? l.filter(t => { const s = (t.v ? [t.title, t.v.description, t.v.note, t.v.author, t.v.url, ...t.v.tags] : [t.title]).join(' ').toLowerCase(); return q.every(w => s.includes(w)) }) : l;
}
const places = new Map();
function go(v) { places.set(view, [scrollY, shown]); view = v; const [y, n] = places.get(v) || [0, 60]; shown = n; $('search').value = ''; draw(); scrollTo(0, y) }
let lastDraw = '';
function draw() {
  const extra = heading(), chips = VIEWS.map(([id, name]) => { const b = btn(name, () => go(id)); if (id === view) b.setAttribute('aria-current', 'page'); return b });
  if (extra) { const b = btn(extra + ' ✕', () => go('all')); b.setAttribute('aria-current', 'page'); chips.unshift(b) }
  const x = $('chips').scrollLeft; $('chips').replaceChildren(...chips); $('chips').scrollLeft = extra ? 0 : x;
  $('sources').hidden = view !== 'src'; if (view === 'src') { const y = $('sources').scrollLeft; $('sources').replaceChildren(...sources().map(s => { const b = btn(s.name, () => { lastSource = s.id; shown = 60; draw(); scrollTo(0, 0) }); if (s.id === source()) b.setAttribute('aria-current', 'page'); return b })); $('sources').scrollLeft = y }
  list = current(); const g = $('grid'); g.className = view === 'photos' ? 'photos' : '';
  const some = list.slice(0, shown), sig = view + JSON.stringify(some.map(t => [t.ref, t.title, t.pic, t.v && [t.v.kind, t.v.hasFile, t.v.status, S.jobs[t.v.id]]])); if (sig !== lastDraw) { lastDraw = sig; g.replaceChildren(...some.map(card)) }
  $('empty').hidden = !!list.length; $('empty').textContent = $('search').value ? 'No matches.' : 'Nothing here yet.';
}
function card(t) {
  const b = btn('', () => open(list.findIndex(x => x.ref === t.ref)), 'card'), pic = el('span', 'pic'), v = t.v;
  if (t.pic) { const i = el('img'); i.loading = 'lazy'; i.decoding = 'async'; i.alt = ''; i.src = t.pic; pic.append(i) } else pic.textContent = v && v.status === 'pending' ? 'Getting preview…' : v ? v.site : '';
  const j = v && S.jobs[v.id], mark = j ? (j.state === 'error' ? 'Failed' : j.pct + '%') : v && [{ audio: 'Audio', gif: 'GIF', photo: 'Photo' }[v.kind], v.hasFile && v.url && 'Saved'].filter(Boolean).join(' · '); if (mark) pic.append(el('i', '', mark));
  b.append(pic, el('b', '', t.title)); b.setAttribute('aria-label', t.title);
  let hold; b.ontouchstart = () => { hold = setTimeout(() => { hold = null; options(t) }, 500) }; b.ontouchmove = b.ontouchcancel = () => clearTimeout(hold); b.ontouchend = e => { if (hold === null) e.preventDefault(); clearTimeout(hold); hold = undefined }; b.oncontextmenu = e => e.preventDefault();
  return b;
}
new IntersectionObserver(e => { if (e[0].isIntersecting && shown < list.length) { shown += 60; draw() } }, { rootMargin: '900px' }).observe($('end'));
$('search').oninput = () => { shown = 60; draw(); scrollTo(0, 0) }; $('search').onkeydown = e => { if (e.key === 'Enter') $('search').blur() };

/* ---------- sheets ---------- */
const sheet = $('sheet'); sheet.onclick = e => { if (e.target === sheet) sheet.close() };
function show(title, ...parts) { $('sheetBody').replaceChildren(el('h2', '', title), ...parts); if (!sheet.open) sheet.showModal(); sheet.scrollTop = 0 }
const row = (text, fn, right) => { const b = btn('', () => { sheet.close(); fn() }, 'row'); b.append(text); if (right != null) b.append(el('span', '', right)); return b };
$('more').onclick = () => {
  const tags = new Map(); S.items.forEach(v => v.tags.forEach(t => { const k = t.toLowerCase(), h = tags.get(k) || [t, 0]; h[1]++; tags.set(k, h) }));
  show('Library', ...(S.profiles?.length > 1 ? [el('h3', '', 'Profile'), ...S.profiles.map(p => row((p.id === S.profile ? '✓ ' : '') + p.name, () => { if (p.id !== S.profile) { sheet.close(); setProf(p.id); refresh().catch(e => toast(e.message)) } }))] : []), el('h3', '', 'Playlists'), ...S.playlists.map(p => row(p.name, () => go('pl:' + p.id), p.refs.length)), row('New playlist…', () => newPlaylist([])),
    ...(tags.size ? [el('h3', '', 'Tags'), ...[...tags.values()].sort((a, b) => a[0].localeCompare(b[0])).map(([t, n]) => row(t, () => go('tag:' + t), n))] : []),
    el('h3', '', 'App'), row('Refresh', () => refresh().then(() => toast('Up to date')).catch(e => toast(e.message))), row('Lock', async () => { await api('lock').catch(() => { }); gate() }));
};
$('add').onclick = () => addSheet('');
function addSheet(text) {
  const area = el('textarea'); area.rows = 5; area.value = text; area.placeholder = 'Paste one link, or several'; area.setAttribute('aria-label', 'Links'); const err = el('p', 'err');
  const go2 = btn('Add', async () => { try { const pl = view.startsWith('pl:') ? view.slice(3) : '', r = await api('add', { text: area.value, playlist: pl }); if (!r.added && !r.duplicates) { err.textContent = 'No links found.'; return } sheet.close(); await refresh(); toast(r.added ? 'Added ' + r.added : 'Already in your library') } catch (e) { err.textContent = e.message } }, 'go');
  show('Add links', area, err, go2);
}
function newPlaylist(refs) { const i = el('input'); i.placeholder = 'Name'; i.setAttribute('aria-label', 'Playlist name'); show('New playlist', i, btn('Create', () => { if (i.value.trim()) { sheet.close(); act('playlist', { name: i.value, add: refs }, 'Playlist created') } }, 'go')) }
function options(t) {
  const v = t.v, j = v && S.jobs[v.id];
  show(t.title, ...[v && row(v.fav ? 'Remove from favorites' : 'Add to favorites', () => act('update', { id: v.id, fav: !v.fav })),
    row('Add to playlist…', () => show('Add to playlist', ...S.playlists.map(p => row(p.name, () => act('playlist', { id: p.id, add: [t.ref] }, 'Added to ' + p.name))), row('New playlist…', () => newPlaylist([t.ref])))),
    v && row('Edit…', () => edit(v)), v && !v.image && row(v.watched ? 'Mark as not watched' : 'Mark as watched', () => act('update', { id: v.id, watched: !v.watched })),
    v && v.url && !v.hasFile && !v.clipOf && !j && row('Download on the computer', () => act('download', { id: v.id }, 'Downloading on your computer')), j && j.state !== 'error' && row('Cancel the download', () => act('cancel', { id: v.id }), j.pct + '%'), j && j.state === 'error' && row('Download failed. Dismiss', () => act('cancel', { id: v.id })),
    v && v.url && row('Open the website', () => window.open(v.url, '_blank', 'noopener')),
    v && row('Remove from library…', () => show('Remove “' + t.title + '”?', el('p', '', v.hasFile && !v.linked ? 'The downloaded file stays on your computer.' : 'This also removes it on your computer.'), btn('Remove', async () => { sheet.close(); if (await act('delete', { id: v.id })) { if (!$('player').hidden) closePlayer(); undo(v.id) } }, 'go')))].filter(Boolean));
}
function undo(id) { toast(''); const t = $('toast'); t.append('Removed. ', btn('Undo', () => { t.hidden = true; act('restore', { id }) })) }
function edit(v) {
  const f = (name, value, area) => { const l = el('label', '', name), i = el(area ? 'textarea' : 'input'); i.value = value; if (area) i.rows = 3; l.append(i); return [l, i] };
  const a = f('Title', v.title), n = f('Note', v.note), g = f('Tags, separated by commas', v.tags.join(', ')), d = f('Description', v.description, true);
  show('Edit', a[0], n[0], g[0], d[0], btn('Save', () => { sheet.close(); act('update', { id: v.id, title: a[1].value, note: n[1].value, tags: g[1].value.split(','), description: d[1].value }, 'Saved') }, 'go'));
}

/* ---------- player ---------- */
const P = $('player'), video = $('video'), audio = $('audio'); let at = -1, media = null, turn = 0, wake, queue = [];
const KEEP = /(^|\.)(youtube\.com|vimeo\.com|spotify\.com|soundcloud\.com|podcasts\.apple\.com)$/;
function open(i) {
  if (i < 0) return; queue = list.slice(); P.hidden = false; document.body.style.overflow = 'hidden'; history.pushState({ player: 1 }, '');
  // Safari only lets a page start sound during a tap. Touching both players now keeps that permission for later.
  for (const m of [video, audio]) { m.muted = false; m.play().catch(() => { }); m.pause() }
  load(i);
}
function stop() { clearTimeout(wake); for (const m of [video, audio]) { m.pause(); m.removeAttribute('src'); m.removeAttribute('poster'); m.load() } $('frame').replaceChildren(); $('note').replaceChildren(); $('image').removeAttribute('src'); media = null }
function closePlayer(fromBack) { if (P.hidden) return; turn++; stop(); P.hidden = true; document.body.style.overflow = ''; if (!fromBack && history.state?.player) history.back() }
addEventListener('popstate', () => { if (sheet.open) sheet.close(); closePlayer(true) });
async function load(i) {
  if (i < 0 || i >= queue.length) return bounce(); const t = thing(queue[i].ref) || queue[i], v = t.v, mine = ++turn; at = i; stop();
  $('title').textContent = t.title; $('fav').hidden = !v; $('fav').textContent = v?.fav ? '♥' : '♡'; $('fav').setAttribute('aria-pressed', !!v?.fav); $('prev').disabled = !i; $('next').disabled = i === queue.length - 1; $('big').hidden = true;
  video.hidden = $('image').hidden = true; $('frame').hidden = true; controls(false); awake(true);
  if (t.img) { $('image').hidden = false; $('image').src = t.img; return }
  if (v.hasFile) return start(t, '/media/' + v.id, mine);
  if (!v.url || v.clipOf) return say('This file has been moved or deleted on your computer.', t);
  say('Finding the video…'); let r = { type: 'none' }, why = ''; try { r = await api('player', { id: v.id }) } catch (e) { why = e.message } if (mine !== turn) return;
  const site = r.type === 'embed' ? new URL(r.src).hostname : '';
  if (r.type !== 'media' && !KEEP.test(site) && S.tools.ready) { try { r = await api('stream', { id: v.id }) } catch (e) { why = e.message } if (mine !== turn) return }
  if (r.type === 'media') return start(t, r.src, mine);
  if (site === 'embed.reddit.com' && !/no video in this post/.test(why)) return say(why || 'Reddit didn’t give the app this video.', t);
  if (r.type === 'embed') { say(''); const f = el('iframe'); f.title = t.title; f.sandbox = 'allow-scripts allow-same-origin allow-forms allow-presentation'; f.allow = 'autoplay; fullscreen; encrypted-media; picture-in-picture'; f.referrerPolicy = 'strict-origin-when-cross-origin'; f.src = r.src; $('frame').hidden = false; $('frame').replaceChildren(f); return awake(false) }
  say(why || 'This link can’t be played on the phone.', t);
}
function say(text, t) { const n = $('note'); n.replaceChildren(text); if (t?.v?.url) n.append(btn('Open the website', () => window.open(t.v.url, '_blank', 'noopener'))) }
function start(t, src, mine) {
  const v = t.v, m = media = v.kind === 'audio' ? audio : video; say(v.kind === 'audio' && !t.pic ? t.title : ''); video.hidden = m !== video; if (m === audio && t.pic) { $('image').hidden = false; $('image').src = t.pic } if (m === video && t.pic) video.poster = t.pic;
  m.style.filter = (v.color ?? 100) === 100 ? '' : `saturate(${v.color}%)`; m.loop = v.kind === 'gif' || !!S.settings.loop && v.kind !== 'audio'; let near = false; m.onseeking = () => { if (m.loop && !near && v.kind !== 'gif' && !v.watched && m.played.length && m.played.end(m.played.length - 1) > m.duration - .6) { near = true; act('update', { id: v.id, watched: true }) } }; m.src = src; controls(true);
  m.onended = () => { if (!v.watched) act('update', { id: v.id, watched: true }); $('play').textContent = '▶'; awake(false) };
  m.onerror = () => { if (mine === turn && m.getAttribute('src')) { m.getAttribute('src').startsWith('/stream/') && !t.again ? (t.again = true, api('stream', { id: v.id, fresh: true }).then(r => mine === turn && start(t, r.src, mine)).catch(e => say(e.message, t))) : say('Your phone can’t play this file.', t) } };
  m.play().then(() => { if (mine === turn) sleepSoon() }).catch(e => { if (mine === turn && e.name === 'NotAllowedError') $('big').hidden = false });
  if ('mediaSession' in navigator) { navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: v.author || v.site, artwork: t.pic ? [{ src: t.pic }] : [] }); for (const [k, f] of [['previoustrack', () => load(at - 1)], ['nexttrack', () => load(at + 1)], ['play', () => m.play()], ['pause', () => m.pause()]]) try { navigator.mediaSession.setActionHandler(k, f) } catch { } }
}
function controls(on) { $('seekLine').hidden = !on; for (const k of ['back', 'play', 'fwd', 'mute', 'full']) $(k).style.visibility = on ? '' : 'hidden' }
const toggle = () => { if (!media) return; media.paused ? media.play().catch(() => { }) : media.pause() };
for (const m of [video, audio]) {
  m.ontimeupdate = m.onloadedmetadata = m.ondurationchange = () => { if (m !== media) return; const d = isFinite(m.duration) ? m.duration : 0; $('now').textContent = clock(m.currentTime); $('len').textContent = d ? clock(d) : '–'; if (!held && d) $('seek').value = m.currentTime / d * 1000 };
  m.onplay = m.onpause = () => { if (m !== media) return; $('play').textContent = m.paused ? '▶' : '❚❚'; $('play').setAttribute('aria-label', m.paused ? 'Play' : 'Pause'); if (!m.paused) $('big').hidden = true; m.paused ? awake(false) : sleepSoon() };
}
let held = false; $('seek').oninput = () => { held = true; clearTimeout(wake); if (media?.duration) $('now').textContent = clock($('seek').value / 1000 * media.duration) }; $('seek').onchange = () => { held = false; if (media?.duration) media.currentTime = $('seek').value / 1000 * media.duration; sleepSoon() };
/* The buttons fade while something plays, and a tap brings them back. */
function awake(fade) { P.classList.remove('quiet'); clearTimeout(wake); if (fade) sleepSoon() }
function sleepSoon() { clearTimeout(wake); wake = setTimeout(() => { if ((media && !media.paused && media === video) || !$('image').hidden && !media) P.classList.add('quiet') }, 2800) }
$('play').onclick = toggle; $('big').onclick = () => { $('big').hidden = true; toggle() }; $('prev').onclick = () => load(at - 1); $('next').onclick = () => load(at + 1); $('close').onclick = () => closePlayer();
$('back').onclick = () => { if (media) media.currentTime = Math.max(0, media.currentTime - 10); sleepSoon() }; $('fwd').onclick = () => { if (media) media.currentTime += 10; sleepSoon() };
$('mute').onclick = () => { if (!media) return; media.muted = !media.muted; $('mute').textContent = media.muted ? '🔇' : '🔊'; sleepSoon() };
$('full').onclick = () => { if (media !== video) return; video.webkitEnterFullscreen ? video.webkitEnterFullscreen() : P.requestFullscreen?.().catch(() => { }) };
$('fav').onclick = () => { const t = thing(queue[at].ref); if (t?.v) { $('fav').textContent = t.v.fav ? '♡' : '♥'; act('update', { id: t.v.id, fav: !t.v.fav }) } }; $('opts').onclick = () => { const t = thing(queue[at].ref); if (t) options(t) };
/* Swipe sideways for the next or previous one, down to close. A plain tap shows the buttons, or pauses when they show. */
let touch = null;
$('screen').addEventListener('touchstart', e => { touch = e.touches.length === 1 && !e.target.closest('button') ? { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() } : null }, { passive: true });
$('screen').addEventListener('touchmove', e => { if (!touch) return; e.preventDefault(); const dx = e.touches[0].clientX - touch.x, dy = e.touches[0].clientY - touch.y; touch.dx = dx; touch.dy = dy; $('screen').style.transform = Math.abs(dx) > Math.abs(dy) ? `translateX(${dx}px)` : `translateY(${Math.max(0, dy)}px)` }, { passive: false });
$('screen').addEventListener('touchend', e => {
  const s = touch; touch = null; $('screen').style.transform = ''; if (!s) return; const dx = s.dx || 0, dy = s.dy || 0, far = Math.max(60, innerWidth * .18);
  if (Math.abs(dx) > far && Math.abs(dx) > Math.abs(dy)) { e.preventDefault(); return void load(at + (dx < 0 ? 1 : -1)) } if (dy > 110 && dy > Math.abs(dx)) { e.preventDefault(); return closePlayer() }
  if (Math.hypot(dx, dy) < 10) { e.preventDefault(); tapped() }
});
$('screen').onclick = e => { if (!e.target.closest('button')) tapped() };
function tapped() { if (P.classList.contains('quiet')) awake(true); else if (media) toggle(); else P.classList.add('quiet') }
function bounce() { $('screen').animate?.([{ transform: 'none' }, { transform: 'scale(.97)' }, { transform: 'none' }], 180) }
addEventListener('keydown', e => { if (P.hidden || sheet.open) return; if (e.key === 'Escape') closePlayer(); if (e.key === 'ArrowLeft') load(at - 1); if (e.key === 'ArrowRight') load(at + 1) });

/* ---------- opening ---------- */
function gate() { closePlayer(); if (sheet.open) sheet.close(); $('app').hidden = true; $('gate').hidden = false }
async function begin() {
  await refresh(); $('gate').hidden = true; $('app').hidden = false; draw(); api('scan').then(r => { photos = r.photos; draw() }).catch(() => { });
  // Lets an iOS shortcut open this page with a link ready to add.
  const link = new URLSearchParams(location.search).get('add'); if (link) { window.history.replaceState(null, '', '/'); addSheet(link) }
}
$('gate').onsubmit = async e => { e.preventDefault(); $('gateErr').textContent = ''; try { await api('login', { password: $('pass').value }); $('pass').value = ''; await begin() } catch (x) { $('gateErr').textContent = x.message } };
document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('app').hidden) refresh().catch(() => { }) });
(async () => { try { const a = await (await fetch('/api/auth')).json(); a.unlocked ? await begin() : gate() } catch { gate(); $('gateErr').textContent = 'Can’t reach your computer. Check that it is on, and that Tailscale is connected.' } })();
