// 7TV, BetterTTV and FrankerFaceZ emotes for Twitch and Kick.
export class Emotes {
  constructor(fetch) {
    this.fetch = fetch;
    this.global = new Map();   // Twitch and Kick
    this.twitchGlobal = new Map(); // BTTV + FFZ, Twitch only
    this.rooms = new Map();
    this.loading = new Map();
  }

  async json(url) {
    try { const r = await this.fetch(url); return r.ok ? await r.json() : null; } catch { return null; }
  }

  once(key, fn) {
    if (!this.loading.has(key)) this.loading.set(key, fn().catch(() => {}));
    return this.loading.get(key);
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
      const map = new Map();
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
      const map = new Map();
      this.rooms.set(`kick:${id}`, map);
      add7tv(map, (await this.json(`https://7tv.io/v3/users/kick/${id}`))?.emote_set?.emotes);
    });
  }

  find(platform, room, word) {
    return this.rooms.get(`${platform}:${room}`)?.get(word) || this.global.get(word)
      || (platform === 'twitch' ? this.twitchGlobal.get(word) : undefined);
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
        if (e) out.push({ t: 'emote', name: w, ...e }); else text(w);
      }
    }
    return out;
  }
}

function add7tv(map, list) {
  for (const e of list || []) {
    const host = e.data?.host?.url;
    if (host) map.set(e.name, { url: `https:${host}/2x.webp`, over: Boolean((e.flags & 1) || (e.data.flags & 256)) });
  }
}
function addBttv(map, list) {
  for (const e of list || []) map.set(e.code, { url: `https://cdn.betterttv.net/emote/${e.id}/2x` });
}
function addFfz(map, data, only) {
  for (const [id, set] of Object.entries(data?.sets || {})) {
    if (only && !only.includes(Number(id))) continue;
    for (const e of set.emoticons || []) {
      const u = e.urls?.['2'] || e.urls?.['1'];
      if (u) map.set(e.name, { url: u.startsWith('//') ? `https:${u}` : u });
    }
  }
}
