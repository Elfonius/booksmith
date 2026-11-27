// Reader toolbar and appearance controls screenshots -> shots/reader/*.png
// Usage: node docs/design/north-star/tools/shots-reader-p1.mjs [filter]   (filter: text that appears in the file name)
// Captures with real clicks (buttons, menus, the '?' key); also checks console/network.
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import { launchHeadless } from '../../../../scripts/lib/browser.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, '..', 'shots', 'reader'); fs.mkdirSync(out, { recursive: true });
const base = pathToFileURL(path.join(here, '..', 'index.html')).href;
const filter = process.argv[2] || '';
const THEMES = ['smithy-day', 'smithy-night', 'minimal-light', 'minimal-dark'];
const b = await launchHeadless();
let bad = 0, n = 0;
async function shot(name, query, W, H, act, lang) {
  if (filter && !name.includes(filter)) return;
  const ctx = await b.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1, locale: lang === 'tr' ? 'tr-TR' : 'en-US', permissions: ['clipboard-read', 'clipboard-write'] });
  const p = await ctx.newPage(); const msgs = [], reqs = [];
  p.on('console', (m) => { if (['error', 'warning'].includes(m.type())) msgs.push(m.type() + ': ' + m.text()); });
  p.on('pageerror', (e) => msgs.push('pageerror: ' + e.message));
  p.on('request', (r) => { if (!/^(file|data|blob):/.test(r.url())) reqs.push(r.url()); });
  await p.goto(base + '?' + query); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(500);
  if (act) { await act(p); await p.waitForTimeout(450); }
  if (!name.includes('quiet')) { await p.mouse.move(3, H / 2); await p.waitForTimeout(100); }   // pointer at the edge: keep the progress preview/tip out of the image
  await p.screenshot({ path: path.join(out, name + '.png') });
  n++; if (msgs.length || reqs.length) { bad++; console.log('KUSUR', name, msgs.join(' | '), reqs.join(' ')); }
  await ctx.close();
}
const q = (th, lang, extra = '') => `view=reader&book=b25&theme=${th}&lang=${lang}&pos=5${extra}`;
const click = (sel) => (p) => p.click(sel);
const then = (...fns) => async (p) => { for (const f of fns) await f(p); };
const keys = (k) => async (p) => { await p.focus('.rd-view'); await p.keyboard.press(k); };

// 1. main: 4 themes × EN/TR × wide (1440) and narrow (800)
for (const th of THEMES) for (const lang of ['en', 'tr']) for (const w of [1440, 800]) await shot(`reader-${th}-${lang}-${w}`, q(th, lang), w, w === 1440 ? 900 : 700, null, lang);
// 2. open controls: Appearance, Panel, percent list, shortcut help (4 themes × EN; Smithy + Minimal)
for (const th of THEMES) {
  await shot(`reader-${th}-en-1440-view`, q(th, 'en'), 1440, 900, click('.rd-tb[data-act="look"]'), 'en');
  await shot(`reader-${th}-en-1440-panel`, q(th, 'en'), 1440, 900, click('.rd-tb[data-act="panel"]'), 'en');
  await shot(`reader-${th}-en-1440-zoom`, q(th, 'en'), 1440, 900, click('.rd-tb[data-act="zval"]'), 'en');
  await shot(`reader-${th}-en-1440-help`, q(th, 'en'), 1440, 900, keys('?'), 'en');
}
// 3. TR samples
for (const th of ['smithy-day', 'minimal-light']) {
  await shot(`reader-${th}-tr-1440-view`, q(th, 'tr'), 1440, 900, click('.rd-tb[data-act="look"]'), 'tr');
  await shot(`reader-${th}-tr-1440-panel`, q(th, 'tr'), 1440, 900, then(click('.rd-tb[data-act="panel"]'), click('.rd-tab[data-tab="thumbs"]')), 'tr');
  await shot(`reader-${th}-tr-1440-help`, q(th, 'tr'), 1440, 900, keys('?'), 'tr');
}
// 4. narrow layout: More menu, Appearance; panel tabs; page layouts; bookmark
for (const th of ['smithy-night', 'minimal-light']) {
  await shot(`reader-${th}-en-800-more`, q(th, 'en'), 800, 700, click('.rd-tb[data-act="more"]'), 'en');
  await shot(`reader-${th}-en-800-view`, q(th, 'en'), 800, 700, click('.rd-tb[data-act="look"]'), 'en');
}
await shot('reader-smithy-day-en-560-more', q('smithy-day', 'en'), 560, 700, click('.rd-tb[data-act="more"]'), 'en');
await shot('reader-smithy-day-en-1440-more', q('smithy-day', 'en'), 1440, 900, click('.rd-tb[data-act="more"]'), 'en');
await shot('reader-smithy-day-en-1440-toc', q('smithy-day', 'en'), 1440, 900, then(click('.rd-tb[data-act="panel"]'), click('.rd-tab[data-tab="toc"]')), 'en');
await shot('reader-smithy-night-en-1440-bookmarks', q('smithy-night', 'en'), 1440, 900, then(keys('b'), click('.rd-tb[data-act="panel"]'), click('.rd-tab[data-tab="bm"]')), 'en');
for (const m of ['single', 'double']) await shot(`reader-smithy-day-en-1440-${m}`, q('smithy-day', 'en', `&layout=${m}`), 1440, 900, null, 'en');
await shot('reader-smithy-night-en-1440-quiet', q('smithy-night', 'en'), 1440, 900, then(click('.rd-tb[data-act="full"]'), (p) => p.waitForTimeout(3000)), 'en');
await b.close();
console.log(`${n} görüntü, ${bad} kusurlu (konsol/ağ)`); process.exit(bad ? 1 : 0);
