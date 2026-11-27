// "State not established" (stateNotEstablished) never turns a cell green.
// Pure tests: no browser, exe or npm package is needed; the real matrix's cell merging logic (cellUnmeasured)
// is taken directly from real-matrix.mjs.
import assert from 'node:assert/strict';
import test from 'node:test';

import { cellErrorUnmeasured, cellUnmeasured } from '../real-matrix.mjs';
import { applyKnown, matrixFailed, reportMarkdown, summarizeCells } from './matrix.mjs';

const none = { missing: 0, stale: 0 };
const clean = (over = {}) => ({
  name: 'reader-search-open-smithy-night-en-100.png',
  view: 'reader-search-open',
  findings: [],
  checks: { ok: true, failures: [] },
  ...over,
});

test('U0.2b F1: cellUnmeasured appends the state reason after clip/rule entries and ignores blank reasons', () => {
  assert.deepEqual(
    cellUnmeasured({
      clipMeasured: false,
      ruleUnmeasured: ['selected-distinct'],
      stateNotEstablished: 'the search control is disabled',
    }),
    ['clip', 'selected-distinct', 'stateNotEstablished: the search control is disabled'],
  );
  assert.deepEqual(
    cellUnmeasured({ clipMeasured: true, ruleUnmeasured: [], stateNotEstablished: null }),
    [],
  );
  assert.deepEqual(cellUnmeasured({ stateNotEstablished: '   ' }), []);
  assert.deepEqual(cellUnmeasured(), []);
});

test('U0.2b F1: a not-established cell whose rules all measured clean is unmeasured, never pass', () => {
  // Real flow: prepare could not establish the state but blank-control/rect-overlap have examined > 0 and are clean in the nearest state.
  const out = applyKnown(
    [
      clean({
        unmeasured: cellUnmeasured({
          clipMeasured: true,
          ruleUnmeasured: [],
          stateNotEstablished: 'the search control is disabled: no reading session',
        }),
      }),
    ],
    [],
  );
  assert.equal(out.cells[0].status, 'unmeasured');
  assert.deepEqual(out.cells[0].unmeasured, [
    'stateNotEstablished: the search control is disabled: no reading session',
  ]);
  const summary = summarizeCells(out.cells);
  assert.equal(summary.unmeasuredCells, 1);
  assert.equal(summary.failedCells, 0);
  // --phase gate: an unmeasured cell fails the run (the existing unmeasured->phase-fail path); a run without a phase only warns.
  assert.equal(matrixFailed({ phase: 'U' }, summary, none), true);
  assert.equal(matrixFailed({ phase: null }, summary, none), false);
});

test('U0.2b F1: a rule that still measured something clean on the wrong state cannot turn the cell green', () => {
  // The rule has examined > 0 (measured) and no findings; the cell must still be unmeasured: the examined count does not prove the state was established.
  const out = applyKnown(
    [
      clean({
        rules: { clip: { examined: 42 }, 'blank-control': { examined: 6, findings: 0 } },
        unmeasured: cellUnmeasured({
          stateNotEstablished: 'the quiet state could not be established',
        }),
      }),
    ],
    [],
  );
  assert.equal(out.cells[0].status, 'unmeasured');
});

test('U0.2b F1: a finding on the wrong state keeps the cell red (fail), never pass or known', () => {
  const finding = {
    check: 'quiet-hidden',
    selector: 'button.bs-rd-tb[data-act=search]',
    detail: '',
    signature: 'quiet-hidden.visible',
  };
  const out = applyKnown(
    [
      clean({
        findings: [finding],
        unmeasured: ['stateNotEstablished: quiet reading is not supported by this build'],
      }),
    ],
    [],
  );
  assert.equal(out.cells[0].status, 'fail');
  assert.equal(matrixFailed({ phase: 'U' }, summarizeCells(out.cells), none), true);
});

test('U0.2b F1: the report row carries the stateNotEstablished reason', () => {
  const [annotated] = applyKnown(
    [
      clean({
        unmeasured: cellUnmeasured({
          stateNotEstablished:
            'the mock reader has no reading session, so the search control stays disabled',
        }),
      }),
    ],
    [],
  ).cells;
  const md = reportMarkdown([annotated]);
  const row = md.split('\n').filter((line) => line.startsWith('|'))[2];
  assert.match(
    row,
    /UNMEASURED:.*stateNotEstablished: the mock reader has no reading session, so the search control stays disabled/,
  );
});

test('U0.2b F1: a cell error still records the state reason when prepare had already marked the state missing', () => {
  // The real-matrix error branch (cellErrorUnmeasured): prepare could not establish the state, then the measurement threw; the cell is cell-error
  // but the reason does not get lost (a cell.error cell is red under --phase too).
  const unmeasured = cellErrorUnmeasured('the reader did not reach a readable first page');
  assert.deepEqual(unmeasured, [
    'cell-error',
    'stateNotEstablished: the reader did not reach a readable first page',
  ]);
  const out = applyKnown(
    [
      clean({
        findings: [{ check: 'cell-error', selector: '', detail: 'boom' }],
        unmeasured,
      }),
    ],
    [],
  );
  assert.equal(out.cells[0].status, 'fail');
  assert.ok(
    out.cells[0].unmeasured.includes(
      'stateNotEstablished: the reader did not reach a readable first page',
    ),
  );
});
