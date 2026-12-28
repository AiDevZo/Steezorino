import { TwitchConnector } from './connectors/twitch.js';
import { KickConnector } from './connectors/kick.js';
import { YouTubeConnector } from './connectors/youtube.js';
import { TikTokConnector } from './connectors/tiktok.js';
import { pacer } from './connectors/base.js';

const TYPES = { twitch: TwitchConnector, kick: KickConnector, youtube: YouTubeConnector, tiktok: TikTokConnector };

const RECENT = 1200; // updates a reopened window or dock is given, over all chats
const SHARE = 150; // each chat keeps at least this many of its own
const FLUSH = 50;
const BURST = 1500; // most messages passed on at once; more could never be read

// Keeps exactly one connection per channel, however many splits show it.
export class Hub {
  constructor(ctx, send) {
    // Twitch lets 20 chats be joined in 10 seconds. Kick has no stated limit.
    this.ctx = { ...ctx, pace: ctx.pace || pacer({ twitch: [18, 10_500], kick: [18, 5000] }) };
    this.send = send;
    this.live = new Map();
    this.born = Date.now();
    this.queue = [];
    this.recent = new Map(); // chat key -> its latest updates, so a busy chat cannot push out a quiet one
    this.count = 0;
    this.sentAt = 0;
    this.shown = null; // the chats that windows show; others are only kept ready
  }

  setSources(list) {
    if (list.length) this.began ??= Date.now();
    const want = new Map(list.map((s) => [`${s.platform}:${s.channel}`, s]));
    for (const [key, c] of this.live) if (!want.has(key)) { c.stop(); this.live.delete(key); this.recent.delete(key); }
    for (const [key, s] of want) {
      const Type = TYPES[s.platform];
      if (this.live.has(key) || !Type) continue;
      const c = new Type(s.platform, s.channel, this.ctx, (type, data) => this.push(type, data));
      // Chats that open with the app may start empty. One opened later shows what was said.
      c.opened = Date.now() - this.began < 10_000 ? this.born : 0;
      this.live.set(key, c);
      c.start();
    }
  }

  // In a quiet chat a message goes out at once. In a fast one, updates are
  // grouped so they do not flood the window.
  push(type, data) {
    this.queue.push({ type, data });
    this.timer ??= setTimeout(() => this.flush(), Math.max(0, this.sentAt + FLUSH - Date.now()));
  }

  flush() {
    this.timer = null;
    this.sentAt = Date.now();
    let batch = this.queue;
    this.queue = [];
    let extra = batch.length - BURST;
    if (extra > 0) batch = batch.filter((x) => x.type !== 'message' || extra-- <= 0);
    const most = Math.max(SHARE, Math.ceil(RECENT / (this.live.size || 1)));
    for (const x of batch) {
      if (x.type !== 'message' && x.type !== 'remove') continue;
      const { key } = x.data;
      if (!this.live.has(key)) continue;
      let list = this.recent.get(key);
      if (!list) this.recent.set(key, list = []);
      list.push({ ...x, n: this.count++ });
      if (list.length > most * 1.5) list.splice(0, list.length - most);
    }
    if (batch.length) this.send(batch);
  }

  // What a window or dock that opens late needs to catch up.
  // keys: only these chats. room: about how many updates there is room for.
  replay({ keys, room = Infinity } = {}) {
    const mine = (key) => !keys || keys.has(key);
    const lists = [...this.recent].filter(([key]) => mine(key)).map(([, list]) => list);
    const each = Math.max(10, Math.floor(room / (lists.length || 1)));
    const all = lists.flatMap((list) => (list.length > each ? list.slice(-each) : list)).sort((a, b) => a.n - b.n);
    return [...all.map(({ type, data }) => ({ type, data: type === 'message' ? { ...data, replay: true } : data })),
      ...this.pins().filter((p) => mine(p.key)).map((data) => ({ type: 'pin', data })),
      ...[...this.live.values()].filter((c) => c.room && mine(c.key)).map((c) => ({ type: 'room', data: { key: c.key, modes: c.room } })),
      ...[...this.recent.keys()].filter(mine).map((key) => ({ type: 'sorted', data: { key } }))]; // older ones may have come last
  }

  // Which chats windows show from now on. Those left are closed there. One that was
  // kept ready is given with what it has, so it is there at once.
  show(keys) {
    const was = this.shown || new Set();
    clearTimeout(this.timer);
    this.flush();
    this.shown = keys;
    const gone = [...was].filter((k) => !keys.has(k));
    const back = new Set([...keys].filter((k) => !was.has(k) && this.live.has(k)));
    const out = gone.map((key) => ({ type: 'closed', data: { key } }));
    if (back.size) out.push(...[...back].map((k) => this.live.get(k).last).filter(Boolean).map((data) => ({ type: 'status', data })), ...this.replay({ keys: back, room: 400 * back.size }));
    return out;
  }

  statuses() { return [...this.live.values()].map((c) => c.last).filter(Boolean); }
  get(key) { return this.live.get(key); }
  // A chat's latest messages that are still up, oldest first.
  messages(key) {
    let list = [];
    for (const { type, data: d } of this.recent.get(key) || []) {
      if (type === 'message') list.push(d);
      else list = list.filter((m) => (d.id ? m.id !== d.id : d.userId ? m.user?.id !== d.userId : false));
    }
    return list;
  }
  reconnect(key) { this.live.get(key)?.reconnectNow(); }
  refreshBadges() { for (const c of this.live.values()) if (c.platform === 'twitch') this.ctx.badges.loadTwitch(c.meta.roomId); }
  pins() { return [...this.live.values()].filter((c) => c.pin).map((c) => ({ key: c.key, platform: c.platform, channel: c.channel, pin: c.pin })); }
  reconnectPlatform(p) { for (const c of this.live.values()) if (c.platform === p) c.reconnectNow(); }
  reconnectAll() { for (const c of this.live.values()) c.reconnectNow(); }
  // Back online: skip what is left of a wait. TikTok limits attempts, so it keeps its own pace.
  wake() { for (const c of this.live.values()) if (c.platform !== 'tiktok' && c.last?.state === 'retrying') c.reconnectNow(); }
  stop() { for (const c of this.live.values()) c.stop(); this.live.clear(); clearTimeout(this.timer); }
}
