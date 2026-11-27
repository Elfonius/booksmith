// Apprentice mascot art pipeline contract. Source `art-v2/mascot/` (generator tools/build-mascot.py),
// product copy `public/art/mascot/` (sync-art). Rules: 6 poses, 64x64, BINARY alpha (no semi-transparent edge),
// <= 32 colors, no magenta/pink leftovers, real outline color (#290c04), product copy byte-identical to the source.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { PNG } = createRequire(path.join(ROOT, 'package.json'))('pngjs');
const SRC = path.join(ROOT, 'docs', 'design', 'identity', 'art-v2', 'mascot');
const OUT = path.join(ROOT, 'public', 'art', 'mascot');
const POSES = ['idle', 'thinking', 'speaking', 'reading', 'sleeping', 'waving'];
const OUTLINE = [0x29, 0x0c, 0x04];

function read(file) {
  return PNG.sync.read(fs.readFileSync(file));
}

test('meta file lists the same six poses the product ships', () => {
  const meta = JSON.parse(fs.readFileSync(path.join(SRC, 'palette.json'), 'utf8'));
  assert.deepEqual(meta.poses, POSES);
  assert.equal(meta.canvas, 64);
  assert.ok(meta.colors <= 32);
});

for (const pose of POSES) {
  test(`mascot ${pose}: 64x64, binary alpha, no magenta residue, outline colour present`, () => {
    const png = read(path.join(SRC, `mascot-${pose}.png`));
    assert.equal(png.width, 64);
    assert.equal(png.height, 64);
    let opaque = 0;
    let outline = 0;
    for (let i = 0; i < png.data.length; i += 4) {
      const a = png.data[i + 3];
      assert.ok(a === 0 || a === 255, `partial alpha ${a}`);
      if (a === 0) continue;
      opaque += 1;
      const [r, g, b] = [png.data[i], png.data[i + 1], png.data[i + 2]];
      assert.ok(!(b - g > 40 && r - g > 40), `magenta/pink residue rgb(${r},${g},${b})`);
      if (r === OUTLINE[0] && g === OUTLINE[1] && b === OUTLINE[2]) outline += 1;
    }
    assert.ok(opaque > 300, `too few opaque pixels (${opaque})`);
    assert.ok(outline > 60, `outline colour missing (${outline})`);
  });

  test(`mascot ${pose}: feet/base touch the bottom rows and the frame is not clipped at the edges`, () => {
    const png = read(path.join(SRC, `mascot-${pose}.png`));
    const alphaAt = (x, y) => png.data[(y * 64 + x) * 4 + 3];
    let top = 63;
    let bottom = 0;
    for (let y = 0; y < 64; y += 1) {
      for (let x = 0; x < 64; x += 1) {
        if (alphaAt(x, y) === 255) {
          top = Math.min(top, y);
          bottom = Math.max(bottom, y);
        }
      }
    }
    assert.equal(
      bottom,
      62,
      'base row is 62 (one transparent row below, room for the breath step)',
    );
    assert.ok(top >= 0);
    for (let y = 0; y < 64; y += 1) {
      assert.equal(alphaAt(0, y), 0, 'left edge must stay empty');
      assert.equal(alphaAt(63, y), 0, 'right edge must stay empty');
    }
  });

  test(`mascot ${pose}: shipped copy is byte-identical to the source`, () => {
    const file = path.join(OUT, `mascot-${pose}.png`);
    assert.ok(fs.existsSync(file), `missing ${path.relative(ROOT, file)} (run pnpm sync:art)`);
    assert.equal(
      Buffer.compare(fs.readFileSync(file), fs.readFileSync(path.join(SRC, `mascot-${pose}.png`))),
      0,
    );
  });
}

test('all poses together use at most 32 distinct colours', () => {
  const colours = new Set();
  for (const pose of POSES) {
    const png = read(path.join(SRC, `mascot-${pose}.png`));
    for (let i = 0; i < png.data.length; i += 4) {
      if (png.data[i + 3] === 255)
        colours.add(`${png.data[i]},${png.data[i + 1]},${png.data[i + 2]}`);
    }
  }
  assert.ok(colours.size <= 32, `${colours.size} colours`);
});
