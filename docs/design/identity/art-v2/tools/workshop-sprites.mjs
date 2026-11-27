// Workshop sprites: the 12x12 "Forged" seal. This FILE is the source; the PNGs are produced by
// `build-workshop-sprites.mjs` (art-v2/{day,night}/seal.png). No Codex: hand-written grid.
//
// Rules (same as the reader icons): 1 pixel single outline (day #290c04, night #1e0903), top-left light
// (top/left light, bottom/right dark), no gradient or partial alpha, at most 5 colors. Body 10x10; the outline fills the outer ring.

export const SIZE = 12;
export const OUTLINE = { day: '290c04', night: '1e0903' };
/** Leather/red ramp (same hex values as the reader palette's A/B/C keys) + ember yellow. */
export const PAL = { A: '4e1c28', B: '8c2a1e', C: 'b84a2a', O: 'f59a2c' };

/** Seal body (10x10): a beeswax drop; an embossed anvil (dark) in the middle with a single ember dot above it. */
const BODY = [
  '..CCCCCC..',
  '.CCBBBBBB.',
  'CCBBOBBBBA',
  'CBBAAAABBA',
  'CBBBAABBBA',
  'CBBAAAABBA',
  'CBBBBBBBBA',
  'BBBBBBBBAA',
  '.BBBBBBAA.',
  '..AAAAAA..',
];

export const SEALS = { seal: BODY };

/**
 * Workshop item shelf: `common/props/<name>.png` (theme independent, ready-made sprites; same order and names as
 * `booksmith-core::workshop::ITEM_IDS`; `src/screens/workshop/items.test.ts` compares the two).
 */
export const PROPS = [
  'candle',
  'hourglass',
  'anvil',
  'scrolls',
  'vase',
  'ivy',
  'mug',
  'bookends',
  'owl',
  'catsit',
];
export const NAMES = Object.keys(SEALS);

/** Centers the body in 12x12 and outlines it ('0'). */
export function gridOf(name) {
  const body = SEALS[name];
  if (body === undefined) throw new Error(`unknown workshop sprite: ${name}`);
  for (const [i, row] of body.entries()) {
    if (row.length !== SIZE - 2) throw new Error(`${name}: row ${i} has ${row.length} cells`);
  }
  if (body.length !== SIZE - 2) throw new Error(`${name}: ${body.length} rows`);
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
        const c = grid[y + dy]?.[x + dx];
        if (c !== undefined && c !== '.') {
          out[y][x] = '0';
          break;
        }
      }
    }
  }
  return out.map((row) => row.join(''));
}
