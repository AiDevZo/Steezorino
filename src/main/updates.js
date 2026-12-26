import fs from 'node:fs';
import path from 'node:path';
import updater from 'electron-updater';

export const RELEASES = 'https://github.com/AiDevZo/Steezorino/releases/latest';
const SIX_HOURS = 6 * 60 * 60_000;

// Looks for a newer release at start and every six hours, downloads it in the
// background and installs it when the app closes. Copies that were not made by
// the installer have no release address, so they skip this.
//
// check() answers { state: 'current' | 'found' | 'failed' | 'manual', version }.
// auto(): does the user want this to happen by itself? When off, only the button in
// Settings looks for a new version, so an older one can be kept.
export function startUpdates({ feed, fetch, version, onReady, onProgress = () => {}, auto = () => true }) {
  if (process.platform === 'darwin') return watchOnMac(fetch, version, onReady, auto);
  if (!feed && !fs.existsSync(path.join(process.resourcesPath, 'app-update.yml'))) return { check: async () => ({ state: 'manual' }) };
  const u = feed ? new updater.NsisUpdater({ provider: 'generic', url: feed }) : new updater.NsisUpdater();
  if (feed) { u.forceDevUpdateConfig = true; u.updateConfigPath = path.join(path.dirname(process.execPath), 'test-update.yml'); }
  u.logger = null;
  u.autoDownload = true;
  u.autoInstallOnAppQuit = !feed;
  u.allowDowngrade = false;
  let found = null;
  let downloading = false;
  u.on('update-available', (info) => { found = info.version; downloading = true; });
  u.on('download-progress', (p) => onProgress({ version: found, percent: p.percent }));
  u.on('update-downloaded', (info) => { downloading = false; onReady(info.version); onProgress({ ready: info.version }); });
  u.on('error', (e) => { // tries again later
    console.error('Update check failed:', e.message);
    if (downloading) onProgress({ error: true });
    downloading = false;
  });
  const check = async () => {
    if (downloading) return { state: 'found', version: found };
    try {
      const r = await u.checkForUpdates();
      r?.downloadPromise?.catch(() => {}); // reported through 'error'
      return r?.isUpdateAvailable ? { state: 'found', version: r.updateInfo.version } : { state: 'current' };
    } catch { return { state: 'failed' }; }
  };
  const byItself = () => { u.autoInstallOnAppQuit = !feed && auto(); if (auto()) check(); };
  byItself();
  setInterval(byItself, SIX_HOURS);
  return { check, install: () => u.quitAndInstall(true, true), changed: () => { u.autoInstallOnAppQuit = !feed && auto(); } };
}

// macOS only lets apps signed with a paid Apple certificate replace themselves,
// so on a Mac the app points to the new version instead.
function watchOnMac(fetch, version, onReady, auto) {
  const check = async () => {
    try {
      const r = await fetch('https://api.github.com/repos/AiDevZo/Steezorino/releases/latest');
      if (!r.ok) return { state: 'failed' };
      const latest = (await r.json()).tag_name?.replace(/^v/, '');
      if (!latest || !isNewer(latest, version)) return { state: 'current' };
      onReady(latest);
      return { state: 'found', version: latest };
    } catch { return { state: 'failed' }; }
  };
  if (auto()) check();
  setInterval(() => { if (auto()) check(); }, SIX_HOURS);
  return { check };
}

export function isNewer(a, b) {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}
