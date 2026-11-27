/**
 * Comic (CBZ/CBR) region-note locator ("Region"):
 *
 *   `{ v: 1, type: 'comic', page, page_size?: { w, h }, page_entry?, region: { x, y, w, h } }`
 *
 * `region` is the page image's 0..1 normalized rectangle (in the displayed orientation; a drawing that spills over two pages in a spread or
 * a webtoon becomes a separate region note per page, clipped to a single page). `page_size`
 * is the source image's **pixel** size (engine unit is 0.75 point/pixel, `POINTS_PER_PIXEL`). Comics have no
 * text selection: `quote` and `segments` are not written (Rust `validate_locator_json`). `page_entry` (the image name
 * in the archive) is optional; it is not written because the engine does not yet expose the archive entry name.
 */

import type { Rect } from '../engine';
import { fitRegion, type PageGeometry } from '../region';

/**
 * Image pixel → page point ratio (same as `engine.ts` `POINTS_PER_PIXEL`; repeated here because the engine module pulls in CSS,
 * `region.test.ts` checks that they are equal).
 */
export const REGION_POINTS_PER_PIXEL = 0.75;

/** `pageSize` is in engine units (points); the locator wants image pixels. If unknown the field is not written. */
function pixelSize(geometry: PageGeometry | undefined): { w: number; h: number } | undefined {
  const size = geometry?.pageSize;
  if (size === undefined || !(size.w > 0) || !(size.h > 0)) return undefined;
  return {
    w: Math.round(size.w / REGION_POINTS_PER_PIXEL),
    h: Math.round(size.h / REGION_POINTS_PER_PIXEL),
  };
}

/** `locator_json` text of a comic region note. The rectangle is clamped to the page. */
export function comicRegionLocatorJson(page: number, rect: Rect, geometry?: PageGeometry): string {
  const size = pixelSize(geometry);
  return JSON.stringify({
    v: 1,
    type: 'comic',
    page,
    ...(size === undefined ? {} : { page_size: size }),
    region: fitRegion(rect),
  });
}
