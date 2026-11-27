// Tests for the axe-core helper and the optional dependency. The npm package is not statically imported.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { runAxeInApp, summarizeAxe } from './axe.mjs';
import * as axeModule from './axe.mjs';
import { depTest, optionalImport } from './optional-dep.mjs';

test('summarizeAxe counts violations and lists their ids', () => {
  assert.deepEqual(summarizeAxe([{ id: 'color-contrast' }, { id: 'label' }]), {
    count: 2,
    ids: ['color-contrast', 'label'],
  });
});

test('optionalImport returns null for a package that is not installed', async () => {
  assert.equal(await optionalImport('definitely-not-installed-xyz'), null);
});

depTest('axe-core', 'axe.min.js exists in node_modules', () => {
  const file = join(
    dirname(fileURLToPath(import.meta.url)),
    '..',
    '..',
    'node_modules',
    'axe-core',
    'axe.min.js',
  );
  assert.ok(existsSync(file), file);
});

test('runAxeInApp injects the axe source with page.evaluate (CSP-safe), never addScriptTag, and returns violations + incomplete', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'bs-axe-'));
  try {
    const axeFile = join(dir, 'axe.min.js');
    writeFileSync(axeFile, '/* fake axe source */ window.axe = {};');
    const calls = [];
    const page = {
      addScriptTag: async () => {
        throw new Error('addScriptTag is blocked by the app CSP');
      },
      evaluate: async (arg, tags) => {
        calls.push({ arg, tags });
        return typeof arg === 'string'
          ? undefined
          : { violations: [{ id: 'label' }], incomplete: [] };
      },
    };
    const out = await runAxeInApp(page, { axeFile, tags: ['wcag2a'] });
    assert.deepEqual(out, { violations: [{ id: 'label' }], incomplete: [] });
    assert.equal(calls[0].arg, '/* fake axe source */ window.axe = {};');
    assert.equal(typeof calls[1].arg, 'function');
    assert.deepEqual(calls[1].tags, ['wcag2a']);
    await assert.rejects(
      runAxeInApp(page, { axeFile: join(dir, 'missing.js') }),
      /axe-core not found/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('lib/axe.mjs has one implementation: the CSP-blocked runAxe (addScriptTag) is gone', () => {
  assert.equal(axeModule.runAxe, undefined);
  assert.equal(typeof axeModule.runAxeInApp, 'function');
});
