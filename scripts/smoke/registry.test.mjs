// Unit tests of the smoke step registry. No exe, browser or network is needed.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  INLINE_IDS,
  compareStepIds,
  defineStep,
  loadSteps,
  missingRequiredSteps,
  parseOnly,
  planSteps,
} from './registry.mjs';
import * as registry from './registry.mjs';

const registryUrl = new URL('./registry.mjs', import.meta.url).href;

test('INLINE_IDS lists the inline step ids and is frozen', () => {
  assert.deepEqual([...INLINE_IDS], ['1', '2', '3', '4', '5', '5b', '6', '8', '9', '10']);
  assert.ok(Object.isFrozen(INLINE_IDS));
});

test('compareStepIds sorts numerically with letter suffix', () => {
  assert.deepEqual(['10', '2', '5b', '5', '11'].sort(compareStepIds), ['2', '5', '5b', '10', '11']);
  // 55 was split into two steps; the order must be 54 < 55a < 55b < 56 (a letter suffix comes after the number).
  assert.deepEqual(['56', '55b', '55a', '54'].sort(compareStepIds), ['54', '55a', '55b', '56']);
});

test('defineStep rejects a bad id, an empty name, a non-function run and a missing contract', () => {
  const ok = { requires: { data: 'empty', screen: 'any' }, leaves: { screen: 'any' } };
  assert.throws(() => defineStep({ ...ok, id: 'x', name: 'a', run() {} }), TypeError);
  assert.throws(() => defineStep({ ...ok, id: '11', name: '', run() {} }), TypeError);
  assert.throws(() => defineStep({ ...ok, id: '11', name: 'a', run: 1 }), TypeError);
  assert.throws(() => defineStep({ id: '11', name: 'a', run() {} }), TypeError); // requires/leaves are mandatory
  assert.throws(
    () =>
      defineStep({
        ...ok,
        requires: { data: 'maybe', screen: 'any' },
        id: '11',
        name: 'a',
        run() {},
      }),
    TypeError,
  );
  assert.throws(
    () => defineStep({ ...ok, leaves: { screen: 'nowhere' }, id: '11', name: 'a', run() {} }),
    TypeError,
  );
});

test('defineStep returns a frozen definition', () => {
  const def = defineStep({
    id: '11',
    name: 'a',
    requires: { data: 'seeded', screen: 'library' },
    leaves: { screen: 'reader' },
    async run() {},
  });
  assert.ok(Object.isFrozen(def));
  assert.equal(def.id, '11');
  assert.deepEqual(def.requires, { data: 'seeded', screen: 'library' });
});

test('parseOnly reads --only=3,7 and --only 3,7 and returns null without the flag', () => {
  assert.deepEqual(parseOnly(['node', 'x', '--only=3,7']), new Set(['3', '7']));
  assert.deepEqual(parseOnly(['node', 'x', '--only', '3']), new Set(['3']));
  assert.deepEqual(parseOnly(['node', 'x', '--only', '3, 7']), new Set(['3', '7']));
  assert.equal(parseOnly(['node', 'x']), null);
  assert.throws(() => parseOnly(['node', 'x', '--only']), TypeError);
});

test('loadSteps skips *.test.mjs and _* files, rejects duplicate and inline ids, sorts and filters', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bs-steps-'));
  try {
    const mod = (id) => `import { defineStep } from ${JSON.stringify(registryUrl)};
    export default defineStep({ id: '${id}', name: 'n${id}', requires: { data: 'empty', screen: 'any' }, leaves: { screen: 'any' },
      async run() { return { id: '${id}', name: 'n${id}', pass: true }; } });`;
    writeFileSync(join(dir, '10x.mjs'), mod('11'));
    writeFileSync(join(dir, '2x.mjs'), mod('7'));
    writeFileSync(join(dir, '_helper.mjs'), 'throw new Error("must not load")');
    writeFileSync(join(dir, '3x.test.mjs'), 'throw new Error("must not load")');
    assert.deepEqual(
      (await loadSteps(dir)).map((s) => s.id),
      ['7', '11'],
    );
    assert.deepEqual(
      (await loadSteps(dir, { only: new Set(['11']) })).map((s) => s.id),
      ['11'],
    );
    writeFileSync(join(dir, 'dup.mjs'), mod('11'));
    await assert.rejects(loadSteps(dir), /duplicate step id 11/);
    rmSync(join(dir, 'dup.mjs'));
    writeFileSync(join(dir, 'inline.mjs'), mod('9'));
    await assert.rejects(loadSteps(dir), /reserved inline id 9/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('loadSteps rejects a module whose default export did not come from defineStep', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bs-steps-'));
  try {
    writeFileSync(
      join(dir, 'raw.mjs'),
      `export default { id: '12', name: 'raw', run: async () => ({}) };`,
    );
    await assert.rejects(loadSteps(dir), /defineStep/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('planSteps puts registered steps after inline 1-6 and before 9 and 10; step 8 is last', () => {
  const plan = planSteps({
    head: ['1', '2', '3', '4', '5', '6'],
    registered: [{ id: '7' }, { id: '11' }, { id: '12' }],
    tail: ['9', '10'],
    final: '8',
  });
  assert.deepEqual(
    plan.map((p) => p.id),
    ['1', '2', '3', '4', '5', '6', '7', '11', '12', '9', '10', '8'],
  );
});

test('shipped steps load: ids unique, none inline, pilot 7 present', async () => {
  const steps = await loadSteps(fileURLToPath(new URL('./steps/', import.meta.url)));
  assert.equal(new Set(steps.map((s) => s.id)).size, steps.length);
  assert.ok(steps.some((s) => s.id === '7'));
  assert.ok(steps.every((s) => !INLINE_IDS.includes(s.id)));
});

test('fix round 2: step 11 self-isolates its profile, so its data requirement is any', async () => {
  const steps = await loadSteps(fileURLToPath(new URL('./steps/', import.meta.url)));
  const eleven = steps.find((step) => step.id === '11');
  assert.ok(eleven, 'step 11 must be shipped');
  // The step builds its own APPDATA/LOCALAPPDATA profile with relaunch; there is NO library precondition.
  assert.equal(eleven.requires.data, 'any');
  assert.equal(eleven.needs, 'exe');
});

test('required-steps.json ids are unique per group and the B groups sit inside the reserved ranges', () => {
  const groups = JSON.parse(
    readFileSync(new URL('./required-steps.json', import.meta.url), 'utf8'),
  );
  const b = Object.entries(groups)
    .filter(([key]) => !key.startsWith('_') && key !== 'U')
    .flatMap(([, ids]) => ids);
  assert.equal(new Set(b).size, b.length);
  assert.ok(b.every((id) => Number(id) >= 11 && Number(id) <= 50));
  assert.equal(new Set(groups.U).size, groups.U.length);
});

test('required-steps.json groups match the plan section 2 ranges', () => {
  const groups = JSON.parse(
    readFileSync(new URL('./required-steps.json', import.meta.url), 'utf8'),
  );
  assert.deepEqual(groups.B7, ['11', '12', '13', '14', '50']);
  assert.deepEqual(groups.B2, ['15', '16', '17', '18']);
  assert.deepEqual(groups.B1, ['19', '20', '21', '22', '23', '24', '25', '26']);
  assert.deepEqual(groups.B3, ['28', '29', '30', '31', '32']);
  assert.deepEqual(groups.B4, ['33', '34', '35', '36']);
  assert.deepEqual(groups.B5, ['37', '38', '39', '40', '41', '42', '43', '44']);
  assert.deepEqual(groups.B6, ['45', '46']);
  assert.deepEqual(groups.B8, ['47', '48', '49']);
});

test('missingRequiredSteps lists exactly the ids with no module', () => {
  assert.deepEqual(missingRequiredSteps(['11', '12'], [{ id: '11' }]), ['12']);
});

// ---------------------------------------------------------------- phase, package, target, scope fields

test('U0.1/U0.4b: required-steps.json U group is 11, 51-54, 55a, 55b, 56-65, without duplicates', () => {
  const groups = JSON.parse(
    readFileSync(new URL('./required-steps.json', import.meta.url), 'utf8'),
  );
  const expected = [
    '11',
    ...Array.from({ length: 4 }, (_, i) => String(51 + i)),
    '55a',
    '55b',
    ...Array.from({ length: 10 }, (_, i) => String(56 + i)),
  ];
  assert.deepEqual(groups.U, expected);
  assert.equal(groups.U.length, 17);
  assert.equal(new Set(groups.U).size, groups.U.length);
  // '55' was split into 55a/55b; 53 was rewritten against the current product inventory.
  assert.ok(!groups.U.includes('55'));
  // The baseline groups are unchanged.
  assert.deepEqual(groups.B7, ['11', '12', '13', '14', '50']);
});

test('U0.1: defineStep keeps needs, phase, since and fixture and validates them', () => {
  const base = { requires: { data: 'seeded', screen: 'reader' }, leaves: { screen: 'reader' } };
  const def = defineStep({
    ...base,
    id: '51',
    name: 'reader-search-bar',
    needs: 'exe',
    phase: 'U',
    since: 'U1',
    fixture: 'u/search',
    async run() {},
  });
  assert.equal(def.needs, 'exe');
  assert.equal(def.phase, 'U');
  assert.equal(def.since, 'U1');
  assert.equal(def.fixture, 'u/search');
  const plain = defineStep({ ...base, id: '52', name: 'x', async run() {} });
  assert.equal(plain.needs, 'any');
  assert.equal(plain.phase, undefined);
  assert.equal(plain.since, undefined);
  const bad = (extra) => () =>
    defineStep({ ...base, id: '53', name: 'x', async run() {}, ...extra });
  assert.throws(bad({ needs: 'cloud' }), /needs/);
  assert.throws(bad({ since: 'later' }), /since/);
  assert.throws(bad({ phase: 'Q' }), /phase/);
  assert.throws(bad({ fixture: '' }), /fixture/);
});

test('U0.1: sinceAtMost orders B before U and compares the number', () => {
  assert.equal(registry.sinceAtMost('U1', 'U1'), true);
  assert.equal(registry.sinceAtMost('U1', 'U2'), true);
  assert.equal(registry.sinceAtMost('U2', 'U1'), false);
  assert.equal(registry.sinceAtMost(undefined, 'U1'), true);
  assert.equal(registry.sinceAtMost('B7', 'U1'), true);
  assert.equal(registry.sinceAtMost('U1', 'B7'), false);
  assert.throws(() => registry.sinceAtMost('soon', 'U1'), /since/);
});

test('U0.1: requiredStepIds picks the U group for phase U and filters by package via step-since.json', () => {
  const groups = JSON.parse(
    readFileSync(new URL('./required-steps.json', import.meta.url), 'utf8'),
  );
  const since = JSON.parse(readFileSync(new URL('./step-since.json', import.meta.url), 'utf8'));
  const u = registry.requiredStepIds(groups, { phase: 'U' });
  assert.deepEqual(u, groups.U);
  const u1 = registry.requiredStepIds(groups, { phase: 'U', package: 'U1', since });
  const u2 = registry.requiredStepIds(groups, { phase: 'U', package: 'U2', since });
  assert.deepEqual(u2, groups.U);
  for (const id of ['11', '51', '52', '53', '55a', '57', '59', '60', '61']) {
    assert.ok(u1.includes(id), id);
  }
  // 55a is required in the first package, 55b in the second (at the package gate "55b: not due").
  assert.equal(since['55a'], 'U1');
  assert.equal(since['55b'], 'U2');
  assert.ok(!u1.includes('55b'), '55b must not be required by the U1 package');
  // Steps 58, 62 and 63 belong to the second package; the first package's gate does not require them.
  for (const id of ['54', '55b', '56', '58', '62', '63', '64', '65']) {
    assert.ok(!u1.includes(id), id);
    assert.equal(since[id], 'U2');
  }
  // Without a phase the U group is not counted as required (the old --require-all behavior).
  const all = registry.requiredStepIds(groups, {});
  assert.ok(!all.includes('51'));
  assert.ok(all.includes('11') && all.includes('50'));
  assert.throws(() => registry.requiredStepIds(groups, { phase: 'Q' }), /phase/);
});

test('Fix round 1: --package U1 selects 59/60/61/51/52/53/55a/57 and NOT 58/62/63 (pure regression)', async () => {
  const groups = JSON.parse(
    readFileSync(new URL('./required-steps.json', import.meta.url), 'utf8'),
  );
  const since = JSON.parse(readFileSync(new URL('./step-since.json', import.meta.url), 'utf8'));
  const requiredU1 = registry.requiredStepIds(groups, {
    phase: 'U',
    package: 'U1',
    since,
  });
  for (const id of ['58', '62', '63']) {
    assert.ok(!requiredU1.includes(id), `${id} must NOT be required by the U1 package`);
    assert.equal(since[id], 'U2', `${id} must be mapped to U2 in step-since.json`);
  }
  for (const id of ['51', '52', '53', '55a', '57', '59', '60', '61']) {
    assert.ok(requiredU1.includes(id), `${id} must be required by the U1 package`);
  }
  // The registered steps' own `since` field must give the same selection (the real-smoke filter).
  const steps = await loadSteps(fileURLToPath(new URL('./steps/', import.meta.url)));
  const selectedU1 = new Set(registry.stepsForPackage(steps, 'U1').map((step) => step.id));
  for (const id of ['58', '62', '63']) {
    assert.ok(!selectedU1.has(id), `${id} must not run in a U1 package`);
  }
  for (const id of ['51', '52', '53', '55a', '57', '59', '60', '61']) {
    assert.ok(selectedU1.has(id), `${id} must run in a U1 package`);
  }
  for (const id of ['58', '62', '63']) {
    assert.ok(
      registry.stepsForPackage(steps, 'U2').some((step) => step.id === id),
      id,
    );
  }
});

test('U0.1: stepsForPackage keeps untagged steps and those with since <= package', () => {
  const steps = [{ id: '7' }, { id: '51', since: 'U1' }, { id: '54', since: 'U2' }];
  assert.deepEqual(
    registry.stepsForPackage(steps, 'U1').map((s) => s.id),
    ['7', '51'],
  );
  assert.deepEqual(registry.stepsForPackage(steps, null), steps);
});

test('U0.1: needs:exe steps are SKIPPED on the mock target and run on exe', () => {
  assert.equal(registry.stepRunsOnTarget({ needs: 'exe' }, 'mock'), false);
  assert.equal(registry.stepRunsOnTarget({ needs: 'exe' }, 'exe'), true);
  assert.equal(registry.stepRunsOnTarget({ needs: 'any' }, 'mock'), true);
  assert.equal(registry.stepRunsOnTarget({}, 'mock'), true);
});

test('U0.1: parseRunScope reads --phase, --package and --target for the smoke runner', () => {
  assert.deepEqual(registry.parseRunScope(['node', 'x']), {
    phase: null,
    package: null,
    target: 'exe',
  });
  assert.deepEqual(
    registry.parseRunScope(['node', 'x', '--phase', 'U', '--package=U2', '--target', 'exe']),
    { phase: 'U', package: 'U2', target: 'exe' },
  );
  assert.throws(() => registry.parseRunScope(['node', 'x', '--phase', 'Q']), /phase/);
  assert.throws(
    () => registry.parseRunScope(['node', 'x', '--package', 'U1']),
    /--package needs --phase/,
  );
  assert.throws(() => registry.parseRunScope(['node', 'x', '--target', 'cloud']), /target/);
  assert.equal(registry.parseRunScope(['node', 'x', '--target', 'mock']).target, 'mock');
  assert.throws(() => registry.parseRunScope(['node', 'x', '--phase']), /phase/);
});

test('fix1: required-steps.json is safe for Object.values(...).flat() (only id arrays) and step-since.json covers the U group', () => {
  const groups = JSON.parse(
    readFileSync(new URL('./required-steps.json', import.meta.url), 'utf8'),
  );
  const since = JSON.parse(readFileSync(new URL('./step-since.json', import.meta.url), 'utf8'));
  for (const [key, value] of Object.entries(groups)) {
    assert.ok(Array.isArray(value), key + ' must be an id array');
    assert.ok(!key.startsWith('_'), key);
  }
  assert.ok(
    Object.values(groups)
      .flat()
      .every((id) => typeof id === 'string'),
  );
  assert.deepEqual(Object.keys(since).sort(), [...groups.U].sort());
  assert.ok(Object.values(since).every((value) => /^U[12]$/.test(value)));
});
