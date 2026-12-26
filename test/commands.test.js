import test from 'node:test';
import assert from 'node:assert/strict';
import { Commands, COMMAND_SCOPES, parseCommand, seconds, spell } from '../src/main/commands.js';
import { Accounts } from '../src/main/accounts.js';
import { People } from '../src/main/people.js';

const setup = ({ scopes = COMMAND_SCOPES, me = '1', answer = () => ({ ok: true, status: 200, body: {} }), messages = [], site = () => null } = {}) => {
  const asked = [];
  const cmds = new Commands({
    accounts: {
      secrets: { get: () => ({ token: 't', userId: me, scopes }) },
      authed: async (p, url, body, method) => {
        const u = url.replace(/^https?:\/\/[^/]+/, '');
        if (/^\/helix\/users\?login=/.test(u)) { const n = u.split('=')[1]; return { ok: true, status: 200, body: { data: n === 'ghost' ? [] : [{ id: '9', display_name: n }] } }; }
        asked.push([method, u, body]);
        return answer(method, u, body);
      },
    },
    fetch: async (u) => { const d = site(u); return { ok: Boolean(d), json: async () => d }; },
    endpoints: { twitchApi: 'http://t', kickApi: 'http://k', kickSite: 'http://s' }, recent: () => messages,
  });
  return { asked, tw: (t) => cmds.run({ platform: 'twitch', key: 'twitch:a', meta: { roomId: '1' } }, t), ki: (t) => cmds.run({ platform: 'kick', key: 'kick:a', meta: { userId: 1 } }, t) };
};
const Q = 'broadcaster_id=1&moderator_id=1';

test('commands and lengths are read the way people type them', () => {
  assert.equal(parseCommand('hello /clear'), null);
  assert.equal(parseCommand('/ hi'), null);
  assert.deepEqual([parseCommand('/SlowOff').name, parseCommand('/slowoff').off, parseCommand('/slow off').off, parseCommand('/slow on 5').rest], ['slow', true, true, '5']);
  assert.equal(parseCommand('/announceblue hi').color, 'blue');
  assert.deepEqual(['90', '10m', '1h30m', '2w', 'soon', '5x', ''].map((x) => seconds(x)), [90, 600, 5400, 1209600, null, null, null]);
  assert.deepEqual([spell(60), spell(90), spell(7200)], ['1 minute', '90 seconds', '2 hours']);
});

test('twitch commands', async () => {
  const { tw, asked } = setup();
  const did = async (t) => { asked.length = 0; await tw(t); return asked[0]; };
  assert.deepEqual(await did('/clear'), ['DELETE', `/helix/moderation/chat?${Q}`, null]);
  assert.deepEqual(await did('/timeout @Bob 10m too loud'), ['POST', `/helix/moderation/bans?${Q}`, { data: { user_id: '9', duration: 600, reason: 'too loud' } }]);
  assert.deepEqual((await did('/timeout bob'))[2], { data: { user_id: '9', duration: 600 } });
  assert.deepEqual((await did('/ban bob 10m'))[2], { data: { user_id: '9', reason: '10m' } });
  assert.deepEqual(await did('/untimeout bob'), ['DELETE', `/helix/moderation/bans?${Q}&user_id=9`, null]);
  assert.deepEqual(await did('/slow 45'), ['PATCH', `/helix/chat/settings?${Q}`, { slow_mode: true, slow_mode_wait_time: 45 }]);
  assert.deepEqual((await did('/slowoff'))[2], { slow_mode: false });
  assert.deepEqual((await did('/followers 1h'))[2], { follower_mode: true, follower_mode_duration: 60 });
  assert.deepEqual((await did('/followers 10'))[2], { follower_mode: true, follower_mode_duration: 10 });
  assert.deepEqual((await did('/subonly off'))[2], { subscriber_mode: false });
  assert.deepEqual((await did('/announcegreen hi all'))[2], { message: 'hi all', color: 'green' });
  assert.deepEqual((await did('/pin rules here'))[2], { broadcaster_id: '1', sender_id: '1', message: 'rules here', pin: true });
  assert.deepEqual(await did('/raid bob'), ['POST', '/helix/raids?from_broadcaster_id=1&to_broadcaster_id=9', undefined]);
  asked.length = 0;
  for (const t of ['/ban', '/timeout', '/timeout bob 0', '/timeout bob never', '/timeout bob 15d', '/ban a/b', '/ban ghost', '/slow 500', '/warn bob', '/announce', '/nope', '/constructor']) await assert.rejects(tw(t), undefined, t);
  assert.deepEqual(asked, []);
});

test('twitch says what is missing', async () => {
  const old = setup({ scopes: [] });
  await old.tw('/clear');
  await assert.rejects(old.tw('/slow'), (e) => e.settings && /permission/.test(e.message));
  await assert.rejects(setup({ me: '2' }).tw('/mod bob'), /Only the streamer/);
  await assert.rejects(setup({ answer: () => ({ ok: false, status: 403, body: {} }) }).tw('/clear'), /need to be a mod/);
});

test('kick commands', async () => {
  const messages = Array.from({ length: 130 }, (_, i) => ({ kind: 'chat', id: `ki-message-${i}`, user: { id: '5', name: 'Big_Bob', login: 'big-bob' } }));
  messages.push({ kind: 'event', id: 'ki-ev-123456789', user: { id: null } });
  const { ki, asked } = setup({ messages, site: (u) => (u.endsWith('/channels/new-guy') ? { user_id: 77, slug: 'new-guy', user: { username: 'New_Guy' } } : null) });
  assert.equal(await ki('/timeout big_bob 90s'), 'Big_Bob is timed out for 2 minutes.');
  assert.deepEqual(asked.pop(), ['POST', '/public/v1/moderation/bans', { broadcaster_user_id: 1, user_id: 5, duration: 2 }]);
  assert.equal(await ki('/timeout big_bob 5'), 'Big_Bob is timed out for 1 minute.');
  await ki('/ban New_Guy spam');
  assert.deepEqual(asked.pop()[2], { broadcaster_user_id: 1, user_id: 77, reason: 'spam' });
  await assert.rejects(ki('/ban nobody'), /Could not find/);
  await assert.rejects(ki('/slow on 30'), (e) => e.page === true);
  asked.length = 0;
  assert.equal(await ki('/clear'), 'Deleted 100 messages.');
  assert.equal(asked[0][1], '/public/v1/chat/message-129');
  assert(asked.every((x) => x[0] === 'DELETE' && /\/chat\/message-\d+$/.test(x[1])));
});

test('kick clear stops when it is not allowed or too fast', async () => {
  const messages = Array.from({ length: 50 }, (_, i) => ({ kind: 'chat', id: `ki-message-${i}`, user: {} }));
  const no = setup({ messages, answer: () => ({ ok: false, status: 403, body: {} }) });
  await assert.rejects(no.ki('/clear'), /need to be a mod/);
  assert(no.asked.length < 10);
  let n = 0;
  const slow = setup({ messages, answer: () => (++n > 20 ? { ok: false, status: 429, body: {} } : { ok: true, status: 200, body: {} }) });
  assert.match(await slow.ki('/clear'), /^Deleted 20 messages. Then it stopped/);
  const one = setup({ messages: messages.slice(0, 1), answer: () => ({ ok: false, status: 403, body: {} }) });
  await assert.rejects(one.ki('/clear'), /need to be a mod/);
});

test('pinning on twitch, and who may', async () => {
  const asked = [];
  let status = 204;
  const a = new Accounts({ fetch: async (u, o) => { asked.push([o.method, u.replace('http://t', '')]); return { ok: status < 300, status, json: async () => ({}) }; }, secrets: { get: () => ({ token: 't', userId: '1' }) }, endpoints: { twitchApi: 'http://t' } });
  const id = 'abcd-1234-ef';
  await a.twitchSetPin({ roomId: '7' }, id, 20);
  await a.twitchSetPin({ roomId: '7' }, id, 0);
  await a.twitchSetPin({ roomId: '7' }, id, null);
  const q = `/helix/chat/pins?broadcaster_id=7&moderator_id=1&message_id=${id}`;
  assert.deepEqual(asked, [['PUT', `${q}&duration_seconds=1200`], ['PUT', q], ['DELETE', q]]);
  await assert.rejects(a.twitchSetPin({ roomId: '7' }, id, 500), /how long/);
  await assert.rejects(a.twitchSetPin({ roomId: '7' }, '', 5), /cannot be pinned/);
  status = 403;
  await assert.rejects(a.twitchSetPin({ roomId: '7' }, id, 5), /let mods pin/);

  const p = new People({ fetch: async (u) => ({ ok: true, json: async () => ({ is_moderator: u.includes('/yes/') }) }), endpoints: { kickSite: '' }, accounts: { summary: () => ({ twitch: { name: 'me', userId: '1' }, kick: { name: 'me', userId: '2' } }) } });
  const may = (platform, channel, owner, canMod) => p.canMod({ platform, channel, canMod, meta: { roomId: owner, userId: owner } });
  assert.deepEqual(await Promise.all([may('twitch', 'a', '1'), may('twitch', 'a', '9', true), may('twitch', 'a', '9', false), may('kick', 'no', 2), may('kick', 'yes', 9), may('kick', 'no', 9)]), [true, true, false, true, true, false]);
});
