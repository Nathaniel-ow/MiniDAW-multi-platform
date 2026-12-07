// Aktualizacje: electron-updater + GitHub Releases. Działa w: Windows (instalator NSIS), Linux (AppImage). Portable/deb/dev: niedostępne.
const fs = require('fs'), path = require('path');
function setup(ipcMain, app, getWin, onInstall) {
  const supported = app.isPackaged && !process.env.PORTABLE_EXECUTABLE_DIR && (process.platform === 'win32' || (process.platform === 'linux' && !!process.env.APPIMAGE));
  const CF = () => path.join(app.getPath('userData'), 'update.json');
  let conf = { auto: true }; try { conf = Object.assign(conf, JSON.parse(fs.readFileSync(CF(), 'utf8'))); } catch {}
  const st = { state: supported ? 'idle' : 'unsupported', version: '', pct: 0, msg: '', auto: false };
  const push = () => { const w = getWin(); if (w && !w.isDestroyed()) w.webContents.send('update-status', { ...st }); };
  const set = (o) => { Object.assign(st, o); push(); };
  let au = null;
  if (supported) {
    try {
      au = require('electron-updater').autoUpdater;
      au.autoDownload = false; au.autoInstallOnAppQuit = true; au.logger = null;
      au.on('checking-for-update', () => set({ state: 'checking', msg: '' }));
      au.on('update-available', (i) => set({ state: 'available', version: i.version }));
      au.on('update-not-available', () => set({ state: 'none' }));
      au.on('download-progress', (p) => set({ state: 'downloading', pct: Math.round(p.percent || 0) }));
      au.on('update-downloaded', (i) => set({ state: 'ready', version: i.version, pct: 100 }));
      au.on('error', (e) => set({ state: 'error', msg: String((e && e.message) || e).slice(0, 200) }));
    } catch (e) { au = null; st.state = 'unsupported'; }
  }
  const check = (auto) => {
    if (!au) return; if (['checking', 'downloading', 'ready'].includes(st.state)) return;
    st.auto = !!auto; au.checkForUpdates().catch(() => {});
  };
  ipcMain.handle('update-info', () => ({ ...st, current: app.getVersion(), conf: { ...conf }, supported: !!au }));
  ipcMain.handle('update-auto', (e, v) => { conf.auto = !!v; try { fs.writeFileSync(CF(), JSON.stringify(conf)); } catch {} });
  ipcMain.handle('update-check', () => check(false));
  ipcMain.handle('update-download', () => { if (au && st.state === 'available') { set({ state: 'downloading', pct: 0 }); au.downloadUpdate().catch(() => {}); } });
  ipcMain.handle('update-install', () => { if (au && st.state === 'ready') { onInstall(); au.quitAndInstall(false, true); } });
  if (au) setTimeout(() => { if (conf.auto) check(true); }, 8000);
}
module.exports = { setup };
