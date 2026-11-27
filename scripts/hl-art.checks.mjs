// Highlight art pipeline contract: underline masks and ember paint drops.
// Source grids live in art-v2/tools; the PNGs are generated copies (tools/build-*.mjs). Rules: masks of 2-3 px
// height that repeat at whole multiples, binary alpha, 16x16 drops, at most 12 colors, one outline, box center on the canvas.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  HL_FORMS,
  NAMES as UL_NAMES,
  PATTERNS,
  renderPattern,
} from '../docs/design/identity/art-v2/tools/build-hl-patterns.mjs';
import { NAMES, OUTLINE, PAL, SIZE } from '../docs/design/identity/art-v2/tools/reader-icons.mjs';
import { gridOf, renderIcon } from '../docs/design/identity/art-v2/tools/build-reader-icons.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { PNG } = createRequire(path.join(ROOT, 'package.json'))('pngjs');
const ART = path.join(ROOT, 'docs', 'design', 'identity', 'art-v2');
const DROPS = ['dropyellow', 'dropgreen', 'dropblue', 'droppink', 'droppurple'];

test('five meaning colours map to five different underline forms', () => {
  assert.deepEqual(Object.keys(HL_FORMS), ['yellow', 'green', 'blue', 'pink', 'purple']);
  assert.equal(new Set(Object.values(HL_FORMS)).size, 5);
  for (const form of Object.values(HL_FORMS)) assert.ok(UL_NAMES.includes(form), form);
});

for (const name of UL_NAMES) {
  test(`underline pattern ${name}: tile of at most 3 art px, binary alpha, shipped copy identical`, () => {
    const rows = PATTERNS[name];
    assert.ok(rows.length >= 2 && rows.length <= 3, `${name} height ${rows.length}`);
    const png = PNG.sync.read(renderPattern(name));
    assert.equal(png.height, rows.length);
    assert.equal(png.width, rows[0].length);
    let ink = 0;
    for (let i = 0; i < png.data.length; i += 4) {
      assert.ok(png.data[i + 3] === 0 || png.data[i + 3] === 255, 'partial alpha');
      if (png.data[i + 3] === 255) ink += 1;
    }
    assert.ok(ink > 0, 'empty pattern');
    for (const file of [
      path.join(ART, 'common', 'hl', `ul-${name}.png`),
      path.join(ROOT, 'public', 'art', 'common', 'hl', `ul-${name}.png`),
    ]) {
      assert.ok(fs.existsSync(file), `missing ${path.relative(ROOT, file)}`);
      assert.equal(
        Buffer.compare(fs.readFileSync(file), renderPattern(name)),
        0,
        `stale ${path.relative(ROOT, file)}`,
      );
    }
  });
}

for (const name of DROPS) {
  test(`paint drop ${name}: 16x16, binary alpha, <= 12 colours, single outline, centred, day/night differ only by outline`, () => {
    assert.ok(NAMES.includes(name), `${name} is not in the reader icon family`);
    const grid = gridOf(name);
    assert.equal(grid.length, SIZE);
    const used = new Set();
    let minX = SIZE;
    let maxX = -1;
    let minY = SIZE;
    let maxY = -1;
    for (let y = 0; y < SIZE; y += 1) {
      for (let x = 0; x < SIZE; x += 1) {
        const key = grid[y][x];
        if (key === '.') continue;
        used.add(key);
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
    assert.ok(used.size <= 12, `${used.size} colours`);
    assert.ok(used.has('0'), 'outline missing');
    for (const key of used) assert.ok(key === '0' || PAL[key] !== undefined, `unknown key ${key}`);
    assert.ok(Math.abs((minX + maxX + 1) / 2 - SIZE / 2) <= 1, 'not centred horizontally');
    assert.ok(Math.abs((minY + maxY + 1) / 2 - SIZE / 2) <= 1, 'not centred vertically');
    const day = PNG.sync.read(renderIcon(name, 'day'));
    const night = PNG.sync.read(renderIcon(name, 'night'));
    const outline = { day: OUTLINE.day, night: OUTLINE.night };
    for (let i = 0; i < day.data.length; i += 4) {
      assert.ok(day.data[i + 3] === 0 || day.data[i + 3] === 255, 'partial alpha');
      if (day.data[i + 3] === 0) continue;
      const d = [day.data[i], day.data[i + 1], day.data[i + 2]]
        .map((v) => v.toString(16).padStart(2, '0'))
        .join('');
      const n = [night.data[i], night.data[i + 1], night.data[i + 2]]
        .map((v) => v.toString(16).padStart(2, '0'))
        .join('');
      if (d === outline.day) assert.equal(n, outline.night);
      else assert.equal(d, n);
    }
    for (const theme of ['day', 'night']) {
      const file = path.join(ART, theme, `icon-${name}.png`);
      assert.equal(
        Buffer.compare(fs.readFileSync(file), renderIcon(name, theme)),
        0,
        `stale ${theme}/icon-${name}.png`,
      );
    }
  });
}

test('drop base tone equals the highlight solid colour token', () => {
  const tokens = fs.readFileSync(path.join(ART, '..', 'tokens.css'), 'utf8');
  const solid = (name) =>
    new RegExp(`--bs-hl-${name}-solid:\\s*#([0-9A-Fa-f]{6})`).exec(tokens)?.[1]?.toLowerCase();
  const base = { yellow: 'I', green: 'L', blue: 'U', pink: 'X', purple: 'a' };
  for (const [color, key] of Object.entries(base)) {
    assert.equal(PAL[key], solid(color), `${color} drop base tone`);
  }
});
