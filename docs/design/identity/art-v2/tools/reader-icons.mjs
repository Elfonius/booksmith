// Reader icon family: 16x16, multi-color, hand-written grids. The PNGs are produced by `build-reader-icons.mjs`
// (art-v2/{day,night}/icon-<name>.png). In production a Codex grid (`codex-grids.json`, `codex-icons.py`) is used FIRST;
// the grids in this file are the source only for names not in Codex (aa, more, keys, workshop, drops...) and are not
// deleted. Where each name comes from: art-v2/PROVENANCE.md. Line example:
// explorations/f-shelves-sidebar/src/icons2.mjs.
//
// Rules (same as the sidebar bar):
//  - 1 pixel single outline; color is `#290c04` by day, `#1e0903` at night (same as the existing `icon-*` twins:
//    the day/night difference is ONLY the outline).
//  - Top-left light: top/left edge light tone, bottom/right dark tone. No gradient, no partial alpha.
//  - At most 12 colors (outline included); copper/brass/leather/parchment ramps (see PAL).
//  - The outline is not written into the grid: `outline()` stamps `0` on empty cells touching colored cells on four sides.
//  - Center: the center of the bounding box is at most 1 pixel off the canvas center.

export const SIZE = 16;
export const OUTLINE = { day: '290c04', night: '1e0903' };

/** Single-character palette (same hex values as the sidebar sprites). */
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
  // blue (glass / feather / notebook cover)
  E: '132651', F: '214875', G: '4f8fb0',
  // iron
  1: '262a38', 2: '3f4d54', 3: '7f929a',
  // ember paint drops: five semantic colors x (light, main, dark); the main tone is the same as `--bs-hl-*-solid`
  H: 'fbe27a', I: 'f5c518', J: 'b8860b', // yellow (Important)
  K: '9be0ae', L: '5bbf7a', R: '2e8050', // green (Idea)
  T: '9cc7ec', U: '5b9bd5', V: '2f6595', // blue (Definition)
  W: 'f4afc9', X: 'e87aa4', Y: 'a84568', // pink (Question)
  Z: 'cdb8f0', a: 'a685e2', f: '6b4db0', // purple (Quote)
  // drop glint
  z: 'fff6dc',
};

/** Text grid -> 16 rows x 16 columns (a short row is padded on the right with `.`). */
function S(text) {
  const rows = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line, i, all) => !(line === '' && (i === 0 || i === all.length - 1)));
  while (rows.length < SIZE) rows.push('');
  return rows.map((row) => row.padEnd(SIZE, '.'));
}

class Canvas {
  constructor() {
    this.d = Array.from({ length: SIZE }, () => Array(SIZE).fill('.'));
  }
  set(x, y, c) {
    if (x >= 0 && y >= 0 && x < SIZE && y < SIZE) this.d[y][x] = c;
  }
  get(x, y) {
    return x >= 0 && y >= 0 && x < SIZE && y < SIZE ? this.d[y][x] : '.';
  }
  rect(x, y, w, h, c) {
    for (let j = 0; j < h; j += 1) for (let i = 0; i < w; i += 1) this.set(x + i, y + j, c);
  }
  /** Stamps the grid at a given offset; `.` is transparent. */
  blit(rows, ox = 0, oy = 0) {
    rows.forEach((row, j) => {
      for (let i = 0; i < row.length; i += 1) {
        if (row[i] !== '.') this.set(ox + i, oy + j, row[i]);
      }
    });
  }
  rows() {
    return this.d.map((row) => row.join(''));
  }
}

/** Outline: an empty cell touching a colored cell on one of four sides becomes `0`. */
export function outline(rows) {
  const out = rows.map((row) => row.split(''));
  for (let y = 0; y < SIZE; y += 1) {
    for (let x = 0; x < SIZE; x += 1) {
      if (rows[y][x] !== '.') continue;
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        const c = rows[y + dy]?.[x + dx];
        if (c !== undefined && c !== '.' && c !== '0') {
          out[y][x] = '0';
          break;
        }
      }
    }
  }
  return out.map((row) => row.join(''));
}

const I = {};

// ---------------------------------------------------------------- arrows (previous/next search result)
// Same two-tone gold arrow language as `icon-back` in the sidebar; thick shaft, light head.
I.arrowl = S(`
................
................
......x.........
.....xx.........
....xxx.........
...xxxxxxxxxxx..
..xxxxxxxxxxxxw.
.wwwwwwwwwwwwww.
..wwwwwwwwwwwwv.
...wwwwwwwwwwv..
....wwwv........
.....wwv........
......wv........
.......v........
................
................
`);
I.arrowr = I.arrowl.map((row) => [...row].reverse().join(''));

// ---------------------------------------------------------------- close (X): thick red cross
I.x = (() => {
  const c = new Canvas();
  const down = ['C', 'C', 'B']; //  arm: top-left light (left to right, light -> dark)
  const up = ['B', 'B', 'C']; // / arm (right to left: dark -> light)
  for (let k = 0; k < 10; k += 1) {
    for (let dx = 0; dx < 3; dx += 1) {
      c.set(2 + k + dx, 3 + k, down[dx]);
      c.set(13 - k - dx, 3 + k, up[dx]);
    }
  }
  // the top end of each arm is ember yellow
  for (const x of [2, 3, 12, 13]) c.set(x, 3, 'O');
  return c.rows();
})();

// ---------------------------------------------------------------- dropdown arrow (chevron)
I.chevd = (() => {
  const c = new Canvas();
  for (let k = 0; k < 6; k += 1) {
    c.set(1 + k, 4 + k, 'x');
    c.set(2 + k, 4 + k, 'w');
    c.set(3 + k, 4 + k, 'w');
    c.set(12 - k, 4 + k, 'w');
    c.set(13 - k, 4 + k, 'w');
    c.set(14 - k, 4 + k, 'v');
  }
  return c.rows();
})();

// ---------------------------------------------------------------- panel open/close (page + side drawer)
I.panel = S(`
................
................
.eeeeeeeeeeeeee.
.esssssssCCCCCc.
.esqqqqqsCBxxBc.
.esssssssCBBBBc.
.esqqqqqsCBxxBc.
.esssssssCBBBBc.
.esqqqssCCBxxBc.
.esssssssCBBBBc.
.esqqqqqsCBxxBc.
.esrrrrrrCAAAAc.
.cccccccccccccc.
................
................
................
`);

// ---------------------------------------------------------------- appearance (Aa): brass A + small a, single brass ramp
// Ink height 11 -> 15 px (A 13 + outline), width 16 px; A and a share the same ramp (u v w x). Drawn by hand at 16x16
// from the Codex 3x2 sheet (art-v2 PROVENANCE): Codex downscaling merged the two letters and closed the inner counter.
I.aa = (() => {
  const c = new Canvas();
  c.blit(
    [
      '...xv...',
      '..xwwv..',
      '..xwwv..',
      '.xw..vv.',
      '.xw..vv.',
      '.xwwvvv.',
      '.xwwvvv.',
      'xw....vu',
      'xw....vu',
      'xw....vu',
      'xw....vu',
      'ww....vv',
      'uu....uu',
    ],
    1,
    1,
  );
  c.blit(['.xwwv', '....v', '.xwwv', 'xwwwv', 'xw.wv', '.xwvu'], 10, 8);
  return c.rows();
})();

// ---------------------------------------------------------------- bookmark (clasped ribbon)
I.markline = S(`
................
................
..xwwwwwwwwwwv..
..vvvvvvvvvvvv..
...COCCCCCCCB...
...CCCCCCCCCB...
...CCCCCCCCCB...
...CCCCCCCCCB...
...CCCCCCCCCB...
...CCCCCCCCCB...
...CCCCCCCCCB...
...CCCC.CCCCB...
...CCC...CCBB...
...CC.....CBB...
................
................
`);

// ---------------------------------------------------------------- thumbnails (framed 2x2 page)
I.thumbs = (() => {
  const tile = ['xwwwwv', 'wsssqv', 'wsppqv', 'wsppqv', 'wsssqv', 'vvvvvv'];
  const c = new Canvas();
  c.blit(tile, 1, 2);
  c.blit(tile, 8, 2);
  c.blit(tile, 1, 9);
  c.blit(tile, 8, 9);
  return c.rows();
})();

// ---------------------------------------------------------------- contents (bulleted parchment)
I.toc = S(`
................
................
..xwwwwwwwwwwv..
..wssssssssssq..
..wsCCrppppprq..
..wsBBrrrrrrrq..
..wsrrrrrrrrrq..
..wsCCrpppprrq..
..wsBBrrrrrrrq..
..wsrrrrrrrrrq..
..wsCCrppppprq..
..wsBBrrrrrrrq..
..wsssssssssqq..
..vqqqqqqqqqqv..
................
................
`);

// ---------------------------------------------------------------- page note (parchment + red seal)
I.pagenote = S(`
................
................
...sssssssss....
...srrrrrrrpp...
...srpppprrrrp..
...srrrrrrrrrp..
...srpppppprrq..
...srrrrrrrrrq..
...srppppprrrq..
...srrrrrrrCCq..
...srpprrrCOBCq.
...srrrrrrCCBBq.
...qqqqqqqqCBq..
................
................
................
`);

// ---------------------------------------------------------------- region note (parchment + dashed ember frame, brass corner studs)
// For the "Region note" row in the tool "More" menu (it used to borrow the `thumbs` icon).
// Page (two text lines top/bottom) + a pale-yellow-filled region in the middle; frame is dashed ember (N), four corners have
// brass 2x2 studs (xw/wv). The region is distinguishable from the page note (`pagenote`: sealed parchment) and the
// thumbnails (`thumbs`: 2x2 squares). Colors only from the existing palette (s r q p x w v N P) + outline: 9 colors + outline.
I.region = S(`
................
..ssssssssssss..
..srrrrrrrrrrq..
..srpppppppprq..
..srrrrrrrrrrq..
..srxwNPNPxwrq..
..srwvPPPPwvrq..
..srNPPPPPPNrq..
..srPPPPPPPPrq..
..srxwPPPPxwrq..
..srwvPNPNwvrq..
..srrrrrrrrrrq..
..srpppppprrrq..
..srrrrrrrrrrq..
..qqqqqqqqqqqq..
................
`);

// ---------------------------------------------------------------- notes tab (parchment + blue feather)
I.quill = (() => {
  const c = new Canvas();
  c.blit(
    [
      'ssssssssss',
      'srrrrrrrrq',
      'srppppprrq',
      'srrrrrrrrq',
      'srppppprrq',
      'srrrrrrrrq',
      'srpppprrrq',
      'srrrrrrrrq',
      'srrrrrrrrq',
      'qqqqqqqqqq',
    ],
    1,
    4,
  );
  // feather: axis x+y=15; u = x-y (top 11, tip -3)
  for (let y = 0; y < 16; y += 1) {
    for (let x = 0; x < 16; x += 1) {
      const u = x - y;
      const d = x + y - 15;
      if (u > 11 || u < -3) continue;
      const half = u >= 10 ? 0 : u >= 8 ? 1 : u >= 3 ? 2 : u >= 1 ? 1 : 0;
      if (u <= 0) {
        if (d === 0) c.set(x, y, u <= -2 ? 'u' : 'w');
        continue;
      }
      if (Math.abs(d) > half) continue;
      c.set(x, y, d === 0 ? 'x' : d < 0 ? 'G' : 'F');
    }
  }
  return c.rows();
})();

// ---------------------------------------------------------------- highlight (yellow marker)
I.marker = (() => {
  const c = new Canvas();
  for (let y = 0; y < 16; y += 1) {
    for (let x = 0; x < 16; x += 1) {
      const band = x + y;
      if (band < 14 || band > 17) continue;
      const u = x - y;
      if (u < -8 || u > 10) continue;
      const tone = band - 14; // 0 light (top-left) .. 3 dark
      let color;
      if (u <= -6) color = ['P', 'P', 'w', 'v'][tone];
      else if (u <= -4) color = ['3', '3', '2', '1'][tone];
      else if (u <= 5) color = ['x', 'w', 'w', 'v'][tone];
      else color = ['C', 'C', 'B', 'A'][tone];
      c.set(x, y, color);
    }
  }
  // the drawn yellow stripe
  c.rect(1, 13, 9, 1, 'P');
  c.rect(1, 14, 9, 1, 'w');
  return c.rows();
})();

// ---------------------------------------------------------------- Apprentice: hammer + spark
I.spark = (() => {
  const c = new Canvas();
  // head: 10 wide, 5 high; light on top
  c.rect(4, 2, 8, 1, '3');
  c.rect(3, 3, 10, 1, '3');
  c.rect(3, 4, 10, 1, '2');
  c.rect(3, 5, 10, 1, '2');
  c.rect(4, 6, 8, 1, '1');
  c.rect(3, 3, 1, 3, '3');
  // handle + leather wrap
  for (let y = 7; y < 15; y += 1) {
    c.set(7, y, y >= 11 ? 'C' : 'e');
    c.set(8, y, y >= 11 ? 'B' : 'c');
  }
  // sparks
  c.blit(['.P.', 'POP', '.P.'], 12, 7);
  c.blit(['PO', 'ON'], 1, 8);
  return c.rows();
})();

// ---------------------------------------------------------------- more: three brass rivets
// The bellows did not read as a "More" menu. Three round-domed brass rivets side by side (4x4 body, cut corners;
// neighboring rivets share a single outline column): ink 16x6. Drawn by hand at 16x16 from the Codex 3x2 sheet.
I.more = (() => {
  const c = new Canvas();
  const rivet = ['.xw.', 'xwwv', 'wwvu', '.vu.'];
  for (let k = 0; k < 3; k += 1) c.blit(rivet, 1 + 5 * k, 6);
  return c.rows();
})();

// ---------------------------------------------------------------- language: two speech bubbles (Settings > Language)
// Source: Codex 3x2 sheet -> `codex-icons.py` downscaling (`codex-grids.json`, used in production). This grid is the
// hand-written fallback used when the Codex file is missing (body; the outline is added by `outline()`).
I.language = S(`
......00000000..
.....0TTTTTTTU0.
....0TTUUUUUUUV0
..000000000UUUV0
.0sssssssrr0UUV0
0ssrrrrrrrrr0UV0
0srrrrrrrrrp0UV0
0srr0r0r0rrp0VV0
0rrrrrrrrrrp0V0.
0rrrrrrrrrrp0V0.
0prrrrrrrrpp00..
.0prrqqpppp0....
.0rr0000000.....
.0r0............
..0.............
................
`);

// ---------------------------------------------------------------- data and backup: two-drawer filing cabinet (Settings > Data and backup)
// 14x14 body (with feet): brass top edge, wooden body, each drawer has a 2x2 brass handle + cream label card, two feet. Drawn by
// hand at 16x16 from the Codex 3x2 sheet (downscaling turned to mud).
I.data = (() => {
  const c = new Canvas();
  const drawer = ['dcccccccccccbb', 'dcxwcsssssccbb', 'dcvucrrrrrccbb', 'dcccccccccccbb', 'bbbbbbbbbbbbbb'];
  c.blit(['xwwwwwwwwwwwwv', 'vvvvvvvvvvvvvu'], 1, 1);
  c.blit(drawer, 1, 3);
  c.blit(drawer, 1, 8);
  c.blit(['..cc........cc', '..bb........bb'], 1, 13);
  return c.rows();
})();

// ---------------------------------------------------------------- sound: brass bell
I.sound = S(`
................
................
.......xw.......
......xwwv......
.....xwwwwv.....
.....xwwwwv.....
....xwwwwwwv....
....xwwwwwwv....
...xwwwwwwwwv...
...xwwwwwwwwv...
..xwwwwwwwwwwv..
..uuuuuuuuuuuu..
.......NOv......
........v.......
................
................
`);

// ---------------------------------------------------------------- timer: hourglass
I.timer = S(`
................
................
..eeeeeeeeeeee..
..cccccccccccc..
...sxxxxxxxxq...
....sxwwwwwq....
.....sxwwwq.....
......sxwq......
.......ww.......
.......wv.......
......sswwq.....
.....ssswwwq....
....sssswwwwq...
..cccccccccccc..
..bbbbbbbbbbbb..
................
`);

// ---------------------------------------------------------------- notebook (for the sidebar)
I.notebook = S(`
................
................
..GGGGGGGGGGGG..
..GFFFFFFFFFFE..
..GFFFFFFFFFFE..
..GFFxxxxxxFFE..
..GFFxwwwwwFFE..
..GFFxwwwwwFFE..
..GFFFFFFFFFFE..
..GFFFFFFFFFFE..
..GFFFFFFFFFFE..
..EEEEEEEEEEEE..
..rrrrrrrrrrr...
..qqqqqqqqqq....
................
................
`);

// ---------------------------------------------------------------- zoom in / zoom out (search lens + sign)
/**
 * Grid of `icon-search` (the sidebar sprite): 0 outline, 1 light brass, 2 glass, 3 brass, 4 reflection,
 * 5 dark brass, 6/7 handle. The lens is pixel-for-pixel the same as the sidebar's; the handle was shortened by the last
 * two rows (the original's last row overflows the canvas edge and would be left without an outline).
 */
const SEARCH_GRID = [
  '...000000.......',
  '..01111110......',
  '.0122222230.....',
  '012422222230....',
  '012222222230....',
  '012222222230....',
  '012222222230....',
  '012222222250....',
  '012222222550....',
  '.05222225500....',
  '..05555550670...',
  '...00000007670..',
  '..........07670.',
  '...........07670',
  '................',
  '................',
];
const SEARCH_MAP = { 1: 'x', 2: 'G', 3: 'w', 4: 's', 5: 'u', 6: 'd', 7: 'c' };
const SEARCH_BODY = SEARCH_GRID.map((row) =>
  [...row].map((ch) => (ch === '.' || ch === '0' ? '.' : SEARCH_MAP[ch])).join(''),
);
function lens(withPlus) {
  const c = new Canvas();
  c.blit(SEARCH_BODY);
  // mark inside the glass: parchment
  for (const x of [4, 5, 6, 7, 8]) c.set(x, 5, 's');
  if (withPlus) for (const y of [3, 4, 6, 7]) c.set(6, y, 's');
  return c.rows();
}
I.zoomin = lens(true);
I.zoomout = lens(false);

// ---------------------------------------------------------------- ember paint drops: selection bar color buttons
// Five semantic colors (`--bs-hl-*-solid`), same drop template; `a` light, `b` main, `c` dark, `s` glint.
// Top-left light: light edge on the left, dark edge bottom-right. One drop = outline + 3 tones + 1 glint color (5 colors).
const DROP = [
  '................',
  '.......bb.......',
  '.......bb.......',
  '......abbb......',
  '......abbb......',
  '.....aabbbc.....',
  '.....asbbbc.....',
  '....aasbbbbc....',
  '....aabbbbbc....',
  '...aabbbbbbbc...',
  '...abbbbbbbbc...',
  '...abbbbbbbcc...',
  '...abbbbbbbcc...',
  '....bbbbbbcc....',
  '.....bbbccc.....',
  '................',
];
function drop(light, base, dark) {
  const map = { a: light, b: base, c: dark, s: 'z' };
  return DROP.map((row) => [...row].map((ch) => (ch === '.' ? '.' : map[ch])).join(''));
}
I.dropyellow = drop('H', 'I', 'J');
I.dropgreen = drop('K', 'L', 'R');
I.dropblue = drop('T', 'U', 'V');
I.droppink = drop('W', 'X', 'Y');
I.droppurple = drop('Z', 'a', 'f');

// ---------------------------------------------------------------- Workshop: anvil (sidebar entry)
// Iron anvil (top face light, bottom face matte), wooden stump and two sparks flying off the hearth.
I.workshop = S(`
................
.........P......
........O..N....
.........O......
..3333333333333.
.33333333333322.
..33332222222...
...2222222222...
.....22222222...
......222222....
......322221....
.....22222222...
....1111111111..
...cccccccccccc.
...bbbbbbbbbbbb.
................
`);

// ---------------------------------------------------------------- Shortcuts: keyboard (More menu)
// Iron body, parchment keys (top row light, bottom row dark), brass space bar.
I.keys = [
  '................',
  '................',
  '................',
  '.33333333333333.',
  '.2ss2ss2ss2ss22.',
  '.2qq2qq2qq2qq22.',
  '.22222222222222.',
  '.22ss2ss2ss2ss2.',
  '.22qq2qq2qq2qq2.',
  '.22222222222222.',
  '.2222wwwwwwww22.',
  '.2222uuuuuuuu22.',
  '.11111111111111.',
  '................',
  '................',
  '................',
];

// ---------------------------------------------------------------- Pixel counterparts of the vector/line icons that remained in Smithy
// The design was produced with Codex (3x "label" 3x2 sheet, `codex-icons.py --label`); because downscaling to 16 pixels blurred
// faces/arrows (same reason as aa/more/data), four icons are hand drawings of the Codex design. Component mapping: PROVENANCE.md.
// `import`: library empty state "Drop a file here" (the dropped book lands on a light wooden tray).
I.import = [
  '................',
  '......xwwv......',
  '......xwwv......',
  '......xwwv......',
  '......xwwv......',
  '...xxxwwwwvvv...',
  '....xxwwwwvv....',
  '.edbbxwwwvvbbdc.',
  '.edbbbwwvvbbbdc.',
  '.edbbbbwvbbbbdc.',
  '.edbbbbbbbbbbdc.',
  '.edbbbbbbbbbbdc.',
  '.xxxxxxxxxxxxxw.',
  '.eddddddddddddc.',
  '.dcccccccccccbb.',
  '................',
];
// `check`: check mark (Settings/Apprentice approvals); green body, light top-left edge, dark bottom-right edge.
I.check = [
  '................',
  '............LL..',
  '...........KLLL.',
  '..........KLLLL.',
  '.........KLLLLL.',
  '...LL...KLLLLL..',
  '..KLL..KLLLLL...',
  '.KLLLLKLLLLLR...',
  '.KLLLLLLLLLR....',
  '..LRLLLLLLR.....',
  '...RLLLLLR......',
  '....RLLLR.......',
  '.....RLR........',
  '......R.........',
  '................',
  '................',
];
// `you`: "You" label (Apprentice panel chat rows); dark-brown hair, blue-shirted shoulders.
I.you = [
  '................',
  '.....ccccbb.....',
  '....ccbbbbbA....',
  '...ccbbbbbbAA...',
  '...cbbbbbbbbA...',
  '...bbrrrrrrbA...',
  '...brrrrrrrrA...',
  '...brbrrrrbrA...',
  '....rrrrrrrq....',
  '.....rrrrrq.....',
  '......qqqq......',
  '...GGFFrrFFFE...',
  '..GGFFFFFFFFEE..',
  '.GFFFFFwwFFFFFE.',
  '.EEEEEEvvEEEEEE.',
  '................',
];
// `apprentice`: "Apprentice" label; brown cap, orange hair, leather apron (same calm language as the `mascot-idle` mascot).
I.apprentice = [
  '................',
  '.....ddduuc.....',
  '....ddduuuuc....',
  '...dddduuuucc...',
  '...duuuuuuucc...',
  '...ONrrrrrrNM...',
  '...NrrrrrrrrM...',
  '...NrbrrrrbrM...',
  '....rrrrrrrq....',
  '.....rrrrrq.....',
  '......qqqq......',
  '...srcdrrdcrq...',
  '..ssrcddddcrqq..',
  '.ssrrcdvvdcrqqq.',
  '.rrqqcuvvucqqqq.',
  '................',
];

export const ICONS = I;
/** Reader icons that come only from a Codex grid (no hand-written `I` entry). */
export const CODEX_ONLY = ['leave-note'];
export const NAMES = [...Object.keys(I), ...CODEX_ONLY];
export default ICONS;
