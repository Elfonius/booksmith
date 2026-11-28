// Browser test (Playwright chromium-headless-shell): URL combinations (0 console messages, 0 network), keyboard, search, sorting, language/theme switching.
// Run: node docs/design/north-star/tools/test-ui.mjs   (exit 1 = failure)
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
import { launchHeadless } from '../../../../scripts/lib/browser.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));

const base = pathToFileURL(path.join(here, '..', 'index.html')).href;
const b = await launchHeadless();
let fails = 0, checks = 0;
const ok = (name, cond, extra = '') => { checks++; if (!cond) { fails++; console.log('FAIL', name, extra); } };
async function page(query, W = 1440, H = 900, dsf = 1) {
  const ctx = await b.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: dsf, locale: 'en-US' });
  const p = await ctx.newPage(); p.msgs = []; p.reqs = [];
  p.on('console', (m) => { if (['error', 'warning'].includes(m.type())) p.msgs.push(m.type() + ': ' + m.text()); });
  p.on('pageerror', (e) => p.msgs.push('pageerror: ' + e.message));
  p.on('request', (r) => { if (!/^(file|data|blob):/.test(r.url())) p.reqs.push(r.url()); });
  await p.goto(base + '?' + query); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(200);
  return p;
}

// 1. URL combinations: 4 themes x 2 languages x all views (unregistered ones show a skeleton)
const views = ['library', 'reader', 'workshop', 'notes', 'notebook', 'collections', 'bookmarks', 'stats', 'settings', 'onboarding'];
for (const theme of ['smithy-day', 'smithy-night', 'minimal-light', 'minimal-dark']) for (const lang of ['en', 'tr']) for (const view of views) {
  for (const rt of (view === 'library' ? ['paper', 'lantern'] : ['paper'])) {
    const p = await page(`view=${view}&theme=${theme}&lang=${lang}&rt=${rt}`);
    const st = await p.evaluate(() => ({ t: document.documentElement.dataset.theme, l: document.documentElement.lang, rt: document.documentElement.dataset.readingTheme, v: document.documentElement.dataset.view, ready: document.documentElement.dataset.ready, nav: document.querySelectorAll('.ns-navlist a').length }));
    ok(`${view}/${theme}/${lang}/${rt} nitelikler`, st.t === theme && st.l === lang && st.rt === rt && st.v === view && st.ready === '1' && st.nav === 3, JSON.stringify(st));
    ok(`${view}/${theme}/${lang}/${rt} konsol 0`, p.msgs.length === 0, p.msgs.join(' | '));
    ok(`${view}/${theme}/${lang}/${rt} ağ 0`, p.reqs.length === 0, p.reqs.join(' '));
    /* Visible text scan: DOM nodes must not contain null/undefined/NaN/[object ] text (leaks such as append(null)) */
    const leak = await p.evaluate(() => { const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), out = []; let n; while ((n = w.nextNode())) { const e = n.parentElement; if (!e || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TEXTAREA)$/.test(e.tagName) || (e.checkVisibility && !e.checkVisibility())) continue; if (/(^|[^A-Za-z])(null|undefined|NaN)($|[^A-Za-z])|\[object /.test(n.data)) out.push(n.data.trim().slice(0, 60)); } return out; });
    ok(`${view}/${theme}/${lang}/${rt} görünür metinde null/undefined/NaN yok`, leak.length === 0, JSON.stringify(leak));
    await p.context().close();
  }
}
// default language: no lang + empty localStorage => en; a tr browser language is not selected automatically
{ const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, locale: 'tr-TR' }); const p = await ctx.newPage(); await p.goto(base + '?view=library'); await p.waitForTimeout(300);
  ok('varsayılan dil en (tarayıcı tr iken de)', (await p.evaluate(() => document.documentElement.lang)) === 'en');
  ok('tr tarayıcıda dil ipucu Kişiselleştir panelinde', (await (async () => { await p.click('.ns-pers'); return p.evaluate(() => !!document.querySelector('.ns-pnote')); })()));
  await ctx.close(); }

// 2. Library: search (Turkish folding), sorting, keyboard
{
  const p = await page('view=library&theme=smithy-night&lang=en');
  const count = () => p.evaluate(() => BS.libDebug.count());
  ok('33 kitap', (await count()) === 33, String(await count()));
  await p.keyboard.press('/'); ok('"/" aramaya odaklanır', await p.evaluate(() => document.activeElement.type === 'search'));
  for (const [q, want] of [['isik', 'Işık Avcıları'], ['ISIK', 'Işık Avcıları'], ['ışık', 'Işık Avcıları'], ['IŞIK', 'Işık Avcıları'], ['istanbul', 'İstanbul’da Bir Gece'], ['İSTANBUL', 'İstanbul’da Bir Gece'], ['cagla', 'Işık Avcıları'], ['sefiller', 'Sefiller']]) {
    await p.fill('.ns-search input', q); await p.waitForTimeout(150);
    const titles = await p.evaluate(() => [...document.querySelectorAll('.bk-title')].map((x) => x.textContent));
    ok(`arama "${q}" → ${want}`, titles.includes(want), titles.join(','));
  }
  await p.fill('.ns-search input', 'zzqx'); await p.waitForTimeout(150);
  ok('sonuç yok: yol gösterici boş durum', await p.evaluate(() => !!document.querySelector('.lib-invite') && document.querySelector('.lib-invite h2').textContent.includes('zzqx') && !!document.querySelector('.lib-invite button')));
  await p.keyboard.press('Escape'); await p.waitForTimeout(150);
  ok('Esc aramayı temizler', (await p.inputValue('.ns-search input')) === '' && (await count()) === 33);
  // sorting: by title = same as Intl.Collator('tr')
  await p.evaluate(() => BS.libDebug.setSort('title')); await p.evaluate(() => BS.libDebug.flush());
  const got = await p.evaluate(() => [...document.querySelectorAll('.bk-title')].map((x) => x.textContent));
  const want = [...got].sort(new Intl.Collator('tr').compare);
  ok('başlık sıralaması Türkçe alfabe', JSON.stringify(got) === JSON.stringify(want), got.slice(0, 8).join(' | '));
  // keyboard: roving tabindex
  const info = await p.evaluate(() => { const l = [...document.querySelectorAll('.bk-link')]; return { zero: l.filter((x) => x.tabIndex === 0).length, n: l.length }; });
  ok('roving tabindex: tam 1 durak', info.zero === 1, JSON.stringify(info));
  await p.evaluate(() => document.querySelector('.bk-link[tabindex="0"]').focus());
  const idOf = () => p.evaluate(() => document.activeElement.parentNode.dataset.id);
  await p.keyboard.press('Home'); const a0 = await idOf(); await p.keyboard.press('ArrowRight'); const a1 = await idOf(); await p.keyboard.press('ArrowDown'); const a2 = await idOf(); await p.keyboard.press('ArrowLeft'); await p.keyboard.press('ArrowUp'); const a3 = await idOf();
  ok('ok tuşları gezinir (→ ↓ ← ↑ başa döner)', a0 !== a1 && a1 !== a2 && a3 === a0, [a0, a1, a2, a3].join(','));
  await p.keyboard.press('End'); const last = await idOf(); ok('End son kitaba gider', last === await p.evaluate(() => [...document.querySelectorAll('.bk-link')].pop().parentNode.dataset.id));
  await p.keyboard.press('Home'); await p.keyboard.press('Enter'); await p.waitForTimeout(300);
  const nav = await p.evaluate(() => ({ v: document.documentElement.dataset.view, u: location.search }));
  ok('Enter kitabı açar (?view=reader&book=)', nav.v === 'reader' && /book=b\d+/.test(nav.u), JSON.stringify(nav));
  await p.context().close();
}

// 3. Filter: type and format separate; queue reordering
{
  const p = await page('view=library&theme=minimal-light&lang=en');
  await p.click('.lib-chips .ns-chip:nth-child(3)'); await p.waitForTimeout(100);
  const k = await p.evaluate(() => [...document.querySelectorAll('.bk')].map((x) => x.dataset.kind));
  ok('tür çipi: yalnız manga', k.length > 0 && k.every((x) => x === 'manga'), k.join());
  await p.click('.lib-chips .ns-chip:nth-child(1)');
  await p.click('.lib-menu-btn >> nth=0'); await p.click('.ns-menu-i[data-id="pdf"]'); await p.waitForTimeout(100);
  const f = await p.evaluate(() => [...document.querySelectorAll('.bk-c-fmt, .bk')].length);
  ok('biçim filtresi PDF çalışır', f > 0 && (await p.evaluate(() => BS.libDebug.count())) < 33);
  const before = await p.evaluate(() => [...document.querySelectorAll('.lq-i')].map((x) => x.dataset.id));
  await p.focus('.lq-i:nth-child(1) .lq-link'); await p.keyboard.press('Alt+ArrowRight');
  const after = await p.evaluate(() => [...document.querySelectorAll('.lq-i')].map((x) => x.dataset.id));
  ok('Sırada: Alt+→ kuyruğu yeniden sıralar', after[1] === before[0] && after[0] === before[1], before.join() + ' → ' + after.join());
  await p.context().close();
}

// 4. Language/theme switching (Personalize panel): <html lang>, labels, bs:change
{
  const p = await page('view=library&theme=smithy-day&lang=en');
  await p.evaluate(() => { window.__ev = []; document.addEventListener('bs:change', (e) => window.__ev.push(e.detail.changed.join())); });
  await p.click('.ns-pers'); await p.click('.ns-opt[data-v="tr"]'); await p.waitForTimeout(150);
  const s = await p.evaluate(() => ({ l: document.documentElement.lang, nav: document.querySelector('.ns-nav[data-nav="library"] .ns-lb').textContent, add: document.querySelector('.lib-add > span:last-child').textContent, ev: window.__ev }));
  ok('dil tr: <html lang>, menü, düğme', s.l === 'tr' && s.nav === 'Kütüphane' && s.add === 'Kitap ekle' && s.ev.includes('lang'), JSON.stringify(s));
  await p.click('.ns-opt[data-v="minimal-dark"]'); await p.waitForTimeout(250);
  const t = await p.evaluate(() => ({ th: document.documentElement.dataset.theme, st: document.documentElement.dataset.style, url: location.search, grid: document.querySelector('.lib').dataset.mode }));
  ok('tema değişimi + URL güncel + mod Sade ızgara', t.th === 'minimal-dark' && t.st === 'minimal' && /theme=minimal-dark/.test(t.url) && /lang=tr/.test(t.url) && t.grid === 'grid', JSON.stringify(t));
  await p.click('.ns-opt[data-v="lantern"]'); ok('okuma teması bağımsız', (await p.evaluate(() => document.documentElement.dataset.readingTheme)) === 'lantern' && (await p.evaluate(() => document.documentElement.dataset.theme)) === 'minimal-dark');
  await p.keyboard.press('Escape'); await p.waitForTimeout(100);
  ok('Esc paneli kapatır, odak Kişiselleştir düğmesine döner', await p.evaluate(() => !document.querySelector('.ns-pers-panel') && document.activeElement === document.querySelector('.ns-pers')));
  await p.context().close();
}
// 5. Opening a book + skeleton of an unregistered view
{
  const p = await page('view=library&theme=smithy-night&lang=en');
  await p.click('.bk[data-id="b02"] .bk-link'); await p.waitForTimeout(300);
  ok('tıklayınca ?view=reader&book=b02 (okuyucu kökü .rd-view)', await p.evaluate(() => location.search.includes('view=reader') && location.search.includes('book=b02') && !!document.querySelector('.rd-view') && !document.querySelector('.ns-todo')));
  await p.context().close();
}
// 6. Reading theme default (follows the app theme), persistence of an explicit choice, first launch, Settings link, toast action, keepOpen, menu focus
{
  const p = await page('view=library&theme=smithy-day&lang=en');
  const st = () => p.evaluate(() => ({ rt: document.documentElement.dataset.readingTheme, choice: BS.rtChoice, ls: localStorage.getItem('bs.rt'), url: location.search }));
  const pick = async (v) => { await p.click('.ns-pers'); await p.click(`.ns-pers-panel .ns-opt[data-v="${v}"]`); await p.keyboard.press('Escape'); await p.waitForTimeout(60); };
  let s = await st();
  ok('varsayılan okuma teması: smithy-day → sepia (izleniyor, rt yok)', s.rt === 'sepia' && s.choice === 'auto' && !/rt=/.test(s.url), JSON.stringify(s));
  await pick('smithy-night'); s = await st();
  ok('tema değişince izleyen okuma teması: smithy-night → lantern', s.rt === 'lantern' && s.choice === 'auto', JSON.stringify(s));
  await pick('minimal-light'); ok('minimal-light → paper', (await st()).rt === 'paper');
  await pick('minimal-dark'); ok('minimal-dark → dark', (await st()).rt === 'dark');
  await pick('smithy-day'); ok('smithy-day → sepia', (await st()).rt === 'sepia');
  await pick('eink'); s = await st();
  ok('açık seçim (eink) kalıcı: localStorage + URL, izleme kapanır', s.rt === 'eink' && s.choice === 'eink' && s.ls === 'eink' && /rt=eink/.test(s.url), JSON.stringify(s));
  await pick('minimal-dark'); s = await st();
  ok('açık seçim tema değişiminde korunur', s.rt === 'eink' && s.choice === 'eink', JSON.stringify(s));
  await pick('auto'); s = await st();
  ok('"Uygulama temasını izle" izlemeyi geri açar (minimal-dark → dark)', s.rt === 'dark' && s.choice === 'auto' && s.ls === 'auto' && !/rt=/.test(s.url), JSON.stringify(s));
  // Personalize panel -> "All settings": the settings view opens, the panel closes
  await p.goto(base + '?view=library&theme=smithy-night&lang=en'); await p.waitForTimeout(200);
  await p.click('.ns-pers'); await p.click('.ns-pfoot a'); await p.waitForTimeout(150);
  ok('Kişiselleştir → Tüm ayarlar: ?view=settings, panel kapanır', await p.evaluate(() => document.documentElement.dataset.view === 'settings' && !document.querySelector('.ns-pers-panel') && /view=settings/.test(location.search)));
  // Settings: Appearance cards, the default card is marked and labeled
  await p.goto(base + '?view=settings&theme=smithy-night&lang=en'); await p.waitForTimeout(200);
  const set = await p.evaluate(() => ({ auto: document.querySelector('.mi-rt[data-v="auto"]') && document.querySelector('.mi-rt[data-v="auto"]').getAttribute('aria-checked'), label: (document.querySelector('.mi-rt[data-v="auto"]') || {}).textContent, pers: document.querySelector('.ns-pers').getAttribute('aria-current'), n: document.querySelectorAll('.mi-rt').length }));
  ok('ayarlar: "Uygulama temasını izle (varsayılan)" kartı var ve seçili', set.auto === 'true' && /Match app theme/.test(set.label) && set.n === 6, JSON.stringify(set));
  ok('ayarlar: Kişiselleştir düğmesi aria-current=page', set.pers === 'page', JSON.stringify(set));
  await p.context().close();
}
{
  // An explicit rt URL parameter suppresses following; without rt the reader follows the theme value
  const a = await page('view=reader&book=b00&theme=smithy-night&lang=en');
  ok('okuyucu rt yokken smithy-night → lantern', await a.evaluate(() => document.documentElement.dataset.readingTheme === 'lantern')); await a.context().close();
  const c = await page('view=reader&book=b00&theme=smithy-night&lang=en&rt=paper');
  ok('açık ?rt=paper izlemeyi bastırır', await c.evaluate(() => document.documentElement.dataset.readingTheme === 'paper')); await c.context().close();
  // Duration: single source
  const d = await page('view=library&theme=smithy-day&lang=en');
  ok('süre tek kaynak: BS.misc.dur === BS.fmt.duration (EN "2 hr 25 min")', await d.evaluate(() => BS.misc.dur(145) === BS.fmt.duration(145) && BS.fmt.duration(145) === '2 hr 25 min'), await d.evaluate(() => BS.fmt.duration(145)));
  // Toast: plain notification background; the action button calls and closes
  const tz = await d.evaluate(() => { BS.ui.toast('Plain'); return getComputedStyle(document.querySelector('.ns-toast')).backgroundColor; });
  ok('toast zemini token (transparent değil)', tz !== 'rgba(0, 0, 0, 0)', tz);
  await d.evaluate(() => { document.querySelectorAll('.ns-toast').forEach((x) => x.remove()); window.__u = 0; BS.ui.toast('Deleted', { action: { label: 'Undo', onClick() { window.__u++; } } }); });
  await d.click('.ns-toast button'); await d.waitForTimeout(50);
  ok('toast eylem düğmesi çağrılır ve bildirimi kapatır', (await d.evaluate(() => window.__u)) === 1 && (await d.$$('.ns-toast')).length === 0);
  // keepOpen: the action does not close the dialog
  await d.evaluate(() => { window.__c = 0; BS.ui.dialog({ title: 'T', body: 'B', actions: [{ label: 'Keep', keepOpen: true, onClick() { window.__c++; } }, { label: 'Close' }] }); });
  await d.click('.ns-dialog-a button:nth-child(1)'); await d.waitForTimeout(50);
  ok('keepOpen: eylem sonrası diyalog açık kalır, onClick çalışır', (await d.evaluate(() => window.__c)) === 1 && (await d.evaluate(() => !!document.querySelector('dialog[open]'))));
  await d.click('.ns-dialog-a button:nth-child(2)'); await d.waitForTimeout(50);
  ok('varsayılan eylem diyaloğu kapatır', !(await d.evaluate(() => !!document.querySelector('dialog[open]'))));
  // Menu: if onPick opens a new popup, focus stays on it
  await d.evaluate(() => { var anchor = document.querySelector('.ns-pers'); BS.ui.menu(anchor, [{ items: [{ id: 'x', label: 'X' }] }], function () { BS.ui.popover({ anchor: anchor, content: BS.el('button.ns-btn', { type: 'button' }, 'inner'), label: 'P' }); }); });
  await d.click('.ns-menu-i'); await d.waitForTimeout(50);
  ok('menü onPick yeni açılır pencere açtıysa odak onda', await d.evaluate(() => !!document.activeElement.closest('.ns-pop')), await d.evaluate(() => document.activeElement.outerHTML.slice(0, 80)));
  await d.context().close();
}
{
  // First launch: no view + no bs.onboarded -> welcome; it does not open again once completed
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
  const p = await ctx.newPage(); p.msgs = []; p.on('pageerror', (e) => p.msgs.push('pageerror: ' + e.message));
  await p.goto(base + '?theme=smithy-night&lang=en'); await p.waitForTimeout(250);
  ok('view yokken ilk açılış: onboarding', await p.evaluate(() => document.documentElement.dataset.view === 'onboarding'));
  await p.click('.ob-skip'); await p.waitForTimeout(150);
  ok('onboarding atlanınca bs.onboarded=1', await p.evaluate(() => localStorage.getItem('bs.onboarded') === '1'));
  await p.goto(base + '?theme=smithy-night&lang=en'); await p.waitForTimeout(250);
  ok('onboarded sonrası view yok → kütüphane', await p.evaluate(() => document.documentElement.dataset.view === 'library'));
  ok('konsol 0 (ilk açılış akışı)', p.msgs.length === 0, p.msgs.join('|'));
  await ctx.close();
  // an explicit view parameter suppresses the first-launch rule (new, not onboarded)
  const q = await page('view=library&theme=smithy-night&lang=en');
  ok('açık ?view=library: onboarding yönlendirmesi yok', await q.evaluate(() => document.documentElement.dataset.view === 'library')); await q.context().close();
}

// 7. Pressed (active) state: chip background state-active; the primary button shifts 1 art pixel in Smithy, accent-active in Minimal
for (const theme of ['smithy-night', 'minimal-light']) {
  const p = await page(`view=library&theme=${theme}&lang=en`);
  const at = await p.evaluate(() => { const vis = [...document.querySelectorAll('.ns-chip')].find((e) => e.offsetParent !== null); if (!vis) return null; const r = vis.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, want: (() => { const i = document.createElement('i'); i.style.background = 'var(--bs-color-state-active)'; document.body.appendChild(i); const c = getComputedStyle(i).backgroundColor; i.remove(); return c; })() }; });
  if (at) {
    await p.mouse.move(at.x, at.y); await p.mouse.down();
    const got = await p.evaluate(() => getComputedStyle([...document.querySelectorAll('.ns-chip')].find((e) => e.offsetParent !== null)).backgroundColor);
    await p.mouse.up();
    ok(`${theme}: basılı çip zemini state-active`, got === at.want, `${got} ≠ ${at.want}`);
  } else ok(`${theme}: çip bulunur (basılı durum testi)`, false);
  await p.context().close();
}
{
  const p = await page('view=library&state=empty&theme=smithy-night&lang=en');
  const at = await p.evaluate(() => { const vis = [...document.querySelectorAll('.ns-btn-primary')].find((e) => e.offsetParent !== null); if (!vis) return null; const r = vis.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  if (at) {
    const before = await p.evaluate(() => getComputedStyle([...document.querySelectorAll('.ns-btn-primary')].find((e) => e.offsetParent !== null)).transform);
    await p.mouse.move(at.x, at.y); await p.mouse.down();
    const during = await p.evaluate(() => getComputedStyle([...document.querySelectorAll('.ns-btn-primary')].find((e) => e.offsetParent !== null)).transform);
    await p.mouse.up();
    ok('Demirhane birincil düğme basılınca kayar (transform ≠ none), bırakılınca döner', before === 'none' && during !== 'none' && (await p.evaluate(() => getComputedStyle([...document.querySelectorAll('.ns-btn-primary')].find((e) => e.offsetParent !== null)).transform)) === 'none', `${before} / ${during}`);
  } else ok('Demirhane birincil düğme bulunur (basılı durum testi)', false);
  await p.context().close();
}

// 8. Preview label: features that belong to a later slice (quote of the day, reader history/selection/note) are labeled, with TR and EN text
for (const [q, sel, en, tr] of [
  ['view=library&theme=smithy-night&lang=en', '.lib-quote .ns-pv', '1A-2 preview', null],
  ['view=library&theme=smithy-night&lang=tr', '.lib-quote .ns-pv', null, '1A-2 önizleme'],
  ['view=notes&theme=smithy-night&lang=en', '.nx-aside-card .ns-pv', '1A-2 preview', null],
  ['view=reader&book=b00&theme=smithy-night&lang=en', '.rd-info .ns-pv', '1A-2 preview', null],
  ['view=reader&book=b00&theme=smithy-night&lang=en', '.rd-sel .ns-pv', '1A-2 preview', null],
]) {
  const p = await page(q);
  const got = await p.evaluate((s) => { const e = document.querySelector(s); return e ? e.textContent : null; }, sel);
  const want = en || tr;
  ok(`1A-2 etiketi: ${sel} (${q.split('&')[0]} ${q.includes('lang=tr') ? 'TR' : 'EN'})`, got === want, `gelen ${got}`);
  await p.context().close();
}
// 9. Empty library art: the diorama scene fits the column at a WHOLE multiple -- visible art >= 80%, column fill
//    >= 90%, box width/height deviates <= 10% from the reported value; the invite card's hearth strip keeps its 150x60 width/height in four geometries.
{
  /** The scene's drawn rectangle (background-size/position), clipping ancestors, visible ratio and column fill. */
  const sceneFacts = () => {
    const px = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--bs-px')) || 2;
    const scene = document.querySelector('.lib-scene');
    if (!scene) return null;
    const box = scene.getBoundingClientRect();
    const st = getComputedStyle(scene);
    const sizeTokens = String(st.backgroundSize).trim().split(/\s+/);
    const posTokens = String(st.backgroundPosition).trim().split(/\s+/);
    const declared = /^(\d+)x(\d+)$/.exec(scene.getAttribute('data-art-size') ?? '');
    const nat = declared === null ? { w: box.width, h: box.height } : { w: Number(declared[1]) * px, h: Number(declared[2]) * px };
    const token = (t, base, natural) => (t === undefined || t === 'auto' ? natural : t.endsWith('%') ? (base * Number.parseFloat(t)) / 100 : Number.parseFloat(t));
    const w = token(sizeTokens[0], box.width, nat.w);
    const h = token(sizeTokens[1], box.height, nat.h);
    const KW = { left: '0%', top: '0%', center: '50%', right: '100%', bottom: '100%' };
    const offset = (t, areaDim, imgDim) => { const v = KW[t] ?? t; return v.endsWith('%') ? ((areaDim - imgDim) * Number.parseFloat(v)) / 100 : Number.parseFloat(v); };
    const image = { x: box.left + offset(posTokens[0], box.width, w), y: box.top + offset(posTokens[1], box.height, h), w, h };
    const clips = [image, { x: box.left, y: box.top, w: box.width, h: box.height }, { x: 0, y: 0, w: innerWidth, h: innerHeight }];
    for (let n = scene.parentElement; n !== null && n !== document.body; n = n.parentElement) {
      const s = getComputedStyle(n);
      const hard = (v) => v === 'hidden' || v === 'clip';
      if (!hard(s.overflowX) && !hard(s.overflowY)) continue;
      const r = n.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) clips.push({ x: r.left, y: r.top, w: r.width, h: r.height });
    }
    const inter = (a, b) => { const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y), r = Math.min(a.x + a.w, b.x + b.w), d = Math.min(a.y + a.h, b.y + b.h); return r > x && d > y ? { x, y, w: r - x, h: d - y } : null; };
    const areaOf = (r) => (r === null ? 0 : r.w * r.h);
    let visible = image;
    for (const clip of clips) { visible = inter(visible, clip); if (visible === null) break; }
    const columnBox = document.querySelector('.lib-diorama').getBoundingClientRect();
    const column = { x: columnBox.left, y: columnBox.top, w: columnBox.width, h: columnBox.height };
    return { fraction: visible === null ? 0 : areaOf(visible) / areaOf(image), fill: areaOf(inter(column, visible)) / areaOf(column), box, declared: nat, px };
  };
  for (const [label, W, H, dsf] of [['fhd100', 1920, 1080, 1], ['fhd125', 1536, 864, 1.25], ['mid720', 1280, 720, 1], ['win1200', 1200, 800, 1.25]]) {
    const p = await page('view=library&state=empty&theme=smithy-night&lang=en&drawer=open', W, H, dsf); // drawer open so scene is measured on screen
    // In an empty library there is NO hearth strip; the dashed "drop" area + "Add book" are visible, the strip/second scene is not drawn.
    const drop = await p.evaluate(() => { const z = document.querySelector('.lib-invite-empty .lib-drop'), b = document.querySelector('.lib-invite-empty .ns-btn-primary'), f = document.querySelector('.lib-invite-art[data-art="forge"]'); const vis = (e) => e !== null && e.offsetParent !== null && e.getBoundingClientRect().width > 0; return { zone: vis(z), add: vis(b), forge: f !== null, text: z === null ? '' : z.textContent }; });
    ok(`boş kütüphane/${label}: bırak alanı ve Kitap ekle görünür`, drop.zone && drop.add, JSON.stringify(drop));
    ok(`boş kütüphane/${label}: ocak şeridi kaldırıldı (çifte sahne yok)`, drop.forge === false);
    const facts = await p.evaluate(sceneFacts);
    // The diorama lives in the drawer at all window sizes (measured while open); fhd100 MUST be measured.
    ok(`boş kütüphane/${label}: diorama sahnesi çizilir`, facts !== null || label !== 'fhd100');
    if (facts !== null) {
      ok(`empty_diorama_visible_fraction_ge_80 (${label}): görünen sanat >= %80`, facts.fraction >= 0.8, `${(facts.fraction * 100).toFixed(1)}%`);
      ok(`empty_diorama_fills_column (${label}): sütun doluluğu >= %90`, facts.fill >= 0.9, `${(facts.fill * 100).toFixed(1)}%`);
      ok(`empty_diorama_box_aspect (${label}): kutu bildirilen en-boyda (±%10)`, Math.abs(facts.box.width / facts.box.height / (facts.declared.w / facts.declared.h) - 1) <= 0.1, `${facts.box.width.toFixed(0)}x${facts.box.height.toFixed(0)}`);
    }
    await p.context().close();
  }
  // Full library: the column scene fills the column, it is not squashed.
  const p = await page('view=library&theme=smithy-night&lang=en&drawer=open', 1920, 1080, 1);
  const filled = await p.evaluate(sceneFacts);
  ok('dolu kütüphane/fhd100: diorama sahnesi çizilir', filled !== null);
  if (filled !== null) {
    ok('dolu kütüphane: görünen sanat >= %80', filled.fraction >= 0.8, `${(filled.fraction * 100).toFixed(1)}%`);
    ok('dolu kütüphane: sütun doluluğu >= %90 (art-fill)', filled.fill >= 0.9, `${(filled.fill * 100).toFixed(1)}%`);
    ok('dolu kütüphane: kutu bildirilen en-boyda (±%10)', Math.abs(filled.box.width / filled.box.height / (filled.declared.w / filled.declared.h) - 1) <= 0.1);
  }
  await p.context().close();
}
// 10. An 8-item menu is fully visible at mid720 (1280x720@1); if the lamp does not fit it is hidden and
//     covers no item. Cloning lives in the harness (not a product hook); the decision is from the MEASURED height.
{
  const p = await page('view=library&theme=smithy-day&lang=en', 1280, 720, 1);
  const m = await p.evaluate(async () => {
    const list = document.querySelector('.ns-navlist'), side = document.querySelector('.ns-side');
    if (list === null || side === null || list.children.length === 0) return { setup: false };
    const last = list.lastElementChild;
    // This check exercises the lamp/menu decision logic: the sound slab (views/ambient.js, which is already hidden under its own height) is hidden here.
    const sound = document.querySelector('.ws-nav'), target = 8;
    if (sound !== null) sound.hidden = true;
    while (list.children.length < target) list.appendChild(last.cloneNode(true));
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const decor = document.querySelector('.ns-decor');
    const shown = decor !== null && decor.offsetParent !== null && decor.getBoundingClientRect().height > 0;
    const box = shown ? decor.getBoundingClientRect() : null;
    const items = [...list.querySelectorAll(':scope > li > a')];
    const hits = items.every((a) => { const r = a.getBoundingClientRect(); const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return hit !== null && (hit === a || a.contains(hit)); });
    const overlaps = box === null ? 0 : items.filter((a) => { const r = a.getBoundingClientRect(); return Math.min(r.right, box.right) - Math.max(r.left, box.left) > 1 && Math.min(r.bottom, box.bottom) - Math.max(r.top, box.top) > 1; }).length;
    return { setup: true, count: items.length, scrollHeight: list.scrollHeight, clientHeight: list.clientHeight, shown, overlaps, hits, dataDecor: side.getAttribute('data-decor') };
  });
  ok('nav_all_visible_at_mid_height: 8 öğe sığar ve tıklanabilir', m.setup && m.count === 8 && m.scrollHeight <= m.clientHeight + 1 && m.hits && m.overlaps === 0, JSON.stringify(m));
  ok('nav_all_visible_at_mid_height: lamba sığmazsa gizlenir', m.setup && m.shown === false && m.dataDecor === 'off', JSON.stringify(m));
  await p.context().close();
}
// 11. (matrix parity): when the list overflows the scrollbar is VISIBLE; an item outside the visible area
//     (its center not visible) is clipped/not painted, and the separator does not cover a visible
//     menu item. Cloning lives in the harness (not a product hook).
{
  const p = await page('view=library&theme=smithy-day&lang=en', 720, 450, 2);
  const m = await p.evaluate(async () => {
    const list = document.querySelector('.ns-navlist'), side = document.querySelector('.ns-side');
    if (list === null || side === null) return { setup: false };
    const last = list.lastElementChild;
    while (list.children.length < 8) list.appendChild(last.cloneNode(true));
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    let webkit = 'error';
    try { webkit = getComputedStyle(list, '::-webkit-scrollbar').display; } catch { webkit = 'error'; }
    const sepBox = document.querySelector('.ns-sep').getBoundingClientRect();
    const items = [...list.querySelectorAll(':scope > li')];
    const overlap = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
    const visible = items.filter((li) => li.getAttribute('data-clipped') !== 'true');
    const clipped = items.filter((li) => li.getAttribute('data-clipped') === 'true');
    return {
      setup: true,
      overflow: side.getAttribute('data-nav-overflow'),
      scrollbarWidth: getComputedStyle(list).scrollbarWidth,
      webkit,
      clipped: clipped.length,
      clippedHidden: clipped.every((li) => Number(getComputedStyle(li).opacity) === 0),
      visibleOverlap: visible.filter((li) => overlap(li.querySelector('a').getBoundingClientRect(), sepBox)).length,
    };
  });
  ok('nav overflow: kaydırma çubuğu görünür (scrollbar-width)', m.setup && m.scrollbarWidth !== 'none', JSON.stringify(m));
  ok('nav overflow: ::-webkit-scrollbar görünür', m.setup && m.webkit !== 'none' && m.webkit !== 'error', JSON.stringify(m));
  ok('nav overflow: dışarıda kalan öğe kırpılır ve boyanmaz', m.setup && m.overflow === 'on' && m.clipped > 0 && m.clippedHidden, JSON.stringify(m));
  ok('nav overflow: ayırıcı görünür menü öğesini örtmez', m.setup && m.visibleOverlap === 0, JSON.stringify(m));
  await p.context().close();
}
{
  const p = await page('view=library&theme=smithy-day&lang=en', 1280, 720, 1);
  const m = await p.evaluate(async () => {
    const list = document.querySelector('.ns-navlist'), side = document.querySelector('.ns-side');
    if (list === null || side === null) return { setup: false };
    const last = list.lastElementChild;
    while (list.children.length < 8) list.appendChild(last.cloneNode(true));
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    return { setup: true, overflow: side.getAttribute('data-nav-overflow'), clipped: list.querySelectorAll(':scope > li[data-clipped="true"]').length, scrollbarWidth: getComputedStyle(list).scrollbarWidth };
  });
  ok('nav fits at mid720: taşma yok, çubuk gizli, kırpık yok', m.setup && m.overflow === 'off' && m.clipped === 0 && m.scrollbarWidth === 'none', JSON.stringify(m));
  await p.context().close();
}
// 11. Information architecture: side menu Library · Room · Notebook (bottom button Settings = 4 permanent items); Room and Notebook have tabs; tab = its own address; old addresses go to the matching tab; "Back to reading" only when a book has been opened.
{
  const p = await page('view=library&theme=smithy-day&lang=en');
  const nav = await p.evaluate(() => [...document.querySelectorAll('.ns-navlist a')].map((a) => a.getAttribute('data-nav')));
  ok('menü: Kütüphane · Oda · Defter (+ Ayarlar alt düğmesi; Koleksiyonlar kütüphane içinde; Okumaya dön yok)', nav.join(',') === 'library,room,notebook', nav.join(','));
  ok('menü: Ayarlar alt düğmesi (Kişiselleştir) durur', (await p.$$('.ns-side .ns-pers')).length === 1);
  const noSound = await p.evaluate(() => document.querySelector('.ws-nav') === null && document.querySelectorAll('.ns-side [data-bs-ambient-control]').length === 0);
  ok('menü: kenar çubuğunda "Ses" levhası yok (S8)', noSound);
  // Ambient sound only in Room > Workshop (no sound bar under the library scene).
  const libBar = await p.evaluate(() => ({ scene: document.querySelector('.ws') !== null, bar: document.querySelectorAll('[data-bs-ambient-bar]').length }));
  ok('kütüphane: kış sahnesi var, altında ses çubuğu yok (S8)', libBar.scene && libBar.bar === 0, JSON.stringify(libBar));
  await p.context().close();
  const wk = await page('view=workshop&theme=smithy-day&lang=en');
  const wkBar = await wk.evaluate(() => document.querySelectorAll('[data-bs-ambient-bar]').length);
  ok('Oda > Atölye: ses çubuğu tek yerde var (S8)', wkBar === 1, String(wkBar));
  await wk.context().close();
}
for (const [view, key, tabs, sel] of [
  ['workshop', 'room', ['workshop', 'stats'], 'workshop'], ['stats', 'room', ['workshop', 'stats'], 'stats'],
  ['notes', 'notebook', ['notes', 'bookmarks', 'notebook'], 'notes'], ['bookmarks', 'notebook', ['notes', 'bookmarks', 'notebook'], 'bookmarks'], ['notebook', 'notebook', ['notes', 'bookmarks', 'notebook'], 'notebook'],
]) {
  for (const lang of ['en', 'tr']) {
    const p = await page(`view=${view}&theme=minimal-light&lang=${lang}`);
    const m = await p.evaluate(() => ({
      current: [...document.querySelectorAll('.ns-navlist a[aria-current="page"]')].map((a) => a.getAttribute('data-nav')),
      tabs: [...document.querySelectorAll('.ns-hub [role=tab]')].map((a) => a.getAttribute('data-tab')),
      selected: [...document.querySelectorAll('.ns-hub [role=tab][aria-selected="true"]')].map((a) => a.getAttribute('data-tab')),
      list: document.querySelectorAll('.ns-hub [role=tablist]').length,
      label: document.querySelector('.ns-hub [role=tablist]')?.getAttribute('aria-label') || '',
      texts: [...document.querySelectorAll('.ns-hub [role=tab]')].map((a) => a.textContent),
    }));
    ok(`${view}/${lang}: menüde ${key} etkin, sekme şeridi (${tabs.join(' · ')}) ve seçili sekme ${sel}`, m.current.join() === key && m.tabs.join() === tabs.join() && m.selected.join() === sel && m.list === 1 && m.label !== '' && m.texts.every((x) => x.trim() !== ''), JSON.stringify(m));
    ok(`${view}/${lang}: konsol 0, ağ 0`, p.msgs.length === 0 && p.reqs.length === 0, p.msgs.join(' | ') + p.reqs.join(' '));
    await p.context().close();
  }
}
{
  // Keyboard: Right arrow goes to the next tab (the address changes, focus stays on the new tab).
  const p = await page('view=notes&theme=minimal-light&lang=en');
  await p.focus('.ns-hub [data-tab="notes"]'); await p.keyboard.press('ArrowRight'); await p.waitForTimeout(200);
  const m = await p.evaluate(() => ({ v: document.documentElement.dataset.view, focus: document.activeElement.getAttribute('data-tab'), cur: document.querySelector('.ns-navlist a[aria-current="page"]')?.getAttribute('data-nav') }));
  ok('sekme klavyesi: Sağ ok Yer imleri sekmesine gider ve odağı taşır', m.v === 'bookmarks' && m.focus === 'bookmarks' && m.cur === 'notebook', JSON.stringify(m));
  await p.keyboard.press('End'); await p.waitForTimeout(200);
  ok('sekme klavyesi: End son sekmeye (Defter sayfaları) gider', (await p.evaluate(() => document.documentElement.dataset.view)) === 'notebook');
  await p.context().close();
}
{
  // After a book is opened the contextual "Reading" item enters the menu and carries the address that opens the book.
  const p = await page('view=reader&book=b01&theme=smithy-night&lang=tr');
  await p.evaluate(() => BS.go('library')); await p.waitForTimeout(300);
  const m = await p.evaluate(() => [...document.querySelectorAll('.ns-navlist a')].map((a) => a.getAttribute('data-nav') + '|' + a.getAttribute('href')));
  ok('menü: kitap açıldıysa 4. öğe Okuma (bağlamsal) kitabı açar', m.length === 4 && m[3].startsWith('reading|') && m[3].includes('view=reader') && m[3].includes('book=b01'), JSON.stringify(m));
  await p.context().close();
}
{
  // Workshop: no title and no item shelf; TR form of address "Usta".
  const p = await page('view=workshop&theme=smithy-night&lang=tr');
  const m = await p.evaluate(() => ({ greet: document.querySelector('.wk-greet')?.textContent || '', rank: document.querySelectorAll('.wk-rank, .wk-shelf, .wk-prop, .wk-props').length, forged: document.querySelectorAll('.wk-forged').length }));
  ok('Atölye: unvan/eşya rafı yok, selam "Usta" der, Dövüldü rafı kalır', m.rank === 0 && m.greet.includes('Usta') && m.forged === 1, JSON.stringify(m));
  const en = await page('view=workshop&theme=minimal-dark&lang=en');
  const e = await en.evaluate(() => document.querySelector('.wk-greet')?.textContent || '');
  ok('Atölye (EN): selam hitapsız', /^Welcome to your workshop.$/.test(e), e);
  await p.context().close(); await en.context().close();
}
{
  // Statistics: no average-session or reading-speed card.
  const p = await page('view=stats&theme=smithy-day&lang=en');
  const m = await p.evaluate(() => ({ tiles: document.querySelectorAll('.st-tile').length, text: document.querySelector('.st-tiles')?.textContent || '' }));
  ok('İstatistik: 3 kart (süre, bitirilen, en çok okunan); ortalama oturum/okuma hızı yok', m.tiles === 3 && !/Average session|reading speed|pages per hour/i.test(m.text), JSON.stringify(m));
  await p.context().close();
}
// 12. Shelves inside the library: picker menu, strip, shelf actions; no old collection screen in the side menu.
{
  const p = await page('view=library&theme=smithy-night&lang=en&collection=sea');
  const m = await p.evaluate(() => ({ strip: !document.querySelector('.lib-strip').hidden, name: document.querySelector('.lib-strip-name')?.textContent, sub: document.querySelector('.lib-strip-sub')?.textContent, btn: document.querySelector('.lib-shelves-btn')?.textContent, n: window.BS.libDebug.count(), actions: [...document.querySelectorAll('.lib-strip-a button')].map((b) => b.textContent), nav: [...document.querySelectorAll('.ns-navlist a')].map((a) => a.getAttribute('data-nav')) }));
  ok('raf: şerit görünür, ad + sayı, seçici basılı, 3 kitap', m.strip && m.name === 'Sea and voyages' && /3 books/.test(m.sub) && m.btn === 'Shelves' && m.n === 3, JSON.stringify(m));
  ok('raf: eylemler Rename / Delete shelf / Add to this shelf; menüde Koleksiyonlar yok', m.actions.join('|') === 'Rename|Delete shelf|Add to this shelf' && !m.nav.includes('collections'), JSON.stringify(m));
  await p.click('.lib-shelves-btn'); await p.waitForTimeout(150);
  const items = await p.evaluate(() => [...document.querySelectorAll('.ns-menu-i')].map((i) => i.textContent));
  ok('raf menüsü: Tüm kitaplar + 3 raf + Yeni raf…', items.length === 5 && items[0].startsWith('All books') && items[4].startsWith('New shelf'), JSON.stringify(items));
  await p.click('.ns-menu-i[data-id="all"]'); await p.waitForTimeout(150);
  ok('raf: "Tüm kitaplar" şeridi kapatır, 33 kitap döner', await p.evaluate(() => document.querySelector('.lib-strip').hidden && window.BS.libDebug.count() === 33 && new URLSearchParams(location.search).get('collection') === null));
  await p.click('.lib-shelves-btn'); await p.click('.ns-menu-i[data-id="new"]'); await p.waitForTimeout(200);
  await p.fill('dialog input', 'Summer trip'); await p.keyboard.press('Enter'); await p.waitForTimeout(250);
  const made = await p.evaluate(() => ({ name: document.querySelector('.lib-strip-name')?.textContent, empty: document.querySelector('.lib-invite h2')?.textContent, n: window.BS.libDebug.count() }));
  ok('raf: yeni raf oluşturulur, seçilir, boş durum yol gösterir', made.name === 'Summer trip' && made.empty === 'This shelf is empty' && made.n === 0, JSON.stringify(made));
  await p.click('.lib-strip-a .ns-btn-primary'); await p.waitForTimeout(150); await p.keyboard.press('Enter'); await p.waitForTimeout(250);
  ok('raf: Kitap ekle menüsünden kitap eklenir', (await p.evaluate(() => window.BS.libDebug.count())) === 1);
  await p.click('.lib-strip-a button >> nth=1'); await p.waitForTimeout(200);
  ok('raf: Sil şeridi kapatır ve Geri al bildirimi gelir', await p.evaluate(() => document.querySelector('.lib-strip').hidden && /Deleted Summer trip/.test(document.body.textContent)));
  ok('raf: konsol 0, ağ 0', p.msgs.length === 0 && p.reqs.length === 0, p.msgs.join(' | ') + p.reqs.join(' '));
  await p.context().close();
  for (const lang of ['en', 'tr']) for (const theme of ['smithy-day', 'smithy-night', 'minimal-light', 'minimal-dark']) {
    const q = await page(`view=library&theme=${theme}&lang=${lang}&collection=tr`);
    const r = await q.evaluate(() => ({ strip: !document.querySelector('.lib-strip').hidden, btn: document.querySelector('.lib-shelves-btn').textContent.trim(), n: window.BS.libDebug.count() }));
    ok(`raf ${theme}/${lang}: şerit + seçici + 5 kitap`, r.strip && r.btn !== '' && r.n === 5, JSON.stringify(r));
    ok(`raf ${theme}/${lang}: konsol 0, ağ 0`, q.msgs.length === 0 && q.reqs.length === 0, q.msgs.join(' | '));
    await q.context().close();
  }
  const none = await page('view=library&theme=minimal-light&lang=en&shelves=none&collection=first');
  ok('raf: hiç raf yok: seçici yalnız Tüm kitaplar + Yeni raf', await (async () => { await none.click('.lib-shelves-btn'); const t = await none.evaluate(() => [...document.querySelectorAll('.ns-menu-i')].map((i) => i.textContent)); return t.length === 2 && t[1].startsWith('New shelf'); })());
  await none.context().close();
  const legacy = await page('view=collections&theme=smithy-night&lang=en&c=sea');
  ok('NS tam raf yöneticisi (1B: akıllı raf/liste/kuyruk) adresle durur; ürün adresi kütüphaneye yönlenir (ADR-062)', (await legacy.evaluate(() => document.documentElement.dataset.view)) === 'collections');
  await legacy.context().close();
}
// 13. Comic series stack + Next volume: ?sr=1 adds sample series (the default 33 books do not change).
{
  const p = await page('view=library&theme=smithy-night&lang=en&sr=1&mode=grid');
  const m = await p.evaluate(() => ({ stacks: [...document.querySelectorAll('.bk[data-stack]')].map((s) => s.querySelector('.bk-title').textContent + '|' + s.querySelector('.bk-count').textContent + '|' + s.querySelector('.bk-author').textContent), unders: document.querySelectorAll('.bk[data-stack] .bk-under').length, n: window.BS.libDebug.count(), singles: document.querySelectorAll('.bk:not([data-stack])').length }));
  ok('seri: iki yığın (Fener Bekçisi 6 cilt, Gökyüzü Defteri 3 cilt), her yığında 2 alt kapak', m.stacks.length === 2 && m.stacks.some((x) => x === 'Fener Bekçisi|6|6 volumes') && m.stacks.some((x) => x === 'Gökyüzü Defteri|3|3 volumes') && m.unders === 4, JSON.stringify(m));
  ok('seri: 42 kitap, 33 tekil kart + 2 yığın (yığınlar tek kart)', m.n === 42 && m.singles === 33, JSON.stringify(m));
  const card = await p.evaluate(() => ({ h: document.querySelector('.lib-resume .lib-card-h')?.textContent, title: document.querySelector('.lib-resume .lr-title')?.textContent, meta: document.querySelector('.lib-resume .lr-meta')?.textContent, go: document.querySelector('.lib-resume .lr-go')?.textContent, next: !!document.querySelector('.lib-nextvol') }));
  ok('Sıradaki cilt: Cilt 3 bitti, kart "Next volume" + Cilt 4 + "Open"; baskı/sayaç dili yok', card.next && /NEXT VOLUME/i.test(card.h) && card.title === 'Fener Bekçisi Cilt 4' && /You finished Vol\. 3/.test(card.meta) && card.go === 'Open' && !/days|streak|goal|left to go/i.test(JSON.stringify(card)), JSON.stringify(card));
  await p.click('.bk[data-stack] >> nth=0 >> .bk-link'); await p.waitForTimeout(250);
  const open = await p.evaluate(() => ({ strip: document.querySelector('.lib-strip-name')?.textContent, sub: document.querySelector('.lib-strip-sub')?.textContent, vols: [...document.querySelectorAll('.bk .bk-vol')].map((v) => v.textContent), stacks: document.querySelectorAll('.bk[data-stack]').length, url: new URLSearchParams(location.search).get('series') }));
  ok('seri açık: şerit + okunan/toplam + ciltler sırayla 1..', /Fener|Gökyüzü/.test(open.strip) && open.stacks === 0 && open.vols.length >= 3 && open.vols[0] === '1' && open.url !== null, JSON.stringify(open));
  const back = await p.evaluate(async () => { document.querySelector('.lib-strip-back').click(); await new Promise((r) => setTimeout(r, 200)); return { stacks: document.querySelectorAll('.bk[data-stack]').length, focus: document.activeElement?.closest('.bk')?.getAttribute('data-stack') }; });
  ok('seri: "All books" yığınlara döner ve odak yığın kartına gelir', back.stacks === 2 && back.focus === '1', JSON.stringify(back));
  ok('seri: konsol 0, ağ 0', p.msgs.length === 0 && p.reqs.length === 0, p.msgs.join(' | ') + p.reqs.join(' '));
  await p.context().close();
  const d = await page('view=library&theme=minimal-light&lang=en&sr=1&series=fener-bekcisi&mode=list');
  const l = await d.evaluate(() => ({ name: document.querySelector('.lib-strip-name')?.textContent, sub: document.querySelector('.lib-strip-sub')?.textContent, vols: [...document.querySelectorAll('.bk .bk-vol')].map((v) => v.textContent).join(',') }));
  ok('seri (adres): ?series= doğrudan açar; liste modunda 6 cilt sırayla', l.name === 'Fener Bekçisi' && /3 of 6 volumes read/.test(l.sub) && l.vols === '1,2,3,4,5,6', JSON.stringify(l));
  await d.hover('.bk >> nth=0'); await d.click('.bk >> nth=0 >> .bk-more'); await d.waitForTimeout(150);
  const menu = await d.evaluate(() => [...document.querySelectorAll('.ns-menu-i')].map((i) => i.textContent));
  ok('seri: kart menüsünde "Series…" var', menu.some((x) => x.startsWith('Series')), JSON.stringify(menu));
  await d.click('.ns-menu-i[data-id="series"]'); await d.waitForTimeout(200);
  await d.click('dialog button >> text=Remove from series'); await d.waitForTimeout(300);
  const after = await d.evaluate(() => ({ vols: document.querySelectorAll('.bk .bk-vol').length, sub: document.querySelector('.lib-strip-sub')?.textContent }));
  ok('seri: "Seriden çıkar" cildi gruptan düşürür (5 cilt kalır)', after.vols === 5 && /of 5/.test(after.sub), JSON.stringify(after));
  ok('seri (adres): konsol 0, ağ 0', d.msgs.length === 0 && d.reqs.length === 0, d.msgs.join(' | ') + d.reqs.join(' '));
  await d.context().close();
  for (const lang of ['en', 'tr']) for (const theme of ['smithy-day', 'smithy-night', 'minimal-light', 'minimal-dark']) for (const mode of ['shelf', 'grid', 'list']) {
    if (mode === 'shelf' && theme.startsWith('minimal')) continue;
    const q = await page(`view=library&theme=${theme}&lang=${lang}&sr=1&mode=${mode}`);
    const r = await q.evaluate(() => ({ stacks: document.querySelectorAll('.bk[data-stack]').length, next: !!document.querySelector('.lib-nextvol') }));
    ok(`seri ${theme}/${lang}/${mode}: 2 yığın, Sıradaki cilt kartı`, r.stacks === 2 && r.next, JSON.stringify(r));
    ok(`seri ${theme}/${lang}/${mode}: konsol 0, ağ 0`, q.msgs.length === 0 && q.reqs.length === 0, q.msgs.join(' | ') + q.reqs.join(' '));
    await q.context().close();
  }
  const tr = await page('view=library&theme=smithy-night&lang=tr&sr=1&mode=shelf');
  const t = await tr.evaluate(() => ({ stack: document.querySelector('.bk[data-stack] .bk-author')?.textContent, h: document.querySelector('.lib-nextvol .lib-card-h')?.textContent, meta: document.querySelector('.lib-nextvol .lr-meta')?.textContent, go: document.querySelector('.lib-nextvol .lr-go')?.textContent }));
  ok('seri TR: "6 cilt", SIRADAKİ CİLT, "Bitirdiğin: Cilt 3", Aç', t.stack === '6 cilt' && /SIRADAKİ CİLT/.test(t.h) && /Bitirdiğin: Cilt 3/.test(t.meta) && t.go === 'Aç', JSON.stringify(t));
  await tr.context().close();
}

await b.close();
console.log(`${checks} kontrol, ${fails} başarısız`); process.exit(fails ? 1 : 0);
