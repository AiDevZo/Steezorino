import { TwitchConnector } from './connectors/twitch.js';
import { KickConnector } from './connectors/kick.js';
import { YouTubeConnector } from './connectors/youtube.js';
import { TikTokConnector } from './connectors/tiktok.js';

const TYPES = { twitch: TwitchConnector, kick: KickConnector, youtube: YouTubeConnector, tiktok: TikTokConnector };

const RECENT = 1200; // updates a reopened window or dock is given
const FLUSH = 50;
const BURST = 1500; // most messages passed on at once; more could never be read

// Keeps exactly one connection per channel, however many splits show it.
export class Hub {
  constructor(ctx, send) {
    this.ctx = ctx;
    this.send = send;
    this.live = new Map();
    this.queue = [];
    this.recent = [];
    this.sentAt = 0;
  }

  setSources(list) {
    const want = new Map(list.map((s) => [`${s.platform}:${s.channel}`, s]));
    for (const [key, c] of this.live) if (!want.has(key)) { c.stop(); this.live.delete(key); this.recent = this.recent.filter((x) => x.data.key !== key); }
    for (const [key, s] of want) {
      const Type = TYPES[s.platform];
      if (this.live.has(key) || !Type) continue;
      const c = new Type(s.platform, s.channel, this.ctx, (type, data) => this.push(type, data));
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
    for (const x of batch) if (x.type === 'message' || x.type === 'remove') this.recent.push(x);
    if (this.recent.length > RECENT * 1.5) this.recent = this.recent.slice(-RECENT);
    this.send(batch);
  }

  // What a window or dock that opens late needs to catch up.
  replay() {
    return [...this.recent.map((x) => (x.type === 'message' ? { type: 'message', data: { ...x.data, replay: true } } : x)),
      ...this.pins().map((data) => ({ type: 'pin', data })),
      ...[...this.live.values()].filter((c) => c.room).map((c) => ({ type: 'room', data: { key: c.key, modes: c.room } }))];
  }

  statuses() { return [...this.live.values()].map((c) => c.last).filter(Boolean); }
  get(key) { return this.live.get(key); }
  // A chat's latest messages that are still up, oldest first.
  messages(key) {
    let list = [];
    for (const { type, data: d } of this.recent) {
      if (d.key !== key) continue;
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
