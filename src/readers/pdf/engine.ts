/**
 * PDF engine: open, page render, **text layer**, **selection -> locator**,
 * **locator -> rectangle** and **search-hit highlighting**.
 *
 * Renderer boundary: PDF.js is called only from this directory; components use
 * the functions this module exports and never see `pdfjs-dist`. This is the slice
 * of the `ReaderEngine` surface covering `pageText()`, `onSelection`,
 * `setHighlights`, `hitRects`/`paintSearchHits`, `selectionToLocator` and
 * `locatorToRects`. The navigation/search core lives in `search.ts`.
 *
 * Rules and sources:
 * - URL: `http://bsasset.localhost/book/<book_id>`; there is no file path.
 * - Files > 16 MiB open with `PDFDataRangeTransport` + `Range` requests; the protocol
 *   returns 416 to a plain `GET` without a range (ADR-011). Files <= 16 MiB use the `url:` path, which
 *   does a full `GET`, and the protocol returns 200.
 * - `rangeChunkSize` is 4 MiB (a 1 MiB setting missed the 1-request target in measurements).
 * - `useWasm: false` (strict CSP; ADR-003 configuration).
 * - The worker and standard fonts are served **from our own origin** (`/pdfjs/...`);
 *   no CDN, `worker-src 'self'` is enough (ADR-003).
 * - `isEvalSupported` is not an option in 6.4.299 (the eval path is not in the build).
 *
 * `pdfjs-dist` is loaded dynamically so the pure helpers (`bsassetUrl`, `isRangeMode`,
 * `rangeHeader`, `clampChunk`) run in unit tests without the DOM or PDF.js
 * (see `engine.test.ts`).
 */
import type {
  PDFDataRangeTransport,
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  PDFPageProxy,
  PageViewport,
  RenderTask,
} from 'pdfjs-dist';

import {
  BOOK_ORIGIN,
  MAX_CANVAS_PIXELS,
  ReaderEngineError,
  bsassetUrl,
  canvasBackingSize,
  fitBaseMetrics,
  fitScale,
  fitWidthScale,
  bandNeedsRepaint,
  planBand,
  type FirstPageMetrics,
  type FirstPageOptions,
  type FitBox,
  type HighlightActivatedListener,
  type HighlightSpec as NeutralHighlightSpec,
  type PageBand,
  type PageViewOptions,
  type ReaderCapabilities,
  type ReaderTextEngine,
  type ReaderTextPageView,
  type Rect,
  type SearchHitHighlight,
  type SelectionListener as NeutralSelectionListener,
  type ThumbnailRenderMetrics,
  type ThumbnailRenderOptions,
  type Unsubscribe,
} from '../engine';
import {
  isPdfLocatorPositioned,
  layoutTextItems,
  locatorToRects,
  pageTextFromItems,
  type PdfLocator,
  type TextSlice,
} from './locator';
import { readPdfMetadata, type PdfMetadata } from './metadata';
import { readOutline as readPdfOutline } from './outline';
import {
  paintRects,
  charRangeToRects,
  selectionAnchor,
  selectionPageContainer,
  selectionToLocator,
  type SelectionPageContext,
} from './selection';
import { markHighlightNodes } from '../highlightMarks';
import {
  AUTO_CROP_THUMB_WIDTH,
  applyCropWindow,
  croppedSize,
  detectContentMargins,
  effectiveCrop,
} from './crop';
import './text-layer.css';
import '../highlight.css';

// Format-independent pieces live in `../engine`; the legacy names are re-exported from here too.
export {
  BOOK_ORIGIN,
  MAX_CANVAS_PIXELS,
  bsassetUrl,
  canvasBackingSize,
  fitScale,
  fitWidthScale,
  type FirstPageMetrics,
  type FirstPageOptions,
  type FitBox,
  type HighlightActivatedListener,
  type PageViewOptions,
  type SearchHitHighlight,
  type ThumbnailRenderMetrics,
  type ThumbnailRenderOptions,
  type Unsubscribe,
};
export type { CanvasBacking } from '../engine';

/** The protocol's single-response upper bound: 16 MiB (ADR-011). */
export const MAX_RANGE_BYTES = 16 * 1024 * 1024;
/** Range chunk: 4 MiB (from configuration experiments). */
export const RANGE_CHUNK_BYTES = 4 * 1024 * 1024;
/** The worker comes from our own origin (Vite `public/pdfjs/`). */
export const WORKER_SRC = '/pdfjs/pdf.worker.min.mjs';

/**
 * When the PDF.js worker is opened directly from a URL, WebView2 does not apply
 * the document's CSP to the worker (`eval` and cross-origin `fetch` were open
 * in the worker). A module that builds the worker as a **blob** inherits the
 * document's policy container (CSP): `script-src 'self'` cuts off `eval` and
 * `connect-src` cuts off the outside network. The blob only `import`s the real
 * same-origin worker; no source code comes from the renderer. The URL is
 * created once (no leak).
 */
let workerBlobUrl: string | null = null;

/** Source text of the blob worker: it only imports the real worker from the same origin. */
export function pdfWorkerSource(
  origin: string = globalThis.location?.origin ?? 'http://tauri.localhost',
): string {
  const target = new URL(WORKER_SRC, origin).href;
  return `import ${JSON.stringify(target)};`;
}

export function pdfWorkerUrl(origin?: string): string {
  if (workerBlobUrl !== null) return workerBlobUrl;
  workerBlobUrl = URL.createObjectURL(
    new Blob([pdfWorkerSource(origin)], { type: 'text/javascript' }),
  );
  return workerBlobUrl;
}
/** The standard 14 font set from our own origin (Vite `public/pdfjs/standard_fonts/`). */
export const STANDARD_FONT_DATA_URL = '/pdfjs/standard_fonts/';
/**
 * JBIG2/JPEG2000 decoders: with `useWasm: false` PDF.js `import`s its JS fallback
 * (`*_nowasm_fallback.js`) from this root. Without it a scanned page's
 * image cannot be decoded (measured: "JBig2 failed to initialize").
 */
export const WASM_URL = '/pdfjs/wasm/';
/**
 * CMap assets from our own origin. They look needed only for CJK text, but PDF.js
 * sets the `useWorkerFetch` default to `true` **when all four URLs are given**
 * (`pdf.mjs`: `cMapUrl && cMapPacked && standardFontDataUrl && wasmUrl`). Without
 * `true`, standard font data is `fetch`ed from the main thread and the production CSP
 * (no `'self'` in `connect-src`) blocks it; measured as 1 CSP violation.
 * With CMaps provided, font/wasm requests move to the worker and the strict CSP holds.
 */
export const CMAP_URL = '/pdfjs/cmaps/';
/** Upper time bound of a single range request; exceeding it counts as a failed request. */
export const RANGE_TIMEOUT_MS = 30_000;
/** Extra retries for a failed range request (total attempts = 1 + RANGE_RETRIES). */
export const RANGE_RETRIES = 1;

const MARK_OPEN_START = 'bs:pdf:open:start';
const MARK_FIRST_PAGE_START = 'bs:pdf:first-page:start';
const MARK_FIRST_PAGE_END = 'bs:pdf:first-page:end';
const MEASURE_FIRST_PAGE = 'bs:pdf:first-page';
const MEASURE_FIRST_PAGE_TOTAL = 'bs:pdf:first-page-total';

/**
 * Range mode decision: a file **over 16 MiB** opens with Range. Exactly 16 MiB
 * takes the `url:` path; the protocol returns 200 for exactly 16 MiB (`size > MAX` rule).
 */
export function isRangeMode(sizeBytes: number): boolean {
  return sizeBytes > MAX_RANGE_BYTES;
}

/** Clamps the requested chunk size to [1, 16 MiB]; 4 MiB for an invalid value. */
export function clampChunk(requestedBytes: number): number {
  if (!Number.isFinite(requestedBytes)) return RANGE_CHUNK_BYTES;
  return Math.min(Math.max(Math.floor(requestedBytes), 1), MAX_RANGE_BYTES);
}

/**
 * RFC 9110 single-range header; `end` is **inclusive**. An invalid range throws `RangeError`
 * (negative, reversed, non-integer): no nonsensical request is sent to the server.
 */
export function rangeHeader(begin: number, endInclusive: number): string {
  if (!Number.isInteger(begin) || !Number.isInteger(endInclusive)) {
    throw new RangeError('Range bounds must be integers.');
  }
  if (begin < 0 || endInclusive < begin) {
    throw new RangeError('Range bounds must satisfy 0 <= begin <= end.');
  }
  return `bytes=${begin}-${endInclusive}`;
}

/** Engine error: `code` is written to the App's `data-bs-error` attribute. */
export class PdfEngineError extends ReaderEngineError {
  constructor(code: string, message: string) {
    super(code, message);
    this.name = 'PdfEngineError';
  }
}

export type PdfMode = 'url' | 'range';

export interface OpenPdfOptions {
  /** Mode override for tests/measurement; default `auto` (by size). */
  mode?: 'auto' | PdfMode;
  /** Chunk size for tests/measurement; `clampChunk` is applied. */
  rangeChunkSize?: number;
}

/**
 * Declarative highlight (`setHighlights`): the engine only draws.
 * `id` is the persistent note id; `locator` is the locator envelope; `color` is a semantic
 * token name (a single `yellow` at first, a palette later).
 */
export type HighlightSpec = NeutralHighlightSpec<PdfLocator>;

/** A rendered single page: canvas + text layer + highlight layer and selection functions. */
export interface PdfPageView extends ReaderTextPageView<PdfLocator> {
  readonly viewport: PageViewport;
  /** Text layer; null if rendered with `text: false`. */
  readonly textLayer: HTMLDivElement | null;
  /** Highlight layer (the drawing surface for persisted highlights). */
  readonly highlightLayer: HTMLDivElement;
  /** Search-hit layer (`pointer-events: none`). */
  readonly searchLayer: HTMLDivElement;
  /** Normalized locator -> CSS px rectangles (default scale: displayed). */
  locatorToRects(locator: PdfLocator, scale?: number): Rect[];
  /**
   * Normalized 0..1 rectangles for the `[startChar, endChar)` range in the page text
   * (search hits). Empty array if there is no text layer, if the range falls on
   * no item, or if the page is rotated (no made-up boxes).
   */
  hitRects(startChar: number, endChar: number): Rect[];
  /** Draws rectangles into the highlight layer (clearing first); low level. */
  paintHighlights(rects: readonly Rect[]): HTMLElement[];
}

/** Selection event: locator (null if invalid), selected text, view-coordinate anchor. */
export type SelectionListener = NeutralSelectionListener<PdfLocator>;

/** An opened PDF: open + render page + text/selection + close (implements `ReaderTextEngine`). */
export interface OpenedPdf extends ReaderTextEngine<PdfLocator> {
  readonly kind: 'pdf';
  readonly sizeBytes: number;
  readonly mode: PdfMode;
  /** `openPdf` duration: HEAD + first range + document load (ms). */
  readonly openMs: number;
  /** PDF title/author/page-count metadata; best effort (never throws). */
  readMetadata(): Promise<PdfMetadata>;
  renderFirstPage(canvas: HTMLCanvasElement, options?: FirstPageOptions): Promise<FirstPageMetrics>;
  /** Renders the page into the host (canvas + text layer); `pageNumber` is 1-based. */
  renderPageView(
    host: HTMLElement,
    pageNumber: number,
    options?: PageViewOptions,
  ): Promise<PdfPageView>;
}

/** PDF: has text and a table of contents; no reading-direction option. */
const PDF_CAPABILITIES: ReaderCapabilities = {
  text: true,
  outline: true,
  readingDirection: false,
  pageCrop: true,
};

type PdfJsModule = typeof import('pdfjs-dist');
type DocumentInitParameters = NonNullable<Parameters<PdfJsModule['getDocument']>[0]> & object;

interface FetchStats {
  rangeRequests: number;
  bytesFetched: number;
  maxRangeBytes: number;
  retries: number;
}

function pdfHttpError(message: string): PdfEngineError {
  return new PdfEngineError('pdf-http', message);
}

/** Maps a PDF.js error name to a stable code; `data-bs-error` carries this code. */
function pdfErrorCode(error: unknown): string {
  if (error instanceof PdfEngineError) return error.code;
  if (!(error instanceof Error)) return 'pdf-open';
  switch (error.name) {
    case 'PasswordException':
      return 'password';
    case 'InvalidPDFException':
      return 'invalid-pdf';
    case 'MissingPDFException':
      return 'missing-pdf';
    case 'ResponseException':
      return 'http-error';
    case 'AbortException':
      return 'aborted';
    default:
      return 'pdf-open';
  }
}

/** File size from the protocol: `HEAD` returns a bodiless 200, `Content-Length` is the full size. */
async function fetchSizeBytes(url: string): Promise<number> {
  const response = await fetch(url, {
    method: 'HEAD',
    signal: AbortSignal.timeout(RANGE_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw pdfHttpError(`Size request failed with HTTP ${response.status}.`);
  }
  const length = Number(response.headers.get('content-length'));
  if (!Number.isFinite(length) || length <= 0) {
    throw pdfHttpError('Size request returned no usable Content-Length.');
  }
  return length;
}

async function fetchRange(
  url: string,
  begin: number,
  endInclusive: number,
  stats: FetchStats,
): Promise<Uint8Array> {
  const end = Math.min(endInclusive, begin + MAX_RANGE_BYTES - 1);
  const response = await fetch(url, {
    headers: { Range: rangeHeader(begin, end) },
    signal: AbortSignal.timeout(RANGE_TIMEOUT_MS),
  });
  if (response.status !== 206) {
    throw pdfHttpError(`Range request failed with HTTP ${response.status}.`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  stats.rangeRequests += 1;
  stats.bytesFetched += bytes.byteLength;
  stats.maxRangeBytes = Math.max(stats.maxRangeBytes, bytes.byteLength);
  return bytes;
}

/** Retries once on a timeout/transient error. */
async function fetchRangeRetry(
  url: string,
  begin: number,
  endInclusive: number,
  stats: FetchStats,
): Promise<Uint8Array> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await fetchRange(url, begin, endInclusive, stats);
    } catch (error) {
      if (attempt >= RANGE_RETRIES) throw error;
      stats.retries += 1;
    }
  }
}

/**
 * `PDFDataRangeTransport` bridge: PDF.js calls `requestDataRange(begin, end)`
 * (`end` exclusive); we issue an RFC 9110 range request and hand the result back
 * through `onDataRange`. If a request fails, since PDF.js has no error channel, a
 * permanent error is passed to `openPdf` via a callback, which fails the task.
 */
function createRangeTransport(
  pdfjs: PdfJsModule,
  url: string,
  sizeBytes: number,
  initialData: Uint8Array,
  stats: FetchStats,
  onFatal: (error: Error) => void,
): PDFDataRangeTransport {
  class BsRangeTransport extends pdfjs.PDFDataRangeTransport {
    constructor() {
      super(sizeBytes, initialData);
    }

    override requestDataRange(begin: number, end: number): void {
      void this.#load(begin, end);
    }

    async #load(begin: number, endExclusive: number): Promise<void> {
      try {
        const bytes = await fetchRangeRetry(url, begin, endExclusive - 1, stats);
        this.onDataRange(begin, bytes);
      } catch (error) {
        const fatal = error instanceof Error ? error : new Error(String(error));
        onFatal(fatal);
      }
    }
  }
  return new BsRangeTransport();
}

/** Waits two frames: guarantees painting has happened after `page.render`. */
function afterPaint(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => resolve());
    });
  });
}

/**
 * Renders the page to a canvas. Canvas pixels = CSS px x dpr (clamped by a
 * 16 MP ceiling); the CSS size equals the viewport (the text layer assumes this size).
 */
async function paintPageCanvas(
  page: PDFPageProxy,
  canvas: HTMLCanvasElement,
  viewport: PageViewport,
  dpr: number,
  signal?: AbortSignal,
  band: PageBand | null = null,
): Promise<void> {
  // Sliced render: the canvas is only `band` tall and sits at `band.top` inside the
  // page box; PDF.js draws the page shifted up by that amount.
  const cssHeight = band === null ? viewport.height : band.height;
  const backing = canvasBackingSize(viewport.width, cssHeight, dpr);
  canvas.width = backing.width;
  canvas.height = backing.height;
  canvas.style.width = `${viewport.width}px`;
  canvas.style.height = `${cssHeight}px`;
  if (band === null) {
    canvas.style.removeProperty('position');
    canvas.style.removeProperty('top');
    canvas.style.removeProperty('left');
  } else {
    canvas.style.position = 'absolute';
    canvas.style.left = '0';
    canvas.style.top = `${band.top}px`;
  }
  const offsetY = band === null ? 0 : -band.top * backing.scaleY;
  const renderTask: RenderTask = page.render({
    canvas,
    viewport,
    transform:
      backing.scaleX === 1 && backing.scaleY === 1 && offsetY === 0
        ? undefined
        : [backing.scaleX, 0, 0, backing.scaleY, 0, offsetY],
  });
  const cancel = (): void => renderTask.cancel();
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    await renderTask.promise;
  } catch (error) {
    // PDF.js rejects on cancel with `RenderingCancelledException`.
    if (signal?.aborted) throwAborted();
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}

function throwAborted(): never {
  throw new PdfEngineError('aborted', 'The page render was aborted.');
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throwAborted();
}

/**
 * Paints each highlight inside its own `try`: a single bad locator or a
 * `locatorToRects` error does not block the page render or other highlights.
 * Failures are counted; `onFailure` is called for each.
 */
export function paintHighlightsSafely<Item, Painted>(
  items: readonly Item[],
  paintOne: (item: Item) => readonly Painted[],
  onFailure?: (item: Item, error: unknown) => void,
): { painted: Painted[]; failed: number } {
  const painted: Painted[] = [];
  let failed = 0;
  for (const item of items) {
    try {
      painted.push(...paintOne(item));
    } catch (error: unknown) {
      failed += 1;
      onFailure?.(item, error);
    }
  }
  return { painted, failed };
}

/**
 * Clears the highlight layer and draws the specs belonging to page `pageNumber`.
 * `displayRotation` is the rotation of the displayed page (the locator's own
 * `rotation` if not given). Each spec is tried separately: a `locatorToRects` error
 * (e.g. a corrupt rotation that is not a multiple of 90) drops only that highlight and is reported
 * through `onFailure`; the other highlights on the page are painted. Because rects are computed
 * before painting, no node is added to the layer when `locatorToRects` fails.
 */
export function paintHighlightSpecs(
  layer: HTMLElement,
  items: readonly HighlightSpec[],
  pageNumber: number,
  scale: number,
  onFailure?: (item: HighlightSpec, error: unknown) => void,
  displayRotation?: number,
): HTMLElement[] {
  layer.replaceChildren();
  const onPage = items.filter((item) => item.locator.page === pageNumber);
  return paintHighlightsSafely(
    onPage,
    (item) => {
      // If fields Rust treats as optional are missing, or the rotation is
      // unsupported, there is no box; the highlight is reported "orphaned/positionless"
      // and the other highlights on the page keep painting.
      if (!isPdfLocatorPositioned(item.locator)) {
        onFailure?.(item, new RangeError('pdf locator: highlight has no positionable rect.'));
        return [];
      }
      const rects = locatorToRects(item.locator, scale, displayRotation);
      if (rects.length === 0) {
        onFailure?.(item, new RangeError('pdf locator: highlight has no drawable rect.'));
        return [];
      }
      const nodes = paintRects(layer, rects);
      markHighlightNodes(nodes, item, displayRotation ?? item.locator.rotation);
      return nodes;
    },
    onFailure,
  ).painted;
}

/**
 * Locator `page_size`: the page size without its `/Rotate` applied.
 * `getViewport` applies the page's own `/Rotate` by default; `rotation: 0`
 * cancels that. On 90/270 pages it differs from the display size (width/height swap).
 */
export function unrotatedPageSize(page: {
  getViewport(params: { scale: number; rotation?: number }): { width: number; height: number };
}): { w: number; h: number } {
  const viewport = page.getViewport({ scale: 1, rotation: 0 });
  return { w: viewport.width, h: viewport.height };
}

/**
 * PDF.js text-layer CSS variables (the `pdf_viewer.css` contract).
 * `--user-unit` is **not a constant 1** but `PDFPageProxy.userUnit`: if the canvas
 * scales by `/UserUnit` in some PDFs while the text layer stays at 1,
 * selection/highlight would not line up with the cursor. An invalid/missing value falls back to 1.
 */
export function textLayerCssVariables(
  page: { userUnit?: number },
  scale: number,
): Record<string, string> {
  const userUnit =
    typeof page.userUnit === 'number' && Number.isFinite(page.userUnit) && page.userUnit > 0
      ? page.userUnit
      : 1;
  return {
    '--scale-factor': String(scale),
    '--user-unit': String(userUnit),
    '--total-scale-factor': 'calc(var(--scale-factor) * var(--user-unit))',
    '--scale-round-x': '1px',
    '--scale-round-y': '1px',
  };
}

/** Validates the 1-based page number; a permanent engine error if invalid. */
function assertPageNumber(pageNumber: number, pageCount: number): void {
  if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > pageCount) {
    throw new PdfEngineError('page-out-of-range', `Page ${pageNumber} is outside 1..${pageCount}.`);
  }
}

/**
 * Opens the PDF over `bsasset`. Files > 16 MiB load with `PDFDataRangeTransport`
 * (HEAD + first range + `Range` requests), otherwise with `url:`.
 */
export async function openPdf(bookId: string, options: OpenPdfOptions = {}): Promise<OpenedPdf> {
  const url = bsassetUrl(bookId);
  const startedAt = performance.now();
  performance.mark(MARK_OPEN_START);

  // Dynamic loading: so the pure helpers can be tested without PDF.js/DOM.
  const pdfjs = await import('pdfjs-dist');
  // Open the worker from a blob module that inherits the document's CSP.
  pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl();

  const sizeBytes = await fetchSizeBytes(url);
  const mode: PdfMode =
    options.mode === 'range' || options.mode === 'url'
      ? options.mode
      : isRangeMode(sizeBytes)
        ? 'range'
        : 'url';
  const chunk = clampChunk(options.rangeChunkSize ?? RANGE_CHUNK_BYTES);
  const stats: FetchStats = { rangeRequests: 0, bytesFetched: 0, maxRangeBytes: 0, retries: 0 };

  const base: DocumentInitParameters = {
    cMapUrl: CMAP_URL,
    cMapPacked: true,
    standardFontDataUrl: STANDARD_FONT_DATA_URL,
    wasmUrl: WASM_URL,
    useWasm: false,
    // Non-embedded standard 14 fonts come from our own origin rather than the
    // OS: rendering is identical on every machine (position/highlight
    // consistency) and the OS font list is not read. Otherwise PDF.js would
    // fall back to a system font and `standardFontDataUrl` would never be used (measured).
    useSystemFonts: false,
    rangeChunkSize: chunk,
    disableAutoFetch: true,
    disableStream: true,
  };

  let task: PDFDocumentLoadingTask | null = null;
  let fatal: Error | null = null;
  let rejectFatal: (error: Error) => void = () => undefined;
  const fatalPromise = new Promise<never>((_, reject) => {
    rejectFatal = reject;
  });
  // Avoid an "unhandled rejection" when there is no listener; the error is still read via `fatal`.
  fatalPromise.catch(() => undefined);

  const onFatal = (error: Error): void => {
    if (fatal) return;
    fatal = error;
    void task?.destroy().catch(() => undefined);
    rejectFatal(error);
  };

  const parameters: DocumentInitParameters =
    mode === 'range'
      ? {
          ...base,
          range: createRangeTransport(
            pdfjs,
            url,
            sizeBytes,
            await fetchRangeRetry(url, 0, Math.min(chunk, sizeBytes) - 1, stats),
            stats,
            onFatal,
          ),
        }
      : { ...base, url };

  const loadingTask = pdfjs.getDocument(parameters);
  task = loadingTask;

  let proxy: PDFDocumentProxy;
  try {
    proxy = await Promise.race([loadingTask.promise, fatalPromise]);
  } catch (error) {
    await loadingTask.destroy().catch(() => undefined);
    throw new PdfEngineError(
      pdfErrorCode(error),
      error instanceof Error ? error.message : String(error),
    );
  }

  const openMs = performance.now() - startedAt;

  // Selection events find which page they belong to from the view's `.bs-page` container
  // (in continuous mode several pages are rendered at once).
  // The WeakMap key is the DOM node: a page dropped from the pool goes away with the garbage collector.
  let activeView: PdfPageView | null = null;
  const viewsByContainer = new WeakMap<Element, PdfPageView>();
  const selectionListeners = new Set<SelectionListener>();
  let selectionBound = false;
  const highlightActivatedListeners = new Set<HighlightActivatedListener>();
  let highlightClicksBound = false;

  const onSelectionChange = (): void => {
    const selection = document.getSelection();
    const text = selection?.toString() ?? '';
    // The page is found from the `.bs-page` container where the selection started. If the container
    // is unknown (test/old single view) the active-view fallback is kept.
    const container = selectionPageContainer(selection);
    const view = (container === null ? undefined : viewsByContainer.get(container)) ?? activeView;
    const locator = view !== null && text.length > 0 ? view.selectionToLocator(selection) : null;
    const anchor = text.length > 0 ? selectionAnchor(selection) : null;
    for (const listener of selectionListeners) listener(locator, text, anchor);
  };

  // Skeleton: the click is delegated; `.bs-highlight` nodes are currently
  // `pointer-events: none` (so text selection is not broken). A later change adds the
  // interaction that routes clicks to this listener; the API is fixed already.
  const onHighlightClick = (event: MouseEvent): void => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const node = target.closest('.bs-highlight');
    if (!(node instanceof HTMLElement)) return;
    const id = node.dataset.bsHighlightId;
    if (id === undefined) return;
    const rect = node.getBoundingClientRect();
    const anchor: Rect = { x: rect.left, y: rect.top, w: rect.width, h: rect.height };
    for (const listener of highlightActivatedListeners) listener(id, anchor);
  };

  // Page labels are document-level and loaded once (`page_label`).
  let labelsPromise: Promise<string[] | null> | null = null;
  const pageLabel = async (pageNumber: number): Promise<string | null> => {
    labelsPromise ??= proxy.getPageLabels().catch(() => null);
    const labels = await labelsPromise;
    const label = labels?.[pageNumber - 1];
    return typeof label === 'string' && label.length > 0 ? label : null;
  };

  // Page text does not change across the document; it is read once so search does
  // not re-extract all pages on every keystroke. Text per page is small.
  const textCache = new Map<number, string>();

  const opened: OpenedPdf = {
    kind: 'pdf',
    capabilities: PDF_CAPABILITIES,
    bookId,
    sizeBytes,
    mode,
    pageCount: proxy.numPages,
    openMs,
    async renderFirstPage(canvas, pageOptions = {}) {
      performance.mark(MARK_FIRST_PAGE_START);
      const page: PDFPageProxy = await proxy.getPage(1);
      const baseViewport = page.getViewport({ scale: 1 });
      const scale = pageOptions.fit
        ? fitScale(baseViewport, pageOptions.fit)
        : (pageOptions.scale ?? 1);
      const fitMetrics = fitBaseMetrics(baseViewport, pageOptions.fit, scale);
      const viewport = page.getViewport({ scale });
      const dpr = window.devicePixelRatio || 1;

      const renderStartedAt = performance.now();
      await paintPageCanvas(page, canvas, viewport, dpr);
      const renderMs = performance.now() - renderStartedAt;

      await afterPaint();
      performance.mark(MARK_FIRST_PAGE_END);
      const totalMs = performance.measure(
        MEASURE_FIRST_PAGE_TOTAL,
        MARK_OPEN_START,
        MARK_FIRST_PAGE_END,
      ).duration;
      performance.measure(MEASURE_FIRST_PAGE, MARK_FIRST_PAGE_START, MARK_FIRST_PAGE_END);
      page.cleanup();

      return {
        width: viewport.width,
        height: viewport.height,
        dpr,
        scale,
        ...fitMetrics,
        renderMs,
        textLayerMs: 0,
        totalMs,
      };
    },
    async renderPageView(host, pageNumber, pageOptions = {}) {
      assertPageNumber(pageNumber, proxy.numPages);
      const signal = pageOptions.signal;
      throwIfAborted(signal);
      const page: PDFPageProxy = await proxy.getPage(pageNumber);
      throwIfAborted(signal);
      const baseViewport = page.getViewport({ scale: 1 });
      // Edge cropping is display-only; fitting is computed against the cropped box and the page is drawn in full.
      const crop = effectiveCrop(pageOptions.crop);
      const fitBase = croppedSize(baseViewport, crop);
      const scale = pageOptions.fit ? fitScale(fitBase, pageOptions.fit) : (pageOptions.scale ?? 1);
      const fitMetrics = fitBaseMetrics(fitBase, pageOptions.fit, scale);
      const viewport = page.getViewport({ scale });
      const shown = croppedSize(viewport, crop);
      const unrotatedSize = unrotatedPageSize(page);
      const dpr = window.devicePixelRatio || 1;

      // PDF.js text-layer scale variables are inherited from the container (the pdf_viewer.css rule).
      const container = document.createElement('div');
      container.className = 'bs-page';
      container.style.width = `${viewport.width}px`;
      container.style.height = `${viewport.height}px`;
      for (const [name, value] of Object.entries(textLayerCssVariables(page, scale))) {
        container.style.setProperty(name, value);
      }

      let canvas = document.createElement('canvas');
      canvas.className = 'bs-page-canvas';
      container.append(canvas);

      // A page over the canvas ceiling renders only the visible slice.
      // The visible slice comes relative to the cropped box; the slice plan is in full-page coordinates.
      const cropTop = crop === null ? 0 : crop.t * viewport.height;
      const inFullPage = (visible: PageBand | null | undefined): PageBand | null | undefined =>
        visible === null || visible === undefined || cropTop === 0
          ? visible
          : { top: visible.top + cropTop, height: visible.height };
      let band = planBand(viewport.width, viewport.height, dpr, inFullPage(pageOptions.visible));
      const renderStartedAt = performance.now();
      await paintPageCanvas(page, canvas, viewport, dpr, signal, band);
      const renderMs = performance.now() - renderStartedAt;
      // Same meaning as the page-render metric: start of openPdf -> canvas painted in two frames.
      await afterPaint();
      const totalMs = performance.now() - startedAt;

      let textLayerElement: HTMLDivElement | null = null;
      let text = '';
      let slices: TextSlice[] = [];
      let textLayerMs = 0;
      const spanIndex = new Map<Element, number>();
      if (pageOptions.text !== false) {
        const textStartedAt = performance.now();
        const layer = document.createElement('div');
        layer.className = 'bs-text-layer';
        container.append(layer);
        const textLayer = new pdfjs.TextLayer({
          textContentSource: page.streamTextContent(),
          container: layer,
          viewport,
        });
        await textLayer.render();
        // Same item order: TextLayer opens a div for each `str` item (empty items enter the
        // array but are not added to the DOM), and `layoutTextItems` makes a slice for each `str`.
        const content = await page.getTextContent();
        const layout = layoutTextItems(content.items);
        text = layout.text;
        slices = layout.slices;
        textLayer.textDivs.forEach((div, index) => spanIndex.set(div, index));
        textLayerElement = layer;
        textLayerMs = performance.now() - textStartedAt;
      }

      const highlightLayer = document.createElement('div');
      highlightLayer.className = 'bs-highlight-layer';
      container.append(highlightLayer);

      const searchLayer = document.createElement('div');
      searchLayer.className = 'bs-search-layer';
      container.append(searchLayer);

      const context: SelectionPageContext = {
        page: pageNumber,
        pageLabel: await pageLabel(pageNumber),
        pageSize: unrotatedSize,
        rotation: viewport.rotation,
        scale,
        pageText: text,
        container,
        root: textLayerElement ?? container,
        spanIndex,
        slices,
      };

      let bandRepaint: AbortController | null = null;
      const view: PdfPageView = {
        pageNumber,
        scale,
        dpr,
        width: shown.width,
        height: shown.height,
        viewport,
        container,
        get canvas() {
          return canvas;
        },
        get band() {
          return band;
        },
        async repaintVisible(shownVisible) {
          const visible = inFullPage(shownVisible) ?? shownVisible;
          if (band === null || !bandNeedsRepaint(band, visible, viewport.height)) return false;
          const next = planBand(viewport.width, viewport.height, dpr, visible);
          if (next === null || next.top === band.top) return false;
          bandRepaint?.abort();
          const controller = new AbortController();
          bandRepaint = controller;
          const fresh = document.createElement('canvas');
          fresh.className = 'bs-page-canvas';
          try {
            await paintPageCanvas(page, fresh, viewport, dpr, controller.signal, next);
          } catch (error) {
            if (controller.signal.aborted) return false;
            throw error;
          } finally {
            if (bandRepaint === controller) bandRepaint = null;
          }
          // The new canvas is ready: put in place of the old one in a single step, and the old one releases its memory.
          const old = canvas;
          old.replaceWith(fresh);
          old.width = 0;
          old.height = 0;
          canvas = fresh;
          band = next;
          return true;
        },
        textLayer: textLayerElement,
        highlightLayer,
        searchLayer,
        text,
        metrics: {
          width: shown.width,
          height: shown.height,
          dpr,
          scale,
          ...fitMetrics,
          renderMs,
          textLayerMs,
          totalMs,
        },
        selectionToLocator(selection) {
          return selectionToLocator(selection, context);
        },
        locatorToRects(locator, rectScale = scale) {
          return locatorToRects(locator, rectScale, viewport.rotation);
        },
        hitRects(startChar, endChar) {
          return charRangeToRects(context, startChar, endChar);
        },
        paintHighlights(rects) {
          highlightLayer.replaceChildren();
          return paintRects(highlightLayer, rects);
        },
        paintSearchHits(items) {
          searchLayer.replaceChildren();
          const painted: HTMLElement[] = [];
          for (const item of items) {
            // Normalized (0..1) -> displayed page CSS px (search-hit boxes are in display space).
            const rects: Rect[] = item.rects.map((rect) => ({
              x: rect.x * viewport.width,
              y: rect.y * viewport.height,
              w: rect.w * viewport.width,
              h: rect.h * viewport.height,
            }));
            for (const node of paintRects(searchLayer, rects)) {
              node.className = 'bs-search-hit';
              node.dataset.bsSearchHit = '1';
              node.dataset.bsSearchActive = item.active ? 'true' : 'false';
              painted.push(node);
            }
          }
          return painted;
        },
        clearSearchHits() {
          searchLayer.replaceChildren();
        },
        setHighlights(items, onFailure) {
          return paintHighlightSpecs(
            highlightLayer,
            items,
            pageNumber,
            scale,
            onFailure,
            viewport.rotation,
          );
        },
        clearHighlights() {
          highlightLayer.replaceChildren();
        },
      };
      // The new page is fully ready: last cancel check, then placement in a single step.
      throwIfAborted(signal);
      // When cropping, a crop window enters the host; `container` (the full page) slides inside the window.
      const placed =
        crop === null
          ? container
          : applyCropWindow(container, viewport.width, viewport.height, crop);
      if (pageOptions.replace === true) host.replaceChildren(placed);
      else host.append(placed);
      activeView = view;
      viewsByContainer.set(container, view);
      return view;
    },
    async pageText(pageNumber) {
      assertPageNumber(pageNumber, proxy.numPages);
      const cached = textCache.get(pageNumber);
      if (cached !== undefined) return cached;
      const page: PDFPageProxy = await proxy.getPage(pageNumber);
      const content = await page.getTextContent();
      const text = pageTextFromItems(content.items);
      textCache.set(pageNumber, text);
      return text;
    },
    async renderThumbnail(pageNumber, canvas, thumbnailOptions = {}) {
      assertPageNumber(pageNumber, proxy.numPages);
      const signal = thumbnailOptions.signal;
      throwIfAborted(signal);
      const page: PDFPageProxy = await proxy.getPage(pageNumber);
      throwIfAborted(signal);
      const baseViewport = page.getViewport({ scale: 1 });
      const requestedWidth = thumbnailOptions.width ?? 96;
      const cssWidth = Number.isFinite(requestedWidth) && requestedWidth > 0 ? requestedWidth : 96;
      const scale = cssWidth / Math.max(1, baseViewport.width);
      const viewport = page.getViewport({ scale });
      // The thumbnail is low scale: dpr 1, no text/layers.
      await paintPageCanvas(page, canvas, viewport, 1, signal);
      return { width: viewport.width, height: viewport.height, scale };
    },
    async measurePageMargins(pageNumber, signal) {
      assertPageNumber(pageNumber, proxy.numPages);
      throwIfAborted(signal);
      // Low-scale, off-screen thumbnail: only the content bound is read, nothing is appended/written anywhere.
      const canvas = document.createElement('canvas');
      try {
        await opened.renderThumbnail(pageNumber, canvas, { width: AUTO_CROP_THUMB_WIDTH, signal });
        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (context === null || canvas.width < 2 || canvas.height < 2) return null;
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
        return detectContentMargins(pixels.data, pixels.width, pixels.height);
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }
    },
    readMetadata() {
      return readPdfMetadata(proxy);
    },
    readOutline() {
      return readPdfOutline({
        numPages: proxy.numPages,
        getOutline: () => proxy.getOutline(),
        getDestination: (name) => proxy.getDestination(name),
        getPageIndex: (ref) =>
          proxy.getPageIndex(ref as Parameters<PDFDocumentProxy['getPageIndex']>[0]),
      });
    },
    onSelection(listener) {
      selectionListeners.add(listener);
      if (!selectionBound) {
        document.addEventListener('selectionchange', onSelectionChange);
        selectionBound = true;
      }
      return () => {
        selectionListeners.delete(listener);
        if (selectionListeners.size === 0 && selectionBound) {
          document.removeEventListener('selectionchange', onSelectionChange);
          selectionBound = false;
        }
      };
    },
    setHighlights(items, onFailure) {
      return activeView === null ? [] : activeView.setHighlights(items, onFailure);
    },
    onHighlightActivated(listener) {
      highlightActivatedListeners.add(listener);
      if (!highlightClicksBound) {
        document.addEventListener('click', onHighlightClick);
        highlightClicksBound = true;
      }
      return () => {
        highlightActivatedListeners.delete(listener);
        if (highlightActivatedListeners.size === 0 && highlightClicksBound) {
          document.removeEventListener('click', onHighlightClick);
          highlightClicksBound = false;
        }
      };
    },
    async close() {
      activeView = null;
      textCache.clear();
      if (selectionBound) {
        document.removeEventListener('selectionchange', onSelectionChange);
        selectionBound = false;
      }
      if (highlightClicksBound) {
        document.removeEventListener('click', onHighlightClick);
        highlightClicksBound = false;
      }
      selectionListeners.clear();
      highlightActivatedListeners.clear();
      await loadingTask.destroy();
    },
  };

  return opened;
}
