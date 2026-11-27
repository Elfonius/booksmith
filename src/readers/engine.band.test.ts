import { describe, expect, it } from 'vitest';

import {
  BAND_STEP,
  MAX_CANVAS_PIXELS,
  bandNeedsRepaint,
  canvasBackingSize,
  planBand,
  visibleRegion,
} from './engine';

/** 100% → 300% → 800% render scale = css × dpr × zoom; if the cap is exceeded a visible band. */
describe('net yakınlaştırma: tuval ölçeği ve görünür dilim (P1.6)', () => {
  const pageW = 612;
  const pageH = 792;
  const fitWidth = 1200 / pageW; // Fit width in a 1200 px column

  it('canvas_backing_is_css_size_times_dpr_times_zoom_below_the_cap', () => {
    for (const dpr of [1, 1.25, 1.5, 2]) {
      for (const zoom of [1, 1.5, 2]) {
        const cssW = pageW * fitWidth * zoom;
        const cssH = pageH * fitWidth * zoom;
        const backing = canvasBackingSize(cssW, cssH, dpr);
        if (Math.floor(cssW * dpr) * Math.floor(cssH * dpr) > MAX_CANVAS_PIXELS) continue;
        expect(backing.width).toBe(Math.floor(cssW * dpr));
        expect(backing.height).toBe(Math.floor(cssH * dpr));
        expect(backing.scaleX).toBe(dpr);
      }
    }
  });

  it('pages_under_the_cap_render_whole_without_a_band', () => {
    expect(planBand(1200, 1553, 1, null)).toBeNull();
    expect(planBand(1200, 1553, 1.25, { top: 100, height: 800 })).toBeNull();
    expect(planBand(1200 * 2, 1553 * 2, 1, null)).toBeNull(); // 200%: 7.4 MP
  });

  it('page_over_the_cap_at_300_percent_gets_a_sharp_band_instead_of_a_stretched_canvas', () => {
    const cssW = 1200 * 3;
    const cssH = 1553 * 3;
    const dpr = 1.25;
    const whole = canvasBackingSize(cssW, cssH, dpr);
    // The whole-page canvas is clamped to the cap: a stretched (blurry) draw.
    expect(whole.scaleX).toBeLessThan(dpr);
    const band = planBand(cssW, cssH, dpr, { top: 2000, height: 700 });
    expect(band).not.toBeNull();
    if (band === null) return;
    const bandBacking = canvasBackingSize(cssW, band.height, dpr);
    // The band stays below the cap and is drawn at FULL dpr resolution (CSS px = device px / dpr).
    expect(bandBacking.width * bandBacking.height).toBeLessThanOrEqual(MAX_CANVAS_PIXELS);
    expect(bandBacking.scaleX).toBe(dpr);
    expect(bandBacking.scaleY).toBe(dpr);
    // Centered on the visible area and the canvas size is exact: width = css × dpr × zoom.
    expect(band.top).toBeLessThanOrEqual(2000);
    expect(band.top + band.height).toBeGreaterThanOrEqual(2700);
    expect(bandBacking.width).toBe(Math.floor(cssW * dpr));
  });

  it('band_height_and_top_snap_to_whole_device_pixels', () => {
    const band = planBand(3600, 4659, 1.25, { top: 1234, height: 700 });
    expect(band).not.toBeNull();
    if (band === null) return;
    expect(band.height % BAND_STEP).toBe(0);
    expect(band.top % BAND_STEP).toBe(0);
    expect(Number.isInteger(band.top * 1.25)).toBe(true);
    expect(Number.isInteger(band.height * 1.25)).toBe(true);
  });

  it('band_is_clamped_to_the_page_and_defaults_to_the_top_without_a_visible_hint', () => {
    const cssW = 4000;
    const cssH = 5000;
    const top = planBand(cssW, cssH, 1, null);
    expect(top?.top).toBe(0);
    const bottom = planBand(cssW, cssH, 1, { top: 4900, height: 100 });
    expect(bottom).not.toBeNull();
    if (top === null || bottom === null) return;
    expect(bottom.top + bottom.height).toBeLessThanOrEqual(cssH);
    expect(bottom.top).toBeGreaterThan(0);
  });

  it('very_wide_pages_still_get_a_valid_band_under_the_cap', () => {
    const band = planBand(12_000, 15_000, 2, { top: 6000, height: 900 });
    expect(band).not.toBeNull();
    if (band === null) return;
    const backing = canvasBackingSize(12_000, band.height, 2);
    expect(backing.width * backing.height).toBeLessThanOrEqual(MAX_CANVAS_PIXELS);
    expect(band.height).toBeGreaterThan(0);
  });

  it('invalid_sizes_plan_no_band', () => {
    expect(planBand(0, 100, 1)).toBeNull();
    expect(planBand(100, Number.NaN, 1)).toBeNull();
    expect(planBand(100, 100, 0)).toBeNull();
  });

  it('repaint_is_needed_only_when_the_visible_area_nears_a_non_page_edge_of_the_band', () => {
    const pageH = 6000;
    const band = { top: 1000, height: 3000 };
    // In the middle: no refresh.
    expect(bandNeedsRepaint(band, { top: 2000, height: 800 }, pageH)).toBe(false);
    // Within 20% of the bottom edge: refresh.
    expect(bandNeedsRepaint(band, { top: 3100, height: 800 }, pageH)).toBe(true);
    // Approached the top edge: refresh.
    expect(bandNeedsRepaint(band, { top: 1100, height: 800 }, pageH)).toBe(true);
    // For a band at the real top end of the page no refresh is needed for the top edge.
    expect(bandNeedsRepaint({ top: 0, height: 3000 }, { top: 0, height: 800 }, pageH)).toBe(false);
    // At the real bottom end of the page it is not needed for the bottom edge.
    expect(bandNeedsRepaint({ top: 3000, height: 3000 }, { top: 5200, height: 800 }, pageH)).toBe(
      false,
    );
  });

  it('visible_region_maps_the_scroll_viewport_into_page_coordinates', () => {
    // The page starts 1500 px above the view; the view is 900 px high.
    const region = visibleRegion({ top: -1500, height: 5000 }, { top: 0, bottom: 900 }, 5000);
    expect(region).toEqual({ top: 1500, height: 900 });
    // The page is below the view: not visible.
    expect(visibleRegion({ top: 1000, height: 5000 }, { top: 0, bottom: 900 }, 5000)).toBeNull();
    // Crop: the end of the page is inside the view.
    expect(visibleRegion({ top: -4500, height: 5000 }, { top: 0, bottom: 900 }, 5000)).toEqual({
      top: 4500,
      height: 500,
    });
    // The CSS preview scale (2x) is converted back to page coordinates.
    expect(visibleRegion({ top: -1000, height: 10000 }, { top: 0, bottom: 800 }, 5000)).toEqual({
      top: 500,
      height: 400,
    });
  });
});
