// Tells the Steezorino app on this computer which Twitch or Kick channel is
// being watched. Nothing is sent anywhere else, and other pages are never seen.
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

async function tell() {
  const watching = await look();
  let app = false;
  try {
    const r = await fetch(APP, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(watching || {}) });
    app = r.ok;
  } catch {} // Steezorino is closed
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
chrome.runtime.onInstalled.addListener(tell);
chrome.runtime.onStartup.addListener(tell);
chrome.runtime.onMessage.addListener((m, _from, answer) => { if (m === 'state') { tell().then(answer); return true; } });
