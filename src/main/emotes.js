// 7TV, BetterTTV and FrankerFaceZ emotes for Twitch and Kick.
export class Emotes {
  // off(e, everywhere): is this emote switched off in Settings?
  constructor(fetch, off = () => false) {
    this.fetch = fetch;
    this.off = off;
    this.global = new Map();   // Twitch and Kick
    this.twitchGlobal = new Map(); // BTTV + FFZ, Twitch only
    this.rooms = new Map();
    this.loading = new Map();
    this.at = new Map(); // room -> when its list was asked for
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
      this.at.set(`twitch:${id}`, Date.now());
      const map = new Map();
      const done = this.swap(`twitch:${id}`, map);
      const [stv, bttv, ffz] = await Promise.all([
        this.json(`https://7tv.io/v3/users/twitch/${id}`),
        this.json(`https://api.betterttv.net/3/cached/users/twitch/${id}`),
        this.json(`https://api.frankerfacez.com/v1/room/id/${id}`),
      ]);
      addFfz(map, ffz);
      addBttv(map, [...(bttv?.channelEmotes || []), ...(bttv?.sharedEmotes || [])]);
      add7tv(map, stv?.emote_set?.emotes);
      done();
    });
  }

  loadKick(id) {
    this.loadGlobals();
    return this.once(`kick:${id}`, async () => {
      this.at.set(`kick:${id}`, Date.now());
      const map = new Map();
      const done = this.swap(`kick:${id}`, map);
      add7tv(map, (await this.json(`https://7tv.io/v3/users/kick/${id}`))?.emote_set?.emotes);
      done();
    });
  }

  find(platform, room, word) {
    // One that is switched off makes room for the next with the same name.
    const on = (map, all) => { const e = map?.get(word); return e && !this.off(e, all) ? { ...e, all } : null; };
    return on(this.rooms.get(`${platform}:${room}`), false) || on(this.global, true) || (platform === 'twitch' ? on(this.twitchGlobal, true) : null);
  }

  // Puts a freshly loaded list in place at once. If a site did not answer, what
  // was there before stays.
  swap(key, map) {
    const before = this.fails;
    return () => this.rooms.set(key, this.fails > before ? new Map([...(this.rooms.get(key) || []), ...map]) : map);
  }
  // Asks again, for emotes that were just added.
  reload(platform, id) {
    this.loading.delete(`${platform}:${id}`);
    return platform === 'twitch' ? this.loadTwitch(id) : this.loadKick(id);
  }

  // The same, but only if the list is older than two minutes.
  fresh(platform, id) {
    if (Date.now() - (this.at.get(`${platform}:${id}`) ?? Date.now()) > 120_000) return this.reload(platform, id);
    return platform === 'twitch' ? this.loadTwitch(id) : this.loadKick(id);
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
        const items = [...(map || [])].filter(([, e]) => e.site === site && !this.off(e, !title)).map(([n, e]) => ({ n, u: e.url }));
        if (items.length) out.push({ site, tab: title ? 'channel' : 'global', title: title || `${{ '7tv': '7TV', bttv: 'BetterTTV', ffz: 'FrankerFaceZ' }[site]} global`, items });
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
    return [...new Set(maps.flatMap((m, i) => (m ? [...m].filter(([, e]) => !this.off(e, i > 0)).map(([n]) => n) : [])))];
  }

  apply(platform, room, parts) {
    const out = [];
    const text = (v) => { const p = out.at(-1); if (p?.t === 'text') p.v += v; else out.push({ t: 'text', v }); };
    for (const p of parts) {
      if (p.t !== 'text') { out.push(p); continue; }
      for (const w of p.v.split(/(\s+)/)) {
        if (!w) continue;
        const e = this.find(platform, room, w);
        if (e) out.push({ t: 'emote', name: w, site: e.site, url: e.url, ...(e.over ? { over: true } : {}), ...(e.all ? { all: true } : {}), ...(e.unlisted ? { unlisted: true } : {}) }); else text(w);
      }
    }
    return out;
  }
}

function add7tv(map, list) {
  for (const e of list || []) {
    const host = e.data?.host?.url;
    if (host) map.set(e.name, { site: '7tv', url: `https:${host}/2x.webp`, over: Boolean((e.flags & 1) || (e.data.flags & 256)), by: e.data.owner?.display_name, ...(e.data.listed === false ? { unlisted: true } : {}) });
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
