#!/usr/bin/env node
// ÖğrenciKart anket servisi (Türkiye sunucusu). Cloudflare "ogrenci-anket-worker"ın birebir karşılığı:
//   Herkese açık (Caddy üzerinden www.ogrencikart.net/anket-api/*):  POST /api/submit, POST /api/status
//   Yalnız sunucu içi (127.0.0.1:8602, internete kapalı):          POST /yonetim  {op: results|flag}
// Veri: /var/lib/hantan-anket (yalnız bu servisin kullanıcısı). Ham jeton / parmak izi / IP HİÇ saklanmaz.
// "Bir telefon, bir anket" kilidi ve işaretleme kuralları eski Worker ile aynıdır.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DIR = process.env.ANKET_VERI || '/var/lib/hantan-anket';
const PUB_PORT = Number(process.env.ANKET_PORT || 8601);
const ADM_PORT = Number(process.env.ANKET_YONETIM_PORT || 8602);
const GUARD_SALT = 'okai-anket-guard-v1'; // eski kayıtlarla uyum için aynı tuz
const FP_WINDOW_MS = 60 * 60 * 1000;
const WINDOW_MS = 10 * 60 * 1000;
const LIMITS = { submit: 100, test: 10 };
const MAX_BODY = 32 * 1024;

fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
const F = { responses: path.join(DIR, 'cevaplar.jsonl'), guard: path.join(DIR, 'kilit.jsonl'), flags: path.join(DIR, 'isaretler.json') };
const sha = (t) => crypto.createHash('sha256').update(t).digest('hex');
const now = () => new Date().toISOString().replace('T', ' ').slice(0, 19); // D1 datetime('now') biçimi

// --- durum (tek süreç; yazmalar sıralı) ---
const readLines = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
const responses = readLines(F.responses);
const guard = readLines(F.guard);
let flags = {}; try { flags = JSON.parse(fs.readFileSync(F.flags, 'utf8')); } catch { flags = {}; }
let nextId = responses.reduce((m, r) => Math.max(m, r.id), 0) + 1;
const tokenSet = new Set(guard.map((g) => g.survey_id + '|' + g.token_hash));
const append = (f, o) => fs.appendFileSync(f, JSON.stringify(o) + '\n', { mode: 0o600 });
const saveFlags = () => { const t = F.flags + '.yeni'; fs.writeFileSync(t, JSON.stringify(flags), { mode: 0o600 }); fs.renameSync(t, F.flags); };
const flagOf = (r) => (Object.prototype.hasOwnProperty.call(flags, r.id) ? flags[r.id] : r.flag) || null;

function addResponse(surveyId, answers, flag) {
  const r = { id: nextId++, survey_id: surveyId, answers: JSON.stringify(answers), created_at: now(), flag };
  append(F.responses, r); responses.push(r); return r;
}

// --- hız sınırı (IP yalnız bellekte, özetlenmiş) ---
const counters = new Map();
function limited(ip, kind) {
  const k = kind + ':' + sha('rl|' + ip).slice(0, 24); const t = Date.now(); const row = counters.get(k);
  if (!row || t - row.start > WINDOW_MS) { counters.set(k, { start: t, count: 1 }); return false; }
  if (row.count >= LIMITS[kind]) return true; row.count++; return false;
}
setInterval(() => { const t = Date.now(); for (const [k, v] of counters) if (t - v.start > WINDOW_MS) counters.delete(k); }, WINDOW_MS).unref();

const HDR = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const send = (res, code, obj) => { res.writeHead(code, HDR); res.end(JSON.stringify(obj)); };
const clean = (s, max) => String(s || '').trim().slice(0, max || 100);
function body(req) {
  return new Promise((resolve) => {
    let size = 0; const parts = [];
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { resolve({ tooLarge: true }); req.destroy(); } else parts.push(c); });
    req.on('end', () => { try { resolve({ body: JSON.parse(Buffer.concat(parts).toString('utf8')) }); } catch { resolve({ body: null }); } });
    req.on('error', () => resolve({ body: null }));
  });
}

async function submit(req, res, ip) {
  const p = await body(req); if (p.tooLarge) return send(res, 413, { ok: false, error: 'istek_cok_buyuk' });
  const b = p.body; if (!b) return send(res, 400, { ok: false, error: 'gecersiz_istek' });
  if (limited(ip, b.test === true ? 'test' : 'submit')) return send(res, 429, { ok: false, error: 'cok_fazla_istek' });
  const answers = b.answers && typeof b.answers === 'object' ? b.answers : null;
  if (!answers) return send(res, 400, { ok: false, error: 'cevap_yok' });
  const surveyId = clean(b.surveyId || 'default', 100);
  if (b.test === true) { addResponse(surveyId, answers, 'test'); return send(res, 200, { ok: true, test: true }); }
  const token = clean(b.deviceToken, 100); const fp = clean(b.fp, 128);
  if (token.length < 16) { addResponse(surveyId, answers, 'jetonsuz'); return send(res, 200, { ok: true, flagged: true }); }
  const tokenHash = sha(GUARD_SALT + '|t|' + surveyId + '|' + token);
  const fpHash = fp ? sha(GUARD_SALT + '|f|' + surveyId + '|' + fp) : null;
  if (tokenSet.has(surveyId + '|' + tokenHash)) return send(res, 409, { ok: false, error: 'zaten_yanitlandi' });
  let flag = null;
  if (fpHash) { const since = Date.now() - FP_WINDOW_MS; if (guard.some((g) => g.survey_id === surveyId && g.fp_hash === fpHash && Date.parse(g.created_at.replace(' ', 'T') + 'Z') >= since)) flag = 'olasi_tekrar'; }
  const g = { survey_id: surveyId, token_hash: tokenHash, fp_hash: fpHash, created_at: now() };
  append(F.guard, g); guard.push(g); tokenSet.add(surveyId + '|' + tokenHash);
  addResponse(surveyId, answers, flag);
  return send(res, 200, { ok: true });
}
async function status(req, res) {
  const p = await body(req); if (p.tooLarge) return send(res, 413, { ok: false, error: 'istek_cok_buyuk' });
  const b = p.body; if (!b) return send(res, 400, { ok: false, error: 'gecersiz_istek' });
  const token = clean(b.deviceToken, 100);
  const ids = (Array.isArray(b.surveyIds) ? b.surveyIds : []).map((s) => clean(s, 100)).filter(Boolean).slice(0, 50);
  if (token.length < 16 || !ids.length) return send(res, 200, { ok: true, answered: [] });
  return send(res, 200, { ok: true, answered: ids.filter((id) => tokenSet.has(id + '|' + sha(GUARD_SALT + '|t|' + id + '|' + token))) });
}

// Herkese açık sunucu: yalnız iki uç. Caddy /anket-api önekini kaldırıp buraya iletir.
http.createServer((req, res) => {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const u = (req.url || '').split('?')[0];
  if (req.method === 'POST' && u === '/api/submit') return submit(req, res, ip).catch(() => send(res, 500, { ok: false, error: 'sunucu_hatasi' }));
  if (req.method === 'POST' && u === '/api/status') return status(req, res).catch(() => send(res, 500, { ok: false, error: 'sunucu_hatasi' }));
  send(res, 404, { ok: false, error: 'bulunamadi' });
}).listen(PUB_PORT, '127.0.0.1');

// Yönetim: yalnız 127.0.0.1 (Caddy buraya hiç yönlendirmez). anket-yonetim betiği (kilitli SSH anahtarı) kullanır.
http.createServer(async (req, res) => {
  if (req.method !== 'POST' || (req.url || '') !== '/yonetim') return send(res, 404, { ok: false });
  const p = await body(req); const b = p.body || {};
  if (b.op === 'results') {
    const sid = b.surveyId ? clean(b.surveyId, 100) : '';
    const rows = responses.filter((r) => !sid || r.survey_id === sid).slice().sort((a, c) => c.id - a.id).slice(0, 5000)
      .map((r) => ({ id: r.id, surveyId: r.survey_id, createdAt: r.created_at, flag: flagOf(r), answers: (() => { try { return JSON.parse(r.answers); } catch { return r.answers; } })() }));
    return send(res, 200, { ok: true, count: rows.length, rows });
  }
  if (b.op === 'flag') {
    const ids = (Array.isArray(b.ids) ? b.ids : []).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 500);
    const flag = b.flag === 'test' ? 'test' : null;
    for (const id of ids) flags[id] = flag; if (ids.length) saveFlags();
    return send(res, 200, { ok: true, updated: ids.length });
  }
  if (b.op === 'import' && Array.isArray(b.rows) && responses.length === 0) {
    // Tek seferlik: Cloudflare'deki eski cevapları aynı id/tarih/işaretle aktarır (yalnız veri boşken).
    const rows = b.rows.filter((r) => Number.isInteger(r.id) && r.surveyId && r.answers).sort((a, c) => a.id - c.id);
    for (const r of rows) { const o = { id: r.id, survey_id: clean(r.surveyId, 100), answers: JSON.stringify(r.answers), created_at: clean(r.createdAt, 19), flag: r.flag || null }; append(F.responses, o); responses.push(o); }
    nextId = responses.reduce((m, r) => Math.max(m, r.id), 0) + 1;
    return send(res, 200, { ok: true, imported: rows.length });
  }
  send(res, 400, { ok: false, error: 'gecersiz_islem' });
}).listen(ADM_PORT, '127.0.0.1');
console.log('anket servisi hazir: ' + PUB_PORT + ' / yonetim ' + ADM_PORT + ' (' + responses.length + ' cevap)');
