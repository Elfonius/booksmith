// Smoke step registry: finds, validates and orders the `scripts/smoke/steps/NN-slug.mjs` files.
// A pure module: no network, browser or exe is needed; it uses only Node built-ins and dynamic import.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** The ids of the inline steps; a registered step cannot use them. */
export const INLINE_IDS = Object.freeze(['1', '2', '3', '4', '5', '5b', '6', '8', '9', '10']);

const ID_RE = /^\d+[a-z]?$/;
// `any`: the step builds/isolates its own data profile (e.g. step 11's v1 migration); the library state is not a precondition.
const DATA_VALUES = ['empty', 'seeded', 'any'];
const SCREEN_VALUES = ['library', 'reader', 'any'];
/** `needs`: a `'exe'` step runs only on the real exe target (SKIP on a mock target); `'any'` (default) on every target. */
const NEEDS_VALUES = ['any', 'exe'];
/** The format of `since` and `--package`: a package label (U1, ...). */
const SINCE_RE = /^([BU])(\d+)$/;
/** `--phase` values (only the U phase gate). */
const PHASES = ['U'];
const TARGETS = ['exe', 'mock'];
/** Marks the `defineStep` output; recognized even if the module instance is loaded from a different URL. */
const BRAND = Symbol.for('booksmith.smoke.step');

/** '2' < '5' < '5b' < '10': first the number, then the letter suffix (a missing suffix comes first). */
export function compareStepIds(a, b) {
  const parse = (id) => {
    const match = /^(\d+)([a-z]?)$/.exec(id);
    if (!match) throw new TypeError(`invalid step id ${JSON.stringify(id)}`);
    return { n: Number(match[1]), suffix: match[2] };
  };
  const left = parse(a);
  const right = parse(b);
  if (left.n !== right.n) return left.n - right.n;
  return left.suffix < right.suffix ? -1 : left.suffix > right.suffix ? 1 : 0;
}

function oneOf(value, allowed, label) {
  if (!allowed.includes(value)) {
    throw new TypeError(`${label} must be one of ${allowed.join(' | ')}, got ${String(value)}`);
  }
  return value;
}

/**
 * Defines and validates a smoke step. `requires` is the session state the step expects
 * (`data`: empty or a 25-book library; `screen`: library/reader/either), `leaves` is the screen the step
 * leaves behind. The U-phase fields (optional, validated and preserved): `needs` (`'any'` | `'exe'`),
 * `phase` (`'U'`), `since` (package label, e.g. `'U1'`), `fixture` (fixed data name). Throws `TypeError` if invalid.
 */
export function defineStep(def) {
  if (def === null || typeof def !== 'object')
    throw new TypeError('step definition must be an object');
  if (typeof def.id !== 'string' || !ID_RE.test(def.id)) {
    throw new TypeError(`step id must match /^\\d+[a-z]?$/, got ${JSON.stringify(def.id)}`);
  }
  if (typeof def.name !== 'string' || def.name.trim() === '') {
    throw new TypeError(`step ${def.id}: name must be a non-empty string`);
  }
  if (typeof def.run !== 'function') throw new TypeError(`step ${def.id}: run must be a function`);
  if (def.requires === null || typeof def.requires !== 'object') {
    throw new TypeError(`step ${def.id}: requires { data, screen } is mandatory`);
  }
  if (def.leaves === null || typeof def.leaves !== 'object') {
    throw new TypeError(`step ${def.id}: leaves { screen } is mandatory`);
  }
  const frozen = {
    id: def.id,
    name: def.name,
    requires: Object.freeze({
      data: oneOf(def.requires.data, DATA_VALUES, `step ${def.id}: requires.data`),
      screen: oneOf(def.requires.screen, SCREEN_VALUES, `step ${def.id}: requires.screen`),
    }),
    leaves: Object.freeze({
      screen: oneOf(def.leaves.screen, SCREEN_VALUES, `step ${def.id}: leaves.screen`),
    }),
    run: def.run,
    needs: oneOf(def.needs ?? 'any', NEEDS_VALUES, `step ${def.id}: needs`),
  };
  if (def.phase !== undefined) frozen.phase = oneOf(def.phase, PHASES, `step ${def.id}: phase`);
  if (def.since !== undefined) {
    if (typeof def.since !== 'string' || !SINCE_RE.test(def.since)) {
      throw new TypeError(
        `step ${def.id}: since must look like U1 or B7, got ${String(def.since)}`,
      );
    }
    frozen.since = def.since;
  }
  if (def.fixture !== undefined) {
    if (typeof def.fixture !== 'string' || def.fixture.trim() === '') {
      throw new TypeError(`step ${def.id}: fixture must be a non-empty string`);
    }
    frozen.fixture = def.fixture;
  }
  Object.defineProperty(frozen, BRAND, { value: true });
  return Object.freeze(frozen);
}

/** `--only=3,7` or `--only 3,7`; `null` if there is no flag, `TypeError` if it has no value. */
export function parseOnly(argv) {
  let raw = null;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg.startsWith('--only=')) raw = arg.slice('--only='.length);
    else if (arg === '--only') raw = argv[index + 1] ?? '';
  }
  if (raw === null) return null;
  const ids = raw
    .split(',')
    .map((id) => id.trim())
    .filter((id) => id !== '');
  if (ids.length === 0) throw new TypeError('--only needs at least one step id (e.g. --only 7)');
  return new Set(ids);
}

/**
 * Loads the step modules in `dir` (`*.mjs`; excluding `*.test.mjs` and those starting with `_`).
 * The default export must be a `defineStep` output; the id must be unique and must not
 * collide with `INLINE_IDS`. The result is in `compareStepIds` order; if `only` is given only those ids are returned
 * (validation is still done over all files).
 */
export async function loadSteps(dir, o = {}) {
  const files = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.mjs') && !name.endsWith('.test.mjs') && !name.startsWith('_'))
    .sort();
  const byId = new Map();
  for (const name of files) {
    const mod = await import(pathToFileURL(path.join(dir, name)).href);
    const def = mod.default;
    if (def === null || typeof def !== 'object' || def[BRAND] !== true) {
      throw new TypeError(`${name}: default export must come from defineStep(...)`);
    }
    if (INLINE_IDS.includes(def.id)) throw new Error(`${name}: reserved inline id ${def.id}`);
    if (byId.has(def.id)) {
      throw new Error(`duplicate step id ${def.id} (${byId.get(def.id).file}, ${name})`);
    }
    byId.set(def.id, { file: name, def });
  }
  const steps = [...byId.values()]
    .map((entry) => entry.def)
    .sort((a, b) => compareStepIds(a.id, b.id));
  return o.only ? steps.filter((step) => o.only.has(step.id)) : steps;
}

/**
 * Run order: inline `head`, registered steps, inline `tail`, `final` last. Registered steps
 * always run before 9 and 10 (those close the session); 8 (console/network) is at the end so it sees all sessions.
 */
export function planSteps({ head, registered, tail, final }) {
  return [
    ...head.map((id) => ({ id, kind: 'inline' })),
    ...registered.map((def) => ({ id: def.id, kind: 'registered', def })),
    ...tail.map((id) => ({ id, kind: 'inline' })),
    { id: final, kind: 'inline' },
  ];
}

/**
 * Validates and normalizes a step's `expectConsole` list: each entry `{ pattern: RegExp, max: integer >= 0,
 * why: non-empty text, type?: 'error' | 'warning' }`; `type` defaults to `'error'`. `TypeError` if malformed.
 */
export function validateExpectConsole(list, stepId = '?') {
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list)) throw new TypeError(`step ${stepId}: expectConsole must be an array`);
  return list.map((entry, index) => {
    const where = `step ${stepId}: expectConsole[${index}]`;
    if (entry === null || typeof entry !== 'object') {
      throw new TypeError(`${where} must be an object`);
    }
    if (!(entry.pattern instanceof RegExp)) {
      throw new TypeError(`${where}.pattern must be a RegExp`);
    }
    if (!Number.isInteger(entry.max) || entry.max < 0) {
      throw new TypeError(`${where}.max must be an integer >= 0`);
    }
    if (typeof entry.why !== 'string' || entry.why.trim() === '') {
      throw new TypeError(`${where}.why must be a non-empty string`);
    }
    const type = entry.type ?? 'error';
    if (type !== 'error' && type !== 'warning') {
      throw new TypeError(`${where}.type must be 'error' or 'warning'`);
    }
    return { pattern: entry.pattern, max: entry.max, why: entry.why, type };
  });
}

/** The ids from `required-steps.json` that were not loaded (in input order). */
export function missingRequiredSteps(requiredIds, loaded) {
  const have = new Set(loaded.map((step) => step.id));
  return requiredIds.filter((id) => !have.has(id));
}

// ---------------------------------------------------------------- U phase: phase, package, target

const sinceKey = (label, what) => {
  const match = SINCE_RE.exec(String(label));
  if (!match) throw new TypeError(`${what} must look like U1 or B7, got ${JSON.stringify(label)}`);
  return (match[1] === 'U' ? 1000 : 0) + Number(match[2]);
};

/** Is `since <= package`? If `since` is absent (an unlabeled step/entry) it is valid in every package. Baseline labels come before U. */
export function sinceAtMost(since, pkg) {
  if (since === undefined || since === null) return true;
  return sinceKey(since, 'since') <= sinceKey(pkg, 'package');
}

/**
 * The required ids from the contents of `required-steps.json`. Without `phase`, the baseline groups (the old `--require-all`
 * behavior; the `U` group does not count). `phase: 'U'` gives only the `U` group. If `package` is given, ids with `since > package`
 * are removed using the `o.since` map (`step-since.json`: id -> package label) (ids missing from the map stay).
 * `required-steps.json` holds only id arrays (`Object.values(...).flat()` is safe).
 * @param {Record<string, string[]>} groups
 * @param {{ phase?: string | null; package?: string | null; since?: Record<string, string> }} [o]
 */
export function requiredStepIds(groups, o = {}) {
  const phase = o.phase ?? null;
  if (phase !== null && !PHASES.includes(phase)) {
    throw new TypeError(`phase must be one of ${PHASES.join(' | ')}, got ${String(phase)}`);
  }
  const ids =
    phase === null
      ? Object.entries(groups)
          .filter(([key]) => !key.startsWith('_') && !PHASES.includes(key))
          .flatMap(([, list]) => list)
      : [...groups[phase]];
  const since = o.since ?? {};
  const pkg = o.package ?? null;
  const picked = pkg === null ? ids : ids.filter((id) => sinceAtMost(since[id], pkg));
  return [...new Set(picked)];
}

/** Among registered steps those with `since <= package` (an unlabeled step stays); all of them if there is no package. */
export function stepsForPackage(steps, pkg) {
  if (pkg === undefined || pkg === null) return steps;
  return steps.filter((step) => sinceAtMost(step.since, pkg));
}

/** A `needs: 'exe'` step does not run on a mock target (SKIP is reported; the package gate passes only with an exe target). */
export function stepRunsOnTarget(step, target) {
  return !(step.needs === 'exe' && target === 'mock');
}

/**
 * `--phase U`, `--package U1` and `--target exe|mock` (`--k v` and `--k=v`). `--package` requires a phase.
 * `TypeError` if a flag value is missing or invalid.
 * @param {string[]} argv `process.argv`
 */
export function parseRunScope(argv) {
  const read = (name) => {
    let raw = null;
    for (let index = 0; index < argv.length; index += 1) {
      const arg = argv[index];
      if (arg.startsWith(`--${name}=`)) raw = arg.slice(name.length + 3);
      else if (arg === `--${name}`) {
        const next = argv[index + 1];
        if (next === undefined || next.startsWith('--'))
          throw new TypeError(`--${name} needs a value`);
        raw = next;
      }
    }
    return raw;
  };
  const phase = read('phase');
  if (phase !== null && !PHASES.includes(phase)) {
    throw new TypeError(`--phase must be one of ${PHASES.join(' | ')}, got ${phase}`);
  }
  const pkg = read('package');
  if (pkg !== null) {
    if (phase === null) throw new TypeError('--package needs --phase');
    if (!/^U\d+$/.test(pkg)) throw new TypeError(`--package must look like U1, got ${pkg}`);
  }
  const target = read('target') ?? 'exe';
  if (!TARGETS.includes(target)) {
    throw new TypeError(`--target must be one of ${TARGETS.join(' | ')}, got ${target}`);
  }
  return { phase, package: pkg, target };
}
