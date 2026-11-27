// Real pixel contrast audit (WCAG 2.2) — command palette: open palette (empty query, "isik", no result, shortcuts window), library and reader.
// Method: the text color against the pixels BEHIND the text boxes (a second screenshot with the text hidden). Threshold: text >= 4.5.
// Run: node docs/design/north-star/tools/audit-contrast-palette.mjs   (exit 1 = some text is below the threshold)
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
import { PNG } from 'pngjs';
import { launchHeadless } from '../../../../scripts/lib/browser.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));

const lum = (r, g, b) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
const cr = (a, b) => { const [x, y] = a > b ? [a, b] : [b, a]; return (x + 0.05) / (y + 0.05); };
const b = await launchHeadless();
const base = pathToFileURL(path.join(here, '..', 'index.html')).href;

// [view query, palette steps, name]
const SCEN = {
  'lib-empty': ['view=library', []],
  'lib-isik': ['view=library', ['isik']],
  'lib-none': ['view=library', ['zzqx']],
  'read-empty': ['view=reader&book=b01', []],
  'read-isik': ['view=reader&book=b00', ['isik']],
  'keys': ['view=library', ['keyboard shortcuts', 'ENTER']],
};
const cases = [];
for (const th of ['smithy-night', 'smithy-day', 'minimal-light', 'minimal-dark']) for (const s of Object.keys(SCEN)) cases.push([th, 'en', s]);
for (const th of ['smithy-night', 'minimal-light']) for (const s of ['lib-isik', 'read-isik']) cases.push([th, 'tr', s]);

const worst = [];
let scenes = 0;
for (const [th, lang, s] of cases) {
  const [q, steps] = SCEN[s];
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 }); const p = await ctx.newPage();
  await p.goto(base + `?${q}&theme=${th}&lang=${lang}`); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(350);
  await p.keyboard.press('Control+k'); await p.waitForTimeout(80);
  for (const st of steps) { if (st === 'ENTER') await p.keyboard.press('Enter'); else await p.keyboard.type(st); await p.waitForTimeout(80); }
  await p.waitForTimeout(150);
  const items = await p.evaluate(() => {
    const out = [], root = document.querySelector('dialog[open]');
    if (!root) return out;
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const t = n.nodeValue.trim(); if (!t) continue; const el = n.parentElement;
      if (el.closest('.ns-sr,[hidden],.ns-sprite')) continue;
      const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity === 0) continue;
      const r = document.createRange(); r.selectNodeContents(n); const rc = r.getBoundingClientRect();
      let [x0, y0, x1, y1] = [rc.left, rc.top, rc.right, rc.bottom];
      for (let a = el; a && a !== document.documentElement; a = a.parentElement) { const s2 = getComputedStyle(a); if (s2.overflowX !== 'visible' || s2.overflowY !== 'visible') { const ab = a.getBoundingClientRect(); x0 = Math.max(x0, ab.left); y0 = Math.max(y0, ab.top); x1 = Math.min(x1, ab.right); y1 = Math.min(y1, ab.bottom); } }
      if (x1 - x0 < 2 || y1 - y0 < 2) continue;
      out.push({ t: t.slice(0, 40), x0, y0, x1, y1, color: cs.color, cls: String(el.className).slice(0, 30), size: cs.fontSize });
    }
    return out;
  });
  await p.addStyleTag({ content: '*{color:transparent!important;fill:transparent!important;text-shadow:none!important;-webkit-text-fill-color:transparent!important}' });
  const img = PNG.sync.read(await p.screenshot());
  for (const it of items) {
    const m = /(\d+)[, ]+(\d+)[, ]+(\d+)/.exec(it.color); if (!m) continue; const L = lum(+m[1], +m[2], +m[3]);
    let w = 99, n = 0;
    for (let y = Math.max(0, Math.floor(it.y0) + 1); y < Math.min(img.height, Math.ceil(it.y1) - 1); y++) for (let x = Math.max(0, Math.floor(it.x0) + 1); x < Math.min(img.width, Math.ceil(it.x1) - 1); x++) {
      const i = (y * img.width + x) * 4; const c = cr(L, lum(img.data[i], img.data[i + 1], img.data[i + 2])); n++; if (c < w) w = c;
    }
    if (n) worst.push({ th, lang, s, t: it.t, cls: it.cls, size: it.size, ratio: +w.toFixed(2) });
  }
  scenes++;
  await ctx.close();
}
await b.close();
worst.sort((a, c) => a.ratio - c.ratio);
const bad = worst.filter((x) => x.ratio < 4.5);
console.log(`senaryo: ${scenes}; ölçülen metin: ${worst.length}; < 4.5: ${bad.length}; en düşük: ${worst[0] ? worst[0].ratio : '-'}`);
for (const x of worst.slice(0, 12)) console.log(x.ratio, x.th, x.lang, x.s, JSON.stringify(x.t), x.cls, x.size);
process.exit(bad.length ? 1 : 0);
