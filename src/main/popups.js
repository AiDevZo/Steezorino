// Splits in windows of their own. A plain one is an ordinary window; an overlay
// has no frame, shows the desktop or a game through it, and stays on top. When
// locked, clicks go to whatever is behind it.
export class Popups {
  constructor({ BrowserWindow, config, preload, ui, changed, letCards, textMenu, trouble }) {
    Object.assign(this, { BrowserWindow, config, preload, ui, changed, letCards, textMenu, trouble });
    this.all = new Map(); // id -> { win, tab, overlay, locked }
  }

  restore() { for (const p of (this.config.get('popups') || []).slice(0, 12)) if (p?.tab?.splits?.length) try { this.open(p.tab, p.overlay ? 'overlay' : 'window', p.bounds); } catch (e) { this.trouble(e); } }
  save() { this.config.set('popups', [...this.all.values()].filter((p) => p.kind !== 'emotes').map((p) => ({ tab: p.tab, overlay: p.overlay, bounds: p.bounds }))); }
  sources() { return [...this.all.values()].flatMap((p) => p.tab.splits.flatMap((s) => s.sources)); }
  of(contents) { return [...this.all.values()].find((p) => !p.win.isDestroyed() && p.win.webContents === contents); }
  send(name, data) { for (const p of this.all.values()) if (!p.win.isDestroyed()) p.win.webContents.send(name, data); }

  open(raw, kind = 'window', bounds) {
    const overlay = kind === 'overlay';
    if (kind === 'emotes') {
      for (const p of [...this.all.values()]) if (p.kind === 'emotes' && !p.win.isDestroyed()) { bounds = p.win.getBounds(); p.win.destroy(); }
      bounds ??= this.config.get('emoteBounds');
    }
    if (this.all.size >= 12) throw new Error('That is a lot of windows. Close one first.');
    const tab = { name: String(raw?.name || '').slice(0, 40), splits: (Array.isArray(raw?.splits) ? raw.splits : []).slice(0, 12).map(clean).filter((s) => s.sources.length), layout: raw?.layout };
    if (!tab.splits.length) throw new Error('Add a chat to this split first.');
    const id = Math.random().toString(36).slice(2, 10);
    const b = goodBounds(bounds) || (kind === 'emotes' && { width: 420, height: 640 }) || { width: overlay ? 380 : 420, height: overlay ? 420 : 640 };
    const win = new this.BrowserWindow({
      ...b, minWidth: 200, minHeight: 120, title: 'Steezorino', show: false,
      ...(overlay ? { frame: false, transparent: true, backgroundColor: '#00000000', resizable: false, maximizable: false, minimizable: false, fullscreenable: false, skipTaskbar: true, hasShadow: false, alwaysOnTop: true } : { backgroundColor: '#191919' }),
      webPreferences: { preload: this.preload, contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    const p = { id, win, tab, kind, overlay, locked: false, bounds: win.getBounds() };
    this.all.set(id, p);
    if (overlay) win.setAlwaysOnTop(true, 'screen-saver');
    win.once('ready-to-show', () => win.show());
    const moved = () => { p.bounds = win.getBounds(); if (kind === 'emotes') this.config.set('emoteBounds', p.bounds); else this.save(); };
    win.on('resized', moved);
    win.on('moved', moved);
    win.on('closed', () => { if (this.quitting) return; this.all.delete(id); this.save(); this.changed(); });
    if (this.letCards) this.letCards(win); else win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.webContents.on('context-menu', (_e, x) => this.textMenu?.(win, x));
    let crashes = 0;
    win.webContents.on('render-process-gone', (_e, d) => {
      if (this.quitting || d.reason === 'clean-exit') return;
      this.trouble(`${d.reason} (${d.exitCode})`);
      if (++crashes > 5) { if (!win.isDestroyed()) win.close(); return; }
      setTimeout(() => { if (!win.isDestroyed()) this.load(p); }, 300 * crashes);
    });
    this.load(p);
    this.save();
    this.changed();
    return p;
  }
  load(p) { p.win.loadFile(this.ui, { query: { popup: p.kind } }); }

  lock(p, on) {
    if (!p.overlay || p.win.isDestroyed()) return;
    p.locked = on;
    p.win.setIgnoreMouseEvents(on);
    p.win.webContents.send('locked', on);
  }
  // One key locks every overlay, and unlocks them if they already are.
  toggleLocks() {
    const o = [...this.all.values()].filter((p) => p.overlay);
    const on = !o.every((p) => p.locked);
    for (const p of o) this.lock(p, on);
    return { count: o.length, locked: on };
  }
  // A window you can see through cannot be resized by its edges on Windows.
  size(p, w, h) {
    if (!p.overlay || !(w >= 200 && w <= 4000 && h >= 120 && h <= 4000)) return;
    const b = p.win.getBounds();
    p.win.setBounds({ ...b, width: Math.round(w), height: Math.round(h) });
    p.bounds = p.win.getBounds();
    this.save();
  }
  close() { this.quitting = true; for (const p of this.all.values()) if (!p.win.isDestroyed()) p.win.destroy(); }
}

const words = (l) => (Array.isArray(l) ? l.filter((x) => typeof x === 'string').slice(0, 50) : []);
function clean(s = {}) {
  return {
    id: String(s.id || 'popup').slice(0, 40), title: String(s.title || '').slice(0, 40), size: 1, filter: String(s.filter || '').slice(0, 40), modMode: Boolean(s.modMode),
    sources: (Array.isArray(s.sources) ? s.sources : []).filter((x) => ['twitch', 'kick', 'youtube', 'tiktok'].includes(x?.platform) && typeof x.channel === 'string' && x.channel).slice(0, 20).map((x) => ({ platform: x.platform, channel: x.channel })),
    hidden: words(s.hidden), noSend: words(s.noSend),
  };
}
const goodBounds = (b) => (b && [b.x, b.y, b.width, b.height].every(Number.isFinite) ? { x: b.x, y: b.y, width: Math.max(200, b.width), height: Math.max(120, b.height) } : null);
