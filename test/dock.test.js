import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { Dock } from '../src/main/dock.js';

const PORT = 37199;
const ask = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((done, fail) => {
  const q = http.request({ host: '127.0.0.1', port: PORT, path: url, method, headers: { host: `127.0.0.1:${PORT}`, ...headers } }, (r) => {
    let text = ''; r.on('data', (d) => { text += d; }); r.on('end', () => done({ code: r.statusCode, text, headers: r.headers }));
  });
  q.on('error', fail); q.end(body);
});

test('the OBS dock answers only its own page', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-'));
  const saved = {};
  const calls = [];
  const make = () => new Dock({ dir, port: PORT, ui: fileURLToPath(new URL('../src/ui', import.meta.url)), config: { get: (k) => saved[k], set: (k, v) => { saved[k] = v; } }, hello: () => ({ pins: [] }), call: async (fn, args) => { calls.push([fn, args]); return 'yes'; } });
  const dock = make();
  dock.start();
  t.after(() => dock.stop());
  await once(dock.server, 'listening');
  const { key } = dock;
  const origin = `http://127.0.0.1:${PORT}`;
  const json = { origin, 'content-type': 'application/json' };
  const body = JSON.stringify({ fn: 'send', args: ['twitch:a', 'hi'] });

  assert.match(dock.info().url, /^file:\/\/\/.*obs-dock-[a-f0-9]{16}\.html$/);
  assert.equal(make().key, key, 'the address never changes');
  assert.equal((await ask(`/${key}/`)).code, 200);
  assert.match((await ask(`/${key}/`)).text, /connect-src 'self'[\s\S]*dock-api\.js[\s\S]*src="app\.js"/);
  assert.equal((await ask('/')).code, 404);
  assert.equal((await ask(`/${'x'.repeat(key.length)}/`)).code, 404, 'wrong key');
  assert.equal((await ask(`/${key}/`, { headers: { host: 'evil.example' } })).code, 404, 'another host name');
  assert.equal((await ask(`/${key}/../main/main.js`)).code, 404);
  assert.equal((await ask(`/${key}/call`, { method: 'POST', body, headers: { ...json, origin: 'https://evil.example' } })).code, 403, 'another site');
  assert.equal((await ask(`/${key}/call`, { method: 'POST', body, headers: { 'content-type': 'application/json' } })).code, 403, 'no origin');
  assert.equal(calls.length, 0);
  assert.equal((await ask(`/${key}/call`, { method: 'POST', body, headers: json })).text, '{"value":"yes"}');
  assert.deepEqual(calls, [['send', ['twitch:a', 'hi']]]);

  const old = dock.info().url;
  const fresh = dock.reset().url;
  assert.notEqual(fresh, old);
  assert.equal((await ask(`/${key}/`)).code, 404, 'the old address is dead at once');
  assert.equal((await ask(`/${key}/call`, { method: 'POST', body, headers: json })).code, 404);
  assert.equal((await ask(`/${dock.key}/`)).code, 200);
  assert.ok(!fs.readFileSync(fileURLToPath(old), 'utf8').includes(key));
  assert.equal(make().info().url, fresh, 'the new one is kept');
});
