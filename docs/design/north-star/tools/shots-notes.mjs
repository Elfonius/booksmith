// Notes / Highlights / Bookmarks screenshot matrix. Usage: node tools/shots-notes.mjs [filter]  (filter: text that appears in the file name)
// 125% = viewport 1152×720 + deviceScaleFactor 1.25 (screenshot 1440×900), same method as matrix.mjs.
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import { launchHeadless } from '../../../../scripts/lib/browser.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));

const out = path.join(here, '..', 'screenshots'); fs.mkdirSync(out, { recursive: true });
const T = ['smithy-night', 'smithy-day', 'minimal-light', 'minimal-dark'];
const J = [];
const add = (n, q, W = 1440, H = 900, d = 1, act) => J.push([n, q, W, H, d, act]);
for (const th of T) add(`notes-${th}-en-100`, `view=notes&theme=${th}&lang=en`);
for (const th of ['smithy-night', 'minimal-light']) add(`notes-${th}-en-125`, `view=notes&theme=${th}&lang=en`, 1152, 720, 1.25);
add('notes-smithy-night-tr-100', 'view=notes&theme=smithy-night&lang=tr');
add('notes-minimal-light-tr-100', 'view=notes&theme=minimal-light&lang=tr');
for (const th of ['smithy-night', 'smithy-day', 'minimal-light']) add(`notes-bybook-${th}-en-100`, `view=notes&theme=${th}&lang=en&grp=book`);
for (const th of ['smithy-night', 'minimal-dark']) add(`notes-bymeaning-${th}-en-100`, `view=notes&theme=${th}&lang=en&grp=meaning`);
for (const th of ['smithy-night', 'minimal-light']) add(`notes-questions-${th}-en-100`, `view=notes&theme=${th}&lang=en&mean=question`);
for (const th of ['smithy-night', 'smithy-day', 'minimal-light']) add(`notes-orphan-${th}-en-100`, `view=notes&theme=${th}&lang=en&attn=1`);
for (const th of ['smithy-night', 'smithy-day', 'minimal-light']) add(`notes-empty-${th}-en-100`, `view=notes&theme=${th}&lang=en&state=empty`);
add('notes-empty-smithy-night-tr-100', 'view=notes&theme=smithy-night&lang=tr&state=empty');
for (const th of ['smithy-night', 'minimal-light']) add(`notes-loading-${th}-en-100`, `view=notes&theme=${th}&lang=en&state=loading`);
add('notes-noresult-smithy-night-en-100', 'view=notes&theme=smithy-night&lang=en&q=zzqx');
add('notes-search-isik-smithy-night-tr-100', 'view=notes&theme=smithy-night&lang=tr&q=isik');
add('notes-search-isik-minimal-light-en-100', 'view=notes&theme=minimal-light&lang=en&q=ISIK');
for (const th of ['smithy-night', 'minimal-light']) add(`notes-narrow-${th}-en-100`, `view=notes&theme=${th}&lang=en`, 1100, 700);
add('notes-today-smithy-night-narrow-100', 'view=notes&theme=smithy-night&lang=en', 1100, 700, 1, async (p) => { await p.click('.nx-today-btn'); });
add('notes-select-smithy-night-en-100', 'view=notes&theme=smithy-night&lang=en', 1440, 900, 1, async (p) => { await p.click('.nx-selbtn'); await p.click('.nx-card:nth-child(1) .nx-check', { force: true }); await p.click('.nx-card:nth-child(3) .nx-check', { force: true }); });
add('notes-edit-smithy-night-en-100', 'view=notes&theme=smithy-night&lang=en', 1440, 900, 1, async (p) => { await p.evaluate(() => document.querySelectorAll('.nx-card')[2].focus()); await p.keyboard.press('e'); await p.keyboard.type(' (edit in progress)'); });
add('notes-edit-minimal-light-en-100', 'view=notes&theme=minimal-light&lang=en', 1440, 900, 1, async (p) => { await p.evaluate(() => document.querySelectorAll('.nx-card')[2].focus()); await p.keyboard.press('e'); await p.keyboard.type(' (edit in progress)'); });
add('notes-menu-smithy-night-en-100', 'view=notes&theme=smithy-night&lang=en', 1440, 900, 1, async (p) => { await p.hover('.nx-card:nth-child(4)'); await p.click('.nx-card:nth-child(4) [data-do="more"]'); });
add('notes-filters-smithy-night-en-100', 'view=notes&theme=smithy-night&lang=en', 1440, 900, 1, async (p) => { await p.click('.nx-menu-btn >> nth=0'); });
add('notes-undo-smithy-night-en-100', 'view=notes&theme=smithy-night&lang=en', 1440, 900, 1, async (p) => { await p.evaluate(() => document.querySelectorAll('.nx-card')[1].focus()); await p.keyboard.press('Delete'); });
add('notes-reattach-smithy-night-en-100', 'view=notes&theme=smithy-night&lang=en&attn=1', 1440, 900, 1, async (p) => { await p.click('.nx-card[data-anchor="orphaned"] [data-do="reattach"]', { force: true }); });
// export
const expOpen = async (p) => { await p.click('.nx-export'); await p.waitForTimeout(250); };
for (const th of ['smithy-night', 'smithy-day', 'minimal-light']) add(`notes-export-markdown-${th}-en-100`, `view=notes&theme=${th}&lang=en&grp=book&bk=b02`, 1440, 900, 1, expOpen);
add('notes-export-json-smithy-night-en-100', 'view=notes&theme=smithy-night&lang=en&grp=book&bk=b02', 1440, 900, 1, async (p) => { await expOpen(p); await p.click('#nx-tab-json'); });
add('notes-export-csv-smithy-night-en-100', 'view=notes&theme=smithy-night&lang=en&grp=book&bk=b02', 1440, 900, 1, async (p) => { await expOpen(p); await p.click('#nx-tab-csv'); });
add('notes-export-json-minimal-light-en-100', 'view=notes&theme=minimal-light&lang=en&grp=book&bk=b02', 1440, 900, 1, async (p) => { await expOpen(p); await p.click('#nx-tab-json'); });
add('notes-export-csv-minimal-light-en-100', 'view=notes&theme=minimal-light&lang=en&grp=book&bk=b02', 1440, 900, 1, async (p) => { await expOpen(p); await p.click('#nx-tab-csv'); });
const hostile = async (p) => { await expOpen(p); await p.click('input[name="nx-scope"][value="library"]'); await p.waitForTimeout(150); await p.selectOption('.nx-pv-h select', { label: 'Local-First Software Notes.md' }); await p.evaluate(() => { const d = document.querySelector('.nx-ex'); if (d) d.open = true; const pre = document.querySelector('pre.nx-pre'); const i = pre.textContent.indexOf('Secret'); if (i > 0) pre.scrollTop = Math.max(0, pre.scrollHeight * (i / pre.textContent.length) - 40); document.querySelector('.nx-ex').scrollIntoView({ block: 'center' }); }); };
add('notes-export-hostile-smithy-night-en-100', 'view=notes&theme=smithy-night&lang=en', 1440, 900, 1, hostile);
add('notes-export-hostile-minimal-light-en-100', 'view=notes&theme=minimal-light&lang=en', 1440, 900, 1, hostile);
add('notes-export-done-smithy-night-en-100', 'view=notes&theme=smithy-night&lang=en&grp=book&bk=b02', 1440, 900, 1, async (p) => { await expOpen(p); const dl = p.waitForEvent('download'); await p.click('dialog[open] .ns-btn-primary'); await dl; await p.waitForTimeout(150); });
add('notes-export-error-smithy-night-en-100', 'view=notes&theme=smithy-night&lang=en&grp=book&bk=b02&exportfail=1', 1440, 900, 1, async (p) => { await expOpen(p); await p.click('dialog[open] .ns-btn-primary'); await p.waitForTimeout(150); });
add('notes-export-error-minimal-light-tr-100', 'view=notes&theme=minimal-light&lang=tr&grp=book&bk=b02&exportfail=1', 1440, 900, 1, async (p) => { await expOpen(p); await p.click('dialog[open] .ns-btn-primary'); await p.waitForTimeout(150); });
add('notes-export-markdown-smithy-night-tr-100', 'view=notes&theme=smithy-night&lang=tr&grp=book&bk=b00', 1440, 900, 1, expOpen);
add('notes-export-markdown-smithy-night-en-125', 'view=notes&theme=smithy-night&lang=en&grp=book&bk=b02', 1152, 720, 1.25, expOpen);
// quote card
const qc = (id) => async (p) => { await p.evaluate((x) => BS.nx.openQuoteCard(BS.notesStore.get(x)), id); await p.waitForTimeout(700); };
for (const th of T) add(`notes-qcard-${th}-en-100`, `view=notes&theme=${th}&lang=en`, 1440, 900, 1, qc('n06'));
add('notes-qcard-smithy-night-tr-100', 'view=notes&theme=smithy-night&lang=tr', 1440, 900, 1, qc('n13'));
// highlights (type filter) and bookmarks
for (const th of T) add(`notes-highlights-${th}-en-100`, `view=notes&type=hl&theme=${th}&lang=en`);
add('notes-onlynotes-smithy-night-en-100', 'view=notes&type=note&theme=smithy-night&lang=en');
add('notes-highlights-minimal-light-tr-100', 'view=notes&type=hl&theme=minimal-light&lang=tr');
add('notes-highlights-smithy-night-en-125', 'view=notes&type=hl&theme=smithy-night&lang=en', 1152, 720, 1.25);
add('notes-highlights-filter-smithy-night-en-100', 'view=notes&type=hl&theme=smithy-night&lang=en&mean=idea,question');
add('notes-highlights-empty-smithy-night-en-100', 'view=notes&type=hl&theme=smithy-night&lang=en&state=empty');
for (const th of T) add(`bookmarks-${th}-en-100`, `view=bookmarks&theme=${th}&lang=en`);
add('bookmarks-minimal-light-tr-100', 'view=bookmarks&theme=minimal-light&lang=tr');
add('bookmarks-smithy-night-en-125', 'view=bookmarks&theme=smithy-night&lang=en', 1152, 720, 1.25);
add('bookmarks-empty-smithy-night-en-100', 'view=bookmarks&theme=smithy-night&lang=en&state=empty');
add('bookmarks-empty-minimal-light-en-100', 'view=bookmarks&theme=minimal-light&lang=en&state=empty');
add('bookmarks-loading-smithy-night-en-100', 'view=bookmarks&theme=smithy-night&lang=en&state=loading');
add('bookmarks-narrow-smithy-night-en-100', 'view=bookmarks&theme=smithy-night&lang=en', 1100, 700);
add('notes-highlights-narrow-minimal-light-en-100', 'view=notes&type=hl&theme=minimal-light&lang=en', 1100, 700);
add('notes-200-smithy-night-en', 'view=notes&theme=smithy-night&lang=en', 720, 450, 2);

const filt = process.argv[2];
const b = await launchHeadless();
let bad = 0;
for (const [name, q, W, H, d, act] of J) {
  if (filt && !name.includes(filt)) continue;
  const ctx = await b.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: d, acceptDownloads: true, permissions: ['clipboard-read', 'clipboard-write'] });
  const p = await ctx.newPage(); const msgs = [], reqs = [];
  p.on('console', (m) => { if (['error', 'warning'].includes(m.type())) msgs.push(m.type() + ': ' + m.text()); });
  p.on('pageerror', (e) => msgs.push('pageerror: ' + e.message));
  p.on('request', (r) => { if (!/^(file|data|blob):/.test(r.url())) reqs.push(r.url()); });
  await p.goto(pathToFileURL(path.join(here, '..', 'index.html')).href + '?' + q);
  await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(350);
  try { if (act) { await act(p); await p.waitForTimeout(500); } } catch (e) { msgs.push('eylem: ' + e.message.split('\n')[0]); }
  await p.screenshot({ path: path.join(out, name + '.png') });
  if (msgs.length || reqs.length) { bad++; console.log('SORUN', name, msgs, reqs); }
  await ctx.close();
}
await b.close();
console.log('bitti; sorunlu:', bad);
