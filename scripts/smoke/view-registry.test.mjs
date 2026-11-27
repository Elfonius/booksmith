// Matrix view registry: defineView validation and loadViews rules. Dependency-free.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { defineView, loadViews, missingRequiredViews } from './view-registry.mjs';
import * as registry from './view-registry.mjs';

const good = {
  id: 'library',
  nsQuery: 'view=library',
  data: 'seeded',
  prepare: async () => {},
};

test('defineView validates and freezes', () => {
  const view = defineView(good);
  assert.ok(Object.isFrozen(view));
  assert.throws(() => defineView({ ...good, id: 'Bad Id' }), /id/);
  assert.throws(() => defineView({ ...good, nsQuery: '' }), /nsQuery/);
  assert.throws(() => defineView({ ...good, nsQuery: '?view=library' }), /nsQuery/);
  assert.throws(() => defineView({ ...good, data: 'full' }), /data/);
  assert.throws(() => defineView({ ...good, prepare: null }), /prepare/);
  assert.throws(() => defineView(null), /object/);
});

function tempDir(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-views-'));
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), body);
  return dir;
}
const REG = JSON.stringify(new URL('./view-registry.mjs', import.meta.url).href);
const viewSource = (id) =>
  `import { defineView } from ${REG};\nexport default defineView({ id: '${id}', nsQuery: 'view=${id}', data: 'empty', prepare: async () => {} });\n`;

test('loadViews rejects duplicates and modules that do not use defineView; skips tests and underscored files', async () => {
  const dirDup = tempDir({ 'a.mjs': viewSource('same'), 'b.mjs': viewSource('same') });
  await assert.rejects(loadViews(dirDup), /duplicate view id same/);
  const dirRaw = tempDir({ 'a.mjs': 'export default { id: "x" };\n' });
  await assert.rejects(loadViews(dirRaw), /defineView/);
  const dirSkip = tempDir({
    'a.mjs': viewSource('alpha'),
    'a.test.mjs': 'throw new Error("must not load");\n',
    '_helper.mjs': 'throw new Error("must not load");\n',
  });
  assert.deepEqual(
    (await loadViews(dirSkip)).map((v) => v.id),
    ['alpha'],
  );
});

test('missingRequiredViews rejects an unknown destan label', () => {
  assert.throws(() => missingRequiredViews([{ id: 'x', from: 'Z9' }], []), /from/);
  assert.throws(() => missingRequiredViews([{ id: 'x', from: 'B0' }], [], 'nope'), /upTo/);
});

// ---------------------------------------------------------------- phase, geometry, probeClicks

test('U0.1: DESTAN_RE accepts U-numbered destans as well as B', () => {
  assert.ok(registry.DESTAN_RE instanceof RegExp, 'DESTAN_RE is not exported');
  assert.ok(registry.DESTAN_RE.test('B0'));
  assert.ok(registry.DESTAN_RE.test('U0'));
  assert.ok(registry.DESTAN_RE.test('U12'));
  assert.ok(!registry.DESTAN_RE.test('Z9'));
  assert.ok(!registry.DESTAN_RE.test('U'));
});

test('U0.1: missingRequiredViews with phase U keeps only from B0 and U0', () => {
  const manifest = [
    { id: 'a', from: 'B0' },
    { id: 'b', from: 'U0' },
    { id: 'c', from: 'B3' },
    { id: 'd', from: 'B8' },
  ];
  assert.deepEqual(missingRequiredViews(manifest, [], undefined, { phase: 'U' }), ['a', 'b']);
  assert.deepEqual(missingRequiredViews(manifest, [{ id: 'a' }], undefined, { phase: 'U' }), ['b']);
  // Without a phase the behavior does not change; the B ceiling does not include U0 entries.
  assert.deepEqual(missingRequiredViews(manifest, []), ['a', 'b', 'c', 'd']);
  assert.deepEqual(missingRequiredViews(manifest, [], 'B3'), ['a', 'c']);
  assert.throws(() => missingRequiredViews(manifest, [], undefined, { phase: 'Q' }), /phase/);
});

test('U0.1: viewsForPhase selects the loaded views whose manifest entry belongs to the phase', () => {
  const manifest = [
    { id: 'a', from: 'B0' },
    { id: 'b', from: 'U0' },
    { id: 'c', from: 'B3' },
  ];
  const loaded = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'extra' }];
  assert.deepEqual(
    registry.viewsForPhase(manifest, loaded, 'U').map((v) => v.id),
    ['a', 'b'],
  );
  assert.deepEqual(registry.viewsForPhase(manifest, loaded, null), loaded);
});

test('U0.1: defineView accepts geometries spec|all and probeClicks and keeps them', () => {
  const plain = defineView(good);
  assert.equal(plain.geometries, 'spec');
  assert.equal(plain.probeClicks, false);
  const rich = defineView({ ...good, geometries: 'all', probeClicks: true });
  assert.equal(rich.geometries, 'all');
  assert.equal(rich.probeClicks, true);
  assert.throws(() => defineView({ ...good, geometries: 'some' }), /geometries/);
  assert.throws(() => defineView({ ...good, probeClicks: 'yes' }), /probeClicks/);
});

test('U0.1: required-views.json carries the 27 U0.3 views from U0 and --phase U needs them', () => {
  const manifest = JSON.parse(
    fs.readFileSync(new URL('./required-views.json', import.meta.url), 'utf8'),
  );
  const u0 = manifest.filter((entry) => entry.from === 'U0');
  assert.equal(u0.length, 27);
  assert.equal(new Set(manifest.map((entry) => entry.id)).size, manifest.length);
  for (const id of ['reader-search-open', 'sidebar-all-8', 'library-card-fresh', 'reader-quiet']) {
    assert.ok(
      u0.some((entry) => entry.id === id),
      id,
    );
  }
  // Until the modules arrive --require-all --phase U is deliberately red (the 3 older views are covered).
  const missing = missingRequiredViews(manifest, [], undefined, { phase: 'U' });
  assert.equal(missing.length, 3 + 27);
});

test('U0.3: every required U0 view has a shipped module and no view module is an orphan', async () => {
  const dir = fileURLToPath(new URL('./views/', import.meta.url));
  const manifest = JSON.parse(
    fs.readFileSync(new URL('./required-views.json', import.meta.url), 'utf8'),
  );
  const views = await loadViews(dir);
  // If the module of a required U0 id is missing this test must be RED.
  assert.deepEqual(missingRequiredViews(manifest, views, undefined, { phase: 'U' }), []);
  // The reverse: every loaded module must be declared in the manifest (no orphan view files).
  const declared = new Set(manifest.map((entry) => entry.id));
  for (const view of views) {
    assert.ok(
      declared.has(view.id),
      `view module ${view.id} is not declared in required-views.json`,
    );
  }
});
