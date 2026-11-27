// Screenshot matrix. Usage: node tools/matrix.mjs [filter]   (filter: text that appears in the file name)
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { launchHeadless } from '../../../../scripts/lib/browser.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));

const out = path.join(here, '..', 'screenshots'); fs.mkdirSync(out, { recursive: true });
const T = ['smithy-night', 'smithy-day', 'minimal-light', 'minimal-dark'];
const J = []; // [file, query, W, H, dsf, action]
// real 125%: viewport 1152×720 (= 1440×900 logical screen / 1.25) + deviceScaleFactor 1.25 → screenshot 1440×900
const sizes = { 100: [1440, 900, 1], 125: [1152, 720, 1.25] };
for (const th of T) for (const lang of ['en', 'tr']) for (const sc of [100, 125]) {
  if (lang === 'tr' && sc === 125 && !['smithy-night', 'minimal-light'].includes(th)) continue;
  J.push([`library-${th}-${lang}-${sc}`, `view=library&theme=${th}&lang=${lang}`, ...sizes[sc]]);
}
const extra = (n, q, W, H, d, a) => J.push([n, q, W, H, d, a]);
extra('library-empty-smithy-night-en-100', 'view=library&theme=smithy-night&lang=en&state=empty', 1440, 900, 1);
extra('library-empty-smithy-day-en-100', 'view=library&theme=smithy-day&lang=en&state=empty', 1440, 900, 1);
extra('library-empty-minimal-light-en-100', 'view=library&theme=minimal-light&lang=en&state=empty', 1440, 900, 1);
extra('library-empty-smithy-night-tr-100', 'view=library&theme=smithy-night&lang=tr&state=empty', 1440, 900, 1);
extra('library-noresult-smithy-night-en-100', 'view=library&theme=smithy-night&lang=en&q=zzqx', 1440, 900, 1);
extra('library-noresult-minimal-light-en-100', 'view=library&theme=minimal-light&lang=en&q=zzqx', 1440, 900, 1);
extra('library-search-isik-smithy-night-tr-100', 'view=library&theme=smithy-night&lang=tr&q=isik', 1440, 900, 1);
extra('library-error-smithy-night-en-100', 'view=library&theme=smithy-night&lang=en&q=anna', 1440, 900, 1, "document.querySelector('.bk-relink').click()");
extra('library-error-card-smithy-night-en-100', 'view=library&theme=smithy-night&lang=en&q=anna', 1440, 900, 1);
extra('library-error-minimal-light-en-100', 'view=library&theme=minimal-light&lang=en&q=anna&mode=list', 1440, 900, 1);
extra('library-list-smithy-night-en-100', 'view=library&theme=smithy-night&lang=en&mode=list', 1440, 900, 1);
extra('library-list-minimal-light-en-100', 'view=library&theme=minimal-light&lang=en&mode=list', 1440, 900, 1);
extra('library-grid-smithy-night-en-100', 'view=library&theme=smithy-night&lang=en&mode=grid', 1440, 900, 1);
extra('library-grid-compact-minimal-dark-en-100', 'view=library&theme=minimal-dark&lang=en&mode=grid&density=compact', 1440, 900, 1);
extra('library-narrow-smithy-night-en-100', 'view=library&theme=smithy-night&lang=en', 1100, 700, 1);
extra('library-narrow-minimal-light-en-100', 'view=library&theme=minimal-light&lang=en', 1100, 700, 1);
extra('library-loading-smithy-night-en-100', 'view=library&theme=smithy-night&lang=en&state=loading', 1440, 900, 1);
extra('library-loading-minimal-light-en-100', 'view=library&theme=minimal-light&lang=en&state=loading', 1440, 900, 1);
extra('library-personalize-smithy-night-en-100', 'view=library&theme=smithy-night&lang=en', 1440, 900, 1, "document.querySelector('.ns-pers').click()");
extra('library-menu-smithy-night-en-100', 'view=library&theme=smithy-night&lang=en', 1440, 900, 1, "document.querySelectorAll('.lib-menu-btn')[1].click()");
extra('library-smithy-night-en-125-wide', 'view=library&theme=smithy-night&lang=en', 1440, 900, 1.25);   // 1440 css px + dsf 1.25 (medium layout)
extra('library-200-smithy-night-en', 'view=library&theme=smithy-night&lang=en', 720, 450, 2);
extra('library-200-minimal-light-en', 'view=library&theme=minimal-light&lang=en', 720, 450, 2);
extra('library-states-smithy-night-en-100', 'view=library&theme=smithy-night&lang=en', 1440, 900, 1, async (p) => { await p.evaluate(() => document.querySelectorAll('.bk-link')[2].focus()); await p.hover('.bk[data-id="b02"]'); });
extra('library-states-smithy-day-en-100', 'view=library&theme=smithy-day&lang=en', 1440, 900, 1, async (p) => { await p.evaluate(() => document.querySelectorAll('.bk-link')[2].focus()); await p.hover('.bk[data-id="b02"]'); });
extra('library-states-minimal-light-en-100', 'view=library&theme=minimal-light&lang=en', 1440, 900, 1, async (p) => { await p.evaluate(() => { var l = document.querySelectorAll('.bk-link'); l[2].focus(); }); await p.hover('.bk[data-id="b02"]'); });
const filt = process.argv[2];
const b = await launchHeadless();
let bad = 0;
for (const [name, q, W, H, d, act] of J) {
  if (filt && !name.includes(filt)) continue;
  const ctx = await b.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: d });
  const p = await ctx.newPage(); const msgs = [], reqs = [];
  p.on('console', (m) => { if (['error', 'warning'].includes(m.type())) msgs.push(m.type() + ': ' + m.text()); });
  p.on('pageerror', (e) => msgs.push('pageerror: ' + e.message));
  p.on('request', (r) => { if (!r.url().startsWith('file:') && !r.url().startsWith('data:')) reqs.push(r.url()); });
  await p.goto(pathToFileURL(path.join(here, '..', 'index.html')).href + '?' + q);
  await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(250);
  if (typeof act === 'function') { await act(p); await p.waitForTimeout(800); } else if (act) { await p.evaluate(act); await p.waitForTimeout(300); }
  await p.screenshot({ path: path.join(out, name + '.png') });
  if (msgs.length || reqs.length) { bad++; console.log('SORUN', name, msgs, reqs); }
  await ctx.close();
}
await b.close();
console.log('bitti; sorunlu:', bad);
