// Reader screenshot matrix -> screenshots/reader-*.png. Usage: node tools/matrix-reader.mjs [filter]
// 125%: viewport 1152×720 + deviceScaleFactor 1.25; 200%: 720×450 + dsf 2.
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import { launchHeadless } from '../../../../scripts/lib/browser.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));

const out = path.join(here, '..', 'screenshots'); fs.mkdirSync(out, { recursive: true });
const base = pathToFileURL(path.join(here, '..', 'index.html')).href;
const T = ['smithy-night', 'smithy-day', 'minimal-light', 'minimal-dark'];
const J = [];
const S = { 100: [1440, 900, 1], 125: [1152, 720, 1.25] };
const add = (n, q, W, H, d, act, o) => J.push([n, q, W, H, d, act, o || {}]);
const sel = (u, a, bb) => (p) => p.evaluate(([u, a, bb]) => { const e = BS.rd.S.eng.unitEl(u), r = BS.rd.rangeFor(e, a, bb), s = getSelection(); s.removeAllRanges(); s.addRange(r); }, [u, a, bb]);
const wait = (ms) => (p) => p.waitForTimeout(ms);
// 1. main: 4 themes × 100%/125% (EN, reflow pages, Alice chapter 2)
for (const th of T) for (const sc of [100, 125]) add(`reader-${th}-en-${sc}`, `view=reader&book=b15&theme=${th}&lang=en`, ...S[sc]);
// 2. five reading themes × (smithy-night, minimal-light)
for (const th of ['smithy-night', 'minimal-light']) for (const rt of ['paper', 'sepia', 'dark', 'eink', 'lantern']) add(`reader-rt-${rt}-${th}-en-100`, `view=reader&book=b15&theme=${th}&lang=en&rt=${rt}&warm=1`, 1440, 900, 1);
// 3. fixed page, scanned (region note), comic
add('reader-pdf-smithy-night-en-100', 'view=reader&book=b25&theme=smithy-night&lang=en&pos=5', 1440, 900, 1);
add('reader-pdf-minimal-light-tr-100', 'view=reader&book=b28&theme=minimal-light&lang=tr&pos=2', 1440, 900, 1);
add('reader-scan-smithy-day-en-100', 'view=reader&book=b29&theme=smithy-day&lang=en&hl=h12', 1440, 900, 1);
add('reader-scan-draw-minimal-light-en-100', 'view=reader&book=b29&theme=minimal-light&lang=en&pos=3', 1440, 900, 1, async (p) => { await p.click('.rd-scanbtn'); const b = await p.evaluate(() => { const r = document.querySelector('.rd-fp[data-page="3"] .rd-fp-in').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; }); await p.mouse.move(b[0] + b[2] * 0.15, b[1] + b[3] * 0.25); await p.mouse.down(); await p.mouse.move(b[0] + b[2] * 0.7, b[1] + b[3] * 0.34, { steps: 6 }); await p.mouse.up(); await p.waitForTimeout(400); });
add('reader-comic-smithy-day-en-100', 'view=reader&book=b16&theme=smithy-day&lang=en&hl=h14', 1440, 900, 1);
// 4. selection, page with highlights, editor
add('reader-selection-smithy-night-en-100', 'view=reader&book=b15&theme=smithy-night&lang=en', 1440, 900, 1, async (p) => { await sel(1, 0, 70)(p); await p.waitForTimeout(400); });
add('reader-selection-minimal-light-en-100', 'view=reader&book=b15&theme=minimal-light&lang=en', 1440, 900, 1, async (p) => { await sel(1, 0, 70)(p); await p.waitForTimeout(400); });
const hlSetup = async (p) => { for (const [c, a, bb] of [['yellow', 0, 38], ['green', 90, 132]]) { await sel(1, a, bb)(p); await p.waitForTimeout(120); await p.click(`.rd-sel .rd-cbtn[data-c="${c}"]`); await p.waitForTimeout(60); } await sel(2, 0, 60)(p); await p.waitForTimeout(150); await p.click('.rd-sel .rd-cbtn[data-c="pink"]'); await sel(3, 120, 178)(p); await p.waitForTimeout(150); await p.click('.rd-sel .rd-cbtn[data-c="blue"]'); await sel(4, 0, 52)(p); await p.waitForTimeout(150); await p.click('.rd-sel .rd-cbtn[data-c="purple"]'); await p.evaluate(() => { const h = BS.data.highlights.slice(-3)[0]; h.note = 'Good opening line.'; BS.rd.repaintAll(); }); await p.mouse.move(700, 450); await p.waitForTimeout(300); };
for (const th of ['smithy-night', 'smithy-day', 'minimal-light']) add(`reader-highlights-${th}-en-100`, `view=reader&book=b15&theme=${th}&lang=en`, 1440, 900, 1, hlSetup);
add('reader-highlights-smithy-night-en-125', 'view=reader&book=b15&theme=smithy-night&lang=en', 1152, 720, 1.25, hlSetup);
add('reader-edit-smithy-night-en-100', 'view=reader&book=b15&theme=smithy-night&lang=en', 1440, 900, 1, async (p) => { await hlSetup(p); await p.evaluate(() => document.querySelector('mark[data-c="green"]').click()); await p.waitForTimeout(400); });
add('reader-hlarrive-smithy-night-en-100', 'view=reader&book=b15&theme=smithy-night&lang=en&hl=h03', 1440, 900, 1);
// 5. panels
for (const [n, q] of [['toc', 'panel=toc'], ['search', 'panel=search&q=isik'], ['notes', 'panel=notes'], ['look', 'panel=look']]) { add(`reader-panel-${n}-smithy-night-en-100`, `view=reader&book=b00&theme=smithy-night&lang=en&${q}`, 1440, 900, 1, wait(500)); }
add('reader-panel-search-minimal-light-en-100', 'view=reader&book=b00&theme=minimal-light&lang=en&panel=search&q=isik', 1440, 900, 1, wait(500));
add('reader-panel-notes-minimal-light-en-100', 'view=reader&book=b15&theme=minimal-light&lang=en&panel=notes', 1440, 900, 1, wait(500));
add('reader-panel-look-pdf-smithy-night-en-100', 'view=reader&book=b25&theme=smithy-night&lang=en&panel=look&pos=5', 1440, 900, 1, wait(500));
add('reader-panel-look-minimal-dark-en-100', 'view=reader&book=b15&theme=minimal-dark&lang=en&panel=look', 1440, 900, 1, wait(500));
// 6. focus, quiet, full screen, summary, ambience
const focusStart = async (p) => { await p.click('.rd-tb[data-act="more"]'); await p.waitForTimeout(150); await p.click('.ns-menu-i[data-id="focus"]'); await p.waitForTimeout(250); await p.click('.rd-focus .ns-chip[data-k="d25"]'); await p.click('.rd-focus .ns-opt[data-k="aoff"]'); await p.click('.rd-focus .ns-btn-primary'); await p.waitForTimeout(600); await p.mouse.move(720, 420); await p.waitForTimeout(300); };
add('reader-focus-smithy-night-en-100', 'view=reader&book=b15&theme=smithy-night&lang=en', 1440, 900, 1, focusStart);
add('reader-focus-minimal-light-en-100', 'view=reader&book=b15&theme=minimal-light&lang=en', 1440, 900, 1, focusStart);
add('reader-summary-smithy-night-en-100', 'view=reader&book=b15&theme=smithy-night&lang=en', 1440, 900, 1, async (p) => { await focusStart(p); await p.evaluate(() => { BS.rd.S.sess.pages = { 4: 1, 5: 1, 6: 1, 7: 1, 8: 1, 9: 1, 10: 1, 11: 1, 12: 1, 13: 1, 14: 1, 15: 1, 16: 1, 17: 1 }; BS.rd.S.sess.notes = 3; BS.rd.S.sess.endAt = Date.now() + 500; }); await p.waitForTimeout(2400); });
add('reader-quiet-smithy-night-en-100', 'view=reader&book=b15&theme=smithy-night&lang=en', 1440, 900, 1, async (p) => { await p.waitForTimeout(2600); });
add('reader-quiet-minimal-light-en-100', 'view=reader&book=b15&theme=minimal-light&lang=en', 1440, 900, 1, async (p) => { await p.waitForTimeout(2600); });
add('reader-fullscreen-smithy-night-en-100', 'view=reader&book=b15&theme=smithy-night&lang=en&rt=lantern', 1440, 900, 1, async (p) => { await p.click('.rd-tb[data-act="full"]'); await p.mouse.move(700, 450); await p.waitForTimeout(2800); });
add('reader-amb-smithy-night-en-100', 'view=reader&book=b15&theme=smithy-night&lang=en', 1440, 900, 1, async (p) => { await p.click('.rd-tb[data-act="more"]'); await p.waitForTimeout(150); await p.click('.ns-menu-i[data-id="amb"]'); await p.waitForTimeout(250); await p.click('.ns-opt[data-k="hearth"]'); await p.waitForTimeout(500); });
add('reader-resume-smithy-night-en-100', 'view=reader&book=b00&theme=smithy-night&lang=en', 1440, 900, 1, wait(400));
add('reader-scroll-smithy-day-en-100', 'view=reader&book=b15&theme=smithy-day&lang=en&mode=scroll', 1440, 900, 1);
// 7. TR, narrow window, 200%
add('reader-smithy-night-tr-100', 'view=reader&book=b00&theme=smithy-night&lang=tr&pos=4.0', 1440, 900, 1);
add('reader-minimal-light-tr-100', 'view=reader&book=b00&theme=minimal-light&lang=tr&pos=4.0&panel=toc', 1440, 900, 1, wait(400));
add('reader-panel-search-smithy-night-tr-100', 'view=reader&book=b00&theme=smithy-night&lang=tr&panel=search&q=isik', 1440, 900, 1, wait(500));
add('reader-narrow-smithy-night-en-100', 'view=reader&book=b15&theme=smithy-night&lang=en&panel=toc', 1100, 700, 1, wait(400));
add('reader-narrow-minimal-light-en-100', 'view=reader&book=b15&theme=minimal-light&lang=en', 1100, 700, 1);
add('reader-200-smithy-night-en', 'view=reader&book=b15&theme=smithy-night&lang=en', 720, 450, 2);
add('reader-200-minimal-light-en', 'view=reader&book=b15&theme=minimal-light&lang=en', 720, 450, 2);
// 8. fixed page layouts: single / double / continuous (b25, page 5 single/continuous; 4–5 for double)
const pm = (m) => async (p) => { await p.evaluate((m) => BS.rd.setPageMode(m), m); if (m === 'continuous') await p.evaluate(() => BS.rd.S.eng.setZoom('custom', 0.75)); await p.waitForTimeout(350); };
for (const th of ['smithy-night', 'minimal-light']) for (const m of ['single', 'double', 'continuous']) add(`reader-mode-${m}-${th}-en-100`, `view=reader&book=b25&theme=${th}&lang=en&pos=${m === 'double' ? 4 : 5}`, 1440, 900, 1, pm(m));
for (const th of ['smithy-day', 'minimal-dark']) for (const m of ['single', 'double']) add(`reader-mode-${m}-${th}-en-100`, `view=reader&book=b25&theme=${th}&lang=en&pos=${m === 'double' ? 4 : 5}`, 1440, 900, 1, pm(m));
for (const th of ['smithy-night', 'minimal-light']) for (const m of ['double', 'continuous']) add(`reader-mode-${m}-${th}-tr-100`, `view=reader&book=b25&theme=${th}&lang=tr&pos=${m === 'double' ? 4 : 5}`, 1440, 900, 1, pm(m));
add('reader-mode-double-smithy-night-en-125', 'view=reader&book=b25&theme=smithy-night&lang=en&pos=4', 1152, 720, 1.25, pm('double'));
add('reader-mode-single-smithy-night-en-200', 'view=reader&book=b25&theme=smithy-night&lang=en&pos=5', 720, 450, 2, pm('single'));
add('reader-mode-continuous-narrow-smithy-night-en-100', 'view=reader&book=b25&theme=smithy-night&lang=en&pos=5', 1100, 700, 1, async (p) => { await p.evaluate(() => { BS.rd.setPageMode('continuous'); BS.rd.S.eng.setZoom('custom', 0.6); }); await p.waitForTimeout(350); });

const filt = process.argv[2];
const b = await launchHeadless();
let bad = 0;
for (const [name, q, W, H, d, act] of J) {
  if (filt && !name.includes(filt)) continue;
  const ctx = await b.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: d, locale: 'en-US', reducedMotion: 'reduce' });
  const p = await ctx.newPage(); const msgs = [], reqs = [];
  p.on('console', (m) => { if (['error', 'warning'].includes(m.type())) msgs.push(m.type() + ': ' + m.text()); });
  p.on('pageerror', (e) => msgs.push('pageerror: ' + e.message));
  p.on('request', (r) => { if (!/^(file|data|blob):/.test(r.url())) reqs.push(r.url()); });
  await p.goto(base + '?' + q); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(500);
  if (act) await act(p);
  await p.screenshot({ path: path.join(out, name + '.png') });
  if (msgs.length || reqs.length) { bad++; console.log('SORUN', name, msgs, reqs); }
  await ctx.close();
}
await b.close();
console.log('bitti; sorunlu:', bad);
