// Puts Steezorino's chat where the site's own chat is, while the app is open and
// the box in the extension is ticked. Otherwise the page stays as it is.
(() => {
  if (window.steezorino) return;
  window.steezorino = true;
  const FIND = location.hostname.endsWith('kick.com') ? '#channel-chatroom' : '.chat-shell';
  let frame = null;
  let place = null;
  let shown = '';
  let busy = false;

  function off() {
    frame?.remove();
    place?.removeAttribute('data-steezorino');
    frame = place = null;
    shown = '';
  }
  async function check() {
    if (busy) return;
    busy = true;
    let chat = null;
    try { ({ chat } = await chrome.runtime.sendMessage('chat')); } catch {
      // The extension was updated, switched off or removed. This copy is done.
      if (!chrome.runtime?.id) { off(); clearInterval(timer); window.steezorino = false; }
    }
    busy = false;
    const el = chat && document.querySelector(FIND);
    if (!el) return off();
    if (frame?.isConnected && place === el && shown === chat) return;
    off();
    place = el;
    shown = chat;
    frame = document.createElement('iframe');
    frame.className = 'steezorino-chat';
    frame.title = 'Steezorino chat';
    frame.allow = 'clipboard-write';
    frame.src = `${chrome.runtime.getURL('chat.html')}?chat=${encodeURIComponent(chat)}`;
    el.setAttribute('data-steezorino', '');
    el.append(frame);
  }
  // The sites change channel without loading a new page, and rebuild the chat
  // now and then, so this looks again.
  let last = '';
  let n = 0;
  const timer = setInterval(() => {
    const gone = frame && !frame.isConnected;
    if (location.href !== last || gone || (++n % 4 === 0 && !document.hidden)) { last = location.href; check(); }
  }, 1000);
  chrome.runtime.onMessage.addListener((m) => { if (m === 'fold' && frame) document.querySelector('.right-column__toggle-visibility button')?.click(); });
  chrome.storage.onChanged.addListener(check);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  check();
})();
