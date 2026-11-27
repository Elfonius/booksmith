// The status map and engine: signature matching, state not established, waiver, package filter, combined gate and report.
// Dependency-free: no browser, exe or npm package is needed (only node built-ins + relative modules).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { reportMarkdown, RULE_IDS, RULE_SIGNATURES, summarizeCells } from './matrix.mjs';
import { GEOMETRIES, THEMES } from '../lib/shots.mjs';
import { loadSteps } from './registry.mjs';
import { loadViews } from './view-registry.mjs';
import {
  artifactTrust,
  cellInScope,
  combinedGate,
  mergeStepResults,
  requiredRulesFromUMap,
  signatureMatches,
  uStatus,
  validateWaivers,
} from './u-status.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const MAP_FILE = path.join(HERE, 'u-map.json');
const STEPS_DIR = path.join(HERE, 'steps');
const VIEWS_DIR = path.join(HERE, 'views');
const U_MAP = JSON.parse(fs.readFileSync(MAP_FILE, 'utf8'));
const STEP_SINCE = JSON.parse(fs.readFileSync(path.join(HERE, 'step-since.json'), 'utf8'));

const U_IDS = Array.from({ length: 19 }, (_, index) => `U${index + 1}`);
const S_IDS = Array.from({ length: 10 }, (_, index) => `S${index + 4}`);

/** A single-rule cell summary (the real-matrix `results[]` form). */
function cell(view, check, { examined = 1, findings = [], ...rest } = {}) {
  return {
    name: `${view}-smithy-night-en-100`,
    view,
    theme: 'smithy-night',
    lang: 'en',
    pct: 100,
    findings,
    rules: { [check]: { examined, findings: findings.length } },
    unmeasured: [],
    checks: { ok: findings.length === 0, failures: [] },
    ...rest,
  };
}

/** A single-rule, single-cell synthetic map. */
function oneViewMap() {
  return {
    U1: {
      matrix: [
        {
          view: 'reader-no-selection',
          check: 'click-has-effect',
          minExamined: 1,
          expectSignatures: ['click-has-effect.native-disabled-control'],
        },
      ],
      steps: [],
    },
  };
}

const finding = (check, signature) => ({ check, selector: 'button.x', detail: 'd', signature });

/** A trustworthy real-smoke summary (target exe, quick false, a full run). */
const trustedSummary = (steps) => ({ target: 'exe', quick: false, partial: false, steps });
/** A trustworthy real-matrix report (target exe, quick false, a full run). */
const trustedReport = (cells) => ({ target: 'exe', quick: false, partial: false, cells });

// ---------------------------------------------------------------- signature matching

test('signatureMatches: exact, family prefix, and negative cases', () => {
  assert.equal(signatureMatches('53.parity-missing', '53.parity-missing'), true);
  assert.equal(
    signatureMatches('53.parity-missing:zin,zout,amb,focus,look', '53.parity-missing'),
    true,
  );
  assert.equal(signatureMatches('53.parity-missing-extra', '53.parity-missing'), false);
  assert.equal(signatureMatches('53.parity-missing:x', '53.parity'), false);
  assert.equal(signatureMatches('54.no-zoom', '53.parity-missing'), false);
  assert.equal(signatureMatches('', '53.parity-missing'), false);
  assert.equal(signatureMatches('53.parity-missing', ''), false);
});

test('a finding with the mapped signature is red', () => {
  const status = uStatus(oneViewMap(), {
    matrixCells: [
      cell('reader-no-selection', 'click-has-effect', {
        findings: [finding('click-has-effect', 'click-has-effect.native-disabled-control')],
      }),
    ],
  });
  assert.equal(status.U1, 'red');
});

test('a finding with a different signature is red-wrong-reason (the gate does not pass)', () => {
  const status = uStatus(oneViewMap(), {
    matrixCells: [
      cell('reader-no-selection', 'click-has-effect', {
        findings: [finding('click-has-effect', 'click-has-effect.inert-click')],
      }),
    ],
  });
  assert.equal(status.U1, 'red-wrong-reason');
});

test('F1: any signature in expectSignatures counts as the intended reason', () => {
  const map = {
    U11: {
      matrix: [],
      steps: [{ id: '57', expectSignatures: ['57.esc-noop', '57.focus-not-in-menu'] }],
    },
  };
  for (const signature of ['57.esc-noop', '57.focus-not-in-menu']) {
    const status = uStatus(map, { stepResults: [{ id: '57', pass: false, signature }] });
    assert.equal(status.U11, 'red', signature);
  }
  const other = uStatus(map, {
    stepResults: [{ id: '57', pass: false, signature: '57.arrow-nav' }],
  });
  assert.equal(other.U11, 'red-wrong-reason');
});

test('F6: a mapped finding with no expected signature is red-wrong-reason, never green', () => {
  const map = {
    U1: { matrix: [{ view: 'v', check: 'click-has-effect', minExamined: 1 }], steps: [] },
  };
  const status = uStatus(map, {
    matrixCells: [
      cell('v', 'click-has-effect', {
        findings: [finding('click-has-effect', 'click-has-effect.inert-click')],
      }),
    ],
  });
  assert.equal(status.U1, 'red-wrong-reason');
});

test('an unmeasured cell examined 0 is unmeasured even when another claim is green', () => {
  const map = {
    U1: {
      matrix: [{ view: 'v', check: 'page-theme', minExamined: 1, expectSignatures: ['x.y'] }],
      steps: [{ id: '51', expectSignatures: ['51.close-blank'] }],
    },
  };
  const status = uStatus(map, {
    matrixCells: [cell('v', 'page-theme', { examined: 0 })],
    stepResults: [{ id: '51', pass: true }],
  });
  assert.equal(status.U1, 'unmeasured');
});

test('a rule listed as unmeasured in the cell is unmeasured even when examined >= minExamined', () => {
  const map = {
    U1: {
      matrix: [
        {
          view: 'v',
          check: 'page-theme',
          minExamined: 1,
          expectSignatures: ['page-theme.margin-mismatch'],
        },
      ],
      steps: [],
    },
  };
  const status = uStatus(map, {
    matrixCells: [cell('v', 'page-theme', { examined: 5, unmeasured: ['page-theme'] })],
  });
  assert.equal(status.U1, 'unmeasured');
});

test('clean measured cells and passing steps yield green', () => {
  const map = {
    U5: {
      matrix: [
        {
          view: 'v',
          check: 'page-theme',
          minExamined: 1,
          expectSignatures: ['page-theme.margin-mismatch'],
        },
      ],
      steps: [{ id: '55a', expectSignatures: ['55a.native-select'] }],
    },
  };
  const status = uStatus(map, {
    matrixCells: [cell('v', 'page-theme', { examined: 2 })],
    stepResults: [{ id: '55a', pass: true }],
  });
  assert.equal(status.U5, 'green');
});

// ---------------------------------------------------------------- state not established

test('a state-not-established cell is unmeasured even when a finding carries the expected signature', () => {
  const status = uStatus(oneViewMap(), {
    matrixCells: [
      cell('reader-no-selection', 'click-has-effect', {
        findings: [finding('click-has-effect', 'click-has-effect.native-disabled-control')],
        stateNotEstablished: 'the reader never showed a selection bar',
      }),
    ],
  });
  assert.equal(status.U1, 'unmeasured');
});

test('a state-not-established marker in unmeasured (prefix) is honoured too', () => {
  const status = uStatus(oneViewMap(), {
    matrixCells: [
      cell('reader-no-selection', 'click-has-effect', {
        findings: [finding('click-has-effect', 'click-has-effect.native-disabled-control')],
        unmeasured: ['stateNotEstablished: note box never opened'],
      }),
    ],
  });
  assert.equal(status.U1, 'unmeasured');
});

test('known findings on a state-not-established cell remain unmeasured (known cannot mask it)', () => {
  const status = uStatus(oneViewMap(), {
    matrixCells: [
      cell('reader-no-selection', 'click-has-effect', {
        status: 'known',
        findings: [finding('click-has-effect', 'click-has-effect.native-disabled-control')],
        knownFindings: [{ bug: 'F1', why: 'known' }],
        newFindings: [],
        stateNotEstablished: 'the reader never showed a selection bar',
      }),
    ],
  });
  assert.equal(status.U1, 'unmeasured');
});

// ---------------------------------------------------------------- known findings are visible

test('F5: a known finding with the expected signature is red (the known entry IS the defect)', () => {
  const status = uStatus(oneViewMap(), {
    matrixCells: [
      cell('reader-no-selection', 'click-has-effect', {
        status: 'known',
        findings: [finding('click-has-effect', 'click-has-effect.native-disabled-control')],
        knownFindings: [{ bug: 'F1', why: 'known' }],
        newFindings: [],
      }),
    ],
  });
  assert.equal(status.U1, 'red');
});

test('F5: a known cell whose finding carries another signature is not green', () => {
  const status = uStatus(oneViewMap(), {
    matrixCells: [
      cell('reader-no-selection', 'click-has-effect', {
        status: 'known',
        findings: [finding('click-has-effect', 'click-has-effect.inert-click')],
        knownFindings: [{ bug: 'F1', why: 'known' }],
        newFindings: [],
      }),
    ],
  });
  assert.equal(status.U1, 'red-wrong-reason');
});

// ---------------------------------------------------------------- steps, SKIP, waiver

test('a skipped step is unmeasured, never green', () => {
  const map = {
    U10: { matrix: [], steps: [{ id: '60', expectSignatures: ['60.art-visible-quarter'] }] },
  };
  const status = uStatus(map, {
    stepResults: [{ id: '60', pass: false, skipped: true, reason: 'requires empty library' }],
  });
  assert.equal(status.U10, 'unmeasured');
});

test('a failing step with the right signature is red', () => {
  const map = { U3: { matrix: [], steps: [{ id: '51', expectSignatures: ['51.close-blank'] }] } };
  const status = uStatus(map, {
    stepResults: [{ id: '51', pass: false, signature: '51.close-blank' }],
  });
  assert.equal(status.U3, 'red');
});

test('a failure with a different step signature is red-wrong-reason', () => {
  const map = { U3: { matrix: [], steps: [{ id: '51', expectSignatures: ['51.close-blank'] }] } };
  const status = uStatus(map, {
    stepResults: [{ id: '51', pass: false, signature: '51.search-open' }],
  });
  assert.equal(status.U3, 'red-wrong-reason');
});

test('a signature with a detail suffix still matches its claim signature', () => {
  const map = {
    U2: { matrix: [], steps: [{ id: '53', expectSignatures: ['53.parity-missing'] }] },
  };
  const status = uStatus(map, {
    stepResults: [{ id: '53', pass: false, signature: '53.parity-missing:zin,zout,amb,focus' }],
  });
  assert.equal(status.U2, 'red');
});

test('waiver_requires_by_orchestrator: a waiver signed by anyone else is invalid', () => {
  const audit = validateWaivers([
    { id: '54.os-wheel', reason: 'no OS input', until: '2099-01-01', by: 'agent' },
  ]);
  assert.equal(audit.valid.length, 0);
  assert.equal(audit.invalid.length, 1);
  assert.match(audit.invalid[0].why, /orchestrator/);
});

test('expired_waiver_is_fail: an expired waiver never opens the gate', () => {
  const map = { U4: { matrix: [], steps: [{ id: '54', expectSignatures: ['54.no-zoom'] }] } };
  const status = uStatus(map, {
    stepResults: [{ id: '54', pass: false, skipped: true, reason: 'OS input unavailable' }],
    waivers: [{ id: '54', reason: 'no OS input', until: '2000-01-01', by: 'orchestrator' }],
    now: Date.parse('2026-11-05T12:00:00Z'),
  });
  assert.equal(status.U4, 'red-wrong-reason');
});

test('F9: an invalid/expired waiver fails the identity even when its step PASSED', () => {
  const map = { U3: { matrix: [], steps: [{ id: '51', expectSignatures: ['51.close-blank'] }] } };
  const status = uStatus(map, {
    stepResults: [{ id: '51', pass: true }],
    waivers: [{ id: '51', reason: 'r', until: '2000-01-01', by: 'orchestrator' }],
    now: Date.parse('2026-11-05T12:00:00Z'),
  });
  assert.equal(status.U3, 'red-wrong-reason');
});

test('waived_step_never_green: a valid waiver yields waived(<claim>), never green', () => {
  const map = { U4: { matrix: [], steps: [{ id: '54', expectSignatures: ['54.no-zoom'] }] } };
  const status = uStatus(map, {
    stepResults: [
      {
        id: '54',
        pass: true,
        skipped: true,
        reason: 'OS input unavailable',
        claims: [
          { signature: '54.cdp-wheel', ok: true },
          { signature: '54.os-wheel', ok: true, skipped: true },
        ],
      },
    ],
    waivers: [
      { id: '54.os-wheel', reason: 'no OS input', until: '2099-01-01', by: 'orchestrator' },
    ],
  });
  assert.equal(status.U4, 'waived(54.os-wheel)');
});

test('a waiver on a step id reports waived(<step id>)', () => {
  const map = {
    U10: { matrix: [], steps: [{ id: '60', expectSignatures: ['60.art-visible-quarter'] }] },
  };
  const status = uStatus(map, {
    stepResults: [{ id: '60', pass: false, skipped: true, reason: 'empty library needed' }],
    waivers: [{ id: '60', reason: 'empty pass not run', until: '2099-01-01', by: 'orchestrator' }],
  });
  assert.equal(status.U10, 'waived(60)');
});

test('a waiver cannot mask a red failure of another claim in the same identity', () => {
  const map = { U4: { matrix: [], steps: [{ id: '54', expectSignatures: ['54.no-zoom'] }] } };
  const status = uStatus(map, {
    stepResults: [
      {
        id: '54',
        pass: false,
        signature: '54.no-zoom',
        claims: [
          { signature: '54.no-zoom', ok: false },
          { signature: '54.os-wheel', ok: true, skipped: true },
        ],
      },
    ],
    waivers: [
      { id: '54.os-wheel', reason: 'no OS input', until: '2099-01-01', by: 'orchestrator' },
    ],
  });
  assert.equal(status.U4, 'red');
});

// ---------------------------------------------------------------- package and quick

test('since_filter_yields_green_subset: claims later than the package are not due', () => {
  const map = {
    U5: {
      matrix: [],
      steps: [
        { id: '55a', expectSignatures: ['55a.native-select'], since: 'U1' },
        { id: '55b', expectSignatures: ['55b.list-not-reachable'], since: 'U2' },
      ],
    },
  };
  const status = uStatus(map, {
    stepResults: [{ id: '55a', pass: true }],
    package: 'U1',
  });
  assert.equal(status.U5, 'green-subset(U1)');
});

test('a package run with an unmeasured due claim is unmeasured, not green-subset', () => {
  const map = {
    U5: {
      matrix: [],
      steps: [
        { id: '55a', expectSignatures: ['55a.native-select'], since: 'U1' },
        { id: '55b', expectSignatures: ['55b.list-not-reachable'], since: 'U2' },
      ],
    },
  };
  const status = uStatus(map, {
    stepResults: [{ id: '55a', pass: false, skipped: true }],
    package: 'U1',
  });
  assert.equal(status.U5, 'unmeasured');
});

test('F4: U2 is green-subset(U1) at the U1 package gate (matrix claims are U2, step is U1)', () => {
  const cells = [
    cell('reader-no-selection', 'toolbar-parity', { examined: 2 }),
    cell('reader-search-open', 'toolbar-parity', { examined: 2 }),
  ];
  const packageU1 = uStatus(U_MAP, {
    matrixCells: cells,
    stepResults: [{ id: '53', pass: true }],
    package: 'U1',
  });
  assert.equal(packageU1.U2, 'green-subset(U1)');
  // In package U2 the matrix claims are due too: if the cells are clean a full green.
  const packageU2 = uStatus(U_MAP, {
    matrixCells: cells,
    stepResults: [{ id: '53', pass: true }],
    package: 'U2',
  });
  assert.equal(packageU2.U2, 'green');
});

test('--quick can never yield green (partial at most)', () => {
  const map = {
    U18: {
      matrix: [
        {
          view: 'v',
          check: 'truth-text',
          minExamined: 1,
          expectSignatures: ['truth-text.last-read-without-data'],
        },
      ],
      steps: [{ id: '61', expectSignatures: ['61.last-read-fresh'] }],
    },
  };
  const status = uStatus(map, {
    matrixCells: [cell('v', 'truth-text', { examined: 1 })],
    stepResults: [{ id: '61', pass: true }],
    quick: true,
  });
  assert.equal(status.U18, 'partial');
});

test('--quick keeps a matching red (the negative control needs it)', () => {
  const map = {
    U18: {
      matrix: [
        {
          view: 'v',
          check: 'truth-text',
          minExamined: 1,
          expectSignatures: ['truth-text.last-read-without-data'],
        },
      ],
      steps: [],
    },
  };
  const status = uStatus(map, {
    matrixCells: [
      cell('v', 'truth-text', {
        findings: [finding('truth-text', 'truth-text.last-read-without-data')],
      }),
    ],
    quick: true,
  });
  assert.equal(status.U18, 'red');
});

// ---------------------------------------------------------------- minExamined wiring

test('F7: requiredRulesFromUMap carries u-map minExamined and merges the fixed base with max', () => {
  const required = requiredRulesFromUMap(U_MAP, 'reader-search-open', {
    base: { 'toolbar-parity': 1, 'blank-control': 1 },
  });
  assert.equal(required['blank-control'], 3);
  assert.equal(required['rect-overlap'], 1);
  assert.equal(required['toolbar-parity'], 1);
  // Package U1: U2's toolbar-parity matrix claims (since U2) are not required.
  const packageU1 = requiredRulesFromUMap(U_MAP, 'reader-no-selection', { package: 'U1' });
  assert.equal(packageU1['toolbar-parity'], undefined);
  const packageU2 = requiredRulesFromUMap(U_MAP, 'reader-no-selection', { package: 'U2' });
  assert.equal(packageU2['toolbar-parity'], 1);
});

// ---------------------------------------------------------------- aliases and aggregates

test('S aliases resolve to their U identities and S13 aggregates U1-U19', () => {
  const green = {};
  for (const id of U_IDS) green[id] = { matrix: [], steps: [{ id }] };
  const status = uStatus(
    {
      ...green,
      S4: { alias: ['U1', 'U2'] },
      S5: { alias: ['U3', 'U14'] },
      S13: { aggregate: true },
    },
    { stepResults: U_IDS.map((id) => ({ id, pass: true })) },
  );
  assert.equal(status.S4, 'green');
  assert.equal(status.S5, 'green');
  assert.equal(status.S13, 'green');
});

test('an alias propagates a red target', () => {
  const map = {
    U3: { matrix: [], steps: [{ id: '51', expectSignatures: ['51.close-blank'] }] },
    S5: { alias: 'U3' },
  };
  const status = uStatus(map, {
    stepResults: [{ id: '51', pass: false, signature: '51.close-blank' }],
  });
  assert.equal(status.S5, 'red');
});

test('F2: S5 covers U3 AND U14 (U14 red makes S5 red)', () => {
  const map = {
    U3: { matrix: [], steps: [{ id: '51', expectSignatures: ['51.close-blank'] }] },
    U14: {
      matrix: [
        {
          view: 'reader-search-open',
          check: 'rect-overlap',
          minExamined: 1,
          expectSignatures: ['rect-overlap.covered'],
        },
      ],
      steps: [],
    },
    S5: { alias: ['U3', 'U14'] },
  };
  const status = uStatus(map, {
    stepResults: [{ id: '51', pass: true }],
    matrixCells: [
      cell('reader-search-open', 'rect-overlap', {
        findings: [finding('rect-overlap', 'rect-overlap.covered')],
      }),
    ],
  });
  assert.equal(status.U3, 'green');
  assert.equal(status.U14, 'red');
  assert.equal(status.S5, 'red');
});

test('S13 is red when any mapped U is red/red-wrong-reason and unmeasured otherwise', () => {
  const map = {
    U1: { matrix: [], steps: [{ id: '51', expectSignatures: ['51.close-blank'] }] },
    U2: { matrix: [], steps: [{ id: '52', expectSignatures: ['52.note-inert'] }] },
    S13: { aggregate: true },
  };
  const red = uStatus(map, {
    stepResults: [{ id: '51', pass: false, signature: '51.close-blank' }],
  });
  assert.equal(red.S13, 'red');
  const wrong = uStatus(map, {
    stepResults: [
      { id: '51', pass: false, signature: '51.close-blank' },
      { id: '52', pass: false, signature: '52.save-toast' },
    ],
  });
  assert.equal(wrong.S13, 'red');
  const missing = uStatus(map, { stepResults: [{ id: '51', pass: true }] });
  assert.equal(missing.S13, 'unmeasured');
  const waived = uStatus(map, {
    stepResults: [
      { id: '51', pass: true },
      { id: '52', pass: false, skipped: true, reason: 'skipped' },
    ],
    waivers: [{ id: '52', reason: 'r', until: '2099-01-01', by: 'orchestrator' }],
  });
  assert.equal(waived.U2, 'waived(52)');
  assert.equal(waived.S13, 'unmeasured');
});

test('S13 own claim: a green aggregate with a failing step 63 is red; skipped 63 is unmeasured', () => {
  const map = {};
  for (const id of U_IDS) map[id] = { matrix: [], steps: [{ id }] };
  map.S13 = {
    aggregate: true,
    steps: [{ id: '63', expectSignatures: ['63.toolbar-never-hides'] }],
  };
  const greenMembers = U_IDS.map((id) => ({ id, pass: true }));
  const red = uStatus(map, {
    stepResults: [...greenMembers, { id: '63', pass: false, signature: '63.toolbar-never-hides' }],
  });
  assert.equal(red.S13, 'red');
  const green = uStatus(map, {
    stepResults: [...greenMembers, { id: '63', pass: true }],
  });
  assert.equal(green.S13, 'green');
  const skipped = uStatus(map, {
    stepResults: [...greenMembers, { id: '63', pass: false, skipped: true, reason: 'skipped' }],
  });
  assert.equal(skipped.S13, 'unmeasured');
});

test('S13 aggregates a red member and an alias of a green-subset identity is never plain green', () => {
  const map = {
    U5: {
      matrix: [],
      steps: [
        { id: '55a', since: 'U1' },
        { id: '55b', since: 'U2' },
      ],
    },
    S7: { alias: 'U5' },
    S13: { aggregate: true },
  };
  const status = uStatus(map, { stepResults: [{ id: '55a', pass: true }], package: 'U1' });
  assert.equal(status.U5, 'green-subset(U1)');
  assert.equal(status.S7, 'green-subset(U1)');
  assert.equal(status.S13, 'green-subset(U1)');
  const red = uStatus(map, {
    stepResults: [{ id: '55a', pass: false, signature: 'nope' }],
    package: 'U1',
  });
  assert.equal(red.S7, 'red-wrong-reason');
  assert.equal(red.S13, 'red');
});

// ---------------------------------------------------------------- the combined gate

/** Fixtures that produce 19/19 red from the real map: the steps are split into two summaries, the matrix cells into a single report. */
function fullRedFixtures(map) {
  const byStepId = new Map();
  const cells = [];
  for (const entry of Object.values(map)) {
    if (entry.alias !== undefined) continue;
    for (const claim of entry.matrix ?? []) {
      cells.push(
        cell(claim.view, claim.check, {
          examined: claim.minExamined ?? 1,
          // Cell scope (themes/langs/geoms/pcts) must match in the fixture too; otherwise the claim becomes unmeasured.
          ...(Array.isArray(claim.themes) ? { theme: claim.themes[0] } : {}),
          ...(Array.isArray(claim.langs) ? { lang: claim.langs[0] } : {}),
          ...(Array.isArray(claim.geoms) ? { geom: claim.geoms[0] } : {}),
          ...(Array.isArray(claim.pcts) ? { pct: claim.pcts[0] } : {}),
          findings: (claim.expectSignatures ?? [])
            .slice(0, 1)
            .map((signature) => finding(claim.check, signature)),
        }),
      );
    }
    for (const claim of entry.steps ?? []) {
      const record = byStepId.get(claim.id) ?? { id: claim.id, pass: false, claims: [] };
      for (const signature of (claim.expectSignatures ?? []).slice(0, 1)) {
        if (!record.claims.some((existing) => existing.signature === signature)) {
          record.claims.push({ signature, ok: false });
        }
      }
      byStepId.set(claim.id, record);
    }
  }
  const steps = [...byStepId.values()].map((record) => ({
    ...record,
    signature: record.claims[0]?.signature ?? null,
  }));
  const half = Math.ceil(steps.length / 2);
  return {
    stepSummaries: [trustedSummary(steps.slice(0, half)), trustedSummary(steps.slice(half))],
    matrixReports: [trustedReport(cells)],
  };
}

test('F3: combinedGate merges both smoke passes + matrix and passes on 19/19 red', () => {
  const fixtures = fullRedFixtures(U_MAP);
  const gate = combinedGate({ map: U_MAP, ...fixtures });
  for (const id of U_IDS) assert.equal(gate.statuses[id], 'red', id);
  assert.deepEqual(gate.failures, []);
  assert.equal(gate.pass, true);
});

test('F3: combinedGate fails when one smoke pass is missing (identity unmeasured)', () => {
  const fixtures = fullRedFixtures(U_MAP);
  const gate = combinedGate({
    map: U_MAP,
    stepSummaries: fixtures.stepSummaries.slice(0, 1),
    matrixReports: fixtures.matrixReports,
  });
  assert.equal(gate.pass, false);
  assert.ok(gate.failures.some((failure) => failure.includes('expected red-with-reason')));
});

test('F3: combinedGate requires expectGreen ids to be green', () => {
  const map = {
    U1: { matrix: [], steps: [{ id: '51', expectSignatures: ['51.close-blank'] }] },
    U18: { matrix: [], steps: [{ id: '61', expectSignatures: ['61.last-read-fresh'] }] },
  };
  const ok = combinedGate({
    map,
    stepSummaries: [
      trustedSummary([
        { id: '51', pass: false, signature: '51.close-blank' },
        { id: '61', pass: true },
      ]),
    ],
    expectGreen: ['U18'],
  });
  assert.equal(ok.pass, true);
  const bad = combinedGate({
    map,
    stepSummaries: [
      trustedSummary([
        { id: '51', pass: false, signature: '51.close-blank' },
        { id: '61', pass: false, signature: '61.last-read-fresh' },
      ]),
    ],
    expectGreen: ['U18'],
  });
  assert.equal(bad.pass, false);
});

test('F3 package gate: green and green-subset are evidence for non-expectGreen ids, unmeasured is not', () => {
  const map = {
    U2: {
      matrix: [],
      steps: [
        { id: '53', since: 'U1' },
        { id: '53b', since: 'U2' },
      ],
    },
    U7: { matrix: [], steps: [{ id: 'x', expectSignatures: ['x.y'] }] },
  };
  const gate = combinedGate({
    map,
    package: 'U1',
    stepSummaries: [trustedSummary([{ id: '53', pass: true }])],
  });
  assert.equal(gate.statuses.U2, 'green-subset(U1)');
  assert.equal(gate.statuses.U7, 'unmeasured');
  assert.equal(gate.pass, false);
  assert.ok(!gate.failures.some((failure) => failure.startsWith('U2:')));
  assert.ok(gate.failures.some((failure) => failure.startsWith('U7:')));
  // A fully green id is evidence too: it does not drop as "expected red".
  const green = combinedGate({
    map: { U2: { matrix: [], steps: [{ id: '53' }] } },
    stepSummaries: [trustedSummary([{ id: '53', pass: true }])],
  });
  assert.equal(green.statuses.U2, 'green');
  assert.equal(green.pass, true);
});

test('mergeStepResults prefers a non-skipped record over a skipped one', () => {
  const merged = mergeStepResults([
    { steps: [{ id: '60', pass: false, skipped: true, reason: 'seeded run' }] },
    { steps: [{ id: '60', pass: false, signature: '60.art-visible-quarter' }] },
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].signature, '60.art-visible-quarter');
});

// ---------------------------------------------------------------- per-cell merge (the last report wins)

const redClickCell = () =>
  cell('reader-no-selection', 'click-has-effect', {
    findings: [finding('click-has-effect', 'click-has-effect.native-disabled-control')],
  });
const greenClickCell = () => cell('reader-no-selection', 'click-has-effect');

test('U-merge: conflicting reports resolve per cell; the last report wins in both directions', () => {
  const map = oneViewMap();
  // Old red + fresh green -> green (an old record cannot shadow the fresh one).
  const freshGreen = combinedGate({
    map,
    matrixReports: [trustedReport([redClickCell()]), trustedReport([greenClickCell()])],
  });
  assert.equal(freshGreen.statuses.U1, 'green');
  assert.deepEqual(freshGreen.matrixMerge, { cells: 1, reports: 2, conflicts: 1 });
  // The reverse: a fresh red overrides an old green.
  const freshRed = combinedGate({
    map,
    matrixReports: [trustedReport([greenClickCell()]), trustedReport([redClickCell()])],
  });
  assert.equal(freshRed.statuses.U1, 'red');
  assert.deepEqual(freshRed.matrixMerge, { cells: 1, reports: 2, conflicts: 1 });
});

test('U-merge: disjoint cells from two reports are all kept and counted', () => {
  const map = {
    U1: {
      matrix: [
        {
          view: 'reader-no-selection',
          check: 'click-has-effect',
          minExamined: 1,
          expectSignatures: ['click-has-effect.native-disabled-control'],
        },
      ],
      steps: [],
    },
    U17: {
      matrix: [
        {
          view: 'reader-page-note',
          check: 'blank-control',
          minExamined: 2,
          expectSignatures: ['blank-control.empty-glyph'],
        },
      ],
      steps: [],
    },
  };
  const gate = combinedGate({
    map,
    matrixReports: [
      trustedReport([redClickCell()]),
      trustedReport([
        cell('reader-page-note', 'blank-control', {
          examined: 2,
          findings: [finding('blank-control', 'blank-control.empty-glyph')],
        }),
      ]),
    ],
  });
  assert.equal(gate.statuses.U1, 'red');
  assert.equal(gate.statuses.U17, 'red');
  assert.deepEqual(gate.matrixMerge, { cells: 2, reports: 2, conflicts: 0 });
  assert.equal(gate.pass, true);
});

test('U-merge: a single report behaves exactly like a direct uStatus call', () => {
  const map = oneViewMap();
  const direct = uStatus(map, { matrixCells: [redClickCell()] });
  const gate = combinedGate({ map, matrixReports: [trustedReport([redClickCell()])] });
  assert.equal(gate.statuses.U1, direct.U1);
  assert.deepEqual(gate.matrixMerge, { cells: 1, reports: 1, conflicts: 0 });
});

test('U-merge CLI: the merged cell count is printed, the last report wins', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-u-merge-'));
  try {
    const mapFile = path.join(dir, 'map.json');
    fs.writeFileSync(mapFile, JSON.stringify(oneViewMap()));
    const redFile = path.join(dir, 'red.json');
    fs.writeFileSync(redFile, JSON.stringify(trustedReport([redClickCell()])));
    const greenFile = path.join(dir, 'green.json');
    fs.writeFileSync(greenFile, JSON.stringify(trustedReport([greenClickCell()])));
    const stdout = execFileSync(
      process.execPath,
      [
        MAP_FILE.replace('u-map.json', 'u-status.mjs'),
        '--map',
        mapFile,
        '--matrix',
        redFile,
        '--matrix',
        greenFile,
      ],
      { encoding: 'utf8' },
    );
    assert.match(
      stdout,
      /matrix cells: 1 from 2 report\(s\), 1 conflict\(s\) \(last report wins\)/,
    );
    assert.match(stdout, /\| U1 \| green \|/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- id-level waiver (second-package claims, first-package gate)

test('U1 package: the U2 identities U4/U6/U8/U9/U13 are waived and the combined gate passes', () => {
  const waivers = JSON.parse(fs.readFileSync(path.join(HERE, 'waivers.json'), 'utf8'));
  const fixtures = fullRedFixtures(U_MAP);
  const gate = combinedGate({ map: U_MAP, ...fixtures, waivers, package: 'U1' });
  for (const id of ['U4', 'U6', 'U8', 'U9', 'U13']) {
    assert.equal(gate.statuses[id], `waived(${id})`, id);
  }
  assert.deepEqual(gate.failures, []);
  assert.equal(gate.pass, true);
});

test('an identity waiver never masks a red or wrong-reason identity', () => {
  const map = { U4: { matrix: [], steps: [{ id: '54', expectSignatures: ['54.no-zoom'] }] } };
  const waivers = [{ id: 'U4', reason: 'r', until: '2099-01-01', by: 'orchestrator' }];
  assert.equal(
    uStatus(map, {
      stepResults: [{ id: '54', pass: false, signature: '54.no-zoom' }],
      waivers,
    }).U4,
    'red',
  );
  assert.equal(
    uStatus(map, {
      stepResults: [{ id: '54', pass: false, signature: '54.other' }],
      waivers,
    }).U4,
    'red-wrong-reason',
  );
});

test('an expired identity waiver still fails the identity and the gate', () => {
  const map = {
    U4: { matrix: [], steps: [{ id: '54', expectSignatures: ['54.no-zoom'], since: 'U2' }] },
  };
  const waivers = [{ id: 'U4', reason: 'r', until: '2000-01-01', by: 'orchestrator' }];
  const now = Date.parse('2026-11-05T12:00:00Z');
  assert.equal(uStatus(map, { package: 'U1', waivers, now }).U4, 'red-wrong-reason');
  const gate = combinedGate({
    map,
    package: 'U1',
    stepSummaries: [trustedSummary([])],
    waivers,
    now,
  });
  assert.equal(gate.pass, false);
  assert.ok(gate.failures.some((failure) => failure.includes('invalid waiver')));
});

test('F3 CLI: repeated --steps + --matrix prints the table and exits 0 on 19/19 red', () => {
  const fixtures = fullRedFixtures(U_MAP);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-u-gate-'));
  try {
    const files = fixtures.stepSummaries.map((summary, index) => {
      const file = path.join(dir, `steps-${index}.json`);
      fs.writeFileSync(file, JSON.stringify(summary));
      return file;
    });
    const matrixFile = path.join(dir, 'report.json');
    fs.writeFileSync(matrixFile, JSON.stringify(fixtures.matrixReports[0]));
    const stdout = execFileSync(
      process.execPath,
      [
        MAP_FILE.replace('u-map.json', 'u-status.mjs'),
        ...files.flatMap((file) => ['--steps', file]),
        '--matrix',
        matrixFile,
      ],
      { encoding: 'utf8' },
    );
    assert.match(stdout, /\| U19 \| red \|/);
    assert.match(stdout, /gate: PASS/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('F3 CLI: an invalid waiver exits 1 even when every identity is red', () => {
  const fixtures = fullRedFixtures(U_MAP);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-u-gate-waiver-'));
  try {
    const stepsFile = path.join(dir, 'steps.json');
    fs.writeFileSync(
      stepsFile,
      JSON.stringify(trustedSummary(fixtures.stepSummaries.flatMap((s) => s.steps))),
    );
    const matrixFile = path.join(dir, 'report.json');
    fs.writeFileSync(matrixFile, JSON.stringify(trustedReport(fixtures.matrixReports[0].cells)));
    const waiversFile = path.join(dir, 'waivers.json');
    fs.writeFileSync(
      waiversFile,
      JSON.stringify([{ id: '51', reason: 'r', until: '2000-01-01', by: 'orchestrator' }]),
    );
    let status = 0;
    let stdout = '';
    try {
      execFileSync(
        process.execPath,
        [
          MAP_FILE.replace('u-map.json', 'u-status.mjs'),
          '--steps',
          stepsFile,
          '--matrix',
          matrixFile,
          '--waivers',
          waiversFile,
        ],
        { encoding: 'utf8' },
      );
    } catch (error) {
      status = error.status;
      stdout = error.stdout ?? '';
    }
    assert.equal(status, 1);
    assert.match(stdout, /gate: FAIL/);
    assert.match(stdout, /invalid waiver/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- artifact trustworthiness

test('N1: artifactTrust accepts a normal exe pair and rejects quick/partial/mock', () => {
  assert.equal(artifactTrust('steps', trustedSummary([])), null);
  assert.equal(artifactTrust('matrix', trustedReport([])), null);
  assert.equal(
    artifactTrust('matrix', { meta: { target: 'exe', args: { quick: false } }, cells: [] }),
    null,
  );
  assert.match(artifactTrust('steps', { ...trustedSummary([]), quick: true }), /quick/);
  assert.match(artifactTrust('steps', { ...trustedSummary([]), partial: true }), /partial/);
  assert.match(artifactTrust('steps', { ...trustedSummary([]), target: 'mock' }), /mock/);
  assert.match(artifactTrust('matrix', { ...trustedReport([]), quick: true }), /quick/);
  assert.match(artifactTrust('matrix', { ...trustedReport([]), partial: true }), /partial/);
  assert.match(artifactTrust('matrix', { ...trustedReport([]), target: 'mock' }), /mock/);
  assert.match(
    artifactTrust('matrix', { meta: { target: 'exe', args: { quick: true } }, cells: [] }),
    /quick/,
  );
});

test('N1: combinedGate rejects a quick smoke summary (never a gate pass)', () => {
  const fixtures = fullRedFixtures(U_MAP);
  const gate = combinedGate({
    map: U_MAP,
    stepSummaries: [{ ...fixtures.stepSummaries[0], quick: true }, fixtures.stepSummaries[1]],
    matrixReports: fixtures.matrixReports,
  });
  assert.equal(gate.pass, false);
  assert.equal(gate.untrusted.length, 1);
  assert.match(gate.untrusted[0].reason, /quick/);
});

test('N1: combinedGate rejects a mock or partial matrix report', () => {
  const fixtures = fullRedFixtures(U_MAP);
  const mock = combinedGate({
    map: U_MAP,
    stepSummaries: fixtures.stepSummaries,
    matrixReports: [{ ...fixtures.matrixReports[0], target: 'mock' }],
  });
  assert.equal(mock.pass, false);
  assert.match(mock.untrusted[0].reason, /mock/);
  const partial = combinedGate({
    map: U_MAP,
    stepSummaries: fixtures.stepSummaries,
    matrixReports: [{ ...fixtures.matrixReports[0], partial: true }],
  });
  assert.equal(partial.pass, false);
  assert.match(partial.untrusted[0].reason, /partial/);
});

test('N1 CLI: an untrusted artifact prints UNTRUSTED ARTIFACT and exits 2', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-u-gate-untrusted-'));
  try {
    const quickFile = path.join(dir, 'quick-summary.json');
    fs.writeFileSync(quickFile, JSON.stringify({ ...trustedSummary([]), quick: true }));
    let status = 0;
    let stdout = '';
    try {
      execFileSync(
        process.execPath,
        [MAP_FILE.replace('u-map.json', 'u-status.mjs'), '--steps', quickFile],
        { encoding: 'utf8' },
      );
    } catch (error) {
      status = error.status;
      stdout = error.stdout ?? '';
    }
    assert.equal(status, 2);
    assert.match(stdout, /UNTRUSTED ARTIFACT: .*quick/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- waiver scope and claim SKIP

test('N2: a waiver for a passing claim cannot mask a skipped claim of the same step', () => {
  const map = { U4: { matrix: [], steps: [{ id: '54', expectSignatures: ['54.no-zoom'] }] } };
  const record = {
    id: '54',
    pass: true,
    skipped: true,
    claims: [
      { signature: '54.cdp-wheel', ok: true },
      { signature: '54.os-wheel', ok: true, skipped: true },
    ],
  };
  const wrong = uStatus(map, {
    stepResults: [record],
    waivers: [{ id: '54.cdp-wheel', reason: 'r', until: '2099-01-01', by: 'orchestrator' }],
  });
  assert.equal(wrong.U4, 'unmeasured');
  const right = uStatus(map, {
    stepResults: [record],
    waivers: [{ id: '54.os-wheel', reason: 'r', until: '2099-01-01', by: 'orchestrator' }],
  });
  assert.equal(right.U4, 'waived(54.os-wheel)');
});

test('N2: a skipped step with one unwaived skipped claim stays unmeasured', () => {
  const map = { U4: { matrix: [], steps: [{ id: '54', expectSignatures: ['54.no-zoom'] }] } };
  const record = {
    id: '54',
    pass: true,
    skipped: true,
    claims: [
      { signature: '54.os-wheel', ok: true, skipped: true },
      { signature: '54.other', ok: true, skipped: true },
    ],
  };
  const status = uStatus(map, {
    stepResults: [record],
    waivers: [{ id: '54.os-wheel', reason: 'r', until: '2099-01-01', by: 'orchestrator' }],
  });
  assert.equal(status.U4, 'unmeasured');
});

test('N2: a waiver whose claim id does not exist for a running step is invalid (gate fails)', () => {
  const map = { U3: { matrix: [], steps: [{ id: '51', expectSignatures: ['51.close-blank'] }] } };
  const gate = combinedGate({
    map,
    stepSummaries: [
      trustedSummary([
        {
          id: '51',
          pass: false,
          signature: '51.close-blank',
          claims: [{ signature: '51.close-blank', ok: false }],
        },
      ]),
    ],
    waivers: [{ id: '51.nope', reason: 'r', until: '2099-01-01', by: 'orchestrator' }],
  });
  assert.equal(gate.pass, false);
  assert.ok(gate.failures.some((failure) => failure.includes('no claim 51.nope')));
});

test('N3: a claim-level SKIP in a passing step is unmeasured, never green (waived only with a real waiver)', () => {
  const map = { U4: { matrix: [], steps: [{ id: '54', expectSignatures: ['54.no-zoom'] }] } };
  const record = {
    id: '54',
    pass: true,
    claims: [{ signature: '54.no-zoom', ok: false, skipped: true }],
  };
  assert.equal(uStatus(map, { stepResults: [record] }).U4, 'unmeasured');
  assert.equal(
    uStatus(map, {
      stepResults: [record],
      waivers: [{ id: '54.no-zoom', reason: 'r', until: '2099-01-01', by: 'orchestrator' }],
    }).U4,
    'waived(54.no-zoom)',
  );
});

// ---------------------------------------------------------------- cell scope

test('US3 scope: out-of-scope cells are ignored, in-scope examined 0 stays unmeasured', () => {
  const map = {
    U19: {
      matrix: [
        {
          view: 'library-empty-wide',
          check: 'art-fill',
          minExamined: 1,
          expectSignatures: ['art-fill.gap'],
          themes: ['smithy-day', 'smithy-night'],
          geoms: ['fhd100'],
        },
      ],
      steps: [],
    },
  };
  const clean = uStatus(map, {
    matrixCells: [
      cell('library-empty-wide', 'art-fill', {
        theme: 'smithy-night',
        geom: 'fhd100',
        examined: 1,
      }),
      // Outside the scope: the minimal theme and the mid geometry; no column -> examined 0 but IGNORED.
      cell('library-empty-wide', 'art-fill', {
        theme: 'minimal-light',
        geom: 'fhd100',
        examined: 0,
      }),
      cell('library-empty-wide', 'art-fill', { theme: 'smithy-night', pct: 125, examined: 0 }),
    ],
  });
  assert.equal(clean.U19, 'green');
  // If a cell inside the scope has examined 0 it is unmeasured (never green).
  const gaps = uStatus(map, {
    matrixCells: [
      cell('library-empty-wide', 'art-fill', {
        theme: 'smithy-night',
        geom: 'fhd100',
        examined: 0,
      }),
      cell('library-empty-wide', 'art-fill', {
        theme: 'minimal-light',
        geom: 'fhd100',
        examined: 0,
      }),
    ],
  });
  assert.equal(gaps.U19, 'unmeasured');
  // If there is no cell inside the scope there is no measurement -> unmeasured.
  const none = uStatus(map, {
    matrixCells: [cell('library-empty-wide', 'art-fill', { theme: 'minimal-light', examined: 1 })],
  });
  assert.equal(none.U19, 'unmeasured');
});

test('US3 scope: the real U19 map turns green from the scoped cells only', () => {
  const emptyWide = U_MAP.U19.matrix[0];
  const filled = U_MAP.U19.matrix[1];
  const cells = [
    cell(emptyWide.view, emptyWide.check, { theme: 'smithy-day', geom: 'fhd100', examined: 1 }),
    cell(emptyWide.view, emptyWide.check, { theme: 'smithy-night', geom: 'fhd100', examined: 1 }),
    cell(filled.view, filled.check, { theme: 'smithy-day', pct: 100, examined: 1 }),
    cell(filled.view, filled.check, { theme: 'smithy-night', pct: 100, examined: 1 }),
    // Cells outside the scope (minimal, mid) with examined 0: must not drop the claim.
    cell(emptyWide.view, emptyWide.check, { theme: 'minimal-light', geom: 'mid720', examined: 0 }),
    cell(filled.view, filled.check, { theme: 'minimal-light', pct: 125, examined: 0 }),
  ];
  assert.equal(uStatus(U_MAP, { matrixCells: cells }).U19, 'green');
  // If a claim's in-scope cells never arrive there is no measurement -> unmeasured.
  const missing = uStatus(U_MAP, {
    matrixCells: cells.filter((entry) => entry.view !== filled.view),
  });
  assert.equal(missing.U19, 'unmeasured');
});

test('US3 scope: requiredRulesFromUMap only requires scoped claims in matching cells', () => {
  assert.equal(
    requiredRulesFromUMap(U_MAP, 'library-empty-wide', {
      cell: { theme: 'smithy-night', geom: 'fhd100' },
    })['art-fill'],
    1,
  );
  assert.equal(
    requiredRulesFromUMap(U_MAP, 'library-empty-wide', {
      cell: { theme: 'minimal-light', geom: 'mid720' },
    })['art-fill'],
    undefined,
  );
  assert.equal(
    requiredRulesFromUMap(U_MAP, 'library', { cell: { theme: 'smithy-day', pct: 100 } })[
      'art-fill'
    ],
    1,
  );
  assert.equal(
    requiredRulesFromUMap(U_MAP, 'library', { cell: { theme: 'smithy-day', pct: 125 } })[
      'art-fill'
    ],
    undefined,
  );
});

// The Minimal invitation art is inline SVG + background:none; the collector finds only <img>/background-image:url()
// art. So the Minimal cell is OUT of scope for this claim (no claim), the Smithy cell is IN scope.
test('US3 scope: U10 art claims are Smithy-only; a Sade cell is out of scope, a Smithy cell is in scope', () => {
  assert.equal(U_MAP.U10.matrix.length, 2);
  for (const claim of U_MAP.U10.matrix) {
    assert.deepEqual(claim.themes, ['smithy-day', 'smithy-night']);
  }
  const [visible, squash] = U_MAP.U10.matrix;
  for (const claim of [visible, squash]) {
    assert.equal(cellInScope(claim, { theme: 'minimal-light', geom: 'fhd100' }), false);
    assert.equal(cellInScope(claim, { theme: 'minimal-dark', pct: 100 }), false);
    assert.equal(cellInScope(claim, { theme: 'smithy-night', geom: 'fhd100' }), true);
    assert.equal(cellInScope(claim, { theme: 'smithy-day', pct: 100 }), true);
  }
  // requiredRulesFromUMap: a Minimal cell does not ask for the art rules; a Smithy cell does.
  const sade = requiredRulesFromUMap(U_MAP, 'library-empty-wide', {
    cell: { theme: 'minimal-light', geom: 'fhd100' },
  });
  assert.equal(sade['art-visible'], undefined);
  assert.equal(sade['art-squash'], undefined);
  const smithy = requiredRulesFromUMap(U_MAP, 'library-empty-wide', {
    cell: { theme: 'smithy-night', geom: 'fhd100' },
  });
  assert.equal(smithy['art-visible'], 1);
  assert.equal(smithy['art-squash'], 1);
  // uStatus: Minimal examined 0 is out of scope; Smithy examined 1 is green. In the real report every cell carries
  // the summary of EVERY rule (`rules`), so in the view shared by the two claims both rules are written to the cell.
  const map = { U10: { matrix: U_MAP.U10.matrix, steps: [] } };
  const u10Cell = (theme, examined) => ({
    ...cell('library-empty-wide', 'art-visible', { theme, geom: 'fhd100', examined }),
    rules: {
      'art-visible': { examined, findings: 0 },
      'art-squash': { examined, findings: 0 },
    },
  });
  const cells = [u10Cell('minimal-light', 0), u10Cell('smithy-night', 1)];
  assert.equal(uStatus(map, { matrixCells: cells }).U10, 'green');
  // If only the Minimal cell arrives there is no in-scope cell: no measurement (never green).
  assert.equal(uStatus(map, { matrixCells: cells.slice(0, 1) }).U10, 'unmeasured');
});

// icon-size is a mask-icon contract (single-color currentColor/mask-image); Smithy's multi-color
// 16x16 sprites are a separate art family (a design finding). The claim is due only in Minimal cells.
test('US3 scope: U15 icon-size is a Sade-only (mask-icon) claim; a Smithy cell is out of scope', () => {
  const claim = U_MAP.U15.matrix[0];
  assert.deepEqual(claim.themes, ['minimal-light', 'minimal-dark']);
  assert.equal(claim.minExamined, 2);
  assert.equal(cellInScope(claim, { theme: 'minimal-light', pct: 100 }), true);
  assert.equal(cellInScope(claim, { theme: 'minimal-dark', geom: 'fhd100' }), true);
  assert.equal(cellInScope(claim, { theme: 'smithy-day', pct: 100 }), false);
  assert.equal(cellInScope(claim, { theme: 'smithy-night', geom: 'fhd100' }), false);
  // requiredRulesFromUMap: a Smithy cell does not ask for icon-size (a raster sprite is outside measurement), a Minimal cell does.
  const smithy = requiredRulesFromUMap(U_MAP, 'reader-no-selection', {
    cell: { theme: 'smithy-night', pct: 100 },
  });
  assert.equal(smithy['icon-size'], undefined);
  const sade = requiredRulesFromUMap(U_MAP, 'reader-no-selection', {
    cell: { theme: 'minimal-light', pct: 100 },
  });
  assert.equal(sade['icon-size'], 2);
  // uStatus: Minimal examined 2 is green; Smithy examined 0 is out of scope (it does not drop the claim).
  const map = { U15: { matrix: [claim], steps: [] } };
  const cells = [
    cell('reader-no-selection', 'icon-size', { theme: 'minimal-light', pct: 100, examined: 2 }),
    cell('reader-no-selection', 'icon-size', { theme: 'smithy-night', pct: 100, examined: 0 }),
  ];
  assert.equal(uStatus(map, { matrixCells: cells }).U15, 'green');
  assert.equal(uStatus(map, { matrixCells: cells.slice(1) }).U15, 'unmeasured');
});

// ---------------------------------------------------------------- map membership

test('u-map covers U1-U19 and S4-S13, and references real views, steps and signatures', async () => {
  for (const id of U_IDS) assert.ok(id in U_MAP, `u-map has ${id}`);
  for (const id of S_IDS) assert.ok(id in U_MAP, `u-map has ${id}`);
  assert.equal(U_MAP.S13.aggregate, true);
  assert.deepEqual(U_MAP.S13.steps, [
    { id: '63', expectSignatures: ['63.toolbar-never-hides'], since: 'U2' },
  ]);
  assert.deepEqual(U_MAP.S5.alias, ['U3', 'U14']);
  assert.deepEqual(U_MAP.U11.steps[0].expectSignatures, ['57.esc-noop', '57.focus-not-in-menu']);
  assert.deepEqual(U_MAP.U17.steps[0].expectSignatures, ['52.note-inert']);
  // The art-fill claim is due only in cells where the column is really drawn (smithy + full layout).
  assert.equal(U_MAP.U19.matrix.length, 2);
  assert.deepEqual(U_MAP.U19.matrix[0].themes, ['smithy-day', 'smithy-night']);
  assert.deepEqual(U_MAP.U19.matrix[0].geoms, ['fhd100']);
  assert.deepEqual(U_MAP.U19.matrix[1].themes, ['smithy-day', 'smithy-night']);
  assert.deepEqual(U_MAP.U19.matrix[1].pcts, [100]);

  const views = new Set((await loadViews(VIEWS_DIR)).map((view) => view.id));
  const stepIds = new Set((await loadSteps(STEPS_DIR)).map((step) => step.id));
  // Step sources: id -> file text from the `defineStep({ id: '<id>' ... })` line.
  const sources = new Map();
  for (const name of fs.readdirSync(STEPS_DIR)) {
    if (!name.endsWith('.mjs') || name.startsWith('_')) continue;
    const text = fs.readFileSync(path.join(STEPS_DIR, name), 'utf8');
    const match = /\bdefineStep\(\{\s*id:\s*'([^']+)'/.exec(text);
    if (match !== null) sources.set(match[1], text);
  }

  for (const id of [...U_IDS]) {
    const entry = U_MAP[id];
    assert.ok(Array.isArray(entry.matrix), `${id}.matrix is an array`);
    assert.ok(Array.isArray(entry.steps), `${id}.steps is an array`);
    for (const claim of entry.matrix) {
      assert.ok(views.has(claim.view), `${id}: view ${claim.view} exists`);
      assert.ok(RULE_IDS.includes(claim.check), `${id}: check ${claim.check} is a rule`);
      assert.ok(
        Number.isInteger(claim.minExamined) && claim.minExamined >= 1,
        `${id}: minExamined`,
      );
      assert.ok(Array.isArray(claim.expectSignatures), `${id}: expectSignatures is an array`);
      for (const signature of claim.expectSignatures) {
        const kind = signature.slice(claim.check.length + 1);
        assert.ok(signature.startsWith(`${claim.check}.`), `${id}: signature prefix`);
        assert.ok(
          RULE_SIGNATURES[claim.check].includes(kind),
          `${id}: ${signature} is a rule signature`,
        );
      }
      if (claim.since !== undefined) assert.match(claim.since, /^U\d+$/);
      // An optional cell scope — the values must be in the real theme/geometry/pct/lang sets.
      if (claim.themes !== undefined) {
        assert.ok(Array.isArray(claim.themes) && claim.themes.length > 0, `${id}: themes array`);
        for (const theme of claim.themes)
          assert.ok(THEMES.includes(theme), `${id}: theme ${theme}`);
      }
      if (claim.langs !== undefined) {
        assert.ok(Array.isArray(claim.langs) && claim.langs.length > 0, `${id}: langs array`);
        for (const lang of claim.langs)
          assert.ok(['en', 'tr'].includes(lang), `${id}: lang ${lang}`);
      }
      if (claim.geoms !== undefined) {
        assert.ok(Array.isArray(claim.geoms) && claim.geoms.length > 0, `${id}: geoms array`);
        const known = GEOMETRIES.map((geometry) => geometry.id);
        for (const geom of claim.geoms) assert.ok(known.includes(geom), `${id}: geom ${geom}`);
      }
      if (claim.pcts !== undefined) {
        assert.ok(Array.isArray(claim.pcts) && claim.pcts.length > 0, `${id}: pcts array`);
        for (const pct of claim.pcts) assert.ok([100, 125, 200].includes(pct), `${id}: pct ${pct}`);
      }
    }
    for (const claim of entry.steps) {
      assert.ok(stepIds.has(claim.id), `${id}: step ${claim.id} exists`);
      const source = sources.get(claim.id);
      assert.equal(typeof source, 'string', `${id}: step ${claim.id} source is readable`);
      assert.ok(Array.isArray(claim.expectSignatures), `${id}: expectSignatures is an array`);
      for (const signature of claim.expectSignatures) {
        const short = signature.includes('.')
          ? signature.slice(signature.indexOf('.') + 1)
          : signature;
        // Detailed signatures like `53.icon-only-title:back` are split in the source as `signature('53','icon-only-title',['back'])`:
        // the body (claim) and the detail are searched separately.
        const [body, detail] = short.split(':');
        assert.ok(
          source.includes(`'${signature}'`) ||
            source.includes(`"${signature}"`) ||
            source.includes(`'${short}'`) ||
            source.includes(`"${short}"`) ||
            source.includes(`'${body}'`) ||
            source.includes(`"${body}"`),
          `${id}: signature ${signature} appears in step ${claim.id}`,
        );
        if (detail !== undefined) {
          assert.ok(
            source.includes(`'${detail}'`) || source.includes(`"${detail}"`),
            `${id}: signature detail ${detail} appears in step ${claim.id}`,
          );
        }
      }
      if (claim.since !== undefined)
        assert.equal(claim.since, STEP_SINCE[claim.id], `${id}: ${claim.id} since`);
      if (claim.runsIn !== undefined) assert.equal(claim.runsIn, 'empty-pass');
    }
  }
  // The aggregate id carries its own evidence (step 63): the id and signature must be in the real source.
  const s13Claim = U_MAP.S13.steps[0];
  assert.ok(stepIds.has(s13Claim.id));
  assert.equal(s13Claim.since, STEP_SINCE[s13Claim.id]);
  for (const signature of s13Claim.expectSignatures) {
    const short = signature.slice(signature.indexOf('.') + 1);
    assert.ok(
      sources.get(s13Claim.id).includes(`'${signature}'`) ||
        sources.get(s13Claim.id).includes(`'${short}'`),
      `S13: signature ${signature} appears in step ${s13Claim.id}`,
    );
  }
  // The map no longer carries a single `expectSignature` (the array form is the single source).
  for (const entry of Object.values(U_MAP)) {
    for (const claim of [...(entry.matrix ?? []), ...(entry.steps ?? [])]) {
      assert.equal(claim.expectSignature, undefined, 'bare expectSignature is migrated');
    }
  }
  for (const id of S_IDS) {
    const entry = U_MAP[id];
    if (id === 'S13') continue;
    const targets = Array.isArray(entry.alias) ? entry.alias : [entry.alias];
    for (const target of targets) assert.ok(target in U_MAP, `${id} aliases an existing identity`);
  }
});

// ---------------------------------------------------------------- report and summary

test('reportMarkdown renders a U durumu table when uStatus is given', () => {
  const md = reportMarkdown([], { uStatus: { U1: 'red', U3: 'unmeasured', S5: 'red' } });
  assert.match(md, /## U durumu/);
  assert.match(md, /\| U1 \| red \|/);
  assert.match(md, /\| U3 \| unmeasured \|/);
});

test('reportMarkdown shows the state reason on every affected row, including known/fail rows', () => {
  const base = {
    name: 'reader-page-note-smithy-night-en-100',
    view: 'reader-page-note',
    theme: 'smithy-night',
    lang: 'en',
    pct: 100,
    checks: { ok: false, failures: ['blank-control button.x: blank'] },
    unmeasured: ['stateNotEstablished: note box never opened'],
    knownFindings: [],
  };
  const known = reportMarkdown([{ ...base, status: 'known', knownFindings: [{ bug: 'F1' }] }]);
  assert.match(known, /KNOWN \(F1\)/);
  assert.match(known, /state not established: note box never opened/);
  const fail = reportMarkdown([{ ...base, status: 'fail' }]);
  assert.match(fail, /FAIL/);
  assert.match(fail, /state not established: note box never opened/);
});

test('summarizeCells counts state-not-established cells even when their status is known', () => {
  const summary = summarizeCells([
    {
      status: 'known',
      checks: { ok: true, failures: [] },
      unmeasured: ['stateNotEstablished: note box never opened'],
    },
    { status: 'known', checks: { ok: true, failures: [] }, unmeasured: [] },
  ]);
  assert.equal(summary.unmeasuredCells, 1);
  assert.equal(summary.knownCells, 1);
});

test('U14 claim scope: only reader-search-open colours U14; library-menu-card overlaps do not', () => {
  const map = {
    U14: {
      matrix: [
        {
          view: 'reader-search-open',
          check: 'rect-overlap',
          minExamined: 1,
          expectSignatures: ['rect-overlap.covered'],
        },
      ],
      steps: [],
    },
  };
  // An overlap in the library card menu is not the view of this claim: the claim looks at the reader-search-open cells.
  const cleanSearch = [
    cell('reader-search-open', 'rect-overlap', { examined: 14 }),
    cell('library-menu-card', 'rect-overlap', {
      examined: 3,
      findings: [finding('rect-overlap', 'rect-overlap.covered')],
    }),
  ];
  assert.equal(uStatus(map, { matrixCells: cleanSearch }).U14, 'green');
  // If a real overlap in the search view matches the claim's signature it is red (the rule is not vacuous).
  const covered = [
    cell('reader-search-open', 'rect-overlap', {
      examined: 14,
      findings: [finding('rect-overlap', 'rect-overlap.covered')],
    }),
  ];
  assert.equal(uStatus(map, { matrixCells: covered }).U14, 'red');
});
