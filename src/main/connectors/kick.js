import { Connector, openSocket, shortTime } from './base.js';
import { kickBadges } from '../badges.js';

// Used only when Kick cannot be asked for its current key.
const FALLBACK = { key: '34bf7a0ff419a2a775b9', cluster: 'us2' };

// Reads chat from the same public socket the Kick website uses.
export class KickConnector extends Connector {
  async connect(me) {
    this.status('connecting');
    const address = this.socketUrl(); // asked for at the same time
    const info = await this.lookup(me);
    if (this.old(me) || !info) return;
    this.meta = info;
    if (this.modesNow) this.setRoom(this.modesNow);
    this.ctx.emotes.loadKick(info.userId);
    const url = await address;
    if (this.old(me)) return;
    let lastSeen = Date.now();
    this.sock = openSocket(this.ctx, url, {
      onText: (text) => { lastSeen = Date.now(); this.handle(text); },
      onClose: () => this.retry('Lost the connection to Kick'),
    });
    this.ping = setInterval(() => {
      if (Date.now() - lastSeen > 60_000) return this.retry('Kick stopped responding');
      this.sock?.send(JSON.stringify({ event: 'pusher:ping', data: {} }));
    }, 20_000);
  }

  cleanup() {
    clearInterval(this.ping);
    clearInterval(this.pins);
    this.sock?.close();
    this.sock = null;
  }

  // Kick changes its connection key from time to time, so it is asked for again
  // after ten minutes or a failed connection. The last good answer covers a failed request.
  async socketUrl() {
    const recent = this.ctx.kickKey;
    let found = recent && !this.attempt && Date.now() - recent.at < 600_000 ? recent.found : null;
    if (!found) try {
      const res = await this.ctx.fetch(`${this.ctx.endpoints.kickRealtime}/api/v1/realtime/connection`, {
        method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ client: { id: crypto.randomUUID(), type: 'web' }, capabilities: { accepted_providers: [{ provider: 'pusher' }] } }),
      });
      if (res.ok) found = readKey(await res.json());
      if (found) this.ctx.kickKey = { found, at: Date.now() };
    } catch {}
    if (this.stopped) return null;
    if (found) this.ctx.cache.set('kick-key', found);
    const { key, cluster } = found || this.ctx.cache.get('kick-key') || FALLBACK;
    return this.ctx.endpoints.kickSocket.replace('{cluster}', cluster).replace('{key}', key);
  }

  // Kick needs a room number. It is remembered in case a later lookup fails.
  // One that was open before connects with the number it had, and is looked up
  // meanwhile.
  async lookup(me) {
    const saved = this.ctx.cache.get(`kick:${this.channel}`);
    if (saved?.chatroomId && saved.channelId && !this.attempt) { this.check(me, saved); return saved; }
    return this.find(me, saved);
  }
  async check(me, saved) {
    try {
      const now = await this.find(me, saved);
      if (this.old(me)) return;
      if (!now) { this.turn = {}; return this.cleanup(); } // gone, and said so
      if (now === saved) return;
      const moved = now.chatroomId !== saved.chatroomId || now.channelId !== saved.channelId;
      this.meta = now;
      if (this.modesNow) this.setRoom(this.modesNow);
      if (moved) this.reconnectNow();
    } catch {} // the chat itself still works
  }
  async find(me, saved) {
    const url = `${this.ctx.endpoints.kickSite}/api/v2/channels/${encodeURIComponent(this.channel)}`;
    const res = await this.ctx.fetch(url, { headers: { accept: 'application/json' } }).catch((e) => { if (saved) return null; throw e; });
    if (this.old(me)) return null;
    if (res?.status === 404) { this.status('error', `Kick has no channel called "${this.channel}".`); return null; }
    let data = res?.ok ? await res.json().catch(() => null) : null;
    if (!data?.chatroom?.id && saved) return saved;
    if (!data?.chatroom?.id) data = await this.ctx.browserJson(url, false);
    if (this.old(me)) return null;
    if (!data?.chatroom?.id) {
      this.status('error', 'Kick wants to check that you are a person before it shares this channel.', { action: 'kick-check' });
      return null;
    }
    return this.remember(data);
  }

  remember(data) {
    const subBadges = (data.subscriber_badges || []).map((b) => ({ months: b.months, url: b.badge_image?.src })).filter((b) => /^https:/.test(b.url || ''));
    const info = { chatroomId: data.chatroom.id, channelId: data.id, userId: data.user_id, subBadges };
    this.ctx.cache.set(`kick:${this.channel}`, info);
    this.modesNow = kickModes(data.chatroom);
    return info;
  }

  // Pins arrive live. This also catches the one set before we joined, and any
  // that were missed.
  async lookForPin(ready) {
    try {
      const res = await this.ctx.fetch(`${this.ctx.endpoints.kickSite}/api/v2/channels/${this.meta.channelId}/messages`, { headers: { accept: 'application/json' } });
      if (!res.ok) return;
      const body = await res.json();
      await ready; // so the emotes show
      const first = !this.joined;
      const list = this.fillGap(body?.data?.messages);
      if (body?.data && 'pinned_message' in body.data) this.showPin(body.data.pinned_message);
      return first ? list : [];
    } catch {}
    return [];
  }

  // Kick lists its latest messages here too. The first list is given back, to be
  // shown as history. Later ones bring back anything a lost connection missed.
  fillGap(list) {
    if (!Array.isArray(list)) return [];
    const first = !this.joined;
    this.joined = true;
    const all = [...list].reverse().filter((d) => d?.id && d.sender).flatMap((d) => {
      try { return [this.toMessage({ ...d, metadata: typeof d.metadata === 'string' ? parse(d.metadata) : d.metadata })]; } catch { return []; }
    });
    if (!first) for (const m of all) this.message(m);
    return all;
  }

  showPin(p) {
    if (!p?.message?.id) return this.setPin(null);
    const m = this.toMessage(p.message);
    const seconds = Number(p.duration) || 0;
    this.setPin({ id: m.id, by: (p.pinned_by || p.pinnedBy)?.username, until: seconds ? Date.now() + seconds * 1000 : null, user: m.user, parts: m.parts });
  }

  // Opens the page in a visible window so the user can pass Kick's check.
  async userCheck() {
    const url = `${this.ctx.endpoints.kickSite}/api/v2/channels/${encodeURIComponent(this.channel)}`;
    const data = await this.ctx.browserJson(url, true);
    if (!data?.chatroom?.id) return false;
    this.remember(data);
    this.reconnectNow();
    return true;
  }

  handle(text) {
    const m = parse(text);
    const d = typeof m?.data === 'string' ? parse(m.data) : m?.data;
    const name = String(m?.event || '');
    if (name === 'pusher:connection_established') {
      const { chatroomId, channelId } = this.meta;
      for (const channel of [`chatrooms.${chatroomId}.v2`, `chatroom_${chatroomId}`, `channel_${channelId}`]) {
        this.sock.send(JSON.stringify({ event: 'pusher:subscribe', data: { auth: '', channel } }));
      }
      return;
    }
    if (name === 'pusher_internal:subscription_succeeded') {
      if (!/^chatrooms\./.test(m.channel)) return;
      this.connected();
      clearInterval(this.pins);
      this.pins = setInterval(() => this.lookForPin(), 60_000);
      // The first list is what was said before we joined. Later ones fill gaps.
      return this.joined ? this.lookForPin() : this.before(() => this.lookForPin(this.soon(this.ctx.emotes.loadKick(this.meta.userId))));
    }
    if (name === 'pusher:ping') return this.sock.send(JSON.stringify({ event: 'pusher:pong', data: {} }));
    if (name === 'pusher:error') { if (!d?.code || d.code >= 4000) this.retry(d?.message || 'Kick refused the connection'); return; }
    if (!d && !/PinnedMessageDeleted/.test(name)) return;

    switch (name.split('\\').pop()) {
      case 'ChatMessageEvent': return this.message(this.toMessage(d));
      case 'MessageDeletedEvent': return this.remove({ id: `ki-${d.message?.id}` });
      case 'UserBannedEvent': {
        const until = d.permanent ? 0 : Date.parse(d.expires_at) || (Number(d.duration) ? Date.now() + Number(d.duration) * 60_000 : 0);
        if (until) this.setWait(d.user?.id, until);
        this.remove({ userId: String(d.user?.id) });
        if (d.user?.username) this.info(until ? ` has been timed out for ${shortTime(Math.round((until - Date.now()) / 1000))}.` : ' has been permanently banned.', d.user.username);
        return;
      }
      case 'UserUnbannedEvent': return this.setWait(d.user?.id, 0);
      case 'ChatroomUpdatedEvent': return this.setRoom(kickModes(d));
      case 'PinnedMessageCreatedEvent': return this.showPin(d);
      case 'PinnedMessageDeletedEvent': return this.setPin(null);
      case 'ChatroomClearEvent': return this.remove({});
      case 'SubscriptionEvent':
        return this.event('sub', d.username, `${d.username} subscribed${d.months > 1 ? ` for ${d.months} months` : ''}`);
      case 'GiftedSubscriptionsEvent': {
        const who = d.gifter_username || 'Someone';
        const names = Array.isArray(d.gifted_usernames) ? d.gifted_usernames.filter((x) => typeof x === 'string') : [];
        if (names.length !== 1) this.event('sub', d.gifter_username, `${who} gifted ${names.length || 1} sub${names.length > 1 ? 's' : ''} to the community!`);
        for (const to of names.slice(0, 50)) this.event('sub', d.gifter_username, `${who} gifted a sub to ${to}!`, null, '', to);
        return;
      }
      case 'StreamHostEvent':
        return this.event('raid', d.host_username, `${d.host_username} is hosting with ${d.number_viewers} viewers`);
      case 'KicksGifted':
        return this.event('gift', d.sender?.username, `${d.sender?.username} sent ${d.gift?.name || 'a gift'}`,
          d.gift?.amount ? `${d.gift.amount} Kicks` : null, d.message);
    }
  }

  event(eventType, name, eventText, amount = null, text = '', to = null) {
    this.message({
      id: `ki-ev-${crypto.randomUUID()}`, kind: 'event', eventType, eventText, amount, to,
      user: { id: null, name: name || 'Kick', login: name, roles: [] }, parts: kickParts(text || ''),
    });
  }

  toMessage(d) {
    const s = d.sender || {};
    const about = typeof d.metadata === 'string' ? parse(d.metadata) : d.metadata;
    // "name celebrates their subscription for 6 months!", with what they wrote.
    const party = d.type === 'celebration' && /^subscription/.test(about?.celebration?.type || '') ? about.celebration : null;
    const months = Number(party?.total_months) || 0;
    const types = (s.identity?.badges || []).map((b) => b.type).concat((s.identity?.badges_v2 || []).map((b) => b.name));
    const roles = [];
    if (types.includes('broadcaster')) roles.push('host');
    if (types.includes('moderator')) roles.push('mod');
    if (types.includes('vip')) roles.push('vip');
    if (types.includes('subscriber') || types.includes('founder')) roles.push('sub');
    if (types.includes('verified')) roles.push('verified');
    return {
      id: `ki-${d.id}`,
      ...(party ? { kind: 'event', eventType: 'sub', eventText: `${s.username} celebrates their subscription${months ? ` for ${months} month${months === 1 ? '' : 's'}` : ''}!` } : {}),
      ts: Date.parse(d.created_at) || Date.now(),
      user: { id: String(s.id), name: s.username, login: s.slug || s.username, color: s.identity?.color || null, roles, badges: kickBadges(s.identity, this.meta.subBadges),
        months: s.identity?.badges?.find((b) => b.type === 'subscriber')?.count || null },
      reply: d.type === 'reply' && about?.original_sender
        ? { name: about.original_sender.username, text: kickPlain(about.original_message?.content || '') } : null,
      parts: this.ctx.emotes.apply('kick', this.meta.userId, kickParts(d.content || '')),
    };
  }
}

// The same modes come as plain values when a channel is looked up, and as small
// objects when they change.
export function kickModes(d) {
  const on = (v) => (v && typeof v === 'object' ? Boolean(v.enabled) : Boolean(v));
  const out = {};
  if (d.slow_mode != null) out.slow = on(d.slow_mode) ? Number(d.slow_mode.message_interval ?? d.message_interval) || 0 : 0;
  if (d.followers_mode != null) out.follow = on(d.followers_mode) ? Number(d.followers_mode.min_duration ?? d.following_min_duration) || 0 : -1;
  if (d.subscribers_mode != null) out.subs = on(d.subscribers_mode);
  if (d.emotes_mode != null) out.emote = on(d.emotes_mode);
  return out;
}

// The key and cluster end up in a web address, so only plain values pass.
export function readKey(body) {
  const c = body?.data?.connections?.find((x) => x.provider === 'pusher')?.credentials;
  return /^[a-z0-9]{8,64}$/i.test(c?.app_key || '') && /^[a-z0-9-]{1,20}$/i.test(c?.cluster || '')
    ? { key: c.app_key, cluster: c.cluster } : null;
}

const EMOTE = /\[emote:(\d+):([^\]]*)\]/g;
export function kickParts(text) {
  const parts = [];
  let pos = 0;
  for (const m of text.matchAll(EMOTE)) {
    if (m.index > pos) parts.push({ t: 'text', v: text.slice(pos, m.index) });
    parts.push({ t: 'emote', name: m[2], url: `https://files.kick.com/emotes/${m[1]}/fullsize` });
    pos = m.index + m[0].length;
  }
  if (pos < text.length) parts.push({ t: 'text', v: text.slice(pos) });
  return parts;
}
const kickPlain = (t) => t.replace(EMOTE, '$2');
const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };
