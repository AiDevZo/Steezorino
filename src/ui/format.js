// Small helpers for Settings that need no window, so they can be tested alone.

export const TIME_FORMATS = ['Disable', 'h:mm', 'hh:mm', 'h:mm a', 'hh:mm a', 'h:mm:ss', 'hh:mm:ss', 'h:mm:ss a', 'hh:mm:ss a', 'h:mm:ss.zzz', 'h:mm:ss.zzz a', 'hh:mm:ss.zzz', 'hh:mm:ss.zzz a'];

const two = (n) => String(n).padStart(2, '0');
// With "a" the clock counts to 12, without it to 24.
export function formatTime(ts, format) {
  const d = new Date(ts);
  const half = /a/.test(format);
  const hour = half ? d.getHours() % 12 || 12 : d.getHours();
  return format.replace(/zzz|hh|h|mm|ss|a/g, (t) => ({
    h: hour, hh: two(hour), mm: two(d.getMinutes()), ss: two(d.getSeconds()), zzz: String(d.getMilliseconds()).padStart(3, '0'), a: d.getHours() < 12 ? 'AM' : 'PM',
  }[t]));
}

// "3h 12m" since a stream began.
export function uptime(since, now = Date.now()) {
  const m = Math.max(0, Math.floor((now - since) / 60_000));
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

/* Hotkeys, written like "Ctrl+Shift+Tab" */
export const HOTKEYS = [
  ['newSplit', 'New split', 'Ctrl+T'],
  ['closeSplit', 'Close split', 'Ctrl+W'],
  ['reopen', 'Reopen the last closed split', 'Ctrl+G'],
  ['change', 'Change channel', 'Ctrl+R'],
  ['newTab', 'New tab', 'Ctrl+Shift+T'],
  ['closeTab', 'Close tab', 'Ctrl+Shift+W'],
  ['nextTab', 'Next tab', 'Ctrl+Tab'],
  ['lastTab', 'Previous tab', 'Ctrl+Shift+Tab'],
  ['switcher', 'Quick switcher', 'Ctrl+K'],
  ['tabs', 'Hide or show the tabs', 'Ctrl+U'],
  ['left', 'Go to the split on the left', 'Alt+ArrowLeft'],
  ['right', 'Go to the split on the right', 'Alt+ArrowRight'],
  ['above', 'Go to the split above', 'Alt+ArrowUp'],
  ['below', 'Go to the split below', 'Alt+ArrowDown'],
  ['popup', 'Popup', 'Ctrl+N'],
  ['popupTab', 'Popup from the whole tab', 'Ctrl+Shift+N'],
  ['overlay', 'Popup overlay', 'Ctrl+Alt+N'],
  ['overlayLock', 'Lock or unlock overlays', 'Ctrl+Shift+U'],
  ['search', 'Search', 'Ctrl+F'],
  ['searchAll', 'Search in all chats', 'Ctrl+Shift+F'],
  ['clip', 'Create a clip', 'Alt+X'],
  ['reconnect', 'Reconnect', 'Ctrl+F5'],
  ['reload', 'Reload emotes', 'F5'],
  ['modMode', 'Toggle moderation mode', ''],
  ['clear', 'Clear messages', ''],
  ['emotes', 'Emote picker', 'Ctrl+E'],
  ['settings', 'Open settings', 'Ctrl+P'],
  ['up', 'Scroll page up', 'PageUp'],
  ['down', 'Scroll page down', 'PageDown'],
  ['top', 'Scroll to top', 'Ctrl+Home'],
  ['bottom', 'Scroll to bottom', 'Ctrl+End'],
  ['bigger', 'Zoom in', 'Ctrl+='],
  ['smaller', 'Zoom out', 'Ctrl+-'],
  ['zoomReset', 'Reset zoom', 'Ctrl+0'],
];
export const hotkey = (id, own = {}) => own?.[id] ?? HOTKEYS.find((x) => x[0] === id)?.[2] ?? '';
export function comboOf(e, mac = false) {
  let key = e.key;
  if (!key || ['Control', 'Shift', 'Alt', 'AltGraph', 'Meta', 'Dead', 'Process', 'Unidentified'].includes(key)) return '';
  if (key === '+') key = '=';
  if (key === '_') key = '-';
  if (key === ' ') key = 'Space';
  const symbol = key.length === 1 && !/[\p{L}\p{N}]/u.test(key);
  if (key.length === 1) key = key.toUpperCase();
  return [(e.ctrlKey || (mac && e.metaKey)) && 'Ctrl', e.altKey && 'Alt', e.shiftKey && !symbol && 'Shift', key].filter(Boolean).join('+');
}
// Plain letters would make typing impossible.
export const goodCombo = (c) => /^(Ctrl|Alt)\+/.test(c) || /^(Shift\+)?(F([1-9]|1[0-2])|PageUp|PageDown)$/.test(c);

/* Filters: one rule per line, and a message shows if any of them fits */
export function compileFilter(rules) {
  const tests = String(rules || '').split('\n').map((x) => x.trim()).filter(Boolean).map((line) => {
    const [, kind, value] = /^(user|badge|platform):\s*(.+)$/i.exec(line) || [];
    const v = (value || line).toLowerCase();
    if (/^user$/i.test(kind)) return (m) => [m.user?.name, m.user?.login].some((n) => String(n || '').toLowerCase() === v.replace(/^@/, ''));
    if (/^badge$/i.test(kind)) { const role = { streamer: 'host', broadcaster: 'host', moderator: 'mod', subscriber: 'sub' }[v] || v; return (m) => (m.user?.roles || []).includes(role); }
    if (/^platform$/i.test(kind)) return (m) => m.platform === v;
    return (m, text) => text.toLowerCase().includes(v);
  });
  return tests.length ? (m, text) => tests.some((t) => t(m, text)) : null;
}

// Emotes for what was typed, best first. "Smarter" also finds letters that are
// further apart, and prefers the same capitals and shorter names.
export function rank(list, typed, smart, nameOf = (x) => x) {
  const q = typed.toLowerCase();
  const score = (name) => {
    const n = name.toLowerCase();
    const at = n.indexOf(q);
    if (!smart) return at === 0 ? 2 : at > 0 ? 1 : 0;
    let s = 0;
    if (at >= 0) s = 100 - at * 2 + (at === 0 ? 40 : 0) + (name.slice(at, at + q.length) === typed ? 10 : 0) + (at > 0 && /[A-Z]/.test(name[at]) ? 25 : 0);
    else {
      let i = 0;
      for (const c of n) if (c === q[i]) i++;
      if (i < q.length) return 0;
      s = 20;
    }
    return s - Math.min(15, n.length - q.length);
  };
  return list.map((x, i) => [x, score(nameOf(x)), i]).filter((x) => x[1] > 0).sort((a, b) => b[1] - a[1] || a[2] - b[2]).map((x) => x[0]);
}

// Own commands: {1} is the first word after it, {2+} the second and all after.
export function expandCommand(text, commands) {
  const [head, ...words] = text.trim().split(/\s+/);
  const c = (commands || []).find((x) => x.name && x.text && x.name.toLowerCase() === head.toLowerCase());
  if (!c) return null;
  return c.text.replace(/\{(\d)(\+?)\}/g, (_, n, all) => (all ? words.slice(n - 1).join(' ') : words[n - 1] || '')).replace(/\s+/g, ' ').trim();
}

/* Timeout lengths, kept in minutes and typed like "10m, 1h, 7d" */
const UNIT = { m: 1, h: 60, d: 1440, w: 10080 };
export function parseLengths(text) {
  const out = String(text).split(/[\s,]+/).map((x) => /^(\d{1,5})([mhdw]?)$/i.exec(x)).filter(Boolean).map(([, n, u]) => n * (UNIT[u.toLowerCase()] || 1)).filter((n) => n >= 1 && n <= 10080);
  return [...new Set(out)].sort((a, b) => a - b).slice(0, 12);
}
export const shortLength = (m) => (m % 1440 === 0 ? `${m / 1440}d` : m % 60 === 0 ? `${m / 60}h` : `${m}m`);
export function longLength(m) {
  const [n, w] = m % 1440 === 0 ? [m / 1440, 'day'] : m % 60 === 0 ? [m / 60, 'hour'] : [m, 'minute'];
  return `${n} ${w}${n === 1 ? '' : 's'}`;
}

export const points = (px) => Math.round(px * 0.75 * 4) / 4;

// A chat's modes the way Chatterino writes them.
export function roomText(m) {
  if (!m) return '';
  const span = (min) => [[1440, 'd'], [60, 'h'], [1, 'm']].reduce(([out, left], [n, u]) => (left >= n ? [`${out}${out ? ' ' : ''}${Math.floor(left / n)}${u}`, left % n] : [out, left]), ['', min])[0];
  return [m.unique && 'unique', m.slow > 0 && `slow(${m.slow})`, m.emote && 'emote', m.subs && 'sub', m.follow >= 0 && (m.follow ? `follow(${span(m.follow)})` : 'follow')].filter(Boolean).join(', ');
}
