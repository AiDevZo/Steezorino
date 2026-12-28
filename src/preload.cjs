const { contextBridge, ipcRenderer, webFrame } = require('electron');
const call = (name) => (...args) => ipcRenderer.invoke(name, ...args);
const on = (name) => (fn) => ipcRenderer.on(name, (_e, data) => fn(data));
contextBridge.exposeInMainWorld('api', {
  bar: call('bar'), browser: call('browser'), browserFolder: call('browser-folder'), onBrowser: on('browser'),
  openSettings: call('settings-open'), saveSettings: call('settings:save'), onSettings: on('settings'), onSettingsPage: on('settings-page'), clipReady: call('clip-ready'),
  init: call('init'), obs: call('obs'), obsReset: call('obs-reset'), saveConfig: call('config:save'), normalize: call('normalize'), setSources: call('sources'),
  reconnect: call('reconnect'), kickCheck: call('kick-check'), open: call('open'), onTop: call('on-top'), tray: call('tray'), wake: call('wake'),
  emoteNames: call('emote-names'), emoteList: call('emote-list'), emoteAbout: call('emote-about'), kickSub: call('kick-sub'), login: call('login'), eulerKey: call('euler-key'), setupWatch: call('setup-watch'), setupReset: call('setup-reset'), setupPaste: call('setup-paste'), copy: call('copy'), person: call('person'), onSetupCode: on('setup-code'), loginCancel: call('login-cancel'),
  logout: call('logout'), send: call('send'), command: call('command'), moderate: call('moderate'), canMod: call('can-mod'), pin: call('pin'),
  zoom: (f) => webFrame.setZoomFactor(Math.min(4, Math.max(0.5, Number(f) || 1))), theme: call('theme'), autorun: call('autorun'), openData: call('open-data'), clearCache: call('clear-cache'),
  statuses: call('statuses'), popup: call('popup'), popupClose: call('popup-close'), emotePick: call('emote-pick'), onEmotePick: on('emote-pick'), onStartEmpty: on('start-empty'), overlayLock: call('overlay-lock'), overlaySize: call('overlay-size'), streamlink: call('streamlink'), emotesReload: call('emotes-reload'),
  onLocked: on('locked'), onConfig: on('config'), onLive: on('live'), onStreaming: on('streaming'), onChat: on('chat'), onAccounts: on('accounts'), onTwitchCode: on('twitch-code'), onUpdateReady: on('update-ready'), installUpdate: call('update-install'), checkUpdate: call('update-check'), onUpdateProgress: on('update-progress'),
});
