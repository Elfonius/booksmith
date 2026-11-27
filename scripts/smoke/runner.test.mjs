// Unit tests of the runStep runner. Fake session/ctx; no exe, browser or network.
import assert from 'node:assert/strict';
import test from 'node:test';

import { defineStep, validateExpectConsole } from './registry.mjs';
import { stepResult, summarizeSteps } from './result.mjs';
import { createStepRunner, serializeConsoleRanges } from './runner.mjs';
import { createSessionRef, createStepCtx } from './session.mjs';

const alive = () => ({ exitCode: null, signalCode: null });

/** Fake rig: a single-session ref, ctx, record list and runner. `screenAfter` is the screen to be measured. */
async function rig({
  screenAfter = 'library',
  screen = 'library',
  failRelaunch = false,
  pageEvaluate,
} = {}) {
  let n = 0;
  const rec = { console: [], pageErrors: [], requests: [] };
  const ref = createSessionRef({
    launch: async (label) => {
      if (n >= 1 && failRelaunch) throw new Error('cannot start the app');
      n += 1;
      // Every restart produces a startup console (those after the first session).
      if (n > 1) rec.console.push({ type: 'warning', text: `startup of ${label}` });
      return { page: { n, evaluate: pageEvaluate }, child: alive(), pid: n, label };
    },
    close: async () => undefined,
  });
  await ref.launch('A');
  const state = { cards: 25, screen };
  const ctx = createStepCtx(ref, {
    state,
    seed: async () => undefined,
    openFirst: async () => undefined,
    h: { backToLibrary: async () => undefined },
  });
  const steps = [];
  const consoleRanges = [];
  const screens = { value: screenAfter };
  const runStep = createStepRunner({
    ctx,
    ref,
    rec,
    record: (step) => steps.push(step),
    consoleRanges,
    detectScreen: async () => screens.value,
  });
  return { ref, ctx, state, steps, rec, consoleRanges, runStep, screens };
}

const def = (over = {}) =>
  defineStep({
    id: '11',
    name: 'pilot',
    // The rig default is 25 cards; `empty` would now produce SKIP. Tests run seeded
    // by default; the `empty` test passes it explicitly.
    requires: { data: 'seeded', screen: 'any' },
    leaves: { screen: 'any' },
    async run() {},
    ...over,
  });

test('stepResult: details can never override id, name or pass', () => {
  const failed = stepResult('11', 'n', false, { id: 'x', name: 'y', pass: true, error: 'boom' });
  assert.deepEqual(failed, { id: '11', name: 'n', pass: false, error: 'boom' });
});

test('runStep records a passing registered step and its console range', async () => {
  const r = await rig();
  r.rec.console.push({ type: 'error', text: 'before' });
  await r.runStep(
    def(),
    async () => {
      r.rec.console.push({ type: 'error', text: 'during' });
      return stepResult('11', 'pilot', true);
    },
    true,
  );
  assert.equal(r.steps.length, 1);
  assert.equal(r.steps[0].pass, true);
  assert.deepEqual(r.consoleRanges, [{ stepId: '11', from: 1, to: 2, expect: [] }]);
});

test('I-1: a leaves-contract violation is recorded as FAIL (verdict fails too)', async () => {
  const r = await rig({ screenAfter: 'reader' });
  await r.runStep(
    def({ leaves: { screen: 'library' } }),
    async () => stepResult('11', 'pilot', true, { note: 'ok' }),
    true,
  );
  assert.equal(r.steps[0].pass, false);
  assert.match(r.steps[0].error, /leaves contract violated: declared library, found reader/);
  assert.equal(r.steps[0].note, 'ok');
  assert.equal(summarizeSteps(r.steps).pass, false);
  assert.deepEqual(summarizeSteps(r.steps).failed, ['11']);
});

test('the leaves contract is not enforced for inline steps, nor for "any"', async () => {
  const r = await rig({ screenAfter: 'reader' });
  await r.runStep(
    def({ leaves: { screen: 'library' } }),
    async () => stepResult('11', 'p', true),
    false,
  );
  await r.runStep(
    def({ leaves: { screen: 'any' } }),
    async () => stepResult('11', 'p', true),
    true,
  );
  assert.deepEqual(
    r.steps.map((s) => s.pass),
    [true, true],
  );
});

test('I-2: expectConsole is normalised (type defaults to error), kept as RegExp in memory, JSON form has source and flags', async () => {
  const r = await rig();
  await r.runStep(
    def(),
    async () =>
      stepResult('11', 'pilot', true, {
        expectConsole: [
          { pattern: /Only PDF/i, max: 2, why: 'negative step' },
          { pattern: /slow/, max: 0, why: 'w', type: 'warning' },
        ],
      }),
    true,
  );
  const { expect } = r.consoleRanges[0];
  assert.ok(expect[0].pattern instanceof RegExp);
  assert.equal(expect[0].type, 'error');
  assert.equal(expect[1].type, 'warning');
  assert.equal(
    'expectConsole' in r.steps[0],
    false,
    'expectConsole is not stored on the step record',
  );
  const json = JSON.parse(JSON.stringify(serializeConsoleRanges(r.consoleRanges)));
  assert.deepEqual(json[0].expect[0], {
    pattern: { source: 'Only PDF', flags: 'i' },
    max: 2,
    why: 'negative step',
    type: 'error',
  });
  // Can be rebuilt: the RegExp is produced from the file.
  assert.ok(
    new RegExp(json[0].expect[0].pattern.source, json[0].expect[0].pattern.flags).test('only pdf'),
  );
  // The in-memory record is not affected by serialization.
  assert.ok(r.consoleRanges[0].expect[0].pattern instanceof RegExp);
});

test('M-1: a malformed expectConsole fails the step with a clear message', async () => {
  for (const bad of [
    [{ pattern: 'text', max: 1, why: 'w' }],
    [{ pattern: /x/, max: -1, why: 'w' }],
    [{ pattern: /x/, max: 1.5, why: 'w' }],
    [{ pattern: /x/, max: 1, why: '' }],
    [{ pattern: /x/, max: 1, why: 'w', type: 'info' }],
    'nope',
  ]) {
    const r = await rig();
    await r.runStep(
      def(),
      async () => stepResult('11', 'pilot', true, { expectConsole: bad }),
      true,
    );
    assert.equal(r.steps[0].pass, false);
    assert.match(r.steps[0].error, /expectConsole/);
  }
  assert.throws(() => validateExpectConsole([{ pattern: /x/, max: 1 }], '11'), TypeError);
  assert.deepEqual(validateExpectConsole(undefined), []);
});

test('I-3: a registered step that leaves a dead session FAILs itself and a live session is restored', async () => {
  const r = await rig();
  const first = r.ref.current;
  await r.runStep(
    def(),
    async () => {
      first.child.exitCode = 0; // the step closed the app and did not relaunch
      return stepResult('11', 'pilot', true);
    },
    true,
  );
  assert.equal(r.steps[0].pass, false);
  assert.match(r.steps[0].error, /dead session/);
  assert.notEqual(r.ref.current, first);
  assert.equal(r.ctx.page.n, 2, 'later steps find a live page');
});

test('a registered step that relaunches itself and leaves a live session passes', async () => {
  const r = await rig();
  await r.runStep(
    def(),
    async () => {
      await r.ctx.relaunch();
      return stepResult('11', 'pilot', true);
    },
    true,
  );
  assert.equal(r.steps[0].pass, true);
  assert.equal(r.ctx.page.n, 2);
});

test('an inline step may leave a dead session (steps 9 and 10 close the app on purpose)', async () => {
  const r = await rig();
  await r.runStep(
    def({ id: '10' }),
    async () => {
      r.ref.current.child.exitCode = 0;
      return stepResult('10', 'pilot', true);
    },
    false,
  );
  assert.equal(r.steps[0].pass, true);
});

test('runStep turns a thrown error, a wrong id and a non-object into FAIL and still records the range', async () => {
  for (const fn of [
    async () => {
      throw new Error('boom');
    },
    async () => stepResult('99', 'other', true),
    async () => undefined,
  ]) {
    const r = await rig();
    await r.runStep(def(), fn, true);
    assert.equal(r.steps.length, 1);
    assert.equal(r.steps[0].pass, false);
    assert.equal(r.steps[0].id, '11');
    assert.ok(r.steps[0].error);
    assert.equal(r.consoleRanges.length, 1);
  }
});

test('F4: an empty-data step in a seeded run is SKIPPED (never PASS, never a product red)', async () => {
  const r = await rig(); // rig default: 25 cards
  let ran = false;
  await r.runStep(
    def({ requires: { data: 'empty', screen: 'any' } }),
    async () => {
      ran = true;
      return stepResult('11', 'pilot', true);
    },
    true,
  );
  assert.equal(ran, false);
  assert.equal(r.steps.length, 1);
  assert.equal(r.steps[0].pass, false);
  assert.equal(r.steps[0].skipped, true);
  assert.equal(r.steps[0].reason, 'requires empty library (seeded run)');
  const summary = summarizeSteps(r.steps);
  assert.deepEqual(summary.failed, []);
  assert.deepEqual(summary.skipped, ['11']);
  assert.equal(summary.pass, false, 'an unwaived skip must never pass the gate');
});

test('runStep runs ensureState first: a failing precondition FAILs the step without running its body', async () => {
  const r = await rig();
  r.ctx.seed = async () => {
    throw new Error('seed failed');
  };
  let ran = false;
  await r.runStep(
    def({ requires: { data: 'seeded', screen: 'any' } }),
    async () => {
      ran = true;
      return stepResult('11', 'pilot', true);
    },
    true,
  );
  assert.equal(ran, false);
  assert.match(r.steps[0].error, /seed failed/);
});

test('N-1: a registered step that kills the app and then throws FAILs, keeps both messages and restores a live session', async () => {
  const r = await rig();
  const first = r.ref.current;
  const fatal = await r.runStep(
    def(),
    async () => {
      first.child.exitCode = 0;
      throw new Error('Target closed');
    },
    true,
  );
  assert.equal(r.steps.length, 1);
  assert.equal(r.steps[0].pass, false);
  assert.match(r.steps[0].error, /Target closed/);
  assert.match(r.steps[0].error, /dead session/);
  assert.notEqual(r.ref.current, first);
  assert.equal(r.ctx.page.n, 2, 'the next step finds a live page');
  assert.notEqual(fatal, true);
});

test('N-3: the dead-session FAIL keeps the step own result error', async () => {
  const r = await rig();
  await r.runStep(
    def(),
    async () => {
      r.ref.current.child.exitCode = 0;
      return stepResult('11', 'pilot', false, { error: 'toast missing' });
    },
    true,
  );
  assert.match(r.steps[0].error, /toast missing/);
  assert.match(r.steps[0].error, /dead session/);
});

test('N-2: a failed recovery relaunch is recorded on the step and the run is told to stop', async () => {
  const r = await rig({ failRelaunch: true });
  const fatal = await r.runStep(
    def(),
    async () => {
      r.ref.current.child.exitCode = 0;
      throw new Error('Target closed');
    },
    true,
  );
  assert.equal(fatal, true);
  assert.match(r.steps[0].error, /Target closed/);
  assert.match(r.steps[0].error, /recovery relaunch failed: cannot start the app/);
  assert.equal(r.consoleRanges.length, 1);
});

test('N-4: the console range is closed before the recovery relaunch (its startup console is not part of the step)', async () => {
  const r = await rig();
  r.rec.console.push({ type: 'error', text: 'one' });
  await r.runStep(
    def(),
    async () => {
      r.rec.console.push({ type: 'error', text: 'two' });
      r.ref.current.child.exitCode = 0;
      return stepResult('11', 'pilot', true);
    },
    true,
  );
  assert.equal(r.rec.console.length, 3, 'the relaunch added a startup entry');
  assert.deepEqual(r.consoleRanges[0], { stepId: '11', from: 1, to: 2, expect: [] });
});

test('a normal passing step returns a falsy fatal flag', async () => {
  const r = await rig();
  assert.notEqual(await r.runStep(def(), async () => stepResult('11', 'p', true), true), true);
});

test('I5: a console event that arrives after the body returns still lands in the step range', async () => {
  let rec;
  const r = await rig({
    // A fake CDP round trip: in real Playwright a delayed console event is processed during this.
    pageEvaluate: async () => {
      rec.console.push({ type: 'error', text: 'late' });
    },
  });
  rec = r.rec;
  await r.runStep(
    def(),
    async () => {
      r.rec.console.push({ type: 'error', text: 'early' });
      return stepResult('11', 'pilot', true);
    },
    true,
  );
  assert.deepEqual(r.consoleRanges, [{ stepId: '11', from: 0, to: 2, expect: [] }]);
});
