import { fixTypo } from './typos.js';

const api = window.api;
const dock = Boolean(api.dock); // running inside OBS rather than in the window
const PLATFORMS = {
  twitch: { name: 'Twitch', tag: 'TW', icon: 'https://www.twitch.tv/favicon.ico', hint: 'channel name or link', max: 500 },
  kick: { name: 'Kick', tag: 'KI', icon: 'https://kick.com/favicon.ico', hint: 'channel name or link', max: 500 },
  youtube: { name: 'YouTube', tag: 'YT', icon: 'https://www.youtube.com/favicon.ico', hint: '@handle, channel or stream link' },
  tiktok: { name: 'TikTok', tag: 'TT', icon: 'https://www.tiktok.com/favicon.ico', hint: '@username or link' },
};
const KEEP = 600; // messages kept per channel
const LIVE = 200; // messages drawn while following; older ones are drawn on scrolling up
const keep = () => (S().light ? 250 : KEEP);
const live = () => (S().light ? 80 : LIVE);
const moving = () => S().moving && !S().light;

const $ = (s, el = document) => el.querySelector(s);
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('aria-')) { el.setAttribute(k, String(v)); continue; }
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat().filter((x) => x != null && x !== false));
  return el;
}
const uid = () => crypto.randomUUID().slice(0, 8);
const keyOf = (s) => `${s.platform}:${s.channel}`;

/* ---------- state ---------- */
const defaults = {
  fontSize: 14, timestamps: true, alternate: true, events: true, sound: false, onTop: false, tray: false, moving: true, light: false, autofix: false, spelling: true,
  highlights: [], highlightUsers: [], noHighlightUsers: [], ignoreWords: [], ignoreUsers: [],
};
let cfg;
let accounts;
let version = '';
let mac = false;
let hasEulerKey = false;
const history = new Map();  // source key -> messages
const status = new Map();   // source key -> last status
const unread = new Map();   // tab id -> 'unread' | 'alert'
const pins = new Map();     // source key -> pinned message
const closedPins = new Set(); // pins the user dismissed
let mentions = [];
let views = [];             // split views on screen

const blankTab = (name) => ({ id: uid(), name, splits: [{ id: uid(), title: '', sources: [], hidden: [], noSend: [], size: 1 }] });
const save = () => api.saveConfig(cfg);
const tab = () => cfg.tabs.find((t) => t.id === cfg.active);
const S = () => cfg.settings;

async function init() {
  const got = await api.init();
  accounts = got.accounts;
  cfg = got.config || { tabs: [blankTab('My stream')], settings: {} };
  cfg.settings = { ...defaults, ...cfg.settings };
  if (cfg.active !== 'mentions' && !tab()) cfg.active = cfg.tabs[0].id;
  api.onChat(onBatch);
  mac = got.mac;
  api.onUpdateReady(showUpdate);
  if (got.updateReady) showUpdate(got.updateReady);
  version = got.version;
  hasEulerKey = got.hasEulerKey;
  if (dock) { document.body.classList.add('dock'); api.onConfig(follow); }
  api.onAccounts((a) => { accounts = a; views.forEach((v) => { v.drawSend?.(); v.tray?.load(); }); });
  applySettings();
  render();
  if (got.recent?.length) onBatch(got.recent); // after a restart of the window
  await syncSources();
}

// In OBS: takes over changes made in the Steezorino window. What is hidden, where
// messages go, the open tab and the text size stay as they are in the dock.
const shape = (c) => JSON.stringify([c.settings.moving, c.settings.light, c.tabs.map((t) => [t.id, t.name, t.splits.map((s) => [s.id, s.title, s.sources])]), c.settings.events, c.settings.ignoreUsers, c.settings.ignoreWords]);
function follow(next) {
  const before = shape(cfg);
  const mine = new Map(cfg.tabs.flatMap((t) => t.splits).map((s) => [s.id, s]));
  for (const s of next.tabs.flatMap((t) => t.splits)) { const m = mine.get(s.id); if (m) { s.hidden = m.hidden; s.noSend = m.noSend; } }
  next.settings = { ...defaults, ...next.settings, fontSize: S().fontSize };
  next.active = cfg.active;
  cfg = next;
  if (cfg.active !== 'mentions' && !tab()) cfg.active = cfg.tabs[0].id;
  applySettings();
  if (shape(cfg) === before) return;
  render();
  syncSources();
}

function applySettings() {
  document.documentElement.style.setProperty('--chat', `${S().fontSize}px`);
  $('#splits').classList.toggle('no-time', !S().timestamps);
  $('#splits').classList.toggle('alt', S().alternate);
  document.body.classList.toggle('light-mode', S().light);
  $('#pin').setAttribute('aria-pressed', S().onTop);
  api.onTop(S().onTop);
  api.tray?.(S().tray);
  compileRules();
}

async function syncSources() {
  const all = new Map(cfg.tabs.flatMap((t) => t.splits.flatMap((s) => s.sources)).map((s) => [keyOf(s), s]));
  for (const k of [...history.keys(), ...status.keys()]) if (!all.has(k)) { history.delete(k); status.delete(k); }
  for (const k of [...pins.keys()]) if (!all.has(k)) pins.delete(k);
  for (const st of await api.setSources([...all.values()])) status.set(st.key, st);
  views.forEach((v) => v.drawStatus?.());
}

/* ---------- highlights and ignores ---------- */
let hlRule = null;
let ignoreRule = null;
function compileRules() {
  const words = (list) => (list.length
    ? new RegExp(`(?<![\\p{L}\\p{N}_])(?:${list.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\p{L}\\p{N}_])`, 'iu') : null);
  hlRule = words(S().highlights);
  ignoreRule = words(S().ignoreWords);
}
const userKey = (m) => `${m.platform}:${(m.user?.login || m.user?.name || '').toLowerCase()}`;
const plain = (m) => m.parts.map((p) => (p.t === 'text' ? p.v : p.name)).join('');
const isIgnored = (m) => S().ignoreUsers.includes(userKey(m)) || (ignoreRule && ignoreRule.test(plain(m)));
const isHighlight = (m) => m.kind === 'chat' && !S().noHighlightUsers.includes(userKey(m)) && (S().highlightUsers.includes(userKey(m)) || Boolean(hlRule?.test(plain(m))));

let audio;
let lastPing = 0;
function ping() {
  if (!S().sound || Date.now() - lastPing < 1500) return;
  lastPing = Date.now();
  audio ??= new AudioContext();
  const o = audio.createOscillator();
  const g = audio.createGain();
  o.frequency.value = 880;
  g.gain.setValueAtTime(0.12, audio.currentTime);
  g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + 0.35);
  o.connect(g).connect(audio.destination);
  o.start();
  o.stop(audio.currentTime + 0.36);
}

/* ---------- incoming updates ---------- */
let stale = false;
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !stale) return;
  stale = false;
  for (const v of views) v.catchUp?.();
});
window.addEventListener('online', () => api.wake?.());

function onBatch(batch) {
  const fresh = [];
  for (const { type, data } of batch) {
    if (type === 'status') {
      status.set(data.key, data);
      views.forEach((v) => v.has?.(data.key) && v.drawStatus());
    } else if (type === 'message') {
      if (isIgnored(data)) continue;
      data.hl = isHighlight(data);
      const list = history.get(data.key) || [];
      if (!history.has(data.key)) history.set(data.key, list);
      list.push(data);
      if (list.length > keep() * 1.2) list.splice(0, list.length - keep());
      if (data.hl) { mentions.push(data); mentions = mentions.slice(-KEEP); }
      if (data.hl && !data.history && !data.replay) ping();
      fresh.push(data);
    } else if (type === 'pin') {
      if (data.pin) pins.set(data.key, data); else pins.delete(data.key);
      views.forEach((v) => v.has?.(data.key) && v.drawPins());
    } else if (type === 'remove') remove(data, fresh);
  }
  if (!fresh.length) return;
  // Nothing is drawn while the window cannot be seen. It catches up when shown.
  if (document.hidden) stale = true; else for (const v of views) v.add(fresh);
  for (const c of cards) { const mine = fresh.filter(c.matches_); if (mine.length) c.add(mine); }
  markTabs(fresh);
}

function remove({ key, id, userId }, fresh) {
  const hit = (m) => m.key === key && m.kind === 'chat' && (id ? m.id === id : userId ? m.user?.id === userId : true);
  for (const m of [...(history.get(key) || []), ...mentions, ...fresh]) if (hit(m)) m.gone = true;
  for (const v of views) v.gone(hit);
  for (const c of cards) c.gone(hit);
}

function markTabs(list) {
  let changed = false;
  const put = (id, v) => { if (id !== cfg.active && unread.get(id) !== 'alert' && unread.get(id) !== v) { unread.set(id, v); changed = true; } };
  for (const t of cfg.tabs) {
    for (const s of t.splits) {
      const keys = new Set(s.sources.map(keyOf));
      for (const m of list) if (!m.history && !m.replay && keys.has(m.key) && !s.hidden.includes(m.key)) put(t.id, m.hl ? 'alert' : 'unread');
    }
  }
  if (list.some((m) => m.hl && !m.history && !m.replay)) put('mentions', 'alert');
  if (changed) drawTabs();
}

/* ---------- message drawing ---------- */
const colorCache = new Map();
// Keeps the person's own color but lifts dark ones so they stay readable.
function nameColor(user) {
  const src = user.color || user.name || '';
  if (colorCache.has(src)) return colorCache.get(src);
  let hue, sat = 70, light = 70;
  const hex = /^#([0-9a-f]{6})$/i.exec(user.color || '');
  if (hex) {
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16) / 255);
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    light = ((max + min) / 2) * 100;
    sat = d ? (d / (1 - Math.abs(max + min - 1))) * 100 : 0;
    hue = !d ? 0 : max === r ? 60 * (((g - b) / d + 6) % 6) : max === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
    light = Math.max(light, hue > 215 && hue < 290 ? 72 : 60);
  } else {
    let n = 0;
    for (const c of src) n = (n * 31 + c.codePointAt(0)) >>> 0;
    hue = n % 360;
  }
  const out = `hsl(${hue} ${sat}% ${light}%)`;
  if (colorCache.size > 5000) colorCache.clear();
  colorCache.set(src, out);
  return out;
}

// Emote sites keep a still picture beside each moving one.
const still = (url) => url.replace(/(\/\dx)\.webp$/, '$1_static.webp').replace(/(emoticons\/v2\/[^/]+)\/default\//, '$1/static/').replace(/(betterttv\.net\/emote\/[^/]+)\/(\dx)$/, '$1/static/$2.webp');
const LINK = /\b((?:https?:\/\/|www\.)[^\s<>"]+[^\s<>".,!?;:)\]'])/gi;
function drawParts(parts) {
  const out = [];
  for (const p of parts) {
    if (p.t === 'emote') {
      const full = p.url || '';
      const src = moving() ? full : still(full);
      const img = h('img', { class: `emo${p.over ? ' over' : ''}`, alt: p.name, loading: 'lazy', decoding: 'async', src });
      img.emote = { name: p.name, url: full };
      // Emotes that never move may have no still version.
      img.addEventListener('error', () => { if (img.src !== full && src !== full) img.src = full; else img.replaceWith(p.name); });
      out.push(img);
      continue;
    }
    let pos = 0;
    for (const m of p.v.matchAll(LINK)) {
      out.push(p.v.slice(pos, m.index));
      const url = /^www/i.test(m[1]) ? `https://${m[1]}` : m[1];
      out.push(h('a', { href: url, title: url, onclick: (e) => { e.preventDefault(); api.open(url); } }, m[1]));
      pos = m.index + m[1].length;
    }
    out.push(p.v.slice(pos));
  }
  return out;
}

// The larger pictures the emote sites keep. Kick has one size.
const large = (url) => url.replace(/(7tv\.app\/emote\/[^/]+)\/2x\./, '$1/4x.').replace(/(emoticons\/v2\/.*)\/2\.0$/, '$1/3.0').replace(/(betterttv\.net\/emote\/[^/]+)\/2x$/, '$1/3x').replace(/(frankerfacez\.com\/emote.*)\/2$/, '$1/4');

// Resting the pointer on an emote shows a larger picture, the name to type and
// where it comes from.
let tip = null;
function hideTip() { clearTimeout(tip?.wait); clearInterval(tip?.watch); tip?.el?.remove(); tip = null; }
function showTip(img) {
  hideTip();
  const e = img.emote;
  const mine = (tip = { img });
  mine.wait = setTimeout(() => {
    if (!img.isConnected) return hideTip();
    const shot = h('img', { alt: '', src: large(e.url) });
    shot.addEventListener('error', () => { if (shot.src !== e.url) shot.src = e.url; else shot.remove(); });
    const about = h('div', { class: 'dim' });
    // Some emotes are laid over the one before them.
    const beside = (way) => { let x = img[way]; while (x?.nodeType === 3 && !x.data.trim()) x = x[way]; return x?.emote ? x : null; };
    const next = beside('nextSibling');
    const other = img.classList.contains('over') ? beside('previousSibling') : next?.classList.contains('over') ? next : null;
    const el = (mine.el = h('div', { class: 'tip', role: 'tooltip' }, shot, h('b', {}, e.name), other ? h('div', { class: 'dim' }, `together with ${other.emote.name}`) : '', about));
    const place = () => {
      const at = img.getBoundingClientRect();
      const top = at.top - el.offsetHeight - 6;
      el.style.left = `${Math.max(4, Math.min(at.left + at.width / 2 - el.offsetWidth / 2, innerWidth - el.offsetWidth - 4))}px`;
      el.style.top = `${top >= 4 ? top : Math.min(at.bottom + 6, innerHeight - el.offsetHeight - 4)}px`;
    };
    const say = (i) => { about.replaceChildren(...[i.what, i.from && `from ${i.from}`, i.by && `by ${i.by}`].filter(Boolean).map((t) => h('div', {}, t))); place(); };
    document.body.append(el);
    place();
    // Chat moves on under a pointer that is resting.
    mine.watch = setInterval(() => { if (!img.isConnected || !img.matches(':hover')) hideTip(); }, 200);
    if (e.site) {
      const all = / global$/.test(e.from);
      return say({ what: all ? `${e.from} emote` : `${SITES[e.site]} channel emote`, from: all ? '' : e.from.replace(/ \(your channel\)$/, '') });
    }
    const msg = img.closest('.m')?.msg || img.closest('.pin')?.msg;
    if (msg?.key) api.emoteAbout(msg.key, { name: e.name, url: e.url }).then((i) => { if (i && tip === mine) say(i); }).catch(() => {});
  }, 120);
}
document.addEventListener('pointerover', (e) => {
  const img = e.target.closest?.('.emo, .pick');
  if (img === tip?.img) return;
  if (img?.emote) showTip(img); else hideTip();
});
document.addEventListener('pointerleave', hideTip);
document.addEventListener('pointerdown', hideTip, true);

// The pin button on the message under the pointer, for the streamer and mods.
const asked = new Map(); // chat key -> { at, may }
async function mayMod(m) {
  if (!accounts[m.platform]?.name || !['twitch', 'kick'].includes(m.platform)) return false;
  const k = `${m.key} ${accounts[m.platform].userId}`;
  const old = asked.get(k);
  if (old && Date.now() - old.at < 30_000) return old.may;
  const may = await api.canMod(m.key).catch(() => false);
  asked.set(k, { at: Date.now(), may });
  return may;
}
let over = null; // the message the pointer is on
const pinBtn = h('button', { class: 'pin-btn', title: 'Pin this message', 'aria-label': 'Pin this message', onclick: (e) => { e.stopPropagation(); pinMenu(e, over); } });
document.addEventListener('pointerover', async (e) => {
  if (e.target.closest?.('.menu')) return;
  const el = e.target.closest?.('.log > .m');
  if (el === over) return;
  over = el || null;
  pinBtn.remove();
  const m = el?.msg;
  if (!m || m.kind !== 'chat' || m.gone || !await mayMod(m) || over !== el || !el.isConnected) return;
  if (!pinBtn.firstChild) pinBtn.append(lineIcon('pin'));
  el.append(pinBtn);
});
function pinMenu(e, el) {
  const m = el?.msg;
  const view = views.find((v) => v.log?.el.contains(el));
  if (!m || !view) return;
  if (m.platform === 'kick') return showMenu(e, [['Open Kick chat to pin it there', () => api.open(`https://kick.com/popout/${m.channel}/chat`)]]);
  const pin = async (minutes) => {
    const r = await api.pin(m.key, m.id.slice(3), minutes);
    if (!r.ok) view.say(`Twitch: ${r.error}`);
  };
  showMenu(e, [['Pin for 5 minutes', () => pin(5)], ['Pin for 20 minutes', () => pin(20)], ['Pin for 30 minutes', () => pin(30)], ['Pin until the stream ends', () => pin(0)]]);
}

// Each platform's own site icon. Falls back to letters if it cannot load.
const noIcon = new Set();
function platformMark(m, title = `${PLATFORMS[m.platform].name}: ${label(m)}`) {
  const p = PLATFORMS[m.platform];
  const letters = () => h('span', { class: `tag ${m.platform}`, title }, p.tag);
  if (noIcon.has(m.platform)) return letters();
  const img = h('img', { class: 'plat', alt: p.name, title, src: p.icon });
  img.addEventListener('error', () => { noIcon.add(m.platform); img.replaceWith(letters()); });
  return img;
}

// Icons for badges that come without a picture. Drawn on a 16 by 16 grid.
const ICONS = {
  host: ['#e5383b', 'M3 5h7v6H3zM11 7l3-2v6l-3-2z'],
  mod: ['#1f9d3a', 'M8 2l5 2v4c0 3-2 5-5 6-3-1-5-3-5-6V4z'],
  vip: ['#d6249f', 'M5 4h6l2 3-5 6-5-6z'],
  sub: ['#7b3ff2', 'M8 2.5l1.7 3.5 3.8.5-2.8 2.7.7 3.8L8 11.2 4.600 13l.7-3.800L2.500 6.500l3.800-.5z'],
  verified: ['#2f80ed', 'M4 8.200l1.500-1.500L7 8.200l3.700-3.700L12.200 6 7 11.200z'],
  founder: ['#e0a100', 'M3 12V5l3 3 2-4 2 4 3-3v7z'],
  gifter: ['#12a5a5', 'M3 7h4.500v6H3zM8.500 7H13v6H8.500zM2.500 4.500h11V6h-11zM5 2l3 2 3-2v2H5z'],
  staff: ['#555be0', 'M10.500 2.500a3 3 0 0 0-3 4L3 11l2 2 4.500-4.500a3 3 0 0 0 4-3.800L11.500 6.500 9.700 4.700l1.900-1.900z'],
  bot: ['#5f6b7a', 'M7.300 2h1.400v2H12v8H4V4h3.300zM6 7v2h1.500V7zM8.500 7v2H10V7z'],
  og: ['#0fb39a', null],
};
const NS = 'http://www.w3.org/2000/svg';
function svg(tag, props) { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(props)) e.setAttribute(k, v); return e; }
function drawIcon({ type, title }) {
  const icon = ICONS[type];
  if (!icon) return document.createTextNode('');
  const el = svg('svg', { viewBox: '0 0 16 16', class: 'badge', role: 'img', 'aria-label': title });
  const t = svg('title', {});
  t.textContent = title;
  el.append(t, svg('rect', { width: 16, height: 16, rx: 3, fill: icon[0] }));
  if (icon[1]) el.append(svg('path', { d: icon[1], fill: '#fff', 'fill-rule': 'evenodd' }));
  else { const o = svg('text', { x: 8, y: 11.4, 'text-anchor': 'middle', 'font-size': 9, 'font-weight': 800, fill: '#fff' }); o.textContent = title; el.append(o); }
  return el;
}
const noBadge = new Set();
function drawBadge(b) {
  if (!b.url || noBadge.has(b.url)) return drawIcon(b);
  const img = h('img', { class: 'badge', alt: b.title, title: b.title, decoding: 'async', src: b.url });
  img.addEventListener('error', () => { noBadge.add(b.url); img.replaceWith(drawIcon(b)); });
  return img;
}

const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
let minute = [0, ''];
function timeOf(ts) {
  const n = Math.floor(ts / 60_000);
  if (minute[0] !== n) minute = [n, clock.format(ts)];
  return minute[1];
}
let odd = false;
function drawMessage(m) {
  if (m.kind === 'system') return h('div', { class: 'm sys' }, m.text);
  odd = !odd;
  const color = nameColor(m.user);
  const name = () => {
    const b = h('button', { class: 'name', onclick: (e) => showCard(m, e) }, m.user.name);
    b.style.color = color;
    if (m.user.login && m.user.login.toLowerCase() !== m.user.name.toLowerCase()) b.title = `@${m.user.login}`;
    return b;
  };
  const el = h('div', { class: `m${odd ? ' odd' : ''}${m.hl ? ' hl' : ''}${m.gone ? ' gone' : ''}${m.history ? ' old' : ''}${m.kind === 'event' ? ` ev ${m.eventType}` : ''}` });
  el.msg = m;
  if (m.reply) el.append(h('div', { class: 'reply' }, `Replying to @${m.reply.name}: ${m.reply.text}`));
  el.append(
    h('span', { class: 'time' }, timeOf(m.ts)),
    platformMark(m),
  );
  if (m.kind === 'event') {
    el.append(h('span', { class: 'evt' }, m.eventText));
    if (m.amount) el.append(h('span', { class: 'amt' }, m.amount));
    if (!m.parts.length) return el;
    el.append(h('br'));
  } else if (m.first) el.append(h('span', { class: 'tiny' }, 'First message'));
  el.append(...(m.user.badges || []).map(drawBadge));
  const body = h('span', { class: `body${m.action ? ' act' : ''}` }, drawParts(m.parts));
  if (m.action) body.style.color = color;
  el.append(name(), m.action ? ' ' : ': ', body);
  if (m.kind === 'chat' && m.amount) el.append(h('span', { class: 'amt' }, m.amount));
  return el;
}

// Scrolling chat log. Follows new messages unless the user has scrolled up.
// Only the newest messages are drawn; `older` supplies the rest on the way up.
class Log {
  constructor(host, older) {
    this.older = older;
    this.el = h('div', { class: 'log', tabIndex: -1 });
    this.more = h('button', { class: 'more', hidden: true, onclick: () => this.bottom() });
    host.append(this.el, this.more);
    this.follow = true;
    this.waiting = 0;
    this.el.addEventListener('scroll', () => {
      const at = this.el.scrollHeight - this.el.scrollTop - this.el.clientHeight < 40;
      if (at) this.settle(); else if (this.el.scrollTop < this.lastTop) this.follow = false;
      this.lastTop = this.el.scrollTop;
      if (!this.follow && this.el.scrollTop < 400) this.showOlder();
    });
    // Late-loading emotes and window resizes must not break following.
    new ResizeObserver(() => this.stickSoon()).observe(this.el);
    this.el.addEventListener('load', () => this.stickSoon(), true);
  }
  // A burst of loading emotes needs one adjustment per frame, not one each.
  stickSoon() {
    if (!this.follow || this.soon) return;
    this.soon = requestAnimationFrame(() => { this.soon = null; if (this.follow) this.stick(); });
  }
  showOlder() {
    const first = [...this.el.children].find((x) => x.msg)?.msg;
    if (!first || this.el.childElementCount > KEEP * 4) return;
    const shown = new Set([...this.el.children].map((x) => x.msg));
    const all = this.older();
    const add = all.slice(0, Math.max(0, all.indexOf(first))).filter((m) => !shown.has(m)).slice(-100);
    if (!add.length) return;
    const { scrollHeight, scrollTop } = this.el;
    this.el.prepend(...add.map(drawMessage));
    this.el.scrollTop = this.lastTop = scrollTop + this.el.scrollHeight - scrollHeight;
  }
  settle() { this.follow = true; this.waiting = 0; this.more.hidden = true; }
  stick() { this.el.scrollTop = this.el.scrollHeight; this.lastTop = this.el.scrollTop; }
  bottom() { this.settle(); this.trim(); this.stick(); }
  trim(limit = live()) {
    const extra = this.el.childElementCount - limit;
    if (extra <= 0) return;
    const cut = document.createRange();
    cut.setStart(this.el, 0);
    cut.setEndBefore(this.el.children[extra]);
    cut.deleteContents();
  }
  append(list) {
    if (!list.length) return;
    // More than fits would be drawn only to be removed again.
    this.el.append(...(this.follow ? list.slice(-live()) : list).map(drawMessage));
    if (this.follow) { this.trim(); this.stick(); return; }
    this.trim(KEEP * 4);
    this.waiting += list.length;
    this.more.textContent = `${this.waiting} new message${this.waiting === 1 ? '' : 's'}`;
    this.more.hidden = false;
  }
  reset(list) { this.el.replaceChildren(...list.slice(-live()).map(drawMessage)); this.settle(); this.stick(); }
  gone(hit) { for (const el of this.el.children) if (el.msg && hit(el.msg)) el.classList.add('gone'); }
}

/* ---------- tabs ---------- */
function drawTabs() {
  const kids = cfg.tabs.map((t) => {
    const el = h('div', {
      class: `tab ${t.id === cfg.active ? 'on' : unread.get(t.id) || ''}`, role: 'tab', tabIndex: 0, draggable: !dock, title: dock ? '' : 'Double-click to rename',
      onclick: () => selectTab(t.id), ondblclick: () => dock || renameTab(t, el),
      onkeydown: (e) => { if (e.target === el && (e.key === 'Enter' || e.key === ' ')) selectTab(t.id); if (!dock && e.target === el && e.key === 'F2') renameTab(t, el); },
      ondragstart: (e) => e.dataTransfer.setData('app/tab', t.id),
      ondragover: (e) => { if (e.dataTransfer.types.includes('app/tab')) e.preventDefault(); },
      ondrop: (e) => { const id = e.dataTransfer.getData('app/tab'); if (id) { reorder(cfg.tabs, id, t.id); save(); drawTabs(); } },
    }, h('span', {}, t.name),
    dock ? null : h('button', { class: 'x', title: 'Close tab', 'aria-label': `Close ${t.name}`, onclick: (e) => { e.stopPropagation(); closeTab(t); } }, '×'));
    return el;
  });
  kids.push(h('button', {
    class: `tab fixed ${cfg.active === 'mentions' ? 'on' : unread.get('mentions') || ''}`, role: 'tab', onclick: () => selectTab('mentions'),
  }, 'Highlights'));
  $('#tabs').replaceChildren(...kids);
}
function reorder(list, id, before) {
  const from = list.findIndex((x) => x.id === id);
  const to = list.findIndex((x) => x.id === before);
  if (from < 0 || to < 0) return;
  list.splice(to, 0, ...list.splice(from, 1));
}
function selectTab(id) { if (id === cfg.active) return; hideCard(); cfg.active = id; unread.delete(id); save(); render(); }
function addTab() { const t = blankTab(`Tab ${cfg.tabs.length + 1}`); cfg.tabs.push(t); cfg.active = t.id; save(); render(); }
function closeTab(t) {
  const has = t.splits.some((s) => s.sources.length);
  const go = () => {
    const i = cfg.tabs.indexOf(t);
    cfg.tabs.splice(i, 1);
    if (!cfg.tabs.length) cfg.tabs.push(blankTab('My stream'));
    if (cfg.active === t.id) cfg.active = cfg.tabs[Math.max(0, i - 1)].id;
    save(); render(); syncSources();
  };
  has ? confirmBox(`Close "${t.name}"?`, 'Its splits and channels will be removed from Steezorino.', 'Close tab', go) : go();
}
function renameTab(t, el) {
  const input = h('input', { value: t.name, maxLength: 30, onclick: (e) => e.stopPropagation(), ondblclick: (e) => e.stopPropagation() });
  let done = false;
  const end = (ok) => { if (done) return; done = true; if (ok && input.value.trim()) t.name = input.value.trim(); save(); drawTabs(); };
  input.addEventListener('blur', () => end(true));
  input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') end(true); if (e.key === 'Escape') end(false); });
  el.draggable = false;
  el.replaceChildren(input);
  input.select();
}

/* ---------- splits ---------- */
function render() {
  drawTabs();
  for (const v of views) v.closeTray?.(false);
  views = [];
  const host = $('#splits');
  host.replaceChildren();
  $('#add-split').hidden = cfg.active === 'mentions';
  if (cfg.active === 'mentions') return drawMentions(host);
  tab().splits.forEach((s, i) => {
    if (i) host.append(grip(tab().splits[i - 1], s));
    const v = new SplitView(s);
    views.push(v);
    host.append(v.el);
    v.ready();
  });
}

function drawMentions(host) {
  const el = h('section', { class: 'split' });
  host.append(el);
  el.append(h('div', { class: 'head' }, h('span', { class: 'title' }, 'Highlights'), h('span', { class: 'grow' }),
    dock ? null : h('button', { class: 'ghost', onclick: () => openSettings() }, 'Edit highlight words')));
  const log = new Log(el, () => mentions);
  const start = () => (mentions.length ? log.reset(mentions)
    : log.el.append(h('div', { class: 'm sys' }, 'Messages that contain your highlight words, or come from people you highlight, collect here.')));
  start();
  let empty = !mentions.length;
  views = [{
    add: (l) => { const x = l.filter((m) => m.hl); if (!x.length) return; if (empty) { log.el.replaceChildren(); empty = false; } log.append(x); },
    gone: (hit) => log.gone(hit),
    catchUp: () => { if (mentions.length) { empty = false; log.reset(mentions); } },
  }];
}

function grip(a, b) {
  const el = h('div', { class: 'grip' });
  el.addEventListener('pointerdown', (e) => {
    const [l, r] = [el.previousElementSibling, el.nextElementSibling];
    const total = l.offsetWidth + r.offsetWidth;
    const sum = (a.size || 1) + (b.size || 1);
    const [x, w] = [e.clientX, l.offsetWidth];
    el.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const nw = Math.min(Math.max(w + ev.clientX - x, 180), total - 180);
      a.size = (nw / total) * sum;
      b.size = sum - a.size;
      l.style.flexGrow = a.size;
      r.style.flexGrow = b.size;
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', () => { el.removeEventListener('pointermove', move); save(); }, { once: true });
  });
  return el;
}

function addSplit() {
  if (cfg.active === 'mentions') return;
  tab().splits.push(blankTab('').splits[0]);
  save(); render();
  $('#splits').lastElementChild.querySelector('input')?.focus();
}

const label = (s) => (s.channel.startsWith('video:') ? 'stream link' : s.channel);

class SplitView {
  constructor(split) {
    this.s = split;
    this.el = h('section', { class: 'split' });
    this.el.style.flexGrow = split.size || 1;
    this.el.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('app/split')) { e.preventDefault(); this.el.classList.add('drop'); } });
    this.el.addEventListener('dragleave', () => this.el.classList.remove('drop'));
    this.el.addEventListener('drop', (e) => {
      const id = e.dataTransfer.getData('app/split');
      this.el.classList.remove('drop');
      if (id && id !== split.id) { reorder(tab().splits, id, split.id); save(); render(); }
    });
    this.names = new Map();
    this.sent = [];
    this.leave = new Set(); // words the user put back after a fix
    this.picked = {}; // Kick emotes put in from the tray: name -> number
    if (!split.sources.length) return this.drawSetup();
    this.drawChat();
  }

  ready() { if (this.log) this.refill(); }
  has(key) { return this.s.sources.some((x) => keyOf(x) === key); }
  visible(m) {
    return this.has(m.key) && !this.s.hidden.includes(m.key) && (S().events || m.kind !== 'event')
      && (!this.query || `${m.user.name} ${m.eventText || ''} ${plain(m)}`.toLowerCase().includes(this.query));
  }

  close() {
    const t = tab();
    t.splits = t.splits.filter((x) => x !== this.s);
    if (!t.splits.length) t.splits = blankTab('').splits;
    save(); render(); syncSources();
  }

  drawSetup() {
    if (dock) { this.el.append(h('div', { class: 'setup dim' }, 'Add chats to this tab in the Steezorino window, and they show up here.')); return; }
    const many = tab().splits.length > 1;
    this.el.append(h('div', { class: 'setup' },
      h('h2', {}, 'Which chats go here?'),
      h('div', { class: 'dim' }, 'Fill in any you use. They merge into one feed. For two channels on one platform, put a comma between them.'),
      channelForm(this.s, 'Open chat', many ? () => this.close() : null, 'Remove split')));
  }

  drawChat() {
    const s = this.s;
    this.chips = h('div', { class: 'chips' });
    const head = h('div', {
      class: 'head', draggable: !dock, ondragstart: (e) => e.dataTransfer.setData('app/split', s.id),
    }, s.title ? h('span', { class: 'title' }, s.title) : null, this.chips, h('span', { class: 'grow' }),
    h('button', { class: 'ghost', title: 'Search (Ctrl+F)', onclick: () => this.find() }, 'Search'),
    dock ? null : h('button', { class: 'ghost', onclick: () => editSplit(s) }, 'Edit'),
    dock ? null : h('button', { class: 'x', title: 'Close split', 'aria-label': 'Close split', onclick: () => confirmBox('Close this split?', 'Its channels will be removed from this tab.', 'Close split', () => this.close()) }, '×'));
    this.notes = h('div', { class: 'notes' });
    this.finder = h('div', { class: 'find', hidden: true });
    this.pinBox = h('div', { class: 'pins' });
    this.el.append(head, this.notes, this.finder, this.pinBox);
    this.log = new Log(this.el, () => this.all());
    this.send = h('div', { class: 'send' });
    this.el.append(this.send);
    this.drawStatus();
    this.drawSend();
    this.drawPins();
  }

  drawStatus() {
    if (!this.chips) return;
    const words = { connected: 'Connected', connecting: 'Connecting', retrying: 'Reconnecting', offline: 'Not live', error: 'Problem' };
    this.chips.replaceChildren(...this.s.sources.map((src) => {
      const key = keyOf(src);
      const st = status.get(key) || { state: 'connecting' };
      const off = this.s.hidden.includes(key);
      return h('button', {
        class: `chip ${src.platform}${off ? ' off' : ''}`, 'aria-pressed': !off,
        title: `${PLATFORMS[src.platform].name}: ${label(src)}\n${words[st.state]}\nClick to ${off ? 'show' : 'hide'} it. Right-click for more.`,
        oncontextmenu: (e) => this.chipMenu(e, src),
        onclick: () => { this.s.hidden = off ? this.s.hidden.filter((k) => k !== key) : [...this.s.hidden, key]; save(); this.drawStatus(); this.drawPins(); this.refill(); },
      }, h('span', { class: `dot ${st.state}` }), platformMark(src, ''), h('span', { class: 'who' }, label(src)));
    }));
    this.notes.replaceChildren(...this.s.sources.flatMap((src) => {
      const st = status.get(keyOf(src));
      if (!st?.detail) return [];
      const btn = st.action === 'kick-check'
        ? h('button', { onclick: () => api.kickCheck(st.key) }, 'Open Kick check')
        : h('button', { onclick: () => api.reconnect(st.key) }, 'Try now');
      return [h('div', { class: 'note' }, h('b', { class: src.platform }, PLATFORMS[src.platform].name), h('span', {}, st.detail), btn)];
    }));
  }

  // Pinned messages slide down when they appear and back up when they end.
  drawPins() {
    if (!this.pinBox) return;
    const want = new Map(this.s.sources.map(keyOf).filter((k) => !this.s.hidden.includes(k)).map((k) => pins.get(k))
      .filter((p) => p && !closedPins.has(`${p.key}:${p.pin.id}`) && (!p.pin.until || p.pin.until > Date.now())).map((p) => [`${p.key}:${p.pin.id}`, p]));
    for (const el of [...this.pinBox.children]) if (!want.has(el.pinId)) this.dropPin(el); else want.delete(el.pinId);
    for (const [id, p] of want) {
      const { pin } = p;
      const m = { ...p, user: pin.user, parts: pin.parts, kind: 'chat', ts: Date.now() };
      const name = h('button', { class: 'name', onclick: (e) => showCard(m, e) }, pin.user.name);
      name.style.color = nameColor(pin.user);
      const el = h('div', { class: 'pin', role: 'note' }, h('div', { class: 'pin-in' }, h('div', { class: 'pin-body' },
        h('div', { class: 'pin-top' }, platformMark(m), h('span', {}, pin.by ? `Pinned by ${pin.by}` : 'Pinned message'), h('span', { class: 'grow' }),
          h('button', { class: 'x', title: 'Hide this pin', 'aria-label': 'Hide this pin', onclick: () => { closedPins.add(id); this.drawPins(); } }, '×')),
        h('div', { class: 'pin-text' }, (pin.user.badges || []).map(drawBadge), name, ': ', drawParts(pin.parts)))));
      el.pinId = id;
      el.msg = m;
      this.pinBox.append(el);
      this.addUnpin(el, p);
      el.getBoundingClientRect(); // lets the closed state paint first, so it slides
      el.classList.add('open');
      if (pin.until) setTimeout(() => el.isConnected && this.drawPins(), Math.min(pin.until - Date.now() + 50, 2 ** 31 - 1));
    }
  }
  // Mods and the streamer can take a Twitch pin down from here.
  async addUnpin(el, p) {
    if (p.platform !== 'twitch' || !await mayMod(p)) return;
    const say = h('span', { class: 'err', role: 'status' });
    const b = h('button', { class: 'link', onclick: async () => {
      b.disabled = true;
      const r = await api.pin(p.key, p.pin.id, null);
      if (!r.ok) { say.textContent = r.error; b.disabled = false; }
    } }, 'Unpin');
    $('.pin-top .grow', el)?.before(b, say);
  }
  dropPin(el) {
    if (el.leaving) return;
    el.leaving = true;
    el.classList.remove('open');
    setTimeout(() => el.remove(), 650);
  }

  chipMenu(e, src) {
    e.preventDefault();
    e.stopPropagation();
    const key = keyOf(src);
    const p = PLATFORMS[src.platform].name;
    const off = this.s.hidden.includes(key);
    showMenu(e, [
      dock ? null : [`Close ${p} chat (${label(src)})`, () => this.removeSource(src)],
      [off ? 'Show in this feed' : 'Hide from this feed', () => { this.s.hidden = off ? this.s.hidden.filter((k) => k !== key) : [...this.s.hidden, key]; save(); this.drawStatus(); this.drawPins(); this.refill(); }],
      ['Reconnect', () => api.reconnect(key)],
      [`Open on ${p}`, () => openChannel(src)],
    ].filter(Boolean));
  }

  removeSource(src) {
    const key = keyOf(src);
    this.s.sources = this.s.sources.filter((x) => keyOf(x) !== key);
    this.s.hidden = this.s.hidden.filter((k) => k !== key);
    this.s.noSend = (this.s.noSend || []).filter((k) => k !== key);
    save(); render(); syncSources();
  }

  all() { return this.s.sources.flatMap((x) => history.get(keyOf(x)) || []).filter((m) => this.visible(m) && !isIgnored(m)).sort((a, b) => a.ts - b.ts); }
  // Someone reading further up keeps their place.
  catchUp() { if (!this.log) return; if (this.log.follow) this.refill(); else { const shown = new Set([...this.log.el.children].map((x) => x.msg)); const from = this.all(); const last = [...this.log.el.children].findLast((x) => x.msg)?.msg; this.add(from.slice(from.indexOf(last) + 1).filter((m) => !shown.has(m))); } }
  refill() {
    const all = this.all();
    this.log.reset(all);
    for (const m of all) this.names.set(m.user.name, m.ts);
  }

  add(list) {
    if (!this.log) return;
    const mine = list.filter((m) => this.visible(m));
    for (const m of mine) this.names.set(m.user.name, m.ts);
    if (this.names.size > 2000) this.names = new Map([...this.names].slice(-1000));
    this.log.append(mine);
  }
  gone(hit) { this.log?.gone(hit); }
  say(text, ...more) { const el = drawMessage({ kind: 'system', text }); el.append(...more); this.log.el.append(el); if (this.log.follow) this.log.stick(); }

  find() {
    if (!this.finder) return;
    const close = () => { this.finder.hidden = true; this.query = ''; this.refill(); };
    if (!this.finder.hidden) return close();
    const input = h('input', {
      type: 'search', class: 'grow', placeholder: 'Search names and messages',
      oninput: () => { this.query = input.value.trim().toLowerCase(); this.refill(); },
      onkeydown: (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } },
    });
    this.finder.replaceChildren(input, h('button', { class: 'ghost', onclick: close }, 'Done'));
    this.finder.hidden = false;
    input.focus();
  }

  /* Sending */
  drawSend() {
    if (!this.send) return;
    // This also runs when a sign-in renews itself, so text being typed is kept.
    const old = this.input && { value: this.input.value, at: this.input.selectionStart, focus: document.activeElement === this.input };
    this.input = null;
    const can = this.s.sources.filter((x) => accounts[x.platform]?.name);
    const pages = this.s.sources.filter((x) => x.platform === 'youtube' || x.platform === 'tiktok');
    const kids = [];
    if (can.length) {
      this.s.noSend ??= [];
      for (const src of can) {
        const key = keyOf(src);
        const on = !this.s.noSend.includes(key);
        const where = `${PLATFORMS[src.platform].name} (${src.channel})`;
        const title = `${on ? 'Sending' : 'Not sending'} to ${where} as ${accounts[src.platform].name}\nClick to turn ${on ? 'off' : 'on'}`;
        kids.push(h('button', {
          class: `to ${src.platform}`, 'aria-pressed': on, 'aria-label': `Send to ${where}`, title,
          onclick: () => { this.s.noSend = on ? [...this.s.noSend, key] : this.s.noSend.filter((k) => k !== key); save(); this.drawSend(); this.input.focus(); },
        }, platformMark(src, title)));
      }
      this.input = h('input', { type: 'text', maxLength: 500, placeholder: 'Send a message', 'aria-label': 'Message', spellcheck: S().spelling, onkeydown: (e) => this.key(e), oninput: (e) => { this.autofix(e); this.showCommands(); }, onblur: () => this.hideCommands() });
      kids.push(this.input, h('button', { class: 'emo-btn', title: 'Emotes', 'aria-label': 'Emotes', 'aria-expanded': Boolean(this.tray), onclick: () => (this.tray ? this.closeTray() : this.openTray()) }, lineIcon('smile')));
    } else if (this.s.sources.some((x) => accounts[x.platform])) {
      kids.push(dock ? h('span', { class: 'hint' }, 'To send messages, sign in from the Steezorino window.') : h('span', { class: 'hint' }, 'Read-only. ', h('button', { class: 'link', onclick: openSettings }, 'Sign in to Twitch or Kick'), ' to send messages.'));
    } else kids.push(h('span', { class: 'hint' }, 'Reply on the platform:'));
    for (const src of pages) {
      kids.push(h('button', { class: 'ghost', title: `Opens the ${PLATFORMS[src.platform].name} chat in your browser`, onclick: () => openPage(src) }, `Reply on ${PLATFORMS[src.platform].name}`));
    }
    this.send.replaceChildren(...kids);
    if (old && this.input) { this.input.value = old.value; if (old.focus) this.input.focus(); this.input.setSelectionRange(old.at, old.at); }
  }

  sendTo() { return this.s.sources.filter((x) => accounts[x.platform]?.name && !this.s.noSend.includes(keyOf(x))); }

  // The list that opens when a message starts with a slash.
  showCommands() {
    this.hideCommands();
    const m = /^\/([a-z]*)(\s?)/i.exec(this.input?.value || '');
    if (!m) return;
    const on = new Set(this.sendTo().map((x) => x.platform));
    const q = m[1].toLowerCase();
    const all = COMMANDS.filter((c) => c.on.some((p) => on.has(p)));
    const list = m[2] ? all.filter((c) => c.name === q) : all.filter((c) => c.name.startsWith(q));
    if (!list.length) return;
    this.cmds = { list, i: 0, choose: !m[2] };
    this.cmds.el = h('div', { class: 'cmds', role: 'listbox', 'aria-label': 'Commands' },
      this.cmds.choose ? h('div', { class: 'tray-note' }, 'These work where you are a mod or the streamer.') : null,
      list.map((c, i) => h('div', { class: 'cmd', role: 'option', 'aria-selected': this.cmds.choose && i === 0,
        // Keeps the text cursor in the message box.
        onpointerdown: (e) => { e.preventDefault(); if (this.cmds?.choose) this.pickCommand(c); } },
      h('div', {}, h('b', {}, `/${c.name}`), c.args ? h('span', { class: 'dim' }, ` ${c.args}`) : '', c.on.length < on.size ? h('span', { class: 'only' }, `${PLATFORMS[c.on[0]].name} only`) : ''),
      h('div', { class: 'dim' }, c.what))));
    this.send.before(this.cmds.el);
    this.cmds.el.style.bottom = `${this.send.offsetHeight + 6}px`;
  }
  hideCommands() { this.cmds?.el.remove(); this.cmds = null; }
  pickCommand(c) { this.input.value = `/${c.name}${c.args ? ' ' : ''}`; this.showCommands(); }
  // True if the key was used by the list.
  commandKey(e) {
    const c = this.cmds;
    if (!c) return false;
    if (e.key === 'Escape') { this.hideCommands(); e.stopPropagation(); return true; }
    if (!c.choose) return false;
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step) {
      c.i = (c.i + step + c.list.length) % c.list.length;
      [...c.el.querySelectorAll('.cmd')].forEach((x, i) => { x.setAttribute('aria-selected', i === c.i); if (i === c.i) x.scrollIntoView({ block: 'nearest' }); });
      return true;
    }
    // A finished command is run by Enter, a part of one is filled in.
    if (e.key === 'Tab' || (e.key === 'Enter' && !(c.i === 0 && c.list[0].name === this.input.value.slice(1).trim().toLowerCase()))) { this.pickCommand(c.list[c.i]); return true; }
    return false;
  }

  // Runs a slash command on one platform and says what came of it.
  async command(src, text) {
    const r = await api.command(keyOf(src), text).catch(() => ({ ok: false, error: 'It did not go through. Try again.' }));
    const name = PLATFORMS[src.platform].name;
    const link = r.settings && !dock ? h('button', { class: 'link', onclick: openSettings }, 'Open Settings')
      : r.page ? h('button', { class: 'link', onclick: () => api.open(`https://kick.com/popout/${src.channel}/chat`) }, 'Open Kick chat') : null;
    if (r.ok ? r.done : r.error) this.say(`${name}: ${r.ok ? r.done : r.error}`, ...(link ? [' ', link] : []));
    return r;
  }

  closeTray(back = true) {
    if (!this.tray) return;
    this.tray.close();
    this.tray = null;
    $('.emo-btn', this.send)?.setAttribute('aria-expanded', false);
    if (back) this.input?.focus();
  }
  openTray() {
    for (const v of views) v.closeTray?.(false);
    this.tray = new Tray(this);
    $('.emo-btn', this.send)?.setAttribute('aria-expanded', true);
  }
  // Puts an emote where the text cursor is, with the spaces it needs.
  insert(e) {
    const el = this.input;
    if (!el) return;
    if (e.site === 'kick') this.picked[e.n] = e.id; else delete this.picked[e.n];
    const at = el.selectionStart ?? el.value.length;
    const [left, right] = [el.value.slice(0, at), el.value.slice(el.selectionEnd ?? at)];
    const add = `${left && !/\s$/.test(left) ? ' ' : ''}${e.n}${/^\s/.test(right) ? '' : ' '}`;
    if (left.length + add.length + right.length > el.maxLength) return;
    el.value = left + add + right;
    el.setSelectionRange(at + add.length, at + add.length);
    cfg.recentEmotes = [{ site: e.site, n: e.n }, ...(cfg.recentEmotes || []).filter((x) => x.n !== e.n || x.site !== e.site)].slice(0, 40);
    save();
  }

  // Fixes a clear typo once the word is finished. Backspace right after puts
  // the word back, and it is then left alone.
  autofix(e) {
    this.fixed = null;
    if (!S().autofix || e.isComposing || e.inputType !== 'insertText' || !/^[\s.,!?;:]$/.test(e.data || '')) return;
    const el = this.input;
    const at = el.selectionStart;
    const m = /(?:^|\s)([A-Za-z]+)$/.exec(el.value.slice(0, at - 1));
    const good = m && !this.leave.has(m[1]) && !this.names.has(m[1]) && fixTypo(m[1]);
    if (!good || el.value.length + good.length - m[1].length > el.maxLength) return;
    const from = at - 1 - m[1].length;
    el.setRangeText(good, from, at - 1, 'preserve');
    const end = from + good.length + 1;
    el.setSelectionRange(end, end);
    this.fixed = { word: m[1], from, end, text: el.value };
  }
  undoFix() {
    const f = this.fixed;
    this.fixed = null;
    const el = this.input;
    if (!f || el.value !== f.text || el.selectionStart !== f.end || el.selectionEnd !== f.end) return false;
    this.leave.add(f.word);
    el.setRangeText(f.word, f.from, f.end - 1, 'preserve');
    const end = f.from + f.word.length + 1;
    el.setSelectionRange(end, end);
    return true;
  }

  async key(e) {
    if (e.key === 'Backspace' && !e.ctrlKey && this.undoFix()) { e.preventDefault(); return; }
    if (this.commandKey(e)) { e.preventDefault(); return; }
    const el = this.input;
    if (e.key !== 'Tab') this.comp = null;
    if (e.key === 'Enter') {
      const text = el.value.trim();
      if (!text) return;
      const to = this.sendTo();
      if (!to.length) return this.say('Turn on at least one platform beside the message box.');
      el.value = '';
      this.hideCommands();
      this.sent.push(text);
      this.at = this.sent.length;
      if (/^\/(?!me(\s|$))[a-z0-9]+(\s|$)/i.test(text)) {
        const got = await Promise.all(to.map((x) => this.command(x, text)));
        if (got.every((r) => !r.ok) && !this.input.value) this.input.value = text;
        return;
      }
      const res = await Promise.all(to.map((x) => api.send(keyOf(x), text, x.platform === 'kick' ? this.picked : undefined)));
      res.forEach((r, i) => { if (!r.ok) this.say(`${PLATFORMS[to[i].platform].name} did not send "${text}": ${r.error}`); });
      if (res.every((r) => !r.ok) && !el.value) el.value = text;
    } else if (e.key === 'ArrowUp' && this.sent.length) {
      e.preventDefault();
      this.at = Math.max(0, (this.at ?? this.sent.length) - 1);
      el.value = this.sent[this.at];
    } else if (e.key === 'ArrowDown' && this.at != null) {
      e.preventDefault();
      this.at = Math.min(this.sent.length, this.at + 1);
      el.value = this.sent[this.at] || '';
    } else if (e.key === 'Tab') this.complete(e);
  }

  // Tab cycles through matching names (after @) and emotes.
  async complete(e) {
    const el = this.input;
    const step = e.shiftKey ? -1 : 1;
    if (!this.comp) {
      const before = el.value.slice(0, el.selectionStart);
      const word = /\S+$/.exec(before)?.[0];
      if (!word) return;
      e.preventDefault();
      const after = el.value.slice(el.selectionStart);
      const at = word.startsWith('@');
      const q = word.replace(/^@/, '').toLowerCase();
      const comp = (this.comp = { head: before.slice(0, -word.length), after, list: [], i: -1 });
      const people = [...this.names].sort((a, b) => b[1] - a[1]).map(([n]) => n).filter((n) => n.toLowerCase().startsWith(q)).map((n) => `@${n}`);
      let emotes = [];
      if (!at) {
        const lists = await Promise.all(this.s.sources.filter((x) => accounts[x.platform]?.name).map((x) => api.emoteNames(keyOf(x))));
        emotes = [...new Set(lists.flat())].filter((n) => n.toLowerCase().startsWith(q));
      }
      if (this.comp !== comp) return;
      comp.list = [...emotes, ...people].slice(0, 100);
    } else e.preventDefault();
    const c = this.comp;
    if (!c.list.length) { this.comp = null; return; }
    c.i = c.i < 0 ? (step > 0 ? 0 : c.list.length - 1) : (c.i + step + c.list.length) % c.list.length;
    const left = `${c.head}${c.list[c.i]} `;
    el.value = left + c.after;
    el.setSelectionRange(left.length, left.length);
  }
}

/* ---------- commands ---------- */
const BOTH = ['twitch', 'kick'];
const T = ['twitch'];
const COMMANDS = [
  ['clear', '', 'Clears the chat. On Kick it deletes the latest messages', BOTH],
  ['timeout', 'name 10m reason', 'Times someone out. 10 minutes if you leave out the length', BOTH],
  ['ban', 'name reason', 'Bans someone', BOTH],
  ['unban', 'name', 'Ends a ban or timeout', BOTH],
  ['slow', '30', 'Seconds between messages. /slow off ends it', T],
  ['followers', '10m', 'Only followers can chat. /followers off ends it', T],
  ['subscribers', '', 'Only subs can chat. /subscribers off ends it', T],
  ['emoteonly', '', 'Only emotes. /emoteonly off ends it', T],
  ['uniquechat', '', 'No repeated messages. /uniquechat off ends it', T],
  ['announce', 'message', 'Sends a highlighted message', T],
  ['pin', 'message', 'Sends a message and pins it for 20 minutes', T],
  ['unpin', '', 'Takes down the pinned message', T],
  ['warn', 'name reason', 'Warns someone. They must accept it before chatting', T],
  ['shoutout', 'name', 'Shows another streamer to your chat', T],
  ['raid', 'name', 'Streamer only. Sends your viewers to another channel', T],
  ['unraid', '', 'Streamer only. Stops the raid', T],
  ['commercial', '30', 'Streamer only. Plays an ad, in seconds', T],
  ['mod', 'name', 'Streamer only. Makes someone a mod', T],
  ['unmod', 'name', 'Streamer only. Removes a mod', T],
  ['vip', 'name', 'Streamer only. Makes someone a VIP', T],
  ['unvip', 'name', 'Streamer only. Removes a VIP', T],
].map(([name, args, what, on]) => ({ name, args, what, on }));

/* ---------- emote tray ---------- */
const SITES = { recent: 'Recent', '7tv': '7TV', twitch: 'Twitch', kick: 'Kick', bttv: 'BTTV', ffz: 'FFZ' };
class Tray {
  constructor(view) {
    this.v = view;
    this.groups = null;
    this.tabs = h('div', { class: 'tray-tabs', role: 'tablist' });
    this.search = h('input', { type: 'search', placeholder: 'Search emotes', 'aria-label': 'Search emotes', spellcheck: false,
      oninput: () => this.draw(), onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); $('.pick:not(:disabled)', this.list)?.click(); } } });
    this.list = h('div', { class: 'tray-list', onscroll: () => this.more() });
    this.el = h('div', { class: 'tray', role: 'dialog', 'aria-label': 'Emotes' }, this.tabs, this.search, this.list);
    this.el.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); view.closeTray(); } });
    this.away = (e) => { if (!this.el.contains(e.target) && !e.target.closest?.('.send')) view.closeTray(false); };
    document.addEventListener('pointerdown', this.away, true);
    view.send.before(this.el);
    this.el.style.bottom = `${view.send.offsetHeight + 6}px`;
    this.draw();
    this.search.focus();
    this.load();
  }
  close() { document.removeEventListener('pointerdown', this.away, true); this.el.remove(); }

  async load() {
    const from = this.v.s.sources.filter((x) => x.platform === 'twitch' || x.platform === 'kick');
    const got = await Promise.all(from.map((x) => api.emoteList(keyOf(x)).catch(() => [])));
    if (!this.el.isConnected) return;
    // The global sets come with every chat but belong in the tray once.
    const seen = new Set();
    this.groups = got.flat().filter((g) => { const k = `${g.site}|${g.title}|${g.items[0]?.u}`; if (seen.has(k)) return false; seen.add(k); return true; })
      .sort((a, b) => / global$/.test(a.title) - / global$/.test(b.title));
    for (const g of this.groups) for (const e of g.items) e.site = g.site;
    this.draw();
  }

  recent() {
    const all = new Map((this.groups || []).flatMap((g) => g.items).filter((e) => !e.lock).map((e) => [`${e.site}|${e.n}`, e]));
    return (cfg.recentEmotes || []).map((x) => all.get(`${x.site}|${x.n}`)).filter(Boolean);
  }

  draw() {
    const has = (site) => this.groups?.some((g) => g.site === site);
    const recent = this.recent();
    const show = Object.keys(SITES).filter((s) => (s === 'recent' ? recent.length : ['7tv', 'twitch', 'kick'].includes(s) || has(s)));
    const q = this.search.value.trim().toLowerCase();
    let on = this.on || cfg.emoteTab || '7tv';
    if (!show.includes(on)) on = '7tv';
    this.tabs.replaceChildren(...show.map((s) => h('button', { role: 'tab', class: `tray-tab ${s}`, 'aria-selected': !q && s === on,
      onclick: () => { this.on = cfg.emoteTab = s; this.search.value = ''; save(); this.draw(); } }, SITES[s])));
    this.list.scrollTop = 0;
    if (!this.groups) { this.queue = []; this.list.replaceChildren(h('div', { class: 'tray-note' }, 'Loading emotes...')); return; }

    let groups;
    if (q) {
      groups = this.groups.map((g) => ({ ...g, title: `${SITES[g.site]}: ${g.title}`, note: null, items: g.items.filter((e) => e.n.toLowerCase().includes(q)) })).filter((g) => g.items.length);
      for (const g of groups) g.items.sort((a, b) => b.n.toLowerCase().startsWith(q) - a.n.toLowerCase().startsWith(q));
    } else groups = on === 'recent' ? [{ title: 'Recently used', items: recent }] : this.groups.filter((g) => g.site === on);
    this.list.replaceChildren(...this.notes(q, on, groups), !q && on === 'kick' && !dock && accounts.kick.name && has('kick') ? this.addSub() : '');
    this.queue = groups.flatMap((g) => (g.items.length || g.hint ? [{ title: g.title, hint: q ? null : g.hint, added: g.added }, ...g.items] : []));
    this.grid = null;
    this.more();
  }

  // Kick does not tell apps which channels someone is subbed to, so the user
  // names them once.
  addSub() {
    const name = h('input', { type: 'text', placeholder: 'Channel you are subbed to', 'aria-label': 'Kick channel you are subscribed to', spellcheck: false });
    const btn = h('button', { class: 'alt-btn' }, 'Add');
    const say = h('div', { class: 'err', role: 'status' });
    return h('form', { class: 'tray-add', onsubmit: async (e) => {
      e.preventDefault();
      if (!name.value.trim() || btn.disabled) return;
      btn.disabled = true;
      say.textContent = '';
      const r = await api.kickSub(name.value).catch(() => ({ ok: false, error: 'Could not check right now. Try again.' }));
      btn.disabled = false;
      if (!r.ok) { say.textContent = r.error; return; }
      cfg.kickSubs = [...new Set([...(cfg.kickSubs || []), r.channel])];
      await save();
      this.load();
    } }, h('div', { class: 'line' }, name, btn), say);
  }

  notes(q, on, groups) {
    const say = (...x) => h('div', { class: 'tray-note' }, ...x);
    const settings = (text) => (dock ? `${text} in the Steezorino window` : h('button', { class: 'link', onclick: () => { this.v.closeTray(false); openSettings(); } }, text));
    if (q) return groups.length ? [] : [say(`No emotes match "${this.search.value.trim()}".`)];
    const note = (n) => groups.find((g) => g.note === n);
    if (note('signin')) return [say(settings('Sign in to Twitch'), ' to use Twitch emotes.')];
    if (note('failed')) return [say(`${SITES[on]} did not send its emote list. Close this and open it again to retry.`)];
    if (note('scope')) return [say(settings('Allow Twitch emotes'), ' to add the ones you get from subs and follows.')];
    if (groups.length) {
      const to = this.v.s.sources.filter((x) => accounts[x.platform]?.name && !this.v.s.noSend.includes(keyOf(x))).map((x) => x.platform);
      const other = on === 'kick' ? 'twitch' : on === 'twitch' ? 'kick' : null;
      return other && to.includes(other) ? [say(`${SITES[on]} emotes show up as words on ${SITES[other]}.`)] : [];
    }
    if (on === '7tv') return [say('No 7TV emotes are available here right now.')];
    return [say(`Add a ${SITES[on]} chat to this split to use ${SITES[on]} emotes.`)];
  }

  // Large channels have a thousand emotes or more, so they are drawn as they
  // are scrolled to.
  more() {
    while (this.queue?.length && this.list.scrollTop + this.list.clientHeight * 2 > this.list.scrollHeight - 200) {
      for (const x of this.queue.splice(0, 60)) {
        if (x.title) { this.title = x.title; this.grid = h('div', { class: 'tray-grid' }); this.list.append(h('h4', {}, x.title, x.added && !dock ? h('button', { class: 'link', onclick: () => { cfg.kickSubs = cfg.kickSubs.filter((c) => c !== x.added); save(); this.load(); } }, 'Remove') : null), x.hint ? h('div', { class: 'tray-note' }, x.hint) : '', this.grid); continue; }
        const full = x.u;
        const img = h('img', { alt: x.n, loading: 'lazy', decoding: 'async', draggable: false, src: moving() ? full : still(full) });
        img.addEventListener('error', () => { if (img.src !== full) img.src = full; else img.replaceWith(h('span', { class: 'pick-name' }, x.n)); }, { once: false });
        const btn = h('button', { class: `pick${x.lock ? ' lock' : ''}`, disabled: x.lock, ...(x.lock ? { title: `${x.n}\nSubscribers only` } : {}), 'aria-label': x.n,
          onclick: () => this.v.insert(x) }, img);
        this.grid.append(btn);
        btn.emote = { name: x.n, url: full, from: this.title, site: x.site };
      }
    }
  }
}

function openChannel(src) {
  if (src.platform === 'twitch') return api.open(`https://www.twitch.tv/${src.channel}`);
  if (src.platform === 'kick') return api.open(`https://kick.com/${src.channel}`);
  openPage(src);
}

// Small menu at the pointer. Closes on any click, Escape or loss of focus.
function showMenu(e, items) {
  hideMenu();
  const el = h('div', { class: 'menu', role: 'menu', id: 'menu' }, items.map(([text, fn]) => h('button', { role: 'menuitem', onclick: () => { hideMenu(); fn(); } }, text)));
  document.body.append(el);
  const box = e.currentTarget?.getBoundingClientRect?.();
  const x = e.clientX || box?.left || 0;
  const y = e.clientY || box?.bottom || 0;
  el.style.left = `${Math.max(4, Math.min(x, innerWidth - el.offsetWidth - 4))}px`;
  el.style.top = `${Math.max(4, Math.min(y, innerHeight - el.offsetHeight - 4))}px`;
  el.firstElementChild.focus();
  el.addEventListener('keydown', (k) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[k.key];
    if (!step) return;
    k.preventDefault();
    const all = [...el.children];
    all[(all.indexOf(document.activeElement) + step + all.length) % all.length].focus();
  });
}
function hideMenu() { $('#menu')?.remove(); }

function openPage(src) {
  if (src.platform === 'tiktok') return api.open(`https://www.tiktok.com/@${src.channel}/live`);
  const id = status.get(keyOf(src))?.meta?.videoId;
  api.open(id ? `https://www.youtube.com/live_chat?is_popout=1&v=${id}`
    : src.channel.startsWith('UC') ? `https://www.youtube.com/channel/${src.channel}/live` : `https://www.youtube.com/@${encodeURIComponent(src.channel)}/live`);
}

// The platform boxes, used for a new split and for editing one.
function channelForm(split, okText, onCancel, cancelText = 'Cancel') {
  const rows = {};
  const title = h('input', { type: 'text', value: split.title || '', maxLength: 40, id: `t-${split.id}`, placeholder: 'optional' });
  const show = (s) => (s.channel.startsWith('video:') ? `https://youtube.com/watch?v=${s.channel.slice(6)}` : s.channel);
  const body = Object.entries(PLATFORMS).map(([p, info]) => {
    const input = h('input', { type: 'text', id: `${p}-${split.id}`, placeholder: info.hint, spellcheck: false, value: split.sources.filter((x) => x.platform === p).map(show).join(', ') });
    const err = h('div', { class: 'err', hidden: true });
    rows[p] = { input, err };
    return h('div', { class: 'row' }, h('label', { class: p, htmlFor: input.id }, info.name), input, err);
  });
  const general = h('div', { class: 'err' });
  return h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      const out = new Map();
      let bad = false;
      for (const [p, { input, err }] of Object.entries(rows)) {
        err.hidden = true;
        for (const raw of input.value.split(',').map((x) => x.trim()).filter(Boolean)) {
          const channel = await api.normalize(p, raw);
          if (channel) out.set(`${p}:${channel}`, { platform: p, channel });
          else { err.textContent = `"${raw}" is not a ${PLATFORMS[p].name} channel name or link.`; err.hidden = false; bad = true; }
        }
      }
      if (bad) return;
      if (!out.size) { general.textContent = 'Enter at least one channel.'; return; }
      split.sources = [...out.values()];
      split.title = title.value.trim();
      split.hidden = split.hidden.filter((k) => out.has(k));
      $('#dlg').close();
      save(); render(); syncSources();
    },
  }, body, h('div', { class: 'row' }, h('label', { htmlFor: title.id }, 'Title'), title),
  h('div', { class: 'btns' }, h('button', { class: 'main' }, okText), onCancel ? h('button', { type: 'button', class: 'alt-btn', onclick: onCancel }, cancelText) : null, general));
}

/* ---------- dialogs ---------- */
function openDialog(...kids) {
  const d = $('#dlg');
  kids = kids.flat().filter(Boolean);
  d.replaceChildren(h('div', { class: 'shut' }, h('button', { type: 'button', class: 'x', title: 'Close (Esc)', 'aria-label': 'Close', onclick: closeDialog }, '×')), ...kids);
  if (!d.open) d.showModal();
  return d;
}
const closeDialog = () => $('#dlg').close();
function editSplit(s) { openDialog(h('h2', {}, 'Edit chats'), h('p', {}, 'Separate two channels on one platform with a comma.'), channelForm(s, 'Save', closeDialog)); }
function confirmBox(title, text, ok, fn) {
  openDialog(h('h2', {}, title), h('p', {}, text), h('div', { class: 'btns' },
    h('button', { class: 'main', autofocus: true, onclick: () => { closeDialog(); fn(); } }, ok), h('button', { class: 'alt-btn', onclick: closeDialog }, 'Cancel')));
}

function openSettings() {
  const s = S();
  const changed = () => { save(); applySettings(); };
  const check = (k, text, redraw) => h('label', { class: 'opt' }, h('input', { type: 'checkbox', checked: s[k], onchange: (e) => { s[k] = e.target.checked; changed(); if (redraw) render(); } }), text);
  const list = (k, text) => h('div', {}, h('p', {}, text), h('textarea', {
    'aria-label': text, spellcheck: false, value: s[k].join('\n'), onchange: (e) => { s[k] = [...new Set(e.target.value.split('\n').map((x) => x.trim()).filter(Boolean))]; changed(); },
  }));
  const size = h('span', {}, `${s.fontSize}px`);
  const accountBox = h('div');
  const drawAccounts = () => accountBox.replaceChildren(accountRow('twitch', drawAccounts), accountRow('kick', drawAccounts),
    h('div', { class: 'opt' }, h('b', { class: 'youtube' }, 'YouTube'), h('span', { class: 'dim' }, 'No sign-in needed. Replies open in your browser.')),
    h('div', { class: 'opt' }, h('b', { class: 'tiktok' }, 'TikTok'), h('span', { class: 'dim' }, 'No sign-in needed. Replies open in your browser.')));
  drawAccounts();
  const euler = h('input', { type: 'password', placeholder: hasEulerKey ? 'Saved. Paste a new key to replace it.' : 'Euler Stream API key', 'aria-label': 'Euler Stream API key' });
  const eulerBtn = h('button', { class: 'alt-btn', onclick: async () => { await api.eulerKey(euler.value); hasEulerKey = Boolean(euler.value.trim()); eulerBtn.textContent = hasEulerKey ? 'Saved' : 'Removed'; euler.value = ''; } }, 'Save');

  const obsBox = h('div');
  api.obs().then((info) => obsBox.replaceChildren(...obsSteps(info)));

  const done = () => { document.activeElement?.blur(); closeDialog(); render(); };
  const d = openDialog(
    h('h2', {}, 'Settings'),
    h('h3', {}, 'Accounts for sending and mod tools'),
    h('p', {}, 'Reading chat needs no account. Sign in to send messages and use mod tools.'),
    accountBox,
    h('h3', {}, 'OBS dock'),
    h('p', {}, 'Puts your chat inside OBS. You only do this once.'),
    obsBox,
    h('h3', {}, 'Appearance'),
    h('label', { class: 'opt' }, 'Text size', h('input', { type: 'range', min: 11, max: 26, value: s.fontSize, oninput: (e) => { s.fontSize = Number(e.target.value); size.textContent = `${s.fontSize}px`; changed(); } }), size),
    check('timestamps', 'Show the time beside messages'),
    check('alternate', 'Shade every other message'),
    check('events', 'Show subs, gifts, follows and raids', true),
    check('moving', 'Moving emotes. Turn this off to ease the load on your PC while you play', true),
    h('h3', {}, 'Slower computers'),
    check('light', 'Light mode. Uses still emotes and keeps fewer old messages, so everything runs easier', true),
    mac ? null : [h('h3', {}, 'When I close the window'),
      check('tray', 'Keep Steezorino running in the system tray (the small icons by the clock)'),
      h('p', {}, 'Your chats and the OBS dock keep going. Click the icon to bring the window back, or right-click it to quit.')],
    h('h3', {}, 'Typing'),
    check('spelling', 'Underline misspelled words in red. Right-click one for suggestions', true),
    check('autofix', 'Also fix common typos by itself as I type. Backspace right after undoes it', true),
    h('h3', {}, 'Highlights'),
    list('highlights', 'Highlight messages with these words, one per line. Your own name is a good start.'),
    list('highlightUsers', 'Highlighted people, one per line, written as platform:name'),
    check('sound', 'Play a sound for highlights'),
    h('h3', {}, 'Hide'),
    list('ignoreWords', 'Hide messages with these words, one per line.'),
    list('ignoreUsers', 'Hidden people, one per line, written as platform:name'),
    dock ? null : [h('h3', {}, 'Updates'), updateBox()],
    h('h3', {}, 'TikTok limit'),
    h('p', {}, 'TikTok chat uses a free service that limits how often you can connect. If Steezorino says you reached the limit, make a free key at ',
      h('button', { class: 'link', onclick: () => api.open('https://www.eulerstream.com') }, 'eulerstream.com'), ' and paste it here.'),
    h('div', { class: 'line' }, euler, eulerBtn),
    h('div', { class: 'btns' }, h('button', { class: 'main', onclick: done }, 'Done'), h('span', { class: 'dim' }, `Version ${version}`)),
  );
  $('.shut .x', d).onclick = done;
}

// Small line icons, drawn on a 16 by 16 grid.
const LINES = {
  smile: 'M8 1.8a6.2 6.2 0 1 1 0 12.4A6.2 6.2 0 0 1 8 1.8zM5.3 9.4c1.3 1.8 4.1 1.8 5.4 0M6 6.2v.3M10 6.2v.3',
  copy: 'M6 6h7.500v7.500H6zM10 6V2.500H2.500V10H6',
  done: 'M3 8.500l3.200 3.200L13 4.800',
  show: 'M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8zM8 6a2 2 0 1 1 0 4 2 2 0 0 1 0-4z',
  hide: 'M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8zM8 6a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM2.5 13.5l11-11',
  pin: 'M6 2h4l-.5 4.500L12 9H4l2.500-2.500zM8 9v5',
  reset: 'M13 8a5 5 0 1 1-1.500-3.600M13 2v3h-3',
};
function lineIcon(name) {
  const el = svg('svg', { viewBox: '0 0 16 16', class: 'line-icon', 'aria-hidden': 'true' });
  el.append(svg('path', { d: LINES[name], fill: 'none', stroke: 'currentColor', 'stroke-width': 1.500, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  return el;
}

// The address starts hidden each time, because Settings may be open on stream.
// What is blurred is a stand-in; the real one is only drawn when asked for.
function obsSteps(info) {
  if (info.error) return [h('div', { class: 'err' }, info.error)];
  let { url } = info;
  const note = h('div', { class: 'dim', role: 'status' });
  const copy = h('button', { class: 'tool', title: 'Copy the address', 'aria-label': 'Copy the address' }, lineIcon('copy'));
  copy.addEventListener('click', async () => {
    await api.copy(url);
    copy.replaceChildren(lineIcon('done'));
    note.textContent = 'Copied. Paste it into OBS.';
    setTimeout(() => copy.replaceChildren(lineIcon('copy')), 1500);
  });
  const secret = h('button', { class: 'secret' });
  const eye = h('button', { class: 'tool' });
  const show = (on) => {
    secret.classList.toggle('shown', on);
    secret.textContent = on ? url : 'private-address-hidden-here';
    eye.replaceChildren(lineIcon(on ? 'hide' : 'show'));
    for (const b of [secret, eye]) { b.title = on ? 'Hide the address' : 'Show the address'; b.setAttribute('aria-label', b.title); b.onclick = () => show(!on); }
  };
  show(false);
  const reset = h('button', { class: 'tool', title: 'Reset the address', 'aria-label': 'Reset the address' }, lineIcon('reset'));
  const calm = () => { reset.classList.remove('sure'); reset.replaceChildren(lineIcon('reset')); };
  let timer;
  reset.addEventListener('click', async () => {
    clearTimeout(timer);
    if (!reset.classList.contains('sure')) {
      reset.classList.add('sure');
      reset.replaceChildren(lineIcon('reset'), 'Click again to reset');
      note.textContent = 'The old address stops working, so you will need to paste the new one into OBS.';
      timer = setTimeout(() => { calm(); note.textContent = ''; }, 6000);
      return;
    }
    calm();
    ({ url } = await api.obsReset());
    show(false);
    note.textContent = 'You have a new address. Copy it, then replace the old one in OBS under Docks > Custom Browser Docks.';
  });
  return [h('ol', { class: 'steps' },
    h('li', {}, 'In OBS, open the Docks menu at the top and choose Custom Browser Docks'),
    h('li', {}, 'Dock Name: type this', h('div', { class: 'opt' }, h('code', {}, 'Steezorino'), copyButton('Steezorino'))),
    h('li', {}, 'URL: copy your private address and paste it', h('div', { class: 'opt' },
      secret, eye, copy, reset), note),
    h('li', {}, 'Click Apply, then drag the new window to where you want it in OBS')),
  h('p', {}, 'Keep Steezorino open while you stream. The dock shows the same tabs as this window. If your address is ever seen by someone else, press the reset button beside it.')];
}

// "Check for updates" in Settings, with an answer either way.
let updateReady = null;
let onProgress = null;
api.onUpdateProgress?.((p) => onProgress?.(p));
function updateBox() {
  const text = h('span', { role: 'status' });
  const btn = h('button', { class: 'alt-btn' });
  const bar = h('div', { class: 'progress', hidden: true }, h('i'));
  const show = (words, label, act, busy = false) => { text.textContent = words; btn.textContent = label; btn.disabled = busy; btn.className = act === install ? 'main' : 'alt-btn'; btn.onclick = act; bar.hidden = true; };
  const install = () => api.installUpdate();
  const ready = (v) => show(`Version ${v} is ready.`, mac ? 'Get the update' : 'Restart to update', install);
  const look = async () => {
    show('Checking...', 'Check for updates', null, true);
    text.classList.add('spin');
    const started = Date.now();
    onProgress = (p) => {
      if (!text.isConnected) return;
      text.classList.remove('spin');
      if (p.ready) return ready(p.ready);
      if (p.error) return show('The download did not finish. Check your internet and try again.', 'Try again', look);
      show(`Downloading version ${p.version}... ${Math.round(p.percent || 0)}%`, 'Check for updates', null, true);
      bar.hidden = false;
      bar.firstElementChild.style.width = `${p.percent || 0}%`;
    };
    const r = await api.checkUpdate().catch(() => ({ state: 'failed' }));
    await new Promise((d) => setTimeout(d, Math.max(0, 600 - (Date.now() - started)))); // long enough to be seen
    text.classList.remove('spin');
    if (updateReady) return ready(updateReady);
    if (r.state === 'current') show(`You're up to date. Version ${version} is the newest.`, 'Check again', look);
    else if (r.state === 'found') { if (bar.hidden) onProgress({ version: r.version, percent: 0 }); }
    else if (r.state === 'manual') show(`Version ${version}. This copy was not installed with the installer, so it cannot update itself.`, 'Check again', look);
    else show('Could not check right now. Check your internet and try again.', 'Try again', look);
  };
  if (updateReady) ready(updateReady); else show(`You have version ${version}.`, 'Check for updates', look);
  return h('div', {}, h('div', { class: 'opt' }, text, btn), bar);
}

const copyButton = (value) => { const b = h('button', { class: 'alt-btn', onclick: async () => { await api.copy(value); b.textContent = 'Copied'; } }, 'Copy'); return b; };

function signedIn(p, redraw) {
  const msg = h('div', { class: 'err', role: 'status' });
  // Sign-ins from before the emote tray and commands did not ask Twitch for these.
  const more = !accounts.twitch.emotes ? 'Allow Twitch emotes and commands' : 'Allow Twitch commands';
  const allow = p === 'twitch' && !(accounts.twitch.emotes && accounts.twitch.commands) ? h('button', { class: 'main', onclick: async () => {
    allow.disabled = true;
    allow.textContent = 'Waiting for your browser';
    msg.className = 'err';
    msg.replaceChildren();
    twitchMsg = msg;
    const r = await api.login('twitch');
    if (r.ok) return redraw();
    allow.disabled = false;
    allow.textContent = more;
    msg.replaceChildren(r.error);
  } }, more) : null;
  return h('div', {}, h('div', { class: 'opt' }, h('b', { class: p }, PLATFORMS[p].name), `Signed in as ${accounts[p].name}`, allow,
    h('button', { class: 'alt-btn', onclick: async () => { await api.logout(p); accounts[p].name = null; redraw(); } }, 'Sign out')), msg);
}

// One-time setup per platform: what to type on their site, and what to copy back.
// Each step is [what to do, text to copy (optional), boxes to tick and why (optional)],
// in the order of their form and in their wording.
const SETUP = {
  twitch: {
    url: 'https://dev.twitch.tv/console/apps/create',
    intro: 'Twitch needs Steezorino registered once. It is free and takes about a minute. After that, signing in is one click. If Twitch asks, turn on two-factor sign-in first.',
    steps: () => [
      ['Name: paste this', `Steezorino-${uid().slice(0, 5)}`],
      ['OAuth Redirect URLs: paste this', 'http://localhost'],
      ['Category: choose Chat Bot'],
      ['Client Type: choose Public'],
      ['Click Create, then click Manage next to your new app'],
    ],
    codes: { id: 'Client ID' },
  },
  kick: {
    url: 'https://kick.com/settings/developer',
    intro: 'Kick needs Steezorino registered once. It is free and takes about two minutes. After that, signing in is one click. If you cannot open the Developer page, turn on two-factor sign-in under Login & security first.',
    steps: () => [
      ['On the Developer page, click the green Create new button'],
      ['Name: paste this', 'Steezorino'],
      ['Description: paste this', 'My personal chat app'],
      ['Redirect URL: paste this exactly', accounts.kickRedirect],
      ['Enable webhooks: leave it off'],
      ['Scopes requested: tick exactly these three. Read user information is already ticked. Leave the others empty', '', [
        ['Write to chat feed', 'to send messages'],
        ['Execute moderation actions for moderators', 'to ban and time out'],
        ['Execute moderation actions on chat messages', 'to delete messages'],
      ]],
      ['Click Create app. Kick then shows a page with your codes'],
    ],
    codes: { id: 'Client ID', secret: 'Client Secret' },
  },
};
const hasCode = (p, kind) => Boolean(kind === 'id' ? accounts[p].clientId : accounts[p].hasSecret);
const isReady = (p) => Object.keys(SETUP[p].codes).every((k) => hasCode(p, k));

let onSetup = null;
api.onSetupCode((c) => onSetup?.(c));
let twitchMsg;
api.onTwitchCode(({ code }) => twitchMsg?.replaceChildren(
  h('p', {}, 'Your browser opened Twitch. Check that it shows this code, then click Activate and Authorize:'), h('span', { class: 'code' }, code)));

function accountRow(p, redraw) {
  if (accounts[p].name) return signedIn(p, redraw);
  const box = h('div');
  const msg = h('div', { class: 'err', role: 'status' });
  const name = PLATFORMS[p].name;

  const signIn = async () => {
    drawButton(true);
    msg.className = 'err';
    msg.replaceChildren(p === 'kick' ? h('p', {}, 'Your browser opened Kick. Approve Steezorino there.') : '');
    twitchMsg = p === 'twitch' ? msg : twitchMsg;
    const r = await api.login(p);
    if (r.ok) return redraw();
    drawButton(false);
    msg.replaceChildren(r.error);
  };

  function drawButton(busy) {
    box.replaceChildren(h('div', { class: 'opt' }, h('b', { class: p }, name),
      h('button', { class: 'main', disabled: busy, onclick: signIn }, busy ? 'Waiting for your browser' : `Sign in to ${name}`),
      busy ? h('button', { class: 'alt-btn', onclick: () => api.loginCancel(p) }, 'Cancel')
        : h('button', { class: 'link', onclick: async () => { await api.setupReset(p); accounts[p].clientId = ''; accounts[p].hasSecret = false; drawSetup(); } }, 'Set up again')));
  }

  function drawSetup() {
    const c = SETUP[p];
    const wait = h('div');
    const drawWait = () => {
      const rows = Object.entries(c.codes).map(([k, text]) => {
        if (hasCode(p, k)) return h('div', { class: 'wait got' }, `✓ ${text} received`);
        const input = h('input', { type: k === 'secret' ? 'password' : 'text', placeholder: `or paste the ${text} here`, 'aria-label': text, spellcheck: false });
        const err = h('div', { class: 'err' });
        const use = async () => { if (input.value.trim() && !(await api.setupPaste(p, k, input.value))) err.textContent = `That does not look like a ${name} ${text}. Use the copy button beside it on the page.`; };
        input.addEventListener('paste', () => setTimeout(use));
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') use(); });
        return h('div', {}, h('div', { class: 'wait' }, `Copy the ${text}`), h('div', { class: 'line' }, input), err);
      });
      wait.replaceChildren(...rows);
    };
    onSetup = (hit) => {
      if (hit.platform !== p) return;
      if (hit.kind === 'secret') accounts[p].hasSecret = true; else accounts[p].clientId = 'set';
      drawWait();
      if (isReady(p)) { api.setupWatch(null); onSetup = null; signIn(); }
    };
    drawWait();
    api.setupWatch(p);
    box.replaceChildren(h('div', { class: 'opt' }, h('b', { class: p }, name), 'One-time setup'),
      h('p', {}, c.intro),
      h('ol', { class: 'steps' },
        h('li', {}, h('button', { class: 'main', onclick: () => api.open(c.url) }, `Open ${name}`)),
        ...c.steps().map(([text, value, ticks]) => h('li', {}, text,
          value ? h('div', { class: 'opt' }, h('code', {}, value), copyButton(value)) : '',
          ticks ? h('ul', { class: 'ticks' }, ...ticks.map(([box, why]) => h('li', {}, h('b', {}, box), h('span', { class: 'why' }, why)))) : '')),
        h('li', {}, 'Copy the codes below from that page. Steezorino notices each one as you copy it, then signs you in.', wait)));
  }

  if (isReady(p)) drawButton(false);
  else box.replaceChildren(h('div', { class: 'opt' }, h('b', { class: p }, name), h('button', { class: 'main', onclick: drawSetup }, `Set up ${name}`)));
  return h('div', { class: 'account' }, box, msg);
}

/* ---------- user card ---------- */
const LENGTHS = [[1, '1 minute'], [10, '10 minutes'], [60, '1 hour'], [1440, '1 day'], [10080, '7 days']];
// Mod buttons show once signed in. The platform decides whether they are allowed.
function modTools(m) {
  const me = accounts[m.platform];
  if (!me?.name || !/^\d+$/.test(m.user.id || '') || m.user.id === me.userId || m.user.roles?.includes('host')) return null;
  const note = h('div', { class: 'dim', role: 'status' });
  const run = async (action, done, extra = {}) => {
    note.className = 'dim'; note.textContent = 'Working...';
    const r = await api.moderate(m.key, action, { userId: m.user.id, ...extra });
    note.className = r.ok ? 'dim' : 'err';
    note.textContent = r.ok ? done : r.error;
  };
  const time = h('select', { 'aria-label': 'Timeout length' }, LENGTHS.map(([v, t]) => h('option', { value: v }, t)));
  time.value = '10';
  const ban = h('button', { class: 'alt-btn' }, 'Ban');
  ban.addEventListener('click', () => {
    if (!ban.classList.contains('sure')) { ban.classList.add('sure'); ban.textContent = 'Click again to ban'; return; }
    ban.classList.remove('sure'); ban.textContent = 'Ban';
    run('ban', `${m.user.name} is banned.`);
  });
  return h('div', { class: 'mods' },
    h('div', { class: 'btns' },
      m.kind === 'chat' && !m.gone ? h('button', { class: 'alt-btn', onclick: () => run('delete', 'Message deleted.', { messageId: m.id.slice(3) }) }, 'Delete message') : null,
      h('button', { class: 'alt-btn', onclick: () => run('timeout', `${m.user.name} is timed out for ${time.selectedOptions[0].textContent}.`, { minutes: Number(time.value) }) }, 'Time out'), time),
    h('div', { class: 'btns' }, ban, h('button', { class: 'alt-btn', onclick: () => run('unban', `${m.user.name} can chat again.`) }, 'Undo ban or timeout')), note);
}

const day = (v) => { const d = new Date(v || NaN); return Number.isNaN(+d) ? null : d.toLocaleDateString('en-CA'); };
const cards = new Set(); // every open card, pinned ones included

function showCard(m, e) {
  e.stopPropagation();
  hideCard();
  const key = userKey(m);
  const u = m.user;
  const c = h('section', { class: 'card', id: 'card', role: 'dialog', 'aria-label': `About ${u.name}` });
  c.matches_ = (x) => x.key === m.key && userKey(x) === key;
  const set = (k, on) => { const l = S()[k].filter((x) => x !== key); S()[k] = on ? [...l, key] : l; save(); render(); };
  const tick = (k, text) => h('label', {}, h('input', { type: 'checkbox', checked: S()[k].includes(key), onchange: (ev) => set(k, ev.target.checked) }), text);
  const copy = (text, what) => { const b = h('button', { class: 'mini', title: `Copy ${what}`, onclick: async () => { await api.copy(text); b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy'; }, 1200); } }, 'Copy'); return b; };
  const page = { twitch: `https://www.twitch.tv/${u.login}`, kick: `https://kick.com/${u.login}`, youtube: `https://www.youtube.com/channel/${u.id}`, tiktok: `https://www.tiktok.com/@${u.login}` }[m.platform];

  const face = h('div', { class: 'face' }, (u.name[0] || '?').toUpperCase());
  const showFace = (url) => { if (!/^https:/.test(url || '')) return; const img = h('img', { alt: '', src: url }); img.addEventListener('load', () => face.replaceChildren(img)); };
  showFace(u.avatar);
  const who = h('span', { class: 'who' }, u.name);
  who.style.color = nameColor(u);

  const facts = h('div', { class: 'facts' });
  const drawFacts = (i = {}) => {
    const months = i.months || u.months;
    const rows = [
      i.loading && 'Loading details...',
      i.followers != null && !Number.isNaN(i.followers) && `Followers: ${Number(i.followers).toLocaleString()}`,
      day(i.created) && `Created: ${day(i.created)}`,
      day(i.followingSince) && `Following since: ${day(i.followingSince)}`,
      months ? `★ ${m.platform === 'twitch' ? `Tier ${u.tier || 1} - ` : ''}Subscribed for ${months} month${months === 1 ? '' : 's'}` : null,
      i.failed && 'Details are not available right now.',
    ];
    facts.replaceChildren(...rows.filter(Boolean).map((t) => h('div', {}, t)));
    if (i.needSignIn && !dock) facts.append(h('div', { class: 'dim' }, h('button', { class: 'link', onclick: () => { hideCard(); openSettings(); } }, 'Sign in to Twitch'), ' to see photo, followers and account date.'));
  };

  const notes = h('textarea', { placeholder: 'Only you can see this', 'aria-label': `Notes about ${u.name}`, value: cfg.notes?.[key] || '', maxLength: 1000,
    oninput: () => { cfg.notes ??= {}; if (notes.value.trim()) cfg.notes[key] = notes.value; else delete cfg.notes[key]; save(); } });
  notes.hidden = !notes.value;
  notes.readOnly = dock;
  const past = h('div', { class: 'past' }, (history.get(m.key) || []).filter(c.matches_).slice(-100).map(drawMessage));
  c.add = (list) => {
    const at = past.scrollHeight - past.scrollTop - past.clientHeight < 30;
    past.append(...list.map(drawMessage));
    while (past.childElementCount > 200) past.firstElementChild.remove();
    if (at) past.scrollTop = 1e6;
  };
  c.gone = (hit) => { for (const el of past.children) if (el.msg && hit(el.msg)) el.classList.add('gone'); };

  const pin = h('button', { class: 'mini', 'aria-pressed': false, title: 'Keep this card open', onclick: () => {
    const on = c.id === 'card';
    c.id = on ? '' : 'card';
    pin.setAttribute('aria-pressed', on);
    pin.textContent = on ? 'Pinned' : 'Pin';
    if (!on) for (const o of [...cards]) if (o !== c && o.id === 'card') closeCard(o);
  } }, 'Pin');
  const head = h('div', { class: 'top' }, face, h('div', { class: 'info' },
    h('div', { class: 'l' }, who, copy(u.login || u.name, 'name'), h('span', { class: 'grow' }), pin, h('button', { class: 'x', 'aria-label': 'Close card', onclick: () => closeCard(c) }, '×')),
    h('div', { class: 'l dim' }, PLATFORMS[m.platform].name, u.id && m.platform !== 'youtube' ? [` · ID: ${u.id}`, copy(u.id, 'ID')] : ''),
    facts));
  head.addEventListener('pointerdown', (d) => {
    if (d.target.closest('button')) return;
    const [x, y, l, t] = [d.clientX, d.clientY, c.offsetLeft, c.offsetTop];
    head.setPointerCapture(d.pointerId);
    const move = (v) => place(c, l + v.clientX - x, t + v.clientY - y);
    head.addEventListener('pointermove', move);
    head.addEventListener('pointerup', () => head.removeEventListener('pointermove', move), { once: true });
  });

  c.append(head,
    h('div', { class: 'acts' }, dock ? null : [tick('ignoreUsers', 'Hide messages'), tick('noHighlightUsers', 'Ignore highlights'), tick('highlightUsers', 'Always highlight')],
      dock ? null : h('button', { class: 'link', onclick: () => { notes.hidden = false; notes.focus(); } }, notes.value ? 'Notes' : 'Add notes'),
      h('button', { class: 'link', onclick: () => api.open(page) }, 'Open profile')),
    notes, modTools(m) || '', past);
  document.body.append(c);
  cards.add(c);
  const lookup = m.platform === 'twitch' || m.platform === 'kick';
  drawFacts({ loading: lookup });
  place(c, e.clientX, e.clientY + 12);
  past.scrollTop = 1e6;
  if (lookup) api.person(m.key, { id: u.id, name: u.name, login: u.login }).then((i) => { if (c.isConnected) { drawFacts(i); showFace(i.avatar); place(c, c.offsetLeft, c.offsetTop); } });
}
function place(c, x, y) {
  c.style.left = `${Math.max(4, Math.min(x, innerWidth - c.offsetWidth - 4))}px`;
  c.style.top = `${Math.max(4, Math.min(y, innerHeight - c.offsetHeight - 4))}px`;
}
function closeCard(c) { cards.delete(c); c.remove(); }
function hideCard() { const c = $('#card'); if (c) closeCard(c); }

// Asked while the window sits in the tray: is there nothing here to lose?
window.canRest = () => !S().sound && !$('#dlg').open && !cards.size && ![...document.querySelectorAll('.send input')].some((x) => x.value.trim());

/* ---------- shortcuts ---------- */
window.addEventListener('blur', hideMenu);
$('#dlg').addEventListener('close', () => api.setupWatch(null));
document.addEventListener('click', (e) => { if (!$('#menu')?.contains(e.target)) hideMenu(); if (!$('#card')?.contains(e.target)) hideCard(); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { hideCard(); hideMenu(); for (const v of views) v.closeTray?.(); }
  if (!(e.ctrlKey || (mac && e.metaKey)) || $('#dlg').open) return;
  const all = [...cfg.tabs.map((t) => t.id), 'mentions'];
  if (e.key === 't' && !dock) { e.preventDefault(); addTab(); }
  else if (e.key === 'f') { e.preventDefault(); const v = views.find((x) => x.el?.contains(document.activeElement)) || views[0]; v?.find?.(); }
  else if (e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); selectTab(all[(all.indexOf(cfg.active) + (e.shiftKey ? -1 : 1) + all.length) % all.length]); }
  else if (/^[1-9]$/.test(e.key) && all[e.key - 1]) selectTab(all[e.key - 1]);
  else if (e.key === '=' || e.key === '+' || e.key === '-') { e.preventDefault(); S().fontSize = Math.min(26, Math.max(11, S().fontSize + (e.key === '-' ? -1 : 1))); save(); applySettings(); }
}, true);
function showUpdate(v) {
  updateReady = v;
  const b = $('#update');
  b.textContent = mac ? 'Get the update' : 'Restart to update';
  b.title = mac ? `Version ${v} is out. Opens the download page.` : `Version ${v} is ready. It also installs by itself when you close Steezorino.`;
  b.hidden = false;
}
$('#update').onclick = () => api.installUpdate();
$('#add-tab').onclick = addTab;
$('#add-split').onclick = addSplit;
$('#settings').onclick = openSettings;
$('#pin').onclick = () => { S().onTop = !S().onTop; save(); applySettings(); };

init();
