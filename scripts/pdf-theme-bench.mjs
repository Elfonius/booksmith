#!/usr/bin/env node
/**
 * Reading theme on the fixed PDF page: measurement bench (measurement only, no product change).
 *
 * Question: how is the reading theme applied to a rendered PDF page?
 *   A2 — an SVG `feColorMatrix` two-tone map on the canvas (matrix generated from --bs-reader-bg/--bs-reader-text,
 *        `color-interpolation-filters="sRGB"`), no re-render on theme change.
 *   B  — PDF.js `render({ pageColors })`, a re-render per theme.
 *   baseline — the unfiltered render (today's product behaviour), used as the reference.
 *
 * The page under test is a synthetic PDF with black text, vector shapes and one colour image (built below,
 * dependency-free). Real `pdfjs-dist` renders it in headless Chromium; every pixel number comes from real CDP
 * screenshots (`Page.captureScreenshot`), never from `getImageData` (the filter runs at composite time).
 *
 *   node scripts/pdf-theme-bench.mjs [--json] [--out report.json]
 *
 * Measured per candidate and per reading theme (paper, sepia, dark, eink, lantern):
 *   1. page-turn latency p50/p95 over 50 turns (baseline comparison, +10 ms p95 rule),
 *   2. theme-switch latency (target < 200 ms); A2 switches by attribute only, B re-renders,
 *   3. page margin pixel vs --bs-reader-bg (±12 per channel),
 *   4. ink pixel (darkest 2% of the unfiltered render) vs --bs-reader-text (±40 per channel),
 *   5. ink/paper pixel contrast >= 4.5 (WCAG 2.x ratio),
 *   6. highlight box vs text box: a synthetic highlight at the real text-item bounds is painted over the
 *      canvas; the rendered glyph bbox must stay under it and must not move between themes (asserted),
 *   7. colour-image distortion on the image region vs the unfiltered render (mean RGB distance; the structure
 *      metrics are INFORMATIONAL and explicitly not an acceptance criterion).
 *
 * Headless Chromium is not WebView2: thresholds are interpreted with that gap and the WebView2 confirmation is
 * taken after the product implementation. playwright-core and pngjs load only through
 * ./lib/optional-dep.mjs (dependency-free rule for the docs CI job); Node reads nothing but repo files and the
 * headless shell. No product file is touched and nothing is written outside %TEMP%.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { findHeadlessShell, launchHeadless } from './lib/browser.mjs';
import { optionalImport } from './lib/optional-dep.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKENS_PATH = path.join(ROOT, 'docs', 'design', 'identity', 'tokens.css');
const PDFJS_BUILD = path.join(ROOT, 'node_modules', 'pdfjs-dist', 'build', 'pdf.mjs');
const PDFJS_PACKAGE = path.join(ROOT, 'node_modules', 'pdfjs-dist', 'package.json');
const WORKER_PATH = path.join(ROOT, 'public', 'pdfjs', 'pdf.worker.min.mjs');
const FONTS_DIR = path.join(ROOT, 'public', 'pdfjs', 'standard_fonts');

/** Reading themes in tokens.css order. */
export const READING_THEMES = ['paper', 'sepia', 'dark', 'eink', 'lantern'];

/** Fixed thresholds. Set before the run; they define the selection rule. */
export const LIMITS = {
  /** |margin - --bs-reader-bg| per channel (0-255). */
  marginChannelMax: 12,
  /** |ink - --bs-reader-text| per channel (0-255). */
  inkChannelMax: 40,
  /** WCAG 2.x contrast ratio of ink pixels against the page paper. */
  contrastMin: 4.5,
  /** Theme-switch target (ms), stated as a measured threshold (item 2 above). */
  themeSwitchMsMax: 200,
  /** A2 fails when its p95 page-turn exceeds the unfiltered baseline p95 by more than this. */
  pageTurnP95DeltaMsMax: 10,
  /** Highlight/text alignment, ASSERTED by the bench: max glyph-bbox shift between themes. */
  highlightInkShiftPxMax: 1,
  /** Highlight/text alignment: max delta between the painted highlight box and the text-item box. */
  highlightBoxDeltaPxMax: 2,
  /** Highlight/text alignment: share of the glyph ink bbox that must sit inside the text-item box. */
  highlightIntersectionMin: 0.9,
};

/**
 * Colour-image bounds. INFORMATIONAL: the image note is not an acceptance criterion,
 * so these never change the selection; they are reported so the known two-tone trade-off has numbers.
 */
export const IMAGE_BOUNDS = {
  distanceNormMax: 0.6,
  correlationAbsMin: 0.9,
  residualRmsMax: 12,
};

/** Page used for the pixel checks. */
export const SCREEN_PAGE = 2;
/** Measured page turns per candidate and theme (50). */
export const TURNS = 50;
/** Unmeasured turns thrown away after each mode/theme change. */
export const WARMUP_TURNS = 5;
/** Theme-switch samples per theme; the median is reported. */
export const SWITCH_REPEATS = 3;
/** Screenshot viewport (deviceScaleFactor 1: CSS px == screenshot px). */
export const VIEWPORT = { width: 800, height: 1000 };

/** Synthetic bench page, in PDF user units (points); the image rect is used by the pixel checks. */
export const BENCH_PDF = {
  pages: 8,
  width: 595,
  height: 842,
  image: { x1: 60, y1: 140, x2: 280, y2: 360, side: 64 },
};

/** Maximum Euclidean RGB distance (0-255 per channel): sqrt(3 * 255^2). */
export const MAX_RGB_DISTANCE = Math.sqrt(3) * 255;

// ------------------------------------------------------------------------------------------- colour maths

/** `#RRGGBB` (or `#RGB`) to `{ r, g, b }` (0-255). Throws on anything else. */
export function parseHexColor(hex) {
  const match = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(String(hex).trim());
  if (!match) throw new TypeError(`not a hex colour: ${String(hex)}`);
  let digits = match[1];
  if (digits.length === 3) digits = digits.replace(/./g, (c) => c + c);
  return {
    r: Number.parseInt(digits.slice(0, 2), 16),
    g: Number.parseInt(digits.slice(2, 4), 16),
    b: Number.parseInt(digits.slice(4, 6), 16),
  };
}

export function hexOf(color) {
  return `#${[color.r, color.g, color.b]
    .map((v) => Math.round(v).toString(16).padStart(2, '0'))
    .join('')}`;
}

/**
 * Reads the five reading themes out of tokens.css (the single source of truth; no duplicated values here).
 * Blocks are `[data-reading-theme="<name>"]` followed by `--bs-reader-bg`/`--bs-reader-text`.
 * @returns {Record<string, { bgHex: string; textHex: string; bg: {r:number;g:number;b:number}; text: {r:number;g:number;b:number} }>}
 */
export function parseReadingThemes(cssText) {
  const out = {};
  const block = /\[data-reading-theme="([a-z]+)"\][^{]*\{([^}]*)\}/g;
  for (const match of String(cssText).matchAll(block)) {
    const [, name, body] = match;
    const bg = /--bs-reader-bg:\s*(#[0-9a-fA-F]{3,8})/.exec(body);
    const text = /--bs-reader-text:\s*(#[0-9a-fA-F]{3,8})/.exec(body);
    if (!bg || !text) continue;
    out[name] = {
      bgHex: hexOf(parseHexColor(bg[1])),
      textHex: hexOf(parseHexColor(text[1])),
      bg: parseHexColor(bg[1]),
      text: parseHexColor(text[1]),
    };
  }
  return out;
}

/** WCAG relative luminance (0-1) of an sRGB colour. */
export function relativeLuminance({ r, g, b }) {
  const lin = (c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast ratio between two sRGB colours (1..21). */
export function contrastRatio(a, b) {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

/** Euclidean RGB distance (0..MAX_RGB_DISTANCE). */
export function rgbDistance(a, b) {
  return Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
}

/** Largest per-channel absolute difference (0-255). */
export function maxChannelDelta(a, b) {
  return Math.max(Math.abs(a.r - b.r), Math.abs(a.g - b.g), Math.abs(a.b - b.b));
}

/**
 * Nearest-rank percentile: p50/p95 of n samples is the ceil(p/100*n)-th smallest.
 * @param {number[]} values
 * @param {number} p 0..100
 */
export function percentile(values, p) {
  if (!Array.isArray(values) || values.length === 0)
    throw new TypeError('percentile needs samples');
  if (!(p > 0 && p <= 100)) throw new RangeError(`percentile out of range: ${p}`);
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(sorted.length - 1, rank))];
}

/**
 * A2 filter matrix (feColorMatrix type="matrix"): luminance -> linear ramp from --bs-reader-text (black ink)
 * to --bs-reader-bg (white paper). The same sRGB luma coefficients PDF.js uses for its own gray conversion
 * (0.2126/0.7152/0.0722, `filter_factory.js`), so A2 and B start from the same luminance definition.
 * Alpha is preserved.
 * @param {{ bg: {r:number;g:number;b:number}; text: {r:number;g:number;b:number} }} theme
 * @returns {string} 20 matrix values
 */
export function filterMatrix({ bg, text }) {
  const luma = [0.2126, 0.7152, 0.0722];
  const rows = [];
  for (const channel of ['r', 'g', 'b']) {
    const scale = (bg[channel] - text[channel]) / 255;
    for (const weight of luma) rows.push(Number((weight * scale).toFixed(8)));
    rows.push(0, Number((text[channel] / 255).toFixed(8)));
  }
  rows.push(0, 0, 0, 1, 0);
  return rows.join(' ');
}

/** Applies a 20-value matrix to one non-premultiplied rgba colour (0..1); used by the tests and by nothing else. */
export function applyFilterMatrix(values, [r, g, b, a]) {
  const row = (i) =>
    values[i] * r + values[i + 1] * g + values[i + 2] * b + values[i + 3] * a + values[i + 4];
  return [row(0), row(5), row(10), row(15)];
}

// ------------------------------------------------------------------------------------------- screenshot maths

/** Decodes a PNG buffer to `{ width, height, data }` (8-bit RGBA) through pngjs. */
export async function decodePng(pngjs, buffer) {
  const { PNG } = pngjs;
  return PNG.sync.read(buffer);
}

function toRect(rect) {
  return {
    left: Math.round(rect.left),
    top: Math.round(rect.top),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
  };
}

/** Clamps a screen rect to an image; throws when it does not fit at all. */
export function clampRect(rect, width, height) {
  const r = toRect(rect);
  const left = Math.max(0, r.left);
  const top = Math.max(0, r.top);
  const right = Math.min(width, r.left + r.width);
  const bottom = Math.min(height, r.top + r.height);
  if (right - left < 1 || bottom - top < 1) throw new RangeError('rect is outside the screenshot');
  return { left, top, width: right - left, height: bottom - top };
}

function pixelOffset(img, x, y) {
  return (y * img.width + x) * 4;
}

/** Relative luminance (0-255 scale) of one pixel; used to rank ink candidates. */
function pixelLuma(img, offset) {
  return 0.2126 * img.data[offset] + 0.7152 * img.data[offset + 1] + 0.0722 * img.data[offset + 2];
}

/** Per-channel median colour of a rect (robust against a stray antialiased pixel). */
export function medianColor(img, rect) {
  const r = clampRect(rect, img.width, img.height);
  const channels = [[], [], []];
  for (let y = r.top; y < r.top + r.height; y += 1) {
    for (let x = r.left; x < r.left + r.width; x += 1) {
      const offset = pixelOffset(img, x, y);
      channels[0].push(img.data[offset]);
      channels[1].push(img.data[offset + 1]);
      channels[2].push(img.data[offset + 2]);
    }
  }
  const median = (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
  return { r: median(channels[0]), g: median(channels[1]), b: median(channels[2]) };
}

/**
 * The darkest `fraction` of the pixels in a rect of the UNFILTERED render: the ink mask. Dark themes invert the
 * page, so "ink" cannot be found after filtering; the mask is taken from the reference and re-sampled on the
 * candidate. Returns `{ offset, luma }` entries sorted by luma.
 */
export function darkestPixels(img, rect, fraction = 0.02) {
  const r = clampRect(rect, img.width, img.height);
  const entries = [];
  for (let y = r.top; y < r.top + r.height; y += 1) {
    for (let x = r.left; x < r.left + r.width; x += 1) {
      const offset = pixelOffset(img, x, y);
      entries.push({ offset, luma: pixelLuma(img, offset) });
    }
  }
  entries.sort((a, b) => a.luma - b.luma);
  const count = Math.max(1, Math.floor(entries.length * fraction));
  return entries.slice(0, count);
}

/** Mean RGB colour over a list of `{ offset }` entries. */
export function meanColorAt(img, entries) {
  let r = 0;
  let g = 0;
  let b = 0;
  for (const entry of entries) {
    r += img.data[entry.offset];
    g += img.data[entry.offset + 1];
    b += img.data[entry.offset + 2];
  }
  const n = Math.max(1, entries.length);
  return { r: r / n, g: g / n, b: b / n };
}

/** Pearson r plus the least-squares line y = slope*x + intercept. Constant input -> r = 0. */
export function pearson(xs, ys) {
  const n = xs.length;
  if (n === 0) throw new TypeError('pearson needs samples');
  const mx = xs.reduce((a, v) => a + v, 0) / n;
  const my = ys.reduce((a, v) => a + v, 0) / n;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = xs[i] - mx;
    const dy = ys[i] - my;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  const r = sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0;
  const slope = sxx > 0 ? sxy / sxx : 0;
  return { r, slope, intercept: my - slope * mx };
}

/**
 * Colour-image distortion between the unfiltered reference and a filtered render over the image rect:
 * mean Euclidean RGB distance (raw and normalised), |Pearson r| of luminance, and the RMS residual of the
 * best-fit affine luminance map (structure preserved or not).
 */
export function imageComparison(reference, candidate, rect) {
  const r = clampRect(rect, reference.width, reference.height);
  if (r.width * r.height < 4) throw new RangeError('image region is too small to measure');
  const refLuma = [];
  const candLuma = [];
  let distanceSum = 0;
  let count = 0;
  for (let y = r.top; y < r.top + r.height; y += 1) {
    for (let x = r.left; x < r.left + r.width; x += 1) {
      const ro = pixelOffset(reference, x, y);
      const co = pixelOffset(candidate, x, y);
      const dr = candidate.data[co] - reference.data[ro];
      const dg = candidate.data[co + 1] - reference.data[ro + 1];
      const db = candidate.data[co + 2] - reference.data[ro + 2];
      distanceSum += Math.sqrt(dr * dr + dg * dg + db * db);
      refLuma.push(pixelLuma(reference, ro));
      candLuma.push(pixelLuma(candidate, co));
      count += 1;
    }
  }
  const fit = pearson(refLuma, candLuma);
  let residual = 0;
  for (let i = 0; i < count; i += 1) {
    const expected = fit.slope * refLuma[i] + fit.intercept;
    residual += (candLuma[i] - expected) ** 2;
  }
  const meanDistance = distanceSum / count;
  return {
    meanDistance,
    distanceNorm: meanDistance / MAX_RGB_DISTANCE,
    correlation: fit.r,
    correlationAbs: Math.abs(fit.r),
    residualRms: Math.sqrt(residual / count),
  };
}

/**
 * Glyph ink bbox inside a region, independent of the theme direction: the region median is the paper, and the ink
 * is everything far from it (text is always the extreme against its paper, dark-on-light and light-on-dark alike).
 * A relative threshold (share of the largest colour distance) keeps paper and faint antialiasing out, so the bbox
 * is the glyph extent rather than the whole region. Returns screen px `{ left, top, width, height, count }`.
 */
export function inkBBox(img, rect, share = 0.35) {
  const r = clampRect(rect, img.width, img.height);
  const median = medianColor(img, r);
  const entries = [];
  let maxDistance = 0;
  for (let y = r.top; y < r.top + r.height; y += 1) {
    for (let x = r.left; x < r.left + r.width; x += 1) {
      const offset = pixelOffset(img, x, y);
      const distance = Math.hypot(
        img.data[offset] - median.r,
        img.data[offset + 1] - median.g,
        img.data[offset + 2] - median.b,
      );
      entries.push({ x, y, distance });
      if (distance > maxDistance) maxDistance = distance;
    }
  }
  if (!(maxDistance > 0)) return null;
  const threshold = maxDistance * share;
  let top = entries.filter((entry) => entry.distance >= threshold);
  if (top.length === 0) {
    top = [...entries].sort((a, b) => b.distance - a.distance).slice(0, 1);
  }
  let left = Infinity;
  let right = -Infinity;
  let up = Infinity;
  let down = -Infinity;
  for (const entry of top) {
    if (entry.x < left) left = entry.x;
    if (entry.x > right) right = entry.x;
    if (entry.y < up) up = entry.y;
    if (entry.y > down) down = entry.y;
  }
  return { left, top: up, width: right - left + 1, height: down - up + 1, count: top.length };
}

/** Largest edge delta (px) between two boxes: 0 when they coincide. */
export function bboxDelta(a, b) {
  return Math.max(
    Math.abs(a.left - b.left),
    Math.abs(a.top - b.top),
    Math.abs(a.left + a.width - (b.left + b.width)),
    Math.abs(a.top + a.height - (b.top + b.height)),
  );
}

/** Share of `inner`'s area that lies inside `outer` (0..1). */
export function intersectionFraction(inner, outer) {
  const x1 = Math.max(inner.left, outer.left);
  const y1 = Math.max(inner.top, outer.top);
  const x2 = Math.min(inner.left + inner.width, outer.left + outer.width);
  const y2 = Math.min(inner.top + inner.height, outer.top + outer.height);
  const overlap = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const area = Math.max(1, inner.width * inner.height);
  return Math.min(1, overlap / area);
}

/**
 * BBox of the pixels that differ between two screenshots inside a region (used to locate the painted highlight:
 * the only thing that changes between the candidate shot and the highlight shot). `threshold` per channel
 * ignores 8-bit noise. Returns null when nothing changed.
 */
export function paintedBBox(a, b, rect, threshold = 2) {
  if (a.width !== b.width || a.height !== b.height)
    throw new RangeError('screenshot size mismatch');
  const r = clampRect(rect, a.width, a.height);
  let left = Infinity;
  let right = -Infinity;
  let up = Infinity;
  let down = -Infinity;
  let count = 0;
  for (let y = r.top; y < r.top + r.height; y += 1) {
    for (let x = r.left; x < r.left + r.width; x += 1) {
      const offset = pixelOffset(a, x, y);
      if (
        Math.abs(a.data[offset] - b.data[offset]) > threshold ||
        Math.abs(a.data[offset + 1] - b.data[offset + 1]) > threshold ||
        Math.abs(a.data[offset + 2] - b.data[offset + 2]) > threshold
      ) {
        count += 1;
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < up) up = y;
        if (y > down) down = y;
      }
    }
  }
  return count === 0
    ? null
    : { left, top: up, width: right - left + 1, height: down - up + 1, count };
}

/**
 * Highlight box vs text box. `textBox` is the real PDF.js text-item box (the source the product's
 * text layer and highlight rects use), `region` is that box expanded a few px. The ink bbox is measured from the
 * candidate screenshot (no highlight), the painted highlight box from the difference between the highlight shot
 * and the candidate shot.
 */
export function measureHighlight({ referenceShot, candidateShot, highlightShot, textBox, region }) {
  const ink = inkBBox(candidateShot, region);
  const referenceInk = inkBBox(referenceShot, region);
  const painted = paintedBBox(highlightShot, candidateShot, region);
  if (ink === null || referenceInk === null) {
    return {
      inkBox: ink,
      inkShiftPx: Number.POSITIVE_INFINITY,
      paintedBox: painted,
      paintedVsTextBoxPx: painted === null ? null : bboxDelta(painted, textBox),
      intersection: 0,
    };
  }
  return {
    inkBox: ink,
    inkShiftPx: bboxDelta(ink, referenceInk),
    paintedBox: painted,
    paintedVsTextBoxPx: painted === null ? null : bboxDelta(painted, textBox),
    intersection: intersectionFraction(ink, textBox),
  };
}

// ------------------------------------------------------------------------------------------- synthetic PDF

/** HSL-free HSV -> RGB (0..255), deterministic. */
function hsvToRgb(h, s, v) {
  const c = v * s;
  const hp = h / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let rgb;
  if (hp < 1) rgb = [c, x, 0];
  else if (hp < 2) rgb = [x, c, 0];
  else if (hp < 3) rgb = [0, c, x];
  else if (hp < 4) rgb = [0, x, c];
  else if (hp < 5) rgb = [x, 0, c];
  else rgb = [c, 0, x];
  const m = v - c;
  return rgb.map((value) => Math.round((value + m) * 255));
}

/**
 * The 64x64 DeviceRGB bench image: a hue sweep on top, eight solid stripes below (pure red, green, blue, white,
 * black, yellow, cyan, magenta). Colour AND luminance structure, so distortion and structure can both be read.
 */
export function benchImageRgb() {
  const side = BENCH_PDF.image.side;
  const stripes = [
    [220, 40, 40],
    [40, 180, 60],
    [40, 80, 220],
    [250, 250, 250],
    [10, 10, 10],
    [240, 220, 40],
    [40, 220, 220],
    [220, 40, 220],
  ];
  const out = Buffer.alloc(side * side * 3);
  let offset = 0;
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      if (y < side / 2) {
        const [r, g, b] = hsvToRgb((x / side) * 360, 0.9, 0.3 + 0.65 * (y / (side / 2 - 1)));
        out[offset] = r;
        out[offset + 1] = g;
        out[offset + 2] = b;
      } else {
        const stripe =
          stripes[Math.min(stripes.length - 1, Math.floor((x / side) * stripes.length))];
        out[offset] = stripe[0];
        out[offset + 1] = stripe[1];
        out[offset + 2] = stripe[2];
      }
      offset += 3;
    }
  }
  return out;
}

/**
 * Content stream of one bench page: black text, two filled rects, a stroked path, a bezier, one solid black
 * rect (>= 2% of the page area, so the darkest-2% ink mask is pure black rather than a coloured shape) and
 * the colour image.
 */
export function benchPageContent(pageNumber, pageCount) {
  return (
    [
      '0 0 0 rg',
      'BT /F1 22 Tf 1 0 0 1 60 770 Tm (BookSmith page theme bench) Tj ET',
      `BT /F1 11 Tf 1 0 0 1 60 742 Tm (Page ${pageNumber} of ${pageCount}. Black text on white paper. 0123456789) Tj ET`,
      'BT /F1 11 Tf 1 0 0 1 60 724 Tm (The quick brown fox jumps over the lazy dog.) Tj ET',
      'q 0.20 0.35 0.70 rg 60 560 180 90 re f Q',
      'q 0.85 0.30 0.15 rg 260 560 180 90 re f Q',
      'q 0 0 0 RG 3 w 60 500 m 440 540 l 60 540 l S Q',
      'q 0.15 0.60 0.35 rg 60 430 m 120 520 220 520 280 430 c 340 340 400 430 440 430 c f Q',
      'q 0 0 0 rg 300 430 120 90 re f Q',
      'q 220 0 0 220 60 140 cm /Im0 Do Q',
    ].join('\n') + '\n'
  );
}

/**
 * Builds the synthetic bench PDF (PDF 1.4, classic xref, no dependency): text + vector shapes + one colour
 * image per page. Deterministic bytes for a given page count.
 * @param {{ pages?: number }} [options]
 * @returns {Buffer}
 */
export function buildBenchPdf(options = {}) {
  const pageCount = options.pages ?? BENCH_PDF.pages;
  if (!Number.isInteger(pageCount) || pageCount < 1) throw new TypeError('pages must be >= 1');
  const side = BENCH_PDF.image.side;
  const imageData = zlib.deflateSync(benchImageRgb());
  const total = 4 + pageCount * 2;
  const offsets = new Array(total + 1).fill(0);
  const parts = [];
  let offset = 0;
  const push = (chunk) => {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'latin1');
    parts.push(bytes);
    offset += bytes.length;
  };
  const object = (id, body) => {
    offsets[id] = offset;
    push(`${id} 0 obj\n`);
    push(body);
    push('\nendobj\n');
  };

  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  const kids = [];
  for (let i = 0; i < pageCount; i += 1) kids.push(`${5 + i * 2} 0 R`);
  object(2, `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pageCount} >>`);
  object(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  object(
    4,
    Buffer.concat([
      Buffer.from(
        `<< /Type /XObject /Subtype /Image /Width ${side} /Height ${side} /ColorSpace /DeviceRGB ` +
          `/BitsPerComponent 8 /Filter /FlateDecode /Length ${imageData.length} >>\nstream\n`,
        'latin1',
      ),
      imageData,
      Buffer.from('\nendstream', 'latin1'),
    ]),
  );
  for (let i = 0; i < pageCount; i += 1) {
    const pageId = 5 + i * 2;
    const contentId = pageId + 1;
    object(
      pageId,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${BENCH_PDF.width} ${BENCH_PDF.height}] ` +
        `/Resources << /Font << /F1 3 0 R >> /XObject << /Im0 4 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    const content = Buffer.from(benchPageContent(i + 1, pageCount), 'latin1');
    object(
      contentId,
      Buffer.concat([
        Buffer.from(`<< /Length ${content.length} >>\nstream\n`, 'latin1'),
        content,
        Buffer.from('endstream', 'latin1'),
      ]),
    );
  }

  const xrefOffset = offset;
  const xref = [`xref\n0 ${total + 1}\n`, '0000000000 65535 f \n'];
  for (let id = 1; id <= total; id += 1) {
    xref.push(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  }
  push(xref.join(''));
  push(`trailer\n<< /Size ${total + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`);
  return Buffer.concat(parts);
}

// ------------------------------------------------------------------------------------------- harness page

const HARNESS_JS = [
  "import * as pdfjs from '/pdfjs/pdf.mjs';",
  "pdfjs.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs';",
  '',
  "const canvas = document.getElementById('page');",
  "const sheet = document.getElementById('sheet');",
  "const matrixEl = document.getElementById('bs-page-matrix');",
  'const state = { doc: null, viewport: null, pageNumber: 1, textBox: null };',
  '',
  'function frames() {',
  '  return new Promise((resolve) => {',
  '    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));',
  '  });',
  '}',
  '',
  'async function renderPage(pageNumber, colors) {',
  '  const page = await state.doc.getPage(pageNumber);',
  '  const viewport = page.getViewport({ scale: 1 });',
  '  canvas.width = Math.floor(viewport.width);',
  '  canvas.height = Math.floor(viewport.height);',
  "  canvas.style.width = viewport.width + 'px';",
  "  canvas.style.height = viewport.height + 'px';",
  '  const params = { canvas: canvas, viewport: viewport };',
  '  if (colors) params.pageColors = { foreground: colors.text, background: colors.bg };',
  '  await page.render(params).promise;',
  '  state.viewport = viewport;',
  '  state.pageNumber = pageNumber;',
  '  await frames();',
  '  return { pageNumber: pageNumber, width: viewport.width, height: viewport.height };',
  '}',
  '',
  'function applyMode(mode, colors, matrix) {',
  "  canvas.style.filter = mode === 'a2' ? 'url(#bs-page-map)' : 'none';",
  '  if (colors) sheet.style.setProperty("--bs-reader-bg", colors.bg);',
  '  if (mode === "a2" && matrix) matrixEl.setAttribute("values", matrix);',
  '}',
  '',
  'window.__bench = {',
  '  ready: false,',
  '  async load() {',
  "    state.doc = await pdfjs.getDocument({ url: '/bench.pdf', standardFontDataUrl: '/standard_fonts/', useSystemFonts: false }).promise;",
  '    return { pages: state.doc.numPages };',
  '  },',
  '  async prepare(mode, colors, matrix, pageNumber) {',
  '    applyMode(mode, colors, matrix);',
  "    return renderPage(pageNumber, mode === 'b' ? colors : null);",
  '  },',
  '  // The title text item box, with the same geometry PDF.js TextLayer uses: left = tx[4], top = tx[5] -',
  '  // fontAscent, where fontAscent comes from the canvas font metrics (0.8 fallback), so the box covers the',
  '  // descenders as well. This is the source the product text layer and its highlight rects come from.',
  '  async textBox() {',
  '    if (state.textBox) return state.textBox;',
  '    const page = await state.doc.getPage(state.pageNumber);',
  '    const content = await page.getTextContent();',
  '    const item = content.items.find((it) => typeof it.str === "string" && it.str.indexOf("BookSmith page theme bench") !== -1);',
  '    if (!item) throw new Error("bench title text item not found");',
  '    const tx = pdfjs.Util.transform(state.viewport.transform, item.transform);',
  '    const fontHeight = Math.hypot(tx[2], tx[3]);',
  '    const ctx = document.createElement("canvas").getContext("2d");',
  '    ctx.font = fontHeight + "px sans-serif";',
  '    const metrics = ctx.measureText("");',
  '    const ascent = metrics.fontBoundingBoxAscent;',
  '    const descent = Math.abs(metrics.fontBoundingBoxDescent);',
  '    const ratio = ascent ? ascent / (ascent + descent) : 0.8;',
  '    state.textBox = { left: tx[4], top: tx[5] - fontHeight * ratio, width: item.width * state.viewport.scale, height: fontHeight };',
  '    return state.textBox;',
  '  },',
  '  // Synthetic highlight overlay at the text box (product style: semi-transparent layer above the canvas).',
  '  async highlight(on) {',
  '    let div = document.getElementById("bs-highlight");',
  '    if (!on) {',
  '      if (div) div.remove();',
  '      await frames();',
  '      return null;',
  '    }',
  '    const box = await this.textBox();',
  '    if (!div) {',
  '      div = document.createElement("div");',
  '      div.id = "bs-highlight";',
  '      div.style.position = "absolute";',
  '      div.style.pointerEvents = "none";',
  '      div.style.background = "rgba(245, 197, 24, 0.40)";',
  '      document.body.appendChild(div);',
  '    }',
  '    const c = canvas.getBoundingClientRect();',
  '    const rect = { left: c.left + box.left, top: c.top + box.top, width: box.width, height: box.height };',
  '    div.style.left = rect.left + "px";',
  '    div.style.top = rect.top + "px";',
  '    div.style.width = rect.width + "px";',
  '    div.style.height = rect.height + "px";',
  '    await frames();',
  '    return rect;',
  '  },',
  '  async switchTo(mode, colors, matrix) {',
  '    const started = performance.now();',
  '    applyMode(mode, colors, matrix);',
  "    if (mode === 'b') await renderPage(state.pageNumber, colors);",
  '    else await frames();',
  '    return performance.now() - started;',
  '  },',
  '  async turn(pageNumber, colors) {',
  '    const started = performance.now();',
  '    await renderPage(pageNumber, colors);',
  '    return performance.now() - started;',
  '  },',
  '  async shotReady() {',
  '    await frames();',
  '  },',
  '  geometry() {',
  '    const c = canvas.getBoundingClientRect();',
  '    const s = sheet.getBoundingClientRect();',
  '    const p1 = state.viewport.convertToViewportPoint(60, 140);',
  '    const p2 = state.viewport.convertToViewportPoint(280, 360);',
  '    return {',
  '      canvas: { left: c.left, top: c.top, width: c.width, height: c.height },',
  '      sheet: { left: s.left, top: s.top, width: s.width, height: s.height },',
  '      image: {',
  '        left: c.left + Math.min(p1[0], p2[0]),',
  '        top: c.top + Math.min(p1[1], p2[1]),',
  '        width: Math.abs(p2[0] - p1[0]),',
  '        height: Math.abs(p2[1] - p1[1]),',
  '      },',
  '    };',
  '  },',
  '};',
  'window.__bench.ready = true;',
].join('\n');

function harnessHtml() {
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<title>BookSmith UR6 page-theme bench</title>',
    '<style>',
    '  html, body { margin: 0; padding: 0; background: #808080; overflow: hidden; }',
    '  #sheet { position: absolute; left: 0; top: 0; padding: 24px; background: var(--bs-reader-bg, #ffffff); }',
    '  canvas { display: block; }',
    '</style>',
    '</head>',
    '<body>',
    '<svg width="0" height="0" style="position:absolute" aria-hidden="true">',
    '  <filter id="bs-page-map" color-interpolation-filters="sRGB" x="0" y="0" width="1" height="1">',
    '    <feColorMatrix id="bs-page-matrix" type="matrix" values="1 0 0 0 0 0 1 0 0 0 0 0 1 0 0 0 0 0 1 0"></feColorMatrix>',
    '  </filter>',
    '</svg>',
    '<div id="sheet"><canvas id="page"></canvas></div>',
    '<script type="module" src="/harness.mjs"></script>',
    '</body>',
    '</html>',
  ].join('\n');
}

/** Serves the harness page and the real pdfjs-dist files from 127.0.0.1 on an ephemeral port. */
async function startHarnessServer(pdfBuffer) {
  const send = (res, status, type, body) => {
    res.writeHead(status, {
      'content-type': type,
      'content-length': body.length,
      'cache-control': 'no-store',
    });
    res.end(body);
  };
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    if (pathname === '/' || pathname === '/index.html') {
      send(res, 200, 'text/html; charset=utf-8', Buffer.from(harnessHtml()));
      return;
    }
    if (pathname === '/harness.mjs') {
      send(res, 200, 'text/javascript; charset=utf-8', Buffer.from(HARNESS_JS));
      return;
    }
    if (pathname === '/bench.pdf') {
      send(res, 200, 'application/pdf', pdfBuffer);
      return;
    }
    if (pathname === '/pdfjs/pdf.mjs' && fs.existsSync(PDFJS_BUILD)) {
      send(res, 200, 'text/javascript; charset=utf-8', fs.readFileSync(PDFJS_BUILD));
      return;
    }
    if (pathname === '/pdfjs/pdf.worker.min.mjs' && fs.existsSync(WORKER_PATH)) {
      send(res, 200, 'text/javascript; charset=utf-8', fs.readFileSync(WORKER_PATH));
      return;
    }
    if (pathname.startsWith('/standard_fonts/')) {
      const file = path.join(FONTS_DIR, path.basename(pathname));
      if (fs.existsSync(file)) {
        send(res, 200, 'application/octet-stream', fs.readFileSync(file));
        return;
      }
    }
    send(res, 404, 'text/plain; charset=utf-8', Buffer.from('not found'));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return {
    base: `http://127.0.0.1:${address.port}/`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

// ------------------------------------------------------------------------------------------- evaluation

/**
 * Checks one candidate against the thresholds: margin/ink/contrast (rule b), the theme-switch target and,
 * for A2 only, the page-turn p95 rule (a). The colour-image metrics are INFORMATIONAL (the image
 * note is not an acceptance criterion), so they are reported per theme but never added to `failures`.
 * @param {'a2'|'b'} candidate
 * @param {object} measurements
 */
export function evaluateCandidate(candidate, measurements) {
  const failures = [];
  const perTheme = {};
  for (const themeName of measurements.themes) {
    const pixels = measurements.pixels[candidate][themeName];
    const switches = measurements.switches[candidate][themeName];
    const turns = measurements.turns[candidate][themeName];
    const themeFailures = [];
    if (pixels.marginDev > LIMITS.marginChannelMax) {
      themeFailures.push(
        `page margin ${hexOf(pixels.margin)} is ${pixels.marginDev} from --bs-reader-bg ` +
          `${measurements.themesHex[themeName].bgHex} (limit ${LIMITS.marginChannelMax})`,
      );
    }
    if (pixels.inkDev > LIMITS.inkChannelMax) {
      themeFailures.push(
        `ink ${hexOf(pixels.ink)} is ${pixels.inkDev} from --bs-reader-text ` +
          `${measurements.themesHex[themeName].textHex} (limit ${LIMITS.inkChannelMax})`,
      );
    }
    if (!(pixels.contrast >= LIMITS.contrastMin)) {
      themeFailures.push(
        `ink/paper contrast ${pixels.contrast.toFixed(2)} is below ${LIMITS.contrastMin}`,
      );
    }
    if (switches > LIMITS.themeSwitchMsMax) {
      themeFailures.push(
        `theme switch ${switches.toFixed(1)} ms is not below ${LIMITS.themeSwitchMsMax} ms`,
      );
    }
    // Informational only (never a failure): does the known two-tone trade-off stay inside the documented bounds?
    const imageWithinBounds =
      pixels.image.distanceNorm <= IMAGE_BOUNDS.distanceNormMax &&
      pixels.image.correlationAbs >= IMAGE_BOUNDS.correlationAbsMin &&
      pixels.image.residualRms <= IMAGE_BOUNDS.residualRmsMax;
    perTheme[themeName] = {
      p50: percentile(turns, 50),
      p95: percentile(turns, 95),
      switchMs: switches,
      ...pixels,
      imageWithinBounds,
      failures: themeFailures,
    };
    for (const failure of themeFailures) failures.push(`${themeName}: ${failure}`);
  }

  const baselineP95 = percentile(measurements.baselineTurns, 95);
  const worstP95 = Math.max(...measurements.themes.map((t) => perTheme[t].p95));
  if (candidate === 'a2' && worstP95 > baselineP95 + LIMITS.pageTurnP95DeltaMsMax) {
    failures.push(
      `page turn p95 ${worstP95.toFixed(1)} ms exceeds the unfiltered baseline ${baselineP95.toFixed(1)} ms ` +
        `by more than ${LIMITS.pageTurnP95DeltaMsMax} ms`,
    );
  }
  return {
    candidate,
    ok: failures.length === 0,
    failures,
    perTheme,
    pageTurn: {
      baselineP50: percentile(measurements.baselineTurns, 50),
      baselineP95,
      worstP50: Math.max(...measurements.themes.map((t) => perTheme[t].p50)),
      worstP95,
      deltaP95: worstP95 - baselineP95,
    },
  };
}

/**
 * The selection rule: A2 is the default; B is chosen only when A2 fails (a) the +10 ms p95
 * page-turn rule, (b) the margin/ink/contrast thresholds, or the <200 ms theme-switch target. Image
 * metrics and B's own thresholds are informational and never flip the choice.
 */
export function decide(measurements) {
  const a2 = evaluateCandidate('a2', measurements);
  const b = evaluateCandidate('b', measurements);
  return {
    a2,
    b,
    choice: a2.ok ? 'A2' : 'B',
    reason: a2.ok
      ? 'A2 passed every plan threshold; it is the default per the plan.'
      : `A2 failed ${a2.failures.length} plan threshold(s); the plan selects B (the image metrics are informational).`,
  };
}

// ------------------------------------------------------------------------------------------- bench run

/** Availability of every input, with the reason for each miss. */
export async function benchAvailability() {
  const playwright = await optionalImport('playwright-core');
  const pngjs = await optionalImport('pngjs');
  return {
    playwright: playwright !== null,
    pngjs: pngjs !== null,
    headlessShell: findHeadlessShell(),
    pdfjsBuild: fs.existsSync(PDFJS_BUILD),
    worker: fs.existsSync(WORKER_PATH),
    fonts: fs.existsSync(FONTS_DIR),
    tokens: fs.existsSync(TOKENS_PATH),
  };
}

export function availabilityProblems(availability) {
  const problems = [];
  if (!availability.playwright) problems.push('playwright-core is not installed');
  if (!availability.pngjs) problems.push('pngjs is not installed');
  if (availability.headlessShell === null) problems.push('headless Chromium is not installed');
  if (!availability.pdfjsBuild) problems.push('node_modules/pdfjs-dist/build/pdf.mjs is missing');
  if (!availability.worker) problems.push('public/pdfjs/pdf.worker.min.mjs is missing');
  if (!availability.fonts) problems.push('public/pdfjs/standard_fonts is missing');
  if (!availability.tokens) problems.push('docs/design/identity/tokens.css is missing');
  return problems;
}

/** Runs the whole bench. Throws when an input is unavailable (callers decide exit codes). */
export async function runBench({ log = () => {} } = {}) {
  const availability = await benchAvailability();
  const problems = availabilityProblems(availability);
  if (problems.length > 0) throw new Error(`bench unavailable: ${problems.join('; ')}`);
  const pngjs = await optionalImport('pngjs');

  const tokensCss = fs.readFileSync(TOKENS_PATH, 'utf8');
  const themesHex = parseReadingThemes(tokensCss);
  const themes = READING_THEMES.filter((name) => themesHex[name] !== undefined);
  const missingThemes = READING_THEMES.filter((name) => themesHex[name] === undefined);
  if (missingThemes.length > 0) {
    throw new Error(`tokens.css is missing reading themes: ${missingThemes.join(', ')}`);
  }
  const matrices = {};
  for (const name of themes) matrices[name] = filterMatrix(themesHex[name]);

  const pdfBuffer = buildBenchPdf();
  const server = await startHarnessServer(pdfBuffer);
  const browser = await launchHeadless({ scrollbars: 'hide' });
  const consoleErrors = [];
  let result;
  try {
    const context = await browser.newContext({
      viewport: VIEWPORT,
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });
    page.on('pageerror', (error) => consoleErrors.push(String(error)));
    await page.goto(server.base, { waitUntil: 'load' });
    await page.waitForFunction(
      () => window.__bench !== undefined && window.__bench.ready === true,
      undefined,
      { timeout: 30_000 },
    );
    const cdp = await context.newCDPSession(page);

    const shot = async () => {
      await page.evaluate(() => window.__bench.shotReady());
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
      return decodePng(pngjs, Buffer.from(data, 'base64'));
    };

    const { pages } = await page.evaluate(() => window.__bench.load());
    log(`pdfjs: ${pages} synthetic pages, ${themes.length} reading themes`);

    const prepare = (mode, theme) =>
      page.evaluate(
        (args) => window.__bench.prepare(args.mode, args.colors, args.matrix, args.pageNumber),
        {
          mode,
          colors: theme === null ? null : { bg: theme.bgHex, text: theme.textHex },
          matrix: theme === null ? null : matrices[theme.name],
          pageNumber: SCREEN_PAGE,
        },
      );

    // The unfiltered reference: ink mask and image colours. Its sheet paper is the default reading theme.
    await prepare('baseline', { name: 'paper', ...themesHex.paper });
    const geometry = await page.evaluate(() => window.__bench.geometry());
    const canvasRect = geometry.canvas;
    const sheetRect = geometry.sheet;
    const imageRect = {
      left: geometry.image.left + 2,
      top: geometry.image.top + 2,
      width: geometry.image.width - 4,
      height: geometry.image.height - 4,
    };
    const marginRect = {
      left: canvasRect.left + 8,
      top: canvasRect.top + 6,
      width: canvasRect.width - 16,
      height: 10,
    };
    const sheetMarginRect = {
      left: sheetRect.left + 4,
      top: sheetRect.top + canvasRect.height / 2,
      width: 12,
      height: 20,
    };
    const baselineShot = await shot();
    // Harness sanity, not a candidate check: the sheet paper behind the canvas must carry the theme background.
    // The candidate's own paper is measured by the margin check below; if this drifts, the harness CSS is not
    // wired and every number would be suspect.
    const sheetMarginDev = maxChannelDelta(
      medianColor(baselineShot, sheetMarginRect),
      themesHex.paper.bg,
    );
    if (sheetMarginDev > LIMITS.marginChannelMax) {
      throw new Error(
        `harness sheet background is ${sheetMarginDev} (0-255) away from --bs-reader-bg; check the harness CSS`,
      );
    }
    const inkMask = darkestPixels(baselineShot, canvasRect, 0.02);
    if (inkMask[0].luma > 128) {
      throw new Error('bench page has no black ink; the ink mask would be meaningless');
    }
    // The highlight rect comes from the real PDF.js text item (the same source the product's text
    // layer and its highlight rects use). The glyph bbox is measured from screenshots; the region is the text box
    // expanded by 4 px so the bbox is not clipped.
    const textBoxRel = await page.evaluate(() => window.__bench.textBox());
    const textBox = {
      left: canvasRect.left + textBoxRel.left,
      top: canvasRect.top + textBoxRel.top,
      width: textBoxRel.width,
      height: textBoxRel.height,
    };
    const textRegion = {
      left: textBox.left - 4,
      top: textBox.top - 4,
      width: textBox.width + 8,
      height: textBox.height + 8,
    };
    const baselineInk = inkBBox(baselineShot, textRegion);
    const baselineIntersection =
      baselineInk === null ? 0 : intersectionFraction(baselineInk, textBox);
    const centre = (box) => ({ x: box.left + box.width / 2, y: box.top + box.height / 2 });
    const centreOffset =
      baselineInk === null
        ? Infinity
        : Math.hypot(
            centre(baselineInk).x - centre(textBox).x,
            centre(baselineInk).y - centre(textBox).y,
          );
    if (baselineIntersection < LIMITS.highlightIntersectionMin || centreOffset > 8) {
      log(
        `DEBUG textBox ${JSON.stringify(textBoxRel)} ink ${JSON.stringify(baselineInk)} ` +
          `intersection ${baselineIntersection.toFixed(3)} centre ${centreOffset.toFixed(1)}`,
      );
      throw new Error(
        `text box does not match the rendered glyphs (intersection ${baselineIntersection.toFixed(3)}, ` +
          `centre offset ${centreOffset.toFixed(1)} px); the highlight check would be meaningless`,
      );
    }
    log(
      `ink mask: ${inkMask.length} px, darkest luma ${inkMask[0].luma.toFixed(1)}; ` +
        `image ${Math.round(imageRect.width)}x${Math.round(imageRect.height)} px; ` +
        `text box ${Math.round(textBox.width)}x${Math.round(textBox.height)} px ` +
        `(glyph intersection ${baselineIntersection.toFixed(3)})`,
    );

    // Screenshots + theme-switch timings. For A2 the switch is attribute-only (no re-render); for B it re-renders.
    // Each sample is a REAL change (untimed switch back to the previous theme, then a timed switch to the target).
    const pixels = { a2: {}, b: {} };
    const switches = { a2: {}, b: {} };
    const switchTo = (mode, theme) =>
      page.evaluate((args) => window.__bench.switchTo(args.mode, args.colors, args.matrix), {
        mode,
        colors: { bg: theme.bgHex, text: theme.textHex },
        matrix: mode === 'a2' ? matrices[theme.name] : null,
      });
    const measureSwitch = async (mode, theme, fromTheme) => {
      const samples = [];
      for (let i = 0; i < SWITCH_REPEATS; i += 1) {
        if (fromTheme !== null) await switchTo(mode, fromTheme);
        samples.push(await switchTo(mode, theme));
      }
      return percentile(samples, 50);
    };
    const analyse = (theme, candidateShot, highlight) => {
      const margin = medianColor(candidateShot, marginRect);
      const ink = meanColorAt(candidateShot, inkMask);
      return {
        margin,
        marginDev: maxChannelDelta(margin, theme.bg),
        ink,
        inkDev: maxChannelDelta(ink, theme.text),
        contrast: contrastRatio(ink, margin),
        image: imageComparison(baselineShot, candidateShot, imageRect),
        highlight,
      };
    };

    for (const mode of ['a2', 'b']) {
      let previous = null;
      for (const name of themes) {
        const theme = { name, ...themesHex[name] };
        if (previous === null) {
          await prepare(mode, theme);
        } else {
          // One measured switch into this theme; the same call leaves the page ready for the screenshot.
          switches[mode][name] = await measureSwitch(mode, theme, previous);
        }
        const candidateShot = await shot();
        // Before/after screenshots: the candidate shot, then the same canvas with the synthetic highlight
        // painted at the text box (the only difference between the two shots).
        const highlightRect = await page.evaluate(() => window.__bench.highlight(true));
        const highlightShot = await shot();
        await page.evaluate(() => window.__bench.highlight(false));
        const highlight = measureHighlight({
          referenceShot: baselineShot,
          candidateShot,
          highlightShot,
          textBox,
          region: textRegion,
        });
        highlight.domBox = highlightRect;
        pixels[mode][name] = analyse(theme, candidateShot, highlight);
        log(
          `${mode} ${name}: marginΔ ${pixels[mode][name].marginDev}, inkΔ ${pixels[mode][name].inkDev}, ` +
            `contrast ${pixels[mode][name].contrast.toFixed(2)}, glyphΔ ${highlight.inkShiftPx} px, ` +
            `highlight ${highlight.paintedVsTextBoxPx === null ? 'n/a' : highlight.paintedVsTextBoxPx.toFixed(1)} px, ` +
            `intersection ${highlight.intersection.toFixed(3)}`,
        );
        previous = theme;
      }
      // The first theme was prepared without a measured switch; time its switch from the last theme back to it.
      switches[mode][themes[0]] = await measureSwitch(
        mode,
        { name: themes[0], ...themesHex[themes[0]] },
        previous,
      );
    }

    // Highlight alignment assertions: the filter must not move the rendered glyphs and the synthetic highlight must sit
    // on the text box in every theme (the highlight layer is DOM and must stay aligned under the filtered canvas).
    for (const mode of ['a2', 'b']) {
      for (const name of themes) {
        const highlight = pixels[mode][name].highlight;
        if (highlight.inkShiftPx > LIMITS.highlightInkShiftPxMax) {
          throw new Error(
            `${mode} ${name}: rendered glyph bbox moved ${highlight.inkShiftPx} px against the unfiltered render ` +
              `(limit ${LIMITS.highlightInkShiftPxMax})`,
          );
        }
        if (
          highlight.paintedVsTextBoxPx === null ||
          highlight.paintedVsTextBoxPx > LIMITS.highlightBoxDeltaPxMax
        ) {
          throw new Error(
            `${mode} ${name}: painted highlight box is ${highlight.paintedVsTextBoxPx} px from the text box ` +
              `(limit ${LIMITS.highlightBoxDeltaPxMax})`,
          );
        }
        if (highlight.intersection < LIMITS.highlightIntersectionMin) {
          throw new Error(
            `${mode} ${name}: only ${(highlight.intersection * 100).toFixed(1)}% of the glyph ink sits inside ` +
              `the highlight box (limit ${LIMITS.highlightIntersectionMin * 100}%)`,
          );
        }
      }
    }

    // Page turns. Baseline once; A2 and B per theme (both are measured across all five themes).
    const measureTurns = async (mode, theme) => {
      await page.evaluate(
        (args) => window.__bench.prepare(args.mode, args.colors, args.matrix, args.pageNumber),
        {
          mode,
          colors: theme === null ? null : { bg: theme.bgHex, text: theme.textHex },
          matrix: theme === null ? null : matrices[theme.name],
          pageNumber: 1,
        },
      );
      // Baseline gets the same warm-up as the candidates: a cold first measurement would inflate the
      // reference p95 and loosen the +10 ms gate.
      for (let i = 0; i < WARMUP_TURNS; i += 1) {
        await page.evaluate((args) => window.__bench.turn(args.pageNumber, args.colors), {
          pageNumber: (i % pages) + 1,
          colors: mode === 'b' ? { bg: theme.bgHex, text: theme.textHex } : null,
        });
      }
      return page.evaluate(
        (args) => {
          const out = [];
          return (async () => {
            for (let i = 0; i < args.count; i += 1) {
              out.push(
                await window.__bench.turn(
                  (i % args.pages) + 1,
                  args.mode === 'b' ? args.colors : null,
                ),
              );
            }
            return out;
          })();
        },
        {
          mode,
          count: TURNS,
          pages,
          colors: theme === null ? null : { bg: theme.bgHex, text: theme.textHex },
        },
      );
    };

    const baselineTurns = await measureTurns('baseline', null);
    log(
      `baseline turns p50 ${percentile(baselineTurns, 50).toFixed(1)} ms ` +
        `p95 ${percentile(baselineTurns, 95).toFixed(1)} ms`,
    );
    const turns = { a2: {}, b: {} };
    for (const mode of ['a2', 'b']) {
      for (const name of themes) {
        turns[mode][name] = await measureTurns(mode, { name, ...themesHex[name] });
      }
    }

    const measurements = {
      themes,
      themesHex,
      matrices,
      baselineTurns,
      turns,
      switches,
      pixels,
    };
    const decision = decide(measurements);

    let pdfjsVersion = null;
    try {
      pdfjsVersion = JSON.parse(fs.readFileSync(PDFJS_PACKAGE, 'utf8')).version;
    } catch {
      pdfjsVersion = null;
    }
    result = {
      meta: {
        node: process.version,
        platform: `${process.platform} ${process.arch}`,
        chrome: browser.version(),
        pdfjsVersion,
        headlessShell: availability.headlessShell,
        viewport: VIEWPORT,
        screenPage: SCREEN_PAGE,
        turns: TURNS,
        tokens: 'docs/design/identity/tokens.css',
        tokensSha256: crypto.createHash('sha256').update(tokensCss).digest('hex'),
        baselineShot: { width: baselineShot.width, height: baselineShot.height },
      },
      geometry: { canvas: canvasRect, image: imageRect, inkPixels: inkMask.length },
      limits: LIMITS,
      imageBounds: IMAGE_BOUNDS,
      baseline: {
        turnsP50: percentile(baselineTurns, 50),
        turnsP95: percentile(baselineTurns, 95),
      },
      decision,
      consoleErrors,
    };
  } finally {
    await browser.close().catch(() => undefined);
    await server.close();
  }
  return result;
}

// ------------------------------------------------------------------------------------------- printing

const pct = (value) => `${value.toFixed(1)}`;

/** Human-readable numbers table. */
export function formatReport(result) {
  const lines = [];
  const { decision } = result;
  lines.push(
    `UR6.0 page-theme bench — ${result.meta.chrome}, pdfjs ${result.meta.pdfjsVersion}, ` +
      `${result.meta.turns} turns, tokens ${result.meta.tokensSha256.slice(0, 12)}`,
  );
  lines.push(
    `baseline page turn: p50 ${pct(result.baseline.turnsP50)} ms, p95 ${pct(
      result.baseline.turnsP95,
    )} ms`,
  );
  lines.push('');
  lines.push(
    'candidate theme   marginΔ inkΔ contrast glyphΔ hlBoxΔ hlInt imgDist imgNorm |r|    resid switchMs p50    p95',
  );
  for (const candidate of [decision.a2, decision.b]) {
    for (const name of Object.keys(candidate.perTheme)) {
      const t = candidate.perTheme[name];
      lines.push(
        [
          candidate.candidate.padEnd(9),
          name.padEnd(8),
          String(t.marginDev).padStart(6),
          String(t.inkDev).padStart(4),
          t.contrast.toFixed(2).padStart(8),
          String(t.highlight.inkShiftPx).padStart(6),
          (t.highlight.paintedVsTextBoxPx === null
            ? 'n/a'
            : t.highlight.paintedVsTextBoxPx.toFixed(1)
          ).padStart(6),
          t.highlight.intersection.toFixed(3).padStart(5),
          t.image.meanDistance.toFixed(1).padStart(7),
          t.image.distanceNorm.toFixed(3).padStart(7),
          t.image.correlationAbs.toFixed(3).padStart(5),
          t.image.residualRms.toFixed(2).padStart(6),
          t.switchMs.toFixed(1).padStart(8),
          t.p50.toFixed(1).padStart(5),
          t.p95.toFixed(1).padStart(6),
        ].join(' '),
      );
    }
  }
  lines.push('');
  lines.push(
    `A2 page-turn p95 ${pct(decision.a2.pageTurn.worstP95)} ms vs baseline ` +
      `${pct(decision.a2.pageTurn.baselineP95)} ms (Δ ${decision.a2.pageTurn.deltaP95.toFixed(1)} ms; ` +
      `limit +${LIMITS.pageTurnP95DeltaMsMax})`,
  );
  lines.push(
    `B  page-turn p95 ${pct(decision.b.pageTurn.worstP95)} ms (Δ ${decision.b.pageTurn.deltaP95.toFixed(
      1,
    )} ms; informational)`,
  );
  // The colour-image metrics are informational and never select a candidate.
  const within = (candidate) =>
    Object.values(candidate.perTheme).filter((t) => t.imageWithinBounds).length;
  lines.push(
    `image bounds (informational; item 7 is not an acceptance criterion): ` +
      `A2 ${within(decision.a2)}/${Object.keys(decision.a2.perTheme).length} within, ` +
      `B ${within(decision.b)}/${Object.keys(decision.b.perTheme).length} within`,
  );
  if (decision.b.failures.length > 0) {
    lines.push(`B gates (informational; B is not selected): ${decision.b.failures.join(' | ')}`);
  }
  for (const failure of decision.a2.failures) lines.push(`FAIL A2 ${failure}`);
  lines.push(
    `console errors: ${result.consoleErrors.length}${result.consoleErrors.length > 0 ? ` -> ${result.consoleErrors.join(' | ')}` : ''}`,
  );
  lines.push(
    `RESULT: ${decision.choice}${decision.a2.ok ? '' : ' (A2 failed)'} — ${decision.reason}`,
  );
  return lines.join('\n');
}

async function main() {
  const json = process.argv.includes('--json');
  const outIndex = process.argv.indexOf('--out');
  try {
    const result = await runBench({ log: (message) => console.error(message) });
    const text = json ? JSON.stringify(result, null, 2) : formatReport(result);
    console.log(text);
    if (outIndex >= 0 && process.argv[outIndex + 1]) {
      const file = path.resolve(process.argv[outIndex + 1]);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, `${json ? text : JSON.stringify(result, null, 2)}\n`);
      fs.renameSync(tmp, file);
    }
    process.exit(0);
  } catch (error) {
    console.error(`pdf-theme-bench: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
