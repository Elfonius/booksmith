// Matrix: item classification, cell findings and the known-finding latch. Dependency-free.
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  applyKnown,
  cellChecks,
  cellFindings,
  classifyElements,
  expectedShotSize,
  validateKnown,
} from './matrix.mjs';

const el = (over = {}) => ({
  selector: 'div.x',
  scrollWidth: 120,
  clientWidth: 100,
  width: 100,
  height: 20,
  overflowX: 'hidden',
  textOverflow: 'clip',
  clip: 'auto',
  clipPath: 'none',
  ellipsisMarker: false,
  artCrop: false,
  text: '',
  cuts: [],
  ...over,
});

test('classifyElements reports a clipped element with the elements that are cut off', () => {
  const out = classifyElements([
    el({ selector: 'div.bs-lib-scroll', cuts: [{ selector: 'div.bs-bk', cut: 12 }] }),
  ]);
  assert.equal(out.clipped.length, 1);
  assert.equal(out.clipped[0].selector, 'div.bs-lib-scroll');
  assert.deepEqual(out.clipped[0].cuts, [{ selector: 'div.bs-bk', cut: 12 }]);
});

test('classifyElements ignores elements that do not overflow or are not overflow hidden/clip', () => {
  const out = classifyElements([
    el({ scrollWidth: 101 }),
    el({ overflowX: 'visible' }),
    el({ overflowX: 'auto' }),
    el({ width: 0, height: 0 }),
  ]);
  assert.deepEqual(out.clipped, []);
  assert.deepEqual(out.truncated, []);
});

test('classifyElements: ellipsis text is a truncation finding, not an exemption', () => {
  const out = classifyElements([
    el({ selector: 'span.t', textOverflow: 'ellipsis', text: 'A very long title' }),
  ]);
  assert.deepEqual(out.clipped, []);
  assert.equal(out.truncated.length, 1);
  assert.equal(out.truncated[0].selector, 'span.t');
  assert.equal(out.truncated[0].text, 'A very long title');
});

test('classifyElements: only the data-ellipsis marker exempts a truncation', () => {
  const out = classifyElements([
    el({ textOverflow: 'ellipsis', ellipsisMarker: true }),
    el({ ellipsisMarker: true }),
  ]);
  assert.deepEqual(out.clipped, []);
  assert.deepEqual(out.truncated, []);
});

test('classifyElements: sr-only is detected by computed style, not by size alone', () => {
  const out = classifyElements([
    el({ selector: 'a', clip: 'rect(0px, 0px, 0px, 0px)', width: 2, height: 2 }),
    el({ selector: 'b', clipPath: 'inset(50%)', width: 1, height: 1 }),
    el({ selector: 'c', width: 1, height: 1, clip: 'rect(1px, 1px, 1px, 1px)' }),
    el({ selector: 'f', width: 1, height: 1 }),
    el({ selector: 'd', width: 3, height: 3 }),
    el({ selector: 'e', clip: 'rect(0px, 0px, 0px, 0px)', width: 300, height: 40 }),
  ]);
  assert.equal(out.srOnly, 4);
  assert.deepEqual(
    out.clipped.map((c) => c.selector),
    ['f', 'd'],
  );
});

test('U0.2: the diorama clip exemption is gone: an art crop is a clipped finding like any other', () => {
  const out = classifyElements([el({ selector: 'div.bs-lib-diorama-clip', artCrop: true })]);
  assert.equal(out.clipped.length, 1);
  assert.equal(out.clipped[0].selector, 'div.bs-lib-diorama-clip');
  assert.equal(out.allowedClips, undefined);
});

const clean = {
  pxProduct: 2,
  scrollW: 1440,
  innerW: 1440,
  clippedList: [],
  truncatedList: [],
  consoleErrors: 0,
  externalRequests: 0,
  axeList: [],
  axeError: null,
};

test('cellChecks: an axe scan error, truncation and a missing baseline each fail the cell', () => {
  const ok = {
    pxProduct: 2,
    scrollW: 1,
    innerW: 1,
    clipped: 0,
    consoleErrors: 0,
    externalRequests: 0,
    axeViolations: 0,
  };
  const out = cellChecks({ ...ok, axeError: 'boom' });
  assert.equal(out.ok, false);
  assert.match(out.failures[0], /axe.*scan failed.*boom/);
  assert.equal(cellChecks({ ...ok, truncated: 0 }).ok, true);
  const trunc = cellChecks({ ...ok, truncated: 2 });
  assert.equal(trunc.ok, false);
  assert.match(trunc.failures[0], /text-truncated.*2/);
  assert.match(cellChecks({ ...ok, diffPixels: Infinity }).failures[0], /baseline.*missing/);
});

test('cellFindings emits one finding per element/rule and one per scalar failure', () => {
  assert.deepEqual(cellFindings(clean), []);
  const findings = cellFindings({
    ...clean,
    pxProduct: 1.25,
    clippedList: [{ selector: 'div.a', cuts: [{ selector: 'div.b', cut: 9 }] }],
    truncatedList: [{ selector: 'span.t', text: 'x' }],
    axeList: [{ id: 'aria-required-children', targets: ['#bs-lib-list', '#other'] }],
    consoleErrors: 1,
  });
  assert.deepEqual(
    findings.map((x) => `${x.check}|${x.selector}${x.cut ? `>${x.cut}` : ''}`),
    [
      'px|',
      'clipped|div.a>div.b',
      'text-truncated|span.t',
      'console|',
      'axe:aria-required-children|#bs-lib-list',
      'axe:aria-required-children|#other',
    ],
  );
  assert.match(findings[1].detail, /div\.b.*9/);
  assert.equal(
    cellFindings({ ...clean, axeError: 'x' }).some((x) => x.check === 'axe-scan'),
    true,
  );
});

const cell = (name, view, findings) => ({ name, view, findings });
const f = (check, selector = '') => ({ check, selector, detail: '' });
const entry = (over = {}) => ({
  view: 'v',
  check: 'clipped',
  selector: 'div.a',
  cells: '*',
  bug: 'F2',
  why: 'w',
  ...over,
});

test('applyKnown: failures fully covered by known entries are KNOWN and do not fail', () => {
  const out = applyKnown(
    [cell('v-a.png', 'v', [f('clipped', 'div.a')]), cell('v-b.png', 'v', [])],
    [entry()],
  );
  assert.deepEqual(
    out.cells.map((c) => c.status),
    ['known', 'pass'],
  );
  assert.deepEqual(out.stale, []);
  assert.deepEqual(out.cells[0].newFindings, []);
  assert.equal(out.cells[0].knownFindings[0].bug, 'F2');
});

test('applyKnown: any finding not covered is NEW and fails the cell, even next to a known one', () => {
  const out = applyKnown(
    [cell('v-a.png', 'v', [f('clipped', 'div.a'), f('clipped', 'div.other'), f('console')])],
    [entry()],
  );
  assert.equal(out.cells[0].status, 'fail');
  assert.deepEqual(
    out.cells[0].newFindings.map((x) => x.selector || x.check),
    ['div.other', 'console'],
  );
});

test('applyKnown: a known entry that matches nothing is STALE (only when its view ran)', () => {
  const out = applyKnown(
    [cell('v-a.png', 'v', [])],
    [
      entry({ selector: 'div.gone' }),
      entry({ view: 'other-view', check: 'axe:x', selector: '#y' }),
    ],
  );
  assert.deepEqual(
    out.stale.map((s) => s.selector),
    ['div.gone'],
  );
});

test('applyKnown: cells scope supports wildcards; a finding outside the scope is NEW', () => {
  const out = applyKnown(
    [
      cell('v-smithy-night-en-100.png', 'v', [f('clipped', 'div.a')]),
      cell('v-minimal-dark-en-100.png', 'v', [f('clipped', 'div.a')]),
    ],
    [entry({ cells: ['v-smithy-*'] })],
  );
  assert.deepEqual(
    out.cells.map((c) => c.status),
    ['known', 'fail'],
  );
  assert.deepEqual(out.stale, []);
});

test('validateKnown requires view, check, selector, cells, bug and why', () => {
  const good = entry();
  assert.deepEqual(validateKnown([good]), [good]);
  for (const key of ['view', 'check', 'cells', 'bug', 'why']) {
    assert.throws(() => validateKnown([{ ...good, [key]: undefined }]), new RegExp(key));
  }
  assert.throws(() => validateKnown([{ ...good, cells: [] }]), /cells/);
  assert.throws(() => validateKnown({}), /array/);
});

test('shipped matrix-known.json is valid', async () => {
  const { readFileSync } = await import('node:fs');
  const list = JSON.parse(readFileSync(new URL('./matrix-known.json', import.meta.url), 'utf8'));
  validateKnown(list);
});

test('expectedShotSize is css viewport x emulated devicePixelRatio', () => {
  assert.deepEqual(expectedShotSize({ width: 1152, height: 720, dsf: 1.25 }), {
    width: 1440,
    height: 900,
  });
  assert.deepEqual(expectedShotSize({ width: 720, height: 450, dsf: 2 }), {
    width: 1440,
    height: 900,
  });
  assert.deepEqual(expectedShotSize({ width: 1440, height: 900, dsf: 1 }), {
    width: 1440,
    height: 900,
  });
});

test('a screenshot whose pixel size does not match viewport x dsf fails the cell and is a finding', () => {
  const base = {
    pxProduct: 2,
    scrollW: 1,
    innerW: 1,
    clipped: 0,
    consoleErrors: 0,
    externalRequests: 0,
    axeViolations: 0,
  };
  const shotSize = {
    actual: { width: 1800, height: 1125 },
    expected: { width: 1440, height: 900 },
  };
  const out = cellChecks({ ...base, shotSize });
  assert.equal(out.ok, false);
  assert.match(out.failures[0], /shot.*1800x1125.*1440x900/);
  assert.equal(
    cellChecks({ ...base, shotSize: { actual: shotSize.expected, expected: shotSize.expected } })
      .ok,
    true,
  );
  assert.deepEqual(
    cellFindings({ shotSize }).map((x) => x.check),
    ['shot-size'],
  );
});

test('cellFindings: one finding per cut child under the same clipper; the no-cut case has an empty cut', () => {
  const findings = cellFindings({
    ...clean,
    clippedList: [
      {
        selector: 'div.board',
        cuts: [
          { selector: 'span.glow', cut: 24 },
          { selector: 'div.bs-bk-cover', cut: 40 },
        ],
      },
      { selector: 'div.other', cuts: [] },
    ],
  });
  assert.deepEqual(
    findings.map((x) => `${x.selector}>${x.cut}`),
    ['div.board>span.glow', 'div.board>div.bs-bk-cover', 'div.other>'],
  );
});

test('applyKnown: the known entry is keyed on the cut child; another child under the same clipper is NEW', () => {
  const known = [entry({ selector: 'div.board', cut: 'span.glow' })];
  const clipped = (cutSel) => ({
    check: 'clipped',
    selector: 'div.board',
    cut: cutSel,
    detail: '',
  });
  const out = applyKnown(
    [
      cell('v-a.png', 'v', [clipped('span.glow')]),
      cell('v-b.png', 'v', [clipped('span.glow'), clipped('div.bs-bk-cover')]),
    ],
    known,
  );
  assert.deepEqual(
    out.cells.map((c) => c.status),
    ['known', 'fail'],
  );
  assert.deepEqual(
    out.cells[1].newFindings.map((x) => x.cut),
    ['div.bs-bk-cover'],
  );
  // If the input has no `cut`, it matches only a finding with no cut item.
  const loose = applyKnown(
    [cell('v-a.png', 'v', [clipped('span.glow')])],
    [entry({ selector: 'div.board' })],
  );
  assert.equal(loose.cells[0].status, 'fail');
});

test('validateKnown accepts an optional string cut and rejects a non-string cut', () => {
  assert.doesNotThrow(() => validateKnown([entry({ cut: 'span.glow' })]));
  assert.throws(() => validateKnown([entry({ cut: 5 })]), /cut/);
});

test('cellChecks and cellFindings also fail a North Star PNG with the wrong size', () => {
  const base = {
    pxProduct: 2,
    scrollW: 1,
    innerW: 1,
    clipped: 0,
    consoleErrors: 0,
    externalRequests: 0,
    axeViolations: 0,
  };
  const nsShotSize = {
    actual: { width: 1500, height: 900 },
    expected: { width: 1440, height: 900 },
  };
  const out = cellChecks({ ...base, nsShotSize });
  assert.equal(out.ok, false);
  assert.match(out.failures[0], /north star.*1500x900.*1440x900/i);
  assert.deepEqual(
    cellFindings({ nsShotSize }).map((x) => x.check),
    ['ns-shot-size'],
  );
});

test('summarizeCells: failedCells counts only NEW failures, known cells are reported separately', async () => {
  const { summarizeCells } = await import('./matrix.mjs');
  const mk = (status, ok) => ({ status, checks: { ok, failures: ok ? [] : ['x'] }, measures: {} });
  const s = summarizeCells([mk('pass', true), mk('known', false), mk('fail', false)]);
  assert.equal(s.failedCells, 1);
  assert.equal(s.knownCells, 1);
  assert.equal('newFailedCells' in s, false);
});
