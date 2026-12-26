import test from 'node:test';
import assert from 'node:assert/strict';
import { kickText, Picker } from '../src/main/picker.js';

test('only emotes picked from the tray become Kick tags', () => {
  assert.equal(kickText('gg KEKW  Clap', { KEKW: '37226' }), 'gg [emote:37226:KEKW]  Clap');
  assert.equal(kickText('KEKWait constructor', { KEKW: '37226' }), 'KEKWait constructor');
  assert.equal(kickText('KEKW', undefined), 'KEKW');
  assert.equal(kickText('X', { X: '1]evil' }), 'X');
});

test('a failed list is asked for again', async () => {
  let up = false;
  const p = new Picker({
    fetch: async () => (up ? { ok: true, json: async () => [{ name: 'Global', emotes: [{ id: 5, name: 'KEKW' }] }] } : { ok: false }),
    endpoints: { kickSite: '' }, accounts: { summary: () => ({ twitch: {}, kick: {} }) }, browserJson: async () => null,
    emotes: { loadGlobals: async () => {}, loadKick: async () => {}, groups: () => [] },
  });
  const c = { platform: 'kick', channel: 'a', meta: { userId: 1 } };
  assert.equal((await p.list(c))[0].note, 'failed');
  up = true;
  assert.deepEqual(await p.list(c), [{ site: 'kick', title: 'Kick global', items: [{ n: 'KEKW', u: 'https://files.kick.com/emotes/5/fullsize', id: '5' }] }]);
});

test('sub-only Kick emotes are locked unless you subscribe or own the channel', async () => {
  const make = (months) => new Picker({
    fetch: async (u) => ({ ok: true, json: async () => (u.includes('/users/') ? { subscribed_for: months } : [{ slug: 'a', emotes: [{ id: 5, name: 'aSub', subscribers_only: true }] }]) }),
    endpoints: { kickSite: '' }, accounts: { summary: () => ({ twitch: {}, kick: { name: 'me', userId: '7' } }) },
    emotes: { loadGlobals: async () => {}, loadKick: async () => {}, groups: () => [] },
  });
  const lock = async (months, userId) => Boolean((await make(months).list({ platform: 'kick', channel: 'a', meta: { userId } }))[0].items[0].lock);
  assert.equal(await lock(0, 1), true);
  assert.equal(await lock(3, 1), false);
  assert.equal(await lock(0, 7), false);
});

test('your own and subscribed Kick emotes come along to other chats', async () => {
  const sets = { a: [1, 'aSub', 'aAll'], me: [7, 'meSub', 'meAll'], pal: [8, 'palSub', 'palAll'], ex: [9, 'exSub', 'exAll'] };
  const p = new Picker({
    fetch: async (u) => {
      const user = /channels\/(\w+)\/users\/Me$/.exec(u);
      if (user) return { ok: true, status: 200, json: async () => ({ subscribed_for: user[1] === 'pal' ? 4 : 0 }) };
      const s = sets[u.split('/').pop()];
      if (!s) return { ok: false, status: 404 };
      return { ok: true, status: 200, json: async () => [{ slug: 'x', user_id: s[0], emotes: [{ id: s[0] * 10, name: s[1], subscribers_only: true }, { id: s[0] * 10 + 1, name: s[2], subscribers_only: false }] }, { name: 'Global', emotes: [{ id: 5, name: 'KEKW' }] }] };
    },
    endpoints: { kickSite: '' }, accounts: { summary: () => ({ twitch: {}, kick: { name: 'Me', userId: '7' } }) }, browserJson: async () => null,
    emotes: { loadGlobals: async () => {}, loadKick: async () => {}, groups: () => [] }, open: () => ['a', 'ex'], added: () => ['pal'],
  });
  const show = (g) => g.map((x) => [x.title, x.items.map((e) => e.n + (e.lock ? '!' : ''))]);
  const away = await p.list({ platform: 'kick', channel: 'a', meta: { userId: 1 } });
  assert.deepEqual(show(away), [['a', ['aSub!', 'aAll']], ['me (your channel)', ['meSub']], ['pal', ['palSub']], ['Kick global', ['KEKW']]]);
  assert.match(away[1].hint, /1 other emotes only work in your own chat/);
  const home = await p.list({ platform: 'kick', channel: 'me', meta: { userId: 7 } });
  assert.deepEqual(show(home), [['me (your channel)', ['meSub', 'meAll']], ['pal', ['palSub']], ['Kick global', ['KEKW']]]);
  assert.equal((await p.kickCheck('pal')).ok, true);
  assert.match((await p.kickCheck('ex')).error, /not subscribed/);
  assert.match((await p.kickCheck('nobody')).error, /Could not find/);
});
