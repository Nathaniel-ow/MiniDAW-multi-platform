const { app, BrowserWindow, ipcMain, dialog, Menu } = require('electron');
const path = require('path'), fs = require('fs');
let allowClose = false;
// Portable: dane (ustawienia, autozapis, cache) obok pliku .exe
try {
  const pd = process.env.PORTABLE_EXECUTABLE_DIR;
  if (pd) { const d = path.join(pd, 'MiniDAW-dane'); fs.mkdirSync(d, { recursive: true }); app.setPath('userData', d); }
} catch {}
const AUTO = () => path.join(app.getPath('userData'), 'autosave.json');
ipcMain.handle('autosave', (e, d) => { try { const f = AUTO(), t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(d)); fs.renameSync(t, f); return true; } catch { return false; } });
ipcMain.handle('autosave-get', () => { try { return JSON.parse(fs.readFileSync(AUTO(), 'utf8')); } catch { return null; } });
ipcMain.handle('autosave-clear', () => { try { fs.unlinkSync(AUTO()); } catch {} });
const FILTERS = [{ name: 'MiniDAW (.song, .mdaw)', extensions: ['song', 'mdaw'] }];
function createWindow() {
  const win = new BrowserWindow({
    width: 1280, height: 800, backgroundColor: '#15171c',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, backgroundThrottling: false }
  });
  win.on('close', (e) => { if (!allowClose) { e.preventDefault(); win.webContents.send('ask-close'); } });
  mainWin = win;
  win.loadFile('index.html');
}
ipcMain.handle('close-now', (e) => { try { fs.unlinkSync(AUTO()); } catch {} allowClose = true; BrowserWindow.fromWebContents(e.sender).close(); });
ipcMain.handle('quit', (e) => { BrowserWindow.fromWebContents(e.sender).close(); });
ipcMain.handle('open-audio', async () => {
  const r = await dialog.showOpenDialog({
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Audio', extensions: ['wav', 'mp3', 'flac', 'ogg', 'm4a', 'aac'] }]
  });
  return r.canceled ? [] : r.filePaths;
});
ipcMain.handle('read-file', (e, p) => fs.promises.readFile(p));
ipcMain.handle('save-song', async (e, data, force, file, name) => {
  let fp = file;
  if (force || !fp) {
    const r = await dialog.showSaveDialog({ defaultPath: name || 'utwor.song', filters: FILTERS });
    if (r.canceled) return null;
    fp = r.filePath;
  }
  const dir = path.dirname(fp);
  data.tracks.forEach(t => t.clips.forEach(c => { c.rel = path.relative(dir, c.path); c.abs = c.path; delete c.path; }));
  fs.writeFileSync(fp, JSON.stringify(data, null, 1));
  return { path: fp, name: path.basename(fp) };
});
ipcMain.handle('open-song', async () => {
  const r = await dialog.showOpenDialog({ properties: ['openFile'], filters: FILTERS });
  if (r.canceled) return null;
  const file = r.filePaths[0], dir = path.dirname(file);
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  data.tracks.forEach(t => t.clips.forEach(c => {
    const a = path.resolve(dir, c.rel || '');
    c.path = fs.existsSync(a) ? a : (c.abs && fs.existsSync(c.abs) ? c.abs : null);
  }));
  data.name = path.basename(file); data.file = file;
  return data;
});
ipcMain.handle('run-action', async (e, o) => {
  try {
    const h = {}; let body;
    if (o.auth) h.Authorization = 'Bearer ' + o.auth;
    if (o.body != null && o.method !== 'GET') { h['Content-Type'] = 'application/json'; body = typeof o.body === 'string' ? o.body : JSON.stringify(o.body); }
    const r = await fetch('http://' + o.host + ':' + o.port + (o.path || ''), { method: o.method, headers: h, body, signal: AbortSignal.timeout(3000) });
    return { ok: r.ok, status: r.status };
  } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('remote-config', (e, o) => remote.start(o, (c) => { if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('remote-cmd', c); }));
ipcMain.on('remote-state', (e, s) => remote.setState(s));
ipcMain.handle('api-get', async (e, o) => {
  try {
    const h = {}; if (o.auth) h.Authorization = 'Bearer ' + o.auth;
    const r = await fetch('http://' + o.host + ':' + o.port + (o.path || ''), { headers: h, signal: AbortSignal.timeout(8000) });
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {}
    return { ok: r.ok, status: r.status, json: j };
  } catch (err) { return { ok: false, error: err.message }; }
});
let ppCtl = null;
function extract(b) {
  const out = []; let d = 0, s = -1, str = false, esc = false;
  for (let i = 0; i < b.length; i++) {
    const c = b[i];
    if (str) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') str = false; continue; }
    if (c === '"') { if (d > 0) str = true; continue; }
    if (c === '{' || c === '[') { if (d === 0) s = i; d++; }
    else if (c === '}' || c === ']') { if (d > 0) { d--; if (d === 0) { out.push(b.slice(s, i + 1)); s = -1; } } }
  }
  return [out, d === 0 ? '' : b.slice(s)];
}
ipcMain.handle('pp-start', (e, o) => {
  if (ppCtl) ppCtl.abort();
  const ctl = ppCtl = new AbortController(), wc = e.sender;
  (async () => {
    try {
      const r = await fetch('http://' + o.host + ':' + o.port + '/v1/status/updates', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(['presentation/slide_index']), signal: ctl.signal });
      if (!r.ok) { wc.send('pp-end', 'ProPresenter odpowiedział błędem ' + r.status); return; }
      wc.send('pp-ok');
      const rd = r.body.getReader(), dec = new TextDecoder(); let buf = '';
      for (;;) {
        const { done, value } = await rd.read(); if (done) break;
        buf += dec.decode(value, { stream: true });
        const [objs, rest] = extract(buf); buf = rest;
        objs.forEach(t => { try { wc.send('pp-event', JSON.parse(t)); } catch {} });
      }
      wc.send('pp-end', 'połączenie zostało zamknięte przez ProPresenter');
    } catch (err) { if (!ctl.signal.aborted) wc.send('pp-end', err.message); }
  })();
  return true;
});
ipcMain.handle('pp-stop', () => { if (ppCtl) ppCtl.abort(); ppCtl = null; });
const crypto = require('crypto');
const PKDIR = () => path.join(app.getPath('userData'), 'peaks');
const pkFile = (f) => path.join(PKDIR(), crypto.createHash('sha1').update(f).digest('hex') + '.json');
ipcMain.handle('peaks-get', (e, f) => {
  try {
    const st = fs.statSync(f), j = JSON.parse(fs.readFileSync(pkFile(f), 'utf8'));
    if (j.v !== 2 || j.size !== st.size || j.mtime !== st.mtimeMs) return null;
    return { dur: j.dur, pk: new Uint8Array(Buffer.from(j.pk, 'base64')), rms: new Uint8Array(Buffer.from(j.rms, 'base64')) };
  } catch { return null; }
});
ipcMain.handle('peaks-put', (e, f, d) => {
  try {
    const st = fs.statSync(f); fs.mkdirSync(PKDIR(), { recursive: true });
    fs.writeFileSync(pkFile(f), JSON.stringify({ v: 2, size: st.size, mtime: st.mtimeMs, dur: d.dur, pk: Buffer.from(d.pk).toString('base64'), rms: Buffer.from(d.rms).toString('base64') }));
  } catch {}
});
const net = require('net');
const remote = require('./remote');
let mainWin = null;
require('./media').setup(ipcMain, app, () => mainWin);
require('./updater').setup(ipcMain, app, () => mainWin, () => { allowClose = true; });
ipcMain.handle('ping', (e, host, port) => new Promise((res) => {
  const s = net.connect({ host, port: +port, timeout: 1500 });
  s.once('connect', () => { s.destroy(); res(true); });
  s.once('timeout', () => { s.destroy(); res(false); });
  s.once('error', () => res(false));
}));
app.whenReady().then(() => { Menu.setApplicationMenu(null); createWindow(); });
app.on('window-all-closed', () => app.quit());
