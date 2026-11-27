/**
 * Text (TXT/MD) reader engine — `ReaderEngine` + `ReaderTextEngine`.
 *
 * Rust provides the page (slice) and its text **one at a time** (`text_info`/`text_page`);
 * this engine draws the page not to a canvas but to the DOM: the reading text's serif body typeface and
 * reading-theme colors come from `--bs-*` tokens. Zoom is not a page scale but a
 * **font-size** multiplier (`capabilities.textZoom`); the fit
 * buttons are hidden in Reader.
 *
 * Security: the Markdown converter (`markdown.ts`) uses only `createElement` +
 * `textContent`; this file also does not write `innerHTML`. Raw HTML appears as
 * text, no image/link is loaded.
 *
 * Selection/highlight/search go through the offset mapping between the page plain text and
 * the DOM text nodes (`markdown.ts` `TextSpan`); the locator schema is in
 * `text/locator.ts`.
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
  type ReaderPageView,
  type ReaderTextEngine,
  type ReaderTextPageView,
  type SearchHitHighlight,
  type SelectionListener,
  type ThumbnailRenderMetrics,
  type ThumbnailRenderOptions,
  type Unsubscribe,
} from '../engine';
import { renderMarkdown, renderPlainText, type RenderedText } from './markdown';
import { textLocatorFromRange, textLocatorFromValue, type TextLocator } from './locator';
import { markHighlightNodes } from '../highlightMarks';
import { applyBookFont, applyTextLayout, bookFontFamily } from '../typography';
import './text.css';
import '../highlight.css';

/** The narrow face of the `text_info` response the engine needs (the `TextInfo` ts-rs type fits). */
export interface TextOpenInfo {
  page_count: number;
  title: string | null;
  markdown: boolean;
  /** `true` if the source is DOCX (only a label; render is the Markdown path). */
  docx?: boolean;
  /** DOCX document typeface name (applied as a local system font). `null`/absent for TXT/MD. */
  font?: string | null;
  outline: readonly { level: number; title: string; page: number }[];
}

/** Page text provider (the `text_page` IPC in production; fake in tests). */
export type TextPageLoader = (page: number) => Promise<string>;

/** Text engine: has search, selection and highlight; has no direction option. */
export function textCapabilities(info: TextOpenInfo): ReaderCapabilities {
  return {
    text: true,
    outline: info.markdown,
    readingDirection: false,
    textZoom: true,
    // DOCX carries its own typeface; TXT/MD has no typeface and falls to the reading typeface.
    bookTypeface: bookFontFamily(info.font) !== null,
  };
}

const RAW_PAGE_CACHE_MAX = 8;

/** An opened text book. */
export interface OpenedText extends ReaderTextEngine<TextLocator> {
  readonly kind: 'text';
}

interface TextPageView extends ReaderTextPageView<TextLocator> {
  readonly container: HTMLDivElement;
}

function clampFontScale(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 1;
  return Math.min(4, Math.max(0.5, value));
}

/** Font-size multiplier variable: scales the body and heading tokens together. */
const FONT_SCALE_VAR = '--bs-text-font-scale';

function buildOutline(
  headings: readonly { level: number; title: string; page: number }[],
): OutlineItem[] {
  const roots: OutlineItem[] = [];
  const stack: { level: number; item: OutlineItem }[] = [];
  for (const heading of headings) {
    const item: OutlineItem = {
      title: heading.title,
      page: heading.page,
      depth: 0,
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
  const page = element?.closest('.bs-page-text');
  return page instanceof HTMLElement ? page : null;
}

/**
 * Opens a text book. `info` is the Rust `text_info` response; `loadPage` fetches the page
 * text (`text_page` in production). The engine knows nothing about IPC.
 */
export function openText(bookId: string, info: TextOpenInfo, loadPage: TextPageLoader): OpenedText {
  if (!Number.isInteger(info.page_count) || info.page_count < 1) {
    throw new ReaderEngineError('no-pages', 'The text has no pages.');
  }
  const pageCount = info.page_count;
  const startedAt = performance.now();
  const rawCache = new Map<number, string>();
  const textCache = new Map<number, string>();
  const viewsByContainer = new WeakMap<Element, TextPageView>();
  const selectionListeners = new Set<SelectionListener<TextLocator>>();
  const highlightListeners = new Set<
    (id: string, anchor: { x: number; y: number; w: number; h: number }) => void
  >();
  let activeView: TextPageView | null = null;
  let closed = false;
  let selectionBound = false;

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

  const loadRaw = async (page: number, signal?: AbortSignal): Promise<string> => {
    if (closed) throw new ReaderEngineError('closed', 'The text is closed.');
    throwIfAborted(signal);
    const cached = rawCache.get(page);
    if (cached !== undefined) return cached;
    const text = await loadPage(page);
    throwIfAborted(signal);
    if (closed) throwAborted();
    rawCache.set(page, text);
    while (rawCache.size > RAW_PAGE_CACHE_MAX) {
      const oldest = rawCache.keys().next();
      if (oldest.done === true) break;
      rawCache.delete(oldest.value);
    }
    return text;
  };

  const contentFor = (raw: string): RenderedText =>
    info.markdown ? renderMarkdown(raw) : renderPlainText(raw);

  const renderedText = async (page: number): Promise<string> => {
    const cached = textCache.get(page);
    if (cached !== undefined) return cached;
    const raw = await loadRaw(page);
    const content = contentFor(raw);
    textCache.set(page, content.text);
    return content.text;
  };

  bindSelection();

  const opened: OpenedText = {
    kind: 'text',
    bookId,
    sourceFormat: info.docx === true ? 'docx' : info.markdown ? 'markdown' : 'text',
    capabilities: textCapabilities(info),
    pageCount,
    readMetadata(): Promise<ReaderMetadata> {
      return Promise.resolve({
        title: info.title,
        author: null,
        pageCount,
      });
    },
    readOutline: () => Promise.resolve(buildOutline(info.outline)),
    pageText(pageNumber: number): Promise<string> {
      assertPageNumber(pageNumber, pageCount);
      if (closed) {
        return Promise.reject(new ReaderEngineError('closed', 'closed'));
      }
      return renderedText(pageNumber);
    },
    async renderPageView(
      host: HTMLElement,
      pageNumber: number,
      options: PageViewOptions = {},
    ): Promise<ReaderPageView> {
      assertPageNumber(pageNumber, pageCount);
      const signal = options.signal;
      throwIfAborted(signal);
      const renderStartedAt = performance.now();
      const raw = await loadRaw(pageNumber, signal);
      throwIfAborted(signal);
      const content = contentFor(raw);
      const fallbackWidth =
        host.clientWidth > 0 ? host.clientWidth : (options.fit?.width ?? (window.innerWidth || 1));
      const width = Math.max(1, Math.round(options.fit?.width ?? fallbackWidth));
      const scale = clampFontScale(options.fontScale);

      const container = document.createElement('div');
      container.className = 'bs-page bs-page-text';
      container.dataset.bsTextPage = String(pageNumber);
      container.style.width = `${width}px`;
      const article = document.createElement('article');
      article.className = 'bs-text-article';
      article.lang = document.documentElement.lang;
      article.style.setProperty(FONT_SCALE_VAR, String(scale));
      // Line spacing, measure, typeface and margin derive in CSS from `--bs-*` tokens.
      applyTextLayout(article, options.layout);
      applyBookFont(article, info.font);
      article.append(content.root);
      const highlightLayer = document.createElement('div');
      highlightLayer.className = 'bs-text-overlay';
      highlightLayer.dataset.bsTextHighlights = '';
      const searchLayer = document.createElement('div');
      searchLayer.className = 'bs-text-overlay';
      searchLayer.dataset.bsTextSearch = '';
      container.append(article, highlightLayer, searchLayer);

      throwIfAborted(signal);
      if (options.replace === true) host.replaceChildren(container);
      else host.append(container);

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

      const view: TextPageView = {
        pageNumber,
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
        selectionToLocator(selection: Selection | null): TextLocator | null {
          if (selection === null || selection.rangeCount === 0 || selection.isCollapsed)
            return null;
          const range = selection.getRangeAt(0);
          if (!container.contains(range.commonAncestorContainer)) return null;
          return textLocatorFromRange(range, pageNumber, content.spans, selection.toString());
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
          items: readonly HighlightSpec<TextLocator>[],
          onFailure?: (item: HighlightSpec<TextLocator>, error: unknown) => void,
        ): HTMLElement[] {
          highlightLayer.replaceChildren();
          const painted: HTMLElement[] = [];
          for (const item of items) {
            const locator = textLocatorFromValue(item.locator);
            if (locator === null || locator.page !== pageNumber) continue;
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
      return view;
    },
    async renderThumbnail(
      pageNumber: number,
      canvas: HTMLCanvasElement,
      options: ThumbnailRenderOptions = {},
    ): Promise<ThumbnailRenderMetrics> {
      assertPageNumber(pageNumber, pageCount);
      throwIfAborted(options.signal);
      const text = await renderedText(pageNumber);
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
    onSelection(listener: SelectionListener<TextLocator>): Unsubscribe {
      selectionListeners.add(listener);
      return () => selectionListeners.delete(listener);
    },
    onHighlightActivated(listener) {
      highlightListeners.add(listener);
      return () => highlightListeners.delete(listener);
    },
    setHighlights(
      items: readonly HighlightSpec<TextLocator>[],
      onFailure?: (item: HighlightSpec<TextLocator>, error: unknown) => void,
    ): HTMLElement[] {
      return activeView === null ? [] : activeView.setHighlights(items, onFailure);
    },
    close(): Promise<void> {
      closed = true;
      unbindSelection();
      selectionListeners.clear();
      highlightListeners.clear();
      rawCache.clear();
      textCache.clear();
      activeView = null;
      return Promise.resolve();
    },
  };
  return opened;
}
