// Shared behaviour: status reporting, reconnect with backoff, clean stop.
export class Connector {
  constructor(platform, channel, ctx, emit) {
    this.platform = platform;
    this.channel = channel;
    this.key = `${platform}:${channel}`;
    this.ctx = ctx;
    this.emit = emit;
    this.stopped = false;
    this.attempt = 0;
    this.timers = new Set();
    this.meta = {};
    this.ids = new Set();
    this.oldIds = new Set();
  }

  start() { this.run(); }

  async run() {
    if (this.stopped) return;
    try {
      await this.connect();
    } catch (err) {
      if (!this.stopped) this.retry(err?.message || String(err), err?.retryMs);
    }
  }

  retry(detail, ms) {
    if (this.stopped || this.retryTimer) return;
    this.cleanup();
    // Most drops are over at once, so the first try comes right away.
    const n = this.attempt++;
    const wait = ms ?? (n ? Math.min(30_000, 1500 * 2 ** (n - 1)) + Math.random() * 500 : 250);
    this.status('retrying', `${detail}. Trying again in ${humanWait(wait)}.`);
    this.retryTimer = this.later(() => { this.retryTimer = null; this.run(); }, wait);
  }

  offline(detail, ms) {
    if (this.stopped || this.retryTimer) return;
    this.cleanup();
    this.attempt = 0;
    this.status('offline', detail);
    this.retryTimer = this.later(() => { this.retryTimer = null; this.run(); }, ms);
  }

  reconnectNow() {
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.timers.delete(this.retryTimer); this.retryTimer = null; }
    this.attempt = 0;
    this.cleanup();
    this.run();
  }

  connected() { this.attempt = 0; this.status('connected', ''); }

  status(state, detail = '', extra = {}) {
    this.last = { key: this.key, state, detail, meta: this.meta, ...extra };
    if (!this.stopped) this.emit('status', this.last);
  }

  message(m) {
    if (this.stopped || !m?.user || (m.kind !== 'info' && typeof m.user.name !== 'string')) return;
    if (this.waiting) { this.waiting.push({ m }); return; }
    if (this.known(m.id)) return;
    this.emit('message', { key: this.key, platform: this.platform, channel: this.channel, kind: 'chat', ts: Date.now(), ...m });
  }

  // True if this message was already shown. After a reconnect some platforms
  // send the last few again. Remembers the latest 3,000 to 6,000.
  known(id) {
    if (!id) return false;
    if (this.ids.has(id) || this.oldIds.has(id)) return true;
    this.ids.add(id);
    if (this.ids.size >= 3000) { this.oldIds = this.ids; this.ids = new Set(); }
    return false;
  }

  // The pinned message, or null. Only real changes are passed on.
  setPin(pin) {
    if (this.stopped || (this.pin?.id || null) === (pin?.id || null)) return;
    this.pin = pin;
    this.emit('pin', { key: this.key, platform: this.platform, channel: this.channel, pin });
  }

  // The chat's modes ({ slow, follow, subs, emote, unique }), shown in the split
  // bar. Only what changed has to be given. follow is minutes, or -1 for off.
  setRoom(what) {
    if (this.stopped) return;
    const next = { ...this.room, ...what };
    if (JSON.stringify(next) === JSON.stringify(this.room || {})) return;
    this.room = next;
    this.emit('room', { key: this.key, modes: next });
  }
  // Someone was timed out until this moment (0: may write again).
  setWait(userId, until) { if (!this.stopped && userId) this.emit('room', { key: this.key, userId: String(userId), until }); }

  // Removes one message ({id}), everything by a user ({userId}), or all ({}).
  remove(what) {
    if (this.stopped) return;
    if (this.waiting) { this.waiting.push({ what }); return; }
    this.emit('remove', { key: this.key, ...what });
  }

  // Shows what was said before we joined, then what came in while that loaded.
  // load() lists messages, oldest first. A slow answer is not waited for.
  async before(load) {
    if (this.waiting || this.stopped) return;
    this.waiting = [];
    let late;
    const list = await Promise.race([load().catch(() => []), new Promise((r) => { late = setTimeout(() => r([]), 4000); })]);
    clearTimeout(late);
    const held = this.waiting;
    this.waiting = null;
    if (this.stopped) return;
    for (const m of list || []) this.message({ ...m, history: true });
    if (list?.length) this.emit('sorted', { key: this.key });
    for (const x of held) if (x.m) this.message(x.m); else this.remove(x.what);
  }
  // A plain line in the chat, like "tfue is live!"
  info(text, who = '') { this.message({ id: null, kind: 'info', text, who, user: { id: null, name: '', roles: [] }, parts: [] }); }

  later(fn, ms) {
    const t = setTimeout(() => { this.timers.delete(t); if (!this.stopped) fn(); }, ms);
    this.timers.add(t);
    return t;
  }

  stop() {
    this.stopped = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    this.cleanup();
  }

  cleanup() {}
}

// Opens a socket whose handlers go quiet as soon as it is replaced or closed.
export function openSocket(ctx, url, { onOpen, onText, onClose }) {
  const ws = new ctx.WebSocket(url);
  let live = true;
  ws.addEventListener('open', () => live && onOpen?.());
  // A message in a form nobody has seen before is skipped, not fatal.
  ws.addEventListener('message', (e) => { if (live) try { onText?.(String(e.data)); } catch (err) { console.error('Skipped a message:', err.message); } });
  const done = () => { if (live) { live = false; onClose?.(); } };
  ws.addEventListener('close', done);
  ws.addEventListener('error', done);
  return {
    send: (s) => { if (live && ws.readyState === 1) ws.send(s); },
    close: () => { live = false; try { ws.close(); } catch {} },
  };
}

function humanWait(ms) {
  const s = Math.round(ms / 1000);
  return s < 90 ? `${Math.max(1, s)}s` : `${Math.round(s / 60)} min`;
}

export class RetryError extends Error {
  constructor(message, retryMs) { super(message); this.retryMs = retryMs; }
}

// 90 -> "1m 30s", 600 -> "10m"
export function shortTime(seconds) {
  const out = [];
  let left = Math.max(1, Math.round(seconds) || 1);
  for (const [n, u] of [[86400, 'd'], [3600, 'h'], [60, 'm'], [1, 's']]) if (left >= n) { out.push(`${Math.floor(left / n)}${u}`); left %= n; }
  return out.slice(0, 2).join(' ');
}
