import { app, BrowserWindow, ipcMain, net, safeStorage, shell, Menu, session, clipboard } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hub } from './hub.js';
import { Emotes } from './emotes.js';
import { Accounts } from './accounts.js';
import { People } from './people.js';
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
if (dev) { Object.assign(endpoints, dev.endpoints); app.setPath('userData', dev.userData); }

let win;
let hub;
let config;
let cache;
let secrets;
let accounts;
let updates;
let updateReady = null;
let dock;

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (win?.isMinimized()) win.restore(); win?.focus(); });
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => { hub?.stop(); dock?.stop(); for (const s of [config, cache, secrets]) s?.flush(); });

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
  const calls = registerIpc(emotes, watcher, people, gotCode);
  // What the OBS dock may ask for. Sign-in, setup and settings stay in the window.
  const forDock = new Set(['emote-names', 'person', 'send', 'moderate', 'reconnect', 'kick-check', 'open', 'copy']);
  dock = new Dock({
    dir, config, port: dev?.dockPort, ui: path.dirname(UI),
    hello: () => ({ pins: hub.pins() }),
    call: (fn, args) => {
      if (fn === 'init') return { config: config.get('ui') || null, accounts: accounts.summary(), version: app.getVersion(), mac: process.platform === 'darwin' };
      if (fn === 'statuses') return hub.statuses();
      if (!forDock.has(fn)) throw new Error('blocked');
      return calls[fn](...args);
    },
  });
  dock.start();
  createWindow();
  updates = startUpdates({ feed: dev?.updates, fetch, version: app.getVersion(), onReady: (v) => { updateReady = v; send('update-ready', v); } });
});

function createWindow() {
  const b = config.get('bounds') || { width: 1180, height: 760 };
  win = new BrowserWindow({
    ...b, minWidth: 320, minHeight: 300, backgroundColor: '#141416', title: 'Crosschat', show: false,
    webPreferences: { preload: path.join(here, '../preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
  });
  win.once('ready-to-show', () => win.show());
  const save = () => { if (!win.isMinimized() && !win.isMaximized()) config.set('bounds', win.getBounds()); };
  win.on('resized', save);
  win.on('moved', save);
  win.webContents.setWindowOpenHandler(({ url }) => { openUrl(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('before-input-event', (_e, i) => { if (dev && i.key === 'F12') win.webContents.toggleDevTools(); });
  win.loadFile(UI);
}

function openUrl(url) {
  try { if (['https:', 'http:'].includes(new URL(url).protocol)) shell.openExternal(url); } catch {}
}

function registerIpc(emotes, watcher, people, gotCode) {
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
    config: config.get('ui') || null, accounts: accounts.summary(), hasEulerKey: Boolean(secrets.get('euler')), version: app.getVersion(), updateReady, mac: process.platform === 'darwin',
  }));
  handle('config:save', (ui) => { config.set('ui', ui); dock.push('config', ui); });
  handle('obs', () => dock.info());
  handle('obs-reset', () => dock.reset());
  handle('normalize', (p, v) => normalizeChannel(p, v));
  handle('sources', (list) => { hub.setSources(list); return hub.statuses(); });
  handle('reconnect', (key) => hub.reconnect(key));
  handle('kick-check', (key) => hub.get(key)?.userCheck?.());
  handle('update-install', () => { if (!updateReady || dev) return;
    if (process.platform === 'darwin') openUrl(RELEASES); else updates.quitAndInstall(true, true); });
  handle('open', (url) => openUrl(url));
  handle('on-top', (v) => win.setAlwaysOnTop(Boolean(v)));
  handle('euler-key', (v) => { secrets.set('euler', String(v || '').trim()); hub.reconnectPlatform('tiktok'); });
  handle('setup-watch', (p) => (p ? watcher.start(p) : watcher.stop()));
  handle('setup-paste', (p, kind, v) => { const hit = clipboardCode(p, v); if (hit?.kind !== kind) return false; gotCode(p, hit); return true; });
  handle('setup-reset', (p) => accounts.saveApp(p, { clientId: '', clientSecret: '' }));
  handle('person', (key, who) => { const c = hub.get(key); return c ? people.get(c.platform, c.channel, who || {}) : {}; });
  handle('copy', (v) => clipboard.writeText(String(v).slice(0, 300)));
  handle('emote-names', (key) => {
    const c = hub.get(key);
    return c ? emotes.names(c.platform, c.platform === 'twitch' ? c.meta.roomId : c.meta.userId) : [];
  });
  handle('login', (p) => attempt(() => (p === 'twitch'
    ? accounts.loginTwitch((code) => win.webContents.send('twitch-code', code))
    : accounts.loginKick())));
  handle('login-cancel', (p) => accounts.cancel(p));
  handle('logout', (p) => accounts.logout(p));
  handle('moderate', (key, action, what) => attempt(() => {
    const c = hub.get(key);
    if (!c) throw new Error('This channel is not open.');
    if (!['delete', 'timeout', 'ban', 'unban'].includes(action)) throw new Error('Unknown action.');
    return accounts.moderate(c.platform, c.meta, action, what || {});
  }));
  handle('send', (key, text) => attempt(() => {
    const c = hub.get(key);
    if (!c) throw new Error('This channel is not open.');
    return accounts.send(c.platform, c.meta, String(text).slice(0, 500));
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
