// While a first-time setup is open, notices when the user copies the code it
// is waiting for. Anything that is not exactly such a code is ignored and is
// never stored or sent anywhere.
const WANTED = {
  twitch: { id: /^[a-z0-9]{30}$/ },
  // Kick does not publish the exact form of its codes, so these allow for some variety.
  kick: { id: /^[0-9A-Za-z]{20,32}$/, secret: /^[\w-]{40,100}$/ },
};
const LIMIT = 15 * 60_000;

export function clipboardCode(platform, text) {
  const t = String(text || '').trim();
  for (const [kind, re] of Object.entries(WANTED[platform] || {})) if (re.test(t)) return { kind, value: t };
  return null;
}

export class SetupWatcher {
  constructor(read, onCode) { this.read = read; this.onCode = onCode; }
  start(platform) {
    this.stop();
    if (!WANTED[platform]) return;
    const until = Date.now() + LIMIT;
    let last = null;
    this.timer = setInterval(async () => {
      if (Date.now() > until) return this.stop();
      const run = this.timer;
      const text = await this.read(); // newer Electron answers with a promise
      if (run !== this.timer) return;
      if (text === last) return;
      last = text;
      const hit = clipboardCode(platform, text);
      if (hit) this.onCode(platform, hit);
    }, 400);
  }
  stop() { clearInterval(this.timer); this.timer = null; }
}
