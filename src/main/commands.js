// Slash commands typed in the message box. Twitch and Kick stopped running
// these from plain messages, so each one becomes a request to their API.

const UNITS = { s: 1, m: 60, h: 3600, d: 86400, w: 604800 };
const ALIASES = {
  untimeout: 'unban', to: 'timeout', followonly: 'followers', followersonly: 'followers', followonlyoff: 'followersoff',
  subonly: 'subscribers', subs: 'subscribers', subsonly: 'subscribers', subonlyoff: 'subscribersoff', unique: 'uniquechat', r9kbeta: 'uniquechat', r9kbetaoff: 'uniquechatoff', so: 'shoutout',
};
const ON_OFF = ['slow', 'followers', 'subscribers', 'emoteonly', 'uniquechat'];
const NEEDS = {
  slow: 'moderator:manage:chat_settings', followers: 'moderator:manage:chat_settings', subscribers: 'moderator:manage:chat_settings',
  emoteonly: 'moderator:manage:chat_settings', uniquechat: 'moderator:manage:chat_settings',
  announce: 'moderator:manage:announcements', shoutout: 'moderator:manage:shoutouts', warn: 'moderator:manage:warnings',
  mod: 'channel:manage:moderators', unmod: 'channel:manage:moderators', vip: 'channel:manage:vips', unvip: 'channel:manage:vips',
  raid: 'channel:manage:raids', unraid: 'channel:manage:raids', commercial: 'channel:edit:commercial', clip: 'clips:edit',
};
export const COMMAND_SCOPES = [...new Set(Object.values(NEEDS))];
const OWNER_ONLY = new Set(['mod', 'unmod', 'vip', 'unvip', 'raid', 'unraid', 'commercial']);
const KICK = new Set(['clear', 'ban', 'timeout', 'unban']);
// Kick runs these only in its own chat.
const KICK_SITE = new Set(['slow', 'followers', 'subscribers', 'emoteonly', 'mod', 'unmod', 'vip', 'unvip', 'og', 'unog', 'raid', 'poll', 'polldelete', 'prediction', 'category', 'title', 'host']);
const COLORS = ['blue', 'green', 'orange', 'purple'];
const CLEAR_MAX = 100; // Kick messages are deleted one by one

// "/slow off" and "/slowoff" are the same thing.
export function parseCommand(text) {
  const m = /^\/([a-z0-9]+)(?:\s+([\s\S]*))?$/i.exec(String(text).trim());
  if (!m) return null;
  let name = m[1].toLowerCase();
  let rest = (m[2] || '').trim();
  let color;
  name = ALIASES[name] || name;
  const tint = /^announce(blue|green|orange|purple)$/.exec(name);
  if (tint) { name = 'announce'; color = tint[1]; }
  let off = false;
  const base = name.replace(/off$/, '');
  if (base !== name && ON_OFF.includes(base)) { name = base; off = true; }
  if (ON_OFF.includes(name)) {
    const word = /^(on|off)\b\s*/i.exec(rest);
    if (word) { off ||= word[1].toLowerCase() === 'off'; rest = rest.slice(word[0].length); }
  }
  return { name, rest, off, color, typed: m[1].toLowerCase() };
}

// "90", "10m", "1h30m" in seconds. A bare number counts in `unit` seconds.
export function seconds(text, unit = 1) {
  const t = String(text).toLowerCase();
  if (/^\d{1,8}$/.test(t)) return Number(t) * unit;
  if (!/^(\d{1,8}[smhdw])+$/.test(t)) return null;
  return [...t.matchAll(/(\d+)([smhdw])/g)].reduce((n, [, v, u]) => n + v * UNITS[u], 0);
}

export function spell(s) {
  const [n, word] = s % 86400 === 0 ? [s / 86400, 'day'] : s % 3600 === 0 ? [s / 3600, 'hour'] : s % 60 === 0 ? [s / 60, 'minute'] : [s, 'second'];
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

const use = (how) => { throw new Error(`Type it like this: ${how}`); };

export class Commands {
  // recent(key) lists the latest messages of a chat, oldest first.
  constructor({ accounts, fetch, endpoints, recent }) { Object.assign(this, { accounts, fetch, ep: endpoints, recent }); }

  // Answers what happened, in words. Throws an error the user can act on.
  async run(c, text) {
    const cmd = parseCommand(text);
    if (!cmd) throw new Error('That is not a command.');
    const me = this.accounts.secrets.get(c.platform);
    if (!me?.token) throw Object.assign(new Error('Sign in first, in Settings.'), { settings: true });
    const channel = c.platform === 'twitch' ? c.meta?.roomId : c.meta?.userId;
    if (!channel) throw new Error('Not connected to this channel yet.');
    const ctx = { ...cmd, c, me, channel: String(channel) };
    if (c.platform === 'kick') return this.kick(ctx);
    const fn = Object.hasOwn(TWITCH, cmd.name) && TWITCH[cmd.name];
    if (!fn) throw new Error(`There is no /${cmd.typed} command here. Type / to see the list.`);
    if (OWNER_ONLY.has(cmd.name) && String(me.userId) !== ctx.channel) throw new Error(`Only the streamer can use /${cmd.name}.`);
    const scope = NEEDS[cmd.name];
    if (scope && !me.scopes?.includes(scope)) throw Object.assign(new Error(`Twitch needs your permission for /${cmd.name} once. Open Settings and click the Allow button beside Twitch.`), { settings: true });
    return fn.call(this, ctx);
  }

  /* Twitch */
  async tw(path, query, body, method = 'POST') {
    const r = await this.accounts.authed('twitch', `${this.ep.twitchApi}/helix/${path}?${new URLSearchParams(query)}`, body, method);
    if (r.ok) return r.body;
    if (r.status === 401 || r.status === 403) throw new Error('Not allowed. You need to be a mod in this channel.');
    if (r.status === 429) throw new Error('Twitch says that was too soon. Wait a moment and try again.');
    throw new Error(r.body.message || `error ${r.status}`);
  }
  mod(x) { return { broadcaster_id: x.channel, moderator_id: x.me.userId }; }

  async twitchUser(name) {
    if (!/^\w{1,25}$/.test(name)) throw new Error(`"${name}" is not a Twitch name.`);
    const u = (await this.tw('users', { login: name.toLowerCase() }, null, 'GET')).data?.[0];
    if (!u?.id) throw new Error(`Twitch has nobody called "${name}".`);
    return { id: u.id, name: u.display_name || name };
  }

  // Twitch makes clips in the background and says nothing when one fails, so
  // this looks until it is there. Usually that takes a few seconds.
  async clipReady(id, tries = 8, every = 2500) {
    if (!/^[\w-]{3,120}$/.test(id || '')) return false;
    for (let i = 0; i < tries; i++) {
      await new Promise((r) => setTimeout(r, every));
      const r = await this.accounts.authed('twitch', `${this.ep.twitchApi}/helix/clips?${new URLSearchParams({ id })}`, null, 'GET').catch(() => null);
      if (r?.ok && r.body.data?.some((c) => c.id === id)) return true;
    }
    return false;
  }

  /* Kick */
  async kick(x) {
    if (x.name === 'clear') return this.kickClear(x);
    if (!KICK.has(x.name)) {
      if (x.name === 'clip') throw Object.assign(new Error('Kick does not let other apps make clips yet. Open the stream and press C.'), { stream: true });
      if (x.name === 'pin' || x.name === 'unpin') throw Object.assign(new Error("Kick does not let other apps pin yet. You can do it in Kick's own chat."), { page: true });
      if (KICK_SITE.has(x.name)) throw Object.assign(new Error(`Kick only runs /${x.typed} in its own chat, not from other apps.`), { page: true });
      throw new Error(`There is no /${x.typed} command here. Type / to see the list.`);
    }
    const { name, length, reason } = target(x, 60);
    const who = await this.kickUser(x.c, name);
    const body = { broadcaster_user_id: Number(x.channel), user_id: Number(who.id) };
    if (x.name === 'timeout') {
      const minutes = Math.max(1, Math.round(length / 60)); // Kick counts whole minutes
      if (minutes > 10080) throw new Error('The longest timeout on Kick is 7 days.');
      await this.ki('moderation/bans', { ...body, duration: minutes, ...(reason ? { reason: reason.slice(0, 100) } : {}) });
      return `${who.name} is timed out for ${spell(minutes * 60)}.`;
    }
    if (x.name === 'ban') { await this.ki('moderation/bans', { ...body, ...(reason ? { reason: reason.slice(0, 100) } : {}) }); return `${who.name} is banned.`; }
    await this.ki('moderation/bans', body, 'DELETE');
    return `${who.name} can chat again.`;
  }

  async ki(path, body, method = 'POST') {
    const r = await this.accounts.authed('kick', `${this.ep.kickApi}/public/v1/${path}`, body, method);
    if (r.ok) return;
    const e = new Error(r.status === 401 || r.status === 403 ? 'Not allowed. You need to be a mod in this channel, and mods cannot act on the streamer or other mods.'
      : r.status === 429 ? 'Kick says that was too fast. Wait a moment and try again.' : r.body.message || `error ${r.status}`);
    throw Object.assign(e, { status: r.status });
  }

  // Someone who has chatted is known already. Others are looked up by name.
  async kickUser(c, name) {
    if (!/^[\w-]{1,40}$/.test(name)) throw new Error(`"${name}" is not a Kick name.`);
    const same = (v) => String(v || '').toLowerCase() === name.toLowerCase();
    const seen = this.recent(c.key).findLast((m) => /^\d+$/.test(m.user?.id || '') && (same(m.user.name) || same(m.user.login)));
    if (seen) return seen.user;
    for (const slug of new Set([name.toLowerCase().replaceAll('_', '-'), name.toLowerCase()])) {
      const r = await this.fetch(`${this.ep.kickSite}/api/v2/channels/${encodeURIComponent(slug)}`, { headers: { accept: 'application/json' } }).catch(() => null);
      const d = r?.ok ? await r.json().catch(() => null) : null;
      if (d?.user_id && (!d.user?.username || same(d.user.username) || same(d.slug))) return { id: String(d.user_id), name: d.user?.username || name };
    }
    throw new Error(`Could not find "${name}" on Kick. Check the spelling.`);
  }

  // Kick has no clear for apps, but does let mods delete messages.
  async kickClear(x) {
    const ids = this.recent(x.c.key).filter((m) => m.kind === 'chat' && /^ki-[\w-]{8,64}$/.test(m.id || '')).slice(-CLEAR_MAX).map((m) => m.id.slice(3)).reverse();
    if (!ids.length) return 'There is nothing to clear.';
    let done = 0;
    let denied = 0;
    let stop = null;
    const work = async () => {
      while (ids.length && !stop) {
        try { await this.ki(`chat/${ids.shift()}`, null, 'DELETE'); done++; } catch (e) {
          // Some are already gone, and mods may not delete the streamer's.
          if (e.status === 401 || e.status === 403) { if (++denied >= 4 && !done) stop = e; } else if (e.status !== 404 && e.status !== 400) stop = e;
          if (!ids.length && !done && denied) stop = e;
        }
      }
    };
    await Promise.all([work(), work(), work()]);
    if (stop && !done) throw stop;
    return `Deleted ${done} message${done === 1 ? '' : 's'}.${stop ? ` Then it stopped: ${stop.message}` : ''}`;
  }
}

// name, length and reason of /ban, /timeout and /unban
function target(x, least = 1) {
  const [name = '', ...more] = x.rest.split(/\s+/);
  const who = name.replace(/^@/, '').replace(/,$/, '');
  if (!who) use(x.name === 'timeout' ? '/timeout name 10m reason' : x.name === 'ban' ? '/ban name reason' : `/${x.name} name`);
  if (x.name !== 'timeout') return { name: who, reason: more.join(' ') };
  let length = 600;
  if (more.length) {
    length = seconds(more[0]);
    if (length === null) use('/timeout name 10m reason'); else more.shift();
  }
  if (!length) use('/timeout name 10m reason');
  return { name: who, length: Math.max(least, length), reason: more.join(' ') };
}

const setting = (on, off, build) => async function set(x) {
  const body = x.off ? { [Object.keys(build(x))[0]]: false } : build(x);
  await this.tw('chat/settings', this.mod(x), body, 'PATCH');
  return x.off ? off : typeof on === 'function' ? on(body) : on;
};
const person = (how, fn) => async function act(x) {
  const [name = '', ...more] = x.rest.split(/\s+/);
  if (!name.replace(/^@/, '')) use(how);
  return fn.call(this, x, await this.twitchUser(name.replace(/^@/, '')), more.join(' '));
};
const ban = async function ban(x) {
  const { name, length, reason } = target(x);
  if (length > 1_209_600) throw new Error('The longest timeout on Twitch is 14 days.');
  const who = await this.twitchUser(name);
  if (x.name === 'unban') { await this.tw('moderation/bans', { ...this.mod(x), user_id: who.id }, null, 'DELETE'); return `${who.name} can chat again.`; }
  await this.tw('moderation/bans', this.mod(x), { data: { user_id: who.id, ...(length ? { duration: length } : {}), ...(reason ? { reason: reason.slice(0, 500) } : {}) } });
  return length ? `${who.name} is timed out for ${spell(length)}.` : `${who.name} is banned.`;
};

const TWITCH = {
  ban, timeout: ban, unban: ban,
  async clear(x) { await this.tw('moderation/chat', this.mod(x), null, 'DELETE'); return 'Chat cleared.'; },
  slow: setting((b) => `Slow mode is on: ${spell(b.slow_mode_wait_time)} between messages.`, 'Slow mode is off.', (x) => {
    const wait = x.rest && !x.off ? seconds(x.rest) : 30;
    if (wait === null || wait < 3 || wait > 120) throw new Error('Slow mode can be 3 to 120 seconds, like /slow 30.');
    return { slow_mode: true, slow_mode_wait_time: wait };
  }),
  followers: setting((b) => `Followers-only is on${b.follower_mode_duration ? `: they must have followed for ${spell(b.follower_mode_duration * 60)}` : ''}.`, 'Followers-only is off.', (x) => {
    const wait = x.rest && !x.off ? seconds(x.rest, 60) : 0; // a bare number is minutes
    if (wait === null || wait > 129_600 * 60) throw new Error('Type a length up to 3 months, like /followers 10m.');
    return { follower_mode: true, follower_mode_duration: Math.ceil(wait / 60) };
  }),
  subscribers: setting('Subscribers-only is on.', 'Subscribers-only is off.', () => ({ subscriber_mode: true })),
  emoteonly: setting('Emote-only is on.', 'Emote-only is off.', () => ({ emote_mode: true })),
  uniquechat: setting('Unique chat is on.', 'Unique chat is off.', () => ({ unique_chat_mode: true })),
  async announce(x) {
    if (!x.rest) use('/announce your message');
    await this.tw('chat/announcements', this.mod(x), { message: x.rest, color: COLORS.includes(x.color) ? x.color : 'primary' });
    return '';
  },
  async pin(x) {
    if (!x.rest) use('/pin your message');
    const r = await this.tw('chat/messages', {}, { broadcaster_id: x.channel, sender_id: x.me.userId, message: x.rest, pin: true });
    const d = r.data?.[0];
    if (d && !d.is_sent) throw new Error(d.drop_reason?.message || 'Twitch held the message back.');
    return 'Sent and pinned for 20 minutes.';
  },
  async unpin(x) {
    const p = (await this.tw('chat/pins', this.mod(x), null, 'GET')).data?.[0];
    if (!p?.message_id) return 'Nothing is pinned.';
    await this.tw('chat/pins', { ...this.mod(x), message_id: p.message_id }, null, 'DELETE');
    return 'Unpinned.';
  },
  warn: person('/warn name reason', async function warn(x, who, reason) {
    if (!reason) use('/warn name reason');
    await this.tw('moderation/warnings', this.mod(x), { data: { user_id: who.id, reason: reason.slice(0, 500) } });
    return `${who.name} was warned.`;
  }),
  shoutout: person('/shoutout name', async function shout(x, who) {
    await this.tw('chat/shoutouts', { from_broadcaster_id: x.channel, to_broadcaster_id: who.id, moderator_id: x.me.userId });
    return `Shoutout sent for ${who.name}.`;
  }),
  mod: person('/mod name', async function mod(x, who) { await this.tw('moderation/moderators', { broadcaster_id: x.channel, user_id: who.id }); return `${who.name} is now a mod.`; }),
  unmod: person('/unmod name', async function unmod(x, who) { await this.tw('moderation/moderators', { broadcaster_id: x.channel, user_id: who.id }, null, 'DELETE'); return `${who.name} is no longer a mod.`; }),
  vip: person('/vip name', async function vip(x, who) { await this.tw('channels/vips', { broadcaster_id: x.channel, user_id: who.id }); return `${who.name} is now a VIP.`; }),
  unvip: person('/unvip name', async function unvip(x, who) { await this.tw('channels/vips', { broadcaster_id: x.channel, user_id: who.id }, null, 'DELETE'); return `${who.name} is no longer a VIP.`; }),
  raid: person('/raid name', async function raid(x, who) { await this.tw('raids', { from_broadcaster_id: x.channel, to_broadcaster_id: who.id }); return `Raiding ${who.name}. It goes on its own in about 90 seconds. Type /unraid to stop it.`; }),
  async unraid(x) { await this.tw('raids', { broadcaster_id: x.channel }, null, 'DELETE'); return 'Raid cancelled.'; },
  // Not only for mods: whoever the streamer lets make clips.
  async clip(x) {
    const r = await this.accounts.authed('twitch', `${this.ep.twitchApi}/helix/clips?${new URLSearchParams({ broadcaster_id: x.channel, ...(x.rest ? { title: x.rest.slice(0, 140) } : {}) })}`, null);
    if (r.status === 404) throw new Error('You can only clip while the stream is live.');
    if (r.status === 401 || r.status === 403) throw new Error('This streamer does not let you make clips.');
    const c = r.body.data?.[0];
    if (!r.ok || !/^[\w-]{3,120}$/.test(c?.id || '')) throw new Error(r.body.message || `error ${r.status}`);
    return { text: 'Clip created.', links: [['Edit clip', /^https:\/\/([\w-]+\.)*twitch\.tv\//.test(c.edit_url || '') ? c.edit_url : `https://clips.twitch.tv/${c.id}`]], copy: `https://clips.twitch.tv/${c.id}`, clip: c.id };
  },
  async commercial(x) {
    const length = x.rest ? seconds(x.rest) : 30;
    if (![30, 60, 90, 120, 150, 180].includes(length)) throw new Error('An ad can be 30, 60, 90, 120, 150 or 180 seconds.');
    await this.tw('channels/commercial', {}, { broadcaster_id: x.channel, length });
    return `Playing a ${length}-second ad.`;
  },
};
