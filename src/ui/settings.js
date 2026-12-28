// The Settings window. Laid out like Chatterino's: pages on the left, search on
// top, sections on the right. Every change applies at once; Cancel undoes them.
import { showSettings, h, $, S, cfg, api, mac, version, save, changed, openDialog, closeDialog, accountsBox, obsSteps, updateBox, restore, lineIcon, eulerRow, streamer } from './app.js';
import { TIME_FORMATS, HOTKEYS, hotkey, comboOf, goodCombo, parseLengths, shortLength, points } from './format.js';

let open = 'General';
let refresh = null;
let linkShown = null; // draws whether the browser extension is connected
window.api.onBrowser?.((r) => linkShown?.(r));
// Settings were changed somewhere else, so what is on the page is out of date.
export const refreshSettings = () => refresh?.();

/* ---------- rows ---------- */
const row = (label, control, tip) => h('label', { class: 'set choose', title: tip || '' }, h('span', {}, `${label}:`), control);
const box = (k, label, tip, after) => h('label', { class: 'set', title: tip || '' }, h('input', { type: 'checkbox', checked: S()[k], onchange: (e) => { S()[k] = e.target.checked; changed(); after?.(e.target.checked); } }), h('span', {}, label));
// Ticked unless the list of switched-off things has it.
const boxIn = (k, item, label, tip) => h('label', { class: 'set', title: tip || '' }, h('input', { type: 'checkbox', checked: !S()[k].includes(item),
  onchange: (e) => { S()[k] = [...S()[k].filter((x) => x !== item), ...(e.target.checked ? [] : [item])]; changed(); } }), h('span', {}, label));
// options: texts, or [value, text] pairs
function pick(k, label, options, tip, after) {
  const pairs = options.map((o) => (Array.isArray(o) ? o : [o, o]));
  const el = h('select', { 'aria-label': label, onchange: () => { S()[k] = pairs[el.selectedIndex][0]; changed(); after?.(); } }, pairs.map(([, t]) => h('option', {}, t)));
  el.selectedIndex = Math.max(0, pairs.findIndex(([v]) => v === S()[k]));
  return row(label, el, tip);
}
const times = (list) => list.map((n) => [n, n === 1 ? 'Default' : `${n}x`]);
const text = (...kids) => h('p', { class: 'free' }, ...kids);
const sub = (t) => h('h4', {}, `${t}:`);
const link = (t, url) => h('button', { class: 'link', onclick: () => api.open(url) }, t);
// Things others should not see are covered while Streamer Mode is on. Only the
// person at the computer can uncover them, and leaving the page covers them again.
function cover(make) {
  const el = h('div', { class: 'priv' });
  let hidden = null;
  const draw = (hide) => {
    hidden = hide;
    if (el.contains(document.activeElement)) document.activeElement.blur(); // keeps what was being typed
    el.replaceChildren(hide ? h('div', { class: 'covered' }, h('span', {}, 'Hidden by Streamer Mode'), h('button', { type: 'button', class: 'alt-btn', onclick: () => draw(false) }, 'Show')) : make());
  };
  let on = null;
  el.redo = () => { const now = streamer() && S().streamerNoSecrets; if (now !== on) { on = now; if (hidden !== now) draw(now); } };
  el.redo();
  return el;
}
const lines = (k, label, clean = (x) => x) => h('div', { class: 'free' }, h('p', {}, label), cover(() => h('textarea', {
  'aria-label': label, spellcheck: false, value: S()[k].join('\n'),
  onchange: (e) => { S()[k] = [...new Set(e.target.value.split('\n').map((x) => clean(x.trim())).filter(Boolean))]; e.target.value = S()[k].join('\n'); changed(); },
})));

// A table people add rows to. fields: [key, heading, placeholder, long?]
const table = (...a) => cover(() => openTable(...a));
function openTable(k, fields, add, blank) {
  const el = h('div', { class: 'free table' });
  const keep = () => changed();
  const draw = (focus) => {
    el.replaceChildren(...S()[k].map((item) => h('div', { class: 'trow' }, fields.map(([f, head, hint, long]) => h(long ? 'textarea' : 'input', {
      ...(long ? {} : { type: 'text' }), 'aria-label': head, placeholder: hint, title: head, value: item[f] || '', spellcheck: false, maxLength: long ? 2000 : 500, onchange: (e) => { item[f] = e.target.value.trim(); keep(); },
    })), h('button', { class: 'x', title: 'Remove', 'aria-label': 'Remove', onclick: () => { S()[k] = S()[k].filter((x) => x !== item); keep(); draw(); } }, '×'))),
    h('button', { class: 'alt-btn', onclick: () => { S()[k].push(blank()); draw(true); } }, add));
    if (focus) [...el.querySelectorAll('.trow')].at(-1)?.querySelector('input')?.focus();
  };
  draw();
  return el;
}

/* ---------- font ---------- */
const COMMON = ['Arial', 'Calibri', 'Cambria', 'Comic Sans MS', 'Consolas', 'Courier New', 'Georgia', 'Helvetica Neue', 'Impact', 'Segoe UI', 'Tahoma', 'Times New Roman', 'Trebuchet MS', 'Verdana'];
let families = null;
async function fontList() {
  if (families) return families;
  try {
    const found = [...new Set((await window.queryLocalFonts()).map((f) => f.family))].sort((a, b) => a.localeCompare(b));
    if (found.length) families = found;
  } catch {}
  return families || COMMON;
}
const WEIGHTS = [[300, 'Light'], [400, 'Normal'], [500, 'Medium'], [600, 'Semi-bold'], [700, 'Bold'], [900, 'Black']];
function fontRow() {
  const now = h('span', { class: 'dim' });
  const say = () => { now.textContent = `${S().font}, ${points(S().fontSize)}pt`; };
  say();
  const panel = h('div', { class: 'free font', hidden: true });
  const edit = h('button', { type: 'button', class: 'tool', title: 'Change the font', 'aria-label': 'Change the font', onclick: async (e) => {
    e.preventDefault();
    panel.hidden = !panel.hidden;
    if (panel.hidden || panel.childElementCount) return;
    const list = h('div', { class: 'fonts', role: 'listbox', 'aria-label': 'Fonts' });
    const sample = h('div', { class: 'sample' }, 'The quick brown fox jumps over the lazy dog 0123456789');
    const show = () => { say(); sample.style.fontFamily = `"${S().font}"`; sample.style.fontSize = `${S().fontSize}px`; sample.style.fontWeight = S().fontWeight; };
    const all = await fontList();
    const draw = (q = '') => {
      list.replaceChildren(...all.filter((f) => f.toLowerCase().includes(q)).map((f) => {
        const b = h('button', { type: 'button', role: 'option', 'aria-selected': f === S().font, onclick: () => { S().font = f; changed(); show(); for (const x of list.children) x.setAttribute('aria-selected', x === b); } }, f);
        b.style.fontFamily = `"${f}"`;
        return b;
      }));
      $('[aria-selected=true]', list)?.scrollIntoView({ block: 'nearest' });
    };
    const size = h('input', { type: 'number', min: 7, max: 30, step: 0.5, value: points(S().fontSize), 'aria-label': 'Font size', onchange: () => { S().fontSize = Math.min(40, Math.max(9, (Number(size.value) || 12) / 0.75)); size.value = points(S().fontSize); changed(); show(); } });
    const weight = h('select', { 'aria-label': 'Font weight', onchange: () => { S().fontWeight = WEIGHTS[weight.selectedIndex][0]; changed(); show(); } }, WEIGHTS.map(([, t]) => h('option', {}, t)));
    weight.selectedIndex = Math.max(0, WEIGHTS.findIndex(([v]) => v === S().fontWeight));
    panel.replaceChildren(h('input', { type: 'text', placeholder: 'Find a font', 'aria-label': 'Find a font', oninput: (ev) => draw(ev.target.value.trim().toLowerCase()) }), list,
      h('div', { class: 'opt' }, 'Size', size, 'pt', h('span', { class: 'grow' }), 'Weight', weight), sample);
    draw();
    show();
  } }, lineIcon('edit'));
  return [h('div', { class: 'set choose' }, h('span', {}, 'Font:'), h('span', { class: 'fontnow' }, now, edit)), panel];
}

/* ---------- hotkeys ---------- */
function hotkeyRow([id, label]) {
  const b = h('button', { class: 'alt-btn key' });
  const show = () => { b.textContent = hotkey(id, S().hotkeys) || 'None'; };
  show();
  b.addEventListener('click', () => { b.textContent = 'Press the keys'; b.classList.add('wait'); });
  b.addEventListener('blur', () => { b.classList.remove('wait'); show(); });
  b.addEventListener('keydown', (e) => {
    if (!b.classList.contains('wait')) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') { b.classList.remove('wait'); show(); return; }
    const combo = e.key === 'Backspace' || e.key === 'Delete' ? '' : comboOf(e, mac);
    if (combo && !goodCombo(combo)) { b.textContent = 'Use Ctrl or Alt with it'; return; }
    if (!combo && e.key !== 'Backspace' && e.key !== 'Delete') return;
    // One combination does one thing.
    if (combo) for (const [other] of HOTKEYS) if (other !== id && hotkey(other, S().hotkeys) === combo) S().hotkeys[other] = '';
    S().hotkeys[id] = combo;
    changed();
    b.classList.remove('wait');
    b.closest('.page')?.querySelectorAll('.key').forEach((x) => x.redraw());
  });
  b.redraw = show;
  return h('div', { class: 'set choose' }, h('span', {}, `${label}:`), b);
}

/* ---------- pages: each is a list of [section, ...rows] ---------- */
const modifiers = () => ['Shift', 'Control', 'Alt', mac ? ['Meta', 'Command'] : ['Meta', 'Windows']];
const PAGES = {
  General: () => {
    const themes = ['Dark', 'Black', 'Light', 'White'];
    const dark = pick('darkTheme', 'Dark system theme', themes, 'Used when your computer is set to dark and Theme is System.');
    const light = pick('lightTheme', 'Light system theme', themes, 'Used when your computer is set to light and Theme is System.');
    const adapt = () => { for (const x of [dark, light]) { const off = S().theme !== 'System'; x.classList.toggle('off', off); $('select', x).disabled = off; } };
    adapt();
    return [
      ['Interface',
        pick('theme', 'Theme', [...themes, 'System'], '', adapt), dark, light,
        pick('zoom', 'Zoom', times([0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.2, 1.4, 1.6, 1.8, 2, 2.33, 2.66, 3, 3.5, 4])),
        pick('tabLayout', 'Tab layout', ['Top', 'Left', 'Right', 'Bottom']),
        pick('tabVisibility', 'Tab visibility', ['All tabs', 'Only live tabs'], 'Choose which tabs are shown.'),
        pick('tabStyle', 'Tab style', ['Normal', 'Compact']),
        ...fontRow(),
        box('replyContext', 'Show message reply context', 'Shows what a reply is about. You can reply either way.'),
        box('replyButton', 'Show message reply button', 'Shows a reply button beside every message.'),
        box('tabClose', 'Show tab close button', 'When off, right-click a tab to close it.'),
        box('onTop', 'Always on top', 'Keeps Steezorino above other windows.'),
        box('autorun', mac ? 'Start with your Mac' : 'Start with Windows', 'Opens Steezorino when your computer starts.', (on) => api.autorun(on)),
        mac ? null : box('tray', 'Keep running in the system tray when closed', 'Your chats and the OBS dock keep going. Click the icon by the clock to bring the window back.'),
        box('askClose', 'Ask before closing a tab', `When off, a tab closes right away.${hotkey('reopen', S().hotkeys) ? ` ${hotkey('reopen', S().hotkeys)} brings the last one back.` : ''}`),
        box('tabLive', 'Mark tabs with live channels', 'Shows a red dot on a tab when one of its channels is live. Twitch needs you to be signed in for this.'),
        box('settingsWindow', 'Open settings in its own window', 'Lets you watch the chat change while you choose.', (on) => { if (on && !document.body.classList.contains('settings-win')) { closeDialog(); showSettings('General'); } }),
        box('cardWindow', 'Open user cards in their own window', 'Click a name in chat, then drag the card anywhere, even to another monitor. Works from the OBS dock too. When off, it stays inside the chat.'),
        box('light', 'Light mode for slower computers', 'Uses still emotes and keeps fewer old messages.')],
      ['Stream info', text('Rest your mouse on the bar with the channel name, right below the tabs, to see this about a live stream. Works for Twitch and Kick. Twitch needs you to be signed in.'),
        box('hoverPicture', 'Picture of the stream'), box('hoverTitle', 'Stream title'), box('hoverUptime', 'How long it has been live'), box('hoverViewers', 'Viewer count'), box('hoverCategory', 'Category'),
        text('To hide some of these only while you stream, see Streamer Mode below.')],
      ['Chat',
        pick('pauseHover', 'Pause on mouse hover', [[0, 'Disabled'], [0.5, '0.5s'], [1, '1s'], [2, '2s'], [5, '5s'], [-1, 'Indefinite']]),
        pick('pauseKey', 'Pause while holding a key', ['None', ...modifiers()]),
        pick('scrollSpeed', 'Mousewheel scroll speed', times([0.5, 0.75, 1, 1.5, 2])),
        box('smooth', 'Smooth scrolling'),
        box('smoothNew', 'Smooth scrolling on new messages'),
        box('emptyInput', "Show input when it's empty", 'When off, the message box appears once you start typing.'),
        box('showLength', 'Show message length while typing'),
        box('countdown', 'Show countdown on slow mode or when timed out', 'Shows how long until you can write again.'),
        box('duplicates', 'Allow sending duplicate messages', 'Lets you send the same message twice in a row.'),
        pick('overflow', 'Message overflow', ['Highlight', 'Prevent', 'Allow'], 'What happens when a message gets longer than 500 characters.'),
        pick('rightClick', 'Username right-click behavior', ['Reply', 'Mention', 'Ignore']),
        pick('rightClickAlt', 'Username right-click with modifier behavior', ['Reply', 'Mention', 'Ignore']),
        pick('rightClickKey', 'Modifier for alternate right-click action', modifiers()),
        box('hideThumb', 'Hide scrollbar thumb'),
        box('hideMarks', 'Hide scrollbar highlights'),
        box('pulse', 'Pulse text input when one of your messages is successfully sent'),
        box('spelling', 'Underline misspelled words', 'Right-click a word for suggestions.'),
        box('autofix', 'Fix common typos while typing', 'Backspace right after puts your word back.')],
      ['Messages',
        box('lines', 'Separate with lines'),
        box('alternate', 'Alternate background color'),
        box('fade', 'Reduce opacity of message history'),
        box('hideDeleted', 'Hide deleted messages'),
        pick('timeFormat', 'Message timestamp format', TIME_FORMATS, 'a = AM or PM, zzz = milliseconds'),
        box('events', 'Show subs, gifts, follows and raids'),
sub('Message colors'), text('Untick a color to show those messages without it. Its marks beside the scrollbar go too.'),
        h('div', { class: 'free colors' }, [['news', 'Yellow: announcements and first messages'], ['twitch-sub', 'Purple: Twitch subs and gifted subs'], ['kick', 'Green: Kick subs and gifted subs'], ['money', 'Orange: bits, Kicks, Super Chats and YouTube members'], ['tiktok', 'Teal: TikTok gifts and follows'], ['streak', 'Blue: raids and watch streaks'], ['hl', 'Red: your highlights']]
          .map(([c, t]) => { const b = boxIn('colorsOff', c, t); b.firstChild.after(h('i', { class: `mark-${c}` })); return b; })),
        h('hr'),
        pick('maxLines', 'Limit message height', [[0, 'Never'], ...[2, 3, 4, 5].map((n) => [n, `${n} lines`])], 'Click a shortened message to see all of it.'),
        pick('deletedLimit', 'Limit length of deleted messages', [[0, 'No limit'], ...[50, 100, 200, 300, 400].map((n) => [n, `${n} characters`])]),
        h('hr'),
        box('lastLine', 'Draw a line below the most recent message before switching applications.'),
        pick('lastLineStyle', 'Line style', ['Solid', 'Dotted', 'Dashed']),
        row('Line color', h('input', { type: 'color', value: S().lastLineColor, 'aria-label': 'Line color', oninput: (e) => { S().lastLineColor = e.target.value; changed(); } }))],
      ['Emotes',
        box('emotes', 'Enable'),
        box('moving', 'Animate'),
        box('movingFocused', 'Animate only when Steezorino is focused'),
        box('zeroWidth', 'Enable zero-width emotes', 'When off, emotes that lie on top of others appear beside them.'),
        box('colon', 'Enable emote completion by typing :', 'Type : and two letters to get a list of emotes.'),
        box('smartEmotes', 'Use experimental smarter emote completion.'),
        pick('emoteSize', 'Size', times([0.5, 0.75, 1, 1.25, 1.5, 2])),
        box('tightEmotes', 'Remove spaces between emotes'),
        box('unlisted7tv', 'Show unlisted 7TV emotes', 'Applies to new messages.'),
        pick('emoteTip', 'Show emote & badge thumbnail on hover', ["Don't show", 'Always show', 'Hold shift']),
        pick('tipSize', 'Emote & badge thumbnail size on hover', ['Small', 'Medium', 'Large', 'Huge']),
        box('emotePopup', 'Open the emote picker in its own window'),
        ...[['bttv', 'BetterTTV'], ['ffz', 'FrankerFaceZ'], ['7tv', '7TV']].flatMap(([s, n]) => [boxIn('emotesOff', `${s}-global`, `Show ${n} global emotes`), boxIn('emotesOff', `${s}-channel`, `Show ${n} channel emotes`)])],
      ['Streamer Mode',
        text('Steezorino can change by itself while a streaming program like OBS is running. Choose what changes while you stream.'),
        pick('streamerMode', 'Enable Streamer Mode', ['Disabled', 'Enabled', ['Automatic', 'Automatic (Detect streaming software)']]),
        box('streamerNoAvatars', 'Hide usercard avatars'),
        box('streamerNoSecrets', 'Hide private information in Settings', 'Covers your accounts, keys, lists of names and words, and folders until you click Show.'),
        box('streamerNoTitle', 'Hide stream title'),
        box('streamerNoUptime', 'Hide how long the stream has been live'),
        box('streamerNoViewers', 'Hide viewer count'),
        box('streamerNoCategory', 'Hide stream category'),
        box('streamerNoPicture', 'Hide stream picture'),
        box('streamerNoNotes', 'Hide user notes'),
        box('streamerMute', 'Mute mention sounds'),
        box('streamerNoLive', 'Suppress Live Notifications')],
      ['AppData & Cache',
        text('Your settings and sign-ins are kept in one folder on this computer. Do not share it.'),
        h('div', { class: 'free' }, cover(() => h('button', { class: 'alt-btn', onclick: () => api.openData() }, 'Open AppData directory'))),
        text('Emotes are saved for a while so they load faster.'),
        h('div', { class: 'free' }, h('button', { class: 'alt-btn', onclick: async (e) => { const b = e.currentTarget; b.disabled = true; await api.clearCache(); b.textContent = 'Cache cleared'; } }, 'Clear Cache'))],
      ['Sound',
        box('sound', 'Play a sound for highlights')],
      ['Advanced',
        sub('Chat title'), text('In live channels show:'),
        box('headUptime', 'Uptime'), box('headViewers', 'Viewer count'), box('headCategory', 'Category'), box('headTitle', 'Title'),
        sub('Visible badges'),
        boxIn('badgesOff', 'authority', 'Authority', 'Staff and verified channels'), boxIn('badgesOff', 'channel', 'Channel', 'Streamer, moderator and VIP'),
        boxIn('badgesOff', 'subscriber', 'Subscriber'), boxIn('badgesOff', 'vanity', 'Vanity', 'Bits, gifted subs, levels and events'),
        sub('Overlay'), pick('overlayOpacity', 'Background opacity', [0, 20, 40, 60, 80, 100].map((n) => [n, `${n}%`])),
        sub('Miscellaneous'),
        box('emptyStart', 'Start with an empty chat', 'Leaves out what was said before you opened Steezorino. Chats you open later still show it.'),
        box('history', 'Load message history on connect', 'Shows older Twitch messages, grayed out.', () => { S().historyAsked = true; save(); }),
        text('Older Twitch messages come from a free service by another developer, which sees which channels you open. ', link('About it', 'https://recent-messages.robotty.de'), '. Kick sends its own.'),
        box('readable', 'Readable username colors'),
        box('comma', 'Mention users with a comma', 'Adds a comma when a name starts your message.'),
        box('boldNames', 'Bold @usernames'), box('colorNames', 'Color @usernames'),
        box('linksDouble', 'Double click to open links')],
    ];
  },
  Accounts: () => [
    ['Accounts', text('Reading chat needs no account. Sign in to send messages and use mod tools.'), h('div', { class: 'free' }, cover(accountsBox))],
    ['TikTok limit', text('TikTok chat uses a free service that limits how often you can connect. If Steezorino says you reached the limit, make a free key at ', link('eulerstream.com', 'https://www.eulerstream.com'), ' and paste it here.'), h('div', { class: 'free' }, cover(eulerRow))],
  ],
  Nicknames: () => [['Nicknames', text('Give someone a name that only you see.'), table('nicknames', [['name', 'Username', 'username'], ['nick', 'Nickname', 'nickname']], 'Add nickname', () => ({ name: '', nick: '' }))]],
  Commands: () => [
    ['Commands', text('Make your own shortcuts. For example /hi can send "Welcome to the stream {1}". {1} is the first word you type after it, {1+} is everything you type after it.'),
      table('commands', [['name', 'Trigger', '/hi'], ['text', 'Command', 'Welcome to the stream {1}']], 'Add command', () => ({ name: '/', text: '' }))],
    ['Mod commands', text('Type / in the message box to see the ones that are built in, like /timeout and /clear.')],
  ],
  Highlights: () => [
    ['Highlights', text('A highlight is a message you do not want to miss, like one with your name in it. It shows in red, can play a sound, and marks its tab.'), box('highlightsTab', 'Show the Highlights tab', 'A tab that collects every highlighted message from all chats.')],
    ['Messages', lines('highlights', 'Highlight messages with these words, one per line. Your own name is a good start.'), box('sound', 'Play a sound for highlights')],
    ['Users', lines('highlightUsers', 'Highlighted people, one per line, written as platform:name', (x) => x.toLowerCase())],
  ],
  Ignores: () => [
    ['Messages', lines('ignoreWords', 'Hide messages with these words, one per line.')],
    ['Users', lines('ignoreUsers', 'Hidden people, one per line, written as platform:name', (x) => x.toLowerCase())],
  ],
  Filters: () => [['Filters', text('A filter makes a split show only some messages. Make one here, then pick it with Set filters in the menu above a chat. Write one rule per line. A message shows if it fits any of them.'),
    h('ul', { class: 'free rules' }, h('li', {}, h('code', {}, 'hello'), ' messages with this in them'), h('li', {}, h('code', {}, 'user:name'), ' one person'), h('li', {}, h('code', {}, 'badge:mod'), ' also vip, sub, streamer or verified'), h('li', {}, h('code', {}, 'platform:kick'), ' one platform')),
    table('filters', [['name', 'Name', 'Mods only'], ['rules', 'Rules', 'badge:mod\nbadge:streamer', true]], 'Add filter', () => ({ id: crypto.randomUUID().slice(0, 8), name: '', rules: '' }))]],
  Hotkeys: () => [['Hotkeys', text('Click one, then press the new keys. Backspace removes it.'), ...HOTKEYS.map(hotkeyRow),
    h('div', { class: 'free' }, h('button', { class: 'alt-btn', onclick: (e) => { S().hotkeys = {}; changed(); e.target.closest('.page').querySelectorAll('.key').forEach((x) => x.redraw()); } }, 'Reset to default')),
    text(`${mac ? 'Cmd' : 'Ctrl'}+1 to ${mac ? 'Cmd' : 'Ctrl'}+8 open your first eight tabs, and 9 the last one. In the message box: Ctrl+Enter sends and keeps your text, the up and down arrows bring back what you sent, and Ctrl with them picks a message to reply to. Hold Ctrl+Alt to add or move splits.`)]],
  Moderation: () => [['Moderation buttons', text('The buttons beside each message in moderation mode, in this order. Use ban, delete, or a timeout like 10m. Turn moderation mode on with the shield above a chat where you are a mod.'),
    h('div', { class: 'free' }, h('input', { type: 'text', 'aria-label': 'Moderation buttons', spellcheck: false, value: S().modButtons.join(', '), onchange: (e) => { S().modButtons = [...new Set(e.target.value.toLowerCase().split(/[\s,]+/).filter((x) => x === 'ban' || x === 'delete' || parseLengths(x).length))].slice(0, 8); e.target.value = S().modButtons.join(', '); changed(); } }))],
  ['User timeout buttons', text('The lengths you can choose from on a user card, like 10m, 1h or 7d. 7 days is the most.'),
    h('div', { class: 'free' }, h('input', { type: 'text', 'aria-label': 'Timeout lengths', spellcheck: false, value: S().timeouts.map(shortLength).join(', '), onchange: (e) => { const l = parseLengths(e.target.value); if (l.length) { S().timeouts = l; changed(); } e.target.value = S().timeouts.map(shortLength).join(', '); } }))]],
  'Live Notifications': () => [['Live Notifications', text('Get a notification when these channels go live. One per line, written as twitch:name or kick:name. For Twitch you need to be signed in.'),
    lines('notifyLive', 'Channels', (x) => { const m = /^(twitch|kick)\s*:\s*@?([\w-]{1,40})$/i.exec(x); return m ? `${m[1]}:${m[2]}`.toLowerCase() : ''; }),
    box('notifySound', 'Play sound')]],
  'External tools': () => [['Streamlink', text('Streamlink plays a stream in your own video player. It is a free program you install yourself. ', link('Get streamlink', 'https://streamlink.github.io/install.html')),
    h('div', { class: 'free' }, h('p', {}, 'Streamlink path'), cover(() => h('input', { type: 'text', 'aria-label': 'Streamlink path', placeholder: 'Leave empty if it is installed normally', spellcheck: false, value: S().streamlinkPath, onchange: (e) => { S().streamlinkPath = e.target.value.trim().replace(/^"|"$/g, ''); changed(); } }))),
    pick('streamlinkQuality', 'Preferred quality', [['best', 'Source'], ['1080p60,1080p,best', 'Up to 1080p'], ['720p60,720p,best', 'Up to 720p'], ['480p,360p,worst', 'Low'], ['audio_only,worst', 'Audio only']])]],
  'Browser extension': () => {
    const state = h('p', { class: 'link-state', role: 'status' });
    const show = ({ linked, now }) => {
      state.className = `link-state ${linked ? 'on' : ''}`;
      state.textContent = !linked ? 'Not connected yet. This changes by itself once the extension is added.'
        : now ? `Connected. Watching now: ${now.channel} on ${now.platform === 'kick' ? 'Kick' : 'Twitch'}.` : 'Connected. Open a Twitch or Kick stream in your browser.';
    };
    const steps = h('ol', { class: 'steps' });
    const copy = (t) => { const b = h('button', { class: 'alt-btn', onclick: async () => { await api.copy(t); b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy'; }, 1500); } }, 'Copy'); return b; };
    api.browser().then((r) => {
      show(r);
      steps.replaceChildren(
        h('li', {}, 'In Chrome, Edge or Brave, paste this in the address bar and press Enter', h('div', { class: 'opt' }, h('code', {}, 'chrome://extensions'), copy('chrome://extensions'))),
        h('li', {}, 'Turn on Developer mode and leave it on. In Chrome the switch is at the top right'),
        h('li', {}, 'Click Load unpacked. In the window that opens, paste this into the Folder box, then click Select Folder', cover(() => h('div', { class: 'opt' }, h('code', {}, r.folder), copy(r.folder)))),
        h('li', {}, 'Open a stream on Twitch or Kick. In Steezorino, make a new tab and click Watching now'));
    });
    linkShown = show;
    return [
      ['Watching now', text('A small extension for your browser. A tab set to Watching now shows the chat of whatever Twitch or Kick stream you have open, and changes when you switch streams.'), h('div', { class: 'free' }, cover(() => state))],
      ['Replace the site\'s chat', text('With the extension, Twitch shows Steezorino\'s chat instead of its own while Steezorino is open. To change that, click the Steezorino icon in your browser and tick or untick Replace Twitch chat or Replace Kick chat.')],
      ['Add it to your browser', h('div', { class: 'free' }, steps), text('It only sees Twitch and Kick pages, and only talks to Steezorino on this computer. It keeps itself up to date.')],
    ];
  },
  'OBS dock': () => {
    const el = h('div', { class: 'free' });
    api.obs().then((info) => el.replaceChildren(...obsSteps(info)));
    return [['OBS dock', text('Puts your chat inside OBS. You only do this once.'), el]];
  },
  About: () => [
    ['Steezorino', text(`Version ${version}`), text('Your Twitch, Kick, YouTube and TikTok chats in one window. ', link('See it on GitHub', 'https://github.com/AiDevZo/Steezorino'))],
    ['Updates', h('div', { class: 'free' }, updateBox()), box('autoUpdate', 'Update by itself')],
    ['Older versions', text('To go back, untick Update by itself, then download the version you want and install it over this one. Your chats and sign-ins stay. '), h('div', { class: 'free' }, h('button', { class: 'alt-btn', onclick: () => api.open('https://github.com/AiDevZo/Steezorino/releases') }, 'See all versions')), text('Versions before 1.10 do not have this switch and will update again when closed.')],
  ],
};
const GROUPS = [['General'], ['Accounts', 'Nicknames'], ['Commands', 'Highlights', 'Ignores', 'Filters'], ['Hotkeys', 'Moderation', 'Live Notifications', 'External tools', 'Browser extension', 'OBS dock']];
const ICON = { General: 'gear', Accounts: 'person', Nicknames: 'person', Commands: 'slash', Highlights: 'alert', Ignores: 'block', Filters: 'filter', Hotkeys: 'keys', Moderation: 'shield', 'Live Notifications': 'live', 'External tools': 'play', 'Browser extension': 'live', 'OBS dock': 'dock', About: 'info' };

const section = ([title, ...rows]) => h('section', { class: 'sec' }, h('h3', {}, `${title}:`), rows.flat().filter(Boolean));

export function openSettings(page) {
  if (typeof page === 'string' && PAGES[page]) open = page;
  const before = structuredClone(S());
  const body = h('div', { class: 'page', tabIndex: -1 });
  const index = h('nav', { class: 'index', 'aria-label': 'Sections' });
  const find = h('input', { type: 'text', placeholder: 'Find in settings... (Ctrl+F)', 'aria-label': 'Find in settings', oninput: () => draw() });
  const tabs = new Map();
  const nav = h('nav', { class: 'nav', 'aria-label': 'Pages' });
  const button = (name) => {
    const b = h('button', { onclick: () => { open = name; find.value = ''; draw(); } }, lineIcon(ICON[name]), h('span', {}, name));
    tabs.set(name, b);
    return b;
  };
  nav.append(...GROUPS.map((g) => h('div', { class: 'group' }, g.map(button))), h('span', { class: 'grow' }), button('About'));

  function draw() {
    document.activeElement?.closest?.('.page') && document.activeElement.blur(); // keeps what was being typed
    const q = find.value.trim().toLowerCase();
    for (const [name, b] of tabs) b.setAttribute('aria-current', !q && name === open);
    let secs = q ? Object.keys(PAGES).flatMap((name) => PAGES[name]()).map(section) : PAGES[open]().map(section);
    if (q) {
      const has = (el) => `${el.textContent} ${el.title || ''}`.toLowerCase().includes(q);
      secs = secs.filter((s) => {
        if (has(s.firstChild)) return true;
        const rows = [...s.children].slice(1);
        for (const r of rows) if (!has(r)) r.remove();
        return s.childElementCount > 1;
      });
    }
    body.replaceChildren(...(secs.length ? secs : [h('p', { class: 'dim' }, `Nothing matches "${find.value.trim()}".`)]));
    body.scrollTop = 0;
    index.replaceChildren(...(secs.length > 2 && !q ? secs.map((s) => h('button', { onclick: () => s.scrollIntoView({ block: 'start' }) }, s.firstChild.textContent.slice(0, -1))) : []));
    mark();
  }
  const mark = () => {
    const secs = [...body.querySelectorAll('.sec')];
    const end = body.scrollTop + body.clientHeight >= body.scrollHeight - 4;
    const at = end && body.scrollTop ? secs.length - 1 : Math.max(0, secs.findLastIndex((s) => s.offsetTop - body.offsetTop <= body.scrollTop + 40));
    [...index.children].forEach((b, i) => b.setAttribute('aria-current', i === at));
  };
  body.addEventListener('scroll', mark);

  const done = () => { document.activeElement?.blur(); closeDialog(); };
  const cancel = () => { document.activeElement?.blur(); closeDialog(); restore(before); };
  const d = openDialog(h('div', { class: 'settings' }, h('div', { class: 'line' }, find), nav, body, index,
    h('div', { class: 'foot' }, h('button', { class: 'main', onclick: done }, 'Ok'), h('button', { class: 'alt-btn', onclick: cancel }, 'Cancel'))));
  d.classList.add('wide');
  $('.shut .x', d).onclick = done;
  d.onkeydown = (e) => { if ((e.ctrlKey || (mac && e.metaKey)) && e.key.toLowerCase() === 'f') { e.preventDefault(); find.focus(); find.select(); } };
  draw();
  body.focus();
  refresh = () => { if (!body.isConnected) return; const at = body.scrollTop; draw(); body.scrollTop = at; };
}
