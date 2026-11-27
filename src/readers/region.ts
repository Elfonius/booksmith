/**
 * Region-note geometry: shared, pure TS for fixed-page formats (PDF, CBZ/CBR).
 *
 * A region is the 0..1 normalized rectangle of a **single page** (top-left origin, y down). Since it is
 * bound to the page box by percentages, zoom, spread, right-to-left and continuous mode need no separate calculation: when the scale
 * changes the box lands in the right place by itself. This module knows nothing of the DOM, IPC or engine; it is the TS half of the selection → locator and
 * locator → screen conversion, and validation and persistence are in Rust (`validate_region_locator`).
 *
 * Format-specific locator production is in `comic/region.ts` and `pdf/region.ts`.
 */

import type { PageCrop, Rect } from './engine';

/** Smallest accepted side of a region drawn with the mouse (page ratio): filters out an accidental click. */
export const REGION_MIN_DRAG = 0.02;
/** Starting rectangle of the keyboard frame: 25% at the page center (keyboard path). */
export const REGION_KEY_FRAME: Readonly<Rect> = Object.freeze({
  x: 0.375,
  y: 0.375,
  w: 0.25,
  h: 0.25,
});
/**
 * When PDF margin crop is on, the starting rectangle of the keyboard frame is in the middle of the visible window
 * (coordinates are still the FULL page ratio). If the window is smaller than the frame the frame is fitted into the
 * window; without crop `REGION_KEY_FRAME` is returned as is.
 */
export function keyFrameForCrop(crop: PageCrop | null | undefined): Rect {
  if (crop === null || crop === undefined) return { ...REGION_KEY_FRAME };
  const winW = Math.max(0, 1 - crop.l - crop.r);
  const winH = Math.max(0, 1 - crop.t - crop.b);
  if (!(winW > 0) || !(winH > 0)) return { ...REGION_KEY_FRAME };
  const w = Math.min(REGION_KEY_FRAME.w, winW);
  const h = Math.min(REGION_KEY_FRAME.h, winH);
  return {
    x: clamp01(crop.l + (winW - w) / 2),
    y: clamp01(crop.t + (winH - h) / 2),
    w,
    h,
  };
}

/** Arrow-key step (page ratio). */
export const REGION_KEY_STEP = 0.02;
/** Smallest side of the keyboard frame (page ratio). */
export const REGION_KEY_MIN = 0.04;

/** The narrow view of a region note that the reader needs. */
export interface RegionNote {
  id: string;
  /** 1-based physical page. */
  page: number;
  rect: Rect;
  note: string | null;
  color: string | null;
  created_at: string;
  /** File digest at the time the note was written (`books.quick_hash`); if the file changed the position must be checked. */
  anchored_hash: string;
}

/** Clamps to the 0..1 range; 0 if not a number. */
export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/** A rectangle from two corner points (0..1): the order of the corners does not matter. */
export function rectFromPoints(a: { x: number; y: number }, b: { x: number; y: number }): Rect {
  const x0 = clamp01(Math.min(a.x, b.x));
  const y0 = clamp01(Math.min(a.y, b.y));
  const x1 = clamp01(Math.max(a.x, b.x));
  const y1 = clamp01(Math.max(a.y, b.y));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Converts a screen point (viewport coordinates) to a 0..1 point relative to the page box; `null` if the box is empty. */
export function pointInBox(
  clientX: number,
  clientY: number,
  box: { left: number; top: number; width: number; height: number },
): { x: number; y: number } | null {
  if (!(box.width > 0) || !(box.height > 0)) return null;
  return {
    x: clamp01((clientX - box.left) / box.width),
    y: clamp01((clientY - box.top) / box.height),
  };
}

/** Is the mouse drawing large enough to count as a region? */
export function isUsableRegion(rect: Rect, min: number = REGION_MIN_DRAG): boolean {
  return rect.w >= min && rect.h >= min;
}

/** Fits the region to the page bounds: positive size, `x + w <= 1`, `y + h <= 1`. */
export function fitRegion(rect: Rect, min: number = 0): Rect {
  const w = Math.min(1, Math.max(min, clamp01(rect.w)));
  const h = Math.min(1, Math.max(min, clamp01(rect.h)));
  return {
    x: Math.min(clamp01(rect.x), 1 - w),
    y: Math.min(clamp01(rect.y), 1 - h),
    w,
    h,
  };
}

/** Moves or resizes the keyboard frame (`Shift`); the result does not overflow the page and the smallest side is preserved. */
export function nudgeRegion(
  rect: Rect,
  key: 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown',
  resize: boolean,
  step: number = REGION_KEY_STEP,
): Rect {
  const dx = key === 'ArrowRight' ? step : key === 'ArrowLeft' ? -step : 0;
  const dy = key === 'ArrowDown' ? step : key === 'ArrowUp' ? -step : 0;
  if (resize) {
    return fitRegion(
      {
        x: rect.x,
        y: rect.y,
        w: Math.min(1 - rect.x, Math.max(REGION_KEY_MIN, rect.w + dx)),
        h: Math.min(1 - rect.y, Math.max(REGION_KEY_MIN, rect.h + dy)),
      },
      REGION_KEY_MIN,
    );
  }
  return {
    x: Math.min(1 - rect.w, Math.max(0, rect.x + dx)),
    y: Math.min(1 - rect.h, Math.max(0, rect.y + dy)),
    w: rect.w,
    h: rect.h,
  };
}

/** CSS position of the region bound to the page box by percentages (stays correct by itself when the scale changes). */
export function regionPercentStyle(rect: Rect): {
  left: string;
  top: string;
  width: string;
  height: string;
} {
  const pct = (value: number): string => `${(value * 100).toFixed(3)}%`;
  return { left: pct(rect.x), top: pct(rect.y), width: pct(rect.w), height: pct(rect.h) };
}

/** Region summary in percentages and round numbers (for the screen reader announcement). */
export function regionPercents(rect: Rect): { x: number; y: number; w: number; h: number } {
  return {
    x: Math.round(rect.x * 100),
    y: Math.round(rect.y * 100),
    w: Math.round(rect.w * 100),
    h: Math.round(rect.h * 100),
  };
}

/** Is it a finite number in 0..1? */
function isUnit(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

/**
 * Validates the `region` rectangle inside the locator (the twin of Rust `validate_region_locator`, in the read
 * direction only): exactly `x, y, w, h`, all 0..1, `w` and `h` positive, not overflowing the page. Against untrusted
 * (imported) data it silently returns `null`: no box is drawn, the note stays visible in the list.
 */
export function parseRegionRect(value: unknown): Rect | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (Object.keys(raw).length !== 4) return null;
  const { x, y, w, h } = raw;
  if (!isUnit(x) || !isUnit(y) || !isUnit(w) || !isUnit(h)) return null;
  if (!(w > 0) || !(h > 0) || x + w > 1 + 1e-6 || y + h > 1 + 1e-6) return null;
  return { x, y, w, h };
}

/** Page and rectangle from the locator of a `kind='region'` row; `null` if the format does not match. */
export function parseRegionLocator(json: string): { page: number; rect: Rect } | null {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (raw.v !== 1 || (raw.type !== 'pdf' && raw.type !== 'comic')) return null;
  const page = raw.page;
  if (typeof page !== 'number' || !Number.isInteger(page) || page < 1) return null;
  const rect = parseRegionRect(raw.region);
  return rect === null ? null : { page, rect };
}

/** A narrow row view that reads only these fields (`AnnotationSummary` fits). */
export interface RegionRow {
  id: string;
  kind: string;
  color: string | null;
  note: string | null;
  locator_json: string;
  anchored_hash: string;
  created_at: string;
}

/** Region notes from the `annotation_list` output: a corrupt row is skipped; ordered by page, then creation order. */
export function regionNotesFromRows(rows: readonly RegionRow[]): RegionNote[] {
  const notes: RegionNote[] = [];
  for (const row of rows) {
    if (row.kind !== 'region') continue;
    const parsed = parseRegionLocator(row.locator_json);
    if (parsed === null) continue;
    notes.push({
      id: row.id,
      page: parsed.page,
      rect: parsed.rect,
      note: row.note,
      color: row.color,
      created_at: row.created_at,
      anchored_hash: row.anchored_hash,
    });
  }
  return notes.sort((a, b) => a.page - b.page || a.created_at.localeCompare(b.created_at));
}

/** Region notes of one page. */
export function regionsOnPage(notes: readonly RegionNote[], page: number): RegionNote[] {
  return notes.filter((entry) => entry.page === page);
}

/** Page size (in the engine's own unit: PDF point; in comics 0.75 × image pixels). */
export interface PageGeometry {
  /** Unrotated page size (`page_size`); absent if unknown. */
  pageSize?: { w: number; h: number };
  /** Display rotation of the page (0/90/180/270); absent if unknown. */
  rotation?: number;
}

/** Crop source: to draw a small canvas filling the region from the page thumbnail. */
export interface CropPlan {
  /** CSS width of the crop. */
  width: number;
  /** CSS height of the crop (fits the region's aspect ratio). */
  height: number;
  /** Requested width for the page thumbnail: large enough for the region to fill the target width, capped. */
  pageWidth: number;
  /** Source left/top/width/height of the region in the page thumbnail (page thumbnail pixels). */
  source: Rect;
}

/**
 * Dimensions of the region crop: the crop is `targetWidth` wide and its height follows the region's aspect
 * ratio (at most `maxHeight`). The page thumbnail is limited by `maxPageWidth` (memory); if the region is very small
 * the crop drops to its own resolution, with no made-up detail.
 */
export function planRegionCrop(
  rect: Rect,
  pageAspect: number,
  targetWidth: number,
  maxHeight: number,
  maxPageWidth: number,
): CropPlan | null {
  if (!(rect.w > 0) || !(rect.h > 0) || !(pageAspect > 0) || !(targetWidth > 0)) return null;
  // pageAspect = page height / page width.
  const regionAspect = (rect.h * pageAspect) / rect.w;
  let width = targetWidth;
  let height = width * regionAspect;
  if (height > maxHeight) {
    height = maxHeight;
    width = height / regionAspect;
  }
  const pageWidth = Math.min(maxPageWidth, Math.max(1, Math.ceil(width / rect.w)));
  const pageHeight = pageWidth * pageAspect;
  return {
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height)),
    pageWidth,
    source: {
      x: rect.x * pageWidth,
      y: rect.y * pageHeight,
      w: rect.w * pageWidth,
      h: rect.h * pageHeight,
    },
  };
}
