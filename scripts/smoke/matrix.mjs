// Real-mode screenshot matrix: pure parts. No browser, exe or npm package is needed
// (dependency-free rule); the in-page measurement function is only a function body and is not run here.
import { cellName, GEOMETRIES, THEMES } from '../lib/shots.mjs';
import {
  artFill,
  artPixelEvidence,
  artSquash,
  artVisible,
  blankControl,
  clickHasEffect,
  deriveArtItem,
  devWording,
  iconOnlyHasTitle,
  iconSize,
  inertHint,
  isHiddenState,
  nativeSelect,
  pageTheme,
  quietHidden,
  rectOverlap,
  RULE_IDS,
  selectedDistinct,
  toolbarParity,
  truthText,
  unreachableOverflow,
} from './matrix-rules.mjs';

export { cellName };
// The rule functions (pure decisions) and the in-page collectors live in separate modules; they are exposed from here.
export * from './matrix-rules.mjs';
export * from './matrix-collect.mjs';

/** `--quick`: 2 themes (Smithy night, Minimal light) x 2 languages = 4 cells per scale/geometry. It cannot turn any requirement green. */
export const QUICK_THEMES = Object.freeze(['smithy-night', 'minimal-light']);
export const QUICK_LANGS = Object.freeze(['en', 'tr']);
const ALL_LANGS = Object.freeze(['en', 'tr']);

/** Target labels: a mock target is only preliminary evidence, the package gate passes with the real exe. */
export const TARGET_LABELS = Object.freeze({ exe: 'real exe', mock: 'ön kanıt, gerçek exe değil' });

/** Theme and language axes: a small set with `--quick`, otherwise the full one. */
export function cellAxes({ quick = false } = {}) {
  return quick
    ? { themes: QUICK_THEMES, langs: QUICK_LANGS }
    : { themes: THEMES, langs: ALL_LANGS };
}

/**
 * Rule output contract: each rule returns `{ findings: Finding[], examined: number }`. `examined` is the number of elements the rule
 * actually looked at (a non-negative integer); if missing or malformed, `TypeError`.
 */
export function validateRuleResult(ruleId, result) {
  const where = `rule ${ruleId}`;
  if (result === null || typeof result !== 'object') {
    throw new TypeError(`${where}: result must be { findings, examined }`);
  }
  if (!Array.isArray(result.findings)) throw new TypeError(`${where}: findings must be an array`);
  if (!Number.isInteger(result.examined) || result.examined < 0) {
    throw new TypeError(
      `${where}: examined must be a non-negative integer, got ${String(result.examined)}`,
    );
  }
  return result;
}

/**
 * Was the rule measured? If `examined < minExamined` (default 1) it is `unmeasured`: never counted as green. A rule with findings
 * has shown a violation, so it counts as measured.
 */
export function isMeasured(result, minExamined = 1) {
  return result.findings.length > 0 || result.examined >= minExamined;
}

/**
 * The prefix of the entry added to a cell's `unmeasured` list when the view could not establish the state in `prepare`: clean rules measured
 * in the wrong state can never turn the cell green; it also fails a `--phase` run (the unmeasured->fail path).
 * Example entry: `stateNotEstablished: the search control is disabled`.
 */
export const STATE_NOT_ESTABLISHED_PREFIX = 'stateNotEstablished: ';

/** Converts the `geometries` option to a geometry array: `'all'` is seven geometries, `'spec'`/empty is none, an array is kept as is. */
function resolveGeometries(option) {
  if (option === 'all') return GEOMETRIES;
  if (option === undefined || option === null || option === 'spec') return [];
  if (Array.isArray(option)) return option;
  throw new TypeError(`geometries must be 'all', 'spec' or an array, got ${String(option)}`);
}

/**
 * Matrix cells: `views x themes x langs x (scales + geometries)` (view outermost). A `views` entry can be an id
 * string or `{ id, geometries }`; the view's own `geometries` value (`'all'` | `'spec'` | array)
 * takes precedence over the top-level `geometries` option. `'spec'` is only the `scales` cells (4x2x3 = 24), `'all'`
 * adds the seven geometries (4x2x(3+7) = 80). A scale cell has the form `{ view, theme, lang, pct }`, a geometry cell
 * `{ view, theme, lang, geom }`; `cellName` turns this into a file name. A duplicate entry does not inflate the count.
 * @param {{ views: (string | { id: string; geometries?: unknown })[]; themes: readonly string[]; langs: readonly string[]; scales: readonly { pct: number }[]; geometries?: unknown }} o
 * @returns {({ view: string; theme: string; lang: string; pct: number } | { view: string; theme: string; lang: string; geom: string })[]}
 */
export function matrixCells({ views, themes, langs, scales, geometries }) {
  const cells = [];
  const seen = new Set();
  for (const entry of views) {
    const id = typeof entry === 'string' ? entry : entry.id;
    if (seen.has(id)) continue;
    seen.add(id);
    const own = typeof entry === 'object' && entry.geometries !== undefined;
    const geoms = resolveGeometries(own ? entry.geometries : geometries);
    for (const theme of new Set(themes)) {
      for (const lang of new Set(langs)) {
        for (const scale of scales) cells.push({ view: id, theme, lang, pct: scale.pct });
        for (const geom of geoms) cells.push({ view: id, theme, lang, geom: geom.id });
      }
    }
  }
  return cells;
}

/**
 * Did the run fail (exit 1)? A missing cell, a cell with a new finding or a stale known entry always fails; an `unmeasured`
 * cell only under `--phase` (a gate run: an unmeasured rule is never green), otherwise it is only a warning.
 * @param {{ phase: string | null }} args
 * @param {{ failedCells: number; unmeasuredCells?: number }} summary
 * @param {{ missing: number; stale: number }} counts
 */
export function matrixFailed(args, summary, counts) {
  if (counts.missing > 0 || counts.stale > 0 || summary.failedCells > 0) return true;
  return args.phase !== null && (summary.unmeasuredCells ?? 0) > 0;
}

/** Expected cells that were not produced (`produced[].name` = `cellName(cell)`), in the expected order. */
export function missingCells(expected, produced) {
  const have = new Set(produced.map((p) => p.name));
  return expected.filter((cell) => !have.has(cellName(cell)));
}

const PX_EPSILON = 1e-6;

/** The expected pixel size of the screenshot: the CSS viewport x the emulated `deviceScaleFactor`. */
export function expectedShotSize({ width, height, dsf }) {
  return { width: Math.round(width * dsf), height: Math.round(height * dsf) };
}

const sameSize = (a, b) => a.width === b.width && a.height === b.height;

/**
 * Is the theme/language the cell asked for the same as what was measured on the page (`root.dataset.theme`, `root.lang`)? `null` if the same,
 * otherwise a readable explanation. If `themeLang` is not given (old callers) no check is made.
 * @param {{ cell: { theme: string; lang: string }; measured: { theme?: string | null; lang?: string | null } } | undefined} themeLang
 */
export function themeLangMismatch(themeLang) {
  if (themeLang === undefined) return null;
  const { cell, measured } = themeLang;
  const theme = measured?.theme ?? null;
  const lang = measured?.lang ?? null;
  if (theme === cell.theme && lang === cell.lang) return null;
  return `rendered ${theme ?? '(none)'}/${lang ?? '(none)'}, cell asks for ${cell.theme}/${cell.lang}`;
}

/**
 * Controls measured per cell (count based). The classes, each producing a separate error message:
 * an integer `--bs-px x devicePixelRatio`; horizontal overflow; element clipping; clipped text (`truncated`, optional);
 * console error; external request; axe violation; axe scan error (`axeError`, optional: if the scan could not be done the cell is
 * red, it is not mistaken for "0 violations"); baseline pixel difference (`diffPixels`, only `--compare`);
 * `theme-lang` (`themeLang`, optional): the measured theme/language must equal what the cell asked for, otherwise the other checks would pass even if all 72 cells
 * were rendered in a single theme; `console-listener` (`consoleProbe === false`):
 * if the console listener is not live, "0 console errors" is not evidence.
 * @param {{ themeLang?: { cell: { theme: string; lang: string }; measured: { theme: string | null; lang: string | null } }; consoleProbe?: boolean; pxProduct: number; scrollW: number; innerW: number; clipped: number; truncated?: number; consoleErrors: number; externalRequests: number; axeViolations: number; axeError?: string | null; shotSize?: { actual: { width: number; height: number }; expected: { width: number; height: number } }; nsShotSize?: { actual: { width: number; height: number }; expected: { width: number; height: number } }; diffPixels?: number }} m
 * @returns {{ ok: boolean; failures: string[] }}
 */
export function cellChecks(m) {
  const failures = [];
  const mismatch = themeLangMismatch(m.themeLang);
  if (mismatch !== null) failures.push(`theme-lang: ${mismatch}`);
  if (m.consoleProbe === false) {
    failures.push('console-listener: the console listener did not capture its probe message');
  }
  if (
    !Number.isFinite(m.pxProduct) ||
    Math.abs(m.pxProduct - Math.round(m.pxProduct)) > PX_EPSILON
  ) {
    failures.push(`px: --bs-px x devicePixelRatio = ${m.pxProduct} is not a whole device pixel`);
  }
  if (m.scrollW > m.innerW) {
    failures.push(`overflow: scrollWidth ${m.scrollW} > innerWidth ${m.innerW}`);
  }
  if (m.clipped > 0) {
    failures.push(
      `clipped: ${m.clipped} element(s) clip their content (overflow hidden, scrollWidth > clientWidth)`,
    );
  }
  if (m.truncated > 0) {
    failures.push(`text-truncated: ${m.truncated} element(s) cut their text with an ellipsis`);
  }
  if (m.consoleErrors > 0) failures.push(`console: ${m.consoleErrors} error(s)`);
  if (m.externalRequests > 0) failures.push(`external: ${m.externalRequests} external request(s)`);
  if (m.axeViolations > 0) failures.push(`axe: ${m.axeViolations} violation(s)`);
  if (m.axeError) failures.push(`axe: scan failed: ${m.axeError}`);
  if (m.shotSize && !sameSize(m.shotSize.actual, m.shotSize.expected)) {
    const { actual, expected } = m.shotSize;
    failures.push(
      `shot: PNG is ${actual.width}x${actual.height}, expected ${expected.width}x${expected.height} (viewport x devicePixelRatio)`,
    );
  }
  if (m.nsShotSize && !sameSize(m.nsShotSize.actual, m.nsShotSize.expected)) {
    const { actual, expected } = m.nsShotSize;
    failures.push(
      `ns-shot: North Star PNG is ${actual.width}x${actual.height}, expected ${expected.width}x${expected.height}`,
    );
  }
  for (const f of m.ruleFindings ?? []) failures.push(`${f.check} ${f.selector}: ${f.detail}`);
  if (m.diffPixels === Number.POSITIVE_INFINITY) {
    failures.push('diff: baseline PNG missing');
  } else if (m.diffPixels !== undefined && m.diffPixels > 0) {
    failures.push(`diff: ${m.diffPixels} pixel(s) differ from the baseline`);
  }
  return { ok: failures.length === 0, failures };
}

/**
 * The cell's findings (at element/rule level): the known-finding latch matches against these. Each finding is
 * `{ check, selector, detail }`; for scalar checks `selector` is empty. `check` values: `px`, `overflow`,
 * `clipped`, `text-truncated`, `console`, `external`, `axe:<rule>`, `axe-scan`, `diff`, `cell-error`,
 * `theme-lang`, `console-listener` (these last two are scalar and do not go into `matrix-known.json`).
 * @param {{ themeLang?: object; consoleProbe?: boolean; pxProduct?: number; scrollW?: number; innerW?: number; clippedList?: { selector: string; cuts?: { selector: string; cut: number }[] }[]; truncatedList?: { selector: string; text?: string }[]; consoleErrors?: number; externalRequests?: number; axeList?: { id: string; targets?: string[] }[]; axeError?: string | null; diffPixels?: number; cellError?: string | null }} m
 * @returns {{ check: string; selector: string; detail: string }[]}
 */
export function cellFindings(m) {
  const findings = [];
  const add = (check, selector = '', detail = '', cut = '') =>
    findings.push({ check, selector, cut, detail });
  const mismatch = themeLangMismatch(m.themeLang);
  if (mismatch !== null) add('theme-lang', '', mismatch);
  if (m.consoleProbe === false) add('console-listener', '', 'probe message not captured');
  if (
    m.pxProduct !== undefined &&
    (!Number.isFinite(m.pxProduct) || Math.abs(m.pxProduct - Math.round(m.pxProduct)) > PX_EPSILON)
  ) {
    add('px', '', `--bs-px x devicePixelRatio = ${m.pxProduct}`);
  }
  if (m.scrollW > m.innerW)
    add('overflow', '', `scrollWidth ${m.scrollW} > innerWidth ${m.innerW}`);
  // The clipping box (`selector`) and the cut element (`cut`) together are the finding's identity: another element
  // being cut under the same box is a new finding (the known-finding latch cannot hide it as "box known").
  for (const item of m.clippedList ?? []) {
    const cuts = item.cuts ?? [];
    if (cuts.length === 0) add('clipped', item.selector, 'content wider than the box');
    for (const c of cuts) add('clipped', item.selector, `${c.selector} cut ${c.cut}px`, c.selector);
  }
  for (const item of m.truncatedList ?? []) add('text-truncated', item.selector, item.text ?? '');
  if (m.consoleErrors > 0) add('console', '', `${m.consoleErrors} error(s)`);
  if (m.externalRequests > 0) add('external', '', `${m.externalRequests} request(s)`);
  for (const violation of m.axeList ?? []) {
    const targets = violation.targets?.length ? violation.targets : [''];
    for (const target of targets) add(`axe:${violation.id}`, target, '');
  }
  if (m.axeError) add('axe-scan', '', m.axeError);
  if (m.shotSize && !sameSize(m.shotSize.actual, m.shotSize.expected)) {
    add('shot-size', '', `${m.shotSize.actual.width}x${m.shotSize.actual.height}`);
  }
  if (m.nsShotSize && !sameSize(m.nsShotSize.actual, m.nsShotSize.expected)) {
    add('ns-shot-size', '', `${m.nsShotSize.actual.width}x${m.nsShotSize.actual.height}`);
  }
  // Rule findings: `signature` is the intended failure signature; the known-finding latch matches on it too.
  for (const f of m.ruleFindings ?? []) {
    findings.push({
      check: f.check,
      selector: f.selector,
      cut: '',
      detail: f.detail,
      signature: f.signature,
    });
  }
  if (m.diffPixels === Number.POSITIVE_INFINITY) add('diff', '', 'baseline PNG missing');
  else if (m.diffPixels > 0) add('diff', '', `${m.diffPixels} pixel(s)`);
  if (m.cellError) add('cell-error', '', m.cellError);
  return findings;
}

const globToRegExp = (glob) =>
  new RegExp(
    `^${glob
      .split('*')
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*')}$`,
  );

/** The harness's own safeguards: they cannot be relaxed as a known finding. */
const UNKNOWABLE_CHECKS = new Set(['theme-lang', 'console-listener']);

/**
 * Validates the `matrix-known.json` entries: `{ view, check, selector, cells: '*' | string[], bug, why }`.
 * @param {unknown} list
 */
export function validateKnown(list) {
  if (!Array.isArray(list)) throw new TypeError('matrix-known must be an array');
  list.forEach((entry, index) => {
    const where = `matrix-known[${index}]`;
    if (entry === null || typeof entry !== 'object')
      throw new TypeError(`${where} must be an object`);
    for (const key of ['view', 'check', 'bug', 'why']) {
      if (typeof entry[key] !== 'string' || entry[key].trim() === '') {
        throw new TypeError(`${where}.${key} must be a non-empty string`);
      }
    }
    if (UNKNOWABLE_CHECKS.has(entry.check)) {
      throw new TypeError(
        `${where}.check ${entry.check} is a harness guard and cannot be a known finding`,
      );
    }
    if (typeof entry.selector !== 'string')
      throw new TypeError(`${where}.selector must be a string`);
    if (entry.cut !== undefined && typeof entry.cut !== 'string')
      throw new TypeError(`${where}.cut must be a string when present`);
    if (entry.signature !== undefined && typeof entry.signature !== 'string')
      throw new TypeError(`${where}.signature must be a string when present`);
    // A known entry without a signature for a rule finding would hide new signatures on the same rule+selector: a signature is required.
    if (RULE_IDS.includes(entry.check) && entry.signature === undefined)
      throw new TypeError(`${where}.signature is required for rule check ${entry.check}`);
    const scopeOk =
      entry.cells === '*' ||
      (Array.isArray(entry.cells) &&
        entry.cells.length > 0 &&
        entry.cells.every((c) => typeof c === 'string' && c !== ''));
    if (!scopeOk)
      throw new TypeError(`${where}.cells must be "*" or a non-empty array of cell names`);
  });
  return list;
}

/**
 * The known-finding latch. A cell finding is KNOWN if it matches an entry with the same view + `check` + `selector` + cell scope
 * (it does not break the cell); every finding that does not match is NEW (the cell is `fail`). An entry that matches no finding
 * (if its view ran in this run) is STALE: if a fix has landed it must be deleted from the list.
 * Status: `pass` (no findings), `known` (all known), `fail` (at least one new).
 * @param {{ name: string; view: string; findings: { check: string; selector: string; detail?: string }[] }[]} cells
 * The entry's optional `cut` is the selector of the cut element; if not given it matches only findings that have no cut element.
 * @param {{ view: string; check: string; selector: string; cut?: string; signature?: string; cells: '*' | string[]; bug: string; why: string }[]} known
 */
export function applyKnown(cells, known) {
  const matchers = known.map((entry) => ({
    entry,
    scope: entry.cells === '*' ? null : entry.cells.map(globToRegExp),
  }));
  const used = new Set();
  const ranViews = new Set(cells.map((cell) => cell.view));
  const annotated = cells.map((cell) => {
    const knownFindings = [];
    const newFindings = [];
    for (const finding of cell.findings) {
      const hit = matchers.find(
        ({ entry, scope }) =>
          entry.view === cell.view &&
          entry.check === finding.check &&
          entry.selector === finding.selector &&
          (entry.cut ?? '') === (finding.cut ?? '') &&
          (entry.signature === undefined || entry.signature === finding.signature) &&
          (scope === null || scope.some((re) => re.test(cell.name))),
      );
      if (hit) {
        used.add(hit.entry);
        knownFindings.push({ ...finding, bug: hit.entry.bug, why: hit.entry.why });
      } else newFindings.push(finding);
    }
    // A cell with no findings but where a rule looked at no element (examined 0) is 'unmeasured': never pass.
    const unmeasured = (cell.unmeasured ?? []).length > 0;
    const status =
      cell.findings.length === 0
        ? unmeasured
          ? 'unmeasured'
          : 'pass'
        : newFindings.length === 0
          ? 'known'
          : 'fail';
    return { ...cell, status, knownFindings, newFindings };
  });
  const stale = known.filter((entry) => ranViews.has(entry.view) && !used.has(entry));
  return { cells: annotated, stale };
}

const escapeCell = (text) => String(text).replaceAll('|', '\\|').replaceAll('\n', ' ');

/** Is the cell "state not established" (the field or the `unmeasured` prefix)? The `known` status cannot mask this. */
export function stateNotEstablished(cell) {
  if (typeof cell.stateNotEstablished === 'string' && cell.stateNotEstablished.trim() !== '') {
    return true;
  }
  return (cell.unmeasured ?? []).some(
    (entry) => typeof entry === 'string' && entry.startsWith(STATE_NOT_ESTABLISHED_PREFIX),
  );
}

/**
 * Markdown report: title, table head, separator and one row per cell. The row columns: view, theme, language,
 * scale, checks (`ok` | `KNOWN (bug): ...` | `FAIL: ...`), files, review (side-by-side PNG; WebView2 and
 * headless Chromium render text differently, so this is for visual review, pixel equality is not claimed).
 * @param {{ name: string; view?: string; theme?: string; lang?: string; pct?: number; status?: string; knownFindings?: { bug: string }[]; checks: { ok: boolean; failures: string[] }; files?: { product?: string; ns?: string; compare?: string } }[]} cells
 * `o.target` (`exe` | `mock`) and `o.quick` are written to the heading as labels: a mock target is "preliminary evidence, not the real exe", a `--quick` run is not gate evidence.
 * If `o.uStatus` is given, a "requirement status" table is written at the top of the table. The state-not-established reason appears on EVERY
 * affected row (not only on `unmeasured` rows; `known`/`fail`/`pass` carry the reason too).
 * @param {{ target?: 'exe' | 'mock'; quick?: boolean; uStatus?: Record<string, string> | null }} [o]
 * @returns {string}
 */
export function reportMarkdown(cells, o = {}) {
  const notes = [];
  if (o.target === 'mock') notes.push(`Target: mock (${TARGET_LABELS.mock}).`);
  if (o.quick === true) notes.push('--quick run: partial evidence, never a gate pass.');
  const uRows = Object.entries(o.uStatus ?? {});
  const lines = [
    '# Real-mode screenshot matrix',
    '',
    ...(notes.length > 0 ? [notes.join(' '), ''] : []),
    ...(uRows.length > 0
      ? [
          '## U durumu',
          '',
          '| id | status |',
          '| --- | --- |',
          ...uRows.map(([id, status]) => `| ${escapeCell(id)} | ${escapeCell(status)} |`),
          '',
        ]
      : []),
    'Side-by-side PNGs are for visual review (WebView2 and headless Chromium render text differently); no pixel equality is claimed.',
    '',
    '| view | theme | lang | scale | checks | files | review |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const cell of cells) {
    const status = cell.status ?? (cell.checks.ok ? 'pass' : 'fail');
    const bugs = [...new Set((cell.knownFindings ?? []).map((k) => k.bug))].join(',');
    const unmeasured = cell.unmeasured ?? [];
    // State-not-established entries are written with their raw reason, rule gaps in "examined" wording (both are UNMEASURED).
    const stateReasons = unmeasured.filter((entry) =>
      entry.startsWith(STATE_NOT_ESTABLISHED_PREFIX),
    );
    const ruleGaps = unmeasured.filter((entry) => !entry.startsWith(STATE_NOT_ESTABLISHED_PREFIX));
    const unmeasuredParts = [
      ...(ruleGaps.length > 0 ? [`no element examined by ${ruleGaps.join(', ')}`] : []),
      ...stateReasons,
    ];
    // Ruling: the state-not-established reason appears on EVERY affected row; the `known` status does not hide it.
    const stateSuffix =
      stateReasons.length > 0
        ? `state not established: ${stateReasons
            .map((entry) => entry.slice(STATE_NOT_ESTABLISHED_PREFIX.length))
            .join('; ')}`
        : '';
    let checks;
    if (status === 'unmeasured') {
      checks = `UNMEASURED: ${unmeasuredParts.join('; ')}`;
    } else if (status === 'pass') {
      checks = `ok${stateSuffix === '' ? '' : `; ${stateSuffix}`}`;
    } else {
      const parts = [cell.checks.failures.join('; '), stateSuffix].filter((part) => part !== '');
      const tag = status === 'known' ? `KNOWN (${bugs})` : 'FAIL';
      checks = parts.length === 0 ? tag : `${tag}: ${parts.join('; ')}`;
    }
    const files = cell.files ?? {};
    const fileList = [files.product, files.ns].filter(Boolean).join(', ');
    lines.push(
      `| ${[
        cell.view ?? '',
        cell.theme ?? '',
        cell.lang ?? '',
        cell.geom ?? (cell.pct === undefined ? '' : `${cell.pct}%`),
        checks,
        fileList || cell.name,
        files.compare ?? '',
      ]
        .map(escapeCell)
        .join(' | ')} |`,
    );
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Totals from cell results. If `status` is absent, `checks.ok` is used (pass/fail).
 * State-not-established cells count toward `unmeasuredCells` even if they are in the `known` status:
 * the `known` latch cannot mask them, the `--phase` gate fails. `knownCells` counts only known cells that were really accepted
 * (state established).
 * @param {{ status?: string; checks: { ok: boolean; failures: string[] }; measures?: Record<string, number>; unmeasured?: string[]; stateNotEstablished?: string }}[]} cells
 */
export function summarizeCells(cells) {
  const sum = (key) => cells.reduce((total, c) => total + (c.measures?.[key] ?? 0), 0);
  const statusOf = (c) => c.status ?? (c.checks.ok ? 'pass' : 'fail');
  return {
    cells: cells.length,
    failedCells: cells.filter((c) => statusOf(c) === 'fail').length,
    knownCells: cells.filter((c) => statusOf(c) === 'known' && !stateNotEstablished(c)).length,
    unmeasuredCells: cells.filter((c) => statusOf(c) === 'unmeasured' || stateNotEstablished(c))
      .length,
    failures: cells.reduce((total, c) => total + c.checks.failures.length, 0),
    axeViolations: sum('axeViolations'),
    axeIncomplete: sum('axeIncomplete'),
    truncated: sum('truncated'),
    consoleErrors: sum('consoleErrors'),
    externalRequests: sum('externalRequests'),
  };
}

/**
 * Command-line flags (`--k v` and `--k=v`). `Error` on an invalid value.
 * @param {string[]} argv `process.argv.slice(2)`
 */
export function parseMatrixArgs(argv) {
  const out = {
    views: null,
    requireAll: false,
    upTo: null,
    baseline: null,
    compare: null,
    tolerance: 0,
    port: null, // null: an empty local port at every launch (findFreePort); pinned with --port
    keep: false,
    dataDir: null,
    geoms: null, // --geoms a,b: in 'all' views only these geometries
    quick: false, // --quick: 2 themes x 2 languages; not gate evidence
    phase: null, // --phase U: only the baseline + U views
    package: null, // --package U1|U2 (requires --phase)
    target: 'exe', // --target exe|mock
  };
  const valueOf = (name, index) => {
    const arg = argv[index];
    const prefix = `--${name}=`;
    if (arg.startsWith(prefix)) return { value: arg.slice(prefix.length), skip: 0 };
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) throw new Error(`--${name} needs a value`);
    return { value: next, skip: 1 };
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--') continue; // the separator pnpm passes through
    const flag = /^--([a-z-]+)/.exec(arg)?.[1];
    if (flag === undefined) throw new Error(`unexpected argument ${JSON.stringify(arg)}`);
    if (flag === 'require-all') out.requireAll = true;
    else if (flag === 'keep') out.keep = true;
    else if (flag === 'quick') out.quick = true;
    else if (
      [
        'views',
        'upto',
        'baseline',
        'compare',
        'tolerance',
        'port',
        'data-dir',
        'geoms',
        'phase',
        'package',
        'target',
      ].includes(flag)
    ) {
      const { value, skip } = valueOf(flag, index);
      index += skip;
      if (flag === 'views') {
        const ids = value
          .split(',')
          .map((id) => id.trim())
          .filter((id) => id !== '');
        if (ids.length === 0) throw new Error('--views needs at least one view id');
        out.views = ids;
      } else if (flag === 'geoms') {
        const ids = value
          .split(',')
          .map((id) => id.trim())
          .filter((id) => id !== '');
        if (ids.length === 0) throw new Error('--geoms needs at least one geometry id');
        const known = GEOMETRIES.map((g) => g.id);
        for (const id of ids) {
          if (!known.includes(id)) {
            throw new Error(`unknown geometry ${id} (known: ${known.join(', ')})`);
          }
        }
        out.geoms = ids;
      } else if (flag === 'phase') {
        if (value !== 'U') throw new Error(`--phase must be U, got ${value}`);
        out.phase = value;
      } else if (flag === 'package') {
        if (!/^U\d+$/.test(value)) throw new Error(`--package must look like U1, got ${value}`);
        out.package = value;
      } else if (flag === 'target') {
        if (value !== 'exe' && value !== 'mock') {
          throw new Error(`--target must be exe or mock, got ${value}`);
        }
        out.target = value;
      } else if (flag === 'upto') out.upTo = value;
      else if (flag === 'baseline') out.baseline = value;
      else if (flag === 'compare') out.compare = value;
      else if (flag === 'data-dir') out.dataDir = value;
      else {
        const n = Number(value);
        if (flag === 'tolerance') {
          if (!Number.isInteger(n) || n < 0 || n > 255) {
            throw new Error(`--tolerance must be an integer 0-255, got ${value}`);
          }
          out.tolerance = n;
        } else {
          if (!Number.isInteger(n) || n < 1024 || n > 65535) {
            throw new Error(`--port must be an integer 1024-65535, got ${value}`);
          }
          out.port = n;
        }
      }
    } else throw new Error(`unknown flag --${flag}`);
  }
  if (out.package !== null && out.phase === null) throw new Error('--package needs --phase');
  // --package works with the u-map `since` filter: the inventory sees the `toolbar-parity` package boundary, `uStatus`
  // does not evaluate claims outside the package (`green-subset(<package>)`); the view set is not narrowed (extra measurement is harmless).
  // A phase (--phase) is a gate; a mock target and --quick are partial evidence and cannot be a gate.
  if (out.phase !== null && (out.target === 'mock' || out.quick)) {
    throw new Error(
      '--phase is a gate: mock/quick runs can never be a gate (drop --phase, or use --target exe without --quick)',
    );
  }
  if (out.baseline !== null && out.compare !== null) {
    throw new Error('--baseline and --compare are mutually exclusive');
  }
  return out;
}

/**
 * Element classification (pure decision logic; tested with plain objects outside the page). The input is the element
 * summaries gathered from the page: `{ selector, scrollWidth, clientWidth, width, height, overflowX, textOverflow, clip, clipPath,
 * ellipsisMarker, text, cuts }`. Only elements with `overflow-x` hidden/clip and `scrollWidth > clientWidth + 1`
 * are findings:
 *  - sr-only (by computed style: `clip: rect(0...)`, `clip-path: inset(50%...)` or a 1 px box) is not a finding;
 *  - an element carrying `[data-ellipsis]` is exempt (intentional clipping; deliberately added to the product);
 *  - there is NO art-clipping exemption (the `.bs-lib-diorama-clip` exemption was removed; clipped art is a `clipped` finding);
 *  - an element with `text-overflow: ellipsis` is a `truncated` finding (not exempt);
 *  - the rest is `clipped`; `cuts` are the elements inside the clipping box that are cut off on the right (CSS px).
 * `examined`: the number of elements actually examined = elements that are overflow hidden/clip and not zero-size (not the length of the given
 * list); if 0 the rule counts as `unmeasured` (an empty pass is not green).
 * It is self-contained (no outer variables): `measureExpression` sends it to the page as source.
 * @param {object[]} elements
 */
export function classifyElements(elements) {
  const out = { clipped: [], truncated: [], srOnly: 0, examined: 0 };
  const zeroRect = /^rect\(\s*0(?:px)?[\s,]+0(?:px)?[\s,]+0(?:px)?[\s,]+0(?:px)?\s*\)$/;
  for (const e of elements) {
    if (e.overflowX !== 'hidden' && e.overflowX !== 'clip') continue;
    if (e.width === 0 && e.height === 0) continue;
    out.examined += 1;
    if (e.scrollWidth <= e.clientWidth + 1) continue;
    const srOnly =
      zeroRect.test(e.clip ?? '') ||
      /^inset\(\s*50%/.test(e.clipPath ?? '') ||
      // A 1 px box counts as sr-only only with clipping evidence (clip / clip-path); a 1 px box without evidence is a finding.
      (e.width <= 1 &&
        e.height <= 1 &&
        ((e.clip && e.clip !== 'auto') || (e.clipPath && e.clipPath !== 'none')));
    if (srOnly) {
      out.srOnly += 1;
      continue;
    }
    if (e.ellipsisMarker) continue;
    if (e.textOverflow === 'ellipsis') {
      out.truncated.push({
        selector: e.selector,
        text: e.text ?? '',
        scrollWidth: e.scrollWidth,
        clientWidth: e.clientWidth,
      });
    } else {
      out.clipped.push({
        selector: e.selector,
        scrollWidth: e.scrollWidth,
        clientWidth: e.clientWidth,
        cuts: e.cuts ?? [],
      });
    }
  }
  return out;
}

/**
 * A thin collector that runs in the page: gathers element summaries from the DOM and leaves the decision to `classify` (= `classifyElements`).
 * It is self-contained; evaluated as source with `measureExpression`.
 * `pxProduct`: `--bs-px` (CSS px) x `devicePixelRatio`; must be a whole device pixel.
 */
export function measureInPage(classify) {
  const root = document.documentElement;
  const bsPx = Number.parseFloat(getComputedStyle(root).getPropertyValue('--bs-px'));
  const selectorOf = (el) => {
    const cls =
      typeof el.className === 'string' && el.className.trim() !== ''
        ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}`
        : '';
    return `${el.tagName.toLowerCase()}${cls}`;
  };
  // Cut elements with the same selector become a single record; at most 20 records, the rest appear as "(+N more)" (a new finding).
  const uniqueCuts = (cuts) => {
    const unique = [...new Map(cuts.map((c) => [c.selector, c])).values()];
    const shown = unique.slice(0, 20);
    if (unique.length > 20) shown.push({ selector: `(+${unique.length - 20} more)`, cut: 0 });
    return shown;
  };
  const summaries = [];
  for (const el of document.querySelectorAll('*')) {
    if (!(el instanceof HTMLElement)) continue;
    const style = getComputedStyle(el);
    if (style.overflowX !== 'hidden' && style.overflowX !== 'clip') continue;
    const rect = el.getBoundingClientRect();
    const overflowing = el.scrollWidth > el.clientWidth + 1;
    const cuts = [];
    if (overflowing) {
      const boxRight = rect.left + el.clientLeft + el.clientWidth;
      for (const child of el.querySelectorAll('*')) {
        const r = child.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) continue;
        const cut = Math.round(r.right - boxRight);
        if (cut > 1) cuts.push({ selector: selectorOf(child), cut });
      }
      cuts.sort((a, b) => b.cut - a.cut);
    }
    summaries.push({
      selector: selectorOf(el),
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      width: rect.width,
      height: rect.height,
      overflowX: style.overflowX,
      textOverflow: style.textOverflow,
      clip: style.clip,
      clipPath: style.clipPath,
      ellipsisMarker: el.closest('[data-ellipsis]') !== null,
      text: (el.textContent ?? '').trim().slice(0, 60),
      cuts: uniqueCuts(cuts),
    });
  }
  return {
    bsPx,
    dpr: window.devicePixelRatio,
    pxProduct: bsPx * window.devicePixelRatio,
    scrollW: root.scrollWidth,
    innerW: window.innerWidth,
    innerH: window.innerHeight,
    ...classify(summaries),
    theme: root.dataset.theme ?? null,
    lang: root.lang || null,
  };
}

/** Expression source for `page.evaluate(...)`: collector + classifier (CDP `Runtime.evaluate`, not subject to CSP). */
export function measureExpression() {
  return `(${measureInPage.toString()})(${classifyElements.toString()})`;
}

// ---------------------------------------------------------------- rule routing (classifyControls)

/** Passes each rule result through `validateRuleResult`; a missing or malformed result throws `TypeError`. */
export function routeRuleResults(rules) {
  for (const id of RULE_IDS) validateRuleResult(id, rules[id]);
  return rules;
}

const ICON_ROLES = new Set(['button', 'menuitem', 'tab', 'option', 'switch', 'checkbox']);
const iconControl = (c) =>
  c.tag === 'button' || c.tag === 'a' || c.tag === 'summary' || ICON_ROLES.has(c.role ?? '');

/**
 * Runs all rules from the in-page collector's summary (`collectRuleInputs` + `probeClickEffects`). The input need not be
 * complete (a missing key = that rule has no input, `examined: 0`). The pixel rules (`blank-control`,
 * `art-visible`, `icon-size`, `selected-distinct`, `page-theme`) return
 * `{ findings: [], examined: 0, skipped: 'no-png' }` if there is no screenshot (`ctx.shot`, an RGBA pattern): they do not pass silently. Every result goes through `validateRuleResult`.
 * `ctx.quiet`: the quiet-reading view (`reader-quiet`); `quiet-hidden` runs only then.
 * @param {object} s summary
 * @param {{ shot?: object | null; dsf?: number; sources?: Record<string, object>; phrases?: object; inventory?: object[]; package?: string | null; truth?: Record<string, string | null>; quiet?: boolean }} ctx
 * @returns {{ rules: Record<string, { findings: object[]; examined: number; skipped?: string }> }}
 */
export function classifyControls(s = {}, ctx = {}) {
  const dsf = ctx.dsf ?? 1;
  const shot = ctx.shot ?? null;
  const skip = (reason) => ({ findings: [], examined: 0, skipped: reason });
  const pixelRule = (run) => (shot === null ? skip('no-png') : run());
  const arts = (s.arts ?? []).map((raw) => {
    const art = deriveArtItem(raw);
    const source = ctx.sources?.[raw.url];
    // Pixel evidence only for elements marked as art (ornament texture/cover: filter, transparency, scaling noise).
    if (art.unknown || art.tiled || !(art.designated || art.sceneLike) || shot === null || !source)
      return art;
    const evidence = artPixelEvidence(art, shot, source, { dsf });
    return evidence.samples > 0 ? { ...art, ...evidence } : art;
  });
  const interactive = s.interactive ?? [];
  const iconControls = interactive.filter(iconControl);
  const columns = (s.artColumns ?? []).map((c) => ({
    selector: c.selector,
    column: c.box,
    sceneVisible:
      c.artIndex === null || c.artIndex === undefined
        ? null
        : (arts[c.artIndex]?.visibleRect ?? null),
  }));
  // Large art with missing pixel evidence (the source image could not be read): the rule counts as unmeasured, it does not pass silently.
  const artVisibleRule = () => {
    const out = pixelRule(() => artVisible(arts));
    const needsEvidence = arts.some(
      (a) =>
        !a.unknown &&
        a.large !== false &&
        !a.tiled &&
        (a.designated || a.sceneLike) &&
        !isHiddenState(a.state) &&
        a.pixelMeanDiff === undefined &&
        a.pixelCoverageRatio === undefined,
    );
    if (shot !== null && needsEvidence && out.skipped === undefined) out.skipped = 'no-source';
    return out;
  };
  // An invisible-but-clickable control needs no pixels; glyph contrast does: without a PNG the rule is skipped but the first findings are kept.
  const blankRule = () => {
    const out = blankControl(interactive, shot, { dsf });
    if (shot === null) out.skipped = 'no-png';
    return out;
  };
  const rules = {
    'blank-control': blankRule(),
    'click-has-effect': clickHasEffect(s.probes ?? [], { aborted: s.probesAborted ?? null }),
    'inert-hint': inertHint(s.probes ?? []),
    'rect-overlap': rectOverlap([...interactive, ...(s.occludables ?? [])]),
    'art-squash': artSquash(arts),
    'art-visible': artVisibleRule(),
    'art-fill': artFill(columns),
    'unreachable-overflow': unreachableOverflow(s.overflowBoxes ?? []),
    'native-select': nativeSelect(s.formControls ?? []),
    'selected-distinct': pixelRule(() => selectedDistinct(s.selectGroups ?? [], shot, { dsf })),
    'dev-wording':
      ctx.phrases === undefined && (s.texts ?? []).length > 0
        ? skip('no-phrases')
        : devWording(s.texts ?? [], ctx.phrases ?? []),
    'icon-size': pixelRule(() =>
      iconSize(
        iconControls.map((c) => ({ ...c, group: c.group ?? 'toolbar' })),
        shot,
        { dsf },
      ),
    ),
    'icon-only-has-title': iconOnlyHasTitle(iconControls),
    'toolbar-parity':
      ctx.inventory === undefined && s.toolbar
        ? skip('no-inventory')
        : toolbarParity(s.toolbar ?? null, ctx.inventory ?? [], { package: ctx.package }),
    // quiet-hidden runs only in the quiet-reading view (reader-quiet): in other views it is correct for the bar to be VISIBLE,
    // there this rule must produce no finding (the rules a view requires are in requiredRulesForView).
    'quiet-hidden':
      ctx.quiet === true ? quietHidden(s.toolbarControls ?? null) : { findings: [], examined: 0 },
    'page-theme': pixelRule(() => pageTheme(s.pages ?? [], s.readerBg ?? null, shot, { dsf })),
    'truth-text':
      ctx.truth === undefined && (s.cards ?? []).length > 0
        ? skip('no-truth')
        : truthText(s.cards ?? [], ctx.truth ?? {}),
  };
  // If the collector truncated a list at its limit (truncated), the rules that read that list count as unmeasured.
  const readers = {
    interactive: ['blank-control', 'rect-overlap', 'icon-only-has-title', 'icon-size'],
    stacks: ['rect-overlap'],
    occludables: ['rect-overlap'],
    arts: ['art-squash', 'art-visible', 'art-fill'],
    texts: ['dev-wording'],
    cards: ['truth-text'],
    overflowBoxes: ['unreachable-overflow'],
    formControls: ['native-select'],
    selectGroups: ['selected-distinct'],
    probes: ['click-has-effect', 'inert-hint'],
    toolbarControls: ['quiet-hidden'],
  };
  const truncated = [...(s.truncated ?? []), ...(s.probesTruncated ? ['probes'] : [])];
  for (const list of truncated) {
    for (const id of readers[list] ?? []) rules[id].skipped = 'truncated';
  }
  return { rules: routeRuleResults(rules) };
}

/**
 * The cell's rule result: all findings and the `unmeasured` rules. `required`: `{ rule: minExamined }` (the u-map `minExamined`).
 * A required rule is `unmeasured` if `examined < minExamined` (or if there is no pixel input): never green.
 * A rule with findings counts as measured (a violation has been shown).
 * @param {Record<string, { findings: object[]; examined: number }>} rules
 * @param {{ required?: Record<string, number> }} [opts]
 */
export function ruleOutcome(rules, opts = {}) {
  const findings = Object.values(rules).flatMap((r) => r.findings);
  const unmeasured = Object.entries(opts.required ?? {})
    .filter(([id, min]) => !isMeasured(rules[id] ?? { findings: [], examined: 0 }, min))
    .map(([id]) => id);
  // A skipped rule (skipped: no-png, no-truth, no-phrases, no-inventory, no-source, truncated, error:restore) is unmeasured even if it is not
  // in the required list: never green. A reason with the `error:` prefix also stays visible in the cell next to the rule id
  // (e.g. `error:restore`: the probe could not restore the state; not a finding, a measurement gap).
  for (const [id, r] of Object.entries(rules)) {
    if (r.skipped !== undefined && !unmeasured.includes(id)) unmeasured.push(id);
    if (
      typeof r.skipped === 'string' &&
      r.skipped.startsWith('error:') &&
      !unmeasured.includes(r.skipped)
    ) {
      unmeasured.push(r.skipped);
    }
  }
  return { findings, unmeasured };
}

/**
 * Per-rule summary for the report: `{ examined, findings, skipped?, skippedItems? }` (the u-map's `minExamined` decision reads this).
 * `skippedItems` are the individual elements the rule left OUT of measurement (a clipped control, a raster sprite):
 * they are written to the report with their reasons, there is no silent skipping.
 */
export function ruleSummary(rules) {
  return Object.fromEntries(
    Object.entries(rules).map(([id, r]) => [
      id,
      {
        examined: r.examined,
        findings: r.findings.length,
        ...(r.skipped ? { skipped: r.skipped } : {}),
        ...(r.skippedItems ? { skippedItems: r.skippedItems } : {}),
      },
    ]),
  );
}

/**
 * The rules a view MUST measure ({ rule: minExamined }): the harness knows them at the point of use.
 * A `probeClicks` view must measure click-has-effect, reader views (reader*) bar parity, reading-theme views
 * (reader-theme-*) the page theme, the quiet-reading view (`reader-quiet`) that the bar is really hidden (quiet-hidden);
 * examined 0 (even if not skipped) counts as unmeasured. The per-view set in general is in the u-map; this is only
 * the known floor (view id rules, with the existing `reader*` / `reader-theme-*` patterns).
 * @param {{ id: string; probeClicks?: boolean }} view
 */
export function requiredRulesForView(view) {
  const required = {};
  if (view.probeClicks) required['click-has-effect'] = 1;
  if (/^reader/.test(view.id)) required['toolbar-parity'] = 1;
  if (/^reader-theme-/.test(view.id)) required['page-theme'] = 1;
  if (view.id === 'reader-quiet') required['quiet-hidden'] = 1;
  return required;
}
