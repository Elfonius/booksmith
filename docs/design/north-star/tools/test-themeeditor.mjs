// Theme editor test: (A) pure core (validator, contrast, nearest color, per-book memory) in node with vm;
// (B) browser: 4 themes x EN/TR, editing, live preview, contrast warning and fix, export/import, hostile packs,
// fallback values, use in the app and persistence, reduced motion, per-book theme, accessibility, null/undefined scan.
// Run: node docs/design/north-star/tools/test-themeeditor.mjs            (exit 1 = failure)
//      node docs/design/north-star/tools/test-themeeditor.mjs --shots    (screenshots: screenshots/themeeditor-*.png)
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import vm from 'node:vm';
import { launchHeadless } from '../../../../scripts/lib/browser.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const SHOTS = process.argv.includes('--shots');

let fails = 0, checks = 0;
const ok = (name, cond, extra = '') => { checks++; if (!cond) { fails++; console.log('FAIL', name, extra); } };

/* ================================================================ A. pure core (node) */
const store = {};
const fakeLs = (k, v) => { if (v === undefined) return Object.prototype.hasOwnProperty.call(store, 'bs.' + k) ? store['bs.' + k] : null; store['bs.' + k] = String(v); return null; };
const sandbox = { console, TextEncoder, JSON, Math, Intl, Array, Object, Number, String, Date, RegExp, Error, Promise };
sandbox.BS = { ls: fakeLs, rtFor: (t) => ({ 'smithy-night': 'lantern', 'minimal-dark': 'dark', 'smithy-day': 'sepia', 'minimal-light': 'paper' })[t] || 'paper' };
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(root, 'views', 'themeeditor.js'), 'utf8'), sandbox, { filename: 'themeeditor.js' });
const TP = sandbox.BS.themePack;
const V = TP.validateThemePack;
const ok2 = (name, cond, extra) => ok(name, cond, extra === undefined ? '' : JSON.stringify(extra));
ok2('çekirdek yüklendi', !!TP && typeof V === 'function' && typeof TP.fixColor === 'function' && !!sandbox.BS.bookTheme);

const base = { schema: 'booksmith.theme', version: 1, name: 'Ember study', base: 'smithy-night', tokens: { '--bs-color-bg': '#1a1210' } };
const J = (o) => JSON.stringify(Object.assign({}, base, o));
const big = JSON.stringify({ schema: 'booksmith.theme', version: 1, name: 'x', tokens: { '--bs-color-bg': '#000000' }, pad: 'a'.repeat(70000) });
const deep = JSON.stringify({ schema: 'booksmith.theme', version: 1, name: 'x', tokens: { a: { b: { c: { d: 1 } } } } });
const cyclic = { schema: 'booksmith.theme', version: 1, name: 'x' }; cyclic.self = cyclic;
/* Hostile and malformed samples: reject = the pack is rejected (ok=false, expected code); accept = accepted, but with ignored entries and safe values */
const HOST = [
  ['boyut: 64 KB üstü dize', 'reject', 'size', big],
  ['boyut: nesne olarak çok büyük', 'reject', 'size', { schema: 'booksmith.theme', version: 1, name: 'x', pad: 'b'.repeat(70000) }],
  ['bozuk JSON', 'reject', 'parse', '{"schema": "booksmith.theme", '],
  ['dizi kökü', 'reject', 'shape', '[]'],
  ['null kökü', 'reject', 'shape', 'null'],
  ['dize kökü', 'reject', 'shape', '"booksmith.theme"'],
  ['döngüsel nesne', 'reject', 'shape', cyclic],
  ['yanlış şema', 'reject', 'schema', J({ schema: 'other.theme' })],
  ['sürüm 2', 'reject', 'version', J({ version: 2 })],
  ['ad yok', 'reject', 'name', J({ name: undefined })],
  ['ad: yalnız boşluk', 'reject', 'name', J({ name: '   ' })],
  ['ad: sağdan sola geçersiz kılma (RLO)', 'reject', 'chars', J({ name: 'Ember‮evil' })],
  ['ad: denetim karakteri', 'reject', 'chars', J({ name: 'Ember\u0007' })],
  ['ad: 61 karakter', 'reject', 'length', J({ name: 'a'.repeat(61) })],
  ['renk: url() enjeksiyonu', 'reject', 'hostile', J({ tokens: { '--bs-color-bg': 'url(https://evil.example/x.png)' } })],
  ['renk: noktalı virgül ve kural kapatma', 'reject', 'hostile', J({ tokens: { '--bs-color-bg': '#000; } body { display: none' } })],
  ['renk: @import', 'reject', 'hostile', J({ tokens: { '--bs-color-bg': '@import "x.css"' } })],
  ['renk: javascript:', 'reject', 'hostile', J({ tokens: { '--bs-color-text': 'javascript:alert(1)' } })],
  ['renk: expression()', 'reject', 'hostile', J({ tokens: { '--bs-color-text': 'expression(alert(1))' } })],
  ['renk: ters eğik çizgi kaçışı', 'reject', 'hostile', J({ tokens: { '--bs-color-text': '\\23 000000' } })],
  ['renk: yorum dizisi', 'reject', 'hostile', J({ tokens: { '--bs-color-text': '#000/*x*/' } })],
  ['renk: var() zinciri', 'reject', 'hostile', J({ tokens: { '--bs-color-text': 'var(--bs-px)' } })],
  ['renk: sayı türü', 'reject', 'type', J({ tokens: { '--bs-color-text': 5 } })],
  ['renk: dizi türü', 'reject', 'type', J({ tokens: { '--bs-color-text': ['#000000'] } })],
  ['renk: biçim dışı ad (red)', 'reject', 'value', J({ tokens: { '--bs-color-text': 'red' } })],
  ['renk: alfa kanallı (#RRGGBBAA)', 'reject', 'value', J({ tokens: { '--bs-color-text': '#11223344' } })],
  ['tokens dizi olarak', 'reject', 'type', J({ tokens: ['#000000'] })],
  ['tokens dize olarak', 'reject', 'type', J({ tokens: 'x' })],
  ['yazı: dize yerine sayı', 'reject', 'type', J({ fonts: { ui: 7 } })],
  ['yazı: enjeksiyon adı', 'reject', 'hostile', J({ fonts: { ui: 'Inter; } body { display: none' } })],
  ['tip karışıklığı: boyut dize', 'reject', 'type', J({ type: { ui: '14px' } })],
  ['tip karışıklığı: sounds dize', 'reject', 'type', J({ sounds: 'yes' })],
  ['tip karışıklığı: motion dize', 'reject', 'type', J({ motion: 'fast' })],
  ['temel tema enjeksiyonu', 'reject', 'hostile', J({ base: 'smithy-day; } body{' })],
  ['derin iç içe', 'reject', 'depth', deep],
  ['bilinmeyen anahtar: --bs-px', 'accept', 'unknown-token', J({ tokens: { '--bs-px': '3px' } })],
  ['bilinmeyen anahtar: --bs-color-evil', 'accept', 'unknown-token', J({ tokens: { '--bs-color-evil': '#123456' } })],
  ['bilinmeyen anahtar: --bs-*değil', 'accept', 'unknown-token', J({ tokens: { color: '#123456' } })],
  ['prototip kirlenmesi: üst düzey __proto__', 'accept', 'forbidden-key', '{"schema":"booksmith.theme","version":1,"name":"x","__proto__":{"polluted":"yes"}}'],
  ['prototip kirlenmesi: tokens içinde __proto__', 'accept', 'forbidden-key', '{"schema":"booksmith.theme","version":1,"name":"x","tokens":{"__proto__":{"polluted":"yes"}}}'],
  ['prototip kirlenmesi: fonts içinde constructor', 'accept', 'forbidden-key', '{"schema":"booksmith.theme","version":1,"name":"x","fonts":{"constructor":"Inter"}}'],
  ['yazı: lisanssız ad', 'accept', 'font-not-licensed', J({ fonts: { ui: 'Comic Sans' } })],
  ['yazı: pixel gövde metninde', 'accept', 'pixel-not-for-body', J({ fonts: { reading: 'Tiny5' } })],
  ['yazı: pixel Sade\'de', 'accept', 'pixel-not-in-minimal', J({ base: 'minimal-light', fonts: { display: 'Tiny5' } })],
  ['boyut: aralık dışı (999)', 'accept', 'clamped', J({ type: { ui: 999 } })],
  ['boşluk: izinli olmayan (3)', 'accept', 'not-allowed-for-base', J({ space: 3 })],
  ['köşe: Demirhane\'de yuvarlak', 'accept', 'pixel-corners', J({ radius: 'soft' })],
  ['çerçeve: 5', 'accept', 'unknown-value', J({ border: 5 })],
  ['simge: bilinmeyen set', 'accept', 'unknown-value', J({ icons: 'comic' })],
  ['hareket: aşırı (100)', 'accept', 'clamped', J({ motion: 100 })],
  ['temel tema bilinmeyen', 'accept', 'unknown-base', J({ base: 'evil-theme' })],
  ['kimlik biçimi bozuk', 'accept', 'format', J({ id: 'Bad ID!' })],
  ['sürüm biçimi bozuk', 'accept', 'format', J({ themeVersion: '1.2' })],
  ['yazar: yön karakteri', 'reject', 'chars', J({ author: 'Ali‮' })],
  ['ad: tam 60 karakter (sınırda, kabul)', 'accept', null, J({ name: 'a'.repeat(60) })],
  ['büyük harf renk normalizasyonu', 'accept', null, J({ tokens: { '--bs-color-bg': '#abcdef' } })],
  ['üç haneli renk genişletme', 'accept', null, J({ tokens: { '--bs-color-bg': '#abc' } })],
];
let hostCount = 0;
for (const [name, want, code, input] of HOST) {
  hostCount++;
  const r = V(input);
  if (want === 'reject') {
    ok2(`reddet: ${name}`, !r.ok && r.theme === null && r.errors.some((e) => e.code === code), r.errors);
  } else {
    ok2(`kabul: ${name}`, r.ok && !!r.theme, r.errors);
    if (code) ok2(`yok sayıldı (${code}): ${name}`, r.ignored.some((x) => x.reason === code), r.ignored);
    if (r.theme) {
      const safe = Object.keys(r.theme.tokens).every((k) => /^#[0-9A-F]{6}$/.test(r.theme.tokens[k]));
      ok2(`güvenli değerler: ${name}`, safe && ['inter', 'source serif 4'].includes(r.theme.fonts.ui) && ['inter', 'source serif 4', 'tiny5'].includes(r.theme.fonts.display) && r.theme.type.ui >= 12 && r.theme.type.ui <= 18, r.theme);
    }
  }
}
ok2('örnek sayısı en az 25', hostCount >= 25, hostCount);
ok2('prototip kirlenmesi yok (Object.prototype)', ({}).polluted === undefined && Object.prototype.polluted === undefined);
{
  const r = V(HOST.find((h) => h[0].startsWith('prototip kirlenmesi: üst'))[3]);
  ok2('__proto__ çıktı temasına girmedi', r.theme && !Object.prototype.hasOwnProperty.call(r.theme, 'polluted') && r.theme.polluted === undefined);
}
{
  const r = V(J({ fonts: { ui: 'Comic Sans' }, space: 3, motion: 100, type: { ui: 999 } }));
  ok2('yedek: yazı varsayılana döndü', r.theme.fonts.ui === 'inter');
  ok2('yedek: boşluk varsayılana döndü', r.theme.space === 1);
  ok2('yedek: hareket 1.5 ile sınırlandı', r.theme.motion === 1.5);
  ok2('yedek: boyut 18 ile sınırlandı', r.theme.type.ui === 18);
}
{
  const r = V(J({ tokens: { '--bs-color-bg': '#1a1210' } }));
  ok2('eksik alan: varsayılanlar (boyut 14, okuma 18)', r.theme.type.ui === 14 && r.theme.type.reading === 18 && r.theme.radius === 'none');
  ok2('eksik renkler filled listesinde', r.filled.indexOf('--bs-color-text') >= 0 && r.filled.indexOf('--bs-color-bg') < 0);
}
ok2('boyut sınırı 65536 bayt', TP.LIMIT === 65536);
{
  const ex = TP.exportPack(V(J({ tokens: { '--bs-color-bg': '#1A1210', '--bs-hl-ink': '#111111' } })).theme);
  const back = V(JSON.stringify(ex));
  ok2('dışa/içe aktarma round-trip: ok', back.ok);
  ok2('round-trip: renkler aynı', back.theme.tokens['--bs-color-bg'] === '#1A1210' && back.theme.tokens['--bs-hl-ink'] === '#111111');
  ok2('round-trip: şema ve sürüm', ex.schema === 'booksmith.theme' && ex.version === 1);
}
/* Contrast and nearest passing color (pure) */
ok2('kontrast: siyah/beyaz 21:1', Math.abs(TP.contrast('#000000', '#FFFFFF') - 21) < 0.01);
{
  const colors = { '--bs-color-surface': '#1B0D09', '--bs-color-text': '#333333' };
  const checks = TP.checkTokens(Object.assign({ '--bs-color-surface-inset': '#140905', '--bs-color-surface-raised': '#2F180F', '--bs-color-bg': '#2F180F', '--bs-color-text-secondary': '#555555', '--bs-color-text-faint': '#555555', '--bs-color-accent-text': '#555555', '--bs-color-on-accent': '#000000', '--bs-color-accent': '#555555', '--bs-color-focus': '#555555', '--bs-color-surface-inverse': '#FFFFFF', '--bs-color-text-inverse': '#FFFFFF', '--bs-color-danger': '#555555', '--bs-color-warning': '#555555', '--bs-color-success': '#555555', '--bs-color-info': '#555555', '--bs-hl-ink': '#111111', '--bs-hl-yellow-solid': '#F5C518', '--bs-hl-green-solid': '#5BBF7A', '--bs-hl-blue-solid': '#5B9BD5', '--bs-hl-pink-solid': '#E87AA4', '--bs-hl-purple-solid': '#A685E2' }, colors));
  ok2('kontrast: koyu zeminde koyu metin başarısız', checks['--bs-color-text'] && checks['--bs-color-text'].pass === false, checks['--bs-color-text']);
  const fixed = TP.fixColor('--bs-color-text', Object.assign({}, { '--bs-color-surface': '#1B0D09', '--bs-color-bg': '#2F180F', '--bs-color-surface-inset': '#140905', '--bs-color-surface-raised': '#2F180F' }, colors));
  ok2('en yakın geçen renk: metin ≥ 4.5 (zemin yüzeyler)', !!fixed && ['#1B0D09', '#2F180F', '#140905'].every((bg) => TP.contrast(fixed, bg) >= 4.5), fixed);
  ok2('en yakın renk: ton korunur, yalnız açıklık değişir (koyu zeminde açık)', !!fixed && fixed !== '#333333' && (parseInt(fixed.slice(1, 3), 16) > 0x33));
}
{
  const eff = { '--bs-color-surface': '#FBFAF7', '--bs-color-bg': '#F4F2ED', '--bs-color-surface-inset': '#EDEAE3', '--bs-color-surface-raised': '#FFFFFF', '--bs-color-text-faint': '#EDEAE3' };
  const fixed = TP.fixColor('--bs-color-text-faint', eff);
  ok2('en yakın renk: açık zeminde koyulaşır', !!fixed && TP.contrast(fixed, '#EDEAE3') >= 4.5);
  ok2('geçen renk düzeltilmez (null değil, aynı)', TP.fixColor('--bs-color-surface', eff) === '#FBFAF7');
}
/* Portable pack export: only allowed keys, no injection */
{
  const ex = TP.exportPack(V(J({ tokens: { '--bs-color-bg': '#1A1210' } })).theme);
  const vals = [].concat(Object.values(ex.tokens), [ex.fonts.ui, ex.fonts.reading, ex.fonts.display, ex.base, ex.radius, ex.icons, ex.name]);
  ok2('dışa aktarılan paket: değerler yalnız izinli biçimde (renk, yazı kimliği, ad)', vals.every((v) => /^(#[0-9A-F]{6}|[a-z0-9 -]+|[A-Za-z ·.-]+)$/.test(v)), vals);
  ok2('dışa aktarılan paket: anahtarlar yalnız izinli', Object.keys(ex.tokens).every((k) => TP.COLORS.indexOf(k) >= 0));
}
/* Layout values: individual values, not style text; pixel-derived limits in Minimal */
{
  const v = TP.overrideVars(V(J({ base: 'minimal-light', radius: 'round', border: 2, space: 1.25, motion: 0.5, type: { ui: 16, reading: 20 } })).theme);
  ok2('sade: köşe değerleri px', v['--bs-radius-md'] === '8px' || v['--bs-radius-md'] === '12px');
  ok2('sade: çerçeve 2px', v['--bs-border-width'] === '2px');
  ok2('hareket 0.5 → 60ms', v['--bs-motion-fast'] === '60ms');
  ok2('boşluk ölçeği 1.25', v['--bs-space-1'] === 'calc(var(--bs-px) * 2.5)');
  ok2('yazı boyutu px', v['--bs-font-size-reading'] === '20px');
}
{
  const v = TP.overrideVars(V(J({})).theme);
  ok2('demirhane: çerçeve sanat pikseli', v['--bs-border-width'] === 'calc(var(--bs-px) * 1)');
  ok2('demirhane: köşe 0', v['--bs-radius-sm'] === '0');
  ok2('demirhane: okuma yazı yığını serif (gövde), pixel değil', v['--bs-font-reading'].indexOf('"source serif 4"') === 0 && v['--bs-font-reading'].indexOf('pixel') < 0, v['--bs-font-reading']);
}
/* Per-book reading theme: pure memory (BS.ls) */
{
  const bt = sandbox.BS.bookTheme;
  bt.patch('b07', { rt: 'paper', step: 2, mode: 'scroll' });
  let g = bt.get('b07');
  ok2('kitap belleği: rt/step/mode yazıldı', g && g.rt === 'paper' && g.step === 2 && g.mode === 'scroll', g);
  fakeLs('book.b09', '{"rt":"evil","step":99,"mode":"zig","margin":"x"}');
  ok2('bozuk kitap kaydı temizlenir (yalnız geçerli alanlar)', bt.get('b09') === null);
  fakeLs('book.b10', '{"rt":"sepia","step":4}');
  ok2('geçerli alanlar okunur', bt.get('b10').rt === 'sepia' && bt.get('b10').step === 4);
  fakeLs('book.b11', 'bozuk{');
  ok2('bozuk JSON: null', bt.get('b11') === null);
  bt.patch('b07', { rt: null });
  g = bt.get('b07');
  ok2('rt null ile silinir, diğer alanlar kalır', g && g.rt === undefined && g.step === 2);
  bt.reset('b07');
  ok2('sıfırlama: kayıt yok', bt.get('b07') === null);
  ok2('hatırlama varsayılan açık', bt.remember() === true);
  bt.setRemember(false); ok2('hatırlama kapatılabilir', bt.remember() === false); bt.setRemember(true);
}
console.log(`çekirdek: ${checks} kontrol, ${fails} başarısız`);

/* ================================================================ B. browser */
const b = await launchHeadless();
const URL0 = pathToFileURL(path.join(root, 'index.html')).href;
const SHOT_DIR = path.join(root, 'screenshots');
async function page(query, opts = {}) {
  const ctx = await b.newContext({ viewport: { width: opts.W || 1440, height: opts.H || 900 }, deviceScaleFactor: opts.dsf || 1, locale: 'en-US', acceptDownloads: true, reducedMotion: opts.reducedMotion || 'no-preference' });
  const p = await ctx.newPage(); p.msgs = []; p.reqs = [];
  p.on('console', (m) => { if (['error', 'warning'].includes(m.type())) p.msgs.push(m.type() + ': ' + m.text()); });
  p.on('pageerror', (e) => p.msgs.push('pageerror: ' + e.message));
  p.on('request', (r) => { if (!/^(file|data|blob):/.test(r.url())) p.reqs.push(r.url()); });
  await p.goto(URL0 + '?' + query); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(250);
  return p;
}
const st = (p) => p.evaluate(() => BS.themeDebug.state());
const shot = async (p, name) => { if (SHOTS) await p.screenshot({ path: path.join(SHOT_DIR, 'themeeditor-' + name + '.png') }); };

// B1. 4 themes x EN/TR: 0 console messages, 0 external requests, no skeleton, no null/undefined/NaN, every tab
for (const th of ['smithy-day', 'smithy-night', 'minimal-light', 'minimal-dark']) for (const lang of ['en', 'tr']) {
  const p = await page(`view=themes&theme=${th}&lang=${lang}`);
  const r = await p.evaluate(() => ({ ready: document.documentElement.dataset.ready, view: document.documentElement.dataset.view, root: !!document.querySelector('.te-root'), todo: document.querySelectorAll('.ns-todo').length }));
  ok(`${th}/${lang} editör açıldı`, r.ready === '1' && r.view === 'themes' && r.root && r.todo === 0, JSON.stringify(r));
  ok(`${th}/${lang} konsol 0`, p.msgs.length === 0, p.msgs.join(' | '));
  ok(`${th}/${lang} dış istek 0`, p.reqs.length === 0, p.reqs.join(' '));
  for (const tab of ['colors', 'type', 'shape', 'icons', 'motion', 'sounds']) {
    await p.click(`[data-tab="${tab}"]`); await p.waitForTimeout(40);
    const txt = await p.evaluate(() => document.querySelector('.te-root').innerText);
    ok(`${th}/${lang}/${tab} metin taraması (null/undefined/NaN yok)`, !/\bnull\b|\bundefined\b|\bNaN\b|\[object/.test(txt));
  }
  await p.click('[data-tab="colors"]');
  if (th === 'smithy-night' && lang === 'en') await shot(p, 'colors-smithy-night-en');
  if (th === 'minimal-light' && lang === 'en') { await shot(p, 'colors-minimal-light-en'); }
  await p.context().close();
}
// B1b. TR: tab labels and the status bar are really Turkish
{
  const p = await page('view=themes&theme=smithy-night&lang=tr');
  const txt = await p.evaluate(() => document.querySelector('.te-root').innerText);
  ok('TR: sekme ve düğme metni Türkçe', /Renkler/.test(txt) && /Tema paketi içe aktar/.test(txt) && /Hazır temalar/.test(txt));
  await p.context().close();
}

// B2. Duplicate, edit, live preview (root element unchanged), no layout shift, theme switch < 200 ms
{
  const p = await page('view=themes&theme=smithy-night&lang=en');
  const before = await p.evaluate(() => { const r = document.querySelector('.te-prevbox').getBoundingClientRect(); const g = document.querySelector('.te-grid').getBoundingClientRect(); return [r.x, r.y, r.width, r.height, g.width, g.height]; });
  await p.click('[data-fk="dup"]'); await p.waitForTimeout(60);
  let s = await st(p);
  ok('çoğalt: kullanıcı teması oluştu ve seçildi', s.list.length === 1 && s.sel === s.list[0] && s.sel.startsWith('u-'), JSON.stringify(s.list));
  ok('çoğalt: adı "… copy"', (await p.textContent('.te-item[aria-pressed="true"] .te-item-n')).endsWith('copy'));
  await shot(p, 'duplicate-smithy-night-en');
  const id = s.sel;
  await p.click('[data-tab="colors"]');
  const oldPrev = await p.evaluate(() => getComputedStyle(document.querySelector('.te-prev')).getPropertyValue('--bs-color-bg').trim());
  await p.evaluate(() => { const i = document.querySelector('.te-row[data-token="--bs-color-bg"] .te-hex'); i.value = '#1E3A5F'; i.dispatchEvent(new Event('change')); });
  await p.waitForTimeout(30);
  const newPrev = await p.evaluate(() => getComputedStyle(document.querySelector('.te-prev')).getPropertyValue('--bs-color-bg').trim());
  ok('canlı önizleme: arka plan değişti (setProperty)', newPrev.toUpperCase() === '#1E3A5F' && newPrev !== oldPrev, oldPrev + ' → ' + newPrev);
  const rootOverride = await p.evaluate(() => document.documentElement.style.getPropertyValue('--bs-color-bg'));
  ok('önizleme kök öğeyi değiştirmez (uygulama teması aynı)', rootOverride === '' && (await p.evaluate(() => document.documentElement.dataset.theme)) === 'smithy-night');
  s = await st(p);
  ok('taslak değişti, kayıt bekliyor', s.dirty === true);
  const after = await p.evaluate(() => { const r = document.querySelector('.te-prevbox').getBoundingClientRect(); const g = document.querySelector('.te-grid').getBoundingClientRect(); return [r.x, r.y, r.width, r.height, g.width, g.height]; });
  ok('düzenleme sırasında düzen kayması yok', before.every((v, i) => Math.abs(v - after[i]) < 1), JSON.stringify([before, after]));
  // font and size change: the preview stays in its own area, the outer layout is the same
  await p.click('[data-tab="type"]');
  await p.evaluate(() => { const r = [...document.querySelectorAll('.te-fs input[type=range]')][0]; r.value = '16'; r.dispatchEvent(new Event('input')); });
  const fs = await p.evaluate(() => getComputedStyle(document.querySelector('.te-prev')).getPropertyValue('--bs-font-size-ui').trim());
  ok('yazı boyutu önizlemeye yazıldı (16px)', fs === '16px', fs);
  await p.evaluate(() => { const r = [...document.querySelectorAll('.te-fs input[type=range]')][0]; r.value = '14'; r.dispatchEvent(new Event('input')); });
  // theme switch duration: built-in selection (the preview is repainted)
  const t0 = Date.now();
  await p.click('[data-fk="item-minimal-light"]'); await p.waitForTimeout(10);
  const dt = Date.now() - t0;
  ok('tema geçişi < 200 ms (seçim ve önizleme)', dt < 200, dt + ' ms');
  s = await st(p);
  ok('yerleşik tema seçilince taslak yok sayılır (salt okunur)', s.sel === 'minimal-light' && s.dirty === false);
  const ro = await p.evaluate(() => document.querySelector('.te-root').innerText);
  ok('yerleşik tema salt okunur uyarısı', /read-only|salt okunur|Built-in themes are read-only/i.test(ro));
  await p.context().close();
}
// B3. Save / undo / rename / delete (undo) / reset
{
  const p = await page('view=themes&theme=smithy-night&lang=en');
  await p.click('[data-fk="dup"]'); await p.waitForTimeout(40);
  let s = await st(p); const id = s.sel;
  await p.click('[data-tab="colors"]');
  await p.evaluate(() => { const i = document.querySelector('.te-row[data-token="--bs-color-text"] .te-hex'); i.value = '#EEEEEE'; i.dispatchEvent(new Event('change')); });
  await p.click('[data-fk="revert"]'); await p.waitForTimeout(30);
  s = await st(p);
  ok('geri al: taslak kayıta döndü', s.dirty === false && s.draft.tokens['--bs-color-text'] === undefined);
  await p.evaluate(() => { const i = document.querySelector('.te-row[data-token="--bs-color-text"] .te-hex'); i.value = '#EEEEEE'; i.dispatchEvent(new Event('change')); });
  await p.click('[data-fk="save"]'); await p.waitForTimeout(30);
  const stored = await p.evaluate(() => JSON.parse(localStorage.getItem('bs.themes') || '[]'));
  ok('kaydet: paket yerel depoya yazıldı (bs.themes)', stored.length === 1 && stored[0].tokens['--bs-color-text'] === '#EEEEEE' && stored[0].schema === 'booksmith.theme');
  s = await st(p); ok('kaydet: taslak eşitlendi', s.dirty === false);
  // rename
  await p.click('[data-fk="ren"]'); await p.waitForTimeout(40);
  await p.fill('dialog input.te-name', 'Forge night'); await p.click('dialog .ns-btn-primary'); await p.waitForTimeout(40);
  ok('yeniden adlandır', (await p.textContent('.te-item[aria-pressed="true"] .te-item-n')) === 'Forge night');
  // delete + undo
  await p.click('[data-fk="del"]'); await p.waitForTimeout(40);
  s = await st(p); ok('sil: liste boşaldı', s.list.length === 0);
  await shot(p, 'deleted-toast-en');
  await p.click('.ns-toast button'); await p.waitForTimeout(40);
  s = await st(p); ok('sil geri al: tema geri geldi', s.list.length === 1 && s.list[0] === id);
  // reset
  await p.evaluate(() => { const i = document.querySelector('.te-row[data-token="--bs-color-text"] .te-hex'); i.value = '#111111'; i.dispatchEvent(new Event('change')); });
  await p.click('[data-fk="rst"]'); await p.waitForTimeout(30);
  s = await st(p);
  ok('varsayılana sıfırla: renk geçersiz kılmaları silindi', Object.keys(s.draft.tokens).length === 0 && s.draft.type.ui === 14);
  await p.context().close();
}
// B4. Contrast warning and automatic fix; summary live region
{
  const p = await page('view=themes&theme=minimal-light&lang=en');
  await p.click('[data-fk="dup"]'); await p.waitForTimeout(40);
  await p.click('[data-tab="colors"]');
  await p.evaluate(() => { const i = document.querySelector('.te-row[data-token="--bs-color-text"] .te-hex'); i.value = '#EFEFEF'; i.dispatchEvent(new Event('change')); });
  await p.waitForTimeout(40);
  const cr = await p.evaluate(() => { const c = document.querySelector('.te-row[data-token="--bs-color-text"] .te-cr'); const f = document.querySelector('.te-row[data-token="--bs-color-text"] .te-fix'); return { state: c.dataset.state, text: c.textContent, fixVisible: !f.hidden }; });
  ok('kontrast uyarısı: metin rengi yetersiz (fail)', cr.state === 'fail' && cr.fixVisible && /needs 4\.5/.test(cr.text), JSON.stringify(cr));
  const live = await p.evaluate(() => ({ role: document.querySelector('.te-sum').getAttribute('role'), live: document.querySelector('.te-sum').getAttribute('aria-live'), txt: document.querySelector('.te-sum').textContent }));
  ok('özet: role=status, aria-live=polite, eşik altı sayısı', live.role === 'status' && live.live === 'polite' && /below the threshold/.test(live.txt), JSON.stringify(live));
  await shot(p, 'contrast-warning-minimal-light-en');
  await p.click('.te-row[data-token="--bs-color-text"] .te-fix'); await p.waitForTimeout(40);
  const fixed = await p.evaluate(() => { const c = document.querySelector('.te-row[data-token="--bs-color-text"] .te-cr'); return { state: c.dataset.state, hex: document.querySelector('.te-row[data-token="--bs-color-text"] .te-hex').value, text: c.textContent }; });
  ok('otomatik düzelt: metin rengi eşiği geçti', fixed.state === 'pass' && /meets 4\.5/.test(fixed.text), JSON.stringify(fixed));
  const liveTxt = await p.evaluate(() => document.querySelector('.ns-live').textContent);
  ok('düzeltme ekran okuyucuya bildirildi', /adjusted|set to|ayarlandı/i.test(liveTxt) || liveTxt.length > 0, liveTxt);
  // invalid hex input
  await p.evaluate(() => { const i = document.querySelector('.te-row[data-token="--bs-color-accent"] .te-hex'); i.value = 'blue'; i.dispatchEvent(new Event('change')); });
  const inv = await p.evaluate(() => document.querySelector('.te-row[data-token="--bs-color-accent"] .te-hex').getAttribute('aria-invalid'));
  ok('geçersiz hex: aria-invalid ve uyarı', inv === 'true');
  await p.context().close();
}
// B5. Export (real download) -> import preview -> add (round trip)
{
  const p = await page('view=themes&theme=smithy-night&lang=en');
  await p.click('[data-fk="dup"]'); await p.waitForTimeout(40);
  await p.click('[data-tab="colors"]');
  await p.evaluate(() => { const i = document.querySelector('.te-row[data-token="--bs-color-surface"] .te-hex'); i.value = '#2A1E18'; i.dispatchEvent(new Event('change')); });
  await p.click('[data-fk="save"]').catch(() => {});
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('[data-fk="exp"]')]);
  const dlPath = await dl.path();
  const json = fs.readFileSync(dlPath, 'utf8');
  const pack = JSON.parse(json);
  ok('dışa aktarma: gerçek indirme, şema booksmith.theme v1', dl.suggestedFilename().endsWith('.json') && pack.schema === 'booksmith.theme' && pack.version === 1, dl.suggestedFilename());
  ok('dışa aktarma: token haritası ve yazı tipi adları izinli', pack.tokens['--bs-color-surface'] === '#2A1E18' && ['inter', 'source serif 4', 'tiny5'].includes(pack.fonts.display));
  // like another machine: import in a fresh page
  const q = await page('view=themes&theme=minimal-dark&lang=en');
  await q.setInputFiles('input.te-fileinput', { name: 'pack.json', mimeType: 'application/json', buffer: Buffer.from(json) });
  await q.waitForTimeout(80);
  const imp = await q.evaluate(() => ({ region: !!document.querySelector('.te-imp'), txt: (document.querySelector('.te-imp') || {}).innerText || '' }));
  ok('içe aktarma önizlemesi gösterildi', imp.region && /valid|geçerli/i.test(imp.txt), imp.txt.slice(0, 120));
  await shot(q, 'import-preview-smithy-night-en');
  await q.click('[data-fk="imp-add"]'); await q.waitForTimeout(60);
  const s2 = await st(q);
  ok('içe aktarma: tema eklendi ve seçildi', s2.list.length === 1 && s2.sel === s2.list[0]);
  const back = await q.evaluate(() => JSON.parse(localStorage.getItem('bs.themes'))[0]);
  ok('round-trip: renk aynı (#2A1E18)', back.tokens['--bs-color-surface'] === '#2A1E18' && back.base === pack.base, JSON.stringify(back.tokens));
  await q.context().close();
  await p.context().close();
}
// B6. Hostile packs: rejected, no style applied
{
  const hostile = [
    ['url enjeksiyonu', { schema: 'booksmith.theme', version: 1, name: 'Evil', tokens: { '--bs-color-bg': 'url(https://evil.example/a.png)' } }],
    ['kural kapatma', { schema: 'booksmith.theme', version: 1, name: 'Evil', tokens: { '--bs-color-bg': '#000; } body { background: red' } }],
    ['sahte şema', { schema: 'other', version: 1, name: 'Evil' }],
    ['tür karışıklığı', { schema: 'booksmith.theme', version: 1, name: 'Evil', tokens: ['x'] }],
    ['dev dosya', null],
  ];
  const p = await page('view=themes&theme=smithy-day&lang=en');
  const styleCountBefore = await p.evaluate(() => document.querySelectorAll('style').length);
  const rootStyleBefore = await p.evaluate(() => document.documentElement.getAttribute('style'));
  for (const [name, obj] of hostile) {
    const buf = obj ? Buffer.from(JSON.stringify(obj)) : Buffer.from('{"schema":"booksmith.theme","version":1,"name":"x","pad":"' + 'a'.repeat(70000) + '"}');
    await p.setInputFiles('input.te-fileinput', { name: 'evil.json', mimeType: 'application/json', buffer: buf });
    await p.waitForTimeout(60);
    const err = await p.evaluate(() => { const e = document.querySelector('.te-err'); return e ? { role: e.getAttribute('role'), txt: e.innerText } : null; });
    ok(`düşmanca paket reddedildi (${name}): hata durumu, rol=alert`, !!err && err.role === 'alert' && err.txt.length > 20, err && err.txt.slice(0, 100));
    const st2 = await st(p);
    ok(`düşmanca paket (${name}): taslak ve kalıcı durum değişmedi`, !st2.pending && st2.list.length === 0);
  }
  await shot(p, 'hostile-pack-error-en');
  const styleCountAfter = await p.evaluate(() => document.querySelectorAll('style').length);
  const rootStyleAfter = await p.evaluate(() => document.documentElement.getAttribute('style'));
  ok('düşmanca paketler: stil öğesi eklenmedi', styleCountAfter === styleCountBefore);
  ok('düşmanca paketler: kök stiline dokunulmadı', rootStyleAfter === rootStyleBefore);
  /* the preview may contain only art variables (their own urls); no attacker source, rule closing or expression */
  const injected = await p.evaluate(() => [...document.querySelectorAll('.te-prev, .te-prev *')].some((n) => /evil|expression|javascript|;\s*\}|@import/i.test(n.getAttribute('style') || '')));
  ok('düşmanca paketler: önizlemede zararlı stil yok', !injected);
  const ncol = await p.evaluate(() => getComputedStyle(document.querySelector('.te-prev')).getPropertyValue('--bs-color-bg').trim());
  ok('düşmanca paketler: önizleme rengi değişmedi (temel tema)', ncol.length > 0 && ncol.toLowerCase().indexOf('evil') < 0, ncol);
  await p.context().close();
}
// B7. Fallback values: an unknown font and missing fields show up as warnings; the import is accepted
{
  const p = await page('view=themes&theme=smithy-night&lang=en');
  const pack = { schema: 'booksmith.theme', version: 1, name: 'Fallback test', base: 'smithy-night', fonts: { ui: 'Comic Sans' }, space: 3, tokens: { '--bs-px': '9px', '--bs-color-bg': '#202020' } };
  await p.setInputFiles('input.te-fileinput', { name: 'fb.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(pack)) });
  await p.waitForTimeout(60);
  const txt = await p.evaluate(() => document.querySelector('.te-imp').innerText);
  ok('yedek: yok sayılanlar listelendi (yazı, boşluk, bilinmeyen anahtar)', /Not a licensed font|Lisanslı|font/i.test(txt) && /--bs-px/.test(txt) && /allowed for this base|izinli/i.test(txt), txt.slice(0, 300));
  await p.click('[data-fk="imp-add"]'); await p.waitForTimeout(40);
  const s2 = await st(p);
  ok('yedek: arayüz yazı tipi varsayılana döndü', s2.draft.fonts.ui === 'inter' && s2.draft.space === 1);
  ok('yedek: --bs-px kabul edilmedi', s2.draft.tokens['--bs-px'] === undefined);
  await p.context().close();
}
// B8. Use in the app and persistence: only validated values reach the root element; comes back when the page is reopened; return to a built-in theme
{
  const p = await page('view=themes&theme=smithy-night&lang=en');
  await p.click('[data-fk="dup"]'); await p.waitForTimeout(40);
  await p.click('[data-tab="colors"]');
  await p.evaluate(() => { const i = document.querySelector('.te-row[data-token="--bs-color-accent"] .te-hex'); i.value = '#E08A2E'; i.dispatchEvent(new Event('change')); });
  await p.click('[data-fk="use"]'); await p.waitForTimeout(40);
  const rootVal = await p.evaluate(() => document.documentElement.style.getPropertyValue('--bs-color-accent'));
  ok('uygulamada kullan: kök öğede doğrulanmış renk', rootVal.toUpperCase() === '#E08A2E', rootVal);
  ok('uygulamada kullan: boyut değişkeni de yazıldı (--bs-font-size-ui)', (await p.evaluate(() => document.documentElement.style.getPropertyValue('--bs-font-size-ui'))) === '14px');
  ok('uygulamada kullan: --bs-px kök stilde değişmedi', (await p.evaluate(() => document.documentElement.style.getPropertyValue('--bs-px'))) !== '5px');
  await shot(p, 'applied-smithy-night-en');
  /* switch to the library in the same context (local storage is shared): the custom theme must come back */
  await p.goto(URL0 + '?view=library&theme=smithy-night&lang=en'); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(200);
  const restored = await p.evaluate(() => document.documentElement.style.getPropertyValue('--bs-color-accent'));
  ok('kalıcılık: kütüphane açılınca özel tema geri geldi', restored.toUpperCase() === '#E08A2E', restored);
  ok('kalıcılık: kütüphane konsolu 0', p.msgs.length === 0, p.msgs.join(' | '));
  await p.goto(URL0 + '?view=themes&theme=smithy-night&lang=en'); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(200);
  await p.click('[data-fk="use"]'); await p.waitForTimeout(40);
  ok('uygulamayı bırak: kök stil temizlendi', (await p.evaluate(() => document.documentElement.style.getPropertyValue('--bs-color-accent'))) === '');
  await p.context().close();
}
// B9. Changing the theme from Personalize drops the custom theme
{
  const p = await page('view=themes&theme=smithy-night&lang=en');
  await p.click('[data-fk="dup"]'); await p.waitForTimeout(40);
  await p.click('[data-fk="use"]'); await p.waitForTimeout(40);
  await p.evaluate(() => BS.set({ theme: 'minimal-dark' }));
  await p.waitForTimeout(30);
  const r = await p.evaluate(() => ({ inline: document.documentElement.style.getPropertyValue('--bs-color-accent'), active: localStorage.getItem('bs.theme-active') }));
  ok('uygulama teması değişince özel geçersiz kılmalar temizlenir', r.inline === '' && (r.active === '' || r.active === null), JSON.stringify(r));
  await p.context().close();
}
// B10. Reduced motion: cannot be turned off in the editor, the system preference wins
{
  const p = await page('view=themes&theme=smithy-night&lang=en', { reducedMotion: 'reduce' });
  const d = await p.evaluate(() => { const b = document.querySelector('.ns-btn'); return getComputedStyle(b).transitionDuration; });
  ok('azaltılmış hareket: geçişler kapalı (0s)', /^0s(, 0s)*$/.test(d) || d === '0s', d);
  await p.click('[data-tab="motion"]');
  const info = await p.evaluate(() => document.querySelector('.te-root').innerText);
  ok('azaltılmış hareket: editör bilgi satırı açıklıyor', /always wins/i.test(info));
  const sw = await p.evaluate(() => document.querySelectorAll('[role="switch"]').length);
  ok('hareket sekmesinde hareketi kapatan anahtar yok', sw === 0);
  await p.context().close();
}
// B11. Sound: off by default; flag only
{
  const p = await page('view=themes&theme=smithy-night&lang=en');
  await p.click('[data-fk="dup"]'); await p.waitForTimeout(40);
  await p.click('[data-tab="sounds"]');
  const s0 = await p.evaluate(() => document.querySelector('[data-fk="snd"]').getAttribute('aria-checked'));
  ok('ses varsayılan kapalı', s0 === 'false', s0);
  await p.click('[data-fk="snd"]');
  ok('ses bayrağı açılır', (await st(p)).draft.sounds === true);
  await p.context().close();
}
// B12. Per-book reading theme: remembering, keeping the global default, reset, library menu
{
  const p = await page('view=reader&book=b07&theme=smithy-night&lang=en');
  const init = await p.evaluate(() => ({ scope: BS.bookScope, rt: BS.readingTheme, choice: BS.rtChoice, remember: BS.bookTheme.remember() }));
  ok('okuyucu: kitap kapsamı açıldı (hatırlama varsayılan açık)', init.scope === 'b07' && init.remember === true, JSON.stringify(init));
  await p.evaluate(() => BS.set({ readingTheme: 'paper' }));
  const after = await p.evaluate(() => ({ rt: BS.readingTheme, choice: BS.rtChoice, mem: localStorage.getItem('bs.book.b07'), glob: localStorage.getItem('bs.rt') }));
  ok('kitap teması: yalnız bu kitap değişti (genel seçim auto kaldı)', after.rt === 'paper' && after.choice === 'auto' && after.glob === null && /"rt":"paper"/.test(after.mem || ''), JSON.stringify(after));
  await p.goto(URL0 + '?view=reader&book=b07&theme=smithy-night&lang=en'); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(250);
  const again = await p.evaluate(() => BS.readingTheme);
  ok('kitap teması yeniden açılışta hatırlandı', again === 'paper', again);
  const other = await page('view=reader&book=b11&theme=smithy-night&lang=en');
  const o = await other.evaluate(() => BS.readingTheme);
  ok('başka kitap genel varsayılanı izler (lantern)', o === 'lantern', o);
  await other.context().close();
  // book-scoped layout: the global setting is not affected when the size changes
  await p.evaluate(() => BS.setBookScope('b07', 'paper'));
  await p.evaluate(() => { BS.bookTheme.patch('b07', { step: 3 }); });
  const gl = await p.evaluate(() => localStorage.getItem('bs.rd.set'));
  ok('kitap düzeni genel varsayılanı (rd.set) bozmaz', !gl || JSON.parse(gl).step === undefined || JSON.parse(gl).step !== 3);
  // Reset (the reader's own button) -> app default
  await p.evaluate(() => BS.rd.resetBookDefaults());
  const rs = await p.evaluate(() => ({ rt: BS.readingTheme, mem: localStorage.getItem('bs.book.b07') }));
  ok('kitap için uygulama varsayılanını kullan: okuma teması ve kayıt sıfırlandı', rs.rt === 'lantern' && !rs.mem, JSON.stringify(rs));
  // library context menu
  const lib = await page('view=library&theme=smithy-night&lang=en');
  await lib.evaluate(() => BS.set({ readingTheme: 'sepia' }));
  await lib.evaluate(() => BS.setBookScope(null));
  await lib.evaluate(() => { BS.bookTheme.patch('b07', { rt: 'dark' }); });
  await lib.click('.bk[data-id="b07"] .bk-link', { button: 'right' }); await lib.waitForTimeout(60);
  await lib.click('[role="menuitemradio"]:has-text("Use app default for this book"), [role="menuitem"]:has-text("Use app default for this book")');
  await lib.waitForTimeout(60);
  ok('kütüphane menüsü: kitap teması sıfırlandı (kayıt yok)', !(await lib.evaluate(() => localStorage.getItem('bs.book.b07'))));
  await lib.context().close();
  // with remembering off there is no book scope, the global choice changes
  await p.evaluate(() => BS.bookTheme.setRemember(false));
  await p.goto(URL0 + '?view=reader&book=b07&theme=smithy-night&lang=en'); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(200);
  const off = await p.evaluate(() => ({ scope: BS.bookScope, rt: BS.readingTheme }));
  ok('hatırlama kapalı: kitap kapsamı yok (genel varsayılan)', off.scope === null && off.rt === 'lantern', JSON.stringify(off));
  await p.context().close();
}
// B13. Settings: entry to the editor from Appearance; remember toggle in Reading (on by default)
{
  const p = await page('view=settings&tab=appearance&theme=smithy-night&lang=en');
  await p.click('[data-fk="themes"]'); await p.waitForTimeout(60);
  ok('ayarlar > görünüm: tema editörüne geçiş', (await p.evaluate(() => document.documentElement.dataset.view)) === 'themes');
  await p.goto(URL0 + '?view=settings&tab=reading&theme=smithy-night&lang=en'); await p.evaluate(() => document.fonts.ready); await p.waitForTimeout(200);
  const sw = await p.evaluate(() => { const s = document.querySelector('[data-fk="remember"]'); return s ? s.getAttribute('aria-checked') : 'missing'; });
  ok('ayarlar > okuma: "Remember settings per book" varsayılan açık', sw === 'true', sw);
  await p.context().close();
}
// B14. Accessibility: tab keyboard, visible focus, button names, live regions
{
  const p = await page('view=themes&theme=smithy-night&lang=en');
  await p.focus('[data-tab="colors"]');
  await p.keyboard.press('ArrowRight'); await p.waitForTimeout(30);
  const tab = await p.evaluate(() => ({ sel: document.querySelector('[aria-selected="true"][role="tab"], .se-tab[aria-selected="true"]').dataset.tab, focus: document.activeElement.dataset.tab }));
  ok('klavye: ok tuşu sekmeyi değiştirir ve odak taşınır', tab.sel === 'type' && tab.focus === 'type', JSON.stringify(tab));
  const names = await p.evaluate(() => [...document.querySelectorAll('.te-root button, .te-root input')].filter((x) => !x.getAttribute('aria-label') && !x.getAttribute('aria-labelledby') && !(x.textContent || '').trim() && x.type !== 'file').map((x) => x.outerHTML.slice(0, 80)));
  ok('erişilebilir ad: adsız düğme yok', names.length === 0, names.join(' | '));
  const lv = await p.evaluate(() => ({ sum: document.querySelector('.te-sum').getAttribute('aria-live'), skip: !!document.querySelector('.ns-live') }));
  ok('canlı bölgeler mevcut (özet ve ns-live)', lv.sum === 'polite' && lv.skip);
  const outline = await p.evaluate(() => getComputedStyle(document.activeElement).boxShadow);
  ok('odak görünür (odak halkası token gölgesi)', outline !== 'none' && outline.length > 4, outline);
  await p.context().close();
}
// B15. Tabs and controls: four themes x all tabs visible, 0 console messages (final gate)
{
  const p = await page('view=themes&theme=minimal-dark&lang=tr');
  await p.click('[data-fk="dup"]'); await p.waitForTimeout(40);
  for (const tab of ['type', 'shape', 'icons', 'motion', 'sounds']) { await p.click(`[data-tab="${tab}"]`); await p.waitForTimeout(30); }
  await shot(p, 'shape-minimal-dark-tr');
  ok('sade koyu TR: tüm sekmelerde konsol 0', p.msgs.length === 0, p.msgs.join(' | '));
  await p.context().close();
}
// B16. Screenshots (--shots): only when requested
if (SHOTS) {
  const shots = [
    ['smithy-night', 'en', 100, 'colors', null, 'smithy-night-en-100-colors'], ['smithy-night', 'en', 125, 'colors', null, 'smithy-night-en-125-colors'],
    ['smithy-night', 'en', 100, 'type', null, 'smithy-night-en-100-type'], ['smithy-night', 'en', 100, 'shape', null, 'smithy-night-en-100-shape'],
    ['smithy-night', 'en', 125, 'icons', null, 'smithy-night-en-125-icons'], ['smithy-night', 'en', 100, 'motion', null, 'smithy-night-en-100-motion'],
    ['minimal-light', 'en', 100, 'colors', null, 'minimal-light-en-100-colors'], ['minimal-light', 'en', 125, 'colors', null, 'minimal-light-en-125-colors'],
    ['minimal-light', 'en', 125, 'type', null, 'minimal-light-en-125-type'], ['minimal-light', 'en', 100, 'shape', null, 'minimal-light-en-100-shape'],
    ['minimal-light', 'en', 100, 'sounds', null, 'minimal-light-en-100-sounds'], ['smithy-day', 'en', 100, 'colors', null, 'smithy-day-en-100-colors'],
    ['minimal-dark', 'en', 100, 'colors', null, 'minimal-dark-en-100-colors'], ['smithy-night', 'tr', 100, 'colors', null, 'smithy-night-tr-100-colors'],
    ['minimal-light', 'tr', 100, 'colors', null, 'minimal-light-tr-100-colors'], ['smithy-day', 'tr', 100, 'icons', null, 'smithy-day-tr-100-icons'],
  ];
  /* import preview (TR): with an unknown font and an out-of-range value; "ignored" entries are visible */
  for (const th of ['smithy-night', 'minimal-light']) {
    const ip = await page(`view=themes&theme=${th}&lang=tr`);
    const pk = { schema: 'booksmith.theme', version: 1, name: 'Örnek paket', base: th, tokens: { '--bs-color-accent': '#E08A2E' }, fonts: { ui: 'Comic Sans' }, type: { ui: 99 } };
    await ip.setInputFiles('input.te-fileinput', { name: 'ornek.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(pk)) });
    await ip.waitForTimeout(80);
    await ip.screenshot({ path: path.join(SHOT_DIR, 'themeeditor-import-preview-' + th + '-tr-100.png') });
    ok(`ekran görüntüsü içe aktarma TR ${th}: konsol 0`, ip.msgs.length === 0, ip.msgs.join(' | '));
    await ip.context().close();
  }
  for (const [th, lang, scale, tab, pre, name] of shots) {
    const dsf = scale === 125 ? 1.25 : 1;
    const W = scale === 125 ? 1152 : 1440, H = scale === 125 ? 720 : 900;
    const p = await page(`view=themes&theme=${th}&lang=${lang}`, { W, H, dsf });
    if (pre) { await p.click(`[data-fk="${pre}"]`); await p.waitForTimeout(40); }
    await p.click(`[data-tab="${tab}"]`); await p.waitForTimeout(40);
    await p.screenshot({ path: path.join(SHOT_DIR, 'themeeditor-' + name + '.png') });
    ok(`ekran görüntüsü ${name}: konsol 0`, p.msgs.length === 0, p.msgs.join(' | '));
    await p.context().close();
  }
  // per-book theme menu and the reader View panel
  const lib = await page('view=library&theme=smithy-night&lang=en');
  await lib.evaluate(() => BS.bookTheme.patch('b07', { rt: 'paper' }));
  await lib.goto(URL0 + '?view=library&theme=smithy-night&lang=en'); await lib.evaluate(() => document.fonts.ready); await lib.waitForTimeout(200);
  await lib.click('.bk[data-id="b07"] .bk-link', { button: 'right' }); await lib.waitForTimeout(80);
  await lib.screenshot({ path: path.join(SHOT_DIR, 'themeeditor-book-menu-smithy-night-en.png') });
  await lib.keyboard.press('Escape');
  await lib.context().close();
  const rd = await page('view=reader&book=b07&theme=smithy-night&lang=en');
  await rd.evaluate(() => { BS.bookTheme.patch('b07', { rt: 'paper' }); });
  await rd.goto(URL0 + '?view=reader&book=b07&theme=smithy-night&lang=en'); await rd.evaluate(() => document.fonts.ready); await rd.waitForTimeout(200);
  await rd.evaluate(() => BS.rd.openPanel('look')); await rd.waitForTimeout(150);
  await rd.screenshot({ path: path.join(SHOT_DIR, 'themeeditor-book-theme-reader-smithy-night-en.png') });
  await rd.context().close();
  // library and reader sample with a custom theme applied
  const cust = await page('view=themes&theme=smithy-night&lang=en');
  await cust.click('[data-fk="dup"]'); await cust.waitForTimeout(40);
  await cust.click('[data-tab="colors"]');
  await cust.evaluate(() => { const i = document.querySelector('.te-row[data-token="--bs-color-accent"] .te-hex'); i.value = '#8FD3B6'; i.dispatchEvent(new Event('change')); });
  await cust.click('[data-fk="use"]'); await cust.waitForTimeout(40);
  await cust.goto(URL0 + '?view=library&theme=smithy-night&lang=en'); await cust.evaluate(() => document.fonts.ready); await cust.waitForTimeout(200);
  await cust.screenshot({ path: path.join(SHOT_DIR, 'themeeditor-custom-applied-library-en.png') });
  await cust.goto(URL0 + '?view=reader&book=b07&theme=smithy-night&lang=en'); await cust.evaluate(() => document.fonts.ready); await cust.waitForTimeout(200);
  await cust.screenshot({ path: path.join(SHOT_DIR, 'themeeditor-custom-applied-reader-en.png') });
  await cust.context().close();
  // import preview and hostile error (TR)
  const hi = await page('view=themes&theme=minimal-light&lang=tr');
  await hi.setInputFiles('input.te-fileinput', { name: 'evil.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ schema: 'booksmith.theme', version: 1, name: 'Evil', tokens: { '--bs-color-bg': 'url(https://evil.example/a.png)' } })) });
  await hi.waitForTimeout(60);
  await hi.screenshot({ path: path.join(SHOT_DIR, 'themeeditor-hostile-error-minimal-light-tr.png') });
  await hi.context().close();
}

await b.close();
console.log(`tarayıcı ve tümü: ${checks} kontrol, ${fails} başarısız`);
process.exit(fails ? 1 : 0);
