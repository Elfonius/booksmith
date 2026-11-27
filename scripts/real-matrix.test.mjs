// Pure parts of real-matrix.mjs: view order and the single-instance lock wait. No exe or browser needed.
import assert from 'node:assert/strict';
import test from 'node:test';

import { orderViews, waitForExeFree } from './real-matrix.mjs';

test('orderViews puts empty-data views before seeded ones, then by id', () => {
  const ordered = orderViews([
    { id: 'reader', data: 'seeded' },
    { id: 'library-empty', data: 'empty' },
    { id: 'library', data: 'seeded' },
  ]);
  assert.deepEqual(
    ordered.map((v) => v.id),
    ['library-empty', 'library', 'reader'],
  );
});

test('waitForExeFree returns at once, without polling or logging, when no app process runs or the count is unknown', async () => {
  for (const count of [0, -1]) {
    let naps = 0;
    const logs = [];
    const out = await waitForExeFree({
      count: () => count,
      nap: async () => {
        naps += 1;
      },
      log: (line) => logs.push(line),
    });
    assert.equal(naps, 0);
    assert.deepEqual(logs, []);
    assert.equal(typeof out.waitedMs, 'number');
  }
});

test('waitForExeFree polls until the process is gone and announces the wait once', async () => {
  const counts = [2, 2, 1, 0];
  const logs = [];
  let naps = 0;
  await waitForExeFree({
    count: () => counts.shift(),
    nap: async () => {
      naps += 1;
    },
    log: (line) => logs.push(line),
  });
  assert.equal(naps, 3);
  assert.equal(logs.length, 1);
});

test('waitForExeFree gives up after the upper bound', async () => {
  await assert.rejects(
    waitForExeFree({ count: () => 1, nap: async () => {}, maxMs: 0, log: () => {} }),
    /still running/,
  );
});
