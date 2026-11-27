// Status engine: turns the requirement ids in the u-map into the states `red` / `red-wrong-reason` / `green` / `green-subset(<package>)` /
// `partial` / `unmeasured` / `waived(<claim>)` from measurement results (matrix cells + smoke steps).
// A pure decision function: no browser, exe or npm package is needed; the map is supplied from outside.
//
// The status contract:
//  - `red`: the relevant measurement carries a finding/failure AND its signature matches `expectSignature`.
//  - `red-wrong-reason`: there is a finding/failure but the signature does not match what was expected: it does NOT pass the gate.
//  - `green`: all relevant cells ran, `examined >= minExamined`, no findings, the steps PASS and the run is not `--quick`.
//  - `green-subset(U1)`: at the package gate only claims with `since <= package` were evaluated and are green; at least one claim
//    was outside the package (e.g. 55a green in U1, 55b `since U2` did not run).
//  - `partial`: a `--quick` run cannot prove green (at most partial evidence); a matching red still stays `red`.
//  - `unmeasured`: a skipped step, `examined < minExamined` or a `stateNotEstablished` claim.
//  - `waived(<claim>)`: the claim is exempt with a valid `waivers.json` entry and the remaining claims PASS; NEVER `green`.
//    If the entry targets an id (like `U4`) it exempts only an UNPROVEN id (`unmeasured`); green/red/red-wrong-reason
//    do not change, and an invalid/expired id exemption turns the id into `red-wrong-reason` (id-level).
//
// Rulings: a cell carrying `stateNotEstablished` is `unmeasured` for EVERY mapped claim (even if it carries the expected
// signature it is never `red`, never `green`); a state-not-established cell all of whose findings are `known` is also `unmeasured`;
// claims outside the package (`since > package`) are not evaluated; `green` is never produced in any case.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { STATE_NOT_ESTABLISHED_PREFIX } from './matrix.mjs';

/** Entry signature form: `NN.claim` or `NN.claim:detail`; if the expected signature has no detail its prefix is also accepted. */
export function signatureMatches(actual, expected) {
  if (typeof actual !== 'string' || actual.trim() === '') return false;
  if (typeof expected !== 'string' || expected.trim() === '') return false;
  return actual === expected || actual.startsWith(`${expected}:`);
}

const packageNumber = (label) => {
  const match = /^U(\d+)$/.exec(String(label ?? ''));
  return match === null ? null : Number(match[1]);
};

/** Is `since <= package`? If `since` or `package` is missing the claim is due (a full run). An invalid label is a `TypeError`. */
export function claimDue(since, pkg) {
  if (pkg === null || pkg === undefined || since === undefined || since === null) return true;
  const due = packageNumber(since);
  const limit = packageNumber(pkg);
  if (due === null) throw new TypeError(`since must look like U1, got ${JSON.stringify(since)}`);
  if (limit === null) throw new TypeError(`package must look like U1, got ${JSON.stringify(pkg)}`);
  return due <= limit;
}

/** Reads the `waivers.json` path if there is one; otherwise an empty list (the file may not have been created yet). */
export function loadWaivers(file) {
  if (!fs.existsSync(file)) return [];
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(parsed)) throw new TypeError('waivers.json must be an array');
  return parsed;
}

/**
 * The required map `{ rule: minExamined }` from the matrix claims of a view in the u-map. It is MERGED with `base`
 * (`requiredRulesForView`) and the largest `minExamined` wins; claims outside the package (`since > package`)
 * are not counted. If `o.cell` is given, claims outside the scope (themes/langs/geoms/pcts) are not wanted in that cell:
 * a scoped rule must not make a cell outside the scope `unmeasured` with examined 0.
 * @param {Record<string, { matrix?: object[]; alias?: unknown; aggregate?: boolean }>} map
 * @param {string} viewId
 * @param {{ package?: string | null; base?: Record<string, number>; cell?: { theme?: string; lang?: string; geom?: string; pct?: number } }} [o]
 * @returns {Record<string, number>}
 */
export function requiredRulesFromUMap(map, viewId, o = {}) {
  if (map === null || typeof map !== 'object' || Array.isArray(map)) {
    throw new TypeError('requiredRulesFromUMap: map must be an object');
  }
  const required = { ...(o.base ?? {}) };
  for (const entry of Object.values(map)) {
    if (entry === null || typeof entry !== 'object') continue;
    if (entry.alias !== undefined || entry.aggregate === true) continue;
    for (const claim of entry.matrix ?? []) {
      if (claim.view !== viewId) continue;
      if (!claimDue(claim.since, o.package ?? null)) continue;
      if (o.cell !== undefined && !cellInScope(claim, o.cell)) continue;
      const min = Number.isInteger(claim.minExamined) ? claim.minExamined : 1;
      required[claim.check] = Math.max(required[claim.check] ?? 0, min);
    }
  }
  return required;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?)?$/;
const DAY_MS = 86_400_000;

/**
 * Validates the waiver entries: `{ id, reason, until, by: "orchestrator" }`.
 * If `by` is any other value, if fields are missing/corrupt or if `until` is in the past, the entry is INVALID (the gate FAILs).
 * If `until` is only a date it is valid until the end of that day. If `o.stepResults` + `o.map` are given a scope
 * check is also done: a waiver of the form `NN.claim` is INVALID if the map has step `NN` and that step ran but
 * the claim signature is not in the step record (a phantom claim waiver would drop the gate).
 * @param {unknown} list
 * @param {{ now?: number; stepResults?: object[] | null; map?: object | null }} [o]
 * @returns {{ valid: object[]; invalid: { entry: unknown; why: string }[] }}
 */
export function validateWaivers(list, o = {}) {
  const now = typeof o.now === 'number' ? o.now : Date.now();
  if (list === undefined || list === null) return { valid: [], invalid: [] };
  if (!Array.isArray(list)) throw new TypeError('waivers must be an array');
  const valid = [];
  const invalid = [];
  list.forEach((entry, index) => {
    const where = `waivers[${index}]`;
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      invalid.push({ entry, why: `${where} must be an object` });
      return;
    }
    const problems = [];
    if (typeof entry.id !== 'string' || entry.id.trim() === '') {
      problems.push('id must be a non-empty string');
    }
    if (typeof entry.reason !== 'string' || entry.reason.trim() === '') {
      problems.push('reason must be a non-empty string');
    }
    if (entry.by !== 'orchestrator') {
      problems.push('by must be exactly "orchestrator"');
    }
    if (typeof entry.until !== 'string' || !ISO_DATE.test(entry.until)) {
      problems.push('until must be an ISO date (YYYY-MM-DD or a full timestamp)');
    } else {
      const parsed = Date.parse(entry.until);
      if (!Number.isFinite(parsed)) {
        problems.push('until is not a valid date');
      } else {
        const until = parsed + (DATE_ONLY.test(entry.until) ? DAY_MS - 1 : 0);
        if (until < now) problems.push(`waiver expired on ${entry.until}`);
      }
    }
    if (problems.length > 0) invalid.push({ entry, why: problems.join('; ') });
    else valid.push(entry);
  });
  // The scope check: only for steps that really ran and are targeted in the map (a step that did not run cannot be judged).
  if (Array.isArray(o.stepResults) && o.map !== null && typeof o.map === 'object') {
    const stepsById = new Map(o.stepResults.map((step) => [step.id, step]));
    const mapped = new Set();
    for (const entry of Object.values(o.map)) {
      if (entry === null || typeof entry !== 'object') continue;
      for (const claim of entry.steps ?? []) mapped.add(claim.id);
    }
    for (let index = valid.length - 1; index >= 0; index -= 1) {
      const entry = valid[index];
      const dot = entry.id.indexOf('.');
      if (dot <= 0) continue;
      const stepId = entry.id.slice(0, dot);
      if (!mapped.has(stepId)) continue;
      const step = stepsById.get(stepId);
      if (step === undefined) continue;
      if (!stepSignatures(step).includes(entry.id)) {
        valid.splice(index, 1);
        invalid.push({ entry, why: `no claim ${entry.id} in step ${stepId}` });
      }
    }
  }
  return { valid, invalid };
}

/**
 * Gate trustworthiness of an artifact. `null` = trustworthy; otherwise the reason. The gate opens only with the complete
 * (non-partial, non-quick) output of the real exe; a mock/quick/partial artifact is not gate evidence.
 * @param {'steps' | 'matrix'} kind
 * @param {object} artifact
 * @returns {string | null}
 */
export function artifactTrust(kind, artifact) {
  if (artifact === null || typeof artifact !== 'object' || Array.isArray(artifact)) {
    return 'artifact is not an object';
  }
  if (kind === 'steps') {
    if (artifact.partial === true) return 'partial summary (written before the run finished)';
    if (artifact.quick === true) return 'quick run (partial evidence)';
    if (artifact.target !== 'exe') {
      return `target ${artifact.target ?? '(missing)'} (a gate needs the real exe)`;
    }
    return null;
  }
  if (kind === 'matrix') {
    if (artifact.partial === true) return 'partial report (written before the run finished)';
    const quick = artifact.quick ?? artifact.meta?.args?.quick;
    if (quick === true) return 'quick run (partial evidence)';
    const target = artifact.target ?? artifact.meta?.target;
    if (target !== 'exe') {
      return `target ${target ?? '(missing)'} (a gate needs the real exe)`;
    }
    return null;
  }
  throw new TypeError(`unknown artifact kind ${String(kind)}`);
}

/** The signatures of a step record: the step-level signature + the claim signatures. */
function stepSignatures(step) {
  const list = [];
  if (typeof step.signature === 'string' && step.signature !== '') list.push(step.signature);
  for (const claim of step.claims ?? []) {
    if (typeof claim.signature === 'string' && claim.signature !== '') list.push(claim.signature);
  }
  return [...new Set(list)];
}

/** Does the waiver entry cover this step/claim? (A broad match so that invalid entries get tied to the id.) */
function waiverCovers(entry, step) {
  if (entry.id === step.id) return true;
  return stepSignatures(step).includes(entry.id);
}

/**
 * The status of skipped claims. If the step level is SKIP (and there is no claim record) only a waiver by step id
 * is valid. If there is a claim record only the signature (or step id) of the SKIPPED claims may be waived; the waiver of another
 * claim (e.g. a passing `54.cdp-wheel`) cannot mask the skipped claim. If a skipped claim remains the status is
 * `unmeasured`. If there is no skipped claim: with no waiver at a step-level SKIP it is `unmeasured`, otherwise `green`
 * (the caller has already looked at broken claims).
 */
function skippedClaimsStatus(step, valid, { wholeStep = false } = {}) {
  const skipped = (step.claims ?? []).filter((claim) => claim.skipped === true);
  if (skipped.length === 0) {
    if (!wholeStep) return 'green';
    const waiver = valid.find((entry) => entry.id === step.id);
    return waiver === undefined ? 'unmeasured' : `waived(${waiver.id})`;
  }
  const waived = [];
  let unwaived = 0;
  for (const claim of skipped) {
    const waiver = valid.find((entry) => entry.id === claim.signature || entry.id === step.id);
    if (waiver === undefined) unwaived += 1;
    else waived.push(waiver.id);
  }
  if (unwaived > 0) return 'unmeasured';
  return `waived(${[...new Set(waived)].join(',')})`;
}

/** Is the cell "state not established" (the field or the `unmeasured` prefix)? */
function notEstablished(cell) {
  if (typeof cell.stateNotEstablished === 'string' && cell.stateNotEstablished.trim() !== '') {
    return true;
  }
  return (cell.unmeasured ?? []).some(
    (entry) => typeof entry === 'string' && entry.startsWith(STATE_NOT_ESTABLISHED_PREFIX),
  );
}

/**
 * The accepted signatures of a claim: `expectSignatures: string[]` (a single form). For backward tolerance
 * a single `expectSignature` is also read (the map now uses an array; so that old callers do not break).
 */
function expectedSignatures(claim) {
  if (Array.isArray(claim.expectSignatures)) {
    return claim.expectSignatures.filter(
      (signature) => typeof signature === 'string' && signature.trim() !== '',
    );
  }
  return typeof claim.expectSignature === 'string' && claim.expectSignature.trim() !== ''
    ? [claim.expectSignature]
    : [];
}

/** Does the finding/failure signature match ONE of the expected signatures? */
function matchesAny(actual, expected) {
  return expected.some((signature) => signatureMatches(actual, signature));
}

/** The status of a single matrix cell, for a single claim. */
function matrixCellClaim(cell, claim) {
  if (notEstablished(cell)) return 'unmeasured'; // for every mapped claim: never red, never green
  // Known findings are VISIBLE too (known is the matrix gate's acceptance; it is not a waiver).
  const findings = cell.findings ?? [];
  const relevant = findings.filter(
    (finding) =>
      finding.check === claim.check ||
      (typeof finding.signature === 'string' && finding.signature.startsWith(`${claim.check}.`)),
  );
  const expected = expectedSignatures(claim);
  const matched = relevant.filter((finding) => matchesAny(finding.signature, expected));
  if (matched.length > 0) return 'red';
  // A finding with no declared signature (or none matching) never falls to green.
  if (relevant.length > 0) return 'red-wrong-reason';
  // If the rule is in the cell's `unmeasured` list (e.g. skipped: 'no-png', truncated) it is not measured even if examined suffices.
  if ((cell.unmeasured ?? []).includes(claim.check)) return 'unmeasured';
  const examined = cell.rules?.[claim.check]?.examined;
  const min = Number.isInteger(claim.minExamined) ? claim.minExamined : 1;
  if (typeof examined !== 'number' || examined < min) return 'unmeasured';
  return 'green';
}

/**
 * Per-claim CELL SCOPE. If `themes`, `langs`, `geoms`, `pcts` (arrays) are given only the matching cells
 * are "due" for the claim; cells outside the scope are ignored entirely (not unmeasured, left untouched).
 * Example: the art-fill claim finds a column only in the Smithy themes and the fhd100 geometry.
 * @param {object} claim
 * @param {{ theme?: string; lang?: string; geom?: string; pct?: number }} cell
 */
export function cellInScope(claim, cell) {
  const list = (value) => (Array.isArray(value) ? value : null);
  const inList = (values, actual) =>
    values === null || values.length === 0 || values.includes(actual);
  return (
    inList(list(claim.themes), cell.theme) &&
    inList(list(claim.langs), cell.lang) &&
    inList(list(claim.geoms), cell.geom) &&
    inList(list(claim.pcts), cell.pct)
  );
}

/** The status of a matrix claim across all cells (wrong reason > red > unmeasured > green). */
function matrixClaimStatus(claim, cells) {
  const matched = (cells ?? []).filter(
    (cell) => cell.view === claim.view && cellInScope(claim, cell),
  );
  if (matched.length === 0) return 'unmeasured';
  const statuses = matched.map((cell) => matrixCellClaim(cell, claim));
  if (statuses.includes('red-wrong-reason')) return 'red-wrong-reason';
  if (statuses.includes('red')) return 'red';
  if (statuses.includes('unmeasured')) return 'unmeasured';
  return 'green';
}

/** The status of a step claim: SKIP/failure/PASS, including valid and invalid waivers. */
function stepClaimStatus(claim, step, { valid, invalid }) {
  const invalidHit = invalid.find((entry) => waiverCovers(entry.entry, step));
  if (step.skipped === true) {
    // A skipped step is never green; a valid waiver makes it `waived`, an invalid entry makes it FAIL.
    if (invalidHit) return 'red-wrong-reason';
    return skippedClaimsStatus(step, valid, { wholeStep: true });
  }
  const failing = (step.claims ?? []).filter(
    (entry) => entry.ok !== true && entry.skipped !== true,
  );
  const failingSignatures =
    failing.length > 0
      ? failing.map((entry) => entry.signature)
      : Array.isArray(step.signatures) && step.signatures.length > 0
        ? step.signatures
        : typeof step.signature === 'string' && step.signature !== ''
          ? [step.signature]
          : [];
  // An invalid/expired waiver drops the gate even if the step PASSes (before returning green).
  if (invalidHit) return 'red-wrong-reason';
  if (failingSignatures.length === 0) {
    // A claim-level SKIP (even with pass:true) is not green: with no waiver unmeasured, with one waived.
    const skipped = skippedClaimsStatus(step, valid);
    if (skipped !== 'green') return skipped;
    return step.pass === true ? 'green' : 'red-wrong-reason';
  }
  // If all the failed claims are covered by a valid waiver (e.g. 65.focus-end-unverified) the remaining claims PASS.
  const uncovered = failingSignatures.filter(
    (signature) =>
      !valid.some((entry) => entry.id === signature) &&
      !valid.some((entry) => entry.id === step.id),
  );
  if (uncovered.length === 0 && failingSignatures.length > 0) {
    // If there is a skipped claim that is not waived the id stays unmeasured (a waiver cannot mask it).
    const unwaivedSkipped = (step.claims ?? []).some(
      (entry) =>
        entry.skipped === true &&
        !valid.some((waiver) => waiver.id === entry.signature || waiver.id === step.id),
    );
    if (unwaivedSkipped) return 'unmeasured';
    const ids = valid
      .filter((entry) => entry.id === step.id || failingSignatures.includes(entry.id))
      .map((entry) => entry.id);
    return `waived(${ids.join(',')})`;
  }
  if (uncovered.some((signature) => matchesAny(signature, expectedSignatures(claim)))) return 'red';
  return 'red-wrong-reason';
}

/**
 * An ID-level waiver (e.g. ids whose claims are all `since U2` and cannot be measured in the U1 package). The entry targets
 * the id: it turns only an UNPROVEN id (`unmeasured`) into `waived(<id>)`; `green`, `red` and `red-wrong-reason` NEVER
 * change (a waiver does not override evidence, it does not mask a wrong reason). An invalid/expired id waiver turns the id into
 * `red-wrong-reason` (the id-level counterpart; the gate does not pass).
 */
function identityWaiverStatus(id, status, { valid, invalid }) {
  if (invalid.some((entry) => entry.entry.id === id)) return 'red-wrong-reason';
  if (status !== 'unmeasured') return status;
  const waiver = valid.find((entry) => entry.id === id);
  return waiver === undefined ? status : `waived(${waiver.id})`;
}

/** Folds claim statuses into an id status (wrong reason > red > unmeasured > waived > partial > subset > green). */
function foldIdentity(statuses, o) {
  if (statuses.some((status) => status === 'red-wrong-reason')) return 'red-wrong-reason';
  if (statuses.some((status) => status === 'red')) return 'red';
  if (statuses.includes('unmeasured')) return 'unmeasured';
  const waived = [...new Set(statuses.filter((status) => status.startsWith('waived(')))];
  if (waived.length > 0) return waived.join(' ');
  if (o.quick === true) return 'partial';
  // Aliases/aggregate id: if the members in the subset are green the id is also green as a subset (never a full `green`).
  const subset = statuses.find((status) => status.startsWith('green-subset('));
  if (o.notDue === true) return subset ?? `green-subset(${o.package})`;
  if (subset !== undefined) return subset;
  return 'green';
}

/**
 * The status of an aggregate id: if one of the members is red/red-wrong-reason then `red`;
 * if all members are green/green-subset then green (the subset is kept in a package run); otherwise (unmeasured, waived,
 * partial) `unmeasured` — an aggregate id never becomes green with partial evidence.
 */
function aggregateStatus(statuses) {
  if (statuses.some((status) => status === 'red' || status === 'red-wrong-reason')) return 'red';
  if (statuses.every((status) => status === 'green' || status.startsWith('green-subset('))) {
    return statuses.find((status) => status.startsWith('green-subset(')) ?? 'green';
  }
  return 'unmeasured';
}

/**
 * Turns the map into statuses from the measurement results. The returned object has ALL the ids of the map:
 * aliases fold the target id's status; `aggregate: true` collects all the U ids with `aggregateStatus`.
 * @param {Record<string, { matrix?: object[]; steps?: object[]; alias?: string | string[]; aggregate?: boolean }>} map
 * @param {{ matrixCells?: object[] | null; stepResults?: object[] | null; quick?: boolean; package?: string | null; waivers?: unknown[]; now?: number }} [o]
 * @returns {Record<string, string>}
 */
export function uStatus(map, o = {}) {
  if (map === null || typeof map !== 'object' || Array.isArray(map)) {
    throw new TypeError('uStatus: map must be an object');
  }
  const quick = o.quick === true;
  const pkg = o.package ?? null;
  if (pkg !== null && packageNumber(pkg) === null) {
    throw new TypeError(`package must look like U1, got ${JSON.stringify(pkg)}`);
  }
  const matrixCells = Array.isArray(o.matrixCells) ? o.matrixCells : null;
  const stepResults = Array.isArray(o.stepResults) ? o.stepResults : null;
  const stepsById = new Map((stepResults ?? []).map((step) => [step.id, step]));
  const { valid, invalid } = validateWaivers(o.waivers ?? [], {
    ...(o.now === undefined ? {} : { now: o.now }),
    stepResults,
    map,
  });
  const statuses = {};

  for (const [id, entry] of Object.entries(map)) {
    if (entry === null || typeof entry !== 'object') {
      throw new TypeError(`uStatus: ${id} must be an object`);
    }
    if (entry.alias !== undefined) continue;
    const claimStatuses = [];
    let notDue = false;
    for (const claim of entry.matrix ?? []) {
      if (!claimDue(claim.since, pkg)) {
        notDue = true;
        continue;
      }
      claimStatuses.push(matrixClaimStatus(claim, matrixCells));
    }
    for (const claim of entry.steps ?? []) {
      if (!claimDue(claim.since, pkg)) {
        notDue = true;
        continue;
      }
      const step = stepsById.get(claim.id);
      claimStatuses.push(
        step === undefined ? 'unmeasured' : stepClaimStatus(claim, step, { valid, invalid }),
      );
    }
    // An aggregate id (`aggregate: true`) can also carry its own claims; the merge is below.
    const own =
      claimStatuses.length === 0
        ? null
        : foldIdentity(claimStatuses, { quick, package: pkg, notDue });
    statuses[id] =
      entry.aggregate === true
        ? own
        : identityWaiverStatus(id, own ?? 'unmeasured', { valid, invalid });
  }

  // Aliases: fold the status of the target id(s).
  for (const [id, entry] of Object.entries(map)) {
    if (entry.alias === undefined) continue;
    const targets = Array.isArray(entry.alias) ? entry.alias : [entry.alias];
    const targetStatuses = targets.map((target) => {
      if (!(target in statuses))
        throw new TypeError(`uStatus: alias ${id} points to unknown ${target}`);
      return statuses[target];
    });
    statuses[id] = foldIdentity(targetStatuses, { quick, package: pkg });
  }

  // Aggregate id: a red/red-wrong-reason member -> red; all green/green-subset -> green; otherwise unmeasured.
  // If it has its own claims they are merged with them: aggregate green + its own red -> red.
  for (const [id, entry] of Object.entries(map)) {
    if (entry.aggregate !== true) continue;
    const members = Object.keys(map).filter((key) => /^U\d+$/.test(key));
    const aggregate = aggregateStatus(members.map((member) => statuses[member]));
    const own = statuses[id];
    statuses[id] =
      own === null || own === undefined ? aggregate : foldIdentity([aggregate, own], { quick });
  }

  // Return in map order (so the report table stays readable).
  return Object.fromEntries(Object.keys(map).map((id) => [id, statuses[id]]));
}

// ---------------------------------------------------------------- the combined gate

/**
 * Merges the step records from several smoke summaries (the fresh + seeded passes are separate summaries). If the same id
 * came twice the non-skipped record is preferred (the later pass wins); so one step comes only from the fresh pass.
 * @param {object[]} summaries real-smoke `real-smoke-summary.json` objects
 * @returns {object[]}
 */
export function mergeStepResults(summaries) {
  const byId = new Map();
  for (const summary of summaries ?? []) {
    const steps = Array.isArray(summary?.steps)
      ? summary.steps
      : Array.isArray(summary?.uSteps)
        ? summary.uSteps
        : [];
    for (const step of steps) {
      if (step === null || typeof step !== 'object' || typeof step.id !== 'string') continue;
      const previous = byId.get(step.id);
      if (previous === undefined) byId.set(step.id, step);
      else if (previous.skipped === true && step.skipped !== true) byId.set(step.id, step);
      else if (previous.skipped !== true && step.skipped === true) continue;
      else byId.set(step.id, step);
    }
  }
  return [...byId.values()];
}

/**
 * The merge key of a matrix cell: all the fields that determine the cell identity (view/theme/lang + geom|pct;
 * if `geom` exists `pct` is ignored — the same axis as `cellName`). Cells with the same key are the SAME cell.
 * @param {{ view?: string; theme?: string; lang?: string; geom?: string; pct?: number }} cell
 * @returns {string}
 */
export function cellKey(cell) {
  return JSON.stringify([cell?.view, cell?.theme, cell?.lang, cell?.geom ?? cell?.pct]);
}

/**
 * Merges the cells of several matrix reports PER CELL: an ordered `Map` (key -> cell), the last write
 * wins; the first-seen order is kept (deterministic). If the same cell is in two reports the older record cannot shadow the newer:
 * the fresh cell of a targeted rerun applies. `conflicts` counts how many cells were overwritten (there is no silent merge).
 * @param {object[]} reports real-matrix `report.json` objects (or cell arrays directly), in priority order
 * @returns {{ cells: object[]; reports: number; conflicts: number }}
 */
export function mergeMatrixCells(reports) {
  const list = Array.isArray(reports) ? reports : [];
  const byKey = new Map();
  let conflicts = 0;
  for (const report of list) {
    const cells = Array.isArray(report?.cells) ? report.cells : Array.isArray(report) ? report : [];
    for (const cell of cells) {
      if (cell === null || typeof cell !== 'object' || Array.isArray(cell)) continue;
      const key = cellKey(cell);
      // Map#set keeps the ORDER of an existing key; the value is replaced by the last write (the last report wins).
      if (byKey.has(key)) conflicts += 1;
      byKey.set(key, cell);
    }
  }
  return { cells: [...byKey.values()], reports: list.length, conflicts };
}

/**
 * The combined gate. The smoke summaries (steps) + the cells of the matrix reports (merged per cell) are combined in a single
 * `uStatus` call; the decision: every U id OUTSIDE `expectGreen` must carry EVIDENCE — `red` (with the right signature),
 * `waived(...)` with a valid waiver, `green` or in a package run `green-subset(<package>)`; `unmeasured`, `partial` and
 * `red-wrong-reason` do not pass. Every id in the `expectGreen` list MUST be green (green/green-subset) (an id already
 * satisfied by the older build is explicitly declared "expected green" here); if there is an invalid/expired waiver the gate FAILs.
 * Otherwise FAIL. `matrixMerge` reports the merge counts (cell/report/conflict).
 * An untrustworthy artifact (mock/quick/partial) does NOT enter the merge; it is returned in `untrusted` and the gate FAILs
 * (the CLI writes this as `UNTRUSTED ARTIFACT: <file> <reason>` and exits 2).
 * @param {{ map: object; stepSummaries?: object[]; matrixReports?: object[]; waivers?: unknown[]; package?: string | null; expectGreen?: string[]; now?: number }} o
 * @returns {{ statuses: Record<string, string>; failures: string[]; untrusted: { kind: string; index: number; reason: string }[]; pass: boolean; matrixMerge: { cells: number; reports: number; conflicts: number } }}
 */
export function combinedGate(o = {}) {
  const map = o.map;
  const untrusted = [];
  const trustedSteps = [];
  for (const [index, summary] of (o.stepSummaries ?? []).entries()) {
    const reason = artifactTrust('steps', summary);
    if (reason === null) trustedSteps.push(summary);
    else untrusted.push({ kind: 'steps', index, reason });
  }
  const trustedMatrices = [];
  for (const [index, report] of (o.matrixReports ?? []).entries()) {
    const reason = artifactTrust('matrix', report);
    if (reason === null) trustedMatrices.push(report);
    else untrusted.push({ kind: 'matrix', index, reason });
  }
  const stepResults = mergeStepResults(trustedSteps);
  // Per-cell merge: if the same cell (view/theme/lang/geom|pct) is in two reports the LAST report's cell applies;
  // so an old red record cannot shadow the fresh green of a targeted rerun.
  const mergedCells = mergeMatrixCells(trustedMatrices);
  const matrixCells = mergedCells.cells;
  const now = typeof o.now === 'number' ? o.now : Date.now();
  const waivers = o.waivers ?? [];
  const statuses = uStatus(map, {
    matrixCells,
    stepResults,
    quick: false,
    package: o.package ?? null,
    waivers,
    now,
  });
  const expectGreen = new Set(o.expectGreen ?? []);
  const failures = [];
  for (const entry of validateWaivers(waivers, { now, stepResults, map }).invalid) {
    failures.push(`invalid waiver ${JSON.stringify(entry.entry)}: ${entry.why}`);
  }
  for (const id of Object.keys(map).filter((key) => /^U\d+$/.test(key))) {
    const status = statuses[id];
    if (expectGreen.has(id)) continue;
    // The states that count as evidence: red with the right signature, a waiver, green and package-subset green. The rest
    // (unmeasured/partial/red-wrong-reason) drop the gate: they are not silently counted as "expected red".
    const evident =
      status === 'red' ||
      status === 'green' ||
      status.startsWith('green-subset(') ||
      status.startsWith('waived(');
    if (!evident) {
      failures.push(`${id}: expected red-with-reason (or waived/green), got ${status}`);
    }
  }
  for (const id of expectGreen) {
    const status = statuses[id];
    if (status !== 'green' && !status.startsWith('green-subset(')) {
      failures.push(`${id}: expected green, got ${status}`);
    }
  }
  return {
    statuses,
    failures,
    untrusted,
    pass: untrusted.length === 0 && failures.length === 0,
    matrixMerge: {
      cells: matrixCells.length,
      reports: mergedCells.reports,
      conflicts: mergedCells.conflicts,
    },
  };
}

/** CLI arguments: `--steps` (repeatable), `--matrix` (repeatable), `--expect-green`, `--package`, `--waivers`, `--map`. */
export function parseUMapArgs(argv) {
  const out = { steps: [], matrices: [], expectGreen: [], package: null, waivers: null, map: null };
  const valueOf = (index, flag) => {
    const arg = argv[index];
    const prefix = `--${flag}=`;
    if (arg.startsWith(prefix)) return { value: arg.slice(prefix.length), skip: 0 };
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) throw new Error(`--${flag} needs a value`);
    return { value: next, skip: 1 };
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--') continue;
    const flag = /^--([a-z-]+)/.exec(arg)?.[1];
    if (flag === undefined) throw new Error(`unexpected argument ${JSON.stringify(arg)}`);
    if (!['steps', 'matrix', 'expect-green', 'package', 'waivers', 'map'].includes(flag)) {
      throw new Error(`unknown flag --${flag}`);
    }
    const { value, skip } = valueOf(index, flag);
    index += skip;
    if (flag === 'steps') out.steps.push(value);
    else if (flag === 'matrix') out.matrices.push(value);
    else if (flag === 'expect-green') {
      out.expectGreen.push(
        ...value
          .split(',')
          .map((id) => id.trim())
          .filter((id) => id !== ''),
      );
    } else if (flag === 'package') {
      if (!/^U\d+$/.test(value)) throw new Error(`--package must look like U1, got ${value}`);
      out.package = value;
    } else if (flag === 'waivers') out.waivers = value;
    else out.map = value;
  }
  // The gate artifact requires at least one measurement source (an empty call does not silently say "passed").
  if (out.steps.length === 0 && out.matrices.length === 0) {
    throw new Error('give at least one --steps <summary.json> or --matrix <report.json>');
  }
  return out;
}

/** The CLI main body (only when run directly). */
function uMain(argv) {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const args = parseUMapArgs(argv);
  const mapFile = args.map ?? path.join(scriptDir, 'u-map.json');
  const waiversFile = args.waivers ?? path.join(scriptDir, 'waivers.json');
  const map = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
  const waivers = loadWaivers(waiversFile);
  const loadedSteps = args.steps.map((file) => ({
    file,
    data: JSON.parse(fs.readFileSync(file, 'utf8')),
  }));
  const loadedMatrices = args.matrices.map((file) => ({
    file,
    data: JSON.parse(fs.readFileSync(file, 'utf8')),
  }));
  // An untrustworthy artifact (mock/quick/partial) NEVER enters the gate evaluation; exit 2 = "no evidence", 1 = the gate dropped.
  const untrusted = [
    ...loadedSteps.map((artifact) => ({
      file: artifact.file,
      reason: artifactTrust('steps', artifact.data),
    })),
    ...loadedMatrices.map((artifact) => ({
      file: artifact.file,
      reason: artifactTrust('matrix', artifact.data),
    })),
  ].filter((entry) => entry.reason !== null);
  if (untrusted.length > 0) {
    for (const entry of untrusted) {
      console.log(`UNTRUSTED ARTIFACT: ${entry.file} ${entry.reason}`);
    }
    return 2;
  }
  const { statuses, failures, pass, matrixMerge } = combinedGate({
    map,
    stepSummaries: loadedSteps.map((artifact) => artifact.data),
    matrixReports: loadedMatrices.map((artifact) => artifact.data),
    waivers,
    package: args.package,
    expectGreen: args.expectGreen,
  });
  console.log('| id | status |');
  console.log('| --- | --- |');
  for (const [id, status] of Object.entries(statuses)) {
    console.log(`| ${id} | ${status} |`);
  }
  // No silent merge: however many reports the same cell appears in, the last report's cell applies.
  if (args.matrices.length > 0) {
    console.log(
      `matrix cells: ${matrixMerge.cells} from ${matrixMerge.reports} report(s), ` +
        `${matrixMerge.conflicts} conflict(s) (last report wins)`,
    );
  }
  if (pass) {
    console.log(
      `gate: PASS (${Object.keys(statuses).filter((key) => /^U\d+$/.test(key)).length} U ids have evidence: red-with-reason, waived, green or green-subset)`,
    );
  } else {
    console.log(`gate: FAIL (${failures.length} failure(s))`);
    for (const failure of failures) console.log(`  - ${failure}`);
  }
  return pass ? 0 : 1;
}

const MODULE_PATH = fileURLToPath(import.meta.url);
const ENTRY_PATH = typeof process.argv[1] === 'string' ? path.resolve(process.argv[1]) : '';
const invokedDirectly =
  ENTRY_PATH !== '' &&
  (ENTRY_PATH === MODULE_PATH ||
    (process.platform === 'win32' && ENTRY_PATH.toLowerCase() === MODULE_PATH.toLowerCase()));

if (invokedDirectly) {
  try {
    process.exitCode = uMain(process.argv.slice(2));
  } catch (error) {
    console.error(`u-status: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
