import { TwitchConnector } from './connectors/twitch.js';
import { KickConnector } from './connectors/kick.js';
import { YouTubeConnector } from './connectors/youtube.js';
import { TikTokConnector } from './connectors/tiktok.js';

const TYPES = { twitch: TwitchConnector, kick: KickConnector, youtube: YouTubeConnector, tiktok: TikTokConnector };

// Keeps exactly one connection per channel, however many splits show it.
export class Hub {
  constructor(ctx, send) {
    this.ctx = ctx;
    this.send = send;
    this.live = new Map();
    this.queue = [];
  }

  setSources(list) {
    const want = new Map(list.map((s) => [`${s.platform}:${s.channel}`, s]));
    for (const [key, c] of this.live) if (!want.has(key)) { c.stop(); this.live.delete(key); }
    for (const [key, s] of want) {
      const Type = TYPES[s.platform];
      if (this.live.has(key) || !Type) continue;
      const c = new Type(s.platform, s.channel, this.ctx, (type, data) => this.push(type, data));
      this.live.set(key, c);
      c.start();
    }
  }

  // Groups updates so a fast chat does not flood the window.
  push(type, data) {
    this.queue.push({ type, data });
    this.timer ??= setTimeout(() => { this.timer = null; this.send(this.queue.splice(0)); }, 60);
  }

  statuses() { return [...this.live.values()].map((c) => c.last).filter(Boolean); }
  get(key) { return this.live.get(key); }
  reconnect(key) { this.live.get(key)?.reconnectNow(); }
  refreshBadges() { for (const c of this.live.values()) if (c.platform === 'twitch') this.ctx.badges.loadTwitch(c.meta.roomId); }
  pins() { return [...this.live.values()].filter((c) => c.pin).map((c) => ({ key: c.key, platform: c.platform, channel: c.channel, pin: c.pin })); }
  reconnectPlatform(p) { for (const c of this.live.values()) if (c.platform === p) c.reconnectNow(); }
  stop() { for (const c of this.live.values()) c.stop(); this.live.clear(); clearTimeout(this.timer); }
}
