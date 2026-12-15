#!/usr/bin/env node
// Hantan site güncelleyici (sunucuda 2 dakikada bir çalışır).
// GitHub'daki gizli depodan YALNIZ OKUMA yetkili anahtarla yeniliği çeker, derler,
// sorunsuzsa siteyi tek hamlede yeni sürüme geçirir. Hata olursa eski sürüm yayında kalır.
// Sitenin _headers dosyasındaki güvenlik başlıkları (Cloudflare biçimi) Caddy'ye çevrilir.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const CONF = process.env.HANTAN_SITELER || '/etc/hantan/siteler.conf';
const ROOT = process.env.HANTAN_SITE_KOK || '/srv/siteler';
const CADDY_DIR = process.env.HANTAN_CADDY_DIR || '/etc/caddy/siteler';
const SSH_DIR = process.env.HANTAN_SSH_DIR || '/home/deploy/.ssh';
const REMOTE = process.env.HANTAN_REMOTE || 'git@github.com:'; // testte yerel klasör verilir
const RELOAD = process.env.HANTAN_CADDY_RELOAD !== '0';
const KEEP = 5;

const log = (m) => console.log(new Date().toISOString() + ' ' + m);
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10 * 60 * 1000, ...opts });

export function readSites(file) {
  return fs.readFileSync(file, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((l) => {
    const [name, repo, build, out, domains] = l.split('|').map((x) => x.trim());
    if (!/^[a-z0-9-]+$/.test(name) || !(repo === '-' || /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo))) throw new Error('geçersiz satır: ' + l);
    return { name, repo: repo === '-' ? '' : repo, build: build === '-' ? '' : build, out: out === '.' ? '' : out, domains: domains.split(',').map((d) => d.trim()).filter(Boolean) };
  });
}

const q = (v) => '"' + String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';

// Cloudflare _headers → Caddy header yönergeleri
export function headersToCaddy(text) {
  const rules = []; let cur = null;
  for (const raw of String(text || '').split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    if (!/^\s/.test(raw)) { cur = { path: raw.trim(), headers: [] }; rules.push(cur); continue; }
    const m = raw.trim().match(/^([A-Za-z0-9-]+)\s*:\s*(.*)$/);
    if (cur && m && !/^!/.test(m[1])) cur.headers.push([m[1], m[2]]);
  }
  const out = [];
  rules.forEach((r, i) => {
    if (!r.headers.length || !/^\/[A-Za-z0-9_.\-/*]*$/.test(r.path)) return;
    const matcher = r.path === '/*' ? '' : '@h' + i + ' ';
    if (matcher) out.push('@h' + i + ' path ' + r.path);
    out.push('header ' + matcher + '{');
    r.headers.forEach(([k, v]) => out.push('\t' + k + ' ' + q(v)));
    out.push('}');
  });
  return out.join('\n') + '\n';
}

// Cloudflare _redirects → Caddy (yalnız basit tam eşleşmeler; diğerleri atlanır ve günlüğe yazılır)
export function redirectsToCaddy(text) {
  const out = []; const skipped = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const l = raw.trim(); if (!l || l.startsWith('#')) continue;
    const [from, to, code] = l.split(/\s+/);
    if (/^\/[A-Za-z0-9_.\-/]*$/.test(from || '') && to && !/[*:]/.test(from) && /^(\/|https:\/\/)[^\s"]*$/.test(to) && (!code || /^30[1278]$/.test(code))) {
      out.push('redir ' + from + ' ' + to + ' ' + (code || '301'));
    } else if (code === '200' && /^\/[A-Za-z0-9_.\-/]*$/.test(from || '') && /^\/[A-Za-z0-9_.\-/]*$/.test(to || '')) {
      out.push('rewrite ' + from + ' ' + to); // site içi yeniden yazma (adres değişmez)
    } else skipped.push(l);
  }
  return { caddy: out.join('\n') + (out.length ? '\n' : ''), skipped };
}

export function siteBlock(site, current) {
  // "eski.alan>yeni.alan" biçimindeki girişler yalnız kalıcı yönlendirme bloğu üretir (ör. ogrencikart.net → www).
  const redirects = site.domains.filter((d) => d.includes('>')).map((d) => d.split('>').map((x) => x.trim()));
  const hosts = site.domains.filter((d) => !d.includes('>'));
  const redirBlocks = redirects.map(([from, to]) => from + ' {\n\theader -Server\n\tredir https://' + to + '{uri} 301\n}\n').join('');
  return redirBlocks + [
    hosts.join(', ') + ' {',
    '\troot * ' + current,
    '\tencode zstd gzip',
    '\timport ' + path.join(current, '.caddy-basliklar'),
    '\timport ' + path.join(current, '.caddy-yonlendirme'),
    '\timport ' + path.join(current, '.caddy-ozel'),
    '\timport /etc/hantan/ozel/' + site.name + '.caddy',
    '\t@gizli path /.git/* /.env* /.dev.vars* /node_modules/* /.caddy-* /_headers /_redirects /_sunucu.caddy /_functions/*',
    '\t@nokta {',
    '\t\tpath_regexp ^/\\.',
    '\t\tnot path /.well-known/*',
    '\t}',
    '\trespond @nokta 404',
    '\theader -Server',
    '\trespond @gizli 404',
    '\ttry_files {path} {path}.html {path}/index.html',
    '\tfile_server',
    '\thandle_errors {',
    '\t\trewrite * /404.html',
    '\t\tfile_server',
    '\t}',
    '\tlog {',
    '\t\toutput file /var/log/caddy/' + site.name + '.log {',
    '\t\t\troll_size 20MiB',
    '\t\t\troll_keep 5',
    '\t\t}',
    '\t}',
    '}',
    ''
  ].join('\n');
}

export function updateSite(site) {
  const base = path.join(ROOT, site.name);
  const src = path.join(base, 'kaynak');
  const releases = path.join(base, 'surumler');
  const current = path.join(base, 'current');
  fs.mkdirSync(releases, { recursive: true });
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  if (REMOTE.startsWith('git@')) env.GIT_SSH_COMMAND = 'ssh -i ' + path.join(SSH_DIR, 'deploy_' + site.name) + ' -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes';
  const url = REMOTE.startsWith('git@') ? REMOTE + site.repo + '.git' : path.join(REMOTE, site.repo);
  if (!fs.existsSync(path.join(src, '.git'))) run('git', ['clone', '--depth', '1', '--branch', 'main', url, src], { env });
  else run('git', ['fetch', '--depth', '1', 'origin', 'main'], { cwd: src, env });
  const head = run('git', ['rev-parse', 'origin/main'], { cwd: src }).trim();
  const live = fs.existsSync(current) ? path.basename(fs.realpathSync(current)) : '';
  if (live === head) {
    // Kod aynı ama alan adları (siteler.conf) değişmiş olabilir: Caddy ayarını eşitle
    const conf0 = path.join(CADDY_DIR, site.name + '.caddy');
    const want = siteBlock(site, current);
    if (RELOAD && (!fs.existsSync(conf0) || fs.readFileSync(conf0, 'utf8') !== want)) {
      const prev0 = fs.existsSync(conf0) ? fs.readFileSync(conf0, 'utf8') : null;
      fs.writeFileSync(conf0, want);
      try { run('caddy', ['adapt', '--config', '/etc/caddy/Caddyfile', '--adapter', 'caddyfile']); run('sudo', ['-n', '/usr/bin/systemctl', 'reload', 'caddy']); log(site.name + ': alan adları güncellendi: ' + site.domains.join(', ')); }
      catch (e) { if (prev0 !== null) fs.writeFileSync(conf0, prev0); throw new Error('alan adı güncellemesi başarısız: ' + String(e.stderr || e.message).slice(0, 300)); }
    }
    return { site: site.name, changed: false, commit: head.slice(0, 7) };
  }
  run('git', ['reset', '-q', '--hard', head], { cwd: src });
  const work = path.join(releases, '.hazirlik-' + head);
  fs.rmSync(work, { recursive: true, force: true });
  fs.cpSync(src, work, { recursive: true, filter: (p) => path.basename(p) !== '.git' });
  if (site.build) { const [cmd, ...args] = site.build.split(/\s+/); run(cmd, args, { cwd: work }); }
  const outDir = site.out ? path.join(work, site.out) : work;
  if (!fs.existsSync(path.join(outDir, 'index.html'))) throw new Error('derleme çıktısında index.html yok');
  publishRelease(site, base, outDir, head, live);
  fs.rmSync(work, { recursive: true, force: true });
  return { site: site.name, changed: true, commit: head.slice(0, 7) };
}

// Hazır (derlenmiş) bir klasörü sürüm olarak yayına alır: başlık/yönlendirme dosyaları, tek hamlede geçiş,
// Caddy ayarı + yeniden yükleme (hata olursa eski sürüme döner), eski sürüm temizliği.
export function publishRelease(site, base, readyDir, head, live) {
  const releases = path.join(base, 'surumler');
  const current = path.join(base, 'current');
  const release = path.join(releases, head);
  fs.rmSync(release, { recursive: true, force: true });
  fs.renameSync(readyDir, release);
  const headersFile = path.join(release, '_headers');
  fs.writeFileSync(path.join(release, '.caddy-basliklar'), headersToCaddy(fs.existsSync(headersFile) ? fs.readFileSync(headersFile, 'utf8') : ''));
  const redirectsFile = path.join(release, '_redirects');
  const red = redirectsToCaddy(fs.existsSync(redirectsFile) ? fs.readFileSync(redirectsFile, 'utf8') : '');
  fs.writeFileSync(path.join(release, '.caddy-yonlendirme'), red.caddy || '# yok\n');
  // Siteye özel sunucu kuralları (ör. Portal'ın eski Cloudflare worker kuralları, anket API yönlendirmesi)
  const ozel = path.join(release, '_sunucu.caddy');
  fs.writeFileSync(path.join(release, '.caddy-ozel'), fs.existsSync(ozel) ? fs.readFileSync(ozel, 'utf8') : '# yok\n');
  if (red.skipped.length) log(site.name + ': çevrilemeyen yönlendirmeler: ' + red.skipped.join(' | '));
  // Yeni sürüme geç (önce geçici bağlantı, sonra tek hamlede yer değiştir)
  const tmpLink = current + '.yeni';
  fs.rmSync(tmpLink, { force: true }); fs.symlinkSync(release, tmpLink); fs.renameSync(tmpLink, current);
  fs.mkdirSync(CADDY_DIR, { recursive: true });
  const conf = path.join(CADDY_DIR, site.name + '.caddy');
  const prevConf = fs.existsSync(conf) ? fs.readFileSync(conf, 'utf8') : null;
  fs.writeFileSync(conf, siteBlock(site, current));
  if (RELOAD) {
    // Yalnız sözdizimi denetimi (adapt): deploy kullanıcısı Caddy'nin log dosyalarını açamaz; asıl doğrulamayı
    // root olarak çalışan 'systemctl reload caddy' yapar — başarısız olursa Caddy eski ayarla devam eder.
    try { run('caddy', ['adapt', '--config', '/etc/caddy/Caddyfile', '--adapter', 'caddyfile']); run('sudo', ['-n', '/usr/bin/systemctl', 'reload', 'caddy']); }
    catch (e) {
      // Yapılandırma bozuksa eski sürüme dön
      if (live) { fs.symlinkSync(path.join(releases, live), tmpLink); fs.renameSync(tmpLink, current); }
      if (prevConf !== null) fs.writeFileSync(conf, prevConf); else fs.rmSync(conf, { force: true });
      throw new Error('caddy doğrulaması başarısız, eski sürüm yayında: ' + String(e.stderr || e.message).slice(0, 300));
    }
  }
  // Eski sürümleri temizle (son 5 kalır)
  const all = fs.readdirSync(releases).filter((d) => !d.startsWith('.')).map((d) => ({ d, t: fs.statSync(path.join(releases, d)).mtimeMs })).sort((a, b) => b.t - a.t);
  all.slice(KEEP).forEach(({ d }) => { if (d !== head) fs.rmSync(path.join(releases, d), { recursive: true, force: true }); });
}

// Merkez'den doğrudan yükleme: hantan-al betiği arşivi açar, bu fonksiyon yayına alır (GitHub'a gerek yok).
export function publishLocal(site, dir) {
  const base = path.join(ROOT, site.name);
  const releases = path.join(base, 'surumler');
  const current = path.join(base, 'current');
  fs.mkdirSync(releases, { recursive: true });
  if (!fs.existsSync(path.join(dir, 'index.html'))) throw new Error('yüklenen pakette index.html yok');
  const live = fs.existsSync(current) ? path.basename(fs.realpathSync(current)) : '';
  const id = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14) + '-yerel';
  publishRelease(site, base, dir, id, live);
  return id;
}

if (import.meta.url === 'file://' + process.argv[1] && process.argv[2] === '--esitle') {
  // siteler.conf'taki alan adı değişikliklerini, yayındaki sürüme dokunmadan Caddy'ye uygular (kur.sh çağırır).
  let failed = 0;
  for (const site of readSites(CONF)) {
    const current = path.join(ROOT, site.name, 'current');
    if (!fs.existsSync(current)) continue;
    const conf = path.join(CADDY_DIR, site.name + '.caddy');
    const want = siteBlock(site, current);
    if (fs.existsSync(conf) && fs.readFileSync(conf, 'utf8') === want) continue;
    if (!fs.existsSync(path.join(current, '.caddy-ozel'))) fs.writeFileSync(path.join(fs.realpathSync(current), '.caddy-ozel'), '# yok\n');
    const prev = fs.existsSync(conf) ? fs.readFileSync(conf, 'utf8') : null;
    fs.writeFileSync(conf, want);
    try { run('caddy', ['adapt', '--config', '/etc/caddy/Caddyfile', '--adapter', 'caddyfile']); if (RELOAD) run('sudo', ['-n', '/usr/bin/systemctl', 'reload', 'caddy']); log(site.name + ': alan adları: ' + site.domains.join(', ')); }
    catch (e) { failed++; if (prev !== null) fs.writeFileSync(conf, prev); else fs.rmSync(conf, { force: true }); log(site.name + ': HATA alan adı eşitleme ' + String(e.stderr || e.message).slice(0, 300)); }
  }
  process.exit(failed ? 1 : 0);
} else if (import.meta.url === 'file://' + process.argv[1] && process.argv[2] === '--yerel') {
  const site = readSites(CONF).find((x) => x.name === process.argv[3]);
  if (!site) { log('bilinmeyen site: ' + process.argv[3]); process.exit(2); }
  try { const id = publishLocal(site, process.argv[4]); log(site.name + ': yerelden yüklenen sürüm yayında ' + id); console.log('YAYINDA https://' + site.domains[0]); process.exit(0); }
  catch (e) { log(site.name + ': HATA ' + String(e.message).slice(0, 500)); process.exit(1); }
} else if (import.meta.url === 'file://' + process.argv[1]) {
  let failed = 0;
  for (const site of readSites(CONF)) {
    if (!site.repo) continue; // GitHub'ı olmayan site (yalnız Merkez'den yüklenir)
    try { const r = updateSite(site); if (r.changed) log(site.name + ': yeni sürüm yayında ' + r.commit); }
    catch (e) { failed++; log(site.name + ': HATA ' + String(e.message).slice(0, 500)); }
  }
  process.exit(failed ? 1 : 0);
}
