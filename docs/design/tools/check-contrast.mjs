#!/usr/bin/env node
// check-contrast.mjs — BookSmith identity pack v2 contrast and token check.
// Pure Node, no dependencies. Four jobs:
//   (1) token sets are exactly equal across the four app variants, and across the five reading themes; required tokens exist,
//   (2) app-theme pairs: APP_PAIRS data (text >= 4.5, large text and UI component >= 3) in every variant,
//   (3) reading themes: text/ground, muted text, link, selection, text over the 5 highlights (>= 4.5) and highlight visibility,
//   (4) theme independent: --bs-hl-ink over solid highlight colors (>= 4.5); the Lantern's blue light share.
// The threshold is never loosened: if a pair fails, the token is fixed. Pairs are maintained in the data tables below.
// Usage: node docs/design/tools/check-contrast.mjs [--css <tokens.css>] [--report <file>]
// Exit: 0 if all pairs pass, otherwise 1.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const cssPath = opt('--css') ? resolve(opt('--css')) : resolve(here, '../identity/tokens.css');
const reportPath = opt('--report') ? resolve(opt('--report')) : null;
const css = readFileSync(cssPath, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

// ---------- CSS parsing ----------
const blocks = [];
for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
  const decls = {};
  for (const d of m[2].split(';')) {
    const i = d.indexOf(':');
    if (i < 0) continue;
    const k = d.slice(0, i).trim();
    if (k.startsWith('--')) decls[k] = d.slice(i + 1).trim();
  }
  blocks.push({ selector: m[1].trim(), decls });
}
const find = (needle) => {
  const b = blocks.find((x) => x.selector.includes(needle));
  if (!b) throw new Error(`tokens.css içinde blok yok: ${needle}`);
  return b.decls;
};
const BASE = blocks.find((b) => b.selector === ':root').decls;

const APP_THEMES = ['smithy-day', 'smithy-night', 'minimal-light', 'minimal-dark'];
const APP_LABEL = { 'smithy-day': 'Demirhane Gündüz', 'smithy-night': 'Demirhane Gece', 'minimal-light': 'Sade Açık', 'minimal-dark': 'Sade Koyu' };
const READ_THEMES = ['paper', 'sepia', 'dark', 'eink', 'lantern'];
const READ_LABEL = { paper: 'Kağıt', sepia: 'Sepya', dark: 'Koyu', eink: 'E-mürekkep', lantern: 'Fener' };
const HL = ['yellow', 'green', 'blue', 'pink', 'purple'];
const HL_LABEL = { yellow: 'Önemli/sarı', green: 'Fikir/yeşil', blue: 'Tanım/mavi', pink: 'Soru/pembe', purple: 'Alıntı/mor' };

const APP = Object.fromEntries(APP_THEMES.map((t) => [t, find(`data-theme="${t}"`)]));
const READ = Object.fromEntries(READ_THEMES.map((t) => [t, find(`data-reading-theme="${t}"`)]));

// var() resolution: theme scope first, then :root
function resolveVar(value, scope, depth = 0) {
  if (depth > 8) throw new Error(`var() döngüsü: ${value}`);
  const m = value.match(/^var\(\s*(--[\w-]+)\s*\)$/);
  if (!m) return value;
  const next = scope[m[1]] ?? BASE[m[1]];
  if (next === undefined) throw new Error(`Tanımsız token: ${m[1]}`);
  return resolveVar(next, scope, depth + 1);
}
function parseColor(v) {
  v = v.trim();
  let m = v.match(/^#([0-9a-f]{6})$/i);
  if (m) {
    const n = parseInt(m[1], 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 };
  }
  m = v.match(/^#([0-9a-f]{3})$/i);
  if (m) return { r: parseInt(m[1][0] + m[1][0], 16), g: parseInt(m[1][1] + m[1][1], 16), b: parseInt(m[1][2] + m[1][2], 16), a: 1 };
  m = v.match(/^rgb\(\s*(\d+)\s+(\d+)\s+(\d+)(?:\s*\/\s*([\d.]+))?\s*\)$/i);
  if (m) return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] };
  throw new Error(`Renk ayrıştırılamadı: ${v}`);
}
const color = (scope, token) => {
  const raw = scope[token] ?? BASE[token];
  if (raw === undefined) throw new Error(`Token yok: ${token}`);
  return parseColor(resolveVar(raw, scope));
};

// ---------- color math (WCAG 2.x) ----------
const roundC = (c) => ({ ...c, r: Math.round(c.r), g: Math.round(c.g), b: Math.round(c.b) });
const over = (fg, bg) => roundC({
  r: fg.r * fg.a + bg.r * (1 - fg.a),
  g: fg.g * fg.a + bg.g * (1 - fg.a),
  b: fg.b * fg.a + bg.b * (1 - fg.a),
  a: 1,
});
const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const lum = (c) => 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
const ratio = (a, b) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

// ---------- output ----------
const out = [];
const log = (s = '') => out.push(s);
let failures = 0;
let evaluated = 0;
const fail = (msg) => { failures++; log('HATA: ' + msg); };
const lows = []; // lowest ratios (summary)
function record(scopeLabel, id, ground, r, min) {
  evaluated++;
  const ok = r >= min;
  lows.push({ scopeLabel, id, ground, r, min, ok });
  if (!ok) fail(`${scopeLabel} / ${id} / ${ground}: ${r.toFixed(2)} < eşik ${min}`);
  return ok;
}

// ---------- (1) token set equality and required tokens ----------
const REQUIRED_APP = [
  'bg', 'surface', 'surface-inset', 'surface-raised', 'surface-inverse',
  'text', 'text-secondary', 'text-faint', 'text-inverse',
  'accent', 'accent-hover', 'accent-active', 'on-accent', 'accent-text', 'accent-soft',
  'state-hover', 'state-selected', 'state-active', 'on-selected', 'marker',
  'border', 'border-strong', 'focus', 'focus-inner',
  'danger', 'warning', 'success', 'info', 'danger-soft', 'warning-soft', 'success-soft', 'info-soft',
  'badge-bg', 'badge-text', 'seal', 'on-seal',
  'progress-track', 'progress-start', 'progress-mid', 'progress-end', 'progress-done',
  'shadow', 'shade-1', 'shade-2', 'shade-3', 'glow-1', 'glow-2', 'glow-3',
  'scrollbar-track', 'scrollbar-thumb', 'scrollbar-thumb-hover',
  'wood', 'wood-dark', 'wood-light', 'brass', 'iron', 'ember', 'lantern', 'sky', 'rug',
].map((n) => `--bs-color-${n}`).concat([
  '--bs-font-display', '--bs-font-display-weight', '--bs-font-display-tracking',
  '--bs-radius-sm', '--bs-radius-md', '--bs-radius-lg', '--bs-border-width',
  '--bs-shadow-1', '--bs-shadow-2', '--bs-shadow-cover', '--bs-focus-ring',
]);
const REQUIRED_READ = ['bg', 'text', 'muted', 'link', 'selection', 'rule'].map((n) => `--bs-reader-${n}`)
  .concat(HL.map((h) => `--bs-hl-${h}`));

function checkSets(group, labels, keysRequired) {
  const names = Object.keys(group);
  const ref = new Set(Object.keys(group[names[0]]));
  for (const n of names) {
    const s = new Set(Object.keys(group[n]));
    for (const k of keysRequired) if (!s.has(k)) fail(`token kümesi: "${labels[n]}" zorunlu ${k} tanımlamıyor`);
    for (const k of ref) if (!s.has(k)) fail(`token kümesi: "${labels[n]}" varyantında eksik ${k} (${labels[names[0]]}'de var)`);
    for (const k of s) if (!ref.has(k)) fail(`token kümesi: "${labels[n]}" varyantında fazla ${k} (${labels[names[0]]}'de yok)`);
  }
  return ref.size;
}
const nApp = checkSets(APP, APP_LABEL, REQUIRED_APP);
const nRead = checkSets(READ, READ_LABEL, REQUIRED_READ);
log(`Token kümesi: uygulama teması ${nApp} token x ${APP_THEMES.length} varyant; okuma teması ${nRead} token x ${READ_THEMES.length} tema${failures ? ' — FARKLI' : ' — eşit'}`);

// ---------- (2) app theme pairs (data) ----------
const SURF = ['bg', 'surface', 'surface-inset', 'surface-raised'];
const SURF_NOBG = ['surface', 'surface-inset', 'surface-raised'];
// { id, fg, grounds, min, skip? } ; fg and grounds are --bs-color-* suffixes.
// skip: { theme: [ground, ...] } those grounds are dropped from the pair in that theme (the reason is next to it; the threshold is not loosened, the pair does not occur in real use).
const APP_PAIRS = [
  // text (>= 4.5)
  { id: 'Metin', fg: 'text', grounds: SURF, min: 4.5 },
  { id: 'İkincil metin', fg: 'text-secondary', grounds: SURF, min: 4.5 },
  // Muted text is not used on the outer ground (frame wood); it is on panels. In Minimal the canvas = bg, so bg is included.
  { id: 'Soluk metin', fg: 'text-faint', grounds: SURF, min: 4.5, skip: { 'smithy-day': ['bg'], 'smithy-night': [] } },
  { id: 'Vurgu metni (kor/kil)', fg: 'accent-text', grounds: SURF, min: 4.5, skip: { 'smithy-day': ['bg'] } },
  { id: 'Hata metni', fg: 'danger', grounds: SURF, min: 4.5, skip: { 'smithy-day': ['bg'] } },
  { id: 'Uyarı metni', fg: 'warning', grounds: SURF, min: 4.5, skip: { 'smithy-day': ['bg'] } },
  { id: 'Başarı metni', fg: 'success', grounds: SURF, min: 4.5, skip: { 'smithy-day': ['bg'] } },
  { id: 'Bilgi metni', fg: 'info', grounds: SURF, min: 4.5, skip: { 'smithy-day': ['bg'] } },
  // Workshop item shelf: the name label sits on the wooden board (dark text in Smithy day, light text at night).
  { id: 'Atölye raf etiketi (gündüz)', fg: 'on-selected', grounds: ['wood'], min: 4.5, skip: { 'smithy-night': ['wood'], 'minimal-light': ['wood'], 'minimal-dark': ['wood'] } },
  { id: 'Atölye raf etiketi (gece)', fg: 'text', grounds: ['wood'], min: 4.5, skip: { 'smithy-day': ['wood'], 'minimal-light': ['wood'], 'minimal-dark': ['wood'] } },
  { id: 'Ters metin / ters yüzey', fg: 'text-inverse', grounds: ['surface-inverse'], min: 4.5 },
  { id: 'Vurgu üstü metin', fg: 'on-accent', grounds: ['accent', 'accent-hover', 'accent-active'], min: 4.5 },
  { id: 'Vurgu-yumuşak üstü metin', fg: 'text', grounds: ['accent-soft'], min: 4.5 },
  { id: 'Hover üstü metin', fg: 'text', grounds: ['state-hover', 'state-active'], min: 4.5 },
  { id: 'Seçili üstü metin', fg: 'on-selected', grounds: ['state-selected'], min: 4.5 },
  // Search result list: in the selected row the matching part is drawn inverted (ground on-selected, text state-selected).
  { id: 'Seçili satırda işaretli parça', fg: 'state-selected', grounds: ['on-selected'], min: 4.5 },
  { id: 'Rozet metni', fg: 'badge-text', grounds: ['badge-bg'], min: 4.5 },
  { id: 'Mühür metni', fg: 'on-seal', grounds: ['seal'], min: 4.5 },
  { id: 'Hata yumuşak üstü', fg: 'danger', grounds: ['danger-soft'], min: 4.5 },
  { id: 'Uyarı yumuşak üstü', fg: 'warning', grounds: ['warning-soft'], min: 4.5 },
  { id: 'Başarı yumuşak üstü', fg: 'success', grounds: ['success-soft'], min: 4.5 },
  { id: 'Bilgi yumuşak üstü', fg: 'info', grounds: ['info-soft'], min: 4.5 },
  { id: 'Metin / durum yumuşak', fg: 'text', grounds: ['danger-soft', 'warning-soft', 'success-soft', 'info-soft'], min: 4.5 },
  // UI component and large text (>= 3)
  { id: 'Güçlü kenar (form alanı)', fg: 'border-strong', grounds: SURF, min: 3 },
  { id: 'Odak halkası / yüzey', fg: 'focus', grounds: SURF, min: 3 },
  { id: 'Odak halkası / iç halka', fg: 'focus', grounds: ['focus-inner'], min: 3 },
  { id: 'Seçili işareti / vurgu-yumuşak', fg: 'marker', grounds: ['accent-soft', 'state-selected'], min: 3, skip: { 'smithy-night': ['state-selected'], 'minimal-light': ['state-selected'], 'minimal-dark': ['state-selected'] } },
  { id: 'Seçili işareti / yüzey', fg: 'marker', grounds: SURF_NOBG, min: 3 },
  { id: 'İlerleme dolgusu başlangıç / iz', fg: 'progress-start', grounds: ['progress-track'], min: 3 },
  { id: 'İlerleme dolgusu orta / iz', fg: 'progress-mid', grounds: ['progress-track'], min: 3 },
  { id: 'İlerleme dolgusu son / iz', fg: 'progress-end', grounds: ['progress-track'], min: 3 },
  { id: 'Kaydırma tutamağı / iz', fg: 'scrollbar-thumb', grounds: ['scrollbar-track'], min: 3 },
  { id: 'Kaydırma tutamağı (hover) / iz', fg: 'scrollbar-thumb-hover', grounds: ['scrollbar-track'], min: 3 },
];
// In the selected-marker pair, 'state-selected' is meaningful only in Smithy Day (marker dark, fill honey yellow);
// at night the marker is not used over selected orange (there the dark right-stone marker is a sprite), in Minimal selected = soft tint.

log('');
log('Uygulama teması — çift başına en kötü zemin (oran / eşik)');
const hdr = ['Çift'.padEnd(36), ...APP_THEMES.map((t) => APP_LABEL[t].padEnd(24))];
log(hdr.join(' '));
const rowsByPair = APP_PAIRS.map(() => ({}));
const detail = [];
for (const t of APP_THEMES) {
  const scope = APP[t];
  APP_PAIRS.forEach((p, pi) => {
    const grounds = p.grounds.filter((g) => !(p.skip?.[t] ?? []).includes(g));
    let worst = Infinity; let worstGround = '';
    for (const g of grounds) {
      const r = ratio(color(scope, `--bs-color-${p.fg}`), color(scope, `--bs-color-${g}`));
      record(APP_LABEL[t], p.id, g, r, p.min);
      detail.push(`${APP_LABEL[t].padEnd(18)} ${p.id.padEnd(36)} ${p.fg} / ${g}`.padEnd(100) + ` ${r.toFixed(2).padStart(6)}  (>= ${p.min})  ${r >= p.min ? 'geçti' : 'KALDI'}`);
      if (r < worst) { worst = r; worstGround = g; }
    }
    rowsByPair[pi][t] = { worst, worstGround, min: p.min };
  });
}
APP_PAIRS.forEach((p, pi) => {
  const cells = APP_THEMES.map((t) => {
    const c = rowsByPair[pi][t];
    return (c.worst === Infinity ? '—' : `${c.worst.toFixed(2)} / ${c.min}`).padEnd(24);
  });
  log([p.id.padEnd(36), ...cells].join(' '));
});

// ---------- (3) reading themes ----------
log('');
log('Okuma temaları — metin/zemin, soluk metin, bağlantı, seçim ve highlight üstünde metin (en düşük) / highlight görünürlüğü');
const HL_VISIBLE = 1.15; // the ratio of the highlight fill to the page ground must be at least this (so it stays visible; not a WCAG requirement, a package criterion)
const readingDetail = [];
for (const rt of READ_THEMES) {
  const scope = READ[rt];
  const label = `Okuma ${READ_LABEL[rt]}`;
  const bg = color(scope, '--bs-reader-bg');
  const tx = color(scope, '--bs-reader-text');
  const r0 = ratio(tx, bg);
  record(label, 'Metin / zemin', 'reader-bg', r0, 4.5);
  const rMuted = ratio(color(scope, '--bs-reader-muted'), bg);
  record(label, 'Soluk metin / zemin', 'reader-bg', rMuted, 4.5);
  const rLink = ratio(color(scope, '--bs-reader-link'), bg);
  record(label, 'Bağlantı / zemin', 'reader-bg', rLink, 4.5);
  // Bookmark ribbon (Minimal; above the reading page): at rest --bs-reader-muted at 0.85 opacity, on hover/press --bs-reader-link;
  // its color comes from the reading theme, not the app theme, so four app themes x every reading theme give the same ratio (>= 3, UI component).
  record(label, 'Yer imi kurdelesi (dinlenme) / zemin', 'reader-bg', ratio(over({ ...color(scope, '--bs-reader-muted'), a: 0.85 }, bg), bg), 3);
  record(label, 'Yer imi kurdelesi (hover/basılı) / zemin', 'reader-bg', rLink, 3);
  const sel = color(scope, '--bs-reader-selection');
  const selComp = sel.a < 1 ? over(sel, bg) : sel;
  const rSel = ratio(tx, selComp);
  record(label, 'Metin / seçim', 'reader-selection', rSel, 4.5);
  const rSelVis = ratio(selComp, bg);
  record(label, 'Seçim görünürlüğü', 'reader-bg', rSelVis, 1.35);
  let lowTxt = Infinity; let lowName = ''; let lowAlpha = 0; let lowVis = Infinity; let lowVisName = '';
  for (const h of HL) {
    const fill = color(scope, `--bs-hl-${h}`);
    const comp = over(fill, bg);
    const rt2 = ratio(tx, comp);
    record(label, `Metin / highlight ${HL_LABEL[h]}`, 'reader-bg+hl', rt2, 4.5);
    readingDetail.push(`${label.padEnd(18)} metin / ${HL_LABEL[h].padEnd(12)} üstünde  ${rt2.toFixed(2).padStart(6)}  (>= 4.5)`);
    if (rt2 < lowTxt) [lowTxt, lowName, lowAlpha] = [rt2, h, fill.a];
    const vis = ratio(comp, bg);
    record(label, `Highlight görünürlüğü ${HL_LABEL[h]}`, 'reader-bg', vis, HL_VISIBLE);
    if (vis < lowVis) [lowVis, lowVisName] = [vis, h];
  }
  log(`${label.padEnd(18)} metin ${r0.toFixed(2)}  soluk ${rMuted.toFixed(2)}  bağlantı ${rLink.toFixed(2)}  seçim ${rSel.toFixed(2)}  highlight en düşük ${lowTxt.toFixed(2)} (${HL_LABEL[lowName]}, alfa ${lowAlpha})  görünürlük en düşük ${lowVis.toFixed(2)} (${HL_LABEL[lowVisName]})`);
}

// ---------- (4) theme independent ----------
log('');
log('Tema bağımsız — dolu highlight üstünde metin (--bs-hl-ink)');
const ink = parseColor(resolveVar(BASE['--bs-hl-ink'], BASE));
for (const h of HL) {
  const solid = parseColor(resolveVar(BASE[`--bs-hl-${h}-solid`], BASE));
  const r = ratio(ink, solid);
  record('Tema bağımsız', `hl-ink / ${HL_LABEL[h]} dolu`, 'solid', r, 4.5);
  log(`  ${HL_LABEL[h].padEnd(14)} ${r.toFixed(2)}`);
}
// Lantern: blue light share = B / (R+G+B) (both text and ground are below the limit)
const BLUE_MAX = 0.22;
const lantern = READ.lantern;
for (const [name, tok] of [['metin', '--bs-reader-text'], ['zemin', '--bs-reader-bg'], ['bağlantı', '--bs-reader-link']]) {
  const c = color(lantern, tok);
  const share = c.b / (c.r + c.g + c.b);
  evaluated++;
  log(`Fener mavi ışık payı (${name}): ${(share * 100).toFixed(1)}% (<= ${BLUE_MAX * 100}%)`);
  if (share > BLUE_MAX) fail(`Fener ${name}: mavi payı ${(share * 100).toFixed(1)}% > ${BLUE_MAX * 100}%`);
}

// ---------- summary ----------
const minAll = lows.reduce((a, b) => (b.r < a.r ? b : a));
const textLows = lows.filter((x) => x.min === 4.5);
const uiLows = lows.filter((x) => x.min === 3);
const minText = textLows.reduce((a, b) => (b.r < a.r ? b : a));
const minUi = uiLows.reduce((a, b) => (b.r < a.r ? b : a));
log('');
log(`Toplam ${evaluated} çift/ölçü değerlendirildi (${lows.length} oran).`);
log(`En düşük metin oranı (eşik 4.5): ${minText.r.toFixed(2)} — ${minText.scopeLabel} / ${minText.id} / ${minText.ground}`);
log(`En düşük UI/büyük oran (eşik 3): ${minUi.r.toFixed(2)} — ${minUi.scopeLabel} / ${minUi.id} / ${minUi.ground}`);
const wcagLows = lows.filter(
  (x) => !x.id.startsWith('Highlight görünürlüğü') && !x.id.startsWith('Seçim görünürlüğü'),
);
const tight = [...wcagLows].sort((a, b) => a.r / a.min - b.r / b.min)[0];
log(`Eşiğe en yakın WCAG çifti: ${tight.r.toFixed(2)} (eşik ${tight.min}) — ${tight.scopeLabel} / ${tight.id} / ${tight.ground}`);
const visLows = lows.filter((x) => x.id.startsWith('Highlight görünürlüğü'));
const minVis = visLows.reduce((a, b) => (b.r < a.r ? b : a));
log(`Highlight görünürlüğü (paket kriteri >= ${HL_VISIBLE}) en düşük: ${minVis.r.toFixed(2)} — ${minVis.scopeLabel} / ${minVis.id}`);
log('');
log('--- Ayrıntı: uygulama teması, her çift x her zemin ---');
detail.forEach((l) => log(l));
log('');
log('--- Ayrıntı: okuma teması x highlight (metin üstünde) ---');
readingDetail.forEach((l) => log(l));
log('');
log(failures ? `${failures} hata — exit 1` : 'Tüm kontroller geçti — exit 0');

const text = out.join('\n') + '\n';
process.stdout.write(text);
if (reportPath) writeFileSync(reportPath, text, 'utf8');
process.exit(failures ? 1 : 0);
