// 7TV, BetterTTV and FrankerFaceZ emotes for Twitch and Kick.
export class Emotes {
  constructor(fetch) {
    this.fetch = fetch;
    this.global = new Map();   // Twitch and Kick
    this.twitchGlobal = new Map(); // BTTV + FFZ, Twitch only
    this.rooms = new Map();
    this.loading = new Map();
    this.fails = 0;
  }

  async json(url) {
    // "No such channel" is an answer. Anything else is worth another try.
    try {
      const r = await this.fetch(url);
      if (r.ok) return await r.json();
      if (r.status !== 404) this.fails++;
    } catch { this.fails++; }
    return null;
  }

  once(key, fn) {
    if (!this.loading.has(key)) this.loading.set(key, this.load(fn));
    return this.loading.get(key);
  }

  // An emote site that is down now may be back in a few minutes.
  async load(fn, tries = 0) {
    const before = this.fails;
    await fn().catch(() => { this.fails++; });
    if (this.fails > before && tries < 6) setTimeout(() => this.load(fn, tries + 1), 30_000 * 2 ** tries).unref?.();
  }

  loadGlobals() {
    return this.once('global', async () => {
      const [stv, bttv, ffz] = await Promise.all([
        this.json('https://7tv.io/v3/emote-sets/global'),
        this.json('https://api.betterttv.net/3/cached/emotes/global'),
        this.json('https://api.frankerfacez.com/v1/set/global'),
      ]);
      addFfz(this.twitchGlobal, ffz, ffz?.default_sets);
      addBttv(this.twitchGlobal, bttv);
      add7tv(this.global, stv?.emotes);
    });
  }

  loadTwitch(id) {
    this.loadGlobals();
    return this.once(`twitch:${id}`, async () => {
      const map = this.rooms.get(`twitch:${id}`) || new Map();
      this.rooms.set(`twitch:${id}`, map);
      const [stv, bttv, ffz] = await Promise.all([
        this.json(`https://7tv.io/v3/users/twitch/${id}`),
        this.json(`https://api.betterttv.net/3/cached/users/twitch/${id}`),
        this.json(`https://api.frankerfacez.com/v1/room/id/${id}`),
      ]);
      addFfz(map, ffz);
      addBttv(map, [...(bttv?.channelEmotes || []), ...(bttv?.sharedEmotes || [])]);
      add7tv(map, stv?.emote_set?.emotes);
    });
  }

  loadKick(id) {
    this.loadGlobals();
    return this.once(`kick:${id}`, async () => {
      const map = this.rooms.get(`kick:${id}`) || new Map();
      this.rooms.set(`kick:${id}`, map);
      add7tv(map, (await this.json(`https://7tv.io/v3/users/kick/${id}`))?.emote_set?.emotes);
    });
  }

  find(platform, room, word) {
    return this.rooms.get(`${platform}:${room}`)?.get(word) || this.global.get(word)
      || (platform === 'twitch' ? this.twitchGlobal.get(word) : undefined);
  }

  // Where one of these emotes comes from. A word can be on more than one site,
  // so the picture decides.
  about(platform, room, name, url) {
    const at = (map) => { const e = map?.get(name); return e?.url === url ? e : null; };
    const here = at(this.rooms.get(`${platform}:${room}`));
    const e = here || at(this.global) || at(this.twitchGlobal);
    return e && { site: e.site, here: Boolean(here), by: e.by };
  }

  // The same emotes sorted by the site they come from, for the emote tray.
  groups(platform, room, channel) {
    const out = [];
    const add = (map, title) => {
      for (const site of ['7tv', 'bttv', 'ffz']) {
        const items = [...(map || [])].filter(([, e]) => e.site === site).map(([n, e]) => ({ n, u: e.url }));
        if (items.length) out.push({ site, title: title || `${{ '7tv': '7TV', bttv: 'BetterTTV', ffz: 'FrankerFaceZ' }[site]} global`, items });
      }
    };
    add(this.rooms.get(`${platform}:${room}`), channel);
    add(this.global);
    if (platform === 'twitch') add(this.twitchGlobal);
    return out;
  }

  // Names for Tab completion.
  names(platform, room) {
    const maps = [this.rooms.get(`${platform}:${room}`), this.global, platform === 'twitch' ? this.twitchGlobal : null];
    return [...new Set(maps.flatMap((m) => (m ? [...m.keys()] : [])))];
  }

  apply(platform, room, parts) {
    const out = [];
    const text = (v) => { const p = out.at(-1); if (p?.t === 'text') p.v += v; else out.push({ t: 'text', v }); };
    for (const p of parts) {
      if (p.t !== 'text') { out.push(p); continue; }
      for (const w of p.v.split(/(\s+)/)) {
        if (!w) continue;
        const e = this.find(platform, room, w);
        if (e) out.push({ t: 'emote', name: w, site: e.site, url: e.url, ...(e.over ? { over: true } : {}) }); else text(w);
      }
    }
    return out;
  }
}

function add7tv(map, list) {
  for (const e of list || []) {
    const host = e.data?.host?.url;
    if (host) map.set(e.name, { site: '7tv', url: `https:${host}/2x.webp`, over: Boolean((e.flags & 1) || (e.data.flags & 256)), by: e.data.owner?.display_name });
  }
}
function addBttv(map, list) {
  for (const e of Array.isArray(list) ? list : []) map.set(e.code, { site: 'bttv', url: `https://cdn.betterttv.net/emote/${e.id}/2x`, by: e.user?.displayName });
}
function addFfz(map, data, only) {
  for (const [id, set] of Object.entries(data?.sets || {})) {
    if (only && !only.includes(Number(id))) continue;
    for (const e of set.emoticons || []) {
      const u = e.urls?.['2'] || e.urls?.['1'];
      if (u) map.set(e.name, { site: 'ffz', url: u.startsWith('//') ? `https:${u}` : u, by: e.owner?.display_name });
    }
  }
}
