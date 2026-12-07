// Duże pliki audio: strumieniowanie z dysku (tylko odczyt oryginałów) + kopia robocza WAV dla formatów skompresowanych
const fs = require('fs'), path = require('path'), crypto = require('crypto'), { spawn } = require('child_process');
const LIMIT = 400e6;          // powyżej tylu bajtów po zdekodowaniu (float32) plik jest strumieniowany
const PROBE_MIN = 20e6;       // skompresowane pliki mniejsze niż to nie są nawet sprawdzane
let FF = null;
try { FF = require('ffmpeg-static'); if (FF) FF = FF.replace('app.asar', 'app.asar.unpacked'); if (FF && !fs.existsSync(FF)) FF = null; } catch { FF = null; }

function parseWav(f) {
  let fd;
  try {
    fd = fs.openSync(f, 'r');
    const size = fs.fstatSync(fd).size, head = Buffer.alloc(Math.min(size, 65536)); fs.readSync(fd, head, 0, head.length, 0);
    const mg = head.toString('latin1', 0, 4);
    if ((mg !== 'RIFF' && mg !== 'RF64') || head.toString('latin1', 8, 12) !== 'WAVE') return null;
    let o = 12, fmt = null;
    while (o + 8 <= head.length) {
      const id = head.toString('latin1', o, o + 4); let sz = head.readUInt32LE(o + 4);
      if (id === 'fmt ') {
        let tag = head.readUInt16LE(o + 8); const ch = head.readUInt16LE(o + 10), rate = head.readUInt32LE(o + 12), align = head.readUInt16LE(o + 20), bits = head.readUInt16LE(o + 22);
        if (tag === 0xFFFE && sz >= 26) tag = head.readUInt16LE(o + 8 + 24);
        fmt = { tag, ch, rate, align, bits };
      } else if (id === 'data') {
        if (!fmt) return null;
        const off = o + 8; if (sz === 0xFFFFFFFF || off + sz > size) sz = size - off;
        const float = fmt.tag === 3;
        if (!(fmt.tag === 1 || float) || !fmt.ch || !fmt.rate || fmt.align !== fmt.ch * fmt.bits / 8) return null;
        if (!(float ? (fmt.bits === 32 || fmt.bits === 64) : [16, 24, 32].includes(fmt.bits))) return null;
        return { path: f, ch: fmt.ch, rate: fmt.rate, bits: fmt.bits, float, align: fmt.align, dataOff: off, frames: Math.floor(sz / fmt.align) };
      }
      o += 8 + sz + (sz & 1);
    }
    return null;
  } catch { return null; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }
}
const est = (i) => i.frames * i.ch * 4;

function runFF(args) {
  return new Promise((res, rej) => {
    const p = spawn(FF, args, { windowsHide: true }); let err = '';
    p.stderr.on('data', (d) => { err = (err + d).slice(-20000); });
    p.on('error', rej); p.on('close', (code) => res({ code, err }));
  });
}
async function probeDur(f) {
  const r = await runFF(['-hide_banner', '-i', f]);
  const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(r.err);
  return m ? (+m[1]) * 3600 + (+m[2]) * 60 + parseFloat(m[3]) : 0;
}

const cache = new Map();
function setup(ipcMain, app, getWin) {
  const WORK = () => path.join(app.getPath('userData'), 'work');
  const say = (m) => { const w = getWin(); if (w && !w.isDestroyed()) w.webContents.send('media-status', m); };
  ipcMain.handle('media-open', async (e, f, rate) => {
    try {
      const st = fs.statSync(f), key = f + '|' + st.size + '|' + st.mtimeMs + '|' + rate;
      if (cache.has(key)) return cache.get(key);
      let res = null;
      const w = parseWav(f);
      if (w) { if (est(w) > LIMIT) res = w; }
      else if (FF && st.size > PROBE_MIN) {
        const dur = await probeDur(f);
        if (dur * rate * 8 > LIMIT) {
          fs.mkdirSync(WORK(), { recursive: true });
          const out = path.join(WORK(), crypto.createHash('sha1').update(key).digest('hex') + '.wav');
          if (!fs.existsSync(out)) {
            say('convert'); const tmp = out + '.tmp';
            const r = await runFF(['-y', '-v', 'error', '-i', f, '-vn', '-map', '0:a:0', '-c:a', 'pcm_s16le', '-ar', String(rate), '-rf64', 'auto', '-f', 'wav', tmp]);
            if (r.code !== 0) { try { fs.unlinkSync(tmp); } catch {} say('convert-fail'); return null; }
            fs.renameSync(tmp, out); say('convert-done');
          } else { try { const n = new Date(); fs.utimesSync(out, n, n); } catch {} }
          res = parseWav(out);
        }
      }
      cache.set(key, res); return res;
    } catch { return null; }
  });
  ipcMain.handle('media-read', async (e, f, off, len) => {
    const fh = await fs.promises.open(f, 'r');
    try { const b = Buffer.alloc(len), r = await fh.read(b, 0, len, off); return r.bytesRead < len ? b.subarray(0, r.bytesRead) : b; }
    finally { await fh.close(); }
  });
  // sprzątanie kopii roboczych nieużywanych od 30 dni
  setTimeout(() => { try { for (const n of fs.readdirSync(WORK())) { const p = path.join(WORK(), n); if (Date.now() - fs.statSync(p).mtimeMs > 30 * 864e5) fs.unlinkSync(p); } } catch {} }, 5000);
}
module.exports = { setup, parseWav };
