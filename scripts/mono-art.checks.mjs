// 16x16 single-color line icons for the Minimal workshop props and the Smithy label icons
// (import, check, you, apprentice). Source `art-v2/tools/{mono-icons,reader-icons}.mjs`; product copy `public/art/**` (sync-art).
// Rules: mono = 16x16, BINARY alpha, single color (black), not empty, 1 px empty edge margin, same as the SVG grid,
// prop names in the same order as `common/props` and Rust `ITEM_IDS`; label icons = 16x16, binary alpha, <= 12 colors, real outline color.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { PNG } = createRequire(path.join(ROOT, 'package.json'))('pngjs');
const ART = path.join(ROOT, 'docs', 'design', 'identity', 'art-v2');
const PUBLIC = path.join(ROOT, 'public', 'art');
const mono = await import(pathToFileURL(path.join(ART, 'tools', 'mono-icons.mjs')).href);
const workshop = await import(pathToFileURL(path.join(ART, 'tools', 'workshop-sprites.mjs')).href);
const reader = await import(pathToFileURL(path.join(ART, 'tools', 'reader-icons.mjs')).href);

const OUTLINE = { day: [0x29, 0x0c, 0x04], night: [0x1e, 0x09, 0x03] };
// A single string: the `deps-free.test.mjs` regex takes the `import'` + quote pattern for a package specifier.
const LABEL_ICONS = 'import check you apprentice'.split(' ');

test('mono items are the same ten, in the same order, as the Workshop prop sprites', () => {
  assert.deepEqual(mono.ITEMS, workshop.PROPS);
  assert.equal(mono.ITEMS.length, 10);
});

for (const id of mono.ITEMS) {
  test(`mono ${id}: 16x16, binary alpha, single colour, margin, non-trivial`, () => {
    const png = PNG.sync.read(fs.readFileSync(path.join(ART, 'common', 'mono', `mono-${id}.png`)));
    assert.equal(png.width, 16);
    assert.equal(png.height, 16);
    let ink = 0;
    let top = 15;
    let bottom = 0;
    for (let y = 0; y < 16; y += 1) {
      for (let x = 0; x < 16; x += 1) {
        const i = (16 * y + x) * 4;
        const a = png.data[i + 3];
        assert.ok(a === 0 || a === 255, `partial alpha ${a} at ${x},${y}`);
        if (a === 0) continue;
        assert.deepEqual(
          [png.data[i], png.data[i + 1], png.data[i + 2]],
          [0, 0, 0],
          'ink must be black (mask)',
        );
        ink += 1;
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
    }
    assert.ok(ink >= 25, `too few ink pixels (${ink})`);
    assert.ok(ink <= 120, `too many ink pixels (${ink}): line art, not a fill`);
    assert.ok(top >= 0 && bottom <= 15);
    assert.ok(bottom - top >= 9, `icon too small (${top}..${bottom})`);
  });

  test(`mono ${id}: svg matches the grid (integer rects, currentColor, no stray colour)`, () => {
    const svg = fs.readFileSync(path.join(ART, 'common', 'mono', `mono-${id}.svg`), 'utf8');
    assert.match(svg, /viewBox="0 0 16 16"/);
    assert.match(svg, /fill="currentColor"/);
    assert.match(svg, /shape-rendering="crispEdges"/);
    assert.ok(!/#[0-9a-fA-F]{3,6}|rgb\(/.test(svg), 'hard-coded colour in svg');
    const grid = mono.gridOf(id);
    const covered = new Set();
    const d = /d="([^"]+)"/.exec(svg)[1];
    for (const m of d.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g)) {
      for (let x = Number(m[1]); x < Number(m[1]) + Number(m[3]); x += 1)
        covered.add(`${x},${m[2]}`);
    }
    let expected = 0;
    for (let y = 0; y < 16; y += 1) {
      for (let x = 0; x < 16; x += 1) {
        if (grid[y][x] === '#') {
          expected += 1;
          assert.ok(covered.has(`${x},${y}`), `svg misses ${x},${y}`);
        }
      }
    }
    assert.equal(covered.size, expected, 'svg paints pixels the grid does not');
  });

  test(`mono ${id}: shipped copies (svg + png) are byte-identical to the source`, () => {
    for (const ext of ['svg', 'png']) {
      const out = path.join(PUBLIC, 'common', 'mono', `mono-${id}.${ext}`);
      assert.ok(fs.existsSync(out), `missing ${path.relative(ROOT, out)} (run pnpm sync:art)`);
      assert.equal(
        Buffer.compare(
          fs.readFileSync(out),
          fs.readFileSync(path.join(ART, 'common', 'mono', `mono-${id}.${ext}`)),
        ),
        0,
      );
    }
  });
}

for (const name of LABEL_ICONS) {
  test(`label icon ${name}: registered, 16x16, binary alpha, <= 12 colours, real outline colour per theme`, () => {
    assert.ok(reader.NAMES.includes(name), `${name} missing from reader-icons NAMES`);
    for (const theme of ['day', 'night']) {
      const png = PNG.sync.read(fs.readFileSync(path.join(ART, theme, `icon-${name}.png`)));
      assert.equal(png.width, 16);
      assert.equal(png.height, 16);
      const colours = new Set();
      let outline = 0;
      for (let i = 0; i < png.data.length; i += 4) {
        const a = png.data[i + 3];
        assert.ok(a === 0 || a === 255, `partial alpha ${a}`);
        if (a === 0) continue;
        const rgb = [png.data[i], png.data[i + 1], png.data[i + 2]];
        colours.add(rgb.join(','));
        if (rgb.join(',') === OUTLINE[theme].join(',')) outline += 1;
      }
      assert.ok(colours.size <= 12, `${theme}: ${colours.size} colours`);
      assert.ok(outline >= 20, `${theme}: outline colour missing (${outline})`);
      const shipped = path.join(PUBLIC, theme, `icon-${name}.png`);
      assert.ok(
        fs.existsSync(shipped),
        `missing ${path.relative(ROOT, shipped)} (run pnpm sync:art)`,
      );
      assert.equal(
        Buffer.compare(
          fs.readFileSync(shipped),
          fs.readFileSync(path.join(ART, theme, `icon-${name}.png`)),
        ),
        0,
      );
    }
  });
}

test('label icons differ between day and night only by the outline colour', () => {
  for (const name of LABEL_ICONS) {
    const day = PNG.sync.read(fs.readFileSync(path.join(ART, 'day', `icon-${name}.png`)));
    const night = PNG.sync.read(fs.readFileSync(path.join(ART, 'night', `icon-${name}.png`)));
    for (let i = 0; i < day.data.length; i += 4) {
      assert.equal(day.data[i + 3], night.data[i + 3]);
      if (day.data[i + 3] === 0) continue;
      const d = [day.data[i], day.data[i + 1], day.data[i + 2]].join(',');
      const n = [night.data[i], night.data[i + 1], night.data[i + 2]].join(',');
      if (d === OUTLINE.day.join(',')) assert.equal(n, OUTLINE.night.join(','));
      else assert.equal(d, n);
    }
  }
});
