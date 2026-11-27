// Real pixel contrast audit for the Apprentice (method of audit-contrast-reader.mjs): the text color against the pixels BEHIND the text boxes.
// Scenarios: 4 app themes × (ready, answer, not sure, dictionary, study guide, mind map, error); reading themes × answer (answer text
// on the reading theme background); TR answer; Settings > AI (4 themes, result boxes, TR, preset); approval dialog.
// Threshold: >= 4.5 for text < 24 px; exit 1 = violation. Run: node docs/design/north-star/tools/audit-contrast-ai.mjs
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
import { PNG } from 'pngjs';
import { launchHeadless } from '../../../../scripts/lib/browser.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));

const lum = (r, g, b) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
const cr = (a, b) => { const [x, y] = a > b ? [a, b] : [b, a]; return (x + 0.05) / (y + 0.05); };
const base = pathToFileURL(path.join(here, '..', 'index.html')).href;
const CFG_ON = JSON.stringify({ use: true, provider: 'ollama', base: 'http://localhost:11434', model: 'deepseek-v4.1-flash:1017', askEach: true, showSent: true, keepHist: true, priceIn: '', priceOut: '' });
const testClick = (p) => p.click('[data-fk="test"]');
const cases = [];
const READ = (th, lang, st, extra = '') => cases.push([th, `view=reader&book=b15&lang=${lang}&panel=ai&aistate=${st}${extra}`, null]);
for (const th of ['smithy-night', 'smithy-day', 'minimal-light', 'minimal-dark']) {
  READ(th, 'en', 'ready'); READ(th, 'en', 'answer'); READ(th, 'en', 'notsure'); READ(th, 'en', 'glossary'); READ(th, 'en', 'study'); READ(th, 'en', 'mind');
  READ(th, 'en', 'err-auth'); READ(th, 'en', 'scan'); READ(th, 'en', 'off'); READ(th, 'en', 'talk');
}
for (const rt of ['paper', 'sepia', 'dark', 'eink', 'lantern']) cases.push(['smithy-night', `view=reader&book=b15&lang=en&panel=ai&aistate=answer&rt=${rt}`, null], ['minimal-dark', `view=reader&book=b15&lang=en&panel=ai&aistate=answer&rt=${rt}`, null]);
for (const th of ['smithy-night', 'minimal-light']) { READ(th, 'tr', 'ready'); READ(th, 'tr', 'answer'); READ(th, 'tr', 'consent'); READ(th, 'tr', 'talk'); cases.push([th, 'view=settings&tab=ai&lang=tr&aistate=test-ok', testClick]); }
for (const th of ['smithy-night', 'smithy-day', 'minimal-light', 'minimal-dark']) {
  cases.push([th, 'view=settings&tab=ai&lang=en&aistate=test-ok', testClick], [th, 'view=settings&tab=ai&lang=en&aistate=test-net', testClick]);
}
for (const th of ['smithy-night', 'minimal-light']) READ(th, 'en', 'consent');
const b = await launchHeadless();
const all = [];
for (const [th, q, setup] of cases) {
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  await ctx.addInitScript((c) => { try { localStorage.setItem('bs.onboarded', '1'); localStorage.setItem('bs.ai.cfg', c); } catch (e) { /* ignore */ } }, CFG_ON);
  const p = await ctx.newPage();
  await p.goto(base + `?${q}&theme=${th}`); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(450);
  if (setup) await setup(p);
  await p.waitForTimeout(400);
  const items = await p.evaluate(() => {
    const out = [], w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const t = n.nodeValue.trim(); if (!t) continue; const el = n.parentElement;
      if (el.closest('.ns-sr,.ns-live,.rd-live,.ns-sprite,[hidden],.rd-copybuf,.ns-tooltip,.rd-veil,.ai-stream-none')) continue;
      // Content of a closed <details> (outside the summary) is hidden in Chromium via content-visibility:hidden; getClientRects() still returns a box.
      const closedDetails = el.closest('details:not([open])');
      if (closedDetails && !el.closest('summary')) continue;
      const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity === 0) continue;
      let o = 1, a = el; while (a && a !== document.documentElement) { o *= +getComputedStyle(a).opacity; a = a.parentElement; } if (o < 0.99) continue;
      const r = document.createRange(); r.selectNodeContents(n);
      let clipBox = [0, 0, innerWidth, innerHeight];
      for (let a2 = el; a2 && a2 !== document.documentElement; a2 = a2.parentElement) { const s = getComputedStyle(a2); if (s.overflowX !== 'visible' || s.overflowY !== 'visible') { const ab = a2.getBoundingClientRect(); clipBox = [Math.max(clipBox[0], ab.left), Math.max(clipBox[1], ab.top), Math.min(clipBox[2], ab.right), Math.min(clipBox[3], ab.bottom)]; } }
      for (const fr of r.getClientRects()) {
        const x0 = Math.max(fr.left, clipBox[0]) + 1, x1 = Math.min(fr.right, clipBox[2]) - 1, y0 = Math.max(fr.top, clipBox[1]) + Math.min(3, fr.height * 0.18), y1 = Math.min(fr.bottom, clipBox[3]) - Math.min(3, fr.height * 0.18);
        if (x1 - x0 < 2 || y1 - y0 < 2) continue;
        const hit = document.elementFromPoint((x0 + x1) / 2, (y0 + y1) / 2);
        if (!hit || !(el.contains(hit) || hit.contains(el))) continue;
        out.push({ t: t.slice(0, 40), x0, y0, x1, y1, color: cs.color, cls: (el.className.baseVal ?? el.className).toString().slice(0, 30), size: cs.fontSize, dis: el.closest('[disabled]') ? 1 : 0 });
      }
    }
    return out;
  });
  await p.addStyleTag({ content: '*{color:transparent!important;text-shadow:none!important;-webkit-text-fill-color:transparent!important;text-decoration-color:transparent!important}' });
  const img = PNG.sync.read(await p.screenshot());
  for (const it of items) {
    if (it.dis) continue;
    const m = /(\d+)[, ]+(\d+)[, ]+(\d+)(?:[,/ ]+([\d.]+))?/.exec(it.color); if (!m) continue; const L = lum(+m[1], +m[2], +m[3]);
    let worst = 99, n = 0;
    for (let y = Math.max(0, Math.floor(it.y0)); y < Math.min(img.height, Math.ceil(it.y1)); y++) for (let x = Math.max(0, Math.floor(it.x0)); x < Math.min(img.width, Math.ceil(it.x1)); x++) { const i = (y * img.width + x) * 4; const c = cr(L, lum(img.data[i], img.data[i + 1], img.data[i + 2])); if (c < worst) worst = c; n++; }
    if (n) all.push({ th, q: q.replace(/&theme=.*/, ''), t: it.t, cls: it.cls, size: it.size, ratio: +worst.toFixed(2) });
  }
  await ctx.close();
}
await b.close();
const low = all.filter((x) => x.ratio < 4.5 && parseFloat(x.size) < 24);
const min = all.reduce((m, x) => (x.ratio < m.ratio ? x : m), { ratio: 99 });
console.log(`senaryo: ${cases.length}; ölçülen metin: ${all.length}; < 4.5: ${low.length}; en düşük: ${min.ratio} (${min.th} ${min.q} "${min.t}" ${min.cls})`);
for (const x of low.slice(0, 40)) console.log(x.ratio, x.th, x.q, JSON.stringify(x.t), x.cls, x.size);
process.exit(low.length ? 1 : 0);
