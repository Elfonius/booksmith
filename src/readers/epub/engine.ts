/**
 * EPUB reader engine — `ReaderEngine` + `ReaderTextEngine`.
 *
 * Rust provides the spine and raw XHTML **one at a time** (`epub_info` /
 * `epub_chapter`); this engine turns the XHTML into a safe DOM with `sanitize.ts` and
 * draws it with its own typography. Scripts and external resources are not applied. The book's CSS is applied only
 * through the `publisherCss.ts` allow list and only when the font setting is "Book's own"; the book's
 * `@font-face` fonts come only from its own archive (`bsasset`).
 * The unit is the chapter: in continuous mode chapters are virtualized one under another, in single-page
 * mode you move chapter by chapter. Zoom is font size (`textZoom`);
 * the fit buttons are hidden in Reader.
 *
 * Images are converted to a `bsasset` address only if registered in the manifest and of an allowed image type.
 * Internal links go to the chapter/anchor target; external links are
 * non-clickable plain text.
 */

import {
  ReaderEngineError,
  assertPageNumber,
  throwAborted,
  throwIfAborted,
  type HighlightSpec,
  type OutlineItem,
  type PageViewOptions,
  type ReaderCapabilities,
  type ReaderMetadata,
  type ReaderTextEngine,
  type ReaderTextPageView,
  type SearchHitHighlight,
  type SelectionListener,
  type ThumbnailRenderMetrics,
  type ThumbnailRenderOptions,
  type Unsubscribe,
} from '../engine';
import { epubAnchorId } from './paths';
import { epubLocatorFromRange, epubLocatorFromValue, type EpubLocator } from './locator';
import { sanitizeXhtml, type SanitizedChapter } from './sanitize';
import { markHighlightNodes } from '../highlightMarks';
import { DEFAULT_TYPOGRAPHY, applyTextLayout } from '../typography';
import {
  PUBLISHER_SCOPE_ATTRIBUTE,
  compileStylesheet,
  scopeSelectorFor,
  shortHash,
} from './publisherCss';
import { documentStyleSink, settleFonts, type StyleSink } from './styleSink';
import './epub.css';
import '../text/text.css';
import '../highlight.css';

/** The narrow face of the `epub_info` response that the engine needs. */
export interface EpubOpenInfo {
  chapter_count: number;
  title: string | null;
  author: string | null;
  language: string | null;
  chapters: readonly { spine: number; href: string; byte_size: number }[];
  outline: readonly {
    level: number;
    title: string;
    spine: number;
    fragment: string | null;
  }[];
  images: readonly { asset_id: string; href: string; media_type: string }[];
  /** Font files in the book's own archive. Absent in old/mock responses. */
  fonts?: readonly { asset_id: string; href: string; media_type: string }[];
  /** CSS files in the book's own archive. Absent in old/mock responses. */
  styles?: readonly { asset_id: string; href: string; media_type: string }[];
}

/** Narrow face of the `epub_chapter` response. */
export interface EpubChapterData {
  spine: number;
  href: string;
  html: string;
}

export type EpubChapterLoader = (spine: number) => Promise<EpubChapterData>;

/** Text of the book's CSS file (`bsasset`); error or empty = no publisher style. */
export type EpubStyleLoader = (assetId: string) => Promise<string>;

export interface OpenEpubOptions {
  /** If absent, publisher CSS is not applied (including fonts). */
  loadStyle?: EpubStyleLoader;
  /** Style sink; if not given, the document's `adoptedStyleSheets` (publisher style is off if unsupported). */
  styleSink?: StyleSink | null;
}

/** Open EPUB instances: unique counter for the `@font-face` family-name prefix and the style key. */
let epubInstances = 0;

export interface OpenedEpub extends ReaderTextEngine<EpubLocator> {
  readonly kind: 'epub';
  progressPercent(page: number, ratio?: number): number;
  onInternalLink(listener: (spine: number, fragment: string | null) => void): Unsubscribe;
  renderPageView(
    host: HTMLElement,
    pageNumber: number,
    options?: PageViewOptions,
  ): Promise<EpubTextPageView>;
}

export interface EpubTextPageView extends ReaderTextPageView<EpubLocator> {
  readonly container: HTMLDivElement;
}

const RAW_CACHE_MAX = 8;
const TEXT_CACHE_MAX = 12;

function clampFontScale(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 1;
  return Math.min(4, Math.max(0.5, value));
}

const FONT_SCALE_VAR = '--bs-text-font-scale';

function buildOutline(
  headings: readonly { level: number; title: string; spine: number; fragment: string | null }[],
): OutlineItem[] {
  const roots: OutlineItem[] = [];
  const stack: { level: number; item: OutlineItem }[] = [];
  for (const heading of headings) {
    const item: OutlineItem = {
      title: heading.title,
      page: heading.spine,
      depth: 0,
      fragment: heading.fragment,
      children: [],
    };
    while (stack.length > 0 && (stack[stack.length - 1]?.level ?? 0) >= heading.level) {
      stack.pop();
    }
    item.depth = stack.length;
    const parent = stack[stack.length - 1];
    if (parent === undefined) roots.push(item);
    else parent.item.children.push(item);
    stack.push({ level: heading.level, item });
  }
  return roots;
}

function normalizeRects(
  rects: ArrayLike<DOMRect>,
  origin: DOMRect,
): { x: number; y: number; w: number; h: number }[] {
  if (!(origin.width > 0) || !(origin.height > 0)) return [];
  const out: { x: number; y: number; w: number; h: number }[] = [];
  for (const rect of Array.from(rects)) {
    if (!(rect.width > 0) || !(rect.height > 0)) continue;
    const x = Math.min(1, Math.max(0, (rect.left - origin.left) / origin.width));
    const y = Math.min(1, Math.max(0, (rect.top - origin.top) / origin.height));
    const w = Math.min(1 - x, Math.max(0, rect.width / origin.width));
    const h = Math.min(1 - y, Math.max(0, rect.height / origin.height));
    if (w > 0 && h > 0) out.push({ x, y, w, h });
  }
  return out;
}

function rectNodes(
  layer: HTMLElement,
  rects: readonly { x: number; y: number; w: number; h: number }[],
  className: string,
): HTMLElement[] {
  const nodes: HTMLElement[] = [];
  for (const rect of rects) {
    const node = document.createElement('div');
    node.className = className;
    node.style.left = `${rect.x * 100}%`;
    node.style.top = `${rect.y * 100}%`;
    node.style.width = `${rect.w * 100}%`;
    node.style.height = `${rect.h * 100}%`;
    layer.append(node);
    nodes.push(node);
  }
  return nodes;
}

function selectionAnchor(selection: Selection | null): {
  x: number;
  y: number;
  w: number;
  h: number;
} | null {
  if (selection === null || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (typeof range.getBoundingClientRect !== 'function') return null;
  const rect = range.getBoundingClientRect();
  if (!(rect.width > 0) || !(rect.height > 0)) return null;
  return { x: rect.left, y: rect.bottom, w: rect.width, h: 0 };
}

function pageContainerOf(node: Node | null): HTMLElement | null {
  if (node === null) return null;
  const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  const page = element?.closest('.bs-page-epub');
  return page instanceof HTMLElement ? page : null;
}

function clampRatio(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/**
 * Opens an EPUB book. `info` is the Rust `epub_info` response; `loadChapter` fetches the chapter
 * XHTML. The engine knows nothing about IPC.
 */
export function openEpub(
  bookId: string,
  info: EpubOpenInfo,
  loadChapter: EpubChapterLoader,
  openOptions: OpenEpubOptions = {},
): OpenedEpub {
  if (!Number.isInteger(info.chapter_count) || info.chapter_count < 1) {
    throw new ReaderEngineError('no-chapters', 'The EPUB has no readable chapters.');
  }
  const pageCount = info.chapter_count;
  const startedAt = performance.now();
  const infoBySpine = new Map(info.chapters.map((chapter) => [chapter.spine, chapter]));
  const chapterSpines = new Map(info.chapters.map((chapter) => [chapter.href, chapter.spine]));
  const byteWeights = info.chapters.map((chapter) => Math.max(1, chapter.byte_size));
  const totalBytes = byteWeights.reduce((sum, value) => sum + value, 0);
  const prefixBytes = byteWeights.reduce<number[]>((prefix, value) => {
    prefix.push((prefix.at(-1) ?? 0) + value);
    return prefix;
  }, []);
  const rawCache = new Map<number, EpubChapterData>();
  const textCache = new Map<number, string>();
  const viewsByContainer = new WeakMap<Element, EpubTextPageView>();
  const selectionListeners = new Set<SelectionListener<EpubLocator>>();
  const internalLinkListeners = new Set<(spine: number, fragment: string | null) => void>();
  const highlightListeners = new Set<
    (id: string, anchor: { x: number; y: number; w: number; h: number }) => void
  >();
  let activeView: EpubTextPageView | null = null;
  let closed = false;
  let selectionBound = false;
  let pendingTarget: { spine: number; fragment: string | null } | null = null;

  const instance = (epubInstances += 1);
  const familyPrefix = `bsb${instance}-`;
  const fontByHref = new Map((info.fonts ?? []).map((font) => [font.href, font.asset_id]));
  const styleByHref = new Map((info.styles ?? []).map((style) => [style.href, style.asset_id]));
  const styleSink =
    openOptions.styleSink === undefined ? documentStyleSink() : openOptions.styleSink;
  const loadStyle = openOptions.loadStyle;
  const styleTexts = new Map<string, Promise<string>>();
  /** Written style key → whether it contains `@font-face`. */
  const installedSheets = new Map<string, boolean>();

  const contextFor = (chapter: EpubChapterData) => ({
    bookId,
    spine: chapter.spine,
    href: chapter.href,
    images: info.images,
    chapterSpines,
  });

  /** If `bookFonts` is given, `class`/`style`/style sources are processed too (rendering only; not in text extraction). */
  const sanitize = (chapter: EpubChapterData, bookFonts?: boolean): SanitizedChapter =>
    sanitizeXhtml(chapter.html, {
      ...contextFor(chapter),
      ...(bookFonts === undefined ? {} : { publisher: { fonts: bookFonts, familyPrefix } }),
    });

  const styleTextOf = (assetId: string): Promise<string> => {
    let text = styleTexts.get(assetId);
    if (text === undefined) {
      text = (loadStyle?.(assetId) ?? Promise.resolve('')).catch(() => '');
      styleTexts.set(assetId, text);
    }
    return text;
  };

  /**
   * Compiles the chapter's style sources, writes them to the document and sets the `data-bs-css` key on the container.
   * Returns whether this style contains `@font-face` (to wait for the font to load before measuring). An error/empty
   * source is silently skipped: the book is read with the app typography.
   */
  const applyPublisherStyle = async (
    content: SanitizedChapter,
    chapter: EpubChapterData,
    bookFonts: boolean,
    signal: AbortSignal | undefined,
  ): Promise<boolean> => {
    if (styleSink === null || content.styleSources.length === 0) return false;
    const parts: { css: string; base: string; id: string }[] = [];
    for (const source of content.styleSources) {
      if (source.kind === 'inline') {
        parts.push({ css: source.css, base: chapter.href, id: `i${shortHash(source.css)}` });
        continue;
      }
      const assetId = styleByHref.get(source.href);
      if (assetId === undefined) continue;
      const css = await styleTextOf(assetId);
      throwIfAborted(signal);
      if (closed) throwAborted();
      if (css !== '') parts.push({ css, base: source.href, id: assetId });
    }
    if (parts.length === 0) return false;
    const signature = parts.map((part) => `${part.id}@${part.base}`).join('|');
    const key = `e${instance}-${bookFonts ? 'b' : 'a'}-${shortHash(signature)}`;
    let hasFaces = installedSheets.get(key);
    if (hasFaces === undefined) {
      const scope = scopeSelectorFor(key);
      const css = parts
        .map((part) =>
          compileStylesheet(part.css, {
            scope,
            fonts: bookFonts,
            bookId,
            baseHref: part.base,
            fontByHref,
            familyPrefix,
          }),
        )
        .filter((text) => text !== '')
        .join('\n');
      hasFaces = css.includes('@font-face');
      if (css !== '') styleSink.set(key, css);
      installedSheets.set(key, hasFaces && css !== '');
      if (css === '') return false;
    }
    content.root.setAttribute(PUBLISHER_SCOPE_ATTRIBUTE, key);
    return hasFaces;
  };

  const onSelectionChange = (): void => {
    const selection = document.getSelection();
    const text = selection?.toString() ?? '';
    const container = pageContainerOf(selection?.anchorNode ?? null);
    const view = (container === null ? undefined : viewsByContainer.get(container)) ?? activeView;
    const locator = view != null && text.length > 0 ? view.selectionToLocator(selection) : null;
    const anchor = text.length > 0 ? selectionAnchor(selection) : null;
    for (const listener of selectionListeners) listener(locator ?? null, text, anchor);
  };

  const bindSelection = (): void => {
    if (selectionBound) return;
    document.addEventListener('selectionchange', onSelectionChange);
    selectionBound = true;
  };

  const unbindSelection = (): void => {
    if (!selectionBound) return;
    document.removeEventListener('selectionchange', onSelectionChange);
    selectionBound = false;
  };

  const loadRaw = async (spine: number, signal?: AbortSignal): Promise<EpubChapterData> => {
    if (closed) throw new ReaderEngineError('closed', 'The EPUB is closed.');
    assertPageNumber(spine, pageCount);
    throwIfAborted(signal);
    const cached = rawCache.get(spine);
    if (cached !== undefined) return cached;
    const chapter = await loadChapter(spine);
    throwIfAborted(signal);
    if (closed) throwAborted();
    if (chapter.spine !== spine) {
      throw new ReaderEngineError('chapter-mismatch', 'The chapter does not match the request.');
    }
    if (!infoBySpine.has(spine)) {
      throw new ReaderEngineError('chapter-mismatch', 'The chapter is not in the spine.');
    }
    rawCache.set(spine, chapter);
    while (rawCache.size > RAW_CACHE_MAX) {
      const oldest = rawCache.keys().next();
      if (oldest.done === true) break;
      rawCache.delete(oldest.value);
    }
    return chapter;
  };

  const renderedText = async (spine: number): Promise<string> => {
    const cached = textCache.get(spine);
    if (cached !== undefined) return cached;
    const chapter = await loadRaw(spine);
    const text = sanitize(chapter).text;
    textCache.set(spine, text);
    while (textCache.size > TEXT_CACHE_MAX) {
      const oldest = textCache.keys().next();
      if (oldest.done === true) break;
      textCache.delete(oldest.value);
    }
    return text;
  };

  const scrollToTarget = (spine: number, fragment: string | null): boolean => {
    if (fragment === null || fragment === '') return false;
    const id = epubAnchorId(spine, fragment);
    const target = document.getElementById(id);
    if (target === null || !target.isConnected) return false;
    target.scrollIntoView({ block: 'start' });
    return true;
  };

  const navigate = (spine: number, fragment: string | null): void => {
    if (scrollToTarget(spine, fragment)) {
      pendingTarget = null;
      return;
    }
    pendingTarget = { spine, fragment };
    for (const listener of internalLinkListeners) listener(spine, fragment);
  };

  const applyPendingTarget = (spine: number): void => {
    const target = pendingTarget;
    if (target === null || target.spine !== spine) return;
    pendingTarget = null;
    const scroll = (): void => {
      scrollToTarget(spine, target.fragment);
    };
    if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(scroll);
    else scroll();
  };

  bindSelection();

  const opened: OpenedEpub = {
    kind: 'epub',
    bookId,
    capabilities: {
      text: true,
      outline: true,
      readingDirection: false,
      textZoom: true,
      // If the book carries its own font/CSS, the "Book's own" option is applied.
      bookTypeface: styleByHref.size > 0 || fontByHref.size > 0,
    } satisfies ReaderCapabilities,
    pageCount,
    progressPercent(page: number, ratio?: number): number {
      const index = Math.min(pageCount, Math.max(1, Math.round(page))) - 1;
      const before = index === 0 ? 0 : (prefixBytes[index - 1] ?? 0);
      const within = (byteWeights[index] ?? 1) * clampRatio(ratio);
      if (totalBytes <= 0) return Math.min(1, (index + clampRatio(ratio)) / pageCount);
      return Math.min(1, Math.max(0, (before + within) / totalBytes));
    },
    readMetadata(): Promise<ReaderMetadata> {
      return Promise.resolve({
        title: info.title,
        author: info.author,
        pageCount,
      });
    },
    readOutline: () => Promise.resolve(buildOutline(info.outline)),
    pageText(spine: number): Promise<string> {
      assertPageNumber(spine, pageCount);
      if (closed) return Promise.reject(new ReaderEngineError('closed', 'closed'));
      return renderedText(spine);
    },
    async renderPageView(
      host: HTMLElement,
      spine: number,
      options: PageViewOptions = {},
    ): Promise<EpubTextPageView> {
      assertPageNumber(spine, pageCount);
      const signal = options.signal;
      throwIfAborted(signal);
      const renderStartedAt = performance.now();
      const chapter = await loadRaw(spine, signal);
      throwIfAborted(signal);
      const bookFonts = (options.layout?.font ?? DEFAULT_TYPOGRAPHY.font) === 'book';
      const content = sanitize(chapter, bookFonts);
      const hasFontFaces = await applyPublisherStyle(content, chapter, bookFonts, signal);
      throwIfAborted(signal);
      const fallbackWidth =
        host.clientWidth > 0 ? host.clientWidth : (options.fit?.width ?? (window.innerWidth || 1));
      const width = Math.max(1, Math.round(options.fit?.width ?? fallbackWidth));
      const scale = clampFontScale(options.fontScale);

      const container = document.createElement('div');
      container.className = 'bs-page bs-page-text bs-page-epub';
      container.dataset.bsEpubSpine = String(spine);
      container.style.width = `${width}px`;
      const article = document.createElement('article');
      article.className = 'bs-text-article bs-epub-article';
      article.lang = info.language ?? document.documentElement.lang;
      article.style.setProperty(FONT_SCALE_VAR, String(scale));
      // Text layout uses our own attributes; publisher style goes only through the `publisherCss` allow list.
      applyTextLayout(article, options.layout);
      article.append(content.root);
      const highlightLayer = document.createElement('div');
      highlightLayer.className = 'bs-text-overlay';
      highlightLayer.dataset.bsEpubHighlights = '';
      const searchLayer = document.createElement('div');
      searchLayer.className = 'bs-text-overlay';
      searchLayer.dataset.bsEpubSearch = '';
      container.append(article, highlightLayer, searchLayer);

      const linkByElement = new Map(content.links.map((link) => [link.element, link]));
      article.addEventListener('click', (event) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        const anchor = target.closest('a');
        if (!(anchor instanceof HTMLAnchorElement)) return;
        const link = linkByElement.get(anchor);
        if (link === undefined) return;
        event.preventDefault();
        navigate(link.spine, link.fragment);
      });

      throwIfAborted(signal);
      if (options.replace === true) host.replaceChildren(container);
      else host.append(container);

      if (hasFontFaces) {
        // If the book's font arrives late and reflows the text, highlight/search ratios go stale:
        // the font load is awaited (with a short timeout) before measuring and painting highlights.
        void container.getBoundingClientRect();
        await settleFonts();
        throwIfAborted(signal);
      }

      const measured = Math.max(
        1,
        Math.round(
          container.getBoundingClientRect().height ||
            article.scrollHeight ||
            options.fit?.height ||
            1,
        ),
      );
      container.style.minHeight = `${measured}px`;

      const rectFor = (range: Range): { x: number; y: number; w: number; h: number }[] => {
        const origin = container.getBoundingClientRect();
        if (typeof range.getClientRects !== 'function') return [];
        return normalizeRects(range.getClientRects(), origin);
      };

      const rectsFor = (
        start: number,
        end: number,
      ): { x: number; y: number; w: number; h: number }[] => {
        if (!(end > start)) return [];
        const out: { x: number; y: number; w: number; h: number }[] = [];
        for (const span of content.spans) {
          if (span.end <= start || span.start >= end) continue;
          const from = Math.max(start, span.start) - span.start;
          const to = Math.min(end, span.end) - span.start;
          if (to <= from) continue;
          const range = document.createRange();
          range.setStart(span.node, from);
          range.setEnd(span.node, to);
          out.push(...rectFor(range));
        }
        return out;
      };

      const view: EpubTextPageView = {
        pageNumber: spine,
        scale: 1,
        dpr: window.devicePixelRatio || 1,
        width,
        height: measured,
        container,
        canvas: document.createElement('canvas'),
        text: content.text,
        metrics: {
          width,
          height: measured,
          dpr: window.devicePixelRatio || 1,
          scale: 1,
          fitScale: 1,
          fitWidthScale: 1,
          renderMs: performance.now() - renderStartedAt,
          textLayerMs: 0,
          totalMs: performance.now() - startedAt,
        },
        selectionToLocator(selection: Selection | null): EpubLocator | null {
          if (selection === null || selection.rangeCount === 0 || selection.isCollapsed)
            return null;
          const range = selection.getRangeAt(0);
          if (!container.contains(range.commonAncestorContainer)) return null;
          return epubLocatorFromRange(range, spine, content.spans, selection.toString());
        },
        hitRects(start: number, end: number) {
          return rectsFor(start, end);
        },
        paintSearchHits(items: readonly SearchHitHighlight[]): HTMLElement[] {
          searchLayer.replaceChildren();
          const painted: HTMLElement[] = [];
          for (const item of items) {
            const nodes = rectNodes(searchLayer, item.rects, 'bs-text-search-hit');
            for (const node of nodes) {
              node.dataset.bsSearchActive = item.active ? 'true' : 'false';
            }
            painted.push(...nodes);
          }
          return painted;
        },
        clearSearchHits(): void {
          searchLayer.replaceChildren();
        },
        setHighlights(
          items: readonly HighlightSpec<EpubLocator>[],
          onFailure?: (item: HighlightSpec<EpubLocator>, error: unknown) => void,
        ): HTMLElement[] {
          highlightLayer.replaceChildren();
          const painted: HTMLElement[] = [];
          for (const item of items) {
            const locator = epubLocatorFromValue(item.locator);
            if (locator === null || locator.spine !== spine) continue;
            const rects = rectsFor(locator.start, locator.end);
            if (rects.length === 0) {
              onFailure?.(item, new ReaderEngineError('highlight-missing', 'off-page'));
              continue;
            }
            const nodes = rectNodes(highlightLayer, rects, 'bs-text-highlight');
            markHighlightNodes(nodes, item);
            painted.push(...nodes);
          }
          return painted;
        },
        clearHighlights(): void {
          highlightLayer.replaceChildren();
        },
      };

      activeView = view;
      viewsByContainer.set(container, view);
      applyPendingTarget(spine);
      return view;
    },
    async renderThumbnail(
      spine: number,
      canvas: HTMLCanvasElement,
      options: ThumbnailRenderOptions = {},
    ): Promise<ThumbnailRenderMetrics> {
      assertPageNumber(spine, pageCount);
      throwIfAborted(options.signal);
      const text = await renderedText(spine);
      const requested = options.width ?? 96;
      const width = Math.max(
        1,
        Math.round(Number.isFinite(requested) && requested > 0 ? requested : 96),
      );
      const height = Math.max(1, Math.round(width * 1.25));
      canvas.width = width;
      canvas.height = height;
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      const context = canvas.getContext('2d');
      if (context === null) {
        throw new ReaderEngineError('canvas-unavailable', 'The thumbnail canvas is unavailable.');
      }
      const styles = getComputedStyle(document.documentElement);
      const background = styles.getPropertyValue('--bs-reader-bg').trim();
      const ink = styles.getPropertyValue('--bs-reader-text').trim();
      const family = styles.getPropertyValue('--bs-font-reading').trim();
      if (background !== '') {
        context.fillStyle = background;
        context.fillRect(0, 0, width, height);
      }
      if (ink !== '') context.fillStyle = ink;
      const size = Math.max(1, Math.round(width / 12));
      context.font = `${size}px ${family === '' ? 'serif' : family}`;
      const lines = text.split('\n').filter((line) => line.trim() !== '');
      const limit = Math.max(1, Math.floor(height / (size * 1.6)));
      lines.slice(0, limit).forEach((line, index) => {
        context.fillText(line.slice(0, 40), size, size * (index + 1) * 1.6);
      });
      return { width, height, scale: 1 };
    },
    onSelection(listener: SelectionListener<EpubLocator>): Unsubscribe {
      selectionListeners.add(listener);
      return () => selectionListeners.delete(listener);
    },
    onHighlightActivated(listener) {
      highlightListeners.add(listener);
      return () => highlightListeners.delete(listener);
    },
    onInternalLink(listener) {
      internalLinkListeners.add(listener);
      return () => internalLinkListeners.delete(listener);
    },
    setHighlights(
      items: readonly HighlightSpec<EpubLocator>[],
      onFailure?: (item: HighlightSpec<EpubLocator>, error: unknown) => void,
    ): HTMLElement[] {
      return activeView === null ? [] : activeView.setHighlights(items, onFailure);
    },
    close(): Promise<void> {
      closed = true;
      unbindSelection();
      selectionListeners.clear();
      internalLinkListeners.clear();
      highlightListeners.clear();
      rawCache.clear();
      textCache.clear();
      for (const key of installedSheets.keys()) styleSink?.delete(key);
      installedSheets.clear();
      styleTexts.clear();
      activeView = null;
      pendingTarget = null;
      return Promise.resolve();
    },
  };
  return opened;
}
