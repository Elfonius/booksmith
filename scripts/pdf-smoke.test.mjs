// Pass decision for the default (first page) mode: `defaultModePass` pure-function
// tests. No exe, browser, network or PDF needed; runs in CI with
// `node --test "scripts/**/*.test.mjs"`.
import assert from 'node:assert/strict';
import test from 'node:test';

import { defaultModePass } from './pdf-smoke.mjs';

const SIZE = 2048;

/** The real summary format of the default mode (field names at the end of main()). */
function baseSummary() {
  return {
    label: 'fixture',
    file: '<repo>/test.pdf',
    sizeBytes: SIZE,
    runs: [
      { run: 1, firstPageMs: 900, consoleErrors: 0, status416: 0, externalRequestCount: 0 },
      { run: 2, firstPageMs: 1100, consoleErrors: 0, status416: 0, externalRequestCount: 0 },
      { run: 3, firstPageMs: 1000, consoleErrors: 0, status416: 0, externalRequestCount: 0 },
    ],
    externalHosts: [],
    externalRequestCount: 0,
    medianMs: 1000,
    maxMs: 1100,
    minMs: 900,
    under3s: true,
    timestamp: '2026-10-31T00:00:00.000Z',
  };
}

const pass = (overrides = {}) => defaultModePass({ ...baseSummary(), ...overrides }, SIZE);

test('tüm ölçütler sağlanıyor → true', () => {
  assert.equal(pass(), true);
});

test('under3s false (3 s eşiği kaçtı) → false', () => {
  assert.equal(pass({ under3s: false }), false);
});

test('under3s ölçülmedi (null) → false', () => {
  assert.equal(pass({ under3s: null }), false);
});

test('bir koşuda konsol hatası var → false', () => {
  const summary = baseSummary();
  summary.runs[1].consoleErrors = 1;
  assert.equal(defaultModePass(summary, SIZE), false);
});

test('dış istek sayısı > 0 → false', () => {
  assert.equal(pass({ externalRequestCount: 2 }), false);
});

test('416 yanıtı olan koşu → false', () => {
  const summary = baseSummary();
  summary.runs[2].status416 = 1;
  assert.equal(defaultModePass(summary, SIZE), false);
});

test('medyan süre yok (null) → false', () => {
  assert.equal(pass({ medianMs: null }), false);
});

test('maks süre yok (null) → false', () => {
  assert.equal(pass({ maxMs: null }), false);
});

test('özet başka boyuttaki dosyaya ait → false', () => {
  assert.equal(defaultModePass(baseSummary(), SIZE + 1), false);
});

test('hiç koşu yok → false', () => {
  assert.equal(pass({ runs: [] }), false);
});

test('özet nesne değil → false', () => {
  assert.equal(defaultModePass(null, SIZE), false);
});
