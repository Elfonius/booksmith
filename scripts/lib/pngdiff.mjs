// PNG pixel diff ("visual diff 0", North Star baseline comparison).
// pngjs is a repo devDependency; it is loaded dynamically only on call (dependency-free rule, optional-dep.mjs).
import { optionalImport } from './optional-dep.mjs';

/**
 * Computes the pixel difference of two PNGs. The comparison is done on all four RGBA channels.
 *
 * - `tolerance` (default 0): a pixel counts as equal if the absolute difference of every channel is
 *   less than or equal to this value (0-255).
 * - If the sizes differ (width or height), `sizeMismatch: true`; the result `width`/`height` is the
 *   larger of the two images' sizes, all pixels count as different (`diffPixels` = area, `ratio` = 1).
 *   No silent cropping or alignment is done.
 *
 * Pixel format: pngjs normalizes every PNG to 8-bit RGBA (grayscale and RGB sources are read with alpha 255;
 * 16-bit channels are scaled to 8-bit, `format-normaliser.js`). Fully transparent (alpha 0) pixels are
 * compared by their raw RGB values, not premultiplied: if two alpha-0 pixels have different RGB, both
 * count as different.
 *
 * @param {Buffer} a
 * @param {Buffer} b
 * @param {{ tolerance?: number }} [options] options; `null` cannot be passed (default `{}`)
 * @returns {Promise<{ width: number; height: number; diffPixels: number; ratio: number; sizeMismatch: boolean }>}
 */
export async function diffPng(a, b, options = {}) {
  if (options === null || typeof options !== 'object') {
    throw new TypeError(
      `diffPng: seçenekler bir nesne olmalı (gelen: ${options === null ? 'null' : typeof options})`,
    );
  }
  const { tolerance = 0 } = options;
  if (!Number.isInteger(tolerance) || tolerance < 0 || tolerance > 255) {
    throw new TypeError(`tolerance 0–255 arası tam sayı olmalı, gelen: ${String(tolerance)}`);
  }
  const pngjs = await optionalImport('pngjs');
  if (pngjs === null) {
    throw new Error("PNG karşılaştırması için 'pngjs' gerekli (kök pnpm install)");
  }
  const { PNG } = pngjs;
  const left = PNG.sync.read(a);
  const right = PNG.sync.read(b);

  if (left.width !== right.width || left.height !== right.height) {
    const width = Math.max(left.width, right.width);
    const height = Math.max(left.height, right.height);
    return { width, height, diffPixels: width * height, ratio: 1, sizeMismatch: true };
  }

  const { width, height } = left;
  const total = width * height;
  let diffPixels = 0;
  for (let offset = 0; offset < left.data.length; offset += 4) {
    let differs = false;
    for (let channel = 0; channel < 4; channel += 1) {
      if (Math.abs(left.data[offset + channel] - right.data[offset + channel]) > tolerance) {
        differs = true;
        break;
      }
    }
    if (differs) diffPixels += 1;
  }
  return {
    width,
    height,
    diffPixels,
    ratio: total === 0 ? 0 : diffPixels / total,
    sizeMismatch: false,
  };
}
