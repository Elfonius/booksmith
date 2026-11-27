/**
 * PDF locator schema and its pure helpers.
 *
 * This is the half of the selection -> locator -> rectangle chain that knows nothing about the DOM or PDF.js;
 * `engine.test.ts` exercises this file in a Node environment.
 *
 * Locator rules:
 * - Every locator carries `v: 1`; `page` is **1-based** (same as PDF.js `pageNumber`).
 * - `rects` are **normalized 0..1** to the page size, top-left origin, y down.
 * - `page_size` is the unrotated page size (the PDF.js scale-1 viewport = PDF units).
 * - `quote` + `prefix`/`suffix` (32 characters each) are for anchor repair.
 * - Rectangles live in **unrotated** page space (the page's `/Rotate` is not
 *   applied; `page_size` is also the unrotated size). `rotation` is only for diagnostics/
 *   validation: the boxes are independent of rotation, and the on-screen rotation is supplied at draw time
 *   via `displayRotation`.
 */

/** In the same unit as `page_size` (unrotated page space), or a normalized rectangle. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PdfLocatorSegment {
  /** 1-based physical page. */
  page: number;
  /** Rectangles normalized to 0..1. */
  rects: Rect[];
}

/** PDF locator. In a multi-page selection each page is one segment. */
export interface PdfLocator {
  v: 1;
  type: 'pdf';
  /** 1-based physical page. */
  page: number;
  /** PDF.js `getPageLabels()` label; null if absent. */
  page_label: string | null;
  /**
   * Unrotated page size (PDF units). The Rust export schema treats this field as
   * optional (`export.rs` `validate_page_size`); if it is missing the locator
   * cannot be positioned (like a page-level text note) but is still valid.
   */
  page_size?: { w: number; h: number };
  /**
   * Display rotation at the time of selection (0/90/180/270, clockwise). For diagnostics only;
   * `segments` are always in the unrotated system.
   */
  rotation: number;
  /**
   * Selection rectangles. The Rust export schema treats this field as optional
   * (`export.rs` `validate_segments`); if absent there is no box to draw and the
   * highlight stays visible as "could not be positioned".
   */
  segments?: PdfLocatorSegment[];
  quote: string;
  /** Up to 32 characters before `quote`. */
  prefix: string;
  /** Up to 32 characters after `quote`. */
  suffix: string;
}

/** Anchor repair context: the length of `prefix`/`suffix`. */
export const CONTEXT_CHARS = 32;

/**
 * Engine-independent form of a PDF.js text content item. `TextMarkedContent`
 * items have no `str` field; they are skipped (PDF.js `TextLayer` skips them too). `type`/`id`
 * exist only for structural compatibility with the PDF.js type and are never read.
 */
export interface PageTextItem {
  str?: string;
  hasEOL?: boolean;
  type?: string;
  id?: string;
}

/** A slice of one item in the page text; the [start, end) range within `text`. */
export interface TextSlice {
  str: string;
  start: number;
  end: number;
  /** Whether a line break follows the item (`\n` is appended to the text). */
  hasEOL: boolean;
}

/**
 * Joins the text items into a single page text and gives each item's offset.
 *
 * This is raw text: `hasEOL` -> `\n`; there is **no** hyphen joining, whitespace trimming or
 * reflow. Search (`pageText()` + `fold()`) and `prefix`/`suffix`
 * are fed from this single definition; `TextLayer.textDivs[i]` and `slices[i]` are in the same order
 * (one div per `str` item; empty items get no div but stay in the array).
 */
export function layoutTextItems(items: readonly PageTextItem[]): {
  text: string;
  slices: TextSlice[];
} {
  let text = '';
  const slices: TextSlice[] = [];
  for (const item of items) {
    if (typeof item.str !== 'string') continue;
    const start = text.length;
    text += item.str;
    slices.push({ str: item.str, start, end: text.length, hasEOL: item.hasEOL === true });
    if (item.hasEOL === true) text += '\n';
  }
  return { text, slices };
}

/** Page text: the text half of the `layoutTextItems` output (`pageText()`). */
export function pageTextFromItems(items: readonly PageTextItem[]): string {
  return layoutTextItems(items).text;
}

/** The part of a character range in the page text that falls within a single item slice. */
export interface SliceRange {
  /** Index into the `slices` array (same order as the text layer divs). */
  slice: number;
  /** UTF-16 start within the item's `str` (inclusive). */
  start: number;
  /** UTF-16 end within the item's `str` (exclusive). */
  end: number;
}

/**
 * Splits the `[startChar, endChar)` range of the page text into item slices —
 * the pure half of mapping a search hit to a text layer range.
 *
 * Rules:
 * - The range is split to the extent it intersects slices (multi-line hit).
 * - The `\n` added by `hasEOL` belongs to no slice; that part is skipped.
 * - Empty items (`str === ""`) are skipped; a Range cannot be built on an empty `str`.
 * - Invalid/non-finite offsets and an empty range return `[]`; local offsets are clamped
 *   to the `str` bounds (corrupt input does not blow up).
 */
export function sliceRangesForCharRange(
  slices: readonly TextSlice[],
  startChar: number,
  endChar: number,
): SliceRange[] {
  if (!Number.isFinite(startChar) || !Number.isFinite(endChar)) return [];
  const from = Math.trunc(startChar);
  const to = Math.trunc(endChar);
  if (to <= from) return [];
  const ranges: SliceRange[] = [];
  for (let index = 0; index < slices.length; index += 1) {
    const slice = slices[index];
    if (slice === undefined || slice.str.length === 0) continue;
    if (slice.end <= from || slice.start >= to) continue;
    const start = Math.max(from, slice.start) - slice.start;
    const end = Math.min(to, slice.end) - slice.start;
    if (end > start) ranges.push({ slice: index, start, end });
  }
  return ranges;
}

/**
 * Returns the 32 characters before/after the selection. Offsets are clamped to the range
 * (corrupt input does not blow up); a negative `n` counts as 0.
 */
export function contextAround(
  text: string,
  start: number,
  end: number,
  n: number = CONTEXT_CHARS,
): { prefix: string; suffix: string } {
  const length = text.length;
  const from = clampInt(start, 0, length);
  const to = clampInt(end, from, length);
  const span = Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0;
  return {
    prefix: text.slice(Math.max(0, from - span), from),
    suffix: text.slice(to, Math.min(length, to + span)),
  };
}

/**
 * Normalizes a rectangle in page space (CSS px, at the given scale) to 0..1.
 * The part that falls outside the page is clipped; a rectangle with no area left after clipping (or
 * containing an invalid number) returns `null`.
 */
export function normalizeRect(rect: Rect, pageWidth: number, pageHeight: number): Rect | null {
  if (!isFiniteRect(rect)) return null;
  if (!isPositiveFinite(pageWidth) || !isPositiveFinite(pageHeight)) return null;
  const x0 = clamp01(rect.x / pageWidth);
  const x1 = clamp01((rect.x + rect.w) / pageWidth);
  const y0 = clamp01(rect.y / pageHeight);
  const y1 = clamp01((rect.y + rect.h) / pageHeight);
  if (!(x1 > x0) || !(y1 > y0)) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Clamps an already 0..1 rectangle to the safe range (untrusted import). */
export function clampUnitRect(rect: Rect): Rect | null {
  if (!isFiniteRect(rect)) return null;
  const x0 = clamp01(rect.x);
  const x1 = clamp01(rect.x + rect.w);
  const y0 = clamp01(rect.y);
  const y1 = clamp01(rect.y + rect.h);
  if (!(x1 > x0) || !(y1 > y0)) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Reduces a rotation to 0/90/180/270; `null` for a non-finite value or one that is not a multiple of 90. */
export function quarterTurns(rotation: number): 0 | 90 | 180 | 270 | null {
  if (!Number.isFinite(rotation)) return null;
  const turn = ((rotation % 360) + 360) % 360;
  return turn === 0 || turn === 90 || turn === 180 || turn === 270 ? turn : null;
}

/** Displayed page size: at 90/270 the aspect ratio of the unrotated size is swapped. */
export function displayPageSize(
  size: { w: number; h: number },
  rotation: number,
): { w: number; h: number } {
  const turn = quarterTurns(rotation);
  return turn === 90 || turn === 270 ? { w: size.h, h: size.w } : { w: size.w, h: size.h };
}

type UnitPoint = (x: number, y: number) => [number, number];

/**
 * Displayed (rotated clockwise by `rotation`) 0..1 coordinate -> unrotated page 0..1.
 * Both have a top-left origin, y down.
 *
 * Why not `viewport.convertToPdfPoint`: these tables are the equivalent of the PDF.js `PageViewport`
 * matrix (pdfjs-dist 6.4.299) and are independent of the viewBox origin
 * (the origin cancels out in 0..1 space); `PageViewport` is not exported from the package and
 * this file is a pure layer tested in Node without PDF.js, so the matrix is rewritten here.
 * Equivalence is checked to ±1 px in `selection.test.ts` against an exact copy of the real matrix
 * (with zero and non-zero viewBox origins).
 */
const DISPLAY_TO_PAGE: Record<90 | 180 | 270, UnitPoint> = {
  90: (a, b) => [b, 1 - a],
  180: (a, b) => [1 - a, 1 - b],
  270: (a, b) => [1 - b, a],
};

/** Unrotated page 0..1 coordinate -> display 0..1 (the inverse of `DISPLAY_TO_PAGE`). */
const PAGE_TO_DISPLAY: Record<90 | 180 | 270, UnitPoint> = {
  90: (u, v) => [1 - v, u],
  180: (u, v) => [1 - u, 1 - v],
  270: (u, v) => [v, 1 - u],
};

/** Transforms two corners and takes the bounding box (at right-angle multiples a box stays a box). */
function mapUnitRect(rect: Rect, rotation: number, table: Record<90 | 180 | 270, UnitPoint>): Rect {
  const turn = quarterTurns(rotation);
  if (turn === null) {
    throw new RangeError('pdf locator: rotation must be a multiple of 90 degrees.');
  }
  if (turn === 0) return { ...rect };
  const map = table[turn];
  const [x1, y1] = map(rect.x, rect.y);
  const [x2, y2] = map(rect.x + rect.w, rect.y + rect.h);
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) };
}

/** Converts a 0..1 rectangle in display space to unrotated page space (selection -> locator). */
export function displayUnitRectToPage(rect: Rect, rotation: number): Rect {
  return mapUnitRect(rect, rotation, DISPLAY_TO_PAGE);
}

/** Converts a 0..1 rectangle in unrotated page space to display space (locator -> screen). */
export function pageUnitRectToDisplay(rect: Rect, rotation: number): Rect {
  return mapUnitRect(rect, rotation, PAGE_TO_DISPLAY);
}

/**
 * Does the locator have a drawable box? Because the Rust export schema treats `page_size` and
 * `segments` as optional, a missing field means "could not be positioned"
 * rather than "corrupt locator": the highlight stays visible in the list/note,
 * and no box is drawn on the page. An invalid rotation (not a multiple of 90) is also unpositioned;
 * `locatorToRects` already reports that with an empty array or a `RangeError`.
 */
export function isPdfLocatorPositioned(locator: PdfLocator): boolean {
  const size = locator.page_size;
  if (
    size === undefined ||
    !Number.isFinite(size.w) ||
    !Number.isFinite(size.h) ||
    !(size.w > 0) ||
    !(size.h > 0)
  ) {
    return false;
  }
  if (quarterTurns(locator.rotation) === null) return false;
  if (!Array.isArray(locator.segments)) return false;
  return locator.segments.some(
    (segment) =>
      segment.page === locator.page && Array.isArray(segment.rects) && segment.rects.length > 0,
  );
}

/** The box to merge and its own text direction (on screen; independent of page rotation). */
export interface LineRect {
  /** 0..1 box in display space. */
  rect: Rect;
  /** Whether the text is vertical (`true`) or horizontal (`false`) on screen; `null` if it cannot be determined. */
  vertical: boolean | null;
}

/**
 * Merge thresholds (display space, relative to the small box's cross-line thickness).
 *
 * - `LINE_MIN_CROSS_OVERLAP = 0.6`: for two boxes to count as being on the same line, their overlap
 *   on the thickness axis must be at least 60% of the small box. Boxes of different
 *   font size/superscripts on the same line pass; side-by-side but shifted lines do not.
 * - `LINE_MAX_GAP = 0.4`: the gap along the line axis is at most 0.4 of the small
 *   box's thickness. A word space is typically ~0.25 em and a line box
 *   ~1.0-1.2 em, so the ratio stays at ≈0.2-0.25 (merges); two table cells or a
 *   column gap are ≥ ~0.6 and stay separate. 0.4 is a conservative value between the two;
 *   a justified wide-spaced line merges, cells do not.
 */
export const LINE_MIN_CROSS_OVERLAP = 0.6;
export const LINE_MAX_GAP = 0.4;

/**
 * Merges adjacent rectangles on the same line into a single box (display space,
 * 0..1). The line axis comes from **each box's own text direction**, not from the page's
 * `/Rotate`: vertical text on a /Rotate 0 page or horizontal text on a /Rotate 90 page
 * merges on the correct axis. Two boxes merge only if they share the same known direction;
 * a box of unknown direction (`null`) never merges (safe side). The merge
 * criteria are `LINE_MIN_CROSS_OVERLAP` and `LINE_MAX_GAP`. The input is not mutated; the output
 * order preserves the input's first-appearance order.
 */
export function mergeLineRects(items: readonly LineRect[]): Rect[] {
  const out: LineRect[] = items.map((item) => ({
    rect: { ...item.rect },
    vertical: item.vertical,
  }));
  for (let i = 0; i < out.length; i += 1) {
    let j = i + 1;
    while (j < out.length) {
      const first = out[i] as LineRect;
      const second = out[j] as LineRect;
      if (sameLine(first, second)) {
        first.rect = unionRect(first.rect, second.rect);
        out.splice(j, 1);
        j = i + 1; // the grown box is retried against earlier candidates
      } else {
        j += 1;
      }
    }
  }
  return out.map((item) => item.rect);
}

/** The box's line-axis ([start, end]) and cross-line axis ranges. */
function lineAxes(
  rect: Rect,
  vertical: boolean,
): { main: [number, number]; cross: [number, number] } {
  const horizontal: [number, number] = [rect.x, rect.x + rect.w];
  const verticalSpan: [number, number] = [rect.y, rect.y + rect.h];
  return vertical
    ? { main: verticalSpan, cross: horizontal }
    : { main: horizontal, cross: verticalSpan };
}

function sameLine(a: LineRect, b: LineRect): boolean {
  if (a.vertical === null || a.vertical !== b.vertical) return false;
  const axesA = lineAxes(a.rect, a.vertical);
  const axesB = lineAxes(b.rect, b.vertical);
  const smaller = Math.min(axesA.cross[1] - axesA.cross[0], axesB.cross[1] - axesB.cross[0]);
  if (!(smaller > 0)) return false;
  const overlap =
    Math.min(axesA.cross[1], axesB.cross[1]) - Math.max(axesA.cross[0], axesB.cross[0]);
  if (overlap < smaller * LINE_MIN_CROSS_OVERLAP) return false;
  const gap = Math.max(axesA.main[0], axesB.main[0]) - Math.min(axesA.main[1], axesB.main[1]);
  return gap <= smaller * LINE_MAX_GAP;
}

function unionRect(a: Rect, b: Rect): Rect {
  const x0 = Math.min(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const x1 = Math.max(a.x + a.w, b.x + b.w);
  const y1 = Math.max(a.y + a.h, b.y + b.h);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * Converts normalized locator rectangles to CSS pixels:
 * boxes are stored in unrotated page space; they are converted with `displayRotation` (default
 * `locator.rotation`) to the displayed page's rotation, then
 * CSS px = normalized × displayed page size × `scale`. Input outside 0..1 is
 * clamped (import is untrusted input). A rotation that is not a multiple of 90 throws
 * `RangeError` — a wrong box is never silently drawn.
 */
export function locatorToRects(
  locator: PdfLocator,
  scale: number,
  displayRotation?: number,
): Rect[] {
  if (!isPositiveFinite(scale)) {
    throw new RangeError('locatorToRects: scale must be a positive finite number.');
  }
  const rotation = displayRotation ?? (Number.isFinite(locator.rotation) ? locator.rotation : 0);
  if (quarterTurns(rotation) === null) {
    throw new RangeError('locatorToRects: rotation must be a multiple of 90 degrees.');
  }
  const pageWidth = locator.page_size?.w;
  const pageHeight = locator.page_size?.h;
  if (
    pageWidth === undefined ||
    pageHeight === undefined ||
    !isPositiveFinite(pageWidth) ||
    !isPositiveFinite(pageHeight)
  ) {
    return [];
  }
  const { w: width, h: height } = displayPageSize({ w: pageWidth, h: pageHeight }, rotation);
  const segments = Array.isArray(locator.segments) ? locator.segments : [];
  const rects: Rect[] = [];
  for (const segment of segments) {
    if (segment.page !== locator.page || !Array.isArray(segment.rects)) continue;
    for (const raw of segment.rects) {
      const unit = clampUnitRect(raw);
      if (unit === null) continue;
      const shown = pageUnitRectToDisplay(unit, rotation);
      rects.push({
        x: shown.x * width * scale,
        y: shown.y * height * scale,
        w: shown.w * width * scale,
        h: shown.h * height * scale,
      });
    }
  }
  return rects;
}

/**
 * Decodes the `locator_json` text coming from the database into a PDF locator;
 * `null` if the format does not match (note painting path).
 *
 * The store is treated as untrusted input: `v`, `type`, `page` are validated.
 * The Rust export schema treats `page_size` and `segments` as optional
 * (`crates/booksmith-core/src/export.rs` `validate_page_size`/`validate_segments`);
 * TS accepts them the same way. If a field is present its format is validated; if absent
 * the locator is still returned and `isPdfLocatorPositioned` is false. Invalid
 * rectangles are **skipped** (`clampUnitRect`); the locator itself is not discarded.
 * Fields are normalized: a missing `page_label`/`quote`/`prefix`/`suffix` falls to an empty
 * value, a missing `rotation` to 0; the returned object is always a valid
 * `PdfLocator` shape (optional fields are absent only if they really are).
 */
export function parsePdfLocatorJson(json: string): PdfLocator | null {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (raw.v !== 1 || raw.type !== 'pdf') return null;
  const page = raw.page;
  if (typeof page !== 'number' || !Number.isInteger(page) || page < 1) return null;

  let pageSize: { w: number; h: number } | undefined;
  if (raw.page_size !== undefined) {
    const rawSize = raw.page_size;
    if (typeof rawSize !== 'object' || rawSize === null || Array.isArray(rawSize)) return null;
    const size = rawSize as Record<string, unknown>;
    const width = size.w;
    const height = size.h;
    if (typeof width !== 'number' || typeof height !== 'number') return null;
    if (!isPositiveFinite(width) || !isPositiveFinite(height)) return null;
    pageSize = { w: width, h: height };
  }

  let segments: PdfLocatorSegment[] | undefined;
  if (raw.segments !== undefined) {
    if (!Array.isArray(raw.segments)) return null;
    const parsed: PdfLocatorSegment[] = [];
    for (const segment of raw.segments) {
      if (typeof segment !== 'object' || segment === null || Array.isArray(segment)) continue;
      const entry = segment as Record<string, unknown>;
      const segmentPage = entry.page;
      if (typeof segmentPage !== 'number' || !Number.isInteger(segmentPage) || segmentPage < 1) {
        continue;
      }
      if (!Array.isArray(entry.rects)) continue;
      const rects: Rect[] = [];
      for (const rect of entry.rects) {
        if (typeof rect !== 'object' || rect === null || Array.isArray(rect)) continue;
        const candidate = rect as Record<string, unknown>;
        if (
          typeof candidate.x !== 'number' ||
          typeof candidate.y !== 'number' ||
          typeof candidate.w !== 'number' ||
          typeof candidate.h !== 'number'
        ) {
          continue;
        }
        const clamped = clampUnitRect({
          x: candidate.x,
          y: candidate.y,
          w: candidate.w,
          h: candidate.h,
        });
        if (clamped !== null) rects.push(clamped);
      }
      if (rects.length > 0) parsed.push({ page: segmentPage, rects });
    }
    segments = parsed;
  }

  const text = (key: string): string => (typeof raw[key] === 'string' ? (raw[key] as string) : '');
  const rotation =
    typeof raw.rotation === 'number' && Number.isFinite(raw.rotation) ? raw.rotation : 0;
  const locator: PdfLocator = {
    v: 1,
    type: 'pdf',
    page,
    page_label: typeof raw.page_label === 'string' ? raw.page_label : null,
    rotation,
    quote: text('quote'),
    prefix: text('prefix'),
    suffix: text('suffix'),
  };
  if (pageSize !== undefined) locator.page_size = pageSize;
  if (segments !== undefined) locator.segments = segments;
  return locator;
}

/** The read position of a progress locator (page + in-page ratio). */
export interface PdfProgressLocation {
  /** 1-based physical page. */
  page: number;
  /** In-page ratio 0..1; older records lack the field -> 0 (top of page). */
  ratio: number;
}

/**
 * Extracts the page and in-page ratio from a progress locator (resume).
 *
 * A progress locator is minimal (`{v:1,type:'pdf',page}`); continuous mode additionally carries
 * `ratio` (0..1). The `page_size`/`segments` conditions of `parsePdfLocatorJson` are not
 * required here; the rule is the three fields of the same envelope. Rust validation does not
 * touch extra fields (`validate_locator_json` checks only known fields), so
 * `ratio` needs no Rust change. Older records are read without a ratio = top of
 * page; an invalid ratio falls to 0. `null` if the format does not match.
 */
export function progressLocationFromPdfLocatorJson(json: string): PdfProgressLocation | null {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (raw.v !== 1 || raw.type !== 'pdf') return null;
  const page = raw.page;
  if (typeof page !== 'number' || !Number.isInteger(page) || page < 1) return null;
  const ratio =
    typeof raw.ratio === 'number' && Number.isFinite(raw.ratio)
      ? Math.min(1, Math.max(0, raw.ratio))
      : 0;
  return { page, ratio };
}

/** Only the page number from a progress locator (backward-compatible helper). */
export function pageFromPdfLocatorJson(json: string): number | null {
  return progressLocationFromPdfLocatorJson(json)?.page ?? null;
}

/** Are these four finite numbers (NaN/Infinity can appear in untrusted input). */
export function isFiniteRect(rect: Rect): boolean {
  return (
    Number.isFinite(rect.x) &&
    Number.isFinite(rect.y) &&
    Number.isFinite(rect.w) &&
    Number.isFinite(rect.h)
  );
}

function isPositiveFinite(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return Number.NaN;
  return Math.min(Math.max(value, 0), 1);
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(Math.max(Math.trunc(value), min), max);
}
