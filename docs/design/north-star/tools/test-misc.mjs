// Browser test: Collections, Statistics, Settings, First launch (console 0, network 0, language/theme, flow, keyboard, accessible table).
// Run: node docs/design/north-star/tools/test-misc.mjs   (exit 1 = failure)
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
  await p.goto(base + '?' + query); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(250);
  return p;
}
const text = (p) => p.evaluate(() => document.body.innerText);

// 1. URL combinations: 4 themes × 2 languages × views/tabs/states → console 0, network 0
const combos = ['view=collections', 'view=collections&c=tower', 'view=collections&c=unfinished', 'view=collections&state=none', 'view=collections&state=empty', 'view=stats', 'view=stats&table=1', 'view=stats&state=empty', 'view=stats&state=loading',
  ...['appearance', 'language', 'reading', 'library', 'data', 'a11y', 'about'].map((t) => 'view=settings&tab=' + t), 'view=settings&tab=library&state=nofolders', 'view=settings&tab=data&state=error',
  'view=onboarding&step=1', 'view=onboarding&step=2', 'view=onboarding&step=3'];
for (const theme of ['smithy-day', 'smithy-night', 'minimal-light', 'minimal-dark']) for (const lang of ['en', 'tr']) for (const c of combos) {
  if (lang === 'tr' && theme !== 'smithy-night' && theme !== 'minimal-light' && !/tab=(reading|data)|view=stats$|c=tower/.test(c)) continue;
  const p = await page(`${c}&theme=${theme}&lang=${lang}`);
  const st = await p.evaluate(() => ({ r: document.documentElement.dataset.ready, t: document.documentElement.dataset.theme, n: document.querySelectorAll('.ns-todo').length }));
  ok(`${c}/${theme}/${lang} hazır, iskelet yok`, st.r === '1' && st.t === theme && st.n === 0, JSON.stringify(st));
  ok(`${c}/${theme}/${lang} konsol 0`, p.msgs.length === 0, p.msgs.join(' | '));
  ok(`${c}/${theme}/${lang} ağ 0`, p.reqs.length === 0, p.reqs.join(' '));
  await p.context().close();
}

// 2. Collections: selection, drag-and-drop, rename, rule editor, sorting, empty state
{
  const p = await page('view=collections&theme=smithy-night&lang=en&c=study');
  const state = () => p.evaluate(() => BS.miscDebug.col.state());
  let s = await state(); ok('9 koleksiyon/raf', s.cols.length === 9, JSON.stringify(s.cols.map((c) => c.id)));
  const n0 = s.cols.find((c) => c.id === 'sea').n;
  await p.dragAndDrop('.bk[data-id="b25"]', '.mi-ri[data-id="sea"]'); await p.waitForTimeout(150);
  s = await state(); ok('sürükle-bırak: kitap Sea koleksiyonuna eklendi', s.cols.find((c) => c.id === 'sea').n === n0 + 1);
  await p.click('.mi-ri[data-id="sea"]'); await p.click('.mi-d-rename'); await p.keyboard.type('Ocean reads'); await p.keyboard.press('Enter'); await p.waitForTimeout(100);
  ok('yeniden adlandır (Enter)', (await p.textContent('.mi-ri[data-id="sea"] .mi-ri-n')) === 'Ocean reads' && (await p.textContent('.mi-d-name')) === 'Ocean reads');
  await p.click('.mi-d-style'); await p.click('.mi-pick[aria-label="Purple"]'); await p.click('.mi-pick[aria-label="Flame"]');
  ok('renk + simge değişti', await p.evaluate(() => document.querySelector('.mi-ri[data-id="sea"]').dataset.color === 'purple'));
  await p.keyboard.press('Escape');
  await p.click('.mi-ri[data-id="unfinished"]'); const before = (await state()).cols.find((c) => c.id === 'unfinished').n;
  await p.click('.mi-d-rules'); await p.selectOption('dialog .mi-rule select >> nth=2', 'finished'); await p.waitForTimeout(100);
  ok('kural düzenleyici canlı sayı', /book/.test(await p.textContent('.mi-count')), await p.textContent('.mi-count'));
  await p.click('dialog .ns-btn-primary'); await p.waitForTimeout(100);
  ok('kural kaydı sayıyı değiştirdi', (await state()).cols.find((c) => c.id === 'unfinished').n !== before);
  await p.click('.mi-ri[data-id="tower"]'); const order = () => p.evaluate(() => [...document.querySelectorAll('.mi-oi')].map((x) => x.dataset.id));
  const o0 = await order(); await p.click('.mi-oi:nth-child(1) button[aria-label$="later"]'); const o1 = await order();
  ok('okuma listesi: düğmeyle sırala', o1[0] === o0[1] && o1[1] === o0[0], o0 + ' → ' + o1);
  await p.focus('.mi-oi:nth-child(2) .mi-ol-link'); await p.keyboard.press('Alt+ArrowUp'); const o2 = await order();
  ok('okuma listesi: Alt+↑', o2[0] === o0[0], o1 + ' → ' + o2);
  await p.dragAndDrop('.mi-oi:nth-child(1)', '.mi-oi:nth-child(3)'); const o3 = await order(); ok('okuma listesi: sürükleyerek sırala', o3.join() !== o2.join(), o3.join());
  await p.click('.mi-ri[data-id="queue"]'); ok('Sırada kuyruğu 5 kitap', (await order()).length === 5);
  await p.context().close();
  const q = await page('view=collections&theme=minimal-light&lang=en&state=none');
  ok('hiç koleksiyon yok: yol gösterici boş durum', (await text(q)).includes('Make your first shelf') && (await q.$$('.mi-empty button')).length === 1);
  await q.click('.mi-empty button'); await q.fill('dialog .mi-input', 'Trips'); await q.keyboard.press('Enter'); await q.waitForTimeout(150);
  ok('yeni koleksiyon oluştur', (await q.textContent('.mi-d-name')) === 'Trips' && (await text(q)).includes('This shelf is empty'));
  await q.context().close();
}

// 3. Statistics: heat map, accessible table, keyboard, no streak counter
{
  const p = await page('view=stats&theme=smithy-night&lang=en');
  ok('365 gün hücresi', (await p.evaluate(() => BS.miscDebug.stats.cells())) === 365);
  ok('grid + her hücrede tarih ve süre', await p.evaluate(() => { const g = document.querySelector('[role=grid]'); const c = g && g.querySelector('[data-date="2026-10-24"]'); return !!c && /2026/.test(c.getAttribute('aria-label')) && /reading/.test(c.getAttribute('aria-label')); }));
  ok('ekran okuyucu tabloları DOM\'da (aylık + haftalık)', (await p.evaluate(() => document.querySelectorAll('.ns-sr table.st-table tbody tr').length)) >= 24);
  const t = (await text(p)).toLowerCase(); ok('seri sayacı/suçluluk dili yok', !/streak|you missed|don.t break|keep it up|lost your/.test(t));
  await p.evaluate(() => document.querySelector('.hm-c[tabindex="0"]').focus()); const d0 = await p.evaluate(() => document.activeElement.dataset.date);
  await p.keyboard.press('ArrowLeft'); const d1 = await p.evaluate(() => document.activeElement.dataset.date); await p.keyboard.press('ArrowDown'); const d2 = await p.evaluate(() => document.activeElement.dataset.date);
  ok('ok tuşları günler arası gezinir (roving)', d0 !== d1 && d1 !== d2 && (await p.evaluate(() => document.querySelectorAll('.hm-c[tabindex="0"]').length)) === 1, [d0, d1, d2].join());
  ok('odakta ipucu (tarih)', await p.evaluate(() => !!document.querySelector('.ns-tooltip')));
  await p.click('.st-tgl'); await p.waitForTimeout(150);
  ok('tablo olarak göster: görünür tablolar, ısı haritası yok', await p.evaluate(() => document.querySelectorAll('.st-card > table.st-table').length === 2 && !document.querySelector('.hm-weeks')));
  const e = await page('view=stats&theme=minimal-dark&lang=en&state=empty'); ok('veri yok: yol gösterici boş durum + soluk tek satır (365 boş hücre yok, denetim Q6)', (await text(e)).includes('embers will glow') && (await e.$$('.hm-weeks .hm-c')).length === 0 && (await e.$$('.st-heat-quiet')).length === 1);
  await p.context().close(); await e.context().close();
}

// 4. Settings: tabs + keyboard, turning off shortcuts (WCAG 2.1.4), language/theme instantly, data/network text, error state
{
  const p = await page('view=settings&theme=smithy-night&lang=en');
  ok('8 sekme (Yapay zekâ eklendi, 2026-10-29), tablist', (await p.$$('[role=tab]')).length === 8 && (await p.$$('[role=tablist]')).length === 1);
  await p.focus('.se-tab[aria-selected=true]'); await p.keyboard.press('ArrowDown'); await p.keyboard.press('ArrowDown');
  ok('ok tuşları sekme değiştirir (Reading)', (await p.evaluate(() => BS.miscDebug.settings.tab())) === 'reading');
  ok('okuma sekmesi: sayfa düzeni (tek sayfa / sürekli kaydırma) ve fare tekerleği satırları, varsayılanlar (ürün Ayarlar ile aynı)', await p.evaluate(() => BS.prefs.get('readMode') === 'scroll' && BS.prefs.get('readWheel') === 'scroll' && !!document.querySelector('[data-fk="mode-paged"]') && document.querySelector('[data-fk="mode-paged"]').textContent === 'Single page' && document.querySelector('[data-fk="mode-scroll"]').textContent === 'Continuous scroll' && !!document.querySelector('[data-fk="wheel-zoom"]')));
  await p.click('[data-fk="wheel-zoom"]'); ok('fare tekerleği: Zoom seçilir ve kaydedilir', await p.evaluate(() => BS.prefs.get('readWheel') === 'zoom' && localStorage.getItem('bs.set.readWheel') === 'zoom'));
  ok('1–5/N kısayolu varsayılan AÇIK', await p.evaluate(() => BS.prefs.get('accel') === true));
  await p.click('[data-fk=accel]'); ok('kısayolu kapat: aria-checked=false + tercih kaydı', (await p.getAttribute('[data-fk=accel]', 'aria-checked')) === 'false' && (await p.evaluate(() => BS.prefs.get('accel') === false && localStorage.getItem('bs.set.accel') === '0')));
  ok('kısayol tablosu + ambiyans varsayılan kapalı', (await p.$$('.se-table tbody tr')).length === 12 && (await p.evaluate(() => BS.prefs.get('ambience'))) === 'off');
  await p.click('#se-tab-appearance'); await p.click('.mi-theme[data-v="minimal-dark"]'); await p.waitForTimeout(150);
  ok('tema anında: html + kabuk + URL', await p.evaluate(() => document.documentElement.dataset.theme === 'minimal-dark' && /theme=minimal-dark/.test(location.search) && document.querySelector('.mi-theme[aria-checked=true]').dataset.v === 'minimal-dark'));
  await p.click('.mi-rt[data-v="lantern"]'); ok('okuma teması canlı', await p.evaluate(() => document.documentElement.dataset.readingTheme === 'lantern'));
  await p.click('#se-tab-language'); await p.click('.mi-lang[data-v="tr"]'); await p.waitForTimeout(150);
  const tr = await p.evaluate(() => ({ l: document.documentElement.lang, tab: document.querySelector('.se-tab[aria-selected=true] span').textContent, nav: document.querySelector('.ns-nav[data-nav=library] .ns-lb').textContent, sel: document.querySelector('.se-title').textContent }));
  ok('dil tr anında: html lang + sekme + kabuk', tr.l === 'tr' && tr.tab === 'Dil' && tr.nav === 'Kütüphane' && tr.sel === 'Dil', JSON.stringify(tr));
  ok('Intl örneği (tr ondalık virgül)', /1\.234\.567,89/.test(await text(p)));
  await p.click('.mi-lang[data-v="en"]'); await p.click('#se-tab-data'); const dt = await text(p);
  ok('veri konumu nötr: %APPDATA%\\BookSmith ve %LOCALAPPDATA%\\BookSmith', dt.includes('%APPDATA%\\BookSmith') && dt.includes('%LOCALAPPDATA%\\BookSmith') && !/Users|Desktop/.test(dt));
  ok('ağ açıklaması + WebView2 dürüst notu', dt.includes('BookSmith makes no network requests by itself.') && /WebView2 component, which draws BookSmith.s window, may contact Microsoft services on its own/.test(dt));
  ok('güncelleme denetimi varsayılan KAPALI ve görünür', (await p.getAttribute('[data-fk=upd]', 'aria-checked')) === 'false');
  await p.click('#se-tab-library'); ok('erişilemeyen klasör: uyarı + yönlendirme', await p.evaluate(() => { const f = document.querySelector('.se-folder[data-status=missing]'); return !!f && /Locate folder/.test(f.textContent) && /safe/.test(f.textContent); }));
  await p.click('.se-folder:first-child button:has-text("Remove")'); await p.click('dialog .ns-btn-primary'); await p.waitForTimeout(100);
  ok('klasör kaldır (onaylı)', (await p.$$('.se-folder')).length === 2);
  await p.click('#se-tab-a11y'); await p.click('.mi-opt[data-v="reduce"]'); await p.click('[data-fk=contrast]'); await p.click('.mi-opt[data-v="130"]');
  ok('erişilebilirlik tercihleri uygulanır (hareket, karşıtlık, yazı ölçeği)', await p.evaluate(() => document.documentElement.dataset.motion === 'reduce' && document.documentElement.dataset.contrast === 'high' && document.documentElement.style.getPropertyValue('--bs-font-size-ui') === '18.2px'));
  await p.context().close();
  const e = await page('view=settings&tab=data&state=error&theme=minimal-light&lang=en');
  ok('ayar kaydı başarısız: alert + yeniden dene', await e.evaluate(() => !!document.querySelector('.se-banner [role=alert]')));
  await e.click('.se-banner button:has-text("Try again")'); ok('yeniden dene bannerı kaldırır', await e.evaluate(() => !document.querySelector('.se-banner [role=alert]')));
  await e.context().close();
}

// 5. First launch: 3 steps (welcome, theme + language, first book), skip, Esc
{
  const p = await page('view=onboarding&theme=smithy-day&lang=en');
  ok('varsayılan dil English + adım 1', (await p.evaluate(() => document.documentElement.lang)) === 'en' && (await p.evaluate(() => BS.miscDebug.onb.step())) === 1);
  ok('kenar çubuğu gizli (bare)', await p.evaluate(() => getComputedStyle(document.querySelector('.ns-side')).display === 'none'));
  ok('adım 1: karşılama başlığı + kış sahnesi (Demirhane) + role=dialog aria-modal', (await p.textContent('.ob-h')) === 'Welcome to your workshop' && await p.evaluate(() => !!document.querySelector('.ob-scene[role=img]') && document.querySelector('.ob-card').getAttribute('aria-modal') === 'true'));
  await p.click('.ob-next'); ok('adım 2 (odak başlıkta)', (await p.evaluate(() => BS.miscDebug.onb.step())) === 2 && (await p.evaluate(() => document.activeElement.className.includes('ob-h'))));
  await p.click('.mi-lang[data-v="tr"]'); await p.waitForTimeout(120); ok('adım 2: dil anında (tr)', (await p.textContent('.ob-h')) === 'Kendine göre ayarla');
  await p.click('.mi-lang[data-v="en"]'); await p.click('.mi-theme[data-v="smithy-night"]'); await p.waitForTimeout(150);
  ok('adım 2: tema anında', (await p.evaluate(() => document.documentElement.dataset.theme)) === 'smithy-night');
  ok('adım 2: 4 tema + 2 dil', (await p.$$('.mi-theme')).length === 4 && (await p.$$('.mi-lang')).length === 2);
  await p.click('.ob-next'); ok('adım 3: Kitap ekle + sürükle-bırak ipucu + gizlilik cümlesi', !!(await p.$('.ob-addbook')) && /drag a file here/i.test(await text(p)) && /no network requests/.test(await text(p)));
  await p.click('.ob-addbook'); await p.waitForTimeout(300); ok('Add a book → library', (await p.evaluate(() => document.documentElement.dataset.view)) === 'library');
  const s = await page('view=onboarding&theme=minimal-light&lang=en&step=2'); await s.click('.ob-skip'); await s.waitForTimeout(250);
  ok('atlanabilir (Skip)', (await s.evaluate(() => document.documentElement.dataset.view)) === 'library');
  const e = await page('view=onboarding&theme=minimal-dark&lang=en&step=3'); await e.keyboard.press('Escape'); await e.waitForTimeout(250);
  ok('Esc = atla', (await e.evaluate(() => document.documentElement.dataset.view)) === 'library');
  await p.context().close(); await s.context().close(); await e.context().close();
}
// 6. Select: ThemedSelect states — 4 themes × EN/TR (closed, open, hover, selected, focused, disabled)
{
  const THEMES = ['smithy-day', 'smithy-night', 'minimal-light', 'minimal-dark'];
  const LABELS = { en: 'Zoom preset', tr: 'Yakınlaştırma ön ayarı' };
  const selectedBgs = new Set();
  for (const theme of THEMES) for (const lang of ['en', 'tr']) {
    const p = await page(`view=reader&book=b25&panel=look&theme=${theme}&lang=${lang}`);
    await p.waitForSelector('.rd-tsel-t', { timeout: 8000 });
    const closed = await p.evaluate(() => {
      const t = document.querySelector('.rd-tsel-t');
      return { h: t.getAttribute('aria-haspopup'), e: t.getAttribute('aria-expanded'), list: document.querySelectorAll('[role=listbox]').length, v: t.textContent, d: t.disabled };
    });
    ok(`${theme}/${lang} seçici kapalı`, closed.h === 'listbox' && closed.e === 'false' && closed.list === 0 && closed.d === false, JSON.stringify(closed));
    ok(`${theme}/${lang} seçici değeri yerelleşti`, (lang === 'tr' ? /^%\d+$/ : /^\d+%$/).test(closed.v), closed.v);
    await p.focus('.rd-tsel-t'); await p.keyboard.press('Shift+Tab'); await p.keyboard.press('Tab');
    const focus = await p.evaluate(() => { const t = document.querySelector('.rd-tsel-t'); return { f: document.activeElement === t, vis: t.matches(':focus-visible'), ring: getComputedStyle(t).boxShadow }; });
    ok(`${theme}/${lang} seçici odaklı (halka)`, focus.f && focus.vis && focus.ring !== 'none', JSON.stringify(focus));
    await p.keyboard.press('Enter'); await p.waitForTimeout(150);
    const open = await p.evaluate(() => {
      const t = document.querySelector('.rd-tsel-t'), list = document.querySelector('.rd-tsel-list[role=listbox]');
      const opts = list ? [...list.querySelectorAll('[role=option]')] : [];
      const sel = opts.find((o) => o.getAttribute('aria-selected') === 'true') || null;
      const check = sel ? sel.querySelector('.rd-tsel-check') : null;
      return { list: !!list, n: opts.length, selected: opts.filter((o) => o.getAttribute('aria-selected') === 'true').length,
        label: list ? list.getAttribute('aria-label') : '', focusSel: sel === document.activeElement,
        check: check ? getComputedStyle(check).visibility !== 'hidden' : false,
        expanded: t.getAttribute('aria-expanded'), controls: t.getAttribute('aria-controls'), id: list ? list.id : '', bg: sel ? getComputedStyle(sel).backgroundColor : '' };
    });
    ok(`${theme}/${lang} seçici açık: roller + seçili + check`,
      open.list && open.n >= 3 && open.selected === 1 && open.focusSel && open.check && open.expanded === 'true' && open.controls === open.id && open.label === LABELS[lang], JSON.stringify(open));
    selectedBgs.add(open.bg);
    const idx = await p.evaluate(() => [...document.querySelectorAll('.rd-tsel-o')].findIndex((o) => o.getAttribute('aria-selected') === 'true'));
    const hov = (idx + 1) % open.n;
    await p.locator('.rd-tsel-o').nth(hov).hover(); await p.waitForTimeout(80);
    const hover = await p.evaluate((i) => {
      const opts = [...document.querySelectorAll('.rd-tsel-o')];
      const sel = opts.find((o) => o.getAttribute('aria-selected') === 'true');
      const plain = opts.find((o, j) => j !== i && o.getAttribute('aria-selected') !== 'true');
      return { sel: sel ? getComputedStyle(sel).backgroundColor : '', hov: getComputedStyle(opts[i]).backgroundColor, plain: plain ? getComputedStyle(plain).backgroundColor : '' };
    }, hov);
    ok(`${theme}/${lang} seçili ve hover ayrı zemin`, hover.sel !== hover.hov && hover.hov !== hover.plain && hover.sel !== 'rgba(0, 0, 0, 0)', JSON.stringify(hover));
    await p.keyboard.press('Escape'); await p.waitForTimeout(120);
    const after = await p.evaluate(() => { const t = document.querySelector('.rd-tsel-t'); return { list: document.querySelectorAll('[role=listbox]').length, e: t.getAttribute('aria-expanded'), f: document.activeElement === t }; });
    ok(`${theme}/${lang} Esc kapatır, odak tetikleyicide`, after.list === 0 && after.e === 'false' && after.f, JSON.stringify(after));
    ok(`${theme}/${lang} seçici konsol 0 / ağ 0`, p.msgs.length === 0 && p.reqs.length === 0, p.msgs.join(' | ') + p.reqs.join(' '));
    await p.context().close();

    const d = await page(`view=reader&book=b25&panel=look&zoomlist=disabled&theme=${theme}&lang=${lang}`);
    await d.waitForSelector('.rd-tsel-t', { timeout: 8000 });
    const dis = await d.evaluate(() => { const t = document.querySelector('.rd-tsel-t'); t.click(); return { d: t.disabled, e: t.getAttribute('aria-expanded'), list: document.querySelectorAll('[role=listbox]').length }; });
    await d.waitForTimeout(80);
    const disList = await d.evaluate(() => document.querySelectorAll('[role=listbox]').length);
    ok(`${theme}/${lang} seçici devre dışı`, dis.d && dis.e === 'false' && dis.list === 0 && disList === 0, JSON.stringify({ dis, disList }));
    ok(`${theme}/${lang} devre dışı konsol 0 / ağ 0`, d.msgs.length === 0 && d.reqs.length === 0, d.msgs.join(' | ') + d.reqs.join(' '));
    await d.context().close();
  }
  ok('dört temanın seçili zeminleri ayrı', selectedBgs.size === 4, [...selectedBgs].join(' '));
}
// 9. Notebook pages: book page + chapter headings, journal (no print language), a "Similar marks" strip (nothing if no results), mirror row
{
  const NB = ['view=notebook&section=books&page=b00&mark=e01', 'view=notebook&section=books', 'view=notebook&section=journal', 'view=notebook&section=linked', 'view=notebook&state=empty', 'view=notebook&section=journal&state=empty', 'view=settings&tab=reading'];
  for (const theme of ['smithy-day', 'smithy-night', 'minimal-light', 'minimal-dark']) for (const lang of ['en', 'tr']) for (const c of NB) {
    const p = await page(`${c}&theme=${theme}&lang=${lang}`);
    const st = await p.evaluate(() => ({ r: document.documentElement.dataset.ready, n: document.querySelectorAll('.ns-todo').length }));
    ok(`defter ${c}/${theme}/${lang} hazır`, st.r === '1' && st.n === 0, JSON.stringify(st));
    ok(`defter ${c}/${theme}/${lang} konsol 0 / ağ 0`, p.msgs.length === 0 && p.reqs.length === 0, p.msgs.join(' | ') + p.reqs.join(' '));
    await p.context().close();
  }
  const p = await page('view=notebook&section=books&page=b00&mark=e01&theme=smithy-night&lang=tr');
  const ech = await p.evaluate(() => ({ rows: document.querySelectorAll('.nbh-echo-item').length, h: (document.querySelector('.nbh-echo-h') || {}).textContent, sel: document.querySelectorAll('.nbh-mark[data-sel]').length, groups: [...document.querySelectorAll('.nbh-gh')].map((n) => n.textContent) }));
  ok('benzer işaretler: seçili işaretin altında 1-3 satır, başlık "Benzer işaretler"', ech.rows >= 1 && ech.rows <= 3 && ech.h === 'Benzer işaretler' && ech.sel === 1, JSON.stringify(ech));
  ok('kitap sayfası sayfa başlıkları sıralı ("Sayfa N")', ech.groups.length >= 1 && ech.groups.every((g) => /^Sayfa \d+$/.test(g)), JSON.stringify(ech.groups));
  await p.click('.nbh-echo-no'); await p.waitForTimeout(60);
  ok('ilgisiz düğmesi satırı kaldırır', (await p.evaluate(() => document.querySelectorAll('.nbh-echo-item').length)) === ech.rows - 1);
  const q = await page('view=notebook&section=books&page=b02&mark=h01&theme=smithy-night&lang=en');
  ok('sonuç yoksa şerit hiç çizilmez (boş başlık yok)', (await q.evaluate(() => ({ s: document.querySelectorAll('.nbh-mark[data-sel]').length, e: document.querySelectorAll('.nbh-echo').length }))).e === 0);
  const j = await page('view=notebook&section=journal&theme=minimal-light&lang=en'); const jt = await text(j);
  ok('günlük: gün satırları var, hedef/seri/yüzde ifadesi ve "0 min" yok', /min/.test(jt) && !/goal|streak|percent|target|%|\b0 min\b/i.test(jt), jt.slice(0, 200));
  const jt2 = await text(await page('view=notebook&section=journal&theme=minimal-light&lang=tr'));
  ok('günlük TR: hedef/seri/yüzde ifadesi yok', !/hedef|seri\b|yüzde|%/i.test(jt2));
  const e = await page('view=notebook&state=empty&theme=smithy-night&lang=tr');
  ok('boş durum Çırak olmadan anlamlı', /kendiliğinden sayfalara dönüşür/.test(await text(e)));
  const s = await page('view=settings&tab=reading&theme=smithy-night&lang=en');
  const m0 = await s.evaluate(() => { const b = document.querySelector('[data-fk="mirror"]'); return { on: b && b.getAttribute('aria-checked'), st: (document.querySelector('[data-bs-mirror-status]') || {}).textContent }; });
  ok('ayna varsayılan KAPALI', m0.on === 'false' && /Not writing files/.test(m0.st), JSON.stringify(m0));
  await s.click('[data-fk="mirror"]'); await s.waitForTimeout(60);
  ok('ayna açılınca durum güncel', /Up to date/.test(await s.evaluate(() => document.querySelector('[data-bs-mirror-status]').textContent)));
  await s.click('[data-fk="mirror"]'); await s.waitForTimeout(60);
  ok('ayna kapatılınca dosyaların silinmediği söylenir', /stay in the folder/.test(await s.evaluate(() => document.querySelector('[data-bs-mirror-kept]').textContent)));
  for (const x of [p, q, j, e, s]) await x.context().close();
}
await b.close();
console.log(`${checks} kontrol, ${fails} başarısız`); process.exit(fails ? 1 : 0);
