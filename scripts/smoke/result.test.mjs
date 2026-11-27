// Unit tests for skipped-step semantics, the allow list and output paths. No exe, browser or network is needed.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import {
  NO_WINDOW_REASON,
  closeStepResult,
  parseAllowSkip,
  smokePaths,
  stepResult,
  stepSkipped,
  summarizeSteps,
} from './result.mjs';

test('stepSkipped is neither a pass nor silent', () => {
  const s = stepSkipped('10', 'window close', 'no desktop session');
  assert.deepEqual(
    { pass: s.pass, skipped: s.skipped, reason: s.reason },
    {
      pass: false,
      skipped: true,
      reason: 'no desktop session',
    },
  );
});

test('summarizeSteps fails on a skipped step unless it is allowed', () => {
  const steps = [stepResult('1', 'a', true), stepSkipped('10', 'b', 'x')];
  assert.deepEqual(summarizeSteps(steps), { pass: false, failed: [], skipped: ['10'], total: 2 });
  assert.equal(summarizeSteps(steps, { allowSkip: new Set(['10']) }).pass, true);
  // The allow list allows only by name: another skipped step still closes the gate.
  assert.equal(summarizeSteps(steps, { allowSkip: new Set(['6']) }).pass, false);
  // Even when a skipped step is allowed, a failed step does not let the gate pass.
  const failing = [stepResult('1', 'a', false), stepSkipped('10', 'b', 'x')];
  assert.deepEqual(summarizeSteps(failing, { allowSkip: new Set(['10']) }), {
    pass: false,
    failed: ['1'],
    skipped: ['10'],
    total: 2,
  });
});

test('F8: closeStepResult aggregates the step-10 close trials (pass, fail, skip; incomplete is a fail)', () => {
  const pass = { verdict: 'pass' };
  const fail = { verdict: 'fail' };
  const skip = { verdict: 'skip' };
  const details = { note: 'n', results: [] };
  assert.equal(closeStepResult('10', 'c', [pass, pass], 2, details).pass, true);
  // A missing attempt (e.g. an attempt was skipped or errored) does not pass.
  assert.equal(closeStepResult('10', 'c', [pass], 2, details).pass, false);
  assert.equal(closeStepResult('10', 'c', [], 0, details).pass, false);
  // A real error is not hidden by a skip.
  const mixed = closeStepResult('10', 'c', [pass, fail], 2, details);
  assert.equal(mixed.pass, false);
  assert.notEqual(mixed.skipped, true);
  const skipAndFail = closeStepResult('10', 'c', [skip, fail], 2, details);
  assert.equal(skipAndFail.pass, false);
  assert.notEqual(skipAndFail.skipped, true);
  // If there are only skips (and passes) it counts as skipped; the details are kept.
  const skipped = closeStepResult('10', 'c', [pass, skip], 2, details);
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.pass, false);
  assert.equal(skipped.reason, NO_WINDOW_REASON);
  assert.equal(skipped.note, 'n');
  assert.equal(closeStepResult('10', 'c', [pass, pass], 2, details).skipped, undefined);
});

test('parseAllowSkip and smokePaths read the environment', () => {
  assert.deepEqual(parseAllowSkip({ BS_SMOKE_ALLOW_SKIP: '10, 6' }), new Set(['10', '6']));
  assert.deepEqual(parseAllowSkip({}), new Set());
  assert.deepEqual(parseAllowSkip({ BS_SMOKE_ALLOW_SKIP: ' , ' }), new Set());
  assert.equal(
    smokePaths({ BS_SMOKE_OUT: 'C:/o' }, 'T').shotDir.replaceAll('\\', '/'),
    'C:/o/shots',
  );
  assert.equal(smokePaths({}, 'T').outRoot.replaceAll('\\', '/'), 'T/bs-a12');
  assert.equal(
    smokePaths({ BS_SMOKE_OUT: 'C:/o' }, 'T').summaryFile,
    path.join('C:/o', 'real-smoke-summary.json'),
  );
});

// ---------------------------------------------------------------- the partial summary is written atomically

test('writeJsonAtomic writes valid JSON, replaces an existing file, and leaves no temp file behind', async () => {
  const { mkdtempSync, readdirSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { writeJsonAtomic } = await import('./result.mjs');
  const dir = mkdtempSync(path.join(tmpdir(), 'bs-atomic-'));
  try {
    const file = path.join(dir, 'nested', 'summary.json');
    writeJsonAtomic(file, { partial: true, steps: [1] });
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { partial: true, steps: [1] });
    writeJsonAtomic(file, { partial: false, steps: [1, 2] });
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { partial: false, steps: [1, 2] });
    assert.deepEqual(readdirSync(path.dirname(file)), ['summary.json']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
