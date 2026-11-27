/**
 * "Fit page" size box.
 *
 * Fitting must be done against the scroll container's **content** box:
 * - `clientWidth`/`clientHeight` include the padding area; if the page
 *   is scaled as large as the padding, a 1–2 pixel overflow and
 *   a vertical scrollbar appear in fit-page. So padding is subtracted.
 * - Browser measurements and the PDF.js viewport are fractional; a page that sits exactly at the
 *   boundary can overflow by a pixel when rounded. So the box is
 *   reduced to an integer and a one CSS pixel safety margin is left. So in fit-page
 *   the content height never exceeds the container height.
 *
 * For an unmeasurable container (jsdom, a view not yet laid out) the viewport
 * dimensions are used; these are also reduced with the same safety margin.
 */

/** Safety margin left against rounding overflow (CSS px). */
export const FIT_EDGE_GUARD = 1;

export interface FitBoxSize {
  width: number;
  height: number;
}

/** Converts a CSS length to a px number; an invalid/empty value is 0. */
function px(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * The scroll container's fit box. If there is no container/it cannot be measured the `fallback`
 * dimensions are used. The returned width and height are at least 1 CSS px.
 */
/**
 * Is a scroll gutter needed? A stable gutter is reserved only if the content really exceeds the
 * container (a hidden 10 px gutter does not remain on a fitted page) and
 * the page is exactly centered horizontally.
 */
export function contentOverflowsViewport(content: FitBoxSize, viewport: FitBoxSize): boolean {
  return (
    content.width > viewport.width + FIT_EDGE_GUARD ||
    content.height > viewport.height + FIT_EDGE_GUARD
  );
}

/**
 * Continuous-scroll column width (CSS px): the integer equivalent of the measured `clientWidth`, with one pixel of safety.
 *
 * `clientWidth` is ROUNDED to the nearest integer: a fractional container (at 200% if the scrollbar is 10.8 px the real content is
 * 637.2 px; `clientWidth` 638) makes a page strip laid out with this value overflow by 0.8 px and a single (horizontal)
 * scrollbar appears. Since the rounding error is at most 0.5 px, a 1 px safety margin zeroes the horizontal overflow exactly in "fit width" and
 * "fit page" modes. When the user zooms deliberately
 * (zoom > 1) the column width grows with the multiplier anyway and horizontal scrolling is free.
 */
export function fitColumnWidth(clientWidth: number): number {
  return Math.max(1, Math.floor(clientWidth) - FIT_EDGE_GUARD);
}

/**
 * Left edge of the page box (CSS px): a page narrower than the column ("fit page", zoom < 1) is centered
 * horizontally in the container; a page wider than or equal to the column (fit width, zoomed) is left-aligned and horizontal
 * scrolling is free. `columnWidth` = the `fitColumnWidth` output; the container's real width is larger by the safety margin.
 * Returns an integer (a half pixel blurs the page edge). If given `margin` is the desk edge margin.
 */
export function pageLeftOffset(columnWidth: number, pageWidth: number, margin = 0): number {
  // Desk edge margin (`margin`): the content box is at least page + two margins wide; a small page is centered,
  // a large (zoomed) page is left-aligned by `margin` and an equal margin remains on both sides.
  const content = Math.max(columnWidth + FIT_EDGE_GUARD, pageWidth + 2 * margin);
  return Math.max(0, Math.floor((content - pageWidth) / 2));
}

export function fitViewportSize(host: HTMLElement | null, fallback: FitBoxSize): FitBoxSize {
  let width = fallback.width;
  let height = fallback.height;
  if (host !== null && host.clientWidth > 0 && host.clientHeight > 0) {
    const style = getComputedStyle(host);
    width = host.clientWidth - px(style.paddingLeft) - px(style.paddingRight);
    height = host.clientHeight - px(style.paddingTop) - px(style.paddingBottom);
  }
  return {
    width: Math.max(1, Math.floor(width) - FIT_EDGE_GUARD),
    height: Math.max(1, Math.floor(height) - FIT_EDGE_GUARD),
  };
}
