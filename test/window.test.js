import test from 'node:test';
import assert from 'node:assert/strict';
import { tidy, place, order, neighbour } from '../src/ui/layout.js';
import { formatTime, uptime, HOTKEYS, comboOf, goodCombo, compileFilter, parseLengths, shortLength } from '../src/ui/format.js';
import { kickLive, hasStreaming } from '../src/main/live.js';
import { kickModes } from '../src/main/connectors/kick.js';
import { twitchModes } from '../src/main/connectors/twitch.js';
import { shortTime, pacer } from '../src/main/connectors/base.js';
import { Hub } from '../src/main/hub.js';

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
  const all = hub.replay();
  assert.equal(all.filter((x) => x.data.key === 'a').length, 5);
  assert.equal(all.at(-1).data.id, 'b5999');
  assert.ok(hub.replay({ room: 100 }).length <= 100);
  assert.deepEqual([...new Set(hub.replay({ keys: new Set(['a']) }).map((x) => x.data.key))], ['a']);
});
