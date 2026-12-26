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
