// Menu icons: 12x12, multi-color, hand-written grids. This FILE is the source; the PNGs are produced by
// `build-menu-icons.mjs` (art-v2/{day,night}/menu-<name>.png). No Codex: 12x12 cannot be produced cleanly.
// Line example: `workshop-sprites.mjs` (12x12 seal) and `reader-icons.mjs` (16x16 family).
//
// Rules (same as the reader icons):
//  - 1 pixel single outline; color is `#290c04` by day, `#1e0903` at night; the day/night difference is ONLY the outline.
//  - Top-left light: top/left edge light tone, bottom/right dark tone. No gradient, no partial alpha.
//  - At most 12 colors (outline included); copper/brass/leather/parchment/ember/iron ramps (see PAL).
//  - Body 10x10; the outline fills the outer ring (12x12). The outline is not written into the grid.
//  - The trash bin is not a red alarm: an ash shovel/coal bucket with an ember inside (warm, not alarming).
//
// A menu row draws 12 art pixels (= 24 css px @100%); these icons are not shown in Minimal.

export const SIZE = 12;
export const OUTLINE = { day: '290c04', night: '1e0903' };

/** Single-character palette (same hex values as the reader icons). */
export const PAL = {
  // brass (dark -> light)
  u: '7a4414', v: 'c0791f', w: 'f2b52f', x: 'fbde80',
  // parchment
  p: 'b98f62', q: 'd6b27c', r: 'ebd2a0', s: 'f7e8c4',
  // leather / red
  A: '4e1c28', B: '8c2a1e', C: 'b84a2a',
  // ember
  M: 'a8330c', N: 'de640b', O: 'f59a2c', P: 'ffe38a',
  // plank
  b: '4d2111', c: '73391b', d: 'a84e13', e: 'd27b22',
  // blue
  E: '132651', F: '214875', G: '4f8fb0',
  // iron
  1: '262a38', 2: '3f4d54', 3: '7f929a',
};

/** Body grids (10x10; `.` transparent). */
export const BODIES = {
  // Open book: two pages, spine in the middle, leather binding at the bottom.
  open: [
    '..ss..rr..',
    '.ssspprrr.',
    'sssspprrrr',
    'sqqspprqqr',
    'sssspprrrr',
    'sqqspprqqr',
    'sssspprrrr',
    'BBBBppBBBB',
    '.AAAAAAAA.',
    '..........',
  ],
  // Add to shelf: three books on a shelf board, an ember plus at the top right.
  shelf: [
    '.......O..',
    '......OPO.',
    '...FFE.OO.',
    'CBAFFE....',
    'CBAFFEwwu.',
    'CBAFFEwwu.',
    'CBAFFEwwu.',
    'CBAFFEwwu.',
    'eeeeeeeeee',
    'cccccccccc',
  ],
  // Add to queue: three horizontal books stacked (spine-banded), the middle one shifted by one pixel.
  queue: [
    '.CCCCCCCC.',
    '.BwBBBBwB.',
    '.AAAAAAAA.',
    '..GGGGGGGG',
    '..FwFFFFwF',
    '..EEEEEEEE',
    '.ddddddddd',
    '.cwccccwcc',
    '.bbbbbbbbb',
    '..........',
  ],
  // Show in folder: brass folder, a page visible behind it.
  folder: [
    '.xxxx.rrr.',
    'xwwwwxsrru',
    'xxxxxxxxxu',
    'xwwwwwwwwu',
    'xwwwwwwwwu',
    'xwwwwwwwwu',
    'xwwwwwwwwu',
    'xwwwwwwwwu',
    'uvvvvvvvvu',
    '..........',
  ],
  // Remove: ash/coal bucket; ember inside, iron handle on the side. No alarm red.
  bin: [
    '.....O....',
    '..NOPPON..',
    '3333333333',
    '.32222221.',
    '.32222221.',
    '.3wwwwww1.',
    '.32222221.',
    '..322221..',
    '..322221..',
    '..111111..',
  ],
  // Info: dark "i" on a brass seal.
  info: [
    '...xxww...',
    '..xwwwwv..',
    '.xwwAAwwv.',
    'xwwwwwwwwv',
    'xwwwAAwwwv',
    'xwwwAAwwwv',
    'xwwwAAwwwv',
    '.vwwAAwwu.',
    '..vwwwwu..',
    '...uuuu...',
  ],
};

export const NAMES = Object.keys(BODIES).map((name) => `menu-${name}`);

/** Centers the body in 12x12 and outlines it ('0'). `name`: `menu-<name>`. */
export function gridOf(name) {
  const body = BODIES[name.replace(/^menu-/, '')];
  if (body === undefined) throw new Error(`unknown menu icon: ${name}`);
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
