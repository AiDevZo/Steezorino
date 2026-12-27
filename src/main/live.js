// Which channels are live, for the red dots, the line under the split bar and
// live notifications. Asks about once a minute, and only for what is needed.
const EVERY = 60_000;

export class Live {
  // open(): connectors of the open chats. watch(): "platform:channel" keys to announce.
  // said(connector, live): a stream in an open chat began or ended.
  constructor({ fetch, endpoints, accounts, open, watch, push, announce, said, every = EVERY }) {
    Object.assign(this, { fetch, ep: endpoints, accounts, open, watch, push, announce, said, every });
    this.now = new Map(); // key -> { live, viewers?, title?, category?, since?, picture? }
    this.told = new Map(); // key -> was it live the last time it was asked
  }

  start() { this.timer = setInterval(() => this.look(), this.every); this.soon(); }
  stop() { clearInterval(this.timer); clearTimeout(this.wait); }
  // After chats are opened or a sign-in. Several in a row cost one look.
  soon(ms = 1500) { clearTimeout(this.wait); this.wait = setTimeout(() => this.look(), ms); }

  async look() {
    if (this.busy) { this.again = true; return; }
    this.busy = true;
    try {
      const chats = this.open();
      const watch = new Set(this.watch());
      const keys = new Set([...chats.map((c) => c.key), ...watch]);
      const names = (p) => [...keys].filter((k) => k.startsWith(`${p}:`)).map((k) => k.slice(p.length + 1));
      const found = new Map();
      // A chat on these two only connects while the stream is on.
      for (const c of chats) if ((c.platform === 'youtube' || c.platform === 'tiktok') && c.last) found.set(c.key, { live: c.last.state === 'connected' });
      await Promise.all([this.twitch(names('twitch'), found), this.kick(names('kick'), found)]);
      // No answer leaves what was known.
      for (const [k, v] of this.now) if (!found.has(k) && keys.has(k)) found.set(k, v);
      for (const c of chats) {
        const [was, is] = [this.now.get(c.key), found.get(c.key)];
        if (is && c.platform !== 'youtube' && c.platform !== 'tiktok' && Boolean(was?.live) !== is.live) this.said?.(c, is.live);
      }
      const changed = JSON.stringify([...found]) !== JSON.stringify([...this.now]);
      this.now = found;
      if (changed) this.push(this.all());
      for (const k of this.told.keys()) if (!watch.has(k)) this.told.delete(k);
      for (const k of watch) {
        const s = found.get(k);
        if (!s) continue;
        // The first answer only says how things are.
        if (s.live && this.told.get(k) === false) this.announce(k, s);
        this.told.set(k, s.live);
      }
    } catch (e) { console.error('Live check failed:', e.message); }
    this.busy = false;
    if (this.again) { this.again = false; this.soon(); }
  }
  all() { return Object.fromEntries(this.now); }

  // Twitch only answers signed-in users.
  async twitch(names, found) {
    if (!names.length || !this.accounts.summary().twitch.name) return;
    for (let i = 0; i < names.length; i += 100) {
      const part = names.slice(i, i + 100);
      const r = await this.accounts.authed('twitch', `${this.ep.twitchApi}/helix/streams?first=100&${part.map((n) => `user_login=${encodeURIComponent(n)}`).join('&')}`, null, 'GET').catch(() => null);
      if (!r?.ok || !Array.isArray(r.body.data)) continue;
      const on = new Map(r.body.data.map((s) => [String(s.user_login).toLowerCase(), s]));
      for (const n of part) {
        const s = on.get(n.toLowerCase());
        found.set(`twitch:${n}`, s ? { live: true, viewers: s.viewer_count, title: s.title, category: s.game_name, since: Date.parse(s.started_at) || null, picture: String(s.thumbnail_url || '').replace('{width}', '440').replace('{height}', '248') } : { live: false });
      }
    }
  }

  async kick(names, found) {
    const todo = [...names];
    const work = async () => {
      while (todo.length) {
        const n = todo.shift();
        try {
          const r = await this.fetch(`${this.ep.kickSite}/api/v2/channels/${encodeURIComponent(n)}`, { headers: { accept: 'application/json' } });
          if (!r.ok) continue;
          found.set(`kick:${n}`, kickLive((await r.json()).livestream));
        } catch {}
      }
    };
    await Promise.all([work(), work(), work()]);
  }
}

export function kickLive(s) {
  if (!s || s.is_live === false) return { live: false };
  // Kick leaves out that its times are UTC.
  const at = String(s.start_time || s.created_at || '');
  const since = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(at) ? at : `${at.replace(' ', 'T')}Z`) || null;
  return { live: true, viewers: s.viewer_count ?? s.viewers, title: s.session_title, category: s.categories?.[0]?.name, since,
    picture: Number(s.channel_id) ? `https://web.kick.com/api/v1/channels/${Number(s.channel_id)}/thumbnail.jpeg?height=360` : '' };
}

// Is a program for streaming running? Windows only, by name.
const STREAMING = /^(obs|obs64|obs32|streamlabs obs|streamlabs desktop|streamlabs|xsplit\.core|twitchstudio|vmix64|vmix|prismlivestudio|tiktok live studio|meld studio)\.exe$/i;
export function hasStreaming(tasks) {
  return String(tasks).split(/\r?\n/).some((l) => STREAMING.test(/^"([^"]+)"/.exec(l)?.[1] || ''));
}
