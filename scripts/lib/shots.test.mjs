// Shared screenshot library tests. The npm package is not statically imported (dependency-free rule).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cellName, pngSize, SCALES, THEMES } from './shots.mjs';
import * as shots from './shots.mjs';
import { expectedShotSize } from '../smoke/matrix.mjs';

const EXPECTED_GEOMETRY_IDS = [
  'win1200',
  'fhd125',
  'fhd100',
  'mid768',
  'mid720',
  'edge800',
  'mid800',
];
const REPO_SRC = new URL('../../src/', import.meta.url);

test('cellName builds the matrix file name with the scale percent', () => {
  assert.equal(
    cellName({ view: 'library', theme: 'smithy-night', lang: 'en', pct: 125 }),
    'library-smithy-night-en-125.png',
  );
});

test('SCALES are 100, 125 and 200 percent with the documented viewports', () => {
  assert.deepEqual(
    SCALES.map((s) => s.pct),
    [100, 125, 200],
  );
  assert.deepEqual(SCALES[0], { pct: 100, width: 1440, height: 900, dsf: 1 });
  assert.deepEqual(SCALES[1], { pct: 125, width: 1152, height: 720, dsf: 1.25 });
  assert.deepEqual(SCALES[2], { pct: 200, width: 720, height: 450, dsf: 2 });
});

test('THEMES lists the four shipped themes in matrix order', () => {
  assert.equal(THEMES.length, 4);
  assert.deepEqual([...THEMES], ['smithy-night', 'smithy-day', 'minimal-light', 'minimal-dark']);
});

test('pngSize reads width and height from the IHDR chunk', () => {
  // 8-byte signature + IHDR length (13) + "IHDR" + width 1152 + height 720 (big-endian).
  const header = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
  header.writeUInt32BE(13, 8);
  header.write('IHDR', 12, 'ascii');
  header.writeUInt32BE(1152, 16);
  header.writeUInt32BE(720, 20);
  assert.deepEqual(pngSize(header), { width: 1152, height: 720 });
  assert.throws(() => pngSize(Buffer.alloc(24)), /PNG değil/);
});

// ---------------------------------------------------------------- geometry axis

test('GEOMETRIES is the seven-geometry set including the app first-window size', () => {
  assert.ok(Array.isArray(shots.GEOMETRIES), 'GEOMETRIES missing');
  assert.deepEqual(new Set(shots.GEOMETRIES.map((g) => g.id)), new Set(EXPECTED_GEOMETRY_IDS));
  assert.equal(shots.GEOMETRIES.length, 7);
  assert.ok(Object.isFrozen(shots.GEOMETRIES));
  assert.deepEqual(
    shots.GEOMETRIES.find((g) => g.id === 'win1200'),
    { id: 'win1200', width: 1200, height: 800, dsf: 1.25 },
  );
  for (const g of shots.GEOMETRIES) assert.ok(Object.isFrozen(g), `${g.id} not frozen`);
});

test('expectedShotSize turns a geometry into the PNG size (viewport x dsf)', () => {
  assert.deepEqual(expectedShotSize({ width: 1536, height: 864, dsf: 1.25 }), {
    width: 1920,
    height: 1080,
  });
  const win = shots.GEOMETRIES.find((g) => g.id === 'win1200');
  assert.deepEqual(expectedShotSize(win), { width: 1500, height: 1000 });
});

test('every geometry puts --bs-px x dsf on a whole device pixel', () => {
  for (const g of shots.GEOMETRIES) {
    const product = shots.artPx(g.dsf) * g.dsf;
    assert.ok(Math.abs(product - Math.round(product)) < 1e-9, `${g.id}: ${product}`);
  }
});

test('height tier per geometry (art px = css px / --bs-px)', () => {
  const table = {
    win1200: 'mid',
    fhd125: 'mid',
    fhd100: 'tall',
    mid768: 'mid',
    mid720: 'mid',
    edge800: 'tall',
    mid800: 'mid',
  };
  for (const g of shots.GEOMETRIES) {
    const artHeight = Math.round(g.height / shots.artPx(g.dsf));
    assert.equal(shots.heightTier(artHeight), table[g.id], `${g.id} art ${artHeight}`);
  }
  const win = shots.GEOMETRIES.find((g) => g.id === 'win1200');
  assert.equal(Math.round(win.width / shots.artPx(win.dsf)), 500);
  assert.equal(shots.layoutTier(500), 'compact');
});

test('shots.mjs tier maths stays in step with the product sources', () => {
  const layout = readFileSync(new URL('shell/layout.ts', REPO_SRC), 'utf8');
  assert.match(layout, /artHeight >= 400\) return 'tall'/);
  assert.match(layout, /artHeight >= 330\) return 'mid'/);
  assert.match(layout, /artWidth >= 700\) return 'full'/);
  assert.match(layout, /artWidth >= 580\) return 'mid'/);
  const theme = readFileSync(new URL('styles/theme.ts', REPO_SRC), 'utf8');
  assert.match(theme, /Math\.max\(1, Math\.round\(2 \* ratio\)\)/);
  assert.match(theme, /return devicePixels \/ ratio/);
});

test('cellName takes a geometry id in place of the scale percent', () => {
  assert.equal(
    cellName({ view: 'library-empty-wide', theme: 'smithy-night', lang: 'tr', geom: 'win1200' }),
    'library-empty-wide-smithy-night-tr-win1200.png',
  );
});
