import { fixTypo } from './typos.js';
import { openSettings, refreshSettings } from './settings.js';
import { tidy, place as arrange, order, sideOf, neighbour } from './layout.js';
import { formatTime, uptime, comboOf, hotkey, HOTKEYS, compileFilter, rank, expandCommand, longLength, shortLength, parseLengths, roomText } from './format.js';

// A split in its own window ('window', or 'overlay' for one to see through), the
// emote picker in one ('emotes'), Settings ('settings'), or a chat inside Twitch or
// Kick in the browser ('embed').
const popup = new URLSearchParams(location.search).get('popup');
const quiet = async () => {};
const settingsWin = popup === 'settings';
const api = settingsWin ? { ...window.api, saveConfig: () => window.api.saveSettings(cfg.settings), setSources: async () => [], onTop: quiet, tray: quiet } : popup ? { ...window.api, setSources: window.api.statuses, saveConfig: quiet, onTop: quiet, tray: quiet, theme: quiet, zoom: popup === 'overlay' ? quiet : window.api.zoom, setupWatch: quiet } : window.api;
const dock = Boolean(api.dock || popup); // shows the main window's chats, changes nothing there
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
const moving = () => S().moving && !S().light && (!S().movingFocused || focused());

const pages = () => [document, ...[...cardWins.keys()].map((w) => w.document)]; // this window and the user cards in theirs
const focused = () => pages().some((d) => d.hasFocus());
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
const cards = new Set(); // every open user card, pinned ones included
const cardWins = new Map(); // window -> the user card in it
const uid = () => crypto.randomUUID().slice(0, 8);
const keyOf = (s) => `${s.platform}:${s.channel}`;

/* ---------- state ---------- */
const defaults = {
  // Interface
  theme: 'Dark', darkTheme: 'Dark', lightTheme: 'Light', zoom: 1, tabLayout: 'Top', tabVisibility: 'All tabs', tabStyle: 'Normal', font: 'Arial', fontSize: 16, fontWeight: 400,
  replyContext: true, replyButton: false, tabClose: true, onTop: false, autorun: false, tray: false, tabLive: true, light: false,
  // Chat
  pauseHover: 0, pauseKey: 'None', scrollSpeed: 1, smooth: true, smoothNew: false, emptyInput: true, showLength: false, countdown: false, duplicates: true, overflow: 'Highlight',
  rightClick: 'Mention', rightClickAlt: 'Reply', rightClickKey: 'Shift', hideThumb: false, hideMarks: false, pulse: false, autofix: false, spelling: true,
  // Messages
  lines: true, alternate: false, fade: true, hideDeleted: false, timeFormat: 'h:mm a', events: true, maxLines: 0, deletedLimit: 50, lastLine: false, lastLineStyle: 'Solid', lastLineColor: '#7f2026',
  // Emotes
  emotes: true, moving: true, movingFocused: false, zeroWidth: true, colon: true, smartEmotes: false, emoteSize: 1, tightEmotes: false, unlisted7tv: false, emoteTip: 'Always show', tipSize: 'Medium', emotesOff: [],
  // Streamer Mode, Sound, Advanced
  streamerMode: 'Automatic', streamerNoAvatars: true, streamerNoViewers: true, streamerNoUptime: true, streamerNoTitle: false, streamerNoCategory: false, streamerNoPicture: false, streamerNoSecrets: true, streamerNoNotes: true, streamerMute: true, streamerNoLive: true, sound: false,
  hoverPicture: true, hoverTitle: true, hoverUptime: true, hoverViewers: true, hoverCategory: false, askClose: false,
  headUptime: false, headViewers: false, headCategory: false, headTitle: false, badgesOff: [], readable: true, comma: true, boldNames: true, colorNames: true, linksDouble: false,
  // The other pages
  nicknames: [], commands: [], filters: [], hotkeys: {}, timeouts: [1, 10, 60, 1440, 10080], notifyLive: [], notifySound: false,
  muted: [], modButtons: ['ban', '10m', 'delete'], streamlinkPath: '', streamlinkQuality: 'best', overlayOpacity: 40, hideTabs: false, emotePopup: false, settingsWindow: false, cardWindow: true, autoUpdate: true, colorsOff: [], highlightsTab: false, history: false, historyAsked: false, emptyStart: true,
  highlights: [], highlightUsers: [], noHighlightUsers: [], ignoreWords: [], ignoreUsers: [],
};
// Saved settings over the defaults. A setting damaged by hand goes back to its default.
function withDefaults(saved) {
  const out = structuredClone(defaults);
  for (const [k, v] of Object.entries(saved || {})) {
    if (!(k in defaults)) { if (k === 'timestamps' && v === false && !saved.timeFormat) out.timeFormat = 'Disable'; continue; }
    if (typeof v === typeof defaults[k] && v !== null && Array.isArray(v) === Array.isArray(defaults[k])) out[k] = v;
  }
  // One switch used to cover both.
  if (saved?.streamerNoViewers === false && saved.streamerNoUptime === undefined) out.streamerNoUptime = false;
  if (!out.timeouts.length) out.timeouts = [...defaults.timeouts];
  return out;
}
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
let onAir = {};             // source key -> { live, viewers, title, category, since }
let streaming = false;      // a streaming program is running
const rooms = new Map();    // source key -> { slow, until }: when the user may write again
const sentAt = new Map();   // source key -> when the user last wrote
const wordsTold = new Set(); // emotes the user was told do not work somewhere
// Marks all a split has so far as cleared. The time keeps it away when the app is
// opened again.
function empty(s) {
  const gone = cleared.get(s.id) || new WeakSet();
  for (const x of s.sources) for (const m of history.get(keyOf(x)) || []) gone.add(m);
  cleared.set(s.id, gone);
  s.clearedAt = Date.now();
}
const cleared = new Map();  // split id -> messages the user cleared there
const drafts = new Map();   // split id -> text not sent yet
const streamer = () => S().streamerMode === 'Enabled' || (S().streamerMode === 'Automatic' && streaming);

const blankTab = (name) => ({ id: uid(), name, named: false, splits: [{ id: uid(), title: '', sources: [], hidden: [], noSend: [], size: 1 }] });
const save = () => api.saveConfig(cfg);
const tab = () => cfg.tabs.find((t) => t.id === cfg.active);
const S = () => cfg.settings;

let own = null; // the one tab of a pop-out window
// The Settings window: only the Settings pages, filling the window.
function initSettings(got) {
  accounts = got.accounts;
  cfg = got.config || { tabs: [blankTab('Tab 1')], settings: {} };
  cfg.settings = withDefaults(cfg.settings);
  ({ mac, version, hasEulerKey } = got);
  document.body.classList.add('settings-win');
  document.title = 'Steezorino Settings';
  api.onUpdateReady((v) => { updateReady = v; });
  if (got.updateReady) updateReady = got.updateReady;
  api.onAccounts((a) => { accounts = a; });
  applySettings();
  openSettings(got.page || 'General');
  $('#dlg').addEventListener('close', () => api.popupClose());
  api.onSettingsPage((page) => openSettings(page || 'General'));
  api.onSettings(({ settings }) => {
    const next = withDefaults(settings);
    if (JSON.stringify(next) === JSON.stringify(cfg.settings)) return;
    cfg.settings = next;
    applySettings();
    refreshSettings();
  });
}
// Opens Settings here, or in its window if that is what was chosen.
function showSettings(page) { if (S().settingsWindow && !settingsWin) api.openSettings(page); else openSettings(page); }

async function init() {
  const got = await api.init();
  if (settingsWin) return initSettings(got);
  accounts = got.accounts;
  cfg = got.config || { tabs: [blankTab('Tab 1')], settings: {} };
  // Tabs from before 1.9 do not say who named them. Anything but the old
  // automatic names was typed by hand, so it stays.
  for (const t of cfg.tabs) t.named ??= !/^(Tab \d+|My stream|)$/.test(t.name || '');
  if (popup) own = [{ id: 'popup', name: got.tab.name || 'Chat', splits: got.tab.splits, layout: got.tab.layout }];
  if (popup) Object.assign(cfg, { tabs: own, active: 'popup' });
  cfg.settings = withDefaults(cfg.settings);
  onAir = got.live || {};
  streaming = Boolean(got.streaming);
  if (cfg.active === 'mentions' ? !S().highlightsTab : !tab()) cfg.active = cfg.tabs[0].id;
  api.onChat(onBatch);
  mac = got.mac;
  api.onUpdateReady(showUpdate);
  if (got.updateReady) showUpdate(got.updateReady);
  version = got.version;
  document.body.classList.toggle('mac', Boolean(mac));
  hasEulerKey = got.hasEulerKey;
  if (popup === 'embed') document.body.classList.add('embed');
  if (dock) { document.body.classList.add('dock'); api.onConfig(follow); }
  if (popup) drawFrame(got);
  api.onSettings?.(({ settings, rev }) => {
    if (dock) return;
    cfg.settings = withDefaults(settings);
    cfg.rev = rev;
    applySettings();
    clearTimeout(redraw);
    redraw = setTimeout(render, 120);
  });
  if (!dock) { api.onBrowser(onBrowser); browser = await api.browser(); for (const t of cfg.tabs) for (const s of t.splits) if (s.watching) putWatched(s); }
  api.onStartEmpty?.(() => { mentions = []; for (const t of cfg.tabs) for (const s of t.splits) empty(s); save(); for (const v of views) v.refill?.(); });
  api.onEmotePick?.(({ split, item }) => (views.find((v) => v.s?.id === split) || theView())?.insert?.(item));
  api.onLive((l) => { onAir = l; drawTabs(); for (const v of views) v.drawLive?.(); });
  api.onStreaming((on) => { streaming = on; coverUp(); for (const v of views) { v.drawLive?.(); v.drawStatus?.(); } });
  api.onAccounts((a) => { accounts = a; views.forEach((v) => { v.drawSend?.(); v.tray?.load(); v.checkMod?.(); }); drawWho(); });
  applySettings();
  drawWho();
  render();
  if (got.empty) for (const t of cfg.tabs) for (const s of t.splits) empty(s);
  if (got.recent?.length) onBatch(got.recent); // after a restart of the window
  if (!dock) window.openCard = (m) => { drawCard(m, {}, true); return true; }; // for a name clicked in OBS
  await syncSources();
}

// In OBS: takes over changes made in the Steezorino window. What is hidden, where
// messages go, the open tab and the text size stay as they are in the dock.
const shape = (c) => JSON.stringify([{ ...c.settings, fontSize: 0, onTop: 0, tray: 0, hotkeys: 0 }, c.tabs.map((t) => [t.id, t.name, t.layout, t.splits.map((s) => [s.id, s.title, s.sources, s.filter])])]);
function follow(next) {
  const before = shape(cfg);
  if (popup) next.tabs = own;
  const mine = new Map(cfg.tabs.flatMap((t) => t.splits).map((s) => [s.id, s]));
  for (const s of next.tabs.flatMap((t) => t.splits)) { const m = mine.get(s.id); if (m) { s.hidden = m.hidden; s.noSend = m.noSend; } }
  next.settings = { ...withDefaults(next.settings), fontSize: popup ? next.settings?.fontSize || defaults.fontSize : S().fontSize };
  next.active = cfg.active;
  cfg = next;
  if (cfg.active === 'mentions' ? !S().highlightsTab : !tab()) cfg.active = cfg.tabs[0].id;
  applySettings();
  if (shape(cfg) === before) return;
  render();
  syncSources();
}

const LIGHT = matchMedia('(prefers-color-scheme: light)');
LIGHT.addEventListener('change', () => { if (cfg && S().theme === 'System') { applySettings(); render(); } });
let theme = '';
function applySettings() {
  const s = S();
  const root = document.documentElement;
  const set = (k, v) => root.style.setProperty(k, v);
  const now = s.theme === 'System' ? (LIGHT.matches ? s.lightTheme : s.darkTheme) : s.theme;
  if (now !== theme) {
    theme = now;
    root.dataset.theme = now.toLowerCase();
    const css = getComputedStyle(root);
    if (!dock) api.bar?.({ color: css.getPropertyValue('--bar').trim(), symbol: css.getPropertyValue('--text').trim() });
  }
  colorCache.clear();
  api.theme?.(s.theme);
  api.zoom?.(s.zoom);
  set('--chat', `${s.fontSize}px`);
  set('--font', `"${s.font.replace(/["\\]/g, '')}", "Segoe UI", system-ui, sans-serif`);
  set('--weight', s.fontWeight);
  set('--emote', s.emoteSize);
  set('--last-line', `2px ${s.lastLineStyle.toLowerCase()} ${/^#[0-9a-f]{6}$/i.test(s.lastLineColor) ? s.lastLineColor : defaults.lastLineColor}`);
  set('--lines', s.maxLines);
  set('--overlay', Math.min(100, Math.max(0, s.overlayOpacity)) / 100);
  const on = { 'no-time': s.timeFormat === 'Disable', alt: s.alternate, lines: s.lines, fade: s.fade, 'hide-gone': s.hideDeleted, 'no-reply': !s.replyContext, 'no-thumb': s.hideThumb, 'no-marks': s.hideMarks, clip: s.maxLines > 0, 'last-line': s.lastLine, 'bold-at': s.boldNames };
  for (const [k, v] of Object.entries(on)) $('#splits').classList.toggle(k, v);
  for (const c of COLORS) root.classList.toggle(`off-${c}`, s.colorsOff.includes(c));
  document.body.classList.toggle('light-mode', s.light);
  document.body.classList.toggle('compact', s.tabStyle === 'Compact');
  document.body.classList.toggle('no-close', !s.tabClose);
  document.body.classList.toggle('no-tabs', s.hideTabs);
  placeTabs();
  $('#pin').setAttribute('aria-pressed', s.onTop);
  api.onTop(s.onTop);
  api.tray?.(s.tray);
  compileRules();
  coverUp();
  for (const [w, c] of [...cardWins]) if (s.cardWindow) dress(w); else closeCard(c);
}
// Private things in Settings hide or come back when Streamer Mode changes.
const coverUp = () => { for (const x of document.querySelectorAll('.priv')) x.redo(); if (accounts) drawWho(); };
// The edges of an overlay: a bar to move it by, a lock, and a corner to size it.
function drawFrame({ locked }) {
  document.body.classList.add('popup', popup);
  document.title = own[0].splits.flatMap((x) => x.sources).map((x) => x.channel).join(', ');
  if (popup !== 'overlay') return;
  const corner = h('div', { class: 'corner', title: 'Drag to change the size' });
  corner.addEventListener('pointerdown', (e) => {
    const [x, y, w, t] = [e.screenX, e.screenY, innerWidth, innerHeight];
    corner.setPointerCapture(e.pointerId);
    let next = null;
    const move = (v) => { if (!next) requestAnimationFrame(() => { api.overlaySize(...next); next = null; }); next = [w + v.screenX - x, t + v.screenY - y]; };
    corner.addEventListener('pointermove', move);
    corner.addEventListener('pointerup', () => corner.removeEventListener('pointermove', move), { once: true });
  });
  document.body.prepend(h('div', { class: 'grab' }, h('span', {}, document.title), h('span', { class: 'grow' }),
    h('button', { class: 'tool', title: 'Lock. Clicks then go through it. Unlock with Ctrl+Shift+U in Steezorino.', 'aria-label': 'Lock the overlay', onclick: () => api.overlayLock() }, lineIcon('lock')),
    h('button', { class: 'tool', title: 'Close', 'aria-label': 'Close the overlay', onclick: () => api.popupClose() }, '×')));
  document.body.append(corner);
  const lock = (on) => document.body.classList.toggle('locked', on);
  api.onLocked(lock);
  lock(Boolean(locked));
}
// A change made in Settings: saved, applied, and drawn a moment later.
let redraw;
function changed() { save(); applySettings(); if (settingsWin) return; clearTimeout(redraw); redraw = setTimeout(render, 120); }
function restore(old) { const run = S().autorun; cfg.settings = old; if (run !== old.autorun) api.autorun(old.autorun); changed(); }

// The tabs sit at the top, at the bottom, or in a column on either side.
function placeTabs() {
  const where = dock ? 'Top' : S().tabLayout;
  document.body.dataset.tabs = where.toLowerCase();
  const home = where === 'Top' ? $('#bar') : $('#side');
  if ($('#tabs').parentElement === home) return;
  home.prepend($('#tabs'));
}

let statusTurn = 0;
const statusTold = new Map(); // chat key -> the turn in which it last changed
async function syncSources() {
  if (!dock && !popup && nameTabs()) { save(); drawTabs(); }
  // The tab on screen connects first.
  const tabs = [...cfg.tabs].sort((a, b) => (b.id === cfg.active) - (a.id === cfg.active));
  const all = new Map(tabs.flatMap((t) => t.splits.flatMap((s) => s.sources)).map((s) => [keyOf(s), s]));
  for (const k of [...history.keys(), ...status.keys()]) if (!all.has(k)) { history.delete(k); status.delete(k); statusTold.delete(k); }
  for (const k of [...pins.keys()]) if (!all.has(k)) pins.delete(k);
  // The answer can be older than news that came in while waiting for it.
  const asked = ++statusTurn;
  for (const st of await api.setSources([...all.values()])) if ((statusTold.get(st.key) || 0) < asked) status.set(st.key, st);
  views.forEach((v) => v.drawStatus?.());
}

/* ---------- highlights and ignores ---------- */
let hlRule = null;
let ignoreRule = null;
let nicks = new Map();
let filters = new Map();
function compileRules() {
  const words = (list) => (list.length
    ? new RegExp(`(?<![\\p{L}\\p{N}_])(?:${list.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\p{L}\\p{N}_])`, 'iu') : null);
  hlRule = words(S().highlights);
  ignoreRule = words(S().ignoreWords);
  nicks = new Map(S().nicknames.filter((x) => x?.name && x.nick).map((x) => [String(x.name).toLowerCase().replace(/^@/, ''), String(x.nick)]));
  filters = new Map(S().filters.filter((x) => x?.id).map((x) => [x.id, compileFilter(x.rules)]));
}
const shownName = (u) => (nicks.size && (nicks.get((u.login || '').toLowerCase()) || nicks.get((u.name || '').toLowerCase()))) || u.name;
const userKey = (m) => `${m.platform}:${(m.user?.login || m.user?.name || '').toLowerCase()}`;
const plain = (m) => m.parts.map((p) => (p.t === 'text' ? p.v : p.name)).join('');
const isIgnored = (m) => S().ignoreUsers.includes(userKey(m)) || (ignoreRule && ignoreRule.test(plain(m)));
const isHighlight = (m) => m.kind === 'chat' && !S().noHighlightUsers.includes(userKey(m)) && (S().highlightUsers.includes(userKey(m)) || Boolean(hlRule?.test(plain(m))));

let audio;
let lastPing = 0;
function ping(key) {
  if (S().muted.includes(key) || popup) return;
  if (!S().sound || (streamer() && S().streamerMute) || Date.now() - lastPing < 1500) return;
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
  const sort = new Set(); // chats that got older messages
  const have = new Map(); // chat key -> what it already shows, when a chat is given again
  const again = (m) => {
    if (!have.has(m.key)) have.set(m.key, new Set((history.get(m.key) || []).map((x) => x.id)));
    const ids = have.get(m.key);
    if (!m.id) return false;
    return ids.has(m.id) || !ids.add(m.id);
  };
  for (const { type, data } of batch) {
    if (type === 'status') {
      status.set(data.key, data);
      statusTold.set(data.key, statusTurn);
      views.forEach((v) => v.has?.(data.key) && v.drawStatus());
    } else if (type === 'message') {
      if (isIgnored(data) || ((data.replay || data.history) && again(data))) continue;
      data.hl = isHighlight(data);
      const list = history.get(data.key) || [];
      if (!history.has(data.key)) history.set(data.key, list);
      list.push(data);
      if (list.length > keep() * 1.2) list.splice(0, list.length - keep());
      if (data.hl) { mentions.push(data); mentions = mentions.slice(-KEEP); }
      if (data.hl && !data.history && !data.replay) ping(data.key);
      if (data.user?.name) seen(data.user);
      fresh.push(data);
    } else if (type === 'closed') {
      // No window shows this chat any more, so nothing of it is kept.
      if (!cfg.tabs.some((t) => t.splits.some((s) => s.sources.some((x) => keyOf(x) === data.key)))) for (const m of [history, status, statusTold, pins, rooms]) m.delete(data.key);
    } else if (type === 'sorted') {
      sort.add(data.key);
    } else if (type === 'room') {
      const r = rooms.get(data.key) || {};
      if (data.modes) r.modes = data.modes;
      if ('until' in data && data.userId === accounts[data.key.split(':')[0]]?.userId) r.until = data.until;
      rooms.set(data.key, r);
      if (data.modes) for (const v of views) if (v.has?.(data.key)) v.drawModes();
    } else if (type === 'pin') {
      if (data.pin) pins.set(data.key, data); else pins.delete(data.key);
      views.forEach((v) => v.has?.(data.key) && v.drawPins());
    } else if (type === 'remove') remove(data, fresh);
  }
  if (!fresh.length) { for (const v of views) if ([...sort].some((k) => v.has?.(k))) v.refill(true); return; }
  // Nothing is drawn while the window cannot be seen. It catches up when shown.
  if (document.hidden) stale = true; else for (const v of views) if (v.refill && [...sort].some((k) => v.has(k)) && v.log?.follow) v.refill(); else v.add(fresh);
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
      for (const m of list) if (!m.history && !m.replay && m.kind !== 'info' && keys.has(m.key) && !s.hidden.includes(m.key)) put(t.id, m.hl ? 'alert' : 'unread');
    }
  }
  if (list.some((m) => m.hl && !m.history && !m.replay)) put('mentions', 'alert');
  if (changed) drawTabs();
}

/* ---------- message drawing ---------- */
const colorCache = new Map();
const paper = () => theme === 'Light' || theme === 'White';
// The colors of people who wrote lately, for @names in other messages.
let people = new Map();
function seen(u) {
  people.set(u.name.toLowerCase(), u.color || '');
  if (people.size > 4000) people = new Map([...people].slice(-2000));
}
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
    if (!S().readable) return user.color;
    // On a white page it is the bright ones that get lost.
    light = paper() ? Math.min(light, hue > 40 && hue < 200 ? 30 : 42) : Math.max(light, hue > 215 && hue < 290 ? 72 : 60);
  } else {
    let n = 0;
    for (const c of src) n = (n * 31 + c.codePointAt(0)) >>> 0;
    hue = n % 360;
    if (paper()) light = hue > 40 && hue < 200 ? 30 : 42;
  }
  const out = `hsl(${hue} ${sat}% ${light}%)`;
  if (colorCache.size > 5000) colorCache.clear();
  colorCache.set(src, out);
  return out;
}

// Emote sites keep a still picture beside each moving one.
const still = (url) => url.replace(/(\/\dx)\.webp$/, '$1_static.webp').replace(/(emoticons\/v2\/[^/]+)\/default\//, '$1/static/').replace(/(betterttv\.net\/emote\/[^/]+)\/(\dx)$/, '$1/static/$2.webp');
const LINK = /\b((?:https?:\/\/|www\.)[^\s<>"]+[^\s<>".,!?;:)\]'])/gi;
const AT = /(?<![\p{L}\p{N}_@.])@([\p{L}\p{N}_-]{2,40})/gu;
// Names after an @ stand out, in the person's own color if they wrote lately.
function drawText(v) {
  if (!v.includes('@') || !(S().boldNames || S().colorNames)) return [v];
  const out = [];
  let pos = 0;
  for (const m of v.matchAll(AT)) {
    if (m.index > pos) out.push(v.slice(pos, m.index));
    const el = h('span', { class: 'at' }, m[0]);
    const color = S().colorNames && people.get(m[1].toLowerCase());
    if (color) el.style.color = nameColor({ color });
    out.push(el);
    pos = m.index + m[0].length;
  }
  out.push(v.slice(pos));
  return out;
}
const offNow = (p) => !S().emotes || (p.unlisted && !S().unlisted7tv) || (p.site && S().emotesOff.includes(`${p.site}-${p.all ? 'global' : 'channel'}`));
function drawParts(parts) {
  const out = [];
  parts.forEach((p, at) => {
    if (p.t === 'emote') {
      if (offNow(p) || !p.url) { out.push(p.name); return; }
      const full = p.url;
      const src = moving() ? full : still(full);
      const img = h('img', { class: `emo${p.over && S().zeroWidth ? ' over' : ''}`, alt: p.name, loading: 'lazy', decoding: 'async', src });
      img.emote = { name: p.name, url: full };
      // Emotes that never move may have no still version.
      img.addEventListener('error', () => { if (img.src !== full && src !== full) img.src = full; else img.replaceWith(p.name); });
      out.push(img);
      return;
    }
    if (S().tightEmotes && /^\s+$/.test(p.v) && parts[at - 1]?.t === 'emote' && parts[at + 1]?.t === 'emote') return;
    let pos = 0;
    for (const m of p.v.matchAll(LINK)) {
      out.push(...drawText(p.v.slice(pos, m.index)));
      const url = /^www/i.test(m[1]) ? `https://${m[1]}` : m[1];
      out.push(h('a', { href: url, title: url, onclick: (e) => { e.preventDefault(); if (!S().linksDouble) api.open(url); }, ondblclick: () => { if (S().linksDouble) api.open(url); } }, m[1]));
      pos = m.index + m[1].length;
    }
    out.push(...drawText(p.v.slice(pos)));
  });
  return out;
}
// While another window is in front, emotes can hold still.
function motion() {
  if (!S().movingFocused || !S().moving || S().light) return;
  const on = focused();
  for (const img of pages().flatMap((d) => [...d.querySelectorAll('.log .emo, .pin .emo, .card .emo')])) if (img.emote) { const src = on ? img.emote.url : still(img.emote.url); if (img.src !== src) img.src = src; }
}

// The larger pictures the emote sites keep. Kick has one size.
const large = (url) => url.replace(/(7tv\.app\/emote\/[^/]+)\/2x\./, '$1/4x.').replace(/(emoticons\/v2\/.*)\/2\.0$/, '$1/3.0').replace(/(betterttv\.net\/emote\/[^/]+)\/2x$/, '$1/3x').replace(/(frankerfacez\.com\/emote.*)\/2$/, '$1/4');

// Resting the pointer on an emote shows a larger picture, the name to type and
// where it comes from.
let tip = null;
function hideTip() { clearTimeout(tip?.wait); clearInterval(tip?.watch); tip?.el?.remove(); tip = null; }
const TIP = { Small: 48, Medium: 72, Large: 112, Huge: 168 };
let shift = false;
function showTip(img) {
  hideTip();
  if (S().emoteTip === "Don't show" || (S().emoteTip === 'Hold shift' && !shift)) return;
  const e = img.emote || img.badge;
  const doc = img.ownerDocument;
  const w = doc.defaultView;
  const mine = (tip = { img });
  mine.wait = setTimeout(() => {
    if (!img.isConnected) return hideTip();
    const shot = e.url ? h('img', { alt: '', src: large(e.url) }) : '';
    if (shot) {
      shot.style.height = `${TIP[S().tipSize] || 72}px`;
      shot.addEventListener('error', () => { if (shot.src !== e.url) shot.src = e.url; else shot.remove(); });
    }
    const about = h('div', { class: 'dim' });
    // Some emotes are laid over the one before them.
    const beside = (way) => { let x = img[way]; while (x?.nodeType === 3 && !x.data.trim()) x = x[way]; return x?.emote ? x : null; };
    const next = beside('nextSibling');
    const other = img.classList.contains('over') ? beside('previousSibling') : next?.classList.contains('over') ? next : null;
    const el = (mine.el = h('div', { class: 'tip', role: 'tooltip' }, shot, e.char ? h('div', { class: 'big' }, e.char) : '', h('b', {}, e.name), other ? h('div', { class: 'dim' }, `together with ${other.emote.name}`) : '', about));
    const place = () => {
      const at = img.getBoundingClientRect();
      const top = at.top - el.offsetHeight - 6;
      el.style.left = `${Math.max(4, Math.min(at.left + at.width / 2 - el.offsetWidth / 2, w.innerWidth - el.offsetWidth - 4))}px`;
      el.style.top = `${top >= 4 ? top : Math.min(at.bottom + 6, w.innerHeight - el.offsetHeight - 4)}px`;
    };
    const say = (i) => { about.replaceChildren(...[i.what, i.from && `from ${i.from}`, i.by && `by ${i.by}`].filter(Boolean).map((t) => h('div', {}, t))); place(); };
    doc.body.append(el);
    place();
    // Chat moves on under a pointer that is resting.
    mine.watch = setInterval(() => { if (!img.isConnected || !img.matches(':hover')) hideTip(); }, 200);
    if (img.badge) return;
    if (e.what) return say(e);
    const msg = img.closest('.m')?.msg || img.closest('.pin')?.msg;
    if (msg?.key) api.emoteAbout(msg.key, { name: e.name, url: e.url }).then((i) => { if (i && tip === mine) say(i); }).catch(() => {});
  }, 120);
}
const overTip = (e) => {
  shift = e.shiftKey;
  const img = e.target.closest?.('.emo, .pick, .badge');
  const head = !img && !e.target.closest?.('.icon') && e.target.closest?.('.head');
  if (head?.view) { under = null; if (tip?.img !== head) showStream(head); return; }
  if (img && img === tip?.img) return;
  under = img?.emote || img?.badge ? img : null;
  if (under) showTip(under); else hideTip();
};
document.addEventListener('pointerover', overTip);
document.addEventListener('pointerdown', (e) => { if (e.target.closest?.('.head')) hideTip(); }, true);

// What a live channel's line and card may show right now. kind: head or hover.
function streamFacts(src, kind) {
  const l = onAir[keyOf(src)];
  if (!l?.live) return null;
  const o = S();
  const can = (what) => o[`${kind}${what}`] && !(streamer() && o[`streamerNo${what}`]);
  const n = Number(l.viewers);
  const f = {
    title: can('Title') && l.title, category: can('Category') && l.category, uptime: can('Uptime') && l.since && uptime(l.since),
    viewers: can('Viewers') && l.viewers != null && `${n.toLocaleString()} viewer${n === 1 ? '' : 's'}`, picture: can('Picture') && /^https:/.test(l.picture || '') && l.picture,
  };
  return Object.values(f).some(Boolean) ? f : null;
}
// Rest the pointer on the bar above a chat: a card about its live channels.
function showStream(head) {
  hideTip();
  if ($('.menu')) return;
  const all = () => head.view.s.sources.map((src) => [src, streamFacts(src, 'hover')]).filter(([, f]) => f);
  if (!all().length) return;
  const mine = (tip = { img: head });
  mine.wait = setTimeout(() => {
    if (!head.isConnected || !head.matches(':hover')) return hideTip();
    const el = (mine.el = h('div', { class: 'tip stream', role: 'tooltip' }));
    const place = () => {
      const at = head.getBoundingClientRect();
      const top = at.bottom + 4;
      el.style.left = `${Math.max(4, Math.min(at.left + at.width / 2 - el.offsetWidth / 2, innerWidth - el.offsetWidth - 4))}px`;
      el.style.top = `${top + el.offsetHeight <= innerHeight - 4 ? top : Math.max(4, at.top - el.offsetHeight - 4)}px`;
    };
    let was = '';
    const draw = () => {
      const list = all();
      if (!list.length) return hideTip();
      const now = JSON.stringify(list);
      if (now === was) return;
      was = now;
      el.classList.toggle('many', list.length > 1);
      el.replaceChildren(...list.map(([src, f]) => {
        const shot = f.picture ? h('img', { alt: '', // Kick turns away an address with anything extra in it, and renews its own.
          src: f.picture.includes('?') ? f.picture : `${f.picture}?t=${Math.floor(Date.now() / 300_000)}` }) : '';
        if (shot) { shot.addEventListener('error', () => { shot.remove(); place(); }); shot.addEventListener('load', place); }
        const time = f.uptime ? `Live for ${f.uptime}${f.viewers ? ` with ${f.viewers}` : ''}` : f.viewers;
        return h('div', { class: 'one' }, shot, list.length > 1 ? h('div', { class: 'whose' }, platformMark(src, ''), label(src)) : '', f.title ? h('b', {}, f.title) : '', f.category ? h('div', { class: 'dim' }, f.category) : '', time ? h('div', { class: 'dim' }, time) : '');
      }));
      place();
    };
    document.body.append(el);
    draw();
    mine.watch = setInterval(() => { if (!head.isConnected || !head.matches(':hover') || $('.menu')) hideTip(); else draw(); }, 200);
  }, 250);
}
let under = null; // the emote or badge the pointer is on
document.addEventListener('keydown', (e) => { if (e.key === 'Shift' && !shift) { shift = true; if (under?.isConnected && S().emoteTip === 'Hold shift') showTip(under); } }, true);
document.addEventListener('keyup', (e) => { if (e.key === 'Shift') { shift = false; if (S().emoteTip === 'Hold shift') hideTip(); } }, true);
document.addEventListener('pointerleave', hideTip);
document.addEventListener('pointerdown', hideTip, true);

// The pin button on the message under the pointer, for the streamer and mods.
const asked = new Map(); // chat key -> { at, may }
async function mayMod(m) {
  if (!accounts[m.platform]?.name || !['twitch', 'kick'].includes(m.platform)) return false;
  const k = `${m.key} ${accounts[m.platform].userId}`;
  const old = asked.get(k);
  if (old && Date.now() - old.at < (old.may ? 30_000 : 4_000)) return old.may;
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
  el.append(svg('rect', { width: 16, height: 16, rx: 3, fill: icon[0] }));
  if (icon[1]) el.append(svg('path', { d: icon[1], fill: '#fff', 'fill-rule': 'evenodd' }));
  else { const o = svg('text', { x: 8, y: 11.4, 'text-anchor': 'middle', 'font-size': 9, 'font-weight': 800, fill: '#fff' }); o.textContent = title; el.append(o); }
  return el;
}
const noBadge = new Set();
const KIND = { staff: 'authority', verified: 'authority', host: 'channel', mod: 'channel', vip: 'channel', og: 'channel', bot: 'channel', sub: 'subscriber', founder: 'subscriber' };
const badgesOf = (u) => (u.badges || []).filter((b) => !S().badgesOff.length || !S().badgesOff.includes(KIND[b.type] || 'vanity')).map(drawBadge);
function drawBadge(b) {
  const plainOne = () => { const el = drawIcon(b); el.badge = { name: b.title }; return el; };
  if (!b.url || noBadge.has(b.url)) return plainOne();
  const img = h('img', { class: 'badge', alt: b.title, decoding: 'async', src: b.url });
  img.badge = { name: b.title, url: b.url };
  img.addEventListener('error', () => { noBadge.add(b.url); img.replaceWith(plainOne()); });
  return img;
}

// The message colors people can switch off one by one.
const COLORS = ['news', 'twitch-sub', 'kick', 'money', 'tiktok', 'streak', 'hl'];
// The color of a message's mark beside the scrollbar, or none.
function markOf(el) {
  const is = (c) => el.classList.contains(c);
  const on = (c) => !S().colorsOff.includes(c);
  // A message can fit more than one color. The first that is on is shown.
  if (is('hl') && on('hl')) return 'hl';
  if ((is('first') || is('notice')) && on('news')) return 'news';
  if ((is('streak') || is('raid')) && on('streak')) return 'streak';
  if ((is('bits') || is('from-youtube') || (is('from-kick') && is('gift'))) && on('money')) return 'money';
  if (is('from-kick') && is('sub') && on('kick')) return 'kick';
  if (is('from-tiktok') && !is('follow') && on('tiktok')) return 'tiktok';
  if (is('from-twitch') && is('sub') && on('twitch-sub')) return 'twitch-sub';
  return '';
}

let odd = false;
function drawMessage(m, tools) {
  if (m.kind === 'system') return h('div', { class: 'm sys' }, m.text);
  if (m.kind === 'info') {
    const el = h('div', { class: 'm sys' }, h('span', { class: 'time' }, S().timeFormat === 'Disable' ? '' : formatTime(m.ts, S().timeFormat)), platformMark(m), m.who ? h('b', {}, m.who) : '', m.text);
    el.msg = m;
    return el;
  }
  odd = !odd;
  const color = nameColor(m.user.color ? m.user : { ...m.user, color: people.get(String(m.user.name).toLowerCase()) || null });
  const name = () => {
    const b = h('button', { class: 'name', onclick: (e) => showCard(m, e) }, shownName(m.user));
    b.style.color = color;
    if (m.user.login && m.user.login.toLowerCase() !== m.user.name.toLowerCase()) b.title = `@${m.user.login}`;
    return b;
  };
  const el = h('div', { class: `m${odd ? ' odd' : ''}${m.hl ? ' hl' : ''}${m.gone ? ' gone' : ''}${m.history ? ' old' : ''}${m.first ? ' first' : ''}${m.kind === 'event' ? ` ev ${m.eventType} from-${m.platform}` : m.platform === 'twitch' && m.amount ? ' bits' : ''}` });
  el.msg = m;
  if (m.reply) {
    const to = h('span', { class: 'at' }, `@${m.reply.name}`);
    const color = people.get(String(m.reply.name).toLowerCase());
    if (color && S().colorNames) to.style.color = nameColor({ color });
    el.append(h('div', { class: 'reply' }, h('i', { class: 'bend' }), 'Replying to ', to, `: ${m.reply.text}`));
  }
  el.append(
    h('span', { class: 'time' }, S().timeFormat === 'Disable' ? '' : formatTime(m.ts, S().timeFormat)),
    platformMark(m),
  );
  if (tools === true) el.append(...modButtons(m));
  // Subs and watch streaks look like Chatterino's: what was written comes first,
  // and the news sits below it in gray.
  const soft = m.kind === 'event' && (m.eventType === 'streak' || (m.eventType === 'sub' && (m.platform === 'twitch' || m.platform === 'kick')));
  if (soft) {
    el.classList.add('soft', m.platform);
    if (!m.parts.length) { el.append(...eventText(m, name)); return el; }
  } else if (m.kind === 'event') {
    el.append(h('span', { class: 'evt' }, m.eventText));
    if (m.amount) el.append(h('span', { class: 'amt' }, m.amount));
    if (!m.parts.length) return el;
    el.append(h('br'));
  } else if (m.first) el.prepend(h('div', { class: 'first-tag' }, 'First message'));
  el.append(...badgesOf(m.user));
  const body = h('span', { class: `body${m.action ? ' act' : ''}` }, drawParts(m.parts));
  if (m.action) body.style.color = color;
  el.append(name(), m.action ? ' ' : ': ', body);
  if (m.kind === 'chat' && m.amount) el.append(h('span', { class: 'amt' }, m.amount));
  if (soft) el.append(h('div', { class: 'news' }, h('span', { class: 'time' }, S().timeFormat === 'Disable' ? '' : formatTime(m.ts, S().timeFormat)), ...eventText(m, name)));
  if (S().replyButton && canReply(m)) el.append(h('button', { class: 're', title: `Reply to ${m.user.name}`, 'aria-label': `Reply to ${m.user.name}`, onclick: (e) => { e.stopPropagation(); viewOf(el)?.setReply(m); } }, lineIcon('reply')));
  if (m.gone) shorten(el);
  return el;
}
// "Ann gifted a sub to Bob!" with both names in their own color.
function eventText(m, name) {
  let rest = m.eventText;
  const out = [];
  const news = (s) => { if (s) out.push(h('span', { class: 'said' }, s)); };
  if (m.user.name && rest.startsWith(m.user.name)) { out.push(name()); rest = rest.slice(m.user.name.length); }
  const at = m.to ? rest.lastIndexOf(m.to) : -1;
  if (at >= 0) {
    news(rest.slice(0, at));
    const who = h('b', {}, m.to);
    const color = people.get(m.to.toLowerCase());
    if (color && S().colorNames) who.style.color = nameColor({ color });
    out.push(who);
    rest = rest.slice(at + m.to.length);
  }
  news(rest);
  if (m.amount) out.push(h('span', { class: 'amt' }, m.amount));
  return out;
}
// The buttons of moderation mode: ban, delete, and timeouts like 10m.
const canTouch = (m) => m.kind === 'chat' && !m.gone && /^\d+$/.test(m.user.id || '') && !m.user.roles?.includes('host') && m.user.id !== accounts[m.platform]?.userId && asked.get(`${m.key} ${accounts[m.platform]?.userId}`)?.may;
function modButtons(m) {
  if (!canTouch(m)) return [];
  return S().modButtons.map((b) => {
    const minutes = parseLengths(b)[0];
    const [what, extra, title] = b === 'ban' ? ['ban', {}, `Ban ${m.user.name}`] : b === 'delete' ? ['delete', { messageId: m.id.slice(3) }, 'Delete this message'] : minutes ? ['timeout', { minutes }, `Time out ${m.user.name} for ${longLength(minutes)}`] : [];
    if (!what) return '';
    return h('button', { class: 'modbtn', title, 'aria-label': title, onclick: async (e) => {
      e.stopPropagation();
      const btn = e.currentTarget;
      const view = viewOf(btn);
      btn.disabled = true;
      const r = await api.moderate(m.key, what, { userId: m.user.id, ...extra }).catch(() => ({ ok: false, error: 'It did not go through. Try again.' }));
      btn.disabled = false;
      if (!r.ok) view?.say(`${PLATFORMS[m.platform].name}: ${r.error}`);
    } }, minutes ? shortLength(minutes) : lineIcon(what === 'ban' ? 'block' : 'trash'));
  });
}
const canReply = (m) => m.kind === 'chat' && !m.gone && Boolean(accounts[m.platform]?.name) && /^(tw|ki)-[\w-]{8,64}$/.test(m.id || '');
const viewOf = (el) => views.find((v) => v.log?.el?.contains(el));
// A deleted message is cut to the length chosen in Settings.
function shorten(el) {
  const max = S().deletedLimit;
  const body = $('.body', el);
  if (!max || !body || body.dataset.cut) return;
  const text = [...plain(el.msg)];
  if (text.length <= max) return;
  body.dataset.cut = '1';
  body.replaceChildren(`${text.slice(0, max).join('')}…`);
}

// Scrolling chat log. Follows new messages unless the user has scrolled up.
// Only the newest messages are drawn; `older` supplies the rest on the way up.
class Log {
  constructor(host, older) {
    this.older = older;
    this.el = h('div', { class: 'log', tabIndex: -1 });
    this.marks = h('div', { class: 'marks', 'aria-hidden': 'true' });
    this.more = h('button', { class: 'more', hidden: true, onclick: () => this.bottom() });
    host.append(h('div', { class: 'logbox' }, this.el, this.marks, this.more));
    this.follow = true;
    this.waiting = 0;
    this.holds = new Set(); // why the chat is standing still: 'hover', 'key'
    this.el.addEventListener('scroll', () => {
      const at = this.el.scrollHeight - this.el.scrollTop - this.el.clientHeight < 40;
      if (at) this.settle(); else if (this.el.scrollTop < this.lastTop) this.follow = false;
      this.lastTop = this.el.scrollTop;
      if (!this.follow && this.el.scrollTop < 400) this.showOlder();
    });
    this.el.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
    this.el.addEventListener('pointermove', () => this.hover());
    this.el.addEventListener('pointerleave', () => { clearTimeout(this.hoverTimer); this.hold('hover', false); });
    this.el.addEventListener('click', (e) => { if (S().maxLines && !e.target.closest('button, a')) e.target.closest('.m')?.classList.toggle('whole'); });
    // Late-loading emotes and window resizes must not break following.
    new ResizeObserver(() => { this.stickSoon(); this.markSoon(); }).observe(this.el);
    this.el.addEventListener('load', () => this.stickSoon(), true);
  }

  // One message that cannot be drawn must not take the rest down with it.
  draw(m) {
    try { return drawMessage(m, Boolean(this.tools)); } catch (e) { console.error('draw', e); const el = h('div', { hidden: true }); el.msg = m; return el; }
  }

  /* Standing still */
  hover() {
    const s = S().pauseHover;
    if (!s) return;
    this.hold('hover', true);
    clearTimeout(this.hoverTimer);
    if (s > 0) this.hoverTimer = setTimeout(() => this.hold('hover', false), s * 1000);
  }
  hold(why, on) {
    const was = this.holds.size;
    if (on) this.holds.add(why); else this.holds.delete(why);
    if (was && !this.holds.size && this.follow) { this.trim(); this.stick(); this.markSoon(); }
  }

  // Only steps in when the user wants something other than the normal wheel.
  wheel(e) {
    const { scrollSpeed: speed, smooth } = S();
    if (e.ctrlKey || e.shiftKey || !e.deltaY || (speed === 1 && smooth)) return;
    e.preventDefault();
    const step = e.deltaY * speed * (e.deltaMode === 1 ? 18 : e.deltaMode === 2 ? this.el.clientHeight : 1);
    const max = this.el.scrollHeight - this.el.clientHeight;
    const from = smooth && Date.now() - (this.wheelAt || 0) < 200 ? this.goal : this.el.scrollTop;
    this.wheelAt = Date.now();
    this.goal = Math.max(0, Math.min(max, from + step));
    if (step < 0) this.follow = false;
    this.el.scrollTo({ top: this.goal, behavior: smooth ? 'smooth' : 'instant' });
  }

  // Small lines beside the scrollbar where highlighted messages are.
  markSoon() { if (!S().hideMarks) this.markTimer ??= setTimeout(() => { this.markTimer = null; this.drawMarks(); }, 400); }
  drawMarks() {
    if (!this.el.isConnected || document.hidden) return;
    const all = this.el.querySelectorAll('.m.hl, .m.first, .m.ev, .m.bits');
    const total = this.el.scrollHeight;
    if (!all.length || S().hideMarks) { if (this.marks.childElementCount) this.marks.replaceChildren(); return; }
    this.marks.replaceChildren(...[...all].filter(markOf).map((m) => { const i = h('i', { class: `mark-${markOf(m)}` }); i.style.top = `${(m.offsetTop / total) * 100}%`; return i; }));
  }

  // A burst of loading emotes needs one adjustment per frame, not one each.
  stickSoon() {
    if (!this.follow || this.soon) return;
    this.soon = requestAnimationFrame(() => { this.soon = null; if (this.follow && !this.holds.size) this.stick(); });
  }
  showOlder() {
    const first = [...this.el.children].find((x) => x.msg)?.msg;
    if (!first || this.el.childElementCount > KEEP * 4) return;
    const shown = new Set([...this.el.children].map((x) => x.msg));
    const all = this.older();
    const add = all.slice(0, Math.max(0, all.indexOf(first))).filter((m) => !shown.has(m)).slice(-100);
    if (!add.length) return;
    const { scrollHeight, scrollTop } = this.el;
    this.el.prepend(...add.map((m) => this.draw(m)));
    this.el.scrollTop = this.lastTop = scrollTop + this.el.scrollHeight - scrollHeight;
    if (this.goal != null) this.goal += this.el.scrollHeight - scrollHeight;
    this.markSoon();
  }
  settle() { this.follow = true; this.waiting = 0; this.more.hidden = true; }
  // smooth: slide to a new message, unless there are too many to slide past.
  stick(smooth = false) {
    const far = this.el.scrollHeight - this.el.clientHeight - this.el.scrollTop;
    if (smooth && S().smoothNew && far < this.el.clientHeight) this.el.scrollTo({ top: this.el.scrollHeight, behavior: 'smooth' });
    else this.el.scrollTop = this.el.scrollHeight;
    this.lastTop = this.el.scrollTop;
  }
  bottom() { this.settle(); this.trim(); this.stick(); }
  trim(limit = live()) {
    const extra = this.el.childElementCount - limit;
    if (extra <= 0) return;
    const slide = S().smoothNew && this.follow && !this.holds.size;
    const before = slide && this.el.scrollHeight;
    const cut = document.createRange();
    cut.setStart(this.el, 0);
    cut.setEndBefore(this.el.children[extra]);
    cut.deleteContents();
    if (slide) this.el.scrollTop = this.lastTop = Math.max(0, this.el.scrollTop - (before - this.el.scrollHeight));
  }
  append(list) {
    if (!list.length) return;
    // More than fits would be drawn only to be removed again.
    this.el.append(...(this.follow && !this.holds.size ? list.slice(-live()) : list).map((m) => this.draw(m)));
    if (list.some((m) => m.hl || m.first || m.amount || m.kind === 'event') || this.marks.childElementCount) this.markSoon();
    if (this.follow) {
      if (this.holds.size) this.trim(KEEP * 4); else { this.trim(); this.stick(true); }
      return;
    }
    this.trim(KEEP * 4);
    this.waiting += list.length;
    this.more.textContent = `${this.waiting} new message${this.waiting === 1 ? '' : 's'}`;
    this.more.hidden = false;
  }
  reset(list) { this.el.replaceChildren(...list.slice(-live()).map((m) => this.draw(m))); this.settle(); this.stick(); this.markSoon(); }
  gone(hit) { for (const el of this.el.children) if (el.msg && hit(el.msg)) { el.classList.add('gone'); shorten(el); } }
  // Where the user stopped reading when they went to another program.
  leave() { $('.seen', this.el)?.classList.remove('seen'); this.el.lastElementChild?.classList.add('seen'); }
}

/* ---------- tabs ---------- */
let renaming = false;
const isLive = (t) => t.splits.some((s) => s.sources.some((x) => onAir[keyOf(x)]?.live));
// Without an answer for a channel its tab stays, so nothing goes missing.
const maybeLive = (t) => isLive(t) || !t.splits.some((s) => s.sources.length) || t.splits.some((s) => s.sources.some((x) => !onAir[keyOf(x)]));
// Who is signed in, beside the gear.
function drawWho() {
  const names = [...new Set(['twitch', 'kick'].map((p) => accounts[p]?.name).filter(Boolean).map((n) => n.toLowerCase()))];
  const el = $('#who');
  const hide = names.length && streamer() && S().streamerNoSecrets;
  el.textContent = hide ? 'Account' : accounts.twitch?.name || accounts.kick?.name || 'Sign in';
  el.title = hide ? 'Hidden by Streamer Mode' : names.length ? ['twitch', 'kick'].filter((p) => accounts[p]?.name).map((p) => `${PLATFORMS[p].name}: ${accounts[p].name}`).join('\n') : 'Sign in to Twitch or Kick to send messages';
}
const addTabBtn = $('#add-tab');
function drawTabs() {
  if (renaming) return;
  const kids = cfg.tabs.filter((t) => S().tabVisibility !== 'Only live tabs' || t.id === cfg.active || maybeLive(t)).map((t) => {
    const el = h('div', {
      class: `tab ${t.id === cfg.active ? 'on' : unread.get(t.id) || ''}${S().tabLive && isLive(t) ? ' live' : ''}`, role: 'tab', tabIndex: 0, draggable: !dock, title: dock ? '' : 'Double-click to rename',
      onclick: () => selectTab(t.id), ondblclick: () => dock || renameTab(t, el),
      oncontextmenu: (e) => { if (dock) return; e.preventDefault(); e.stopPropagation(); showMenu(e, [['Rename', () => renameTab(t, el)], ['Close tab', () => closeTab(t)]]); },
      onkeydown: (e) => { if (e.target === el && (e.key === 'Enter' || e.key === ' ')) selectTab(t.id); if (!dock && e.target === el && e.key === 'F2') renameTab(t, el); },
      ondragstart: (e) => e.dataTransfer.setData('app/tab', t.id),
      ondragover: (e) => { if (e.dataTransfer.types.includes('app/tab')) e.preventDefault(); },
      ondrop: (e) => { const id = e.dataTransfer.getData('app/tab'); if (id) { reorder(cfg.tabs, id, t.id); save(); drawTabs(); } },
    }, !dock && t.splits.some((x) => x.watching) ? h('i', { class: 'watch-tag', title: 'Watching now: this follows the stream open in your browser' }, lineIcon('live')) : null, h('span', {}, t.name),
    dock ? null : h('button', { class: 'x', title: 'Close tab', 'aria-label': `Close ${t.name}`, onclick: (e) => { e.stopPropagation(); closeTab(t); } }, '×'));
    return el;
  });
  if (S().highlightsTab) kids.push(h('button', {
    class: `tab fixed ${cfg.active === 'mentions' ? 'on' : unread.get('mentions') || ''}`, role: 'tab', onclick: () => selectTab('mentions'),
  }, 'Highlights'));
  $('#tabs').replaceChildren(...kids, addTabBtn);
}
function reorder(list, id, before) {
  const from = list.findIndex((x) => x.id === id);
  const to = list.findIndex((x) => x.id === before);
  if (from < 0 || to < 0) return;
  list.splice(to, 0, ...list.splice(from, 1));
}
function selectTab(id) { if (id === cfg.active) return; hideCard(); cfg.active = id; unread.delete(id); save(); render(); }
// A tab is named after its streamer when every chat in it has the same name.
// Otherwise it is "Tab 2". A name typed by hand always stays.
function nameTabs() {
  let changed = false;
  for (const t of cfg.tabs) {
    if (t.named) continue;
    const names = t.splits.flatMap((s) => s.sources).map((s) => s.as || s.channel.replace(/^@/, '')).filter((x) => !/^(video:|channel\/|UC[\w-]{22}$)/.test(x));
    const same = new Set(names.map((x) => x.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') || x));
    let name = names.length && same.size === 1 ? names.find((x) => /[A-Z]/.test(x)) || names[0] : '';
    if (!name) {
      if (/^Tab \d+$/.test(t.name)) continue;
      const used = new Set(cfg.tabs.filter((x) => x !== t).map((x) => x.name));
      let n = cfg.tabs.indexOf(t) + 1;
      while (used.has(`Tab ${n}`)) n++;
      name = `Tab ${n}`;
    }
    if (name !== t.name) { t.name = name; changed = true; }
  }
  return changed;
}
function addTab() { const t = blankTab(''); cfg.tabs.push(t); cfg.active = t.id; nameTabs(); save(); render(); }
function closeTab(t) {
  const has = t.splits.some((s) => s.sources.length);
  const go = () => {
    const i = cfg.tabs.indexOf(t);
    if (has) remember({ whole: t, at: i });
    cfg.tabs.splice(i, 1);
    if (!cfg.tabs.length) cfg.tabs.push(blankTab('Tab 1'));
    if (cfg.active === t.id) cfg.active = cfg.tabs[Math.max(0, i - 1)].id;
    save(); render(); syncSources();
  };
  has && S().askClose ? confirmBox(`Close "${t.name}"?`, 'Its splits and channels will be removed from Steezorino.', 'Close tab', go) : go();
}
function renameTab(t, el) {
  const input = h('input', { value: t.name, maxLength: 30, onclick: (e) => e.stopPropagation(), ondblclick: (e) => e.stopPropagation() });
  let done = false;
  renaming = true;
  const end = (ok) => { if (done) return; done = true; renaming = false; if (ok) { const v = input.value.trim(); if (v !== t.name) { t.named = Boolean(v); if (v) t.name = v; } nameTabs(); } save(); drawTabs(); };
  input.addEventListener('blur', () => end(true));
  input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') end(true); if (e.key === 'Escape') end(false); });
  el.draggable = false;
  el.replaceChildren(input);
  input.select();
}

/* ---------- splits ---------- */
function render() {
  if (cfg.active === 'mentions' && !S().highlightsTab) cfg.active = cfg.tabs[0].id;
  drawTabs();
  clearTimeout(redraw);
  const typing = views.find((v) => v.input && v.input === document.activeElement)?.s.id;
  for (const v of views) { v.closeTray?.(false); v.unmount?.(); }
  views = [];
  const host = $('#splits');
  host.replaceChildren();
  $('#add-split').hidden = cfg.active === 'mentions';
  if (popup === 'emotes') return emoteWindow(host);
  if (cfg.active === 'mentions') return drawMentions(host);
  const t = tab();
  t.layout = tidy(t.layout || { dir: 'row', kids: t.splits.map((x) => ({ id: x.id, size: x.size })) }, t.splits.map((x) => x.id));
  const build = (n) => {
    if (!n.kids) {
      const x = t.splits.find((y) => y.id === n.id);
      const v = new SplitView(x);
      v.el.style.flexGrow = n.size;
      views.push(v);
      return v.el;
    }
    const box = h('div', { class: `box ${n.dir === 'col' ? 'down' : 'across'}` });
    box.style.flexGrow = n.size;
    n.kids.forEach((k, i) => { if (i) box.append(grip(n.kids[i - 1], k, n.dir)); box.append(build(k)); });
    return box;
  };
  host.append(build(t.layout));
  for (const v of views) {
    v.ready();
    if (v.s.id === typing) v.input?.focus();
  }
  askHistory();
}

// Older Twitch messages come from a service run by someone else, so people are
// asked once before it is used.
function askHistory() {
  const wanted = !dock && !S().historyAsked && cfg.tabs.some((t) => t.splits.some((x) => x.sources.some((y) => y.platform === 'twitch')));
  const old = $('#ask');
  if (!wanted) return old?.remove();
  if (old) return;
  const answer = (yes) => { S().historyAsked = true; S().history = yes; if (yes) S().emptyStart = false; save(); $('#ask')?.remove(); if (yes) for (const k of status.keys()) if (k.startsWith('twitch:')) api.reconnect(k); };
  $('#mid').before(h('div', { id: 'ask', role: 'region', 'aria-label': 'Older messages' }, h('span', { class: 'grow' }, 'Show older messages when you open a Twitch chat? They come from a free service by another developer, which sees which channels you open. ', h('button', { class: 'link', onclick: () => api.open('https://recent-messages.robotty.de') }, 'About it')),
    h('button', { class: 'main', onclick: () => answer(true) }, 'Yes'), h('button', { class: 'alt-btn', onclick: () => answer(false) }, 'No')));
}

function drawMentions(host) {
  const el = h('section', { class: 'split mentions' });
  host.append(el);
  el.append(h('div', { class: 'head' }, h('span', { class: 'title' }, 'Highlights'), h('span', { class: 'grow' }),
    dock ? null : h('button', { class: 'ghost', onclick: () => showSettings('Highlights') }, 'Edit highlight words')));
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

// The line between two places. Dragging it gives one more room.
function grip(a, b, dir) {
  const el = h('div', { class: 'grip' });
  const tall = dir === 'col';
  const least = tall ? 90 : 180;
  el.addEventListener('pointerdown', (e) => {
    const [l, r] = [el.previousElementSibling, el.nextElementSibling];
    const len = (x) => (tall ? x.offsetHeight : x.offsetWidth);
    const at = (v) => (tall ? v.clientY : v.clientX);
    const total = len(l) + len(r);
    const sum = (a.size || 1) + (b.size || 1);
    const [x, w] = [at(e), len(l)];
    el.setPointerCapture(e.pointerId);
    const move = (v) => {
      const n = Math.max(Math.min(least, total / 2), Math.min(w + at(v) - x, total - Math.min(least, total / 2)));
      a.size = (n / total) * sum;
      b.size = sum - a.size;
      l.style.flexGrow = a.size;
      r.style.flexGrow = b.size;
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', () => { el.removeEventListener('pointermove', move); save(); }, { once: true });
  });
  return el;
}

const idsOf = (t) => t.splits.map((x) => x.id);
// A new empty split: at the end, or on one side of another.
function addSplit(target, side) {
  if (cfg.active === 'mentions') return;
  const t = tab();
  const fresh = blankTab('').splits[0];
  t.splits.push(fresh);
  t.layout = typeof target === 'string' ? arrange(t.layout, idsOf(t), fresh.id, target, side) : tidy(t.layout, idsOf(t));
  save(); render();
  views.find((v) => v.s === fresh)?.el.querySelector('input')?.focus();
}
function moveSplit(id, target, side) {
  const t = tab();
  if (id === target || !t?.splits.some((x) => x.id === id)) return;
  t.layout = arrange(t.layout, idsOf(t), id, target, side);
  save(); render();
}

/* Holding Ctrl and Alt: each split shows where a new one can go, and a handle
   to move it by. */
const SIDES = [['left', 'to the left'], ['right', 'to the right'], ['top', 'above'], ['bottom', 'below']];
function zones(split) {
  const el = h('div', { class: 'zones' }, SIDES.map(([side, where]) => h('button', { class: `zone ${side}`, title: `New split ${where}`, 'aria-label': `New split ${where}`, onclick: () => { splitting(false); addSplit(split.id, side); } }, h('i', {}, '+'))),
    h('div', { class: 'mover', draggable: true, title: 'Drag to move this split', ondragstart: (e) => dragSplit(e, split) }, lineIcon('move')));
  return el;
}
let dragged = null;
function dragSplit(e, split) {
  dragged = split.id;
  e.stopPropagation();
  e.dataTransfer.setData('app/split', split.id);
  e.dataTransfer.effectAllowed = 'move';
}
function splitting(on) { if (!dock) document.body.classList.toggle('splitting', on && cfg?.active !== 'mentions' && !$('#dlg').open); }
document.addEventListener('dragend', () => { dragged = null; splitting(false); for (const x of document.querySelectorAll('[data-drop]')) delete x.dataset.drop; });
for (const type of ['keydown', 'keyup']) document.addEventListener(type, (e) => splitting(e.ctrlKey && e.altKey && !e.shiftKey && !e.getModifierState('AltGraph')), true);
window.addEventListener('blur', () => { if (!dragged) splitting(false); });

// "Clip that" in the top bar: clips the split in use. On Kick this opens the
// stream, where C makes the clip.
function clipThat(e) {
  e.stopPropagation?.(); // the click would close the menu again
  const v = theView();
  if (!v?.s) return;
  const can = v.s.sources.filter((x) => x.platform === 'twitch' || x.platform === 'kick');
  if (!can.length) return v.say?.('Clips work on Twitch and Kick. Open one of those chats first.');
  const on = can.filter((x) => onAir[keyOf(x)]?.live);
  const list = on.length ? on : can;
  if (list.length === 1) return v.clip(list[0]);
  showMenu(e, list.map((x) => [`Clip ${label(x)} on ${PLATFORMS[x.platform].name}`, () => v.clip(x)]));
}
// A small box that says how the clip is going, and has its link once it is made.
let clipBox = null;
function clipCard(src, ...kids) {
  const el = h('div', { class: 'clip-card', role: 'status' }, h('div', { class: 'clip-top' }, platformMark(src, ''), h('b', {}, label(src)), h('span', { class: 'grow' }),
    h('button', { class: 'x', title: 'Close', 'aria-label': 'Close', onclick: () => el.remove() }, '×')), ...kids);
  clipBox?.remove();
  clipBox = el;
  document.body.append(el);
  return el;
}
let clipping = false;
async function makeClip(src, title = '') {
  if (src.platform === 'kick') {
    openChannel(src);
    clipCard(src, h('p', {}, h('b', {}, 'Your browser opened the stream on Kick.')), h('p', {}, 'Press C there to make the clip. Kick does not let other apps do it.'));
    return { ok: true };
  }
  if (clipping) return { ok: false };
  clipping = true;
  try {
    clipCard(src, h('p', { class: 'spin' }, 'Making your clip...'));
    const r = await api.command(keyOf(src), `/clip ${title}`.trim()).catch(() => ({ ok: false, error: 'It did not go through. Try again.' }));
    if (!r.ok) clipFailed(src, title, r); else clipMade(src, r);
    return r;
  } finally { clipping = false; }
}
function clipFailed(src, title, r) {
  const again = h('button', { class: 'alt-btn', onclick: () => makeClip(src, title) }, 'Try again');
  if (!r.settings) return clipCard(src, h('p', {}, h('b', {}, 'No clip was made.')), h('p', {}, r.error), h('div', { class: 'btns' }, again));
  // Not signed in, or Twitch was never asked for clips.
  if (dock) return clipCard(src, h('p', {}, h('b', {}, 'No clip was made.')), h('p', {}, 'Sign in to Twitch and allow commands in the Steezorino window first.'));
  if (!accounts.twitch?.name) return clipCard(src, h('p', {}, h('b', {}, 'Sign in to Twitch to make clips.')), h('div', { class: 'btns' }, h('button', { class: 'main', onclick: () => { clipBox?.remove(); showSettings('Accounts'); } }, 'Sign in')));
  const msg = h('div', { class: 'err' });
  const go = h('button', { class: 'main', onclick: async () => {
    go.disabled = true;
    go.textContent = 'Waiting for your browser';
    msg.replaceChildren();
    twitchMsg = msg;
    const done = await api.login('twitch').catch((e) => ({ ok: false, error: e.message }));
    if (done.ok) { if (msg.isConnected) makeClip(src, title); return; }
    go.disabled = false;
    go.textContent = 'Allow clips';
    msg.replaceChildren(done.error);
  } }, 'Allow clips');
  clipCard(src, h('p', {}, h('b', {}, 'Twitch needs your OK first.')), h('p', {}, 'You only do this once. Your browser opens, you approve it, and the clip is made.'), h('div', { class: 'btns' }, go), msg);
}
function clipMade(src, r) {
  const url = r.copy;
  const edit = r.links?.[0]?.[1];
  const how = h('p', { class: 'dim spin' }, 'Twitch is finishing the video. This takes a few seconds.');
  const link = h('input', { type: 'text', readOnly: true, value: url, 'aria-label': 'Clip link', onfocus: (e) => e.target.select() });
  const copy = h('button', { class: 'main', onclick: async () => { await api.copy(url); copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = 'Copy link'; }, 1800); } }, 'Copy link');
  const el = clipCard(src, h('p', {}, h('b', {}, 'Clip made!')), link, h('div', { class: 'btns' }, copy,
    edit && h('button', { class: 'alt-btn', onclick: () => api.open(edit) }, 'Edit clip'), h('button', { class: 'alt-btn', onclick: () => api.open(url) }, 'Watch')), how);
  api.clipReady?.(r.clip).catch(() => false).then((ready) => {
    if (!el.isConnected) return;
    how.classList.remove('spin');
    how.textContent = ready === true ? 'Ready to watch and share.' : 'Twitch has not finished it yet. If the link stays empty, make the clip again.';
  });
}
let lastView = null; // the split used last
const theView = () => views.find((x) => x.el?.contains(document.activeElement)) || views.find((x) => x.el?.matches(':hover')) || views.find((x) => x === lastView) || views[0];

/* What was closed last can be opened again */
const closed = [];
function reopen() {
  const last = closed.pop();
  if (!last) return;
  if (last.whole) { cfg.tabs.splice(Math.min(last.at, cfg.tabs.length), 0, last.whole); cfg.active = last.whole.id; }
  else {
    const t = cfg.tabs.find((x) => x.id === last.tab) || tab() || cfg.tabs[0];
    if (t.splits.length === 1 && !t.splits[0].sources.length) t.splits = [];
    t.splits.push(last.split);
    t.layout = tidy(t.id === last.tab ? last.layout : t.layout, idsOf(t));
    cfg.active = t.id;
  }
  save(); render(); syncSources();
}
function remember(x) { closed.push(structuredClone(x)); if (closed.length > 20) closed.shift(); }

const label = (s) => (s.channel.startsWith('video:') ? 'stream link' : s.channel);

class SplitView {
  constructor(split) {
    this.s = split;
    this.el = h('section', { class: 'split' });
    this.el.dataset.id = split.id;
    if (!dock) {
      const over = (e) => dragged && dragged !== split.id && e.dataTransfer.types.includes('app/split');
      this.el.addEventListener('dragover', (e) => { if (over(e)) { e.preventDefault(); this.el.dataset.drop = sideOf(this.el.getBoundingClientRect(), e.clientX, e.clientY); } });
      this.el.addEventListener('dragleave', (e) => { if (!this.el.contains(e.relatedTarget)) delete this.el.dataset.drop; });
      this.el.addEventListener('drop', (e) => { if (!over(e)) return; e.preventDefault(); const id = dragged; dragged = null; splitting(false); moveSplit(id, split.id, sideOf(this.el.getBoundingClientRect(), e.clientX, e.clientY)); });
      this.el.append(zones(split));
    }
    this.names = new Map();
    this.sent = [];
    this.leave = new Set(); // words the user put back after a fix
    this.picked = {}; // Kick emotes put in from the tray: name -> number
    if (!split.sources.length) return split.watching ? this.drawWaiting() : this.drawSetup();
    this.drawChat();
  }

  ready() { if (this.log) this.refill(); }
  has(key) { return this.s.sources.some((x) => keyOf(x) === key); }
  passes(m) { const f = this.s.filter && filters.get(this.s.filter); return !f || f({ ...m, platform: m.platform }, `${m.eventText || ''} ${plain(m)}`); }
  // Before this view is replaced: what was typed is kept for the next one.
  unmount() {
    clearInterval(this.tick);
    if (!this.input) return;
    if (this.input.value) drafts.set(this.s.id, this.input.value); else drafts.delete(this.s.id);
  }
  visible(m) {
    return this.has(m.key) && !this.s.hidden.includes(m.key) && (S().events || m.kind !== 'event')
      && !cleared.get(this.s.id)?.has(m) && !((m.history || m.replay) && m.ts <= this.s.clearedAt) && this.passes(m) && (!this.query || `${m.user.name} ${m.eventText || ''} ${plain(m)}`.toLowerCase().includes(this.query));
  }

  close() {
    const t = tab();
    // Closing the only split closes its tab.
    if (t.splits.length === 1) return closeTab(t);
    if (this.s.sources.length) remember({ split: this.s, tab: t.id, layout: t.layout });
    t.splits = t.splits.filter((x) => x !== this.s);
    save(); render(); syncSources();
  }

  drawSetup() {
    if (dock) { this.el.append(h('div', { class: 'setup dim' }, 'Add chats to this tab in the Steezorino window, and they show up here.')); return; }
    const many = tab().splits.length > 1;
    this.el.append(h('div', { class: 'setup' },
      h('h2', {}, 'Which chats go here?'),
      h('div', { class: 'dim' }, 'Fill in any you use. They merge into one feed. For two channels on one platform, put a comma between them.'),
      watchButton(this.s),
      channelForm(this.s, 'Open chat', many ? () => this.close() : null, 'Remove split')));
  }

  // Following the browser, but no stream was seen there yet.
  drawWaiting() {
    if (dock) { this.el.append(h('div', { class: 'setup dim' }, 'Open a Twitch or Kick stream in your browser, and its chat shows up here.')); return; }
    const linked = browser.linked;
    this.el.append(h('div', { class: 'setup' },
      h('h2', {}, 'Watching now'),
      h('p', {}, linked ? 'Open a Twitch or Kick stream in your browser. Its chat shows up here by itself.' : 'This needs the Steezorino browser extension. It takes about a minute to add.'),
      h('div', { class: 'btns' }, linked ? null : h('button', { class: 'main', onclick: () => showSettings('Browser extension') }, 'Add the extension'),
        h('button', { class: 'alt-btn', onclick: () => { this.s.watching = false; save(); render(); } }, 'Choose a channel instead'))));
  }

  drawChat() {
    const s = this.s;
    this.chips = h('div', { class: 'chips' });
    const head = h('div', {
      class: 'head', draggable: !dock, ondragstart: (e) => dragSplit(e, s),
    }, s.title ? h('span', { class: 'title' }, s.title) : null,
    s.watching && !dock ? h('span', { class: 'watch-tag', title: 'Watching now: this follows the stream open in your browser' }, lineIcon('live')) : null, this.chips, h('span', { class: 'grow' }),
    this.modes = h('span', { class: 'modes' }),
    this.pinBack = h('button', { class: 'icon small', hidden: true, title: 'Show the pinned message again', 'aria-label': 'Show the pinned message again', onclick: () => this.showPins() }, lineIcon('pin')),
    this.shield = h('button', { class: 'icon small', hidden: true, 'aria-pressed': false, title: 'Moderation mode', 'aria-label': 'Moderation mode', onclick: () => this.setModMode(!s.modMode) }, lineIcon('shield')),
    h('button', { class: 'icon small dots', title: 'Options for this split', 'aria-label': 'Options for this split', 'aria-haspopup': 'menu', onclick: (e) => { e.stopPropagation(); this.openMenu(e); } }, lineIcon('dots')),
    dock ? null : h('button', { class: 'icon small add', title: tipFor('newSplit', 'Add a split'), 'aria-label': 'Add a split', onclick: () => addSplit(s.id, 'right') }, '+'));
    head.view = this;
    head.addEventListener('contextmenu', (e) => { if (!e.target.closest('.chip')) { e.preventDefault(); e.stopPropagation(); this.openMenu(e, true); } });
    this.info = h('div', { class: 'infos' });
    this.notes = h('div', { class: 'notes' });
    this.finder = h('div', { class: 'find', hidden: true });
    this.pinBox = h('div', { class: 'pins' });
    this.el.append(head, this.info, this.notes, this.finder, this.pinBox);
    this.log = new Log(this.el, () => this.all());
    this.log.tools = s.modMode;
    this.send = h('div', { class: 'send' });
    this.el.append(this.send);
    this.drawStatus();
    this.drawSend();
    this.drawPins();
    this.drawLive();
    this.drawModes();
    this.checkMod();
    let n = 0;
    this.tick = setInterval(() => { this.drawWait(); if (++n % 60 === 0) this.drawLive(); if (n === 6 || n % 120 === 0) this.checkMod(); }, 500);
  }

  // What the chat allows right now: slow(30), follow(10m), sub, emote, unique.
  drawModes() {
    if (!this.modes) return;
    const many = this.s.sources.length > 1;
    this.modes.replaceChildren(...this.s.sources.flatMap((src) => {
      const text = roomText(rooms.get(keyOf(src))?.modes);
      if (!text) return [];
      return [h('button', { class: 'mode', title: `${PLATFORMS[src.platform].name}: ${text}`, onclick: (e) => { e.stopPropagation(); this.modeMenu(e, src); } }, many ? platformMark(src, '') : '', text)];
    }));
  }
  // Mods switch the modes from here.
  async modeMenu(e, src) {
    const at = { clientX: e.clientX, clientY: e.clientY };
    if (!await mayMod({ platform: src.platform, key: keyOf(src) })) return;
    if (src.platform === 'kick') return showMenu(at, [['Open Kick chat to change this', () => api.open(`https://kick.com/popout/${src.channel}/chat`)]]);
    const m = rooms.get(keyOf(src))?.modes || {};
    const flip = (on, name, more = '') => () => this.command(src, `/${name}${on ? ' off' : more}`);
    showMenu(at, [['Slow', flip(m.slow > 0, 'slow', ' 30'), { check: m.slow > 0 }], ['Followers only', flip(m.follow >= 0, 'followers'), { check: m.follow >= 0 }],
      ['Subscribers only', flip(m.subs, 'subscribers'), { check: Boolean(m.subs) }], ['Emote only', flip(m.emote, 'emoteonly'), { check: Boolean(m.emote) }], ['Unique chat', flip(m.unique, 'uniquechat'), { check: Boolean(m.unique) }]]);
  }

  /* Moderation mode */
  async checkMod() {
    const may = (await Promise.all(this.s.sources.map((x) => mayMod({ platform: x.platform, key: keyOf(x) })))).some(Boolean);
    if (!this.shield?.isConnected) return;
    this.shield.hidden = !may;
    if (this.s.modMode && may && !this.log.el.querySelector('.modbtn')) this.refill(true);
    this.shield.setAttribute('aria-pressed', Boolean(this.s.modMode));
  }
  async setModMode(on) {
    const may = (await Promise.all(this.s.sources.map((x) => mayMod({ platform: x.platform, key: keyOf(x) })))).some(Boolean);
    if (on && !may) return this.say('Moderation mode works where you are a mod or the streamer.');
    this.s.modMode = on;
    this.log.tools = on;
    save();
    this.shield.setAttribute('aria-pressed', on);
    this.refill();
  }

  /* The menu behind the three dots */
  // adds: the chats that can be added come first, for a right-click on the bar.
  openMenu(e, adds) {
    const s = this.s;
    const main = s.sources.filter((x) => x.platform === 'twitch' || x.platform === 'kick');
    const name = (x) => `${PLATFORMS[x.platform].name}: ${label(x)}`;
    // One chat: do it. Several: ask which.
    const each = (text, list, fn, key) => (!list.length ? null : list.length === 1 ? [text, () => fn(list[0]), { key }] : [text, null, { sub: list.map((x) => [name(x), () => fn(x)]) }]);
    const tick = (text, k, list) => {
      const flip = (x) => { const id = keyOf(x); S()[k] = S()[k].includes(id) ? S()[k].filter((y) => y !== id) : [...S()[k], id]; save(); };
      const on = (x) => S()[k].includes(keyOf(x));
      return !list.length ? null : list.length === 1 ? [text, () => flip(list[0]), { check: on(list[0]) }] : [text, null, { sub: list.map((x) => [name(x), () => flip(x), { check: on(x) }]) }];
    };
    const mine = !dock;
    showMenu(e, [
      ...(adds ? this.addItems() : []),
      mine && ['Change channel', () => editSplit(s), { key: 'change' }],
      mine && !adds && ['Add a chat', null, { sub: this.addItems().slice(0, -1) }],
      mine && ['Watching now', () => followBrowser(s, !s.watching), { check: Boolean(s.watching) }],
      mine && ['Close', () => this.close(), { key: 'closeSplit' }],
      popup && popup !== 'embed' && ['Close', () => api.popupClose()],
      popup === 'embed' && [`Show ${PLATFORMS[s.sources[0].platform].name}'s own chat`, () => window.parent.postMessage('steezorino:own-chat', '*')],
      '-',
      mine && ['Popup', () => this.popOut(false), { key: 'popup' }],
      mine && ['Popup overlay', () => this.popOut(true), { key: 'overlay' }],
      this.hiddenPins().length ? ['Show pinned message', () => this.showPins()] : null,
      ['Search', () => this.find(), { key: 'search' }],
      mine && ['Set filters', () => pickFilter(s)],
      '-',
      each('Open stream in browser', s.sources, openChannel),
      each('Open player in browser', main, (x) => api.open(x.platform === 'kick' ? `https://player.kick.com/${x.channel}` : `https://player.twitch.tv/?parent=twitch.tv&channel=${x.channel}`)),
      api.streamlink && each('Open in streamlink', main, async (x) => {
        const r = await api.streamlink(keyOf(x));
        this.say(r.ok ? `Opening ${label(x)} in streamlink.` : r.error, ...(r.missing ? [' ', h('button', { class: 'link', onclick: () => api.open('https://streamlink.github.io/install.html') }, 'Get streamlink')] : []));
      }),
      each('Create a clip', main, (x) => this.clip(x), 'clip'),
      '-',
      ['Reconnect', () => this.reconnect(), { key: 'reconnect' }],
      main.length ? ['Reload channel emotes', () => this.reload(false), { key: 'reload' }] : null,
      main.length ? ['Reload subscriber emotes', () => this.reload(true), { key: 'reload' }] : null,
      '-',
      mine && ['How to...', null, { sub: [
        ['move split', () => infoBox('Moving a split', 'Hold <Ctrl+Alt> and drag the arrows in the middle of a split onto another one. Let go near the side where you want it. You can also drag a split by the bar at its top.', 'move')],
        ['add/split', () => infoBox('Splitting', 'Hold <Ctrl+Alt> to add new splits. Click the + on the side where you want the new one.', 'add')],
        ['unlock an overlay', () => infoBox('Overlays', `A locked overlay lets clicks through to what is behind it. Press ${hotkey('overlayLock', S().hotkeys) || 'the hotkey you set'} in Steezorino to unlock it, and again to lock it.`)],
      ] }],
      '-',
      ['More', null, { sub: [
        ['Toggle moderation mode', () => this.setModMode(!s.modMode), { key: 'modMode' }],
        each('Subscribe', main, (x) => api.open(x.platform === 'kick' ? `https://kick.com/${x.channel}/subscribe` : `https://www.twitch.tv/subs/${x.channel}`)),
        mine && tick('Notify when live', 'notifyLive', main),
        mine && tick('Mute highlight sounds', 'muted', s.sources),
        '-',
        ['Clear chat', () => this.clear(), { key: 'clear' }],
      ] }],
    ]);
  }
  async popOut(overlay) {
    if (!this.s.sources.length) return;
    const r = await api.popup({ name: this.s.title, splits: [structuredClone(this.s)] }, overlay ? 'overlay' : 'window');
    if (!r.ok) this.say(r.error);
  }
  clip(src, title = '') { return makeClip(src, title); }
  reconnect() { for (const x of this.s.sources) api.reconnect(keyOf(x)); }
  // own: the emotes the user has from subs. Otherwise the channels' emotes.
  async reload(own) {
    if (!this.log) return;
    if (Date.now() - (this.reloadedAt || 0) < 3000) return;
    this.reloadedAt = Date.now();
    const list = this.s.sources.filter((x) => x.platform === 'twitch' || x.platform === 'kick');
    const r = await Promise.all(list.map((x) => api.emotesReload(keyOf(x), own).catch(() => ({ ok: false, error: 'It did not go through. Try again.' }))));
    this.emoteCache = null;
    const bad = r.find((x) => !x.ok);
    this.say(bad ? bad.error : own ? 'Your emotes are up to date.' : 'Channel emotes are up to date.');
  }
  // Empties this split only. New messages show as usual.
  clear() {
    empty(this.s);
    save();
    this.refill();
  }

  // One line per live channel with what was chosen under Advanced, Chat title.
  drawLive() {
    if (!this.info) return;
    const now = this.s.sources.map((x) => (onAir[keyOf(x)]?.live ? 1 : 0)).join();
    if (now !== this.wasLive) { this.wasLive = now; this.drawStatus(); }
    this.info.replaceChildren(...this.s.sources.flatMap((src) => {
      const f = streamFacts(src, 'head');
      const bits = f ? [f.uptime, f.viewers, f.category, f.title].filter(Boolean) : [];
      return bits.length ? [h('div', { class: 'info', title: bits.join('\n') }, platformMark(src, ''), bits.join('  ·  '))] : [];
    }));
  }

  drawStatus() {
    if (!this.chips) return;
    const words = { connected: 'Connected', connecting: 'Connecting', retrying: 'Reconnecting', offline: 'Not live', error: 'Problem' };
    this.chips.replaceChildren(...this.s.sources.map((src) => {
      const key = keyOf(src);
      const st = status.get(key) || { state: 'connecting' };
      const off = this.s.hidden.includes(key);
      const about = `${PLATFORMS[src.platform].name}: ${label(src)}\n${words[st.state]}\nClick to ${off ? 'show' : 'hide'} it. Right-click for more.`;
      return h('button', {
        class: `chip ${src.platform}${off ? ' off' : ''}`, 'aria-pressed': !off,
        // The card about the stream shows instead of this when there is one.
        title: this.s.sources.some((x) => streamFacts(x, 'hover')) ? '' : about, 'aria-label': about,
        oncontextmenu: (e) => this.chipMenu(e, src),
        onclick: () => { this.s.hidden = off ? this.s.hidden.filter((k) => k !== key) : [...this.s.hidden, key]; save(); this.drawStatus(); this.drawPins(); this.refill(); },
      }, h('span', { class: `dot ${st.state}` }), platformMark(src, ''), h('span', { class: 'who' }, label(src)), onAir[key]?.live ? h('span', { class: 'on-air' }, '(live)') : '');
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
    this.pinBack.hidden = !this.hiddenPins().length;
    const want = new Map(this.s.sources.map(keyOf).filter((k) => !this.s.hidden.includes(k)).map((k) => pins.get(k))
      .filter((p) => p && !closedPins.has(`${p.key}:${p.pin.id}`) && (!p.pin.until || p.pin.until > Date.now())).map((p) => [`${p.key}:${p.pin.id}`, p]));
    for (const el of [...this.pinBox.children]) if (!want.has(el.pinId)) this.dropPin(el); else want.delete(el.pinId);
    for (const [id, p] of want) {
      const { pin } = p;
      const m = { ...p, user: pin.user, parts: pin.parts, kind: 'chat', ts: Date.now() };
      const name = h('button', { class: 'name', onclick: (e) => showCard(m, e) }, shownName(pin.user));
      name.style.color = nameColor(pin.user);
      const el = h('div', { class: 'pin', role: 'note' }, h('div', { class: 'pin-in' }, h('div', { class: 'pin-body' },
        h('div', { class: 'pin-top' }, platformMark(m), h('span', {}, pin.by ? `Pinned by ${pin.by}` : 'Pinned message'), h('span', { class: 'grow' }),
          h('button', { class: 'x', title: 'Hide this pin', 'aria-label': 'Hide this pin', onclick: () => { closedPins.add(id); for (const v of views) v.drawPins?.(); } }, '×')),
        h('div', { class: 'pin-text' }, badgesOf(pin.user), name, ': ', drawParts(pin.parts)))));
      el.pinId = id;
      el.msg = m;
      this.pinBox.append(el);
      this.addUnpin(el, p);
      el.getBoundingClientRect(); // lets the closed state paint first, so it slides
      el.classList.add('open');
      if (pin.until) setTimeout(() => el.isConnected && this.drawPins(), Math.min(pin.until - Date.now() + 50, 2 ** 31 - 1));
    }
  }
  // Pins that are still up on the site but were closed here.
  hiddenPins() {
    return this.s.sources.map((x) => pins.get(keyOf(x))).filter((p) => p && closedPins.has(`${p.key}:${p.pin.id}`) && (!p.pin.until || p.pin.until > Date.now()));
  }
  showPins() {
    for (const p of this.hiddenPins()) closedPins.delete(`${p.key}:${p.pin.id}`);
    for (const v of views) v.drawPins?.();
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
      ...this.addItems(),
      dock ? null : [`Close ${p} chat (${label(src)})`, () => this.removeSource(src)],
      [off ? 'Show in this feed' : 'Hide from this feed', () => { this.s.hidden = off ? this.s.hidden.filter((k) => k !== key) : [...this.s.hidden, key]; save(); this.drawStatus(); this.drawPins(); this.refill(); }],
      ['Reconnect', () => api.reconnect(key)],
      [`Open on ${p}`, () => openChannel(src)],
    ].filter(Boolean));
  }

  // "Add his YouTube chat": the platforms this split does not show yet.
  addItems() {
    if (dock) return [];
    const have = new Set(this.s.sources.map((x) => x.platform));
    const rest = Object.keys(PLATFORMS).filter((p) => !have.has(p));
    return [...rest.map((p) => [`Add ${PLATFORMS[p].name} chat`, () => addChat(this.s, p)]), ['Add another channel', () => editSplit(this.s)], '-'];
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
  refill(keep = false) {
    if (keep && !this.log.follow) return;
    const all = this.all();
    this.log.reset(all);
    for (const m of all) if (m.user.name) this.names.set(m.user.name, m.ts);
  }

  add(list) {
    if (!this.log) return;
    const mine = list.filter((m) => this.visible(m));
    for (const m of mine) if (m.user.name) this.names.set(m.user.name, m.ts);
    if (this.names.size > 2000) this.names = new Map([...this.names].slice(-1000));
    this.log.append(mine);
  }
  gone(hit) { this.log?.gone(hit); }
  say(text, ...more) {
    if (!this.log) return; // an empty split has nowhere to say it
    const el = drawMessage({ kind: 'system', text });
    el.append(...more);
    this.log.el.append(el);
    if (this.log.follow) this.log.stick();
  }

  find() {
    if (!this.finder) return;
    const close = () => { this.finder.hidden = true; this.query = ''; this.refill(); };
    if (!this.finder.hidden) return close();
    const input = h('input', {
      type: 'text', class: 'grow', placeholder: 'Search names and messages',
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
    const left = drafts.get(this.s.id);
    const old = this.input ? { value: this.input.value, at: this.input.selectionStart, focus: document.activeElement === this.input } : left ? { value: left, at: left.length } : null;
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
      this.input = h('input', { type: 'text', maxLength: S().overflow === 'Prevent' ? 500 : 2000, placeholder: 'Send a message', 'aria-label': 'Message', spellcheck: S().spelling, onkeydown: (e) => this.key(e), oninput: (e) => { this.autofix(e); this.fit(); this.showCommands(); this.showEmotes(); }, onfocus: () => this.fit(), onblur: () => { this.hideCommands(); setTimeout(() => this.fit()); } });
      this.count = h('span', { class: 'count', hidden: true });
      this.wait = h('span', { class: 'count wait-for', hidden: true, title: 'Until you can write again' });
      kids.push(this.input, this.wait, this.count, h('button', { class: 'emo-btn', title: 'Emotes', 'aria-label': 'Emotes', 'aria-expanded': Boolean(this.tray), onclick: () => (this.tray ? this.closeTray() : this.openTray()) }, lineIcon('smile')));
    } else if (this.s.sources.some((x) => accounts[x.platform])) {
      kids.push(dock ? h('span', { class: 'hint' }, 'To send messages, sign in from the Steezorino window.') : h('span', { class: 'hint' }, 'Read-only. ', h('button', { class: 'link', onclick: () => showSettings('Accounts') }, 'Sign in to Twitch or Kick'), ' to send messages.'));
    } else kids.push(h('span', { class: 'hint' }, 'Reply on the platform:'));
    for (const src of pages) {
      kids.push(h('button', { class: 'ghost', title: `Reply on ${PLATFORMS[src.platform].name}: opens its chat in your browser`, 'aria-label': `Reply on ${PLATFORMS[src.platform].name}`, onclick: () => openPage(src) }, h('span', { class: 'wide' }, `Reply on ${PLATFORMS[src.platform].name}`), h('span', { class: 'narrow' }, platformMark(src, ''))));
    }
    this.send.replaceChildren(...kids);
    if (old && this.input) { this.input.value = old.value; if (old.focus) this.input.focus(); this.input.setSelectionRange(old.at, old.at); }
    this.fit();
    this.drawWait();
  }

  // Everything beside the message box that depends on what is in it.
  fit() {
    const el = this.input;
    if (!el) { this.send?.classList.remove('away'); return; }
    const n = [...el.value].length;
    const over = n > 500 && S().overflow === 'Highlight';
    el.classList.toggle('over', over);
    this.count.hidden = !(over || (S().showLength && n));
    this.count.classList.toggle('err', over);
    this.count.textContent = over ? `${500 - n}` : `${n}/500`;
    this.send.classList.toggle('away', !S().emptyInput && !n && document.activeElement !== el && !this.replyTo && !this.tray);
  }

  // How long until every chosen chat takes a message again.
  drawWait() {
    if (!this.wait) return;
    let until = 0;
    if (S().countdown) for (const src of this.sendTo()) {
      const k = keyOf(src);
      const r = rooms.get(k);
      if (!r) continue;
      until = Math.max(until, r.until || 0);
      if (r.modes?.slow && sentAt.has(k) && !asked.get(`${k} ${accounts[src.platform].userId}`)?.may) until = Math.max(until, sentAt.get(k) + r.modes.slow * 1000);
    }
    const s = Math.ceil((until - Date.now()) / 1000);
    this.wait.hidden = s <= 0;
    if (s > 0) this.wait.textContent = s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  }

  /* Replying */
  setReply(m) {
    this.dropReply();
    if (!this.input || !m || !canReply(m)) return;
    this.replyTo = m;
    this.replyBar = h('div', { class: 'replying' }, lineIcon('reply'), h('span', {}, `Replying to @${m.user.name}: ${plain(m)}`), h('button', { class: 'x', title: 'Do not reply (Esc)', 'aria-label': 'Do not reply', onclick: () => { this.dropReply(); this.input.focus(); } }, '×'));
    this.send.before(this.replyBar);
    this.fit();
    this.input.focus();
  }
  dropReply() { this.replyBar?.remove(); this.replyBar = this.replyTo = null; this.fit(); }
  mention(m) {
    if (!this.input) return;
    this.send.classList.remove('away');
    const el = this.input;
    const at = el.selectionStart ?? el.value.length;
    const left = el.value.slice(0, at);
    const add = `${left && !/\s$/.test(left) ? ' ' : ''}@${m.user.name}${!left.trim() && S().comma ? ',' : ''} `;
    if (el.value.length + add.length > el.maxLength) return;
    el.value = left + add + el.value.slice(at);
    el.focus();
    el.setSelectionRange(at + add.length, at + add.length);
    this.fit();
  }

  sendTo() { return this.s.sources.filter((x) => accounts[x.platform]?.name && !this.s.noSend.includes(keyOf(x))); }

  // The list that opens when a message starts with a slash.
  showCommands() {
    this.hideCommands();
    const m = /^\/([a-z]*)(\s?)/i.exec(this.input?.value || '');
    if (!m) return;
    const on = new Set(this.sendTo().map((x) => x.platform));
    const q = m[1].toLowerCase();
    const own = S().commands.filter((c) => /^\/[^\s]+$/.test(c.name || '') && c.text).map((c) => ({ name: c.name.slice(1), args: /\{\d\+?\}/.test(c.text) ? '...' : '', what: c.text, on: BOTH, own: true }));
    const all = [...own, ...COMMANDS.filter((c) => c.on.some((p) => on.has(p)))];
    const list = m[2] ? all.filter((c) => c.name.toLowerCase() === q) : all.filter((c) => c.name.toLowerCase().startsWith(q));
    if (!list.length) return;
    this.cmds = { list, i: 0, choose: !m[2] };
    this.cmds.el = h('div', { class: 'cmds', role: 'listbox', 'aria-label': 'Commands' },
      this.cmds.choose ? h('div', { class: 'tray-note' }, 'Most of these work where you are a mod or the streamer.') : null,
      list.map((c, i) => h('div', { class: 'cmd', role: 'option', 'aria-selected': this.cmds.choose && i === 0,
        // Keeps the text cursor in the message box.
        onpointerdown: (e) => { e.preventDefault(); if (this.cmds?.choose) this.pickCommand(c); } },
      h('div', {}, h('b', {}, `/${c.name}`), c.args ? h('span', { class: 'dim' }, ` ${c.args}`) : '', c.own ? h('span', { class: 'only' }, 'Yours') : c.on.length < on.size ? h('span', { class: 'only' }, `${PLATFORMS[c.on[0]].name} only`) : ''),
      h('div', { class: 'dim' }, c.what))));
    this.send.before(this.cmds.el);
    this.cmds.el.style.bottom = `${this.send.offsetHeight + 6}px`;
  }
  hideCommands() { this.cmds?.el.remove(); this.cmds = null; }
  // The list that opens after a colon and two letters.
  async showEmotes() {
    if (!S().colon || !S().emotes || this.cmds) return;
    const word = () => /(?:^|\s):([\p{L}\p{N}_]{2,30})$/u.exec(this.input?.value.slice(0, this.input.selectionStart) || '')?.[1];
    const q = word();
    if (!q) return;
    const list = await this.emoteItems();
    if (this.cmds || word() !== q || document.activeElement !== this.input) return;
    const found = rank(list, q, S().smartEmotes, (x) => x.n).slice(0, 12);
    if (!found.length) return;
    this.cmds = { list: found, i: 0, choose: true, emotes: q };
    this.cmds.el = h('div', { class: 'cmds emolist', role: 'listbox', 'aria-label': 'Emotes' }, found.map((x, i) => {
      const img = h('img', { alt: '', loading: 'lazy', src: moving() ? x.u : still(x.u) });
      img.addEventListener('error', () => { if (img.src !== x.u) img.src = x.u; else img.remove(); });
      return h('div', { class: 'cmd', role: 'option', 'aria-selected': i === 0, onpointerdown: (e) => { e.preventDefault(); this.pickCommand(x); } }, h('span', { class: 'pic' }, img), h('b', {}, x.n), h('span', { class: 'only' }, SITES[x.site]));
    }));
    this.send.before(this.cmds.el);
    this.cmds.el.style.bottom = `${this.send.offsetHeight + 6}px`;
  }
  // What this split can send, kept for a minute.
  async emoteItems() {
    if (!this.emoteCache || Date.now() - this.emoteCache.at > 60_000) {
      const from = this.sendTo();
      this.emoteCache = { at: Date.now(), got: Promise.all(from.map((x) => api.emoteList(keyOf(x)).catch(() => []))).then((all) => {
        const names = new Set();
        return all.flat().flatMap((g) => g.items.map((x) => ({ ...x, site: g.site }))).filter((x) => !x.lock && !names.has(x.n) && names.add(x.n));
      }) };
    }
    return this.emoteCache.got;
  }
  pickCommand(c) {
    if (c.n) {
      const el = this.input;
      const at = el.selectionStart;
      const from = at - (this.cmds?.emotes.length || 0) - 1;
      this.hideCommands();
      el.setRangeText('', from, at, 'end');
      this.insert(c);
      this.fit();
      return;
    }
    this.input.value = `/${c.name}${c.args ? ' ' : ''}`; this.showCommands(); }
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
    if (e.key === 'Tab' || (e.key === 'Enter' && !(c.i === 0 && c.list[0].name?.toLowerCase() === this.input.value.slice(1).trim().toLowerCase()))) { this.pickCommand(c.list[c.i]); return true; }
    return false;
  }

  // Runs a slash command on one platform and says what came of it.
  async command(src, text) {
    if (src.platform === 'twitch' && /^\/(create)?clip(\s|$)/i.test(text)) return this.clip(src, text.replace(/^\/\w+\s*/, ''));
    const r = await api.command(keyOf(src), text).catch(() => ({ ok: false, error: 'It did not go through. Try again.' }));
    const name = PLATFORMS[src.platform].name;
    const link = r.settings && !dock ? h('button', { class: 'link', onclick: () => showSettings('Accounts') }, 'Open Settings')
      : r.page ? h('button', { class: 'link', onclick: () => api.open(`https://kick.com/popout/${src.channel}/chat`) }, 'Open Kick chat') : null;
    const more = [link, r.stream && h('button', { class: 'link', onclick: () => openChannel(src) }, 'Open stream'), ...(r.links || []).map(([t, url]) => h('button', { class: 'link', onclick: () => api.open(url) }, t)),
      r.copy && h('button', { class: 'link', onclick: async (e) => { const b = e.currentTarget; await api.copy(r.copy); b.textContent = 'Copied'; } }, 'Copy link')].filter(Boolean);
    if (r.ok ? r.done : r.error) this.say(`${name}: ${r.ok ? r.done : r.error}`, ...more.flatMap((x) => [' ', x]));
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
    if (S().emotePopup && !dock) { api.popup({ name: 'Emotes', splits: [structuredClone(this.s)] }, 'emotes'); return; }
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
    this.fit();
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
    // Ctrl and the arrows walk through the messages to reply to.
    if (e.ctrlKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      const all = [...this.log.el.children].map((x) => x.msg).filter((m) => m && canReply(m));
      const at = this.replyTo ? all.indexOf(this.replyTo) : all.length;
      const next = all[(at < 0 ? all.length : at) + (e.key === 'ArrowUp' ? -1 : 1)];
      if (next) this.setReply(next); else if (e.key === 'ArrowDown') this.dropReply();
      return;
    }
    if (e.key === 'Escape' && this.replyTo) { e.preventDefault(); e.stopPropagation(); this.dropReply(); return; }
    if (e.key === 'Enter') {
      const typed = el.value.trim();
      if (!typed) return;
      const text = expandCommand(typed, S().commands) ?? typed;
      if (!text) return;
      const reply = this.replyTo;
      const to = reply ? this.s.sources.filter((x) => keyOf(x) === reply.key) : this.sendTo();
      if (!to.length) return this.say('Turn on at least one platform beside the message box.');
      const n = [...text].length;
      if (n > 500) return this.say(`That message is ${n - 500} character${n === 501 ? '' : 's'} too long. The most is 500.`);
      if (!e.ctrlKey) el.value = ''; // with Ctrl the text stays, to send it again
      this.hideCommands();
      this.sent.push(typed);
      if (this.sent.length > 200) this.sent = this.sent.slice(-100);
      this.at = this.sent.length;
      this.fit();
      // Typing goes on in whatever box is there when the answer comes.
      const giveBack = () => { if (this.input && !this.input.value) { this.input.value = typed; this.fit(); } };
      if (/^\/(?!me(\s|$))[a-z0-9]+(\s|$)/i.test(text)) {
        const got = await Promise.all(to.map((x) => this.command(x, text)));
        if (got.every((r) => !r.ok)) giveBack();
        return;
      }
      this.dropReply();
      const res = await Promise.all(to.map((x) => api.send(keyOf(x), text, this.picked, reply?.id.slice(3)).catch(() => ({ ok: false, error: 'It did not go through. Try again.' }))));
      res.forEach((r, i) => {
        if (!r.ok) return this.say(`${PLATFORMS[to[i].platform].name} did not send "${text}": ${r.error}`);
        for (const n of r.missed || []) {
          const k = `${to[i].platform} ${n}`;
          if (wordsTold.has(k)) continue; // once is enough
          wordsTold.add(k);
          this.say(`${PLATFORMS[to[i].platform].name} has no "${n}" emote you can use, so it shows as a word there. Add it to your 7TV set to use it on both.`);
        }
        sentAt.set(keyOf(to[i]), Date.now());
        mayMod({ platform: to[i].platform, key: keyOf(to[i]) }); // mods do not have to wait
      });
      this.drawWait();
      if (res.every((r) => !r.ok)) giveBack();
      else if (S().pulse) { const box = this.input; box?.classList.remove('pulse'); void box?.offsetWidth; box?.classList.add('pulse'); }
    } else if (e.key === 'ArrowUp' && this.sent.length) {
      e.preventDefault();
      this.at = Math.max(0, (this.at ?? this.sent.length) - 1);
      el.value = this.sent[this.at];
      this.fit();
    } else if (e.key === 'ArrowDown' && this.at != null) {
      e.preventDefault();
      this.at = Math.min(this.sent.length, this.at + 1);
      el.value = this.sent[this.at] || '';
      this.fit();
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
      const people = [...this.names].sort((a, b) => b[1] - a[1]).map(([n]) => n).filter((n) => n.toLowerCase().startsWith(q)).map((n) => `@${n}${S().comma && !before.slice(0, -word.length).trim() ? ',' : ''}`);
      let emotes = [];
      if (!at) {
        const lists = await Promise.all(this.s.sources.filter((x) => accounts[x.platform]?.name).map((x) => api.emoteNames(keyOf(x))));
        const all = [...new Set(lists.flat())];
        emotes = S().smartEmotes ? rank(all, word, true) : all.filter((n) => n.toLowerCase().startsWith(q));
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

const ZOOMS = [0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.2, 1.4, 1.6, 1.8, 2, 2.33, 2.66, 3, 3.5, 4];

/* ---------- commands ---------- */
const BOTH = ['twitch', 'kick'];
const T = ['twitch'];
const COMMANDS = [
  ['clear', '', 'Clears the chat. On Kick it deletes the latest messages', BOTH],
  ['clip', 'title', 'Makes a clip of the last 30 seconds. Anyone the streamer allows', T],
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

/* ---------- emote picker ---------- */
const SITES = { '7tv': '7TV', twitch: 'Twitch', kick: 'Kick', bttv: 'BTTV', ffz: 'FFZ', emoji: 'Emoji' };
const SITE = { bttv: 'BetterTTV', ffz: 'FrankerFaceZ', '7tv': '7TV', twitch: 'Twitch', kick: 'Kick' };
const TABS = { subs: 'Subs', channel: 'Channel', global: 'Global', emojis: 'Emojis', recent: 'Recent' };
let emoji = null; // loaded the first time it is needed
const loadEmoji = async () => { emoji ??= (await import('./emoji.js')).default.map(([title, all]) => ({ site: 'emoji', tab: 'emojis', title, items: all.map(([n, name]) => ({ n, name, site: 'emoji' })) })); };
class Tray {
  // host: fills this instead of opening over the split.
  constructor(view, host) {
    this.v = view;
    this.groups = null;
    this.tabs = h('div', { class: 'tray-tabs', role: 'tablist' });
    this.search = h('input', { type: 'text', placeholder: 'Search all emotes...', 'aria-label': 'Search all emotes', spellcheck: false,
      oninput: () => this.draw(), onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); $('.pick:not(:disabled)', this.list)?.click(); } } });
    this.list = h('div', { class: 'tray-list', onscroll: () => this.more() });
    this.el = h('div', { class: `tray${host ? ' full' : ''}`, role: 'dialog', 'aria-label': 'Emotes' },
      host ? null : h('div', { class: 'tray-head' }, `Emotes in ${[...new Set(view.s.sources.map(label))].map((x) => `#${x}`).join(', ')}`, h('span', { class: 'grow' }), h('button', { class: 'x', title: 'Close (Esc)', 'aria-label': 'Close emotes', onclick: () => view.closeTray() }, '×')),
      this.search, this.tabs, this.list);
    this.el.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); view.closeTray(); } });
    if (host) host.append(this.el);
    else {
      this.away = (e) => { if (!this.el.contains(e.target) && !e.target.closest?.('.send')) view.closeTray(false); };
      document.addEventListener('pointerdown', this.away, true);
      view.send.before(this.el);
      this.el.style.bottom = `${view.send.offsetHeight + 6}px`;
    }
    this.draw();
    this.search.focus();
    this.load();
  }
  close() { if (this.away) document.removeEventListener('pointerdown', this.away, true); this.el.remove(); }

  async load() {
    this.from = this.v.s.sources.filter((x) => x.platform === 'twitch' || x.platform === 'kick');
    const got = await Promise.all(this.from.map((x) => api.emoteList(keyOf(x)).catch(() => [])));
    if (!this.el.isConnected) return;
    // The global sets come with every chat but belong here once.
    const seen = new Set();
    const rank = (g) => ['bttv', 'ffz', '7tv', 'twitch', 'kick'].indexOf(g.site);
    this.groups = got.flat().filter((g) => { const k = `${g.site}|${g.tab}|${g.title}|${g.items[0]?.u}`; if (seen.has(k)) return false; seen.add(k); return true; })
      .map((g, i) => [g, i]).sort(([a, i], [b, j]) => (a.tab === 'subs' && b.tab === 'subs' ? i - j : rank(a) - rank(b) || i - j)).map(([g]) => g);
    for (const g of this.groups) for (const e of g.items) e.site = g.site;
    this.draw();
  }

  // What stands above a group: who made it, and whose it is where that is not clear.
  heading(g) {
    const name = g.title.replace(/ \(your channel\)$/, '');
    if (g.site === 'emoji' || g.tab === 'recent') return g.title;
    if (g.tab === 'global' || g.tab === 'emojis') return SITE[g.site];
    if (g.tab === 'channel') return this.from.length > 1 ? `${SITE[g.site]} (${name})` : SITE[g.site];
    return new Set(this.from.map((x) => x.platform)).size > 1 ? `${name} (${SITE[g.site]})` : name;
  }

  recent() {
    const all = new Map((this.groups || []).flatMap((g) => g.items).filter((e) => !e.lock).map((e) => [`${e.site}|${e.n}`, e]));
    return (cfg.recentEmotes || []).map((x) => (x.site === 'emoji' ? { ...x, name: x.n } : all.get(`${x.site}|${x.n}`))).filter(Boolean);
  }

  draw() {
    const recent = this.recent();
    const show = Object.keys(TABS).filter((t) => t !== 'recent' || recent.length);
    const q = this.search.value.trim().toLowerCase();
    let on = this.on || cfg.emoteTab || 'channel';
    if (!show.includes(on)) on = 'channel';
    this.tabs.replaceChildren(...show.map((t) => h('button', { role: 'tab', class: `tray-tab ${t}`, 'aria-selected': !q && t === on,
      onclick: () => { this.on = cfg.emoteTab = t; this.search.value = ''; save(); this.draw(); } }, TABS[t])));
    this.list.scrollTop = 0;
    if ((q || on === 'emojis') && !emoji) loadEmoji().then(() => { if (this.el.isConnected) this.draw(); });
    if (!this.groups && on !== 'emojis') { this.queue = []; this.list.replaceChildren(h('div', { class: 'tray-note' }, 'Loading emotes...')); return; }

    const every = [...(this.groups || []), ...(emoji || [])];
    let groups;
    if (q) {
      const fits = (e) => (e.name || e.n).toLowerCase().includes(q);
      groups = every.map((g) => ({ ...g, note: null, items: g.items.filter(fits) })).filter((g) => g.items.length);
      for (const g of groups) if (g.site !== 'emoji') g.items.sort((a, b) => b.n.toLowerCase().startsWith(q) - a.n.toLowerCase().startsWith(q));
    } else groups = on === 'recent' ? [{ title: 'Recently used', tab: 'recent', items: recent }] : every.filter((g) => g.tab === on);
    this.list.replaceChildren(...this.notes(q, on, groups), !q && on === 'subs' && !dock && accounts.kick.name && this.from.some((x) => x.platform === 'kick') ? this.addSub() : '');
    this.queue = groups.flatMap((g) => (g.items.length || g.hint ? [{ title: this.heading(g), of: g, hint: q ? null : g.hint, added: g.added }, ...g.items] : []));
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
    const settings = (text) => (dock ? `${text} in the Steezorino window` : h('button', { class: 'link', onclick: () => { this.v.closeTray(false); showSettings('Accounts'); } }, text));
    if (q) return groups.length ? [] : [say(`No emotes match "${this.search.value.trim()}".`)];
    const out = [];
    const note = (n) => groups.find((g) => g.note === n);
    if (note('signin')) out.push(say(settings('Sign in to Twitch'), ' to use your Twitch emotes.'));
    if (note('scope')) out.push(say(settings('Allow Twitch emotes'), ' to add the ones you get from subs and follows.'));
    if (note('failed')) out.push(say(`${SITE[note('failed').site]} did not send its emote list. Close this and open it again to retry.`));
    // A platform's own emotes are only words on the other one.
    const to = this.v.s.sources.filter((x) => accounts[x.platform]?.name && !(this.v.s.noSend || []).includes(keyOf(x))).map((x) => x.platform);
    if (to.includes('twitch') && to.includes('kick') && groups.some((g) => (g.site === 'twitch' || g.site === 'kick') && g.items.length)) out.push(say('One that Twitch and Kick both have works on both. One that only one of them has is a word on the other.'));
    if (!out.length && !groups.some((g) => g.items.length) && on !== 'emojis') out.push(say(on === 'subs' ? 'No sub emotes here yet.' : this.from.length ? 'No emotes here right now.' : 'Emotes work in Twitch and Kick chats.'));
    return out;
  }

  // Large channels have a thousand emotes or more, so they are drawn as they
  // are scrolled to.
  more() {
    while (this.queue?.length && this.list.scrollTop + this.list.clientHeight * 2 > this.list.scrollHeight - 200) {
      for (const x of this.queue.splice(0, 60)) {
        if (x.of) {
          this.group = x.of;
          this.grid = h('div', { class: 'tray-grid' });
          this.list.append(h('h4', {}, x.title, x.added && !dock ? h('button', { class: 'link', onclick: () => { cfg.kickSubs = cfg.kickSubs.filter((c) => c !== x.added); save(); this.load(); } }, 'Remove') : null), x.hint ? h('div', { class: 'tray-note' }, x.hint) : '', this.grid);
          continue;
        }
        this.grid.append(this.button(x));
      }
    }
  }
  button(x) {
    const g = this.group;
    const props = { class: `pick${x.lock ? ' lock' : ''}`, disabled: x.lock, 'aria-label': x.name || x.n, onclick: () => this.v.insert(x) };
    if (x.site === 'emoji') { const b = h('button', { ...props, class: 'pick emoji' }, x.n); b.emote = { name: x.name || x.n, char: x.n, what: 'Emoji' }; return b; }
    const img = h('img', { alt: x.n, loading: 'lazy', decoding: 'async', draggable: false, src: moving() ? x.u : still(x.u) });
    img.addEventListener('error', () => { if (img.src !== x.u) img.src = x.u; else img.replaceWith(h('span', { class: 'pick-name' }, x.n)); });
    const b = h('button', { ...props, ...(x.lock ? { title: `${x.n}\nSubscribers only` } : {}) }, img);
    const own = g.title.replace(/ \(your channel\)$/, '');
    b.emote = { name: x.n, url: x.u, ...(g.tab === 'global' || g.tab === 'emojis' ? { what: `${SITE[x.site]} global emote` } : g.tab === 'recent' ? { what: `${SITE[x.site]} emote` } : { what: g.tab === 'subs' ? 'Sub emote' : `${SITE[x.site]} channel emote`, from: own }) };
    return b;
  }
}
// The picker in a window of its own. What is clicked goes to the main window.
function emoteWindow(host) {
  const s = own[0].splits[0];
  document.title = `Emotes in ${s.sources.map((x) => `#${label(x)}`).join(', ')}`;
  host.replaceChildren();
  views = [];
  new Tray({ s, insert: (x) => api.emotePick({ site: x.site, n: x.n, id: x.id }), closeTray: () => api.popupClose() }, host);
}

function openChannel(src) {
  if (src.platform === 'twitch') return api.open(`https://www.twitch.tv/${src.channel}`);
  if (src.platform === 'kick') return api.open(`https://kick.com/${src.channel}`);
  openPage(src);
}

// Menu at the pointer. Closes on any click, Escape or loss of focus.
// items: [text, action, { key: hotkey id, check, sub: more items }], '-' for a line.
function showMenu(e, items) {
  hideMenu();
  const box = e.currentTarget?.getBoundingClientRect?.();
  const el = menuOf(items);
  el.id = 'menu';
  document.body.append(el);
  putMenu(el, e.clientX || box?.left || 0, e.clientY || box?.bottom || 0);
  menuItems(el)[0]?.focus();
}
const menuItems = (el) => [...el.children].filter((x) => x.matches('button'));
function putMenu(el, x, y) {
  el.style.left = `${Math.max(4, Math.min(x, innerWidth - el.offsetWidth - 4))}px`;
  el.style.top = `${Math.max(4, Math.min(y, innerHeight - el.offsetHeight - 4))}px`;
}
function menuOf(items) {
  // No line at an end, and never two together.
  const list = items.filter(Boolean).filter((x, i, a) => x !== '-' || (i && i < a.length - 1 && a[i - 1] !== '-'));
  const el = h('div', { class: 'menu', role: 'menu' });
  const shut = () => { el.querySelectorAll('.menu').forEach((x) => x.remove()); el.querySelectorAll('[aria-expanded=true]').forEach((x) => x.setAttribute('aria-expanded', false)); };
  for (const item of list) {
    if (item === '-') { el.append(h('hr')); continue; }
    const [text, fn, { key, check, sub } = {}] = item;
    const keys = key && hotkey(key, S().hotkeys);
    const show = (focus) => {
      if (b.getAttribute('aria-expanded') !== 'true') {
        shut();
        const next = menuOf(sub);
        el.append(next);
        b.setAttribute('aria-expanded', true);
        const at = b.getBoundingClientRect();
        // To the right, or to the left where there is no room.
        const right = at.right - 3 + next.offsetWidth <= innerWidth - 4;
        putMenu(next, right ? at.right - 3 : Math.max(4, at.left + 3 - next.offsetWidth), at.top - 4);
      }
      if (focus) menuItems($('.menu', el))[0]?.focus();
    };
    const b = h('button', { role: check == null ? 'menuitem' : 'menuitemcheckbox', ...(check == null ? {} : { 'aria-checked': check }), ...(sub ? { 'aria-haspopup': 'menu', 'aria-expanded': false } : {}),
      onclick: (e) => { e.stopPropagation(); if (sub) return show(false); hideMenu(); fn(); },
      onpointerenter: () => { if (sub) show(false); else shut(); },
    }, check == null ? '' : h('i', { class: 'tick' }, check ? '✓' : ''), h('span', { class: 'grow' }, text), keys ? h('kbd', {}, keys) : '', sub ? h('span', { class: 'dim' }, '›') : '');
    b.openSub = sub ? () => show(true) : null;
    el.append(b);
  }
  el.addEventListener('keydown', (k) => {
    const all = menuItems(el);
    const at = all.indexOf(document.activeElement);
    if (at < 0) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[k.key];
    if (step) all[(at + step + all.length) % all.length].focus();
    else if (k.key === 'ArrowRight' && all[at].openSub) all[at].openSub();
    else if (k.key === 'ArrowLeft' && el.parentElement.matches('.menu')) { const up = $('[aria-expanded=true]', el.parentElement); up?.focus(); up?.setAttribute('aria-expanded', false); el.remove(); }
    else return;
    k.preventDefault();
    k.stopPropagation();
  });
  return el;
}
function hideMenu() { $('#menu')?.remove(); }
const tipFor = (id, text) => { const k = hotkey(id, S().hotkeys); return k ? `${text} (${k})` : text; };

function openPage(src) {
  if (src.platform === 'tiktok') return api.open(`https://www.tiktok.com/@${src.channel}/live`);
  const id = status.get(keyOf(src))?.meta?.videoId;
  api.open(id ? `https://www.youtube.com/live_chat?is_popout=1&v=${id}`
    : src.channel.startsWith('UC') ? `https://www.youtube.com/channel/${src.channel}/live` : `https://www.youtube.com/@${encodeURIComponent(src.channel)}/live`);
}

// The platform boxes, used for a new split and for editing one.
/* "Watching now": a split that follows the Twitch or Kick stream open in the
   browser. The browser extension says which one that is. */
let browser = { now: null, linked: false };
function onBrowser(next) {
  const was = browser.linked;
  browser = next;
  if (cfg.tabs.some((t) => t.splits.map((s) => s.watching && putWatched(s)).some(Boolean))) { save(); render(); syncSources(); }
  else if (was !== browser.linked && tab()?.splits.some((s) => s.watching && !s.sources.length)) render();
}
// Puts what is being watched in a split. True if that changed it.
function putWatched(s) {
  const { now } = browser;
  if (!now || (s.sources[0] && s.sources[0].platform === now.platform && s.sources[0].channel === now.channel)) return false;
  Object.assign(s, { sources: [{ ...now }], hidden: [], noSend: [] });
  return true;
}
async function followBrowser(s, on) {
  s.watching = on;
  if (on) { browser = await api.browser(); putWatched(s); }
  save(); render(); syncSources();
}
const watchButton = (s) => (dock ? null : h('button', { type: 'button', class: 'watch-now', onclick: () => { if ($('#dlg').open) closeDialog(); followBrowser(s, true); } }, lineIcon('live'), h('span', {}, h('b', {}, 'Watching now'), h('span', { class: 'dim' }, 'Follow the Twitch or Kick stream open in your browser'))));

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
          if (channel) out.set(`${p}:${channel}`, { platform: p, channel, ...written(raw, channel, split.sources.find((x) => x.platform === p && x.channel === channel)) });
          else { err.textContent = `"${raw}" is not a ${PLATFORMS[p].name} channel name or link.`; err.hidden = false; bad = true; }
        }
      }
      if (bad) return;
      if (!out.size) { general.textContent = 'Enter at least one channel.'; return; }
      split.sources = [...out.values()];
      split.watching = false;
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
  d.classList.remove('wide');
  d.onkeydown = null;
  if (!d.open) d.showModal();
  return d;
}
const closeDialog = () => $('#dlg').close();
function editSplit(s) { openDialog(h('h2', {}, 'Change or add channels'), watchButton(s), h('p', {}, 'Separate two channels on one platform with a comma.'), channelForm(s, 'Save', closeDialog)); }
// Adds one more platform to a split. The streamer's name is filled in, because
// most use the same one everywhere.
function addChat(split, p) {
  const { name, hint } = PLATFORMS[p];
  const from = split.sources.find((x) => !/^(video:|UC[\w-]{22}$)/.test(x.channel));
  const guess = from ? from.as || from.channel : '';
  const input = h('input', { type: 'text', value: guess, placeholder: hint, 'aria-label': `${name} channel`, spellcheck: false, autocomplete: 'off', maxLength: 200 });
  const err = h('div', { class: 'err', role: 'alert' });
  const add = async (e) => {
    e.preventDefault();
    const channel = await api.normalize(p, input.value);
    if (!channel) { err.textContent = `That is not a ${name} channel name or link.`; input.focus(); return; }
    const src = { platform: p, channel, ...written(input.value.trim(), channel) };
    if (!split.sources.some((x) => keyOf(x) === keyOf(src))) split.sources.push(src);
    closeDialog();
    save(); render(); syncSources();
  };
  openDialog(h('h2', {}, `Add ${name} chat`), h('p', {}, guess ? `Is it the same name on ${name}? If not, type the right one or paste a link.` : `Type the ${name} name or paste a link.`),
    h('form', { onsubmit: add }, input, err, h('div', { class: 'btns' }, h('button', { class: 'main', type: 'submit' }, 'Add chat'), h('button', { class: 'alt-btn', type: 'button', onclick: closeDialog }, 'Cancel'))));
  input.focus();
  input.select();
}
function pickFilter(s) {
  const set = (id) => { s.filter = id; save(); render(); };
  openDialog(h('h2', {}, 'Set filters'), h('p', {}, S().filters.length ? 'Choose which messages this split shows.' : 'A filter makes a split show only some messages, like the ones from mods. Make one first.'),
    S().filters.length ? h('div', { class: 'choices' }, [{ id: '', name: 'All messages' }, ...S().filters].map((f) => h('label', { class: 'opt' }, h('input', { type: 'radio', name: 'filter', checked: (s.filter || '') === f.id, onchange: () => set(f.id) }), f.name || 'Unnamed'))) : null,
    h('div', { class: 'btns' }, h('button', { class: 'main', onclick: closeDialog }, 'Ok'), h('button', { class: 'alt-btn', onclick: () => showSettings('Filters') }, S().filters.length ? 'Edit filters' : 'Make a filter')));
}
function infoBox(title, text, show) { openDialog(h('h2', {}, title), h('p', {}, text), show ? h('div', { class: `example ${show}`, 'aria-hidden': 'true' }, h('div', {}, 'test1'), h('div', { class: 'here' }, 'test2', SIDES.map(([x]) => h('b', { class: x }, '+')), lineIcon('move'))) : null, h('div', { class: 'btns' }, h('button', { class: 'main', autofocus: true, onclick: closeDialog }, 'Ok'))); }
function confirmBox(title, text, ok, fn) {
  openDialog(h('h2', {}, title), h('p', {}, text), h('div', { class: 'btns' },
    h('button', { class: 'main', autofocus: true, onclick: () => { closeDialog(); fn(); } }, ok), h('button', { class: 'alt-btn', onclick: closeDialog }, 'Cancel')));
}

// Sign-in for each platform, for the Accounts page.
function accountsBox() {
  const el = h('div');
  const draw = () => el.replaceChildren(accountRow('twitch', draw), accountRow('kick', draw),
    h('div', { class: 'opt' }, h('b', { class: 'youtube' }, 'YouTube'), h('span', { class: 'dim' }, 'No sign-in needed. Replies open in your browser.')),
    h('div', { class: 'opt' }, h('b', { class: 'tiktok' }, 'TikTok'), h('span', { class: 'dim' }, 'No sign-in needed. Replies open in your browser.')));
  draw();
  return el;
}
function eulerRow() {
  const key = h('input', { type: 'password', placeholder: hasEulerKey ? 'Saved. Paste a new key to replace it.' : 'Euler Stream API key', 'aria-label': 'Euler Stream API key' });
  const btn = h('button', { class: 'alt-btn', onclick: async () => { await api.eulerKey(key.value); hasEulerKey = Boolean(key.value.trim()); btn.textContent = hasEulerKey ? 'Saved' : 'Removed'; key.value = ''; } }, 'Save');
  return h('div', { class: 'line' }, key, btn);
}

// Small line icons, drawn on a 16 by 16 grid.
const LINES = {
  smile: 'M8 1.8a6.2 6.2 0 1 1 0 12.4A6.2 6.2 0 0 1 8 1.8zM5.3 9.4c1.3 1.8 4.1 1.8 5.4 0M6 6.2v.3M10 6.2v.3',
  copy: 'M6 6h7.500v7.500H6zM10 6V2.500H2.500V10H6',
  done: 'M3 8.500l3.200 3.200L13 4.800',
  show: 'M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8zM8 6a2 2 0 1 1 0 4 2 2 0 0 1 0-4z',
  hide: 'M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8zM8 6a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM2.5 13.5l11-11',
  pin: 'M6 2h4l-.5 4.500L12 9H4l2.500-2.500zM8 9v5',
  reply: 'M6.500 3.500L2.500 7.500l4 4M2.500 7.500H9a4.500 4.500 0 0 1 4.500 4.500v.5',
  edit: 'M3 13l.7-3L10.500 3.200l2.300 2.300L6 12.300zM9 4.700L11.300 7',
  gear: 'M8 5.800a2.200 2.200 0 1 1 0 4.400 2.200 2.200 0 0 1 0-4.400zM8 1.800v2M8 12.200v2M1.800 8h2M12.200 8h2M3.600 3.600L5 5M11 11l1.400 1.400M3.600 12.400L5 11M11 5l1.400-1.400',
  person: 'M8 2.200a2.600 2.600 0 1 1 0 5.200 2.600 2.600 0 0 1 0-5.200zM3 13.800c0-2.800 2-4.300 5-4.300s5 1.500 5 4.300',
  slash: 'M10.500 2.500l-5 11',
  alert: 'M2.500 2.500h11v11h-11zM8 5v3.800M8 11v.1',
  block: 'M8 1.800a6.200 6.200 0 1 1 0 12.400A6.200 6.200 0 0 1 8 1.800zM3.700 3.700l8.600 8.600',
  filter: 'M2.500 3h11L9.300 8.200v4.600L6.700 11.500V8.200z',
  keys: 'M1.800 4h12.400v8H1.800zM4.500 6.700v.1M7 6.700v.1M9.500 6.700v.1M12 6.700v.1M5 9.500h6',
  shield: 'M8 1.800l5 1.900v3.800c0 3.200-2 5.500-5 6.700-3-1.200-5-3.500-5-6.700V3.700z',
  live: 'M8 6.500a1.500 1.500 0 1 1 0 3 1.500 1.500 0 0 1 0-3zM4.800 4.800a4.500 4.500 0 0 0 0 6.400M11.200 4.800a4.500 4.500 0 0 1 0 6.400M2.700 2.700a7.500 7.500 0 0 0 0 10.600M13.300 2.700a7.500 7.500 0 0 1 0 10.600',
  dock: 'M2 3h12v10H2zM10 3v10',
  dots: 'M8 3.300v.1M8 8v.1M8 12.700v.1',
  trash: 'M3 4.500h10M6 4.500V2.800h4v1.700M4.500 4.500l.6 8.700h5.800l.6-8.700',
  lock: 'M4 7.500h8v6H4zM5.700 7.500V5.300a2.300 2.300 0 0 1 4.600 0v2.200',
  play: 'M4.500 3l8 5-8 5z',
  move: 'M8 2v12M2 8h12M6 4l2-2 2 2M6 12l2 2 2-2M4 6L2 8l2 2M12 6l2 2-2 2',
  info: 'M8 1.800a6.200 6.200 0 1 1 0 12.400A6.200 6.200 0 0 1 8 1.800zM8 7.200v4M8 4.800v.1',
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
  const time = h('select', { 'aria-label': 'Timeout length' }, S().timeouts.map((v) => h('option', { value: v }, longLength(v))));
  time.value = S().timeouts.includes(10) ? '10' : String(S().timeouts[0]);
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

function showCard(m, e) {
  e.stopPropagation();
  hideCard();
  if (!api.card || !S().cardWindow) return drawCard(m, e);
  // OBS lets a dock open no windows, so Steezorino opens it. If it cannot, the card
  // shows here.
  const at = { clientX: e.clientX, clientY: e.clientY };
  api.card(m.key, m.id).then((r) => { if (!r?.ok) drawCard(m, at); });
}
// far: asked for from OBS, so it does not belong to this window.
function drawCard(m, e, far = false) {
  const key = userKey(m);
  const u = m.user;
  const c = h('section', { class: 'card', id: 'card', role: 'dialog', 'aria-label': `About ${u.name}` });
  c.far = far;
  c.matches_ = (x) => x.key === m.key && userKey(x) === key;
  const set = (k, on) => { const l = S()[k].filter((x) => x !== key); S()[k] = on ? [...l, key] : l; save(); render(); };
  const tick = (k, text) => h('label', {}, h('input', { type: 'checkbox', checked: S()[k].includes(key), onchange: (ev) => set(k, ev.target.checked) }), text);
  const copy = (text, what) => { const b = h('button', { class: 'mini', title: `Copy ${what}`, onclick: async () => { await api.copy(text); b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy'; }, 1200); } }, 'Copy'); return b; };
  const page = { twitch: `https://www.twitch.tv/${u.login}`, kick: `https://kick.com/${u.login}`, youtube: `https://www.youtube.com/channel/${u.id}`, tiktok: `https://www.tiktok.com/@${u.login}` }[m.platform];

  const face = h('div', { class: 'face' }, (u.name[0] || '?').toUpperCase());
  const showFace = (url) => { if ((streamer() && S().streamerNoAvatars) || !/^https:/.test(url || '')) return; const img = h('img', { alt: '', src: url }); img.addEventListener('load', () => face.replaceChildren(img)); };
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
    if (i.needSignIn && !dock) facts.append(h('div', { class: 'dim' }, h('button', { class: 'link', onclick: () => { closeCard(c); if (far) return api.openSettings('Accounts'); window.focus(); showSettings('Accounts'); } }, 'Sign in to Twitch'), ' to see photo, followers and account date.'));
  };

  const notes = h('textarea', { placeholder: 'Only you can see this', 'aria-label': `Notes about ${u.name}`, value: cfg.notes?.[key] || '', maxLength: 1000,
    oninput: () => { cfg.notes ??= {}; if (notes.value.trim()) cfg.notes[key] = notes.value; else delete cfg.notes[key]; save(); } });
  const secretNotes = streamer() && S().streamerNoNotes;
  notes.hidden = !notes.value || secretNotes;
  notes.readOnly = dock;
  const past = h('div', { class: 'past' }, (history.get(m.key) || []).filter(c.matches_).slice(-100).map(drawMessage));
  c.add = (list) => {
    const at = past.scrollHeight - past.scrollTop - past.clientHeight < 30;
    past.append(...list.map(drawMessage));
    while (past.childElementCount > 200) past.firstElementChild.remove();
    if (at) past.scrollTop = 1e6;
  };
  c.gone = (hit) => { for (const el of past.children) if (el.msg && hit(el.msg)) el.classList.add('gone'); };

  const pin = h('button', { class: 'mini', 'aria-pressed': false, title: 'Keep this card open. The next name you click gets its own.', onclick: () => {
    const on = !c.pinned;
    c.pinned = on;
    c.id = on ? '' : 'card';
    pin.setAttribute('aria-pressed', on);
    pin.textContent = on ? 'Pinned' : 'Pin';
    if (!on) for (const o of [...cards]) if (o !== c && !o.pinned && o.far === c.far) closeCard(o);
  } }, 'Pin');
  const head = h('div', { class: 'top' }, face, h('div', { class: 'info' },
    h('div', { class: 'l' }, who, copy(u.login || u.name, 'name'), h('span', { class: 'grow' }), pin, h('button', { class: 'x', 'aria-label': 'Close card', onclick: () => closeCard(c) }, '×')),
    h('div', { class: 'l dim' }, PLATFORMS[m.platform].name, u.id && m.platform !== 'youtube' ? [` · ID: ${u.id}`, copy(u.id, 'ID')] : ''),
    facts));
  head.addEventListener('pointerdown', (d) => {
    if (c.win || d.target.closest('button')) return; // a window is moved by the system
    const [x, y, l, t] = [d.clientX, d.clientY, c.offsetLeft, c.offsetTop];
    head.setPointerCapture(d.pointerId);
    const move = (v) => place(c, l + v.clientX - x, t + v.clientY - y);
    head.addEventListener('pointermove', move);
    head.addEventListener('pointerup', () => head.removeEventListener('pointermove', move), { once: true });
  });

  c.append(head,
    h('div', { class: 'acts' }, dock ? null : [tick('ignoreUsers', 'Hide messages'), tick('noHighlightUsers', 'Ignore highlights'), tick('highlightUsers', 'Always highlight')],
      dock ? null : h('button', { class: 'link', onclick: () => { notes.hidden = false; notes.focus(); } }, secretNotes ? 'Show notes' : notes.value ? 'Notes' : 'Add notes'),
      h('button', { class: 'link', onclick: () => api.open(page) }, 'Open profile')),
    notes, modTools(m) || '', past);
  if (!S().cardWindow || api.dock || !putInWindow(c, u.name)) document.body.append(c);
  cards.add(c);
  const lookup = m.platform === 'twitch' || m.platform === 'kick';
  drawFacts({ loading: lookup });
  if (!c.win) place(c, e.clientX, e.clientY + 12);
  past.scrollTop = 1e6;
  if (lookup) api.person(m.key, { id: u.id, name: u.name, login: u.login }).then((i) => { if (c.isConnected) { drawFacts(i); showFace(i.avatar); if (!c.win) place(c, c.offsetLeft, c.offsetTop); } });
}
function place(c, x, y) {
  c.style.left = `${Math.max(4, Math.min(x, innerWidth - c.offsetWidth - 4))}px`;
  c.style.top = `${Math.max(4, Math.min(y, innerHeight - c.offsetHeight - 4))}px`;
}
function closeCard(c) { cards.delete(c); if (c.win) { cardWins.delete(c.win); c.win.close(); } else c.remove(); }

// A user card in a window of its own, to drag to another screen. It runs as part
// of this window, so it opens at once and hardly takes memory. The one that is
// open is used again, where it was put, unless it is pinned.
function putInWindow(c, name) {
  let w = [...cardWins].find(([x, o]) => !x.closed && !o.pinned && o.far === c.far)?.[0];
  if (w) cards.delete(cardWins.get(w));
  else {
    w = window.open('about:blank', `card${c.far ? 'far' : ''}-${uid()}`, 'popup');
    if (!w) return false;
    const d = w.document;
    d.head.append(h('meta', { charset: 'utf-8' }), h('link', { rel: 'stylesheet', href: new URL('style.css', location.href).href }));
    d.documentElement.lang = 'en';
    d.addEventListener('pointerover', overTip);
    d.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeCard(cardWins.get(w)); });
    w.addEventListener('focus', motion);
    w.addEventListener('blur', motion);
    w.addEventListener('pagehide', () => { cards.delete(cardWins.get(w)); cardWins.delete(w); if (tip?.img.ownerDocument === d) hideTip(); });
  }
  c.win = w;
  cardWins.set(w, c);
  w.document.title = name;
  w.document.body.replaceChildren(c);
  dress(w);
  w.focus();
  return true;
}
// The same theme, font and colors as here.
function dress(w) {
  const [from, to] = [document.documentElement, w.document.documentElement];
  to.dataset.theme = from.dataset.theme;
  to.className = from.className;
  to.style.cssText = from.style.cssText;
  w.document.body.className = `card-win${S().light ? ' light-mode' : ''}`;
}
function hideCard() { const c = $('#card'); if (c) closeCard(c); }

// Asked while the window sits in the tray: is there nothing here to lose?
window.canRest = () => !S().sound && !$('#dlg').open && !cards.size && ![...document.querySelectorAll('.send input')].some((x) => x.value.trim());

async function popTab() {
  const t = tab();
  if (!t?.splits.some((x) => x.sources.length)) return;
  const r = await api.popup({ name: t.name, splits: structuredClone(t.splits.filter((x) => x.sources.length)), layout: structuredClone(t.layout) }, 'window');
  if (!r.ok) views[0]?.say?.(r.error);
}

// Ctrl+K: type to jump to a tab or a chat, or to open a channel.
function quickSwitch() {
  const list = h('div', { class: 'found', role: 'listbox', 'aria-label': 'Results' });
  let at = 0;
  let items = [];
  const input = h('input', { type: 'text', autofocus: true, placeholder: 'Tab or channel', 'aria-label': 'Tab or channel', spellcheck: false, oninput: () => { at = 0; draw(); }, onkeydown: (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step && items.length) { e.preventDefault(); at = (at + step + items.length) % items.length; draw(); }
    if (e.key === 'Enter' && items[at]) { e.preventDefault(); pickIt(items[at]); }
  } });
  const pickIt = ([, , run]) => { closeDialog(); run(); };
  const draw = () => {
    const q = input.value.trim().toLowerCase();
    const hit = (t) => t.toLowerCase().includes(q);
    items = [...cfg.tabs.filter((t) => hit(t.name)).map((t) => [t.name, 'Tab', () => selectTab(t.id)]),
      ...cfg.tabs.flatMap((t) => t.splits.flatMap((x) => x.sources.filter((y) => hit(label(y))).map((y) => [label(y), `${PLATFORMS[y.platform].name} in ${t.name}`, () => { selectTab(t.id); lastView = views.find((v) => v.s === x) || lastView; (lastView?.input)?.focus(); }]))),
      ...(q ? ['twitch', 'kick'].map((p) => [input.value.trim(), `Open on ${PLATFORMS[p].name} in a new tab`, () => openNew(p, input.value.trim())]) : [])].slice(0, 30);
    list.replaceChildren(...items.map((x, i) => h('button', { role: 'option', 'aria-selected': i === at, onclick: () => pickIt(x) }, h('b', {}, x[0]), h('span', { class: 'dim' }, x[1]))));
    $('[aria-selected=true]', list)?.scrollIntoView({ block: 'nearest' });
  };
  draw();
  openDialog(h('h2', {}, 'Quick switcher'), input, list);
  input.focus();
}
// Channels are kept in small letters. This keeps the capitals someone typed,
// for the name on the tab.
function written(raw, channel, old) {
  const as = raw.split(/[?#]/)[0].split('/').filter(Boolean).pop()?.replace(/^@/, '') || '';
  if (as === as.toLowerCase()) return old?.as ? { as: old.as } : {};
  return as.toLowerCase() === channel.replace(/^@/, '').toLowerCase() ? { as } : {};
}
async function openNew(platform, text) {
  const channel = await api.normalize(platform, text);
  if (!channel) return infoBox('That did not work', `"${text}" is not a channel name on ${PLATFORMS[platform].name}.`);
  const t = blankTab(channel);
  t.splits[0].sources = [{ platform, channel, ...written(text, channel) }];
  cfg.tabs.push(t);
  cfg.active = t.id;
  save(); render(); syncSources();
}

// Ctrl+Shift+F: looks through every chat that is open.
function searchAll() {
  const out = h('div', { class: 'found log' });
  let timer;
  const look = () => {
    const q = input.value.trim().toLowerCase();
    const all = q.length < 2 ? [] : [...history.values()].flat().filter((m) => m.kind !== 'info' && !isIgnored(m) && `${m.user.name} ${m.eventText || ''} ${plain(m)}`.toLowerCase().includes(q)).sort((a, b) => a.ts - b.ts).slice(-200);
    out.replaceChildren(...(all.length ? all.map((m) => { const el = drawMessage(m); $('.time', el)?.after(h('span', { class: 'dim' }, `${m.channel} `)); return el; }) : [h('div', { class: 'm sys' }, q.length < 2 ? 'Type at least two letters.' : 'Nothing found.')]));
    out.scrollTop = out.scrollHeight;
  };
  const input = h('input', { type: 'text', placeholder: 'Search names and messages in all open chats', 'aria-label': 'Search in all chats', oninput: () => { clearTimeout(timer); timer = setTimeout(look, 120); } });
  look();
  openDialog(h('h2', {}, 'Search in all chats'), input, out).classList.add('wide');
  input.focus();
}

/* ---------- shortcuts ---------- */
window.addEventListener('blur', () => { hideMenu(); motion(); for (const v of views) { v.log?.hold?.('key', false); if (S().lastLine) v.log?.leave(); } });
window.addEventListener('focus', motion);
document.addEventListener('pointerdown', (e) => { const v = views.find((x) => x.el?.contains(e.target)); if (v) lastView = v; }, true);
// Holding the chosen key stops the chat until it is let go.
const heldKey = (e, name) => name !== 'None' && e.key === name;
document.addEventListener('keydown', (e) => { if (!e.repeat && heldKey(e, S()?.pauseKey ?? 'None')) for (const v of views) v.log?.hold('key', true); }, true);
document.addEventListener('keyup', (e) => { if (heldKey(e, S()?.pauseKey ?? 'None')) for (const v of views) v.log?.hold('key', false); }, true);
// With the empty message box hidden, typing brings it back.
document.addEventListener('keydown', (e) => {
  if (S()?.emptyInput !== false || e.ctrlKey || e.altKey || e.metaKey || e.key.length !== 1 || $('#dlg').open || document.activeElement?.closest('input, textarea, select')) return;
  const v = views.find((x) => x.input && x.el.matches(':hover')) || views.find((x) => x.input);
  if (!v) return;
  v.send.classList.remove('away');
  v.input.focus();
});
// Right-click on a name: reply, mention or nothing, as chosen in Settings.
document.addEventListener('contextmenu', (e) => {
  const el = e.target.closest?.('.log .name')?.closest('.m');
  const v = el && viewOf(el);
  if (!v?.input) return;
  const alt = { Shift: e.shiftKey, Control: e.ctrlKey, Alt: e.altKey, Meta: e.metaKey }[S().rightClickKey];
  const what = alt ? S().rightClickAlt : S().rightClick;
  if (what === 'Ignore') return;
  e.preventDefault();
  e.stopPropagation();
  if (what === 'Reply' && canReply(el.msg)) v.setReply(el.msg); else v.mention(el.msg);
}, true);
$('#dlg').addEventListener('close', () => api.setupWatch(null));
document.addEventListener('click', (e) => { if (!$('#menu')?.contains(e.target)) hideMenu(); if (!$('#card')?.contains(e.target)) hideCard(); });
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { hideCard(); hideMenu(); for (const v of views) v.closeTray?.(); }
  if ($('#dlg').open) return;
  const all = [...cfg.tabs.map((t) => t.id), ...(S().highlightsTab ? ['mentions'] : [])];
  if ((e.ctrlKey || (mac && e.metaKey)) && !e.shiftKey && !e.altKey && /^[1-9]$/.test(e.key) && (e.key === '9' || all[e.key - 1])) return selectTab(e.key === '9' ? all.at(-1) : all[e.key - 1]);
  if ($('#menu')) return; // its own keys
  const combo = comboOf(e, mac);
  const id = combo && HOTKEYS.find(([x]) => hotkey(x, S().hotkeys) === combo)?.[0];
  const step = (n) => selectTab(all[(all.indexOf(cfg.active) + n + all.length) % all.length]);
  const v = theView();
  const go = (way) => {
    const from = v?.el?.getBoundingClientRect();
    const at = from ? neighbour(from, views.map((x) => x.el?.getBoundingClientRect() || from), way) : -1;
    if (at < 0) return;
    lastView = views[at];
    (lastView.input || lastView.el.querySelector('input, button'))?.focus();
  };
  const page = (n) => { const l = v?.log?.el || $('.log'); l?.scrollBy({ top: n * l.clientHeight * 0.9 }); };
  // Zooms the whole window. In OBS only the text changes.
  const zoom = (n) => {
    if (dock) { S().fontSize = Math.min(40, Math.max(9, S().fontSize + n)); save(); applySettings(); return; }
    const at = ZOOMS.findIndex((z) => z >= S().zoom - 0.001);
    S().zoom = n ? ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, at + n))] : 1;
    save(); applySettings();
  };
  const run = {
    change: !dock && v?.s && (() => editSplit(v.s)), closeSplit: popup === 'embed' ? null : popup ? () => api.popupClose() : !dock && (() => (v?.close ? v.close() : null)), popup: !dock && v?.popOut && (() => v.popOut(false)), overlay: !dock && v?.popOut && (() => v.popOut(true)),
    overlayLock: api.overlayLock && !dock && (() => api.overlayLock()), clip: () => clipThat({ currentTarget: $('#clip') }),
    reconnect: v?.reconnect && (() => v.reconnect()), reload: v?.reload && (() => v.reload(false)), clear: v?.clear && (() => v.clear()), modMode: v?.setModMode && (() => v.setModMode(!v.s.modMode)),
    up: () => page(-1), down: () => page(1), top: () => { const l = v?.log?.el; if (l) l.scrollTop = 0; }, bottom: () => v?.log?.bottom?.(),
    newTab: !dock && addTab, closeTab: !dock && (() => tab() && closeTab(tab())), nextTab: () => step(1), lastTab: () => step(-1), newSplit: !dock && (() => addSplit()), reopen: !dock && reopen, switcher: !dock && quickSwitch, searchAll: searchAll,
    tabs: !dock && (() => { S().hideTabs = !S().hideTabs; save(); applySettings(); }), popupTab: !dock && (() => popTab()),
    left: () => go('left'), right: () => go('right'), above: () => go('above'), below: () => go('below'), zoomReset: !dock && (() => zoom(0)),
    search: () => v?.find?.(), emotes: () => { if (v?.tray) v.closeTray(); else if (v?.input) v.openTray(); }, settings: !dock && (() => showSettings()),
    bigger: () => zoom(1), smaller: () => zoom(-1),
  }[id];
  if (!run) return;
  e.preventDefault();
  e.stopPropagation();
  run();
}, true);
function showUpdate(v) {
  updateReady = v;
  const b = $('#update');
  b.textContent = mac ? 'Get the update' : 'Restart to update';
  b.title = mac ? `Version ${v} is out. Opens the download page.` : `Version ${v} is ready. It also installs by itself when you close Steezorino.`;
  b.hidden = false;
}
$('#update').onclick = () => api.installUpdate();
addTabBtn.onclick = addTab;
$('#add-split').onclick = () => addSplit();
$('#clip').onclick = clipThat;
$('#clear').onclick = () => theView()?.clear?.();
$('#who').onclick = () => showSettings('Accounts');
{
  const el = svg('svg', { viewBox: '0 0 16 16', class: 'line-icon', 'aria-hidden': 'true' });
  el.append(svg('path', { fill: 'currentColor', 'fill-rule': 'evenodd', d: 'M6.46 3.03L6.76 0.81L9.24 0.81L9.54 3.03L10.43 3.40L12.21 2.04L13.96 3.79L12.60 5.57L12.97 6.46L15.19 6.76L15.19 9.24L12.97 9.54L12.60 10.43L13.96 12.21L12.21 13.96L10.43 12.60L9.54 12.97L9.24 15.19L6.76 15.19L6.46 12.97L5.57 12.60L3.79 13.96L2.04 12.21L3.40 10.43L3.03 9.54L0.81 9.24L0.81 6.76L3.03 6.46L3.40 5.57L2.04 3.79L3.79 2.04L5.57 3.40zM8 5.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 0 0 0-5z' }));
  $('#settings').append(el);
}
$('#settings').onclick = () => showSettings('General');
$('#pin').onclick = () => { S().onTop = !S().onTop; save(); applySettings(); };

export { showSettings, popup, h, $, S, cfg, api, mac, version, save, changed, restore, openDialog, closeDialog, accountsBox, eulerRow, streamer, obsSteps, updateBox, lineIcon };

init();
