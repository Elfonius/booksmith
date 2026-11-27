// Lantern glows: round, stepped, NO dither, binary alpha.
//   day/glow-l.png, day/glow-r.png  150x96  shelf lantern (case corner) light; replaces the old rectangular cream dither halo.
//   day/glow-s.png, night/glow-s.png 30x30  light of the single sidebar lantern (new).
// The night shelf glow (night/glow-l|r.png) is UNCHANGED (a warm dither ramp works well on dark backgrounds).
//
// Why: the old day sprite looked like a flat 150x96 box on the wall: the half-ellipse dither edge was only on the
// inner side, and the outer side was cut square by the case. The new sprite touches NO edge of its box; 3 nested
// filled ellipses, fully transparent outside; colors are the existing day light ramp (no new colors).
//
// Usage:  node docs/design/identity/art-v2/tools/build-lamp-glow.mjs [--check] [--sheet <file.png>]
//   --check  writes nothing; exits 1 if the PNGs differ from the generator.
// Afterwards: `node docs/design/north-star/tools/gen-theme-art.mjs`, `pnpm sync:art`, manifest: `python -I tools/inventory.py`.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ART = path.resolve(here, '..');
const REPO = path.resolve(ART, '..', '..', '..', '..');
const { PNG } = createRequire(path.join(REPO, 'package.json'))('pngjs');

const hex = (value) => [0, 2, 4].map((i) => parseInt(value.slice(i, i + 2), 16));

/** Day light ramp (the same three colors as the old glow-l.png): outside to inside. */
const DAY_RAMP = ['e8c78e', 'f0d6a0', 'f8e6b8'];
/** Night light ramp (the same three colors as the old night/glow-l.png): outside to inside. */
const NIGHT_RAMP = ['4a2412', '633116', '8a4519'];

/**
 * @typedef {{ w: number; h: number; cx: number; cy: number; rings: Array<[number, number]> }} Spec
 * `rings`: outside to inside [radius-x, radius-y]; a pixel is painted if its center (x+0.5; y+0.5) is inside the ellipse.
 */
/** @type {Record<string, { theme: 'day' | 'night'; spec: Spec }>} */
export const SPRITES = {
  // Shelf lantern, left: lantern at the case corner (left 5 art pixels, width 14) => light center x=24 (sprite shifted by -12).
  'day/glow-l': { theme: 'day', spec: { w: 150, h: 96, cx: 24, cy: 16, rings: [[12, 17], [8.5, 12], [5, 7]] } },
  'day/glow-r': { theme: 'day', spec: { w: 150, h: 96, cx: 150 - 24, cy: 16, rings: [[12, 17], [8.5, 12], [5, 7]] } },
  'day/glow-s': { theme: 'day', spec: { w: 30, h: 30, cx: 15, cy: 15, rings: [[15, 15], [11, 11], [7, 7]] } },
  'night/glow-s': { theme: 'night', spec: { w: 30, h: 30, cx: 15, cy: 15, rings: [[15, 15], [11, 11], [7, 7]] } },
};

/** Sprite -> PNG buffer (binary alpha, no dither). */
export function render(name) {
  const { theme, spec } = SPRITES[name];
  const ramp = (theme === 'day' ? DAY_RAMP : NIGHT_RAMP).map(hex);
  const png = new PNG({ width: spec.w, height: spec.h });
  for (let y = 0; y < spec.h; y += 1) {
    for (let x = 0; x < spec.w; x += 1) {
      let level = -1;
      spec.rings.forEach(([rx, ry], index) => {
        const dx = (x + 0.5 - spec.cx) / rx;
        const dy = (y + 0.5 - spec.cy) / ry;
        if (dx * dx + dy * dy <= 1) level = index;
      });
      const i = (spec.w * y + x) << 2;
      if (level < 0) {
        png.data[i + 3] = 0;
        continue;
      }
      const [r, g, b] = ramp[level];
      png.data[i] = r;
      png.data[i + 1] = g;
      png.data[i + 2] = b;
      png.data[i + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}

const checkOnly = process.argv.includes('--check');
let stale = 0;
for (const name of Object.keys(SPRITES)) {
  const file = path.join(ART, `${name}.png`);
  const bytes = render(name);
  const current = fs.existsSync(file) ? fs.readFileSync(file) : null;
  const same = current !== null && Buffer.compare(current, bytes) === 0;
  if (!same) stale += 1;
  if (checkOnly) {
    console.log(`${same ? 'ok   ' : 'STALE'} ${name}.png`);
  } else if (!same) {
    fs.writeFileSync(file, bytes);
    console.log(`wrote ${name}.png`);
  } else {
    console.log(`same  ${name}.png`);
  }
}

const sheetAt = process.argv.indexOf('--sheet');
if (sheetAt > 0) {
  const scale = 6;
  const items = [
    ['day/glow-l', [0xdc, 0xae, 0x75]],
    ['day/glow-s', [0xc0, 0x88, 0x52]],
    ['night/glow-s', [0x2a, 0x15, 0x0d]],
  ];
  const cell = (n) => SPRITES[n].spec;
  const width = items.reduce((sum, [n]) => sum + cell(n).w * scale + 16, 0);
  const height = Math.max(...items.map(([n]) => cell(n).h * scale)) + 16;
  const sheet = new PNG({ width, height });
  let ox = 8;
  for (const [n, bg] of items) {
    const { w, h } = cell(n);
    const src = PNG.sync.read(render(n));
    for (let y = 0; y < h * scale; y += 1) {
      for (let x = 0; x < w * scale; x += 1) {
        const s = (w * Math.floor(y / scale) + Math.floor(x / scale)) << 2;
        const i = (width * (8 + y) + ox + x) << 2;
        const on = src.data[s + 3] !== 0;
        sheet.data[i] = on ? src.data[s] : bg[0];
        sheet.data[i + 1] = on ? src.data[s + 1] : bg[1];
        sheet.data[i + 2] = on ? src.data[s + 2] : bg[2];
        sheet.data[i + 3] = 255;
      }
    }
    ox += w * scale + 16;
  }
  fs.writeFileSync(process.argv[sheetAt + 1], PNG.sync.write(sheet));
}
if (checkOnly && stale > 0) process.exit(1);
