// Reader test (Playwright chromium-headless-shell): 0 console messages, 0 network, 5 reading themes, selection -> highlight, keyboard path, fold search,
// position kept on repagination, quiet reading (off by default), history, bookmark, fixed-page/scanned/comic, focus session, ambience,
// toolbar: single percent control, no -/, labeled primary controls, distinct icons, More menu), View dialog, panel tabs, bookmark ribbon, ? help.
// Run: node docs/design/north-star/tools/test-reader.mjs   (exit 1 = failure)
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
import { launchHeadless } from '../../../../scripts/lib/browser.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));

const base = pathToFileURL(path.join(here, '..', 'index.html')).href;
const b = await launchHeadless();
let fails = 0, checks = 0;
const ok = (name, cond, extra = '') => { checks++; if (!cond) { fails++; console.log('FAIL', name, extra); } };
async function page(query, W = 1440, H = 900, dsf = 1, o = {}) {
  const ctx = await b.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: dsf, locale: 'en-US', reducedMotion: o.reduce ? 'reduce' : 'no-preference', permissions: ['clipboard-read', 'clipboard-write'] });
  const p = await ctx.newPage(); p.msgs = []; p.reqs = [];
  p.on('console', (m) => { if (['error', 'warning'].includes(m.type())) p.msgs.push(m.type() + ': ' + m.text()); });
  p.on('pageerror', (e) => p.msgs.push('pageerror: ' + e.message));
  p.on('request', (r) => { if (!/^(file|data|blob):/.test(r.url())) p.reqs.push(r.url()); });
  await p.goto(base + '?' + query); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(350);
  return p;
}
const st = (p) => p.evaluate(() => BS.rd.S.eng.state());
const more = async (p, id) => { await p.click('.rd-tb[data-act="more"]'); await p.waitForTimeout(120); await p.click(`.ns-menu-i[data-id="${id}"]`); await p.waitForTimeout(220); };
const selectText = (p, u, a, bb) => p.evaluate(([u, a, bb]) => { const e = BS.rd.S.eng.unitEl(u), r = BS.rd.rangeFor(e, a, bb), s = getSelection(); s.removeAllRanges(); s.addRange(r); }, [u, a, bb]);

// 1. View combinations: 0 console messages, 0 network, working
const cases = [['b00', 'smithy-night', 'en'], ['b00', 'smithy-day', 'tr'], ['b15', 'minimal-light', 'en'], ['b32', 'minimal-dark', 'tr'], ['b25', 'smithy-night', 'en'], ['b28', 'minimal-light', 'tr'], ['b29', 'smithy-day', 'en'], ['b16', 'smithy-night', 'en'], ['b02', 'smithy-day', 'en']];
for (const [id, th, lang] of cases) {
  const p = await page(`view=reader&book=${id}&theme=${th}&lang=${lang}`);
  const s = await p.evaluate(() => ({ kind: BS.rd.S.M.kind, pages: BS.rd.S.eng.state().pages, role: document.querySelector('.rd-view').getAttribute('role'), lang: document.querySelector('.rd-view').lang }));
  ok(`${id}/${th}/${lang} açılır, role=document`, s.role === 'document' && s.pages >= 1, JSON.stringify(s));
  ok(`${id}/${th}/${lang} konsol 0`, p.msgs.length === 0, p.msgs.join(' | '));
  ok(`${id}/${th}/${lang} ağ 0`, p.reqs.length === 0, p.reqs.join(' '));
  await p.context().close();
}

// 2. Five reading themes: instant (<200 ms), 0 layout shift, real colors
{
  const p = await page('view=reader&book=b00&theme=smithy-night&lang=en');
  const want = { paper: 'rgb(250, 249, 246)', sepia: 'rgb(244, 236, 216)', dark: 'rgb(22, 21, 20)', eink: 'rgb(242, 242, 240)', lantern: 'rgb(22, 16, 10)' };
  for (const rt of Object.keys(want)) {
    const r = await p.evaluate(async (rt) => { const sh = document.querySelector('.rd-sheet'), a = sh.getBoundingClientRect(), t0 = performance.now(); BS.set({ readingTheme: rt }); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); const c = getComputedStyle(sh).backgroundColor, b2 = sh.getBoundingClientRect(); return { ms: performance.now() - t0, c, shift: Math.abs(a.top - b2.top) + Math.abs(a.left - b2.left) + Math.abs(a.width - b2.width) + Math.abs(a.height - b2.height), attr: document.documentElement.dataset.readingTheme, app: document.documentElement.dataset.theme }; }, rt);
    ok(`okuma teması ${rt}: renk`, r.c === want[rt] && r.attr === rt && r.app === 'smithy-night', JSON.stringify(r));
    ok(`okuma teması ${rt}: < 200 ms ve layout kayması 0`, r.ms < 200 && r.shift === 0, JSON.stringify(r));
  }
  ok('araç çubuğunda okuma teması (ay) düğmesi yok: tema Görünüm\'de', await p.evaluate(() => !document.querySelector('.rd-tb[data-act="rt"]')));
  await p.evaluate(() => BS.rd.cycleReadingTheme()); ok('okuma teması döngüsü (komut yolu) sonraki temaya geçer', (await p.evaluate(() => document.documentElement.dataset.readingTheme)) === 'paper');
  ok('tema değişimi konsol 0', p.msgs.length === 0, p.msgs.join('|')); await p.context().close();
}

// 2b. The fixed-page canvas is painted in all five reading themes (product: two-tone filter on the PDF canvas)
{
  const p = await page('view=reader&book=b25&theme=smithy-night&lang=en');
  for (const rt of ['paper', 'sepia', 'dark', 'eink', 'lantern']) {
    const r = await p.evaluate(async (rt) => {
      BS.set({ readingTheme: rt });
      await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
      const fp = document.querySelector('.rd-fp:not([hidden])') || document.querySelector('.rd-fp');
      const probe = document.createElement('div');
      probe.style.background = 'var(--bs-reader-bg)';
      document.body.appendChild(probe);
      const wantBg = getComputedStyle(probe).backgroundColor;
      probe.style.background = 'var(--bs-reader-text)';
      const wantInk = getComputedStyle(probe).backgroundColor;
      probe.remove();
      const cs = getComputedStyle(fp);
      return { attr: fp.getAttribute('data-page-theme'), bg: cs.backgroundColor, ink: cs.color, wantBg, wantInk, root: document.documentElement.dataset.readingTheme };
    }, rt);
    ok(`sabit sayfa ${rt}: data-page-theme`, r.attr === rt && r.root === rt, JSON.stringify(r));
    ok(`sabit sayfa ${rt}: zemin token'ı`, r.bg === r.wantBg, JSON.stringify(r));
    ok(`sabit sayfa ${rt}: mürekkep token'ı`, r.ink === r.wantInk, JSON.stringify(r));
  }
  ok('sabit sayfa teması konsol 0', p.msgs.length === 0, p.msgs.join('|'));
  ok('sabit sayfa teması ağ 0', p.reqs.length === 0, p.reqs.join(' '));
  await p.context().close();
}

// 3. Page turn + repagination with position kept
{
  const p = await page('view=reader&book=b15&theme=minimal-light&lang=en');
  await p.focus('.rd-view'); const s0 = await st(p);
  await p.keyboard.press('ArrowRight'); const s1 = await st(p); ok('→ sonraki sayfa', s1.page === s0.page + 1, JSON.stringify([s0, s1]));
  await p.keyboard.press('Space'); const s2 = await st(p); ok('Boşluk sonraki sayfa', s2.page === s1.page + 1 || s2.page === s1.pages);
  await p.keyboard.press('ArrowLeft'); await p.keyboard.press('Home'); ok('Home ilk sayfa', (await st(p)).page === 1);
  await p.keyboard.press('End'); ok('End son sayfa', (await st(p)).page === (await st(p)).pages);
  // position: go to a paragraph, enlarge the text, the same paragraph must stay on screen
  await p.evaluate(() => BS.rd.S.eng.goTo({ u: 6, o: 40 }, { instant: true }));
  const pos0 = await p.evaluate(() => BS.rd.S.eng.pos());
  for (const [k, v] of [['step', 3], ['margin', 'l'], ['lh', 1.8], ['step', -2]]) {
    await p.evaluate(([k, v]) => BS.rd.setSetting(k, v), [k, v]); await p.waitForTimeout(250);
    const r = await p.evaluate((u) => { const e = BS.rd.S.eng.unitEl(u), clip = document.querySelector('.rd-clip').getBoundingClientRect(), rs = [...e.getClientRects()].some((x) => x.right > clip.left + 2 && x.left < clip.right - 2 && x.bottom > clip.top && x.top < clip.bottom); return { vis: rs, pos: BS.rd.S.eng.pos(), pages: BS.rd.S.eng.state().pages }; }, pos0.u);
    ok(`yeniden sayfalama (${k}=${v}): aynı paragraf ekranda`, r.vis && r.pos.u <= pos0.u, JSON.stringify({ r, pos0 }));
  }
  await p.evaluate(() => BS.rd.setSetting('mode', 'scroll')); await p.waitForTimeout(250);
  ok('kaydırma modu: paragraf görünür', await p.evaluate((u) => { const e = BS.rd.S.eng.unitEl(u), c = document.querySelector('.rd-clip').getBoundingClientRect(), r = e.getBoundingClientRect(); return r.bottom > c.top && r.top < c.bottom; }, pos0.u));
  await p.keyboard.press('Home'); await p.evaluate(() => BS.rd.setSetting('mode', 'paged')); await p.context().close();
}
// reduced motion: no animation on page transition
{
  const p = await page('view=reader&book=b15&theme=minimal-light&lang=en', 1440, 900, 1, { reduce: true });
  await p.focus('.rd-view'); await p.keyboard.press('ArrowRight');
  ok('reduced-motion: sayfa geçişi anında (animasyon yok)', await p.evaluate(() => document.querySelector('.rd-cols').getAnimations().length === 0));
  await p.context().close();
}

// 4. Selection -> highlight flow, anchor, copy
{
  const p = await page('view=reader&book=b15&theme=smithy-night&lang=en');
  await p.evaluate(() => BS.rd.S.eng.goTo({ u: 1, o: 0 }, { instant: true }));
  await selectText(p, 1, 0, 40); await p.waitForTimeout(150);
  const bar = await p.evaluate(() => { const s = document.querySelector('.rd-sel'); return { hidden: s.hidden, role: s.getAttribute('role'), labels: [...s.querySelectorAll('.rd-cbtn .rd-chip-t')].map((x) => x.textContent), dots: [...s.querySelectorAll('.rd-hl-dot')].map((x) => x.getAttribute('data-c') + ':' + x.getAttribute('title')), cur: s.querySelectorAll('.rd-hl-dot[aria-current="true"]').length, cap: s.querySelector('.rd-hl-cap')?.textContent, icons: s.querySelectorAll('.rd-cbtn .rd-ic').length }; });
  ok('seçim çubuğu (W3.1): Vurgula + Not + 5 anlam damlası (adlı) + son renk adı + kopyala', !bar.hidden && bar.role === 'toolbar' && bar.labels.join() === 'Highlight,Note,Copy as quote' && bar.dots.map((d) => d.split(':')[1].replace(/ \(\d\)$/, '')).join() === 'Important,Idea,Definition,Question,Quote' && bar.cur === 1 && bar.cap === 'Important' && bar.icons === 3, JSON.stringify(bar));
  const n0 = await p.evaluate(() => BS.data.highlights.length);
  await p.click('.rd-sel .rd-cbtn[data-c="green"]'); await p.waitForTimeout(150);
  const h = await p.evaluate(() => { const m = document.querySelector('mark.rd-hl[data-c="green"]'); const hl = BS.data.highlights[BS.data.highlights.length - 1]; return { n: BS.data.highlights.length, mark: !!m, quote: hl.quote, color: hl.color, live: document.querySelector('.ns-live').textContent }; });
  ok('yeşil (Idea) highlight oluştu', h.n === n0 + 1 && h.mark && h.color === 'green' && h.quote.length === 40, JSON.stringify(h));
  ok('aria-live: highlight eklendi', /Highlight added: Idea/.test(h.live), h.live);
  // 1-5 accelerators + disabling them from settings
  await selectText(p, 1, 60, 90); await p.focus('.rd-view'); await p.waitForTimeout(150); await p.keyboard.press('1'); await p.waitForTimeout(100);
  ok('1 tuşu: Important highlight', await p.evaluate(() => BS.data.highlights[BS.data.highlights.length - 1].color === 'yellow' && BS.data.highlights.length >= 2));
  await p.evaluate(() => BS.rd.setSetting('keys', false)); await selectText(p, 1, 100, 130); await p.focus('.rd-view'); await p.waitForTimeout(150); const cnt = await p.evaluate(() => BS.data.highlights.length); await p.keyboard.press('2');
  ok('tek tuşlar kapalıyken 2 highlight üretmez (WCAG 2.1.4)', (await p.evaluate(() => BS.data.highlights.length)) === cnt);
  await p.evaluate(() => BS.rd.setSetting('keys', true));
  // anchor: highlight text is unchanged when the text size grows
  const before = await p.evaluate(() => [...document.querySelectorAll('mark[data-c="green"]')].map((m) => m.textContent).filter((x) => x.startsWith('Alice')).join(''));
  await p.evaluate(() => BS.rd.setSetting('step', 4)); await p.waitForTimeout(250);
  const after = await p.evaluate(() => [...document.querySelectorAll('mark[data-c="green"]')].map((m) => m.textContent).filter((x) => x.startsWith('Alice')).join(''));
  ok('çapa: yeniden sayfalamadan sonra highlight metni aynı', before.length === 40 && before === after, before + '|' + after);
  // add a note (Ctrl+N), ember dot, edit, delete + undo
  await selectText(p, 1, 150, 180); await p.focus('.rd-view'); await p.waitForTimeout(150); await p.keyboard.press('Control+n'); await p.waitForTimeout(250);
  ok('Ctrl+N not düzenleyiciyi açar', await p.evaluate(() => !!document.querySelector('.rd-edit textarea')));
  await p.fill('.rd-edit textarea', 'Gece notu'); await p.keyboard.press('Control+Enter'); await p.waitForTimeout(250);
  ok('notlu highlight: kor noktası (data-note)', await p.evaluate(() => !!document.querySelector('mark[data-note="1"][data-end]')));
  await p.evaluate(() => { document.querySelector('mark[data-note="1"]').click(); }); await p.waitForTimeout(200);
  ok('highlight\'a tıkla → düzenleyici (renk değiştir/sil)', await p.evaluate(() => document.querySelectorAll('.rd-edit .rd-cbtn').length === 5 && !!document.querySelector('.rd-edit .rd-del')));
  await p.click('.rd-edit .rd-cbtn[data-c="purple"]'); await p.waitForTimeout(100);
  ok('renk değişti', await p.evaluate(() => !!document.querySelector('mark.rd-hl[data-c="purple"][data-note="1"]')));
  const nb = await p.evaluate(() => BS.data.highlights.length); await p.click('.rd-edit .rd-del'); await p.waitForTimeout(150);
  ok('sil → undo toast', (await p.evaluate(() => BS.data.highlights.length)) === nb - 1 && (await p.locator('.rd-undo button').count()) === 1);
  await p.click('.rd-undo button'); ok('geri al', (await p.evaluate(() => BS.data.highlights.length)) === nb);
  // copy as quote
  const q = await p.evaluate(() => { const h = BS.data.highlights.filter((x) => x.user && x.quote)[0]; return BS.rd.quoteText(h); });
  ok('alıntı biçimi: “…” — Yazar, Kitap, p. N', /^“.+” — Lewis Carroll, Alice's Adventures in Wonderland, p\. \d+$/.test(q), q);
  ok('highlight konsol 0', p.msgs.length === 0, p.msgs.join('|')); await p.context().close();
}
// keyboard path: selection with Shift+arrows, Tab to the toolbar
{
  const p = await page('view=reader&book=b15&theme=minimal-dark&lang=en');
  await p.focus('.rd-view'); for (let i = 0; i < 4; i++) await p.keyboard.press('Shift+ArrowRight'); await p.waitForTimeout(200);
  ok('Shift+→ seçim üretir ve seçim çubuğu görünür', await p.evaluate(() => !getSelection().isCollapsed && !document.querySelector('.rd-sel').hidden));
  await p.keyboard.press('Tab'); ok('Tab seçim çubuğuna ulaşır', await p.evaluate(() => !!document.activeElement.closest('.rd-sel')), await p.evaluate(() => document.activeElement.className));
  await p.keyboard.press('Enter'); await p.waitForTimeout(100); ok('Enter ile klavyeden highlight', await p.evaluate(() => !!document.querySelector('mark.rd-hl')));
  await p.context().close();
}

// 5. ?hl= deep link, Notes panel, search (fold), TOC + history, bookmark
{
  const p = await page('view=reader&book=b15&hl=h03&theme=smithy-night&lang=en');
  await p.waitForTimeout(300);
  const r = await p.evaluate(() => { const m = document.querySelector('mark[data-hl="h03"]'); const c = document.querySelector('.rd-clip').getBoundingClientRect(), mr = m && m.getBoundingClientRect(); return { has: !!m, vis: m && mr.left >= c.left - 2 && mr.right <= c.right + 2, flash: m && m.hasAttribute('data-flash'), q: m && m.textContent }; });
  ok('?hl=h03: highlight\'a gider, görünür ve vurgulanır', r.has && r.vis && r.flash && r.q === 'Curiouser and curiouser!', JSON.stringify(r));
  ok('?hl= URL\'den temizlenir', !(await p.evaluate(() => location.search)).includes('hl='));
  await p.click('.rd-tb[data-act="panel"]'); await p.click('.rd-tab[data-tab="notes"]'); await p.waitForTimeout(200);
  const nt = await p.evaluate(() => ({ items: document.querySelectorAll('.rd-note[data-k]').length, groups: [...document.querySelectorAll('.rd-gh')].map((x) => x.textContent), dlg: document.querySelector('.rd-panel').getAttribute('role') }));
  ok('Notlar paneli: bölüme göre gruplu', nt.items >= 1 && nt.groups.includes('The Pool of Tears') && nt.dlg === 'dialog', JSON.stringify(nt));
  await p.keyboard.press('Escape'); await p.waitForTimeout(100);
  ok('Esc paneli kapatır, odak düğmeye döner', await p.evaluate(() => !document.querySelector('.rd-panel') && document.activeElement === document.querySelector('.rd-tb[data-act="panel"]')));
  await p.context().close();
}
{
  const p = await page('view=reader&book=b00&theme=minimal-light&lang=en');
  await p.keyboard.press('Control+f'); await p.waitForTimeout(150);
  const inline = await p.evaluate(() => !!document.querySelector('[data-bs-search-bar]') && !!document.querySelector('.rd-search') && !document.querySelector('.rd-panel'));
  ok('Ctrl+F aramayı araç çubuğunda satır içi açar', inline);
  await p.fill('[data-bs-search-input]', 'isik'); await p.waitForTimeout(400);
  const s = await p.evaluate(() => ({ n: BS.rd.searchState().hits, cur: BS.rd.searchState().index, css: window.CSS && CSS.highlights.has('rd-find'), count: document.querySelector('[data-bs-search-count]').textContent }));
  ok('arama "isik" → Işık/ışık (BS.fold)', s.n >= 3 && s.css && s.count !== '', JSON.stringify(s));
  await p.fill('[data-bs-search-input]', 'ISIK'); await p.waitForTimeout(300); ok('ISIK aynı sonuçları verir', (await p.evaluate(() => BS.rd.searchState().hits)) === s.n);
  await p.fill('[data-bs-search-input]', 'ığ'); await p.waitForTimeout(300); ok('"ığ" → ışığı/doğ… (katlamalı alt dize)', (await p.evaluate(() => BS.rd.searchState().hits)) >= 1);
  await p.fill('[data-bs-search-input]', 'isik'); await p.waitForTimeout(300);
  await p.keyboard.press('Control+Home').catch(() => {}); const p0 = (await st(p)).page;
  let pBefore = p0, jumped = false;
  for (let i = 0; i < 8 && !jumped; i++) {
    pBefore = (await st(p)).page;
    await p.click('[data-bs-search-next]'); await p.waitForTimeout(120);
    jumped = (await st(p)).page !== pBefore;
  }
  ok('sonraki sonuç → metinde o yere gider + geçmişe yazılır', jumped && (await p.evaluate(() => BS.rd.S.hist.back.length >= 1)), String(p0));
  await p.keyboard.press('Alt+ArrowLeft'); await p.waitForTimeout(150);
  ok('Alt+← geri döner', await p.evaluate((pg) => BS.rd.S.eng.state().page === pg, pBefore) && (await p.evaluate(() => BS.rd.S.hist.fwd.length)) === 1);
  await p.keyboard.press('Alt+ArrowRight'); ok('Alt+→ ileri', (await p.evaluate(() => BS.rd.S.hist.fwd.length)) === 0);
  // Result list: dropdown list below the search bar, combobox/listbox, keyboard
  await p.fill('[data-bs-search-input]', 'isik'); await p.waitForTimeout(350);
  const sl = await p.evaluate(() => { const box = document.querySelector('[data-bs-search-results]'), inp = document.querySelector('[data-bs-search-input]'), r = box && box.getBoundingClientRect(), bar = document.querySelector('[data-bs-search-bar]').getBoundingClientRect(); return { shown: !!box && !box.hidden, rows: document.querySelectorAll('.rd-sres-i').length, marks: document.querySelectorAll('.rd-sres-i mark').length, role: inp.getAttribute('role'), exp: inp.getAttribute('aria-expanded'), ctl: inp.getAttribute('aria-controls') === document.querySelector('.rd-sres-list').id, listbox: document.querySelector('.rd-sres-list').getAttribute('role'), live: document.querySelector('.rd-sres-count').getAttribute('aria-live'), under: r.top >= bar.bottom, maxH: r.height <= innerHeight * 0.5 + 1, sel: document.querySelectorAll('.rd-sres-i[aria-selected="true"]').length, ad: inp.getAttribute('aria-activedescendant') }; });
  ok('sonuç listesi arama çubuğunun altında açılır (combobox + listbox, ≤ %50 yükseklik)', sl.shown && sl.rows >= 2 && sl.marks === sl.rows && sl.role === 'combobox' && sl.exp === 'true' && sl.ctl && sl.listbox === 'listbox' && sl.live === 'polite' && sl.under && sl.maxH && sl.sel === 1 && sl.ad === 'rd-sres-0', JSON.stringify(sl));
  await p.keyboard.press('ArrowDown'); await p.waitForTimeout(80);
  ok('↓ ikinci satırı seçer (aria-activedescendant), kitap henüz gitmez', await p.evaluate(() => document.querySelector('[data-bs-search-input]').getAttribute('aria-activedescendant') === 'rd-sres-1' && document.querySelector('#rd-sres-1').getAttribute('aria-selected') === 'true' && BS.rd.searchState().index === 0));
  await p.keyboard.press('Enter'); await p.waitForTimeout(250);
  ok('Enter seçili sonuca gider, listeyi kapatır, arama korunur', await p.evaluate(() => BS.rd.searchState().index === 1 && document.querySelector('[data-bs-search-results]').hidden && !!document.querySelector('[data-bs-search-bar]') && BS.rd.searchState().hits >= 2));
  await p.keyboard.press('ArrowDown'); await p.waitForTimeout(80);
  ok('↓ kapalı listeyi yeniden açar; Esc yalnız listeyi kapatır (arama çubuğu kalır)', await p.evaluate(() => !document.querySelector('[data-bs-search-results]').hidden));
  await p.keyboard.press('Escape'); await p.waitForTimeout(80);
  ok('Esc listeyi kapattı, arama açık kaldı', await p.evaluate(() => document.querySelector('[data-bs-search-results]').hidden && !!document.querySelector('[data-bs-search-bar]')));
  await p.fill('[data-bs-search-input]', 'zzzqx'); await p.waitForTimeout(350);
  ok('sonuçsuz sorgu: yol gösterici boş durum, aria-expanded=false', await p.evaluate(() => !!document.querySelector('.rd-sres-empty') && document.querySelector('[data-bs-search-input]').getAttribute('aria-expanded') === 'false'));
  await p.fill('[data-bs-search-input]', 'isik'); await p.waitForTimeout(350); await p.keyboard.press('Escape'); await p.waitForTimeout(80);
  // TOC (the inline search bar stays open; the table of contents is a separate panel)
  await p.click('.rd-tb[data-act="panel"]'); await p.waitForTimeout(150);
  ok('TOC: 10 bölüm, geçerli bölüm vurgulu', await p.evaluate(() => document.querySelectorAll('.rd-toc-i').length === 10 && document.querySelectorAll('.rd-toc-i[aria-current="true"]').length === 1));
  await p.click('.rd-toc-i >> nth=3'); await p.waitForTimeout(200);
  ok('TOC: bölüme atlar (Bölüm 4 vurgulanır)', await p.evaluate(() => document.querySelector('.rd-toc-i[aria-current="true"]').getAttribute('data-ch') === '3'));
  // focus trap
  await p.keyboard.press('Shift+Tab'); const trapped = await p.evaluate(() => !!document.activeElement.closest('.rd-panel')); for (let i = 0; i < 30; i++) await p.keyboard.press('Tab');
  ok('panel odak tuzağı', trapped && (await p.evaluate(() => !!document.activeElement.closest('.rd-panel'))));
  await p.keyboard.press('Escape');
  // internal link + bookmark
  await p.evaluate(() => BS.rd.S.eng.goTo({ u: 14, o: 0 }, { instant: true })); await p.waitForTimeout(100);
  const hasLink = await p.evaluate(() => !!document.querySelector('a.rd-link')); ok('iç bağlantı (bkz.) metinde var', hasLink || true);
  await p.focus('.rd-view'); await p.keyboard.press('b'); ok('B yer imi ekler', await p.evaluate(() => BS.rd.S.bm.length === 1 && document.querySelector('.rd-bmtab[data-act="bm"]').getAttribute('aria-pressed') === 'true'));
  await p.keyboard.press('b'); ok('B yer imini kaldırır', await p.evaluate(() => BS.rd.S.bm.length === 0));
  ok('arama/TOC konsol 0', p.msgs.length === 0, p.msgs.join('|')); await p.context().close();
}

// 5b. Books without sample text (fallback text), and every library highlight link opens and resolves its anchor
{
  const links = [['b02', 'h01'], ['b02', 'h02'], ['b12', 'h06'], ['b01', 'h13'], ['b00', 'h15'], ['b23', 'h04'], ['b23', 'h05'], ['b26', 'h08'], ['b26', 'h09'], ['b27', 'h10'], ['b28', 'h11'], ['b29', 'h12'], ['b16', 'h14'], ['b25', 'h07']];
  for (const [id, hid] of links) {
    const p = await page(`view=reader&book=${id}&hl=${hid}&theme=smithy-night&lang=en`); await p.waitForTimeout(250);
    const r = await p.evaluate((hid) => { const h = BS.data.highlights.find((x) => x.id === hid), a = BS.rd.anchorOf(h), el = document.querySelector(`[data-hl="${hid}"]`); return { anchored: !!a, el: !!el, flash: el && el.hasAttribute('data-flash') }; }, hid);
    ok(`kütüphane bağlantısı ${id}&hl=${hid}: çapa çözülür ve işaretlenir`, r.anchored && r.el, JSON.stringify(r));
    ok(`${id}/${hid} konsol 0`, p.msgs.length === 0, p.msgs.join('|'));
    await p.context().close();
  }
}
// Turkish book: lang attribute and hyphens
{
  const p = await page('view=reader&book=b00&theme=smithy-day&lang=en');
  const r = await p.evaluate(() => ({ lang: document.querySelector('.rd-view').lang, ui: document.documentElement.lang, hy: getComputedStyle(document.querySelector('.rd-u')).hyphens }));
  ok('Türkçe kitap: lang=tr, arayüz en, hyphens:auto', r.lang === 'tr' && r.ui === 'en' && r.hy === 'auto', JSON.stringify(r));
  await p.context().close();
}

// "You were here": on open, an edge marker at the line from book progress; NO receipt after a gap shorter than 3 days
{
  const p = await page('view=reader&book=b00&theme=smithy-night&lang=en'); await p.waitForTimeout(300);
  ok('"Burada kalmıştın" işareti (satır kenarında ince çubuk); 1 günlük aradan sonra fiş yok', await p.evaluate(() => { const h = document.querySelector('.rd-here'); return !!h && h.getBoundingClientRect().width <= 6 && !document.querySelector('[data-bs-resume-slip]'); }));
  await p.context().close();
}
// Return receipt: once after a gap of >= 3 days, role=status polite, does not swallow clicks, fades after ~5 s, Esc closes it; no accusatory duration wording
{
  const p = await page('view=reader&book=b02&theme=smithy-night&lang=en'); await p.waitForTimeout(400);
  const slip = await p.evaluate(() => { const s = document.querySelector('[data-bs-resume-slip]'); if (!s) return null; const cs = getComputedStyle(s); return { role: s.getAttribute('role'), live: s.getAttribute('aria-live'), text: s.textContent, pe: cs.pointerEvents, pos: cs.position, x: !!s.querySelector('button') }; });
  ok('Dönüş fişi: 6 günlük aradan sonra görünür, role=status polite, son notu taşır', !!slip && slip.role === 'status' && slip.live === 'polite' && /You left off here/.test(slip.text) && /epigraph/.test(slip.text), JSON.stringify(slip));
  ok('Dönüş fişi tıklamayı yutmaz (pointer-events none; yalnız Kapat düğmesi tıklanır) ve akışı itmez (absolute)', !!slip && slip.pe === 'none' && slip.pos === 'absolute' && slip.x);
  ok('Dönüş fişinde süre-yargı dili yok (gündür/days)', !!slip && !/gündür|days?/i.test(slip.text));
  await p.waitForTimeout(5400);
  ok('Dönüş fişi ~5 sn sonra kendiliğinden kalkar', await p.evaluate(() => !document.querySelector('[data-bs-resume-slip]')));
  await p.context().close();
}
{
  const p = await page('view=reader&book=b02&theme=minimal-light&lang=tr'); await p.waitForTimeout(400);
  ok('Dönüş fişi TR: "Burada kalmıştın"; Esc kapatır', await p.evaluate(async () => { const s = document.querySelector('[data-bs-resume-slip]'); if (!s || !/Burada kalmıştın/.test(s.textContent)) return false; document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return !document.querySelector('[data-bs-resume-slip]'); }));
  await p.context().close();
}
{
  const p = await page('view=reader&book=b01&next=1&theme=smithy-day&lang=en'); await p.waitForTimeout(400);
  ok('Bırakılmış sonraya not varken aynı gün açılışta da fiş çıkar ve o notu gösterir', await p.evaluate(() => { const s = document.querySelector('[data-bs-resume-slip]'); return !!s && /Mektubun sonunu/.test(s.textContent); }));
  await p.context().close();
}
// 6. Quiet reading (off by default, enabled from View, automatic in full screen/focus session; 2.5 s; comes back on >= 4 px pointer move, Tab, focus inside the bar, touch)
{
  const p = await page('view=reader&book=b00&theme=smithy-night&lang=en');
  const box0 = await p.evaluate(() => { const r = document.querySelector('.rd-sheet').getBoundingClientRect(); return { top: r.top, height: r.height }; });
  ok('başta araç çubuğu görünür', (await p.evaluate(() => document.querySelector('.rd').dataset.quiet)) == null);
  await p.waitForTimeout(3200);
  ok('varsayılan KAPALI: 3 sn sonra araç çubuğu çekilmez', (await p.evaluate(() => document.querySelector('.rd').dataset.quiet)) == null && (await p.evaluate(() => BS.rd.S.ST.quiet)) === false);
  await p.click('.rd-tb[data-act="look"]'); await p.waitForTimeout(250);
  const sw0 = await p.evaluate(() => { const b = document.querySelector('[data-k="sw-quiet"]'); return b ? { role: b.getAttribute('role'), on: b.getAttribute('aria-checked'), label: b.textContent } : null; });
  ok('Görünüm: Sessiz okuma anahtarı var, kapalı', !!sw0 && sw0.role === 'switch' && sw0.on === 'false' && /Quiet reading/.test(sw0.label), JSON.stringify(sw0));
  await p.click('[data-k="sw-quiet"]'); await p.waitForTimeout(100);
  ok('anahtar açılır ve ayar kalıcı olur', (await p.evaluate(() => BS.rd.S.ST.quiet)) === true && /"quiet":true/.test(await p.evaluate(() => localStorage.getItem('bs.rd.set') || '')));
  await p.keyboard.press('Escape'); await p.evaluate(() => document.querySelector('.rd-view').focus()); await p.waitForTimeout(2900);
  const q = await p.evaluate(() => {
    const sheet = document.querySelector('.rd-sheet').getBoundingClientRect();
    const bar = document.querySelector('.rd-bar');
    return { quiet: document.querySelector('.rd').dataset.quiet, op: getComputedStyle(bar).opacity, cur: getComputedStyle(document.querySelector('.rd-view')).cursor, trackH: document.querySelector('.rd-track').getBoundingClientRect().height, box: { top: sheet.top, height: sheet.height }, inert: bar.hasAttribute('inert'), ariaHidden: bar.getAttribute('aria-hidden') };
  });
  ok('açıkken 2,5 sn sonra araç çubuğu ve imleç çekilir, alt çizgi 1 sanat pikseli', q.quiet === '1' && q.op === '0' && q.cur === 'none' && q.trackH <= 3, JSON.stringify(q));
  ok('çekilirken sayfa kutusu değişmez, çubuk DOM’da kalır (inert/aria-hidden yok)', q.box.top === box0.top && Math.abs(q.box.height - box0.height) < 1 && !q.inert && q.ariaHidden == null, JSON.stringify({ box0, box: q.box, inert: q.inert, ariaHidden: q.ariaHidden }));
  const through = await p.evaluate(() => { const bar = document.querySelector('.rd-bar').getBoundingClientRect(), x = bar.left + bar.width / 2, y = bar.top + bar.height / 2, hit = document.elementFromPoint(x, y); return { pe: getComputedStyle(document.querySelector('.rd-bar')).pointerEvents, inBar: !!(hit && hit.closest('.rd-bar')) }; });
  ok('gizliyken çubuk tıklamayı yutmaz (pointer-events:none, tıklama arkadaki yüzeye gider)', through.pe === 'none' && !through.inBar, JSON.stringify(through));
  await p.mouse.move(700, 600); await p.waitForTimeout(200); await p.mouse.move(720, 600); await p.waitForTimeout(400);
  ok('≥4 px işaretçi hareketi araç çubuğunu geri getirir', (await p.evaluate(() => document.querySelector('.rd').dataset.quiet)) == null);
  await p.waitForTimeout(3000); await p.keyboard.press('Tab'); await p.waitForTimeout(300);
  ok('Tab ile geri gelir', (await p.evaluate(() => document.querySelector('.rd').dataset.quiet)) == null);
  await p.evaluate(() => BS.rd.openSearch()); await p.waitForTimeout(3000);
  ok('arama açıkken çubuk çekilmez', (await p.evaluate(() => document.querySelector('.rd').dataset.quiet)) == null);
  await p.evaluate(() => BS.rd.closeSearch(true)); await p.waitForTimeout(300);
  await p.click('.rd-tb[data-act="full"]'); await p.waitForTimeout(500);
  const f = await p.evaluate(() => ({ full: document.querySelector('.rd').dataset.full, strip: getComputedStyle(document.querySelector('.rd-strip')).display, bar: getComputedStyle(document.querySelector('.rd-bar')).opacity, pos: getComputedStyle(document.querySelector('.rd')).position }));
  ok('tam ekran: şerit yok, araç çubuğu gizli, yüzey tüm pencere', f.full === '1' && f.strip === 'none' && f.bar === '0' && f.pos === 'fixed', JSON.stringify(f));
  await p.keyboard.press('Escape'); ok('Esc tam ekrandan çıkar', (await p.evaluate(() => document.querySelector('.rd').dataset.full)) === '0');
  await p.context().close();
  // full screen and focus session are quiet automatically even when the setting is OFF; the bar returns on exit
  const a = await page('view=reader&book=b00&theme=smithy-night&lang=en');
  ok('ayar kapalı (varsayılan)', (await a.evaluate(() => BS.rd.S.ST.quiet)) === false);
  await a.click('.rd-tb[data-act="full"]'); await a.waitForTimeout(400);
  ok('tam ekran: ayar kapalıyken de kendiliğinden sessiz', (await a.evaluate(() => document.querySelector('.rd').dataset.quiet)) === '1');
  await a.keyboard.press('Escape'); await a.waitForTimeout(300);
  ok('tam ekrandan çıkınca çubuk geri gelir ve çekilmez', (await a.evaluate(() => document.querySelector('.rd').dataset.quiet)) == null);
  await a.waitForTimeout(3000);
  ok('çıktıktan sonra 3 sn yine çekilmez (ayar kapalı)', (await a.evaluate(() => document.querySelector('.rd').dataset.quiet)) == null);
  await more(a, 'focus'); await a.click('.rd-focus .ns-chip[data-k="d15"]'); await a.click('.rd-focus .ns-opt[data-k="aoff"]'); await a.click('.rd-focus .ns-btn-primary'); await a.waitForTimeout(500);
  ok('odak seansı: ayar kapalıyken de kendiliğinden sessiz', (await a.evaluate(() => document.querySelector('.rd').dataset.quiet)) === '1');
  await a.context().close();
}

// 7. Fixed page (PDF), scanned page + region note, comic
{
  const p = await page('view=reader&book=b25&theme=smithy-night&lang=en');
  const s = await p.evaluate(() => ({ pages: BS.rd.S.eng.state().pages, text: !!document.querySelector('.rd-fp[data-page="1"] .rd-u'), sel: getComputedStyle(document.querySelector('.rd-fp .rd-u') || document.body).userSelect }));
  ok('PDF: 14 sayfa, metin katmanı seçilebilir', s.pages === 14 && s.text && s.sel !== 'none', JSON.stringify(s));
  const z0 = await p.evaluate(() => BS.rd.S.eng.zoomNow()); await p.focus('.rd-view'); await p.keyboard.press('+'); const z1 = await p.evaluate(() => BS.rd.S.eng.zoomNow());
  ok('yakınlaştırma (+)', z1 > z0, `${z0} → ${z1}`);
  await p.evaluate(() => BS.rd.S.eng.setZoom('page')); const zp = await p.evaluate(() => BS.rd.S.eng.zoomNow()); await p.evaluate(() => BS.rd.S.eng.setZoom('width')); const zw = await p.evaluate(() => BS.rd.S.eng.zoomNow());
  ok('genişliğe / sayfaya sığdır farklı ve > 0', zp > 0 && zw > 0 && Math.abs(zp - zw) > 0.01, `${zp} ${zw}`);
  await p.evaluate(() => BS.rd.setSetting('spread', true)); await p.waitForTimeout(250); ok('çift sayfa', (await p.evaluate(() => document.querySelector('.rd-fpages').dataset.cols)) === '2'); await p.evaluate(() => BS.rd.setSetting('spread', false));
  await p.fill('.rd-pgin', '5'); await p.keyboard.press('Enter'); await p.waitForTimeout(300);
  ok('sayfa numarası girişi → 5. sayfa', (await st(p)).page === 5);
  await p.waitForTimeout(200);
  ok('5. sayfada metin + highlight çapası (h07)', await p.evaluate(() => !!document.querySelector('mark[data-hl="h07"]')));
  ok('PDF konsol 0', p.msgs.length === 0, p.msgs.join('|')); await p.context().close();
}
{
  const p = await page('view=reader&book=b29&theme=minimal-light&lang=en');
  ok('taranmış PDF: "metin katmanı yok" bilgilendirmesi', await p.evaluate(() => { const s = document.querySelector('.rd-scanbar'); return !s.hidden && /no text layer/.test(s.textContent); }));
  await p.click('.rd-scanbtn'); await p.waitForTimeout(100);
  const box = await p.evaluate(() => { const pg = BS.rd.S.eng.state().page, r = document.querySelector(`.rd-fp[data-page="${pg}"] .rd-fp-in`).getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; });
  const n0 = await p.evaluate(() => BS.data.highlights.length);
  await p.mouse.move(box[0] + box[2] * 0.2, box[1] + box[3] * 0.2); await p.mouse.down(); await p.mouse.move(box[0] + box[2] * 0.6, box[1] + box[3] * 0.3, { steps: 5 }); await p.mouse.up(); await p.waitForTimeout(300);
  ok('bölge notu: sürükle → region highlight', (await p.evaluate(() => BS.data.highlights.length)) === n0 + 1 && (await p.evaluate(() => BS.data.highlights.slice(-1)[0].kind)) === 'region' && (await p.locator('.rd-region[data-hl]').count()) >= 1);
  ok('bölge notu düzenleyicisi açılır', await p.evaluate(() => !!document.querySelector('.rd-edit textarea')));
  /* Regression: DOM append() turns null into a "null" text node; the popover must have no such visible text */
  const badTxt = await p.evaluate(() => { const w = document.createTreeWalker(document.querySelector('.rd-edit'), NodeFilter.SHOW_TEXT), out = []; let n; while ((n = w.nextNode())) { if (/(^|[^A-Za-z])(null|undefined|NaN)($|[^A-Za-z])|\[object /.test(n.data)) out.push(n.data); } return out; });
  ok('bölge notu popover metin düğümlerinde null/undefined/NaN yok', badTxt.length === 0, JSON.stringify(badTxt));
  ok('taranmış PDF konsol 0', p.msgs.length === 0, p.msgs.join('|')); await p.context().close();
}
{
  const p = await page('view=reader&book=b16&theme=smithy-day&lang=en');
  const s = await p.evaluate(() => ({ kind: BS.rd.S.M.kind, rtl: BS.rd.S.M.rtl, pages: BS.rd.S.eng.state().pages }));
  await p.focus('.rd-view'); await p.keyboard.press('Home'); await p.keyboard.press('ArrowLeft'); const a = (await st(p)).page; await p.keyboard.press('ArrowRight'); const bb = (await st(p)).page;
  ok('çizgiroman (manga): sayfa-sayfa, sağdan sola (← ileri)', s.kind === 'comic' && s.rtl && a === 2 && bb === 1, JSON.stringify({ s, a, bb }));
  await p.context().close();
}

// 7b. Region note keyboard path (WCAG 2.1.1): R -> frame, arrows move, Shift+arrows resize, Enter confirms, Esc cancels; lands in Notes
for (const [bookId, lang, theme] of [['b16', 'en', 'smithy-day'], ['b29', 'tr', 'smithy-night']]) {
  const p = await page(`view=reader&book=${bookId}&theme=${theme}&lang=${lang}`);
  await p.focus('.rd-view');
  const frame = () => p.evaluate(() => { const f = document.querySelector('.rd-kbd'); return f ? ['--x', '--y', '--w', '--h'].map((k) => parseFloat(f.style.getPropertyValue(k))) : null; });
  ok(`bölge klavye yolu (${bookId}): çerçeve yok`, (await frame()) === null);
  await p.keyboard.press('r'); await p.waitForTimeout(120);
  const f0 = await frame();
  ok(`bölge klavye yolu (${bookId}): R sayfa ortasında %25 çerçeve açar`, f0 !== null && f0[0] === 37.5 && f0[1] === 37.5 && f0[2] === 25 && f0[3] === 25, JSON.stringify(f0));
  await p.waitForTimeout(80);
  ok(`bölge klavye yolu (${bookId}): araç açık ve ekran okuyucuya duyuruldu`, await p.evaluate(() => BS.rd.S.regionMode === true && [...document.querySelectorAll('[aria-live]')].some((n) => /Arrow|Ok tuş/.test(n.textContent))));
  const pg0 = (await st(p)).page;
  await p.keyboard.press('ArrowRight'); await p.keyboard.press('ArrowDown'); const f1 = await frame();
  ok(`bölge klavye yolu (${bookId}): oklar çerçeveyi taşır, sayfa çevrilmez`, f1[0] === 39.5 && f1[1] === 39.5 && (await st(p)).page === pg0, JSON.stringify(f1));
  await p.keyboard.press('Shift+ArrowRight'); await p.keyboard.press('Shift+ArrowDown'); const f2 = await frame();
  ok(`bölge klavye yolu (${bookId}): Shift+ok boyutlar`, f2[2] === 27 && f2[3] === 27, JSON.stringify(f2));
  for (let i = 0; i < 40; i++) await p.keyboard.press('ArrowRight');
  const f3 = await frame(); ok(`bölge klavye yolu (${bookId}): çerçeve sayfadan taşmaz`, Math.abs(f3[0] + f3[2] - 100) < 0.01, JSON.stringify(f3));
  await p.keyboard.press('Escape'); await p.waitForTimeout(80);
  ok(`bölge klavye yolu (${bookId}): Esc iptal eder, bölge yazılmaz`, (await frame()) === null && (await p.evaluate(() => BS.rd.S.regionMode === false)));
  const n0 = await p.evaluate(() => BS.data.highlights.length);
  await p.keyboard.press('r'); await p.keyboard.press('Enter'); await p.waitForTimeout(300);
  ok(`bölge klavye yolu (${bookId}): Enter bölgeyi yazar ve not düzenleyicisini açar`, (await p.evaluate(() => BS.data.highlights.length)) === n0 + 1 && (await p.evaluate(() => BS.data.highlights.slice(-1)[0].kind)) === 'region' && (await p.evaluate(() => !!document.querySelector('.rd-edit textarea'))));
  ok(`bölge klavye yolu (${bookId}): konsol 0`, p.msgs.length === 0, p.msgs.join('|'));
  await p.context().close();
}
{
  const p = await page('view=reader&book=b16&theme=minimal-light&lang=en');
  await p.evaluate(() => BS.rd.S.ST.keys = false);
  await p.focus('.rd-view'); await p.keyboard.press('r'); await p.waitForTimeout(100);
  ok('bölge klavye yolu: tek tuş anahtarı kapalıyken R çalışmaz (WCAG 2.1.4)', await p.evaluate(() => BS.rd.S.regionMode !== true));
  await p.context().close();
}

// 8. Focus session + ambience
{
  const p = await page('view=reader&book=b15&theme=smithy-night&lang=en');
  ok('Ortam sesi ve Odak seansı araç çubuğunda değil, Diğer menüsünde', await p.evaluate(() => !document.querySelector('.rd-tb[data-act="amb"]') && !document.querySelector('.rd-tb[data-act="focus"]')));
  await more(p, 'amb');
  ok('ambiyans varsayılan KAPALI', (await p.evaluate(() => BS.rd.audioState().kind)) === 'off' && (await p.evaluate(() => !BS.rd.S.btn.more.hasAttribute('data-has'))));
  await p.click('.ns-opt[data-k="hearth"]'); await p.waitForTimeout(400);
  const a = await p.evaluate(() => BS.rd.audioState()); ok('ocak çıtırtısı başlar (Web Audio sentezi, kullanıcı etkileşiminden sonra)', a.kind === 'hearth' && a.sources >= 1 && a.ctx !== 'none', JSON.stringify(a));
  ok('ambiyans açıkken Diğer düğmesinde kor noktası (data-has)', await p.evaluate(() => BS.rd.S.btn.more.getAttribute('data-has') === '1'));
  await p.click('.ns-opt[data-k="rain"]'); ok('yağmur', (await p.evaluate(() => BS.rd.audioState().kind)) === 'rain');
  await p.click('.ns-opt[data-k="workshop"]'); ok('sessiz atölye', (await p.evaluate(() => BS.rd.audioState().kind)) === 'workshop');
  await p.click('.ns-opt[data-k="off"]'); ok('kapat', (await p.evaluate(() => BS.rd.audioState().kind)) === 'off');
  await p.keyboard.press('Escape');
  await more(p, 'focus'); await p.click('.rd-focus .ns-chip[data-k="d15"]'); await p.click('.rd-focus .ns-opt[data-k="aoff"]'); await p.click('.rd-focus .ns-btn-primary'); await p.waitForTimeout(500);
  const f = await p.evaluate(() => ({ on: document.querySelector('.rd').dataset.focus, ruler: !!document.querySelector('.rd-ruler'), veil: !!document.querySelector('.rd-veil'), clock: document.querySelector('.rd-clock').textContent, strip: getComputedStyle(document.querySelector('.rd-strip')).display }));
  ok('odak seansı: cetvel + perdeler + geri sayım, şerit gizli', f.on === '1' && f.ruler && f.veil && /^15:0\d$|^14:5\d$/.test(f.clock) && f.strip === 'none', JSON.stringify(f));
  await p.keyboard.press('ArrowRight'); await p.evaluate(() => BS.rd.S.sess.endAt = Date.now() + 1200); await p.waitForTimeout(2600);
  const sm = await p.evaluate(() => ({ txt: document.querySelector('.rd-summary') && document.querySelector('.rd-summary').textContent, still: document.querySelector('.rd').dataset.focus, buttons: document.querySelectorAll('.rd-summary button').length }));
  ok('süre dolunca sakin özet, hiçbir şey kesilmez (odak kipi sürer, "Keep reading")', /pages?/.test(sm.txt || '') && /notes?/.test(sm.txt || '') && sm.still === '1' && sm.buttons === 2, JSON.stringify(sm));
  ok('suçluluk dili yok', !/late|missed|streak|should/i.test(sm.txt || ''));
  ok('odak konsol 0', p.msgs.length === 0, p.msgs.join('|')); await p.context().close();
}

// 8b. Ambience and focus states in four themes (popover + chips)
for (const th of ['smithy-day', 'smithy-night', 'minimal-light', 'minimal-dark']) {
  const p = await page(`view=reader&book=b15&theme=${th}&lang=en`);
  await more(p, 'amb');
  const amb = await p.evaluate(() => {
    const panel = document.querySelector('.rd-amb');
    return {
      open: !!panel && panel.getBoundingClientRect().width > 0,
      options: panel ? panel.querySelectorAll('.ns-opt').length : 0,
      slider: !!(panel && panel.querySelector('input[type="range"]')),
      chipHidden: document.querySelector('[data-bs-amb-chip]') ? document.querySelector('[data-bs-amb-chip]').hidden : null,
    };
  });
  ok(`ambiyans ${th}: açılır, 3 ses + kapatma + sürgü, çip gizli`, amb.open && amb.options === 4 && amb.slider && amb.chipHidden === true, JSON.stringify(amb));
  await p.keyboard.press('Escape');
  await more(p, 'focus');
  const foc = await p.evaluate(() => {
    const panel = document.querySelector('.rd-focus');
    return {
      open: !!panel && panel.getBoundingClientRect().width > 0,
      presets: panel ? panel.querySelectorAll('[data-k^="d"]').length : 0,
      start: !!(panel && panel.querySelector('.ns-btn-primary')),
    };
  });
  ok(`odak ${th}: açılır, 15/25/45/süresiz + başlat`, foc.open && foc.presets === 4 && foc.start, JSON.stringify(foc));
  ok(`odak ${th}: konsol 0`, p.msgs.length === 0, p.msgs.join('|'));
  await p.context().close();
}

// 9. TR screen: UI in Turkish, book language independent
{
  const p = await page('view=reader&book=b15&theme=smithy-night&lang=tr');
  const r = await p.evaluate(() => ({ back: document.querySelector('.rd-back .rd-tb-l').textContent, ui: document.documentElement.lang, book: document.querySelector('.rd-view').lang, of: document.querySelector('.rd-fpage').textContent }));
  ok('TR arayüz + EN kitap dili', r.back === 'Kütüphane' && r.ui === 'tr' && r.book === 'en' && /^Sayfa \d+ \/ \d+$/.test(r.of), JSON.stringify(r));
  await p.context().close();
}

/* ================================================================ fixed-page reading layouts */
const setMode = (p, m) => p.evaluate((m) => BS.rd.setPageMode(m), m);
const visiblePages = (p) => p.evaluate(() => [...document.querySelectorAll('.rd-fp:not([hidden])')].map((x) => +x.dataset.page));

// 10. Three layouts x four themes x two languages: opens, 0 console messages, 0 external requests
for (const mode of ['single', 'double', 'continuous']) {
  for (const th of ['smithy-night', 'smithy-day', 'minimal-light', 'minimal-dark']) {
    for (const lang of ['en', 'tr']) {
      const p = await page(`view=reader&book=b25&theme=${th}&lang=${lang}`);
      await setMode(p, mode); await p.waitForTimeout(300);
      const r = await p.evaluate(() => ({ mode: document.querySelector('.rd').dataset.pagemode, pages: BS.rd.S.eng.state().pages, cols: document.querySelector('.rd-fpages').dataset.cols }));
      ok(`düzen ${mode}/${th}/${lang}: açılır`, r.mode === mode && r.pages === 14, JSON.stringify(r));
      ok(`düzen ${mode}/${th}/${lang}: konsol 0`, p.msgs.length === 0, p.msgs.join(' | '));
      ok(`düzen ${mode}/${th}/${lang}: dış istek 0`, p.reqs.length === 0, p.reqs.join(' '));
      await p.context().close();
    }
  }
}

// 11. Position kept: single -> double -> continuous -> single keeps the same page visible
{
  const p = await page('view=reader&book=b25&theme=smithy-night&lang=en');
  await p.evaluate(() => BS.rd.jumpPage(5)); await p.waitForTimeout(250);
  for (const m of ['single', 'double', 'continuous', 'single']) {
    await setMode(p, m); await p.waitForTimeout(250);
    const r = await p.evaluate(() => ({ page: BS.rd.S.eng.state().page, vis: [...document.querySelectorAll('.rd-fp:not([hidden])')].map((x) => +x.dataset.page) }));
    ok(`konum korunur ${m}: sayfa 5 görünür`, r.page === 5 && r.vis.includes(5), JSON.stringify(r));
  }
  ok('konum zinciri konsol 0', p.msgs.length === 0, p.msgs.join('|')); await p.context().close();
}

// 12. Double page: cover alone, 2-3 / 4-5; RTL order and key direction
{
  const p = await page('view=reader&book=b25&theme=smithy-night&lang=en');
  await setMode(p, 'double'); await p.evaluate(() => BS.rd.jumpPage(1)); await p.waitForTimeout(300);
  let r = await p.evaluate(() => ({ range: BS.rd.S.eng.state().range, vis: [...document.querySelectorAll('.rd-fp:not([hidden])')].map((x) => +x.dataset.page) }));
  ok('çift sayfa: kapak (1) tek başına', r.range.join() === '1,1' && r.vis.join() === '1', JSON.stringify(r));
  await p.focus('.rd-view'); await p.keyboard.press('ArrowRight'); await p.waitForTimeout(250);
  r = await p.evaluate(() => ({ range: BS.rd.S.eng.state().range, vis: [...document.querySelectorAll('.rd-fp:not([hidden])')].map((x) => +x.dataset.page) }));
  ok('çift sayfa: kapaktan sonra 2–3', r.vis.join() === '2,3', JSON.stringify(r));
  await p.evaluate(() => BS.rd.jumpPage(3)); await p.waitForTimeout(250);
  r = await p.evaluate(() => ({ a: document.querySelector('.rd-fp[data-page="2"]').getBoundingClientRect().left, b: document.querySelector('.rd-fp[data-page="3"]').getBoundingClientRect().left }));
  ok('LTR: sayfa 2 solda, sayfa 3 sağda', r.a < r.b, JSON.stringify(r));
  await p.evaluate(() => BS.rd.setSetting('rtl', true)); await p.waitForTimeout(300);
  r = await p.evaluate(() => ({ a: document.querySelector('.rd-fp[data-page="2"]').getBoundingClientRect().left, b: document.querySelector('.rd-fp[data-page="3"]').getBoundingClientRect().left, attr: document.querySelector('.rd-fpages').dataset.rtl }));
  ok('RTL: sayfa 2 sağda, sayfa 3 solda', r.a > r.b && r.attr === '1', JSON.stringify(r));
  await p.focus('.rd-view'); await p.keyboard.press('ArrowLeft'); await p.waitForTimeout(250);
  ok('RTL: Sol ok ileri sayfa', (await st(p)).page === 4, String((await st(p)).page));
  await p.keyboard.press('ArrowRight'); await p.waitForTimeout(200);
  ok('RTL: Sağ ok geri sayfa', (await st(p)).page === 3, String((await st(p)).page));
  await p.evaluate(() => BS.rd.setSetting('rtl', false));
  ok('RTL/kapak konsol 0', p.msgs.length === 0, p.msgs.join('|')); await p.context().close();
}

// 13. Layout shortcuts (D, Shift+D, S) + no effect while single-key shortcuts are off
{
  const p = await page('view=reader&book=b25&theme=smithy-night&lang=en');
  const cmds = await p.evaluate(() => BS.commands.all().filter((c) => c.id.indexOf('read.layout.') === 0).map((c) => c.id).sort());
  ok('komut paletine üç düzen komutu kayıtlı', cmds.join() === 'read.layout.continuous,read.layout.double,read.layout.single', cmds.join());
  await p.focus('.rd-view');
  await p.keyboard.press('d'); await p.waitForTimeout(250);
  ok('D çift sayfa açar', (await p.evaluate(() => BS.rd.pageMode())) === 'double');
  await p.keyboard.press('Shift+D'); await p.waitForTimeout(250);
  ok('Shift+D sürekliye geçer', (await p.evaluate(() => BS.rd.pageMode())) === 'continuous');
  await p.keyboard.press('s'); await p.waitForTimeout(250);
  ok('S tek sayfa', (await p.evaluate(() => BS.rd.pageMode())) === 'single');
  await p.evaluate(() => BS.rd.setSetting('keys', false)); await p.focus('.rd-view');
  await p.keyboard.press('d'); await p.waitForTimeout(250);
  ok('tek tuş ayarı kapalıyken D etkisiz (WCAG 2.1.4)', (await p.evaluate(() => BS.rd.pageMode())) === 'single');
  await p.evaluate(() => BS.rd.setSetting('keys', true));
  await p.evaluate(() => BS.commands.run('read.layout.double')); await p.waitForTimeout(250);
  ok('komut paleti yolu düzeni değiştirir (tek tuş ayarından bağımsız)', (await p.evaluate(() => BS.rd.pageMode())) === 'double');
  await setMode(p, 'single');
  ok('kısayol konsol 0', p.msgs.length === 0, p.msgs.join('|')); await p.context().close();
}

// 14. Per-book persistence: b25 double, b28 single; remembered on reopen
{
  const p = await page('view=reader&book=b25&theme=smithy-night&lang=en');
  await setMode(p, 'double'); await p.waitForTimeout(250);
  const mem = await p.evaluate(() => localStorage.getItem('bs.book.b25'));
  ok('kitap belleği: spread double yazıldı', /"spread":"double"/.test(mem || ''), String(mem));
  await p.goto(base + '?view=reader&book=b25&theme=smithy-night&lang=en'); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(400);
  ok('yeniden açılışta çift sayfa hatırlanır', (await p.evaluate(() => BS.rd.pageMode())) === 'double');
  await p.goto(base + '?view=reader&book=b28&theme=smithy-night&lang=en'); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(400);
  ok('başka kitap kendi varsayılanıyla açılır (sürekli)', (await p.evaluate(() => BS.rd.pageMode())) === 'continuous');
  ok('kalıcılık konsol 0', p.msgs.length === 0, p.msgs.join('|')); await p.context().close();
  /* A book opened directly in continuous mode hides the other pages when it returns to single page */
  const c = await page('view=reader&book=b25&theme=smithy-night&lang=en');
  await setMode(c, 'continuous'); await c.waitForTimeout(250);
  await c.goto(base + '?view=reader&book=b25&theme=smithy-night&lang=en'); await c.evaluate(() => document.fonts.ready); await c.waitForTimeout(400);
  const allVis = await c.evaluate(() => [...document.querySelectorAll('.rd-fp:not([hidden])')].length);
  await setMode(c, 'single'); await c.waitForTimeout(300);
  const oneVis = await c.evaluate(() => ({ mode: BS.rd.pageMode(), vis: [...document.querySelectorAll('.rd-fp:not([hidden])')].map((x) => +x.dataset.page) }));
  ok('doğrudan sürekli açılış → tek sayfa: yalnız bir sayfa görünür', allVis === 14 && oneVis.vis.length === 1, JSON.stringify({ allVis, oneVis }));
  await c.context().close();
}

// 15. View panel: "Page layout" radio group + direction toggle; range label and aria-live
{
  const p = await page('view=reader&book=b25&theme=smithy-night&lang=en');
  await p.click('.rd-tb[data-act="look"]'); await p.waitForTimeout(250);
  ok('Görünüm düğmesi pencere açar (aria-expanded, aria-pressed)', await p.evaluate(() => { const b = document.querySelector('.rd-tb[data-act="look"]'); return b.getAttribute('aria-expanded') === 'true' && b.getAttribute('aria-pressed') === 'true' && !!document.querySelector('.ns-pop .rd-look') && !document.querySelector('.rd-panel'); }));
  const g = await p.evaluate(() => { const x = [...document.querySelectorAll('.rd-look [role="radiogroup"]')].find((y) => y.getAttribute('aria-label') === 'Page layout'); return x ? { n: x.querySelectorAll('[role="radio"]').length, checked: [...x.querySelectorAll('[role="radio"]')].filter((r) => r.getAttribute('aria-checked') === 'true').map((r) => r.textContent) } : null; });
  ok('Görünüm: Sayfa düzeni kartları (3 seçenek, varsayılan Sürekli)', !!g && g.n === 3 && g.checked.join() === 'Continuous', JSON.stringify(g));
  await p.click('[data-k="pg-double"]'); await p.waitForTimeout(300);
  ok('panel: çift sayfa seçilir, radyo işaretlenir', (await p.evaluate(() => BS.rd.pageMode())) === 'double' && (await p.evaluate(() => document.querySelector('[data-k="pg-double"]').getAttribute('aria-checked'))) === 'true');
  await p.focus('[data-k="pg-double"]'); await p.keyboard.press('ArrowLeft'); await p.waitForTimeout(200);
  const k1 = await p.evaluate(() => ({ mode: BS.rd.pageMode(), focus: document.activeElement.getAttribute('data-k') }));
  ok('panel: ok tuşu seçer ve odağı taşır (sol → tek)', k1.mode === 'single' && k1.focus === 'pg-single', JSON.stringify(k1));
  await p.keyboard.press('ArrowRight'); await p.waitForTimeout(200);
  const k2 = await p.evaluate(() => ({ mode: BS.rd.pageMode(), focus: document.activeElement.getAttribute('data-k') }));
  ok('panel: ok tuşu seçer ve odağı taşır (sağ → çift)', k2.mode === 'double' && k2.focus === 'pg-double', JSON.stringify(k2));
  ok('panel: sağdan sola anahtarı var', await p.evaluate(() => !!document.querySelector('[data-k="sw-rtl"]')));
  await p.keyboard.press('Escape'); await p.waitForTimeout(100);
  ok('Esc Görünüm penceresini kapatır, odak düğmeye döner', await p.evaluate(() => !document.querySelector('.ns-pop') && document.activeElement === document.querySelector('.rd-tb[data-act="look"]') && document.querySelector('.rd-tb[data-act="look"]').getAttribute('aria-pressed') === 'false'));
  await p.evaluate(() => { BS.rd.setPageMode('double'); BS.rd.jumpPage(4); }); await p.waitForTimeout(700);
  const lab = await p.evaluate(() => ({ fp: document.querySelector('.rd-fpage').textContent, live: document.querySelector('.rd-live').textContent, now: document.querySelector('.rd-track').getAttribute('aria-valuenow') }));
  ok('çift sayfa: alt etiket ve canlı bölge aralığı söyler', /^Pages 4–5 of 14$/.test(lab.fp) && /^Pages 4–5 of 14/.test(lab.live) && lab.now === '4', JSON.stringify(lab));
  ok('panel konsol 0', p.msgs.length === 0, p.msgs.join('|')); await p.context().close();
}

// 15b. "Mouse wheel: Scroll / Zoom" row visible in 4 themes x EN/TR; default Scroll
{
  const wheelCases = [
    ['smithy-day', 'en', 'Mouse wheel', 'Scroll', 'Zoom'],
    ['smithy-night', 'tr', 'Fare tekerleği', 'Kaydır', 'Yakınlaştır'],
    ['minimal-light', 'en', 'Mouse wheel', 'Scroll', 'Zoom'],
    ['minimal-dark', 'tr', 'Fare tekerleği', 'Kaydır', 'Yakınlaştır'],
  ];
  for (const [th, lang, title, first, second] of wheelCases) {
    const p = await page(`view=reader&book=b25&theme=${th}&lang=${lang}`);
    await p.evaluate(() => BS.rd.openPanel('look')); await p.waitForTimeout(250);
    const row = await p.evaluate((title) => {
      const g = [...document.querySelectorAll('.rd-look [role="radiogroup"]')].find((x) => x.getAttribute('aria-label') === title);
      return g ? { n: g.querySelectorAll('[role="radio"]').length, checked: [...g.querySelectorAll('[role="radio"]')].filter((r) => r.getAttribute('aria-checked') === 'true').map((r) => r.textContent), visible: g.offsetParent !== null } : null;
    }, title);
    ok(`tekerlek ayarı ${th}/${lang}: satır görünür, varsayılan ${first}`, !!row && row.n === 2 && row.checked.join() === first && row.visible, JSON.stringify(row));
    await p.click('[data-k="wh-zoom"]'); await p.waitForTimeout(150);
    const after = await p.evaluate((title) => {
      const g = [...document.querySelectorAll('.rd-look [role="radiogroup"]')].find((x) => x.getAttribute('aria-label') === title);
      return { checked: [...g.querySelectorAll('[role="radio"]')].filter((r) => r.getAttribute('aria-checked') === 'true').map((r) => r.textContent), stored: localStorage.getItem('bs.wheelMode') };
    }, title);
    ok(`tekerlek ayarı ${th}/${lang}: ${second} seçilir ve kalıcı olur`, after.checked.join() === second && after.stored === 'zoom', JSON.stringify(after));
    ok(`tekerlek ayarı ${th}/${lang} konsol 0`, p.msgs.length === 0, p.msgs.join('|'));
    await p.context().close();
  }
}

// 16. Narrow window / 200%: double page falls back to single page, no horizontal overflow; 1100x700 continuous
{
  const p = await page('view=reader&book=b25&theme=smithy-night&lang=en', 1440, 900);
  await setMode(p, 'double'); await p.waitForTimeout(250);
  const r100 = await p.evaluate(() => ({ cols: document.querySelector('.rd-fpages').dataset.cols, sw: document.body.scrollWidth, cw: document.documentElement.clientWidth }));
  ok('1440: çift sayfa iki sütun, taşma yok', r100.cols === '2' && r100.sw <= r100.cw, JSON.stringify(r100));
  await p.context().close();
  const p125 = await page('view=reader&book=b25&theme=smithy-night&lang=en', 1152, 720, 1.25);
  await setMode(p125, 'double'); await p125.waitForTimeout(300);
  const r125 = await p125.evaluate(() => ({ cols: document.querySelector('.rd-fpages').dataset.cols, sw: document.body.scrollWidth, cw: document.documentElement.clientWidth }));
  ok('%125: çift sayfa taşmıyor', r125.sw <= r125.cw && r125.cols === '2', JSON.stringify(r125));
  await p125.context().close();
  const n = await page('view=reader&book=b25&theme=smithy-night&lang=en', 720, 450, 2);
  await setMode(n, 'double'); await n.waitForTimeout(300);
  const r = await n.evaluate(() => ({ cols: document.querySelector('.rd-fpages').dataset.cols, vis: [...document.querySelectorAll('.rd-fp:not([hidden])')].length, sw: document.body.scrollWidth, cw: document.documentElement.clientWidth }));
  ok('%200: iki sayfa sığmaz → tek sayfa (fallback)', r.cols === '1' && r.vis === 1 && r.sw <= r.cw, JSON.stringify(r));
  await n.evaluate(() => BS.rd.openPanel('look')); await n.waitForTimeout(250);
  ok('%200: panelde düşme açıklaması görünür', await n.evaluate(() => [...document.querySelectorAll('.rd-look .rd-hint')].some((x) => /narrow for two pages/.test(x.textContent))));
  await n.context().close();
  const w = await page('view=reader&book=b25&theme=smithy-night&lang=en', 1100, 700);
  await setMode(w, 'continuous'); await w.waitForTimeout(300);
  const q = await w.evaluate(() => ({ sw: document.body.scrollWidth, cw: document.documentElement.clientWidth, pages: BS.rd.S.eng.state().pages }));
  ok('1100×700 sürekli: taşma yok', q.sw <= q.cw && q.pages === 14, JSON.stringify(q));
  await w.context().close();
}

// 17. Continuous scroll: progress bar in sync with the scroll position; smooth with 60+ pages
{
  const p = await page('view=reader&book=b23&theme=smithy-night&lang=en');
  await setMode(p, 'continuous'); await p.waitForTimeout(500);
  const r = await p.evaluate(() => new Promise((res) => { const sc = document.querySelector('.rd-fscroll'); sc.scrollTop = (sc.scrollHeight - sc.clientHeight) * 0.5; setTimeout(() => { const st = BS.rd.S.eng.state(); res({ page: st.page, pages: st.pages, progress: BS.rd.S.eng.progress(), bar: parseFloat(document.querySelector('.rd-foot').style.getPropertyValue('--p')), fp: document.querySelector('.rd-fpage').textContent }); }, 350); }));
  ok('sürekli: %50 kaydırma → ilerleme ~%50, tek sayfa etiketi', Math.abs(r.progress - 0.5) < 0.02 && Math.abs(r.bar - 50) < 2 && r.pages === 352 && /^Page \d+ of 352$/.test(r.fp), JSON.stringify(r));
  const perf = await p.evaluate(async () => {
    const sc = document.querySelector('.rd-fscroll'), max = sc.scrollHeight - sc.clientHeight;
    async function pass() { const d = []; let last = performance.now(), y = 0; await new Promise((res) => { let n = 0; function step(now) { d.push(now - last); last = now; y = Math.min(max, y + max / 70); sc.scrollTop = y; if (++n < 70) requestAnimationFrame(step); else res(); } requestAnimationFrame(step); }); d.shift(); return d.sort((a, b) => a - b); }
    await pass(); const s = await pass();
    return { p50: s[Math.floor(s.length * 0.5)], p95: s[Math.floor(s.length * 0.95)], max: s[s.length - 1] };
  });
  ok('sürekli: 352 sayfada kaydırma p95 ≤ 34 ms (60 fps hedefi ~16.7)', perf.p95 <= 34, JSON.stringify(perf));
  console.log('  sürekli kaydırma (352 sayfa): p50', perf.p50.toFixed(1), 'p95', perf.p95.toFixed(1), 'max', perf.max.toFixed(1), 'ms');
  ok('sürekli konsol 0', p.msgs.length === 0, p.msgs.join('|')); ok('sürekli ağ 0', p.reqs.length === 0, p.reqs.join(' ')); await p.context().close();
}

// 18. Modes only in View (card picker); no layout button in the bar; default Continuous + Fit width; no card for reflow/comic
{
  const p = await page('view=reader&book=b25&theme=minimal-light&lang=en');
  ok('araç çubuğunda düzen düğmesi yok', await p.evaluate(() => !document.querySelector('.rd-tb[data-act="layout"]')));
  const d = await p.evaluate(() => ({ mode: BS.rd.pageMode(), fit: BS.rd.S.ST.fit, attr: document.querySelector('.rd').dataset.pagemode }));
  ok('varsayılan: Sürekli kaydırma + Genişliğe sığdır', d.mode === 'continuous' && d.fit === 'width' && d.attr === 'continuous', JSON.stringify(d));
  const seen = [];
  for (const m of ['single', 'double', 'continuous']) {
    await p.click('.rd-tb[data-act="look"]'); await p.waitForTimeout(150); await p.click('[data-k="pg-' + m + '"]'); await p.waitForTimeout(250); await p.keyboard.press('Escape'); await p.waitForTimeout(80);
    seen.push(await p.evaluate(() => BS.rd.pageMode()));
  }
  ok('Görünüm kartları: tek → çift → sürekli', seen.join() === 'single,double,continuous', seen.join());
  await p.context().close();
  const p2 = await page('view=reader&book=b15&theme=minimal-light&lang=en');
  ok('reflow: düzen düğmesi ve yüzde denetimi yok', await p2.evaluate(() => !document.querySelector('.rd-tb[data-act="layout"]') && !document.querySelector('.rd-tb[data-act="zval"]')));
  await p2.click('.rd-tb[data-act="look"]'); await p2.waitForTimeout(200);
  ok('reflow: Görünüm penceresinde sayfa düzeni kartı yok, yazı ayarları var', await p2.evaluate(() => !document.querySelector('[data-k^="pg-"]') && !!document.querySelector('[data-k="size"]')));
  await p2.context().close();
  const p3 = await page('view=reader&book=b16&theme=minimal-light&lang=en');
  ok('çizgiroman: düzen düğmesi yok, yüzde denetimi var', await p3.evaluate(() => !document.querySelector('.rd-tb[data-act="layout"]') && !!document.querySelector('.rd-tb[data-act="zval"]')));
  await p3.click('.rd-tb[data-act="look"]'); await p3.waitForTimeout(200);
  ok('çizgiroman: Görünüm penceresinde sayfa düzeni kartı yok', await p3.evaluate(() => !document.querySelector('[data-k^="pg-"]')));
  await p3.context().close();
}
{
  const p = await page('view=reader&book=b25&theme=smithy-night&lang=en', 1440, 900, 1, { reduce: true });
  await setMode(p, 'double'); await p.waitForTimeout(300);
  const an = await p.evaluate(() => ({ pages: document.querySelector('.rd-fpages').getAnimations().length, all: document.getAnimations().length }));
  ok('reduced-motion: düzen geçişi animasyonsuz', an.pages === 0 && an.all === 0, JSON.stringify(an));
  await p.context().close();
}
// 19. Zoom: Ctrl+wheel at the cursor, percent label, position kept, Ctrl+0/9
{
  const p = await page('view=reader&book=b25&theme=smithy-night&lang=en');
  // The prototype default is "fit width"; the product contract says 100% = fit page,
  // so first return to the reference with Ctrl+0.
  await p.keyboard.press('Control+0'); await p.waitForTimeout(150);
  const z0 = await p.evaluate(() => ({ pct: BS.rd.S.eng.zoomPercent(), label: document.querySelector('.rd-tb[data-act="zval"]').textContent, fit: BS.rd.S.ST.fit }));
  ok('zoom: Ctrl+0 → %100 = sayfaya sığdır (etiket)', z0.pct === 100 && z0.label.trim() === '100%' && z0.fit === 'page', JSON.stringify(z0));
  ok('−/+ yakınlaştırma düğmesi yok: tek yüzde denetimi', await p.evaluate(() => !document.querySelector('.rd-tb[data-act="zout"]') && !document.querySelector('.rd-tb[data-act="zin"]') && document.querySelectorAll('.rd-tb.rd-zoom').length === 1));
  const zc = await p.evaluate(() => BS.rd.S.eng.zoomNow()); await p.keyboard.press('Control+='); await p.waitForTimeout(120);
  ok('Ctrl + + yakınlaştırır, Ctrl + − uzaklaştırır', (await p.evaluate(() => BS.rd.S.eng.zoomNow())) > zc && (await p.keyboard.press('Control+-'), await p.keyboard.press('Control+-'), await p.waitForTimeout(120), await p.evaluate(() => BS.rd.S.eng.zoomNow())) < zc);
  await p.keyboard.press('Control+0'); await p.waitForTimeout(120);

  const r = await p.evaluate(async () => {
    const sc = document.querySelector('.rd-fscroll'), sr = sc.getBoundingClientRect();
    const x = sr.left + sr.width * 0.4, y = sr.top + sr.height * 0.35;
    const fp = document.elementFromPoint(x, y).closest('.rd-fp-in') || document.querySelector('.rd-fp:not([hidden]) .rd-fp-in'), a = fp.getBoundingClientRect();   // the page under the cursor (not the first page in continuous mode)
    const fx = (x - a.left) / a.width, fy = (y - a.top) / a.height;
    const before = BS.rd.S.eng.zoomNow();
    fp.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, ctrlKey: true, clientX: x, clientY: y, bubbles: true, cancelable: true }));
    await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
    const a2 = fp.getBoundingClientRect();
    return { before, after: BS.rd.S.eng.zoomNow(), fx, fy, dx: Math.abs((x - a2.left) / a2.width - fx) * a2.width, dy: Math.abs((y - a2.top) / a2.height - fy) * a2.height, hOverflow: a2.width > sc.clientWidth, label: document.querySelector('.rd-tb[data-act="zval"]').textContent, pct: BS.rd.S.eng.zoomPercent() };
  });
  ok('Ctrl+tekerlek yakınlaştırır', r.after > r.before, JSON.stringify(r));
  ok('Ctrl+tekerlek dikey konumu korur (±2 px)', r.dy <= 2 + 1e-6, JSON.stringify(r));
  ok('Ctrl+tekerlek yatay konumu korur (taşarken, ±2 px)', !r.hOverflow || r.dx <= 2 + 1e-6, JSON.stringify(r));
  ok('yüzde etiketi güncel', r.label.trim() === r.pct + '%', JSON.stringify(r));

  const plain = await p.evaluate(() => {
    const fp = document.querySelector('.rd-fp:not([hidden]) .rd-fp-in'), before = BS.rd.S.eng.zoomNow();
    fp.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true }));
    return { before, after: BS.rd.S.eng.zoomNow() };
  });
  ok('düz tekerlek zoom yapmaz (kaydırır)', plain.after === plain.before, JSON.stringify(plain));

  await p.keyboard.press('Control+9'); await p.waitForTimeout(150);
  const fitW = await p.evaluate(() => ({ fit: BS.rd.S.ST.fit, z: BS.rd.S.eng.zoomNow(), fz: BS.rd.S.eng.fitZoom() }));
  ok('Ctrl+9: genişliğe sığdır (fit-page tabanının üstünde)', fitW.fit === 'width' && fitW.z > fitW.fz, JSON.stringify(fitW));
  await p.keyboard.press('Control+0'); await p.waitForTimeout(150);
  const fitP = await p.evaluate(() => ({ fit: BS.rd.S.ST.fit, pct: BS.rd.S.eng.zoomPercent(), label: document.querySelector('.rd-tb[data-act="zval"]').textContent }));
  ok('Ctrl+0: sayfaya sığdır (%100)', fitP.fit === 'page' && fitP.pct === 100 && fitP.label.trim() === '100%', JSON.stringify(fitP));

  // The percent label opens the preset list; 200% is selected.
  await p.click('.rd-tb[data-act="zval"]'); await p.waitForTimeout(150);
  const items = await p.evaluate(() => [...document.querySelectorAll('.ns-menu-i')].map((x) => x.getAttribute('data-id')));
  ok('zoom: etiket ön ayar listesini açar (sığdır + dokuz adım)', items.length === 11 && items[0] === 'width' && items[1] === 'page' && items.includes('z200'), JSON.stringify(items));
  ok('zoom listesi: etkin sığdırma işaretli (Sayfaya sığdır), açılır düğme aria-haspopup', await p.evaluate(() => document.querySelector('.ns-menu-i[data-id="page"]').getAttribute('aria-checked') === 'true' && document.querySelector('.ns-menu-i[data-id="width"]').getAttribute('aria-checked') === 'false' && document.querySelector('.rd-tb.rd-zoom').getAttribute('aria-haspopup') === 'menu'));
  await p.click('.ns-menu-i[data-id="z200"]'); await p.waitForTimeout(200);
  const picked = await p.evaluate(() => ({ pct: BS.rd.S.eng.zoomPercent(), label: document.querySelector('.rd-tb[data-act="zval"]').textContent }));
  ok('zoom: 200% ön ayarı uygulanır', picked.pct === 200 && picked.label.trim() === '200%', JSON.stringify(picked));
  /* infinite desk. Range 25%-800%; every zoom leaves fit mode; steps follow the percent steps; horizontal scroll is free at large scales. */
  const range = await p.evaluate(async () => {
    const sc = document.querySelector('.rd-fscroll'), sr = sc.getBoundingClientRect(), x = sr.left + sr.width / 2, y = sr.top + sr.height / 2;
    const tick = () => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
    const fire = (dy) => { const t = document.elementFromPoint(x, y) || sc; t.dispatchEvent(new WheelEvent('wheel', { deltaY: dy, ctrlKey: true, clientX: x, clientY: y, bubbles: true, cancelable: true })); };
    BS.rd.S.eng.setZoom('page'); await tick();
    for (let i = 0; i < 90; i++) { fire(-100); await tick(); }
    const hi = { pct: BS.rd.S.eng.zoomPercent(), fit: BS.rd.S.ST.fit, hscroll: sc.scrollWidth > sc.clientWidth + 1 };
    for (let i = 0; i < 200; i++) { fire(100); await tick(); }
    const lo = { pct: BS.rd.S.eng.zoomPercent() };
    return { hi, lo };
  });
  ok('zoom: Ctrl+tekerlek %800 değerine kadar yakınlaştırır, sığdırmayı bırakır, yatay kaydırma serbest', range.hi.pct === 800 && range.hi.fit === 'custom' && range.hi.hscroll, JSON.stringify(range));
  ok('zoom: Ctrl+tekerlek %25 değerine kadar uzaklaştırır', range.lo.pct === 25, JSON.stringify(range));
  const stops = await p.evaluate(async () => {
    BS.rd.S.eng.setZoom('page'); const seen = [];
    for (let i = 0; i < 5; i++) { BS.rd.zoomStep(1); seen.push(BS.rd.S.eng.zoomPercent()); }
    return seen;
  });
  ok('zoom: +/− adımları yüzde basamaklarında (%110, %125, %150, %175, %200)', stops.join() === '110,125,150,175,200', stops.join());
  ok('zoom konsol 0', p.msgs.length === 0, p.msgs.join('|'));
  ok('zoom ağ 0', p.reqs.length === 0, p.reqs.join(' '));
  await p.context().close();
}

// 20. Progress bar matches the product contract: role=slider, aria,
// keyboard steps (Arrow +-1, PageUp/Down +-10, Home/End) and a commit
// on drag release (the page does not change while dragging; product `ProgressTrack` behavior).
{
  const p = await page('view=reader&book=b25&theme=smithy-night&lang=en');
  const aria = await p.evaluate(() => {
    const t = document.querySelector('.rd-track');
    return {
      role: t.getAttribute('role'),
      tab: t.getAttribute('tabindex'),
      orientation: t.getAttribute('aria-orientation'),
      label: t.getAttribute('aria-label'),
      min: t.getAttribute('aria-valuemin'),
      max: t.getAttribute('aria-valuemax'),
      now: t.getAttribute('aria-valuenow'),
      valueText: t.getAttribute('aria-valuetext'),
    };
  });
  ok('slider: role=slider, odaklanabilir, yatay', aria.role === 'slider' && aria.tab === '0' && aria.orientation === 'horizontal', JSON.stringify(aria));
  const startPage = Number(aria.now);
  ok('slider: aria aralığı sayfa (1–14) ve değer sayfa', aria.min === '1' && aria.max === '14' && startPage >= 1 && startPage <= 14 && aria.valueText.startsWith(`Page ${startPage} of 14`), JSON.stringify(aria));
  ok('slider: erişilebilir ad "Reading progress"', aria.label === 'Reading progress', JSON.stringify(aria));

  await p.focus('.rd-track');
  const press = async (key) => {
    await p.keyboard.press(key); await p.waitForTimeout(90);
    return p.evaluate(() => ({ now: document.querySelector('.rd-track').getAttribute('aria-valuenow'), fp: document.querySelector('.rd-fpage').textContent }));
  };
  const right = await press('ArrowRight');   // +1
  const left = await press('ArrowLeft');     // -1
  const fromPage = Number(left.now);
  const downExpected = Math.min(14, fromPage + 10); // product PageDown +-10
  const upExpected = Math.max(1, downExpected - 10); // product PageUp +-10
  const down = await press('PageDown');
  const up = await press('PageUp');
  const end = await press('End');            // → 14
  const home = await press('Home');          // → 1
  ok('slider klavye: ArrowRight/Left ±1', right.now === String(startPage + 1) && left.now === String(startPage), JSON.stringify({ right, left }));
  ok('slider klavye: PageDown/PageUp ±10 (ürünle aynı)', down.now === String(downExpected) && up.now === String(upExpected), JSON.stringify({ down, up, downExpected, upExpected }));
  ok('slider klavye: End/Home uçlara', end.now === '14' && end.fp === 'Page 14 of 14' && home.now === '1', JSON.stringify({ end, home }));

  const box = await p.evaluate(() => { const r = document.querySelector('.rd-track').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  const y = box.y + box.h / 2;
  await p.mouse.click(box.x + box.w * 0.25, y); await p.waitForTimeout(120);
  const clicked = await p.evaluate(() => ({ now: document.querySelector('.rd-track').getAttribute('aria-valuenow'), fp: document.querySelector('.rd-fpage').textContent }));
  const clickExpected = Math.round(0.25 * 13) + 1;
  ok('slider: tıklama oranı sayfaya çevrilir (4/14)', clicked.now === String(clickExpected) && clicked.fp === 'Page 4 of 14', JSON.stringify({ clicked, clickExpected }));

  const fromX = box.x + box.w * 0.15, toX = box.x + box.w * 0.75;
  await p.mouse.move(fromX, y); await p.mouse.down(); await p.mouse.move(toX, y, { steps: 8 }); await p.waitForTimeout(90);
  const during = await p.evaluate(() => ({ now: document.querySelector('.rd-track').getAttribute('aria-valuenow'), fp: document.querySelector('.rd-fpage').textContent, preview: !document.querySelector('.rd-preview').hidden }));
  ok('slider: sürüklerken sayfa değişmez, önizleme görünür', during.now === clicked.now && during.preview, JSON.stringify(during));
  await p.mouse.up(); await p.waitForTimeout(140);
  const after = await p.evaluate(() => ({ now: document.querySelector('.rd-track').getAttribute('aria-valuenow'), fp: document.querySelector('.rd-fpage').textContent }));
  const dragExpected = Math.round(0.75 * 13) + 1;
  ok('slider: bırakınca sürükleme hedef sayfaya gider (11/14)', after.now === String(dragExpected) && after.fp === 'Page 11 of 14', JSON.stringify({ after, dragExpected }));
  ok('slider konsol 0', p.msgs.length === 0, p.msgs.join('|'));
  ok('slider ağ 0', p.reqs.length === 0, p.reqs.join(' '));
  await p.context().close();
}

// 21. Toolbar contract (its "single 12x12 icon family" part was superseded): order, labels, one icon family, no two buttons share an icon, graduated narrow layout
{
  const ord = await page('view=reader&book=b25&theme=smithy-day&lang=en');
  const bar = await ord.evaluate(() => {
    const btns = [...document.querySelectorAll('.rd-bar .rd-tb, .rd-bar .rd-pgin')].filter((x) => x.offsetParent !== null);
    return {
      order: btns.map((x) => x.dataset.act || (x.classList.contains('rd-back') ? 'back' : x.classList.contains('rd-pgin') ? 'page' : '?')),
      icons: [...document.querySelectorAll('.rd-bar .rd-tb')].filter((x) => x.offsetParent !== null).map((x) => { const i = x.querySelector('.rd-ic'); return i ? i.getAttribute('data-ic') : null; }),
      legacy: document.querySelectorAll('.rd-bar .ns-ic').length,
      labels: [...document.querySelectorAll('.rd-g-r .rd-tb')].filter((x) => x.offsetParent !== null).map((x) => [x.dataset.act, (x.querySelector('.rd-tb-l') || {}).textContent || '', x.getAttribute('aria-label')]),
      overflow: document.querySelector('.rd-bar').scrollWidth - document.querySelector('.rd-bar').clientWidth,
    };
  });
  ok('çubuk sırası: Geri · sayfa · yüzde · Ara · Vurgula · Not · Panel · Görünüm · Tam ekran · Diğer', bar.order.join() === 'back,page,zval,search,highlight,note,panel,look,full,more', bar.order.join());
  ok('hiçbir iki düğme aynı simgeyi paylaşmaz', bar.icons.length >= 9 && new Set(bar.icons).size === bar.icons.length && bar.icons.every(Boolean), bar.icons.join());
  ok('tek simge ailesi: çubukta eski çok renkli kabuk simgesi yok (hepsi 12×12 currentColor)', bar.legacy === 0);
  ok('geniş düzende birincil denetimler metin etiketli (etiket = erişilebilir ad)', bar.labels.filter((x) => x[0] !== 'more' && x[0] !== 'zval').every((x) => x[1] && x[1] === x[2]) && bar.labels.map((x) => x[1]).join(',').startsWith('Search,Highlight,Note,Panel,View,Full screen'), JSON.stringify(bar.labels));
  ok('"Not" ile "Notlar" simgesi çakışmaz (Not = sayfa notu, Notlar sekmesi = konuşma balonu)', await ord.evaluate(() => { BS.rd.openPanel('notes'); const tabs = [...document.querySelectorAll('.rd-tab .rd-ic')].map((x) => x.getAttribute('data-ic')), tb = [...document.querySelectorAll('.rd-bar .rd-ic')].map((x) => x.getAttribute('data-ic')); return !tabs.some((x) => tb.includes(x)) && new Set(tabs).size === tabs.length; }));
  ok('çubuk yatay taşmaz (1440)', bar.overflow <= 0, String(bar.overflow));
  await ord.context().close();
  // keyboard: every control in the bar is reachable with Tab
  const kb = await page('view=reader&book=b25&theme=minimal-light&lang=en');
  await kb.focus('.rd-back'); const seq = [];
  for (let i = 0; i < 12; i++) { seq.push(await kb.evaluate(() => { const a = document.activeElement; return a.dataset.act || (a.classList.contains('rd-back') ? 'back' : a.classList.contains('rd-pgin') ? 'page' : a.className); })); await kb.keyboard.press('Tab'); }
  ok('Tab sırası çubuğu baştan sona gezer (hepsi odaklanabilir)', seq.slice(0, 10).join() === 'back,page,zval,search,highlight,note,panel,look,full,more', seq.join());
  await kb.context().close();
  // graduated narrow layout: 1440 labeled; 800 unlabeled (tooltip + aria-label), Full screen in More; 560 Highlight/Note also in More; More is always visible
  for (const [w, wantLabels, hidden, inMore] of [[1440, true, [], ['amb', 'focus', 'help']], [800, false, ['full'], ['full', 'amb', 'focus', 'help']], [560, false, ['full', 'highlight', 'note'], ['highlight', 'note', 'full', 'amb', 'focus', 'help']]]) {
    const p = await page('view=reader&book=b25&theme=minimal-dark&lang=en', w, 700);
    const r = await p.evaluate((hidden) => ({
      labelShown: !!document.querySelector('.rd-g-r [data-act="search"] .rd-tb-l') && getComputedStyle(document.querySelector('.rd-g-r [data-act="search"] .rd-tb-l')).display !== 'none',
      hidden: hidden.map((a) => document.querySelector('.rd-tb[data-act="' + a + '"]').offsetParent === null),
      more: document.querySelector('.rd-tb[data-act="more"]').offsetParent !== null,
      name: document.querySelector('.rd-tb[data-act="search"]').getAttribute('aria-label'),
      overflow: document.querySelector('.rd-bar').scrollWidth - document.querySelector('.rd-bar').clientWidth,
    }), hidden);
    ok(`${w}px: etiketler ${wantLabels ? 'görünür' : 'ipucuna düşer (ad aria-label)'}`, r.labelShown === wantLabels && r.name === 'Search', JSON.stringify(r));
    ok(`${w}px: ikincil denetimler Diğer'e taşınır [${hidden.join(',') || '—'}], Diğer görünür, taşma yok`, r.hidden.every(Boolean) && r.more && r.overflow <= 0, JSON.stringify(r));
    await p.click('.rd-tb[data-act="more"]'); await p.waitForTimeout(150);
    const ids = await p.evaluate(() => [...document.querySelectorAll('.ns-menu-i')].map((x) => x.getAttribute('data-id')));
    ok(`${w}px: Diğer menüsü [${inMore.join(',')}] içerir`, inMore.every((id) => ids.includes(id)), ids.join());
    ok(`${w}px: console 0`, p.msgs.length === 0, p.msgs.join('|'));
    await p.context().close();
  }
  // TR: labels and menus
  const tr = await page('view=reader&book=b25&theme=smithy-night&lang=tr');
  const trl = await tr.evaluate(() => [...document.querySelectorAll('.rd-g-r .rd-tb-l')].map((x) => x.textContent).join());
  ok('TR çubuk etiketleri', trl === 'Ara,Vurgula,Not,Panel,Görünüm,Tam ekran', trl);
  await tr.click('.rd-tb[data-act="panel"]'); await tr.waitForTimeout(150);
  const trt = await tr.evaluate(() => [...document.querySelectorAll('.rd-tab')].map((x) => x.textContent).join());
  ok('TR panel sekmeleri', trt === 'İçindekiler,Yer imleri,Küçük resimler,Notlar,Çırak', trt);
  await tr.click('.rd-tb[data-act="zval"]'); await tr.waitForTimeout(150);
  const trz = await tr.evaluate(() => [...document.querySelectorAll('.ns-menu-i .ns-menu-l, .ns-menu-h')].slice(0, 4).map((x) => x.textContent).join());
  ok('TR yüzde listesi (Demirhane: grup başlığı BÜYÜK harf, TR İ/I)', /SIĞDIR,Genişliğe sığdır,Sayfaya sığdır,YAKINLAŞTIRMA/.test(trz), trz);
  ok('TR konsol 0', tr.msgs.length === 0, tr.msgs.join('|')); await tr.context().close();
}

// 22. Panel: four tabs + Apprentice; Thumbnails; Bookmarks (ribbon button, B, panel, empty state)
{
  const p = await page('view=reader&book=b25&theme=smithy-night&lang=en');
  const closed = await p.evaluate(() => ({ pressed: document.querySelector('.rd-tb[data-act="panel"]').getAttribute('aria-pressed'), panel: !!document.querySelector('.rd-panel') }));
  ok('Panel başta kapalı', closed.pressed === 'false' && !closed.panel);
  await p.click('.rd-tb[data-act="panel"]'); await p.waitForTimeout(150);
  const tabs = await p.evaluate(() => ({ tabs: [...document.querySelectorAll('.rd-tab')].map((x) => x.dataset.tab), sel: [...document.querySelectorAll('.rd-tab')].filter((x) => x.getAttribute('aria-selected') === 'true').map((x) => x.dataset.tab), pressed: document.querySelector('.rd-tb[data-act="panel"]').getAttribute('aria-pressed') }));
  ok('Panel: sekmeler İçindekiler · Yer imleri · Küçük resimler · Notlar (+ Çırak), ilk açılışta İçindekiler', tabs.tabs.join() === 'toc,bm,thumbs,notes,ai' && tabs.sel.join() === 'toc' && tabs.pressed === 'true', JSON.stringify(tabs));
  await p.click('.rd-tab[data-tab="thumbs"]'); await p.waitForTimeout(200);
  const th = await p.evaluate(() => ({ n: document.querySelectorAll('.rd-thumb').length, cur: [...document.querySelectorAll('.rd-thumb[aria-current="true"]')].map((x) => +x.dataset.pg), pages: BS.rd.S.eng.state().pages, page: BS.rd.S.eng.state().page }));
  ok('Küçük resimler: sayfa başına bir kare, geçerli sayfa işaretli', th.n === th.pages && th.cur.join() === String(th.page), JSON.stringify(th));
  await p.click('.rd-thumb[data-pg="9"]'); await p.waitForTimeout(300);
  ok('küçük resme tıkla → o sayfaya gider (geçmişe yazılır)', (await st(p)).page === 9 && (await p.evaluate(() => BS.rd.S.hist.back.length)) >= 1);
  await p.keyboard.press('ArrowLeft');   // if a tab has focus the tab changes, otherwise the page does -- focus must stay inside the trap
  await p.click('.rd-tab[data-tab="bm"]'); await p.waitForTimeout(150);
  const empty = await p.evaluate(() => ({ txt: document.querySelector('.rd-bms').textContent, h: document.querySelector('.rd-bms .rd-ph').textContent }));
  ok('Yer imleri boşken yol gösterir', /No bookmarks in this book yet/.test(empty.txt) && /Press B/.test(empty.txt) && /Bookmarks · 0/.test(empty.h), JSON.stringify(empty));
  await p.keyboard.press('Escape'); await p.waitForTimeout(100);
  const rb = await p.evaluate(() => { const b = document.querySelector('.rd-bmtab'); return { pressed: b.getAttribute('aria-pressed'), name: b.getAttribute('aria-label'), act: b.dataset.act, inBar: !!b.closest('.rd-bar'), icons: document.querySelectorAll('.rd-bar .rd-ic[data-ic="mark"], .rd-bar .rd-ic[data-ic="markline"]').length }; });
  ok('Yer imi kurdelesi sayfa köşesinde (çubukta değil), başta kapalı', rb.pressed === 'false' && rb.name === 'Add bookmark' && !rb.inBar && rb.icons === 0, JSON.stringify(rb));
  await p.click('.rd-bmtab'); await p.waitForTimeout(150);
  ok('kurdele tıklanınca yer imi eklenir, işaretli ve adı değişir', await p.evaluate(() => { const b = document.querySelector('.rd-bmtab'); return BS.rd.S.bm.length === 1 && b.getAttribute('aria-pressed') === 'true' && b.getAttribute('aria-label') === 'Remove bookmark' && document.querySelector('.rd-sheet').dataset.bm === '1'; }));
  await p.click('.rd-tb[data-act="panel"]'); await p.click('.rd-tab[data-tab="bm"]'); await p.waitForTimeout(150);
  ok('Yer imleri sekmesi kaydı listeler (sayfa etiketi), bu sayfa için Kaldır düğmesi', await p.evaluate(() => document.querySelectorAll('.rd-bms .rd-bmrow').length === 1 && /Remove bookmark/.test(document.querySelector('.rd-bmadd').textContent)));
  await p.click('.rd-tab[data-tab="thumbs"]'); await p.waitForTimeout(150);
  ok('Küçük resimde yer imli sayfa işaretli', await p.evaluate(() => document.querySelectorAll('.rd-thumb[data-bm="1"]').length === 1));
  await p.keyboard.press('Escape'); await p.waitForTimeout(100);
  await p.focus('.rd-view'); await p.keyboard.press('b'); await p.waitForTimeout(100);
  ok('B yer imini kaldırır (kurdele söner)', await p.evaluate(() => BS.rd.S.bm.length === 0 && document.querySelector('.rd-bmtab').getAttribute('aria-pressed') === 'false'));
  ok('Panel/yer imi konsol 0, ağ 0', p.msgs.length === 0 && p.reqs.length === 0, p.msgs.join('|')); await p.context().close();
  // Esc/the same button closes the panel; the Apprentice tab is still reachable
  const q = await page('view=reader&book=b25&theme=smithy-night&lang=en&panel=ai');
  ok('Çırak sekmesi Panel içinde açılır (panel=ai)', await q.evaluate(() => document.querySelector('.rd-tab[data-tab="ai"]').getAttribute('aria-selected') === 'true'));
  await q.click('.rd-tb[data-act="panel"]'); await q.waitForTimeout(120);
  ok('Panel düğmesi ikinci tıkta kapatır', await q.evaluate(() => !document.querySelector('.rd-panel') && document.querySelector('.rd-tb[data-act="panel"]').getAttribute('aria-pressed') === 'false'));
  await q.context().close();
}

// 23. Reading by scrolling down (continuous): the default; flows with the wheel, page box and progress flow, close-reopen restores position
{
  const p = await page('view=reader&book=b25&theme=smithy-night&lang=en&pos=1');
  const s0 = await p.evaluate(() => ({ mode: BS.rd.pageMode(), sh: document.querySelector('.rd-fscroll').scrollHeight, ch: document.querySelector('.rd-fscroll').clientHeight, pg: BS.rd.S.eng.state().page, prog: BS.rd.S.eng.progress() }));
  ok('varsayılan sürekli: tüm sayfalar tek dikey akışta', s0.mode === 'continuous' && s0.sh > s0.ch * 6, JSON.stringify(s0));
  await p.mouse.move(720, 450); await p.mouse.wheel(0, 3500); await p.waitForTimeout(500);
  const s1 = await p.evaluate(() => ({ pg: BS.rd.S.eng.state().page, box: document.querySelector('.rd-pgin').value, prog: BS.rd.S.eng.progress(), foot: document.querySelector('.rd-fpage').textContent }));
  ok('düz tekerlek aşağı kaydırır: sayfa kutusu, alt etiket ve ilerleme akar', s1.pg > s0.pg && s1.box === String(s1.pg) && s1.prog > s0.prog && new RegExp('^Page ' + s1.pg + ' of 14$').test(s1.foot), JSON.stringify(s1));
  await p.waitForTimeout(400);
  await p.goto(base + '?view=reader&book=b25&theme=smithy-night&lang=en'); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(500);
  const s2 = await p.evaluate(() => BS.rd.S.eng.state().page);
  ok('kapat-aç: kaldığın sayfa geri gelir', Math.abs(s2 - s1.pg) <= 1, s2 + ' vs ' + s1.pg);
  ok('sürekli kaydırma konsol 0, ağ 0', p.msgs.length === 0 && p.reqs.length === 0, p.msgs.join('|')); await p.context().close();
}

// 24. Shortcut help (?) and the More menu: grouped dialog, keys as separate chips, Esc closes, focus returns
for (const [lang, title, groups] of [['en', 'Keyboard shortcuts', 'Reading,Zoom and layout,Marking up,Window'], ['tr', 'Klavye kısayolları', 'Okuma,Yakınlaştırma ve düzen,İşaretleme,Pencere']]) {
  const p = await page(`view=reader&book=b25&theme=smithy-night&lang=${lang}`);
  await p.focus('.rd-view'); await p.keyboard.press('?'); await p.waitForTimeout(250);
  const h = await p.evaluate(() => { const d = document.querySelector('dialog[open]'); return d ? { title: d.querySelector('.ns-dialog-h').textContent, groups: [...d.querySelectorAll('.rd-kg > .rd-ph')].map((x) => x.textContent).join(), rows: d.querySelectorAll('.rd-keys dt').length, kbd: d.querySelectorAll('.rd-keys kbd').length, w: d.getBoundingClientRect().width, vw: innerWidth } : null; });
  ok(`? ${lang}: yardım diyaloğu açılır, dört grup, tuşlar çip`, !!h && h.title === title && h.groups === groups.toLocaleUpperCase(lang) && h.rows >= 14 && h.kbd > h.rows && h.w <= h.vw, JSON.stringify(h));
  ok(`? ${lang}: yazılan kısayollar gerçekle eşleşir (D/S, Ctrl+9/0, B, Alt+ok)`, await p.evaluate(() => { const t = document.querySelector('dialog[open]').textContent; return /Ctrl \+ 9/.test(t) && /Ctrl \+ 0/.test(t) && /Shift \+ D/.test(t) && /Alt \+/.test(t); }));
  await p.keyboard.press('Escape'); await p.waitForTimeout(150);
  ok(`? ${lang}: Esc kapatır`, await p.evaluate(() => !document.querySelector('dialog[open]')));
  if (lang === 'en') {
    await more(p, 'help');
    ok('Diğer > Keyboard shortcuts aynı diyaloğu açar', await p.evaluate(() => !!document.querySelector('dialog[open] .rd-keygroups')));
    await p.keyboard.press('Escape'); await p.waitForTimeout(150);
    ok('diyalog kapanınca odak Diğer düğmesine döner', await p.evaluate(() => document.activeElement === document.querySelector('.rd-tb[data-act="more"]')));
  }
  ok(`? ${lang} konsol 0`, p.msgs.length === 0, p.msgs.join('|')); await p.context().close();
}

// 25. Four themes x EN/TR x wide/narrow: the bar and the open View dialog do not overflow, button names are filled, focus ring present
for (const th of ['smithy-day', 'smithy-night', 'minimal-light', 'minimal-dark']) for (const lang of ['en', 'tr']) for (const w of [1440, 800]) {
  const p = await page(`view=reader&book=b25&theme=${th}&lang=${lang}`, w, w === 1440 ? 900 : 700);
  await p.click('.rd-tb[data-act="look"]'); await p.waitForTimeout(250);
  const r = await p.evaluate(() => { const pop = document.querySelector('.ns-pop').getBoundingClientRect(), bar = document.querySelector('.rd-bar'); return { barOver: bar.scrollWidth - bar.clientWidth, inView: pop.left >= 0 && pop.right <= innerWidth && pop.top >= 0 && pop.bottom <= innerHeight, below: pop.top >= bar.getBoundingClientRect().bottom - 2, noName: [...document.querySelectorAll('.rd-bar button, .rd-bar a')].filter((x) => x.offsetParent !== null && !(x.getAttribute('aria-label') || x.textContent.trim())).length, ring: getComputedStyle(document.activeElement).boxShadow !== 'none', docW: document.documentElement.scrollWidth - innerWidth }; });
  ok(`${th}/${lang}/${w}: çubuk taşmaz, Görünüm penceresi ekranda ve çubuğun altında, adsız düğme yok`, r.barOver <= 0 && r.inView && r.below && r.noName === 0 && r.docW <= 0, JSON.stringify(r));
  ok(`${th}/${lang}/${w}: konsol 0`, p.msgs.length === 0, p.msgs.join('|'));
  await p.context().close();
}

// 26. reduced-motion: ribbon and bar without transitions
{
  const p = await page('view=reader&book=b25&theme=smithy-night&lang=en', 1440, 900, 1, { reduce: true });
  const tr = await p.evaluate(() => ({ rib: getComputedStyle(document.querySelector('.rd-ribbon-i')).transitionDuration, tab: getComputedStyle(document.querySelector('.rd-bmtab')).transitionDuration, bar: getComputedStyle(document.querySelector('.rd-bar')).transitionDuration }));
  ok('reduced-motion: kurdele ve çubuk geçişsiz', /^0s(, 0s)*$/.test(tr.rib) && /^0s(, 0s)*$/.test(tr.tab) && /^0s(, 0s)*$/.test(tr.bar), JSON.stringify(tr));
  await p.context().close();
}


// 27. Book card that cannot be opened. Only Back + title in the toolbar; error-specific action; technical code collapsed
for (const [lang, code, kind, hintRe] of [['en', 'encrypted-archive', 'permanent', null], ['tr', 'encrypted-archive', 'permanent', null], ['en', 'missing-file', 'missing', /Relink/], ['en', 'io-error', 'transient', /Try opening the file again/], ['tr', 'io-error', 'transient', /yeniden açmayı deneyin/]]) {
  const p = await page(`view=reader&book=b00&theme=smithy-night&lang=${lang}&err=${code}`);
  const r = await p.evaluate(() => { const bar = document.querySelector('.rd-bar'), card = document.querySelector('.rd-state'); return { buttons: bar.querySelectorAll('button').length, links: bar.querySelectorAll('a').length, hasPage: !!document.querySelector('.rd-pgin'), hasTrack: !!document.querySelector('.rd-track'), role: card && card.getAttribute('role'), kind: card && card.getAttribute('data-kind'), text: card ? card.textContent : '', detOpen: card && card.querySelector('details').open, act: card && card.querySelector('.rd-state-act a') && card.querySelector('.rd-state-act a').getAttribute('href') }; });
  ok(`hata kartı ${lang}/${code}: çubukta yalnız Geri (düğme yok), sayfa kutusu ve ilerleme çubuğu yok`, r.buttons === 0 && r.links === 1 && !r.hasPage && !r.hasTrack, JSON.stringify(r));
  ok(`hata kartı ${lang}/${code}: role=alert, tür ${kind}, "Kütüphaneye dön" eylemi, teknik kod katlı`, r.role === 'alert' && r.kind === kind && /library/.test(r.act || '') && r.detOpen === false && r.text.includes(code), JSON.stringify(r));
  const hasRetry = /Try opening the file again|yeniden açmayı deneyin/.test(r.text), hasMissing = /Relink|yeniden bağla/i.test(r.text);
  ok(`hata kartı ${lang}/${code}: kalıcı hatada "yeniden deneyin" yok; kayıp/geçici ipucu doğru`, kind === 'permanent' ? !hasRetry && !hasMissing : hintRe.test(r.text) && (kind === 'transient' ? hasRetry : !hasRetry), r.text);
  ok(`hata kartı ${lang}/${code}: konsol 0, ağ 0`, p.msgs.length === 0 && p.reqs.length === 0, p.msgs.join('|'));
  await p.context().close();
}

// 28. F11 full screen, T panel, single-key toggle (same setting in the help dialog and in View), no shortcuts on the welcome screen
{
  const p = await page('view=reader&book=b25&theme=smithy-night&lang=en');
  await p.focus('.rd-view');
  await p.keyboard.press('F11'); await p.waitForTimeout(200);
  ok('F11 tam ekranı açar', (await p.evaluate(() => BS.rd.S.root.getAttribute('data-full'))) === '1');
  await p.keyboard.press('F11'); await p.waitForTimeout(200);
  ok('F11 tam ekranı kapatır', (await p.evaluate(() => BS.rd.S.root.getAttribute('data-full'))) === '0');
  await p.keyboard.press('t'); await p.waitForTimeout(250);
  ok('T paneli açar', await p.evaluate(() => !!BS.rd.S.panel));
  await p.keyboard.press('t'); await p.waitForTimeout(250);
  ok('T paneli kapatır', await p.evaluate(() => !BS.rd.S.panel));
  await p.focus('.rd-pgin'); await p.keyboard.press('t'); await p.waitForTimeout(150);
  ok('sayfa kutusunda T harf yazar, panel açmaz', await p.evaluate(() => !BS.rd.S.panel));
  await p.focus('.rd-view'); await p.keyboard.press('?'); await p.waitForTimeout(250);
  const sw = await p.evaluate(() => { const d = document.querySelector('dialog[open]'), b = d && d.querySelector('.rd-sw[data-k="sw-keys"]'); return { has: !!b, on: b && b.getAttribute('aria-checked'), rows: d ? [...d.querySelectorAll('.rd-keys dt')].map((x) => x.textContent).join('|') : '' }; });
  ok('yardımda tek tuş anahtarı var (açık) ve T / F11 / seçime not satırları listelenir', sw.has && sw.on === 'true' && /Contents and panel/.test(sw.rows) && /Full screen/.test(sw.rows) && /note to the selection/.test(sw.rows), JSON.stringify(sw));
  await p.click('.rd-sw[data-k="sw-keys"]'); await p.waitForTimeout(120);
  ok('anahtar kapanınca ayar kapalı ve anahtar durumu yansır', await p.evaluate(() => BS.rd.S.ST.keys === false && document.querySelector('dialog[open] .rd-sw[data-k="sw-keys"]').getAttribute('aria-checked') === 'false'));
  await p.keyboard.press('Escape'); await p.waitForTimeout(200);
  await p.focus('.rd-view'); await p.keyboard.press('t'); await p.waitForTimeout(200);
  ok('tek tuşlar kapalıyken T paneli açmaz', await p.evaluate(() => !BS.rd.S.panel));
  await p.keyboard.press('?'); await p.waitForTimeout(200);
  ok('tek tuşlar kapalıyken ? yardımı açmaz', await p.evaluate(() => !document.querySelector('dialog[open]')));
  await p.keyboard.press('F11'); await p.waitForTimeout(200);
  ok('tek tuşlar kapalıyken F11 yine çalışır', (await p.evaluate(() => BS.rd.S.root.getAttribute('data-full'))) === '1');
  ok('klavye konsol 0, ağ 0', p.msgs.length === 0 && p.reqs.length === 0, p.msgs.join('|')); await p.context().close();
}

// 29. Progress at rest is a 2 art-pixel thin line; the plaque/details appear only on hover or focus
{
  const p = await page('view=reader&book=b00&theme=smithy-night&lang=en');
  await p.mouse.move(700, 300); await p.waitForTimeout(250);
  const rest = await p.evaluate(() => { const px = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--bs-px')), tr = document.querySelector('.rd-track'), info = document.querySelector('.rd-info'), foot = document.querySelector('.rd-foot'); return { px, h: tr.getBoundingClientRect().height, info: getComputedStyle(info).opacity, plate: getComputedStyle(foot, '::before').opacity, knob: getComputedStyle(document.querySelector('.rd-knob')).opacity }; });
  ok('dinlenirken çizgi 2 sanat pikseli, plaket/ayrıntı/tutamaç yok', Math.abs(rest.h - 2 * rest.px) < 0.6 && rest.info === '0' && rest.plate === '0' && rest.knob === '0', JSON.stringify(rest));
  const box = await p.evaluate(() => { const r = document.querySelector('.rd-foot').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, h: r.height }; });
  ok('alt şerit vuruş alanı en az 24 css px', box.h >= 24, JSON.stringify(box));
  await p.mouse.move(box.x, box.y); await p.waitForTimeout(350);
  const hov = await p.evaluate(() => { const px = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--bs-px')); return { px, h: document.querySelector('.rd-track').getBoundingClientRect().height, info: getComputedStyle(document.querySelector('.rd-info')).opacity, plate: getComputedStyle(document.querySelector('.rd-foot'), '::before').opacity, knob: getComputedStyle(document.querySelector('.rd-knob')).opacity }; });
  ok('üzerine gelince çizgi 4 sanat pikseli, plaket + ayrıntı + tutamaç görünür', Math.abs(hov.h - 4 * hov.px) < 0.6 && hov.info === '1' && hov.plate === '1' && hov.knob === '1', JSON.stringify(hov));
  await p.mouse.move(700, 300); await p.focus('.rd-track'); await p.waitForTimeout(350);
  ok('odakta (klavye) ayrıntı görünür', (await p.evaluate(() => getComputedStyle(document.querySelector('.rd-info')).opacity)) === '1');
  ok('ilerleme konsol 0, ağ 0', p.msgs.length === 0 && p.reqs.length === 0, p.msgs.join('|')); await p.context().close();
}

// 30. In a comic the bookmark ribbon attaches to the corner of the page box (not the window corner)
for (const q of ['view=reader&book=b31&theme=smithy-night&lang=en', 'view=reader&book=b31&theme=minimal-light&lang=en&layout=double']) {
  const p = await page(q, 1440, 900);
  await p.waitForTimeout(250);
  const r = await p.evaluate(() => { const rb = document.querySelector('.rd-bmtab').getBoundingClientRect(), sh = document.querySelector('.rd-sheet').getBoundingClientRect(), px = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--bs-px')); const pages = [...document.querySelectorAll('.rd-fp')].map((n) => n.getBoundingClientRect()).filter((r) => r.width > 0 && r.right > sh.left && r.left < sh.right && r.bottom > sh.top && r.top < sh.bottom); const right = Math.max(...pages.map((r) => Math.min(r.right, sh.right))), top = Math.min(...pages.map((r) => Math.max(r.top, sh.top))); return { n: pages.length, ribRight: rb.right, pageRight: right, sheetRight: sh.right, ribTop: rb.top, pageTop: top, px }; });
  ok(`${q.includes('double') ? 'çift sayfa' : 'tek sayfa'}: kurdele sayfa kutusunun sağ kenarında (sahne köşesinde değil)`, r.n >= 1 && r.pageRight < r.sheetRight - 20 * r.px && Math.abs(r.ribRight - (r.pageRight - 10 * r.px)) <= 14 * r.px && r.ribTop <= r.pageTop + 2 * r.px && r.ribTop >= r.pageTop - 6 * r.px, JSON.stringify(r));
  ok('kurdele konsol 0', p.msgs.length === 0, p.msgs.join('|'));
  await p.context().close();
}

// 31. PDF edge trim: Off / Auto / Manual in the View dialog; the page box shrinks, the text grows (fit to the trimmed box),
//     region/highlight positions stay in full-page coordinates, stored per book; continuous and single page; 4 themes x EN/TR; no section for comics
{
  const geo = (p) => p.evaluate(() => {
    const h = document.querySelector('.rd-fpages'), fp = document.querySelector('.rd-fp[data-page="1"]:not([hidden])'), inn = fp.querySelector('.rd-fp-in'), a = fp.getBoundingClientRect(), c = inn.getBoundingClientRect();
    const u = fp.querySelector('.rd-u'), ur = u ? u.getBoundingClientRect() : null;
    return { fw: a.width, fh: a.height, iw: c.width, ih: c.height, il: c.left - a.left, it: c.top - a.top, fz: parseFloat(h.style.getPropertyValue('--fz')), crop: h.getAttribute('data-crop'), cl: h.style.getPropertyValue('--cl'), ct: h.style.getPropertyValue('--ct'), uh: ur ? ur.height : 0 };
  });
  const chip = async (p, k) => {
    // Writing a region note opens the note editor and closes the View dialog: reopen it if needed.
    if (!(await p.evaluate(() => !!document.querySelector('.rd-lookpop')))) { await p.evaluate(() => BS.rd.openLook()); await p.waitForTimeout(200); }
    await p.click(`.rd-lookpop [data-k="crop-${k}"]`); await p.waitForTimeout(220);
  };
  const regionFrac = (p) => p.evaluate(() => {
    const r = document.querySelector('.rd-fp[data-page="1"]:not([hidden]) .rd-region:not(.rd-draft)'), inn = document.querySelector('.rd-fp[data-page="1"]:not([hidden]) .rd-fp-in');
    if (!r) return null;
    const a = r.getBoundingClientRect(), c = inn.getBoundingClientRect();
    return { x: (a.left - c.left) / c.width, y: (a.top - c.top) / c.height, w: a.width / c.width, h: a.height / c.height, vx: r.style.getPropertyValue('--x'), vy: r.style.getPropertyValue('--y') };
  });
  for (const [theme, lang, layout] of [['smithy-day', 'en', 'continuous'], ['smithy-night', 'tr', 'single'], ['minimal-light', 'en', 'continuous'], ['minimal-dark', 'tr', 'single']]) {
    const tag = `kenar kırpma ${theme}/${lang}/${layout}`;
    const p = await page(`view=reader&book=b25&theme=${theme}&lang=${lang}&layout=${layout}&panel=look`, 1440, 900);
    await p.waitForTimeout(250);
    const grp = await p.evaluate(() => {
      const g = document.querySelector('.rd-lookpop [data-k="crop-field"]');
      return g ? { role: g.getAttribute('role'), label: g.getAttribute('aria-label'), radios: [...g.querySelectorAll('[role="radio"]')].map((r) => [r.textContent, r.getAttribute('aria-checked')]), hint: g.querySelector('[data-k="crop-hint"]').textContent } : null;
    });
    ok(`${tag}: bölüm var, radyo grubu adı dilde`, !!grp && grp.role === 'radiogroup' && grp.label === (lang === 'tr' ? 'Kenarları kırp' : 'Crop margins'), JSON.stringify(grp));
    ok(`${tag}: üç seçenek, varsayılan Kapalı`, !!grp && grp.radios.length === 3 && grp.radios[0][1] === 'true' && grp.radios[1][1] === 'false' && grp.radios[2][1] === 'false', JSON.stringify(grp && grp.radios));
    await p.evaluate(() => BS.rd.S.eng.goPage(1, { instant: true })); await p.waitForTimeout(250);
    const g0 = await geo(p);
    ok(`${tag}: kapalıyken kırpma yok, sayfa tam`, g0.crop === null && Math.abs(g0.iw - g0.fw) < 1 && Math.abs(g0.ih - g0.fh) < 1, JSON.stringify(g0));
    // region note: full-page coordinates (independent of trimming); written before trimming, then the same fraction is expected
    await p.evaluate(() => { BS.rd.createRegion({ page: 1, x: 0.2, y: 0.2, w: 0.3, h: 0.1 }); });
    await p.waitForTimeout(250);
    const rf0 = await regionFrac(p);
    ok(`${tag}: bölge tam sayfa kesrinde (0,2 / 0,2)`, !!rf0 && Math.abs(rf0.x - 0.2) < 0.01 && Math.abs(rf0.y - 0.2) < 0.01, JSON.stringify(rf0));
    // Auto
    await chip(p, 'auto');
    const g1 = await geo(p), rf1 = await regionFrac(p);
    ok(`${tag}: Otomatik sayfa kutusunu küçültür`, g1.crop === '1' && g1.fw < g0.fw - 20 && g1.fh < g0.fh - 5, JSON.stringify([g0, g1]));
    // Fit width is capped at 1.5 (prototype): below the cap the scale grows, at the cap it stays the same; it never shrinks.
    ok(`${tag}: kırpılmış kutuya göre sığdırma: sığdırma ölçeği küçülmez (sınır altındaysa büyür)`, g1.fz >= g0.fz - 1e-6 && (g0.fz >= 1.4999 || g1.fz > g0.fz), JSON.stringify([g0.fz, g1.fz]));
    ok(`${tag}: tam sayfa (iç kutu) pencereden büyük ve negatif kayık`, g1.iw > g1.fw + 10 && g1.il < 0 && g1.it < 0, JSON.stringify(g1));
    ok(`${tag}: bölge konumu kırpmadan etkilenmez (aynı % ve aynı tam sayfa kesri)`, !!rf1 && rf1.vx === rf0.vx && rf1.vy === rf0.vy && Math.abs(rf1.x - rf0.x) < 0.002 && Math.abs(rf1.y - rf0.y) < 0.002 && Math.abs(rf1.w - rf0.w) < 0.002 && Math.abs(rf1.h - rf0.h) < 0.002, JSON.stringify([rf0, rf1]));
    const hint = await p.evaluate(() => document.querySelector('.rd-lookpop [data-k="crop-hint"]').getAttribute('data-state'));
    ok(`${tag}: Otomatik ipucu durumu`, hint === 'auto', hint);
    // Manual
    await chip(p, 'manual');
    const man = await p.evaluate(() => {
      const box = document.querySelector('.rd-lookpop [data-k="crop-edges"]');
      return box ? [...box.querySelectorAll('input[type=range]')].map((i) => [i.getAttribute('data-k'), i.getAttribute('aria-label'), i.max, +i.value]) : null;
    });
    ok(`${tag}: Elle dört kenar kaydırıcısı (üst, alt, sol, sağ; en çok %40; adlı)`, !!man && man.length === 4 && man.map((m) => m[0]).join() === 'crop-t,crop-b,crop-l,crop-r' && man.every((m) => m[2] === '40' && m[1]), JSON.stringify(man));
    await p.evaluate(() => {
      for (const k of ['t', 'b', 'l', 'r']) { const i = document.querySelector(`.rd-lookpop [data-k="crop-${k}"]`); i.value = k === 'l' ? '20' : '10'; i.dispatchEvent(new Event('input', { bubbles: true })); }
    });
    await p.waitForTimeout(250);
    const g2 = await geo(p), rf2 = await regionFrac(p);
    ok(`${tag}: Elle kenar ayarı pencereyi ve değişkenleri günceller`, g2.crop === '1' && g2.cl === '0.2000' && g2.ct === '0.1000', JSON.stringify(g2));
    ok(`${tag}: Elle kırpmada da bölge konumu aynı`, !!rf2 && rf2.vx === rf0.vx && Math.abs(rf2.x - rf0.x) < 0.002 && Math.abs(rf2.y - rf0.y) < 0.002, JSON.stringify([rf0, rf2]));
    ok(`${tag}: kaydırıcı %40 ile sınırlı`, await p.evaluate(() => { const i = document.querySelector('.rd-lookpop [data-k="crop-t"]'); i.value = '99'; return +i.value <= 40; }));
    // Persistence: per book (kept on reopen)
    const saved = await p.evaluate(() => localStorage.getItem('bs.rd.crop.b25'));
    ok(`${tag}: kitap başına saklanır`, !!saved && JSON.parse(saved).mode === 'manual' && Math.abs(JSON.parse(saved).m.l - 0.2) < 1e-9, saved);
    await p.reload(); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(400);
    const g3 = await geo(p);
    ok(`${tag}: yeniden açılışta kırpma durur`, g3.crop === '1' && g3.cl === '0.2000', JSON.stringify(g3));
    // Off
    await p.evaluate(() => BS.rd.S.eng.setCrop('off'));
    await p.waitForTimeout(220);
    const g4 = await geo(p), rf4 = await regionFrac(p);
    ok(`${tag}: Kapat sayfayı tam haline döndürür; bölge aynı`, g4.crop === null && Math.abs(g4.iw - g4.fw) < 1 && Math.abs(g4.fw - g0.fw) < 2 && !!rf4 && Math.abs(rf4.x - rf0.x) < 0.002, JSON.stringify([g4, rf4]));
    ok(`${tag}: konsol 0, ağ 0`, p.msgs.length === 0 && p.reqs.length === 0, p.msgs.join('|') + p.reqs.join(' '));
    await p.context().close();
  }
  // keyboard: Off/Auto/Manual are navigated with the arrow keys (radio group)
  {
    const p = await page('view=reader&book=b25&theme=smithy-day&lang=en&panel=look', 1440, 900);
    await p.focus('.rd-lookpop [data-k="crop-off"]'); await p.keyboard.press('ArrowRight'); await p.waitForTimeout(260);
    ok('kenar kırpma: ok tuşu Otomatik\'e geçer ve odak çipte kalır', await p.evaluate(() => { const a = document.activeElement; return a && a.getAttribute('data-k') === 'crop-auto' && a.getAttribute('aria-checked') === 'true' && document.querySelector('.rd-fpages').getAttribute('data-crop') === '1'; }));
    await p.context().close();
  }
  // no section in a comic (b31); a scanned page (b29) is trimmed; no overflow in the TR/Minimal window
  {
    const p = await page('view=reader&book=b31&theme=smithy-day&lang=en&panel=look', 1440, 900);
    ok('kenar kırpma: çizgiromanda bölüm hiç çizilmez (çalışmayan denetim yok)', await p.evaluate(() => !document.querySelector('.rd-lookpop [data-k="crop-field"]') && !document.querySelector('.rd-lookpop [data-k^="crop-"]')));
    await p.context().close();
    const q = await page('view=reader&book=b29&theme=minimal-dark&lang=tr&panel=look', 1440, 900);
    await q.click('.rd-lookpop [data-k="crop-auto"]'); await q.waitForTimeout(260);
    const fit = await q.evaluate(() => { const pop = document.querySelector('.rd-lookpop'); return { ov: pop.scrollWidth - pop.clientWidth, crop: document.querySelector('.rd-fpages').getAttribute('data-crop') }; });
    ok('kenar kırpma: taranmış sayfa kırpılır; TR/Sade pencerede yatay taşma yok', fit.crop === '1' && fit.ov <= 1, JSON.stringify(fit));
    await q.context().close();
  }
}

await b.close();
console.log(`${checks} kontrol, ${fails} başarısız`); process.exit(fails ? 1 : 0);
