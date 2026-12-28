import test from 'node:test';
import assert from 'node:assert/strict';
import { tidy, place, order, neighbour } from '../src/ui/layout.js';
import { formatTime, uptime, HOTKEYS, comboOf, goodCombo, compileFilter, parseLengths, shortLength } from '../src/ui/format.js';
import { kickLive, hasStreaming } from '../src/main/live.js';
import { kickModes, KickConnector } from '../src/main/connectors/kick.js';
import { twitchModes } from '../src/main/connectors/twitch.js';
import { Connector, shortTime, pacer } from '../src/main/connectors/base.js';
import { Hub } from '../src/main/hub.js';
import { Dock, EXTENSION } from '../src/main/dock.js';
import { channelOf } from '../extension/where.js';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

test('splits: place, order, repair', () => {
  const one = tidy(null, ['a', 'b']);
  assert.deepEqual(order(one), ['a', 'b']);
  const down = place(one, ['a', 'b', 'c'], 'c', 'a', 'bottom');
  assert.deepEqual(order(down), ['a', 'c', 'b']);
  assert.equal(down.kids[0].dir, 'col');
  assert.deepEqual(order(tidy(down, ['c', 'b'])), ['c', 'b']); // a is gone, the column folds up
  for (const bad of [5, 'x', { kids: [null, { kids: [] }, { id: 'zz' }] }, { dir: 'col', kids: [{ id: 'a', size: -4 }, { id: 'a' }] }]) assert.deepEqual(order(tidy(bad, ['a', 'b'])).sort(), ['a', 'b']);
});
test('splits: hundreds of random moves never lose or double one', () => {
  let ids = ['s0']; let tree = tidy(null, ids); let n = 1;
  const pick = (l) => l[Math.floor(Math.random() * l.length)];
  for (let i = 0; i < 800; i++) {
    if (ids.length > 1 && Math.random() < 0.4) { const gone = pick(ids); ids = ids.filter((x) => x !== gone); tree = tidy(tree, ids); }
    else if (Math.random() < 0.5) { const id = `s${n++}`; const at = pick(ids); ids = [...ids, id]; tree = place(tree, ids, id, at, pick(['left', 'right', 'top', 'bottom'])); }
    else tree = place(tree, ids, pick(ids), pick(ids), pick(['left', 'right', 'top', 'bottom']));
    assert.deepEqual(order(tree).sort(), [...ids].sort());
  }
});
test('the arrow keys find the split beside', () => {
  const b = (left, top) => ({ left, top, width: 10, height: 10 });
  const all = [b(0, 0), b(10, 0), b(0, 10)];
  assert.equal(neighbour(all[0], all, 'right'), 1);
  assert.equal(neighbour(all[0], all, 'below'), 2);
  assert.equal(neighbour(all[0], all, 'left'), -1);
});
test('times, lengths and shortcuts', () => {
  const at = new Date(2026, 0, 2, 15, 4, 5).getTime();
  assert.equal(formatTime(at, 'h:mm a').toLowerCase(), '3:04 pm');
  assert.equal(formatTime(at, 'hh:mm:ss'), '15:04:05');
  assert.match(uptime(at, at + 3_720_000), /1h/);
  assert.deepEqual(parseLengths('10m, 1h 7d').map(shortLength), ['10m', '1h', '7d']);
  assert.deepEqual([5, 90, 600, 86400, 0].map(shortTime), ['5s', '1m 30s', '10m', '1d', '1s']);
  assert.equal(comboOf({ key: 'w', ctrlKey: true }), 'Ctrl+W');
  assert.equal(new Set(HOTKEYS.map((x) => x[2]).filter(Boolean)).size, HOTKEYS.filter((x) => x[2]).length);
  assert.ok(HOTKEYS.every((x) => !x[2] || goodCombo(x[2])));
  assert.equal(goodCombo('A'), false);
});
test('filters', () => {
  const f = compileFilter('user: Ann\nbadge: moderator\nhello');
  const m = (name, roles = []) => ({ user: { name, login: name, roles }, platform: 'twitch' });
  assert.deepEqual([f(m('ann'), ''), f(m('x', ['mod']), ''), f(m('x'), 'Say HELLO'), f(m('x'), 'no')], [true, true, true, false]);
  assert.equal(compileFilter('  '), null);
});
test('room modes and live state', () => {
  assert.deepEqual(twitchModes({ slow: '30' }), { slow: 30 });
  assert.equal(twitchModes({ 'followers-only': '-1' }).follow, -1);
  assert.equal(kickModes({ slow_mode: true, message_interval: 6 }).slow, 6);
  assert.doesNotThrow(() => kickModes({}));
  assert.equal(kickLive(null)?.live ?? false, false);
  assert.equal(hasStreaming('"obs64.exe","1"'), true);
  assert.equal(hasStreaming('"chrome.exe","1"'), false);
});
test('connections are spread out, and ones no longer wanted take no turn', async () => {
  let now = 0; const later = []; const done = [];
  const pace = pacer({ twitch: [3, 1000] }, () => now, (fn, ms) => { later.push([now + ms, fn]); return 1; });
  const old = new Set();
  for (let i = 0; i < 8; i++) pace('twitch', () => !old.has(i)).then(() => done.push(i));
  pace('youtube').then(() => done.push('yt'));
  await null; await null;
  assert.deepEqual(done, [0, 1, 2, 'yt']);
  old.add(3); old.add(4);
  now = 1000; later.shift()[1](); await null; await null;
  assert.deepEqual(done.slice(4), [3, 4, 5, 6, 7]); // 3 and 4 only give up
});
test('a busy chat does not push out a quiet one, and order stays', () => {
  const hub = new Hub({}, () => {});
  for (const k of ['a', 'b']) hub.live.set(k, { stop() {} });
  const say = (key, i) => hub.push('message', { key, id: `${key}${i}`, user: { id: '1' }, ts: i });
  for (let i = 0; i < 5; i++) say('a', i);
  for (let r = 0; r < 6; r++) { for (let i = 0; i < 1000; i++) say('b', r * 1000 + i); hub.flush(); }
  clearTimeout(hub.timer);
  assert.equal(hub.messages('a').length, 5);
  assert.ok(hub.messages('b').length <= 900);
  const all = hub.replay().filter((x) => x.type === 'message');
  assert.equal(all.filter((x) => x.data.key === 'a').length, 5);
  assert.equal(all.at(-1).data.id, 'b5999');
  assert.ok(hub.replay({ room: 100 }).filter((x) => x.type === 'message').length <= 100);
  assert.deepEqual([...new Set(hub.replay({ keys: new Set(['a']) }).map((x) => x.data.key))], ['a']);
});
test('the browser extension knows a channel page from any other page', () => {
  const c = (u) => { const x = channelOf(u); return x && `${x.platform}:${x.channel}`; };
  assert.equal(c('https://www.twitch.tv/Jynxzi'), 'twitch:Jynxzi');
  assert.equal(c('https://www.twitch.tv/jynxzi?referrer=raid'), 'twitch:jynxzi');
  assert.equal(c('https://www.twitch.tv/jynxzi/about'), 'twitch:jynxzi');
  assert.equal(c('https://m.twitch.tv/tfue'), 'twitch:tfue');
  assert.equal(c('https://www.twitch.tv/popout/tfue/chat?popout='), 'twitch:tfue');
  assert.equal(c('https://www.twitch.tv/moderator/tfue'), 'twitch:tfue');
  assert.equal(c('https://player.twitch.tv/?channel=tfue&parent=x'), 'twitch:tfue');
  assert.equal(c('https://kick.com/some-one'), 'kick:some-one');
  assert.equal(c('https://player.kick.com/xqc'), 'kick:xqc');
  assert.equal(c('https://kick.com/popout/xqc/chat'), 'kick:xqc');
  for (const u of ['https://www.twitch.tv/', 'https://www.twitch.tv/directory/following', 'https://www.twitch.tv/videos/123', 'https://www.twitch.tv/settings/profile', 'https://kick.com/', 'https://kick.com/browse', 'https://kick.com/xqc/videos/abc-1', 'https://kick.com/category/irl', 'https://kick.com.evil.com/xqc', 'https://eviltwitch.tv/x1', 'http://www.twitch.tv/tfue', 'https://google.com/twitch.tv/tfue', 'javascript:1', '', 'https://www.twitch.tv/<b>']) assert.equal(c(u), null, u);
});
test('only the extension itself may say what is watched', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-')); const data = { }; const got = [];
  const dock = new Dock({ dir, ui: dir, port: 37199, config: { get: (k) => data[k], set: (k, v) => { data[k] = v; } }, call: () => {}, replay: () => [], watching: (x) => got.push(x), channel: () => null, wanted: () => {} });
  dock.start(); await new Promise((r) => dock.server.on('listening', r));
  const ask = (headers, body = '{"platform":"twitch","channel":"tfue"}', method = 'POST', host = '127.0.0.1:37199') => new Promise((ok) => { const q = http.request({ port: 37199, host: '127.0.0.1', path: '/watching', method, headers: { host, 'content-type': 'application/json', ...headers } }, (r) => { r.resume(); ok(r.statusCode); }); q.end(method === 'POST' ? body : undefined); });
  assert.equal(await ask({ origin: EXTENSION }), 200);
  assert.equal(await ask({}), 404);
  assert.equal(await ask({ origin: 'https://evil.com' }), 404);
  assert.equal(await ask({ origin: 'null' }), 404);
  assert.equal(await ask({ origin: `chrome-extension://${'a'.repeat(32)}` }), 404);
  assert.equal(await ask({ origin: EXTENSION }, undefined, 'POST', 'evil.com:37199'), 404);
  assert.equal(await ask({ origin: EXTENSION }, 'x'.repeat(5000)), 413);
  assert.equal(await ask({ origin: EXTENSION }, 'nope'), 400);
  assert.equal(await ask({ origin: EXTENSION }, undefined, 'GET'), 405);
  assert.equal(got.length, 1);
  const key = JSON.parse(fs.readFileSync(new URL('../extension/manifest.json', import.meta.url))).key;
  const id = [...createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32)].map((x) => String.fromCharCode(97 + parseInt(x, 16))).join('');
  assert.equal(EXTENSION, `chrome-extension://${id}`);
  dock.stop(); dock.server.closeAllConnections();
});

test('a live Kick channel has its picture, and only from its own number', () => {
  assert.equal(kickLive({ is_live: true, channel_id: 668, session_title: 'x' }).picture, 'https://web.kick.com/api/v1/channels/668/thumbnail.jpeg?height=360');
  assert.equal(kickLive({ is_live: true, channel_id: '1/../x' }).picture, '');
});

test('a chat kept ready is handed over with what it has, and closed where it was', () => {
  const sent = [];
  const hub = new Hub({}, (b) => sent.push(...b.filter((x) => hub.shown.has(x.data.key))));
  for (const k of ['a', 'b']) hub.live.set(k, { key: k, stop() {}, last: { key: k, state: 'connected' } });
  assert.deepEqual(hub.show(new Set(['a'])).map((x) => x.type), ['status', 'sorted'].slice(0, 1));
  hub.push('message', { key: 'b', id: 'b1', ts: 1 });
  hub.push('message', { key: 'a', id: 'a1', ts: 1 });
  const news = hub.show(new Set(['b']));
  assert.deepEqual(sent.map((x) => x.data.id), ['a1']); // the one not shown stayed out
  assert.deepEqual(news.map((x) => x.type), ['closed', 'status', 'message', 'sorted']);
  assert.equal(news[2].data.replay, true);
  assert.deepEqual(hub.show(new Set(['b'])), []);
  clearTimeout(hub.timer);
});
test('new messages are not held up by a slow list of older ones', async () => {
  const out = [];
  const c = new Connector('twitch', 'x', {}, (type, d) => out.push(d.text || type));
  const say = (text) => c.message({ id: text, text, user: { name: 'u' } });
  let give;
  const done = c.before(() => new Promise((r) => { give = r; }));
  say('new');
  assert.deepEqual(out, []);
  await new Promise((r) => setTimeout(r, 1100));
  assert.deepEqual(out, ['new']);
  give([{ id: 'old', text: 'old', user: { name: 'u' } }, { id: 'new', text: 'new', user: { name: 'u' } }]);
  await done;
  assert.deepEqual(out, ['new', 'old', 'sorted']); // once each, and put in order
});

test('a Kick sub celebration shows as one, however its details are written', () => {
  const k = new KickConnector('kick', 'x', { emotes: { apply: (_p, _r, parts) => parts } }, () => {});
  const about = { celebration: { id: 'chceleb_1', type: 'subscription_renewed', total_months: 6, created_at: '2026-12-27T01:34:53+00:00' } };
  const d = { id: 'c1', content: '🎉', type: 'celebration', created_at: '2026-12-27T01:34:53Z', sender: { id: 2, slug: 'asap-bandz', username: 'asap_bandz', identity: { color: '#FFC466', badges: [{ type: 'subscriber', text: 'Subscriber', count: 6 }], badges_v2: [] } } };
  for (const metadata of [about, JSON.stringify(about)]) {
    const m = k.toMessage({ ...d, metadata });
    assert.equal(m.kind, 'event');
    assert.equal(m.eventType, 'sub');
    assert.equal(m.eventText, 'asap_bandz celebrates their subscription for 6 months!');
    assert.equal(m.parts.length, 1);
  }
  assert.equal(k.toMessage({ ...d, type: 'message', metadata: '{"message_ref":"a"}' }).kind, undefined);
  assert.equal(k.toMessage({ ...d, metadata: 'not json' }).kind, undefined);
});
test('a chat that opens with the app starts empty, a later one does not', async () => {
  for (const [emptyStart, late, want] of [[true, false, ['new']], [false, false, ['old', 'new']], [true, true, ['old', 'new']]]) {
    const got = [];
    const c = new Connector('kick', 'a', { emptyStart: () => emptyStart }, (type, d) => type === 'message' && got.push(d.id));
    c.opened = late ? 0 : 1000;
    await c.before(async () => [{ id: 'old', ts: 900, user: { name: 'x' } }, { id: 'new', ts: 1100, user: { name: 'x' } }]);
    assert.deepEqual(got, want);
  }
});
