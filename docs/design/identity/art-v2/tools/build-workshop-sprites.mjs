// Renders the workshop sprites from the grid to PNG: art-v2/{day,night}/<name>.png (currently `seal`).
// Usage:  node docs/design/identity/art-v2/tools/build-workshop-sprites.mjs [--check] [--sheet <file.png>]
//   --check   writes nothing; exits 1 if the PNGs differ from the grid.
//   --sheet   day + night contact sheet (16x; review only, not committed).
// Afterwards: `node docs/design/north-star/tools/gen-reader-art.mjs` and `pnpm sync:art`; manifest: `python -I tools/inventory.py`.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CODEX_PAL, codexGrid } from './codex-grids.mjs';
import { NAMES, OUTLINE, PAL, SIZE, gridOf as handGridOf } from './workshop-sprites.mjs';

/** The Codex grid if present, otherwise the hand-written grid. */
export const gridOf = (name) => codexGrid('workshop', name) ?? handGridOf(name);

const here = path.dirname(fileURLToPath(import.meta.url));
const ART = path.resolve(here, '..');
const REPO = path.resolve(ART, '..', '..', '..', '..');
const { PNG } = createRequire(path.join(REPO, 'package.json'))('pngjs');

const hex = (value) => [0, 2, 4].map((i) => parseInt(value.slice(i, i + 2), 16));

/** Grid -> PNG buffer (binary alpha). */
export function renderSprite(name, theme) {
  const grid = gridOf(name);
  const png = new PNG({ width: SIZE, height: SIZE });
  const colors = { ...PAL, ...CODEX_PAL, 0: OUTLINE[theme] };
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      const key = grid[y][x];
      const i = (SIZE * y + x) << 2;
      if (key === '.') {
        png.data[i + 3] = 0;
        continue;
      }
      const hexValue = colors[key];
      if (hexValue === undefined) throw new Error(`${name}: unknown palette key '${key}' at ${x},${y}`);
      const [r, g, b] = hex(hexValue);
      png.data[i] = r;
      png.data[i + 1] = g;
      png.data[i + 2] = b;
      png.data[i + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}

function writeSheet(file) {
  const scale = 16;
  const cell = SIZE * scale + 16;
  const themes = [
    ['day', [0xcf, 0x9c, 0x63]],
    ['night', [0x2a, 0x15, 0x0d]],
  ];
  const sheet = new PNG({ width: cell * NAMES.length, height: cell * themes.length });
  for (const [t, [theme, bg]] of themes.entries()) {
    for (let y = 0; y < cell; y += 1) {
      for (let x = 0; x < sheet.width; x += 1) {
        const i = (sheet.width * (t * cell + y) + x) << 2;
        sheet.data[i] = bg[0];
        sheet.data[i + 1] = bg[1];
        sheet.data[i + 2] = bg[2];
        sheet.data[i + 3] = 255;
      }
    }
    NAMES.forEach((name, n) => {
      const src = PNG.sync.read(renderSprite(name, theme));
      for (let y = 0; y < SIZE; y += 1) {
        for (let x = 0; x < SIZE; x += 1) {
          const s = (SIZE * y + x) << 2;
          if (src.data[s + 3] === 0) continue;
          for (let dy = 0; dy < scale; dy += 1) {
            for (let dx = 0; dx < scale; dx += 1) {
              const i =
                (sheet.width * (t * cell + 8 + y * scale + dy) + (n * cell + 8 + x * scale + dx)) << 2;
              sheet.data[i] = src.data[s];
              sheet.data[i + 1] = src.data[s + 1];
              sheet.data[i + 2] = src.data[s + 2];
            }
          }
        }
      }
    });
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
    for (const name of NAMES) {
      const file = path.join(ART, theme, `${name}.png`);
      const bytes = renderSprite(name, theme);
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
  console.log(`workshop-sprites: ${NAMES.length} sprites x 2 themes; written ${written}, stale ${stale}`);
  if (stale > 0) process.exit(1);
}
