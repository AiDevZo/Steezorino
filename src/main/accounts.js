import http from 'node:http';
import crypto from 'node:crypto';
import { COMMAND_SCOPES } from './commands.js';

const KICK_PORT = 37145;
export const KICK_REDIRECT = `http://localhost:${KICK_PORT}/callback`;
const TWITCH_SCOPES = ['user:write:chat moderator:manage:banned_users moderator:manage:chat_messages user:read:emotes', ...COMMAND_SCOPES].join(' ');
const KICK_SCOPES = 'user:read chat:write moderation:ban moderation:chat_message:manage';

// Sign-in and sending for Twitch and Kick. Tokens stay on this computer,
// encrypted by Windows, and are only ever sent to Twitch and Kick.
export class Accounts {
  constructor({ fetch, secrets, endpoints, openUrl, onChange }) {
    Object.assign(this, { fetch, secrets, ep: endpoints, openUrl, onChange });
    this.userIds = new Map();
  }

  // What the window is allowed to know: names only, never tokens.
  summary() {
    const one = (p) => {
      const a = this.secrets.get(p) || {};
      return { clientId: a.clientId || '', hasSecret: Boolean(a.clientSecret), name: a.token ? a.name : null, userId: a.token ? String(a.userId) : null,
        ...(p === 'twitch' ? { emotes: Boolean(a.token && a.scopes?.includes('user:read:emotes')), commands: Boolean(a.token && COMMAND_SCOPES.every((s) => a.scopes?.includes(s))) } : {}) };
    };
    return { twitch: one('twitch'), kick: one('kick'), kickRedirect: KICK_REDIRECT };
  }

  save(p, patch) { this.secrets.set(p, { ...this.secrets.get(p), ...patch }); this.onChange(); }

  saveApp(p, patch) { this.save(p, patch); }

  logout(p) {
    this.cancel(p);
    this.save(p, { token: null, refresh: null, name: null, userId: null });
  }

  cancel(p) {
    if (p === 'twitch') this.device = null;
    if (p === 'kick') { this.kickServer?.close(); this.kickServer = null; }
  }

  async form(url, fields) {
    const res = await this.fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString(),
    });
    return { ok: res.ok, status: res.status, body: await res.json().catch(() => ({})) };
  }

  // Twitch: shows a short code, the user approves it on twitch.tv.
  async loginTwitch(onCode) {
    const clientId = this.secrets.get('twitch')?.clientId;
    if (!clientId) throw new Error('Finish the one-time setup first.');
    const me = (this.device = {});
    const start = await this.form(`${this.ep.twitchId}/oauth2/device`, { client_id: clientId, scopes: TWITCH_SCOPES });
    if (!start.ok) throw new Error(`Twitch refused the sign-in: ${start.body.message || start.status}`);
    const d = start.body;
    onCode({ code: d.user_code, url: d.verification_uri });
    this.openUrl(d.verification_uri);
    const until = Date.now() + d.expires_in * 1000;
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, (d.interval || 5) * 1000));
      if (this.device !== me) throw new Error('Sign-in cancelled.');
      const t = await this.form(`${this.ep.twitchId}/oauth2/token`, {
        client_id: clientId, scopes: TWITCH_SCOPES, device_code: d.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      });
      if (t.ok) {
        const v = await (await this.fetch(`${this.ep.twitchId}/oauth2/validate`, { headers: { authorization: `OAuth ${t.body.access_token}` } })).json();
        this.save('twitch', { clientId, token: t.body.access_token, refresh: t.body.refresh_token, name: v.login, userId: v.user_id, scopes: v.scopes });
        return;
      }
      if (!/authorization_pending|slow_down/.test(t.body.message || '')) throw new Error(`Twitch refused the sign-in: ${t.body.message || t.status}`);
    }
    throw new Error('The Twitch code expired. Start again to get a new one.');
  }

  // Kick: opens kick.com and waits for it to hand the answer back locally.
  async loginKick() {
    const { clientId, clientSecret } = this.secrets.get('kick') || {};
    if (!clientId || !clientSecret) throw new Error('Finish the one-time setup first.');
    this.cancel('kick');
    const verifier = crypto.randomBytes(48).toString('base64url');
    const state = crypto.randomBytes(16).toString('hex');
    const code = await new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        let u;
        try { u = new URL(req.url, KICK_REDIRECT); } catch { res.writeHead(400).end(); return; }
        if (u.pathname !== '/callback') { res.writeHead(404).end(); return; }
        const good = u.searchParams.get('state') === state && u.searchParams.get('code');
        res.writeHead(good ? 200 : 400, { 'content-type': 'text/html; charset=utf-8', connection: 'close' });
        res.end(`<title>Steezorino</title><body style="font:18px system-ui;background:#141416;color:#eee;padding:60px">${good ? 'Signed in. You can close this tab and go back to Steezorino.' : 'Kick did not finish the sign-in. Go back to Steezorino and try again.'}`);
        if (u.searchParams.get('state') !== state) return; // not our request
        good ? resolve(good) : reject(new Error('Kick did not approve the sign-in.'));
        server.close();
      });
      this.kickServer = server;
      const timer = setTimeout(() => { server.close(); reject(new Error('Kick sign-in timed out. Try again.')); }, 5 * 60_000);
      server.on('close', () => { clearTimeout(timer); reject(new Error('Sign-in cancelled.')); });
      server.on('error', (e) => reject(new Error(e.code === 'EADDRINUSE' ? `Port ${KICK_PORT} is in use by another program.` : e.message)));
      server.listen(KICK_PORT, '127.0.0.1', () => {
        const q = new URLSearchParams({
          response_type: 'code', client_id: clientId, redirect_uri: KICK_REDIRECT, scope: KICK_SCOPES, state,
          code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
        });
        this.openUrl(`${this.ep.kickId}/oauth/authorize?${q}`);
      });
    });
    const t = await this.form(`${this.ep.kickId}/oauth/token`, {
      grant_type: 'authorization_code', client_id: clientId, client_secret: clientSecret, redirect_uri: KICK_REDIRECT, code_verifier: verifier, code,
    });
    if (!t.ok) throw new Error(`Kick refused the sign-in: ${t.body.error_description || t.body.message || t.body.error || t.status}`);
    const me = await (await this.fetch(`${this.ep.kickApi}/public/v1/users`, { headers: { authorization: `Bearer ${t.body.access_token}` } })).json().catch(() => ({}));
    this.save('kick', {
      clientId, clientSecret, token: t.body.access_token, refresh: t.body.refresh_token,
      name: me.data?.[0]?.name || 'Kick account', userId: me.data?.[0]?.user_id,
    });
  }

  // Refresh tokens work once, so two sends at once must share one refresh.
  refresh(p) {
    this.refreshing ??= {};
    this.refreshing[p] ??= this.doRefresh(p).finally(() => { this.refreshing[p] = null; });
    return this.refreshing[p];
  }

  async doRefresh(p) {
    const a = this.secrets.get(p);
    const url = p === 'twitch' ? `${this.ep.twitchId}/oauth2/token` : `${this.ep.kickId}/oauth/token`;
    const t = await this.form(url, {
      grant_type: 'refresh_token', refresh_token: a.refresh, client_id: a.clientId, ...(a.clientSecret ? { client_secret: a.clientSecret } : {}),
    });
    if (t.ok) return this.save(p, { token: t.body.access_token, refresh: t.body.refresh_token || a.refresh });
    if (t.status >= 500) throw new Error('The sign-in server is down. Try again shortly.');
    this.logout(p);
    throw new Error('Your sign-in expired. Sign in again in Settings.');
  }

  async authed(p, url, body, method = 'POST') {
    const go = () => {
      const a = this.secrets.get(p);
      return this.fetch(url, {
        method, ...(body ? { body: JSON.stringify(body) } : {}),
        headers: { ...(body ? { 'content-type': 'application/json' } : {}), authorization: `Bearer ${a.token}`, ...(p === 'twitch' ? { 'client-id': a.clientId } : {}) },
      });
    };
    let res = await go();
    if (res.status === 401) { await this.refresh(p); res = await go(); }
    return { ok: res.ok, status: res.status, body: await res.json().catch(() => ({})) };
  }

  // The channel's pinned message, if this account may see it.
  async twitchPin(roomId) {
    const a = this.secrets.get('twitch');
    if (!a?.token) return { ok: false };
    try {
      const r = await this.authed('twitch', `${this.ep.twitchApi}/helix/chat/pins?broadcaster_id=${roomId}&moderator_id=${a.userId}`, null, 'GET');
      return { ok: r.ok, status: r.status, pin: r.body.data?.[0] || null };
    } catch { return { ok: false }; }
  }

  // Pins a message, or takes a pin down with minutes === null. No minutes
  // keeps it up until the stream ends. Twitch allows half an hour at most otherwise.
  async twitchSetPin(meta, messageId, minutes) {
    const a = this.secrets.get('twitch');
    if (!a?.token) throw new Error('Sign in first, in Settings.');
    if (!meta?.roomId) throw new Error('Not connected to this channel yet.');
    if (!/^[\w-]{8,64}$/.test(messageId || '')) throw new Error('That message cannot be pinned.');
    if (minutes && !(Number.isInteger(minutes) && minutes >= 1 && minutes <= 30)) throw new Error('Choose how long to pin it.');
    const q = new URLSearchParams({ broadcaster_id: meta.roomId, moderator_id: a.userId, message_id: messageId, ...(minutes ? { duration_seconds: minutes * 60 } : {}) });
    const r = await this.authed('twitch', `${this.ep.twitchApi}/helix/chat/pins?${q}`, null, minutes === null ? 'DELETE' : 'PUT');
    if (r.ok) return;
    if (r.status === 401 || r.status === 403) throw new Error('Not allowed. You need to be a mod here, and the streamer has to let mods pin.');
    if (r.status === 404) throw new Error(minutes === null ? 'That pin is already gone.' : 'That message is gone or too old to pin.');
    if (r.status === 409) throw new Error('That message is already pinned.');
    if (r.status === 429) throw new Error('Twitch says that was too soon. Wait a moment and try again.');
    throw new Error(r.body.message || `error ${r.status}`);
  }

  // action: 'delete' (needs messageId), 'timeout' (needs minutes), 'ban', 'unban'
  async moderate(p, meta, action, { userId, messageId, minutes }) {
    const a = this.secrets.get(p);
    if (!a?.token) throw new Error('Sign in first, in Settings.');
    const channel = p === 'twitch' ? meta?.roomId : meta?.userId;
    if (!channel) throw new Error('Not connected to this channel yet.');
    // Never let a blank value through: on Twitch a delete with no message
    // number clears the whole chat, and a timeout with no length is a ban.
    if (action === 'delete' ? !/^[\w-]{8,64}$/.test(messageId || '') : !/^\d+$/.test(userId || '')) throw new Error('That message cannot be moderated.');
    if (action === 'timeout' && !(Number.isInteger(minutes) && minutes >= 1 && minutes <= 10080)) throw new Error('Choose a timeout length.');
    let r;
    if (p === 'twitch') {
      const q = new URLSearchParams({ broadcaster_id: channel, moderator_id: a.userId });
      const bans = `${this.ep.twitchApi}/helix/moderation/bans`;
      if (action === 'delete') { q.set('message_id', messageId); r = await this.authed(p, `${this.ep.twitchApi}/helix/moderation/chat?${q}`, null, 'DELETE'); }
      else if (action === 'unban') { q.set('user_id', userId); r = await this.authed(p, `${bans}?${q}`, null, 'DELETE'); }
      else r = await this.authed(p, `${bans}?${q}`, { data: { user_id: userId, ...(action === 'timeout' ? { duration: minutes * 60 } : {}) } });
    } else {
      const who = { broadcaster_user_id: Number(channel), user_id: Number(userId) };
      const bans = `${this.ep.kickApi}/public/v1/moderation/bans`;
      if (action === 'delete') r = await this.authed(p, `${this.ep.kickApi}/public/v1/chat/${messageId}`, null, 'DELETE');
      else if (action === 'unban') r = await this.authed(p, bans, who, 'DELETE');
      else r = await this.authed(p, bans, { ...who, ...(action === 'timeout' ? { duration: minutes } : {}) });
    }
    if (r.ok) return;
    if (r.status === 403 || r.status === 401) throw new Error('Not allowed. You need to be a mod in this channel, and mods cannot act on the streamer or other mods.');
    if (r.status === 404 && action === 'delete') throw new Error('That message is already gone or too old to delete.');
    throw new Error(r.body.message || `error ${r.status}`);
  }

  // repeat: Twitch drops the same message sent twice within 30 seconds, so the
  // second one gets a character nobody can see.
  async send(p, meta, text, { replyTo, repeat } = {}) {
    const a = this.secrets.get(p);
    if (!a?.token) throw new Error('Sign in first, in Settings.');
    if (p === 'twitch') {
      if (!meta?.roomId) throw new Error('Not connected to this channel yet.');
      const last = (this.lastSent ??= new Map()).get(meta.roomId);
      if (repeat && last?.text === text && Date.now() - last.at < 31_000 && [...text].length <= 498) text = `${text} \u{E0000}`;
      const r = await this.authed(p, `${this.ep.twitchApi}/helix/chat/messages`, { broadcaster_id: meta.roomId, sender_id: a.userId, message: text, ...(replyTo ? { reply_parent_message_id: replyTo } : {}) });
      const d = r.body.data?.[0];
      if (!r.ok) throw new Error(r.body.message || `error ${r.status}`);
      if (d && !d.is_sent) throw new Error(d.drop_reason?.message || 'Twitch held the message back.');
      this.lastSent.set(meta.roomId, { text, at: Date.now() });
    } else {
      if (!meta?.userId) throw new Error('Not connected to this channel yet.');
      const r = await this.authed(p, `${this.ep.kickApi}/public/v1/chat`, { type: 'user', broadcaster_user_id: Number(meta.userId), content: text, ...(replyTo ? { reply_to_message_id: replyTo } : {}) });
      if (!r.ok || r.body.data?.is_sent === false) throw new Error(r.body.message || `error ${r.status}`);
    }
  }
}
