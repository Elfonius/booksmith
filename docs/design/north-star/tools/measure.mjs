// 300-book stress measurement: first setup, mode change, search, scroll frame time. Usage: node tools/measure.mjs [n]
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchHeadless } from '../../../../scripts/lib/browser.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));

const N = +(process.argv[2] || 300);
const b = await launchHeadless();
const res = {};
for (const theme of ['smithy-night', 'minimal-light']) {
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const p = await ctx.newPage();
  await p.goto(pathToFileURL(path.join(here, '..', 'index.html')).href + `?view=library&theme=${theme}&lang=en&stress=${N}`);
  await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(500);
  const out = await p.evaluate(async (theme) => {
    const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const time = async (fn, reps = 5) => { const xs = []; for (let i = 0; i < reps; i++) { const t0 = performance.now(); fn(); void document.body.offsetHeight; await frame(); xs.push(performance.now() - t0); } xs.sort((a, c) => a - c); return { median: +xs[Math.floor(xs.length / 2)].toFixed(1), max: +xs[xs.length - 1].toFixed(1) }; };
    const D = BS.libDebug, r = { books: D.count(), mountMs: +BS.perf.mountMs.toFixed(1), dom: document.getElementsByTagName('*').length };
    const modes = theme.startsWith('smithy') ? ['shelf', 'grid', 'list'] : ['grid', 'list'];
    r.modes = {};
    for (const m of modes) { r.modes[m] = await time(() => D.setMode(m === 'shelf' ? 'shelf' : m)); }
    D.setMode(modes[0]);
    r.search = {};
    for (const q of ['i', 'isik', 'işık', 'zzqx', '']) r.search[q || '(boş)'] = await time(() => D.setQuery(q), 3);
    r.sort = {}; for (const s of ['title', 'author', 'progress', 'recent']) r.sort[s] = await time(() => D.setSort(s), 3);
    // scroll: frame interval
    const out = {};
    for (const m of modes) {
      D.setMode(m); await frame(); const sc = D.scroller(), max = sc.scrollHeight - sc.clientHeight, deltas = []; let last = performance.now();
      for (let y = 0; y <= max; y += 60) { sc.scrollTop = y; await new Promise((res) => requestAnimationFrame(res)); const now = performance.now(); deltas.push(now - last); last = now; }
      deltas.sort((a, c) => a - c); out[m] = { scrollHeightPx: sc.scrollHeight, frames: deltas.length, p50: +deltas[Math.floor(deltas.length * 0.5)].toFixed(1), p95: +deltas[Math.floor(deltas.length * 0.95)].toFixed(1), max: +deltas[deltas.length - 1].toFixed(1) };
    }
    r.scrollFrameMs = out; return r;
  }, theme);
  res[theme] = out; await ctx.close();
}
console.log(JSON.stringify(res, null, 1));
await b.close();
