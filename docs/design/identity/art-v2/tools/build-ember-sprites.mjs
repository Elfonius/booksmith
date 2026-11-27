// Renders the ember sprite strips from the grid to PNG: art-v2/{day,night}/ember-<size>.png (7 frames, horizontal).
// Usage:  node docs/design/identity/art-v2/tools/build-ember-sprites.mjs [--check] [--sheet <file.png>]
//   --check   writes nothing; exits 1 if the PNGs differ from the grid.
//   --sheet   day + night contact sheet (16x, real background colors; review only, not committed).
// Afterwards: `pnpm sync:art` (public/art copy); manifest: `python -I tools/inventory.py`.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { FRAME_COUNT, FRAME_NAMES, SIZES, colorOf, frameGrid } from './ember-sprites.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ART = path.resolve(here, '..');
const REPO = path.resolve(ART, '..', '..', '..', '..');
const { PNG } = createRequire(path.join(REPO, 'package.json'))('pngjs');

const hex = (value) => [0, 2, 4].map((i) => parseInt(value.slice(i, i + 2), 16));

/** One size's strip (7 frames, horizontal) -> PNG buffer (binary alpha). */
export function renderStrip(size, theme) {
  const png = new PNG({ width: size * FRAME_COUNT, height: size });
  FRAME_NAMES.forEach((name, n) => {
    const rows = frameGrid(size, name);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const key = rows[y][x];
        const i = (png.width * y + n * size + x) << 2;
        if (key === '.') {
          png.data[i + 3] = 0;
          continue;
        }
        const [r, g, b] = hex(colorOf(theme, key));
        png.data[i] = r;
        png.data[i + 1] = g;
        png.data[i + 2] = b;
        png.data[i + 3] = 255;
      }
    }
  });
  return PNG.sync.write(png);
}

/** Contact sheet: day (honey) and night (soot) on real backgrounds, 16x; one row per size. */
function writeSheet(file) {
  const scale = 16;
  const pad = 2;
  const themes = [
    ['day', [0xf5, 0xdf, 0xae]],
    ['night', [0x14, 0x09, 0x05]],
  ];
  const widest = 8 * FRAME_COUNT + pad * (FRAME_COUNT + 1);
  const rowH = 8 + pad * 2;
  const sheet = new PNG({ width: widest * scale, height: rowH * SIZES.length * themes.length * scale });
  let rowIndex = 0;
  for (const [theme, bg] of themes) {
    for (const size of SIZES) {
      const strip = PNG.sync.read(renderStrip(size, theme));
      const top = rowIndex * rowH * scale;
      for (let y = 0; y < rowH * scale; y += 1) {
        for (let x = 0; x < widest * scale; x += 1) {
          const i = (sheet.width * (top + y) + x) << 2;
          sheet.data[i] = bg[0];
          sheet.data[i + 1] = bg[1];
          sheet.data[i + 2] = bg[2];
          sheet.data[i + 3] = 255;
        }
      }
      for (let n = 0; n < FRAME_COUNT; n += 1) {
        for (let y = 0; y < size; y += 1) {
          for (let x = 0; x < size; x += 1) {
            const s = (strip.width * y + n * size + x) << 2;
            if (strip.data[s + 3] === 0) continue;
            const ox = (pad + n * (8 + pad) + x) * scale;
            const oy = top + (pad + y) * scale;
            for (let dy = 0; dy < scale; dy += 1) {
              for (let dx = 0; dx < scale; dx += 1) {
                const i = (sheet.width * (oy + dy) + ox + dx) << 2;
                sheet.data[i] = strip.data[s];
                sheet.data[i + 1] = strip.data[s + 1];
                sheet.data[i + 2] = strip.data[s + 2];
              }
            }
          }
        }
      }
      rowIndex += 1;
    }
  }
  fs.writeFileSync(file, PNG.sync.write(sheet));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  const sheetIndex = process.argv.indexOf('--sheet');
  if (sheetIndex !== -1) writeSheet(process.argv[sheetIndex + 1]);
  let stale = 0;
  let written = 0;
  for (const theme of ['day', 'night']) {
    for (const size of SIZES) {
      const file = path.join(ART, theme, `ember-${size}.png`);
      const bytes = renderStrip(size, theme);
      if (fs.existsSync(file) && Buffer.compare(fs.readFileSync(file), bytes) === 0) continue;
      if (check) {
        console.error(`out of date: ${path.relative(REPO, file)}`);
        stale += 1;
      } else {
        fs.writeFileSync(file, bytes);
        written += 1;
      }
    }
  }
  console.log(`ember-sprites: ${SIZES.length} sizes x 2 themes; written ${written}, stale ${stale}`);
  if (stale > 0) process.exit(1);
}
