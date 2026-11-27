// @vitest-environment jsdom
// "Fit page" size fits the scroll container's content box.
// Root cause: `clientWidth/clientHeight` include padding and when a fractional viewport
// is rounded it overflows by 1–2 px; in fit-page a vertical scrollbar appeared.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { fitScale } from '../../readers/engine';
import {
  contentOverflowsViewport,
  FIT_EDGE_GUARD,
  fitColumnWidth,
  fitViewportSize,
  pageLeftOffset,
} from './fitViewport';

const readerCss = readFileSync(resolve(process.cwd(), 'src/styles/reader.css'), 'utf8');

interface HostSpec {
  clientWidth: number;
  clientHeight: number;
  padding?: string;
}

/** No jsdom layout: the container's size and padding are given explicitly. */
function makeHost({ clientWidth, clientHeight, padding }: HostSpec): HTMLDivElement {
  const host = document.createElement('div');
  if (padding !== undefined) host.style.padding = padding;
  Object.defineProperty(host, 'clientWidth', { configurable: true, get: () => clientWidth });
  Object.defineProperty(host, 'clientHeight', { configurable: true, get: () => clientHeight });
  document.body.append(host);
  return host;
}

/** A page's box after fitting (the engine's `fitScale` contract). */
function fitPage(
  page: { width: number; height: number },
  box: { width: number; height: number },
): { width: number; height: number } {
  const scale = fitScale(page, { ...box, maxScale: 2, zoom: 1 });
  return { width: page.width * scale, height: page.height * scale };
}

describe('fitViewportSize · fit-page taşması', () => {
  it('content_never_exceeds_the_scroll_container_height', () => {
    const host = makeHost({ clientWidth: 1000, clientHeight: 800 });
    const box = fitViewportSize(host, { width: 0, height: 0 });
    const rendered = fitPage({ width: 612, height: 792 }, box);

    expect(rendered.height).toBeLessThanOrEqual(host.clientHeight);
    expect(rendered.width).toBeLessThanOrEqual(host.clientWidth);
    expect(rendered.height).toBeLessThanOrEqual(box.height);
  });

  it('subtracts_the_container_padding_from_the_fit_box', () => {
    const host = makeHost({ clientWidth: 1000, clientHeight: 800, padding: '12px 28px' });
    const box = fitViewportSize(host, { width: 0, height: 0 });

    expect(box.height).toBe(800 - 24 - FIT_EDGE_GUARD);
    expect(box.width).toBe(1000 - 56 - FIT_EDGE_GUARD);
    const rendered = fitPage({ width: 612, height: 792 }, box);
    expect(rendered.height).toBeLessThanOrEqual(800 - 24);
    expect(rendered.width).toBeLessThanOrEqual(1000 - 56);
  });

  it('keeps_rounding_headroom_on_fractional_boxes', () => {
    // The browser/PDF.js produce fractional sizes; rounding at the exact boundary makes it overflow.
    const host = makeHost({ clientWidth: 900.6, clientHeight: 812.4 });
    const box = fitViewportSize(host, { width: 0, height: 0 });

    expect(Number.isInteger(box.width)).toBe(true);
    expect(Number.isInteger(box.height)).toBe(true);
    expect(box.width).toBeLessThan(900.6);
    expect(box.height).toBeLessThan(812.4);
    const rendered = fitPage({ width: 612, height: 792 }, box);
    expect(rendered.height).toBeLessThanOrEqual(812.4);
  });

  it('falls_back_to_the_viewport_when_the_container_is_not_measurable', () => {
    const host = makeHost({ clientWidth: 0, clientHeight: 0 });
    const box = fitViewportSize(host, { width: 1024, height: 768 });

    expect(box).toEqual({ width: 1024 - FIT_EDGE_GUARD, height: 768 - FIT_EDGE_GUARD });
    expect(fitViewportSize(null, { width: 100, height: 50 })).toEqual({
      width: 100 - FIT_EDGE_GUARD,
      height: 50 - FIT_EDGE_GUARD,
    });
  });

  it('K4: scrollbar gutter is reserved only when the page actually overflows', () => {
    expect(contentOverflowsViewport({ width: 800, height: 600 }, { width: 800, height: 600 })).toBe(
      false,
    );
    expect(contentOverflowsViewport({ width: 801, height: 600 }, { width: 800, height: 600 })).toBe(
      false,
    );
    expect(contentOverflowsViewport({ width: 810, height: 600 }, { width: 800, height: 600 })).toBe(
      true,
    );
    // CSS: no unconditional gutter; only a stable gutter on the overflow marker.
    const pageHost = /\.bs-rd-page-host\s*\{([^}]*)\}/.exec(readerCss)?.[1] ?? '';
    expect(pageHost).not.toMatch(/scrollbar-gutter/);
    expect(readerCss).toMatch(
      /\.bs-rd-page-host\[data-bs-scroll='1'\]\s*\{[^}]*scrollbar-gutter:\s*stable/,
    );
  });
});

// Continuous-scroll horizontal overflow at 200% (Smithy night EN): `clientWidth` is rounded to the nearest integer;
// with a real content width of 637.2 px, a 638 px column overflowed by 0.8 px and produced a horizontal bar.
describe('fitColumnWidth / pageLeftOffset (continuous horizontal overflow)', () => {
  it('never_exceeds_the_true_content_width_for_any_rounding_of_clientWidth', () => {
    // For real (fractional) width w, clientWidth = round(w): the column never exceeds w.
    for (let tenth = 100; tenth <= 20_000; tenth += 1) {
      const trueWidth = tenth / 10;
      const clientWidth = Math.round(trueWidth);
      expect(fitColumnWidth(clientWidth)).toBeLessThanOrEqual(trueWidth);
    }
    // Reported case: 200%, real 637.2 px, clientWidth 638.
    expect(fitColumnWidth(638)).toBe(637);
    expect(Number.isInteger(fitColumnWidth(651))).toBe(true);
  });

  it('is_at_least_one_pixel_and_integer', () => {
    expect(fitColumnWidth(0)).toBe(1);
    expect(fitColumnWidth(1)).toBe(1);
    expect(Number.isInteger(fitColumnWidth(900.6))).toBe(true);
  });

  it('centers_a_narrower_page_and_left_aligns_full_or_zoomed_pages', () => {
    // Fit width: page = column → left-aligned (integer; safety margin on the right).
    expect(pageLeftOffset(637, 637)).toBe(0);
    // Fit page: a narrow page is centered in the container; left + page <= real container width.
    const left = pageLeftOffset(637, 226);
    expect(left).toBeGreaterThan(0);
    expect(Number.isInteger(left)).toBe(true);
    expect(left + 226).toBeLessThanOrEqual(637 + FIT_EDGE_GUARD);
    // Deliberate zoom: page wider than the column → left-aligned, horizontal scroll is free.
    expect(pageLeftOffset(637, 955)).toBe(0);
  });

  it('table_margin_keeps_equal_side_space_for_fitted_and_zoomed_pages', () => {
    // column = frame - 2·margin; a fitted page starts `margin` inside.
    expect(pageLeftOffset(637, 613, 12)).toBe(12);
    // Zoomed page: content = page + 2·margin, left edge is still `margin`.
    expect(pageLeftOffset(637, 1226, 12)).toBe(12);
    // A small page is centered independent of margin.
    const left = pageLeftOffset(637, 200, 12);
    expect(Math.abs(left - (638 - 200 - left))).toBeLessThanOrEqual(1);
  });
});
