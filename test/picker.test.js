import test from 'node:test';
import assert from 'node:assert/strict';
import { kickText, pairs, Picker } from '../src/main/picker.js';
import { Emotes } from '../src/main/emotes.js';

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
    emotes: { loadGlobals: async () => {}, loadKick: async () => {}, fresh: async () => {}, groups: () => [] },
  });
  const c = { platform: 'kick', channel: 'a', meta: { userId: 1 } };
  assert.equal((await p.list(c))[0].note, 'failed');
  up = true;
  assert.deepEqual(await p.list(c), [{ site: 'kick', tab: 'global', title: 'Kick global', items: [{ n: 'KEKW', u: 'https://files.kick.com/emotes/5/fullsize', id: '5' }] }]);
});

test('sub-only Kick emotes are locked unless you subscribe or own the channel', async () => {
  const make = (months) => new Picker({
    fetch: async (u) => ({ ok: true, json: async () => (u.includes('/users/') ? { subscribed_for: months } : [{ slug: 'a', emotes: [{ id: 5, name: 'aSub', subscribers_only: true }] }]) }),
    endpoints: { kickSite: '' }, accounts: { summary: () => ({ twitch: {}, kick: { name: 'me', userId: '7' } }) },
    emotes: { loadGlobals: async () => {}, loadKick: async () => {}, fresh: async () => {}, groups: () => [] },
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
    emotes: { loadGlobals: async () => {}, loadKick: async () => {}, fresh: async () => {}, groups: () => [] }, open: () => ['a', 'ex'], added: () => ['pal'],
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

test('the emote card says where an emote comes from', async () => {
  const emotes = new Emotes(async (u) => ({ ok: true, json: async () => (u.includes('7tv.io/v3/users') ? { emote_set: { emotes: [{ name: 'here', flags: 0, data: { host: { url: '//cdn.7tv.app/emote/A' }, owner: { display_name: 'Maker' }, flags: 0 } }] } }
    : u.includes('emote-sets/global') ? { emotes: [{ name: 'all', data: { host: { url: '//cdn.7tv.app/emote/B' } } }] } : {}) }));
  await Promise.all([emotes.loadGlobals(), emotes.loadTwitch('1')]);
  const p = new Picker({
    emotes, endpoints: { twitchApi: '', kickSite: '' }, browserJson: async () => null, added: () => ['pal'],
    accounts: { summary: () => ({ twitch: { name: 'me', userId: '9' }, kick: {} }), authed: async (_p, u) => ({ ok: true, body: { data: u.includes('/global') ? [{ id: '25' }] : [{ id: 'emotesv2_a', emote_type: 'subscriptions', tier: '2000' }, { id: 'f', emote_type: 'follower' }] } }) },
    fetch: async (u) => ({ ok: true, json: async () => [{ slug: 'x', user_id: 3, emotes: u.endsWith('pal') ? [{ id: 8, name: 'palHi', subscribers_only: true }] : [{ id: 7, name: 'aHi' }] }, { name: 'Global', emotes: [{ id: 6, name: 'KEKW' }] }] }),
  });
  const tw = (name, url) => p.about({ platform: 'twitch', channel: 'tfue', meta: { roomId: '1' } }, { name, url });
  const pic = (id) => `https://static-cdn.jtvnw.net/emoticons/v2/${id}/default/dark/2.0`;
  assert.deepEqual(await tw('here', 'https://cdn.7tv.app/emote/A/2x.webp'), { what: '7TV channel emote', from: 'tfue', by: 'Maker' });
  assert.deepEqual(await tw('all', 'https://cdn.7tv.app/emote/B/2x.webp'), { what: '7TV global emote' });
  assert.deepEqual(await tw('a', pic('emotesv2_a')), { what: 'Tier 2 sub emote', from: 'tfue' });
  assert.deepEqual(await tw('f', pic('f')), { what: 'Follower emote', from: 'tfue' });
  assert.deepEqual(await tw('Kappa', pic('25')), { what: 'Twitch global emote' });
  assert.deepEqual(await tw('other', pic('77')), { what: 'Twitch emote' });
  const ki = (id) => p.about({ platform: 'kick', channel: 'a', meta: { userId: 1 } }, { name: 'x', url: `https://files.kick.com/emotes/${id}/fullsize` });
  assert.deepEqual(await Promise.all([7, 8, 6, 5].map(ki)), [{ what: 'Channel emote', from: 'a' }, { what: 'Sub emote', from: 'pal' }, { what: 'Kick global emote' }, { what: 'Kick emote' }]);
});

test('emotes are matched across platforms by what follows the prefix', () => {
  const list = (...n) => n.map((x) => ({ n: x }));
  const kick = list('aisteezojoker', 'aisteezobald', 'aisteezobald2', 'aisteezocap', 'aisteezoHARAM', 'aisteezoemW');
  const twitch = list('aisteeJoker', 'aisteeBald2', 'aisteeGDA', 'aisteeW');
  assert.deepEqual(pairs(kick, twitch).map(([a, b]) => [a, b?.n]), [['aisteezojoker', 'aisteeJoker'], ['aisteezobald', undefined], ['aisteezobald2', 'aisteeBald2'], ['aisteezocap', undefined], ['aisteezoHARAM', undefined], ['aisteezoemW', undefined]]);
  assert.equal(pairs(twitch, kick)[0][1].n, 'aisteezojoker');
  assert.deepEqual(pairs(kick, []).map((x) => x[1]), kick.map(() => null));
});

test('typed emotes work on both platforms', async () => {
  const emotes = new Emotes(async (u) => ({ ok: true, json: async () => (u.includes('7tv.io/v3/users') ? { emote_set: { emotes: [{ name: 'Silverhand', data: { host: { url: '//cdn.7tv.app/emote/A' } } }, { name: 'KEKW', data: { host: { url: '//cdn.7tv.app/emote/B' } } }] } } : {}) }));
  await Promise.all([emotes.loadTwitch('9'), emotes.loadKick('7')]);
  const p = new Picker({
    emotes, endpoints: { twitchApi: '', kickSite: '' }, browserJson: async () => null, open: () => ['meow'],
    accounts: { summary: () => ({ twitch: { name: 'Me', userId: '9', emotes: true }, kick: { name: 'Meow', userId: '7' } }),
      authed: async (_p, u) => ({ ok: true, body: { data: u.includes('users?') ? [{ id: '9', display_name: 'Me' }] : u.includes('/user?') ? [{ id: 'a', name: 'mexJoker', owner_id: '9' }, { id: 'b', name: 'mexGDA', owner_id: '9' }, { id: '25', name: 'Kappa', owner_id: '0' }] : [] } }) },
    fetch: async () => ({ ok: true, json: async () => [{ slug: 'meow', user_id: 7, emotes: [{ id: 1, name: 'meowjoker' }, { id: 2, name: 'meowHARAM' }, { id: 3, name: 'meowGDA', subscribers_only: true }] }, { name: 'Global', emotes: [{ id: 6, name: 'KEKW' }, { id: 8, name: 'catKISS' }] }] }),
  });
  const tw = (t, picked) => p.translate({ platform: 'twitch', channel: 'me', meta: { roomId: '9' } }, t, picked);
  const ki = (t, picked) => p.translate({ platform: 'kick', channel: 'meow', meta: { userId: 7 } }, t, picked);
  assert.deepEqual(await tw('hi  meowjoker mexGDA Silverhand joker'), { text: 'hi  mexJoker mexGDA Silverhand joker', missed: [] });
  assert.deepEqual(await tw('meowHARAM', {}), { text: 'meowHARAM', missed: ['meowHARAM'] });
  assert.deepEqual(await tw('catKISS', { catKISS: '8' }), { text: 'catKISS', missed: ['catKISS'] });
  assert.deepEqual(await ki('mexJoker meowHARAM mexGDA Silverhand KEKW catKISS haram'), { text: '[emote:1:meowjoker] [emote:2:meowHARAM] [emote:3:meowGDA] Silverhand KEKW [emote:8:catKISS] haram', missed: [] });
  assert.equal((await ki('KEKW', { KEKW: '6' })).text, '[emote:6:KEKW]');
});
