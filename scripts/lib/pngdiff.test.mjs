// PNG pixel diff tests. pngjs is not statically imported; depTest skips if it is missing (fails when BS_REQUIRE_DEPS=1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffPng } from './pngdiff.mjs';
import { depTest } from './optional-dep.mjs';

// 2x2 RGBA; 4 bytes per pixel. `pixels` is a 16-byte array.
const BASE = [10, 20, 30, 255];
const make = (PNG, width, height, pixels) => {
  const png = new PNG({ width, height });
  png.data.set(pixels);
  return PNG.sync.write(png);
};
const grid = (...pixelValues) => pixelValues.flat();

depTest('pngjs', 'diffPng: identical images have zero differing pixels', async ({ PNG }) => {
  const same = grid(BASE, BASE, BASE, BASE);
  const result = await diffPng(make(PNG, 2, 2, same), make(PNG, 2, 2, same));
  assert.deepEqual(result, {
    width: 2,
    height: 2,
    diffPixels: 0,
    ratio: 0,
    sizeMismatch: false,
  });
});

depTest('pngjs', 'diffPng: one changed pixel out of four gives ratio 0.25', async ({ PNG }) => {
  const a = grid(BASE, BASE, BASE, BASE);
  const b = grid(BASE, [255, 255, 255, 255], BASE, BASE);
  const result = await diffPng(make(PNG, 2, 2, a), make(PNG, 2, 2, b));
  assert.equal(result.diffPixels, 1);
  assert.equal(result.ratio, 0.25);
  assert.equal(result.sizeMismatch, false);
});

depTest('pngjs', 'diffPng: different sizes set sizeMismatch', async ({ PNG }) => {
  const small = make(PNG, 2, 2, grid(BASE, BASE, BASE, BASE));
  const wide = make(PNG, 4, 2, grid(BASE, BASE, BASE, BASE, BASE, BASE, BASE, BASE));
  const result = await diffPng(small, wide);
  assert.equal(result.sizeMismatch, true);
  assert.equal(result.ratio, 1);
});

depTest(
  'pngjs',
  'diffPng: tolerance is the per-channel difference still counted as equal',
  async ({ PNG }) => {
    const a = make(PNG, 2, 2, grid(BASE, BASE, BASE, BASE));
    const nearBase = [13, 20, 30, 255];
    const b = make(PNG, 2, 2, grid(nearBase, BASE, BASE, BASE));
    assert.equal((await diffPng(a, b)).diffPixels, 1);
    assert.equal((await diffPng(a, b, { tolerance: 2 })).diffPixels, 1);
    assert.equal((await diffPng(a, b, { tolerance: 3 })).diffPixels, 0);
  },
);

const fill = (count, pixel = BASE) => Array.from({ length: count }, () => pixel).flat();

depTest(
  'pngjs',
  'diffPng: alpha is compared, same RGB with different alpha is a difference',
  async ({ PNG }) => {
    const a = make(PNG, 2, 2, fill(4));
    const halfAlpha = [10, 20, 30, 128];
    const b = make(PNG, 2, 2, grid(halfAlpha, BASE, BASE, BASE));
    assert.equal((await diffPng(a, b)).diffPixels, 1);
    // Alpha difference is 127; tolerance 126 catches the difference, 127 accepts it.
    assert.equal((await diffPng(a, b, { tolerance: 126 })).diffPixels, 1);
    assert.equal((await diffPng(a, b, { tolerance: 127 })).diffPixels, 0);
  },
);

depTest(
  'pngjs',
  'diffPng: fully transparent pixels compare raw RGB (no premultiplied alpha)',
  async ({ PNG }) => {
    const a = make(PNG, 2, 2, fill(4, [10, 20, 30, 0]));
    const sameRgbClear = make(PNG, 2, 2, fill(4, [10, 20, 30, 0]));
    const otherRgbClear = make(
      PNG,
      2,
      2,
      grid([200, 200, 200, 0], [10, 20, 30, 0], [10, 20, 30, 0], [10, 20, 30, 0]),
    );
    assert.equal((await diffPng(a, sameRgbClear)).diffPixels, 0);
    assert.equal((await diffPng(a, otherRgbClear)).diffPixels, 1);
  },
);

depTest(
  'pngjs',
  'diffPng: RGB-only PNG is read as RGBA with alpha 255 (8-bit normalisation)',
  async ({ PNG }) => {
    const rgb = new PNG({ width: 2, height: 2 });
    rgb.data.set(fill(4));
    const rgbOnly = PNG.sync.write(rgb, { colorType: 2 });
    const rgba = make(PNG, 2, 2, fill(4));
    assert.equal((await diffPng(rgbOnly, rgba)).diffPixels, 0);
  },
);

depTest('pngjs', 'diffPng: height-only size difference is a size mismatch', async ({ PNG }) => {
  const short = make(PNG, 2, 2, fill(4));
  const tall = make(PNG, 2, 3, fill(6));
  const result = await diffPng(short, tall);
  assert.equal(result.sizeMismatch, true);
  assert.equal(result.ratio, 1);
  assert.equal(result.width, 2);
  assert.equal(result.height, 3);
});

depTest(
  'pngjs',
  'diffPng: size mismatch reports the largest dimensions, whichever image is larger',
  async ({ PNG }) => {
    const small = make(PNG, 2, 2, fill(4));
    const big = make(PNG, 4, 3, fill(12));
    const forward = await diffPng(small, big);
    const reversed = await diffPng(big, small);
    for (const result of [forward, reversed]) {
      assert.equal(result.width, 4);
      assert.equal(result.height, 3);
      assert.equal(result.diffPixels, 12);
      assert.equal(result.sizeMismatch, true);
    }
  },
);

test('diffPng: null options is rejected with a clear message', async () => {
  await assert.rejects(
    () => diffPng(Buffer.alloc(0), Buffer.alloc(0), null),
    /diffPng: seçenekler.*nesne olmalı/,
  );
});
