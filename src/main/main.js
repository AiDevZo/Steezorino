import { app, BrowserWindow, ipcMain, net, safeStorage, shell, Menu, session, clipboard, powerMonitor, Tray, Notification, nativeTheme, screen } from 'electron';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hub } from './hub.js';
import { Emotes } from './emotes.js';
import { Accounts } from './accounts.js';
import { People } from './people.js';
import { Commands } from './commands.js';
import { Picker, kickText } from './picker.js';
import { Badges } from './badges.js';
import { Live, hasStreaming } from './live.js';
import { Popups } from './popups.js';
import { Store } from './store.js';
import { normalizeChannel } from './channels.js';
import { Dock } from './dock.js';
import { SetupWatcher, clipboardCode } from './setup.js';
import { startUpdates, RELEASES } from './updates.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const UI = path.join(here, '../ui/index.html');

const endpoints = {
  twitchIrc: 'wss://irc-ws.chat.twitch.tv:443',
  twitchId: 'https://id.twitch.tv',
  twitchApi: 'https://api.twitch.tv',
  kickSite: 'https://kick.com',
  kickRealtime: 'https://web.kick.com',
  kickSocket: 'wss://ws-{cluster}.pusher.com/app/{key}?protocol=7&client=js&version=8.4.0&flash=false',
  kickId: 'https://id.kick.com',
  kickApi: 'https://api.kick.com',
  youtube: 'https://www.youtube.com',
  recent: 'https://recent-messages.robotty.de',
};
// Lets the tests swap in stand-in servers. Never active in the installed app.
const dev = !app.isPackaged && process.env.CROSSCHAT_TEST ? JSON.parse(process.env.CROSSCHAT_TEST) : null;
// The app was first called Crosschat. Settings and sign-ins stay where they were.
app.setPath('userData', path.join(app.getPath('appData'), 'Crosschat'));
if (dev) { Object.assign(endpoints, dev.endpoints); app.setPath('userData', dev.userData); }

let win;
let hub;
let config;
let cache;
let secrets;
let accounts;
let commands;
let updates;
let updateReady = null;
let dock;
let tray = null;
let quitting = false;
let resting = false; // in the tray with its window put away
let restTimer;
let closed = false; // put in the tray by closing the window, not opened since
let live;
let popups;
let mainSources = []; // the chats in the main window's tabs
// What the OBS dock and pop-out windows may ask for. Sign-in, setup and settings
// stay in the main window.
const SHARED = new Set(['emote-about', 'emote-names', 'emote-list', 'emotes-reload', 'person', 'send', 'command', 'clip-ready', 'moderate', 'can-mod', 'pin', 'reconnect', 'kick-check', 'open', 'copy']);
const POPUP_ONLY = new Set(['init', 'statuses', 'streamlink', 'overlay-lock', 'overlay-size', 'popup-close', 'emote-pick']);
// What the Settings window may ask for, when it is a window of its own.
const SETTINGS = new Set(['settings:save', 'popup-close', 'theme', 'autorun', 'open-data', 'clear-cache', 'obs', 'obs-reset', 'open', 'copy', 'euler-key', 'setup-watch', 'setup-paste', 'setup-reset', 'login', 'login-cancel', 'logout', 'update-install', 'update-check', 'browser', 'browser-folder']);
let settingsWin = null;
// What the browser extension last said is being watched, and when it was heard.
let watched = null; // { platform, channel, at }
let heard = 0;
const browserState = () => ({ now: watched && { platform: watched.platform, channel: watched.channel }, linked: Date.now() - heard < 75_000 });
let settingsPage = '';
const toSettings = (name, data) => { if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send(name, data); };
let streaming = false; // a streaming program is running
// What the user chose in Settings. Kept by the window, read here.
const opt = () => config?.get('ui')?.settings || {};

if (process.platform === 'win32') app.setAppUserModelId('app.steezorino.desktop'); // the name on notifications
if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', showWindow);
// Pages get no permissions and cannot download anything. The one exception is
// listing this computer's fonts, for Settings.
app.on('session-created', (s) => {
  const fonts = (w, p) => p === 'local-fonts' && Boolean(w) && [win, settingsWin].some((x) => x && !x.isDestroyed() && x.webContents === w);
  s.setPermissionRequestHandler((w, p, cb) => cb(fonts(w, p)));
  s.setPermissionCheckHandler((w, p) => fonts(w, p));
  s.on('will-download', (e) => e.preventDefault());
});
app.on('window-all-closed', () => { if (!resting) app.quit(); });

// One bad message or a failed request must not take the app down. Problems are
// noted in errors.log on this computer and nowhere else.
function note(what, err) {
  const line = `${new Date().toISOString()} ${app.getVersion()} ${what}: ${err?.stack || err?.message || err}\n`;
  console.error(line);
  try {
    const file = path.join(app.getPath('userData'), 'errors.log');
    if (fs.existsSync(file) && fs.statSync(file).size > 200_000) fs.renameSync(file, `${file}.old`);
    fs.appendFileSync(file, line);
  } catch {}
}
process.on('uncaughtException', (e) => note('error', e));
process.on('unhandledRejection', (e) => note('rejection', e));

app.on('before-quit', () => {
  quitting = true; popups?.close(); live?.stop(); hub?.stop(); dock?.stop(); tray?.destroy(); tray = null; for (const s of [config, cache, secrets]) s?.flush(); });

app.whenReady().then(() => {
  const dir = app.getPath('userData');
  config = new Store(path.join(dir, 'config.json'));
  cache = new Store(path.join(dir, 'channels.json'));
  if (dev && process.platform === 'linux') safeStorage.setUsePlainTextEncryption(true);
  const canEncrypt = safeStorage.isEncryptionAvailable();
  secrets = new Store(path.join(dir, 'accounts.bin'), {
    encode: (s) => (canEncrypt ? safeStorage.encryptString(s) : Buffer.from('{}')),
    decode: (b) => safeStorage.decryptString(b),
  });

  const fetch = (url, opts) => net.fetch(url, { signal: AbortSignal.timeout(20_000), ...opts });
  const send = (channel, data) => {
    if (win && !win.isDestroyed()) win.webContents.send(channel, data);
    if (channel !== 'live') toSettings(channel, data);
    if (channel === 'accounts' || channel === 'live') { dock?.push(channel, data); popups?.send(channel, data); }
  };
  const emotes = new Emotes(fetch, emoteOff);
  accounts = new Accounts({ fetch, secrets, endpoints, openUrl, onChange: () => { send('accounts', accounts.summary()); hub?.refreshBadges(); live?.soon(); } });
  const badges = new Badges({ accounts, endpoints });
  const people = new People({ fetch, endpoints, accounts });
  commands = new Commands({ accounts, fetch, endpoints, recent: (key) => hub.messages(key) });
  const picker = new Picker({
    fetch, endpoints, accounts, emotes, browserJson,
    open: () => [...hub.live.values()].filter((c) => c.platform === 'kick' && hub.shown?.has(c.key)).map((c) => c.channel),
    added: () => (config.get('ui')?.kickSubs || []).filter((x) => typeof x === 'string').slice(0, 30),
  });
  hub = new Hub({
    fetch, emotes, badges, endpoints, cache, browserJson, pinEvery: dev?.pinEvery, history: () => opt().history === true, emptyStart: () => opt().emptyStart !== false, twitchPin: (id) => accounts.twitchPin(id),
    WebSocket: globalThis.WebSocket,
    eulerKey: () => secrets.get('euler') || '',
    tiktok: () => import(dev?.tiktok || 'tiktok-live-connector'),
  }, (batch) => {
    const mine = batch.filter((x) => !x.data?.key || hub.shown?.has(x.data.key));
    if (mine.length) toWindows(mine);
    dock?.push('chat', batch, true);
  });

  // A Mac needs its menu bar for copy, paste and quit to work.
  Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'zoom' }] }]) : null);
  live = new Live({
    fetch, endpoints, accounts, every: dev?.liveEvery, open: () => [...hub.live.values()],
    watch: () => (Array.isArray(opt().notifyLive) ? opt().notifyLive.filter((k) => /^(twitch|kick):./.test(k)).slice(0, 200) : []),
    push: (all) => send('live', all), announce,
    said: (c, on) => c.info(on ? ' is live!' : ' is offline.', c.channel),
  });
  setInterval(watchStreaming, 20_000);
  watchStreaming();
  // A copied secret stays in this process; the window only learns it arrived.
  const gotCode = (p, { kind, value }) => {
    accounts.saveApp(p, kind === 'secret' ? { clientSecret: value } : { clientId: value });
    send('setup-code', { platform: p, kind });
  };
  const watcher = new SetupWatcher(() => clipboard.readText(), (p, hit) => { gotCode(p, hit); if (hit.kind === 'secret') clipboard.clear(); });
  const calls = registerIpc(emotes, watcher, people, gotCode, picker, send);
  let toldBrowser = JSON.stringify(browserState());
  const tellBrowser = () => { const now = JSON.stringify(browserState()); if (now !== toldBrowser) { toldBrowser = now; send('browser', browserState()); } };
  setInterval(() => { tellBrowser(); keepReady(); }, 15_000); // notices when the browser was closed
  dock = new Dock({
    // Several browsers may talk at once. The stream opened last counts.
    watching: ({ platform, channel, at, open }) => {
      heard = Date.now();
      const name = platform === 'twitch' || platform === 'kick' ? normalizeChannel(platform, channel) : null;
      const when = Math.min(Number(at) || 0, Date.now());
      if (name && when >= (watched?.at || 0)) {
        watched = { platform, channel: name, at: when };
        const key = `${platform}:${name}`;
        lately.delete(key);
        lately.set(key, { platform, channel: name, at: Date.now() });
        if (lately.size > 4) lately.delete(lately.keys().next().value);
      }
      if (Array.isArray(open)) openTabs = open.slice(0, 6).flatMap((x) => { const c = oneChat(x?.chat); return c ? [{ platform: c.platform, channel: c.channel, replaced: x.replaced === true }] : []; });
      tellBrowser();
      keepReady();
    },
    dir, config, port: dev?.dockPort, ui: path.dirname(UI),
    replay: (key) => hub.replay(key ? { keys: new Set([key]), room: 300 } : { keys: hub.shown || new Set(), room: 1200 }),
    extension: JSON.parse(fs.readFileSync(path.join(here, '../../extension/manifest.json'), 'utf8')).version,
    channel: oneChat,
    state: () => ({ config: config.get('ui') || {}, streaming, live: live.all(), accounts: accounts.summary() }),
    wanted: () => applySources(),
    call: (fn, args) => {
      if (fn === 'card') return cardFromObs(...args);
      if (fn === 'init') {
        const one = args[0]?.chat ? oneChat(args[0].chat) : null;
        return { config: config.get('ui') || null, accounts: accounts.summary(), version: app.getVersion(), mac: process.platform === 'darwin', live: live.all(),
          ...(one ? { streaming, tab: { name: one.channel, splits: [{ id: 'embed', title: '', sources: [{ platform: one.platform, channel: one.channel }], hidden: [], noSend: [], size: 1 }] } } : {}) };
      }
      if (fn === 'statuses') return hub.statuses();
      if (!SHARED.has(fn)) throw new Error('blocked');
      return calls[fn](...args);
    },
  });
  dock.start();
  try { copyExtension(); } catch (e) { note('extension', e); }
  nativeTheme.themeSource = themeOf(opt().theme);
  popups = new Popups({ BrowserWindow, config, preload: path.join(here, '../preload.cjs'), ui: UI, changed: applySources, letCards, textMenu, trouble: (t) => note('popup', t) });
  createWindow();
  live.start();
  popups.restore();
  // Connections do not survive sleep, and waiting for each to notice is slow.
  powerMonitor.on('resume', () => setTimeout(() => hub.reconnectAll(), 2500));
  updates = startUpdates({ auto: () => opt().autoUpdate !== false, feed: dev?.updates, fetch, version: app.getVersion(), onProgress: (p) => send('update-progress', p), onReady: (v) => { updateReady = v; send('update-ready', v); drawTray(); } });
});

// "twitch:Tfue" -> { platform, channel, key }, or null
function oneChat(text) {
  const [, platform, name] = /^(twitch|kick):(.{1,60})$/.exec(String(text)) || [];
  const channel = platform && normalizeChannel(platform, name);
  return channel ? { platform, channel, key: `${platform}:${channel}` } : null;
}

// Browsers load the extension from an ordinary folder, so a copy is kept beside
// the settings. It is renewed when a new version of the app brings a new one.
const extensionDir = () => path.join(app.getPath('userData'), 'browser-extension');
function copyExtension() {
  const from = path.join(here, '../../extension');
  const list = ['manifest.json', 'background.js', 'where.js', 'popup.html', 'popup.js', 'content.js', 'content.css', 'chat.html', 'chat.js', 'icons/16.png', 'icons/32.png', 'icons/48.png', 'icons/128.png'];
  fs.mkdirSync(path.join(extensionDir(), 'icons'), { recursive: true });
  for (const f of list) {
    const data = fs.readFileSync(path.join(from, f));
    const to = path.join(extensionDir(), f);
    if (!fs.existsSync(to) || !fs.readFileSync(to).equals(data)) fs.writeFileSync(to, data);
  }
}

// The bar at the top is drawn by the window itself, around the usual buttons.
// Macs keep their own.
const barColors = (o = {}) => { const ok = (c, d) => (/^#[0-9a-f]{6}$/i.test(c || '') ? c : d); return { color: ok(o.color, '#1b1b1f'), symbolColor: ok(o.symbol, '#e9e9ec'), height: 32 }; };

// Every chat that is open anywhere stays connected, once.
function applySources() {
  const shown = [...mainSources, ...popups.sources()];
  // Before new chats connect, so nothing they say is given twice.
  const news = hub.show(new Set(shown.map((s) => `${s.platform}:${s.channel}`)));
  const before = [...hub.live.keys()].join();
  closed = closed && !(win && !win.isDestroyed() && win.isVisible());
  hub.setSources([...shown, ...dock.sources(), ...ready()]);
  if (news.length) toWindows(news);
  if (before !== [...hub.live.keys()].join()) live.soon();
}

// Streams open in the browser, and the last few watched, stay connected without
// being drawn. Switching to one then shows its chat at once.
const READY_MS = 10 * 60_000;
let openTabs = []; // streams open in the browser: { platform, channel, replaced }
const lately = new Map(); // chat key -> { platform, channel, at }
function ready() {
  const follows = (config.get('ui')?.tabs || []).some((t) => t.splits?.some((s) => s.watching));
  const most = opt().light ? 2 : 6;
  for (const [k, v] of lately) if (Date.now() - v.at > READY_MS) lately.delete(k);
  const open = browserState().linked ? openTabs.filter((x) => follows || x.replaced) : [];
  const list = [...open, ...(follows ? [...lately.values()].reverse() : [])];
  return [...new Map(list.map(({ platform, channel }) => [`${platform}:${channel}`, { platform, channel }])).values()].slice(0, most);
}
let readyNow = '';
function keepReady() {
  const now = JSON.stringify(ready());
  if (now === readyNow || !dock || !popups) return;
  readyNow = now;
  applySources();
}
// Chat for the windows and the OBS dock: only chats that they show.
function toWindows(batch) {
  if (win && !win.isDestroyed()) win.webContents.send('chat', batch);
  popups?.send('chat', batch);
  dock?.push('chat', batch, false);
}

function createWindow(hidden = false) {
  const b = config.get('bounds') || { width: 1180, height: 760 };
  win = new BrowserWindow({
    ...b, minWidth: 260, minHeight: 300, backgroundColor: ['Light', 'White'].includes(opt().theme) ? '#f4f4f6' : '#191919', title: 'Steezorino', show: false,
    ...(process.platform === 'darwin' ? {} : { titleBarStyle: 'hidden', titleBarOverlay: barColors(config.get('bar')) }),
    webPreferences: { preload: path.join(here, '../preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  if (!hidden) win.once('ready-to-show', () => win.show());
  win.on('close', (e) => {
    if (quitting || !tray) return;
    e.preventDefault();
    closed = true;
    win.hide();
    clearTimeout(restTimer);
    restTimer = setTimeout(rest, dev?.restAfter ?? 60_000);
  });
  win.on('show', () => clearTimeout(restTimer));
  win.on('closed', () => { if (!resting && !quitting) app.quit(); }); // pop-outs go with it
  win.on('query-session-end', () => { quitting = true; }); // Windows is shutting down
  recover();
  win.webContents.on('context-menu', (_e, p) => textMenu(win, p));
  const save = () => { if (win && !win.isMinimized() && !win.isMaximized()) config.set('bounds', win.getBounds()); };
  win.on('resized', save);
  win.on('moved', save);
  letCards(win, openUrl);
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('before-input-event', (_e, i) => { if (dev && i.key === 'F12') win.webContents.toggleDevTools(); });
  win.loadFile(UI);
}

// Brings the window back by itself if it crashes or freezes. Connections live
// outside it, so nothing is missed.
function recover() {
  let crashes = [];
  let frozen;
  win.webContents.on('render-process-gone', (_e, d) => {
    clearTimeout(frozen);
    if (quitting || resting || d.reason === 'clean-exit') return;
    note('window', `${d.reason} (${d.exitCode})`);
    crashes = [...crashes.filter((t) => Date.now() - t < 60_000), Date.now()];
    setTimeout(() => { if (win && !win.isDestroyed()) win.loadFile(UI); }, crashes.length > 3 ? 15_000 : 300);
  });
  win.on('unresponsive', () => { clearTimeout(frozen); frozen = setTimeout(() => { note('window', 'stopped responding'); if (win && !win.isDestroyed()) win.webContents.forcefullyCrashRenderer(); }, 12_000); });
  win.on('responsive', () => clearTimeout(frozen));
}

// A chat window may open user cards in windows of their own: empty pages that it
// fills itself. They can ask the app for nothing. Any other address goes to `other`.
const cardWins = new Map(); // window -> the page that fills it
const farCards = new Set(); // those asked for from OBS
let cardAt = 0;
function letCards(w, other = () => {}) {
  const mine = new Set();
  const wc = w.webContents;
  wc.setWindowOpenHandler(({ url, frameName }) => {
    if (url !== 'about:blank' || !/^card(far)?-\w+$/.test(frameName) || mine.size >= 12) { if (url !== 'about:blank') other(url); return { action: 'deny' }; }
    const far = frameName.startsWith('cardfar-');
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        ...cardPlace(wc.getZoomFactor()), minWidth: 260, minHeight: 200, frame: false, show: false, fullscreenable: false, maximizable: false, minimizable: false,
        titleBarStyle: 'default', titleBarOverlay: false, alwaysOnTop: far || w.isAlwaysOnTop(), title: 'Steezorino',
        // From OBS: above OBS, and there even when Steezorino is minimized.
        // Above the chat it came from. On a Mac that would also tie their places together.
        ...(far || process.platform === 'darwin' ? {} : { parent: w }),
        backgroundColor: ['Light', 'White'].includes(opt().theme) ? '#e8e8ec' : '#1b1b1f',
        webPreferences: { preload: undefined, contextIsolation: true, sandbox: true, nodeIntegration: false },
      },
    };
  });
  wc.on('did-create-window', (c, { frameName }) => {
    mine.add(c);
    cardWins.set(c, wc);
    if (frameName.startsWith('cardfar-')) farCards.add(c);
    zoomCards();
    c.webContents.on('dom-ready', zoomCards);
    const show = () => { if (!c.isDestroyed() && !c.isVisible()) c.show(); };
    c.once('ready-to-show', show);
    setTimeout(show, 500);
    c.on('resized', () => { const [width, height] = c.getSize(); const z = wc.isDestroyed() ? 1 : wc.getZoomFactor(); config.set('cardSize', { width: Math.round(width / z), height: Math.round(height / z) }); });
    c.on('closed', () => { mine.delete(c); cardWins.delete(c); farCards.delete(c); });
    c.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    c.webContents.on('will-navigate', (e) => e.preventDefault());
    c.webContents.on('context-menu', (_e, p) => textMenu(c, p));
  });
  // Without the page that fills them they are dead.
  const end = () => { for (const c of mine) if (!c.isDestroyed()) c.destroy(); };
  wc.on('did-start-navigation', (d) => { if (d.isMainFrame && !d.isSameDocument) end(); });
  wc.on('render-process-gone', end);
  w.on('closed', end);
}
// A name clicked in the OBS dock. The main window draws the card, also from the tray.
async function cardFromObs(key, id) {
  const m = hub.messages(String(key)).find((x) => x.id === id);
  if (!m || opt().cardWindow === false) return { ok: false };
  if (!win || win.isDestroyed()) {
    if (!resting) return { ok: false };
    createWindow(true);
    resting = false;
    restTimer = setTimeout(rest, 60_000); // it goes back to rest once the card is closed
  }
  const w = win;
  for (let i = 0; i < 50 && !w.isDestroyed(); i++) {
    if (await w.webContents.executeJavaScript(`window.openCard?.(${JSON.stringify(m)}) ?? false`, true).catch(() => false)) {
      for (const c of farCards) if (!c.isDestroyed() && c.isVisible()) c.moveTop();
      return { ok: true };
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return { ok: false };
}
// Cards are as large as the chat they came from.
function zoomCards() { for (const [c, wc] of cardWins) if (!c.isDestroyed() && !wc.isDestroyed() && Math.abs(c.webContents.getZoomFactor() - wc.getZoomFactor()) > 0.001) c.webContents.setZoomFactor(wc.getZoomFactor()); }
// Beside the pointer, on the screen it is on, a bit further for the next one.
function cardPlace(zoom) {
  const at = screen.getCursorScreenPoint();
  const a = screen.getDisplayNearestPoint(at).workArea;
  const old = config.get('cardSize') || {};
  const size = (v, usual, most) => Math.min(most, Math.round((v >= 200 && v <= 3000 ? v : usual) * zoom));
  const width = size(old.width, 430, a.width);
  const height = size(old.height, 460, a.height);
  const step = (cardAt = (cardAt + 1) % 6) * 14;
  const fit = (v, from, room) => Math.round(Math.max(from, Math.min(v, from + room)));
  return { width, height, x: fit(at.x + step, a.x, a.width - width), y: fit(at.y + 12 + step, a.y, a.height - height) };
}

// Right-click in a text box: spelling suggestions first, then the usual.
function textMenu(w, p) {
  const wc = w.webContents;
  const items = [];
  if (p.isEditable && p.misspelledWord) {
    for (const word of p.dictionarySuggestions.slice(0, 5)) items.push({ label: word, click: () => wc.replaceMisspelling(word) });
    if (!items.length) items.push({ label: 'No suggestions', enabled: false });
    items.push({ type: 'separator' }, { label: `Add "${p.misspelledWord}" to dictionary`, click: () => wc.session.addWordToSpellCheckerDictionary(p.misspelledWord) }, { type: 'separator' });
  }
  const can = p.editFlags;
  if (p.isEditable) items.push({ role: 'cut', enabled: can.canCut }, { role: 'copy', enabled: can.canCopy }, { role: 'paste', enabled: can.canPaste }, { role: 'selectAll', enabled: can.canSelectAll });
  else if (p.selectionText.trim()) items.push({ role: 'copy' });
  if (items.length) Menu.buildFromTemplate(items).popup({ window: w });
}

// A window left in the tray still takes memory, so after a minute it is put
// away. Chats stay connected, and the window comes back with recent messages.
async function rest() {
  const w = win;
  if (!tray || !w || w.isDestroyed() || w.isVisible()) return;
  const free = await w.webContents.executeJavaScript('window.canRest?.() ?? false').catch(() => false);
  if (!tray || w !== win || w.isDestroyed() || w.isVisible()) return;
  if (!free) { restTimer = setTimeout(rest, 60_000); return; }
  resting = true;
  win = null;
  w.destroy();
}

function showWindow() {
  if (!app.isReady()) return;
  if (!win || win.isDestroyed()) { if (resting) { createWindow(); resting = false; } return; }
  // Opened again after being closed, so it starts empty, as when the app starts.
  if (closed && opt().emptyStart !== false) win.webContents.send('start-empty');
  closed = false;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// The icon by the clock. It exists only while the setting is on.
function setTray(on) {
  if (!on) { tray?.destroy(); tray = null; return; }
  if (tray) return;
  tray = new Tray(path.join(here, '../ui/tray.png'));
  tray.setToolTip('Steezorino');
  tray.on('click', showWindow);
  drawTray();
}
const trayMenu = () => [
  { label: 'Open Steezorino', click: showWindow },
  updateReady && process.platform !== 'darwin' ? { label: 'Restart to update', click: installUpdate } : null,
  { type: 'separator' },
  { label: 'Quit Steezorino', click: () => app.quit() },
].filter(Boolean);
function drawTray() { tray?.setContextMenu(Menu.buildFromTemplate(trayMenu())); }

function installUpdate() {
  if (!updateReady || dev) return;
  if (process.platform === 'darwin') return openUrl(RELEASES);
  quitting = true;
  updates.install();
}

const themeOf = (t) => ({ System: 'system', Light: 'light', White: 'light' }[t] || 'dark');

// The emote sites and lists that can be switched off in Settings.
function emoteOff(e, everywhere) {
  const o = opt();
  if (e.unlisted && !o.unlisted7tv) return true;
  return (o.emotesOff || []).includes(`${e.site}-${everywhere ? 'global' : 'channel'}`);
}

function announce(key, s) {
  const o = opt();
  if (o.streamerMode !== 'Disabled' && o.streamerNoLive !== false && (o.streamerMode === 'Enabled' || streaming)) return;
  const at = key.indexOf(':');
  const [platform, channel] = [key.slice(0, at), key.slice(at + 1)];
  if (dev) { (globalThis.announced ??= []).push(key); return; }
  if (!Notification.isSupported()) return;
  const n = new Notification({ title: `${channel} is live on ${platform === 'kick' ? 'Kick' : 'Twitch'}`, body: [s.title, s.category].filter(Boolean).join('\n'), silent: !o.notifySound, icon: process.platform === 'win32' ? path.join(here, '../ui/tray.png') : undefined });
  n.on('click', () => openUrl(platform === 'kick' ? `https://kick.com/${encodeURIComponent(channel)}` : `https://www.twitch.tv/${encodeURIComponent(channel)}`));
  n.show();
}

// Looked for only while Streamer Mode is on automatic.
function watchStreaming() {
  const tell = (v) => { if (v !== streaming) { streaming = v; if (win && !win.isDestroyed()) win.webContents.send('streaming', v); popups?.send('streaming', v); toSettings('streaming', v); dock?.push('streaming', v); } };
  if (dev?.streaming != null) return tell(dev.streaming);
  if ((opt().streamerMode || 'Automatic') !== 'Automatic' || process.platform !== 'win32') return tell(false);
  execFile('tasklist', ['/fo', 'csv', '/nh'], { windowsHide: true, timeout: 15_000, maxBuffer: 4_000_000 }, (e, out) => { if (!e) tell(hasStreaming(out)); });
}

// Plays a stream in the user's own video player, for those who have Streamlink.
function openStreamlink(key) {
  const [, platform, channel] = /^(twitch|kick):([\w-]{1,60})$/.exec(key) || [];
  if (!platform) return { ok: false, error: 'Streamlink can only open Twitch and Kick streams here.' };
  const o = opt();
  const quality = /^[\w+,-]{1,60}$/.test(o.streamlinkQuality || '') ? o.streamlinkQuality : 'best';
  return new Promise((resolve) => {
    try {
      const run = spawn(String(o.streamlinkPath || '').trim() || 'streamlink', [platform === 'kick' ? `https://kick.com/${channel}` : `https://www.twitch.tv/${channel}`, quality], { detached: true, stdio: 'ignore', windowsHide: true });
      run.once('error', () => resolve({ ok: false, missing: true, error: 'Streamlink was not found on this computer. Install it, or set where it is under Settings, External tools.' }));
      run.once('spawn', () => { run.unref(); resolve({ ok: true }); });
    } catch (e) { resolve({ ok: false, error: e.message }); }
  });
}

function openUrl(url) {
  try { if (['https:', 'http:'].includes(new URL(url).protocol)) shell.openExternal(url); } catch {}
}

// Settings in a window of its own, beside the chat, so changes can be seen as
// they are made.
function openSettingsWindow(page) {
  settingsPage = typeof page === 'string' ? page : '';
  if (settingsWin && !settingsWin.isDestroyed()) {
    toSettings('settings-page', settingsPage);
    if (settingsWin.isMinimized()) settingsWin.restore();
    settingsWin.focus();
    return;
  }
  const w = settingsWin = new BrowserWindow({
    ...settingsPlace(), minWidth: 360, minHeight: 320, title: 'Steezorino Settings', show: false, alwaysOnTop: Boolean(opt().onTop), autoHideMenuBar: true,
    backgroundColor: ['Light', 'White'].includes(opt().theme) ? '#e8e8ec' : '#1b1b1f',
    webPreferences: { preload: path.join(here, '../preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  w.once('ready-to-show', () => w.show());
  const keep = () => { if (!w.isDestroyed() && !w.isMinimized() && !w.isMaximized()) config.set('settingsBounds', w.getBounds()); };
  w.on('resized', keep);
  w.on('moved', keep);
  w.on('closed', () => { if (settingsWin === w) settingsWin = null; });
  w.webContents.on('render-process-gone', (_e, d) => { if (quitting || d.reason === 'clean-exit') return; note('settings', `${d.reason} (${d.exitCode})`); if (!w.isDestroyed()) w.destroy(); });
  w.webContents.on('context-menu', (_e, p) => textMenu(w, p));
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', (e) => e.preventDefault());
  w.loadFile(UI, { query: { popup: 'settings' } });
}
// Where it was last time, if that is still on a screen. Otherwise beside the
// chat, on whichever side has room.
function settingsPlace() {
  const old = config.get('settingsBounds');
  if (old && [old.x, old.y, old.width, old.height].every(Number.isFinite)) {
    const a = screen.getDisplayMatching(old).workArea;
    if (old.x < a.x + a.width - 80 && old.x + old.width > a.x + 80 && old.y >= a.y - 10 && old.y < a.y + a.height - 60) return old;
  }
  const size = { width: 820, height: 680 };
  if (!win || win.isDestroyed()) return size;
  const b = win.getBounds();
  const a = screen.getDisplayMatching(b).workArea;
  size.width = Math.min(size.width, a.width);
  size.height = Math.min(size.height, a.height);
  const right = a.x + a.width - (b.x + b.width);
  const left = b.x - a.x;
  const x = right >= left ? Math.min(b.x + b.width, a.x + a.width - size.width) : Math.max(a.x, b.x - size.width);
  return { ...size, x: Math.round(x), y: Math.round(Math.max(a.y, Math.min(b.y, a.y + a.height - size.height))) };
}

function registerIpc(emotes, watcher, people, gotCode, picker, send) {
  let warm; // looks up emote names ahead of the first message
  const calls = {};
  // Settings can be changed in two windows. Each change made in the Settings
  // window counts up, and an older copy from the main window does not undo it.
  let rev = config.get('ui')?.rev || 0;
  const commit = (ui) => {
    const before = JSON.stringify([opt().notifyLive, opt().streamerMode]);
    config.set('ui', ui);
    updates?.changed?.();
    dock.push('config', ui);
    popups.send('config', ui);
    if (cardWins.size) setTimeout(zoomCards, 100);
    if (before !== JSON.stringify([opt().notifyLive, opt().streamerMode])) { live.soon(); watchStreaming(); }
  };
  const handle = (name, fn) => {
    calls[name] = fn;
    ipcMain.handle(name, (e, ...args) => {
      if (win && !win.isDestroyed() && e.senderFrame === win.webContents.mainFrame) return fn(...args);
      if (settingsWin && !settingsWin.isDestroyed() && e.senderFrame === settingsWin.webContents.mainFrame) {
        if (name === 'init') return { ...start(), page: settingsPage };
        if (name === 'popup-close') return settingsWin.close();
        if (SETTINGS.has(name)) return fn(...args);
        throw new Error('blocked');
      }
      const p = popups?.of(e.sender);
      if (!p || e.senderFrame !== p.win.webContents.mainFrame || !(SHARED.has(name) || POPUP_ONLY.has(name))) throw new Error('blocked');
      if (name === 'init') return { config: config.get('ui') || null, tab: p.tab, locked: p.locked, accounts: accounts.summary(), version: app.getVersion(), mac: process.platform === 'darwin', live: live.all(), streaming, recent: hub.replay({ keys: new Set(p.tab.splits.flatMap((s) => s.sources.map((x) => `${x.platform}:${x.channel}`))) }) };
      if (name === 'overlay-lock') return popups.lock(p, true);
      if (name === 'overlay-size') return popups.size(p, ...args);
      if (name === 'popup-close') return p.win.close();
      if (name === 'emote-pick') { if (p.kind === 'emotes' && win && !win.isDestroyed()) win.webContents.send('emote-pick', { split: p.tab.splits[0].id, item: args[0] }); return; }
      return fn(...args);
    });
  };
  // Errors come back as plain text the window can show.
  const attempt = async (fn) => { try { await fn(); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; } };

  const start = () => ({ config: config.get('ui') || null, accounts: accounts.summary(), hasEulerKey: Boolean(secrets.get('euler')), version: app.getVersion(), updateReady, mac: process.platform === 'darwin', live: live.all(), streaming });
  handle('init', () => ({ ...start(), empty: closed && opt().emptyStart !== false, recent: hub.replay({ keys: hub.shown || new Set() }) }));
  handle('config:save', (ui) => {
    if (!ui || typeof ui !== 'object') return;
    if ((ui.rev || 0) < rev) ui = { ...ui, rev, settings: config.get('ui').settings };
    commit(ui);
    toSettings('settings', { settings: ui.settings });
  });
  handle('settings:save', (settings) => {
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return;
    commit({ ...config.get('ui'), settings, rev: ++rev });
    if (win && !win.isDestroyed()) win.webContents.send('settings', { settings, rev });
  });
  handle('bar', (o) => { config.set('bar', o); if (process.platform !== 'darwin') win.setTitleBarOverlay(barColors(o)); });
  handle('browser', () => ({ ...browserState(), folder: extensionDir() }));
  handle('browser-folder', () => { shell.openPath(extensionDir()); });
  handle('settings-open', (page) => openSettingsWindow(page));
  handle('theme', (t) => { nativeTheme.themeSource = themeOf(t); });
  handle('autorun', (on) => { if (app.isPackaged && !dev) app.setLoginItemSettings({ openAtLogin: Boolean(on) }); });
  handle('open-data', () => { shell.openPath(app.getPath('userData')); });
  handle('clear-cache', async () => { await session.defaultSession.clearCache(); });
  handle('obs', () => dock.info());
  handle('obs-reset', () => dock.reset());
  handle('normalize', (p, v) => normalizeChannel(p, v));
  handle('sources', (list) => { mainSources = Array.isArray(list) ? list : []; applySources(); clearTimeout(warm); warm = setTimeout(() => { for (const k of hub.shown || []) { const c = hub.get(k); const room = c?.platform === 'twitch' ? c.meta.roomId : c?.platform === 'kick' ? c.meta.userId : null; if (room && accounts.summary()[c.platform].name) picker.words(c, String(room)); } }, 5000); return hub.statuses(); });
  handle('statuses', () => hub.statuses());
  handle('popup', (tab, kind) => attempt(() => { popups.open(tab, ['overlay', 'emotes'].includes(kind) ? kind : 'window'); }));
  handle('emote-pick', () => {});
  handle('overlay-lock', () => popups.toggleLocks());
  handle('overlay-size', () => {});
  handle('popup-close', () => {});
  handle('streamlink', (key) => openStreamlink(key));
  handle('emotes-reload', async (key, own) => {
    const c = hub.get(key);
    const room = c?.platform === 'twitch' ? c.meta.roomId : c?.platform === 'kick' ? c.meta.userId : null;
    if (!room) return { ok: false, error: 'Not connected to this channel yet.' };
    if (own) picker.forget(c.platform);
    else { picker.forget(c.platform, c.channel); await emotes.reload(c.platform, room); }
    return { ok: true };
  });
  handle('reconnect', (key) => hub.reconnect(key));
  handle('kick-check', async (key) => {
    if (!await hub.get(key)?.userCheck?.()) return;
    // Passing the check once is enough for every Kick chat.
    for (const c of hub.live.values()) if (c.platform === 'kick' && c.last?.action === 'kick-check') c.reconnectNow();
  });
  handle('update-install', installUpdate);
  handle('update-check', () => (updateReady ? { state: 'found', version: updateReady } : updates.check()));
  handle('open', (url) => openUrl(url));
  handle('tray', (on) => setTray(Boolean(on) && process.platform !== 'darwin'));
  handle('wake', () => hub.wake());
  handle('on-top', (v) => { win.setAlwaysOnTop(Boolean(v)); for (const c of cardWins.keys()) if (!c.isDestroyed() && !farCards.has(c)) c.setAlwaysOnTop(Boolean(v)); if (settingsWin && !settingsWin.isDestroyed()) settingsWin.setAlwaysOnTop(Boolean(v)); });
  handle('euler-key', (v) => { secrets.set('euler', String(v || '').trim()); hub.reconnectPlatform('tiktok'); });
  handle('setup-watch', (p) => (p ? watcher.start(p) : watcher.stop()));
  handle('setup-paste', (p, kind, v) => { const hit = clipboardCode(p, v); if (hit?.kind !== kind) return false; gotCode(p, hit); return true; });
  handle('setup-reset', (p) => accounts.saveApp(p, { clientId: '', clientSecret: '' }));
  handle('person', (key, who) => { const c = hub.get(key); return c ? people.get(c.platform, c.channel, who || {}) : {}; });
  handle('copy', (v) => clipboard.writeText(String(v).slice(0, 300)));
  handle('kick-sub', async (name) => { const channel = normalizeChannel('kick', name); return channel ? { channel, ...await picker.kickCheck(channel) } : { ok: false, error: 'That is not a Kick channel name.' }; });
  handle('emote-list', (key) => { const c = hub.get(key); return c ? picker.list(c) : []; });
  handle('emote-about', (key, e) => { const c = hub.get(key); return c && e?.url ? picker.about(c, { name: String(e.name), url: String(e.url) }) : null; });
  handle('emote-names', (key) => {
    const c = hub.get(key);
    return c ? emotes.names(c.platform, c.platform === 'twitch' ? c.meta.roomId : c.meta.userId) : [];
  });
  handle('login', (p) => attempt(() => (p === 'twitch'
    ? accounts.loginTwitch((code) => send('twitch-code', code))
    : accounts.loginKick())));
  handle('login-cancel', (p) => accounts.cancel(p));
  handle('logout', (p) => accounts.logout(p));
  handle('can-mod', (key) => { const c = hub.get(key); return ['twitch', 'kick'].includes(c?.platform) ? people.canMod(c) : false; });
  handle('pin', (key, id, minutes) => attempt(async () => {
    const c = hub.get(key);
    if (c?.platform !== 'twitch') throw new Error('Only Twitch lets apps pin.');
    await accounts.twitchSetPin(c.meta, String(id || ''), minutes);
    c.lookForPin?.(true);
  }));
  handle('moderate', (key, action, what) => attempt(() => {
    const c = hub.get(key);
    if (!c) throw new Error('This channel is not open.');
    if (!['delete', 'timeout', 'ban', 'unban'].includes(action)) throw new Error('Unknown action.');
    return accounts.moderate(c.platform, c.meta, action, what || {});
  }));
  handle('clip-ready', (id) => commands.clipReady(String(id || ''), dev ? 4 : 8, dev ? 300 : 2500));
  handle('command', async (key, text) => {
    const c = hub.get(key);
    if (!c) return { ok: false, error: 'This channel is not open.' };
    try {
      const r = await commands.run(c, String(text).slice(0, 600));
      return typeof r === 'string' ? { ok: true, done: r } : { ok: true, done: r.text, links: r.links, copy: r.copy, clip: r.clip };
    } catch (e) { return { ok: false, error: e.message, settings: e.settings, page: e.page, stream: e.stream }; }
  });
  handle('send', async (key, text, picked, replyTo) => { let missed = []; const r = await attempt(async () => {
    const c = hub.get(key);
    if (!c) throw new Error('This channel is not open.');
    let t = String(text);
    if (t.length > 500) throw new Error('Too long. A message can have 500 characters.');
    const out = await picker.translate(c, t, picked).catch(() => null);
    // Kick's emote tags are long. If they do not all fit, only the picked ones are made.
    if (out && out.text.length <= 500) { t = out.text; missed = out.missed; } else if (c.platform === 'kick') t = kickText(t, picked);
    if (t.length > 500) throw new Error('Too long for Kick. Each Kick emote takes up about 20 letters.');
    return accounts.send(c.platform, c.meta, t, { replyTo: /^[\w-]{8,64}$/.test(replyTo || '') ? replyTo : undefined, repeat: opt().duplicates !== false });
  }); return r.ok && missed.length ? { ...r, missed } : r; });
  return calls;
}

// Loads a JSON address in a real browser window. With show = true the user can
// see it, and complete the site's own check if there is one. Hidden ones take
// turns, and when one is turned away the others do not try for a minute.
let hiddenTurn = Promise.resolve();
let turnedAway = 0;
function browserJson(url, show) {
  if (show) return browserPage(url, true).then((data) => { if (data) turnedAway = 0; return data; });
  hiddenTurn = hiddenTurn.then(async () => {
    if (Date.now() - turnedAway < 60_000) return null;
    const data = await browserPage(url, false);
    if (!data) turnedAway = Date.now();
    return data;
  });
  return hiddenTurn;
}
function browserPage(url, show) {
  return new Promise((resolve) => {
    const w = new BrowserWindow({
      show, width: 520, height: 640, parent: show ? win : undefined, title: 'Kick check', autoHideMenuBar: true,
      webPreferences: { partition: 'persist:kick', sandbox: true, contextIsolation: true },
    });
    let done = false;
    const finish = (v) => { if (done) return; done = true; clearInterval(poll); clearTimeout(limit); if (!w.isDestroyed()) w.destroy(); resolve(v); };
    const poll = setInterval(async () => {
      try {
        const data = JSON.parse(await w.webContents.executeJavaScript('document.body ? document.body.innerText : ""'));
        if (data && typeof data === 'object') finish(data);
      } catch {}
    }, 500);
    const limit = setTimeout(() => finish(null), show ? 180_000 : 9000);
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const stay = (e, to) => { try { if (new URL(to).origin === new URL(url).origin) return; } catch {} e.preventDefault(); };
    w.webContents.on('will-navigate', stay);
    w.webContents.on('will-redirect', stay);
    w.on('closed', () => finish(null));
    w.loadURL(url).catch(() => {});
  });
}
