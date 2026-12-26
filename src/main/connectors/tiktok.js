import { Connector } from './base.js';

const OFFLINE_MS = 3 * 60_000;

// TikTok has no public chat feed. This uses the tiktok-live-connector library,
// which relies on Euler Stream's free signing service to open the connection.
export class TikTokConnector extends Connector {
  async connect(me) {
    this.status('connecting');
    const lib = await this.ctx.tiktok();
    if (this.old(me)) return;
    const key = this.ctx.eulerKey();
    const conn = new lib.TikTokLiveConnection(this.channel, { ...(key ? { apiKey: key } : {}), processInitialData: true, enableExtendedGiftInfo: false });
    this.conn = conn;
    const mine = (fn) => (d) => { if (this.conn === conn && !this.stopped) try { fn(d); } catch (e) { console.error('Skipped a TikTok message:', e.message); } };

    conn.on('chat', mine((d) => this.message({
      id: id(d), ts: when(d), user: user(d.user), parts: tiktokParts(d.comment ?? d.content ?? '', d.emotes),
    })));
    conn.on('gift', mine((d) => {
      const g = d.giftDetails || d.gift || {};
      // Streak gifts fire repeatedly; only report the final count.
      if ((g.giftType ?? g.type) === 1 && !d.repeatEnd) return;
      const n = d.repeatCount || 1;
      const u = user(d.user);
      const coins = (g.diamondCount || 0) * n;
      this.event(d, 'gift', u, `${u.name} sent ${n > 1 ? `${n}× ` : ''}${g.giftName || g.name || 'a gift'}`, coins ? `${coins} coins` : null);
    }));
    conn.on('follow', mine((d) => { const u = user(d.user); this.event(d, 'follow', u, `${u.name} followed`); }));
    conn.on('share', mine((d) => { const u = user(d.user); this.event(d, 'follow', u, `${u.name} shared the LIVE`); }));
    conn.on('superFan', mine((d) => { const u = user(d.user); this.event(d, 'sub', u, `${u.name} is a Super Fan`); }));
    conn.on('streamEnd', mine(() => this.offline('The LIVE ended. Checking every 3 minutes.', OFFLINE_MS)));
    conn.on('disconnected', mine(() => { if (this.ready) this.retry('Lost the connection to TikTok', 15_000); }));
    conn.on('error', () => {}); // reported through connect() or 'disconnected'

    try {
      await conn.connect();
      if (this.conn !== conn || this.stopped) { conn.disconnect?.()?.catch?.(() => {}); return; }
      this.ready = true;
      this.connected();
    } catch (err) {
      if (this.conn === conn && !this.stopped) this.explain(err);
    }
  }

  explain(err) {
    const name = `${err?.constructor?.name} ${err?.name}`;
    const msg = String(err?.message || err);
    if (/UserOffline/.test(name) || /isn'?t online|not (currently )?live|offline/i.test(msg)) {
      return this.offline('Not live right now. Checking every 3 minutes.', OFFLINE_MS);
    }
    if (/RateLimit/.test(name) || /rate.?limit|too many/i.test(msg)) {
      const wait = Math.min(Math.max(toMs(err.retryAfter), 5 * 60_000), 60 * 60_000);
      return this.retry('The free TikTok connection limit was reached. A free Euler Stream key in Settings raises it', wait);
    }
    // Failed attempts also count toward the free limit, so go slowly.
    this.retry(`TikTok would not connect (${msg.split('\n')[0].slice(0, 120)})`, Math.min(30_000 * 2 ** this.attempt++, 10 * 60_000));
  }

  cleanup() {
    const c = this.conn;
    this.conn = null;
    this.ready = false;
    try { c?.disconnect?.()?.catch?.(() => {}); } catch {}
  }

  event(d, eventType, u, eventText, amount = null) {
    this.message({ id: id(d), ts: when(d), kind: 'event', eventType, eventText, amount, user: u, parts: [] });
  }
}

const toMs = (v) => { const n = Number(v) || 0; return n > 100_000 ? n : n * 1000; };
const meta = (d) => d.event || d.common || {};
const id = (d) => `tt-${meta(d).msgId || d.msgId || crypto.randomUUID()}`;
const when = (d) => {
  const n = Number(meta(d).createTime || 0);
  return !n ? Date.now() : n < 1e11 ? n * 1000 : n;
};
function user(u) {
  const roles = [];
  const text = JSON.stringify(u?.badges || []);
  if (/moderator/i.test(text)) roles.push('mod');
  if (/subscriber/i.test(text)) roles.push('sub');
  return { id: String(u?.userId || ''), name: u?.nickname || u?.uniqueId || 'TikTok viewer', login: u?.uniqueId || '', color: null, roles, badges: roles.map((type) => ({ type, title: type === 'mod' ? 'Moderator' : 'Subscriber' })), avatar: u?.profilePicture?.url?.[0] || u?.profilePicture?.urls?.[0] };
}

// Sub emotes are listed beside the text with the position each belongs at.
export function tiktokParts(text, emotes = []) {
  const list = (emotes || []).map((e) => {
    const im = (e.emote || e).image || {};
    return { at: e.placeInComment ?? 0, url: im.imageUrl || im.url?.[0] || im.urlList?.[0] || im.mUrls?.[0] };
  }).filter((e) => e.url).sort((a, b) => a.at - b.at);
  const parts = [];
  let pos = 0;
  for (const e of list) {
    if (e.at > pos) { parts.push({ t: 'text', v: text.slice(pos, e.at) }); pos = e.at; }
    parts.push({ t: 'emote', name: 'sticker', url: e.url });
  }
  if (pos < text.length) parts.push({ t: 'text', v: text.slice(pos) });
  return parts;
}
