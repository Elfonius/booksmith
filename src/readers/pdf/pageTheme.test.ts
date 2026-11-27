/**
 * Two-tone mapping of a PDF page.
 *
 * The matrix applies the formula `C' = ink + (paper − ink)·lum`
 * (`lum = 0.2126R + 0.7152G + 0.0722B`) and does not touch the alpha row. This file
 * verifies the formula independent of the browser; real screenshot evidence is the
 * smoke-test step and the measurement.
 */

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { PageThemeFilter } from '../../screens/reader/PageThemeFilter';
import { pageColorMatrix, parseColorRgb, type Rgb } from './pageTheme';

const PAPER: Rgb = [250, 249, 246];
const INK: Rgb = [26, 26, 26];

/**
 * Applies the matrix to an RGB in the [0,1] range (feColorMatrix row-major
 * 4×5: each row is the R, G, B, A coefficients + a constant term).
 */
function mapColor(matrix: readonly number[], rgb: Rgb): Rgb {
  const [r, g, b] = rgb.map((value) => value / 255) as [number, number, number];
  const channel = (row: number): number => {
    const offset = row * 5;
    const value =
      (matrix[offset] ?? 0) * r +
      (matrix[offset + 1] ?? 0) * g +
      (matrix[offset + 2] ?? 0) * b +
      (matrix[offset + 4] ?? 0);
    return Math.round(Math.min(Math.max(value, 0), 1) * 255);
  };
  return [channel(0), channel(1), channel(2)];
}

describe('pageTheme (UR6.1)', () => {
  it('paper_theme_maps_white_to_reader_bg', () => {
    const matrix = pageColorMatrix(PAPER, INK);
    expect(mapColor(matrix, [255, 255, 255])).toEqual(PAPER);
  });

  it('ink_maps_black_to_reader_text', () => {
    const matrix = pageColorMatrix(PAPER, INK);
    expect(mapColor(matrix, [0, 0, 0])).toEqual(INK);
  });

  it('alpha_untouched', () => {
    const matrix = pageColorMatrix(PAPER, INK);
    // Row 4 (alpha): R, G, B coefficients 0; alpha 1; constant 0.
    expect(matrix.slice(15, 20)).toEqual([0, 0, 0, 1, 0]);
  });

  it('matrix_is_20_numbers', () => {
    const matrix = pageColorMatrix(PAPER, INK);
    expect(matrix).toHaveLength(20);
    expect(matrix.every((value) => typeof value === 'number' && Number.isFinite(value))).toBe(true);
  });

  it('identity_when_paper_white_ink_black', () => {
    const matrix = pageColorMatrix([255, 255, 255], [0, 0, 0]);
    // Endpoints are preserved: white maps to white, black to black.
    expect(mapColor(matrix, [255, 255, 255])).toEqual([255, 255, 255]);
    expect(mapColor(matrix, [0, 0, 0])).toEqual([0, 0, 0]);
  });

  it('filter_declares_srgb_color_interpolation', () => {
    // The SVG filter default is linearRGB; since the matrix is produced assuming sRGB
    // the attribute locks the match to reality.
    const markup = renderToStaticMarkup(createElement(PageThemeFilter));
    expect(markup).toContain('id="bs-page-map"');
    expect(markup).toContain('color-interpolation-filters="sRGB"');
    expect(markup).toContain('feColorMatrix');
  });

  it('parse_color_reads_token_hex_values', () => {
    expect(parseColorRgb(' #F4ECD8 ')).toEqual([244, 236, 216]);
    expect(parseColorRgb('#161514')).toEqual([22, 21, 20]);
    expect(parseColorRgb('rgb(22, 16, 10)')).toEqual([22, 16, 10]);
    expect(parseColorRgb('currentColor')).toBeNull();
  });
});
