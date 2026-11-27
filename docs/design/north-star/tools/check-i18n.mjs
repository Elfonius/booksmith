#!/usr/bin/env node
// check-i18n.mjs — North Star prototype TR/EN dictionary and embedded-text check.
// Pure Node, no dependencies. Dictionaries (i18n*.js, views/i18n*.js) are loaded inside node:vm with a BS.i18n.add stub;
// if a dictionary touches the DOM or the network, it is a load error.
// Violations (exit 1):
//   lang        : BS.i18n.add language is not tr/en
//   keys        : the tr and en key sets are not equal (missing/extra are listed)
//   empty       : empty or whitespace-only value, or a non-text value
//   param       : {param} placeholders do not match between tr/en
//   dup         : the same key is defined twice in the same language
//   load        : the dictionary file could not be loaded
//   missing-key : BS.t('x.y') or data-i18n="x.y" is not in the dictionary
//   embedded    : visible text outside the dictionary in views/*.js, app.js, index.html
// Warnings (do not affect exit): tr-word, dynkey, intl, case
// Allow data: tools/i18n-allow.json → {"items":[{file, rule, match?|line?, reason}]}
// Usage: node check-i18n.mjs [--root <dir>] [--allow <json>] [--help]
// Exit: 0 clean (warnings possible) · 1 violation · 2 root/usage/allow error.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = resolve(here, '..');
const LANGS = ['tr', 'en'];
const LETTERS = 'A-Za-zÇĞİÖŞÜçğıöşü';
const URL_RE = /(?:https?:\/\/|www\.)\S+/g;
// Signs of lost Turkish letters: the ASCII form is searched only as a whole word (case folding only for ASCII).
const TR_WORDS = [
  ['kütüphane', 'kutuphane'], ['ışık', 'isik'], ['şimdi', 'simdi'], ['ağaç', 'agac'], ['öğrenci', 'ogrenci'],
  ['yönetim', 'yonetim'], ['çıkış', 'cikis'], ['güncelle', 'guncelle'], ['değiştir', 'degistir'], ['düğme', 'dugme'],
  ['görünüm', 'gorunum'], ['işlem', 'islem'], ['bölüm', 'bolum'], ['gündüz', 'gunduz'], ['açıklama', 'aciklama'],
  ['İçindekiler', 'Icindekiler'], ['çözünürlük', 'cozunurluk'], ['arayüz', 'arayuz'], ['geçmiş', 'gecmis'], ['yazı', 'yazi'],
];
const ATTR_TEXT = new Set(['title', 'placeholder', 'aria-label', 'alt']);

const USAGE = `Kullanım: node check-i18n.mjs [--root <dizin>] [--allow <json>]
  --root   taranacak kök (varsayılan: docs/design/north-star)
  --allow  izin verisi (varsayılan: tools/i18n-allow.json)
Kurallar: lang keys empty param dup load missing-key embedded (ihlal)
          tr-word dynkey intl case (uyarı)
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
const allowPath = opt('--allow') ? resolve(opt('--allow')) : join(here, 'i18n-allow.json');
const rel = (p) => relative(process.cwd(), p).split(sep).join('/') || '.';
const showRel = (p) => relative(root, p).split(sep).join('/');

if (!existsSync(root) || !statSync(root).isDirectory()) {
  console.error(`kök bulunamadı: ${rel(root)} — north-star klasörü henüz yok ya da --root yanlış`);
  process.exit(2);
}

// ---------- allow data ----------
let allow = { items: [] };
if (existsSync(allowPath)) {
  try {
    allow = { ...allow, ...JSON.parse(readFileSync(allowPath, 'utf8')) };
  } catch (e) {
    console.error(`izin dosyası okunamadı: ${rel(allowPath)}: ${e.message}`);
    process.exit(2);
  }
}
for (const it of allow.items ?? []) {
  if (!it.file || !it.rule || !it.reason) {
    console.error(`izin kaydında file, rule ve reason zorunlu: ${JSON.stringify(it)}`);
    process.exit(2);
  }
}

// ---------- helpers ----------
const blank = (s) => s.replace(/[^\n]/g, ' ');
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ctxCache = new Map();
function ctxFor(file) {
  if (!ctxCache.has(file)) {
    const text = readFileSync(file, 'utf8');
    const starts = [0];
    for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
    ctxCache.set(file, { rel: showRel(file), abs: file, text, lineStarts: starts });
  }
  return ctxCache.get(file);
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

const violations = [];
const warnings = [];
let suppressed = 0;
function isAllowed(relFile, line, rule, excerpt) {
  return (allow.items ?? []).some(
    (it) => it.file === relFile && it.rule === rule
      && (it.match === undefined || excerpt.includes(it.match))
      && (it.line === undefined || it.line === line),
  );
}
function emit(ctx, idx, rule, msg, excerpt, warn) {
  const { line, col } = lineCol(ctx, idx);
  if (isAllowed(ctx.rel, line, rule, excerpt)) {
    suppressed++;
    return;
  }
  (warn ? warnings : violations).push({ file: ctx.rel, line, col, rule, msg });
}
const fail = (ctx, idx, rule, msg, excerpt = '') => emit(ctx, idx, rule, msg, excerpt, false);
const warn = (ctx, idx, rule, msg, excerpt = '') => emit(ctx, idx, rule, msg, excerpt, true);

// ---------- dictionary files ----------
const dictFiles = [];
const DICT_RE = /^i18n[\w.-]*\.js$/;
for (const n of readdirSync(root).sort()) {
  const p = join(root, n);
  if (DICT_RE.test(n) && statSync(p).isFile()) dictFiles.push(p);
}
const viewsDir = join(root, 'views');
if (existsSync(viewsDir) && statSync(viewsDir).isDirectory()) {
  for (const n of readdirSync(viewsDir).sort()) {
    const p = join(viewsDir, n);
    if (DICT_RE.test(n) && statSync(p).isFile()) dictFiles.push(p);
  }
}

// dict[lang] = Map(path -> {value, file, seg})
const dict = { tr: new Map(), en: new Map() };

function flatten(obj, prefix, out) {
  for (const k of Object.keys(obj)) {
    const path = prefix ? `${prefix}.${k}` : k;
    const v = obj[k];
    if (v !== null && typeof v === 'object' && Object.prototype.toString.call(v) === '[object Object]') flatten(v, path, out);
    else out.push({ path, value: v, seg: k });
  }
  return out;
}

// The core (i18n.js) sets up the BS.i18n object itself: the BS.i18n assignment is caught and add is wrapped,
// so add calls from both the core and the view files are recorded.
// All dictionaries run in ONE shared context, in file order (like script order in the browser).
const calls = [];
let currentFile = '';
const BS = {};
let cur;
  Object.defineProperty(BS, 'i18n', {
    configurable: true,
    enumerable: true,
    get: () => cur,
    set: (v) => {
      cur = v;
      if (v && typeof v.add === 'function') {
        const orig = v.add;
        v.add = function (lang, d) {
          calls.push({ lang, d, file: currentFile });
          return orig.call(this, lang, d);
        };
      }
    },
  });
const sandbox = { BS };
sandbox.window = sandbox;
vm.createContext(sandbox);
for (const file of dictFiles) {
  currentFile = file;
  try {
    new vm.Script(readFileSync(file, 'utf8'), { filename: file }).runInContext(sandbox, { timeout: 2000 });
  } catch (e) {
    fail(ctxFor(file), 0, 'load', `sözlük yüklenemedi (yalnız BS.i18n.add çağırmalı, DOM/ağ yok): ${e.message}`);
  }
}
for (const { lang, d, file } of calls) {
  const ctx = ctxFor(file);
    if (!LANGS.includes(lang)) {
      fail(ctx, 0, 'lang', `desteklenmeyen dil: ${String(lang)} (yalnız tr, en)`);
      continue;
    }
    if (d === null || typeof d !== 'object') {
      fail(ctx, 0, 'load', `${lang} sözlüğü nesne değil`);
      continue;
    }
    for (const { path, value, seg } of flatten(d, '', [])) {
      const at = locate(ctx, seg);
      if (typeof value !== 'string' || value.trim() === '') {
        fail(ctx, at, 'empty', `${lang}.${path} boş ya da metin değil`);
        continue;
      }
      if (dict[lang].has(path)) {
        fail(ctx, at, 'dup', `${lang}.${path} birden fazla tanımlı`);
        continue;
      }
      dict[lang].set(path, { value, file: ctx.rel, seg, ctx, at });
      const trWord = lang === 'tr' ? TR_WORDS.find(([, ascii]) => new RegExp(`(?<![A-Za-z])${ascii}(?![A-Za-z])`, 'i').test(value)) : null;
      if (trWord) warn(ctx, at, 'tr-word', `${path}: Türkçe harf kaybı belirtisi "${trWord[1]}" → "${trWord[0]}"?`, value);
    }
  }
function locate(ctx, seg) {
  const m = new RegExp(`(['"]?)${esc(seg)}\\1\\s*:`).exec(ctx.text);
  return m ? m.index : 0;
}
// (dictionaries were loaded above)

// ---------- key set ----------
const allKeys = new Set([...dict.tr.keys(), ...dict.en.keys()]);
for (const path of [...allKeys].sort()) {
  const t = dict.tr.get(path);
  const e = dict.en.get(path);
  if (t && !e) fail(t.ctx, t.at, 'keys', `en eksik: ${path}`);
  if (e && !t) fail(e.ctx, e.at, 'keys', `tr eksik: ${path}`);
  if (t && e) {
    const pt = [...t.value.matchAll(/\{([A-Za-z_]\w*)\}/g)].map((m) => m[1]).sort().join(',');
    const pe = [...e.value.matchAll(/\{([A-Za-z_]\w*)\}/g)].map((m) => m[1]).sort().join(',');
    if (pt !== pe) fail(e.ctx, e.at, 'param', `${path}: yer tutucu eşleşmiyor (tr: {${pt}} en: {${pe}})`, e.value);
  }
}

// ---------- embedded text ----------
const URL_STRIP = (t) => t.replace(URL_RE, ' ');
function findWords(text) {
  const t = URL_STRIP(text)
    .replace(/&[#\w]+;/g, ' ')
    .replace(/\{[^{}]*\}/g, ' ')
    .replace(/#[0-9a-fA-F]{3,8}\b/g, ' ')
    .replace(/[\w.%+-]*\d[\w.%+-]*/g, ' ');
  return t.match(new RegExp(`[${LETTERS}]{2,}`, 'g')) ?? [];
}
// Natural-language heuristic: a word starting with a capital letter, or a letter specific to Turkish. Lowercase-only
// ASCII text (CSS class, media query, DOM value) does not count as natural language. This is a limit: lowercase
// English phrases are not caught; UI text is written in sentence form and this rule catches that.
function isNaturalLanguage(text) {
  const t = text.trim();
  if (!t || findWords(t).length === 0) return false;
  if (!/\s/.test(t) && /[-_.:/\\]/.test(t)) return false;
  return /(^|\s)[A-ZÇĞİÖŞÜ]/.test(t) || /[çğıöşüÇĞİÖŞÜ]/.test(t);
}
function checkWords(ctx, text, idx) {
  const words = findWords(text);
  if (words.length) fail(ctx, idx, 'embedded', `sözlük dışı görünür metin: "${words.slice(0, 3).join(' ')}"`, text.trim().slice(0, 60));
}
function checkEmbeddedString(ctx, body, idx) {
  const text = body.replace(/\$\{[^}]*\}/g, ' ');
  if (text.includes('<')) {
    htmlTokens(ctx, text, idx, { fragment: true });
  } else if (isNaturalLanguage(text)) {
    checkWords(ctx, text, idx);
  }
}

// HTML text nodes and visible attributes. The text of a data-i18n element is a placeholder: skipped.
// Returns: adds data-i18n keys that are not BS.t to the keys list.
const keyRefs = [];
function htmlTokens(ctx, src, base, { fragment = false } = {}) {
  let skipNext = false;
  // An unclosed tag (e.g. half of a JS string '<script src="') counts as a tag, does not leak into text.
  for (const m of src.matchAll(/<[^>]*(?:>|$)|[^<]+/g)) {
    const tok = m[0];
    const idx = base + m.index;
    if (tok.startsWith('<')) {
      // The text of a data-i18n element and <title> (document title, metadata) are not checked
      skipNext = (/\sdata-i18n\s*=/.test(tok) || /^<title\b/i.test(tok)) && !tok.startsWith('</');
      for (const a of tok.matchAll(/\s([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        const name = a[1].toLowerCase();
        const value = a[2] ?? a[3] ?? '';
        if (name === 'data-i18n') keyRefs.push({ key: value.trim(), ctx, idx: idx + a.index });
        else if (ATTR_TEXT.has(name) && findWords(value).length) checkWords(ctx, value, idx + a.index);
      }
      continue;
    }
    if (skipNext) {
      skipNext = false;
      continue;
    }
    if (!fragment || tok.trim()) checkWords(ctx, tok, idx);
  }
}

// JS tokenizer: masks comments and string contents with spaces (length is preserved).
// Returns: code (code only), strings [{body, start}] (start = index of the opening quote).
function tokenizeJs(s) {
  const code = s.split('');
  const strings = [];
  const n = s.length;
  const blankRange = (a, b) => { for (let k = a; k < b; k++) if (code[k] !== '\n') code[k] = ' '; };
  let i = 0;
  let prev = '';
  while (i < n) {
    const c = s[i];
    const d = s[i + 1];
    if (c === '/' && d === '/') {
      const st = i;
      while (i < n && s[i] !== '\n') i++;
      blankRange(st, i);
      continue;
    }
    if (c === '/' && d === '*') {
      const st = i;
      const e = s.indexOf('*/', i + 2);
      i = e < 0 ? n : e + 2;
      blankRange(st, i);
      continue;
    }
    if (c === '/' && (prev === '' || '(,=:[!&|?{};+-*%<>~^'.includes(prev))) {
      const st = i;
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
      blankRange(st, Math.min(i, n));
      prev = '/';
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      const st = i;
      i++;
      while (i < n && s[i] !== c) {
        if (s[i] === '\\') i++;
        i++;
      }
      i = Math.min(i, n);
      strings.push({ body: s.slice(st + 1, i), start: st });
      blankRange(st + 1, i);
      i++;
      prev = c;
      continue;
    }
    if (!/\s/.test(c)) prev = c;
    i++;
  }
  return { code: code.join(''), strings };
}

// base: start index of s in the full file text (for line/column).
function scanJsSource(ctx, s, base) {
  const { code, strings } = tokenizeJs(s);
  for (const str of strings) {
    const abs = base + str.start;
    const before = s.slice(Math.max(0, str.start - 40), str.start);
    // comparison and case labels (e.key === 'Escape', case 'Tab') are code tokens, not visible text
    if (/(?:===?|!==?|\bcase)\s*$/.test(before)) continue;
    if (/\bBS\.t\(\s*$/.test(before)) {
      const after = s.slice(str.start + str.body.length + 2).match(/^\s*(.)/);
      if (str.body.includes('${') || (after && !/[),]/.test(after[1]))) {
        warn(ctx, abs, 'dynkey', 'BS.t ifade birleşimiyle çağrılıyor (ör. "a." + x); anahtar statik olmalı');
      } else {
        keyRefs.push({ key: str.body, ctx, idx: abs });
      }
      continue;
    }
    for (const m of str.body.matchAll(/data-i18n\s*=\s*\\?["']([^"'\\]+)\\?["']/g)) {
      keyRefs.push({ key: m[1], ctx, idx: abs + 1 + m.index });
    }
    checkEmbeddedString(ctx, str.body, abs + 1);
  }
  for (const m of code.matchAll(/\bBS\.t\(\s*(?!["'`])/g)) warn(ctx, base + m.index, 'dynkey', 'BS.t dinamik anahtarla çağrılıyor; denetlenemez');
  for (const m of code.matchAll(/\.toLocale(?:Date|Time|Number)?String\(/g)) warn(ctx, base + m.index, 'intl', 'toLocale*String yerine Intl.* kullan');
  for (const m of code.matchAll(/\.to(?:Lower|Upper)Case\(/g)) warn(ctx, base + m.index, 'case', 'toLowerCase/toUpperCase TR İ/I tuzağı; karşılaştırmada fold() kullan');
}

function scanHtml(ctx) {
  const scripts = [];
  let masked = ctx.text.replace(/<!--[\s\S]*?-->/g, blank);
  masked = masked.replace(/(<script\b(?![^>]*\bsrc\s*=)[^>]*>)([\s\S]*?)(<\/script>)/gi, (full, open, body, close, off) => {
    scripts.push({ body, start: off + open.length });
    return open + blank(body) + close;
  });
  masked = masked.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (full, open, body, close) => open + blank(body) + close);
  for (const sc of scripts) scanJsSource(ctx, sc.body, sc.start);
  htmlTokens(ctx, masked, 0);
}

const targets = [];
const appJs = join(root, 'app.js');
if (existsSync(appJs)) targets.push(appJs);
// Book/sample data files (views/content*.js, views/i18n.*.content.js) are outside the embedded-text scan:
// their content is user data (book text, quotes), not UI text. They are still loaded as dictionaries (DICT_RE).
const DATA_RE = /^(content[\w.-]*|i18n[\w.-]*\.content)\.js$/;
if (existsSync(viewsDir) && statSync(viewsDir).isDirectory()) {
  for (const n of readdirSync(viewsDir).sort()) {
    if (extname(n) === '.js' && !n.startsWith('i18n') && !DATA_RE.test(n)) targets.push(join(viewsDir, n));
  }
}
const indexHtml = join(root, 'index.html');
if (existsSync(indexHtml)) targets.push(indexHtml);

for (const f of targets) {
  const ctx = ctxFor(f);
  if (extname(f) === '.html') scanHtml(ctx);
  else scanJsSource(ctx, ctx.text, 0);
}

// data-i18n and BS.t keys must be in the dictionary
for (const ref of keyRefs) {
  if (!allKeys.has(ref.key)) fail(ref.ctx, ref.idx, 'missing-key', `anahtar sözlükte yok: ${ref.key}`, ref.key);
}

// ---------- output ----------
const sortFn = (a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.col - b.col;
violations.sort(sortFn);
warnings.sort(sortFn);
console.log(`check-i18n — kök: ${rel(root)} · ${dictFiles.length} sözlük dosyası · tr ${dict.tr.size} / en ${dict.en.size} anahtar · ${targets.length} tarama dosyası`);
if (dictFiles.length === 0) console.log('uyarı: i18n*.js sözlük dosyası bulunamadı');
for (const v of violations) console.log(`${v.file}:${v.line}:${v.col} ${v.rule} ${v.msg}`);
for (const w of warnings) console.log(`${w.file}:${w.line}:${w.col} ${w.rule} (uyarı) ${w.msg}`);
const byRule = {};
for (const v of violations) byRule[v.rule] = (byRule[v.rule] ?? 0) + 1;
const ruleSummary = Object.entries(byRule).map(([k, n]) => `${k}=${n}`).join(' ') || '-';
console.log('');
console.log(`Özet: ${violations.length} ihlal (${ruleSummary}) · ${warnings.length} uyarı · ${suppressed} izinli (i18n-allow.json)`);
console.log(violations.length ? `Sonuç: ${violations.length} ihlal — exit 1` : 'Sonuç: sözlük ve gömülü metin kuralları geçti — exit 0');
process.exit(violations.length ? 1 : 0);
