// Twitch's standard badge pictures, usable before anyone signs in.
const STANDARD = {
  broadcaster: '5527c58c-fb7d-422d-b71b-f309dcb85cc1', moderator: '3267646d-33f0-4b17-b3df-f923a41db1d0',
  vip: 'b817aba4-fad8-49e2-b88a-7cc744dfa6ec', partner: 'd12a2e27-16f6-41d0-ab77-b780518f00a3',
  subscriber: '5d9f2208-5dd8-11e7-8513-2ff4adfae661', founder: '5d9f2208-5dd8-11e7-8513-2ff4adfae661',
};
const TITLE = { broadcaster: 'Streamer', moderator: 'Moderator', lead_moderator: 'Lead moderator', vip: 'VIP', partner: 'Verified', subscriber: 'Subscriber', founder: 'Founder', staff: 'Twitch staff', 'bot-badge': 'Chat bot' };
const TYPE = { broadcaster: 'host', moderator: 'mod', lead_moderator: 'mod', vip: 'vip', partner: 'verified', subscriber: 'sub', founder: 'founder', staff: 'staff', 'bot-badge': 'bot' };

// Channel badges and every other Twitch badge need a signed-in account.
export class Badges {
  constructor({ accounts, endpoints }) { this.accounts = accounts; this.ep = endpoints; this.sets = new Map(); this.busy = new Set(); }

  loadTwitch(roomId) {
    if (!roomId || !this.accounts.summary().twitch.name) return;
    return Promise.all([this.load('all', 'chat/badges/global'), this.load(String(roomId), `chat/badges?broadcaster_id=${roomId}`)]);
  }

  async load(id, path) {
    if (this.sets.has(id) || this.busy.has(id)) return;
    this.busy.add(id);
    try {
      const r = await this.accounts.authed('twitch', `${this.ep.twitchApi}/helix/${path}`, null, 'GET');
      if (r.ok) this.sets.set(id, new Map((r.body.data || []).flatMap((s) => s.versions.map((v) => [`${s.set_id}/${v.id}`, { url: v.image_url_2x, title: v.title }]))));
    } catch {}
    this.busy.delete(id);
  }

  twitch(tag, roomId) {
    return (tag || '').split(',').filter(Boolean).map((key) => {
      const set = key.split('/')[0];
      const real = this.sets.get(String(roomId))?.get(key) || this.sets.get('all')?.get(key);
      const type = TYPE[set];
      if (real) return { type, ...real };
      if (!type) return null;
      return { type, title: TITLE[set], url: STANDARD[set] ? `https://static-cdn.jtvnw.net/badges/v1/${STANDARD[set]}/2` : undefined };
    }).filter(Boolean);
  }
}

const KICK = {
  broadcaster: ['host', 'Streamer'], moderator: ['mod', 'Moderator'], vip: ['vip', 'VIP'], og: ['og', 'OG'], founder: ['founder', 'Founder'],
  subscriber: ['sub', 'Subscriber'], sub_gifter: ['gifter', 'Sub gifter'], verified: ['verified', 'Verified'], staff: ['staff', 'Kick staff'], bot: ['bot', 'Bot'],
};
// Kick sends pictures for its newer badges and for channel sub badges. The
// rest have no picture address, so the window draws its own icon for them.
export function kickBadges(identity, subBadges = []) {
  const old = (identity?.badges || []).map((b) => {
    const [type, title] = KICK[b.type] || ['other', b.text || b.type];
    const sub = b.type === 'subscriber' ? subBadges.filter((x) => x.months <= (b.count || 1)).sort((x, y) => y.months - x.months)[0] : null;
    const count = b.count ? (b.type === 'subscriber' ? `, ${b.count} month${b.count === 1 ? '' : 's'}` : `, ${b.count}`) : '';
    return { type, title: title + count, url: sub?.url };
  });
  const fresh = (identity?.badges_v2 || []).filter((b) => b.selected !== false && /^https:/.test(b.image_url || ''))
    .sort((a, b) => (b.sort_order || 0) - (a.sort_order || 0))
    .map((b) => ({ type: 'other', title: b.metadata?.level ? `Level ${b.metadata.level}` : b.name, url: b.image_url }));
  return [...old, ...fresh];
}
