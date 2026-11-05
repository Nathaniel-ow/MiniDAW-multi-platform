const http = require('http'), os = require('os'), fs = require('fs'), path = require('path'), crypto = require('crypto');
let srv = null, state = {}, pin = '', onCmd = null, lang = 'pl';
const fails = new Map();
const CMDS = new Set(['play', 'pause', 'toggle', 'stop', 'prev', 'next', 'master']);
const eq = (a, b) => { const x = Buffer.from(String(a || '')), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
function urls(port) {
  const out = [];
  for (const L of Object.values(os.networkInterfaces())) for (const i of L || []) if (i.family === 'IPv4' && !i.internal) out.push('http://' + i.address + ':' + port + '/');
  return out;
}
function stop() {
  return new Promise((r) => {
    if (!srv) return r();
    const s = srv; srv = null; s.close(() => r()); if (s.closeAllConnections) s.closeAllConnections();
  });
}
function handle(req, res) {
  const send = (c, body, type) => { res.writeHead(c, { 'Content-Type': type || 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
  const u = req.url.split('?')[0];
  if (req.method === 'GET' && (u === '/' || u === '/index.html'))
    return fs.readFile(path.join(__dirname, 'remote.html'), 'utf8', (e, b) => e ? send(500, { error: 'brak strony' }) : send(200, b.replace('__LANG__', lang), 'text/html; charset=utf-8'));
  if (!u.startsWith('/api/')) return send(404, { error: 'nie znaleziono' });
  const ip = req.socket.remoteAddress, f = fails.get(ip) || { n: 0, until: 0 };
  if (f.until > Date.now()) return send(429, { error: 'locked' });
  if (!eq(req.headers['x-pin'], pin)) { f.n++; if (f.n >= 5) { f.until = Date.now() + 60000; f.n = 0; } fails.set(ip, f); return send(401, { error: 'pin' }); }
  fails.delete(ip);
  if (req.method === 'GET' && u === '/api/state') return send(200, state);
  if (req.method === 'POST' && u === '/api/cmd') {
    let b = ''; req.on('data', (d) => { b += d; if (b.length > 1024) req.destroy(); });
    req.on('end', () => {
      let j; try { j = JSON.parse(b); } catch { return send(400, { error: 'json' }); }
      if (!j || !CMDS.has(j.cmd)) return send(400, { error: 'cmd' });
      let v; if (j.cmd === 'master') { v = Math.min(1, Math.max(0, +j.value)); if (!isFinite(v)) return send(400, { error: 'value' }); }
      if (onCmd) onCmd({ cmd: j.cmd, value: v });
      send(200, { ok: true });
    });
    return;
  }
  send(404, { error: 'nie znaleziono' });
}
async function start(o, cb) {
  await stop(); onCmd = cb; fails.clear();
  if (!o || !o.on) return { ok: true, urls: [] };
  const port = +o.port;
  if (!(port >= 1024 && port <= 65535)) return { ok: false, error: 'Port musi być w zakresie 1024–65535' };
  if (!/^\d{4,8}$/.test(o.pin || '')) return { ok: false, error: 'PIN musi mieć 4–8 cyfr' };
  pin = o.pin; lang = o.lang === 'en' ? 'en' : 'pl';
  return new Promise((res) => {
    const s = http.createServer(handle);
    s.once('error', (e) => res({ ok: false, error: e.code === 'EADDRINUSE' ? 'Port ' + port + ' jest zajęty' : e.message }));
    s.listen(port, '0.0.0.0', () => { srv = s; res({ ok: true, urls: urls(port) }); });
  });
}
module.exports = { start, stop, setState: (s) => { state = s || {}; } };
