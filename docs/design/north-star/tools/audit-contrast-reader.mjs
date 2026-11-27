// Real pixel contrast audit for the reader (method of audit-contrast.mjs): the text color against the pixels BEHIND the text boxes.
// Scenarios: 5 reading themes × (smithy-night, minimal-light) page with highlights (text on a highlight ≥ 4.5), panels, selection bar, PDF/scanned,
// focus mode (active line), 4 app themes. Threshold: >= 4.5 for text < 24 px; exit 1 = violation.
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
import { PNG } from 'pngjs';
import { launchHeadless } from '../../../../scripts/lib/browser.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));


const lum = (r, g, b) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
const cr = (a, b) => { const [x, y] = a > b ? [a, b] : [b, a]; return (x + 0.05) / (y + 0.05); };
const base = pathToFileURL(path.join(here, '..', 'index.html')).href;
const sel = (u, a, bb) => (p) => p.evaluate(([u, a, bb]) => { const e = BS.rd.S.eng.unitEl(u), r = BS.rd.rangeFor(e, a, bb), s = getSelection(); s.removeAllRanges(); s.addRange(r); }, [u, a, bb]);
const hl = async (p) => { for (const [c, u, a, bb] of [['yellow', 1, 0, 38], ['green', 1, 90, 132], ['pink', 2, 0, 60], ['blue', 3, 120, 178], ['purple', 4, 0, 52]]) { await sel(u, a, bb)(p); await p.waitForTimeout(100); await p.evaluate((c) => BS.rd.addHl(c), c); } await p.evaluate(() => { BS.data.highlights.slice(-3)[0].note = 'x'; BS.rd.repaintAll(); }); await p.mouse.move(700, 600); await p.waitForTimeout(200); };
const cases = [];
for (const th of ['smithy-night', 'smithy-day', 'minimal-light', 'minimal-dark']) cases.push([th, 'view=reader&book=b15&lang=en', hl]);
for (const th of ['smithy-night', 'minimal-light']) for (const rt of ['paper', 'sepia', 'dark', 'eink', 'lantern']) cases.push([th, `view=reader&book=b15&lang=en&rt=${rt}&warm=1`, hl]);
for (const th of ['smithy-night', 'smithy-day', 'minimal-light', 'minimal-dark']) for (const panel of ['toc', 'bm', 'thumbs', 'notes', 'look']) cases.push([th, `view=reader&book=b00&lang=en&panel=${panel}`, null]);
for (const th of ['smithy-night', 'minimal-light']) cases.push([th, 'view=reader&book=b00&lang=tr&panel=search&q=isik', null], [th, 'view=reader&book=b00&lang=tr&panel=look', null]);
for (const th of ['smithy-night', 'smithy-day', 'minimal-light', 'minimal-dark']) cases.push([th, 'view=reader&book=b15&lang=en', async (p) => { await sel(1, 0, 70)(p); await p.waitForTimeout(300); }]);
for (const th of ['smithy-night', 'minimal-light']) cases.push([th, 'view=reader&book=b25&lang=en&pos=5&hl=h07', async (p) => { await p.waitForTimeout(2400); }], [th, 'view=reader&book=b29&lang=en&pos=17&rt=sepia', null], [th, 'view=reader&book=b15&lang=en', async (p) => { await p.click('.rd-tb[data-act="more"]'); await p.waitForTimeout(150); await p.click('.ns-menu-i[data-id="focus"]'); await p.waitForTimeout(250); await p.click('.rd-focus .ns-btn-primary'); await p.waitForTimeout(500); await p.mouse.move(720, 420); await p.waitForTimeout(300); }]);
const b = await launchHeadless();
const all = [];
for (const [th, q, setup] of cases) {
  if (process.argv[2] && !q.includes(process.argv[2])) continue;   // optional filter (e.g. panel=)
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' }); const p = await ctx.newPage();
  await p.goto(base + `?${q}&theme=${th}`); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(500);
  if (setup) await setup(p);
  await p.waitForTimeout(3500);   // let transient notifications (toasts) go away; transient surfaces that cover the page are not measured
  const items = await p.evaluate(() => {
    const out = [], w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const t = n.nodeValue.trim(); if (!t) continue; const el = n.parentElement; if (el.closest('.ns-sr,.ns-live,.rd-live,.ns-sprite,[hidden],.rd-copybuf,.ns-tooltip,.rd-veil')) continue;
      const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity === 0) continue;
      let o = 1, a = el; while (a && a !== document.documentElement) { o *= +getComputedStyle(a).opacity; a = a.parentElement; } if (o < 0.99) continue;   // transitioning/translucent elements and disabled controls
      const r = document.createRange(); r.selectNodeContents(n);
      let clipBox = [0, 0, innerWidth, innerHeight];
      for (let a2 = el; a2 && a2 !== document.documentElement; a2 = a2.parentElement) { const s = getComputedStyle(a2); if (s.overflowX !== 'visible' || s.overflowY !== 'visible') { const ab = a2.getBoundingClientRect(), bl = a2.clientLeft, bt = a2.clientTop; clipBox = [Math.max(clipBox[0], ab.left + bl), Math.max(clipBox[1], ab.top + bt), Math.min(clipBox[2], ab.left + bl + a2.clientWidth), Math.min(clipBox[3], ab.top + bt + a2.clientHeight)];   /* clip box = padding box (frame art is not content) */ } }
      for (const fr of r.getClientRects()) {
        if (fr.top < clipBox[1] - 1 || fr.bottom > clipBox[3] + 1) continue;   // a half-visible line in a scroll container (under the frame art) is not measured; it becomes fully visible when scrolled   // per line fragment: a fragment covered by another surface is not measured; the box is narrowed to the text body (line box edges include padding)
        let x0 = Math.max(fr.left, clipBox[0]) + 1, x1 = Math.min(fr.right, clipBox[2]) - 1, y0 = Math.max(fr.top, clipBox[1]) + Math.min(3, fr.height * 0.18), y1 = Math.min(fr.bottom, clipBox[3]) - Math.min(3, fr.height * 0.18);
        if (x1 - x0 < 2 || y1 - y0 < 2) continue;
        let covered = false;   // ellipsis (left end, middle, right end): a surface that half covers it (e.g. the Appearance window) leaves the fragment out of the measurement
        for (const [px, py] of [[x0 + 1, y0 + 1], [x1 - 1, y0 + 1], [x0 + 1, y1 - 1], [x1 - 1, y1 - 1], [(x0 + x1) / 2, (y0 + y1) / 2]]) { const hit = document.elementFromPoint(px, py); if (!hit || !(el.contains(hit) || hit.contains(el))) covered = true; }
        if (covered) continue;
        out.push({ t: t.slice(0, 40), x0, y0, x1, y1, color: cs.color, cls: (el.className.baseVal ?? el.className).toString().slice(0, 30), size: cs.fontSize, dis: el.closest('[disabled]') ? 1 : 0 });
      }
    }
    return out;
  });
  await p.addStyleTag({ content: '*{color:transparent!important;text-shadow:none!important;-webkit-text-fill-color:transparent!important;text-decoration-color:transparent!important}.rd-hl{background-image:none!important}' });   // the highlight underline (a background image) is not the text's ground; ground = the highlight fill (at 2 px scale the underline is 4-6 px and overflowed the measurement box, producing 1.08)
  const img = PNG.sync.read(await p.screenshot());
  for (const it of items) {
    if (it.dis) continue;
    const m = /(\d+)[, ]+(\d+)[, ]+(\d+)(?:[,/ ]+([\d.]+))?/.exec(it.color); if (!m) continue; const L = lum(+m[1], +m[2], +m[3]);
    let worst = 99, n = 0;
    for (let y = Math.max(0, Math.floor(it.y0)); y < Math.min(img.height, Math.ceil(it.y1)); y++) for (let x = Math.max(0, Math.floor(it.x0)); x < Math.min(img.width, Math.ceil(it.x1)); x++) { const i = (y * img.width + x) * 4; const c = cr(L, lum(img.data[i], img.data[i + 1], img.data[i + 2])); if (c < worst) worst = c; n++; }
    if (n) all.push({ th, q: q.replace('view=reader&', ''), t: it.t, cls: it.cls, size: it.size, ratio: +worst.toFixed(2) });
  }
  await ctx.close();
}
await b.close();
all.sort((a, c) => a.ratio - c.ratio);
const bad = all.filter((x) => x.ratio < 4.5 && parseFloat(x.size) < 24);
console.log(`senaryo: ${cases.length}; ölçülen metin: ${all.length}; < 4.5: ${bad.length}; en düşük: ${all[0] ? all[0].ratio : '-'}`);
for (const x of all.slice(0, 20)) console.log(x.ratio, x.th, x.q, JSON.stringify(x.t), x.cls, x.size);
process.exit(bad.length ? 1 : 0);
