/**
 * Comic (CBZ) fixed-page engine (`ReaderEngine`).
 *
 * Rust `BookSource` recognizes the archive and streams page images **one at a time** over the `bsasset`
 * protocol (`/book/<id>/page/<n>`); this engine decodes the image, draws it onto a
 * screen-sized canvas and produces the position. There is no text layer: search,
 * highlight and text selection are hidden with `capabilities.text = false`; bookmark and
 * page note work with the page locator (`{type:'comic', page, ratio?}`).
 *
 * Unit: a page "point" = 0.75 × image pixel. So `useZoom`'s actual-size definition
 * (100% = 96/72 CSS px/point) becomes "1 image pixel = 1 CSS pixel" for the image, and the zoom/fit paths
 * written for PDF work unchanged.
 *
 * Memory and cancellation:
 * - Before decoding the image the size is read from the header; above `MAX_SOURCE_PIXELS` it is
 *   rejected with `image-too-large`. A page is decoded at the display size (the canvas backing size,
 *   with the long edge capped at `MAX_DECODE_EDGE`); when the natural image already fits, it is
 *   fully decoded so EXIF orientation and the real size stay correct. The result is scaled to the
 *   screen-sized canvas and immediately `close()`d. The canvas pixel cap is `MAX_CANVAS_PIXELS`.
 * - Drawing is cancelled with an `AbortSignal`: the fetch is cut, the decoded
 *   image is released, nothing is added to the host.
 * - A small byte cache (≤ 6 pages, ≤ 32 MiB) protects zoom redraws and thumbnail/page collisions
 *   from the network (protocol).
 *
 * Renderer boundary: this directory is only under `src/readers/`; the UI uses this file
 * through the `ReaderEngine` interface (`../open.ts`).
 */

import {
  ReaderEngineError,
  assertPageNumber,
  bsassetUrl,
  canvasBackingSize,
  fitBaseMetrics,
  fitScale,
  throwAborted,
  throwIfAborted,
  type ReaderCapabilities,
  type ReaderEngine,
  type ReaderMetadata,
  type ReaderPageView,
  type PageViewOptions,
  type ThumbnailRenderMetrics,
  type ThumbnailRenderOptions,
  type ReadingDirection,
} from '../engine';
import { readImageSize } from './imageSize';
import './comic.css';

/** The narrow face of the `comic_info` response the engine needs (the `ComicInfo` ts-rs type fits). */
export interface ComicOpenInfo {
  page_count: number;
  title: string | null;
  author: string | null;
  right_to_left: boolean;
}

/** Image pixel → page point (1 pixel = 0.75 point; 100% = 1 CSS pixel). */
export const POINTS_PER_PIXEL = 0.75;
/** An image whose header-read size is above this pixel count is rejected (≈ 150 MP). */
export const MAX_SOURCE_PIXELS = 150_000_000;
/** An image above this pixel count is decoded to the target size; below it is fully decoded (≈ 25 MP). */
export const MAX_FULL_DECODE_PIXELS = 25_000_000;
/**
 * A thumbnail above this pixel count is decoded at the target size instead of fully: a dozen live
 * thumbnails at 4-25 MP would otherwise mean hundreds of MB of RGBA bitmaps.
 */
export const THUMBNAIL_FULL_DECODE_PIXELS = 2_000_000;
/**
 * A page image is never decoded larger than the screen needs: the target is the canvas (screen x
 * DPR) size, and its long edge is capped here, so the bitmap sent to the GPU and kept in memory does
 * not depend on the page's full resolution.
 */
export const MAX_DECODE_EDGE = 4096;
/** Byte cache limits. */
export const PAGE_CACHE_MAX_ENTRIES = 6;
export const PAGE_CACHE_MAX_BYTES = 32 * 1024 * 1024;
/** Upper bound for the page byte response (same as Rust `MAX_ENTRY_BYTES`). */
export const MAX_PAGE_BYTES = 64 * 1024 * 1024;
/** Default CSS width for the thumbnail. */
const DEFAULT_THUMBNAIL_WIDTH = 96;

/**
 * Comic: no text, no table of contents, has a direction option. The reading-theme filter
 * (`#bs-page-map`) is applied to the `.bs-page-canvas` class; since the comic canvas is
 * `.bs-comic-canvas` the artwork's colors are not altered.
 */
export const COMIC_CAPABILITIES: ReaderCapabilities = {
  text: false,
  outline: false,
  readingDirection: true,
};

/** Page bytes coming from the network. */
export interface PageBytes {
  bytes: Uint8Array;
  mime: string;
}

/** Decoded image (`ImageBitmap` fits structurally). */
export interface DecodedImage {
  readonly width: number;
  readonly height: number;
  close(): void;
}

/** Dependencies; faked in tests, browser APIs in production. */
export interface ComicEngineDeps {
  fetchPage(url: string, signal: AbortSignal | undefined): Promise<PageBytes>;
  /** If `target` is given decodes to the target size; otherwise decodes fully. */
  decode(page: PageBytes, target: { width: number; height: number } | null): Promise<DecodedImage>;
  /** Draws the decoded image over the whole canvas (the canvas size is set beforehand). */
  paint(canvas: HTMLCanvasElement, image: DecodedImage): void;
}

async function defaultFetchPage(url: string, signal: AbortSignal | undefined): Promise<PageBytes> {
  let response: Response;
  try {
    response = await fetch(url, { signal });
  } catch (error) {
    if (signal?.aborted) throwAborted();
    throw new ReaderEngineError(
      'page-http',
      error instanceof Error ? error.message : 'The page request failed.',
    );
  }
  if (!response.ok) {
    throw new ReaderEngineError('page-http', `The page request returned ${response.status}.`);
  }
  const declared = Number(response.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > MAX_PAGE_BYTES) {
    throw new ReaderEngineError('image-too-large', 'The page image is too large.');
  }
  let buffer: ArrayBuffer;
  try {
    buffer = await response.arrayBuffer();
  } catch (error) {
    if (signal?.aborted) throwAborted();
    throw new ReaderEngineError('page-http', error instanceof Error ? error.message : 'read');
  }
  if (buffer.byteLength > MAX_PAGE_BYTES) {
    throw new ReaderEngineError('image-too-large', 'The page image is too large.');
  }
  return {
    bytes: new Uint8Array(buffer),
    mime: response.headers.get('content-type') ?? 'application/octet-stream',
  };
}

async function defaultDecode(
  page: PageBytes,
  target: { width: number; height: number } | null,
): Promise<DecodedImage> {
  const blob = new Blob([page.bytes as BlobPart], { type: page.mime });
  try {
    if (target === null) return await createImageBitmap(blob);
    return await createImageBitmap(blob, {
      resizeWidth: target.width,
      resizeHeight: target.height,
      resizeQuality: 'high',
    });
  } catch (error) {
    throw new ReaderEngineError(
      'image-decode',
      error instanceof Error ? error.message : 'The page image could not be decoded.',
    );
  }
}

function defaultPaint(canvas: HTMLCanvasElement, image: DecodedImage): void {
  const context = canvas.getContext('2d');
  if (context === null) {
    throw new ReaderEngineError('canvas-unavailable', 'The canvas could not be drawn on.');
  }
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(image as unknown as CanvasImageSource, 0, 0, canvas.width, canvas.height);
}

const DEFAULT_DEPS: ComicEngineDeps = {
  fetchPage: defaultFetchPage,
  decode: defaultDecode,
  paint: defaultPaint,
};

/** Small LRU byte cache: the count and total bytes are limited. */
class PageCache {
  private readonly entries = new Map<number, PageBytes>();
  private total = 0;

  get(page: number): PageBytes | undefined {
    const hit = this.entries.get(page);
    if (hit === undefined) return undefined;
    this.entries.delete(page);
    this.entries.set(page, hit);
    return hit;
  }

  set(page: number, value: PageBytes): void {
    if (value.bytes.length > PAGE_CACHE_MAX_BYTES) return;
    const previous = this.entries.get(page);
    if (previous !== undefined) {
      this.total -= previous.bytes.length;
      this.entries.delete(page);
    }
    this.entries.set(page, value);
    this.total += value.bytes.length;
    while (this.entries.size > PAGE_CACHE_MAX_ENTRIES || this.total > PAGE_CACHE_MAX_BYTES) {
      const oldest = this.entries.keys().next();
      if (oldest.done === true) break;
      const evicted = this.entries.get(oldest.value);
      this.entries.delete(oldest.value);
      this.total -= evicted?.bytes.length ?? 0;
    }
  }

  clear(): void {
    this.entries.clear();
    this.total = 0;
  }
}

/** An opened comic. */
export interface OpenedComic extends ReaderEngine {
  readonly kind: 'comic';
  /** The direction the file suggests (`ComicInfo.xml`); the default if there is no book preference. */
  readonly defaultDirection: ReadingDirection;
}

function validatePageCount(count: number): number {
  if (!Number.isInteger(count) || count < 1) {
    throw new ReaderEngineError('no-pages', 'The comic has no pages.');
  }
  return count;
}

/**
 * Decode target for the page image: only shrinks (the canvas backing size), with the long edge
 * capped at `MAX_DECODE_EDGE`. Returns `null` (full decode) when the natural size already fits.
 */
export function decodeTargetFor(
  natural: { width: number; height: number },
  backing: { width: number; height: number },
): { width: number; height: number } | null {
  let width = Math.min(backing.width, natural.width);
  let height = Math.min(backing.height, natural.height);
  const longEdge = Math.max(width, height);
  if (longEdge > MAX_DECODE_EDGE) {
    const factor = MAX_DECODE_EDGE / longEdge;
    width = Math.max(1, Math.floor(width * factor));
    height = Math.max(1, Math.floor(height * factor));
  }
  if (width >= natural.width && height >= natural.height) return null;
  return { width: Math.max(1, width), height: Math.max(1, height) };
}

/** Page load measurement (for the diagnostic log; no paths or titles). */
export interface PageMetrics {
  page: number;
  bytes: number;
  width: number;
  height: number;
  decodeMs: number;
}

/** Optional observers (diagnostics); they do not change engine behavior. */
export interface ComicEngineHooks {
  onPageMetrics?(metrics: PageMetrics): void;
}

/**
 * Opens a CBZ. `info` is the Rust `comic_info` response (the caller does the IPC; the engine knows
 * nothing about IPC). Page images come via `bsasset`.
 */
export function openComic(
  bookId: string,
  info: ComicOpenInfo,
  deps: ComicEngineDeps = DEFAULT_DEPS,
  hooks: ComicEngineHooks = {},
): OpenedComic {
  const base = bsassetUrl(bookId);
  const pageCount = validatePageCount(info.page_count);
  const startedAt = performance.now();
  const cache = new PageCache();
  const controllers = new Set<AbortController>();
  let closed = false;

  /** Page bytes (cache → protocol); the external signal and the close signal are combined. */
  const loadPage = async (page: number, signal: AbortSignal | undefined): Promise<PageBytes> => {
    if (closed) throw new ReaderEngineError('closed', 'The comic is closed.');
    const cached = cache.get(page);
    if (cached !== undefined) return cached;
    const controller = new AbortController();
    controllers.add(controller);
    const forward = (): void => controller.abort();
    signal?.addEventListener('abort', forward, { once: true });
    try {
      throwIfAborted(signal);
      const loaded = await deps.fetchPage(`${base}/page/${page}`, controller.signal);
      throwIfAborted(signal);
      if (closed) throwAborted();
      cache.set(page, loaded);
      return loaded;
    } finally {
      signal?.removeEventListener('abort', forward);
      controllers.delete(controller);
    }
  };

  /** Size from the header → memory-limit decision → decode. The returned image is closed by the caller. */
  const decodePage = async (
    page: PageBytes,
    wanted: { width: number; height: number } | null,
    fullDecodePixels: number = MAX_FULL_DECODE_PIXELS,
  ): Promise<DecodedImage> => {
    const size = readImageSize(page.bytes);
    if (size !== null && size.width * size.height > MAX_SOURCE_PIXELS) {
      throw new ReaderEngineError('image-too-large', 'The page image has too many pixels.');
    }
    const oversize = size !== null && size.width * size.height > fullDecodePixels;
    return deps.decode(page, oversize && wanted !== null ? wanted : null);
  };

  const opened: OpenedComic = {
    kind: 'comic',
    capabilities: COMIC_CAPABILITIES,
    bookId,
    pageCount,
    defaultDirection: info.right_to_left ? 'rtl' : 'ltr',
    readMetadata(): Promise<ReaderMetadata> {
      return Promise.resolve({
        title: info.title,
        author: info.author,
        pageCount,
        direction: info.right_to_left ? 'rtl' : null,
      });
    },
    readOutline: () => Promise.resolve([]),
    async renderPageView(
      host: HTMLElement,
      pageNumber: number,
      options: PageViewOptions = {},
    ): Promise<ReaderPageView> {
      assertPageNumber(pageNumber, pageCount);
      const signal = options.signal;
      throwIfAborted(signal);
      const renderStartedAt = performance.now();
      const page = await loadPage(pageNumber, signal);
      throwIfAborted(signal);

      // Size: for a large image from the header (will be decoded to target), otherwise from the full decode.
      const headerSize = readImageSize(page.bytes);
      const dpr = window.devicePixelRatio || 1;
      // The target size must be known before scaling; in a full decode the real size comes from the decode.
      let image: DecodedImage | null = null;
      try {
        let natural = headerSize;
        const decodeStartedAt = performance.now();
        if (natural === null) {
          // The header could not be read: get the real size from a full decode.
          image = await decodePage(page, null);
          natural = { width: image.width, height: image.height };
        }
        throwIfAborted(signal);
        if (natural === null || !(natural.width > 0) || !(natural.height > 0)) {
          throw new ReaderEngineError('image-decode', 'The page image has no size.');
        }
        const basePoints = {
          width: natural.width * POINTS_PER_PIXEL,
          height: natural.height * POINTS_PER_PIXEL,
        };
        const scale = options.fit ? fitScale(basePoints, options.fit) : (options.scale ?? 1);
        const fitMetrics = fitBaseMetrics(basePoints, options.fit, scale);
        const cssWidth = basePoints.width * scale;
        const cssHeight = basePoints.height * scale;
        const backing = canvasBackingSize(cssWidth, cssHeight, dpr);
        if (image === null) {
          // Never decode more than the screen needs (target = canvas size, long edge <= MAX_DECODE_EDGE).
          const target = decodeTargetFor(natural, backing);
          image = await decodePage(page, target, target === null ? MAX_FULL_DECODE_PIXELS : 0);
          throwIfAborted(signal);
        }
        hooks.onPageMetrics?.({
          page: pageNumber,
          bytes: page.bytes.length,
          width: natural.width,
          height: natural.height,
          decodeMs: Math.round(performance.now() - decodeStartedAt),
        });

        const container = document.createElement('div');
        container.className = 'bs-page bs-page-comic';
        container.style.width = `${cssWidth}px`;
        container.style.height = `${cssHeight}px`;
        const canvas = document.createElement('canvas');
        canvas.className = 'bs-comic-canvas';
        canvas.width = backing.width;
        canvas.height = backing.height;
        canvas.style.width = `${cssWidth}px`;
        canvas.style.height = `${cssHeight}px`;
        deps.paint(canvas, image);
        container.append(canvas);

        const renderMs = performance.now() - renderStartedAt;
        const totalMs = performance.now() - startedAt;
        const view: ReaderPageView = {
          pageNumber,
          scale,
          dpr,
          width: cssWidth,
          height: cssHeight,
          container,
          canvas,
          metrics: {
            width: cssWidth,
            height: cssHeight,
            dpr,
            scale,
            ...fitMetrics,
            renderMs,
            textLayerMs: 0,
            totalMs,
          },
        };
        // The new page is fully ready: a last cancellation check, then placement in one step.
        throwIfAborted(signal);
        if (options.replace === true) host.replaceChildren(container);
        else host.append(container);
        return view;
      } finally {
        image?.close();
      }
    },
    async renderThumbnail(
      pageNumber: number,
      canvas: HTMLCanvasElement,
      options: ThumbnailRenderOptions = {},
    ): Promise<ThumbnailRenderMetrics> {
      assertPageNumber(pageNumber, pageCount);
      const signal = options.signal;
      throwIfAborted(signal);
      const page = await loadPage(pageNumber, signal);
      throwIfAborted(signal);
      const requested = options.width ?? DEFAULT_THUMBNAIL_WIDTH;
      const cssWidth =
        Number.isFinite(requested) && requested > 0 ? requested : DEFAULT_THUMBNAIL_WIDTH;
      const header = readImageSize(page.bytes);
      let image: DecodedImage | null = null;
      try {
        let natural = header;
        if (natural === null || natural.width * natural.height <= THUMBNAIL_FULL_DECODE_PIXELS) {
          image = await decodePage(page, null);
          natural = { width: image.width, height: image.height };
        }
        if (natural === null || !(natural.width > 0) || !(natural.height > 0)) {
          throw new ReaderEngineError('image-decode', 'The page image has no size.');
        }
        const cssHeight = Math.max(1, Math.round((cssWidth * natural.height) / natural.width));
        // A thumbnail is low scale: dpr 1, no layers.
        const width = Math.max(1, Math.round(cssWidth));
        if (image === null) {
          image = await decodePage(
            page,
            { width, height: cssHeight },
            THUMBNAIL_FULL_DECODE_PIXELS,
          );
        }
        throwIfAborted(signal);
        canvas.width = width;
        canvas.height = cssHeight;
        canvas.style.width = `${width}px`;
        canvas.style.height = `${cssHeight}px`;
        deps.paint(canvas, image);
        return { width, height: cssHeight, scale: width / (natural.width * POINTS_PER_PIXEL) };
      } finally {
        image?.close();
      }
    },
    close(): Promise<void> {
      closed = true;
      for (const controller of controllers) controller.abort();
      controllers.clear();
      cache.clear();
      return Promise.resolve();
    },
  };
  return opened;
}
