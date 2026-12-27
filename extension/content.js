// Puts Steezorino's chat where the site's own chat is, while the app is open and
// the box in the extension is ticked. Otherwise the page stays as it is.
(() => {
  if (window.steezorino) return;
  window.steezorino = true;
  const KICK = location.hostname.endsWith('kick.com');
  const FIND = KICK ? '#channel-chatroom' : '.chat-shell';
  let frame = null;
  let place = null;
  let shown = '';
  let busy = false;
  let again = false;

  // Twitch's own fold-away arrow lies beside the chat and stays. Kick's is inside
  // the chat that is covered, so this one presses it.
  let fold = null;
  function addFold(el) {
    fold = document.createElement('button');
    fold.type = 'button';
    fold.className = 'steezorino-fold';
    fold.title = 'Collapse chat';
    fold.setAttribute('aria-label', 'Collapse chat');
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    for (const [k, v] of Object.entries({ viewBox: '0 0 20 20', width: 20, height: 20, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'aria-hidden': 'true' })) s.setAttribute(k, v);
    p.setAttribute('d', 'M4 16V4M7 10h9M12 6l4 4-4 4');
    s.append(p);
    fold.append(s);
    fold.addEventListener('click', () => [...el.querySelectorAll('button')].find((b) => b !== fold)?.click());
    el.append(fold);
  }

  function off() {
    frame?.remove();
    fold?.remove();
    fold = null;
    place?.removeAttribute('data-steezorino');
    frame = place = null;
    shown = '';
  }
  async function check() {
    if (busy) { again = true; return; }
    busy = true;
    let chat = null;
    try { ({ chat } = await chrome.runtime.sendMessage('chat')); } catch {
      // The extension was updated, switched off or removed. This copy is done.
      if (!chrome.runtime?.id) { off(); clearInterval(timer); window.steezorino = false; }
    }
    busy = false;
    if (again) { again = false; return check(); }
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
    if (KICK) addFold(el);
  }
  // The sites change channel without loading a new page, and rebuild the chat
  // now and then, so this looks again.
  let last = '';
  let n = 0;
  const timer = setInterval(() => {
    const gone = frame && !frame.isConnected;
    if (location.href !== last || gone || (++n % 4 === 0 && !document.hidden)) { last = location.href; check(); }
  }, 1000);
  chrome.runtime.onMessage.addListener((m) => { if (m === 'look') { last = location.href; check(); } });
  chrome.storage.onChanged.addListener(check);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  check();
})();
