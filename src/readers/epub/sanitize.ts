/**
 * Converts untrusted EPUB XHTML into a new, inert DOM tree via an allowlist.
 *
 * **Security boundary:** Raw XHTML is neutralized at text level BEFORE parsing:
 * `on*`, `style`, `src`, `href`, `srcset`, `poster`, `data`
 * and `data-*` attribute names are moved to `data-bs-raw-*` names. So the
 * inert document of `DOMParser` (application/xhtml+xml; text/html on error)
 * does not try to load resources and does not report inline style/event violations to the CSP.
 * Then every node is rebuilt with `createElement` + `textContent`.
 * `innerHTML`, `outerHTML`, `insertAdjacentHTML` and `document.write`
 * are not used. The allowlist interprets only `href`/`src` values moved to the raw name;
 * the book's own CSS, `class`/`style`, event attributes and external
 * resources are discarded. External links become non-clickable plain text, external images
 * become alt text.
 *
 * **Publisher style:** `class` names are carried with a `bsx-` prefix; `style` attributes and
 * `<style>`/`<link rel=stylesheet>` sources pass through the `publisherCss.ts` allowlist. This module only
 * (a) writes inline `style` via the CSSOM (`element.style.setProperty`; the CSSOM is not CSP inline style) and
 * (b) lists style sources (`styleSources`); the engine compiles and applies the sources (`engine.ts`).
 *
 * Text offsets (`start`/`end`) are UTF-16 offsets into the clean text this module
 * produces; locator and search use this single source.
 */

import { bsassetAssetUrl } from '../engine';
import type { TextSpan } from '../text/markdown';
import { epubAnchorId, resolveContentHref } from './paths';
import {
  MAX_PUBLISHER_CSS_CHARS,
  publisherClassList,
  sanitizeInlineStyle,
  type DeclarationOptions,
} from './publisherCss';

/** Prefix to which raw attribute names are moved before parsing. */
const RAW_ATTRIBUTE_PREFIX = 'data-bs-raw-';

/** Is this a source/event/style attribute that must not reach the parser? */
function mustNeutralizeAttribute(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    lower.startsWith('on') ||
    lower === 'style' ||
    lower === 'src' ||
    lower === 'href' ||
    lower === 'srcset' ||
    lower === 'poster' ||
    lower === 'data' ||
    lower.endsWith(':href') ||
    lower.endsWith(':src') ||
    lower.startsWith('data-')
  );
}

/** Inert name: a form the parser cannot interpret as an attribute/event. */
function inertAttributeName(name: string): string {
  const safe = name.toLowerCase().replace(/[^a-z0-9_.-]/g, '-');
  return `${RAW_ATTRIBUTE_PREFIX}${safe}`;
}

/** Rewrites attribute names without touching values and quotes. */
function rewriteAttributes(source: string): string {
  let output = '';
  let index = 0;
  while (index < source.length) {
    const char = source[index] ?? '';
    if (/\s/.test(char)) {
      output += char;
      index += 1;
      continue;
    }
    if (char === '/') {
      output += char;
      index += 1;
      continue;
    }
    const nameStart = index;
    while (index < source.length && !/[\s=/>]/.test(source[index] ?? '')) index += 1;
    if (index === nameStart) {
      output += char;
      index += 1;
      continue;
    }
    const name = source.slice(nameStart, index);
    output += mustNeutralizeAttribute(name) ? inertAttributeName(name) : name;
    while (index < source.length && /\s/.test(source[index] ?? '')) {
      output += source[index];
      index += 1;
    }
    if (source[index] !== '=') continue;
    output += '=';
    index += 1;
    while (index < source.length && /\s/.test(source[index] ?? '')) {
      output += source[index];
      index += 1;
    }
    const quote = source[index];
    if (quote === '"' || quote === "'") {
      output += quote;
      index += 1;
      while (index < source.length && source[index] !== quote) {
        output += source[index];
        index += 1;
      }
      if (index < source.length) {
        output += quote;
        index += 1;
      }
      continue;
    }
    // Unquoted value: whitespace, a tag end or `/>` ends the value;
    // a lone `/` can be part of the value (URL).
    while (index < source.length) {
      const valueChar = source[index] ?? '';
      if (/\s/.test(valueChar) || valueChar === '>') break;
      if (valueChar === '/' && source[index + 1] === '>') break;
      output += valueChar;
      index += 1;
    }
  }
  return output;
}

/**
 * An inline `<style>` does not reach the parser by tag name: under the app CSP even in an inert document
 * a `<style>` element reports a `style-src-elem` violation (a console error in WebView2). The name is moved to `bs-style`;
 * its text is still read only by `collectStyleSources` and passed through the allowlist.
 */
const INERT_STYLE_TAG = 'bs-style';

/** Rewrites the inside of `<...>`; closing/declaration tags stay as is (except `</style>`). */
function rewriteTag(inner: string): string {
  if (/^\/\s*style(?![^\s>])/i.test(inner)) return `/${INERT_STYLE_TAG}`;
  if (inner.startsWith('/') || inner.startsWith('!') || inner.startsWith('?') || inner === '') {
    return inner;
  }
  const name = /^[^\s/>]+/.exec(inner)?.[0];
  if (name === undefined) return inner;
  const tag = name.toLowerCase() === 'style' ? INERT_STYLE_TAG : name;
  return `${tag}${rewriteAttributes(inner.slice(name.length))}`;
}

/** The `>` position of a tag; a `>` inside quotes does not end the tag. */
function tagEnd(html: string, start: number): number {
  let quote: string | null = null;
  for (let index = start; index < html.length; index += 1) {
    const char = html[index];
    if (quote !== null) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === '>') return index;
  }
  return html.length;
}

/**
 * Neutralizes dangerous attribute names in the raw XHTML text before parsing.
 * Comment, CDATA and doctype blocks are preserved as is; if `<` does not
 * start a tag it is left as text. A pure text operation: no DOM.
 */
export function neutralizeRawMarkup(html: string): string {
  let output = '';
  let index = 0;
  while (index < html.length) {
    const start = html.indexOf('<', index);
    if (start < 0) {
      output += html.slice(index);
      break;
    }
    output += html.slice(index, start);
    if (html.startsWith('<!--', start)) {
      const end = html.indexOf('-->', start + 4);
      if (end < 0) {
        output += html.slice(start);
        break;
      }
      output += html.slice(start, end + 3);
      index = end + 3;
      continue;
    }
    if (html.startsWith('<![CDATA[', start)) {
      const end = html.indexOf(']]>', start + 9);
      if (end < 0) {
        output += html.slice(start);
        break;
      }
      output += html.slice(start, end + 3);
      index = end + 3;
      continue;
    }
    const next = html[start + 1] ?? '';
    if (!/[A-Za-z!/?]/.test(next)) {
      output += '<';
      index = start + 1;
      continue;
    }
    const end = tagEnd(html, start + 1);
    if (end >= html.length) {
      // An unclosed tag must not leak a raw attribute to the parser either.
      output += `<${rewriteTag(html.slice(start + 1))}`;
      break;
    }
    output += `<${rewriteTag(html.slice(start + 1, end))}>`;
    index = end + 1;
  }
  return output;
}

/** Raw attribute value moved before parsing. */
function rawAttribute(source: Element, name: string): string | null {
  return source.getAttribute(`${RAW_ATTRIBUTE_PREFIX}${name}`);
}

const ALLOWED = new Set([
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

/** The text of these elements is also discarded; the text of other disallowed ones is kept. */
const DROP_WITH_CONTENT = new Set([
  'script',
  'style',
  INERT_STYLE_TAG,
  'template',
  'head',
  'title',
  'meta',
  'link',
  'base',
  'noscript',
]);

const GLOBAL_ATTRIBUTES = new Set(['lang', 'dir', 'title', 'colspan', 'rowspan']);

/** Block elements that produce a line separator in text (no fake nodes in the DOM). */
const BLOCK = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'p',
  'div',
  'section',
  'article',
  'blockquote',
  'pre',
  'ul',
  'ol',
  'li',
  'dl',
  'dt',
  'dd',
  'table',
  'thead',
  'tbody',
  'tr',
  'figure',
  'figcaption',
]);

export interface EpubImageSource {
  asset_id: string;
  href: string;
  media_type: string;
}

export interface EpubInternalLink {
  element: HTMLAnchorElement;
  spine: number;
  fragment: string | null;
}

/** A section's publisher style source: a linked stylesheet (archive path) or inline `<style>` text. */
export type EpubStyleSource =
  | { readonly kind: 'link'; readonly href: string }
  | { readonly kind: 'inline'; readonly css: string };

export interface SanitizedChapter {
  root: HTMLDivElement;
  text: string;
  spans: readonly TextSpan[];
  links: readonly EpubInternalLink[];
  /** Style sources in document order (at most 8); empty if publisher style is off. */
  styleSources: readonly EpubStyleSource[];
}

export interface SanitizeOptions {
  bookId: string;
  spine: number;
  href: string;
  images: readonly EpubImageSource[];
  /** Normalized section path → 1-based spine order. */
  chapterSpines: ReadonlyMap<string, number>;
  /**
   * Publisher style. If not given `class`/`style`/style sources are stripped (text extraction, search).
   * If `fonts` is off (app font) inline `font-family` is also discarded.
   */
  publisher?: DeclarationOptions;
}

interface SanitizeContext extends SanitizeOptions {
  imageByPath: ReadonlyMap<string, string>;
}

interface TextBuilder {
  readonly root: HTMLDivElement;
  readonly spans: TextSpan[];
  readonly links: EpubInternalLink[];
  text: string;
}

function builderFor(): TextBuilder {
  return {
    root: document.createElement('div'),
    spans: [],
    links: [],
    text: '',
  };
}

function appendText(builder: TextBuilder, parent: Node, value: string): Text {
  const node = document.createTextNode(value);
  parent.appendChild(node);
  const start = builder.text.length;
  builder.text += value;
  builder.spans.push({ node, start, end: builder.text.length });
  return node;
}

/** Block boundary: only adds a line break to plain text (no DOM node). */
function separate(builder: TextBuilder): void {
  if (builder.text === '' || builder.text.endsWith('\n')) return;
  builder.text += '\n';
}

function internalTarget(
  href: string,
  baseHref: string,
  spine: number,
  chapterSpines: ReadonlyMap<string, number>,
): { spine: number; fragment: string | null } | null {
  if (href.trim() === '') return null;
  const resolved = resolveContentHref(baseHref, href);
  if (resolved === null) return null;
  const targetSpine = resolved.path === baseHref ? spine : chapterSpines.get(resolved.path);
  if (targetSpine === undefined) return null;
  return { spine: targetSpine, fragment: resolved.fragment };
}

function safeTitle(value: string | null): string | null {
  if (value === null) return null;
  const clean = Array.from(value, (character) => {
    const code = character.codePointAt(0) ?? 0;
    return code < 0x20 || code === 0x7f ? ' ' : character;
  })
    .join('')
    .trim();
  return clean === '' ? null : clean.slice(0, 1000);
}

function safeDir(value: string | null): string | null {
  return value === 'ltr' || value === 'rtl' || value === 'auto' ? value : null;
}

function safeLang(value: string | null): string | null {
  return value !== null && /^[A-Za-z0-9-]{1,35}$/.test(value) ? value : null;
}

function safeSpan(value: string | null): string | null {
  if (value === null || !/^[1-9][0-9]{0,3}$/.test(value)) return null;
  return value;
}

function copyCommonAttributes(source: Element, target: HTMLElement): void {
  for (const attribute of Array.from(source.attributes)) {
    const name = attribute.name.toLowerCase();
    if (!GLOBAL_ATTRIBUTES.has(name)) continue;
    let value: string | null = attribute.value;
    if (name === 'dir') value = safeDir(value);
    else if (name === 'lang') value = safeLang(value);
    else if (name === 'title') value = safeTitle(value);
    else if (name === 'colspan' || name === 'rowspan') value = safeSpan(value);
    if (value !== null) target.setAttribute(name, value);
  }
}

/**
 * Writes the publisher `class` (prefixed) and inline `style` (declarations that passed the allowlist) to the target.
 * `style` is written via the CSSOM: CSP `style-src 'self'` blocks the inline style attribute, not the CSSOM,
 * and the attribute is never copied to the target as raw text.
 */
function copyPublisherAttributes(
  source: Element,
  target: HTMLElement,
  options: SanitizeContext,
): void {
  const publisher = options.publisher;
  if (publisher === undefined) return;
  const className = source.getAttribute('class');
  if (className !== null) {
    const list = publisherClassList(className);
    if (list !== '') target.className = list;
  }
  const style = rawAttribute(source, 'style');
  if (style !== null) {
    for (const [property, value] of sanitizeInlineStyle(style, publisher)) {
      target.style.setProperty(property, value);
    }
  }
}

const MAX_STYLE_SOURCES = 8;

/** Linked stylesheets and inline `<style>` sources in document order. */
function collectStyleSources(documentNode: Document, baseHref: string): EpubStyleSource[] {
  const sources: EpubStyleSource[] = [];
  for (const element of Array.from(documentNode.querySelectorAll(`link,${INERT_STYLE_TAG}`))) {
    if (sources.length >= MAX_STYLE_SOURCES) break;
    const tag = element.localName.toLowerCase();
    if (tag === 'link') {
      const rel = (element.getAttribute('rel') ?? '').toLowerCase().split(/\s+/);
      if (!rel.includes('stylesheet') || rel.includes('alternate')) continue;
      const href = rawAttribute(element, 'href');
      const resolved = href === null ? null : resolveContentHref(baseHref, href);
      if (resolved !== null) sources.push({ kind: 'link', href: resolved.path });
      continue;
    }
    const type = (element.getAttribute('type') ?? 'text/css').trim().toLowerCase();
    if (type !== '' && type !== 'text/css') continue;
    const css = element.textContent ?? '';
    if (css.trim() !== '' && css.length <= MAX_PUBLISHER_CSS_CHARS) {
      sources.push({ kind: 'inline', css });
    }
  }
  return sources;
}

function elementId(source: Element, spine: number): string | null {
  const id = source.getAttribute('id');
  if (id === null || id.trim() === '') return null;
  return epubAnchorId(spine, id);
}

function imageSource(
  src: string,
  baseHref: string,
  imageByPath: ReadonlyMap<string, string>,
  bookId: string,
): string | null {
  const resolved = resolveContentHref(baseHref, src);
  if (resolved === null) return null;
  const assetId = imageByPath.get(resolved.path);
  return assetId === undefined ? null : bsassetAssetUrl(bookId, assetId);
}

function sanitizeNode(
  source: Node,
  target: Node,
  builder: TextBuilder,
  options: SanitizeContext,
  depth = 0,
): void {
  if (depth > 512) return;
  if (source.nodeType === Node.TEXT_NODE) {
    const value = source.nodeValue ?? '';
    if (value !== '') appendText(builder, target, value);
    return;
  }
  if (source.nodeType !== Node.ELEMENT_NODE) return;
  const sourceElement = source as Element;
  const tag = sourceElement.localName.toLowerCase();
  if (DROP_WITH_CONTENT.has(tag)) return;

  if (!ALLOWED.has(tag)) {
    for (const child of Array.from(sourceElement.childNodes)) {
      sanitizeNode(child, target, builder, options, depth + 1);
    }
    return;
  }

  if (tag === 'a') {
    // Moved to `data-bs-raw-href` before parsing; there is no live `href`.
    const href = rawAttribute(sourceElement, 'href');
    const label = sourceElement.textContent ?? '';
    if (href === null) {
      for (const child of Array.from(sourceElement.childNodes)) {
        sanitizeNode(child, target, builder, options, depth + 1);
      }
      return;
    }
    const internal = internalTarget(href, options.href, options.spine, options.chapterSpines);
    if (internal === null) {
      // An external/unresolvable link is not clickable: label + address as plain text.
      const span = document.createElement('span');
      span.className = 'bs-epub-external-link';
      const text = label === '' ? href : label;
      appendText(builder, span, text);
      if (label !== '') appendText(builder, span, ` (${href})`);
      target.appendChild(span);
      return;
    }
    const anchor = document.createElement('a');
    copyCommonAttributes(sourceElement, anchor);
    copyPublisherAttributes(sourceElement, anchor, options);
    anchor.setAttribute('href', `#${epubAnchorId(internal.spine, internal.fragment ?? '')}`);
    const sourceId = elementId(sourceElement, options.spine);
    if (sourceId !== null) anchor.id = sourceId;
    builder.links.push({ element: anchor, ...internal });
    target.appendChild(anchor);
    for (const child of Array.from(sourceElement.childNodes)) {
      sanitizeNode(child, anchor, builder, options, depth + 1);
    }
    return;
  }

  if (BLOCK.has(tag)) separate(builder);

  if (tag === 'br') {
    separate(builder);
    target.appendChild(document.createElement('br'));
    return;
  }

  if (tag === 'img') {
    const src = rawAttribute(sourceElement, 'src');
    const alt = safeTitle(sourceElement.getAttribute('alt')) ?? '';
    const asset =
      src === null ? null : imageSource(src, options.href, options.imageByPath, options.bookId);
    if (asset === null) {
      if (alt !== '') {
        const span = document.createElement('span');
        span.className = 'bs-epub-image-missing';
        appendText(builder, span, alt);
        target.appendChild(span);
      }
      return;
    }
    const image = document.createElement('img');
    image.src = asset;
    image.alt = alt;
    const sourceId = elementId(sourceElement, options.spine);
    if (sourceId !== null) image.id = sourceId;
    target.appendChild(image);
    return;
  }

  const element = document.createElement(tag);
  copyCommonAttributes(sourceElement, element);
  copyPublisherAttributes(sourceElement, element, options);
  const sourceId = elementId(sourceElement, options.spine);
  if (sourceId !== null) element.id = sourceId;
  target.appendChild(element);
  for (const child of Array.from(sourceElement.childNodes)) {
    sanitizeNode(child, element, builder, options, depth + 1);
  }
}

/**
 * Converts XHTML into a safe DOM. The source document is only read; target nodes
 * are in a new document. The returned text/spans are the source of selection and highlight offsets.
 */
export function sanitizeXhtml(html: string, options: SanitizeOptions): SanitizedChapter {
  const parser = new DOMParser();
  // Raw attributes are neutralized before reaching the parser: even in an inert document
  // no resource loading/event binding/CSP violation is attempted.
  const inertMarkup = neutralizeRawMarkup(html);
  let documentNode = parser.parseFromString(inertMarkup, 'application/xhtml+xml');
  if (documentNode.getElementsByTagName('parsererror').length > 0) {
    documentNode = parser.parseFromString(inertMarkup, 'text/html');
  }
  const sourceRoot = documentNode.body ?? documentNode.documentElement;
  const builder = builderFor();
  const context: SanitizeContext = {
    ...options,
    imageByPath: new Map(options.images.map((image) => [image.href, image.asset_id])),
  };
  if (sourceRoot !== null) {
    for (const child of Array.from(sourceRoot.childNodes)) {
      sanitizeNode(child, builder.root, builder, context);
    }
  }
  builder.root.className = 'bs-epub-chapter';
  const styleSources =
    options.publisher === undefined ? [] : collectStyleSources(documentNode, options.href);
  return {
    root: builder.root,
    text: builder.text,
    spans: builder.spans,
    links: builder.links,
    styleSources,
  };
}
