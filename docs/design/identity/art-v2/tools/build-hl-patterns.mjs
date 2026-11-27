// Highlight underline patterns: five "ink" strips, single-color MASK (binary alpha; color comes from CSS).
// Usage:  node docs/design/identity/art-v2/tools/build-hl-patterns.mjs [--check] [--sheet <file.png>]
//   --check   writes nothing; exits 1 if the PNGs differ from the grid.
//   --sheet   8x contact sheet (review only, not committed).
// Output: art-v2/common/hl/ul-<name>.png. Afterwards: `pnpm sync:art` (public/art copy) and gen-reader-art (tokens).
//
// Rules: tiles repeat at whole multiples; 2 art pixels high (wave and double line use 3: the wave amplitude and two
// strips + 1 gap do not fit in two rows; all sit on the bottom edge of the line);
// no partial alpha; no color (the underline color is applied via `background-color` over the `mask`, so the five
// semantic colors and four themes share ONE pattern set). `X` = ink, `.` = empty. Shape travels with the theme/semantic
// color: color alone never carries meaning (reader.css `.rd-hl`).
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ART = path.resolve(here, '..');
const REPO = path.resolve(ART, '..', '..', '..', '..');
const { PNG } = createRequire(path.join(REPO, 'package.json'))('pngjs');

/** Semantic color -> shape mapping (visual layer only; persistence/Rust know nothing about it). */
export const HL_FORMS = {
  yellow: 'solid',
  green: 'dotted',
  blue: 'dashed',
  pink: 'wavy',
  purple: 'double',
};

/** Pattern grids. Width = tile period (art pixels). */
export const PATTERNS = {
  solid: ['XXXX', 'XXXX'],
  dotted: ['XX..', 'XX..'],
  dashed: ['XXXXXX..', 'XXXXXX..'],
  wavy: ['.XX.....', 'X..XX..X', '.....XX.'],
  double: ['XXXX', '....', 'XXXX'],
};
export const NAMES = Object.keys(PATTERNS);

function check(name) {
  const rows = PATTERNS[name];
  const width = rows[0].length;
  for (const row of rows) {
    if (row.length !== width) throw new Error(`${name}: rows differ in width`);
    if (!/^[X.]+$/.test(row)) throw new Error(`${name}: only X and . allowed`);
  }
  if (rows.length > 3) throw new Error(`${name}: more than 3 art px tall`);
}

/** Grid -> PNG buffer (black, binary alpha). */
export function renderPattern(name) {
  check(name);
  const rows = PATTERNS[name];
  const png = new PNG({ width: rows[0].length, height: rows.length });
  rows.forEach((row, y) => {
    [...row].forEach((ch, x) => {
      const i = (png.width * y + x) << 2;
      png.data[i] = 0;
      png.data[i + 1] = 0;
      png.data[i + 2] = 0;
      png.data[i + 3] = ch === 'X' ? 255 : 0;
    });
  });
  return PNG.sync.write(png);
}

function writeSheet(file) {
  const scale = 8;
  const gap = 4;
  const tiles = 6; // each pattern repeated 6 times side by side
  const widths = NAMES.map((name) => PATTERNS[name][0].length * tiles * scale);
  const width = Math.max(...widths) + gap * 2;
  const rowH = 3 * scale + gap * 2;
  const sheet = new PNG({ width, height: rowH * NAMES.length });
  sheet.data.fill(0);
  for (let i = 0; i < sheet.data.length; i += 4) {
    sheet.data[i] = 0xf4;
    sheet.data[i + 1] = 0xe9;
    sheet.data[i + 2] = 0xd2;
    sheet.data[i + 3] = 255;
  }
  NAMES.forEach((name, n) => {
    const rows = PATTERNS[name];
    for (let t = 0; t < tiles; t += 1) {
      rows.forEach((row, y) => {
        [...row].forEach((ch, x) => {
          if (ch !== 'X') return;
          for (let dy = 0; dy < scale; dy += 1) {
            for (let dx = 0; dx < scale; dx += 1) {
              const px = gap + (t * row.length + x) * scale + dx;
              const py = n * rowH + gap + y * scale + dy;
              const i = (width * py + px) << 2;
              sheet.data[i] = 0x7a;
              sheet.data[i + 1] = 0x44;
              sheet.data[i + 2] = 0x14;
            }
          }
        });
      });
    }
  });
  fs.writeFileSync(file, PNG.sync.write(sheet));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const checkOnly = process.argv.includes('--check');
  const sheetIndex = process.argv.indexOf('--sheet');
  if (sheetIndex !== -1) writeSheet(process.argv[sheetIndex + 1]);
  const dir = path.join(ART, 'common', 'hl');
  fs.mkdirSync(dir, { recursive: true });
  let stale = 0;
  let written = 0;
  for (const name of NAMES) {
    const file = path.join(dir, `ul-${name}.png`);
    const bytes = renderPattern(name);
    if (fs.existsSync(file) && Buffer.compare(fs.readFileSync(file), bytes) === 0) continue;
    if (checkOnly) {
      console.error(`out of date: ${path.relative(REPO, file)}`);
      stale += 1;
    } else {
      fs.writeFileSync(file, bytes);
      written += 1;
    }
  }
  console.log(`hl-patterns: ${NAMES.length} patterns; written ${written}, stale ${stale}`);
  if (stale > 0) process.exit(1);
}
