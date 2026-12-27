import { Connector, openSocket, shortTime } from './base.js';

// Reads chat anonymously over Twitch IRC. No account needed.
export class TwitchConnector extends Connector {
  async connect() {
    this.status('connecting');
    let lastSeen = Date.now();
    this.joined = false;
    const past = this.ctx.history?.() ? this.past() : null; // asked for while connecting
    past?.catch(() => {});
    this.sock = openSocket(this.ctx, this.ctx.endpoints.twitchIrc, {
      onOpen: () => {
        this.sock.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
        this.sock.send(`NICK justinfan${10000 + Math.floor(Math.random() * 80000)}`);
        this.sock.send(`JOIN #${this.channel}`);
      },
      onText: (text) => {
        lastSeen = Date.now();
        for (const line of text.split('\r\n')) if (line) try { this.handle(parseIrc(line), past); } catch (e) { console.error('Skipped a Twitch message:', e.message); }
      },
      onClose: () => this.retry('Lost the connection to Twitch'),
    });
    // Twitch pings about every 5 minutes. We ping too, to notice dead links.
    this.ping = setInterval(() => {
      if (Date.now() - lastSeen > 45_000) return this.retry('Twitch stopped responding');
      this.sock?.send('PING :crosschat');
    }, 15_000);
    this.joinTimer = this.later(() => {
      if (!this.joined) this.status('error', `Twitch has no channel called "${this.channel}", or it is suspended.`);
    }, 10_000);
  }

  cleanup() {
    clearInterval(this.ping);
    clearInterval(this.pins);
    clearTimeout(this.joinTimer);
    this.sock?.close();
    this.sock = null;
  }

  // Twitch only shares pins with the streamer and mods, and only on request.
  watchPin() {
    let pause = 0;
    const look = this.lookForPin = async (now) => {
      if (!now && Date.now() < pause) return;
      const r = await this.ctx.twitchPin(this.meta.roomId);
      if (r.status === 403) { pause = Date.now() + 5 * 60_000; this.canMod = false; }
      if (r.ok) this.canMod = true;
      if (!r.ok) return;
      const p = r.pin;
      this.setPin(p && p.message ? {
        id: p.message_id, by: p.pinned_by_user_name, until: Date.parse(p.ends_at) || null,
        user: { id: p.sender_user_id, name: p.sender_user_name, login: p.sender_user_login, color: null, roles: [], badges: [] },
        parts: this.ctx.emotes.apply('twitch', this.meta.roomId, p.message.fragments.map((f) => (f.emote
          ? { t: 'emote', name: f.text, url: `https://static-cdn.jtvnw.net/emoticons/v2/${encodeURIComponent(f.emote.id)}/default/dark/2.0` } : { t: 'text', v: f.text }))),
      } : null);
    };
    clearInterval(this.pins);
    this.pins = setInterval(() => look(), this.ctx.pinEvery || 10_000);
    look();
  }

  handle(m, past) {
    const t = m.tags;
    switch (m.command) {
      case 'PING': this.sock.send(`PONG :${m.text}`); break;
      case 'RECONNECT': this.retry('Twitch asked for a reconnect', 1000); break;
      case 'ROOMSTATE':
        this.setRoom(twitchModes(t));
        if (this.joined) break;
        this.joined = true;
        this.meta = { roomId: t['room-id'] };
        this.connected();
        {
          const ready = Promise.all([this.ctx.emotes.loadTwitch(t['room-id']), this.ctx.badges.loadTwitch(t['room-id'])]);
          if (past) this.before(() => this.older(past, this.soon(ready)));
        }
        this.watchPin();
        break;
      case 'NOTICE':
        if (/suspended|banned|unavailable/.test(t['msg-id'] || '')) { this.joined = true; this.status('error', m.text); }
        break;
      case 'PRIVMSG': case 'USERNOTICE': this.message(this.made(m)); break;
      case 'CLEARCHAT':
        if (t['ban-duration']) this.setWait(t['target-user-id'], Date.now() + Number(t['ban-duration']) * 1000);
        this.remove(t['target-user-id'] ? { userId: t['target-user-id'] } : {});
        if (m.text) this.info(t['ban-duration'] ? ` has been timed out for ${shortTime(Number(t['ban-duration']))}.` : ' has been permanently banned.', m.text);
        break;
      case 'CLEARMSG': this.remove({ id: `tw-${t['target-msg-id']}` }); break;
    }
  }

  // A chat line, or a notice like a sub or raid with its own text.
  made(m) {
    const base = this.toMessage(m);
    if (m.command === 'PRIVMSG') return base;
    const t = m.tags;
    return {
      ...base, kind: 'event',
      eventType: /raid/.test(t['msg-id']) ? 'raid' : /viewermilestone/.test(t['msg-id']) ? 'streak' : /announcement/.test(t['msg-id']) ? 'notice' : 'sub',
      eventText: t['system-msg'] || 'Announcement', to: t['msg-param-recipient-display-name'] || null,
      parts: m.text ? base.parts : [],
    };
  }

  // The last messages from before we joined, from the service Chatterino uses.
  async past() {
    const r = await this.ctx.fetch(`${this.ctx.endpoints.recent}/api/v2/recent-messages/${encodeURIComponent(this.channel)}?limit=100&redacted_messages=omit&hide_moderation_messages=true`);
    if (!r.ok) return [];
    return (await r.json()).messages || [];
  }
  async older(past, ready) {
    const [lines] = await Promise.all([past, ready]); // so their emotes show
    return lines.flatMap((line) => {
      try {
        const m = parseIrc(String(line));
        if (m.command !== 'PRIVMSG' && m.command !== 'USERNOTICE') return [];
        return [{ ...this.made(m), ...(m.tags['rm-deleted'] === '1' ? { gone: true } : {}) }];
      } catch { return []; }
    });
  }

  toMessage(m) {
    const t = m.tags;
    let text = m.text || '';
    let action = false;
    const act = /^\x01ACTION (.*)\x01$/s.exec(text);
    if (act) { text = act[1]; action = true; }
    // Replies start with "@name "; the reply line already shows who it is to.
    let skip = 0;
    if (t['reply-parent-msg-id']) {
      const at = /^@\S+ /.exec(text);
      if (at) skip = [...at[0]].length;
    }
    const roles = roleSet(t.badges);
    return {
      id: `tw-${t.id || crypto.randomUUID()}`,
      ts: Number(t['tmi-sent-ts']) || Date.now(),
      user: {
        id: t['user-id'],
        name: t['display-name'] || t.login || m.nick || 'Twitch',
        login: t.login || m.nick,
        color: t.color || null,
        roles,
        badges: this.ctx.badges.twitch(t.badges, this.meta.roomId),
        // Months come from Twitch's own count; the badge number carries the tier.
        months: Number(/(?:subscriber|founder)\/(\d+)/.exec(t['badge-info'] || '')?.[1]) || null,
        tier: Math.max(1, Math.floor((Number(/subscriber\/(\d+)/.exec(t.badges || '')?.[1]) || 0) / 1000)),
      },
      action,
      first: t['first-msg'] === '1',
      highlighted: t['msg-id'] === 'highlighted-message',
      amount: t.bits ? `${t.bits} bits` : null,
      reply: t['reply-parent-msg-id']
        ? { name: t['reply-parent-display-name'], text: t['reply-parent-msg-body'] || '' } : null,
      parts: this.ctx.emotes.apply('twitch', this.meta.roomId, twitchParts(text, t.emotes, skip)),
    };
  }
}

// Twitch sends all of these when joining, then only the one that changed.
export function twitchModes(t) {
  const out = {};
  if (t.slow != null) out.slow = Number(t.slow) || 0;
  if (t['followers-only'] != null) out.follow = Number(t['followers-only']);
  for (const [tag, k] of [['subs-only', 'subs'], ['emote-only', 'emote'], ['r9k', 'unique']]) if (t[tag] != null) out[k] = t[tag] === '1';
  return out;
}

function roleSet(badges = '') {
  const names = badges.split(',').map((b) => b.split('/')[0]);
  const out = [];
  if (names.includes('broadcaster')) out.push('host');
  if (names.includes('moderator') || names.includes('lead_moderator')) out.push('mod');
  if (names.includes('vip')) out.push('vip');
  if (names.includes('subscriber') || names.includes('founder')) out.push('sub');
  if (names.includes('partner') || names.includes('staff')) out.push('verified');
  return out;
}

// Emote positions count whole characters, not UTF-16 units.
export function twitchParts(text, emotes, skip = 0) {
  const chars = [...text];
  const spans = [];
  for (const group of (emotes || '').split('/')) {
    const [id, ranges] = group.split(':');
    if (!ranges) continue;
    for (const r of ranges.split(',')) {
      const [a, b] = r.split('-').map(Number);
      if (a >= skip) spans.push({ a, b, id });
    }
  }
  spans.sort((x, y) => x.a - y.a);
  const parts = [];
  let pos = skip;
  for (const s of spans) {
    if (s.a > pos) parts.push({ t: 'text', v: chars.slice(pos, s.a).join('') });
    parts.push({ t: 'emote', name: chars.slice(s.a, s.b + 1).join(''), url: `https://static-cdn.jtvnw.net/emoticons/v2/${encodeURIComponent(s.id)}/default/dark/2.0` });
    pos = s.b + 1;
  }
  if (pos < chars.length) parts.push({ t: 'text', v: chars.slice(pos).join('') });
  return parts;
}

export function parseIrc(line) {
  const out = { tags: {}, nick: '', command: '', params: [], text: '' };
  let rest = line;
  if (rest[0] === '@') {
    const i = rest.indexOf(' ');
    for (const kv of rest.slice(1, i).split(';')) {
      const e = kv.indexOf('=');
      out.tags[e < 0 ? kv : kv.slice(0, e)] = e < 0 ? '' : unescapeTag(kv.slice(e + 1));
    }
    rest = rest.slice(i + 1);
  }
  if (rest[0] === ':') {
    const i = rest.indexOf(' ');
    out.nick = rest.slice(1, i).split('!')[0];
    rest = rest.slice(i + 1);
  }
  const c = rest.indexOf(' :');
  if (c >= 0) { out.text = rest.slice(c + 2); rest = rest.slice(0, c); }
  const bits = rest.trim().split(' ');
  out.command = bits.shift();
  out.params = bits;
  return out;
}

function unescapeTag(v) {
  return v.replace(/\\(.)/g, (_, c) => ({ s: ' ', ':': ';', r: '\r', n: '\n', '\\': '\\' }[c] ?? c));
}
