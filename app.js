/* Cozy Watch companion: the phone / any-browser client.
 * Same shared timeline + clock sync as the laptop extension, so a phone and a laptop (or two phones) stay together. */
const $ = (s) => document.querySelector(s);
const now = () => performance.now();
const SID = Math.random().toString(36).slice(2, 10);
const LS = { get(k, d) { try { const v = JSON.parse(localStorage.getItem('cw:' + k)); return v == null ? d : v; } catch { return d; } }, set(k, v) { try { localStorage.setItem('cw:' + k, JSON.stringify(v)); } catch {} } };
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (s) => { s = Math.max(0, Math.floor(s)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0'); };
const uuid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
/* Nothing that arrives from another device is trusted. */
const SITE_RE = /(^|\.)((netflix|primevideo|amazon|youtube|hotstar|jiohotstar|zee5|sonyliv|disneyplus|crunchyroll)\.(com|in)|youtu\.be)$/i;
function safeUrl(u) { try { const x = new URL(String(u)); return x.protocol === 'https:' && SITE_RE.test(x.hostname) ? x.href : ''; } catch { return ''; } }
const num = (v, lo, hi, d) => { v = +v; return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
const safeId = (s) => (typeof s === 'string' && /^[\w-]{1,40}$/.test(s) ? s : '');
const str = (s, n) => (typeof s === 'string' ? s.slice(0, n) : '');
const MODES = ['', 'buf', 'cd', 'away', 'sleep'];
function cleanTL(o) {
  if (!o || typeof o !== 'object') return null;
  const rev = Number.isSafeInteger(o.rev) ? o.rev : 0, pos = +o.pos, at = +o.at;
  if (rev < 1 || !(pos >= 0 && pos <= 2e5) || !(at > -1e12 && at < 1e12) || typeof o.by !== 'string' || o.by.length > 24 || typeof o.key !== 'string' || o.key.length > 400) return null;
  return { rev, by: o.by, playing: !!o.playing, pos, at, key: o.key, mode: MODES.includes(o.mode) ? o.mode : '', url: safeUrl(o.url), title: str(o.title, 80), from: str(o.from, 24) };
}
const EMOJIS = ['😂', '😮', '😢', '😡', '😍', '🔥', '👏', '❤️'];
const LOGS = [];
const SILENT = new Set(['hb', 'cp', 'cq', 'typing', 'media']);
function dlog(...a) { a = a.map((x) => (typeof x === 'string' ? x.slice(0, 80) : x)); const l = new Date().toISOString().slice(11, 19) + ' ' + a.join(' '); LOGS.push(l); if (LOGS.length > 300) LOGS.shift(); console.log('[Cozy]', l); }

const S = { uid: LS.get('uid', null), settings: Object.assign({ name: '', color: '#ffb4a2', syncStart: true, sounds: true, ice: '', peer: '' }, LS.get('settings', {})), partner: { name: 'Your person', color: '#8fd3ff', uid: null }, connected: false, rtt: null, lock: null, lastHb: null };
if (!S.uid) { S.uid = uuid(); LS.set('uid', S.uid); }
const partnerName = () => S.partner.name || 'Your person';
let cur = null;   // what we are watching: { kind: 'yt'|'html5'|'cue', key, url, title }
let P = null;     // the player adapter (null in "cue" mode, where a native app does the playing)
const key = () => (cur ? cur.key : TL.key || '');

/* ---------- small UI helpers ---------- */
function toast(text, label, fn, ms, alt) {
  const el = document.createElement('div'); el.className = 'toast'; el.append(text);
  if (label) { const b = document.createElement('button'); b.textContent = label; b.onclick = () => { fn(); el.remove(); }; el.append(b); }
  if (alt) { const b = document.createElement('button'); b.textContent = alt[0]; b.className = 'alt'; b.onclick = () => { alt[1](); el.remove(); }; el.append(b); }
  $('#toasts').append(el); setTimeout(() => el.remove(), ms || 3500);
}
const onceMap = {};
const toastOnce = (id, ...a) => { if (Date.now() - (onceMap[id] || 0) < 60000) return; onceMap[id] = Date.now(); toast(...a); };
const vibe = (p) => { try { navigator.vibrate && navigator.vibrate(p); } catch {} flash(); }; // iPhones cannot vibrate from a web app, so the screen flashes too
function flash() { document.body.classList.remove('flash'); void document.body.offsetWidth; document.body.classList.add('flash'); }
let ac = null;
function chime(f1 = 660, f2 = 880) {
  if (!S.settings.sounds) return;
  try {
    ac = ac || new AudioContext();
    [f1, f2].forEach((f, i) => { const o = ac.createOscillator(), g = ac.createGain(); o.frequency.value = f; g.gain.setValueAtTime(0.0001, ac.currentTime + i * 0.14); g.gain.exponentialRampToValueAtTime(0.08, ac.currentTime + i * 0.14 + 0.03); g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + i * 0.14 + 0.35); o.connect(g); g.connect(ac.destination); o.start(ac.currentTime + i * 0.14); o.stop(ac.currentTime + i * 0.14 + 0.4); });
  } catch {}
}
function floatEmoji(e, who) {
  const el = document.createElement('div'); el.className = 'fl'; el.style.left = 6 + Math.random() * 70 + 'vw'; el.append(e);
  if (who) { const s = document.createElement('small'); s.textContent = who; el.append(s); }
  $('#fx').append(el); setTimeout(() => el.remove(), 2700);
}
function countdownTo(at, big, sub) { // a big 3-2-1 that ends exactly at `at` (this device's clock)
  const el = document.createElement('div'); el.className = 'cd'; $('#fx').append(el); el.style.pointerEvents = 'auto'; el.onclick = () => { clearInterval(iv); el.remove(); };
  let last = null;
  const iv = setInterval(() => {
    const n = Math.ceil((at - now()) / 1000);
    if (n <= 0) { clearInterval(iv); el.innerHTML = '<span>' + esc(big || 'GO') + '</span>'; vibe([80, 40, 80]); chime(880, 1100); setTimeout(() => el.remove(), 900); return; }
    if (n !== last) { last = n; el.innerHTML = n + (sub ? '<small>' + esc(sub) + '</small>' : ''); vibe(30); }
  }, 80);
}

/* ---------- connection ---------- */
const TEST = window.COZY_TEST;
let link = null, offT = null, dropAt = 0;
function send(d) {
  d.from = SID;
  if (!SILENT.has(d.t)) dlog('send', d.t, typeof d.pos === 'number' ? d.pos.toFixed(1) : '', typeof d.playing === 'boolean' ? (d.playing ? 'playing' : 'paused') : '');
  if (TEST) TEST.send(d); else if (link) link.send(d);
}
function setStatusUI() {
  $('#dot').className = S.connected ? 'live' : '';
  $('#who').textContent = S.connected ? 'With ' + partnerName() : 'Waiting for your person…';
}
function onStatus(on) {
  if (on) {
    const recovered = !!offT; clearTimeout(offT); offT = null; $('#dot').classList.remove('warn');
    if (!S.connected) { S.connected = true; setStatusUI(); onConnected(); }
    else if (recovered && C.inCall) sig({ k: 'join' });
  } else if (S.connected && !offT) {
    $('#dot').classList.add('warn');
    offT = setTimeout(() => {
      offT = null; S.connected = false; S.lastHb = null; dropAt = Date.now(); setStatusUI();
      if (P && !P.paused()) { pauseTogether('away'); toast(partnerName() + ' lost connection. Paused until they are back 💛', null, null, 8000); }
      else toast(partnerName() + ' seems to have lost connection. Reconnecting automatically 💛', null, null, 6000);
    }, 6000);
  }
}
function onConnected() {
  if (dropAt) { dropAt = 0; toast(partnerName() + ' is back 💛', 'Resume', playTogether, 12000); } else toast(S.partner.uid ? partnerName() + ' is online 💛' : 'Together 💛', null, null, 2500);
  clockBurst(); if (TL.rev) broadcastTL(); sendProfile(); if (C.inCall) sig({ k: 'join' });
  if (!S.settings.name) toast('Tip: add your name in ⚙ Settings 💛', 'Open', openSheet, 8000);
}
function startLink() {
  const room = LS.get('room', '');
  if (!room) return;
  if (TEST) return;
  if (!link) {
    link = new CozyLink({ uid: S.uid, peerOpts: window.COZY_PEER || {}, on: {
      status: onStatus, data: handle, rtt: (ms) => { S.rtt = ms; $('#ping').textContent = ms + ' ms'; },
      intruder: () => toastOnce('intruder', 'Another device tried to join your room 🔑', null, null, 7000),
      error: (type) => { const m = type === 'auth' ? 'I could not verify the other device. Check you both use the same secret phrase, and that both apps are updated 🔑' : /network|server|socket/.test(type) ? "I can't reach the connection service right now. I will keep trying 🌐" : ''; if (m) toastOnce('err:' + (type === 'auth' ? 'auth' : 'net'), m, null, null, 9000); },
      moved: () => { onStatus(false); toast('Your session moved to another device of yours 📱', 'Take it back', () => link.resume(), 20000); }
    } });
  }
  const parse = (t) => { try { const v = JSON.parse(t); return v && typeof v === 'object' ? v : null; } catch { return null; } };
  link.start(room, Array.isArray(parse(S.settings.ice)) ? parse(S.settings.ice) : null, parse(S.settings.peer) && !Array.isArray(parse(S.settings.peer)) ? parse(S.settings.peer) : {});
}

/* ---------- clock sync (NTP style, best round-trip wins) ---------- */
const CLK = { hist: {}, best: {}, rtt: null, sid: null };
const clockPing = () => send({ t: 'cp', t0: now() });
function clockBurst() { CLK.hist = {}; CLK.best = {}; for (let i = 0; i < 6; i++) setTimeout(clockPing, i * 120); }
function onCp(d) { const t = now(); send({ t: 'cq', to: d.from, t0: d.t0, t1: t, t2: t }); }
function onCq(d) {
  if (d.to !== SID) return;
  const t3 = now(), rtt = t3 - d.t0 - (d.t2 - d.t1);
  if (rtt < 0 || rtt > 5000) return;
  const h = (CLK.hist[d.from] = CLK.hist[d.from] || []);
  h.push({ off: (d.t1 - d.t0 + (d.t2 - t3)) / 2, rtt }); if (h.length > 12) h.shift();
  const best = h.reduce((a, b) => (b.rtt < a.rtt ? b : a));
  CLK.best[d.from] = best; CLK.rtt = best.rtt; CLK.sid = d.from;
}
const toLocal = (ts, sid) => (CLK.best[sid] ? ts - CLK.best[sid].off : 0); // each device/tab has its own clock

/* ---------- the shared timeline ---------- */
const TL = { rev: 0, by: '', playing: false, pos: 0, at: 0, key: '', mode: '', url: '', title: '', src: '', peerAt: 0, solo: false };
const SYNC = { startLag: 0.12, lastSeekAt: 0, force: false, stallAt: 0, seekStart: 0, blockedUntil: 0, nudging: false, baseRate: 1, ourRate: 1, err: 0, userAt: 0, intentT: null, intentTries: 0, startT: null, playCalledAt: 0, healAt: 0, apartN: 0 };
const EXP = [];
const C_HARD = 1.0, C_ON = 0.12, C_OFF = 0.05;
const newer = (r1, b1, r2, b2) => r1 > r2 || (r1 === r2 && b1 > b2);
const tlPos = (t) => { t = t == null ? now() : t; return TL.playing && t >= TL.at ? TL.pos + (t - TL.at) / 1000 : TL.pos; };
const leadMs = () => Math.max(300, Math.min(1500, (CLK.rtt != null ? CLK.rtt : S.rtt || 100) / 2 + 250));
const tlPacket = () => ({ rev: TL.rev, by: TL.by, playing: TL.playing, pos: TL.pos, at: TL.at, key: TL.key, mode: TL.mode, url: TL.url, title: TL.title });
const broadcastTL = () => send({ t: 'tl', ...tlPacket() });

function commit(playing, pos, o) {
  o = o || {};
  if (!key()) { toast('Pick what you are watching first 🎬'); return 0; }
  if (!S.connected) { TL.rev = 1; TL.by = ''; TL.solo = true; } else { TL.rev = (TL.solo ? 0 : TL.rev) + 1; TL.by = SID; TL.solo = false; }
  TL.src = ''; TL.playing = playing; TL.pos = pos; TL.at = o.at != null ? o.at : now(); TL.key = key(); TL.mode = o.mode || '';
  TL.url = cur ? cur.url : TL.url; TL.title = cur ? cur.title : TL.title;
  dlog('timeline', TL.rev, playing ? 'play' : 'pause', pos.toFixed(1) + 's');
  broadcastTL(); armStart(); renderControls();
  return TL.rev;
}
function fixClock() { // keep the start moment right as the clock estimate improves; false while it cannot be trusted yet
  if (!TL.src || TL.by === SID) return true;
  const b = CLK.best[TL.src];
  if (!b) return false;
  const at = TL.peerAt - b.off;
  if (Math.abs(at - TL.at) > 15) { TL.at = at; armStart(); }
  return true;
}
function onTL(raw) {
  const d = cleanTL(raw);
  if (!d || !newer(d.rev, d.by, TL.rev, TL.by)) return false;
  const prev = { playing: TL.playing, pos: tlPos(), key: TL.key, at: TL.at };
  Object.assign(TL, { rev: d.rev, by: d.by, playing: d.playing, pos: d.pos, at: toLocal(d.at, d.from), key: d.key, mode: d.mode, url: d.url, title: d.title, src: d.from, peerAt: d.at, solo: false });
  if (cur && cur.kind === 'cue' && TL.key !== cur.key && TL.playing) setTitle({ kind: 'cue', key: TL.key, url: TL.url, title: TL.title || cur.title }); // follow them to the next episode
  SYNC.force = false;
  if (TL.mode === 'buf' && TL.by !== SID) toast(partnerName() + ' is buffering, waiting a moment ⏳', null, null, 3000);
  if (TL.mode === 'cd') countdownTo(TL.at, P ? 'GO' : 'PRESS PLAY', P ? '' : 'Be at ' + fmt(TL.pos) + ' (paused) and press play at 0');
  armStart(); renderControls();
  if (!P && cur && cur.key === TL.key) cueFromTL(prev);
  return true;
}
const playTogether = () => commit(true, P ? P.cur() : tlPos(), { at: now() + (S.connected ? (P ? leadMs() : 4000) : 0) });
const pauseTogether = (mode) => commit(false, P ? P.cur() : tlPos(), { mode: mode || '' });

/* ---------- native-app ("cue") mode: exact instructions, since an app we cannot control does the playing ---------- */
function cueFromTL(prev) {
  const set = (cls, top, big, sub) => { const c = $('#cue'); c.className = cls; c.style.display = 'block'; $('#cuetop').textContent = top; $('#cuebig').textContent = big; $('#cuesub').textContent = sub || ''; };
  const who = TL.by === SID ? 'You' : partnerName();
  if (TL.playing && TL.at > now() + 50 && TL.mode !== 'cd') { set('play', who + ' → start together', '▶ at 0', 'Be at ' + fmt(TL.pos) + ' (paused)'); countdownTo(TL.at, 'PRESS PLAY', 'Be at ' + fmt(TL.pos) + ' (paused), press play at 0'); vibe([60, 40, 60]); chime(); }
  else if (TL.playing && !prev.playing) { set('play', who, '▶ PLAY NOW', 'at ' + fmt(TL.pos)); vibe([120, 60, 120]); chime(); }
  else if (!TL.playing && prev.playing) { set('pause', who, '⏸ PAUSE NOW', 'at ' + fmt(TL.pos)); vibe([250]); chime(520, 400); }
  else if (Math.abs(tlPos() - prev.pos) > 3) { set('seek', who, '⏩ GO TO ' + fmt(tlPos()), TL.playing ? 'then keep playing' : 'and stay paused'); vibe([80, 40, 80, 40, 80]); chime(); }
}
function assist() { // "sync me": exact spot to be at, and the exact second to press play
  if (!TL.rev) return toast('Nothing is playing yet');
  if (P) return resyncNow();
  if (!TL.playing) { toast('Everything is paused at ' + fmt(TL.pos) + '. Go there and wait 💛', null, null, 6000); return; }
  const at = now() + 8000, target = tlPos(at);
  countdownTo(at, 'PRESS PLAY', 'Go to ' + fmt(target) + ' now (paused), press play at 0');
}

/* ---------- players: YouTube, direct video link, or none (cue mode) ---------- */
function expect(type, ms) { EXP.push({ type, until: now() + (ms || 2500) }); }
function unexpect(type) { for (let i = EXP.length - 1; i >= 0; i--) if (EXP[i].type === type) { EXP.splice(i, 1); return; } }
function consume(type) { const t = now(); for (let i = 0; i < EXP.length; i++) { if (EXP[i].until < t) { EXP.splice(i--, 1); continue; } if (EXP[i].type === type) { EXP.splice(i, 1); return true; } } return false; }

function html5Adapter(v) {
  const a = { kind: 'html5', canNudge: true, cur: () => v.currentTime, paused: () => v.paused, ready: () => isFinite(v.duration) && v.readyState >= 2, seeking: () => v.seeking, enough: () => v.readyState >= 3,
    seek: (t) => { v.currentTime = t; }, play: () => v.play(), pause: () => v.pause(), rate: () => v.playbackRate, setRate: (r) => { v.playbackRate = r; }, destroy: () => v.remove() };
  ['play', 'pause', 'seeked', 'seeking', 'waiting', 'canplay', 'playing', 'ratechange', 'ended'].forEach((e) => v.addEventListener(e, () => onPlayerEvent(e)));
  return a;
}
function ytAdapter(id) {
  const stage = $('#stage'); const holder = document.createElement('div'); holder.id = 'ytp'; stage.append(holder);
  let yp = null, isReady = false, state = -1, last = { t: now(), pos: 0 };
  const a = { kind: 'yt', canNudge: false,
    cur: () => (yp && yp.getCurrentTime ? yp.getCurrentTime() : 0), paused: () => state !== 1 && state !== 3, ready: () => isReady, seeking: () => false, enough: () => state !== 3,
    seek: (t) => yp.seekTo(t, true), play: () => { yp.playVideo(); return Promise.resolve(); }, pause: () => yp.pauseVideo(), rate: () => 1, setRate: () => {},
    destroy: () => { clearInterval(poll); try { yp.destroy(); } catch {} holder.remove(); } };
  const poll = setInterval(() => { // YouTube has no "seeked" event: spot jumps in position
    if (!isReady || !yp.getCurrentTime) return;
    const pos = yp.getCurrentTime(), t = now(), playing = state === 1, exp = last.pos + (playing ? (t - last.t) / 1000 : 0);
    if (Math.abs(pos - exp) > (playing ? 1.2 : 0.7)) onPlayerEvent('seeked');
    last = { t, pos };
  }, 250);
  const create = () => { yp = new YT.Player(holder, { videoId: id, playerVars: { playsinline: 1, rel: 0, modestbranding: 1 }, events: {
    onReady: () => { isReady = true; try { const t = yp.getVideoData().title; if (t && cur && cur.kind === 'yt') { cur.title = t; if (TL.key === cur.key) TL.title = t; } } catch {} },
    onStateChange: (e) => { state = e.data; if (state === 1) { onPlayerEvent('play'); onPlayerEvent('playing'); } else if (state === 2) onPlayerEvent('pause'); else if (state === 3) onPlayerEvent('waiting'); else if (state === 0) onPlayerEvent('ended'); } } }); };
  if (window.YT && YT.Player) create(); else { window.onYouTubeIframeAPIReady = create; const s = document.createElement('script'); s.src = 'https://www.youtube.com/iframe_api'; document.head.append(s); }
  return a;
}
function parseTitle(input) {
  input = String(input || '').trim();
  if (!input) return null;
  let u = null; try { u = new URL(/^https?:\/\//i.test(input) ? input : 'https://' + input); } catch {}
  if (u && !/^https?:$/.test(u.protocol)) return null;
  if (u && /\./.test(u.hostname)) {
    const h = u.hostname.replace(/^(www|m)\./, '');
    let yt = null;
    if (h === 'youtu.be') yt = u.pathname.slice(1);
    else if (h.endsWith('youtube.com')) yt = u.pathname === '/watch' ? u.searchParams.get('v') : (u.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]{6,})/) || [])[1];
    if (yt) return { kind: 'yt', id: yt, key: 'https://www.youtube.com/watch?v=' + yt, url: 'https://www.youtube.com/watch?v=' + yt, title: 'YouTube video' };
    if (/\.(mp4|webm|m4v|mov|ogv)(\?|$)/i.test(u.pathname + u.search)) return { kind: 'html5', key: u.origin + u.pathname, url: u.href, title: decodeURIComponent(u.pathname.split('/').pop() || 'Video') };
    const nf = u.pathname.match(/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:title|watch)\/(\d+)/i);
    if (h.endsWith('netflix.com') && nf) { const w = 'https://www.netflix.com/watch/' + nf[1]; return { kind: 'cue', key: w, url: w, title: 'Netflix' }; }
    return { kind: 'cue', key: u.origin + u.pathname.replace(/\/ref=.*$/, ''), url: u.href, title: h.split('.')[0].replace(/^./, (c) => c.toUpperCase()) };
  }
  return { kind: 'cue', key: 'cue:' + input.toLowerCase().replace(/[^a-z0-9]+/g, '-'), url: '', title: input.slice(0, 60) };
}
function setTitle(t) { // open what we are watching: a built-in player when we can, cue mode when a native app must do it
  if (P) { P.destroy(); P = null; }
  $('#stage').innerHTML = ''; $('#stage').style.display = 'none'; $('#cue').style.display = 'none';
  cur = t; if (!t) return renderControls();
  if (t.kind === 'html5') { const v = document.createElement('video'); v.src = t.url; v.controls = true; v.playsInline = true; v.setAttribute('playsinline', ''); $('#stage').append(v); P = html5Adapter(v); }
  else if (t.kind === 'yt') P = ytAdapter(t.id);
  if (P) $('#stage').style.display = 'block';
  else { const o = $('#cueopen'); o.style.display = /^https?:\/\//i.test(t.url || '') ? 'block' : 'none'; if (/^https?:\/\//i.test(t.url || '')) { o.href = t.url; o.textContent = 'Open in the app ↗'; o.style.cssText = 'display:block;padding:12px;border-radius:14px;background:var(--card);text-align:center;color:var(--txt);text-decoration:none;font-weight:700'; } const c = $('#cue'); c.className = ''; c.style.display = 'block'; $('#cuetop').textContent = t.title; $('#cuebig').textContent = 'Native app mode'; $('#cuesub').textContent = 'Play it in the app. I will tell you exactly when to press play and pause.'; }
  SYNC.baseRate = SYNC.ourRate = 1; SYNC.stallAt = 0; EXP.length = 0; renderControls(); armStart();
  dlog('opened', t.kind, t.key);
}
function openTitle(input) { const t = typeof input === 'string' ? parseTitle(input) : input; if (t) setTitle(t); }

/* ---------- my actions become timeline updates ---------- */
function onPlayerEvent(type) {
  if (!P) return;
  if (type === 'seeking') { SYNC.seekStart = now(); return; }
  if (type === 'seeked') SYNC.seekStart = 0;
  if (type === 'waiting') { if (!P.seeking() && !SYNC.stallAt) SYNC.stallAt = now(); return; }
  if (type === 'canplay') { SYNC.stallAt = 0; return; }
  if (type === 'playing') { SYNC.stallAt = 0; if (SYNC.playCalledAt) { const lag = (now() - SYNC.playCalledAt) / 1000; if (lag < 0.8) SYNC.startLag = SYNC.startLag * 0.7 + lag * 0.3; SYNC.playCalledAt = 0; } return; }
  if (type === 'ratechange') { if (Math.abs(P.rate() - SYNC.ourRate) > 0.001) { SYNC.baseRate = SYNC.ourRate = P.rate(); SYNC.nudging = false; } return; }
  if (type === 'ended') return;
  if (consume(type)) return;
  SYNC.userAt = now(); clearTimeout(SYNC.intentT); SYNC.intentTries = 0; SYNC.intentT = setTimeout(userIntent, 80);
}
function userIntent() {
  if (!P) return;
  if ((!P.ready() || P.seeking()) && ++SYNC.intentTries < 12) { SYNC.intentT = setTimeout(userIntent, 250); return; }
  const playing = !P.paused(), pos = P.cur(), k = key();
  if (S.lock === 'them') { SYNC.force = true; return; }
  if (TL.rev && TL.key === k && playing === TL.playing && Math.abs(pos - tlPos()) < 0.6 && !(playing && now() < TL.at - 20)) return;
  if (playing && S.connected && S.settings.syncStart !== false && !(TL.rev && TL.key === k && TL.playing)) { expect('pause'); P.pause(); commit(true, pos, { at: now() + leadMs() }); return; }
  commit(playing, pos);
}
let gestureWait = false;
function tryPlay() {
  expect('play'); SYNC.playCalledAt = now();
  return Promise.resolve(P.play()).catch((e) => {
    unexpect('play');
    if (e && e.name === 'AbortError') { SYNC.blockedUntil = now() + 400; return; }
    SYNC.blockedUntil = now() + 1500;
    if (!e || e.name !== 'NotAllowedError' || gestureWait) return;
    gestureWait = true; toast('Tap anywhere once and I will start it for you 💛', null, null, 7000);
    const go = () => { removeEventListener('pointerdown', go, true); gestureWait = false; SYNC.blockedUntil = 0; };
    addEventListener('pointerdown', go, true);
  });
}
function armStart() {
  clearTimeout(SYNC.startT);
  if (!TL.playing || !P) return;
  const wait = TL.at - now() - SYNC.startLag * 1000;
  if (wait > 0) SYNC.startT = setTimeout(() => { if (P && TL.playing && TL.key === key() && P.paused() && P.ready()) startPlay(tlPos()); }, wait);
}
function hardSeek(target) { if (Math.abs(P.cur() - target) < 0.05) return; SYNC.lastSeekAt = now(); expect('seeked'); P.seek(Math.max(0, target)); }
function startPlay(want) { if (now() < SYNC.blockedUntil) return; if (Math.abs(P.cur() - want) > 0.3) hardSeek(want + SYNC.startLag); tryPlay(); }
function stallWatch() {
  const t = now(), stalled = (SYNC.stallAt && t - SYNC.stallAt > 1500) || (P.seeking() && SYNC.seekStart && t - SYNC.seekStart > 1500);
  if (stalled && TL.playing && TL.mode !== 'buf' && S.connected) commit(false, P.cur(), { mode: 'buf' });
  else if (!stalled && TL.mode === 'buf' && TL.by === SID && P.enough() && !P.seeking()) commit(true, P.cur(), { at: now() + leadMs() });
}
function resetRate() { if (P.canNudge && (SYNC.nudging || Math.abs(P.rate() - SYNC.baseRate) > 0.001)) { SYNC.nudging = false; SYNC.ourRate = SYNC.baseRate; P.setRate(SYNC.baseRate); } }
function nudge(drift) {
  if (!P.canNudge) return;
  const a = Math.abs(drift);
  if (a < (SYNC.nudging ? C_OFF : C_ON)) { if (SYNC.nudging) resetRate(); return; }
  SYNC.nudging = true;
  const r = SYNC.baseRate * (1 + Math.max(-0.08, Math.min(0.08, -drift * 0.5)));
  if (Math.abs(P.rate() - r) > 0.004) { SYNC.ourRate = r; P.setRate(r); }
}
function controller() {
  if (!P || !TL.rev || TL.key !== key() || !fixClock()) return;
  stallWatch();
  const t = now();
  if (!P.ready() || SYNC.stallAt || P.seeking()) return;
  if (t - SYNC.userAt < 500 || (SYNC.intentT && t - SYNC.userAt < 1500)) return;
  const cur0 = P.cur(), until = TL.at - t;
  if (TL.playing && until > 20) { if (until > SYNC.startLag * 1000 + 100) { if (!P.paused()) { expect('pause'); P.pause(); } if (Math.abs(cur0 - TL.pos) > 0.3) hardSeek(TL.pos); } return; }
  if (!TL.playing) { if (!P.paused()) { expect('pause'); P.pause(); } if (Math.abs(cur0 - TL.pos) > 0.35 && (SYNC.force || t - SYNC.lastSeekAt > 800)) hardSeek(TL.pos); SYNC.force = false; resetRate(); return; }
  const want = tlPos(t);
  if (P.paused()) { startPlay(want); return; }
  const drift = cur0 - want;
  SYNC.err = SYNC.err * 0.8 + Math.abs(drift) * 0.2;
  const hard = P.canNudge ? C_HARD : 0.5;
  if (SYNC.force || (Math.abs(drift) > hard && t - SYNC.lastSeekAt > 2000)) { SYNC.force = false; resetRate(); hardSeek(want + 0.12); return; }
  nudge(drift);
}
function sendHb() { send({ t: 'hb', tl: tlPacket(), at: now(), pk: P ? key() : (TL.key || key()), ap: P && P.ready() ? P.cur() : null, apl: P ? !P.paused() : false }); }
function onHb(d) {
  if (typeof d.pk !== 'string' || d.pk.length > 400) return;
  S.lastHb = { key: d.pk, rx: Date.now() };
  const o = cleanTL(d.tl && { ...d.tl, from: d.from });
  if (o) {
    if (newer(o.rev, o.by, TL.rev, TL.by)) onTL(o);
    else if (newer(TL.rev, TL.by, o.rev, o.by) && Date.now() - SYNC.healAt > 800) { SYNC.healAt = Date.now(); broadcastTL(); }
  }
  if (!TL.rev && !(o && o.rev) && S.connected && P && P.ready() && d.pk === key() && d.ap != null && SID < d.from) commit(!P.paused(), P.cur());
}
const resyncNow = () => { SYNC.force = true; send({ t: 'align' }); send({ t: 'tlreq' }); toast('Syncing to the shared timeline…', null, null, 1500); };

/* ---------- chat, reactions, profile ---------- */
let unread = 0, tab = 'watch';
function addMsg(text, kind) {
  const el = document.createElement('div'); el.className = 'm ' + (kind === 'me' ? 'me' : kind === 'sys' ? 'sys' : '');
  if (kind === 'them') { const w = document.createElement('span'); w.className = 'w'; w.style.color = S.partner.color; w.textContent = partnerName(); el.append(w); }
  el.append(text); $('#log').append(el); $('#log').scrollTop = 1e9; el.scrollIntoView({ block: 'end' });
  if (kind === 'them' && tab !== 'chat') { unread++; const b = $('#unread'); b.style.display = 'grid'; b.textContent = unread > 9 ? '9+' : unread; toast('💬 ' + text.slice(0, 80)); chime(); vibe(60); }
}
const sendProfile = () => send({ t: 'profile', uid: S.uid, name: S.settings.name, color: S.settings.color, badge: '', mood: '' });
function onProfile(d) { S.partner = { uid: safeId(d.uid) || null, name: str(d.name, 16) || 'Your person', color: /^#[0-9a-f]{6}$/i.test(d.color) ? d.color : '#8fd3ff' }; setStatusUI(); }

/* ---------- video + voice call (same signalling as the laptop) ---------- */
const iceServers = () => { try { const j = JSON.parse(S.settings.ice); if (Array.isArray(j) && j.length) return j; } catch {} return CozyLink.ICE; };
const C = { inCall: false, local: null, pc: null, pcPeer: null, pcAt: 0, peerSid: null, iceQ: [], micOn: true, camOn: true, joinAt: 0, remote: null, peerMedia: { mic: true, cam: true } };
const sig = (o) => send({ t: 'call', id: SID, ...o });
const snd = (kind) => { const t = C.pc && C.pc.getTransceivers().find((x) => x.receiver.track && x.receiver.track.kind === kind); return t && t.sender; };
function callUI() {
  $('#bCall').textContent = C.inCall ? '📴 Leave' : '📹 Join call'; $('#bCall').className = C.inCall ? 'danger' : 'pri';
  $('#bMic').style.display = $('#bCam').style.display = C.inCall ? '' : 'none';
  $('#bMic').textContent = C.micOn ? '🎤' : '🔇'; $('#bCam').textContent = C.camOn ? '📷' : '🚫';
  const conn = C.pc && C.pc.connectionState === 'connected';
  $('#wait').style.display = C.inCall && conn && C.peerMedia.cam ? 'none' : 'flex';
  $('#wait').textContent = !C.inCall ? 'Join the call to see each other' : !C.pc ? 'Waiting for ' + partnerName() + '…' : !conn ? 'Connecting…' : 'Camera off';
}
async function startCall() {
  if (C.inCall) return;
  const audio = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
  try { C.local = await navigator.mediaDevices.getUserMedia({ audio, video: { width: { ideal: 480 }, height: { ideal: 640 }, facingMode: 'user' } }); }
  catch (e) {
    try { C.local = await navigator.mediaDevices.getUserMedia({ audio }); toast('Joined with voice only 🎙️'); }
    catch (e2) { return toast('Could not use mic/camera (' + (e2.name || 'blocked') + '). Allow it in your browser settings.', null, null, 7000); }
  }
  C.inCall = true; C.micOn = true; C.camOn = C.local.getVideoTracks().length > 0; $('#self').srcObject = C.local;
  try { ac = ac || new AudioContext(); ac.resume(); } catch {}
  C.joinAt = Date.now(); callUI(); sig({ k: 'join' }); sig({ k: 'media', mic: true, cam: C.camOn });
}
function closePc() { if (C.pc) { C.pc.onconnectionstatechange = C.pc.ontrack = C.pc.onicecandidate = null; C.pc.close(); C.pc = null; } C.pcPeer = null; C.iceQ = []; C.remote = null; $('#remote').srcObject = null; C.peerMedia = { mic: true, cam: true }; callUI(); }
function leaveCall(notify = true) {
  if (!C.inCall) return;
  if (notify) sig({ k: 'leave' });
  closePc(); if (C.local) C.local.getTracks().forEach((t) => t.stop());
  C.local = null; C.inCall = false; $('#self').srcObject = null; callUI();
}
const healthy = (sid) => C.pc && C.pcPeer === sid && (C.pc.connectionState === 'connected' || (['new', 'connecting'].includes(C.pc.connectionState) && Date.now() - C.pcAt < 12000));
function capBitrate() { // a call must never starve the movie: cap its bandwidth
  for (const [kind, max, fps] of [['video', 450000, 24], ['audio', 40000, 0]]) {
    const s = snd(kind);
    if (!s || !s.getParameters) continue;
    try { const p = s.getParameters(); if (!p.encodings || !p.encodings.length) p.encodings = [{}]; p.encodings[0].maxBitrate = max; if (fps) p.encodings[0].maxFramerate = fps; s.setParameters(p).catch(() => {}); } catch {}
  }
}
function makePc(peerSid) {
  closePc();
  const pc = (C.pc = new RTCPeerConnection({ iceServers: iceServers() }));
  C.pcPeer = peerSid; C.pcAt = Date.now(); C.remote = new MediaStream();
  for (const kind of ['audio', 'video']) { const t = C.local.getTracks().find((x) => x.kind === kind); if (t) pc.addTrack(t, C.local); else pc.addTransceiver(kind, { direction: 'sendrecv' }); }
  pc.onicecandidate = (e) => e.candidate && sig({ k: 'ice', c: e.candidate.toJSON() });
  pc.ontrack = (e) => { C.remote.addTrack(e.track); $('#remote').srcObject = C.remote; $('#remote').play().catch(() => {}); };
  pc.onconnectionstatechange = () => { const st = pc.connectionState; dlog('call', st); if (st === 'connected') capBitrate(); if (st === 'disconnected' || st === 'failed') setTimeout(() => iceRestart(pc), st === 'failed' ? 400 : 5000); callUI(); };
  callUI(); return pc;
}
async function iceRestart(pc) {
  if (pc !== C.pc || pc.connectionState === 'connected' || !(SID < C.peerSid)) return;
  try { const o = await pc.createOffer({ iceRestart: true }); await pc.setLocalDescription(o); sig({ k: 'offer', sdp: { type: o.type, sdp: o.sdp } }); } catch {}
}
const flushIce = async () => { for (const c of C.iceQ.splice(0)) await C.pc.addIceCandidate(c).catch(() => {}); };
async function maybeOffer() { if (!(SID < C.peerSid)) return; const pc = makePc(C.peerSid); const o = await pc.createOffer(); await pc.setLocalDescription(o); sig({ k: 'offer', sdp: { type: o.type, sdp: o.sdp } }); }
async function onCall(d) {
  try {
    switch (d.k) {
      case 'join': if (!C.inCall) { toastOnce('callinv', partnerName() + ' is in a video call 📹', 'Join', startCall, 15000); break; } C.peerSid = d.id; sig({ k: 'here' }); if (!healthy(d.id)) await maybeOffer(); break;
      case 'here': if (!C.inCall) break; C.peerSid = d.id; if (!healthy(d.id)) await maybeOffer(); break;
      case 'offer': { if (!C.inCall) break; C.peerSid = d.id; if (!(C.pc && C.pcPeer === d.id)) makePc(d.id); await C.pc.setRemoteDescription(d.sdp); await flushIce(); const a = await C.pc.createAnswer(); await C.pc.setLocalDescription(a); sig({ k: 'answer', sdp: { type: a.type, sdp: a.sdp } }); break; }
      case 'answer': if (C.pc && C.pc.signalingState === 'have-local-offer') { await C.pc.setRemoteDescription(d.sdp); await flushIce(); } break;
      case 'ice': if (C.pc && C.pc.remoteDescription) await C.pc.addIceCandidate(d.c).catch(() => {}); else C.iceQ.push(d.c); break;
      case 'leave': if (C.inCall) { closePc(); toast(partnerName() + ' left the call 🌙'); } break;
      case 'media': C.peerMedia = { mic: d.mic !== false, cam: d.cam !== false }; callUI(); break;
    }
  } catch (e) { dlog('call error', e.name || e); }
}
function callTick() {
  if (!C.inCall) return;
  const st = C.pc && C.pc.connectionState, t = Date.now();
  if (S.connected && t - C.joinAt > 10000 && (!C.pc || st === 'failed' || st === 'closed' || (st !== 'connected' && t - C.pcAt > 12000))) { C.joinAt = t; sig({ k: 'join' }); }
}

/* ---------- incoming messages ---------- */
let awayT = null, lastUnknownPing = 0;
function handle(d) {
  if (!d || typeof d !== 'object' || typeof d.t !== 'string') return;
  if (d.from && typeof d.from === 'string' && !CLK.best[d.from] && Date.now() - lastUnknownPing > 400) { lastUnknownPing = Date.now(); clockPing(); } // new device/tab: measure its clock now
  if (d.t === 'hb' || d.t === 'profile') clearTimeout(awayT);
  if (!SILENT.has(d.t)) dlog('got', d.t.slice(0, 20), typeof d.pos === 'number' ? d.pos.toFixed(1) : '', typeof d.playing === 'boolean' ? (d.playing ? 'playing' : 'paused') : '');
  switch (d.t) {
    case 'tl': onTL(d); break;
    case 'hb': onHb(d); break;
    case 'cp': onCp(d); break;
    case 'cq': onCq(d); break;
    case 'align': SYNC.force = true; break;
    case 'tlreq': if (TL.rev) broadcastTL(); break;
    case 'chat': addMsg(String(d.text || '').slice(0, 300), 'them'); break;
    case 'react': floatEmoji(String(d.emoji || '❤️').slice(0, 4), partnerName()); break;
    case 'love': floatEmoji('💌', partnerName()); chime(); vibe([100, 60, 100]); toast('💌 ' + partnerName() + ' is thinking of you', null, null, 4000); break;
    case 'profile': onProfile(d); break;
    case 'call': onCall(d); break;
    case 'sys': addMsg(String(d.text || '').slice(0, 200), 'sys'); break;
    case 'rot': if (typeof d.room === 'string' && d.room.length >= 12 && d.room.length <= 80 && !/[\u0000-\u001f]/.test(d.room)) { LS.set('room', d.room); toast(partnerName() + ' changed the secret. Reconnecting 🔑', null, null, 5000); setTimeout(startLink, 300); } break;
    case 'bye': clearTimeout(awayT); awayT = setTimeout(() => { if (P && !P.paused()) { pauseTogether('away'); toast(partnerName() + ' left for now. Paused until they are back 💛', null, null, 8000); } else toast(partnerName() + ' left for now 🌙', null, null, 5000); }, 8000); break;
    case 'invite': { if (!safeId(d.id) || !safeUrl(d.url)) break; const reply = (ok) => send({ t: 'inviteReply', id: d.id, ok }); toast(partnerName() + ' invited you to ' + (str(d.title, 80) || 'watch together') + ' 🎟', 'Join', () => { reply(true); openTitle(safeUrl(d.url)); }, 30000, ['Not now', () => reply(false)]); chime(); break; }
  }
}

/* ---------- screen: controls, join chip, tabs, settings ---------- */
function renderControls() {
  $('#bPlay').textContent = TL.rev && TL.playing ? '⏸ Pause' : '▶ Play';
  $('#modehelp').textContent = !cur ? 'Paste a link above. YouTube and video links play right here, fully synced. For Netflix, Prime and other apps, paste the title link (or just type the name) and I will tell you exactly when to press play or pause.' : P ? '' : 'You are in native-app mode: the other app plays, and I give you exact play/pause cues. Tip: keep this screen visible (split-screen) so you see the cues.';
}
function renderClock() {
  const c = $('#clock'); c.textContent = TL.rev && fixClock() ? fmt(tlPos()) : '';
  const chip = $('#joinchip');
  const watching = S.connected && TL.rev && TL.playing && TL.key && TL.key !== key() && S.lastHb && S.lastHb.key === TL.key && Date.now() - S.lastHb.rx < 8000;
  chip.style.display = watching ? 'block' : 'none';
  if (watching) chip.textContent = '▶ Join ' + partnerName() + (TL.title ? ' · ' + TL.title.slice(0, 26) : '');
  $('#syncq').textContent = P ? 'Sync accuracy ±' + Math.round(SYNC.err * 1000) + ' ms · ping ' + Math.round(CLK.rtt != null ? CLK.rtt : S.rtt || 0) + ' ms' : '';
}
function showTab(t) {
  tab = t;
  document.querySelectorAll('section').forEach((s) => s.classList.toggle('on', s.id === t));
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
  if (t === 'chat') { unread = 0; $('#unread').style.display = 'none'; setTimeout(() => $('#msg').focus(), 50); }
}
function openSheet() { $('#sName').value = S.settings.name; $('#sColor').value = S.settings.color; $('#sStart').checked = !!S.settings.syncStart; $('#sSound').checked = !!S.settings.sounds; $('#sRoom').value = LS.get('room', ''); $('#sIce').value = S.settings.ice || ''; $('#sPeer').value = S.settings.peer || ''; $('#sInfo').textContent = 'Companion v1 · session ' + SID; $('#sheet').classList.add('on'); }
function saveSettings() { LS.set('settings', S.settings); }
function wire() {
  document.querySelectorAll('nav button').forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));
  $('#gear').onclick = openSheet; $('#sClose').onclick = () => $('#sheet').classList.remove('on');
  $('#sName').onchange = (e) => { S.settings.name = e.target.value.trim().slice(0, 16); saveSettings(); sendProfile(); };
  $('#sColor').onchange = (e) => { S.settings.color = e.target.value; saveSettings(); sendProfile(); };
  $('#sStart').onchange = (e) => { S.settings.syncStart = e.target.checked; saveSettings(); };
  $('#sSound').onchange = (e) => { S.settings.sounds = e.target.checked; saveSettings(); };
  $('#sIce').onchange = (e) => { S.settings.ice = e.target.value.trim(); saveSettings(); };
  $('#sPeer').onchange = (e) => { S.settings.peer = e.target.value.trim(); saveSettings(); };
  $('#sSave').onclick = () => { const r = $('#sRoom').value.trim(); if (r.length < 12) return toast('Use at least 12 characters'); LS.set('room', r); startLink(); $('#sheet').classList.remove('on'); toast('Reconnecting…'); };
  $('#sTake').onclick = () => { if (link) link.resume(); $('#sheet').classList.remove('on'); };
  $('#sDiag').onclick = async () => { try { await navigator.clipboard.writeText(['Cozy companion', location.href, navigator.userAgent, 'connected=' + S.connected, ...LOGS.slice(-200)].join('\n')); toast('Diagnostics copied 📋'); } catch { toast('Could not copy'); } };
  $('#roomGo').onclick = () => { const r = $('#room0').value.trim(); if (r.length < 12) return toast('Use at least 12 characters'); LS.set('room', r); $('#setup').classList.remove('on'); startLink(); };
  $('#linkform').onsubmit = (e) => { e.preventDefault(); openTitle($('#link').value); $('#link').value = ''; };
  $('#joinchip').onclick = () => openTitle(TL.url ? TL.url : TL.key);
  $('#bPlay').onclick = () => {
    if (!cur) return toast('Paste a link first 🎬');
    if (P) { if (TL.rev && TL.playing) P.pause(); else P.play(); return; }   // the normal play/pause path turns it into a timeline update
    if (TL.rev && TL.playing) { pauseTogether(); cueFromTL({ playing: true, pos: tlPos() }); }
    else { playTogether(); cueFromTL({ playing: false, pos: TL.pos }); }
  };
  $('#bBack').onclick = () => seekBy(-10); $('#bFwd').onclick = () => seekBy(10);
  $('#bTogether').onclick = () => {
    if (!cur) return toast('Paste a link first 🎬');
    commit(true, P ? P.cur() : tlPos(), { at: now() + 3300, mode: 'cd' }); countdownTo(TL.at, P ? 'GO' : 'PRESS PLAY', P ? '' : 'Be at ' + fmt(TL.pos) + ' (paused) and press play at 0');
  };
  $('#bSync').onclick = resyncNow; $('#bAssist').onclick = assist;
  $('#reacts').innerHTML = EMOJIS.map((e) => `<button data-e="${e}">${e}</button>`).join('');
  $('#reacts').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; floatEmoji(b.dataset.e, 'You'); send({ t: 'react', emoji: b.dataset.e }); vibe(15); };
  const sendMsg = () => { const v = $('#msg').value.trim(); if (!v) return; $('#msg').value = ''; addMsg(v, 'me'); send({ t: 'chat', text: v }); };
  $('#send').onclick = sendMsg; $('#msg').onkeydown = (e) => { if (e.key === 'Enter') sendMsg(); };
  $('#bCall').onclick = () => (C.inCall ? leaveCall() : startCall());
  $('#bMic').onclick = () => { C.micOn = !C.micOn; C.local && C.local.getAudioTracks().forEach((t) => (t.enabled = C.micOn)); callUI(); sig({ k: 'media', mic: C.micOn, cam: C.camOn }); };
  $('#bCam').onclick = async () => {
    if (!C.inCall) return;
    if (C.camOn) { C.local.getVideoTracks().forEach((t) => { t.stop(); C.local.removeTrack(t); }); const s = snd('video'); if (s) s.replaceTrack(null).catch(() => {}); C.camOn = false; }
    else { try { const st = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 480 }, height: { ideal: 640 }, facingMode: 'user' } }); const t = st.getVideoTracks()[0]; C.local.addTrack(t); const s = snd('video'); if (s) s.replaceTrack(t).catch(() => {}); C.camOn = true; $('#self').srcObject = C.local; } catch { toast('Camera unavailable'); } }
    callUI(); sig({ k: 'media', mic: C.micOn, cam: C.camOn });
  };
  addEventListener('pagehide', () => send({ t: 'bye' }));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') keepAwake(); });
  document.body.addEventListener('pointerdown', keepAwake, { once: true });
}
function seekBy(s) {
  if (!cur) return toast('Paste a link first 🎬');
  const to = Math.max(0, (P ? P.cur() : tlPos()) + s);
  if (P) { SYNC.userAt = now(); commit(!P.paused(), to); SYNC.lastSeekAt = now(); expect('seeked'); P.seek(to); } else { commit(TL.playing, to); cueFromTL({ playing: TL.playing, pos: to - s }); }
}
async function keepAwake() { try { if ('wakeLock' in navigator) await navigator.wakeLock.request('screen'); } catch {} }

/* ---------- start ---------- */
let tickN = 0;
function tick() {
  tickN++;
  if (S.connected) { send({ t: 'hb', tl: tlPacket(), at: now(), pk: P ? key() : (TL.key || key()), ap: P && P.ready() ? P.cur() : null, apl: P ? !P.paused() : false }); if (tickN % 5 === 0) clockPing(); }
  callTick();
}
function init() {
  wire(); renderControls(); callUI();
  const h = location.hash.match(/room=([^&]+)/);
  if (h) { LS.set('room', decodeURIComponent(h[1])); history.replaceState(null, '', location.pathname + location.search); }
  if (LS.get('room', '')) { $('#setup').classList.remove('on'); startLink(); }
  setInterval(tick, 1000); setInterval(controller, 250); setInterval(renderClock, 250);
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
  window.__deliver = handle; if (TEST && TEST.ready) TEST.ready();
}
init();
