// gen-notices pure-logic tests (no network, no cargo): SPDX classification, text normalization, policy check.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  checkPolicy,
  classifyLicense,
  normalizeText,
  parseSpdx,
  unrarDisplayText,
} from './gen-notices.mjs';

test('permissive expressions have severity 0', () => {
  for (const expr of [
    'MIT',
    'MIT OR Apache-2.0',
    'Apache-2.0/MIT',
    '(MIT OR Apache-2.0) AND Unicode-3.0',
    'Zlib',
    'OFL-1.1',
  ]) {
    assert.equal(classifyLicense(expr).severity, 0, expr);
  }
});

test('an OR with a permissive alternative is permissive; AND keeps the strongest term', () => {
  assert.equal(classifyLicense('MIT OR Apache-2.0 OR LGPL-2.1-or-later').severity, 0);
  assert.equal(classifyLicense('MIT AND GPL-3.0-only').severity, 2);
  assert.equal(classifyLicense('GPL-2.0-only OR LGPL-2.1-only').severity, 2);
});

test('GPL, AGPL and LGPL are strong copyleft, also with an exception clause', () => {
  for (const expr of [
    'GPL-3.0-or-later',
    'AGPL-3.0',
    'LGPL-2.1',
    'GPL-2.0-only WITH Liberation-font-exception',
  ]) {
    assert.equal(classifyLicense(expr).severity, 2, expr);
  }
});

test('MPL is weak copyleft; missing or broken expressions are unknown', () => {
  assert.equal(classifyLicense('MPL-2.0').severity, 1);
  assert.equal(classifyLicense(null).severity, 3);
  assert.equal(classifyLicense('').severity, 3);
  assert.equal(classifyLicense('MIT OR (').severity, 3);
});

test('parseSpdx builds an OR/AND tree', () => {
  assert.deepEqual(parseSpdx('MIT OR Apache-2.0'), {
    op: 'OR',
    items: [{ id: 'MIT' }, { id: 'Apache-2.0' }],
  });
});

test('normalizeText unifies line endings and trims the ends but keeps inner trailing spaces', () => {
  assert.equal(normalizeText('\uFEFF\r\n  a \r\nb\r\n\r\n'), '  a \nb');
});

test('checkPolicy fails on unreviewed strong copyleft and on stale reviews, passes a reviewed one', () => {
  const comp = (name, license) => ({ name, version: '1', license, texts: ['x'], kind: 'rust' });
  assert.equal(checkPolicy([comp('a', 'GPL-3.0')], { reviewed: [] }).failed, true);
  assert.equal(
    checkPolicy([comp('a', 'GPL-3.0')], { reviewed: [{ name: 'a', reason: 'r' }] }).failed,
    false,
  );
  assert.equal(
    checkPolicy([comp('a', 'MIT')], { reviewed: [{ name: 'a', reason: 'r' }] }).failed,
    true,
  );
  assert.equal(checkPolicy([comp('a', 'MIT')], { reviewed: [] }).failed, false);
});

test('unrarDisplayText drops only the ASCII banner and keeps every license clause verbatim', () => {
  const clauses = '      The source code of UnRAR utility is freeware. This means:\n\n   1. clause';
  const full = ` ******  banner\n ~~~~~~\n\n${clauses}`;
  assert.equal(unrarDisplayText(full), clauses);
  assert.throws(() => unrarDisplayText('something else'));
});
