/**
 * Reader keyboard scroll step (↑/↓ page scrolling).
 *
 * A pure computation: ~14% of the visible area, at least 50 CSS px. In single/spread mode
 * `.bs-rd-page-host`, in continuous mode the `ContinuousView` container uses the same computation.
 * Applying the scroll is tied to the DOM but the decision (is there overflow, are we at the edge)
 * is kept pure here; when `prefers-reduced-motion` is on the behavior is `auto`.
 */

/** Scroll step ratio of the visible area (~14%; previously 0.11). */
export const SCROLL_STEP_RATIO = 0.14;
/** Smallest readable step even in a small window (CSS px). */
export const SCROLL_STEP_MIN_PX = 50;
/** Sub-pixel rounding allowance in overflow/edge comparisons. */
const EDGE_SLACK_PX = 1;

export type ReaderScrollBehavior = 'auto' | 'smooth';

/**
 * Scroll step (CSS px): 14% of the visible area, at least 50 px.
 * With an invalid/unmeasurable height the smallest step is returned.
 */
export function readerScrollStep(viewportSize: number): number {
  const size = Number.isFinite(viewportSize) && viewportSize > 0 ? viewportSize : 0;
  return Math.max(SCROLL_STEP_MIN_PX, Math.round(size * SCROLL_STEP_RATIO));
}

/** With the motion restriction on there is no smooth scrolling: the browser scrolls instantly. */
export function readerScrollBehavior(reducedMotion: boolean): ReaderScrollBehavior {
  return reducedMotion ? 'auto' : 'smooth';
}

/** If `matchMedia` is absent (jsdom/a surface without CSS) the motion restriction is ignored. */
export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** The smallest scroll-container surface needed in tests and non-DOM calls. */
export interface ScrollableHost {
  scrollTop: number;
  scrollLeft: number;
  scrollHeight: number;
  clientHeight: number;
  scrollWidth: number;
  clientWidth: number;
  scrollTo?: (options: ScrollToOptions) => void;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function applyScroll(
  host: ScrollableHost,
  axis: 'scrollTop' | 'scrollLeft',
  value: number,
  behavior: ReaderScrollBehavior,
): void {
  if (behavior === 'auto' || typeof host.scrollTo !== 'function') {
    host[axis] = value;
    return;
  }
  host.scrollTo(axis === 'scrollTop' ? { top: value, behavior } : { left: value, behavior });
}

/** Can the content scroll vertically (without overflow an arrow key has no effect). */
export function canScrollVertically(host: ScrollableHost): boolean {
  return host.scrollHeight > host.clientHeight + EDGE_SLACK_PX;
}

/** Can the content scroll horizontally (a zoomed page). */
export function canScrollHorizontally(host: ScrollableHost): boolean {
  return host.scrollWidth > host.clientWidth + EDGE_SLACK_PX;
}

/**
 * Scrolls the container one step vertically (NO overflow precondition). In the continuous-mode virtual
 * layout scrolling is always possible; if the measurement does not exist yet (jsdom/0 height)
 * the step is still applied. Returns `false` when it stays at the edge.
 */
export function scrollHostByStep(
  host: ScrollableHost,
  direction: 1 | -1,
  behavior: ReaderScrollBehavior,
): boolean {
  const step = readerScrollStep(host.clientHeight);
  const max = host.scrollHeight - host.clientHeight;
  const raw = host.scrollTop + direction * step;
  const next = max > EDGE_SLACK_PX ? clamp(raw, 0, max) : raw;
  if (Math.abs(next - host.scrollTop) < EDGE_SLACK_PX) return false;
  applyScroll(host, 'scrollTop', next, behavior);
  return true;
}

/**
 * Scrolls the container one step vertically. Returns `false` if there is no overflow or it is at the edge;
 * the caller does not turn the page in this case (the rule that ↑/↓ does not turn the page).
 */
export function scrollHostVertically(
  host: ScrollableHost,
  direction: 1 | -1,
  behavior: ReaderScrollBehavior,
): boolean {
  if (!canScrollVertically(host)) return false;
  return scrollHostByStep(host, direction, behavior);
}

/**
 * Scrolls the single/spread page container horizontally (a zoomed page). Returns `false` if there is no overflow
 * or the edge was reached in the arrow direction: the caller turns the page.
 */
export function panHostHorizontally(
  host: ScrollableHost,
  direction: 1 | -1,
  behavior: ReaderScrollBehavior,
): boolean {
  if (!canScrollHorizontally(host)) return false;
  const max = host.scrollWidth - host.clientWidth;
  const step = readerScrollStep(host.clientWidth);
  const next = clamp(host.scrollLeft + direction * step, 0, max);
  if (Math.abs(next - host.scrollLeft) < EDGE_SLACK_PX) return false;
  applyScroll(host, 'scrollLeft', next, behavior);
  return true;
}
