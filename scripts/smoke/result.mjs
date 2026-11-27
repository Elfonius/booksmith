// Step result record, skipped-step semantics, verdict and output paths (moved out of real-smoke.mjs).
import fs from 'node:fs';
import path from 'node:path';

/**
 * Step result record. `id`, `name` and `pass` come from the independent arguments and fields of the same
 * name inside `details` do NOT override them (otherwise a FAIL built with `{ ...result, error }` would carry the old `pass: true`).
 */
export function stepResult(id, name, pass, details = {}) {
  return { ...details, id, name, pass: pass === true };
}

/**
 * A skipped step: a step whose condition cannot be met on CI is neither passed nor silently ignored.
 * `pass` stays false; `skipped` and `reason` show in the summary. Only names in the `BS_SMOKE_ALLOW_SKIP` list
 * let the gate pass (see `summarizeSteps`).
 */
export function stepSkipped(id, name, reason) {
  return { id, name, pass: false, skipped: true, reason: String(reason) };
}

/**
 * The overall verdict from the steps. It passes if all are PASS (or allowed-skipped); an empty set does not pass.
 * `failed`: ids of failed steps (skipped steps do not go here). `skipped`: ids of skipped steps.
 * `allowSkip`: the skip ids that are allowed to let the gate pass; every skip outside these closes the gate.
 */
export function summarizeSteps(steps, o = {}) {
  const allowSkip = o.allowSkip ?? new Set();
  const failed = steps
    .filter((step) => step.skipped !== true && step.pass !== true)
    .map((step) => step.id);
  const skipped = steps.filter((step) => step.skipped === true).map((step) => step.id);
  const unallowed = skipped.filter((id) => !allowSkip.has(id));
  return {
    pass: steps.length > 0 && failed.length === 0 && unallowed.length === 0,
    failed,
    skipped,
    total: steps.length,
  };
}

/** The skip reason of step 10 (window not found; only on CI and with a proven NO_WINDOW). */
export const NO_WINDOW_REASON = 'no top-level window for the app process';

/**
 * Aggregation of step 10 (pure). `results`: the `verdict` of each attempt ('pass' | 'fail' | 'skip').
 * A missing attempt or any `fail` is FAIL; if there are only `skip`s (and passes) it is skipped; if all are `pass` it is PASS.
 * `details` (measurements, note) are kept in every case.
 */
export function closeStepResult(id, name, results, expected, details = {}) {
  const complete = results.length > 0 && results.length === expected;
  if (!complete || results.some((entry) => entry.verdict === 'fail')) {
    return stepResult(id, name, false, details);
  }
  if (results.some((entry) => entry.verdict === 'skip')) {
    return { ...details, ...stepSkipped(id, name, NO_WINDOW_REASON) };
  }
  return stepResult(
    id,
    name,
    results.every((entry) => entry.verdict === 'pass'),
    details,
  );
}

/** `BS_SMOKE_ALLOW_SKIP="10, 6"` -> Set('10','6'); an empty set if undefined or empty. */
export function parseAllowSkip(env) {
  return new Set(
    String(env.BS_SMOKE_ALLOW_SKIP ?? '')
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part !== ''),
  );
}

/** Output paths: the root given by `BS_SMOKE_OUT` if set, otherwise `tmp/bs-a12`. Screenshots are under `shots/`. */
export function smokePaths(env, tmp) {
  const configured = String(env.BS_SMOKE_OUT ?? '').trim();
  const outRoot = configured !== '' ? configured : path.join(tmp, 'bs-a12');
  return {
    outRoot,
    shotDir: path.join(outRoot, 'shots'),
    summaryFile: path.join(outRoot, 'real-smoke-summary.json'),
  };
}

/**
 * Writes JSON atomically: written to a temporary file, then renamed over the target (a half-written file is never visible).
 * Called after every step so that even a CI run killed by a timeout leaves a loadable partial summary.
 */
export function writeJsonAtomic(file, data, indent = 1) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp-${process.pid}`;
  try {
    fs.writeFileSync(temp, JSON.stringify(data, null, indent));
    fs.renameSync(temp, file);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}
