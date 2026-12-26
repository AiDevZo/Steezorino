import { app, BrowserWindow, ipcMain, net, safeStorage, shell, Menu, session, clipboard, powerMonitor, Tray } from 'electron';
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

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', showWindow);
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
  quitting = true; hub?.stop(); dock?.stop(); tray?.destroy(); tray = null; for (const s of [config, cache, secrets]) s?.flush(); });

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
    if (channel === 'chat' || channel === 'accounts') dock?.push(channel, data);
  };
  const emotes = new Emotes(fetch);
  accounts = new Accounts({ fetch, secrets, endpoints, openUrl, onChange: () => { send('accounts', accounts.summary()); hub?.refreshBadges(); } });
  const badges = new Badges({ accounts, endpoints });
  const people = new People({ fetch, endpoints, accounts });
  commands = new Commands({ accounts, fetch, endpoints, recent: (key) => hub.messages(key) });
  const picker = new Picker({
    fetch, endpoints, accounts, emotes, browserJson,
    open: () => [...hub.live.values()].filter((c) => c.platform === 'kick').map((c) => c.channel),
    added: () => (config.get('ui')?.kickSubs || []).filter((x) => typeof x === 'string').slice(0, 30),
  });
  hub = new Hub({
    fetch, emotes, badges, endpoints, cache, browserJson, pinEvery: dev?.pinEvery, twitchPin: (id) => accounts.twitchPin(id),
    WebSocket: globalThis.WebSocket,
    eulerKey: () => secrets.get('euler') || '',
    tiktok: () => import(dev?.tiktok || 'tiktok-live-connector'),
  }, (batch) => send('chat', batch));

  // A Mac needs its menu bar for copy, paste and quit to work.
  Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]) : null);
  session.defaultSession.setPermissionRequestHandler((_w, _p, cb) => cb(false));
  // A copied secret stays in this process; the window only learns it arrived.
  const gotCode = (p, { kind, value }) => {
    accounts.saveApp(p, kind === 'secret' ? { clientSecret: value } : { clientId: value });
    send('setup-code', { platform: p, kind });
  };
  const watcher = new SetupWatcher(() => clipboard.readText(), (p, hit) => { gotCode(p, hit); if (hit.kind === 'secret') clipboard.clear(); });
  const calls = registerIpc(emotes, watcher, people, gotCode, picker);
  // What the OBS dock may ask for. Sign-in, setup and settings stay in the window.
  const forDock = new Set(['emote-about', 'emote-names', 'emote-list', 'person', 'send', 'command', 'moderate', 'can-mod', 'pin', 'reconnect', 'kick-check', 'open', 'copy']);
  dock = new Dock({
    dir, config, port: dev?.dockPort, ui: path.dirname(UI),
    replay: () => hub.replay(),
    call: (fn, args) => {
      if (fn === 'init') return { config: config.get('ui') || null, accounts: accounts.summary(), version: app.getVersion(), mac: process.platform === 'darwin' };
      if (fn === 'statuses') return hub.statuses();
      if (!forDock.has(fn)) throw new Error('blocked');
      return calls[fn](...args);
    },
  });
  dock.start();
  createWindow();
  // Connections do not survive sleep, and waiting for each to notice is slow.
  powerMonitor.on('resume', () => setTimeout(() => hub.reconnectAll(), 2500));
  updates = startUpdates({ feed: dev?.updates, fetch, version: app.getVersion(), onProgress: (p) => send('update-progress', p), onReady: (v) => { updateReady = v; send('update-ready', v); drawTray(); } });
});

function createWindow() {
  const b = config.get('bounds') || { width: 1180, height: 760 };
  win = new BrowserWindow({
    ...b, minWidth: 320, minHeight: 300, backgroundColor: '#141416', title: 'Steezorino', show: false,
    webPreferences: { preload: path.join(here, '../preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.once('ready-to-show', () => win.show());
  win.on('close', (e) => {
    if (quitting || !tray) return;
    e.preventDefault();
    win.hide();
    clearTimeout(restTimer);
    restTimer = setTimeout(rest, dev?.restAfter ?? 60_000);
  });
  win.on('show', () => clearTimeout(restTimer));
  win.on('query-session-end', () => { quitting = true; }); // Windows is shutting down
  recover();
  win.webContents.on('context-menu', (_e, p) => textMenu(p));
  const save = () => { if (win && !win.isMinimized() && !win.isMaximized()) config.set('bounds', win.getBounds()); };
  win.on('resized', save);
  win.on('moved', save);
  win.webContents.setWindowOpenHandler(({ url }) => { openUrl(url); return { action: 'deny' }; });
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

// Right-click in a text box: spelling suggestions first, then the usual.
function textMenu(p) {
  const wc = win.webContents;
  const items = [];
  if (p.isEditable && p.misspelledWord) {
    for (const word of p.dictionarySuggestions.slice(0, 5)) items.push({ label: word, click: () => wc.replaceMisspelling(word) });
    if (!items.length) items.push({ label: 'No suggestions', enabled: false });
    items.push({ type: 'separator' }, { label: `Add "${p.misspelledWord}" to dictionary`, click: () => wc.session.addWordToSpellCheckerDictionary(p.misspelledWord) }, { type: 'separator' });
  }
  const can = p.editFlags;
  if (p.isEditable) items.push({ role: 'cut', enabled: can.canCut }, { role: 'copy', enabled: can.canCopy }, { role: 'paste', enabled: can.canPaste }, { role: 'selectAll', enabled: can.canSelectAll });
  else if (p.selectionText.trim()) items.push({ role: 'copy' });
  if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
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

function openUrl(url) {
  try { if (['https:', 'http:'].includes(new URL(url).protocol)) shell.openExternal(url); } catch {}
}

function registerIpc(emotes, watcher, people, gotCode, picker) {
  const calls = {};
  const handle = (name, fn) => {
    calls[name] = fn;
    ipcMain.handle(name, (e, ...args) => {
      if (e.senderFrame !== win?.webContents.mainFrame) throw new Error('blocked');
      return fn(...args);
    });
  };
  // Errors come back as plain text the window can show.
  const attempt = async (fn) => { try { await fn(); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; } };

  handle('init', () => ({
    config: config.get('ui') || null, accounts: accounts.summary(), hasEulerKey: Boolean(secrets.get('euler')), version: app.getVersion(), updateReady, mac: process.platform === 'darwin', recent: hub.replay(),
  }));
  handle('config:save', (ui) => { config.set('ui', ui); dock.push('config', ui); });
  handle('obs', () => dock.info());
  handle('obs-reset', () => dock.reset());
  handle('normalize', (p, v) => normalizeChannel(p, v));
  handle('sources', (list) => { hub.setSources(list); return hub.statuses(); });
  handle('reconnect', (key) => hub.reconnect(key));
  handle('kick-check', (key) => hub.get(key)?.userCheck?.());
  handle('update-install', installUpdate);
  handle('update-check', () => (updateReady ? { state: 'found', version: updateReady } : updates.check()));
  handle('open', (url) => openUrl(url));
  handle('tray', (on) => setTray(Boolean(on) && process.platform !== 'darwin'));
  handle('wake', () => hub.wake());
  handle('on-top', (v) => win.setAlwaysOnTop(Boolean(v)));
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
    ? accounts.loginTwitch((code) => win.webContents.send('twitch-code', code))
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
  handle('command', async (key, text) => {
    const c = hub.get(key);
    if (!c) return { ok: false, error: 'This channel is not open.' };
    try { return { ok: true, done: await commands.run(c, String(text).slice(0, 600)) }; } catch (e) { return { ok: false, error: e.message, settings: e.settings, page: e.page }; }
  });
  handle('send', (key, text, picked) => attempt(() => {
    const c = hub.get(key);
    if (!c) throw new Error('This channel is not open.');
    let t = String(text).slice(0, 500);
    if (c.platform === 'kick') t = kickText(t, picked);
    if (t.length > 500) throw new Error('Too long for Kick. Each Kick emote takes up about 20 letters.');
    return accounts.send(c.platform, c.meta, t);
  }));
  return calls;
}

// Loads a JSON address in a real browser window. With show = true the user can
// see it, and complete the site's own check if there is one.
function browserJson(url, show) {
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
    w.on('closed', () => finish(null));
    w.loadURL(url).catch(() => {});
  });
}
