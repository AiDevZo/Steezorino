// Turns whatever someone pastes (name, @name or link) into a channel name.
export function normalizeChannel(platform, input) {
  let s = String(input || '').trim();
  if (!s) return null;
  let url = null;
  if (/^(https?:\/\/|(www\.|m\.|studio\.)?(twitch\.tv|kick\.com|youtube\.com|youtu\.be|tiktok\.com)\/)/i.test(s)) {
    try { url = new URL(/^https?:/i.test(s) ? s : `https://${s}`); } catch { return null; }
  }
  const seg = url ? url.pathname.split('/').filter(Boolean) : [];
  const clean = (v, re) => { const x = String(v || '').replace(/^@/, '').toLowerCase(); return re.test(x) ? x : null; };

  if (platform === 'twitch') return clean(url ? (seg[0] === 'popout' ? seg[1] : seg[0]) : s, /^\w{2,25}$/);
  if (platform === 'kick') return clean(url ? (seg[0] === 'popout' ? seg[1] : seg[0]) : s, /^[\w-]{2,40}$/)?.replace(/_/g, '-') ?? null;
  if (platform === 'tiktok') return clean(url ? seg[0] : s, /^[\w.]{2,24}$/);
  if (platform === 'youtube') {
    if (url) {
      const v = url.searchParams.get('v') || (url.hostname.endsWith('youtu.be') ? seg[0] : null)
        || (['live', 'video', 'shorts'].includes(seg[0]) ? seg[1] : null);
      if (v) return /^[\w-]{11}$/.test(v) ? `video:${v}` : null;
      if (seg[0] === 'channel') return /^UC[\w-]{22}$/.test(seg[1]) ? seg[1] : null;
      s = ['c', 'user'].includes(seg[0]) ? seg[1] : seg[0];
    }
    if (/^video:[\w-]{11}$/.test(s) || /^UC[\w-]{22}$/.test(s || '')) return s;
    const h = String(s || '').replace(/^@/, '');
    try { return /^[\p{L}\p{N}_.\-·]{3,30}$/u.test(decodeURIComponent(h)) ? decodeURIComponent(h).toLowerCase() : null; } catch { return null; }
  }
  return null;
}
