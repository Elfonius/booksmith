#!/usr/bin/env node
// check-tokens.mjs — North Star prototype token and design-rule check.
// Pure Node, no dependencies. Rules:
//   hex     : #abc / #aabbcc / #aabbccdd literal color
//   rgb     : rgb/rgba/hsl/hsla/hwb/lab/lch/oklab/oklch/color/color-mix literal color
//   named   : named CSS color (only CSS values and HTML style=)
//   font    : a name other than var(--bs-font-*) and inherit in font-family
//   motion  : transition/animation durations only with var(--bs-motion-*) (0s/0ms allowed)
//   px      : literal px (0 allowed; token-allow.json px_properties exceptions; font-size only var(--bs-font-size-*))
//   media   : no var() in @media; a px breakpoint must be in the token-allow.json media_breakpoints list
//   container: no var() in an @container query; a px breakpoint is allowed only via token-allow.json file_rules (rule: container)
//   z       : no literal z-index of 10 or above (var(--bs-z-*)); 0–9 local stacking is allowed
//   url     : an external resource starting with http:, https:, // in url(...) and @import
//   ext     : external source of link/script/img/iframe/source/video/audio src|href
// In JS files only the contents of string literals (hex, rgb, px) are checked; comments and regex literals are skipped.
// Usage: node check-tokens.mjs [--root <dir>] [--allow <json>] [--help]
// Exit: 0 clean · 1 violations · 2 root/usage/allow file error.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = resolve(here, '..');
const SKIP_DIRS = new Set(['tools', 'screenshots', 'node_modules']);
const SCAN_EXTS = new Set(['.css', '.html', '.js']);
const MOTION_PROPS = new Set(['transition', 'animation', 'animation-duration', 'transition-duration', 'animation-delay', 'transition-delay']);
const NAMED = [
  'black', 'white', 'red', 'green', 'blue', 'yellow', 'orange', 'purple', 'pink', 'brown', 'gray', 'grey', 'silver',
  'gold', 'navy', 'teal', 'maroon', 'olive', 'lime', 'aqua', 'cyan', 'magenta', 'fuchsia', 'indigo', 'violet', 'beige',
  'tan', 'khaki', 'coral', 'salmon', 'crimson', 'tomato', 'orchid', 'plum', 'turquoise', 'wheat', 'ivory', 'lavender',
  'chocolate', 'sienna', 'peru', 'goldenrod', 'darkred', 'darkgreen', 'darkblue', 'darkgray', 'darkgrey', 'darkorange',
  'lightgray', 'lightgrey', 'lightblue', 'lightgreen', 'lightyellow', 'lightcyan', 'midnightblue', 'skyblue', 'steelblue',
  'seagreen', 'slategray', 'dimgray', 'dimgrey', 'whitesmoke', 'snow', 'linen', 'honeydew', 'azure', 'mintcream',
  'ghostwhite', 'cornsilk', 'bisque', 'moccasin', 'peachpuff', 'papayawhip', 'mistyrose', 'lemonchiffon', 'aquamarine',
  'chartreuse', 'springgreen', 'orangered', 'hotpink', 'deeppink', 'royalblue', 'dodgerblue', 'cadetblue', 'rebeccapurple',
];
const NAMED_RE = new RegExp(`(?<![\\w-])(?:${NAMED.join('|')})(?![\\w-])`, 'gi');
const FUNC_COLOR_RE = /(?<![\w-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color-mix|color)\s*\(/gi;
const HEX_RE = /(?<![\w&-])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})(?![\w-])/g;
const PX_RE = /(?<![\w.#-])(-?(?:\d+\.?\d*|\.\d+))px\b/g;

const USAGE = `Kullanım: node check-tokens.mjs [--root <dizin>] [--allow <json>]
  --root   taranacak kök (varsayılan: docs/design/north-star)
  --allow  izin verisi (varsayılan: tools/token-allow.json)
Kurallar: hex rgb named font motion px media container z url ext
Çıkış: 0 temiz · 1 ihlal · 2 kök/kullanım/izin hatası`;

// ---------- arguments ----------
const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  console.log(USAGE);
  process.exit(0);
}
const opt = (name) => {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const v = argv[i + 1];
  if (!v || v.startsWith('--')) {
    console.error(`${name} bir değer ister`);
    process.exit(2);
  }
  return v;
};
const root = opt('--root') ? resolve(opt('--root')) : DEFAULT_ROOT;
const allowPath = opt('--allow') ? resolve(opt('--allow')) : join(here, 'token-allow.json');
const rel = (p) => relative(process.cwd(), p).split(sep).join('/') || '.';
const showRel = (p) => relative(root, p).split(sep).join('/');

if (!existsSync(root) || !statSync(root).isDirectory()) {
  console.error(`kök bulunamadı: ${rel(root)} — north-star klasörü henüz yok ya da --root yanlış`);
  process.exit(2);
}

// ---------- allow data ----------
let allow = { px_properties: {}, media_breakpoints: [], file_rules: [] };
if (existsSync(allowPath)) {
  try {
    allow = { ...allow, ...JSON.parse(readFileSync(allowPath, 'utf8')) };
  } catch (e) {
    console.error(`izin dosyası okunamadı: ${rel(allowPath)}: ${e.message}`);
    process.exit(2);
  }
}
for (const r of allow.file_rules ?? []) {
  if (!r.file || !r.rule || !r.reason) {
    console.error(`izin kaydında file, rule ve reason zorunlu: ${JSON.stringify(r)}`);
    process.exit(2);
  }
}

// ---------- file list ----------
function walk(dir, out) {
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith('.') || SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (SCAN_EXTS.has(extname(name).toLowerCase())) out.push(p);
  }
  return out;
}
const files = walk(root, []);
console.log(`check-tokens — kök: ${rel(root)} · ${files.length} dosya`);
if (files.length === 0) {
  console.log('uyarı: taranacak css/html/js dosyası yok — kontrol atlandı, exit 0');
  process.exit(0);
}

// ---------- violation collection ----------
const violations = [];
let suppressed = 0;
const blank = (s) => s.replace(/[^\n]/g, ' ');

function lineStartsOf(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  return starts;
}
function lineCol(ctx, idx) {
  const ls = ctx.lineStarts;
  let lo = 0, hi = ls.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ls[mid] <= idx) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo + 1, col: idx - ls[lo] + 1 };
}
function isAllowed(file, line, rule) {
  return (allow.file_rules ?? []).some(
    (r) => r.file === file && r.rule === rule && (r.line === undefined || r.line === line),
  );
}
function report(ctx, idx, rule, msg) {
  const { line, col } = lineCol(ctx, idx);
  if (isAllowed(ctx.rel, line, rule)) {
    suppressed++;
    return;
  }
  violations.push({ file: ctx.rel, line, col, rule, msg });
}

// ---------- rule checks ----------
function checkColors(ctx, stripped, vs) {
  for (const m of stripped.matchAll(HEX_RE)) report(ctx, vs + m.index, 'hex', `literal renk ${m[0]}; --bs-color-* token kullan`);
  for (const m of stripped.matchAll(FUNC_COLOR_RE)) report(ctx, vs + m.index, 'rgb', `literal renk fonksiyonu ${m[0].trim()}; token kullan`);
  for (const m of stripped.matchAll(NAMED_RE)) report(ctx, vs + m.index, 'named', `adlandırılmış renk ${m[0]}; token kullan`);
}
function checkFontFamily(ctx, value, vs) {
  for (const m of value.matchAll(/[^,]+/g)) {
    const item = m[0].trim().replace(/^['"]|['"]$/g, '');
    if (!item) continue;
    const ok = item === 'inherit' || /^var\(\s*--bs-font-[\w-]+\s*\)$/.test(item);
    if (!ok) report(ctx, vs + m.index, 'font', `font-family token dışı yazı tipi: ${item}; var(--bs-font-*) kullan`);
  }
}
function checkMotion(ctx, value, vs) {
  const rest = value.replace(/var\(\s*--bs-motion-[\w-]+\s*\)/g, blank);
  for (const m of rest.matchAll(/(?<![\w.])(\d*\.?\d+)(ms|s)\b/g)) {
    if (parseFloat(m[1]) !== 0) report(ctx, vs + m.index, 'motion', `süre literal ${m[0]}; yalnız var(--bs-motion-*)`);
  }
}
function checkPx(ctx, stripped, vs, prop) {
  const allowedNums = (allow.px_properties ?? {})[prop] ?? [];
  for (const m of stripped.matchAll(PX_RE)) {
    const n = parseFloat(m[1]);
    if (n === 0 || allowedNums.includes(n)) continue;
    report(ctx, vs + m.index, 'px', `literal px ${m[0]}; sanat pikseli için calc(var(--bs-px) * n)`);
  }
}
function checkDecl(ctx, prop, value, vs) {
  // url(...) and quoted text are masked before the color/px check (length is preserved, indexes do not shift).
  const stripped = value.replace(/url\([^)]*\)/gi, blank).replace(/"[^"]*"|'[^']*'/g, blank);
  checkColors(ctx, stripped, vs);
  if (prop === 'font-family') checkFontFamily(ctx, value, vs);
  if (MOTION_PROPS.has(prop)) checkMotion(ctx, value, vs);
  if (prop === 'z-index') { checkZ(ctx, value, vs); return; }
  if (prop === 'font-size') {
    const v = value.trim();
    if (!(/^var\(\s*--bs-font-size[\w-]*\s*\)$/.test(v) || v === 'inherit')) {
      report(ctx, vs, 'font', `font-size yalnız var(--bs-font-size-*) ile: ${v}`);
    }
    return;
  }
  checkPx(ctx, stripped, vs, prop);
}
function checkMedia(ctx, prelude, ps) {
  if (/var\(/.test(prelude)) report(ctx, ps, 'media', '@media sorgusunda var() kullanılamaz; kırılma noktasını sabit yaz');
  for (const m of prelude.matchAll(PX_RE)) {
    const n = parseFloat(m[1]);
    if (!(allow.media_breakpoints ?? []).includes(n)) {
      report(ctx, ps + m.index, 'media', `kırılma noktası izin listesinde değil: ${m[0]}`);
    }
  }
}
// @container: breakpoint px values cannot be expressed with a token (var() is invalid in this query). Each literal
// is allowed in token-allow.json file_rules with rule "container" and a reason (file + line).
function checkContainer(ctx, prelude, ps) {
  if (/var\(/.test(prelude)) report(ctx, ps, 'container', '@container sorgusunda var() kullanılamaz; kesme noktasını sabit yaz');
  for (const m of prelude.matchAll(PX_RE)) {
    if (parseFloat(m[1]) !== 0) report(ctx, ps + m.index, 'container', `@container kesme noktası literal ${m[0]}; yalnız token-allow.json (rule: container) ile izinli`);
  }
}
// z-index: a literal of 10 or above is forbidden (var(--bs-z-*) is used); 0–9 local stacking is allowed.
function checkZ(ctx, value, vs) {
  const n = Number(value.trim());
  if (Number.isInteger(n) && n >= 10) report(ctx, vs, 'z', `z-index literal ${n}; var(--bs-z-*) kullan (10 ve üzeri katman token'la)`);
}

// CSS body (or style= value): split by {, }, ;; separate prefix (selector/@media) and declaration.
function scanCssRange(ctx, masked, start, end) {
  const body = masked.slice(start, end) + ';';
  for (const m of body.matchAll(/([^{};]*)([{};])/g)) {
    const seg = m[1];
    const segStart = start + m.index;
    if (m[2] === '{') {
      if (/^\s*@media\b/i.test(seg)) checkMedia(ctx, seg, segStart);
      else if (/^\s*@container\b/i.test(seg)) checkContainer(ctx, seg, segStart);
      continue;
    }
    const dm = /^(\s*)([a-zA-Z-]+)\s*:\s*/.exec(seg);
    if (!dm) continue;
    const prop = dm[2].toLowerCase();
    const value = seg.slice(dm[0].length).replace(/\s+$/, '');
    checkDecl(ctx, prop, value, segStart + dm[0].length);
  }
}
function scanUrls(ctx, masked) {
  // @import url(...) is counted in a separate rule; not double reported here
  for (const m of masked.matchAll(/(?<!@import\s*)url\(\s*['"]?\s*(?:https?:)?\/\//gi)) report(ctx, m.index, 'url', 'dış kaynak url(...) yasak; yerel dosya kullan');
  for (const m of masked.matchAll(/@import\s+(?:url\(\s*)?['"]?\s*(?:https?:)?\/\//gi)) report(ctx, m.index, 'url', '@import dış kaynak yasak');
}
function scanJs(ctx, s, base) {
  let i = 0;
  let prev = '';
  const n = s.length;
  while (i < n) {
    const c = s[i];
    const d = s[i + 1];
    if (c === '/' && d === '/') {
      while (i < n && s[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && d === '*') {
      const e = s.indexOf('*/', i + 2);
      i = e < 0 ? n : e + 2;
      continue;
    }
    if (c === '/' && (prev === '' || '(,=:[!&|?{};+-*%<>~^'.includes(prev))) {
      // regex literal: skip
      i++;
      let inClass = false;
      while (i < n) {
        const ch = s[i];
        if (ch === '\\') { i += 2; continue; }
        if (ch === '\n') break;
        if (inClass) { if (ch === ']') inClass = false; }
        else if (ch === '[') inClass = true;
        else if (ch === '/') { i++; break; }
        i++;
      }
      prev = '/';
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      const st = i + 1;
      i++;
      while (i < n && s[i] !== c) {
        if (s[i] === '\\') i++;
        i++;
      }
      const body = s.slice(st, i);
      scanStringBody(ctx, body, base + st);
      i++;
      prev = c;
      continue;
    }
    if (!/\s/.test(c)) prev = c;
    i++;
  }
}
function scanStringBody(ctx, body, bs) {
  for (const m of body.matchAll(HEX_RE)) report(ctx, bs + m.index, 'hex', `literal renk ${m[0]} metin içinde; token kullan`);
  for (const m of body.matchAll(FUNC_COLOR_RE)) report(ctx, bs + m.index, 'rgb', `literal renk fonksiyonu metin içinde: ${m[0].trim()}`);
  for (const m of body.matchAll(PX_RE)) {
    if (parseFloat(m[1]) !== 0) report(ctx, bs + m.index, 'px', `literal px ${m[0]} metin içinde; token kullan`);
  }
}

// ---------- scan by file type ----------
function scanCssFile(ctx) {
  const masked = ctx.text.replace(/\/\*[\s\S]*?\*\//g, blank);
  scanCssRange(ctx, masked, 0, masked.length);
  scanUrls(ctx, masked);
}
function scanHtmlFile(ctx) {
  const masked = ctx.text.replace(/<!--[\s\S]*?-->/g, blank);
  for (const m of masked.matchAll(/(<style\b[^>]*>)([\s\S]*?)<\/style>/gi)) {
    const start = m.index + m[1].length;
    scanCssRange(ctx, masked, start, start + m[2].length);
  }
  for (const m of masked.matchAll(/\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const quoteAt = m[0].search(/["']/);
    const start = m.index + quoteAt + 1;
    const content = m[1] ?? m[2];
    scanCssRange(ctx, masked, start, start + content.length);
  }
  for (const m of masked.matchAll(/(<script\b(?![^>]*\bsrc\s*=)[^>]*>)([\s\S]*?)<\/script>/gi)) {
    const start = m.index + m[1].length;
    scanJs(ctx, masked.slice(start, start + m[2].length), start);
  }
  scanUrls(ctx, masked);
  for (const m of masked.matchAll(/<(link|script|img|iframe|source|video|audio)\b[^>]*?\b(?:src|href)\s*=\s*["']?\s*(?:https?:)?\/\//gi)) {
    report(ctx, m.index, 'ext', `dış kaynak <${m[1]}> yasak; yerel dosya kullan`);
  }
}

for (const f of files) {
  const text = readFileSync(f, 'utf8');
  const ctx = { rel: showRel(f), text, lineStarts: lineStartsOf(text) };
  const ext = extname(f).toLowerCase();
  if (ext === '.css') scanCssFile(ctx);
  else if (ext === '.html') scanHtmlFile(ctx);
  else scanJs(ctx, text, 0);
}

// ---------- output ----------
violations.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.col - b.col);
for (const v of violations) console.log(`${v.file}:${v.line}:${v.col} ${v.rule} ${v.msg}`);
const byRule = {};
for (const v of violations) byRule[v.rule] = (byRule[v.rule] ?? 0) + 1;
const ruleSummary = Object.entries(byRule).map(([k, n]) => `${k}=${n}`).join(' ') || '-';
console.log('');
console.log(`Özet: ${files.length} dosya · ${violations.length} ihlal (${ruleSummary}) · ${suppressed} izinli (token-allow.json)`);
console.log(violations.length ? `Sonuç: ${violations.length} ihlal — exit 1` : 'Sonuç: tüm token kuralları geçti — exit 0');
process.exit(violations.length ? 1 : 0);
