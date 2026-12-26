import fs from 'node:fs';
import path from 'node:path';

// A small JSON file that is written whole, then swapped in, so a crash or
// power cut cannot leave half a file behind.
export class Store {
  constructor(file, { encode = (s) => s, decode = (s) => s } = {}) {
    this.file = file;
    this.encode = encode;
    this.data = {};
    try { this.data = JSON.parse(decode(fs.readFileSync(file))) || {}; }
    catch (e) { if (e.code !== 'ENOENT') try { fs.copyFileSync(file, `${file}.broken`); } catch {} }
  }
  get(k) { return this.data[k]; }
  set(k, v) { this.data[k] = v; this.timer ??= setTimeout(() => this.flush(), 300); }
  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(`${this.file}.tmp`, this.encode(JSON.stringify(this.data)));
      fs.renameSync(`${this.file}.tmp`, this.file);
    } catch (e) { console.error('Could not save', this.file, e.message); }
  }
}
