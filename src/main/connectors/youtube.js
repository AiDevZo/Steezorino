import { Connector, RetryError } from './base.js';

const OFFLINE_MS = 60_000;

// Reads the same live chat feed that YouTube's own pop-out chat uses. No API key.
export class YouTubeConnector extends Connector {
  async connect() {
    this.status('connecting');
    const run = (this.run_ = {});
    const videoId = await this.findVideo();
    if (this.stale(run)) return;
    if (!videoId) return this.offline('Not live right now. Checking every minute.', OFFLINE_MS);

    const page = await this.get(`/live_chat?is_popout=1&v=${videoId}`);
    if (this.stale(run)) return;
    const data = extractJson(page, 'ytInitialData');
    const chat = data?.contents?.liveChatRenderer;
    if (!chat) return this.offline('This stream has no live chat, or it has ended. Checking every minute.', OFFLINE_MS);
    this.meta = { videoId };
    // The second menu entry is every message; the first is YouTube's filtered "Top chat".
    const views = chat.header?.liveChatHeaderRenderer?.viewSelector?.sortFilterSubMenuRenderer?.subMenuItems;
    let next = views?.[1]?.continuation?.reloadContinuationData?.continuation || nextOf(chat)?.token;
    const version = /"INNERTUBE_CLIENT_VERSION":"([^"]+)"/.exec(page)?.[1] || '2.20261201.00.00';
    const apiKey = /"INNERTUBE_API_KEY":"([^"]+)"/.exec(page)?.[1];
    if (!next) throw new Error('Could not open the YouTube chat');

    this.seen = this.seen || new Set();
    let first = true;
    let fails = 0;
    while (next && !this.stale(run)) {
      let live;
      try {
        const res = await this.ctx.fetch(
          `${this.ctx.endpoints.youtube}/youtubei/v1/live_chat/get_live_chat?prettyPrint=false${apiKey ? `&key=${apiKey}` : ''}`,
          { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion: version, hl: 'en', gl: 'US' } }, continuation: next }) });
        if (!res.ok) throw new Error(`YouTube answered with error ${res.status}`);
        live = (await res.json())?.continuationContents?.liveChatContinuation;
        fails = 0;
      } catch (err) {
        if (this.stale(run)) return;
        if (++fails >= 4) throw err;
        await this.sleep(2000 * fails);
        continue;
      }
      if (this.stale(run)) return;
      if (!live) return this.offline('The stream ended. Checking every minute.', OFFLINE_MS);
      if (first) this.connected();
      for (const a of live.actions || []) try { this.action(a, first); } catch (e) { console.error('Skipped a YouTube message:', e.message); }
      const busy = live.actions?.length > 0;
      first = false;
      const n = nextOf(live);
      next = n?.token;
      // YouTube suggests up to 10 seconds because its own page is also told when
      // to look. Without that, waiting so long would leave chat behind.
      await this.sleep(Math.min(Math.max(n?.wait || 3000, 1000), busy ? 2000 : 4000));
    }
    if (!this.stale(run)) this.offline('The stream ended. Checking every minute.', OFFLINE_MS);
  }

  stale(run) { return this.stopped || this.run_ !== run; }
  cleanup() { this.run_ = null; }
  sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

  async get(path) {
    const res = await this.ctx.fetch(this.ctx.endpoints.youtube + path, { headers: { 'accept-language': 'en-US,en;q=0.9' } });
    if (res.status === 404) throw new RetryError(`YouTube has no channel called "${this.channel}"`, 5 * 60_000);
    if (!res.ok) throw new Error(`YouTube answered with error ${res.status}`);
    return res.text();
  }

  async findVideo() {
    const c = this.channel;
    if (c.startsWith('video:')) return c.slice(6);
    const html = await this.get(/^UC[\w-]{22}$/.test(c) ? `/channel/${c}/live` : `/@${encodeURIComponent(c)}/live`);
    return /<link rel="canonical" href="https:\/\/www\.youtube\.com\/watch\?v=([\w-]{11})"/.exec(html)?.[1] || null;
  }

  action(a, history) {
    const del = a.markChatItemAsDeletedAction || a.removeChatItemAction;
    if (del) return this.remove({ id: `yt-${del.targetItemId}` });
    const by = a.markChatItemsByAuthorAsDeletedAction || a.removeChatItemByAuthorAction;
    if (by) return this.remove({ userId: by.externalChannelId });
    const item = a.addChatItemAction?.item;
    if (!item) return;
    const type = Object.keys(item)[0];
    let r = item[type];
    if (!r?.id || this.seen.has(r.id)) return;
    this.seen.add(r.id);
    if (this.seen.size > 4000) this.seen = new Set([...this.seen].slice(-2000));

    const base = {
      id: `yt-${r.id}`, history,
      ts: Math.floor(Number(r.timestampUsec) / 1000) || Date.now(),
      user: ytUser(r), parts: ytParts(r.message),
    };
    switch (type) {
      case 'liveChatTextMessageRenderer': return this.message(base);
      case 'liveChatPaidMessageRenderer':
        return this.message({ ...base, kind: 'event', eventType: 'gift', eventText: `${base.user.name} sent a Super Chat`, amount: ytText(r.purchaseAmountText) });
      case 'liveChatPaidStickerRenderer':
        return this.message({ ...base, kind: 'event', eventType: 'gift', eventText: `${base.user.name} sent a Super Sticker`, amount: ytText(r.purchaseAmountText) });
      case 'liveChatMembershipItemRenderer':
        return this.message({ ...base, kind: 'event', eventType: 'sub', eventText: `${base.user.name}: ${ytText(r.headerPrimaryText) || ytText(r.headerSubtext) || 'New member'}` });
      case 'liveChatSponsorshipsGiftPurchaseAnnouncementRenderer': {
        const h = r.header?.liveChatSponsorshipsHeaderRenderer || {};
        const user = { ...ytUser({ ...h, authorExternalChannelId: r.authorExternalChannelId }) };
        return this.message({ ...base, user, kind: 'event', eventType: 'sub', eventText: `${user.name}: ${ytText(h.primaryText)}` });
      }
    }
  }
}

function nextOf(chat) {
  const c = Object.values(chat.continuations?.[0] || {})[0];
  return c?.continuation ? { token: c.continuation, wait: c.timeoutMs } : null;
}

function ytUser(r) {
  const roles = [];
  const badges = [];
  for (const b of r.authorBadges || []) {
    const x = b.liveChatAuthorBadgeRenderer || {};
    const kind = x.icon?.iconType;
    const title = x.tooltip;
    if (kind === 'OWNER') badges.push({ type: 'host', title: title || 'Streamer' });
    else if (kind === 'MODERATOR') badges.push({ type: 'mod', title: title || 'Moderator' });
    else if (kind === 'VERIFIED') badges.push({ type: 'verified', title: title || 'Verified' });
    else if (x.customThumbnail) badges.push({ type: 'sub', title: title || 'Member', url: x.customThumbnail.thumbnails?.at(-1)?.url });
    if (kind === 'OWNER') roles.push('host');
    else if (kind === 'MODERATOR') roles.push('mod');
    else if (kind === 'VERIFIED') roles.push('verified');
    else if (x.customThumbnail) roles.push('sub');
  }
  const name = (ytText(r.authorName) || 'YouTube viewer').replace(/^@/, '');
  return { id: r.authorExternalChannelId, name, login: name, color: null, roles, badges, avatar: r.authorPhoto?.thumbnails?.at(-1)?.url };
}

const ytText = (o) => o?.simpleText ?? (o?.runs || []).map((x) => x.text ?? '').join('');

export function ytParts(o) {
  if (o?.simpleText) return [{ t: 'text', v: o.simpleText }];
  return (o?.runs || []).map((run) => {
    if (!run.emoji) return { t: 'text', v: run.text ?? '' };
    if (!run.emoji.isCustomEmoji) return { t: 'text', v: run.emoji.emojiId };
    const pics = run.emoji.image?.thumbnails || [];
    return { t: 'emote', name: run.emoji.shortcuts?.[0] || 'emoji', url: pics.at(-1)?.url };
  });
}

// Pulls a JSON object out of a page's script by matching braces, so text that
// happens to contain "};" cannot cut it short.
export function extractJson(html, name) {
  const at = html.search(new RegExp(`${name}"?\\]?\\s*=\\s*\\{`));
  if (at < 0) return null;
  const start = html.indexOf('{', at);
  let depth = 0, str = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (str) { if (c === '\\') i++; else if (c === '"') str = false; continue; }
    if (c === '"') str = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) {
      try { return JSON.parse(html.slice(start, i + 1)); } catch { return null; }
    }
  }
  return null;
}
