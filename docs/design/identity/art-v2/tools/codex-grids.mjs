// Codex icon grids: `codex-icons.py` output `codex-grids.json` (the raw Codex sheets are NOT in the repo).
// Sets: reader (16x16), menu (12x12), seal (24x24), workshop (12x12 "Forged" seal). In rows `.` is transparent,
// `0` is the outline (day/night color is set in the builder), others are `reader-icons.mjs` PAL keys. A name found here
// is used IN PRODUCTION; a missing name falls back to its hand-written grid (`*-icons.mjs`, `workshop-sprites.mjs`).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PAL as CODEX_PAL } from './reader-icons.mjs';

export { CODEX_PAL };

const here = path.dirname(fileURLToPath(import.meta.url));
const FILE = path.join(here, 'codex-grids.json');
const DATA = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : {};

/** The Codex grid (rows including the outline) or `null` (fall back to the hand-drawn source). */
export function codexGrid(set, name) {
  const rows = DATA[set]?.[name];
  return rows === undefined ? null : rows.map((row) => row);
}

/** Names that have a Codex grid in production (for review/docs). */
export function codexNames(set) {
  return Object.keys(DATA[set] ?? {});
}
