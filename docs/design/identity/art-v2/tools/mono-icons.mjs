// Minimal workshop items: 16x16 SINGLE-COLOR line icons, hand-written grids.
// This FILE is the source; the outputs are produced by `build-mono-icons.mjs`: art-v2/common/mono/mono-<item>.{svg,png}.
// Used in the MINIMAL theme instead of the Smithy color sprites (`common/props`); color comes from code (`currentColor`).
// The design reference was produced with Codex (two 3x2 line sheets; the raw file is NOT in the repo); because downscaling to
// 16 pixels blurred the lines, the grids are hand drawings of the Codex draft (same method as aa/more/data).
//
// Language: 1 pixel thick line, empty interior, only a few small filled accents (wick, eye, spark). Binary alpha, one color.
//
// Grid language: `X` = silhouette (only its BOUNDARY becomes ink: if one of four neighbors is empty or outside the canvas),
// `#` = hand ink, `.` = empty. `X` inside the silhouette stays empty, so the outline is one pixel and consistent.
// `INK` adds hand ink to the silhouette.

export const SIZE = 16;
/** Same names and order as `common/props` (`booksmith-core::workshop::ITEM_IDS`). */
export const ITEMS = ['candle', 'hourglass', 'anvil', 'scrolls', 'vase', 'ivy', 'mug', 'bookends', 'owl', 'catsit'];
export const NAMES = ITEMS.map((id) => `mono-${id}`);

const G = {
  candle: [
    '................',
    '.......#........',
    '......#.#.......',
    '......#.#.......',
    '.......#........',
    '.......#........',
    '.....######.....',
    '.....XXXXXX.....',
    '.....XXXX#X.....',
    '.....XXXX#X.....',
    '.....XXXXXX.....',
    '.....XXXXXX.....',
    '...XXXXXXXXXX...',
    '....XXXXXXXX....',
    '................',
    '................',
  ],
  hourglass: [
    '................',
    '..############..',
    '....#......#....',
    '....#......#....',
    '.....#.##.#.....',
    '......#..#......',
    '.......##.......',
    '.......##.......',
    '......#..#......',
    '.....#....#.....',
    '....#......#....',
    '....#..##..#....',
    '....#.####.#....',
    '....########....',
    '..############..',
    '................',
  ],
  anvil: [
    '................',
    '.........#......',
    '........#..#....',
    '................',
    'XXXXXXXXXXXXXX..',
    '..XXXXXXXXXXXX..',
    '....XXXXXXXXXX..',
    '....XXXXXXXXXX..',
    '....XXXXXXXXXX..',
    '......XXXXXX....',
    '......XXXXXX....',
    '....XXXXXXXXXX..',
    '...XXXXXXXXXXXX.',
    '...XXXXXXXXXXXX.',
    '................',
    '................',
  ],
  scrolls: [
    '................',
    '................',
    '.XXXXXXX........',
    '.XXXXXXX........',
    '..XXXXX..XXXXXX.',
    '..XXXXX..XXXXXX.',
    '..XXXXX...XXXX..',
    '..XXXXX...XXXX..',
    '..XXXXX...XXXX..',
    '..XXXXX...XXXX..',
    '..XXXXX...XXXX..',
    '..XXXXX...XXXX..',
    '.XXXXXXX..XXXX..',
    '.XXXXXXX.XXXXXX.',
    '.........XXXXXX.',
    '................',
  ],
  vase: [
    '.......#........',
    '......#.#.......',
    '.......#.##.....',
    '.......#..#.....',
    '.......#........',
    '....XXXXXXXX....',
    '......XXXX......',
    '......XXXX......',
    '.....XXXXXX.....',
    '....XXXXXXXX....',
    '...XXXXXXXXXX...',
    '...XXXXXXXXXX...',
    '...XXXXXXXXXX...',
    '....XXXXXXXX....',
    '.....XXXXXX.....',
    '................',
  ],
  ivy: [
    '........#.......',
    '.....#..#.......',
    '....#.#.#.......',
    '....#.###.......',
    '.....#..#..#....',
    '........#.#.#...',
    '........###.#...',
    '........#..#....',
    '.....#..#.......',
    '....#.#.#.......',
    '....#.###.......',
    '.....#..#..#....',
    '........#.#.#...',
    '........###.#...',
    '........#..#....',
    '........#.......',
  ],
  mug: [
    '.....#...#......',
    '......#...#.....',
    '.....#...#......',
    '......#...#.....',
    '................',
    '..XXXXXXXXXX....',
    '..XXXXXXXXXX....',
    '..X########X....',
    '..XXXXXXXXXX.##.',
    '..XXXXXXXXXXX..#',
    '..XXXXXXXXXXX..#',
    '..XXXXXXXXXXX..#',
    '..XXXXXXXXXX.##.',
    '...XXXXXXXX.....',
    '................',
    '................',
  ],
  bookends: [
    '................',
    '................',
    '................',
    '......####......',
    '.#....#..#....#.',
    '.#....#######.#.',
    '.#.####..#..#.#.',
    '.#.#..#..####.#.',
    '.#.####..#..#.#.',
    '.#.#..#..#..#.#.',
    '.#.#..####..#.#.',
    '.#.#..#..#..#.#.',
    '.#.#..#..#..#.#.',
    '.##############.',
    '................',
    '................',
  ],
  owl: [
    '................',
    '..XX........XX..',
    '..XXX......XXX..',
    '.XXXXXXXXXXXXXX.',
    '.XXXXXXXXXXXXXX.',
    '.XXXXXXXXXXXXXX.',
    '.XXXXXXXXXXXXXX.',
    '.XXXXXXXXXXXXXX.',
    '.XXXXXXXXXXXXXX.',
    '.XXXXXXXXXXXXXX.',
    '..XXXXXXXXXXXX..',
    '..XXXXXXXXXXXX..',
    '...XXXXXXXXXX...',
    '...XXXXXXXXXX...',
    '................',
    '................',
  ],
  catsit: [
    '................',
    '..X...X.........',
    '..XXXXX.........',
    '..XXXXX.........',
    '..XXXXX.........',
    '...XXXX.........',
    '...XXXXX........',
    '...XXXXXX.......',
    '...XXXXXXX......',
    '...XXXXXXXX.....',
    '...XXXXXXXXX....',
    '...XXXXXXXXX....',
    '...XXXXXXXXXX...',
    '..XXXXXXXXXXX...',
    '................',
    '................',
  ],
};

/** Ink added by hand to the silhouette, as [x, y] pairs per item. */
const INK = {
  candle: [
    // handle ring (left): a toothed candlestick grip
    [1, 11], [2, 11], [0, 12], [3, 12], [1, 13], [2, 13],
  ],
  scrolls: [
    // left scroll: two text lines; right scroll: two short text lines
    ...[3, 4].flatMap((x) => [[x, 6], [x, 8], [x, 10]]),
    ...[11, 12].flatMap((x) => [[x, 8], [x, 10]]),
  ],
  owl: [
    // eyes (4x4 ring + pupil), beak, chest "v" and perch branch
    [3, 4], [4, 4], [5, 4], [6, 4], [3, 5], [6, 5], [3, 6], [6, 6], [3, 7], [4, 7], [5, 7], [6, 7], [9, 4], [10, 4], [11, 4], [12, 4], [9, 5], [12, 5], [9, 6], [12, 6], [9, 7], [10, 7], [11, 7], [12, 7], [5, 6], [11, 6], [7, 8], [8, 8], [7, 9], [8, 9], [1, 14], [2, 14], [3, 14], [4, 14], [5, 14], [6, 14], [7, 14], [8, 14], [9, 14], [10, 14], [11, 14], [12, 14], [13, 14], [14, 14], [6, 11], [9, 11], [7, 12], [8, 12],
  ],
  catsit: [
    [3, 3], // eye
    [4, 9], [4, 10], [4, 11], [4, 12], // front leg line
    [13, 13], [14, 12], [14, 11], [14, 10], [14, 9], [13, 8], [12, 8], // tail
  ],
};

/** Item -> 16 rows x 16 columns, `#` ink, `.` empty. */
export function gridOf(id) {
  const rows = G[id];
  if (rows === undefined) throw new Error(`unknown mono icon: ${id}`);
  if (rows.length !== SIZE) throw new Error(`${id}: ${rows.length} rows`);
  for (const [i, row] of rows.entries()) {
    if (row.length !== SIZE) throw new Error(`${id}: row ${i} has ${row.length} cells`);
  }
  const out = rows.map((row) => row.split('').map((c) => (c === '#' ? '#' : '.')));
  const at = (x, y) => (x < 0 || y < 0 || x >= SIZE || y >= SIZE ? '.' : rows[y][x]);
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      if (rows[y][x] !== 'X') continue;
      const edge = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dy]) => at(x + dx, y + dy) === '.');
      if (edge) out[y][x] = '#';
    }
  }
  for (const [x, y] of INK[id] ?? []) out[y][x] = '#';
  return out.map((row) => row.join(''));
}
