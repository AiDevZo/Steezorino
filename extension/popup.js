const $ = (id) => document.getElementById(id);
const set = await chrome.storage.local.get({ replaceTwitch: true, replaceKick: false });
for (const k of ['replaceTwitch', 'replaceKick']) {
  $(k).checked = set[k];
  $(k).onchange = () => chrome.storage.local.set({ [k]: $(k).checked });
}
const r = await chrome.runtime.sendMessage('state').catch(() => null);
const dot = document.createElement('i');
dot.className = `dot ${r?.app ? 'on' : 'off'}`;
$('app').replaceChildren(dot, r?.app ? 'Connected to Steezorino' : 'Open Steezorino on this computer first.');
if (r?.watching) {
  const b = document.createElement('b');
  b.textContent = r.watching.channel;
  $('now').replaceChildren('Watching now:', document.createElement('br'), b, ` on ${r.watching.platform === 'kick' ? 'Kick' : 'Twitch'}`);
} else $('now').textContent = 'Open a Twitch or Kick stream and its chat shows in Steezorino.';
