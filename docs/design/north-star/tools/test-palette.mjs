// Command palette (Ctrl+K) browser test: open/close, Turkish-folded search, REAL actions via arrow+Enter, context sensitivity,
// focus trap, Esc focus restore, shortcut dialog (from the command registry), i18n key coverage, 0 console messages, 0 external requests.
// Run: node docs/design/north-star/tools/test-palette.mjs   (exit 1 = failure)
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
import { launchHeadless } from '../../../../scripts/lib/browser.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));

const base = pathToFileURL(path.join(here, '..', 'index.html')).href;
const b = await launchHeadless();
let fails = 0, checks = 0;
const ok = (name, cond, extra = '') => { checks++; if (!cond) { fails++; console.log('FAIL', name, extra); } };

async function page(query, { W = 1440, H = 900, dsf = 1 } = {}) {
  const ctx = await b.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: dsf, locale: 'en-US' });
  const p = await ctx.newPage(); p.msgs = []; p.reqs = [];
  p.on('console', (m) => { if (['error', 'warning'].includes(m.type())) p.msgs.push(m.type() + ': ' + m.text()); });
  p.on('pageerror', (e) => p.msgs.push('pageerror: ' + e.message));
  p.on('request', (r) => { if (!/^(file|data|blob):/.test(r.url())) p.reqs.push(r.url()); });
  await p.goto(base + '?' + query); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(250);
  return p;
}
const open = async (p) => { await p.keyboard.press('Control+k'); await p.waitForTimeout(60); };
const isOpen = (p) => p.evaluate(() => !!(document.querySelector('dialog.pl-dialog') && document.querySelector('dialog.pl-dialog').open));
const type = async (p, s) => { await p.keyboard.type(s); await p.waitForTimeout(60); };
const options = (p) => p.evaluate(() => [...document.querySelectorAll('.pl-opt')].map((o) => ({ id: o.dataset.id, text: o.textContent })));
const activeText = (p) => p.evaluate(() => { const a = document.getElementById(document.getElementById('pl-input').getAttribute('aria-activedescendant') || 'x'); return a ? a.textContent : null; });

// --shots: screenshot matrix (screenshots/palette-*). Tests do not run.
// Theme x language x scale: smithy-night and minimal-light EN 100%+125%; smithy-day, minimal-dark EN 100%; TR search (smithy-night, minimal-light).
// States: empty query, "isik", no results, shortcut dialog. Context: library and reader. 125% = 1152x720 + dsf 1.25.
if (process.argv.includes('--shots')) {
  const out = path.join(here, '..', 'screenshots');
  const STATES = [['empty', []], ['isik', ['isik']], ['none', ['zzqx']], ['keys', ['keyboard shortcuts', 'ENTER']]];
  const CTX = [['library', 'view=library'], ['reader', 'view=reader&book=b01']];
  const plan = [];
  for (const th of ['smithy-night', 'minimal-light']) for (const sc of [[1440, 900, 1, '100'], [1152, 720, 1.25, '125']]) plan.push([th, 'en', sc]);
  plan.push(['smithy-day', 'en', [1440, 900, 1, '100']], ['minimal-dark', 'en', [1440, 900, 1, '100']]);
  for (const th of ['smithy-night', 'minimal-light']) plan.push([th, 'tr', [1440, 900, 1, '100'], 'isik']);
  for (const [th, lang, [W, H, dsf, tag], only] of plan) for (const [cn, cq] of CTX) for (const [sn, steps] of STATES) {
    if (only && sn !== only) continue;
    const ctx = await b.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: dsf, locale: 'en-US' });
    const p = await ctx.newPage();
    await p.goto(base + `?${cq}&theme=${th}&lang=${lang}`); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(350);
    await p.keyboard.press('Control+k'); await p.waitForTimeout(80);
    for (const st of (only === 'isik' ? ['isik'] : steps)) { if (st === 'ENTER') await p.keyboard.press('Enter'); else await p.keyboard.type(st); await p.waitForTimeout(100); }
    if (sn === 'keys') await p.waitForTimeout(150);
    const name = `palette-${sn}-${cn}-${th}-${lang}-${tag}.png`;
    await p.screenshot({ path: path.join(out, name) });
    console.log(name);
    await ctx.close();
  }
  await b.close();
  process.exit(0);
}

// 1. Matrix: 4 themes x EN/TR x (library, reader): 0 console messages, 0 network, open/close, no null/undefined/NaN in visible text
const THEMES = ['smithy-day', 'smithy-night', 'minimal-light', 'minimal-dark'];
for (const view of ['library', 'reader']) for (const th of THEMES) for (const lang of ['en', 'tr']) {
  const q = view === 'reader' ? `view=reader&book=b01&theme=${th}&lang=${lang}` : `view=library&theme=${th}&lang=${lang}`;
  const p = await page(q);
  await open(p);
  const o = await isOpen(p);
  const n = (await options(p)).length;
  const bad = await p.evaluate(() => { const d = document.querySelector('dialog.pl-dialog'); return d ? /\b(null|undefined|NaN)\b/.test(d.innerText) : true; });
  ok(`${view}/${th}/${lang} palet açılır ve komut listelenir`, o && n >= 20, `open=${o} n=${n}`);
  ok(`${view}/${th}/${lang} görünür metinde null/undefined/NaN yok`, !bad);
  await p.keyboard.press('Escape'); await p.waitForTimeout(60);
  ok(`${view}/${th}/${lang} Esc kapatır`, !(await isOpen(p)));
  ok(`${view}/${th}/${lang} konsol 0`, p.msgs.length === 0, p.msgs.join(' | '));
  ok(`${view}/${th}/${lang} dış istek 0`, p.reqs.length === 0, p.reqs.join(' '));
  await p.context().close();
}

// 2. Open/close: Ctrl+K opens, pressing it again closes; focus is restored to the previous element
{
  const p = await page('view=library&theme=smithy-night&lang=en');
  await p.focus('.ns-topbar input[type=search]');
  await open(p); ok('Ctrl+K açar', await isOpen(p));
  ok('açılışta odak arama kutusunda', await p.evaluate(() => document.activeElement && document.activeElement.id === 'pl-input'));
  ok('combobox/listbox/aria-activedescendant', await p.evaluate(() => {
    const i = document.getElementById('pl-input'), l = document.getElementById('pl-list');
    return i.getAttribute('role') === 'combobox' && l.getAttribute('role') === 'listbox' && !!document.getElementById(i.getAttribute('aria-activedescendant'));
  }));
  ok('sonuç sayısı aria-live bölgesinde', await p.evaluate(() => /\d+/.test(document.querySelector('.pl-status').textContent) && document.querySelector('.pl-status').getAttribute('aria-live') === 'polite'));
  await p.keyboard.press('Control+k'); await p.waitForTimeout(60);
  ok('Ctrl+K tekrar basınca kapanır', !(await isOpen(p)));
  await open(p); await p.keyboard.press('Escape'); await p.waitForTimeout(60);
  ok('Esc odağı önceki öğeye (arama kutusu) iade eder', await p.evaluate(() => document.activeElement && document.activeElement.matches('.ns-topbar input[type=search]')), await p.evaluate(() => document.activeElement && document.activeElement.outerHTML.slice(0, 80)));
  await p.context().close();
}

// 3. Focus trap: Tab stays inside the palette
{
  const p = await page('view=library&theme=smithy-night&lang=en');
  await open(p);
  let inside = true;
  for (let i = 0; i < 6; i++) { await p.keyboard.press('Tab'); inside = inside && await p.evaluate(() => !!document.querySelector('dialog.pl-dialog').contains(document.activeElement)); }
  ok('Tab odağı palet içinde tutar', inside);
  await p.context().close();
}

// 4. Search: Turkish folding ("isik" -> "Işık"), upper case, empty state
{
  const p = await page('view=library&theme=smithy-night&lang=en');
  await open(p); await type(p, 'isik');
  let o = await options(p);
  ok('"isik" → "Işık" içeren kitap bulunur', o.some((x) => x.id === 'book.b04' || /Işık/.test(x.text)), JSON.stringify(o.map((x) => x.text)));
  ok('"isik" sonuçları Ctrl/vurgu ile başlıkta işaretli', await p.evaluate(() => !!document.querySelector('.pl-opt .pl-mark')));
  await p.keyboard.press('Control+a'); await p.keyboard.type('ISIK'); await p.waitForTimeout(60);
  ok('büyük harf "ISIK" da bulur', (await options(p)).some((x) => /Işık/.test(x.text)));
  await p.keyboard.press('Control+a'); await p.keyboard.type('zzqx'); await p.waitForTimeout(60);
  const empty = await p.evaluate(() => ({ list: document.querySelector('.pl-list').hidden, empty: !document.querySelector('.pl-empty').hidden, txt: document.querySelector('.pl-empty').innerText }));
  ok('sonuç yoksa yol gösterici boş durum', empty.empty && empty.list && empty.txt.includes('zzqx') && empty.txt.length > 30, JSON.stringify(empty));
  ok('boş durumda "Clear search" düğmesi', await p.evaluate(() => !!document.querySelector('.pl-empty button')));
  await p.context().close();
}

// 5. Arrow + Enter: REAL actions
{
  const p = await page('view=library&theme=smithy-night&lang=en');
  await open(p); await type(p, 'theme');
  await p.keyboard.press('ArrowDown'); await p.keyboard.press('ArrowDown');
  ok('ok tuşu aktif seçimi değiştirir', (await activeText(p) || '').includes('Minimal'), await activeText(p));
  await p.keyboard.press('Enter'); await p.waitForTimeout(200);
  ok('ok + Enter: tema değişir (minimal-light)', await p.evaluate(() => document.documentElement.dataset.theme === 'minimal-light' && document.documentElement.dataset.style === 'minimal'));
  ok('palet Enter sonrası kapanır', !(await isOpen(p)));
  await open(p); await type(p, 'reading theme: sepia'); await p.keyboard.press('Enter'); await p.waitForTimeout(150);
  ok('okuma teması değişir (sepia, BS.readingTheme)', await p.evaluate(() => document.documentElement.dataset.readingTheme === 'sepia' && BS.rtChoice === 'sepia'));
  await open(p); await type(p, 'go to notes'); await p.keyboard.press('Enter'); await p.waitForTimeout(400);
  ok('görünüm değişir (notes)', await p.evaluate(() => document.documentElement.dataset.view === 'notes' && BS.view === 'notes'));
  await open(p); await type(p, 'open: sefiller'); await p.keyboard.press('Enter'); await p.waitForTimeout(500);
  ok('kitap açılır (reader, book=b01)', await p.evaluate(() => document.documentElement.dataset.view === 'reader' && location.search.includes('book=b01') && !!document.querySelector('.rd')));
  await p.context().close();
}

// 6. Context sensitivity: reader commands come first in the reader; book commands appear in the library only when searched
{
  const pr = await page('view=reader&book=b01&theme=smithy-night&lang=en');
  await open(pr);
  const g = await pr.evaluate(() => [...document.querySelectorAll('.pl-gh')].map((x) => x.textContent));
  ok('okuyucu: ilk grup "Reading"', g[0] === 'Reading', JSON.stringify(g));
  await type(pr, 'next page');
  ok('okuyucu komutu aramada bulunur', (await options(pr)).some((x) => x.id === 'read.next'));
  await pr.keyboard.press('Control+k'); await pr.waitForTimeout(60);
  const pl = await page('view=library&theme=smithy-night&lang=en');
  await open(pl);
  const gl = await pl.evaluate(() => [...document.querySelectorAll('.pl-gh')].map((x) => x.textContent));
  ok('kütüphane: ilk grup "Library"', gl[0] === 'Library', JSON.stringify(gl));
  ok('kütüphane boş sorguda kitap komutu yok', !(await pl.evaluate(() => [...document.querySelectorAll('.pl-opt')].some((o) => o.dataset.id && o.dataset.id.startsWith('book.')))));
  await type(pl, 'next page');
  ok('kütüphanede okuyucu komutu yok', !(await options(pl)).some((x) => x.id === 'read.next'));
  await pl.context().close(); await pr.context().close();
}

// 7. Reader actions really work: bookmark, font size, panel, Esc does not close the panel
{
  const p = await page('view=reader&book=b01&theme=smithy-night&lang=en');
  const bm0 = await p.evaluate(() => BS.rd.S.bm.length);
  await open(p); await type(p, 'bookmark this page'); await p.keyboard.press('Enter'); await p.waitForTimeout(150);
  ok('okuyucu: yer imi eklenir', await p.evaluate((n) => BS.rd.S.bm.length === n + 1, bm0));
  const st0 = await p.evaluate(() => BS.rd.S.ST.step);
  await open(p); await type(p, 'larger reading'); await p.keyboard.press('Enter'); await p.waitForTimeout(150);
  ok('okuyucu: yazı boyutu büyür', await p.evaluate((s) => BS.rd.S.ST.step > s, st0));
  await open(p); await type(p, 'contents: show'); await p.keyboard.press('Enter'); await p.waitForTimeout(150);
  ok('okuyucu: içindekiler paneli açılır', await p.evaluate(() => document.querySelector('.rd').dataset.panel === 'toc'));
  await open(p); await p.keyboard.press('Escape'); await p.waitForTimeout(80);
  ok('palet açıkken Esc okuyucu panelini kapatmaz', await p.evaluate(() => document.querySelector('.rd').dataset.panel === 'toc' && !(document.querySelector('dialog.pl-dialog') || {}).open));
  await p.keyboard.press('Escape'); await p.waitForTimeout(60);
  await open(p); await type(p, 'copy selection'); await p.keyboard.press('Enter'); await p.waitForTimeout(120);
  ok('seçim yokken alıntı kopyalama bildirimi (metin doğrular)', await p.evaluate(() => [...document.querySelectorAll('.ns-toast')].some((x) => /Select some text in the book first/.test(x.textContent))));
  await p.context().close();
}

// 8. Shortcut dialog: generated from the command registry, contains a Ctrl token and a dt/dd pair; Esc closes it
{
  const p = await page('view=library&theme=smithy-night&lang=en');
  await open(p); await type(p, 'keyboard shortcuts'); await p.keyboard.press('Enter'); await p.waitForTimeout(150);
  const info = await p.evaluate(() => {
    const d = [...document.querySelectorAll('dialog[open]')].find((x) => x.querySelector('.pl-kbox'));
    return d ? { n: d.querySelectorAll('dt').length, kbd: [...d.querySelectorAll('kbd')].map((k) => k.textContent).join(' ') } : null;
  });
  ok('kısayol penceresi açılır ve komut kaydından satır üretir', !!info && info.n >= 10, JSON.stringify(info && { n: info.n }));
  ok('kısayol listesinde Ctrl + K (gizli palet komutu) var', !!info && /Ctrl/.test(info.kbd) && /K/.test(info.kbd));
  await p.keyboard.press('Escape'); await p.waitForTimeout(80);
  ok('kısayol penceresi Esc ile kapanır', await p.evaluate(() => ![...document.querySelectorAll('dialog')].some((x) => x.open)));
  await p.context().close();
}

// 9. Command inventory >= 40 (library and reader), every title exists in both the EN and TR dictionaries
{
  for (const q of ['view=library&theme=smithy-night&lang=en', 'view=reader&book=b01&theme=smithy-night&lang=en']) {
    const p = await page(q);
    const r = await p.evaluate(() => {
      const all = BS.commands.all().filter((c) => !c.hidden && !String(c.id).startsWith('book.'));
      const av = BS.commands.available().filter((c) => !c.hidden && !String(c.id).startsWith('book.'));
      const keys = BS.commands.all().map((c) => typeof c.title === 'function' ? c.title() : c.title);
      const missing = keys.filter((k) => !(BS.i18n.dicts.en[k] && BS.i18n.dicts.tr[k]));
      return { total: all.length, avail: av.length, missing };
    });
    ok(`komut envanteri ≥ 40 (${q.includes('reader') ? 'okuyucu' : 'kütüphane'}: ${r.avail})`, r.avail >= 40, JSON.stringify(r.avail));
    ok('her komut başlığı EN ve TR sözlüğünde', r.missing.length === 0, r.missing.join(','));
    await p.context().close();
  }
}

// 10. Recently used commands come first
{
  const p = await page('view=library&theme=smithy-night&lang=en');
  await open(p); await type(p, 'minimal dark'); await p.keyboard.press('Enter'); await p.waitForTimeout(150);
  await open(p);
  const g = await p.evaluate(() => [...document.querySelectorAll('.pl-gh')].map((x) => x.textContent));
  ok('son kullanılanlar en üstte', g[0] === 'Recent', JSON.stringify(g.slice(0, 2)));
  await p.context().close();
}

// 11. Narrow window and 125% scale: the palette opens without overflow (dialog width fits the window)
for (const [W, H, dsf] of [[1152, 720, 1.25], [1100, 700, 1]]) {
  const p = await page('view=reader&book=b00&theme=minimal-light&lang=tr', { W, H, dsf });
  await open(p);
  const r = await p.evaluate(() => { const d = document.querySelector('dialog.pl-dialog').getBoundingClientRect(); return { w: d.width, x: d.x, right: d.right, vw: innerWidth }; });
  ok(`dar ${W}×${H} dsf${dsf}: palet pencereye sığar`, r.x >= 0 && r.right <= r.vw + 1, JSON.stringify(r));
  await p.context().close();
}

await b.close();
console.log(`\n${checks} kontrol, ${fails} başarısız`);
process.exit(fails ? 1 : 0);
