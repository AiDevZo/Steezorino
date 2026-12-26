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
