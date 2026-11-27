/**
 * Reading-position anchor: when the container is resized on the single-page surface and the page
 * moves to a new scale (side panel open/close, window size), the scroll position is kept
 * relative to the scroll RANGE: `scrollTop / (scrollHeight − visible height)`.
 *
 * Why not absolute `scrollTop`: when the page shrinks the maximum scroll value drops, the absolute
 * value clamps to it and does not return to the old place on the way back (position jump; real exe, PDF
 * fit width, 900×640: 366 → 92 → 242). Why not the visible center point: in the lower half-screen
 * of the page the center point falls outside the page, and clamping loses information again.
 * With the range ratio the most common reading positions (page top = 0, page end = 1) come back
 * exactly on open/close; in between it shifts proportionally.
 *
 * The visible height/width is measured INDEPENDENT of the scrollbar (box size − border):
 * at the moment of resize a page at the old width opens a temporary horizontal bar in the narrowing container,
 * `clientHeight` shrinks by a bar thickness (≈10 px), the range grows by that much and the ratio
 * drifts by up to 1% (real exe: PDF 366.4 → 357.6; CBZ 796.8 → 788.8).
 */

export interface ReadingAnchor {
  /** Ratio in the horizontal scroll range (`null` if there is no range). */
  rx: number | null;
  /** Ratio in the vertical scroll range (`null` if there is no range). */
  ry: number | null;
}

/** Visible size without a bar: box size − border; if there is no measurement (jsdom) the `client` value. */
function viewSize(host: HTMLElement, axis: 'x' | 'y'): number {
  const client = axis === 'x' ? host.clientWidth : host.clientHeight;
  const box = host.getBoundingClientRect();
  const outer = axis === 'x' ? box.width : box.height;
  const style = getComputedStyle(host);
  const border =
    axis === 'x'
      ? (Number.parseFloat(style.borderLeftWidth) || 0) +
        (Number.parseFloat(style.borderRightWidth) || 0)
      : (Number.parseFloat(style.borderTopWidth) || 0) +
        (Number.parseFloat(style.borderBottomWidth) || 0);
  return Math.max(client, outer - border);
}

function scrollRange(host: HTMLElement, axis: 'x' | 'y'): number {
  const total = axis === 'x' ? host.scrollWidth : host.scrollHeight;
  return Math.max(0, total - viewSize(host, axis));
}

function ratio(position: number, available: number): number | null {
  return available > 1 ? Math.min(1, Math.max(0, position / available)) : null;
}

/** Position ratio of the scroll container; that axis is `null` if the container cannot scroll. */
export function measureReadingAnchor(host: HTMLElement): ReadingAnchor {
  return {
    rx: ratio(host.scrollLeft, scrollRange(host, 'x')),
    ry: ratio(host.scrollTop, scrollRange(host, 'y')),
  };
}

/** Applies the ratio to the container's CURRENT scroll range (does not touch an axis with no range). */
export function restoreReadingAnchor(host: HTMLElement, anchor: ReadingAnchor): void {
  const horizontal = scrollRange(host, 'x');
  const vertical = scrollRange(host, 'y');
  if (anchor.rx !== null && horizontal > 1) host.scrollLeft = anchor.rx * horizontal;
  if (anchor.ry !== null && vertical > 1) host.scrollTop = anchor.ry * vertical;
}
