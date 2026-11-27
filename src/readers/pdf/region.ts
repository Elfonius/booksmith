/**
 * PDF region-note locator ("Region"):
 *
 *   `{ v: 1, type: 'pdf', page, page_size?: { w, h }, rotation?, region: { x, y, w, h } }`
 *
 * `region` is the 0..1 normalized rectangle of the **displayed** page (with the page's own `/Rotate` applied):
 * it is bound to the page box as a percent, so no rotation computation is needed. `page_size` is the unrotated page size
 * (PDF points), `rotation` is the display rotation; both are only for diagnostics (the "check the position"
 * decision if the file changes). There is no text selection: `quote` and `segments` are not written; even on a PDF with a text layer a region
 * can be selected (region when the tool is on, text selection when off).
 */

import type { Rect } from '../engine';
import { fitRegion, type PageGeometry } from '../region';
import { quarterTurns } from './locator';

/** The narrow face of a drawn page needed for a region (`PdfPageView` fits). */
export interface PdfViewGeometrySource {
  readonly scale: number;
  readonly viewport?: {
    readonly width: number;
    readonly height: number;
    readonly rotation: number;
  };
}

/**
 * Page geometry from a drawn PDF page: the displayed viewport is divided by the scale, and if the display rotation is 90/270
 * width/height swap to return to the unrotated size. If there is no information, empty geometry.
 */
export function pdfPageGeometry(view: PdfViewGeometrySource | null | undefined): PageGeometry {
  const viewport = view?.viewport;
  if (view === null || view === undefined || viewport === undefined) return {};
  if (!(view.scale > 0) || !(viewport.width > 0) || !(viewport.height > 0)) return {};
  const turns = quarterTurns(viewport.rotation);
  if (turns === null) return {};
  const shownW = viewport.width / view.scale;
  const shownH = viewport.height / view.scale;
  const swapped = turns === 90 || turns === 270;
  return {
    pageSize: swapped ? { w: shownH, h: shownW } : { w: shownW, h: shownH },
    rotation: turns,
  };
}

/** `locator_json` text of a PDF region note. The rectangle is clamped to the page. */
export function pdfRegionLocatorJson(page: number, rect: Rect, geometry?: PageGeometry): string {
  const size = geometry?.pageSize;
  const hasSize = size !== undefined && size.w > 0 && size.h > 0;
  const rotation = geometry?.rotation;
  const hasRotation = rotation !== undefined && quarterTurns(rotation) !== null;
  return JSON.stringify({
    v: 1,
    type: 'pdf',
    page,
    ...(hasSize ? { page_size: { w: round2(size.w), h: round2(size.h) } } : {}),
    ...(hasRotation ? { rotation } : {}),
    region: fitRegion(rect),
  });
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
