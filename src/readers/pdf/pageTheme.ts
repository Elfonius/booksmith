/**
 * Applying the reading theme to a PDF page.
 *
 * The PDF.js canvas draws **white paper + black ink**. The reading theme is turned into a two-tone
 * mapping with a single SVG `feColorMatrix` over the canvas:
 *
 *   `C' = ink + (paper − ink)·lum`,  `lum = 0.2126·R + 0.7152·G + 0.0722·B`
 *
 * The coefficients are the same as PDF.js's own gray conversion. The alpha row
 * is unchanged. The matrix is produced from the `--bs-reader-bg`/`--bs-reader-text` tokens;
 * so in all five reading themes paper/ink sit exactly on the token color
 * and the page need not be redrawn on a theme change.
 *
 * A pure module: no DOM or PDF.js (unit tests run in Node). Because of the renderer boundary
 * it is exposed only from `src/readers/pdf`; the UI makes no color decision.
 */

/** RGB triple in the 0–255 range. */
export type Rgb = readonly [number, number, number];

/** sRGB luminance coefficients (same as the PDF.js gray conversion). */
const LUMINANCE_R = 0.2126;
const LUMINANCE_G = 0.7152;
const LUMINANCE_B = 0.0722;

const HEX_COLOR = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const RGB_COLOR =
  /^rgba?\(\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*(?:[,/]\s*[\d.%]+\s*)?\)$/i;

function clampChannel(value: number): number {
  return Math.min(Math.max(value, 0), 255);
}

/**
 * Converts CSS color text to 0–255 RGB; `null` for an unrecognized value.
 * Tokens write `#rrggbb`; `rgb()` support is for browser normalization.
 */
export function parseColorRgb(value: string): Rgb | null {
  const text = value.trim();
  const hex = HEX_COLOR.exec(text);
  if (hex !== null) {
    const digits = hex[1] ?? '';
    if (digits.length <= 4) {
      // #rgb / #rgba: each digit is doubled (alpha is ignored).
      const parts = [...digits.slice(0, 3)].map((digit) => Number.parseInt(`${digit}${digit}`, 16));
      return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
    }
    return [
      Number.parseInt(digits.slice(0, 2), 16),
      Number.parseInt(digits.slice(2, 4), 16),
      Number.parseInt(digits.slice(4, 6), 16),
    ];
  }
  const rgb = RGB_COLOR.exec(text);
  if (rgb === null) return null;
  const channels = [rgb[1], rgb[2], rgb[3]].map((channel) => Number(channel));
  if (channels.some((channel) => !Number.isFinite(channel))) return null;
  return [
    clampChannel(channels[0] ?? 0),
    clampChannel(channels[1] ?? 0),
    clampChannel(channels[2] ?? 0),
  ];
}

/** A single channel row: `range·lum` coefficients + ink constant (normalized). */
function channelRow(paper: number, ink: number): number[] {
  const range = (paper - ink) / 255;
  return [range * LUMINANCE_R, range * LUMINANCE_G, range * LUMINANCE_B, 0, ink / 255];
}

/**
 * `feColorMatrix type="matrix"` values: row-major 4×5 (R, G, B, A),
 * **20 numbers**. White → `paperRgb`, black → `inkRgb`; the alpha row is `[0,0,0,1,0]`.
 */
export function pageColorMatrix(paperRgb: Rgb, inkRgb: Rgb): number[] {
  const [paperR, paperG, paperB] = paperRgb;
  const [inkR, inkG, inkB] = inkRgb;
  return [
    ...channelRow(paperR, inkR),
    ...channelRow(paperG, inkG),
    ...channelRow(paperB, inkB),
    0,
    0,
    0,
    1,
    0,
  ];
}
