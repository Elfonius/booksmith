// Screenshot matrix (Collections, Statistics, Settings, First launch). Usage: node tools/misc-matrix.mjs [filter]
// 125% = viewport 1152×720 + deviceScaleFactor 1.25 (PNG 1440×900); 100% = 1440×900; narrow = 1100×700.
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import { launchHeadless } from '../../../../scripts/lib/browser.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));

const out = path.join(here, '..', 'screenshots'); fs.mkdirSync(out, { recursive: true });
const T = ['smithy-night', 'smithy-day', 'minimal-light', 'minimal-dark'], S = { 100: [1440, 900, 1], 125: [1152, 720, 1.25], narrow: [1100, 700, 1] };
const J = [];
const add = (name, q, sc = 100, act) => J.push([name, q, ...S[sc], act]);
const suf = (th, lang, sc) => `${th}-${lang}-${sc}`;
for (const th of T) {
  add(`collections-${suf(th, 'en', 100)}`, `view=collections&c=sea&theme=${th}&lang=en`);
  add(`stats-${suf(th, 'en', 100)}`, `view=stats&theme=${th}&lang=en`);
  add(`settings-appearance-${suf(th, 'en', 100)}`, `view=settings&tab=appearance&theme=${th}&lang=en`);
  add(`onboarding-1-${suf(th, 'en', 100)}`, `view=onboarding&step=1&theme=${th}&lang=en`);
}
for (const th of ['smithy-night', 'minimal-light']) {
  for (const v of ['collections&c=sea', 'stats', 'settings&tab=appearance', 'onboarding&step=1']) add(`${v.split('&')[0]}${v.includes('tab') ? '-appearance' : v.includes('step') ? '-1' : ''}-${suf(th, 'en', 125)}`, `view=${v}&theme=${th}&lang=en`, 125);
  for (const tab of ['language', 'reading', 'library', 'data', 'a11y', 'about']) add(`settings-${tab}-${suf(th, 'en', 100)}`, `view=settings&tab=${tab}&theme=${th}&lang=en`);
  for (const [n, q] of [['collections-smart', 'c=unfinished'], ['collections-list', 'c=tower'], ['collections-queue', 'c=queue'], ['collections-empty', 'c=sea&state=empty'], ['collections-none', 'state=none']]) add(`${n}-${suf(th, 'en', 100)}`, `view=collections&${q}&theme=${th}&lang=en`);
  add(`collections-rules-${suf(th, 'en', 100)}`, `view=collections&c=unfinished&theme=${th}&lang=en`, 100, "document.querySelector('.mi-d-rules').click()");
  add(`collections-new-${suf(th, 'en', 100)}`, `view=collections&c=sea&theme=${th}&lang=en`, 100, "document.querySelector('.mi-new').click()");
  add(`collections-style-${suf(th, 'en', 100)}`, `view=collections&c=sea&theme=${th}&lang=en`, 100, "document.querySelector('.mi-d-style').click()");
  add(`stats-empty-${suf(th, 'en', 100)}`, `view=stats&state=empty&theme=${th}&lang=en`);
  add(`stats-loading-${suf(th, 'en', 100)}`, `view=stats&state=loading&theme=${th}&lang=en`);
  add(`stats-table-${suf(th, 'en', 100)}`, `view=stats&table=1&theme=${th}&lang=en`);
  add(`stats-cell-${suf(th, 'en', 100)}`, `view=stats&theme=${th}&lang=en`, 100, async (p) => { await p.hover('.hm-c[data-date="2026-08-14"]'); await p.waitForTimeout(600); });
  add(`settings-library-nofolders-${suf(th, 'en', 100)}`, `view=settings&tab=library&state=nofolders&theme=${th}&lang=en`);
  add(`settings-error-${suf(th, 'en', 100)}`, `view=settings&tab=data&state=error&theme=${th}&lang=en`);
  add(`settings-focus-${suf(th, 'en', 100)}`, `view=settings&tab=reading&theme=${th}&lang=en`, 100, "document.querySelector('[data-fk=quiet]').focus()");
  for (const [n, q] of [['2', 'step=2'], ['3', 'step=3']]) add(`onboarding-${n}-${suf(th, 'en', 100)}`, `view=onboarding&${q}&theme=${th}&lang=en`);
  add(`settings-reading-${suf(th, 'tr', 100)}`, `view=settings&tab=reading&theme=${th}&lang=tr`);
  add(`settings-library-${suf(th, 'tr', 100)}`, `view=settings&tab=library&theme=${th}&lang=tr`);
  add(`stats-${suf(th, 'tr', 100)}`, `view=stats&theme=${th}&lang=tr`);
  add(`onboarding-2-${suf(th, 'tr', 100)}`, `view=onboarding&step=2&theme=${th}&lang=tr`);
  add(`onboarding-3-${suf(th, 'tr', 100)}`, `view=onboarding&step=3&theme=${th}&lang=tr`);
  add(`onboarding-1-${suf(th, 'tr', 100)}`, `view=onboarding&step=1&theme=${th}&lang=tr`);
  add(`collections-${suf(th, 'tr', 100)}`, `view=collections&c=tower&theme=${th}&lang=tr`);
  for (const v of ['collections&c=sea', 'stats', 'settings&tab=reading', 'onboarding&step=2']) add(`${v.split('&')[0]}-narrow-${th}-en-1100`, `view=${v}&theme=${th}&lang=en`, 'narrow');
}
const filt = process.argv[2];
const b = await launchHeadless();
let bad = 0, n = 0;
for (const [name, q, W, H, d, act] of J) {
  if (filt && !name.includes(filt)) continue;
  const ctx = await b.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: d });
  const p = await ctx.newPage(); const msgs = [], reqs = [];
  p.on('console', (m) => { if (['error', 'warning'].includes(m.type())) msgs.push(m.type() + ': ' + m.text()); });
  p.on('pageerror', (e) => msgs.push('pageerror: ' + e.message));
  p.on('request', (r) => { if (!/^(file|data|blob):/.test(r.url())) reqs.push(r.url()); });
  await p.goto(pathToFileURL(path.join(here, '..', 'index.html')).href + '?' + q);
  await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(300);
  if (typeof act === 'function') { await act(p); await p.waitForTimeout(500); } else if (act) { await p.evaluate(act); await p.waitForTimeout(450); }
  await p.screenshot({ path: path.join(out, name + '.png') }); n++;
  if (msgs.length || reqs.length) { bad++; console.log('SORUN', name, msgs, reqs); }
  await ctx.close();
}
await b.close();
console.log(`${n} görüntü; sorunlu: ${bad}`);
