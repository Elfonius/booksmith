// Renders the Minimal workshop line icons from the grid to files: art-v2/common/mono/mono-<item>.{svg,png}.
// Usage:  node docs/design/identity/art-v2/tools/build-mono-icons.mjs [--check] [--sheet <file.png>]
//   --check   writes nothing; exits 1 if the files differ from the grid.
//   --sheet   preview sheet (1x, 3x, 10x; light and dark background; review only, not committed).
// Output formats:
//   .svg  viewBox 0 0 16 16, `shape-rendering="crispEdges"`, `fill="currentColor"`: used inline or via `mask-image`;
//         color comes from the `color` property (Minimal light/dark follow automatically).
//   .png  16x16, black (#000) + binary alpha: `mask-image: url(...)` + `background-color: currentColor` + `image-rendering: pixelated`.
// Afterwards: `pnpm sync:art` (public/art copy) and `python -I tools/inventory.py` (manifest).
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ITEMS, SIZE, gridOf } from './mono-icons.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ART = path.resolve(here, '..');
const REPO = path.resolve(ART, '..', '..', '..', '..');
const OUT = path.join(ART, 'common', 'mono');
const { PNG } = createRequire(path.join(REPO, 'package.json'))('pngjs');

/** Grid -> PNG buffer (black, binary alpha). */
export function renderPng(id) {
  const grid = gridOf(id);
  const png = new PNG({ width: SIZE, height: SIZE });
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      const i = (SIZE * y + x) << 2;
      png.data[i + 3] = grid[y][x] === '#' ? 255 : 0;
    }
  }
  return PNG.sync.write(png);
}

/** Grid -> SVG text (horizontal runs merged into a single `path`, integer coordinates). */
export function renderSvg(id) {
  const grid = gridOf(id);
  const parts = [];
  for (let y = 0; y < SIZE; y += 1) {
    let x = 0;
    while (x < SIZE) {
      if (grid[y][x] !== '#') {
        x += 1;
        continue;
      }
      let end = x;
      while (end < SIZE && grid[y][end] === '#') end += 1;
      parts.push(`M${x} ${y}h${end - x}v1h-${end - x}z`);
      x = end;
    }
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16" shape-rendering="crispEdges">` +
    `<path fill="currentColor" d="${parts.join('')}"/></svg>\n`
  );
}

function writeSheet(file) {
  const scales = [1, 3, 10];
  const pad = 8;
  const cellW = scales.reduce((sum, s) => sum + SIZE * s + pad, 0);
  const rowH = SIZE * 10 + pad;
  const rows = [
    [[0xcf, 0xcf, 0xd2], [0x22, 0x22, 0x28]], // Minimal light: dark ink / light background
    [[0x1b, 0x1b, 0x1f], [0xe6, 0xe6, 0xe8]], // Minimal dark: light ink / dark background
  ].map(([bg, ink]) => ({ bg: [bg[0] > 0x80 ? 0xf6 : 0x16, bg[0] > 0x80 ? 0xf6 : 0x16, bg[0] > 0x80 ? 0xf2 : 0x1a], ink }));
  const per = 5;
  const lines = Math.ceil(ITEMS.length / per);
  const sheet = new PNG({ width: cellW * per, height: rowH * lines * rows.length });
  rows.forEach((theme, t) => {
    for (let y = 0; y < rowH * lines; y += 1) {
      for (let x = 0; x < sheet.width; x += 1) {
        const i = (sheet.width * (t * rowH * lines + y) + x) << 2;
        sheet.data[i] = theme.bg[0];
        sheet.data[i + 1] = theme.bg[1];
        sheet.data[i + 2] = theme.bg[2];
        sheet.data[i + 3] = 255;
      }
    }
    ITEMS.forEach((id, n) => {
      const grid = gridOf(id);
      let ox = (n % per) * cellW + pad / 2;
      const oy = t * rowH * lines + Math.floor(n / per) * rowH + pad / 2;
      for (const s of scales) {
        for (let y = 0; y < SIZE; y += 1) {
          for (let x = 0; x < SIZE; x += 1) {
            if (grid[y][x] !== '#') continue;
            for (let dy = 0; dy < s; dy += 1) {
              for (let dx = 0; dx < s; dx += 1) {
                const i = (sheet.width * (oy + y * s + dy) + (ox + x * s + dx)) << 2;
                sheet.data[i] = theme.ink[0];
                sheet.data[i + 1] = theme.ink[1];
                sheet.data[i + 2] = theme.ink[2];
              }
            }
          }
        }
        ox += SIZE * s + pad;
      }
    });
  });
  fs.writeFileSync(file, PNG.sync.write(sheet));
}

const PREVIEW = path.join(ART, 'preview-labels-mono.html');

/** The inlined SVG block in the preview page (between the MONO-BEGIN ... MONO-END markers) is written from the grid. */
export function previewHtml(html) {
  const NL = '\n';
  const body = ITEMS.map((id) => `    ${id}: ${JSON.stringify(renderSvg(id).trim())},`).join(NL);
  const block = ['/*MONO-BEGIN*/', '  const MONO = {', body, '  };', '  /*MONO-END*/'].join(NL);
  return html.replace(/\/\*MONO-BEGIN\*\/[\s\S]*?\/\*MONO-END\*\//, () => block);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  const sheetIndex = process.argv.indexOf('--sheet');
  if (sheetIndex !== -1) writeSheet(process.argv[sheetIndex + 1]);
  let stale = 0;
  let written = 0;
  if (!check) fs.mkdirSync(OUT, { recursive: true });
  for (const id of ITEMS) {
    for (const [ext, bytes] of [
      ['png', renderPng(id)],
      ['svg', Buffer.from(renderSvg(id), 'utf8')],
    ]) {
      const file = path.join(OUT, `mono-${id}.${ext}`);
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
  const html = fs.readFileSync(PREVIEW, 'utf8');
  const next = previewHtml(html);
  if (next !== html) {
    if (check) {
      console.error(`out of date: ${path.relative(REPO, PREVIEW)}`);
      stale += 1;
    } else {
      fs.writeFileSync(PREVIEW, next);
      written += 1;
    }
  }
  console.log(`mono-icons: ${ITEMS.length} icons x 2 formats; written ${written}, stale ${stale}`);
  if (stale > 0) process.exit(1);
}
