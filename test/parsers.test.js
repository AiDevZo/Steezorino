import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeChannel as n } from '../src/main/channels.js';
import { parseIrc, twitchParts } from '../src/main/connectors/twitch.js';
import { kickParts, readKey } from '../src/main/connectors/kick.js';
import { extractJson, ytParts } from '../src/main/connectors/youtube.js';
import { Emotes } from '../src/main/emotes.js';

test('channel names and links', () => {
  assert.equal(n('twitch', 'https://www.twitch.tv/Some_One?x=1'), 'some_one');
  assert.equal(n('twitch', 'twitch.tv/popout/abc/chat'), 'abc');
  assert.equal(n('twitch', 'not a name'), null);
  assert.equal(n('kick', 'kick.com/Big_Guy'), 'big-guy');
  assert.equal(n('youtube', '@SomeHandle'), 'somehandle');
  assert.equal(n('youtube', 'https://youtube.com/@SomeHandle/live'), 'somehandle');
  assert.equal(n('youtube', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1'), 'video:dQw4w9WgXcQ');
  assert.equal(n('youtube', 'https://youtu.be/dQw4w9WgXcQ'), 'video:dQw4w9WgXcQ');
  assert.equal(n('youtube', 'https://studio.youtube.com/video/dQw4w9WgXcQ/livestreaming'), 'video:dQw4w9WgXcQ');
  assert.equal(n('youtube', 'https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv'), 'UCabcdefghijklmnopqrstuv');
  assert.equal(n('youtube', 'video:dQw4w9WgXcQ'), 'video:dQw4w9WgXcQ');
});

test('twitch lines and emotes after emoji', () => {
  const m = parseIrc('@display-name=A;system-msg=hi\\sthere\\:\\s1 :a!a@a PRIVMSG #c :hello :) there');
  assert.equal(m.tags['system-msg'], 'hi there; 1');
  assert.equal(m.text, 'hello :) there');
  assert.deepEqual(twitchParts('😀 Kappa x', '25:2-6').map((p) => p.v ?? p.name), ['😀 ', 'Kappa', ' x']);
});

test('kick and youtube message parts', () => {
  assert.deepEqual(kickParts('a [emote:12:lol] b').map((p) => p.v ?? p.name), ['a ', 'lol', ' b']);
  assert.deepEqual(ytParts({ runs: [{ text: 'hi ' }, { emoji: { emojiId: '😂' } }, { emoji: { isCustomEmoji: true, shortcuts: [':x:'], image: { thumbnails: [{ url: 'u' }] } } }] }).map((p) => p.v ?? p.name), ['hi ', '😂', ':x:']);
  assert.deepEqual(extractJson('<script>window["ytInitialData"] = {"a":"};}\\"","b":{"c":1}};</script>', 'ytInitialData'), { a: '};}"', b: { c: 1 } });
});

test('third-party emotes replace whole words only', () => {
  const e = new Emotes(async () => ({ ok: false }));
  e.global.set('EZ', { url: 'u' });
  assert.deepEqual(e.apply('kick', 1, [{ t: 'text', v: 'EZ clap EZY' }]).map((p) => p.v ?? p.name), ['EZ', ' clap EZY']);
});

test('kick connection key', () => {
  const body = (app_key, cluster) => ({ data: { connections: [{ provider: 'pusher', credentials: { app_key, cluster } }] } });
  assert.deepEqual(readKey(body('34bf7a0ff419a2a775b9', 'us2')), { key: '34bf7a0ff419a2a775b9', cluster: 'us2' });
  assert.equal(readKey(body('34bf7a0ff419a2a775b9', 'evil.com/')), null);
  assert.equal(readKey({}), null);
});

test('tiktok names and stickers', async () => {
  const { tiktokParts } = await import('../src/main/connectors/tiktok.js');
  assert.equal(n('tiktok', 'https://www.tiktok.com/@some.one/live'), 'some.one');
  assert.deepEqual(tiktokParts('hey you', [{ placeInComment: 4, emote: { image: { imageUrl: 'u' } } }]).map((p) => p.v ?? p.name), ['hey ', 'sticker', 'you']);
});

test('setup only picks up exact codes', async () => {
  const { clipboardCode } = await import('../src/main/setup.js');
  assert.equal(clipboardCode('twitch', ' abcdefghij1234567890abcdefghij\n').kind, 'id');
  assert.equal(clipboardCode('twitch', 'my password is hunter2'), null);
  assert.equal(clipboardCode('kick', '0144Y845NBDSST5H2G1DVY2T25').kind, 'id');
  assert.equal(clipboardCode('kick', 'a'.repeat(64)).kind, 'secret');
  assert.equal(clipboardCode('kick', 'dD0vE4xQNtNubyDwk45UXNFhftyrIrTWpqpAw_ZL71L--A0W').kind, 'secret');
  assert.equal(clipboardCode('kick', 'http://localhost:37145/callback'), null);
  assert.equal(clipboardCode('kick', 'My personal chat app'), null);
  assert.equal(clipboardCode('youtube', 'a'.repeat(64)), null);
});

test('kick badges and versions', async () => {
  const { kickBadges } = await import('../src/main/badges.js');
  const { isNewer } = await import('../src/main/updates.js');
  const out = kickBadges({ badges: [{ type: 'og' }, { type: 'subscriber', count: 4 }], badges_v2: [{ name: 'level', image_url: 'https://k/l.png', metadata: { level: 9 } }, { name: 'x', image_url: 'https://k/x.png', selected: false }] },
    [{ months: 1, url: 'https://k/1.png' }, { months: 3, url: 'https://k/3.png' }, { months: 6, url: 'https://k/6.png' }]);
  assert.deepEqual(out.map((b) => [b.type, b.title, b.url]), [['og', 'OG', undefined], ['sub', 'Subscriber, 4 months', 'https://k/3.png'], ['other', 'Level 9', 'https://k/l.png']]);
  assert.equal(isNewer('1.10.0', '1.9.9'), true);
  assert.equal(isNewer('1.2.0', '1.2.0'), false);
});
