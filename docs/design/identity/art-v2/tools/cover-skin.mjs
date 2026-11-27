// Cover binding skin: a 40x60 TRANSPARENT "leather binding" layer. It overlays the library covers; it does not
// destroy the cover art, and makes landscape/graphic covers read like a leather-bound book too. The PNGs are
// produced by `build-cover-skin.mjs` (art-v2/{day,night}/cover-skin.png). No Codex: a rule-based, hand-designed grid.
//
// Rules (same as the reader/workshop icons): 1 pixel single outline (day #290c04, night #1e0903; the day/night difference is
// ONLY the outline), top-left light (top/left light, bottom/right dark), no gradient or partial alpha, at most 12 colors.
//
// Layout (x 0..39, y 0..59; '0' = outline):
//   spine    x0 outline, x1 dark leather, x2 mid leather, x3 bright highlight (left 3 px dark leather + 1 px highlight)
//   edges    y0/y59 and x39 outline; y1 light emboss line (top), y58 dark emboss line (bottom)
//   corner   2x2 brass guard (4 corners; x1..2 on the spine corners)
//   inner frame NONE: the cover has its own frame, a second line would look like a double frame
//   center   fully transparent apart from the spine, emboss rows and corner guards (cover art; badges and seal sit here);
//            CLEAR = badge/seal safe box x8..33, y7..52

export const WIDTH = 40;
export const HEIGHT = 60;
export const OUTLINE = { day: '290c04', night: '1e0903' };
/** Leather + brass ramp (same hex values as the reader palette's A/B/C and u/v/w/x keys). */
export const PAL = {
  A: '4e1c28', B: '8c2a1e', C: 'b84a2a',
  u: '7a4414', v: 'c0791f', w: 'f2b52f', x: 'fbde80',
};
export const NAMES = ['cover-skin'];
/** Transparent center box used by the validator test (both ends inclusive). */
export const CLEAR = { x0: 8, y0: 7, x1: 33, y1: 52 };

export function gridOf(name) {
  if (!NAMES.includes(name)) throw new Error(`unknown cover skin: ${name}`);
  const g = Array.from({ length: HEIGHT }, () => Array(WIDTH).fill('.'));
  const put = (x, y, key) => {
    g[y][x] = key;
  };
  // spine
  for (let y = 0; y < HEIGHT; y += 1) {
    put(0, y, '0');
    put(1, y, 'A');
    put(2, y, 'B');
    put(3, y, 'C');
  }
  // top/bottom/right outline + emboss lines
  for (let x = 0; x < WIDTH; x += 1) {
    put(x, 0, '0');
    put(x, HEIGHT - 1, '0');
  }
  for (let y = 0; y < HEIGHT; y += 1) put(WIDTH - 1, y, '0');
  for (let x = 4; x < WIDTH - 1; x += 1) {
    put(x, 1, 'C');
    put(x, HEIGHT - 2, 'A');
  }
  // 2x2 brass corner guards
  const guard = [
    ['x', 'w'],
    ['w', 'v'],
  ];
  for (const [gx, gy] of [
    [1, 1],
    [WIDTH - 3, 1],
    [1, HEIGHT - 3],
    [WIDTH - 3, HEIGHT - 3],
  ]) {
    for (let dy = 0; dy < 2; dy += 1) for (let dx = 0; dx < 2; dx += 1) put(gx + dx, gy + dy, guard[dy][dx]);
  }
  // NO inner frame: the covers have their own gold frame; a second inner line on the skin read like a double frame.
  // The skin is only the spine, edge, emboss and corner guards.
  return g;
}
