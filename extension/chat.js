// Holds the chat page that the app on this computer serves. Its address is
// private, so it is asked for here, out of sight of the site around it.
const chat = new URLSearchParams(location.search).get('chat') || '';
const base = await chrome.runtime.sendMessage('address').catch(() => null);
if (base) {
  const el = document.createElement('iframe');
  el.allow = 'clipboard-write';
  el.src = `${base}?popup=embed&chat=${encodeURIComponent(chat)}`;
  document.body.append(el);
  addEventListener('message', (e) => {
    if (e.source !== el.contentWindow || e.origin !== new URL(base).origin) return;
    if (e.data === 'steezorino:fold') chrome.runtime.sendMessage('fold').catch(() => {});
    if (e.data !== 'steezorino:own-chat') return;
    chrome.storage.local.set({ [chat.startsWith('kick:') ? 'replaceKick' : 'replaceTwitch']: false });
  });
}
