const FRESH = 10 * 60_000;
const soon = (p, ms) => Promise.race([Promise.resolve(p).catch(() => {}), new Promise((r) => setTimeout(r, ms))]);

// Everything the emote tray can offer for one open chat, in groups:
// { site, title, note?, items: [{ n: name, u: picture, id?: Kick's number, lock? }] }
export class Picker {
  constructor({ fetch, endpoints, accounts, emotes, browserJson }) { Object.assign(this, { fetch, ep: endpoints, accounts, emotes, browserJson, known: new Map() }); }

  async list(c) {
    if (c.platform !== 'twitch' && c.platform !== 'kick') return [];
    const room = c.platform === 'twitch' ? c.meta.roomId : c.meta.userId;
    if (!room) return [];
    // The third-party sites usually finished long ago. A slow one does not hold up the tray.
    await soon(Promise.all([this.emotes.loadGlobals(), c.platform === 'twitch' ? this.emotes.loadTwitch(room) : this.emotes.loadKick(room)]), 5000);
    const own = await (c.platform === 'twitch' ? this.twitch(c, room) : this.kick(c, room)).catch(() => [{ site: c.platform, title: c.channel, items: [], note: 'failed' }]);
    return [...this.emotes.groups(c.platform, room, c.channel), ...own].filter((g) => g.items.length || g.note);
  }

  // Remembers good answers only, so a failed one is asked again next time.
  async remember(key, fn) {
    const old = this.known.get(key);
    if (old && Date.now() - old.at < FRESH) return old.data;
    const data = await fn();
    this.known.set(key, { at: Date.now(), data });
    if (this.known.size > 60) this.known.delete(this.known.keys().next().value);
    return data;
  }

  async helix(path) {
    const r = await this.accounts.authed('twitch', `${this.ep.twitchApi}/helix/${path}`, null, 'GET');
    if (!r.ok) throw new Error(`error ${r.status}`);
    return r.body;
  }

  async twitch(c, room) {
    const me = this.accounts.summary().twitch;
    if (!me.name) return [{ site: 'twitch', title: c.channel, items: [], note: 'signin' }];
    const pic = (e) => ({ n: e.name, u: `https://static-cdn.jtvnw.net/emoticons/v2/${encodeURIComponent(e.id)}/default/dark/2.0` });
    const globals = async () => ({ site: 'twitch', title: 'Twitch global', items: (await this.helix('chat/emotes/global')).data.map(pic) });
    if (!me.emotes) return [{ ...await this.remember('twitch-global', globals), note: 'scope' }];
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
        .map(([o, items]) => ({ site: 'twitch', title: o ? names.get(o) || 'Other channels' : 'Twitch global', items }));
    });
  }

  async kick(c, room) {
    const me = this.accounts.summary().kick;
    return this.remember(`kick:${me.userId}:${c.channel}`, async () => {
      const url = `${this.ep.kickSite}/emotes/${encodeURIComponent(c.channel)}`;
      const res = await this.fetch(url, { headers: { accept: 'application/json' } }).catch(() => null);
      let sets = res?.ok ? await res.json().catch(() => null) : null;
      if (!Array.isArray(sets)) sets = await this.browserJson(url, false);
      if (!Array.isArray(sets)) throw new Error('no list');
      const locked = sets.some((s) => s.slug && s.emotes?.some((e) => e.subscribers_only));
      const sub = !locked || (me.name && (me.userId === String(room) || await this.kickSub(c.channel, me.name)));
      return sets.map((s) => ({
        site: 'kick', title: s.slug ? c.channel : s.name === 'Global' ? 'Kick global' : s.name || 'Kick',
        items: (s.emotes || []).filter((e) => /^\d+$/.test(e.id) && /^\S+$/.test(e.name || '')).map((e) => ({
          n: e.name, u: `https://files.kick.com/emotes/${e.id}/fullsize`, id: String(e.id), ...(e.subscribers_only && !sub ? { lock: true } : {}),
        })),
      }));
    });
  }

  async kickSub(channel, name) {
    try {
      const r = await this.fetch(`${this.ep.kickSite}/api/v2/channels/${encodeURIComponent(channel)}/users/${encodeURIComponent(name)}`, { headers: { accept: 'application/json' } });
      return r.ok && (await r.json()).subscribed_for > 0;
    } catch { return false; }
  }
}

// Kick wants its own emotes as tags. Only names picked from the tray are
// changed, so an ordinary word that happens to match stays a word.
export function kickText(text, picked) {
  return text.split(/(\s+)/).map((w) => (picked && Object.hasOwn(picked, w) && /^\d+$/.test(picked[w]) ? `[emote:${picked[w]}:${w}]` : w)).join('');
}
