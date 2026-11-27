// Ember grains: cells of the statistics heat map. Hand-written grids; the PNGs are produced by
// `build-ember-sprites.mjs` (art-v2/{day,night}/ember-<size>.png). No Codex: it does not produce clean 4-8 pixel
// sprites.
//
// Layout: each file is a HORIZONTAL STRIP, 7 frames, frame = size x size art pixels:
//   0 resting ember (no reading)   1 ember just lit   2 ember   3a/3b bright ember (2 frames)   4a/4b fire (2 frames)
// No reading is NOT "dim/empty red": it is resting coal (dark brown at night, pale ash by day). Red only on a day with reading.
//
// Color rules:
//  - Hearth ramp (tokens.css ember-1..4): 1 `#A8330C`, 2 `#DE640B`, 3 `#F59A2C`, 4 `#FFE38A`; order = level = brightness.
//  - Coal body (k rim, m body, l top-left light) is dark by day (the ember reads on a light background), oak tones at night.
//  - Resting coal (a base, b light fleck, d shadow): coal body at night, honey-ash tones by day.
//  - No gradient, no partial alpha, outline is written into the grid (cut corner = bead). Top-left light.
//  - The two frames of levels 3-4 differ only in the spark pixel (slow glimmer; CSS 2 frames).

export const SIZES = [4, 6, 8];
export const FRAME_NAMES = ['0', '1', '2', '3a', '3b', '4a', '4b'];
export const FRAME_COUNT = FRAME_NAMES.length;

/** Hearth ramp (theme independent). */
export const RAMP = { 1: 'a8330c', 2: 'de640b', 3: 'f59a2c', 4: 'ffe38a' };

/** Theme palettes (letter -> hex). Ember letters 1-4 come from RAMP. */
export const THEME_PAL = {
  night: {
    // resting coal: base / fleck (top-left light) / shadow
    a: '2f180f', b: '4a2216', d: '1b0d09',
    // ember body: rim / body / top-left light
    k: '2f180f', m: '4a2216', l: '5a2c18',
  },
  day: {
    a: 'e5bf84', b: 'ecd3a0', d: 'd6a868',
    k: '4a230d', m: '6a3214', l: '7a3d18',
  },
};

/** Frame grids: grids[size][frame] = array of rows. */
export const GRIDS = {
  4: {
    '0': [
      '.aa.',
      'abaa',
      'aaad',
      '.dd.',
    ],
    '1': [
      '.kk.',
      'k11k',
      'k11k',
      '.kk.',
    ],
    '2': [
      '.k2.',
      'k22k',
      'k12k',
      '.1k.',
    ],
    '3a': [
      '.k3.',
      'k33k',
      'k23k',
      '.2k.',
    ],
    '3b': [
      '.k3.',
      'k43k',
      'k23k',
      '.2k.',
    ],
    '4a': [
      '.k4.',
      'k44k',
      'k44k',
      '.3k.',
    ],
    '4b': [
      '.k4.',
      'k44k',
      'k34k',
      '.4k.',
    ],
  },
  6: {
    '0': [
      '.bbaa.',
      'bbaaaa',
      'baabad',
      'aaaaad',
      'abaaad',
      '.dddd.',
    ],
    '1': [
      '.kllk.',
      'k1m11k',
      'k1111k',
      'k11m1k',
      'km111k',
      '.kkkk.',
    ],
    '2': [
      '.k12k.',
      'k1122k',
      'k2212k',
      'k2222k',
      'k1122k',
      '.k12k.',
    ],
    '3a': [
      '.k32k.',
      'k2332k',
      'k3333k',
      'k3333k',
      'k2332k',
      '.k23k.',
    ],
    '3b': [
      '.k32k.',
      'k2332k',
      'k3433k',
      'k3333k',
      'k2332k',
      '.k23k.',
    ],
    '4a': [
      '.k34k.',
      'k3443k',
      'k4444k',
      'k4444k',
      'k3443k',
      '.k33k.',
    ],
    '4b': [
      '.k43k.',
      'k3443k',
      'k4444k',
      'k4434k',
      'k3443k',
      '.k33k.',
    ],
  },
  8: {
    '0': [
      '.bbaaaa.',
      'bbaaaaad',
      'baaaabad',
      'aaaaaaad',
      'aabaaaad',
      'aaaaaaad',
      'aaaabaad',
      '.dddddd.',
    ],
    '1': [
      '.kllmmk.',
      'klm1m1mk',
      'km1111mk',
      'k11m11mk',
      'km1111mk',
      'kmm1m1mk',
      'kmm11mmk',
      '.kkkkkk.',
    ],
    '2': [
      '.kllmmk.',
      'kl1122mk',
      'k122221k',
      'k122122k',
      'k121222k',
      'k122221k',
      'kmm122mk',
      '.kkkkkk.',
    ],
    '3a': [
      '.k1221k.',
      'k123321k',
      'k133331k',
      'k233332k',
      'k233332k',
      'k133331k',
      'k123321k',
      '.k1221k.',
    ],
    '3b': [
      '.k1221k.',
      'k122221k',
      'k133331k',
      'k233432k',
      'k233332k',
      'k133331k',
      'k122221k',
      '.k1221k.',
    ],
    '4a': [
      '.k2332k.',
      'k233332k',
      'k334433k',
      'k344443k',
      'k344443k',
      'k334433k',
      'k233332k',
      '.k2332k.',
    ],
    '4b': [
      '.k2332k.',
      'k233432k',
      'k334433k',
      'k344443k',
      'k344433k',
      'k334433k',
      'k233332k',
      '.k2332k.',
    ],
  },
};

/** Size + frame -> color-key grid (validated). */
export function frameGrid(size, name) {
  const rows = GRIDS[size]?.[name];
  if (rows === undefined) throw new Error(`unknown ember frame: ${size}/${name}`);
  if (rows.length !== size) throw new Error(`ember ${size}/${name}: ${rows.length} rows`);
  for (const [i, row] of rows.entries()) {
    if (row.length !== size) throw new Error(`ember ${size}/${name}: row ${i} has ${row.length} cells`);
  }
  return rows;
}

/** Letter -> hex (theme palette + ramp). */
export function colorOf(theme, key) {
  const pal = THEME_PAL[theme];
  if (pal === undefined) throw new Error(`unknown theme: ${theme}`);
  const hex = pal[key] ?? RAMP[key];
  if (hex === undefined) throw new Error(`unknown palette key '${key}'`);
  return hex;
}
