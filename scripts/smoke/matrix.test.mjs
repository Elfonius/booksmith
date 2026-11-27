// Matrix pure parts: cell list, missing cell, cell checks, report, flag parsing.
// Dependency-free: no browser, exe or npm package is needed.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { cellName, SCALES, THEMES } from '../lib/shots.mjs';
import * as shots from '../lib/shots.mjs';
import {
  cellChecks,
  classifyElements,
  cellFindings,
  matrixCells,
  missingCells,
  parseMatrixArgs,
  reportMarkdown,
  summarizeCells,
  themeLangMismatch,
  validateKnown,
} from './matrix.mjs';
import * as matrix from './matrix.mjs';
import { loadViews, missingRequiredViews } from './view-registry.mjs';

test('matrixCells is views x 4 themes x 2 langs x 3 scales', () => {
  const cells = matrixCells({
    views: ['library', 'reader', 'library-empty'],
    themes: THEMES,
    langs: ['en', 'tr'],
    scales: SCALES,
  });
  assert.equal(cells.length, 72);
  assert.equal(new Set(cells.map((c) => cellName(c))).size, 72);
});

test('missingCells reports exactly the cells that were not produced', () => {
  const cells = matrixCells({
    views: ['library'],
    themes: THEMES,
    langs: ['en', 'tr'],
    scales: SCALES,
  });
  const produced = cells.slice(1).map((c) => ({ name: cellName(c) }));
  assert.deepEqual(missingCells(cells, produced).map(cellName), [cellName(cells[0])]);
  assert.deepEqual(
    missingCells(
      cells,
      cells.map((c) => ({ name: cellName(c) })),
    ),
    [],
  );
});

const ok = {
  pxProduct: 2,
  scrollW: 1440,
  innerW: 1440,
  clipped: 0,
  consoleErrors: 0,
  externalRequests: 0,
  axeViolations: 0,
};

test('cellChecks passes a clean cell and flags every failure class separately', () => {
  assert.deepEqual(cellChecks(ok), { ok: true, failures: [] });
  assert.equal(cellChecks({ ...ok, pxProduct: 1.25 }).failures.length, 1);
  assert.equal(cellChecks({ ...ok, scrollW: 1500 }).failures.length, 1);
  assert.equal(cellChecks({ ...ok, clipped: 2 }).failures.length, 1);
  assert.equal(cellChecks({ ...ok, axeViolations: 3 }).failures.length, 1);
  assert.equal(cellChecks({ ...ok, consoleErrors: 1 }).failures.length, 1);
  assert.equal(cellChecks({ ...ok, externalRequests: 1 }).failures.length, 1);
  // The number of measured classes is 6 (px, overflow, clipping, console, external request, axe).
  assert.equal(
    cellChecks({
      pxProduct: 1.25,
      scrollW: 1500,
      innerW: 1440,
      clipped: 1,
      consoleErrors: 1,
      externalRequests: 1,
      axeViolations: 1,
    }).failures.length,
    6,
  );
});

test('cellChecks adds a diff failure only when diffPixels is supplied and positive', () => {
  assert.deepEqual(cellChecks({ ...ok, diffPixels: 0 }), { ok: true, failures: [] });
  const diff = cellChecks({ ...ok, diffPixels: 12 });
  assert.equal(diff.ok, false);
  assert.match(diff.failures[0], /diff.*12/);
});

test('cellChecks treats float noise around an integer device pixel as integer', () => {
  assert.equal(cellChecks({ ...ok, pxProduct: 3.0000000001 }).ok, true);
  assert.equal(cellChecks({ ...ok, pxProduct: Number.NaN }).ok, false);
});

test('cellChecks failure messages name the failing class and the number', () => {
  const { failures } = cellChecks({ ...ok, clipped: 2, scrollW: 1500 });
  assert.ok(failures.some((f) => /clipped/.test(f) && /2/.test(f)));
  assert.ok(failures.some((f) => /overflow/.test(f) && /1500/.test(f)));
});

test('reportMarkdown has a header, a separator and exactly one row per cell', () => {
  const md = reportMarkdown([
    { name: 'a.png', checks: { ok: true, failures: [] } },
    { name: 'b.png', checks: { ok: false, failures: ['clipped'] } },
  ]);
  const lines = md
    .trim()
    .split('\n')
    .filter((l) => l.startsWith('|'));
  assert.equal(lines.length, 4);
  assert.match(lines[3], /clipped/);
});

test('reportMarkdown row carries view/theme/lang/scale, files and the review column', () => {
  const cell = { view: 'library', theme: 'smithy-day', lang: 'tr', pct: 125 };
  const md = reportMarkdown([
    {
      ...cell,
      name: cellName(cell),
      checks: { ok: true, failures: [] },
      files: { product: 'product-x.png', ns: 'ns-x.png', compare: 'compare-x.png' },
    },
  ]);
  const row = md.split('\n').filter((l) => l.startsWith('|'))[2];
  for (const part of [
    'library',
    'smithy-day',
    'tr',
    '125',
    'product-x.png',
    'ns-x.png',
    'compare-x.png',
  ]) {
    assert.ok(row.includes(part), `row lacks ${part}: ${row}`);
  }
});

test('summarizeCells counts cells, failures and the measured totals', () => {
  const summary = summarizeCells([
    {
      name: 'a',
      checks: { ok: true, failures: [] },
      measures: { axeViolations: 0, consoleErrors: 0, externalRequests: 0 },
    },
    {
      name: 'b',
      checks: { ok: false, failures: ['x', 'y'] },
      measures: { axeViolations: 2, consoleErrors: 1, externalRequests: 0 },
    },
  ]);
  assert.deepEqual(summary, {
    cells: 2,
    failedCells: 1,
    knownCells: 0,
    failures: 2,
    unmeasuredCells: 0,
    axeViolations: 2,
    axeIncomplete: 0,
    truncated: 0,
    consoleErrors: 1,
    externalRequests: 0,
  });
});

test('shipped views: B0 seeds present with their data, no orphan view files, ids unique', async () => {
  const views = await loadViews(fileURLToPath(new URL('./views/', import.meta.url)));
  const byId = Object.fromEntries(views.map((v) => [v.id, v]));
  // The view set grows: pin only the three baseline seeds (id + data), never the total count.
  assert.equal(byId['library-empty']?.data, 'empty');
  assert.equal(byId.library?.data, 'seeded');
  assert.equal(byId.reader?.data, 'seeded');
  // Every shipped view module is declared in required-views.json (no orphan view files).
  const manifest = JSON.parse(
    readFileSync(fileURLToPath(new URL('./required-views.json', import.meta.url)), 'utf8'),
  );
  const declared = new Set(manifest.map((entry) => entry.id));
  for (const view of views) {
    assert.ok(declared.has(view.id), `view file ${view.id} is not in required-views.json`);
  }
  // Ids are unique (loadViews enforces this too; the test pins the invariant).
  assert.equal(new Set(views.map((v) => v.id)).size, views.length);
});

test('missingRequiredViews lists manifest ids up to a destan that have no module', () => {
  const manifest = [
    { id: 'library', from: 'B0' },
    { id: 'notes', from: 'B4' },
  ];
  assert.deepEqual(missingRequiredViews(manifest, [{ id: 'library' }], 'B4'), ['notes']);
  assert.deepEqual(missingRequiredViews(manifest, [{ id: 'library' }], 'B0'), []);
  assert.deepEqual(missingRequiredViews(manifest, [{ id: 'library' }]), ['notes']);
});

test('shipped required-views.json is well formed and B0 is fully covered by shipped modules', async () => {
  const manifest = JSON.parse(
    readFileSync(fileURLToPath(new URL('./required-views.json', import.meta.url)), 'utf8'),
  );
  assert.ok(Array.isArray(manifest) && manifest.length >= 3);
  for (const entry of manifest) {
    assert.match(entry.id, /^[a-z][a-z0-9-]*$/);
    assert.match(entry.from, /^[BU]\d+$/);
  }
  assert.equal(new Set(manifest.map((e) => e.id)).size, manifest.length);
  const views = await loadViews(fileURLToPath(new URL('./views/', import.meta.url)));
  assert.deepEqual(missingRequiredViews(manifest, views, 'B0'), []);
  assert.ok(missingRequiredViews(manifest, views).length > 0);
});

test('parseMatrixArgs reads flags in both --k v and --k=v forms', () => {
  assert.deepEqual(parseMatrixArgs([]), {
    views: null,
    requireAll: false,
    upTo: null,
    baseline: null,
    compare: null,
    tolerance: 0,
    port: null,
    keep: false,
    dataDir: null,
    geoms: null,
    quick: false,
    phase: null,
    package: null,
    target: 'exe',
  });
  const a = parseMatrixArgs([
    '--views',
    'library,reader',
    '--require-all',
    '--baseline=C:/x/base',
    '--tolerance',
    '3',
    '--upto',
    'B2',
  ]);
  assert.deepEqual(a.views, ['library', 'reader']);
  assert.equal(a.requireAll, true);
  assert.equal(a.baseline, 'C:/x/base');
  assert.equal(a.tolerance, 3);
  assert.equal(a.upTo, 'B2');
  assert.deepEqual(parseMatrixArgs(['--', '--views', 'library']).views, ['library']);
  assert.throws(() => parseMatrixArgs(['--tolerance', '999']), /tolerance/);
  assert.throws(() => parseMatrixArgs(['--baseline', 'a', '--compare', 'b']), /baseline.*compare/);
  assert.throws(() => parseMatrixArgs(['--views']), /views/);
});

// ---------------------------------------------------------------- measured theme/language = what the cell asked for

const cellAsk = { theme: 'smithy-day', lang: 'tr' };

test('I-1: themeLangMismatch is null only when both the measured theme and lang equal the cell', () => {
  const same = { cell: cellAsk, measured: { theme: 'smithy-day', lang: 'tr' } };
  assert.equal(themeLangMismatch(same), null);
  assert.equal(themeLangMismatch(undefined), null);
  assert.match(
    themeLangMismatch({ cell: cellAsk, measured: { theme: 'smithy-night', lang: 'tr' } }),
    /smithy-night\/tr.*smithy-day\/tr/,
  );
  assert.match(
    themeLangMismatch({ cell: cellAsk, measured: { theme: 'smithy-day', lang: 'en' } }),
    /smithy-day\/en/,
  );
  assert.match(
    themeLangMismatch({ cell: cellAsk, measured: { theme: null, lang: null } }),
    /\(none\)\/\(none\)/,
  );
});

test('I-1: a cell rendered in another theme or lang fails theme-lang even when every other check passes', () => {
  assert.deepEqual(
    cellChecks({
      ...ok,
      themeLang: { cell: cellAsk, measured: { theme: 'smithy-day', lang: 'tr' } },
    }),
    { ok: true, failures: [] },
  );
  for (const measured of [
    { theme: 'smithy-night', lang: 'tr' },
    { theme: 'smithy-day', lang: 'en' },
    { theme: null, lang: null },
  ]) {
    const result = cellChecks({ ...ok, themeLang: { cell: cellAsk, measured } });
    assert.equal(result.ok, false);
    assert.equal(result.failures.length, 1);
    assert.match(result.failures[0], /^theme-lang:/);
    const findings = cellFindings({ themeLang: { cell: cellAsk, measured } });
    assert.deepEqual(
      findings.map((f) => f.check),
      ['theme-lang'],
    );
  }
});

test('I-1: theme-lang and console-listener are harness guards and can never be a known finding', () => {
  for (const check of ['theme-lang', 'console-listener']) {
    assert.throws(
      () =>
        validateKnown([{ view: 'library', check, selector: '', cells: '*', bug: 'X', why: 'y' }]),
      /cannot be a known finding/,
    );
  }
  assert.doesNotThrow(() =>
    validateKnown([
      { view: 'library', check: 'clipped', selector: 'a', cells: '*', bug: 'X', why: 'y' },
    ]),
  );
});

// ---------------------------------------------------------------- live evidence of the console listener

test('M-2: a cell fails console-listener when the probe was not captured; true or absent is fine', () => {
  const bad = cellChecks({ ...ok, consoleProbe: false });
  assert.equal(bad.ok, false);
  assert.match(bad.failures[0], /^console-listener:/);
  assert.deepEqual(
    cellFindings({ consoleProbe: false }).map((f) => f.check),
    ['console-listener'],
  );
  assert.equal(cellChecks({ ...ok, consoleProbe: true }).ok, true);
  assert.equal(cellChecks(ok).ok, true);
});

test('matrix --port is optional: absent means a free port per launch', () => {
  assert.equal(parseMatrixArgs([]).port, null);
  assert.equal(parseMatrixArgs(['--port', '19400']).port, 19400);
  assert.equal(parseMatrixArgs(['--port=19401']).port, 19401);
});

// ---------------------------------------------------------------- geometry axis, flags, examined

const LANGS = ['en', 'tr'];

test('U0.1: a view with geometries "all" has 4 themes x 2 langs x (3 scales + 7 geometries) = 80 cells; "spec" has 24', () => {
  const all = matrixCells({
    views: [{ id: 'reader-search-open', geometries: 'all' }],
    themes: THEMES,
    langs: LANGS,
    scales: SCALES,
  });
  assert.equal(all.length, 80);
  assert.equal(new Set(all.map(cellName)).size, 80);
  assert.equal(all.filter((c) => c.geom !== undefined).length, 56);
  assert.equal(all.filter((c) => c.pct !== undefined).length, 24);
  assert.ok(cellName(all.find((c) => c.geom === 'win1200')).endsWith('-win1200.png'));
  const spec = matrixCells({
    views: [{ id: 'reader-selection', geometries: 'spec' }],
    themes: THEMES,
    langs: LANGS,
    scales: SCALES,
  });
  assert.equal(spec.length, 24);
  assert.ok(spec.every((c) => c.geom === undefined));
});

test('U0.1: mixed views and the top-level geometries option give the 1 504-cell full matrix shape', () => {
  const views = [
    ...Array.from({ length: 14 }, (_, i) => ({ id: `all-${i}`, geometries: 'all' })),
    ...Array.from({ length: 13 }, (_, i) => ({ id: `spec-${i}`, geometries: 'spec' })),
    'library-empty',
    'library',
    'reader',
  ];
  const cells = matrixCells({ views, themes: THEMES, langs: LANGS, scales: SCALES });
  assert.equal(cells.length, 14 * 80 + 13 * 24 + 3 * 24);
  assert.equal(cells.length, 1504);
  // The top-level option applies to plain-string views; if an array is given only those geometries.
  const some = matrixCells({
    views: ['x'],
    themes: THEMES,
    langs: LANGS,
    scales: SCALES,
    geometries: shots.GEOMETRIES.filter((g) => g.id === 'win1200' || g.id === 'mid720'),
  });
  assert.equal(some.length, 4 * 2 * (3 + 2));
});

test('U0.1: --quick is exactly smithy-night + minimal-light x en + tr = 4 cells per scale/geometry', () => {
  assert.deepEqual([...matrix.QUICK_THEMES], ['smithy-night', 'minimal-light']);
  assert.deepEqual([...matrix.QUICK_LANGS], ['en', 'tr']);
  const axes = matrix.cellAxes({ quick: true });
  assert.deepEqual([...axes.themes], ['smithy-night', 'minimal-light']);
  assert.deepEqual([...axes.langs], ['en', 'tr']);
  assert.deepEqual([...matrix.cellAxes({ quick: false }).themes], [...THEMES]);
  const cells = matrixCells({
    views: [{ id: 'v', geometries: 'all' }],
    ...matrix.cellAxes({ quick: true }),
    scales: SCALES,
  });
  assert.equal(cells.length, 4 * (3 + 7));
});

test('U0.1: parseMatrixArgs reads --geoms, --quick, --phase, --package and --target', () => {
  const a = parseMatrixArgs(['--geoms', 'win1200,mid720', '--quick', '--target', 'mock']);
  assert.deepEqual(a.geoms, ['win1200', 'mid720']);
  assert.equal(a.quick, true);
  assert.equal(a.phase, null);
  assert.equal(a.target, 'mock');
  assert.equal(parseMatrixArgs(['--phase', 'U']).phase, 'U');
  assert.equal(parseMatrixArgs([]).target, 'exe');
  assert.throws(() => parseMatrixArgs(['--geoms', 'win1200,nope']), /unknown geometry nope/);
  assert.throws(() => parseMatrixArgs(['--phase', 'X']), /phase/);
  assert.throws(() => parseMatrixArgs(['--package', 'U1']), /--package needs --phase/);
  assert.throws(() => parseMatrixArgs(['--phase', 'U', '--package', 'one']), /package/);
  // --package is now wired into the matrix (the u-map `since` filter); it used to give a "not wired" error.
  assert.equal(parseMatrixArgs(['--phase', 'U', '--package', 'U1']).package, 'U1');
  assert.throws(() => parseMatrixArgs(['--target', 'cloud']), /target/);
});

test('U0.1: the mock target is labelled as pre-proof and the exe target is not', () => {
  assert.equal(matrix.TARGET_LABELS.mock, 'ön kanıt, gerçek exe değil');
  assert.equal(matrix.TARGET_LABELS.exe, 'real exe');
  const md = reportMarkdown([{ name: 'a.png', checks: { ok: true, failures: [] } }], {
    target: 'mock',
    quick: true,
  });
  assert.match(md, /ön kanıt, gerçek exe değil/);
  assert.match(md, /--quick/);
  assert.doesNotMatch(
    reportMarkdown([{ name: 'a.png', checks: { ok: true, failures: [] } }]),
    /ön kanıt/,
  );
});

test('U0.1: a geometry cell shows its geometry id in the scale column of the report', () => {
  const cell = { view: 'reader', theme: 'smithy-day', lang: 'tr', geom: 'win1200' };
  const md = reportMarkdown([
    { ...cell, name: cellName(cell), checks: { ok: true, failures: [] } },
  ]);
  const row = md.split('\n').filter((l) => l.startsWith('|'))[2];
  assert.ok(row.includes('win1200'), row);
});

test('U0.1: every rule returns { findings, examined }; a result without examined is rejected', () => {
  assert.deepEqual(matrix.validateRuleResult('x', { findings: [], examined: 3 }), {
    findings: [],
    examined: 3,
  });
  assert.throws(() => matrix.validateRuleResult('x', { findings: [] }), /examined/);
  assert.throws(() => matrix.validateRuleResult('x', { findings: [], examined: -1 }), /examined/);
  assert.throws(() => matrix.validateRuleResult('x', { findings: [], examined: 1.5 }), /examined/);
  assert.throws(() => matrix.validateRuleResult('x', { findings: 'no', examined: 1 }), /findings/);
  assert.throws(() => matrix.validateRuleResult('x', null), /x/);
});

test('U0.1: examined 0 (or below minExamined) is unmeasured, never green', () => {
  assert.equal(matrix.isMeasured({ findings: [], examined: 0 }), false);
  assert.equal(matrix.isMeasured({ findings: [], examined: 1 }), true);
  assert.equal(matrix.isMeasured({ findings: [], examined: 2 }, 3), false);
  assert.equal(matrix.isMeasured({ findings: [], examined: 3 }, 3), true);
  // A rule with findings cannot be unmeasured: the violation is shown.
  assert.equal(matrix.isMeasured({ findings: [{ check: 'a' }], examined: 0 }), true);
});

test('U0.1: classifyElements reports how many overflow-clip elements it examined', () => {
  assert.equal(classifyElements([]).examined, 0);
  const el = {
    selector: 'div.a',
    scrollWidth: 100,
    clientWidth: 100,
    width: 100,
    height: 20,
    overflowX: 'hidden',
    textOverflow: 'clip',
    clip: 'auto',
    clipPath: 'none',
    ellipsisMarker: false,
    text: '',
    cuts: [],
  };
  assert.equal(classifyElements([el, { ...el, selector: 'div.b' }]).examined, 2);
});

// ---------------------------------------------------------------- hardening round

const cleanCell = (over = {}) => ({
  name: 'a.png',
  view: 'v',
  findings: [],
  checks: { ok: true, failures: [] },
  ...over,
});

test('fix1: a cell whose rule examined nothing is unmeasured, never pass', () => {
  const out = matrix.applyKnown(
    [
      cleanCell({ name: 'a.png', unmeasured: ['clip'] }),
      cleanCell({ name: 'b.png', unmeasured: [] }),
      cleanCell({ name: 'c.png' }),
    ],
    [],
  );
  assert.deepEqual(
    out.cells.map((c) => c.status),
    ['unmeasured', 'pass', 'pass'],
  );
  // A cell with a finding keeps the finding's status.
  const failing = matrix.applyKnown(
    [
      cleanCell({
        unmeasured: ['clip'],
        findings: [{ check: 'overflow', selector: '', detail: '' }],
      }),
    ],
    [],
  );
  assert.equal(failing.cells[0].status, 'fail');
});

test('fix1: summarizeCells counts unmeasured cells and the report row says UNMEASURED', () => {
  const cells = [
    cleanCell({ name: 'a.png', status: 'unmeasured', unmeasured: ['clip'] }),
    cleanCell({ name: 'b.png', status: 'pass' }),
  ];
  assert.equal(summarizeCells(cells).unmeasuredCells, 1);
  const md = reportMarkdown(cells);
  const rows = md.split('\n').filter((l) => l.startsWith('|'));
  assert.match(rows[2], /UNMEASURED.*clip/);
  assert.match(rows[3], /\| ok \|/);
});

test('fix1: under --phase an unmeasured cell makes the run fail; without --phase it only warns', () => {
  const clean = { failedCells: 0, unmeasuredCells: 0 };
  const none = { missing: 0, stale: 0 };
  assert.equal(typeof matrix.matrixFailed, 'function');
  assert.equal(matrix.matrixFailed({ phase: 'U' }, { ...clean, unmeasuredCells: 1 }, none), true);
  assert.equal(matrix.matrixFailed({ phase: null }, { ...clean, unmeasuredCells: 1 }, none), false);
  assert.equal(matrix.matrixFailed({ phase: 'U' }, clean, none), false);
  assert.equal(matrix.matrixFailed({ phase: null }, { ...clean, failedCells: 1 }, none), true);
  assert.equal(matrix.matrixFailed({ phase: null }, clean, { missing: 1, stale: 0 }), true);
  assert.equal(matrix.matrixFailed({ phase: null }, clean, { missing: 0, stale: 1 }), true);
});

test('fix1: mock and --quick runs can never be a gate: --phase refuses them', () => {
  assert.throws(
    () => parseMatrixArgs(['--phase', 'U', '--target', 'mock']),
    /mock\/quick runs can never be a gate/,
  );
  assert.throws(
    () => parseMatrixArgs(['--phase', 'U', '--quick']),
    /mock\/quick runs can never be a gate/,
  );
  assert.doesNotThrow(() => parseMatrixArgs(['--target', 'mock', '--quick']));
  assert.doesNotThrow(() => parseMatrixArgs(['--phase', 'U', '--target', 'exe']));
});

// ---------------------------------------------------------------- harness hardening

function rgbaShot(width, height, [r, g, b, a = 255] = [0, 0, 0]) {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) data.set([r, g, b, a], i * 4);
  return { width, height, data };
}
function paintRect(img, { x, y, w, h }, [r, g, b, a = 255]) {
  for (let yy = y; yy < y + h; yy += 1)
    for (let xx = x; xx < x + w; xx += 1) img.data.set([r, g, b, a], (yy * img.width + xx) * 4);
  return img;
}
const probeVisible = { visibility: 'visible', opacity: 1, inert: false };

/** Fake page: a real click, a live region, a node list and how many clicks were made. */
function probeWorld(targets) {
  const world = { url: 'app://reader', nodes: [], live: {}, clicks: 0, active: 'body' };
  const snapshot = () => ({
    url: world.url,
    viewport: { w: 1000, h: 800 },
    targets: targets.map((t, index) => ({
      index,
      selector: t.selector,
      rect: t.rect,
      ariaLabel: t.ariaLabel ?? '',
      title: '',
      hasText: false,
      nativeDisabled: false,
      visible: true,
      nav: false,
      href: '',
      navTarget: '',
    })),
    nodes: world.nodes.map((node) => ({ ...node })),
    aria: {},
    live: { ...world.live },
    active: world.active,
    activeIsTarget: false,
    full: 'false:1000x800',
    rootData: 'a',
  });
  const page = {
    async evaluate(fn) {
      if (fn.name === 'probePage') return snapshot();
      if (fn.name === 'blurActive') return undefined;
      throw new Error(`unexpected evaluate ${fn.name}`);
    },
    mouse: {
      async move() {},
      async click(x, y) {
        world.clicks += 1;
        const target = targets.find(
          (t) =>
            x >= t.rect.x && x <= t.rect.x + t.rect.w && y >= t.rect.y && y <= t.rect.y + t.rect.h,
        );
        target?.onClick?.(world);
      },
    },
    keyboard: {
      async press(key) {
        if (key === 'Escape') for (const target of targets) target.onEscape?.(world);
      },
    },
    async goBack() {},
  };
  return { world, page };
}
const probeBase = {
  shot: async () => Buffer.from('frame'),
  pixelRatio: async () => 0,
  waitMs: 120,
  pollMs: 40,
  hoverMs: 0,
  idleMs: 0,
  noiseRatio: 0,
};
const probeTarget = (over = {}) => ({
  selector: 'button[data-act=highlight]',
  rect: { x: 0, y: 0, w: 32, h: 32 },
  ariaLabel: 'Highlight',
  ...over,
});

test('U1 fix: a timed live-region hint is the click effect; inert-hint measures it and restore waits out the hint window', async () => {
  const hint = {
    key: 'span.bs-rd-hint@1,1',
    text: 'Select some text to highlight',
    rect: { x: 0, y: 30, w: 150, h: 16 },
    live: true,
  };
  const { world, page } = probeWorld([
    probeTarget({
      onClick: (w) => {
        w.hintActive = true;
        w.live['span.bs-rd-hint#0'] = hint.text;
        if (!w.nodes.some((node) => node.key === hint.key)) w.nodes.push({ ...hint });
      },
    }),
  ]);
  const naps = [];
  const out = await matrix.probeClickEffects({
    page,
    ...probeBase,
    nap: async (ms) => {
      naps.push(ms);
      // The 3 s hint window in the real product: only a hint wait (>= 3000 ms) finishes it.
      if (ms >= 3000 && world.hintActive === true) {
        world.hintActive = false;
        delete world.live['span.bs-rd-hint#0'];
        world.nodes = world.nodes.filter((node) => node.key !== hint.key);
      }
    },
  });
  assert.equal(out.aborted, null, String(out.aborted));
  assert.equal(out.probes[0].hintShown, true);
  assert.equal(out.probes[0].liveHint, true);
  assert.equal(out.probes[0].otherEffect, false, 'the live hint is not a second effect');
  assert.equal(matrix.clickHasEffect(out.probes).findings.length, 0);
  assert.equal(matrix.inertHint(out.probes).examined, 1);
  assert.deepEqual(matrix.inertHint(out.probes).findings, []);
  assert.ok(naps.includes(3200), `the hint window was waited out: ${naps.join(',')}`);
  assert.equal(world.clicks, 1, 'the click is never repeated (it would restart the hint timer)');
});

test('U1 fix: a live-region change with no hint is still a separate effect (inert-hint stays out)', async () => {
  const { world, page } = probeWorld([
    probeTarget({
      selector: 'button.save',
      ariaLabel: 'Save',
      onClick: (w) => {
        w.live['span.status#0'] = 'Saved';
      },
      onEscape: (w) => {
        delete w.live['span.status#0'];
      },
    }),
  ]);
  const out = await matrix.probeClickEffects({ page, ...probeBase, nap: async () => {} });
  assert.equal(out.aborted, null);
  assert.equal(out.probes[0].hintShown, false);
  assert.equal(out.probes[0].otherEffect, true);
  assert.equal(matrix.inertHint(out.probes).examined, 0);
});

test('U3 fix: a control mostly clipped by the viewport is excluded from blank-control and reported', () => {
  const shot = rgbaShot(100, 100, [240, 240, 240]);
  const base = {
    selector: 'button.bs-rd-tb',
    tag: 'button',
    role: null,
    hasText: false,
    ariaLabel: 'More',
    state: probeVisible,
  };
  // The visible area leaves only ~33% of the inner sample: only filler would be sampled.
  const clipped = matrix.blankControl(
    [
      {
        ...base,
        rect: { x: 90, y: 10, w: 24, h: 24 },
        visibleRect: { x: 90, y: 10, w: 10, h: 24 },
      },
    ],
    shot,
    { dsf: 1 },
  );
  assert.deepEqual(clipped.findings, []);
  assert.equal(clipped.examined, 0);
  assert.equal(clipped.skippedItems.length, 1);
  assert.equal(clipped.skippedItems[0].skipped, 'clipped');
  assert.match(clipped.skippedItems[0].detail, /inner sample/);
  // A fully clipped control is not measured either.
  const gone = matrix.blankControl(
    [{ ...base, rect: { x: 120, y: 10, w: 24, h: 24 }, visibleRect: null }],
    shot,
    { dsf: 1 },
  );
  assert.equal(gone.examined, 0);
  assert.equal(gone.skippedItems[0].skipped, 'clipped');
  // With partial visibility the sample is clipped to the visible region; the visible glyph is found.
  const partialShot = paintRect(
    rgbaShot(100, 100, [240, 240, 240]),
    { x: 18, y: 17, w: 5, h: 5 },
    [0, 0, 0],
  );
  const partial = matrix.blankControl(
    [
      {
        ...base,
        rect: { x: 10, y: 10, w: 24, h: 24 },
        visibleRect: { x: 10, y: 10, w: 24, h: 16 },
      },
    ],
    partialShot,
    { dsf: 1 },
  );
  assert.deepEqual(partial.findings, []);
  assert.equal(partial.examined, 1);
  assert.equal(partial.skippedItems, undefined);
});

test('U15 fix: raster sprites are skipped with a report note; mask glyphs are still compared', () => {
  const shot = rgbaShot(200, 50, [240, 240, 240]);
  paintRect(shot, { x: 8, y: 8, w: 16, h: 16 }, [0, 0, 0]);
  paintRect(shot, { x: 40, y: 8, w: 16, h: 16 }, [0, 0, 0]);
  paintRect(shot, { x: 72, y: 8, w: 12, h: 12 }, [0, 0, 0]);
  const button = (x, selector, iconKind) => ({
    selector,
    group: 'toolbar',
    rect: { x, y: 0, w: 32, h: 32 },
    hasText: false,
    state: probeVisible,
    iconKind,
  });
  // Mixed bar: two raster sprites (16 px ink) + one mask (12 px). The old rule falsely flagged the mask 40/40;
  // the new rule does not measure the rasters, a single mask has no sibling.
  const mixed = matrix.iconSize(
    [
      button(0, 'button.search', 'raster-sprite'),
      button(40, 'button.notes', 'raster-sprite'),
      button(80, 'button.more', 'mask'),
    ],
    shot,
    { dsf: 1 },
  );
  assert.deepEqual(mixed.findings, []);
  assert.equal(mixed.examined, 0);
  assert.deepEqual(
    mixed.skippedItems.map((item) => item.skipped),
    ['raster-sprite', 'raster-sprite'],
  );
  // Three masks are measured against each other: a 12 px glyph is a glyph-height finding against 16 px siblings.
  const maskShot = rgbaShot(200, 50, [240, 240, 240]);
  paintRect(maskShot, { x: 8, y: 8, w: 16, h: 16 }, [0, 0, 0]);
  paintRect(maskShot, { x: 40, y: 8, w: 16, h: 16 }, [0, 0, 0]);
  paintRect(maskShot, { x: 72, y: 10, w: 12, h: 12 }, [0, 0, 0]);
  const masks = matrix.iconSize(
    [button(0, 'button.a', 'mask'), button(40, 'button.b', 'mask'), button(80, 'button.c', 'mask')],
    maskShot,
    { dsf: 1 },
  );
  assert.deepEqual(
    masks.findings.map((f) => [f.selector, f.signature]),
    [['button.c', 'icon-size.glyph-height']],
  );
  assert.equal(masks.skippedItems, undefined);
});

// ---------------------------------------------------------------- quiet bar matrix fix

const quietInventory = () => [
  { id: 'search', status: 'product', since: 'U1', layouts: 'all', phase: 'U' },
  { id: 'zout', status: 'product', since: 'U2', layouts: 'all', phase: 'U' },
];

test('U2 fix: a quiet-hidden toolbar is compared by its DOM controls, not the visibility filter', () => {
  // Quiet reading: bar opacity 0 + pointer-events none, controls in the DOM. The visibility filter stays empty.
  const hidden = {
    present: [],
    domPresent: ['search', 'zout'],
    hidden: true,
    quiet: true,
    layout: 'full',
    moreItems: null,
  };
  const out = matrix.toolbarParity(hidden, quietInventory(), { package: 'U2' });
  assert.deepEqual(out.findings, [], 'a quiet-hidden bar must not report every control missing');
  assert.equal(out.examined, 4, 'domPresent (2) + required (2) are examined');
  // On a visible bar the filter stays as is: a hidden control does not count as "present" (other views are not weakened).
  const visible = { ...hidden, hidden: false, quiet: false };
  assert.equal(
    matrix.toolbarParity(visible, quietInventory(), { package: 'U2' }).findings.length,
    2,
  );
  // In a hidden bar a control that is not in the DOM is still missing (the rule is not vacuous).
  const missing = { ...hidden, domPresent: ['search'] };
  assert.deepEqual(
    matrix
      .toolbarParity(missing, quietInventory(), { package: 'U2' })
      .findings.map((f) => f.selector),
    ['zout'],
  );
});

/** Fake page with a quiet bar: `data-quiet` wakes with a real mouse move (>= 4 px). */
function quietProbeWorld() {
  const world = { quiet: true, pos: { x: 0, y: 0 }, moves: [], nodes: [], clicks: 0 };
  const target = {
    selector: 'button[data-act=highlight]',
    rect: { x: 20, y: 20, w: 32, h: 32 },
    ariaLabel: 'Highlight',
  };
  const snapshot = (n) => ({
    url: 'app://reader',
    viewport: { w: 1000, h: 800 },
    targets: [
      {
        index: 0,
        selector: target.selector,
        rect: target.rect,
        ariaLabel: target.ariaLabel,
        title: '',
        hasText: false,
        nativeDisabled: false,
        visible: !world.quiet,
        nav: false,
        href: '',
        navTarget: '',
      },
    ],
    nodes: world.nodes.map((node) => ({ ...node })),
    aria: {},
    live: {},
    active: 'body',
    activeIsTarget: n === 0,
    full: 'false:1000x800',
    rootData: '[]',
  });
  const page = {
    async evaluate(fn, arg) {
      if (fn.name === 'probePage') return snapshot(arg?.target);
      if (fn.name === 'blurActive') return undefined;
      if (fn.name === 'quietRootPresent') return world.quiet;
      throw new Error(`unexpected evaluate ${fn.name}`);
    },
    mouse: {
      async move(x, y) {
        const moved = Math.hypot(x - world.pos.x, y - world.pos.y);
        world.moves.push(moved);
        world.pos = { x, y };
        if (moved >= 4 && world.quiet) {
          // It wakes in the next task turn like the product (a real-time delay).
          setTimeout(() => {
            world.quiet = false;
          }, 25);
        }
      },
      async click(x, y) {
        world.clicks += 1;
        world.nodes.push({
          key: 'div.effect@1,1',
          text: 'opened',
          rect: { x: 0, y: 60, w: 80, h: 20 },
        });
      },
    },
    keyboard: {
      async press(key) {
        if (key === 'Escape') world.nodes = [];
      },
    },
    async goBack() {},
  };
  return { world, page };
}

test('U1 fix: the probe wakes a quiet toolbar with a real pointer move before reading visibility', async () => {
  const { world, page } = quietProbeWorld();
  const out = await matrix.probeClickEffects({
    page,
    shot: async () => Buffer.from('frame'),
    pixelRatio: async () => 0,
    waitMs: 120,
    pollMs: 40,
    hoverMs: 0,
    idleMs: 0,
    noiseRatio: 0,
  });
  assert.equal(out.aborted, null, String(out.aborted));
  assert.equal(out.probes.length, 1);
  assert.equal(
    out.probes[0].skipped,
    undefined,
    'the woken control is probed, not skipped as hidden',
  );
  assert.equal(out.probes[0].domChanged, true);
  assert.ok(
    world.moves.some((moved) => moved >= 4),
    'a real >= 4 px pointer move woke the bar',
  );
  assert.equal(matrix.clickHasEffect(out.probes).examined, 1);
});
