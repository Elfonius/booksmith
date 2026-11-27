// Actual-size percentage: the displayed percentage and the percentage-selection conversion.
//
// Contract: 100% = actual size (PDF point at 72 dpi → CSS pixel at 96 dpi).
// The internal multiplier stays fit-page based; the conversion is only for display/selection and is
// clamped by `ZOOM_MIN`/`ZOOM_MAX`.

import { describe, expect, it } from 'vitest';

import {
  REAL_SIZE_SCALE,
  ZOOM_MAX,
  ZOOM_MIN,
  ZOOM_PERCENT_PRESETS,
  percentFromZoom,
  zoomFromPercent,
} from './useZoom';

describe('zoomPercent · gerçek boyut', () => {
  it('hundred_percent_maps_to_real_size_for_a_fit_scale', () => {
    // fitPageScale = 1: fit page is 1 CSS px/PDF point; actual size
    // is the 96/72 = 4/3 multiplier.
    expect(REAL_SIZE_SCALE).toBeCloseTo(4 / 3, 12);
    expect(zoomFromPercent(100, 1)).toBeCloseTo(4 / 3, 12);
    expect(percentFromZoom(4 / 3, 1)).toBe(100);
  });

  it('uses_the_page_fit_scale_not_a_fixed_percentage', () => {
    // At a small fit scale 100% needs a larger internal multiplier.
    expect(zoomFromPercent(100, 0.5)).toBeCloseTo(8 / 3, 12);
    expect(percentFromZoom(1, 0.5)).toBe(38); // 0.5 / (4/3) = 37.5 → 38
    expect(percentFromZoom(1, 1.5)).toBe(113); // 1.125 → 113
  });

  it('rounds_the_visible_percentage', () => {
    expect(percentFromZoom(1.37, 1)).toBe(103); // 1.37 · 0.75 = 1.0275
    expect(percentFromZoom(1.826, 1)).toBe(137); // 1.3695 → 137
  });

  it('round_trips_preset_percentages_within_bounds', () => {
    for (const fitPageScale of [0.4, 0.75, 1, 1.5, 2]) {
      for (const percent of ZOOM_PERCENT_PRESETS) {
        const zoom = zoomFromPercent(percent, fitPageScale);
        if (zoom === ZOOM_MIN || zoom === ZOOM_MAX) continue;
        expect(percentFromZoom(zoom, fitPageScale), `${percent}% @ ${fitPageScale}`).toBe(percent);
      }
    }
  });
});

describe('zoomPercent · sınır kırpma', () => {
  it('clamps_the_percent_to_the_real_size_range_25_to_800', () => {
    // if the scale is known the bound is 25%-800% of actual size (not an internal multiplier cap of 5).
    expect(zoomFromPercent(4000, 1)).toBeCloseTo((8 * 4) / 3, 10);
    expect(zoomFromPercent(-10, 1)).toBeCloseTo((0.25 * 4) / 3, 10);
    expect(percentFromZoom(10, 1)).toBe(750); // 10 · 0.75: no cap, the scale tells the truth
    expect(percentFromZoom(0.01, 1)).toBe(1);
  });

  it('keeps_the_legacy_multiplier_range_when_the_scale_is_unknown', () => {
    expect(zoomFromPercent(4000, 0)).toBe(ZOOM_MAX);
    expect(zoomFromPercent(-10, 0)).toBe(ZOOM_MIN);
  });

  it('falls_back_when_the_fit_scale_is_unknown', () => {
    for (const invalid of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(percentFromZoom(1.25, invalid)).toBe(125);
      expect(zoomFromPercent(125, invalid)).toBe(1.25);
    }
  });

  it('non_finite_percent_falls_back_to_the_fit_base', () => {
    expect(zoomFromPercent(Number.NaN, 1)).toBe(1);
  });
});
