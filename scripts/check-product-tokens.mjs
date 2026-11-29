// Token and embedded-text measurement for the product `src/` (ratchet).
//
// Why: check-tokens/check-i18n/check-contrast scan only the North Star prototype; the product CSS and TSX
// sources (`src/**`) were not measured. ESLint `i18next/no-literal-string` checks only JSX text and visible
// attributes; non-JSX text and CSS token violations are measured by this script.
//
// Usage:
//   node scripts/check-product-tokens.mjs [--root src] [--allow scripts/product-token-allow.json]
//                                         [--update-baseline]
// Exit: 0 = no regression from the baseline and the baseline is current; 1 = a new violation or a decreased but not lowered baseline;
//       2 = usage or baseline file error.
//
// No dependencies (node builtins only): it also runs in the `docs` CI job.
//
// Scope (measured):
// - CSS (*.css): color (#hex, rgb/hsl/..., named color), px (except calc(var(--bs-px) * n)), ms/s durations,
//   values other than a --bs-font token for font-family/font-size/font. @font-face and @media preludes are exempt.
// - TS/TSX: literal size/color/duration/font in a JSX `style={{...}}` object; `el.style.x = '...'` and
//   `.style.setProperty(name, '...')` assignments; literal colors on `fill`/`stroke`/`color` attributes;
//   `setTimeout`/`setInterval` delays >= 50 under `src/shell`, `src/screens`, `src/readers` (motion-literal);
//   user-visible non-JSX strings (embedded text, the heuristic below).
// - Out of scope (known; no approximation added): `style={variable}` and conditional style expressions
//   (`style={ok ? {...} : ...}`); a style object held in a variable (`const s = {color:'#fff'}`); JSX text
//   nodes (ESLint i18next jsx-only checks them); runtime values such as `${x}px` (not literals);
//   timers other than `setTimeout` and variable delays; em/rem/ch/vw/vh as units (relative typographic
//   units; this check defines only absolute px and fixed durations, e.g. text-indent: 1.4em).
// - Developer error text (throw, Error constructors, reject({message}), {code, message} IPC objects) is not shown raw
//   to the user (error code -> translation key; src/ipc/errorKey.ts); it is not counted. Other `message:` fields are counted.
// - The string scanner reads only single-line '...' and "..." and `...` strings; a single quote in JSX text
//   (`Don't`) produces a false string only if a second quote is on the same line.
// - Identifier attributes (name, type, id, key, role, href, src, fill, stroke, ...) are not counted only if their values
//   contain no spaces; visible text such as `{ name: 'Add to shelf' }` is counted.

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const DEFAULT_ROOT = join(REPO_ROOT, 'src');
const DEFAULT_ALLOW = join(REPO_ROOT, 'scripts', 'product-token-allow.json');
const DEFAULT_REASON = 'unreviewed (B8.8/B8.9)';
const DEFAULT_DESCRIPTION =
  'Ratchet baseline for product src/. Each entry: file + rule + current count + reason. The check fails if a count ' +
  'grows; when it shrinks, update the entry (node scripts/check-product-tokens.mjs --update-baseline).';

export const RULES = [
  'color-literal',
  'px-literal',
  'motion-literal',
  'font-literal',
  'embedded-text',
];

// ---------------------------------------------------------------- value rules (CSS and style objects)

const HEX = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})(?![\w-])/g;
const COLOR_FN = /(?<![\w-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/gi;
// CSS Color Module named colors (except transparent and currentcolor: not themed but not tokenized, so free).
const NAMED_COLORS =
  'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown ' +
  'burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan ' +
  'darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid ' +
  'darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet ' +
  'deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ' +
  'ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki ' +
  'lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow ' +
  'lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray ' +
  'lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine ' +
  'mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise ' +
  'mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab ' +
  'orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru ' +
  'pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen ' +
  'seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle ' +
  'tomato turquoise violet wheat white whitesmoke yellow yellowgreen';
const NAMED = new RegExp(`(?<![\\w#.-])(?:${NAMED_COLORS.split(' ').join('|')})(?![\\w-])`, 'gi');
// A calc(var(--bs-px) * n) size inside a token is not a literal.
const CALC_TOKEN_PX =
  /calc\(\s*var\(--bs-px\)\s*\*\s*-?[\d.]+\s*\)|calc\(\s*-?[\d.]+\s*\*\s*var\(--bs-px\)\s*\)/g;
// Unit names are case-insensitive (CSS): `4PX` and `1S` also count as literals.
const PX = /(?<![\w.])-?(?:\d+\.?\d*|\.\d+)px(?![\w-])/gi;
const MOTION = /(?<![\w.#-])(?:\d+\.?\d*|\.\d+)(?:ms|s)(?![\w-])/gi;
// A unitless number in style objects does not count as px (React's unitless properties).
const UNITLESS = new Set([
  'opacity',
  'zIndex',
  'flex',
  'flexGrow',
  'flexShrink',
  'order',
  'lineHeight',
  'fontWeight',
  'scale',
  'zoom',
  'animationIterationCount',
  'aspectRatio',
  'columnCount',
  'tabSize',
]);
const FONT_FAMILY_OK = /^(?:var\(--bs-font-[\w-]+\)|inherit|initial|unset|revert)/;
const FONT_SIZE_OK = /^(?:var\(--bs-font-size-[\w-]+\)|inherit|initial|unset|revert)$/;
const FONT_SHORTHAND_OK = /^(?:inherit|initial|unset|revert)$|var\(--bs-font-/;

/**
 * Literal findings for a single CSS value (or a style string).
 * @returns {{ rule: string; literal: string; offset: number }[]}
 */
function valueFindings(value, prop) {
  const out = [];
  const add = (rule, literal, offset) => out.push({ rule, literal, offset });
  for (const m of value.matchAll(HEX)) add('color-literal', m[0], m.index);
  for (const m of value.matchAll(COLOR_FN)) add('color-literal', m[0], m.index);
  for (const m of value.matchAll(NAMED)) add('color-literal', m[0], m.index);

  const withoutTokenCalc = value.replace(CALC_TOKEN_PX, (m) => ' '.repeat(m.length));
  for (const m of withoutTokenCalc.matchAll(PX)) add('px-literal', m[0], m.index);
  for (const m of value.matchAll(MOTION)) add('motion-literal', m[0], m.index);

  const trimmed = value.trim();
  const leading = value.indexOf(trimmed);
  if (prop === 'font-family' && !FONT_FAMILY_OK.test(trimmed)) {
    add('font-literal', trimmed, leading);
  } else if (prop === 'font-size' && !FONT_SIZE_OK.test(trimmed)) {
    add('font-literal', trimmed, leading);
  } else if (prop === 'font' && !FONT_SHORTHAND_OK.test(trimmed)) {
    add('font-literal', trimmed, leading);
  }
  return out;
}

// ---------------------------------------------------------------- helpers

/** Produces a 1-based line number from a character index. */
function lineIndex(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return (index) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= index) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
}

/** Turns matched parts into spaces of the same length (line breaks are kept; positions do not shift). */
function blank(text, regex) {
  return text.replace(regex, (m) => m.replace(/[^\n]/g, ' '));
}

function violation(file, line, rule, literal, sourceLines) {
  return {
    file,
    line,
    rule,
    text: literal,
    snippet: (sourceLines[line - 1] ?? '').trim().slice(0, 160),
  };
}

// ---------------------------------------------------------------- CSS

function cssCode(source) {
  let code = blank(source, /\/\*[\s\S]*?\*\//g);
  // An @font-face body defines the family name; this is a source definition, not a "token" in the product.
  code = blank(code, /@font-face\s*\{[^}]*\}/g);
  code = blank(code, /url\([^)]*\)/g);
  // String content (e.g. font-family: 'Inter') is kept out of the value pattern; the quotes remain.
  code = code.replace(
    /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g,
    (m) => `${m[0]}${'_'.repeat(m.length - 2)}${m[0]}`,
  );
  // @media/@container/@supports/@import preludes are not size tokens (breakpoints).
  code = blank(code, /@[\w-]+[^{;]*/g);
  return code;
}

/**
 * Scans the product CSS. `file` is the displayed path (report and baseline key).
 * @returns {{ file: string; line: number; rule: string; text: string; snippet: string }[]}
 */
export function scanCss(source, file) {
  const code = cssCode(source);
  const lineAt = lineIndex(source);
  const sourceLines = source.split('\n');
  const out = [];
  const decl = /([a-zA-Z-][\w-]*)\s*:\s*([^;{}]*)/g;
  for (const m of code.matchAll(decl)) {
    const prop = m[1];
    const value = m[2];
    const valueStart = m.index + m[0].length - value.length;
    for (const f of valueFindings(value, prop)) {
      out.push(violation(file, lineAt(valueStart + f.offset), f.rule, f.literal, sourceLines));
    }
  }
  return out;
}

// ---------------------------------------------------------------- TSX / TS

/**
 * Turns comments into spaces and extracts string literals (single-line '...', "...", template `...`).
 * Template `${...}` expressions are treated as value slots and replaced with spaces.
 */
function lexSource(src) {
  const chars = src.split('');
  const strings = [];
  const n = src.length;
  const blankRange = (a, b) => {
    for (let k = a; k < b; k += 1) if (chars[k] !== '\n') chars[k] = ' ';
  };
  let i = 0;
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      let e = src.indexOf('\n', i);
      if (e === -1) e = n;
      blankRange(i, e);
      i = e;
      continue;
    }
    if (c === '/' && d === '*') {
      const close = src.indexOf('*/', i + 2);
      const e = close === -1 ? n : close + 2;
      blankRange(i, e);
      i = e;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      let value = '';
      let closed = false;
      while (j < n && src[j] !== '\n') {
        const ch = src[j];
        if (ch === '\\') {
          value += src[j + 1] ?? '';
          j += 2;
          continue;
        }
        if (ch === c) {
          closed = true;
          break;
        }
        value += ch;
        j += 1;
      }
      if (closed) {
        strings.push({ start: i, end: j + 1, value, quote: c });
        i = j + 1;
      } else {
        i += 1;
      }
      continue;
    }
    if (c === '`') {
      let j = i + 1;
      let value = '';
      let closed = false;
      while (j < n) {
        const ch = src[j];
        if (ch === '\\') {
          value += src[j + 1] ?? '';
          j += 2;
          continue;
        }
        if (ch === '`') {
          closed = true;
          break;
        }
        if (ch === '$' && src[j + 1] === '{') {
          value += ' ';
          let depth = 1;
          j += 2;
          while (j < n && depth > 0) {
            if (src[j] === '{') depth += 1;
            else if (src[j] === '}') depth -= 1;
            j += 1;
          }
          continue;
        }
        value += ch;
        j += 1;
      }
      if (closed) {
        strings.push({ start: i, end: j + 1, value, quote: '`' });
        i = j + 1;
      } else {
        i += 1;
      }
      continue;
    }
    i += 1;
  }
  return { masked: chars.join(''), strings };
}

// Strings in these contexts are not visible to the user: keys, class names, imports, logs.
const EXCLUDED_CONTEXT = [
  /\bt\(\s*$/,
  /\b(?:console\.\w+|logger\.\w+|log|debug|info|warn|trace)\(\s*$/,
  /\b(?:import|from|require|mock|doMock)\b\s*\(?\s*$/,
  /\bnew\s+[\w.]*Error\(\s*$/,
  /(?<![\w.])Error\(\s*$/,
  /\bcase\s*$/,
  // Developer error text: throw expressions; `{ message }` objects passed to reject/Error constructors; IPC error
  // objects (`{ code: '...', message: '...' }`). It is shown to the user through a translation key based on the error code
  // (src/ipc/errorKey.ts); the raw text does not reach the screen. `message:` fields outside this context are counted.
  /\bthrow\b[^;]*$/,
  /\b(?:reject|new\s+[\w.]*Error|[\w.]*Error)\(\s*\{[^{}]*\bmessage['"]?\s*:\s*$/,
  /\bcode['"]?\s*:\s*(?:'[^'\n]*'|"[^"\n]*"|`[^`\n]*`|[\w.]+)\s*,\s*message['"]?\s*:\s*$/,
  // Class names, style and test ids: their values are mostly word lists (e.g. "bs-card active").
  /(?:\bclassName|\bclass|\bclassList|\bstyle|\btestId|\bdata-[\w-]+|\baria-(?!label\b)[\w-]+)['"]?\s*[:=]\s*\{?\s*\[?\s*$/,
  /\b(?:cn|clsx|classNames|cva)\(\s*$/,
];

// Attributes and fields with identifier values: if the value has no spaces (e.g. name="save-book") it is not counted as text;
// if it has spaces (e.g. { name: 'Add to shelf' }) it is visible text.
const IDENTIFIER_CONTEXT = [
  /(?:\bid|\bkey|\brole|\btype|\bname|\bhref|\bsrc|\bhtmlFor|\bviewBox|\bfill|\bstroke|\btarget|\brel|\blang|\bdir)['"]?\s*[:=]\s*\{?\s*\[?\s*$/,
];

// Color-carrying attributes (JSX): a literal value is a color finding.
// No match before a dot: `el.style.color = '...'` is not an attribute, it is a DOM write (STYLE_ASSIGN).
const COLOR_ATTR = /(?<![\w.])(?:fill|stroke|color|stopColor|floodColor)['"]?\s*=\s*\{?\s*$/;
// DOM writes: `el.style.x = '...'` and `.style.setProperty(name, '...')`.
const STYLE_ASSIGN = /\.style\.([A-Za-z_$][\w$]*)\s*=(?!=)\s*(?=['"`])/g;
const SET_PROPERTY = /\.setProperty\(\s*(['"`])([^'"`\n]*)\1\s*,\s*(?=['"`])/g;
// Timer delay: only in user interface code; under 50 ms does not count (immediate feedback).
const TIMER_SCOPE = /(?:^|\/)src\/(?:shell|screens|readers)\//;
const TIMER_MIN_MS = 50;

// In these contexts a single-word string starting with a capital letter also counts as visible to the user.
const USER_CONTEXT = [
  /\b(?:title|aria-label|placeholder|alt)\s*=\s*\{?\s*$/,
  /\b(?:title|label|description|placeholder|heading|subtitle|hint|caption|tooltip|text|body|ariaLabel|alt)['"]?\s*:\s*$/,
  /\b(?:toast|alert|confirm|notify|announce|showToast|pushToast)\(\s*$/,
];

const DIRECTIVES = new Set(['use strict', 'use client']);

/** Whitespace-separated text containing at least two "words" (letters only, optional punctuation). */
function isProse(text) {
  const tokens = text.split(' ').filter((t) => t.length > 0);
  const words = tokens.filter((t) => /^\p{L}+[.,!?;:…]?$/u.test(t));
  return tokens.length >= 2 && words.length >= 2;
}

function isEmbeddedText(text, before) {
  if (!/\p{L}{2}/u.test(text) || DIRECTIVES.has(text)) return false;
  if (EXCLUDED_CONTEXT.some((re) => re.test(before))) return false;
  if (IDENTIFIER_CONTEXT.some((re) => re.test(before)) && !/\s/.test(text)) return false;
  if (isProse(text)) return true;
  return USER_CONTEXT.some((re) => re.test(before)) && /^\p{Lu}\p{Ll}+[.!?…]?$/u.test(text);
}

/** Finds the matching closing character of the ( [ { at the `open` position (skipping strings). */
function matchingClose(masked, open, stringStarts) {
  let depth = 0;
  let k = open;
  while (k < masked.length) {
    if (stringStarts.has(k)) {
      k = stringStarts.get(k);
      continue;
    }
    const ch = masked[k];
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') {
      depth -= 1;
      if (depth === 0) return k;
    }
    k += 1;
  }
  return masked.length;
}

/** Finds the opening and closing positions of `style={{ ... }}` objects. */
function styleObjectSpans(masked, stringStarts) {
  return [...masked.matchAll(/\bstyle=\{\s*\{/g)].map((m) => {
    const open = m.index + m[0].length - 1;
    return { open, close: matchingClose(masked, open, stringStarts) };
  });
}

/** Measures literal values in `el.style.x = '...'` and `.style.setProperty(name, '...')` assignments. */
function scanDomWrites(masked, tokenByStart, lineAt, file, sourceLines, out) {
  const push = (tok, prop) => {
    for (const f of valueFindings(tok.value, prop)) {
      out.push(violation(file, lineAt(tok.start), f.rule, f.literal, sourceLines));
    }
  };
  for (const m of masked.matchAll(STYLE_ASSIGN)) {
    const tok = tokenByStart.get(m.index + m[0].length);
    if (tok)
      push(
        tok,
        m[1].replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`),
      );
  }
  for (const m of masked.matchAll(SET_PROPERTY)) {
    const tok = tokenByStart.get(m.index + m[0].length);
    if (tok) push(tok, m[2]);
  }
}

/** A `setTimeout`/`setInterval` delay in UI code is motion-literal if it is a literal and >= TIMER_MIN_MS. */
function scanTimers(masked, stringStarts, lineAt, file, sourceLines, out) {
  if (!TIMER_SCOPE.test(file)) return;
  for (const m of masked.matchAll(/\bset(?:Timeout|Interval)\(/g)) {
    const open = m.index + m[0].length - 1;
    const args = splitTopLevel(
      masked,
      open + 1,
      matchingClose(masked, open, stringStarts),
      stringStarts,
    );
    const last = args[args.length - 1];
    if (last === undefined) continue;
    const literal = last.text.trim();
    if (/^\d+$/.test(literal) && Number(literal) >= TIMER_MIN_MS) {
      const at = last.start + last.text.indexOf(literal);
      out.push(violation(file, lineAt(at), 'motion-literal', literal, sourceLines));
    }
  }
}

/** Splits an object body at top-level commas; gives the absolute start position of each entry. */
function splitTopLevel(masked, from, to, stringStarts) {
  const entries = [];
  let depth = 0;
  let start = from;
  let k = from;
  while (k < to) {
    if (stringStarts.has(k)) {
      k = stringStarts.get(k);
      continue;
    }
    const ch = masked[k];
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') depth -= 1;
    else if (ch === ',' && depth === 0) {
      entries.push({ start, text: masked.slice(start, k) });
      start = k + 1;
    }
    k += 1;
  }
  entries.push({ start, text: masked.slice(start, to) });
  return entries.filter((e) => e.text.trim().length > 0);
}

function scanStyleObject(masked, span, stringStarts, lineAt, file, sourceLines, out) {
  for (const entry of splitTopLevel(masked, span.open + 1, span.close, stringStarts)) {
    const head = /^\s*(?:'([^']*)'|"([^"]*)"|([A-Za-z_$][\w$]*))\s*:\s*/.exec(entry.text);
    if (!head) continue;
    const key = head[1] ?? head[2] ?? head[3];
    const valueStart = entry.start + head[0].length;
    const rawValue = entry.text.slice(head[0].length).trim();
    const prop = key.startsWith('--') ? key : key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

    const quoted = /^(['"`])([\s\S]*)\1$/.exec(rawValue);
    if (quoted) {
      const content = quoted[2].replace(/\$\{[^}]*\}/g, ' ');
      for (const f of valueFindings(content, prop)) {
        out.push(violation(file, lineAt(valueStart), f.rule, f.literal, sourceLines));
      }
      continue;
    }
    if (/^-?\d*\.?\d+$/.test(rawValue) && !key.startsWith('--') && !UNITLESS.has(key)) {
      if (Number(rawValue) !== 0) {
        out.push(violation(file, lineAt(valueStart), 'px-literal', rawValue, sourceLines));
        if (key === 'fontSize') {
          out.push(violation(file, lineAt(valueStart), 'font-literal', rawValue, sourceLines));
        }
      }
    }
  }
}

/**
 * Scans the product TS/TSX sources: literal size/color/duration/font in JSX `style={{...}}` and non-JSX
 * user-visible strings (embedded text).
 * @returns {{ file: string; line: number; rule: string; text: string; snippet: string }[]}
 */
export function scanTsx(source, file) {
  const { masked, strings } = lexSource(source);
  const lineAt = lineIndex(source);
  const sourceLines = source.split('\n');
  const out = [];

  const stringStarts = new Map(strings.map((s) => [s.start, s.end]));
  const tokenByStart = new Map(strings.map((s) => [s.start, s]));
  const spans = styleObjectSpans(masked, stringStarts);
  for (const span of spans) {
    scanStyleObject(masked, span, stringStarts, lineAt, file, sourceLines, out);
  }
  scanDomWrites(masked, tokenByStart, lineAt, file, sourceLines, out);
  scanTimers(masked, stringStarts, lineAt, file, sourceLines, out);

  const inStyle = (index) => spans.some((s) => index > s.open && index < s.close);
  for (const tok of strings) {
    if (inStyle(tok.start)) continue;
    const before = masked.slice(Math.max(0, tok.start - 200), tok.start);
    if (COLOR_ATTR.test(before)) {
      for (const f of valueFindings(tok.value, 'color')) {
        if (f.rule === 'color-literal') {
          out.push(violation(file, lineAt(tok.start), f.rule, f.literal, sourceLines));
        }
      }
    }
    const text = tok.value.replace(/\s+/g, ' ').trim();
    if (isEmbeddedText(text, before)) {
      out.push(violation(file, lineAt(tok.start), 'embedded-text', text, sourceLines));
    }
  }
  return out;
}

// ---------------------------------------------------------------- baseline (ratchet)

/** Counts findings per (file, rule) pair and compares them with the baseline entries. */
export function applyAllowlist(violations, allow) {
  const key = (file, rule) => `${file}|${rule}`;
  const groups = new Map();
  for (const v of violations) {
    const k = key(v.file, v.rule);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(v);
  }
  const allowed = new Map(allow.map((e) => [key(e.file, e.rule), e]));
  const remaining = [];
  for (const [k, list] of groups) {
    const limit = allowed.get(k)?.count ?? 0;
    if (list.length > limit) remaining.push(...list);
  }
  const staleAllow = allow.filter((e) => (groups.get(key(e.file, e.rule))?.length ?? 0) < e.count);
  return { remaining, staleAllow };
}

// ---------------------------------------------------------------- file scanning and CLI

const SCAN_EXT = ['.css', '.ts', '.tsx'];

/**
 * Out of scope: test files, definition files, dictionaries (i18n), test helpers, generated IPC types.
 * `screens/libraryData.ts` is in scope: because it is a mock data file, the texts inside it are counted through a baseline entry
 * (with a mock-mode justification); the whole file is not exempted.
 */
function isScanned(rel) {
  if (!SCAN_EXT.some((ext) => rel.endsWith(ext))) return false;
  if (/\.test\.tsx?$/.test(rel) || rel.endsWith('.d.ts')) return false;
  return !(rel.startsWith('i18n/') || rel.startsWith('test/') || rel.startsWith('ipc/generated/'));
}

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const abs = join(dir, name);
    if (statSync(abs).isDirectory()) out.push(...walk(abs));
    else out.push(abs);
  }
  return out;
}

/**
 * Scans the root directory; the displayed path has the form `<root-name>/<relative>` (`src/styles/x.css`).
 * `scanned`: the number of files actually scanned (including files with no violations).
 */
export function scanTreeDetailed(root) {
  const top = resolve(root);
  const base = dirname(top);
  const violations = [];
  let scanned = 0;
  for (const abs of walk(top)) {
    const rel = relative(top, abs).split(sep).join('/');
    if (!isScanned(rel)) continue;
    scanned += 1;
    const source = readFileSync(abs, 'utf8');
    const shown = relative(base, abs).split(sep).join('/');
    violations.push(...(abs.endsWith('.css') ? scanCss(source, shown) : scanTsx(source, shown)));
  }
  return { violations, scanned };
}

/** Violation list only (see `scanTreeDetailed`). */
export function scanTree(root) {
  return scanTreeDetailed(root).violations;
}

class ConfigError extends Error {}

function loadAllowlist(path) {
  if (!existsSync(path)) return { description: DEFAULT_DESCRIPTION, entries: [] };
  let doc;
  try {
    doc = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new ConfigError(`taban dosyası okunamadı (${path}): ${error.message}`);
  }
  if (!doc || typeof doc !== 'object' || !Array.isArray(doc.entries)) {
    throw new ConfigError('taban dosyası { "entries": [...] } biçiminde olmalı');
  }
  const seen = new Set();
  doc.entries.forEach((e, index) => {
    if (typeof e?.file !== 'string' || e.file.length === 0)
      throw new ConfigError(`girdi ${index}: file eksik`);
    if (!RULES.includes(e.rule))
      throw new ConfigError(`girdi ${index}: bilinmeyen kural "${e.rule}"`);
    if (!Number.isInteger(e.count) || e.count < 1)
      throw new ConfigError(`girdi ${index}: count 1 veya büyük tam sayı olmalı`);
    if (typeof e.reason !== 'string' || e.reason.trim().length === 0) {
      throw new ConfigError(`girdi ${index} (${e.file} ${e.rule}): reason (gerekçe) boş olamaz`);
    }
    const k = `${e.file}|${e.rule}`;
    if (seen.has(k)) throw new ConfigError(`girdi ${index}: ${e.file} ${e.rule} tekrarlanıyor`);
    seen.add(k);
  });
  return doc;
}

function writeBaseline(path, violations, previous) {
  const counts = new Map();
  for (const v of violations) {
    const k = `${v.file}|${v.rule}`;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const reasons = new Map(previous.entries.map((e) => [`${e.file}|${e.rule}`, e.reason]));
  const entries = [...counts]
    .map(([k, count]) => {
      const [file, rule] = k.split('|');
      return { file, rule, count, reason: reasons.get(k) ?? DEFAULT_REASON };
    })
    .sort((a, b) =>
      a.file === b.file ? a.rule.localeCompare(b.rule) : a.file.localeCompare(b.file),
    );
  const doc = { description: previous.description || DEFAULT_DESCRIPTION, entries };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
  return doc;
}

function parseArgs(argv) {
  const args = { root: DEFAULT_ROOT, allow: DEFAULT_ALLOW, update: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--update-baseline') args.update = true;
    else if (flag === '--root' || flag === '--allow') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--'))
        throw new ConfigError(`${flag} bir değer ister`);
      args[flag.slice(2)] = resolve(value);
      i += 1;
    } else throw new ConfigError(`bilinmeyen seçenek: ${flag}`);
  }
  return args;
}

/**
 * CLI body. Returns the exit code (0 passed, 1 ratchet violation, 2 usage/baseline error).
 * @param {string[]} argv
 */
export function main(argv) {
  let args;
  let baseline;
  try {
    args = parseArgs(argv);
    baseline = loadAllowlist(args.allow);
  } catch (error) {
    if (error instanceof ConfigError) {
      process.stdout.write(`check-product-tokens: ${error.message}\n`);
      return 2;
    }
    throw error;
  }

  const { violations, scanned } = scanTreeDetailed(args.root);
  const totals = Object.fromEntries(
    RULES.map((rule) => [rule, violations.filter((v) => v.rule === rule).length]),
  );
  const files = new Set(violations.map((v) => v.file)).size;
  const perRule = RULES.map((r) => `${r} ${totals[r]}`).join(', ');

  if (args.update) {
    const doc = writeBaseline(args.allow, violations, baseline);
    process.stdout.write(
      `taban yazıldı: ${args.allow} (${doc.entries.length} girdi, ${violations.length} ihlal)\n` +
        `per rule: ${RULES.map((r) => `${r} ${totals[r]}`).join(', ')}\n`,
    );
    return 0;
  }

  const { remaining, staleAllow } = applyAllowlist(violations, baseline.entries);
  const baselineSum = baseline.entries.reduce((sum, e) => sum + e.count, 0);
  const lines = [
    `product tokens (${args.root}): ${scanned} dosya tarandı, ${violations.length} ihlal (${files} dosyada); taban ${baselineSum}, yeni ${remaining.length}`,
    `per rule: ${perRule}`,
  ];
  for (const v of [...remaining].sort((a, b) =>
    a.file === b.file ? a.line - b.line : a.file.localeCompare(b.file),
  )) {
    lines.push(`NEW ${v.file}:${v.line} [${v.rule}] ${v.text}  | ${v.snippet}`);
  }
  for (const e of staleAllow) {
    const found = violations.filter((v) => v.file === e.file && v.rule === e.rule).length;
    lines.push(
      `STALE ${e.file} [${e.rule}] taban ${e.count}, bulunan ${found} (düşürüldü; taban güncellenmeli)`,
    );
  }
  if (staleAllow.length > 0) {
    lines.push('taban güncellenmeli: node scripts/check-product-tokens.mjs --update-baseline');
  }
  const ok = remaining.length === 0 && staleAllow.length === 0;
  lines.push(ok ? 'PASS' : 'FAIL');
  process.stdout.write(`${lines.join('\n')}\n`);
  return ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
