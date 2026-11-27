// Pure helpers for the smoke steps. Only Node built-ins (`node:zlib` for PNG decoding); no browser,
// network, npm package or `page` object (page helpers are in `_u-page.mjs`). Steps 51-65 and
// `u-helpers.test.mjs` use the same functions.
import { inflateSync } from 'node:zlib';

/** Is it a finite number? */
const finite = (value) => typeof value === 'number' && Number.isFinite(value);

function fail(where, message) {
  throw new TypeError(`${where}: ${message}`);
}

/**
 * Converts a rectangle to `{ x, y, w, h }`. Accepted inputs:
 * `{ x, y, width, height }` (DOMRect-like), `{ x, y, w, h }`, `{ left, top, right, bottom }`.
 * A missing/NaN value throws `TypeError`.
 * @param {{ x?: number, y?: number, width?: number, height?: number, w?: number, h?: number, left?: number, top?: number, right?: number, bottom?: number }} rect
 * @returns {{ x: number, y: number, w: number, h: number }}
 */
export function normalizeRect(rect) {
  if (rect === null || typeof rect !== 'object') fail('normalizeRect', 'rect must be an object');
  const pick = (...candidates) => candidates.find(finite);
  const x = pick(rect.x, rect.left);
  const y = pick(rect.y, rect.top);
  const w = pick(
    rect.w,
    rect.width,
    finite(rect.right) && finite(rect.left) ? rect.right - rect.left : undefined,
  );
  const h = pick(
    rect.h,
    rect.height,
    finite(rect.bottom) && finite(rect.top) ? rect.bottom - rect.top : undefined,
  );
  if (x === undefined || y === undefined || w === undefined || h === undefined) {
    fail('normalizeRect', 'rect needs x/y and width/height (or left/top/right/bottom)');
  }
  if (w < 0 || h < 0) fail('normalizeRect', 'rect width and height must be >= 0');
  return { x, y, w, h };
}

/**
 * Center of a rectangle (real click point computation).
 * @param {Parameters<typeof normalizeRect>[0]} rect
 * @returns {{ x: number, y: number }}
 */
export function centerOf(rect) {
  const r = normalizeRect(rect);
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

/** Intersection area of two rectangles (0 if none). */
export function intersectionArea(a, b) {
  const ra = normalizeRect(a);
  const rb = normalizeRect(b);
  const w = Math.min(ra.x + ra.w, rb.x + rb.w) - Math.max(ra.x, rb.x);
  const h = Math.min(ra.y + ra.h, rb.y + rb.h) - Math.max(ra.y, rb.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/**
 * Fraction (0..1) of the total area of the rectangles that lies inside `box`. If several rectangles are
 * given the ratio is computed over the sum of areas (each rectangle is weighted by its own area).
 * Empty list -> 0; zero-area rectangles do not count in the denominator; if all are zero -> 0.
 * Used by steps 51/53 to measure "is the glyph inside the button" and "does the bar cover the title".
 * @param {Array<Parameters<typeof normalizeRect>[0]>} rects
 * @param {Parameters<typeof normalizeRect>[0]} box
 * @returns {number} 0..1
 */
export function visibleFraction(rects, box) {
  if (!Array.isArray(rects)) fail('visibleFraction', 'rects must be an array');
  const outer = normalizeRect(box);
  let total = 0;
  let inside = 0;
  for (const rect of rects) {
    const r = normalizeRect(rect);
    const area = r.w * r.h;
    if (area <= 0) continue;
    total += area;
    inside += intersectionArea(r, outer);
  }
  if (total <= 0) return 0;
  return Math.min(1, Math.max(0, inside / total));
}

/**
 * Measures the rendered scale: CSS pixels per page unit. `canvasCssSize` is the canvas CSS box
 * (`{ width, height }` or `{ w, h }`), `pageSize` is the page's own units (`{ width, height }`).
 * Step 54 compares zoom before/after with this ratio.
 * @param {{ width?: number, height?: number, w?: number, h?: number }} canvasCssSize
 * @param {{ width?: number, height?: number, w?: number, h?: number }} pageSize
 * @returns {{ x: number, y: number }}
 */
export function renderedScale(canvasCssSize, pageSize) {
  const css = normalizeRect({ x: 0, y: 0, ...canvasCssSize });
  const page = normalizeRect({ x: 0, y: 0, ...pageSize });
  if (css.w <= 0 || css.h <= 0) fail('renderedScale', 'canvas CSS size must be > 0');
  if (page.w < 0 || page.h < 0) fail('renderedScale', 'page size must be >= 0');
  return { x: page.w / css.w, y: page.h / css.h };
}

/**
 * Are two pixels/colors close? Inputs are numbers or equal-length number arrays (RGB/RGBA channels).
 * True if `|a - b| <= tol` for every channel. `tol` must be finite and >= 0.
 * @param {number | number[]} a
 * @param {number | number[]} b
 * @param {number} [tol]
 * @returns {boolean}
 */
export function pixelNear(a, b, tol = 0) {
  if (!finite(tol) || tol < 0) fail('pixelNear', 'tol must be a finite number >= 0');
  const left = Array.isArray(a) ? a : [a];
  const right = Array.isArray(b) ? b : [b];
  if (left.length === 0) fail('pixelNear', 'pixel must not be empty');
  if (left.length !== right.length) fail('pixelNear', 'pixels must have the same channel count');
  for (let index = 0; index < left.length; index += 1) {
    if (!finite(left[index]) || !finite(right[index])) {
      fail('pixelNear', 'pixel channels must be finite numbers');
    }
    if (Math.abs(left[index] - right[index]) > tol) return false;
  }
  return true;
}

/**
 * Produces a red signature: `NN.<claim>[:detail]`. If `detail` is an array it is joined with commas
 * (e.g. missing `data-act` ids in a single signature). An empty detail is not appended.
 * @param {string} id step id (`'51'`)
 * @param {string} claim claim id (`'close-blank'`)
 * @param {string | number | Array<string | number> | null | undefined} [detail]
 * @returns {string}
 */
export function signature(id, claim, detail) {
  if (typeof id !== 'string' || id.trim() === '')
    fail('signature', 'id must be a non-empty string');
  if (typeof claim !== 'string' || claim.trim() === '') {
    fail('signature', 'claim must be a non-empty string');
  }
  const base = `${id}.${claim}`;
  if (detail === undefined || detail === null) return base;
  const parts = (Array.isArray(detail) ? detail : [detail])
    .map((part) => String(part).trim())
    .filter((part) => part !== '');
  return parts.length === 0 ? base : `${base}:${parts.join(',')}`;
}

/**
 * Converts wheel input to a signed number of "notches": `-deltaY / unit`. A standard mouse wheel gives
 * `deltaY = 100` (Chrome) or `deltaY = 120` (older Windows) per notch; step 54 normalizes both units
 * with this function. `unit` must be finite and > 0.
 * @param {number} deltaY
 * @param {{ unit?: number }} [o]
 * @returns {number}
 */
export function wheelDeltaFor(deltaY, o = {}) {
  const unit = o.unit ?? 100;
  if (!finite(deltaY)) fail('wheelDeltaFor', 'deltaY must be a finite number');
  if (!finite(unit) || unit <= 0) fail('wheelDeltaFor', 'unit must be a finite number > 0');
  const notches = -deltaY / unit;
  return notches === 0 ? 0 : notches; // 0 instead of -0 (comparison and JSON consistency)
}

/**
 * Growth ratio of a measured value: `after / before`. Step 54 uses this ratio to test that both the canvas
 * CSS width and the zoom indicator grew by at least 10% (1.10 = 10% growth).
 * @param {number} before
 * @param {number} after
 * @returns {number}
 */
export function growthRatio(before, after) {
  if (!finite(before) || before <= 0) fail('growthRatio', 'before must be a finite number > 0');
  if (!finite(after) || after < 0) fail('growthRatio', 'after must be a finite number >= 0');
  return after / before;
}

/**
 * First percentage/number in a text: `"Zoom 115%"` -> 115, `"1,5×"` -> 1.5. `null` if there is no number.
 * Step 54 reads the zoom indicator text (it may be localized text).
 * @param {string} text
 * @returns {number | null}
 */
export function percentOf(text) {
  const match = /(-?\d+(?:[.,]\d+)?)/.exec(String(text ?? ''));
  if (match === null) return null;
  const value = Number(match[1].replace(',', '.'));
  return finite(value) ? value : null;
}

/**
 * Converts a CSS color string to `[r, g, b]` channels. Accepted forms: `#rgb`, `#rrggbb`,
 * `rgb(r, g, b)` / `rgba(r, g, b, a)` and the space-separated modern syntax (`rgb(250 249 246 / 0.5)`).
 * The alpha channel is not returned (a screenshot is opaque). Step 56 reads token colors with this.
 * @param {string} value
 * @returns {[number, number, number]}
 */
export function parseColor(value) {
  const text = String(value ?? '').trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text);
  if (hex !== null) {
    const body = hex[1].length === 3 ? [...hex[1]].map((ch) => ch + ch).join('') : hex[1];
    return [0, 2, 4].map((index) => Number.parseInt(body.slice(index, index + 2), 16));
  }
  const rgb = /^rgba?\(([^)]+)\)$/i.exec(text);
  if (rgb !== null) {
    const channels = rgb[1]
      .split('/')[0]
      .trim()
      .split(/[\s,]+/)
      .filter((part) => part !== '');
    if (channels.length < 3) fail('parseColor', `not enough channels: ${text}`);
    const values = channels.slice(0, 3).map((part) => Number(part));
    if (values.some((channel) => !finite(channel) || channel < 0 || channel > 255)) {
      fail('parseColor', `channel out of range: ${text}`);
    }
    return values;
  }
  fail('parseColor', `unsupported color: ${JSON.stringify(value)}`);
}

/** PNG signature. */
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** PNG color type -> channel count (8-bit). Palette (3) is not supported. */
const PNG_CHANNELS = new Map([
  [0, 1],
  [2, 3],
  [4, 2],
  [6, 4],
]);

/** Paeth predictor (PNG filter 4). */
function paeth(left, up, upLeft) {
  const p = left + up - upLeft;
  const pa = Math.abs(p - left);
  const pb = Math.abs(p - up);
  const pc = Math.abs(p - upLeft);
  if (pa <= pb && pa <= pc) return left;
  return pb <= pc ? up : upLeft;
}

/**
 * Decodes PNG bytes to an RGBA `{ width, height, data }` buffer (8-bit only, non-interlaced; Chromium
 * `Page.captureScreenshot` output). Pixels are read from the PNG ITSELF: `getImageData` is not called in
 * the browser (step 56 rule). The CRC is not verified; a malformed structure throws.
 * @param {Buffer | Uint8Array} bytes
 * @returns {{ width: number, height: number, data: Uint8Array }}
 */
export function decodePng(bytes) {
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (buffer.length < 8 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    fail('decodePng', 'not a PNG (bad signature)');
  }
  let offset = 8;
  let header = null;
  const idat = [];
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('latin1', offset + 4, offset + 8);
    const start = offset + 8;
    const end = start + length;
    if (end + 4 > buffer.length) fail('decodePng', `truncated ${type} chunk`);
    if (type === 'IHDR') {
      header = {
        width: buffer.readUInt32BE(start),
        height: buffer.readUInt32BE(start + 4),
        bitDepth: buffer[start + 8],
        colorType: buffer[start + 9],
        interlace: buffer[start + 12],
      };
    } else if (type === 'IDAT') {
      idat.push(buffer.subarray(start, end));
    } else if (type === 'IEND') {
      break;
    }
    offset = end + 4;
  }
  if (header === null) fail('decodePng', 'IHDR chunk missing');
  if (header.bitDepth !== 8) fail('decodePng', `unsupported bit depth ${header.bitDepth}`);
  if (header.interlace !== 0) fail('decodePng', 'interlaced PNG is not supported');
  const channels = PNG_CHANNELS.get(header.colorType);
  if (channels === undefined) fail('decodePng', `unsupported color type ${header.colorType}`);
  if (header.width <= 0 || header.height <= 0) fail('decodePng', 'image is empty');
  if (idat.length === 0) fail('decodePng', 'IDAT chunk missing');
  let raw;
  try {
    raw = inflateSync(Buffer.concat(idat));
  } catch (error) {
    fail('decodePng', `inflate failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  const rowBytes = header.width * channels;
  if (raw.length < (rowBytes + 1) * header.height) fail('decodePng', 'inflated data is truncated');
  const out = new Uint8Array(header.width * header.height * 4);
  const prev = new Uint8Array(rowBytes);
  const current = new Uint8Array(rowBytes);
  let source = 0;
  for (let y = 0; y < header.height; y += 1) {
    const filter = raw[source];
    source += 1;
    raw.copy(current, 0, source, source + rowBytes);
    source += rowBytes;
    for (let index = 0; index < rowBytes; index += 1) {
      const left = index >= channels ? current[index - channels] : 0;
      const up = prev[index];
      const upLeft = index >= channels ? prev[index - channels] : 0;
      let value = current[index];
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += Math.floor((left + up) / 2);
      else if (filter === 4) value += paeth(left, up, upLeft);
      else if (filter !== 0) fail('decodePng', `unsupported filter type ${filter}`);
      current[index] = value & 0xff;
    }
    for (let x = 0; x < header.width; x += 1) {
      const input = x * channels;
      const output = (y * header.width + x) * 4;
      if (channels === 1) {
        out[output] = current[input];
        out[output + 1] = current[input];
        out[output + 2] = current[input];
        out[output + 3] = 255;
      } else if (channels === 2) {
        out[output] = current[input];
        out[output + 1] = current[input];
        out[output + 2] = current[input];
        out[output + 3] = current[input + 1];
      } else if (channels === 3) {
        out[output] = current[input];
        out[output + 1] = current[input + 1];
        out[output + 2] = current[input + 2];
        out[output + 3] = 255;
      } else {
        out[output] = current[input];
        out[output + 1] = current[input + 1];
        out[output + 2] = current[input + 2];
        out[output + 3] = current[input + 3];
      }
    }
    prev.set(current);
  }
  return { width: header.width, height: header.height, data: out };
}

/** Pixel in a decoded image: `[r, g, b, a]`. Out of bounds throws `TypeError`. */
export function imagePixel(image, x, y) {
  if (image === null || typeof image !== 'object' || !(image.data instanceof Uint8Array)) {
    fail('imagePixel', 'image must be { width, height, data }');
  }
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0) {
    fail('imagePixel', 'x and y must be integers >= 0');
  }
  if (x >= image.width || y >= image.height) fail('imagePixel', 'pixel outside the image');
  const index = (y * image.width + x) * 4;
  return [image.data[index], image.data[index + 1], image.data[index + 2], image.data[index + 3]];
}

/**
 * Mean R/G/B color of the pixels in the image's outer band (margin). `bandFraction` is a fraction of the
 * short side (0..0.5); step 56 compares the page margin with `--bs-reader-bg`.
 * An empty selection -> `null`.
 * @param {{ width: number, height: number, data: Uint8Array }} image
 * @param {number} [bandFraction]
 * @returns {[number, number, number] | null}
 */
export function borderBandMean(image, bandFraction = 0.02) {
  if (image === null || typeof image !== 'object' || !(image.data instanceof Uint8Array)) {
    fail('borderBandMean', 'image must be { width, height, data }');
  }
  if (!finite(bandFraction) || bandFraction <= 0 || bandFraction > 0.5) {
    fail('borderBandMean', 'bandFraction must be a finite number in (0, 0.5]');
  }
  const shortest = Math.min(image.width, image.height);
  const band = Math.max(1, Math.min(Math.round(shortest * bandFraction), Math.floor(shortest / 2)));
  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      if (x >= band && x < image.width - band && y >= band && y < image.height - band) continue;
      const index = (y * image.width + x) * 4;
      r += image.data[index];
      g += image.data[index + 1];
      b += image.data[index + 2];
      count += 1;
    }
  }
  return count === 0 ? null : [r / count, g / count, b / count];
}

/**
 * Aspect ratio: `width / height`. Step 60 uses it to measure the +-10% contract of the invite card's forge
 * strip (measured ratio vs reported ratio). `height` must be finite and > 0.
 * @param {number} width
 * @param {number} height
 * @returns {number}
 */
export function aspectRatio(width, height) {
  if (!finite(width) || width < 0) fail('aspectRatio', 'width must be a finite number >= 0');
  if (!finite(height) || height <= 0) fail('aspectRatio', 'height must be a finite number > 0');
  return width / height;
}

/**
 * Does the scrollable box's content fit in its box? `scrollHeight <= clientHeight + tolerance`.
 * Step 59 now measures `htmlOverflow` + `navlistScrollable`/`navlistReach`; unless another caller exists,
 * `scrollFits` is only a helper (tested in `u-helpers.test.mjs`).
 * @param {number} scrollHeight
 * @param {number} clientHeight
 * @param {number} [tolerance]
 * @returns {boolean}
 */
export function scrollFits(scrollHeight, clientHeight, tolerance = 1) {
  if (!finite(scrollHeight) || scrollHeight < 0) {
    fail('scrollFits', 'scrollHeight must be a finite number >= 0');
  }
  if (!finite(clientHeight) || clientHeight < 0) {
    fail('scrollFits', 'clientHeight must be a finite number >= 0');
  }
  if (!finite(tolerance) || tolerance < 0) fail('scrollFits', 'tolerance must be >= 0');
  return scrollHeight <= clientHeight + tolerance;
}

/**
 * Intersection of two rectangles; `null` if there is none (touching included).
 * @param {Parameters<typeof normalizeRect>[0]} a
 * @param {Parameters<typeof normalizeRect>[0]} b
 * @returns {{ x: number, y: number, w: number, h: number } | null}
 */
export function intersectRect(a, b) {
  const ra = normalizeRect(a);
  const rb = normalizeRect(b);
  const left = Math.max(ra.x, rb.x);
  const top = Math.max(ra.y, rb.y);
  const right = Math.min(ra.x + ra.w, rb.x + rb.w);
  const bottom = Math.min(ra.y + ra.h, rb.y + rb.h);
  if (right <= left || bottom <= top) return null;
  return { x: left, y: top, w: right - left, h: bottom - top };
}

/**
 * Visible fraction (0..1) of the rendered art rectangle after intersecting with the clippers
 * (overflow-hiding ancestors, viewport). Step 60 uses it for the empty-library diorama's "visible art
 * >= 80%" measurement (the `art-visible` matrix rule): the RENDERED image is measured, not box visibility.
 * A zero-area image throws `TypeError`; if the clipper list is empty the ratio is 1.
 * @param {Parameters<typeof normalizeRect>[0]} imageRect
 * @param {Array<Parameters<typeof normalizeRect>[0] | null | undefined>} clips
 * @returns {number} 0..1
 */
export function visibleArtFraction(imageRect, clips = []) {
  const image = normalizeRect(imageRect);
  const area = image.w * image.h;
  if (area <= 0) fail('visibleArtFraction', 'imageRect must have a positive area');
  if (!Array.isArray(clips)) fail('visibleArtFraction', 'clips must be an array');
  let visible = image;
  for (const clip of clips) {
    if (clip === null || clip === undefined) continue;
    visible = intersectRect(visible, clip);
    if (visible === null) return 0;
  }
  return Math.min(1, Math.max(0, (visible.w * visible.h) / area));
}

/**
 * Target page of a click point on the progress bar: ratio `(x - track.x) / track.w`, page
 * `round(ratio × (max - min)) + min`, clamped to `[min, max]`. The North Star reader
 * (`views/reader.js` `pageFor`) and step 58's fixture apply the same formula.
 * @param {number} x CSS px
 * @param {Parameters<typeof normalizeRect>[0]} track
 * @param {number} [min]
 * @param {number} [max]
 * @returns {number}
 */
export function pageFromTrackClick(x, track, min = 1, max = 1) {
  if (!finite(x)) fail('pageFromTrackClick', 'x must be a finite number');
  const box = normalizeRect(track);
  if (box.w <= 0) fail('pageFromTrackClick', 'track width must be > 0');
  if (!finite(min) || !finite(max) || max < min) {
    fail('pageFromTrackClick', 'min/max must be finite and max >= min');
  }
  const ratio = Math.min(1, Math.max(0, (x - box.x) / box.w));
  const page = Math.round(ratio * (max - min)) + min;
  return Math.min(max, Math.max(min, page));
}

/** CSS `background-position` keywords. */
const POSITION_KEYWORDS = { left: '0%', top: '0%', center: '50%', right: '100%', bottom: '100%' };

/**
 * The RENDERED rectangle of a background image (CSS px). `sizeText` is the computed `background-size`
 * (`"100% 100%"`, `"384px 256px"`, `"cover"`), `positionText` the computed `background-position`
 * (`"0% 0%"`, `"center"`). `cover`/`contain` and `auto` need the natural size (`natural`); otherwise
 * `TypeError` -- nothing is guessed. Step 60 finds the diorama scene's rendered window with this function
 * (same rule as the matrix `deriveArtItem`).
 * @param {Parameters<typeof normalizeRect>[0]} box the element's CSS box
 * @param {string} sizeText
 * @param {string} positionText
 * @param {{ width: number, height: number } | { w: number, h: number } | null} [natural]
 * @returns {{ x: number, y: number, w: number, h: number }}
 */
export function backgroundImageRect(box, sizeText, positionText, natural = null) {
  const b = normalizeRect(box);
  let nat = null;
  if (natural !== null && natural !== undefined) {
    nat = normalizeRect({ x: 0, y: 0, ...natural });
    if (nat.w <= 0 || nat.h <= 0) fail('backgroundImageRect', 'natural size must be > 0');
  }
  const needNatural = () => {
    if (nat === null)
      fail('backgroundImageRect', 'natural size is required for auto/cover/contain');
    return nat;
  };
  const tokens = String(sizeText ?? 'auto')
    .trim()
    .split(/\s+/);
  const parseLength = (token, base) => {
    if (token === undefined || token === 'auto') return null;
    if (token.endsWith('%')) {
      const percent = Number.parseFloat(token);
      return finite(percent) ? (base * percent) / 100 : null;
    }
    const value = Number.parseFloat(token);
    return finite(value) ? value : null;
  };
  let w;
  let h;
  if (tokens[0] === 'cover' || tokens[0] === 'contain') {
    const naturalSize = needNatural();
    const sx = b.w / naturalSize.w;
    const sy = b.h / naturalSize.h;
    const scale = tokens[0] === 'cover' ? Math.max(sx, sy) : Math.min(sx, sy);
    w = naturalSize.w * scale;
    h = naturalSize.h * scale;
  } else {
    w = parseLength(tokens[0], b.w);
    h = parseLength(tokens[1] ?? 'auto', b.h);
    if (w === null && h === null) {
      const naturalSize = needNatural();
      w = naturalSize.w;
      h = naturalSize.h;
    } else if (w === null) {
      const naturalSize = needNatural();
      w = (h * naturalSize.w) / naturalSize.h;
    } else if (h === null) {
      const naturalSize = needNatural();
      h = (w * naturalSize.h) / naturalSize.w;
    }
  }
  if (!finite(w) || !finite(h) || w <= 0 || h <= 0) {
    fail('backgroundImageRect', 'background size must resolve to positive finite numbers');
  }
  const positionTokens = String(positionText ?? '0% 0%')
    .trim()
    .split(/\s+/);
  const offset = (token, areaDim, imageDim) => {
    const t = POSITION_KEYWORDS[token] ?? token ?? '50%';
    if (t.endsWith('%')) {
      const percent = Number.parseFloat(t);
      return finite(percent) ? ((areaDim - imageDim) * percent) / 100 : 0;
    }
    const value = Number.parseFloat(t);
    return finite(value) ? value : 0;
  };
  return {
    x: b.x + offset(positionTokens[0], b.w, w),
    y: b.y + offset(positionTokens[1] ?? '50%', b.h, h),
    w,
    h,
  };
}

/**
 * Fraction of "painted" pixels in a decoded RGBA image: the fraction of pixels that differ from the most
 * common color bucket (4-bit) by more than `tolerance` in total per channel. Step 60 uses this function to
 * prove from a screenshot (PNG bytes) that the diorama's visible region is really DRAWN; empty ground ~ 0.
 * @param {{ width: number, height: number, data: Uint8Array }} image
 * @param {{ tolerance?: number }} [o]
 * @returns {{ painted: number, total: number, width: number, height: number }}
 */
export function paintedFractionOf(image, o = {}) {
  if (image === null || typeof image !== 'object' || !(image.data instanceof Uint8Array)) {
    fail('paintedFractionOf', 'image must be { width, height, data }');
  }
  const tolerance = o.tolerance ?? 72;
  if (!finite(tolerance) || tolerance < 0) {
    fail('paintedFractionOf', 'tolerance must be a finite number >= 0');
  }
  const total = image.width * image.height;
  if (!Number.isInteger(total) || total <= 0) fail('paintedFractionOf', 'image is empty');
  const buckets = new Map();
  for (let index = 0; index < total * 4; index += 4) {
    const key =
      (((image.data[index] >> 4) & 15) << 8) |
      (((image.data[index + 1] >> 4) & 15) << 4) |
      ((image.data[index + 2] >> 4) & 15);
    buckets.set(key, (buckets.get(key) ?? 0) + 1);
  }
  let mode = 0;
  let best = -1;
  for (const [key, count] of buckets) {
    if (count > best) {
      best = count;
      mode = key;
    }
  }
  const mr = ((mode >> 8) & 15) * 17;
  const mg = ((mode >> 4) & 15) * 17;
  const mb = (mode & 15) * 17;
  let painted = 0;
  for (let index = 0; index < total * 4; index += 4) {
    const distance =
      Math.abs(image.data[index] - mr) +
      Math.abs(image.data[index + 1] - mg) +
      Math.abs(image.data[index + 2] - mb);
    if (distance > tolerance) painted += 1;
  }
  return {
    painted: total === 0 ? 0 : painted / total,
    total,
    width: image.width,
    height: image.height,
  };
}

/**
 * Mean R/G/B color of the `fraction` of pixels FARTHEST from the reference color. On light themes this
 * means the "darkest 2%"; on the dark/lantern themes the text is LIGHTER than the background, so the
 * criterion is generalized to "farthest" (step 56 verifies the text pixel on the five reading themes this
 * way). Runs in O(pixels) with buckets; the exact threshold bucket is taken whole (ratio +-1 bucket).
 * @param {{ width: number, height: number, data: Uint8Array }} image
 * @param {number[]} reference `[r, g, b]`
 * @param {number} fraction 0..1
 * @returns {[number, number, number] | null}
 */
export function mostDistantFraction(image, reference, fraction) {
  if (image === null || typeof image !== 'object' || !(image.data instanceof Uint8Array)) {
    fail('mostDistantFraction', 'image must be { width, height, data }');
  }
  const ref = Array.isArray(reference) ? reference.slice(0, 3) : null;
  if (ref === null || ref.length !== 3 || ref.some((channel) => !finite(channel))) {
    fail('mostDistantFraction', 'reference must be [r, g, b]');
  }
  if (!finite(fraction) || fraction <= 0 || fraction > 1) {
    fail('mostDistantFraction', 'fraction must be a finite number in (0, 1]');
  }
  const total = image.width * image.height;
  if (total === 0) return null;
  const buckets = new Uint32Array(1024);
  const bucketOf = (index) => {
    const dr = image.data[index] - ref[0];
    const dg = image.data[index + 1] - ref[1];
    const db = image.data[index + 2] - ref[2];
    const distance = dr * dr + dg * dg + db * db; // at most 195075
    return Math.min(1023, Math.floor(distance / 191));
  };
  for (let index = 0; index < total * 4; index += 4) buckets[bucketOf(index)] += 1;
  const target = Math.max(1, Math.ceil(total * fraction));
  let threshold = 0;
  let accumulated = 0;
  for (let bucket = 1023; bucket >= 0; bucket -= 1) {
    accumulated += buckets[bucket];
    if (accumulated >= target) {
      threshold = bucket;
      break;
    }
  }
  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;
  for (let index = 0; index < total * 4; index += 4) {
    if (bucketOf(index) < threshold) continue;
    r += image.data[index];
    g += image.data[index + 1];
    b += image.data[index + 2];
    count += 1;
  }
  return count === 0 ? null : [r / count, g / count, b / count];
}

// ---------------------------------------------------------------- steps 62-65

/**
 * Definition of "hidden" (step 63 contract): `visibility:hidden|collapse` OR `opacity <= 0.05`
 * OR `inert`. The product makes a retracted toolbar `opacity:0; pointer-events:none` (NOT inert; Tab
 * focus must bring the toolbar back); this function combines the three mechanisms in one place.
 * @param {{ visibility?: string, opacity?: number, inert?: boolean }} state
 * @returns {boolean}
 */
export function hiddenByAnyMechanism(state) {
  if (state === null || typeof state !== 'object') {
    fail('hiddenByAnyMechanism', 'state must be an object');
  }
  const visibility = String(state.visibility ?? 'visible')
    .trim()
    .toLowerCase();
  const opacity = state.opacity === undefined ? 1 : Number(state.opacity);
  if (!finite(opacity)) fail('hiddenByAnyMechanism', 'opacity must be a finite number');
  return (
    visibility === 'hidden' || visibility === 'collapse' || opacity <= 0.05 || state.inert === true
  );
}

/**
 * Are two rectangles within `tolerance` css px on every edge (step 63: the page area does NOT shift
 * while the toolbar retracts). Default 1 px for sub-pixel rounding.
 * @param {Parameters<typeof normalizeRect>[0]} a
 * @param {Parameters<typeof normalizeRect>[0]} b
 * @param {number} [tolerance]
 * @returns {boolean}
 */
export function rectsEqual(a, b, tolerance = 1) {
  const ra = normalizeRect(a);
  const rb = normalizeRect(b);
  if (!finite(tolerance) || tolerance < 0) {
    fail('rectsEqual', 'tolerance must be a finite number >= 0');
  }
  return (
    Math.abs(ra.x - rb.x) <= tolerance &&
    Math.abs(ra.y - rb.y) <= tolerance &&
    Math.abs(ra.w - rb.w) <= tolerance &&
    Math.abs(ra.h - rb.h) <= tolerance
  );
}

/**
 * Converts countdown text to seconds: `"14:59"` -> 899, `"0:05"` -> 5, `"15 min"` -> 900,
 * `"59 s"` -> 59. An `m:ss` clock is looked for first (product/prototype format); otherwise the minute
 * unit is multiplied; otherwise the first number is taken as seconds. `null` if there is no number.
 * Step 65's "remaining time is decreasing" measurement.
 * @param {string} text
 * @returns {number | null}
 */
export function secondsRemaining(text) {
  const value = String(text ?? '');
  const clock = /(?:^|\D)(\d{1,3}):([0-5]\d)(?:\D|$)/.exec(value);
  if (clock !== null) return Number(clock[1]) * 60 + Number(clock[2]);
  const minutes = /(\d+(?:[.,]\d+)?)\s*(?:min|dk|dakika|minute)/i.exec(value);
  if (minutes !== null) {
    const parsed = Number(minutes[1].replace(',', '.'));
    return finite(parsed) ? parsed * 60 : null;
  }
  const match = /(-?\d+(?:[.,]\d+)?)/.exec(value);
  if (match === null) return null;
  const parsed = Number(match[1].replace(',', '.'));
  return finite(parsed) ? parsed : null;
}

/**
 * The LARGEST duration (seconds) in a computed `transition-duration` string: `"180ms, 0.2s"` ->
 * 0.2, `"0s"` -> 0, empty -> 0. Step 63 uses this function to prove that the transition is 0 ms under
 * `prefers-reduced-motion`.
 * @param {string} value
 * @returns {number}
 */
export function maxTransitionSeconds(value) {
  const text = String(value ?? '').trim();
  if (text === '') return 0;
  let max = 0;
  for (const part of text.split(',')) {
    const match = /(-?\d*\.?\d+)\s*(ms|s)\b/i.exec(part.trim());
    if (match === null) continue;
    const number = Number(match[1]);
    if (!finite(number)) continue;
    const seconds = match[2].toLowerCase() === 'ms' ? number / 1000 : number;
    if (seconds > max) max = seconds;
  }
  return max;
}

/**
 * External network request counter (step 64: 0 external requests while ambience is on). Only `http(s)`/
 * `ws(s)` URLs count as network; allowed origins (the app's own origin, `tauri://localhost`,
 * `http://tauri.localhost`, `http://ipc.localhost`, `asset://...`) are left out. An invalid URL is not
 * counted but does not appear in the `examined` list (the input is already a URL string).
 * Returns: `{ count, external }`; `external` is a truncated URL list.
 * @param {string[]} urls
 * @param {{ allowedOrigins?: string[], allowedHosts?: string[] }} [o]
 * @returns {{ count: number, external: string[] }}
 */
export function countExternalRequests(urls, o = {}) {
  if (!Array.isArray(urls)) fail('countExternalRequests', 'urls must be an array');
  const allowedOrigins = new Set(
    (o.allowedOrigins ?? []).filter((origin) => typeof origin === 'string' && origin !== ''),
  );
  const allowedHosts = new Set(
    (o.allowedHosts ?? [])
      .filter((host) => typeof host === 'string' && host !== '')
      .map((host) => host.toLowerCase()),
  );
  const external = [];
  for (const url of urls) {
    const text = String(url ?? '').trim();
    if (!/^(https?|wss?):/i.test(text)) continue;
    let parsed;
    try {
      parsed = new URL(text);
    } catch {
      continue;
    }
    if (allowedOrigins.has(parsed.origin)) continue;
    if (allowedHosts.has(parsed.hostname.toLowerCase())) continue;
    external.push(text.slice(0, 200));
  }
  return { count: external.length, external };
}
