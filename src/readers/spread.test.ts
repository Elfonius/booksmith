import { describe, expect, it } from 'vitest';

import {
  MIN_SPREAD_PAGE_WIDTH,
  nextSpreadStart,
  prevSpreadStart,
  spreadActive,
  spreadFits,
  spreadPageWidth,
  spreadPages,
  spreadSlots,
  spreadStart,
  spreadSupported,
} from './spread';

describe('çift sayfa eşlemesi (P1.5)', () => {
  it('cover_is_alone_then_pairs_start_on_even_pages', () => {
    expect(spreadPages(1, 10)).toEqual([1]);
    expect(spreadPages(2, 10)).toEqual([2, 3]);
    expect(spreadPages(3, 10)).toEqual([2, 3]);
    expect(spreadPages(4, 10)).toEqual([4, 5]);
    expect(spreadPages(9, 10)).toEqual([8, 9]);
  });

  it('even_page_count_leaves_the_last_page_alone', () => {
    expect(spreadPages(10, 10)).toEqual([10]);
    expect(spreadStart(10, 10)).toBe(10);
    expect(spreadPages(8, 10)).toEqual([8, 9]);
  });

  it('odd_page_count_ends_with_a_full_pair', () => {
    expect(spreadPages(10, 11)).toEqual([10, 11]);
    expect(spreadPages(11, 11)).toEqual([10, 11]);
  });

  it('one_page_book_and_out_of_range_pages_are_clamped', () => {
    expect(spreadPages(1, 1)).toEqual([1]);
    expect(spreadPages(5, 1)).toEqual([1]);
    expect(spreadStart(0, 10)).toBe(1);
    expect(spreadStart(99, 10)).toBe(10);
    expect(spreadStart(Number.NaN, 10)).toBe(1);
  });

  it('every_page_belongs_to_exactly_one_spread_whose_start_is_its_first_page', () => {
    for (const count of [1, 2, 3, 10, 11]) {
      const seen = new Set<number>();
      let start = 1;
      for (;;) {
        for (const page of spreadPages(start, count)) {
          expect(seen.has(page)).toBe(false);
          expect(spreadStart(page, count)).toBe(start);
          seen.add(page);
        }
        const next = nextSpreadStart(start, count);
        if (next === start) break;
        start = next;
      }
      expect(seen.size).toBe(count);
    }
  });

  it('next_and_prev_step_by_spread_and_stop_at_the_ends', () => {
    expect(nextSpreadStart(1, 10)).toBe(2);
    expect(nextSpreadStart(2, 10)).toBe(4);
    expect(nextSpreadStart(3, 10)).toBe(4);
    expect(nextSpreadStart(8, 10)).toBe(10);
    expect(nextSpreadStart(10, 10)).toBe(10);
    expect(nextSpreadStart(10, 11)).toBe(10);
    expect(prevSpreadStart(10, 10)).toBe(8);
    expect(prevSpreadStart(4, 10)).toBe(2);
    expect(prevSpreadStart(2, 10)).toBe(1);
    expect(prevSpreadStart(1, 10)).toBe(1);
  });

  it('left_to_right_slots_put_the_smaller_page_on_the_left', () => {
    expect(spreadSlots(2, 10, 'ltr')).toEqual({ left: 2, right: 3 });
    expect(spreadSlots(4, 10)).toEqual({ left: 4, right: 5 });
  });

  it('right_to_left_slots_mirror_the_pair', () => {
    expect(spreadSlots(2, 10, 'rtl')).toEqual({ left: 3, right: 2 });
  });

  it('cover_sits_on_the_recto_side_and_a_lone_last_page_on_the_verso_side', () => {
    expect(spreadSlots(1, 10, 'ltr')).toEqual({ left: null, right: 1 });
    expect(spreadSlots(1, 10, 'rtl')).toEqual({ left: 1, right: null });
    expect(spreadSlots(10, 10, 'ltr')).toEqual({ left: 10, right: null });
    expect(spreadSlots(10, 10, 'rtl')).toEqual({ left: null, right: 10 });
  });

  it('only_fixed_page_engines_support_spreads', () => {
    expect(spreadSupported('pdf')).toBe(true);
    expect(spreadSupported('comic')).toBe(true);
    expect(spreadSupported('epub')).toBe(false);
    expect(spreadSupported('text')).toBe(false);
  });

  it('narrow_window_does_not_fit_two_pages', () => {
    const gap = 6;
    expect(spreadFits(2 * MIN_SPREAD_PAGE_WIDTH + gap, gap)).toBe(true);
    expect(spreadFits(2 * MIN_SPREAD_PAGE_WIDTH + gap - 1, gap)).toBe(false);
    expect(spreadFits(1300, gap)).toBe(true);
    expect(spreadFits(700, gap)).toBe(false);
    // An unmeasurable container (jsdom/first frame) does not drop to single page.
    expect(spreadFits(0, gap)).toBe(true);
  });

  it('page_width_is_half_of_the_space_minus_the_gutter', () => {
    expect(spreadPageWidth(1000, 6)).toBe(497);
    expect(spreadPageWidth(1, 6)).toBe(1);
  });

  it('spread_is_active_only_for_spread_mode_on_supported_engines_with_room', () => {
    expect(spreadActive('spread', 'pdf', 1300, 6)).toBe(true);
    expect(spreadActive('spread', 'comic', 1300, 6)).toBe(true);
    expect(spreadActive('single', 'pdf', 1300, 6)).toBe(false);
    expect(spreadActive('continuous', 'pdf', 1300, 6)).toBe(false);
    expect(spreadActive('spread', 'epub', 1300, 6)).toBe(false);
    expect(spreadActive('spread', 'text', 1300, 6)).toBe(false);
    expect(spreadActive('spread', 'pdf', 600, 6)).toBe(false);
  });
});
