#!/usr/bin/env node
// Merkez → (kilitli SSH anahtarı, sabit komut) → bu köprü → 127.0.0.1:8612 haber yönetim servisi.
// Girdi (stdin JSON): { method, path, headers, bodyB64 }  Çıktı (stdout JSON): { status, headers, bodyB64 }
// Yalnız /api/ altı; host/port sabit; başka hiçbir yere istek atılamaz.
import http from 'node:http';

const parcalar = [];
let boy = 0;
process.stdin.on('data', (c) => { boy += c.length; if (boy > 170 * 1024 * 1024) { console.log(JSON.stringify({ status: 413, bodyB64: '' })); process.exit(1); } parcalar.push(c); });
process.stdin.on('end', () => {
  let g; try { g = JSON.parse(Buffer.concat(parcalar).toString('utf8')); } catch { console.log(JSON.stringify({ status: 400, bodyB64: Buffer.from('{"ok":false,"error":"gecersiz_kopru_istegi"}').toString('base64') })); return; }
  const yol = String(g.path || '');
  const yontem = String(g.method || 'GET').toUpperCase();
  if (!/^\/api\/[a-z0-9-]+\/?(\?[A-Za-z0-9=&%._~:+-]*)?$/.test(yol) || !['GET', 'POST', 'PUT', 'DELETE', 'HEAD'].includes(yontem)) {
    console.log(JSON.stringify({ status: 400, bodyB64: Buffer.from('{"ok":false,"error":"gecersiz_yol"}').toString('base64') })); return;
  }
  const govde = g.bodyB64 ? Buffer.from(String(g.bodyB64), 'base64') : null;
  const izinli = {};
  for (const [k, v] of Object.entries(g.headers || {})) {
    if (/^(content-type|accept|x-oh-file-name|x-oh-ad-id|x-oh-video-duration)$/i.test(k)) izinli[k] = String(v).slice(0, 500);
  }
  if (govde) izinli['content-length'] = govde.length;
  const req = http.request({ host: '127.0.0.1', port: 8612, path: yol, method: yontem, headers: izinli, timeout: 120000 }, (res) => {
    const out = []; res.on('data', (c) => out.push(c));
    res.on('end', () => console.log(JSON.stringify({ status: res.statusCode, headers: { 'content-type': res.headers['content-type'] || '' }, bodyB64: Buffer.concat(out).toString('base64') })));
  });
  req.on('timeout', () => req.destroy(new Error('zaman_asimi')));
  req.on('error', (e) => console.log(JSON.stringify({ status: 502, bodyB64: Buffer.from(JSON.stringify({ ok: false, error: 'haber_servisi_yok', detay: e.message })).toString('base64') })));
  if (govde) req.write(govde);
  req.end();
});
