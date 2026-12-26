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
  constructor({ dir, ui, config, port = 37146, call, replay, watching }) {
    Object.assign(this, { ui, config, port, call, replay, watching });
    this.dir = dir;
    this.clients = new Set();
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
    for (const r of this.clients) r.end();
    this.clients.clear();
    return this.info();
  }

  start() {
    this.server = http.createServer((q, r) => this.serve(q, r).catch(() => { if (!r.headersSent) r.writeHead(500); r.end(); }));
    this.server.on('error', (e) => { this.error = e.code === 'EADDRINUSE' ? 'Another program is using the OBS dock\'s port. Close it, then restart Steezorino.' : `The OBS dock could not start: ${e.message}`; });
    this.server.listen(this.port, '127.0.0.1');
    this.writeFile();
    this.beat = setInterval(() => { for (const r of this.clients) r.write(':\n\n'); }, 20_000);
  }

  origin() { return `http://127.0.0.1:${this.port}`; }
  info() { return { url: pathToFileURL(this.file).href, error: this.error }; }

  push(name, data) {
    if (!this.clients.size) return;
    const text = frame(name, data);
    for (const r of this.clients) if (r.writableLength > BEHIND) r.destroy(); else r.write(text);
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
    for await (const part of q) { body += part; if (body.length > 1000) return end(413); }
    let said;
    try { said = JSON.parse(body); } catch { return end(400); }
    this.watching?.(said && typeof said === 'object' ? said : {});
    end(200, { ok: true });
  }

  async serve(q, r) {
    if (q.url === '/watching') return this.fromBrowser(q, r);
    const head = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY' };
    const refuse = (code) => { r.writeHead(code, head); r.end(); };
    if (!this.allowed(q)) return refuse(404);
    const name = q.url.slice(this.key.length + 2).split('?')[0];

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
      if (this.clients.size >= 10) return refuse(503);
      r.writeHead(200, { ...head, 'Content-Type': 'text/event-stream' });
      r.write(frame('chat', this.replay()));
      this.clients.add(r);
      r.on('close', () => this.clients.delete(r));
      return;
    }
    if (!Object.hasOwn(FILES, name)) return refuse(404);
    const [file, type] = FILES[name];
    let text = fs.readFileSync(path.join(this.ui, file), 'utf8');
    if (!name) text = text.replace("default-src 'none';", "default-src 'none'; connect-src 'self';").replace('<script src="app.js"', '<script src="dock-api.js"></script>\n<script src="app.js"');
    r.writeHead(200, { ...head, 'Content-Type': `${type}; charset=utf-8` });
    r.end(text);
  }

  stop() { clearInterval(this.beat); for (const r of this.clients) r.end(); this.server?.close(); }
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
