// About seals: 24x24, multi-color, hand-written grids. This FILE is the source; the PNGs are produced by
// `build-seal-icons.mjs` (art-v2/{day,night}/seal-<name>.png). No Codex: the 24x24 seal is hand drawn.
// The three seals carry the product's three promises: Local (house with a hearth), Offline (crossbar over a plug),
// Your data (book with a key).
//
// Rules (same language as the menu/reader icons):
//  - 1 pixel single outline (day `#290c04`, night `#1e0903`); the day/night difference is ONLY the outline.
//  - Top-left light; no gradient or partial alpha (binary alpha); at most 16 colors (outline included).
//  - Body is a 22x22 brass medallion (DISC, hand written) + a 12x12 symbol (GLYPHS, hand written); the symbol is placed
//    at (5,5) in the middle of the medallion. The empty medallion pixel to the bottom-right of a pixel whose symbol color is `b`
//    (dark wood) becomes `x` (light brass): an embossed impression. `g` = gap: reveals the medallion color under the symbol.
//  - The medallion brass ramp (`u v w x`) is the same as the sidebar/menu icons; symbol colors are wood, ember and parchment.

import { OUTLINE as MENU_OUTLINE, PAL as MENU_PAL } from './menu-icons.mjs';

export const SIZE = 24;
export const OUTLINE = MENU_OUTLINE;
export const PAL = MENU_PAL;

/** Medallion body, 22x22 (`.` transparent). Top-left light (`x`), bottom-right dark (`u`), inner groove `v`. */
export const DISC = [
  '........xxxxxx........',
  '.....xxxvvvvvvxxx.....',
  '....xvvvvwwwwvvvvx....',
  '...xvvwwwwwwwwwwvvu...',
  '..xvvwwwwwwwwwwwwvvu..',
  '.xvvwwwwwwwwwwwwwwvvu.',
  '.xvwwwwwwwwwwwwwwwwvu.',
  '.xvwwwwwwwwwwwwwwwwvu.',
  'xvvwwwwwwwwwwwwwwwwvvu',
  'xvwwwwwwwwwwwwwwwwwwvu',
  'xvwwwwwwwwwwwwwwwwwwvu',
  'xvwwwwwwwwwwwwwwwwwvvu',
  'xvwwwwwwwwwwwwwwwwvvvu',
  'xvvwwwwwwwwwwwwwwvvvvu',
  '.xvwwwwwwwwwwwwwvvvvu.',
  '.xvwwwwwwwwwwwwvvvvvu.',
  '.xvvwwwwwwwwwwvvvvvvu.',
  '..xvvwwwwwwwwvvvvvvu..',
  '...uvvwwwwwwvvvvvvu...',
  '....uvvvvwwvvvvvvu....',
  '.....uuuvvvvvvuuu.....',
  '........uuuuuu........',
];

/** Symbols, 12x12 (`.` lets the medallion show). `b` wood, `c` light wood, `N O P` ember, `M` red, `r q p` parchment, `g` gap. */
export const GLYPHS = {
  // Local: house with a hearth (roof, body, ember in the doorway).
  local: [
    '.....bb.....',
    '....bbbb....',
    '...bbbbbb...',
    '..bbbbbbbb..',
    '.bbbbbbbbbb.',
    'bbbbbbbbbbbb',
    '.bbbbbbbbbb.',
    '.bbbbNNbbbb.',
    '.bbbNOONbbb.',
    '.bbNOPPONbb.',
    '.bbbbbbbbbb.',
    '.bbbbbbbbbb.',
  ],
  // Offline: plug (two prongs, body, cable) with a red crossbar over it.
  offline: [
    '...b....b.gM',
    '...b....bgMM',
    '...b....gMMg',
    '..bbbbbgMMg.',
    '..bbbbgMMg..',
    '..bbbgMMgb..',
    '...bgMMgb...',
    '...gMMgb....',
    '..gMMgb.....',
    '.gMMgbb.....',
    'gMMg.bb.....',
    'MMg..bb.....',
  ],
  // Your data: book with a wooden cover, a light-colored key in the middle; page edge at the bottom.
  yours: [
    '.cbbbbbbbbb.',
    '.cbbxxxxbbb.',
    '.cbbxbbxbbb.',
    '.cbbxbbxbbb.',
    '.cbbxxxxbbb.',
    '.cbbbxxbbbb.',
    '.cbbbxxbbbb.',
    '.cbbbxxxbbb.',
    '.cbbbxxbbbb.',
    '.cbbbxxxxbb.',
    '.crrrrrrrrr.',
    '.pppppppppp.',
  ],
};

export const NAMES = Object.keys(GLYPHS).map((name) => `seal-${name}`);

/** Medallion + symbol, 24x24 grid without outline (the outline `0` is written around it). `name`: `seal-<name>`. */
export function gridOf(name) {
  const glyph = GLYPHS[name.replace(/^seal-/, '')];
  if (glyph === undefined) throw new Error(`unknown seal: ${name}`);
  if (DISC.length !== SIZE - 2) throw new Error(`disc: ${DISC.length} rows`);
  for (const [i, row] of DISC.entries()) {
    if (row.length !== SIZE - 2) throw new Error(`disc: row ${i} has ${row.length} cells`);
  }
  if (glyph.length !== 12) throw new Error(`${name}: ${glyph.length} glyph rows`);
  for (const [i, row] of glyph.entries()) {
    if (row.length !== 12) throw new Error(`${name}: glyph row ${i} has ${row.length} cells`);
  }
  // Body grid: medallion + symbol.
  const body = DISC.map((row) => row.split(''));
  for (let y = 0; y < 12; y += 1) {
    for (let x = 0; x < 12; x += 1) {
      const cell = glyph[y][x];
      if (cell === '.') continue;
      const by = y + 5;
      const bx = x + 5;
      if (DISC[by][bx] === '.') throw new Error(`${name}: glyph cell ${x},${y} leaves the disc`);
      if (cell === 'g') continue;
      body[by][bx] = cell;
    }
  }
  // Emboss: if the bottom-right of a dark wood `b` pixel is the medallion color, it becomes light brass `x`.
  for (let y = 0; y < 12; y += 1) {
    for (let x = 0; x < 12; x += 1) {
      if (glyph[y][x] !== 'b') continue;
      const nx = x + 1;
      const ny = y + 1;
      if (nx > 11 || ny > 11) continue;
      if (glyph[ny][nx] !== '.') continue;
      const cell = body[ny + 5][nx + 5];
      if (cell === 'w' || cell === 'v') body[ny + 5][nx + 5] = 'x';
    }
  }
  // Outline (`0`): a transparent pixel with at least one filled neighbor out of four.
  const grid = Array.from({ length: SIZE }, () => Array(SIZE).fill('.'));
  body.forEach((row, y) => {
    for (let x = 0; x < row.length; x += 1) grid[y + 1][x + 1] = row[x];
  });
  const out = grid.map((row) => row.slice());
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      if (grid[y][x] !== '.') continue;
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        const cell = grid[y + dy]?.[x + dx];
        if (cell !== undefined && cell !== '.') out[y][x] = '0';
      }
    }
  }
  return out.map((row) => row.join(''));
}
