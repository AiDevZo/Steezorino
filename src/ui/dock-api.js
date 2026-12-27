// Stands in for the desktop bridge when the page runs inside OBS. The dock
// follows the Steezorino window: it shows the same tabs and channels, and keeps
// only its own open tab and text size.
(() => {
  const call = (fn) => async (...args) => {
    const r = await fetch('call', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fn, args }) });
    const { value, error } = await r.json();
    if (error) throw new Error(error);
    return value;
  };
  const attempt = (fn) => async (...args) => { try { return await call(fn)(...args); } catch { return { ok: false, error: 'Steezorino is closed.' }; } };
  const nothing = async () => {};
  const own = () => { try { return JSON.parse(localStorage.getItem('dock')) || {}; } catch { return {}; } };

  const chat = new URLSearchParams(location.search).get('chat'); // set inside a site: only this chat
  let feed;
  const on = (name) => (fn) => {
    if (!feed) {
      let lost = false;
      feed = new EventSource(chat ? `events?chat=${encodeURIComponent(chat)}` : 'events');
      // A reset address is over for good, so this page says so and stops trying.
      feed.addEventListener('reset', () => { feed.close(); document.body.className = 'dock ended'; });
      feed.onerror = () => { lost = true; document.body.classList.add('lost'); };
      feed.onopen = () => { if (lost) location.reload(); };
    }
    feed.addEventListener(name, (e) => fn(JSON.parse(e.data)));
  };

  window.api = {
    dock: true,
    init: async () => {
      const got = await call('init')({ chat });
      if (chat) return got;
      const mine = own();
      if (got.config && mine.active) got.config.active = mine.active;
      if (got.config && mine.fontSize) got.config.settings.fontSize = mine.fontSize;
      return got;
    },
    saveConfig: async (c) => { try { localStorage.setItem('dock', JSON.stringify({ active: c.active, fontSize: c.settings.fontSize })); } catch {} },
    setSources: call('statuses'), statuses: call('statuses'), reconnect: call('reconnect'), kickCheck: call('kick-check'), open: call('open'), copy: call('copy'),
    emoteNames: call('emote-names'), emoteList: call('emote-list'), emoteAbout: call('emote-about'), person: call('person'), send: attempt('send'), command: attempt('command'), moderate: attempt('moderate'), clipReady: attempt('clip-ready'), canMod: call('can-mod'), pin: attempt('pin'),
    emotesReload: attempt('emotes-reload'), onLive: on('live'), onStreaming: chat ? on('streaming') : nothing, onChat: on('chat'), onAccounts: on('accounts'), onConfig: on('config'), onSetupCode: nothing, onTwitchCode: nothing, onUpdateReady: nothing,
    onTop: nothing, setupWatch: nothing, installUpdate: nothing,
  };
})();
