// Which channel a page belongs to, or null. Only the address is looked at.
const NOT_TWITCH = new Set(['directory', 'videos', 'settings', 'downloads', 'jobs', 'p', 'search', 'subscriptions', 'wallet', 'drops', 'inventory', 'turbo', 'store', 'products', 'prime', 'bits', 'friends', 'login', 'signup', 'logout', 'user', 'team', 'annual-recap', 'collections', 'clip', 'broadcast', 'following']);
const NOT_KICK = new Set(['browse', 'categories', 'category', 'following', 'clips', 'search', 'settings', 'dashboard', 'subscriptions', 'transactions', 'auth', 'oauth', 'login', 'signup', 'register', 'terms-of-service', 'privacy-policy', 'community-guidelines', 'responsible-gaming', 'dmca-policy', 'about', 'download', 'video', 'videos', 'api', 'drops', 'help', 'jobs', 'gifts', 'kicks', 'wallet', 'leaderboards', 'creator-dashboard', 'moderator', 'chatroom', 'stream', 'popout-chat']);

export function channelOf(address) {
  let u;
  try { u = new URL(address); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  const [a = '', b = '', c = ''] = u.pathname.split('/').filter(Boolean);
  const host = u.hostname.replace(/^(www|m)\./, '');
  if (host === 'twitch.tv') return make('twitch', ['popout', 'moderator', 'embed'].includes(a.toLowerCase()) ? b : a, /^\w{2,25}$/, NOT_TWITCH, a.toLowerCase() === 'moderator' && c === 'dashboard');
  if (host === 'player.twitch.tv') return make('twitch', u.searchParams.get('channel') || '', /^\w{2,25}$/, NOT_TWITCH);
  if (host === 'player.kick.com') return make('kick', a, /^[\w-]{2,40}$/, NOT_KICK);
  // A recording is not a live chat.
  if (host === 'kick.com') return make('kick', a.toLowerCase() === 'popout' ? b : a, /^[\w-]{2,40}$/, NOT_KICK, b === 'videos' && Boolean(c));
  return null;
}
const make = (platform, name, form, not, skip) => (!skip && form.test(name) && !not.has(name.toLowerCase()) ? { platform, channel: name } : null);
