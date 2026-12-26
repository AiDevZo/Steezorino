const api = window.api;
const PLATFORMS = {
  twitch: { name: 'Twitch', tag: 'TW', icon: 'https://www.twitch.tv/favicon.ico', hint: 'channel name or link', max: 500 },
  kick: { name: 'Kick', tag: 'KI', icon: 'https://kick.com/favicon.ico', hint: 'channel name or link', max: 500 },
  youtube: { name: 'YouTube', tag: 'YT', icon: 'https://www.youtube.com/favicon.ico', hint: '@handle, channel or stream link' },
};
const ROLE = { host: 'HOST', mod: 'MOD', vip: 'VIP', sub: 'SUB', verified: 'VER' };
const KEEP = 600; // messages kept per channel and shown per split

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
  fontSize: 14, timestamps: true, alternate: true, events: true, sound: false, onTop: false,
  highlights: [], highlightUsers: [], ignoreWords: [], ignoreUsers: [],
};
let cfg;
let accounts;
let version = '';
const history = new Map();  // source key -> messages
const status = new Map();   // source key -> last status
const unread = new Map();   // tab id -> 'unread' | 'alert'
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
  api.onUpdateReady(showUpdate);
  if (got.updateReady) showUpdate(got.updateReady);
  version = got.version;
  api.onAccounts((a) => { accounts = a; views.forEach((v) => v.drawSend?.()); });
  applySettings();
  render();
  await syncSources();
}

function applySettings() {
  document.documentElement.style.setProperty('--chat', `${S().fontSize}px`);
  $('#splits').classList.toggle('no-time', !S().timestamps);
  $('#splits').classList.toggle('alt', S().alternate);
  $('#pin').setAttribute('aria-pressed', S().onTop);
  api.onTop(S().onTop);
  compileRules();
}

async function syncSources() {
  const all = new Map(cfg.tabs.flatMap((t) => t.splits.flatMap((s) => s.sources)).map((s) => [keyOf(s), s]));
  for (const k of [...history.keys(), ...status.keys()]) if (!all.has(k)) { history.delete(k); status.delete(k); }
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
const isHighlight = (m) => m.kind === 'chat' && (S().highlightUsers.includes(userKey(m)) || Boolean(hlRule?.test(plain(m))));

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
      if (list.length > KEEP * 1.2) list.splice(0, list.length - KEEP);
      if (data.hl) { mentions.push(data); mentions = mentions.slice(-KEEP); }
      if (data.hl && !data.history) ping();
      fresh.push(data);
    } else if (type === 'remove') remove(data, fresh);
  }
  if (!fresh.length) return;
  for (const v of views) v.add(fresh);
  markTabs(fresh);
}

function remove({ key, id, userId }, fresh) {
  const hit = (m) => m.key === key && m.kind === 'chat' && (id ? m.id === id : userId ? m.user?.id === userId : true);
  for (const m of [...(history.get(key) || []), ...mentions, ...fresh]) if (hit(m)) m.gone = true;
  for (const v of views) v.gone(hit);
}

function markTabs(list) {
  let changed = false;
  const put = (id, v) => { if (id !== cfg.active && unread.get(id) !== 'alert' && unread.get(id) !== v) { unread.set(id, v); changed = true; } };
  for (const t of cfg.tabs) {
    for (const s of t.splits) {
      const keys = new Set(s.sources.map(keyOf));
      for (const m of list) if (!m.history && keys.has(m.key) && !s.hidden.includes(m.key)) put(t.id, m.hl ? 'alert' : 'unread');
    }
  }
  if (list.some((m) => m.hl && !m.history)) put('mentions', 'alert');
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

const LINK = /\b((?:https?:\/\/|www\.)[^\s<>"]+[^\s<>".,!?;:)\]'])/gi;
function drawParts(parts) {
  const out = [];
  for (const p of parts) {
    if (p.t === 'emote') {
      const img = h('img', { class: `emo${p.over ? ' over' : ''}`, alt: p.name, title: p.name, loading: 'lazy', src: p.url || '' });
      img.addEventListener('error', () => img.replaceWith(p.name));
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

// Each platform's own site icon. Falls back to letters if it cannot load.
const noIcon = new Set();
function platformMark(m) {
  const p = PLATFORMS[m.platform];
  const title = `${p.name}: ${label(m)}`;
  const letters = () => h('span', { class: `tag ${m.platform}`, title }, p.tag);
  if (noIcon.has(m.platform)) return letters();
  const img = h('img', { class: 'plat', alt: p.name, title, src: p.icon });
  img.addEventListener('error', () => { noIcon.add(m.platform); img.replaceWith(letters()); });
  return img;
}

const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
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
    h('span', { class: 'time' }, clock.format(m.ts)),
    platformMark(m),
  );
  if (m.kind === 'event') {
    el.append(h('span', { class: 'evt' }, m.eventText));
    if (m.amount) el.append(h('span', { class: 'amt' }, m.amount));
    if (!m.parts.length) return el;
    el.append(h('br'));
  } else if (m.first) el.append(h('span', { class: 'tiny' }, 'First message'));
  for (const r of m.user.roles || []) el.append(h('span', { class: `role ${r}` }, ROLE[r]));
  const body = h('span', { class: `body${m.action ? ' act' : ''}` }, drawParts(m.parts));
  if (m.action) body.style.color = color;
  el.append(name(), m.action ? ' ' : ': ', body);
  if (m.kind === 'chat' && m.amount) el.append(h('span', { class: 'amt' }, m.amount));
  return el;
}

// Scrolling chat log. Follows new messages unless the user has scrolled up.
class Log {
  constructor(host) {
    this.el = h('div', { class: 'log', tabIndex: -1 });
    this.more = h('button', { class: 'more', hidden: true, onclick: () => this.bottom() });
    host.append(this.el, this.more);
    this.follow = true;
    this.waiting = 0;
    this.el.addEventListener('scroll', () => {
      const at = this.el.scrollHeight - this.el.scrollTop - this.el.clientHeight < 40;
      if (at) this.settle(); else if (this.el.scrollTop < this.lastTop) this.follow = false;
      this.lastTop = this.el.scrollTop;
    });
    // Late-loading emotes and window resizes must not break following.
    new ResizeObserver(() => this.follow && this.stick()).observe(this.el);
    this.el.addEventListener('load', () => this.follow && this.stick(), true);
  }
  settle() { this.follow = true; this.waiting = 0; this.more.hidden = true; }
  stick() { this.el.scrollTop = this.el.scrollHeight; this.lastTop = this.el.scrollTop; }
  bottom() { this.settle(); this.trim(); this.stick(); }
  trim(limit = KEEP) { while (this.el.childElementCount > limit) this.el.firstElementChild.remove(); }
  append(list) {
    if (!list.length) return;
    this.el.append(...list.map(drawMessage));
    if (this.follow) { this.trim(); this.stick(); return; }
    this.trim(KEEP * 4);
    this.waiting += list.length;
    this.more.textContent = `${this.waiting} new message${this.waiting === 1 ? '' : 's'}`;
    this.more.hidden = false;
  }
  reset(list) { this.el.replaceChildren(...list.slice(-KEEP).map(drawMessage)); this.settle(); this.stick(); }
  gone(hit) { for (const el of this.el.children) if (el.msg && hit(el.msg)) el.classList.add('gone'); }
}

/* ---------- tabs ---------- */
function drawTabs() {
  const kids = cfg.tabs.map((t) => {
    const el = h('div', {
      class: `tab ${t.id === cfg.active ? 'on' : unread.get(t.id) || ''}`, role: 'tab', tabIndex: 0, draggable: true, title: 'Double-click to rename',
      onclick: () => selectTab(t.id), ondblclick: () => renameTab(t, el),
      onkeydown: (e) => { if (e.target === el && (e.key === 'Enter' || e.key === ' ')) selectTab(t.id); if (e.target === el && e.key === 'F2') renameTab(t, el); },
      ondragstart: (e) => e.dataTransfer.setData('app/tab', t.id),
      ondragover: (e) => { if (e.dataTransfer.types.includes('app/tab')) e.preventDefault(); },
      ondrop: (e) => { const id = e.dataTransfer.getData('app/tab'); if (id) { reorder(cfg.tabs, id, t.id); save(); drawTabs(); } },
    }, h('span', {}, t.name),
    h('button', { class: 'x', title: 'Close tab', 'aria-label': `Close ${t.name}`, onclick: (e) => { e.stopPropagation(); closeTab(t); } }, '×'));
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
function selectTab(id) { if (id === cfg.active) return; cfg.active = id; unread.delete(id); save(); render(); }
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
  has ? confirmBox(`Close "${t.name}"?`, 'Its splits and channels will be removed from Crosschat.', 'Close tab', go) : go();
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
  hideCard();
  drawTabs();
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
    h('button', { class: 'ghost', onclick: () => openSettings() }, 'Edit highlight words')));
  const log = new Log(el);
  const start = () => (mentions.length ? log.reset(mentions)
    : log.el.append(h('div', { class: 'm sys' }, 'Messages that contain your highlight words, or come from people you highlight, collect here.')));
  start();
  let empty = !mentions.length;
  views = [{
    add: (l) => { const x = l.filter((m) => m.hl); if (!x.length) return; if (empty) { log.el.replaceChildren(); empty = false; } log.append(x); },
    gone: (hit) => log.gone(hit),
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
      class: 'head', draggable: true, ondragstart: (e) => e.dataTransfer.setData('app/split', s.id),
    }, s.title ? h('span', { class: 'title' }, s.title) : null, this.chips, h('span', { class: 'grow' }),
    h('button', { class: 'ghost', title: 'Search (Ctrl+F)', onclick: () => this.find() }, 'Search'),
    h('button', { class: 'ghost', onclick: () => editSplit(s) }, 'Edit'),
    h('button', { class: 'x', title: 'Close split', 'aria-label': 'Close split', onclick: () => confirmBox('Close this split?', 'Its channels will be removed from this tab.', 'Close split', () => this.close()) }, '×'));
    this.notes = h('div', { class: 'notes' });
    this.finder = h('div', { class: 'find', hidden: true });
    this.el.append(head, this.notes, this.finder);
    this.log = new Log(this.el);
    this.send = h('div', { class: 'send' });
    this.el.append(this.send);
    this.drawStatus();
    this.drawSend();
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
        title: `${PLATFORMS[src.platform].name}: ${label(src)}\n${words[st.state]}\nClick to ${off ? 'show' : 'hide'} it in this split`,
        onclick: () => { this.s.hidden = off ? this.s.hidden.filter((k) => k !== key) : [...this.s.hidden, key]; save(); this.drawStatus(); this.refill(); },
      }, h('span', { class: `dot ${st.state}` }), PLATFORMS[src.platform].name);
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

  refill() {
    const all = this.s.sources.flatMap((x) => history.get(keyOf(x)) || []).filter((m) => this.visible(m) && !isIgnored(m));
    this.log.reset(all.sort((a, b) => a.ts - b.ts));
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
  say(text) { this.log.el.append(drawMessage({ kind: 'system', text })); if (this.log.follow) this.log.stick(); }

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
    const can = this.s.sources.filter((x) => accounts[x.platform]?.name);
    const pages = this.s.sources.filter((x) => x.platform === 'youtube');
    const kids = [];
    if (can.length) {
      this.s.noSend ??= [];
      for (const src of can) {
        const key = keyOf(src);
        const on = !this.s.noSend.includes(key);
        kids.push(h('button', {
          class: `to ${src.platform}`, 'aria-pressed': on, title: `${on ? 'Sending' : 'Not sending'} to ${PLATFORMS[src.platform].name} (${src.channel}) as ${accounts[src.platform].name}`,
          onclick: () => { this.s.noSend = on ? [...this.s.noSend, key] : this.s.noSend.filter((k) => k !== key); save(); const v = this.input.value; this.drawSend(); this.input.value = v; this.input.focus(); },
        }, PLATFORMS[src.platform].tag));
      }
      this.input = h('input', { type: 'text', maxLength: 500, placeholder: 'Send a message', 'aria-label': 'Message', onkeydown: (e) => this.key(e) });
      kids.push(this.input);
    } else if (this.s.sources.some((x) => accounts[x.platform])) {
      kids.push(h('span', { class: 'hint' }, 'Read-only. ', h('button', { class: 'link', onclick: openSettings }, 'Sign in to Twitch or Kick'), ' to send messages.'));
    } else kids.push(h('span', { class: 'hint' }, 'Reply on the platform:'));
    for (const src of pages) {
      kids.push(h('button', { class: 'ghost', title: `Opens the ${PLATFORMS[src.platform].name} chat in your browser`, onclick: () => openPage(src) }, `Reply on ${PLATFORMS[src.platform].name}`));
    }
    this.send.replaceChildren(...kids);
  }

  async key(e) {
    const el = this.input;
    if (e.key !== 'Tab') this.comp = null;
    if (e.key === 'Enter') {
      const text = el.value.trim();
      if (!text) return;
      const to = this.s.sources.filter((x) => accounts[x.platform]?.name && !this.s.noSend.includes(keyOf(x)));
      if (!to.length) return this.say('Turn on at least one platform beside the message box.');
      el.value = '';
      this.sent.push(text);
      this.at = this.sent.length;
      const res = await Promise.all(to.map((x) => api.send(keyOf(x), text)));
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

function openPage(src) {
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
  d.replaceChildren(...kids);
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
  const drawAccounts = () => accountBox.replaceChildren(twitchBox(drawAccounts), kickBox(drawAccounts));
  drawAccounts();

  openDialog(
    h('h2', {}, 'Settings'),
    h('h3', {}, 'Accounts for sending and mod tools'),
    h('p', {}, 'Reading chat needs no account. To send messages or use mod tools, Twitch and Kick each ask you to register a free app once.'),
    accountBox,
    h('h3', {}, 'Appearance'),
    h('label', { class: 'opt' }, 'Text size', h('input', { type: 'range', min: 11, max: 26, value: s.fontSize, oninput: (e) => { s.fontSize = Number(e.target.value); size.textContent = `${s.fontSize}px`; changed(); } }), size),
    check('timestamps', 'Show the time beside messages'),
    check('alternate', 'Shade every other message'),
    check('events', 'Show subs, gifts, follows and raids', true),
    h('h3', {}, 'Highlights'),
    list('highlights', 'Highlight messages with these words, one per line. Your own name is a good start.'),
    list('highlightUsers', 'Highlighted people, one per line, written as platform:name'),
    check('sound', 'Play a sound for highlights'),
    h('h3', {}, 'Hide'),
    list('ignoreWords', 'Hide messages with these words, one per line.'),
    list('ignoreUsers', 'Hidden people, one per line, written as platform:name'),
    h('div', { class: 'btns' }, h('button', { class: 'main', onclick: () => { document.activeElement?.blur(); closeDialog(); render(); } }, 'Done'), h('span', { class: 'dim' }, `Version ${version}`)),
  );
}

const signedIn = (p, redraw) => h('div', { class: 'opt' }, h('b', { class: p }, PLATFORMS[p].name), `Signed in as ${accounts[p].name}`,
  h('button', { class: 'alt-btn', onclick: async () => { await api.logout(p); accounts[p].name = null; redraw(); } }, 'Sign out'));

function loginBox(p, redraw, steps, fields, start) {
  if (accounts[p].name) return signedIn(p, redraw);
  const msg = h('div', { class: 'err' });
  const btn = h('button', { class: 'main' }, `Sign in to ${PLATFORMS[p].name}`);
  const cancel = h('button', { class: 'alt-btn', hidden: true, onclick: () => api.loginCancel(p) }, 'Cancel');
  btn.addEventListener('click', async () => {
    btn.disabled = true; cancel.hidden = false; msg.textContent = '';
    const r = await start(msg);
    btn.disabled = false; cancel.hidden = true;
    if (r.ok) redraw(); else msg.replaceChildren(r.error);
  });
  return h('details', {}, h('summary', { class: 'opt' }, h('b', { class: p }, PLATFORMS[p].name), 'Not signed in. Set up'),
    steps, ...fields.map((f) => h('div', { class: 'line' }, f)), h('div', { class: 'btns' }, btn, cancel), msg);
}

let twitchMsg;
api.onTwitchCode(({ code }) => twitchMsg?.replaceChildren(
  h('p', {}, 'Your browser opened Twitch. Check that it shows this code, then approve it:'), h('span', { class: 'code' }, code)));
function twitchBox(redraw) {
  const id = h('input', { type: 'text', placeholder: 'Twitch Client ID', value: accounts.twitch.clientId, spellcheck: false });
  return loginBox('twitch', redraw, h('ol', { class: 'steps' },
    h('li', {}, 'Open ', h('button', { class: 'link', onclick: () => api.open('https://dev.twitch.tv/console/apps/create') }, 'dev.twitch.tv'), ' and register an app with any name.'),
    h('li', {}, 'OAuth Redirect URL: ', h('code', {}, 'http://localhost'), '. Category: Chat Bot. Client Type: Public.'),
    h('li', {}, 'Copy its Client ID here.')), [id], (msg) => {
    twitchMsg = msg;
    return api.login('twitch', id.value);
  });
}

function kickBox(redraw) {
  const id = h('input', { type: 'text', placeholder: 'Kick Client ID', value: accounts.kick.clientId, spellcheck: false });
  const secret = h('input', { type: 'password', placeholder: accounts.kick.hasSecret ? 'Client Secret (saved)' : 'Kick Client Secret' });
  return loginBox('kick', redraw, h('ol', { class: 'steps' },
    h('li', {}, 'Open ', h('button', { class: 'link', onclick: () => api.open('https://kick.com/settings/developer') }, 'Kick developer settings'), ' and create an app. Kick requires two-factor sign-in for this.'),
    h('li', {}, 'Redirect URL: ', h('code', {}, accounts.kickRedirect)),
    h('li', {}, 'Turn on the permissions for user information, sending chat, banning users and moderating chat messages.'),
    h('li', {}, 'Copy its Client ID and Client Secret here.')), [id, secret], () => api.login('kick', id.value, secret.value));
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

function showCard(m, e) {
  e.stopPropagation();
  const c = $('#card');
  const key = userKey(m);
  const toggle = (k) => { const l = S()[k]; S()[k] = l.includes(key) ? l.filter((x) => x !== key) : [...l, key]; save(); hideCard(); render(); };
  const past = (history.get(m.key) || []).filter((x) => userKey(x) === key).slice(-50).map((x) => drawMessage(x));
  const login = m.user.login;
  const page = { twitch: `https://www.twitch.tv/${login}`, kick: `https://kick.com/${login}`, youtube: `https://www.youtube.com/channel/${m.user.id}` }[m.platform];
  const who = h('div', { class: 'who' }, m.user.name);
  who.style.color = nameColor(m.user);
  c.replaceChildren(who, h('div', { class: 'dim' }, `${PLATFORMS[m.platform].name}${login ? ` · @${login}` : ''} · ${past.length} recent message${past.length === 1 ? '' : 's'}`),
    h('div', { class: 'past' }, past),
    modTools(m) || '',
    h('div', { class: 'btns' },
      h('button', { class: 'alt-btn', onclick: () => api.open(page) }, 'Open profile'),
      h('button', { class: 'alt-btn', onclick: () => toggle('highlightUsers') }, S().highlightUsers.includes(key) ? 'Stop highlighting' : 'Highlight'),
      h('button', { class: 'alt-btn', onclick: () => toggle('ignoreUsers') }, 'Hide')));
  c.hidden = false;
  c.style.left = `${Math.max(6, Math.min(e.clientX, innerWidth - 350))}px`;
  c.style.top = `${Math.max(6, Math.min(e.clientY + 12, innerHeight - c.offsetHeight - 8))}px`;
  $('.past', c).scrollTop = 1e6;
}
function hideCard() { $('#card').hidden = true; }

/* ---------- shortcuts ---------- */
document.addEventListener('click', (e) => { if (!$('#card').contains(e.target)) hideCard(); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') hideCard();
  if (!e.ctrlKey || $('#dlg').open) return;
  const all = [...cfg.tabs.map((t) => t.id), 'mentions'];
  if (e.key === 't') { e.preventDefault(); addTab(); }
  else if (e.key === 'f') { e.preventDefault(); const v = views.find((x) => x.el?.contains(document.activeElement)) || views[0]; v?.find?.(); }
  else if (e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); selectTab(all[(all.indexOf(cfg.active) + (e.shiftKey ? -1 : 1) + all.length) % all.length]); }
  else if (/^[1-9]$/.test(e.key) && all[e.key - 1]) selectTab(all[e.key - 1]);
  else if (e.key === '=' || e.key === '+' || e.key === '-') { e.preventDefault(); S().fontSize = Math.min(26, Math.max(11, S().fontSize + (e.key === '-' ? -1 : 1))); save(); applySettings(); }
}, true);
function showUpdate(v) {
  const b = $('#update');
  b.textContent = 'Restart to update';
  b.title = `Version ${v} is ready. It also installs by itself when you close Crosschat.`;
  b.hidden = false;
}
$('#update').onclick = () => api.installUpdate();
$('#add-tab').onclick = addTab;
$('#add-split').onclick = addSplit;
$('#settings').onclick = openSettings;
$('#pin').onclick = () => { S().onTop = !S().onTop; save(); applySettings(); };

init();
