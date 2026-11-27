// Real pixel contrast audit (WCAG 2.2): the text color against the pixels BEHIND the text boxes (a second screenshot with the text hidden).
// Scenarios for Collections/Statistics/Settings/First launch. Usage: node tools/audit-contrast-misc.mjs   → lowest contrasts; threshold: text >= 4.5
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
import { PNG } from 'pngjs';
import { launchHeadless } from '../../../../scripts/lib/browser.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));

const lum = (r, g, b) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
const cr = (a, b) => { const [x, y] = a > b ? [a, b] : [b, a]; return (x + 0.05) / (y + 0.05); };
const b = await launchHeadless();
const cases = [];
const TH = ['smithy-night', 'smithy-day', 'minimal-light', 'minimal-dark'];
const Q = ['view=collections&c=sea', 'view=collections&c=tower', 'view=collections&c=unfinished', 'view=stats', 'view=settings&tab=appearance', 'view=settings&tab=reading', 'view=settings&tab=library', 'view=settings&tab=data', 'view=settings&tab=a11y', 'view=settings&tab=about', 'view=onboarding&step=1', 'view=onboarding&step=2', 'view=onboarding&step=3', 'view=stats&state=empty', 'view=collections&state=none'];
for (const th of TH) for (const q of Q) cases.push([th, 'en', q]);
for (const th of ['smithy-night', 'minimal-light']) for (const q of ['view=settings&tab=reading', 'view=stats', 'view=onboarding&step=2']) cases.push([th, 'tr', q]);
let worstAll = [];
for (const [th, lang, q] of cases) {
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }); const p = await ctx.newPage();
  await p.goto(pathToFileURL(path.join(here, '..', 'index.html')).href + `?${q}&theme=${th}&lang=${lang}`); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(400);
  await p.evaluate(() => BS.libDebug && BS.libDebug.flush && BS.libDebug.flush());
  const items = await p.evaluate(() => {
    const out = [], w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const t = n.nodeValue.trim(); if (!t) continue; const el = n.parentElement; if (el.closest('.ns-sr,.ns-live,.ns-sprite,.bk-kind-t,[hidden]')) continue;
      const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity === 0) continue;
      const r = document.createRange(); r.selectNodeContents(n); let [x0, y0, x1, y1] = (({ left, top, right, bottom }) => [left, top, right, bottom])(r.getBoundingClientRect());
      for (let a = el; a && a !== document.documentElement; a = a.parentElement) { const s = getComputedStyle(a); if (s.overflowX !== 'visible' || s.overflowY !== 'visible') { const ab = a.getBoundingClientRect(); x0 = Math.max(x0, ab.left); y0 = Math.max(y0, ab.top); x1 = Math.min(x1, ab.right); y1 = Math.min(y1, ab.bottom); } }
      if (x1 - x0 < 2 || y1 - y0 < 2 || x1 < 0 || y1 < 0 || x0 > innerWidth || y0 > innerHeight) continue;
      out.push({ t: t.slice(0, 40), x0, y0, x1, y1, color: cs.color, cls: String(el.className.baseVal !== undefined ? el.className.baseVal : el.className).slice(0, 30), size: cs.fontSize });
    }
    return out;
  });
  await p.addStyleTag({ content: '*{color:transparent!important;fill:transparent!important;text-shadow:none!important;-webkit-text-fill-color:transparent!important}' });
  const img = PNG.sync.read(await p.screenshot());
  for (const it of items) {
    const m = /(\d+)[, ]+(\d+)[, ]+(\d+)(?:[,/ ]+([\d.]+))?/.exec(it.color); if (!m) continue; const L = lum(+m[1], +m[2], +m[3]);
    let worst = 99, n = 0;
    for (let y = Math.max(0, Math.floor(it.y0)); y < Math.min(img.height, Math.ceil(it.y1)); y++) for (let x = Math.max(0, Math.floor(it.x0)); x < Math.min(img.width, Math.ceil(it.x1)); x++) { const i = (y * img.width + x) * 4; const c = cr(L, lum(img.data[i], img.data[i + 1], img.data[i + 2])); if (c < worst) worst = c; n++; }
    if (n) worstAll.push({ th, lang, q, t: it.t, cls: it.cls, size: it.size, ratio: +worst.toFixed(2) });
  }
  await ctx.close();
}
await b.close();
worstAll.sort((a, c) => a.ratio - c.ratio);
const bad = worstAll.filter((x) => x.ratio < 4.5 && parseFloat(x.size) < 24);
console.log(`ölçülen metin: ${worstAll.length}; < 4.5: ${bad.length}`);
for (const x of worstAll.slice(0, 25)) console.log(x.ratio, x.th, x.lang, x.q, JSON.stringify(x.t), x.cls, x.size);
process.exit(bad.length ? 1 : 0);
