/**
 * Continuous vertical scrolling layout.
 *
 * A pure module independent of PDF.js and React. Inputs are only the page count, column
 * width, zoom, inter-page gap and known page sizes; outputs are the
 * visible range, current page, (page, in-page ratio) position and the render
 * pool decision. This way the virtualization rules are tested without a DOM.
 *
 * Rules:
 * - Every page fits the same column width ("fit width"); height
 *   comes from the page's own aspect ratio. Zoom multiplies only the column width,
 *   and height scales with it.
 * - A page whose size has not been measured yet is estimated with the ratio of the first measured page (else Letter).
 *   When a measurement arrives the layout is recomputed; the scroll anchor
 *   is kept with `preserveScrollAnchor` (visible content does not jump).
 * - The visible range is pages that intersect the viewport; the buffer (`overscan`) adds pages
 *   on both sides. The current page is the most visible page in the viewport.
 * - Render pool: visible pages first, then the buffer; the number of live canvases
 *   does not exceed `poolLimit`. Pages left outside the pool are emptied.
 */

import type { PageCrop } from '../engine';
import { croppedSize, effectiveCrop } from './crop';

/** Default PDF page used when there is no measurement (US Letter, PDF units). */
export const DEFAULT_PAGE_SIZE: PageSize = Object.freeze({ width: 612, height: 792 });

/** Default number of pages added to each side of the visible range. */
export const CONTINUOUS_OVERSCAN_PAGES = 2;

/**
 * Number of canvases that can be kept live at once. Even in a 500+ page document
 * the canvas count in the DOM does not exceed this fixed limit.
 */
export const CONTINUOUS_POOL_LIMIT = 6;

/** Vertical gap between pages, in art pixels (the component multiplies by `--bs-px`). */
export const CONTINUOUS_PAGE_GAP_ART = 6;

/** Small step of the arrow keys in continuous mode, in art pixels. */
export const CONTINUOUS_ARROW_STEP_ART = 10;

/** Unscaled (PDF units) or scaled CSS-pixel size of a page. */
export interface PageSize {
  width: number;
  height: number;
}

export interface ContinuousPageBox {
  /** 1-based physical page. */
  page: number;
  /** CSS pixels from the top of the content surface. */
  top: number;
  /** Displayed width (CSS pixels). */
  width: number;
  /** Displayed height (CSS pixels). */
  height: number;
  /** Whether the size was actually measured (if false an estimate was used). */
  measured: boolean;
}

export interface ContinuousLayout {
  /** Edge crop of the layout; absent = no crop. In-page ratios are relative to the (cropped) box. */
  crop?: PageCrop | null;
  pages: ContinuousPageBox[];
  /** Bottom edge of the last page (CSS pixels). */
  totalHeight: number;
  /** Shared width of the pages (CSS pixels). */
  width: number;
  gap: number;
}

export interface ContinuousLayoutInput {
  pageCount: number;
  /** Width of the page column without zoom (CSS pixels). */
  columnWidth: number;
  /** Multiplier stacked on the fit-width base; default 1. */
  zoom?: number;
  /** Vertical gap between pages (CSS pixels); default 0. */
  gap?: number;
  /** Measured page sizes (unscaled PDF units); missing ones are estimated. */
  pageSizes?: ReadonlyMap<number, PageSize>;
  /** Estimate for unmeasured pages; default `DEFAULT_PAGE_SIZE`. */
  fallbackSize?: PageSize;
  /**
   * Display-time margin crop: `pageSizes` is the FULL page size; the box height comes from the cropped aspect
   * ratio, the width from the column. If absent there is no crop.
   */
  crop?: PageCrop | null;
}

/** A finite non-negative number; falls back to the default if invalid. */
function finiteOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) ? Math.max(0, value) : fallback;
}

/** Makes a size safe: if width/height is zero or negative it falls back to the default. */
function safeSize(size: PageSize | undefined): PageSize {
  if (size === undefined || !(size.width > 0) || !(size.height > 0)) return DEFAULT_PAGE_SIZE;
  return size;
}

/**
 * Makes the first measured page's size the estimate base (the first page's
 * ratio). If the first page is not measured yet, the first measured page, otherwise Letter.
 */
export function fallbackPageSize(
  pageSizes: ReadonlyMap<number, PageSize> | undefined,
  firstPage = 1,
): PageSize {
  const first = pageSizes?.get(firstPage);
  if (first !== undefined && first.width > 0 && first.height > 0) return first;
  if (pageSizes !== undefined) {
    for (const size of pageSizes.values()) {
      if (size.width > 0 && size.height > 0) return size;
    }
  }
  return DEFAULT_PAGE_SIZE;
}

/**
 * Computes page boxes. `columnWidth` is the column width without zoom; each
 * page takes `zoom` times this width, and its height is derived from its own ratio.
 */
export function layoutContinuousPages(input: ContinuousLayoutInput): ContinuousLayout {
  const count = Number.isFinite(input.pageCount) ? Math.max(0, Math.floor(input.pageCount)) : 0;
  const zoom =
    input.zoom !== undefined && Number.isFinite(input.zoom) ? Math.max(0, input.zoom) : 1;
  const width = finiteOr(input.columnWidth, 0) * zoom;
  const gap = finiteOr(input.gap, 0);
  const fallback = safeSize(input.fallbackSize);
  const pages: ContinuousPageBox[] = [];
  let top = 0;
  for (let page = 1; page <= count; page += 1) {
    const measuredSize = input.pageSizes?.get(page);
    const measured =
      measuredSize !== undefined && measuredSize.width > 0 && measuredSize.height > 0;
    const size = croppedSize(measured ? safeSize(measuredSize) : fallback, input.crop);
    const height = width > 0 ? width * (size.height / size.width) : 0;
    pages.push({ page, top, width, height, measured });
    top += height + (page < count ? gap : 0);
  }
  return {
    crop: effectiveCrop(input.crop),
    pages,
    totalHeight: pages.length === 0 ? 0 : top,
    width,
    gap,
  };
}

/**
 * Vertical ratio inside the (cropped) box → FULL page ratio. The persisted position (progress, bookmark) is in
 * full-page coordinates: it points to the same place whether crop is turned on or off. Without crop the ratio is the same.
 */
export function ratioToFullPage(ratio: number, crop: PageCrop | null | undefined): number {
  const c = effectiveCrop(crop);
  const unit = Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0;
  return c === null ? unit : c.t + unit * (1 - c.t - c.b);
}

/** FULL page ratio → ratio inside the (cropped) box; a position in the cropped band is clamped to the nearest edge. */
export function ratioFromFullPage(full: number, crop: PageCrop | null | undefined): number {
  const c = effectiveCrop(crop);
  const unit = Number.isFinite(full) ? Math.min(1, Math.max(0, full)) : 0;
  if (c === null) return unit;
  return Math.min(1, Math.max(0, (unit - c.t) / (1 - c.t - c.b)));
}

/** Index in the layout of a 1-based page number (within bounds). */
function pageIndex(layout: ContinuousLayout, page: number): number {
  if (layout.pages.length === 0) return -1;
  const index = Math.floor(page) - 1;
  return Math.min(layout.pages.length - 1, Math.max(0, index));
}

/**
 * Position (CSS pixels) → (page, in-page ratio). If the position falls in the gap
 * between two pages the nearest page edge is chosen; the ratio is within [0, 1].
 */
export function positionToLocation(
  layout: ContinuousLayout,
  offset: number,
): { page: number; ratio: number } | null {
  if (layout.pages.length === 0) return null;
  const target = Number.isFinite(offset) ? offset : 0;
  const first = layout.pages[0];
  if (first === undefined) return null;

  if (target <= first.top) return { page: first.page, ratio: 0 };

  // `top` is ascending: find the last page the target has passed.
  let low = 0;
  let high = layout.pages.length - 1;
  let index = 0;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const box = layout.pages[middle];
    if (box === undefined) break;
    if (box.top <= target) {
      index = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }

  const current = layout.pages[index];
  if (current === undefined) return null;
  const bottom = current.top + current.height;
  if (target <= bottom) {
    return {
      page: current.page,
      ratio:
        current.height > 0 ? Math.min(1, Math.max(0, (target - current.top) / current.height)) : 0,
    };
  }

  const next = layout.pages[index + 1];
  if (next === undefined) return { page: current.page, ratio: 1 };
  const distanceToCurrent = target - bottom;
  const distanceToNext = next.top - target;
  if (distanceToNext < distanceToCurrent) return { page: next.page, ratio: 0 };
  return { page: current.page, ratio: 1 };
}

/** Page + ratio → CSS pixels on the content surface. */
export function locationToOffset(layout: ContinuousLayout, page: number, ratio: number): number {
  const index = pageIndex(layout, page);
  const box = layout.pages[index];
  if (box === undefined) return 0;
  const clamped = Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0;
  return box.top + box.height * clamped;
}

/** Position of the page's top edge on the content surface. */
export function pageTopOffset(layout: ContinuousLayout, page: number): number {
  return locationToOffset(layout, page, 0);
}

/** Position of the page's bottom edge on the content surface. */
export function pageBottomOffset(layout: ContinuousLayout, page: number): number {
  return locationToOffset(layout, page, 1);
}

/**
 * The page nearest the viewport center and the in-page ratio (nearest
 * edge in a gap). `null` if there is no page.
 */
export function pageAtViewportCenter(
  layout: ContinuousLayout,
  scrollTop: number,
  viewportHeight: number,
): { page: number; ratio: number } | null {
  if (layout.pages.length === 0) return null;
  const height = Number.isFinite(viewportHeight) ? Math.max(0, viewportHeight) : 0;
  const top = Number.isFinite(scrollTop) ? scrollTop : 0;
  return positionToLocation(layout, top + height / 2);
}

/**
 * The most visible page in the viewport (current page). On equal intersection the upper
 * page wins; if no page is visible the page nearest the center is returned.
 */
export function mostVisiblePage(
  layout: ContinuousLayout,
  scrollTop: number,
  viewportHeight: number,
): { page: number; ratio: number } | null {
  if (layout.pages.length === 0) return null;
  const top = Number.isFinite(scrollTop) ? scrollTop : 0;
  const bottom = top + (Number.isFinite(viewportHeight) ? Math.max(0, viewportHeight) : 0);
  let best: ContinuousPageBox | null = null;
  let bestOverlap = 0;
  for (const box of layout.pages) {
    const overlap = Math.min(box.top + box.height, bottom) - Math.max(box.top, top);
    if (overlap > bestOverlap) {
      best = box;
      bestOverlap = overlap;
    }
  }
  if (best !== null && bestOverlap > 0) {
    return {
      page: best.page,
      ratio: best.height > 0 ? Math.min(1, Math.max(0, (top - best.top) / best.height)) : 0,
    };
  }
  return pageAtViewportCenter(layout, top, bottom - top);
}

export interface VisibleRange {
  /** Index of the first/last visible page (inclusive); -1 if there is no page. */
  firstIndex: number;
  lastIndex: number;
  /** Index of the first/last page including the buffer (inclusive); -1 if there is no page. */
  startIndex: number;
  endIndex: number;
  firstPage: number;
  lastPage: number;
  bufferedFirstPage: number;
  bufferedLastPage: number;
}

/**
 * Pages intersecting the viewport and `overscan` pages of buffer on each side. If no
 * page is visible (no measurement/empty document) the single page nearest the center is used.
 */
export function visiblePageRange(
  layout: ContinuousLayout,
  scrollTop: number,
  viewportHeight: number,
  overscan = CONTINUOUS_OVERSCAN_PAGES,
): VisibleRange {
  const empty: VisibleRange = {
    firstIndex: -1,
    lastIndex: -1,
    startIndex: -1,
    endIndex: -1,
    firstPage: 0,
    lastPage: 0,
    bufferedFirstPage: 0,
    bufferedLastPage: 0,
  };
  if (layout.pages.length === 0) return empty;
  const top = Number.isFinite(scrollTop) ? scrollTop : 0;
  const bottom = top + (Number.isFinite(viewportHeight) ? Math.max(0, viewportHeight) : 0);
  let first = -1;
  let last = -1;
  for (let index = 0; index < layout.pages.length; index += 1) {
    const box = layout.pages[index];
    if (box === undefined) continue;
    if (box.top + box.height > top && box.top < bottom) {
      if (first < 0) first = index;
      last = index;
    }
  }
  if (first < 0) {
    const location = positionToLocation(layout, top);
    const index = location === null ? 0 : pageIndex(layout, location.page);
    first = index;
    last = index;
  }
  const padding = Number.isFinite(overscan) ? Math.max(0, Math.floor(overscan)) : 0;
  const start = Math.max(0, first - padding);
  const end = Math.min(layout.pages.length - 1, last + padding);
  const firstBox = layout.pages[first];
  const lastBox = layout.pages[last];
  const startBox = layout.pages[start];
  const endBox = layout.pages[end];
  return {
    firstIndex: first,
    lastIndex: last,
    startIndex: start,
    endIndex: end,
    firstPage: firstBox?.page ?? 0,
    lastPage: lastBox?.page ?? 0,
    bufferedFirstPage: startBox?.page ?? 0,
    bufferedLastPage: endBox?.page ?? 0,
  };
}

export interface RenderPoolInput {
  /** Visible pages, in priority order. */
  visiblePages: readonly number[];
  /** Buffer pages (excluding the visible ones), in priority order. */
  bufferedPages: readonly number[];
  /** Pages that have a canvas in the DOM. */
  livePages: readonly number[];
  /** Upper bound of live canvases; default `CONTINUOUS_POOL_LIMIT`. */
  limit?: number;
}

export interface RenderPoolPlan {
  /** Pages to keep live (visible first, then buffer). */
  keep: number[];
  /** Pages to render this round (in keep order; those not live). */
  render: number[];
  /** Pages to empty from the DOM. */
  evict: number[];
}

/**
 * Render pool: priority `visible → buffer`; up to `limit` pages stay live.
 * Live pages outside the pool are emptied, missing ones are rendered in order.
 */
export function planRenderPool(input: RenderPoolInput): RenderPoolPlan {
  const limit =
    input.limit !== undefined && Number.isFinite(input.limit)
      ? Math.max(0, Math.floor(input.limit))
      : CONTINUOUS_POOL_LIMIT;
  const priority: number[] = [];
  const seen = new Set<number>();
  for (const page of [...input.visiblePages, ...input.bufferedPages]) {
    if (!Number.isInteger(page) || page < 1 || seen.has(page)) continue;
    seen.add(page);
    priority.push(page);
  }
  const keep = priority.slice(0, limit);
  const live = new Set(input.livePages);
  const keepSet = new Set(keep);
  return {
    keep,
    render: keep.filter((page) => !live.has(page)),
    evict: input.livePages.filter((page) => !keepSet.has(page)),
  };
}

/**
 * When a measurement arrives the layout changes: gives the new `scrollTop` that
 * preserves the (page, ratio) at the top of the viewport. Visible content does not jump.
 */
export function preserveScrollAnchor(
  previous: ContinuousLayout,
  next: ContinuousLayout,
  scrollTop: number,
): number {
  const location = positionToLocation(previous, scrollTop);
  if (location === null) return Math.max(0, Number.isFinite(scrollTop) ? scrollTop : 0);
  // If the crop changed the ratio is carried over the full page: the same content line stays on screen.
  const ratio = ratioFromFullPage(ratioToFullPage(location.ratio, previous.crop), next.crop);
  return Math.max(0, locationToOffset(next, location.page, ratio));
}
