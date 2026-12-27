import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';

// Shows the chat inside OBS. OBS can dock any web page, so this serves the
// Steezorino window as one, to this computer only.
//
// Any site or program here could try the port, so every address starts with a
// random key, and requests that name another host or come from another page are
// refused. OBS is given a small file that waits for Steezorino, then opens the
// page, so it does not matter which of the two starts first.
const FILES = { '': ['index.html', 'text/html'], 'app.js': ['app.js', 'text/javascript'], 'style.css': ['style.css', 'text/css'], 'dock-api.js': ['dock-api.js', 'text/javascript'], 'typos.js': ['typos.js', 'text/javascript'], 'settings.js': ['settings.js', 'text/javascript'], 'format.js': ['format.js', 'text/javascript'], 'layout.js': ['layout.js', 'text/javascript'], 'emoji.js': ['emoji.js', 'text/javascript'] };
// The browser extension. Its number comes from the key in extension/manifest.json,
// and a browser never lets a web page or another extension claim it.
export const EXTENSION = 'chrome-extension://bfadbbhajndglgjmfblggnnjajcfclob';
const BEHIND = 4_000_000; // unread bytes after which a stuck dock is dropped; it reloads by itself

export class Dock {
  constructor({ dir, ui, config, port = 37146, call, replay, watching, extension, channel, wanted, state }) {
    Object.assign(this, { ui, config, port, call, replay, watching, extension, channel, onWanted: wanted, state });
    this.dir = dir;
    this.clients = new Map(); // connection -> the one chat it shows, or null for all
    if (!/^[\w-]{32}$/.test(config.get('dockKey') || '') || !/^[a-f0-9]{16}$/.test(config.get('dockId') || '')) this.newAddress();
    this.error = '';
  }

  newAddress() {
    this.config.set('dockKey', randomBytes(24).toString('base64url'));
    this.config.set('dockId', randomBytes(8).toString('hex'));
  }
  get key() { return this.config.get('dockKey'); }
  get file() { return path.join(this.dir, `obs-dock-${this.config.get('dockId')}.html`); }

  writeFile() {
    try { fs.mkdirSync(this.dir, { recursive: true }); fs.writeFileSync(this.file, waitingPage(`${this.origin()}/${this.key}/`)); }
    catch (e) { this.error = `The OBS dock could not start: ${e.message}`; }
  }

  // Ends the old address everywhere at once and makes a new one.
  reset() {
    this.push('reset', true);
    try { fs.writeFileSync(this.file, RESET_PAGE); } catch {}
    this.newAddress();
    this.writeFile();
    for (const r of this.clients.keys()) r.end();
    this.clients.clear();
    return this.info();
  }

  start() {
    this.server = http.createServer((q, r) => this.serve(q, r).catch(() => { if (!r.headersSent) r.writeHead(500); r.end(); }));
    this.server.on('error', (e) => { this.error = e.code === 'EADDRINUSE' ? 'Another program is using the OBS dock\'s port. Close it, then restart Steezorino.' : `The OBS dock could not start: ${e.message}`; });
    this.server.listen(this.port, '127.0.0.1');
    this.writeFile();
    this.beat = setInterval(() => { for (const r of this.clients.keys()) r.write(':\n\n'); }, 20_000);
  }

  origin() { return `http://127.0.0.1:${this.port}`; }
  info() { return { url: pathToFileURL(this.file).href, error: this.error }; }

  // inSite: only to chats inside a site (true), or only to the others (false).
  push(name, data, inSite) {
    if (!this.clients.size) return;
    let text = null;
    for (const [r, only] of this.clients) {
      if (inSite !== undefined && inSite !== Boolean(only)) continue;
      if (r.writableLength > BEHIND) { r.destroy(); continue; }
      // A chat inside a site gets its own channel only.
      const mine = only && name === 'chat' ? data.filter((x) => x.data.key === only.key) : data;
      if (mine === data) r.write(text ??= frame(name, data)); else if (mine.length) r.write(frame(name, mine));
    }
  }

  allowed(q) {
    if (q.headers.host !== `127.0.0.1:${this.port}`) return false;
    const got = Buffer.from(q.url.split('/')[1] || '');
    const want = Buffer.from(this.key);
    return got.length === want.length && timingSafeEqual(got, want);
  }

  // The browser extension says which stream is open. It can do nothing else here.
  async fromBrowser(q, r) {
    const head = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Access-Control-Allow-Origin': EXTENSION, 'Access-Control-Allow-Headers': 'content-type', Vary: 'Origin' };
    const end = (code, out) => { r.writeHead(code, out ? { ...head, 'Content-Type': 'application/json' } : head); r.end(out && JSON.stringify(out)); };
    if (q.headers.host !== `127.0.0.1:${this.port}` || q.headers.origin !== EXTENSION) { r.writeHead(404); return r.end(); }
    if (q.method === 'OPTIONS') return end(204);
    if (q.method !== 'POST' || !/^application\/json\b/.test(q.headers['content-type'] || '')) return end(405);
    let body = '';
    for await (const part of q) { body += part; if (body.length > 2000) return end(413); }
    let said;
    try { said = JSON.parse(body); } catch { return end(400); }
    this.watching?.(said && typeof said === 'object' ? said : {});
    end(200, { ok: true, chat: `${this.origin()}/${this.key}/`, extension: this.extension });
  }

  async serve(q, r) {
    if (q.url === '/watching') return this.fromBrowser(q, r);
    const head = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY' };
    const refuse = (code) => { r.writeHead(code, head); r.end(); };
    if (!this.allowed(q)) return refuse(404);
    const [name, query] = q.url.slice(this.key.length + 2).split('?');
    const asks = new URLSearchParams(query || '');

    if (q.method === 'POST' && name === 'call') {
      if (q.headers.origin !== this.origin() || q.headers['content-type'] !== 'application/json') return refuse(403);
      let body = '';
      for await (const part of q) { body += part; if (body.length > 10_000) return refuse(413); }
      let out;
      try { const { fn, args } = JSON.parse(body); out = { value: await this.call(fn, Array.isArray(args) ? args : []) }; }
      catch (e) { out = { error: e.message }; }
      r.writeHead(200, { ...head, 'Content-Type': 'application/json' });
      return r.end(JSON.stringify(out));
    }
    if (q.method !== 'GET') return refuse(405);
    if (name === 'ready.js') { r.writeHead(200, { ...head, 'Content-Type': 'text/javascript' }); return r.end(''); }
    if (name === 'events') {
      if (this.clients.size >= 24) return refuse(503);
      const only = asks.has('chat') ? this.channel(asks.get('chat')) : null;
      if (asks.has('chat') && !only) return refuse(400);
      r.writeHead(200, { ...head, 'Content-Type': 'text/event-stream' });
      // One that was hidden missed changes too, like Streamer Mode going on.
      if (asks.has('again')) for (const [k, v] of Object.entries(this.state?.() || {})) r.write(frame(k, v));
      r.write(frame('chat', this.replay(only?.key)));
      this.clients.set(r, only);
      if (only) this.onWanted();
      // A page that is loaded again comes back within moments.
      r.on('close', () => { this.clients.delete(r); if (only) setTimeout(() => this.onWanted(), 8000).unref?.(); });
      return;
    }
    if (!Object.hasOwn(FILES, name)) return refuse(404);
    const [file, type] = FILES[name];
    let text = fs.readFileSync(path.join(this.ui, file), 'utf8');
    if (!name) text = text.replace("default-src 'none';", "default-src 'none'; connect-src 'self';").replace('<script src="app.js"', '<script src="dock-api.js"></script>\n<script src="app.js"');
    // The chat may sit inside the extension's page on these two sites, nowhere else.
    const inside = !name && asks.get('popup') === 'embed';
    if (inside) { delete head['X-Frame-Options']; head['Content-Security-Policy'] = `frame-ancestors ${EXTENSION} https://www.twitch.tv https://kick.com`; }
    r.writeHead(200, { ...head, 'Content-Type': `${type}; charset=utf-8` });
    r.end(text);
  }

  // The channels that chats inside a site need.
  sources() { return [...this.clients.values()].filter(Boolean).map(({ platform, channel }) => ({ platform, channel })); }

  stop() { clearInterval(this.beat); for (const r of this.clients.keys()) r.end(); this.server?.close(); }
}

const frame = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;

const LOOK = `<!doctype html>
<meta charset="utf-8">
<title>Steezorino</title>
<style>body{margin:0;height:100vh;display:grid;place-items:center;background:#141416;color:#9a9aa5;font:14px "Segoe UI",system-ui,sans-serif;text-align:center}</style>`;
const RESET_PAGE = `${LOOK}\n<p>This address was reset. Copy the new one from Settings in Steezorino.</p>\n`;
const waitingPage = (url) => `${LOOK}
<p>Open Steezorino and your chat appears here.</p>
<script>
const url = ${JSON.stringify(url)};
(function check() {
  const s = document.createElement('script');
  s.src = url + 'ready.js?' + Date.now();
  s.onload = () => location.replace(url);
  s.onerror = () => { s.remove(); setTimeout(check, 2000); };
  document.head.append(s);
})();
</script>
`;
