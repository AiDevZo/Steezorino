import { normalizeChannel } from './channels.js';

const FRESH = 10 * 60_000;
const soon = (p, ms) => Promise.race([Promise.resolve(p).catch(() => {}), new Promise((r) => setTimeout(r, ms))]);

// Everything the emote tray can offer for one open chat, in groups:
// { site, tab, title, note?, items: [{ n: name, u: picture, id?: Kick's number, lock? }] }
export class Picker {
  // open(): Kick channels in the user's tabs. added(): ones they added for their emotes.
  constructor({ fetch, endpoints, accounts, emotes, browserJson, open = () => [], added = () => [] }) { Object.assign(this, { fetch, ep: endpoints, accounts, emotes, browserJson, open, added, known: new Map() }); }

  async list(c) {
    if (c.platform !== 'twitch' && c.platform !== 'kick') return [];
    const room = c.platform === 'twitch' ? c.meta.roomId : c.meta.userId;
    if (!room) return [];
    // The third-party sites usually finished long ago. A slow one does not hold up the tray.
    await soon(Promise.all([this.emotes.loadGlobals(), c.platform === 'twitch' ? this.emotes.loadTwitch(room) : this.emotes.loadKick(room)]), 5000);
    const own = await (c.platform === 'twitch' ? this.twitch(c, room) : this.kick(c, room)).catch(() => [{ site: c.platform, tab: c.platform === 'kick' ? 'channel' : 'subs', title: c.channel, items: [], note: 'failed' }]);
    return [...this.emotes.groups(c.platform, room, c.channel), ...own].filter((g) => g.items.length || g.note || g.hint);
  }

  // Remembers good answers only, so a failed one is asked again next time.
  async remember(key, fn) {
    const old = this.known.get(key);
    if (old && Date.now() - old.at < FRESH) return old.data;
    const data = await fn();
    this.known.set(key, { at: Date.now(), data });
    if (this.known.size > 200) this.known.delete(this.known.keys().next().value);
    return data;
  }

  // Lists to ask for again: one channel's, or everything the user may use.
  forget(platform, channel) {
    for (const k of this.known.keys()) if (channel ? k === `kick:${channel}` || k.startsWith('emotes:') : k.startsWith(platform === 'twitch' ? 'twitch' : 'kick')) this.known.delete(k);
  }

  async helix(path) {
    const r = await this.accounts.authed('twitch', `${this.ep.twitchApi}/helix/${path}`, null, 'GET');
    if (!r.ok) throw new Error(`error ${r.status}`);
    return r.body;
  }

  async twitch(c, room) {
    const me = this.accounts.summary().twitch;
    if (!me.name) return [{ site: 'twitch', tab: 'subs', title: c.channel, items: [], note: 'signin' }];
    const pic = (e) => ({ n: e.name, u: `https://static-cdn.jtvnw.net/emoticons/v2/${encodeURIComponent(e.id)}/default/dark/2.0` });
    const globals = async () => ({ site: 'twitch', tab: 'global', title: 'Twitch global', items: (await this.helix('chat/emotes/global')).data.map(pic) });
    if (!me.emotes) return [await this.remember('twitch-global', globals), { site: 'twitch', tab: 'subs', title: c.channel, items: [], note: 'scope' }];
    return this.remember(`twitch:${me.userId}:${room}`, async () => {
      const all = [];
      let after = '';
      for (let page = 0; page < 30; page++) {
        const r = await this.helix(`chat/emotes/user?user_id=${me.userId}&broadcaster_id=${room}${after ? `&after=${encodeURIComponent(after)}` : ''}`);
        all.push(...r.data);
        after = r.pagination?.cursor;
        if (!after) break;
      }
      const by = new Map();
      const seen = new Set();
      for (const e of all) {
        if (seen.has(e.id)) continue;
        seen.add(e.id);
        const owner = /^[1-9]\d*$/.test(e.owner_id || '') ? e.owner_id : '';
        if (!by.has(owner)) by.set(owner, []);
        by.get(owner).push(pic(e));
      }
      const owners = [...by.keys()].filter(Boolean);
      const names = new Map([[String(room), c.channel]]);
      for (let i = 0; i < owners.length; i += 100) {
        const r = await this.helix(`users?${owners.slice(i, i + 100).map((x) => `id=${x}`).join('&')}`).catch(() => ({ data: [] }));
        for (const u of r.data) if (u.display_name) names.set(u.id, u.display_name);
      }
      const rank = (o) => (o === String(room) ? 0 : o ? 1 : 2);
      return [...by].sort((a, b) => rank(a[0]) - rank(b[0]) || (names.get(a[0]) || '').localeCompare(names.get(b[0]) || ''))
        .map(([o, items]) => ({ site: 'twitch', tab: o ? 'subs' : 'global', title: o ? names.get(o) || 'Other channels' : 'Twitch global', items }));
    });
  }

  // What the card over an emote says: { what, from?, by? }.
  async about(c, { name, url }) {
    const room = String((c.platform === 'twitch' ? c.meta.roomId : c.meta.userId) || '');
    const third = this.emotes.about(c.platform, room, name, url);
    const site = { '7tv': '7TV', bttv: 'BetterTTV', ffz: 'FrankerFaceZ' }[third?.site];
    if (third) return { what: `${site} ${third.here ? 'channel' : 'global'} emote`, ...(third.here ? { from: c.channel } : {}), ...(third.by ? { by: third.by } : {}) };
    const tw = /\/emoticons\/v2\/([\w%]+)\//.exec(url)?.[1];
    if (tw) return this.aboutTwitch(c, room, decodeURIComponent(tw)).catch(() => ({ what: 'Twitch emote' }));
    const ki = /^https:\/\/files\.kick\.com\/emotes\/(\d+)\//.exec(url)?.[1];
    if (ki) return this.aboutKick(c, ki).catch(() => ({ what: 'Kick emote' }));
    return { what: { youtube: 'YouTube emoji', tiktok: 'TikTok sticker' }[c.platform] || 'Emote' };
  }

  // Twitch does not say whose an emote is, so it is looked for in this channel,
  // the ones everyone has, and the user's own.
  async aboutTwitch(c, room, id) {
    if (!this.accounts.summary().twitch.name) return { what: 'Twitch emote' };
    const listed = (path) => this.remember(`emotes:${path}`, async () => new Map((await this.helix(path)).data.map((e) => [e.id, { type: e.emote_type, tier: e.tier }])));
    const [here, all] = await Promise.all([listed(`chat/emotes?broadcaster_id=${encodeURIComponent(room)}`), listed('chat/emotes/global')]);
    const e = here.get(id);
    if (e) return { what: { subscriptions: `Tier ${Number(e.tier) / 1000 || 1} sub emote`, follower: 'Follower emote', bitstier: 'Bits emote' }[e.type] || 'Channel emote', from: c.channel };
    if (all.has(id)) return { what: 'Twitch global emote' };
    const mine = await this.twitch(c, room).catch(() => []);
    const set = mine.find((g) => g.items.some((x) => x.u.includes(`/v2/${encodeURIComponent(id)}/`)));
    return set && set.title !== 'Twitch global' && set.title !== 'Other channels' ? { what: 'Channel emote', from: set.title } : { what: 'Twitch emote' };
  }

  async aboutKick(c, id) {
    const me = this.accounts.summary().kick;
    const [here, ...common] = await this.kickSets(c.channel);
    const has = (s) => s.emotes.find((e) => e.id === id);
    const say = (e, from) => ({ what: e.subs ? 'Sub emote' : 'Channel emote', from });
    if (has(here)) return say(has(here), c.channel);
    if (common.some(has)) return { what: 'Kick global emote' };
    for (const name of new Set([normalizeChannel('kick', me.name || ''), ...this.added(), ...this.open()])) {
      const [s] = name ? await this.kickSets(name).catch(() => [null]) : [null];
      if (s && has(s)) return say(has(s), name);
    }
    return { what: 'Kick emote' };
  }

  // This chat's emotes, then the ones the user may bring along: Kick lets sub
  // emotes be used in every chat, and other channel emotes only in their own.
  async kick(c, room) {
    const me = this.accounts.summary().kick;
    const [here, ...common] = await this.kickSets(c.channel);
    const mine = me.userId === String(room);
    const sub = mine || !here.emotes.some((e) => e.subs) || (me.name && await this.kickSub(c.channel, me.name));
    const out = [{ site: 'kick', tab: 'channel', title: mine ? `${c.channel} (your channel)` : c.channel, items: here.emotes.map((e) => item(e, e.subs && !sub)) }];
    if (me.name) {
      const own = normalizeChannel('kick', me.name);
      const added = this.added();
      const others = [...new Set([own, ...added, ...this.open()])].filter((x) => x && x !== c.channel);
      const more = await Promise.all(others.map((x) => this.kickOther(x, me, added.includes(x)).catch(() => null)));
      out.push(...more.filter(Boolean));
    }
    return [...out, ...common.map((s) => ({ site: 'kick', tab: s.name === 'Emojis' ? 'emojis' : 'global', title: s.name === 'Global' ? 'Kick global' : s.name || 'Kick', items: s.emotes.map((e) => item(e)) }))];
  }

  async kickOther(channel, me, added) {
    const [set] = await this.kickSets(channel);
    const own = set.userId === me.userId;
    const subs = set.emotes.filter((e) => e.subs);
    const rest = set.emotes.length - subs.length;
    if (!own && !(subs.length && await this.kickSub(channel, me.name))) return added ? { site: 'kick', tab: 'subs', title: channel, items: [], added: channel, hint: 'You are not subscribed here right now, so these cannot be used.' } : null;
    if (!subs.length && !own) return null;
    return {
      site: 'kick', tab: 'subs', title: own ? `${channel} (your channel)` : channel, items: subs.map((e) => item(e)), ...(added ? { added: channel } : {}),
      ...(own && rest ? { hint: `${subs.length ? 'These are your sub emotes. Your' : 'Your'} ${rest} other emotes only work in your own chat. That is Kick's rule.` } : {}),
    };
  }

  // For the "add a channel" box: is there such a channel, and is the user subbed?
  async kickCheck(channel) {
    const me = this.accounts.summary().kick;
    if (!me.name) return { ok: false, error: 'Sign in to Kick first, in Settings.' };
    let set;
    try { [set] = await this.kickSets(channel); } catch { return { ok: false, error: `Could not find "${channel}" on Kick.` }; }
    if (set.userId !== me.userId && !await this.kickSub(channel, me.name, true)) return { ok: false, error: `Kick says you are not subscribed to ${channel}.` };
    if (!set.emotes.some((e) => e.subs)) return { ok: false, error: `${channel} has no sub emotes.` };
    return { ok: true };
  }

  kickSets(channel) {
    return this.remember(`kick:${channel}`, async () => {
      const url = `${this.ep.kickSite}/emotes/${encodeURIComponent(channel)}`;
      const res = await this.fetch(url, { headers: { accept: 'application/json' } }).catch(() => null);
      if (res?.status === 404) throw new Error('no channel');
      let sets = res?.ok ? await res.json().catch(() => null) : null;
      if (!Array.isArray(sets)) sets = await this.browserJson(url, false);
      if (!Array.isArray(sets)) throw new Error('no list');
      const tidy = (s) => ({ name: s.name, userId: String(s.user_id ?? ''), emotes: (s.emotes || []).filter((e) => /^\d+$/.test(e.id) && /^\S+$/.test(e.name || '')).map((e) => ({ id: String(e.id), name: e.name, subs: Boolean(e.subscribers_only) })) });
      const here = sets.find((s) => s.slug);
      return [here ? tidy(here) : { userId: '', emotes: [] }, ...sets.filter((s) => !s.slug).map(tidy)];
    });
  }

  async kickSub(channel, name, fresh = false) {
    const key = `kicksub:${channel}:${name}`;
    if (fresh) this.known.delete(key);
    try {
      return await this.remember(key, async () => {
        const r = await this.fetch(`${this.ep.kickSite}/api/v2/channels/${encodeURIComponent(channel)}/users/${encodeURIComponent(name)}`, { headers: { accept: 'application/json' } });
        if (!r.ok && r.status !== 404) throw new Error('no answer');
        return r.ok && (await r.json()).subscribed_for > 0;
      });
    } catch { return false; }
  }
}

const item = (e, lock) => ({ n: e.name, u: `https://files.kick.com/emotes/${e.id}/fullsize`, id: e.id, ...(lock ? { lock: true } : {}) });

// Kick wants its own emotes as tags. Only names picked from the tray are
// changed, so an ordinary word that happens to match stays a word.
export function kickText(text, picked) {
  return text.split(/(\s+)/).map((w) => (picked && Object.hasOwn(picked, w) && /^\d+$/.test(picked[w]) ? `[emote:${picked[w]}:${w}]` : w)).join('');
}
