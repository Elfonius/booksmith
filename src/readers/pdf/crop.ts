/**
 * PDF margin crop.
 *
 * Cropping is DISPLAY ONLY: the file is untouched and no position changes. The page is always rendered at full size
 * (`.bs-page`: canvas, text layer, highlight, search and region layers); cropping narrows the visible area by shifting this
 * full page in the opposite direction inside a "window" (`.bs-page-crop`, `overflow: hidden`). So selection →
 * locator, highlight, search hit and region-note coordinates (0..1, the FULL displayed page) are unaffected by cropping;
 * only the rectangle that fits on screen is cropped. The fit-width/fit-page calculation is relative to the cropped box.
 *
 * This module is pure TypeScript (the DOM only in `applyCropWindow`): edge detection, median, sample page selection,
 * geometry and serialization of the book preference (`book_preferences.margins_json`). It does not touch PDF.js.
 */

import type { PageCrop } from '../engine';

export type { PageCrop };

export type CropMode = 'off' | 'auto' | 'manual';

/** Per-book crop setting: mode + edge ratios (also stored while off). */
export interface CropSetting {
  readonly mode: CropMode;
  readonly margins: PageCrop;
}

export const NO_CROP: PageCrop = Object.freeze({ l: 0, t: 0, r: 0, b: 0 });
export const CROP_OFF: CropSetting = Object.freeze({ mode: 'off', margins: NO_CROP });

/** Maximum ratio that can be cropped from a single edge. */
export const CROP_MAX_EDGE = 0.4;
/** Upper bound on the sum of two opposite edges: at least 20% of the page remains on each axis. */
export const CROP_MAX_PAIR = 0.8;
/** A crop below this value counts as "none" (invisible, needs no re-render). */
export const CROP_EPSILON = 0.002;
/** Margin left around the content in automatic crop (ratio of the page). */
export const AUTO_CROP_PAD = 0.012;
/** Maximum number of pages automatic crop will sample. */
export const AUTO_CROP_SAMPLES = 9;
/** Sample pages are chosen only from the first this-many pages of the document (outside cover/table of contents). */
export const AUTO_CROP_SPAN = 40;
/** Thumbnail width in edge detection (CSS px); 160 px is sharp enough and cheap. */
export const AUTO_CROP_THUMB_WIDTH = 200;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function safeEdge(value: number): number {
  return Number.isFinite(value) ? clamp(value, 0, CROP_MAX_EDGE) : 0;
}

/** Limits edges; the sum of two opposite edges does not exceed `CROP_MAX_PAIR` (reduced proportionally). */
export function clampCrop(crop: PageCrop): PageCrop {
  let { l, r, t, b } = {
    l: safeEdge(crop.l),
    r: safeEdge(crop.r),
    t: safeEdge(crop.t),
    b: safeEdge(crop.b),
  };
  if (l + r > CROP_MAX_PAIR) {
    const k = CROP_MAX_PAIR / (l + r);
    l *= k;
    r *= k;
  }
  if (t + b > CROP_MAX_PAIR) {
    const k = CROP_MAX_PAIR / (t + b);
    t *= k;
    b *= k;
  }
  return { l, t, r, b };
}

/** Does the crop make a visible difference? */
export function isCropActive(crop: PageCrop | null | undefined): crop is PageCrop {
  if (crop === null || crop === undefined) return false;
  const c = clampCrop(crop);
  return c.l + c.r + c.t + c.b >= CROP_EPSILON;
}

/** The effective crop (clamped) or `null`. */
export function effectiveCrop(crop: PageCrop | null | undefined): PageCrop | null {
  return isCropActive(crop) ? clampCrop(crop) : null;
}

/** Ratio of the visible part to the full page (on each axis). */
export function keptFraction(crop: PageCrop | null | undefined): { w: number; h: number } {
  const c = effectiveCrop(crop);
  return c === null ? { w: 1, h: 1 } : { w: 1 - c.l - c.r, h: 1 - c.t - c.b };
}

export interface BoxSize {
  width: number;
  height: number;
}

/** Cropped (visible) size from the full page size. */
export function croppedSize(size: BoxSize, crop: PageCrop | null | undefined): BoxSize {
  const kept = keptFraction(crop);
  return { width: size.width * kept.w, height: size.height * kept.h };
}

/** Full page size from the cropped size (the inverse of `croppedSize`). */
export function uncroppedSize(size: BoxSize, crop: PageCrop | null | undefined): BoxSize {
  const kept = keptFraction(crop);
  return { width: size.width / kept.w, height: size.height / kept.h };
}

/** Stable key for the re-render decision: an empty string if there is no crop. */
export function cropKey(crop: PageCrop | null | undefined): string {
  const c = effectiveCrop(crop);
  if (c === null) return '';
  return [c.l, c.t, c.r, c.b].map((value) => value.toFixed(4)).join(',');
}

/** Are two crops the same (no re-render needed)? */
export function sameCrop(a: PageCrop | null | undefined, b: PageCrop | null | undefined): boolean {
  return cropKey(a) === cropKey(b);
}

/**
 * Geometry of the crop window (CSS px): the visible window and the offset of the full page inside the window.
 * The full page (`pageWidth` × `pageHeight`) is shifted from the top-left by `(-l·W, -t·H)`.
 */
export function cropWindowGeometry(
  pageWidth: number,
  pageHeight: number,
  crop: PageCrop,
): { width: number; height: number; left: number; top: number } {
  const c = clampCrop(crop);
  return {
    width: pageWidth * (1 - c.l - c.r),
    height: pageHeight * (1 - c.t - c.b),
    left: -c.l * pageWidth,
    top: -c.t * pageHeight,
  };
}

/**
 * Wraps the full page container (`.bs-page`) in a crop window and returns the window (this is the element to append to the host).
 * The container size does NOT change; only the window narrows and the container shifts in the opposite direction. So every layer inside the container and
 * the container's `getBoundingClientRect()` stay in full-page coordinates.
 */
export function applyCropWindow(
  container: HTMLElement,
  pageWidth: number,
  pageHeight: number,
  crop: PageCrop,
): HTMLDivElement {
  const geometry = cropWindowGeometry(pageWidth, pageHeight, crop);
  const frame = document.createElement('div');
  frame.className = 'bs-page-crop';
  frame.dataset.bsCrop = cropKey(crop);
  frame.style.width = `${geometry.width}px`;
  frame.style.height = `${geometry.height}px`;
  container.style.position = 'absolute';
  container.style.left = `${geometry.left}px`;
  container.style.top = `${geometry.top}px`;
  frame.append(container);
  return frame;
}

// ---------------------------------------------------------------- automatic edge detection

export interface DetectOptions {
  /** A pixel that differs from the background by at least this much (0..255) counts as "ink". */
  readonly threshold?: number;
  /** Minimum number of ink pixels for a row/column to count as content. */
  readonly minInk?: number;
  /** Margin left around the content (ratio of the page). */
  readonly pad?: number;
}

/**
 * Finds a page's margins from its RGBA pixels: the background is the most frequent brightness bucket, pixels that differ
 * noticeably from it are ink; returns the ratio from the first/last inked row and column to the edges (margin subtracted).
 * `null` if the page is blank (no ink).
 */
export function detectContentMargins(
  rgba: ArrayLike<number>,
  width: number,
  height: number,
  options: DetectOptions = {},
): PageCrop | null {
  const w = Math.floor(width);
  const h = Math.floor(height);
  if (!(w > 1) || !(h > 1) || rgba.length < w * h * 4) return null;
  const threshold = options.threshold ?? 48;
  const minInk = options.minInk ?? 2;
  const pad = options.pad ?? AUTO_CROP_PAD;

  const luma = new Uint8Array(w * h);
  const buckets = new Uint32Array(32);
  for (let i = 0; i < w * h; i += 1) {
    const o = i * 4;
    const alpha = (rgba[o + 3] ?? 255) / 255;
    // A transparent pixel is evaluated on a white background (an empty canvas does not count as "content").
    const y =
      (0.299 * (rgba[o] ?? 0) + 0.587 * (rgba[o + 1] ?? 0) + 0.114 * (rgba[o + 2] ?? 0)) * alpha +
      255 * (1 - alpha);
    const value = Math.round(y);
    luma[i] = value;
    const bucket = value >> 3;
    buckets[bucket] = (buckets[bucket] ?? 0) + 1;
  }
  let modeBucket = 0;
  for (let k = 1; k < buckets.length; k += 1) {
    if ((buckets[k] ?? 0) > (buckets[modeBucket] ?? 0)) modeBucket = k;
  }
  const background = modeBucket * 8 + 4;

  const rows = new Uint32Array(h);
  const cols = new Uint32Array(w);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (Math.abs((luma[y * w + x] ?? background) - background) > threshold) {
        rows[y] = (rows[y] ?? 0) + 1;
        cols[x] = (cols[x] ?? 0) + 1;
      }
    }
  }
  let top = -1;
  let bottom = -1;
  for (let y = 0; y < h; y += 1) {
    if ((rows[y] ?? 0) >= minInk) {
      if (top < 0) top = y;
      bottom = y;
    }
  }
  let left = -1;
  let right = -1;
  for (let x = 0; x < w; x += 1) {
    if ((cols[x] ?? 0) >= minInk) {
      if (left < 0) left = x;
      right = x;
    }
  }
  if (top < 0 || left < 0) return null;
  return clampCrop({
    l: Math.max(0, left / w - pad),
    t: Math.max(0, top / h - pad),
    r: Math.max(0, (w - 1 - right) / w - pad),
    b: Math.max(0, (h - 1 - bottom) / h - pad),
  });
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1
    ? (sorted[mid] ?? 0)
    : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

/** Per-edge median of the page samples; `null` if there are no samples. Outlier pages (full image) do not skew the result. */
export function medianCrop(samples: readonly PageCrop[]): PageCrop | null {
  if (samples.length === 0) return null;
  return clampCrop({
    l: median(samples.map((s) => s.l)),
    t: median(samples.map((s) => s.t)),
    r: median(samples.map((s) => s.r)),
    b: median(samples.map((s) => s.b)),
  });
}

/**
 * Pages automatic crop will sample: all of them in a short document; in a long one nine evenly spaced pages
 * among the first `AUTO_CROP_SPAN` pages excluding cover/table of contents (1-based, ascending, unique).
 */
export function sampleCropPages(pageCount: number): number[] {
  const count = Number.isFinite(pageCount) ? Math.max(0, Math.floor(pageCount)) : 0;
  if (count === 0) return [];
  if (count <= AUTO_CROP_SAMPLES) return Array.from({ length: count }, (_, i) => i + 1);
  const last = Math.min(count, AUTO_CROP_SPAN);
  const span = last - 2;
  const pages = new Set<number>();
  for (let k = 0; k < AUTO_CROP_SAMPLES; k += 1) {
    pages.add(2 + Math.round((k * span) / (AUTO_CROP_SAMPLES - 1)));
  }
  return [...pages].sort((a, b) => a - b);
}

// ---------------------------------------------------------------- book preference (margins_json)

/** `margins_json` schema version; Rust only requires valid JSON, the meaning is here. */
export const CROP_PREF_VERSION = 1;

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** The crop setting's `book_preferences.margins_json` text. */
export function cropToMarginsJson(setting: CropSetting): string {
  const m = clampCrop(setting.margins);
  return JSON.stringify({
    v: CROP_PREF_VERSION,
    crop: { mode: setting.mode, l: round3(m.l), t: round3(m.t), r: round3(m.r), b: round3(m.b) },
  });
}

function isCropMode(value: unknown): value is CropMode {
  return value === 'off' || value === 'auto' || value === 'manual';
}

/** Setting from the `margins_json` text; `null` (no crop) if absent/corrupt/unknown version. */
export function cropFromMarginsJson(json: string | null | undefined): CropSetting | null {
  if (json === null || json === undefined || json === '') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const record = parsed as { v?: unknown; crop?: unknown };
  if (record.v !== CROP_PREF_VERSION) return null;
  const crop = record.crop;
  if (typeof crop !== 'object' || crop === null) return null;
  const c = crop as Record<string, unknown>;
  if (!isCropMode(c['mode'])) return null;
  const edge = (key: string): number => {
    const value = c[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
  };
  return {
    mode: c['mode'],
    margins: clampCrop({ l: edge('l'), t: edge('t'), r: edge('r'), b: edge('b') }),
  };
}

/** The effective crop to apply for the setting: `null` if off. */
export function activeCrop(setting: CropSetting | null | undefined): PageCrop | null {
  if (setting === null || setting === undefined || setting.mode === 'off') return null;
  return effectiveCrop(setting.margins);
}
