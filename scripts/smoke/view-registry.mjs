// Matrix view registry: finds and validates the `scripts/smoke/views/<slug>.mjs` files.
// A pure module: no network, browser or exe is needed; it uses only Node built-ins and dynamic import.
// (The step registry is `registry.mjs`; the two registries are kept separate.)
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ID_RE = /^[a-z][a-z0-9-]*$/;
const DATA_VALUES = ['empty', 'seeded'];
const GEOMETRY_MODES = ['spec', 'all'];
/** Stage label: a baseline label (B0..B9) or a U-phase label (U0..U9). */
export const DESTAN_RE = /^([BU])(\d+)$/;
/** `--phase` value -> the `from` labels of the required views (the U-phase gate: the older baseline views + the U0 views). */
export const PHASE_FROM = Object.freeze({ U: Object.freeze(['B0', 'U0']) });
/** Marks the `defineView` output; recognized even if the module instance is loaded from a different URL. */
const BRAND = Symbol.for('booksmith.matrix.view');

/**
 * Defines and validates a matrix view.
 *
 * - `id`: goes into the file name (`<view>-<theme>-<lang>-<pct>.png`), lower case and hyphens.
 * - `nsQuery`: the query of the North Star counterpart (`view=reader&book=b00`; `theme`/`lang` are added, no leading `?`).
 * - `data`: an `'empty'` view runs on an empty library, `'seeded'` on a library with synthetic books.
 * - `prepare(ctx)`: puts the page in the state to be captured; `ctx.goto(query)` goes to the product URL adding the theme and language.
 * - `geometries`: `'spec'` (default) only at the standard scales (100%/125%/200%), `'all'` also runs in seven
 *   geometries (instead of 24 cells, 80).
 * - `probeClicks`: if `true`, the `click-has-effect` rule is tested with real clicks in this view (default `false`).
 *
 * Throws `TypeError` if invalid.
 */
export function defineView(def) {
  if (def === null || typeof def !== 'object') {
    throw new TypeError('view definition must be an object');
  }
  if (typeof def.id !== 'string' || !ID_RE.test(def.id)) {
    throw new TypeError(`view id must match ${ID_RE}, got ${JSON.stringify(def.id)}`);
  }
  if (typeof def.nsQuery !== 'string' || def.nsQuery === '' || def.nsQuery.startsWith('?')) {
    throw new TypeError(
      `view ${def.id}: nsQuery must be a non-empty query without leading '?', got ${JSON.stringify(def.nsQuery)}`,
    );
  }
  if (!DATA_VALUES.includes(def.data)) {
    throw new TypeError(
      `view ${def.id}: data must be one of ${DATA_VALUES.join(' | ')}, got ${String(def.data)}`,
    );
  }
  if (typeof def.prepare !== 'function') {
    throw new TypeError(`view ${def.id}: prepare must be a function`);
  }
  const geometries = def.geometries ?? 'spec';
  if (!GEOMETRY_MODES.includes(geometries)) {
    throw new TypeError(
      `view ${def.id}: geometries must be one of ${GEOMETRY_MODES.join(' | ')}, got ${String(def.geometries)}`,
    );
  }
  const probeClicks = def.probeClicks ?? false;
  if (typeof probeClicks !== 'boolean') {
    throw new TypeError(`view ${def.id}: probeClicks must be a boolean`);
  }
  const frozen = {
    id: def.id,
    nsQuery: def.nsQuery,
    data: def.data,
    prepare: def.prepare,
    geometries,
    probeClicks,
  };
  Object.defineProperty(frozen, BRAND, { value: true });
  return Object.freeze(frozen);
}

/**
 * Loads the view modules in `dir` (`*.mjs`; excluding `*.test.mjs` and those starting with `_`).
 * The default export must be a `defineView` output; the id must be unique. The result is in file-name order.
 */
export async function loadViews(dir) {
  const files = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.mjs') && !name.endsWith('.test.mjs') && !name.startsWith('_'))
    .sort();
  const byId = new Map();
  for (const name of files) {
    const mod = await import(pathToFileURL(path.join(dir, name)).href);
    const def = mod.default;
    if (def === null || typeof def !== 'object' || def[BRAND] !== true) {
      throw new TypeError(`${name}: default export must come from defineView(...)`);
    }
    if (byId.has(def.id)) {
      throw new Error(`duplicate view id ${def.id} (${byId.get(def.id).file}, ${name})`);
    }
    byId.set(def.id, { file: name, def });
  }
  return [...byId.values()].map((entry) => entry.def);
}

/** The stage sort key: first the letter (B < U), then the number; so `--upto B2` does not include the U0 entries. */
function destanKey(label, what) {
  const match = DESTAN_RE.exec(String(label));
  if (!match) {
    throw new TypeError(`${what} must look like B0..B9 or U0..U9, got ${JSON.stringify(label)}`);
  }
  return (match[1] === 'U' ? 1000 : 0) + Number(match[2]);
}

function phaseSet(phase) {
  const set = PHASE_FROM[phase];
  if (set === undefined) {
    throw new TypeError(
      `phase must be one of ${Object.keys(PHASE_FROM).join(' | ')}, got ${String(phase)}`,
    );
  }
  return new Set(set);
}

/**
 * The ids from `required-views.json` (`{ id, from }`) that are required but not loaded, up to the `upTo` stage (inclusive; all if not given) and,
 * if `o.phase` is given, only from the `from` labels of that phase (U: B0, U0), in
 * manifest order. Without a phase the behavior does not change.
 */
export function missingRequiredViews(manifest, loaded, upTo, o = {}) {
  const limit = upTo === undefined || upTo === null ? Infinity : destanKey(upTo, 'upTo');
  const phase = o.phase === undefined || o.phase === null ? null : phaseSet(o.phase);
  const have = new Set(loaded.map((view) => view.id));
  return manifest
    .filter((entry) => destanKey(entry.from, `manifest entry ${entry.id}: from`) <= limit)
    .filter((entry) => phase === null || phase.has(entry.from))
    .map((entry) => entry.id)
    .filter((id) => !have.has(id));
}

/** The views that run in a phase run: loaded views whose `from` label in the manifest belongs to the phase (all if there is no phase). */
export function viewsForPhase(manifest, loaded, phase) {
  if (phase === undefined || phase === null) return loaded;
  const set = phaseSet(phase);
  const ids = new Set(manifest.filter((entry) => set.has(entry.from)).map((entry) => entry.id));
  return loaded.filter((view) => ids.has(view.id));
}
