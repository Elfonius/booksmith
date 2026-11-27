/**
 * Format-independent reader engine contract (`ReaderEngine`).
 *
 * The TS half of a two-sided contract: Rust `BookSource` recognizes the file and serves
 * bytes/pages, the engine **renders and produces positions**. `Reader`, `ContinuousView`,
 * `SinglePageView` and the panel know only this interface; none of them knows PDF.js or
 * any format detail (renderer boundary).
 *
 * Fixed-page engines (PDF, CBZ) implement the interface in this file. The mandatory core
 * is small: page count, rendering a page into a container, thumbnail, metadata, close.
 * **Text-dependent features** (search, highlight, text selection) and the **table of
 * contents** are declared via `capabilities`; if the engine does not support them the UI
 * hides the feature (no half-features). An engine with text support is a
 * `ReaderTextEngine`, distinguished by the `isTextEngine` type guard.
 *
 * Steps for adding a format: `docs/architecture.md` "Adding a format".
 */

import type { TextLayout } from './typography';

/** Engine family; also the `locator.type` value. */
export type ReaderKind = 'pdf' | 'comic' | 'text' | 'epub';

/**
 * Display-time margin crop: the ratio cropped from each of the four edges (0..1 of the fully displayed page). Does not touch the file or
 * locations; it only narrows the rectangle that fits on screen.
 */
export interface PageCrop {
  readonly l: number;
  readonly t: number;
  readonly r: number;
  readonly b: number;
}

/** Normalized or CSS-pixel rectangle (depending on usage context). */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** What the engine supports; the UI shows only supported features. */
export interface ReaderCapabilities {
  /** Text layer: selection, highlights and in-book search. */
  readonly text: boolean;
  /** Table of contents (outline). If absent the panel draws a guiding empty state. */
  readonly outline: boolean;
  /** Reading direction option (right-to-left). Visible in the View popover only for this engine. */
  readonly readingDirection: boolean;
  /**
   * In text formats zoom scales the **font size** (not the page scale). If true the
   * fit buttons in the View popover are hidden and font size (smaller/larger/percentage)
   * is shown instead (`Reader`).
   */
  readonly textZoom?: boolean;
  /**
   * This open book carries its own font (EPUB font/CSS, DOCX document font). The "Book's own"
   * option in the text layout section; if absent it falls back to the app reading font.
   */
  readonly bookTypeface?: boolean;
  /**
   * Page margins can be cropped at display time (PDF). If true the "Crop margins"
   * section is drawn in the View popover and the engine provides `PageViewOptions.crop` and `measurePageMargins`.
   */
  readonly pageCrop?: boolean;
}

/** Reading direction: left-to-right (default) or right-to-left (manga). */
export type ReadingDirection = 'ltr' | 'rtl';

/** Book metadata (written to the library card; best effort). */
export interface ReaderMetadata {
  title: string | null;
  author: string | null;
  pageCount: number | null;
  /** Reading direction suggested by the file (e.g. `ComicInfo.xml` Manga); `null` if none. */
  direction?: ReadingDirection | null;
}

/** Flat table-of-contents node drawn by the panel. */
export interface OutlineItem {
  title: string;
  /** 1-based physical page (spine order in EPUB). */
  page: number;
  /** 0 = root; increases by one for child nodes. */
  depth: number;
  /** EPUB: anchor id in the target section (rewritten to a safe name). */
  fragment?: string | null;
  children: OutlineItem[];
}

/**
 * Common narrow view of selection/highlight locators: page and quote. The PDF locator
 * (segments, page_size) and text locator (start/end) carry these two fields; the UI
 * looks at detail only inside the format's engine.
 */
export interface ReaderSelectionLocator {
  page: number;
  quote: string;
}

export interface FitBox {
  width: number;
  height: number;
  /** Upper limit to which a page may be enlarged; default 1. */
  maxScale?: number;
  /**
   * Multiplier relative to the "fit page" scale. Default 1.
   * `maxScale` only clamps the fit **base**; the multiplier stacks on top, so
   * 1.00 = fit page.
   */
  zoom?: number;
}

export interface FirstPageOptions {
  /** Fixed scale; ignored if `fit` is given. Default 1. */
  scale?: number;
  /** Fit the page inside the box (CSS pixels). */
  fit?: FitBox;
  /**
   * Text engine font-size multiplier (`1` = 100%). It scales only the reading text's
   * point size, not the page scale; PDF/CBZ ignore it.
   */
  fontScale?: number;
  /**
   * Text engine layout (line spacing, measure, font, margin). Defaults to
   * Balanced if not given. PDF/CBZ ignore it: these settings are disabled in a fixed-page layout.
   */
  layout?: TextLayout;
}

/** Measurements and timings of a page render (feeds the measurement attributes). */
export interface FirstPageMetrics {
  /** Page size in CSS pixels. */
  width: number;
  height: number;
  dpr: number;
  scale: number;
  /**
   * "Fit page" base scale (excluding the zoom multiplier). Reader computes the percentage
   * label and the "fit width" ratio from this.
   */
  fitScale: number;
  /** Fit-width base scale (excluding the zoom multiplier). */
  fitWidthScale: number;
  /** Page render time (ms). */
  renderMs: number;
  /** Text layer time (ms); 0 for engines that draw no text layer. */
  textLayerMs: number;
  /** From the start of engine open until the page is painted (ms). */
  totalMs: number;
}

/** Page view options. */
export interface PageViewOptions extends FirstPageOptions {
  /** Whether to draw the text layer (selection); default true (engines without text support ignore it). */
  text?: boolean;
  /**
   * When the new page is ready it is placed **in place of** the host's previous children
   * in one step: the old page stays on screen while rendering, with no blank-surface
   * flicker. Default false: the page is appended to the end of the host.
   */
  replace?: boolean;
  /**
   * Estimated page slice of the visible area: on a page that exceeds the canvas ceiling the slice
   * to render is centered on this; otherwise the top of the page is drawn and after scrolling
   * `repaintVisible` draws the correct one. Ignored for a page under the ceiling.
   */
  visible?: PageBand | null;
  /**
   * Abort signal: if fired the render is cancelled, a `ReaderEngineError` with code
   * `aborted` is thrown and nothing is added to the host (the old image stays).
   */
  signal?: AbortSignal;
  /**
   * Display-time margin crop (PDF): 0..1 edge ratios of the fully displayed page. The page is
   * rendered at full size and scrolled inside a window; `width`/`height`, fit and `metrics` refer to the cropped box.
   * Selection/highlight/search/region coordinates stay on the full page. Engines that do not support it ignore it.
   */
  crop?: PageCrop | null;
}

/** Panel thumbnail: a low-scale, cancellable single-page render. */
export interface ThumbnailRenderOptions {
  /** Requested CSS width (height comes from the page aspect ratio); default 96. */
  width?: number;
  /** Page changed/panel closed: the running render is cancelled. */
  signal?: AbortSignal;
}

export interface ThumbnailRenderMetrics {
  /** Thumbnail size in CSS pixels. */
  width: number;
  height: number;
  scale: number;
}

/** Engine error: `code` is written to App's `data-bs-error` attribute. */
export class ReaderEngineError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'ReaderEngineError';
    this.code = code;
  }
}

/** A single rendered page: the common face of all formats. */
export interface ReaderPageView {
  /** 1-based physical page. */
  readonly pageNumber: number;
  /** CSS pixels per page unit (PDF: point; comics: 0.75 × image pixels). */
  readonly scale: number;
  readonly dpr: number;
  /** Page size in CSS pixels. */
  readonly width: number;
  readonly height: number;
  /** Page container (`.bs-page`); already appended to the host. */
  readonly container: HTMLDivElement;
  /**
   * Canvas of fixed-page engines. The text engine draws the page into the DOM; the returned
   * canvas is empty and not appended to the page (so the UI area stays common).
   */
  readonly canvas: HTMLCanvasElement;
  readonly metrics: FirstPageMetrics;
  /**
   * Rendered slice: on a page that exceeds the canvas ceiling only the visible slice is drawn;
   * `null`/absent if the whole page is on one canvas. Engines like comics do not carry this field.
   */
  readonly band?: PageBand | null;
  /**
   * Re-renders the slice if the visible area has approached the edge of the rendered slice; called
   * after scrolling for sharpness. When the new canvas is ready it replaces the old one
   * (no blank-surface flicker). Returns `true` if a render happened.
   */
  repaintVisible?(visible: PageBand): Promise<boolean>;
}

/** Declarative highlighting: the engine only draws (`setHighlights`). */
export interface HighlightSpec<Locator = unknown> {
  id: string;
  color: string | null;
  locator: Locator;
  /** Whether the highlight has a note (visual hint; affects only rendering, not persistence). */
  hasNote?: boolean;
}

/** Search-hit highlight: normalized rectangles + navigation cursor. */
export interface SearchHitHighlight {
  /** 0..1 normalized rectangles. */
  rects: readonly Rect[];
  /** Whether this is the hit under the navigation cursor. */
  active: boolean;
}

/** Page view of an engine with text support (selection, highlight, search layer). */
export interface ReaderTextPageView<Locator = unknown> extends ReaderPageView {
  /** Raw text of the page (source of selection offsets). */
  readonly text: string;
  /** DOM selection → locator; null if invalid. */
  selectionToLocator(selection: Selection | null): Locator | null;
  /** 0..1 normalized rectangles of the `[startChar, endChar)` range in the page text. */
  hitRects(startChar: number, endChar: number): Rect[];
  paintSearchHits(items: readonly SearchHitHighlight[]): HTMLElement[];
  clearSearchHits(): void;
  setHighlights(
    items: readonly HighlightSpec<Locator>[],
    onFailure?: (item: HighlightSpec<Locator>, error: unknown) => void,
  ): HTMLElement[];
  clearHighlights(): void;
}

export type Unsubscribe = () => void;

/** Selection event: locator (null if invalid), selected text, anchor in view coordinates. */
export type SelectionListener<Locator = unknown> = (
  locator: Locator | null,
  text: string,
  anchor: Rect | null,
) => void;

/** `onHighlightActivated` callback. */
export type HighlightActivatedListener = (id: string, anchor: Rect) => void;

/** An opened book: the core interface every format implements. */
export interface ReaderEngine {
  readonly kind: ReaderKind;
  readonly bookId: string;
  /**
   * Real format of the text source: `books.format = 'text'` does not distinguish TXT, MD and
   * DOCX, so the label comes from the engine. Absent in other engines.
   */
  readonly sourceFormat?: 'text' | 'markdown' | 'docx';
  readonly capabilities: ReaderCapabilities;
  /** Page count (≥ 1). In EPUB the section (spine) count. */
  readonly pageCount: number;
  /**
   * Book-specific progress fraction (0..1). EPUB weights it by section bytes;
   * if absent the caller falls back to page/page count.
   */
  readonly progressPercent?: (page: number, ratio?: number) => number;
  /** Engine's internal link request (EPUB): the UI opens the target spine. */
  onInternalLink?: (listener: (spine: number, fragment: string | null) => void) => Unsubscribe;
  /** Metadata; best effort, never throws. */
  readMetadata(): Promise<ReaderMetadata>;
  /** Table of contents; an empty array if unsupported or unresolvable (never throws). */
  readOutline(): Promise<OutlineItem[]>;
  /** Draws the page into the host; `pageNumber` is 1-based. */
  renderPageView(
    host: HTMLElement,
    pageNumber: number,
    options?: PageViewOptions,
  ): Promise<ReaderPageView>;
  /**
   * Measures the page's blank margin ratios (`capabilities.pageCrop`; PDF): renders a thumbnail and finds
   * the content bounds. `null` if the page is blank or cannot be measured. Nothing is persisted.
   */
  measurePageMargins?(pageNumber: number, signal?: AbortSignal): Promise<PageCrop | null>;
  /** Draws the page at low scale onto an existing canvas (Panel > Thumbnails). */
  renderThumbnail(
    pageNumber: number,
    canvas: HTMLCanvasElement,
    options?: ThumbnailRenderOptions,
  ): Promise<ThumbnailRenderMetrics>;
  close(): Promise<void>;
}

/** Engine with text support (`capabilities.text`): search, highlight and selection. */
export interface ReaderTextEngine<Locator = unknown> extends ReaderEngine {
  /** Page text (input of search and anchor repair); 1-based page. */
  pageText(pageNumber: number): Promise<string>;
  /** Called when the selection changes; returns the function that unsubscribes. */
  onSelection(listener: SelectionListener<Locator>): Unsubscribe;
  /** Applies declarative highlights to the active page. */
  setHighlights(
    items: readonly HighlightSpec<Locator>[],
    onFailure?: (item: HighlightSpec<Locator>, error: unknown) => void,
  ): HTMLElement[];
  /** Called when a highlight is clicked. */
  onHighlightActivated(listener: HighlightActivatedListener): Unsubscribe;
}

/**
 * Does the engine support text features? (`capabilities.text` + presence of the methods.)
 * `Locator` is the position type the caller declares (today the text engine is PDF only).
 */
export function isTextEngine<Locator = unknown>(
  engine: ReaderEngine | null,
): engine is ReaderTextEngine<Locator> {
  return (
    engine !== null &&
    engine.capabilities.text &&
    typeof (engine as Partial<ReaderTextEngine>).pageText === 'function'
  );
}

/** Does the page view carry a text layer? */
export function isTextPageView(view: ReaderPageView | null): view is ReaderTextPageView {
  return view !== null && typeof (view as Partial<ReaderTextPageView>).hitRects === 'function';
}

// ---------------------------------------------------------------- bsasset URL

/** Is the current platform Windows? Windows is assumed in unknown/Node environments. */
export function isWindowsPlatform(
  nav: { platform?: string; userAgent?: string } | undefined = typeof navigator !== 'undefined'
    ? navigator
    : undefined,
): boolean {
  if (!nav) return true;
  const platform = nav.platform ?? '';
  if (/^Win/i.test(platform)) return true;
  if (/^Mac|^Linux|^X11/i.test(platform) || /iPhone|iPad|iPod/i.test(platform)) return false;
  const ua = nav.userAgent ?? '';
  if (/\bWindows\b/i.test(ua)) return true;
  if (/\b(Macintosh|Mac OS|Linux|X11)\b/i.test(ua)) return false;
  return true;
}

/** `bsasset` origin by platform: `http://bsasset.localhost` on Windows, `bsasset://localhost` on macOS/Linux. */
export function bookOriginForPlatform(
  nav: { platform?: string; userAgent?: string } | undefined = typeof navigator !== 'undefined'
    ? navigator
    : undefined,
): 'http://bsasset.localhost' | 'bsasset://localhost' {
  return isWindowsPlatform(nav) ? 'http://bsasset.localhost' : 'bsasset://localhost';
}

/** `bsasset` origin (`http://bsasset.localhost` on Windows, `bsasset://localhost` on macOS/Linux). */
export const BOOK_ORIGIN = bookOriginForPlatform();

/** The only id format the protocol accepts (`protocol::parse_book_id`). */
const BOOK_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * Byte URL of the book. If the id does not match the protocol's format a `TypeError` is thrown:
 * no path component (`..`, `\`, `:`) can be injected into the URL.
 */
export function bsassetUrl(bookId: string): string {
  if (!BOOK_ID_PATTERN.test(bookId)) {
    throw new TypeError('The book id does not match the bsasset id format.');
  }
  return `${BOOK_ORIGIN}/book/${bookId}`;
}

/** URL of an EPUB manifest image (`/book/<id>/asset/<manifest_id>`). */
export function bsassetAssetUrl(bookId: string, assetId: string): string {
  if (!BOOK_ID_PATTERN.test(assetId)) {
    throw new TypeError('The asset id does not match the bsasset id format.');
  }
  return `${bsassetUrl(bookId)}/asset/${assetId}`;
}

// ---------------------------------------------------------------- scale helpers (shared)

/**
 * "Fit page" scale: the smaller of the box's width/height ratios, clamped by
 * `maxScale`, then the `zoom` multiplier stacks on top. `maxScale` clamps only the base:
 * 1.00 = fit page, 2.00 = twice the fit.
 */
export function fitScale(base: { width: number; height: number }, fit: FitBox): number {
  const maxScale = fit.maxScale ?? 1;
  const byWidth = fit.width / base.width;
  const byHeight = fit.height / base.height;
  const page = Math.min(byWidth, byHeight, maxScale);
  return Math.max(page * (fit.zoom ?? 1), Number.EPSILON);
}

/** "Fit width" base scale (excluding the zoom multiplier; used for the ratio calculation). */
export function fitWidthScale(base: { width: number; height: number }, fit: FitBox): number {
  return Math.max(fit.width / base.width, Number.EPSILON);
}

/** Base scales in the metrics: "fit page" (excluding zoom) and fit width. */
export function fitBaseMetrics(
  base: { width: number; height: number },
  fit: FitBox | undefined,
  scale: number,
): { fitScale: number; fitWidthScale: number } {
  if (fit === undefined) return { fitScale: scale, fitWidthScale: scale };
  return {
    fitScale: fitScale(base, { ...fit, zoom: 1 }),
    fitWidthScale: fitWidthScale(base, fit),
  };
}

/** Canvas backing-store ceiling: 16 MP (memory limit). */
export const MAX_CANVAS_PIXELS = 16_777_216;

export interface CanvasBacking {
  width: number;
  height: number;
  /** Render transform: CSS px → canvas px. */
  scaleX: number;
  scaleY: number;
}

/**
 * Canvas backing store: CSS size × dpr, clamped by the `MAX_CANVAS_PIXELS` ceiling.
 * If the ceiling is exceeded the canvas is drawn at the limit and stretched to the CSS size
 * (memory does not blow up at high zoom × high dpr); the CSS size is always the requested one.
 */
export function canvasBackingSize(cssWidth: number, cssHeight: number, dpr: number): CanvasBacking {
  const width = Math.max(1, Math.floor(cssWidth * dpr));
  const height = Math.max(1, Math.floor(cssHeight * dpr));
  const pixels = width * height;
  if (pixels <= MAX_CANVAS_PIXELS) return { width, height, scaleX: dpr, scaleY: dpr };
  const factor = Math.sqrt(MAX_CANVAS_PIXELS / pixels);
  const cappedWidth = Math.max(1, Math.floor(width * factor));
  const cappedHeight = Math.max(1, Math.floor(height * factor));
  return {
    width: cappedWidth,
    height: cappedHeight,
    scaleX: cssWidth > 0 ? cappedWidth / cssWidth : dpr,
    scaleY: cssHeight > 0 ? cappedHeight / cssHeight : dpr,
  };
}

// ---------------------------------------------------------------- visible slice

/**
 * A vertical slice of the page (CSS pixels, in page coordinates). At high zoom the whole
 * page's canvas exceeds the `MAX_CANVAS_PIXELS` ceiling; a page over the ceiling draws only
 * the visible slice at full resolution (a sharp slice instead of a blurry stretched canvas).
 */
export interface PageBand {
  top: number;
  height: number;
}

/** Slice height/top is a multiple of this step: at dpr 1.25/1.5/2 it lands on whole device pixels. */
export const BAND_STEP = 4;
/** A visible area that comes this close to the slice's edge triggers a new slice (slice ratio). */
export const BAND_REFRESH_MARGIN = 0.2;

/**
 * If the canvas ceiling is exceeded, a slice centered on the visible area; otherwise `null`
 * (the whole page on one canvas, the current path). Without `visible` the top of the page is drawn.
 */
export function planBand(
  cssWidth: number,
  cssHeight: number,
  dpr: number,
  visible?: PageBand | null,
): PageBand | null {
  if (!(cssWidth > 0) || !(cssHeight > 0) || !(dpr > 0)) return null;
  const width = Math.max(1, Math.floor(cssWidth * dpr));
  const height = Math.max(1, Math.floor(cssHeight * dpr));
  if (width * height <= MAX_CANVAS_PIXELS) return null;
  // If width alone exceeds the ceiling the slice shrinks to the ceiling as well (`canvasBackingSize`).
  const maxDeviceRows = Math.max(1, Math.floor(MAX_CANVAS_PIXELS / width));
  const stepped = Math.floor(maxDeviceRows / dpr / BAND_STEP) * BAND_STEP;
  const bandHeight = Math.min(cssHeight, Math.max(BAND_STEP, stepped));
  if (bandHeight >= cssHeight) return null;
  const center = visible === undefined || visible === null ? 0 : visible.top + visible.height / 2;
  const wantedTop = visible === undefined || visible === null ? 0 : center - bandHeight / 2;
  const maxTop = Math.max(0, cssHeight - bandHeight);
  const top = Math.min(maxTop, Math.max(0, Math.round(wantedTop / BAND_STEP) * BAND_STEP));
  return { top, height: bandHeight };
}

/**
 * Has the visible area approached (or left) the edge of the rendered slice? No refresh is needed
 * for an edge at the page's real end; never if the slice already covers the page.
 */
export function bandNeedsRepaint(band: PageBand, visible: PageBand, pageHeight: number): boolean {
  const margin = band.height * BAND_REFRESH_MARGIN;
  const bandBottom = band.top + band.height;
  const visibleBottom = visible.top + visible.height;
  if (band.top > 0 && visible.top < band.top + margin) return true;
  if (bandBottom < pageHeight && visibleBottom > bandBottom - margin) return true;
  return false;
}

/**
 * Visible slice of the page box (in page coordinates). `pageBox` and `viewBox` are
 * `getBoundingClientRect` results; if a CSS preview scale is stacked on the page
 * (`pageBox.height / pageHeight`) it is corrected by the ratio. `null` if the page is not visible at all.
 */
export function visibleRegion(
  pageBox: { top: number; height: number },
  viewBox: { top: number; bottom: number },
  pageHeight: number,
): PageBand | null {
  if (!(pageHeight > 0)) return null;
  const scale = pageBox.height > 0 ? pageBox.height / pageHeight : 1;
  const top = Math.max(0, (viewBox.top - pageBox.top) / scale);
  const bottom = Math.min(pageHeight, (viewBox.bottom - pageBox.top) / scale);
  if (!(bottom > top)) return null;
  return { top, height: bottom - top };
}

/** Throws `page-out-of-range` if the page number is not an integer in 1..pageCount. */
export function assertPageNumber(pageNumber: number, pageCount: number): void {
  if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > pageCount) {
    throw new ReaderEngineError(
      'page-out-of-range',
      `Page ${pageNumber} is outside 1..${pageCount}.`,
    );
  }
}

/** Shared abort check: an error with code `aborted` if the signal fired. */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throwAborted();
}

export function throwAborted(): never {
  throw new ReaderEngineError('aborted', 'The page render was aborted.');
}
