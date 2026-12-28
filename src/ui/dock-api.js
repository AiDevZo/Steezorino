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
  let ended = false;
  const wanted = []; // [event, what to do]
  function open(again) {
    let lost = false;
    feed = new EventSource(chat ? `events?chat=${encodeURIComponent(chat)}${again ? '&again=1' : ''}` : 'events');
    // A reset address is over for good, so this page says so and stops trying.
    feed.addEventListener('reset', () => { ended = true; feed.close(); document.body.className = 'dock ended'; });
    feed.onerror = () => { lost = true; document.body.classList.add('lost'); };
    feed.onopen = () => { if (lost) location.reload(); };
    for (const [name, fn] of wanted) feed.addEventListener(name, fn);
  }
  const on = (name) => (fn) => {
    const hear = (e) => fn(JSON.parse(e.data));
    wanted.push([name, hear]);
    if (feed) feed.addEventListener(name, hear); else open();
  };
  // A browser allows only six open lines, and a chat nobody sees needs none. The
  // app keeps the chat connected and gives what was missed when it is seen again.
  if (chat) {
    let wait;
    const rest = () => { clearTimeout(wait); if (document.hidden) wait = setTimeout(() => { if (feed && !ended && document.hidden) { feed.close(); feed = null; } }, 5000); else if (!feed && !ended && wanted.length) open(true); };
    document.addEventListener('visibilitychange', rest);
    rest();
  }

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
    emoteNames: call('emote-names'), emoteList: call('emote-list'), emoteAbout: call('emote-about'), person: call('person'), send: attempt('send'), command: attempt('command'), moderate: attempt('moderate'), clipReady: attempt('clip-ready'), canMod: call('can-mod'), pin: attempt('pin'), card: chat ? null : attempt('card'),
    emotesReload: attempt('emotes-reload'), onLive: on('live'), onStreaming: chat ? on('streaming') : nothing, onChat: on('chat'), onAccounts: on('accounts'), onConfig: on('config'), onSetupCode: nothing, onTwitchCode: nothing, onUpdateReady: nothing,
    onTop: nothing, setupWatch: nothing, installUpdate: nothing,
  };
})();
