/**
 * Continuous-scroll layout — pure logic tests.
 *
 * Scope: layout (scale + gap), visible range + buffer, current page,
 * position ↔ (page, ratio), render pool priority/cap, scroll anchor on
 * estimate + measurement correction.
 */

import { describe, expect, it } from 'vitest';

import {
  CONTINUOUS_POOL_LIMIT,
  DEFAULT_PAGE_SIZE,
  fallbackPageSize,
  layoutContinuousPages,
  locationToOffset,
  mostVisiblePage,
  pageAtViewportCenter,
  pageBottomOffset,
  pageTopOffset,
  planRenderPool,
  positionToLocation,
  preserveScrollAnchor,
  ratioFromFullPage,
  ratioToFullPage,
  visiblePageRange,
  type PageSize,
} from './continuous';

/** A 3:4 page (600×800): with a 600 column the height is 800. */
const PORTRAIT: PageSize = { width: 600, height: 800 };

function layout(
  pageCount = 3,
  overrides: Partial<Parameters<typeof layoutContinuousPages>[0]> = {},
) {
  return layoutContinuousPages({
    pageCount,
    columnWidth: 600,
    gap: 10,
    fallbackSize: PORTRAIT,
    ...overrides,
  });
}

describe('continuous layout', () => {
  it('stacks_pages_with_scale_and_gap', () => {
    const result = layout();
    expect(result.width).toBe(600);
    expect(result.pages.map((page) => page.top)).toEqual([0, 810, 1620]);
    expect(result.pages.map((page) => page.height)).toEqual([800, 800, 800]);
    expect(result.totalHeight).toBe(2420);
    expect(result.pages.every((page) => !page.measured)).toBe(true);
  });

  it('applies_zoom_to_column_width_and_height', () => {
    const result = layout(2, { zoom: 1.5 });
    expect(result.width).toBe(900);
    expect(result.pages.map((page) => page.height)).toEqual([1200, 1200]);
    expect(result.pages.map((page) => page.top)).toEqual([0, 1210]);
    expect(result.totalHeight).toBe(2410);
  });

  it('uses_measured_page_sizes_and_estimates_the_rest', () => {
    const sizes = new Map<number, PageSize>([
      [1, { width: 300, height: 400 }],
      [2, { width: 300, height: 600 }],
    ]);
    const result = layout(3, { pageSizes: sizes });
    expect(result.pages.map((page) => page.height)).toEqual([800, 1200, 800]);
    expect(result.pages.map((page) => page.top)).toEqual([0, 810, 2020]);
    expect(result.pages.map((page) => page.measured)).toEqual([true, true, false]);
    expect(result.totalHeight).toBe(2820);
  });

  it('falls_back_to_first_measured_page_ratio', () => {
    const sizes = new Map<number, PageSize>([[1, { width: 300, height: 300 }]]);
    const fallback = fallbackPageSize(sizes);
    const first = layout(2, { pageSizes: sizes, fallbackSize: fallback });
    expect(fallback).toEqual({ width: 300, height: 300 });
    expect(first.pages[1]?.height).toBe(600);
    expect(fallbackPageSize(undefined)).toEqual(DEFAULT_PAGE_SIZE);
  });

  it('handles_empty_and_invalid_inputs', () => {
    const empty = layoutContinuousPages({ pageCount: 0, columnWidth: 600, gap: 10 });
    expect(empty.pages).toEqual([]);
    expect(empty.totalHeight).toBe(0);
    const invalid = layoutContinuousPages({
      pageCount: 2,
      columnWidth: Number.NaN,
      gap: -5,
      fallbackSize: { width: 0, height: 0 },
    });
    expect(invalid.width).toBe(0);
    expect(invalid.pages.every((page) => page.height === 0)).toBe(true);
  });
});

describe('continuous position', () => {
  const result = layout(4);

  it('maps_offset_to_page_and_ratio', () => {
    expect(positionToLocation(result, -10)).toEqual({ page: 1, ratio: 0 });
    expect(positionToLocation(result, 0)).toEqual({ page: 1, ratio: 0 });
    expect(positionToLocation(result, 400)).toEqual({ page: 1, ratio: 0.5 });
    expect(positionToLocation(result, 800)).toEqual({ page: 1, ratio: 1 });
    expect(positionToLocation(result, 810)).toEqual({ page: 2, ratio: 0 });
    expect(positionToLocation(result, 810 + 200)).toEqual({ page: 2, ratio: 0.25 });
  });

  it('round_trips_location_and_offset', () => {
    for (const offset of [0, 120, 800, 810, 1100, 1620 + 799]) {
      const location = positionToLocation(result, offset);
      expect(location).not.toBeNull();
      if (location === null) continue;
      expect(locationToOffset(result, location.page, location.ratio)).toBeCloseTo(offset, 6);
    }
  });

  it('uses_nearest_edge_when_offset_falls_in_gap', () => {
    // Page 1 bottom 800, page 2 top 810. 803 is near page 1, 808 near page 2.
    expect(positionToLocation(result, 803)).toEqual({ page: 1, ratio: 1 });
    expect(positionToLocation(result, 808)).toEqual({ page: 2, ratio: 0 });
  });

  it('page_top_and_bottom_offsets', () => {
    expect(pageTopOffset(result, 2)).toBe(810);
    expect(pageBottomOffset(result, 2)).toBe(1610);
    // A page outside the range is clamped.
    expect(pageTopOffset(result, 99)).toBe(result.pages.at(-1)?.top);
  });

  it('center_and_most_visible_page', () => {
    expect(pageAtViewportCenter(result, 0, 800)?.page).toBe(1);
    expect(mostVisiblePage(result, 0, 800)?.page).toBe(1);
    expect(mostVisiblePage(result, 300, 800)?.page).toBe(1);
    // At 810 page 2 is at the top; with a viewport of 800 almost all of it is page 2.
    expect(mostVisiblePage(result, 810, 800)?.page).toBe(2);
    // If two pages are equally visible the upper one wins (tie-break).
    // 740..870: page 1 = 60 px, page 2 = 60 px.
    expect(mostVisiblePage(result, 740, 130)?.page).toBe(1);
    expect(mostVisiblePage(result, 1600, 800)?.page).toBe(3);
  });
});

describe('continuous visible range', () => {
  const result = layout(10);

  it('returns_visible_pages_with_buffer', () => {
    const range = visiblePageRange(result, 810, 900, 2);
    expect(range.firstIndex).toBe(1);
    expect(range.lastIndex).toBe(2);
    expect(range.startIndex).toBe(0);
    expect(range.endIndex).toBe(4);
    expect(range.firstPage).toBe(2);
    expect(range.lastPage).toBe(3);
    expect(range.bufferedFirstPage).toBe(1);
    expect(range.bufferedLastPage).toBe(5);
  });

  it('clamps_buffer_at_document_edges', () => {
    const start = visiblePageRange(result, 0, 800, 2);
    expect(start.startIndex).toBe(0);
    const end = visiblePageRange(result, result.totalHeight - 800, 800, 2);
    expect(end.endIndex).toBe(result.pages.length - 1);
  });

  it('empty_document_has_no_range', () => {
    const empty = layoutContinuousPages({ pageCount: 0, columnWidth: 600 });
    expect(visiblePageRange(empty, 0, 800, 2)).toEqual({
      firstIndex: -1,
      lastIndex: -1,
      startIndex: -1,
      endIndex: -1,
      firstPage: 0,
      lastPage: 0,
      bufferedFirstPage: 0,
      bufferedLastPage: 0,
    });
  });
});

describe('continuous render pool', () => {
  it('prioritizes_visible_then_buffer_and_caps_live_canvases', () => {
    const plan = planRenderPool({
      visiblePages: [7, 8],
      bufferedPages: [6, 9, 5, 10],
      livePages: [1, 6, 8, 12],
      limit: 5,
    });
    expect(plan.keep).toEqual([7, 8, 6, 9, 5]);
    expect(plan.render).toEqual([7, 9, 5]);
    expect(plan.evict).toEqual([1, 12]);
  });

  it('default_limit_is_the_canvas_pool_ceiling', () => {
    const plan = planRenderPool({
      visiblePages: Array.from({ length: 10 }, (_, index) => index + 1),
      bufferedPages: [],
      livePages: [],
    });
    expect(plan.keep).toHaveLength(CONTINUOUS_POOL_LIMIT);
    expect(plan.render).toHaveLength(CONTINUOUS_POOL_LIMIT);
  });

  it('zero_limit_evicts_everything_and_dedupes_priority', () => {
    const plan = planRenderPool({
      visiblePages: [2, 2, 1],
      bufferedPages: [1, 3],
      livePages: [1, 2],
      limit: 0,
    });
    expect(plan.keep).toEqual([]);
    expect(plan.render).toEqual([]);
    expect(plan.evict).toEqual([1, 2]);
    expect(
      planRenderPool({ visiblePages: [2, 2, 1], bufferedPages: [], livePages: [] }).keep,
    ).toEqual([2, 1]);
  });
});

describe('continuous measurement correction', () => {
  it('keeps_scroll_anchor_when_an_earlier_page_is_measured', () => {
    // Estimate 600×800 → top of page 2 is 810. Page 1 is actually measured at 600×1000.
    const before = layout(3);
    const after = layout(3, { pageSizes: new Map([[1, { width: 600, height: 1000 }]]) });
    expect(after.pages[1]?.top).toBe(1010);

    // The viewport top is at the top of page 2: the same content point is kept.
    expect(preserveScrollAnchor(before, after, 810)).toBe(1010);
    // Middle of page 1: height 800→1000, ratio 0.5 → 500.
    expect(preserveScrollAnchor(before, after, 400)).toBe(500);
  });

  it('keeps_page_and_ratio_inside_the_measuring_page', () => {
    const before = layout(3);
    const after = layout(3, { pageSizes: new Map([[2, { width: 600, height: 400 }]]) });
    // On page 2 the ratio is 0.75; new height 400 → top 810 + 300.
    const anchor = 810 + 600;
    expect(preserveScrollAnchor(before, after, anchor)).toBeCloseTo(810 + 300, 6);
  });

  it('never_returns_negative_scroll', () => {
    const before = layout(3);
    const after = layout(3, { pageSizes: new Map([[1, { width: 600, height: 100 }]]) });
    expect(preserveScrollAnchor(before, after, -50)).toBe(0);
  });
});

describe('kenar kırpma ve kalıcı konum (ADR-061)', () => {
  const crop = { l: 0.1, t: 0.1, r: 0.1, b: 0.3 };

  it('oran dönüşümleri tam sayfa koordinatında gidiş-dönüş yapar; kırpma yoksa özdeştir', () => {
    expect(ratioToFullPage(0.4, null)).toBe(0.4);
    expect(ratioFromFullPage(0.4, null)).toBe(0.4);
    // The top of the box is exactly the page's t, the bottom is 1 - b.
    expect(ratioToFullPage(0, crop)).toBeCloseTo(0.1);
    expect(ratioToFullPage(1, crop)).toBeCloseTo(0.7);
    expect(ratioToFullPage(0.5, crop)).toBeCloseTo(0.4);
    for (const r of [0, 0.25, 0.5, 0.9, 1]) {
      expect(ratioFromFullPage(ratioToFullPage(r, crop), crop)).toBeCloseTo(r);
    }
  });

  it('kırpılan banda düşen tam sayfa oranı kutu kenarına kenetlenir', () => {
    expect(ratioFromFullPage(0.02, crop)).toBe(0);
    expect(ratioFromFullPage(0.95, crop)).toBe(1);
  });

  it('yerleşim kırpmayı taşır; geçersiz/yok kırpma null olur', () => {
    expect(layout(2).crop).toBeNull();
    expect(layout(2, { crop: { l: 0, t: 0, r: 0, b: 0 } }).crop).toBeNull();
    expect(layout(2, { crop }).crop).toEqual(crop);
  });

  it('kırpma değişince çapa TAM sayfa satırında kalır (aynı içerik satırı ekranda)', () => {
    const sizes = new Map([[1, PORTRAIT]]);
    const before = layout(1, { pageSizes: sizes, gap: 0 });
    const after = layout(1, { pageSizes: sizes, gap: 0, crop });
    // Without crop: exactly half of the page (ratio 0.5) is visible.
    const scrollTop = locationToOffset(before, 1, 0.5);
    const next = preserveScrollAnchor(before, after, scrollTop);
    const location = positionToLocation(after, next);
    expect(location).not.toBeNull();
    // In the new box the same full-page ratio (0.5) is visible.
    expect(ratioToFullPage(location?.ratio ?? -1, crop)).toBeCloseTo(0.5, 2);
  });
});
