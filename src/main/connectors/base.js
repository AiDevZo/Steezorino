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
    const wait = ms ?? Math.min(30_000, 1500 * 2 ** this.attempt++) + Math.random() * 500;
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
    if (this.stopped) return;
    this.emit('message', { key: this.key, platform: this.platform, channel: this.channel, kind: 'chat', ts: Date.now(), ...m });
  }

  // The pinned message, or null. Only real changes are passed on.
  setPin(pin) {
    if (this.stopped || (this.pin?.id || null) === (pin?.id || null)) return;
    this.pin = pin;
    this.emit('pin', { key: this.key, platform: this.platform, channel: this.channel, pin });
  }

  // Removes one message ({id}), everything by a user ({userId}), or all ({}).
  remove(what) { if (!this.stopped) this.emit('remove', { key: this.key, ...what }); }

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
