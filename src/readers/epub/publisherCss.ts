/**
 * Safe subset of EPUB publisher CSS.
 *
 * EPUB content is untrusted input. This module rewrites the book's own CSS (linked stylesheets, inline
 * `<style>`, `style` attributes) through an **allowlist**; the output is only the
 * string this module produces, and raw book CSS is never applied anywhere. It is pure string processing (no DOM): unit tests are written
 * with malicious inputs (`publisherCss.test.ts`).
 *
 * Allowed: `font-family`, `font-style`, `font-weight`, `font-variant*`, `font-feature-settings`,
 * `font-kerning`, `text-align`, `text-indent`, `letter-spacing`, `word-spacing`, `text-transform`,
 * relative `font-size` (em/rem/%/keyword; absolute units are dropped), `vertical-align: sub|super`;
 * `@font-face` (only font files from the book's own archive). Dropped: positioning, `position`,
 * `display`, color/background (the reading theme belongs to the user), margin/padding/size/line-height (user
 * controls take precedence over publisher style), `url()` (except as a font source), `@import`, `@media` and every
 * `@` rule, `expression`/`behavior`/animation, `var()`/`calc()`/`attr()`, escape sequences (`\`), `!important`.
 *
 * Scope: every selector starts with the `scope` prefix (`.bs-epub-chapter[data-bs-css~="…"]`); it affects only what is under
 * the chapter container and does not leak into the app UI. The book's `class` names are
 * written with a `bsx-` prefix (no clash with app classes); id (`#id`), attribute, pseudo-element (`::before`) and
 * interaction-state selectors are left out of the rule. Font families are renamed to `<prefix><hash>`:
 * a book font named `Inter` does not replace the app's Inter; names the book does not define (e.g.
 * `Georgia`) stay as-is in the fallback as system fonts.
 */

import { bsassetAssetUrl } from '../engine';
import { resolveContentHref } from './paths';

/** Attribute name of the chapter container's (`div.bs-epub-chapter`) style set (matched with `~=`). */
export const PUBLISHER_SCOPE_ATTRIBUTE = 'data-bs-css';

/** Prefix for publisher class names. */
export const PUBLISHER_CLASS_PREFIX = 'bsx-';

/** Maximum rule count and input size processed for a single style source (limit against malicious inflation). */
export const MAX_PUBLISHER_RULES = 4000;
export const MAX_PUBLISHER_CSS_CHARS = 1024 * 1024;
export const MAX_INLINE_STYLE_CHARS = 4000;

/** Elements that may be referenced in a selector (same set as sanitize `ALLOWED`; `html`/`body` are the container). */
const SELECTOR_TAGS = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'br',
  'hr',
  'em',
  'i',
  'strong',
  'b',
  'u',
  's',
  'sub',
  'sup',
  'small',
  'span',
  'div',
  'section',
  'article',
  'blockquote',
  'q',
  'cite',
  'ul',
  'ol',
  'li',
  'dl',
  'dt',
  'dd',
  'pre',
  'code',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'figure',
  'figcaption',
  'img',
  'a',
]);

const GENERIC_FAMILIES = new Set([
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'ui-serif',
  'ui-sans-serif',
  'ui-monospace',
]);

const CSS_WIDE = new Set(['inherit', 'initial', 'unset', 'revert', 'revert-layer', 'default']);

const FONT_FORMATS = new Set(['woff2', 'woff', 'truetype', 'opentype']);

const SIZE_KEYWORDS: Readonly<Record<string, string>> = {
  'xx-small': '0.6em',
  'x-small': '0.75em',
  small: '0.89em',
  medium: '1em',
  large: '1.2em',
  'x-large': '1.5em',
  'xx-large': '2em',
  smaller: '0.83em',
  larger: '1.2em',
};

// ---------------------------------------------------------------- helpers

/** Stable, short, non-cryptographic digest (FNV-1a 32-bit, 8 hex digits). */
export function shortHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** Font name -> new book-specific name (`<prefix><hash>`); does not shadow the app fonts. */
export function publisherFamilyName(prefix: string, name: string): string {
  return `${prefix}${shortHash(name.trim().toLowerCase())}`;
}

/** Replaces comments with whitespace without touching those inside strings. */
function stripComments(css: string): string {
  let out = '';
  let index = 0;
  let quote: string | null = null;
  while (index < css.length) {
    const char = css[index] ?? '';
    if (quote !== null) {
      out += char;
      if (char === '\\' && index + 1 < css.length) {
        out += css[index + 1] ?? '';
        index += 2;
        continue;
      }
      if (char === quote) quote = null;
      index += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      out += char;
      index += 1;
      continue;
    }
    if (char === '/' && css[index + 1] === '*') {
      const end = css.indexOf('*/', index + 2);
      if (end < 0) break;
      out += ' ';
      index = end + 2;
      continue;
    }
    out += char;
    index += 1;
  }
  return out;
}

/**
 * Splits `text` at the top level (outside strings and parentheses) on the `separator` character. Brace
 * depth is also counted; the separator splits only at depth 0.
 */
function splitTopLevel(text: string, separator: string): string[] {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  let quote: string | null = null;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? '';
    if (quote !== null) {
      current += char;
      if (char === '\\' && index + 1 < text.length) {
        current += text[index + 1] ?? '';
        index += 1;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    if (char === '(' || char === '[' || char === '{') depth += 1;
    else if (char === ')' || char === ']' || char === '}') depth = Math.max(0, depth - 1);
    if (char === separator && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  parts.push(current);
  return parts;
}

interface RawRule {
  /** Before `{`: a selector or `@rule …`. */
  prelude: string;
  /** Inside `{ … }`; `null` for a statement ending in `;` (`@import …;`). */
  body: string | null;
}

/** Parses top-level rules; counts nested blocks (e.g. `@media`) as a single rule as a whole. */
function parseRules(source: string): RawRule[] {
  const css = stripComments(source);
  const rules: RawRule[] = [];
  let index = 0;
  while (index < css.length && rules.length < MAX_PUBLISHER_RULES) {
    let prelude = '';
    let quote: string | null = null;
    let paren = 0;
    let terminator: '{' | ';' | null = null;
    for (; index < css.length; index += 1) {
      const char = css[index] ?? '';
      if (quote !== null) {
        prelude += char;
        if (char === '\\' && index + 1 < css.length) {
          prelude += css[index + 1] ?? '';
          index += 1;
        } else if (char === quote) {
          quote = null;
        }
        continue;
      }
      if (char === '"' || char === "'") {
        quote = char;
        prelude += char;
        continue;
      }
      if (char === '(') paren += 1;
      else if (char === ')') paren = Math.max(0, paren - 1);
      if (paren === 0 && (char === '{' || char === ';')) {
        terminator = char;
        index += 1;
        break;
      }
      if (paren === 0 && char === '}') {
        // Stray closer: skip.
        prelude = '';
        continue;
      }
      prelude += char;
    }
    const trimmed = prelude.trim();
    if (terminator === ';' || terminator === null) {
      if (trimmed !== '') rules.push({ prelude: trimmed, body: null });
      continue;
    }
    // Find the matching `}` (nested block + string).
    let depth = 1;
    let body = '';
    quote = null;
    for (; index < css.length; index += 1) {
      const char = css[index] ?? '';
      if (quote !== null) {
        body += char;
        if (char === '\\' && index + 1 < css.length) {
          body += css[index + 1] ?? '';
          index += 1;
        } else if (char === quote) {
          quote = null;
        }
        continue;
      }
      if (char === '"' || char === "'") {
        quote = char;
        body += char;
        continue;
      }
      if (char === '{') depth += 1;
      else if (char === '}') {
        depth -= 1;
        if (depth === 0) {
          index += 1;
          break;
        }
      }
      body += char;
    }
    if (trimmed !== '') rules.push({ prelude: trimmed, body });
  }
  return rules;
}

interface Declaration {
  property: string;
  value: string;
}

function parseDeclarations(body: string): Declaration[] {
  const out: Declaration[] = [];
  for (const part of splitTopLevel(body, ';')) {
    const colon = part.indexOf(':');
    if (colon <= 0) continue;
    const property = part.slice(0, colon).trim().toLowerCase();
    if (!/^[a-z][a-z-]{0,48}$/.test(property)) continue;
    const value = part
      .slice(colon + 1)
      .replace(/\s*!\s*important\s*$/i, '')
      .trim();
    if (value === '' || value.length > 600) continue;
    out.push({ property, value });
  }
  return out;
}

// ---------------------------------------------------------------- value validators

const NUMBER = String.raw`[+-]?(?:\d+\.?\d*|\.\d+)`;
const RELATIVE_LENGTH = new RegExp(`^(${NUMBER})(em|rem|%)?$`, 'i');

/**
 * Relative length (em/rem/%; `0` may be unitless). `rem` is converted to `em` so the user's font-size
 * multiplier (`--bs-text-font-scale`) still applies. Out of range or an absolute unit: `null`.
 */
function relativeLength(
  value: string,
  limits: { em: readonly [number, number]; percent?: readonly [number, number] },
): string | null {
  const match = RELATIVE_LENGTH.exec(value.trim());
  if (match === null) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount)) return null;
  const unit = (match[2] ?? '').toLowerCase();
  if (unit === '') return amount === 0 ? '0' : null;
  if (unit === '%') {
    const range = limits.percent;
    if (range === undefined || amount < range[0] || amount > range[1]) return null;
    return `${amount}%`;
  }
  if (amount < limits.em[0] || amount > limits.em[1]) return null;
  return `${amount}em`;
}

const KEYWORD = /^[a-z][a-z-]*$/;

function oneOf(value: string, allowed: readonly string[]): string | null {
  const lower = value.trim().toLowerCase();
  return allowed.includes(lower) ? lower : null;
}

/** Parses a single font name, quoted or unquoted; `null` if unsafe. */
function parseFamilyName(raw: string): string | null {
  const text = raw.trim();
  if (text === '' || text.length > 80) return null;
  const quoted = /^(["'])(.*)\1$/.exec(text);
  if (quoted !== null) {
    const inner = (quoted[2] ?? '').trim();
    if (inner === '' || /["'\\<>{}();]/.test(inner)) return null;
    return inner;
  }
  // Unquoted: whitespace-separated words (`Times New Roman`).
  if (!/^[A-Za-z0-9_-]+(?: [A-Za-z0-9_-]+)*$/.test(text)) return null;
  return text;
}

interface FontFamilyOptions {
  /** Rename prefix for `@font-face` definitions. */
  readonly familyPrefix: string;
}

/**
 * Rewrites the `font-family` list. For each publisher name, first the book-specific renamed
 * name (matches if the book defined that name with `@font-face`), then the name itself (a system font).
 * If the list ends in `serif`/has no generic fallback, the app's reading font joins as fallback; other generic
 * families such as `monospace`/`sans-serif` are left alone.
 */
export function rewriteFontFamily(value: string, options: FontFamilyOptions): string | null {
  const entries: string[] = [];
  const generics: string[] = [];
  for (const piece of splitTopLevel(value, ',')) {
    if (entries.length + generics.length >= 8) break;
    const name = parseFamilyName(piece);
    if (name === null) return null;
    const lower = name.toLowerCase();
    if (CSS_WIDE.has(lower)) return null;
    if (GENERIC_FAMILIES.has(lower) && !/^["']/.test(piece.trim())) {
      generics.push(lower);
      continue;
    }
    entries.push(`"${publisherFamilyName(options.familyPrefix, name)}"`);
    entries.push(`"${name}"`);
  }
  if (entries.length === 0 && generics.length === 0) return null;
  const tail =
    generics.length === 0 || generics[0] === 'serif'
      ? ['var(--bs-font-reading)']
      : ([] as string[]);
  return [...entries, ...tail, ...generics].join(', ');
}

export interface DeclarationOptions {
  /** Should the font family come from the publisher? (`false` = app font; the family declaration is dropped.) */
  readonly fonts: boolean;
  readonly familyPrefix: string;
}

/** Validates and normalizes a single declaration; `null` if disallowed or unsafe. */
export function sanitizeDeclaration(
  property: string,
  rawValue: string,
  options: DeclarationOptions,
): string | null {
  const value = rawValue.trim();
  // Escape sequences, `url(`, `expression(`, function calls (var/calc/attr…), outside marks: none in any property.
  if (/[\\<>{}]/.test(value)) return null;
  if (
    /(?:url|expression|behavior|image-set|element|attr|env|calc|var|-moz-binding)\s*\(/i.test(value)
  )
    return null;
  if (/javascript:|vbscript:|data:|https?:|file:|@import/i.test(value)) return null;
  switch (property) {
    case 'font-family':
      return options.fonts ? rewriteFontFamily(value, options) : null;
    case 'font-style':
      return oneOf(value, ['normal', 'italic', 'oblique']);
    case 'font-weight': {
      const lower = value.toLowerCase();
      return ['normal', 'bold', 'bolder', 'lighter'].includes(lower) || /^[1-9]00$/.test(lower)
        ? lower
        : null;
    }
    case 'font-variant':
    case 'font-variant-caps':
    case 'font-variant-numeric':
    case 'font-variant-ligatures':
    case 'font-variant-position': {
      const lower = value.toLowerCase();
      if (value.includes('(') || value.includes('"') || value.includes("'")) return null;
      const words = lower.split(/\s+/);
      return words.length <= 6 &&
        words.every((word) => KEYWORD.test(word) || /^[a-z0-9-]+$/.test(word))
        ? words.join(' ')
        : null;
    }
    case 'font-feature-settings': {
      if (value.toLowerCase() === 'normal') return 'normal';
      const item = String.raw`"[A-Za-z0-9 ]{4}"(?:\s+(?:\d{1,3}|on|off))?`;
      return new RegExp(`^${item}(?:\\s*,\\s*${item}){0,7}$`).test(value) ? value : null;
    }
    case 'font-kerning':
      return oneOf(value, ['auto', 'normal', 'none']);
    case 'text-align':
      return oneOf(value, ['left', 'right', 'center', 'justify', 'start', 'end']);
    case 'text-transform':
      return oneOf(value, ['none', 'uppercase', 'lowercase', 'capitalize']);
    case 'vertical-align':
      return oneOf(value, ['baseline', 'sub', 'super']);
    case 'text-indent':
      return relativeLength(value, { em: [-4, 4], percent: [-20, 20] });
    case 'letter-spacing':
      return value.toLowerCase() === 'normal'
        ? 'normal'
        : relativeLength(value, { em: [-0.1, 0.5] });
    case 'word-spacing':
      return value.toLowerCase() === 'normal' ? 'normal' : relativeLength(value, { em: [-0.3, 1] });
    case 'font-size': {
      const keyword = SIZE_KEYWORDS[value.toLowerCase()];
      if (keyword !== undefined) return keyword;
      return relativeLength(value, { em: [0.3, 4], percent: [30, 400] });
    }
    default:
      return null;
  }
}

/** Validates a declaration list; returns the valid ones as `[property, value]`. */
export function sanitizeDeclarations(
  body: string,
  options: DeclarationOptions,
): Array<readonly [string, string]> {
  const out: Array<readonly [string, string]> = [];
  for (const { property, value } of parseDeclarations(body)) {
    const safe = sanitizeDeclaration(property, value, options);
    if (safe !== null) out.push([property, safe]);
  }
  return out;
}

/** Validates the text of a `style` attribute (no scope: written to that element only via CSSOM). */
export function sanitizeInlineStyle(
  style: string,
  options: DeclarationOptions,
): Array<readonly [string, string]> {
  if (style.length > MAX_INLINE_STYLE_CHARS) return [];
  return sanitizeDeclarations(style, options);
}

// ---------------------------------------------------------------- selectors

const PSEUDO_CLASSES = new Set([
  'first-child',
  'last-child',
  'only-child',
  'first-of-type',
  'last-of-type',
  'only-of-type',
]);
const PSEUDO_ELEMENTS = new Set(['first-letter', 'first-line']);
const NTH_ARG = /^(?:odd|even|\d{1,3}|[+-]?\d{0,3}n(?:\s*[+-]\s*\d{1,3})?)$/i;
const IDENT = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;

interface Compound {
  combinator: ' ' | '>' | '+' | '~';
  type: string | null;
  /** Transformed form of `.class`, `:pseudo-class` parts. */
  suffix: string;
  hasPseudoElement: boolean;
}

function parseCompound(text: string): Omit<Compound, 'combinator'> | null {
  let index = 0;
  let type: string | null = null;
  let suffix = '';
  let hasPseudoElement = false;
  const first = /^(\*|[A-Za-z][A-Za-z0-9-]*)/.exec(text);
  if (first !== null) {
    type = (first[1] ?? '').toLowerCase();
    index = first[0].length;
  }
  while (index < text.length) {
    const rest = text.slice(index);
    const char = rest[0];
    if (hasPseudoElement) return null; // nothing may follow a pseudo-element
    if (char === '.') {
      const match = /^\.([A-Za-z_][A-Za-z0-9_-]{0,63})/.exec(rest);
      if (match === null) return null;
      suffix += `.${PUBLISHER_CLASS_PREFIX}${match[1] ?? ''}`;
      index += match[0].length;
      continue;
    }
    if (char === ':') {
      const match = /^(::?)([A-Za-z-]+)(?:\(([^()]{1,24})\))?/.exec(rest);
      if (match === null) return null;
      const colons = match[1] ?? ':';
      const name = (match[2] ?? '').toLowerCase();
      const arg = match[3]?.replace(//g, '+');
      if (PSEUDO_ELEMENTS.has(name) && arg === undefined) {
        suffix += `::${name}`;
        hasPseudoElement = true;
      } else if (colons === ':' && PSEUDO_CLASSES.has(name) && arg === undefined) {
        suffix += `:${name}`;
      } else if (
        colons === ':' &&
        (name === 'nth-child' || name === 'nth-of-type') &&
        arg !== undefined &&
        NTH_ARG.test(arg.trim())
      ) {
        suffix += `:${name}(${arg.trim().toLowerCase()})`;
      } else {
        return null;
      }
      index += match[0].length;
      continue;
    }
    return null; // `#id`, `[attribute]`, `&`, `|` …
  }
  if (type === null && suffix === '') return null;
  return { type, suffix, hasPseudoElement };
}

/** Scopes a single complex selector; `null` for an unsupported construct. */
function scopeSelector(selector: string, scope: string): string | null {
  const text = selector.trim();
  if (text === '' || text.length > 300 || /[\\"'#[\]&|]/.test(text)) return null;
  // Parenthesized content (`:nth-child(2n + 1)`) is written without spaces and preserved so `+` is not mistaken for a combinator.
  const guarded = text.replace(/\(([^()]*)\)/g, (_match, inner: string) => {
    return `(${inner.replace(/\s+/g, '').replace(/\+/g, '')})`;
  });
  // Normalize combinators with the whitespace around them.
  const normalized = guarded
    .replace(/\s*([>+~])\s*/g, ' $1 ')
    .replace(/\s+/g, ' ')
    .trim();
  const tokens = normalized.split(' ');
  const compounds: Compound[] = [];
  let combinator: Compound['combinator'] = ' ';
  let expectCompound = true;
  for (const token of tokens) {
    if (token === '>' || token === '+' || token === '~') {
      if (expectCompound) return null;
      combinator = token;
      expectCompound = true;
      continue;
    }
    if (!expectCompound) combinator = ' ';
    const compound = parseCompound(token);
    if (compound === null) return null;
    compounds.push({ combinator, ...compound });
    expectCompound = false;
  }
  if (expectCompound || compounds.length === 0 || compounds.length > 8) return null;
  const last = compounds.length - 1;
  let output = scope;
  let index = 0;
  // Container: `html`/`body` may appear only at the start and bare (no classes).
  while (index < compounds.length) {
    const item = compounds[index];
    if (item === undefined) return null;
    const isRoot = item.type === 'html' || item.type === 'body';
    if (!isRoot) break;
    if (item.suffix !== '') return null;
    if (index > 0 && item.combinator !== ' ' && item.combinator !== '>') return null;
    index += 1;
  }
  if (index === compounds.length) return output; // container only (e.g. `body`)
  // A sibling of the container (`body + div`, `body ~ div`) would reach elements outside the scope: rejected.
  const afterRoot = compounds[index];
  if (
    index > 0 &&
    afterRoot !== undefined &&
    afterRoot.combinator !== ' ' &&
    afterRoot.combinator !== '>'
  ) {
    return null;
  }
  for (; index < compounds.length; index += 1) {
    const item = compounds[index];
    if (item === undefined) return null;
    if (item.type === 'html' || item.type === 'body') return null;
    if (item.type !== null && item.type !== '*' && !SELECTOR_TAGS.has(item.type)) return null;
    if (item.hasPseudoElement && index !== last) return null;
    const joiner = item.combinator === ' ' ? ' ' : ` ${item.combinator} `;
    output += `${joiner}${item.type ?? ''}${item.suffix}`;
  }
  return output;
}

/** Scopes a comma-separated selector list; `null` if there is not at least one valid selector. */
export function scopeSelectorList(prelude: string, scope: string): string | null {
  const scoped: string[] = [];
  for (const selector of splitTopLevel(prelude, ',')) {
    const result = scopeSelector(selector, scope);
    if (result !== null) scoped.push(result);
  }
  return scoped.length === 0 ? null : scoped.join(', ');
}

// ---------------------------------------------------------------- @font-face

export interface FontFaceContext {
  readonly bookId: string;
  /** Archive path of the style source (resolution base for relative `url()`). */
  readonly baseHref: string;
  /** Font file path in the book's archive -> `bsasset` manifest id. */
  readonly fontByHref: ReadonlyMap<string, string>;
  readonly familyPrefix: string;
}

const FONT_SRC_ENTRY =
  /^url\(\s*(?:"([^"\\]*)"|'([^'\\]*)'|([^\s"'()\\]*))\s*\)(?:\s*format\(\s*(?:"([A-Za-z0-9-]+)"|'([A-Za-z0-9-]+)'|([A-Za-z0-9-]+))\s*\))?$/i;

/**
 * Rewrites the `src` list: only `url()` entries pointing at the book's own font file remain.
 * `http:`, `data:`, `javascript:`, `//server`, `../` escaping the root, an unrecognized file, `local()`, SVG/EOT
 * format: the entry is dropped. If no entry remains, `null` (the rule is dropped).
 */
export function rewriteFontSrc(value: string, context: FontFaceContext): string | null {
  const entries: string[] = [];
  for (const piece of splitTopLevel(value, ',')) {
    const match = FONT_SRC_ENTRY.exec(piece.trim());
    if (match === null) continue;
    const target = match[1] ?? match[2] ?? match[3] ?? '';
    const format = (match[4] ?? match[5] ?? match[6] ?? '').toLowerCase();
    if (format !== '' && !FONT_FORMATS.has(format)) continue;
    const resolved = resolveContentHref(context.baseHref, target);
    if (resolved === null) continue;
    const assetId = context.fontByHref.get(resolved.path);
    if (assetId === undefined) continue;
    let url: string;
    try {
      url = bsassetAssetUrl(context.bookId, assetId);
    } catch {
      continue;
    }
    entries.push(`url("${url}")${format === '' ? '' : ` format("${format}")`}`);
  }
  return entries.length === 0 ? null : entries.join(', ');
}

function compileFontFace(body: string, context: FontFaceContext): string | null {
  let family: string | null = null;
  let src: string | null = null;
  let style: string | null = null;
  let weight: string | null = null;
  let range: string | null = null;
  for (const { property, value } of parseDeclarations(body)) {
    if (/[\\<>{}]/.test(value)) continue;
    switch (property) {
      case 'font-family':
        family = parseFamilyName(value);
        break;
      case 'src':
        src = rewriteFontSrc(value, context);
        break;
      case 'font-style':
        style = oneOf(value, ['normal', 'italic', 'oblique']);
        break;
      case 'font-weight': {
        const lower = value.toLowerCase();
        weight = /^(?:normal|bold|[1-9]00)(?: (?:normal|bold|[1-9]00))?$/.test(lower)
          ? lower
          : null;
        break;
      }
      case 'unicode-range':
        range =
          /^U\+[0-9A-Fa-f?]{1,6}(?:-[0-9A-Fa-f]{1,6})?(?:\s*,\s*U\+[0-9A-Fa-f?]{1,6}(?:-[0-9A-Fa-f]{1,6})?){0,63}$/.test(
            value,
          )
            ? value
            : null;
        break;
      default:
        break;
    }
  }
  if (family === null || src === null) return null;
  const lines = [
    `font-family: "${publisherFamilyName(context.familyPrefix, family)}"`,
    `src: ${src}`,
    'font-display: swap',
  ];
  if (style !== null) lines.push(`font-style: ${style}`);
  if (weight !== null) lines.push(`font-weight: ${weight}`);
  if (range !== null) lines.push(`unicode-range: ${range}`);
  return `@font-face { ${lines.join('; ')}; }`;
}

// ---------------------------------------------------------------- style source compilation

export interface CompileContext extends FontFaceContext {
  /** Selector prefix: `.bs-epub-chapter[data-bs-css~="<key>"]`. */
  readonly scope: string;
  /** `true` = the book's fonts (family + `@font-face`); `false` = app font. */
  readonly fonts: boolean;
}

/**
 * Converts a style source (linked CSS file or inline `<style>` text) into safe, scoped CSS.
 * Returns empty if the input exceeds the size limit. Each rule is independent: an invalid rule does not spoil the whole source.
 */
export function compileStylesheet(source: string, context: CompileContext): string {
  if (source.length > MAX_PUBLISHER_CSS_CHARS) return '';
  const declarationOptions: DeclarationOptions = {
    fonts: context.fonts,
    familyPrefix: context.familyPrefix,
  };
  const output: string[] = [];
  for (const rule of parseRules(source)) {
    if (rule.prelude.startsWith('@')) {
      const name = /^@([A-Za-z-]+)/.exec(rule.prelude)?.[1]?.toLowerCase();
      if (name === 'font-face' && rule.body !== null && context.fonts) {
        const face = compileFontFace(rule.body, context);
        if (face !== null) output.push(face);
      }
      continue; // `@import`, `@media`, `@page`, `@keyframes`, `@namespace` … are all dropped
    }
    if (rule.body === null) continue;
    const selectors = scopeSelectorList(rule.prelude, context.scope);
    if (selectors === null) continue;
    const declarations = sanitizeDeclarations(rule.body, declarationOptions);
    if (declarations.length === 0) continue;
    output.push(
      `${selectors} { ${declarations.map(([key, value]) => `${key}: ${value}`).join('; ')}; }`,
    );
    // The publisher's `body { font-family }` rule must reach headings too: the app's heading rule
    // (`.bs-text-article h1`) writes the family with its own token and would cut off inheritance. The publisher's own
    // `h1 { font-family }` rule comes later and wins (equal specificity, written later).
    const family = declarations.find(([key]) => key === 'font-family');
    if (family !== undefined && selectors.split(', ').includes(context.scope)) {
      output.push(`${context.scope} :is(h1, h2, h3, h4, h5, h6) { font-family: ${family[1]}; }`);
    }
  }
  return output.join('\n');
}

/** Scope selector of the chapter container (`data-bs-css` token match). */
export function scopeSelectorFor(key: string): string {
  return `.bs-epub-chapter[${PUBLISHER_SCOPE_ATTRIBUTE}~="${key}"]`;
}

/** Converts the publisher `class` attribute into a safe, prefixed class list (at most 8 classes). */
export function publisherClassList(value: string): string {
  return value
    .split(/\s+/)
    .filter((token) => IDENT.test(token))
    .slice(0, 8)
    .map((token) => `${PUBLISHER_CLASS_PREFIX}${token}`)
    .join(' ');
}
