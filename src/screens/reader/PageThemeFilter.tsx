/**
 * Reading-theme filter for the PDF canvas.
 *
 * A single hidden `<svg><filter id="bs-page-map">` definition; `reader.css` paints the canvas with
 * `filter: url(#bs-page-map)`. The matrix is produced from the `--bs-reader-bg`/
 * `--bs-reader-text` tokens and is updated whenever the root attributes
 * (`data-reading-theme`, `data-theme`) change, **without triggering a
 * re-render**: on a theme change React refreshes only this small component and
 * the PDF page is not redrawn (the measured advantage of this approach).
 *
 * `color-interpolation-filters="sRGB"` is required: the SVG filter default
 * is linearRGB and the matrix is produced assuming sRGB.
 */

import { useEffect, useState, type ReactNode } from 'react';

import { pageColorMatrix, parseColorRgb, type Rgb } from '../../readers/pdf/pageTheme';

/** Filter id: `reader.css` references the canvas by this name. */
export const PAGE_FILTER_ID = 'bs-page-map';

/** If the tokens cannot be read the canvas stays unchanged (no color is made up). */
const NEUTRAL_VALUES = '1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 1 0';

/** Attributes on the root that can affect the matrix. */
const THEME_ATTRIBUTES = [
  'data-reading-theme',
  'data-reading-preference',
  'data-theme',
  'style',
] as const;

function tokenColor(style: CSSStyleDeclaration, token: string): Rgb | null {
  return parseColorRgb(style.getPropertyValue(token));
}

/** `feColorMatrix` values: short decimal (keeps Δ0 in measurement). */
function formatValues(matrix: readonly number[]): string {
  return matrix.map((value) => String(Number(value.toFixed(6)))).join(' ');
}

export function PageThemeFilter(): ReactNode {
  const [values, setValues] = useState(NEUTRAL_VALUES);

  useEffect(() => {
    const root = document.documentElement;
    const update = (): void => {
      const style = window.getComputedStyle(root);
      const paper = tokenColor(style, '--bs-reader-bg');
      const ink = tokenColor(style, '--bs-reader-text');
      if (paper === null || ink === null) return;
      setValues(formatValues(pageColorMatrix(paper, ink)));
    };
    update();
    const observer = new MutationObserver(update);
    observer.observe(root, { attributes: true, attributeFilter: [...THEME_ATTRIBUTES] });
    return () => observer.disconnect();
  }, []);

  return (
    <svg className="bs-page-filter" width="0" height="0" aria-hidden="true" focusable="false">
      {/* The same region as the measurement bench: the filter paints only within the canvas bounds. */}
      <filter id={PAGE_FILTER_ID} colorInterpolationFilters="sRGB" x="0" y="0" width="1" height="1">
        <feColorMatrix type="matrix" values={values} />
      </filter>
    </svg>
  );
}
