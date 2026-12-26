import fs from 'node:fs';
import path from 'node:path';
import updater from 'electron-updater';

const SIX_HOURS = 6 * 60 * 60_000;

// Looks for a newer release at start and every six hours, downloads it in the
// background and installs it when the app closes. Copies that were not made by
// the installer have no release address, so they skip this.
export function startUpdates({ feed, onReady }) {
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
