// depTest contract: skip on a missing dependency; fail when BS_REQUIRE_DEPS=1. Verified with a child `node --test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MISSING = 'bs-missing-dep-probe';
const OPTIONAL_DEP = new URL('./optional-dep.mjs', import.meta.url).href;

/** Runs a depTest file with a missing package in a child process. */
function runChild(extraEnv, { dropEnv = [], suite = false, transitive = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bs-optdep-'));
  const file = join(dir, 'needs-missing.test.mjs');
  writeFileSync(
    file,
    `import { depTest } from ${JSON.stringify(OPTIONAL_DEP)};\n` +
      `depTest(${JSON.stringify(MISSING)}, 'needs a missing package', () => {});\n`,
  );
  const env = { ...process.env, ...extraEnv };
  // The parent test runner's child-process variables must not disturb the nested run.
  delete env.NODE_TEST_CONTEXT;
  for (const key of dropEnv) delete env[key];
  const result = spawnSync(process.execPath, ['--test', file], {
    env,
    encoding: 'utf8',
    timeout: 120000,
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

test('depTest fails a missing dependency when BS_REQUIRE_DEPS=1', () => {
  const { status, output } = runChild({ BS_REQUIRE_DEPS: '1' });
  assert.notEqual(status, 0, output);
  assert.match(output, /BS_REQUIRE_DEPS=1/);
  assert.match(output, new RegExp(MISSING));
});

test('depTest skips a missing dependency when BS_REQUIRE_DEPS is unset', () => {
  const { status, output } = runChild({}, { dropEnv: ['BS_REQUIRE_DEPS'] });
  assert.equal(status, 0, output);
  assert.match(output, /skipped 1/);
  assert.match(output, /fail 0/);
});

test('depSuite fails a missing dependency when BS_REQUIRE_DEPS=1 and never loads the suite', () => {
  const { status, output } = runChild({ BS_REQUIRE_DEPS: '1' }, { suite: true });
  assert.notEqual(status, 0, output);
  assert.match(output, /BS_REQUIRE_DEPS=1/);
  assert.doesNotMatch(output, /must not load/);
});

test('depSuite skips a missing dependency when BS_REQUIRE_DEPS is unset', () => {
  const { status, output } = runChild({}, { dropEnv: ['BS_REQUIRE_DEPS'], suite: true });
  assert.equal(status, 0, output);
  assert.match(output, /skipped 1/);
  assert.match(output, /fail 0/);
});

test('depTest skips a missing transitive package of the body, and fails it under BS_REQUIRE_DEPS=1', () => {
  const skipped = runChild({}, { dropEnv: ['BS_REQUIRE_DEPS'], transitive: true });
  assert.equal(skipped.status, 0, skipped.output);
  assert.match(skipped.output, /skipped 1/);
  const required = runChild({ BS_REQUIRE_DEPS: '1' }, { transitive: true });
  assert.notEqual(required.status, 0, required.output);
  assert.match(required.output, new RegExp(MISSING));
});

test('missingPackageOf recognises bare missing packages only', async () => {
  const { missingPackageOf } = await import(OPTIONAL_DEP);
  const e = (code, message) => Object.assign(new Error(message), { code });
  assert.equal(
    missingPackageOf(e('ERR_MODULE_NOT_FOUND', "Cannot find package 'abc' imported from x")),
    'abc',
  );
  assert.equal(
    missingPackageOf(e('MODULE_NOT_FOUND', "Cannot find module 'abc' Require stack")),
    'abc',
  );
  assert.equal(
    missingPackageOf(e('ERR_MODULE_NOT_FOUND', "Cannot find module 'C:\a\b.mjs' imported from x")),
    null,
  );
  assert.equal(
    missingPackageOf(e('ERR_MODULE_NOT_FOUND', "Cannot find module './b.mjs' imported from x")),
    null,
  );
  assert.equal(missingPackageOf(new SyntaxError('boom')), null);
});
