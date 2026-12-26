const FRESH = 10 * 60_000;

// Looks up what a platform publicly shares about one chatter, for their card.
export class People {
  constructor({ fetch, endpoints, accounts }) { Object.assign(this, { fetch, ep: endpoints, accounts, known: new Map() }); }

  async get(platform, channel, { id, name, login }) {
    const signed = platform === 'twitch' ? Boolean(this.accounts.summary().twitch.name) : true;
    const key = `${platform}:${channel}:${id}:${signed}`;
    const old = this.known.get(key);
    if (old && Date.now() - old.at < FRESH) return old.data;
    const data = platform === 'twitch' ? await this.twitch(id, signed) : platform === 'kick' ? await this.kick(channel, name, login) : {};
    if (!data.failed) {
      this.known.set(key, { at: Date.now(), data });
      if (this.known.size > 500) this.known.delete(this.known.keys().next().value);
    }
    return data;
  }

  // Is the signed-in user the streamer or a mod in this chat?
  async canMod(c) {
    const me = this.accounts.summary()[c.platform];
    const owner = c.platform === 'twitch' ? c.meta?.roomId : c.meta?.userId;
    if (!me?.name || !owner) return false;
    if (me.userId === String(owner)) return true;
    if (c.platform === 'twitch') {
      if (c.canMod == null) await c.lookForPin?.(true).catch(() => {}); // not asked yet
      return Boolean(c.canMod);
    }
    const key = `mod:${c.channel}:${me.name}`;
    const old = this.known.get(key);
    if (old && Date.now() - old.at < FRESH / 2) return old.data;
    let data;
    try {
      const r = await this.fetch(`${this.ep.kickSite}/api/v2/channels/${encodeURIComponent(c.channel)}/users/${encodeURIComponent(me.name)}`, { headers: { accept: 'application/json' } });
      if (!r.ok && r.status !== 404) return false;
      data = r.ok && Boolean((await r.json()).is_moderator);
    } catch { return false; }
    this.known.set(key, { at: Date.now(), data });
    return data;
  }

  async twitch(id, signed) {
    if (!signed) return { needSignIn: true };
    if (!/^\d+$/.test(id || '')) return {};
    const ask = (path) => this.accounts.authed('twitch', `${this.ep.twitchApi}/helix/${path}`, null, 'GET').catch(() => ({ ok: false }));
    const [who, follow] = await Promise.all([ask(`users?id=${id}`), ask(`channels/followers?broadcaster_id=${id}&first=1`)]);
    const u = who.body?.data?.[0];
    return { failed: !who.ok, avatar: u?.profile_image_url, created: u?.created_at, followers: follow.ok ? follow.body?.total : undefined };
  }

  async kick(channel, name, login) {
    const ask = async (path) => {
      try { const r = await this.fetch(`${this.ep.kickSite}/api/v2/channels/${path}`, { headers: { accept: 'application/json' } }); return r.ok ? await r.json() : null; } catch { return null; }
    };
    // The first address wants the name as typed, the second its web form.
    const [here, own] = await Promise.all([ask(`${encodeURIComponent(channel)}/users/${encodeURIComponent(name)}`), ask(encodeURIComponent(login))]);
    return {
      failed: !here && !own,
      avatar: here?.profile_pic || own?.user?.profile_pic, created: here?.created_at || own?.chatroom?.created_at,
      followers: own ? Number(own.followers_count) : undefined, followingSince: here?.following_since, months: here?.subscribed_for || undefined,
    };
  }
}
