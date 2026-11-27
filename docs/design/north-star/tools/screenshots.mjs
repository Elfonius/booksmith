#!/usr/bin/env node
// screenshots.mjs — North Star prototype screenshot matrix runner.
// Playwright-core (repo devDependency) + local chrome-headless-shell (resolved by scripts/lib/browser.mjs; no Edge).
// For each combination index.html?view=&theme=&lang=&rt= is opened via file://, and a PNG is written once fonts have loaded
// (document.fonts.ready) and two frames have passed. Default: animation off
// (prefers-reduced-motion: reduce); --motion leaves it on.
// Report (<out>/matrix-report.json): per page, console error/warning counts, external request list, failed requests.
// Exit: 0 clean · 1 external request or console error · 2 usage/root/browser/playwright error.
import { mkdirSync, existsSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launchHeadless } from '../../../../scripts/lib/browser.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = resolve(here, '..');
const DEFAULTS = {
  views: ['library', 'reader', 'notebook'],
  themes: ['smithy-day', 'smithy-night', 'minimal-light', 'minimal-dark'],
  langs: ['tr', 'en'],
  rt: [],
  scale: [1],
  size: '1440x900',
};

const USAGE = `Kullanım: node screenshots.mjs [seçenekler]
  --views   a,b,...   görünümler (varsayılan: ${DEFAULTS.views.join(',')})
  --themes  a,b,...   uygulama temaları (varsayılan: ${DEFAULTS.themes.join(',')})
  --langs   tr,en     diller (varsayılan: tr,en)
  --rt      a,b,...   okuma temaları (opsiyonel; verilmezse URL'de rt yok)
  --scale   1,1.25    ekran ölçeği (varsayılan: 1); viewport = size/ölçek, deviceScaleFactor = ölçek
  --size    WxH       hedef boyut (varsayılan: ${DEFAULTS.size})
  --out     <dizin>   çıktı (varsayılan: <root>/screenshots)
  --only    <desen>   yalnız çıktı adı bu desene uyanlar (* joker)
  --root    <dizin>   north-star kökü (varsayılan: docs/design/north-star)
  --motion            animasyonları açık bırak (varsayılan kapalı)
  --pw      <dizin>   kullanımdan kaldırıldı, yok sayılır (playwright-core repo devDependency olarak gelir)
  --help
Çıktı adı: <view>-<theme>-<lang>[-<rt>]-<100|125>.png`;

// ---------- arguments ----------
const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  console.log(USAGE);
  process.exit(0);
}
const flags = new Set(['--motion']);
const opts = {};
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (!a.startsWith('--')) {
    console.error(`bilinmeyen argüman: ${a}\n\n${USAGE}`);
    process.exit(2);
  }
  if (flags.has(a)) {
    opts[a.slice(2)] = true;
    continue;
  }
  const v = argv[++i];
  if (v === undefined || v.startsWith('--')) {
    console.error(`${a} bir değer ister`);
    process.exit(2);
  }
  opts[a.slice(2)] = v;
}
const list = (s, fallback) => (s === undefined ? fallback : s.split(',').map((x) => x.trim()).filter(Boolean));
const root = opts.root ? resolve(opts.root) : DEFAULT_ROOT;
const outDir = opts.out ? resolve(opts.out) : join(root, 'screenshots');
const views = list(opts.views, DEFAULTS.views);
const themes = list(opts.themes, DEFAULTS.themes);
const langs = list(opts.langs, DEFAULTS.langs);
const rts = list(opts.rt, DEFAULTS.rt);
const scales = list(opts.scale, DEFAULTS.scale.map(String)).map(Number);
const sizeMatch = /^(\d+)x(\d+)$/.exec(opts.size ?? DEFAULTS.size);
const only = opts.only ? new RegExp(`^${opts.only.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`) : null;
const motion = Boolean(opts.motion);
if (opts.pw || process.env.BS_PW) {
  console.error('--pw ve BS_PW yok sayılır: playwright-core repo devDependency olarak gelir.');
}
const relOf = (p) => relative(process.cwd(), p).split(sep).join('/') || '.';

if (!sizeMatch) {
  console.error(`--size WxH biçiminde olmalı: ${opts.size}`);
  process.exit(2);
}
if (scales.some((s) => !(s > 0 && s <= 4))) {
  console.error(`--scale değerleri 0 ile 4 arasında olmalı: ${opts.scale}`);
  process.exit(2);
}
const [W, H] = [Number(sizeMatch[1]), Number(sizeMatch[2])];

const indexPath = join(root, 'index.html');
if (!existsSync(indexPath)) {
  console.error(`index.html bulunamadı: ${relOf(indexPath)} — north-star prototipi henüz yok ya da --root yanlış`);
  process.exit(2);
}

// ---------- browser: scripts/lib/browser.mjs (version is not pinned; no Edge) ----------

// ---------- matrix ----------
const combos = [];
for (const view of views) for (const theme of themes) for (const lang of langs) {
  for (const scale of scales) {
    const targets = rts.length ? rts : [null];
    for (const rt of targets) {
      const pct = Math.round(scale * 100);
      const name = `${view}-${theme}-${lang}${rt ? `-${rt}` : ''}-${pct}.png`;
      if (only && !only.test(name)) continue;
      combos.push({ view, theme, lang, rt, scale, pct, name });
    }
  }
}
if (combos.length === 0) {
  console.log('seçili kombinasyon yok (--only veya listeler boş) — exit 0');
  process.exit(0);
}

const report = { pages: [], totals: { pages: 0, consoleErrors: 0, consoleWarnings: 0, externalRequests: 0, failedRequests: 0 } };
const FILE_OK = (url) => url.startsWith('file:') || url.startsWith('data:') || url.startsWith('blob:') || url === 'about:blank';

let browser = null;
try {
  mkdirSync(outDir, { recursive: true });
  browser = await launchHeadless({ scrollbars: 'hide' });

  for (const c of combos) {
    const vw = Math.round(W / c.scale);
    const vh = Math.round(H / c.scale);
    const context = await browser.newContext({
      viewport: { width: vw, height: vh },
      deviceScaleFactor: c.scale,
      reducedMotion: motion ? 'no-preference' : 'reduce',
      locale: c.lang === 'tr' ? 'tr-TR' : 'en-US',
    });
    const page = await context.newPage();
    const entry = { file: c.name, view: c.view, theme: c.theme, lang: c.lang, rt: c.rt, scale: c.scale, consoleErrors: [], consoleWarnings: 0, externalRequests: [], failedRequests: [] };
    page.on('console', (msg) => {
      if (msg.type() === 'error') entry.consoleErrors.push(msg.text().slice(0, 200));
      else if (msg.type() === 'warning') entry.consoleWarnings++;
    });
    page.on('pageerror', (err) => entry.consoleErrors.push(`pageerror: ${String(err.message ?? err).slice(0, 200)}`));
    page.on('request', (req) => {
      if (!FILE_OK(req.url())) entry.externalRequests.push(req.url().slice(0, 200));
    });
    page.on('requestfailed', (req) => {
      if (FILE_OK(req.url())) entry.failedRequests.push(req.url().slice(-120));
    });

    const q = new URLSearchParams({ view: c.view, theme: c.theme, lang: c.lang });
    if (c.rt) q.set('rt', c.rt);
    const url = `${pathToFileURL(indexPath).href}?${q.toString()}`;
    await page.goto(url, { waitUntil: 'load', timeout: 15000 });
    await page.evaluate(() => document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))));
    await page.screenshot({ path: join(outDir, c.name), fullPage: false });
    await context.close();

    report.pages.push(entry);
    report.totals.pages++;
    report.totals.consoleErrors += entry.consoleErrors.length;
    report.totals.consoleWarnings += entry.consoleWarnings;
    report.totals.externalRequests += entry.externalRequests.length;
    report.totals.failedRequests += entry.failedRequests.length;
    console.log(`${c.name.padEnd(44)} konsol-hata ${String(entry.consoleErrors.length).padStart(2)}  uyarı ${String(entry.consoleWarnings).padStart(2)}  dış-istek ${entry.externalRequests.length}`);
  }
} catch (e) {
  console.error(`ekran görüntüsü hatası: ${e.message}`);
  if (browser) await browser.close().catch(() => {});
  process.exit(2);
}
await browser.close();

const reportPath = join(outDir, 'matrix-report.json');
writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
const t = report.totals;
const bad = t.externalRequests > 0 || t.consoleErrors > 0;
console.log('');
console.log(`Özet: ${t.pages} sayfa · konsol hata ${t.consoleErrors} · uyarı ${t.consoleWarnings} · dış istek ${t.externalRequests} · başarısız istek ${t.failedRequests}`);
console.log(`Rapor: ${relOf(reportPath)}`);
console.log(bad ? 'Sonuç: dış istek ya da konsol hatası var — exit 1' : 'Sonuç: temiz — exit 0');
process.exit(bad ? 1 : 0);
