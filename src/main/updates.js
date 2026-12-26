import fs from 'node:fs';
import path from 'node:path';
import updater from 'electron-updater';

export const RELEASES = 'https://github.com/AiDevZo/crosschat/releases/latest';
const SIX_HOURS = 6 * 60 * 60_000;

// Looks for a newer release at start and every six hours, downloads it in the
// background and installs it when the app closes. Copies that were not made by
// the installer have no release address, so they skip this.
export function startUpdates({ feed, fetch, version, onReady }) {
  if (process.platform === 'darwin') return watchOnMac(fetch, version, onReady);
  if (!feed && !fs.existsSync(path.join(process.resourcesPath, 'app-update.yml'))) return null;
  const u = feed ? new updater.NsisUpdater({ provider: 'generic', url: feed }) : new updater.NsisUpdater();
  if (feed) { u.forceDevUpdateConfig = true; u.updateConfigPath = path.join(path.dirname(process.execPath), 'test-update.yml'); }
  u.logger = null;
  u.autoDownload = true;
  u.autoInstallOnAppQuit = !feed;
  u.allowDowngrade = false;
  u.on('update-downloaded', (info) => onReady(info.version));
  u.on('error', (e) => console.error('Update check failed:', e.message)); // tries again later
  const check = () => u.checkForUpdates().catch(() => {});
  check();
  setInterval(check, SIX_HOURS);
  return u;
}

// macOS only lets apps signed with a paid Apple certificate replace themselves,
// so on a Mac the app points to the new version instead.
function watchOnMac(fetch, version, onReady) {
  const check = async () => {
    try {
      const r = await fetch('https://api.github.com/repos/AiDevZo/crosschat/releases/latest');
      const latest = r.ok ? (await r.json()).tag_name?.replace(/^v/, '') : null;
      if (latest && isNewer(latest, version)) onReady(latest);
    } catch {}
  };
  check();
  setInterval(check, SIX_HOURS);
  return null;
}

export function isNewer(a, b) {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}
