#!/usr/bin/env node
// Öğrenci Haber (web.ogrencikart.net) sunucu servisi — Türkiye.
// Sitenin Cloudflare Pages Functions kodunu (functions/) DEĞİŞTİRMEDEN çalıştırır:
//   env.DB    → SQLite (node:sqlite)         /var/lib/hantan-haber/haber.sqlite
//   env.MEDIA → disk (R2 karşılığı)          /var/lib/hantan-haber/medya/
// İki dinleyici, ikisi de yalnız 127.0.0.1:
//   HERKESE AÇIK (Caddy iletir) : yalnız okuma/sayaç uçları + haber sayfası (SEO).
//   YÖNETİM (internete kapalı)  : Merkez'in kilitli SSH anahtarıyla haber-yonetim köprüsü kullanır.
// Yönetim dinleyicisine gelen istek zaten yetkilidir (SSH anahtarı + sabit komut); eski "gizli anahtar"
// başlıkları burada servis tarafından eklenir, Merkez'deki eski anahtar değerinin önemi kalmaz.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const argv = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const KOK = argv.kok || '/srv/siteler/ogrencikart-web/current';
const VERI = argv.veri || '/var/lib/hantan-haber';
const GOCLER = argv.gocler || '/opt/hantan/haber/migrations';
const ILK = argv.ilk || '/opt/hantan/haber/ilk-haberler.json';
const PUB_PORT = Number(argv.port || 8611);
const ADM_PORT = Number(argv.yonetim || 8612);
const ORIGIN = argv.origin || 'https://web.ogrencikart.net';

fs.mkdirSync(path.join(VERI, 'medya'), { recursive: true, mode: 0o700 });

// ---------------- D1 karşılığı ----------------
const db = new DatabaseSync(path.join(VERI, 'haber.sqlite'));
db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS _gocler (ad TEXT PRIMARY KEY, at TEXT DEFAULT (datetime(\'now\')))');
for (const f of (fs.existsSync(GOCLER) ? fs.readdirSync(GOCLER) : []).filter((x) => /^\d+.*\.sql$/.test(x)).sort()) {
  if (db.prepare('SELECT 1 FROM _gocler WHERE ad=?').get(f)) continue;
  db.exec('BEGIN'); try { db.exec(fs.readFileSync(path.join(GOCLER, f), 'utf8')); db.prepare('INSERT INTO _gocler(ad) VALUES (?)').run(f); db.exec('COMMIT'); console.log('goc: ' + f); }
  catch (e) { db.exec('ROLLBACK'); console.error('goc HATA ' + f + ': ' + e.message); process.exit(1); }
}
// İlk açılış: en yeni haberler (Cloudflare'deki canlı siteden alınan herkese açık liste), yalnız tablo boşsa.
try {
  const bos = db.prepare('SELECT COUNT(*) AS n FROM news').get().n === 0;
  if (bos && fs.existsSync(ILK)) {
    const ins = db.prepare("INSERT OR IGNORE INTO news (news_id,title,summary,content,category,image,source_name,source_url,published_at,status,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)");
    const liste = JSON.parse(fs.readFileSync(ILK, 'utf8'));
    for (const n of liste) ins.run(n.newsId, n.title, n.summary, n.content, n.category, n.image, n.sourceName, n.sourceUrl, n.publishedAt, n.status || 'published', n.updatedAt || null);
    console.log('ilk haberler: ' + liste.length);
  }
} catch (e) { console.error('ilk haber aktarimi atlandi: ' + e.message); }

const conv = (v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v);
class Stmt {
  constructor(sql, args) { this.sql = sql; this.args = args || []; }
  bind(...a) { return new Stmt(this.sql, a.map(conv)); }
  _s() { return db.prepare(this.sql); }
  async first(col) { const r = this._s().get(...this.args); if (!r) return null; return col ? r[col] : { ...r }; }
  async all() { return { success: true, results: this._s().all(...this.args).map((r) => ({ ...r })), meta: {} }; }
  async run() { const r = this._s().run(...this.args); return { success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; }
  _sync() { const r = this._s(); return /^\s*(select|with|pragma)/i.test(this.sql) ? { success: true, results: r.all(...this.args) } : (r.run(...this.args), { success: true, meta: {} }); }
}
const D1 = {
  prepare: (sql) => new Stmt(sql),
  async batch(list) { db.exec('BEGIN'); try { const out = list.map((s) => s._sync()); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; } },
  async exec(sql) { db.exec(sql); return { count: 1 }; }
};

// ---------------- R2 karşılığı (disk) ----------------
const MEDYA = path.join(VERI, 'medya');
const anahtarYolu = (k) => { const s = String(k || ''); if (!/^[A-Za-z0-9._/-]{1,300}$/.test(s) || s.includes('..')) throw new Error('gecersiz_anahtar'); return path.join(MEDYA, s); };
const R2 = {
  async put(key, value, opts) {
    const p = anahtarYolu(key); fs.mkdirSync(path.dirname(p), { recursive: true });
    const buf = value instanceof Uint8Array ? Buffer.from(value) : Buffer.from(await new Response(value).arrayBuffer());
    fs.writeFileSync(p + '.yeni', buf); fs.renameSync(p + '.yeni', p);
    fs.writeFileSync(p + '.meta.json', JSON.stringify({ httpMetadata: (opts && opts.httpMetadata) || {}, customMetadata: (opts && opts.customMetadata) || {} }));
    return { key, size: buf.length };
  },
  async get(key, opts) {
    let p; try { p = anahtarYolu(key); } catch { return null; }
    if (!fs.existsSync(p)) return null;
    const size = fs.statSync(p).size; let meta = {}; try { meta = JSON.parse(fs.readFileSync(p + '.meta.json', 'utf8')); } catch {}
    let range = null; const h = opts && opts.range; const rh = h && typeof h.get === 'function' ? h.get('range') : null;
    const m = rh && /^bytes=(\d*)-(\d*)$/.exec(rh.trim());
    if (m && (m[1] || m[2])) {
      let s = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2])); let e = m[1] && m[2] ? Number(m[2]) : size - 1;
      if (s < size) { e = Math.min(e, size - 1); range = { offset: s, length: e - s + 1 }; }
    }
    const stream = fs.createReadStream(p, range ? { start: range.offset, end: range.offset + range.length - 1 } : {});
    const etag = '"' + crypto.createHash('sha1').update(key + size + fs.statSync(p).mtimeMs).digest('hex').slice(0, 16) + '"';
    return { key, size, range, httpEtag: etag, httpMetadata: meta.httpMetadata || {}, body: Readable.toWeb(stream),
      writeHttpMetadata(headers) { if (meta.httpMetadata && meta.httpMetadata.contentType) headers.set('content-type', meta.httpMetadata.contentType); } };
  },
  async delete(key) { try { const p = anahtarYolu(key); fs.rmSync(p, { force: true }); fs.rmSync(p + '.meta.json', { force: true }); } catch {} }
};

// ---------------- Pages Functions çalıştırıcı ----------------
const FN = path.join(fs.realpathSync(KOK), '_functions');
const modCache = new Map();
async function mod(rel) {
  const f = path.join(FN, rel);
  if (!f.startsWith(FN + path.sep) || !fs.existsSync(f)) return null;
  if (!modCache.has(f)) modCache.set(f, await import(pathToFileURL(f).href));
  return modCache.get(f);
}
const TUR = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.xml': 'application/xml' };
function statik(url) {
  // Yalnız haber sayfası (SEO uygulanacak HTML) için; diğer dosyaları Caddy sunar.
  let p = decodeURIComponent(url.pathname); if (p === '/ogrenci-haber' || p === '/ogrenci-haber/') p = '/ogrenci-haber.html';
  const f = path.join(KOK, p);
  if (!f.startsWith(fs.realpathSync(KOK)) && !f.startsWith(KOK)) return new Response('Not found', { status: 404 });
  if (!fs.existsSync(f) || !fs.statSync(f).isFile()) return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  return new Response(fs.readFileSync(f), { status: 200, headers: { 'content-type': TUR[path.extname(f)] || 'application/octet-stream' } });
}
async function calistir(request, env) {
  const url = new URL(request.url);
  const m = /^\/api\/([a-z0-9-]+)\/?$/.exec(url.pathname);
  const route = async (req) => {
    if (!m) return statik(new URL(req.url));
    const md = await mod('api/' + m[1] + '.js'); if (!md) return new Response(JSON.stringify({ ok: false, error: 'not_found' }), { status: 404, headers: { 'content-type': 'application/json' } });
    const meth = req.method.charAt(0) + req.method.slice(1).toLowerCase();
    const fn = md['onRequest' + meth] || md.onRequest || (req.method === 'HEAD' && md.onRequestGet);
    if (!fn) return new Response(JSON.stringify({ ok: false, error: 'method_not_allowed' }), { status: 405, headers: { 'content-type': 'application/json' } });
    return fn({ request: req, env, params: {}, waitUntil() {}, next: () => statik(new URL(req.url)), data: {} });
  };
  const mw = await mod('_middleware.js');
  if (mw && mw.onRequest) return mw.onRequest({ request, env, params: {}, waitUntil() {}, data: {}, next: (r) => route(r ? new Request(r, { body: request.body, duplex: 'half' }) : request) });
  return route(request);
}

const MAX_GOVDE = 120 * 1024 * 1024;
function webIstek(req, trustedHeaders) {
  const h = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (v != null && k !== 'host') h.set(k, Array.isArray(v) ? v.join(', ') : v);
  for (const [k, v] of Object.entries(trustedHeaders || {})) h.set(k, v);
  const hasBody = !['GET', 'HEAD'].includes(req.method);
  let size = 0; const body = hasBody ? Readable.toWeb(req.on('data', (c) => { size += c.length; if (size > MAX_GOVDE) req.destroy(); })) : undefined;
  return new Request(ORIGIN + req.url, { method: req.method, headers: h, body, duplex: hasBody ? 'half' : undefined });
}
async function yaz(res, response) {
  const headers = {}; response.headers.forEach((v, k) => { headers[k] = v; });
  res.writeHead(response.status, headers);
  if (!response.body) return res.end();
  Readable.fromWeb(response.body).on('error', () => res.destroy()).pipe(res);
}

// Herkese açık: yalnız bu uçlar/yöntemler. Yönetim uçları (news POST, news-admin, site-admin, medya PUT) BURADA YOK.
const ACIK = {
  '/api/news': ['GET', 'HEAD'], '/api/site-config': ['GET', 'HEAD'], '/api/site-media': ['GET', 'HEAD'],
  '/api/page-view': ['POST'], '/api/destek-hatlari': ['GET', 'HEAD'],
  '/ogrenci-haber': ['GET', 'HEAD'], '/ogrenci-haber/': ['GET', 'HEAD'], '/ogrenci-haber.html': ['GET', 'HEAD']
};
const acikEnv = { DB: D1, MEDIA: R2 }; // gizli anahtar YOK → yönetim kodu çağrılsa bile reddeder
http.createServer(async (req, res) => {
  try {
    const p = (req.url || '').split('?')[0];
    if (!(ACIK[p] || []).includes(req.method)) { res.writeHead(404, { 'content-type': 'application/json', 'cache-control': 'no-store' }); return res.end('{"ok":false,"error":"not_found"}'); }
    const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    await yaz(res, await calistir(webIstek(req, { 'cf-connecting-ip': ip }), acikEnv));
  } catch (e) { if (!res.headersSent) { res.writeHead(500, { 'content-type': 'application/json' }); res.end('{"ok":false,"error":"sunucu_hatasi"}'); } }
}).listen(PUB_PORT, '127.0.0.1');

// Yönetim: servisin kendi ürettiği tek kullanımlık anahtar; köprüden gelen her isteğe servis ekler.
const IC = crypto.randomBytes(32).toString('hex');
const yonEnv = { DB: D1, MEDIA: R2, OH_PUBLISH_SECRET: IC, OH_ADMIN_SECRET: IC };
http.createServer(async (req, res) => {
  try {
    await yaz(res, await calistir(webIstek(req, { 'x-oh-publish-secret': IC, 'x-oh-admin-secret': IC, 'cf-connecting-ip': 'yonetim' }), yonEnv));
  } catch (e) { if (!res.headersSent) { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: 'sunucu_hatasi', detay: String(e.message).slice(0, 200) })); } }
}).listen(ADM_PORT, '127.0.0.1');

console.log('haber servisi hazir: ' + PUB_PORT + ' / yonetim ' + ADM_PORT + ' — ' + db.prepare('SELECT COUNT(*) AS n FROM news').get().n + ' haber');
