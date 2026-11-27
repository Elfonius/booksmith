/**
 * Spread (two pages side by side) mapping and fit decision.
 *
 * A pure module: it knows nothing about the DOM, PDF.js or React. The rule is like a book and is the same as the North Star
 * prototype (`reader-fixed.js` `spreadRange`):
 * - The cover (page 1) comes alone; then pairs (2,3), (4,5), ….
 * - If the page count is even the last page stays alone (… (n-2,n-1), (n)).
 * - In left-to-right reading the lower number is on the left, in right-to-left (manga) on the right; the cover
 *   and the lone last page face a blank page (book opening).
 * - The position is always the **first** (lower-numbered) page of the pair: the progress record,
 *   bookmark and page box carry this page; the position is not lost whatever the direction.
 * - A window that cannot fit two pages falls to single page on its own (`spreadFits`).
 *
 * Only fixed-page engines (PDF, comics) draw spreads; fluid text
 * engines (EPUB, TXT, MD) have no two-column reflow and the option is disabled.
 */

import type { ReaderKind, ReadingDirection } from './engine';

/** Gutter between two pages, in art pixels (the component multiplies by `--bs-px`). */
export const SPREAD_GAP_ART = 3;

/**
 * Minimum width per page for a spread (CSS pixels): 60% of a Letter page
 * (612 pt). The same design value as `MIN_SPREAD_ZOOM = 0.6` in the prototype;
 * below it text becomes unreadable and the window falls to single page.
 */
export const MIN_SPREAD_PAGE_WIDTH = 367;

/** Engine families that can draw spreads (fixed page). */
export function spreadSupported(kind: ReaderKind): boolean {
  return kind === 'pdf' || kind === 'comic';
}

function clampPage(page: number, count: number): number {
  const rounded = Number.isFinite(page) ? Math.round(page) : 1;
  return Math.min(Math.max(1, rounded), Math.max(1, Math.floor(count)));
}

/** The first (lower-numbered) page of the pair that contains the given page. */
export function spreadStart(page: number, count: number): number {
  const p = clampPage(page, count);
  if (p <= 1) return 1;
  return p % 2 === 0 ? p : p - 1;
}

/** Pages of the pair, in ascending number: the cover and the lone last page are single-element. */
export function spreadPages(start: number, count: number): number[] {
  const first = spreadStart(start, count);
  if (first === 1) return [1];
  const total = Math.max(1, Math.floor(count));
  return first + 1 <= total ? [first, first + 1] : [first];
}

/** First page of the next pair; the same pair if on the last pair. */
export function nextSpreadStart(page: number, count: number): number {
  const pages = spreadPages(page, count);
  const last = pages[pages.length - 1] ?? 1;
  const total = Math.max(1, Math.floor(count));
  return last >= total ? spreadStart(page, count) : last + 1;
}

/** First page of the previous pair; the same pair if on the first pair. */
export function prevSpreadStart(page: number, count: number): number {
  const first = spreadStart(page, count);
  if (first <= 1) return 1;
  return spreadStart(first - 1, count);
}

/** The slots of a pair on screen: left → right. `null` faces a blank page. */
export interface SpreadSlots {
  left: number | null;
  right: number | null;
}

/**
 * Screen layout of the pair. Left to right: (2,3) → left 2, right 3; manga: left 3, right 2.
 * In a single-page pair the page is on the side where that book page sits: the cover on the right
 * (left in manga), the lone last page on the left (right in manga).
 */
export function spreadSlots(
  start: number,
  count: number,
  direction: ReadingDirection = 'ltr',
): SpreadSlots {
  const pages = spreadPages(start, count);
  const rtl = direction === 'rtl';
  const [first, second] = pages;
  if (first === undefined) return { left: null, right: null };
  if (second !== undefined) {
    return rtl ? { left: second, right: first } : { left: first, right: second };
  }
  // Single page: the cover is the front (recto) page, the last page is the back (verso) page.
  const recto = first === 1;
  const onRight = rtl ? !recto : recto;
  return onRight ? { left: null, right: first } : { left: first, right: null };
}

/** Do two pages fit in the visible area including the gutter? */
export function spreadFits(availableWidth: number, gap: number): boolean {
  if (!Number.isFinite(availableWidth) || availableWidth <= 0) return true;
  return (availableWidth - Math.max(0, gap)) / 2 >= MIN_SPREAD_PAGE_WIDTH;
}

/** Fit-box width (CSS pixels) of a single page in a spread. */
export function spreadPageWidth(availableWidth: number, gap: number): number {
  return Math.max(1, Math.floor((availableWidth - Math.max(0, gap)) / 2));
}

/**
 * Is a spread really being drawn? The mode must be `spread`, the engine must support it and the
 * window must fit two pages; otherwise the single-page path runs.
 */
export function spreadActive(
  mode: string,
  kind: ReaderKind,
  availableWidth: number,
  gap: number,
): boolean {
  return mode === 'spread' && spreadSupported(kind) && spreadFits(availableWidth, gap);
}
