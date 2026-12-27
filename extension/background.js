// Tells the Steezorino app on this computer which Twitch or Kick channel is
// being watched, and says when a page may show Steezorino's chat. Nothing is sent
// anywhere else, and other pages are never seen.
import { channelOf } from './where.js';

const APP = 'http://127.0.0.1:37146/watching';

// The stream in front. When another kind of page is in front, the last stream
// still counts, so looking something up does not empty the chat.
async function look() {
  const { last } = await chrome.storage.session.get('last');
  let tab = null;
  try {
    const w = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
    [tab] = await chrome.tabs.query({ active: true, windowId: w.id });
  } catch {}
  const now = channelOf(tab?.url || '');
  if (!now || (last && last.platform === now.platform && last.channel === now.channel)) return last || null;
  const next = { ...now, at: Date.now() };
  await chrome.storage.session.set({ last: next });
  return next;
}

let address = null; // where the app serves its chat page
let toldAt = 0;
async function tell() {
  const watching = await look();
  let app = false;
  toldAt = Date.now();
  try {
    const r = await fetch(APP, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(watching || {}) });
    app = r.ok;
    const said = app ? await r.json() : {};
    address = /^http:\/\/127\.0\.0\.1:\d+\/[\w-]+\/$/.test(said.chat || '') ? said.chat : null;
    if (said.extension) renew(said.extension);
  } catch { address = null; } // Steezorino is closed
  await chrome.action.setBadgeText({ text: app && watching ? 'ON' : '' });
  await chrome.action.setBadgeBackgroundColor({ color: '#7b3ff2' });
  return { app, watching };
}

chrome.tabs.onActivated.addListener(tell);
chrome.tabs.onUpdated.addListener((_id, change, tab) => { if (tab.active && (change.url || change.status === 'complete')) tell(); });
chrome.windows.onFocusChanged.addListener((id) => { if (id !== chrome.windows.WINDOW_ID_NONE) tell(); });
// So the app knows soon after it is opened.
chrome.alarms.create('tell', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(tell);
// The app keeps the extension's files up to date. When they are newer than what is
// running, this loads them, once for each version.
async function renew(version) {
  const mine = chrome.runtime.getManifest().version;
  if (version.localeCompare(mine, undefined, { numeric: true }) <= 0) return;
  const { tried } = await chrome.storage.local.get('tried');
  if (tried === version) return;
  await chrome.storage.local.set({ tried: version });
  chrome.runtime.reload();
}

// Which chat to put on a page, like "twitch:tfue", or null to leave it alone.
async function chatFor(tab) {
  const c = channelOf(tab?.url || '');
  if (!c || /^\/(popout|moderator|embed)\//i.test(new URL(tab.url).pathname)) return null;
  const set = await chrome.storage.local.get({ replaceTwitch: true, replaceKick: false });
  if (!(c.platform === 'kick' ? set.replaceKick : set.replaceTwitch)) return null;
  if (Date.now() - toldAt > 3000) await tell();
  return address && `${c.platform}:${c.channel.toLowerCase()}`;
}

// Pages that were open before the extension came or changed.
async function join() {
  const tabs = await chrome.tabs.query({ url: ['https://www.twitch.tv/*', 'https://kick.com/*'] });
  for (const { id } of tabs) {
    chrome.scripting.insertCSS({ target: { tabId: id }, files: ['content.css'] }).catch(() => {});
    chrome.scripting.executeScript({ target: { tabId: id }, files: ['content.js'] }).catch(() => {});
  }
}
chrome.runtime.onInstalled.addListener(() => { tell(); join(); });
chrome.runtime.onStartup.addListener(tell);
chrome.runtime.onMessage.addListener((m, from, answer) => {
  if (m === 'state') { tell().then(answer); return true; }
  if (m === 'chat') { chatFor(from.tab).then((chat) => answer({ chat }), () => answer({ chat: null })); return true; }
  if (m === 'fold' && from.tab && from.url?.startsWith(chrome.runtime.getURL('chat.html'))) { chrome.tabs.sendMessage(from.tab.id, 'fold').catch(() => {}); return; }
  // Only the extension's own page gets the address, never a content script.
  if (m === 'address' && from.url?.startsWith(chrome.runtime.getURL('chat.html'))) { (address ? Promise.resolve() : tell()).then(() => answer(address)); return true; }
});
