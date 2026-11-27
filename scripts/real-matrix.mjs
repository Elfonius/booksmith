#!/usr/bin/env node
// Real-mode screenshot matrix.
//
// The `ui-shot.mjs` matrix runs on mock IPC with `?mock=1`; this script drives **the real release exe**, with isolated data,
// over CDP through WebView2: in each cell of view x 4 themes x EN/TR x 100%/125%/200% it takes the product's screenshot,
// measures per cell (integer `--bs-px`, horizontal overflow, element clipping, console errors, external requests,
// axe-core) and composes the same cell side by side with the North Star prototype.
//
//   pnpm matrix:real                         all views (library-empty, library, reader)
//   pnpm matrix:real -- --views library      only the selected views
//   pnpm matrix:real -- --require-all        FAIL if the manifest lists a view that has no module (limited by --upto B0)
//   pnpm matrix:real -- --baseline <dir>     also writes the product PNGs to the directory
//   pnpm matrix:real -- --compare <dir>      pixel diff against baseline PNGs of the same name; a cell with diff > 0 FAILs (--tolerance n)
//   pnpm matrix:real -- --geoms win1200,mid720  geometry axis: for the selected views, these geometries IN ADDITION to the scales
//   pnpm matrix:real -- --quick              2 themes (smithy-night, minimal-light) x 2 languages; not gate evidence (no id turns green)
//   pnpm matrix:real -- --phase U [--package U1|U2]  only the views of the selected phase (pnpm matrix:real:u)
//   pnpm matrix:real -- --target mock        `vite preview` + headless Chromium (`?mock=1`) instead of the exe; "preliminary evidence, not the real exe"
//
// Honest limits:
//  - The Windows display scale is not changed (forbidden). 125%/200% are EMULATED over CDP with
//    `Emulation.setDeviceMetricsOverride` as a CSS viewport + `deviceScaleFactor`; verification on a real 125%/200% screen is unverified.
//  - Text rendering differs between WebView2 and headless Chromium: the side-by-side PNG is for visual review, pixel
//    equality is not claimed. The pixel diff (`--compare`) is only a before/after comparison of the same source.
//  - The single-instance lock is per user: if a `booksmith-tauri.exe` is running, the script waits for it to finish.
//
// Output: `%TEMP%\bs-matrix\` (product-*.png, ns-*.png, compare-*.png, report.json, report.md). No PNGs enter the repo.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { runAxeInApp, summarizeAxe } from './lib/axe.mjs';
import { launchHeadless } from './lib/browser.mjs';
import { optionalImport } from './lib/optional-dep.mjs';
import { diffPng } from './lib/pngdiff.mjs';
import { startPreview } from './lib/preview.mjs';
import { cellName, compose, GEOMETRIES, pngSize, SCALES, settle } from './lib/shots.mjs';
import { createHelpers, ipcInvoke, seedLibrary } from './smoke/helpers.mjs';
import { readBookSummaries, seedContent } from './smoke/matrix-content.mjs';
import {
  applyKnown,
  TARGET_LABELS,
  cellAxes,
  cellChecks,
  cellFindings,
  classifyControls,
  decodePng,
  expectedShotSize,
  isMeasured,
  matrixCells,
  matrixFailed,
  measureExpression,
  missingCells,
  parseMatrixArgs,
  pixelDiffRatio,
  probeClickEffects,
  reportMarkdown,
  requiredRulesForView,
  ruleInputExpression,
  ruleOutcome,
  ruleSummary,
  STATE_NOT_ESTABLISHED_PREFIX,
  summarizeCells,
  validateKnown,
} from './smoke/matrix.mjs';
import { externalRequests, sleep } from './smoke/pure.mjs';
import { writeJsonAtomic } from './smoke/result.mjs';
import {
  acquireExeLock,
  appProcessCount,
  closeSession,
  createSessionRef,
  findFreePort,
  assertUnderTestRoot,
  attachConsoleCapture,
  launchSession,
  proveConsoleListener,
  resolveExe,
  testEnv,
  testRoot,
} from './smoke/session.mjs';
import { loadViews, missingRequiredViews, viewsForPhase } from './smoke/view-registry.mjs';
import { loadWaivers, requiredRulesFromUMap, uStatus, validateWaivers } from './smoke/u-status.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VIEWS_DIR = path.join(REPO, 'scripts', 'smoke', 'views');
const REQUIRED_VIEWS_FILE = path.join(REPO, 'scripts', 'smoke', 'required-views.json');
const KNOWN_FILE = path.join(REPO, 'scripts', 'smoke', 'matrix-known.json');
const INVENTORY_FILE = path.join(REPO, 'scripts', 'smoke', 'ns-reader-controls.json');
const PHRASES_FILE = path.join(REPO, 'scripts', 'smoke', 'dev-wording.json');
const U_MAP_FILE = path.join(REPO, 'scripts', 'smoke', 'u-map.json');
const WAIVERS_FILE = path.join(REPO, 'scripts', 'smoke', 'waivers.json');
const NS_INDEX = `file:///${REPO.split('\\').join('/')}/docs/design/north-star/index.html`;
const APP_ORIGIN = 'http://tauri.localhost';
const OUT = path.join(os.tmpdir(), 'bs-matrix');
const SEED_COUNT = 12;
const EXE_WAIT_POLL_MS = 10_000;
const EXE_WAIT_MAX_MS = 20 * 60_000;

/** Empty-data views first, seeded ones after (seeding is one-way); id order within each. */
export function orderViews(views) {
  const rank = (view) => (view.data === 'empty' ? 0 : 1);
  return [...views].sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
}

/**
 * The cell's `unmeasured` list: `clip` if clip was not measured, the view's required rule names if they are empty, and
 * `stateNotEstablished: <reason>` if `prepare` could not establish the state. `applyKnown` uses these inputs to make the
 * cell (when there is no finding) `unmeasured`; in a wrong state, clean rules with examined > 0 can never turn the cell
 * green, and a `--phase` run fails through the unmeasured->fail path.
 * @param {{ clipMeasured?: boolean; ruleUnmeasured?: string[]; stateNotEstablished?: string | null }} [o]
 * @returns {string[]}
 */
export function cellUnmeasured({
  clipMeasured = true,
  ruleUnmeasured = [],
  stateNotEstablished = null,
} = {}) {
  const out = [...(clipMeasured ? [] : ['clip']), ...ruleUnmeasured];
  const reason = typeof stateNotEstablished === 'string' ? stateNotEstablished.trim() : '';
  if (reason !== '') out.push(`${STATE_NOT_ESTABLISHED_PREFIX}${reason}`);
  return out;
}

/** `unmeasured` when the measurement branch errors: `cell-error` and (if any) the state-not-established reason are kept. */
export function cellErrorUnmeasured(stateNotEstablished = null) {
  return cellUnmeasured({
    clipMeasured: true,
    ruleUnmeasured: ['cell-error'],
    stateNotEstablished,
  });
}

/**
 * Single-instance lock: if `booksmith-tauri.exe` is running, waits until it returns (default 10 s interval, 20 min cap).
 * If `appProcessCount` returns -1 (could not be counted), it does not wait.
 * @returns {Promise<{ waitedMs: number }>}
 */
export async function waitForExeFree({
  count = appProcessCount,
  pollMs = EXE_WAIT_POLL_MS,
  maxMs = EXE_WAIT_MAX_MS,
  nap = sleep,
  log = console.log,
} = {}) {
  const started = Date.now();
  let announced = false;
  for (;;) {
    const running = count();
    if (running <= 0) return { waitedMs: Date.now() - started };
    if (Date.now() - started >= maxMs) {
      throw new Error(`booksmith-tauri is still running after ${Math.round(maxMs / 60_000)} min`);
    }
    if (!announced) {
      log(`real-matrix: booksmith-tauri is running (${running}); waiting for it to exit…`);
      announced = true;
    }
    await nap(pollMs);
  }
}

const mask = (value) =>
  String(value)
    .replaceAll(REPO.replaceAll('\\', '/'), '<repo>')
    .replaceAll(REPO, '<repo>')
    .replaceAll(os.tmpdir().replaceAll('\\', '/'), '%TEMP%')
    .replaceAll(os.tmpdir(), '%TEMP%');

/** Synthetic corpus: the first 12 PDFs in the bs-a12 cache if present, otherwise 12 PDFs are generated (no personal files). */
async function corpusFiles() {
  const nn = (i) => String(i).padStart(2, '0');
  const cached = path.join(os.tmpdir(), 'bs-a12', 'corpus-25');
  const fromCache = Array.from({ length: SEED_COUNT }, (_, i) =>
    path.join(cached, `smoke-${nn(i + 1)}.pdf`),
  );
  if (fromCache.every((file) => fs.existsSync(file))) return fromCache;
  const own = path.join(OUT, `corpus-${SEED_COUNT}`);
  const ownFiles = Array.from({ length: SEED_COUNT }, (_, i) =>
    path.join(own, `smoke-${nn(i + 1)}.pdf`),
  );
  if (ownFiles.every((file) => fs.existsSync(file))) return ownFiles;
  const { generateSmokeSet } = await import('./corpus/generate-smoke-set.mjs');
  return (await generateSmokeSet({ outDir: own, count: SEED_COUNT })).files;
}

async function ipcIdle(page, timeoutMs = 3000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const inflight = await page
      .evaluate(() =>
        window.__bsIpc && typeof window.__bsIpc.inflight === 'number' ? window.__bsIpc.inflight : 0,
      )
      .catch(() => 0);
    if (inflight === 0) return;
    await sleep(50);
  }
}

/**
 * The whole run is under a single exe lock (`acquireExeLock`): taken AFTER the view/exe validation
 * (a run with a usage error does not wait in the queue); released on exit or on SIGINT.
 */
async function main() {
  let lock = null;
  try {
    await runMatrix(async () => {
      lock = await acquireExeLock();
    });
  } finally {
    lock?.release();
  }
}

async function runMatrix(acquireLock) {
  const args = parseMatrixArgs(process.argv.slice(2));
  // State map + exemptions (a broken/expired exemption fails the gate = FAIL).
  const uMap = JSON.parse(fs.readFileSync(U_MAP_FILE, 'utf8'));
  const waivers = loadWaivers(WAIVERS_FILE);
  const waiverAudit = validateWaivers(waivers, { now: Date.now() });
  for (const entry of waiverAudit.invalid) {
    console.error(
      `real-matrix: invalid waiver ${JSON.stringify(entry.entry)}: ${entry.why} (the gate cannot pass)`,
    );
    process.exitCode = 1;
  }
  const startedAt = Date.now();
  const allViews = await loadViews(VIEWS_DIR);
  const manifest = JSON.parse(fs.readFileSync(REQUIRED_VIEWS_FILE, 'utf8'));
  const missingViews = missingRequiredViews(manifest, allViews, args.upTo ?? undefined, {
    phase: args.phase,
  });
  if (args.requireAll && missingViews.length > 0) {
    console.error(
      `real-matrix: --require-all: ${missingViews.length} required view(s) have no module in scripts/smoke/views: ${missingViews.join(', ')}`,
    );
    process.exitCode = 1;
    return;
  }
  // --phase U: only the views belonging to the phase; --views still validates ids and narrows the phase set.
  const phaseViews = viewsForPhase(manifest, allViews, args.phase);
  let views = phaseViews;
  if (args.views !== null) {
    const known = new Set(allViews.map((v) => v.id));
    const unknown = args.views.filter((id) => !known.has(id));
    if (unknown.length > 0) {
      console.error(`real-matrix: --views: unknown view id(s): ${unknown.join(', ')}`);
      process.exitCode = 1;
      return;
    }
    views = allViews.filter((v) => args.views.includes(v.id));
    if (args.phase !== null) views = views.filter((v) => phaseViews.includes(v));
  }
  views = orderViews(views);

  const mockMode = args.target === 'mock';
  // The mock target has no exe, lock or data directory (`vite preview` + headless Chromium; run `pnpm build` first).
  const exe = mockMode ? null : resolveExe(process.env, REPO);
  if (!mockMode && !fs.existsSync(exe)) {
    throw new Error(
      `release exe missing: ${mask(exe)} (run: pnpm tauri build --no-bundle, or set CARGO_TARGET_DIR)`,
    );
  }
  if (args.baseline !== null) fs.mkdirSync(args.baseline, { recursive: true });
  if (args.compare !== null && !fs.existsSync(args.compare)) {
    throw new Error(`--compare: baseline directory not found: ${args.compare}`);
  }

  fs.mkdirSync(OUT, { recursive: true });
  for (const name of fs.readdirSync(OUT)) {
    if (/^(product|ns|compare)-.*\.png$/.test(name))
      fs.rmSync(path.join(OUT, name), { force: true });
  }
  const corpus = { files: await corpusFiles() };

  if (!mockMode) await acquireLock();
  const waited = mockMode ? { waitedMs: 0 } : await waitForExeFree();
  // `--data-dir`: the data directory is reused across runs (book ids stay stable; since covers are derived from the id,
  // the library view can only be compared across runs this way). It is not deleted.
  const work = args.dataDir ? path.resolve(args.dataDir) : path.join(OUT, `run-${Date.now()}`);
  const appData = path.join(work, 'AppData', 'Roaming');
  const localAppData = path.join(work, 'AppData', 'Local');
  if (!mockMode) {
    fs.mkdirSync(appData, { recursive: true });
    fs.mkdirSync(localAppData, { recursive: true });
  }
  // Shared test root for the test hook in a real exe run. The mock target has no exe, so it is not needed.
  const env = {
    vars: mockMode
      ? { ...process.env, APPDATA: appData, LOCALAPPDATA: localAppData }
      : testEnv({ ...process.env, APPDATA: appData, LOCALAPPDATA: localAppData }),
  };
  // The seeding corpus (the cache or the PDFs generated by this run) cannot be outside the test root:
  // otherwise `test_register_book` would silently return `test-root-required`.
  if (!mockMode) {
    for (const file of corpus.files) {
      assertUnderTestRoot(file, { root: testRoot(env.vars), label: 'korpus' });
    }
  }

  const rec = { console: [], pageErrors: [], requests: [], probes: [] };
  const helpers = createHelpers({ shotDir: path.join(OUT, 'shots'), repo: REPO });
  let current = null;
  const ref = createSessionRef({
    // If `--port` is not given, a free local port is picked at every launch (on a fixed port a foreign browser could be mistaken for the app).
    launch: async (label) =>
      launchSession({ env, exe, rec, label, port: args.port ?? (await findFreePort()) }),
    onLaunch: (session) => {
      current = session;
    },
  });
  // Geometry axis: if `--geoms` is given, those geometries apply to all selected views (in addition to the scales); otherwise
  // the seven geometries apply only to views with `geometries: 'all'`.
  const geomsFor = (view) =>
    args.geoms !== null
      ? GEOMETRIES.filter((g) => args.geoms.includes(g.id))
      : view.geometries === 'all'
        ? GEOMETRIES
        : [];
  const { themes: THEME_AXIS, langs: LANG_AXIS } = cellAxes({ quick: args.quick });
  const expected = matrixCells({
    views: views.map((v) => ({ id: v.id, geometries: geomsFor(v) })),
    themes: THEME_AXIS,
    langs: LANG_AXIS,
    scales: SCALES,
  });
  const viewportOf = (cell) =>
    cell.geom === undefined
      ? SCALES.find((s) => s.pct === cell.pct)
      : GEOMETRIES.find((g) => g.id === cell.geom);
  const axisLabel = (cell) => (cell.geom === undefined ? `${cell.pct}%` : cell.geom);
  const results = [];
  // The known-finding latch is read up front (a broken file fails at the start of the run; the partial report uses it too).
  const known = validateKnown(JSON.parse(fs.readFileSync(KNOWN_FILE, 'utf8')));
  // Rule inputs (prototype control inventory, development language list); pixel rules need pngjs (`skipped` if missing).
  const inventory = JSON.parse(fs.readFileSync(INVENTORY_FILE, 'utf8'));
  const phrases = JSON.parse(fs.readFileSync(PHRASES_FILE, 'utf8'));
  const pngAvailable = (await optionalImport('pngjs')) !== null;
  if (!pngAvailable) {
    console.error(
      "real-matrix: 'pngjs' is not installed: pixel rules (blank-control, art-visible, icon-size, selected-distinct, page-theme) are skipped and reported unmeasured",
    );
  }
  const meta = () => ({
    target: args.target,
    targetLabel: TARGET_LABELS[args.target],
    exe: mockMode ? null : mask(exe),
    exeBytes: mockMode ? null : fs.statSync(exe).size,
    outDir: mask(OUT),
    startedAt: new Date(startedAt).toISOString(),
    runMs: Date.now() - startedAt,
    waitedForExeMs: waited.waitedMs,
    cdpPort: args.port ?? 'free-per-launch',
    scaleNote:
      'Windows display scale is NOT changed; scales and geometries are emulated via CDP Emulation.setDeviceMetricsOverride. Real-display verification: not done.',
    args: {
      ...args,
      baseline: args.baseline && mask(args.baseline),
      compare: args.compare && mask(args.compare),
    },
  });
  /**
   * Report: partial after every cell (`partial: true`; no stale-input verdict), complete at the end of the run. Written
   * atomically; a CI run killed by a timeout can still upload the partial report.
   */
  const buildReport = (partial) => {
    const produced = results.filter(
      (r) => r.files && fs.existsSync(path.join(OUT, r.files.compare)),
    );
    const missing = missingCells(expected, produced);
    const applied = applyKnown(results, known);
    const stale = partial ? [] : applied.stale;
    const summary = summarizeCells(applied.cells);
    // State map from the cells (`--quick` cannot prove green; a state-not-established cell is unmeasured for every claim).
    const statuses = uStatus(uMap, {
      matrixCells: applied.cells,
      quick: args.quick,
      package: args.package,
      waivers,
      now: Date.now(),
    });
    return {
      cells: applied.cells,
      missing,
      stale,
      summary,
      uStatus: statuses,
      report: {
        partial,
        // Gate artifact trustworthiness: target and quick are written explicitly (same as meta.args; the combined gate reads them).
        target: args.target,
        quick: args.quick,
        meta: meta(),
        summary: { ...summary, missing: missing.length, stale: stale.length },
        missing: missing.map(cellName),
        missingViews,
        stale,
        uStatus: statuses,
        cells: applied.cells,
      },
    };
  };
  const writePartial = () => {
    try {
      writeJsonAtomic(path.join(OUT, 'report.json'), buildReport(true).report, 2);
    } catch (error) {
      console.error(`real-matrix: partial report not written: ${error?.message ?? error}`);
    }
  };
  let headless = null;
  let preview = null;
  let consoleProbeOk = false;
  let appBase = APP_ORIGIN;
  console.log(
    `real-matrix: [${TARGET_LABELS[args.target]}${args.quick ? ', --quick: partial evidence' : ''}] ${views.length} view(s) x ${THEME_AXIS.length} themes x ${LANG_AXIS.length} langs x ${SCALES.length} scales (+ geometries where selected) = ${expected.length} cells`,
  );

  try {
    let page;
    if (mockMode) {
      // Mock target: `vite preview` (dist/) + headless Chromium. Label: preliminary evidence, not the real exe.
      preview = await startPreview({ root: REPO, port: await findFreePort() });
      appBase = preview.base.replace(/\/$/, '');
      headless = await launchHeadless({ scrollbars: 'hide' });
      const context = await headless.newContext({ viewport: { width: 1280, height: 720 } });
      page = await context.newPage();
      attachConsoleCapture(page, rec, 'M1');
      page.on('request', (request) => rec.requests.push(request.url()));
      await page.goto('about:blank');
      consoleProbeOk = await proveConsoleListener(page, rec, 'M1');
    } else {
      // If the CDP port does not open (e.g. an externally started exe took the single-instance lock before us), wait and retry;
      // a real error surfaces as-is after 5 attempts.
      for (let attempt = 1; ; attempt += 1) {
        try {
          await ref.launch('M1');
          break;
        } catch (error) {
          if (attempt >= 5 || !/CDP port/.test(String(error?.message))) throw error;
          console.log(
            `real-matrix: launch attempt ${attempt} failed (${String(error?.message).slice(0, 200)}); waiting and retrying`,
          );
          await waitForExeFree();
          await sleep(2000);
        }
      }
      page = current.page;
      consoleProbeOk = current.consoleProbe === true;
      headless = await launchHeadless({ scrollbars: 'hide' });
    }
    // If the console listener is not live, "0 console errors" is not evidence; cells go red with `console-listener`.
    if (!consoleProbeOk) {
      console.error('real-matrix: console listener not attached (probe message was not captured)');
    }
    const cdp = await page.context().newCDPSession(page);

    // If any seeded view is among the selected views, the library is filled once with 12 synthetic PDFs.
    let books = [];
    let seeded = false;
    let contentSeeded = null;
    const seedIfNeeded = async () => {
      if (seeded) return;
      if (mockMode) {
        // The mock library brings its own books; ids are read from the cards.
        await page.goto(`${appBase}/?view=library&mock=1&theme=smithy-night&lang=en`, {
          waitUntil: 'load',
        });
        await helpers.waitLibraryReady(page);
        books = await helpers.libraryCards(page);
        if (books.length === 0) throw new Error('mock library shows no books');
        seeded = true;
        return;
      }
      const seedCtx = { page, h: helpers, corpus, state: { cards: 0, screen: 'library' } };
      await seedLibrary(seedCtx, SEED_COUNT);
      books = await helpers.libraryCards(page);
      if (books.length < SEED_COUNT) {
        throw new Error(`seeding produced ${books.length} book(s), expected ${SEED_COUNT}`);
      }
      // Populated content (so Notes/Bookmarks/Collections/Stats are not measured while empty): a synthetic highlight + note + bookmark +
      // 2 collections + reading sessions, through the product's own IPC paths. The first book stays clean (reader views).
      // `BS_MATRIX_NO_CONTENT=1`: books only (the old empty-content seed; for comparison/diagnosis).
      if (process.env.BS_MATRIX_NO_CONTENT !== '1') {
        const summaries = await readBookSummaries(
          page,
          books.map((b) => b.id),
        );
        contentSeeded = await seedContent(
          (cmd, cmdArgs) => ipcInvoke(page, cmd, cmdArgs ?? {}),
          summaries,
        );
        console.log(`real-matrix: seeded content ${JSON.stringify(contentSeeded)}`);
      }
      seeded = true;
    };

    await cdp.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    });

    for (const view of views) {
      if (view.data === 'seeded') await seedIfNeeded();
      else if (!mockMode) {
        await helpers.waitLibraryReady(page);
        const have = (await helpers.libraryCards(page)).length;
        if (have > 0) {
          throw new Error(
            `view ${view.id} needs an empty library but the data directory already holds ${have} book(s); do not combine --data-dir with empty-data views on a used directory`,
          );
        }
      }
      for (const cell of expected.filter((c) => c.view === view.id)) {
        const scale = viewportOf(cell);
        const name = cellName(cell);
        const files = { product: `product-${name}`, ns: `ns-${name}`, compare: `compare-${name}` };
        const consoleFrom = rec.console.length;
        const errorsFrom = rec.pageErrors.length;
        const requestsFrom = rec.requests.length;
        // If the view could not establish the state in `prepare`, the reason is written to the cell (kept in the error branch too).
        let stateNotEstablished = null;
        try {
          await cdp.send('Emulation.setDeviceMetricsOverride', {
            width: scale.width,
            height: scale.height,
            deviceScaleFactor: scale.dsf,
            mobile: false,
          });
          const ctx = {
            page,
            h: helpers,
            books,
            theme: cell.theme,
            lang: cell.lang,
            pct: cell.pct,
            geom: cell.geom,
            viewport: scale,
            target: args.target,
            async goto(query) {
              await ipcIdle(page);
              // Mock target: `?mock=1`; the empty-data view is set up in mock with `state=empty` (same path as ui-shot).
              const mockQuery = mockMode
                ? `&mock=1${view.data === 'empty' ? '&state=empty' : ''}`
                : '';
              await page.goto(
                `${appBase}/?${query}${mockQuery}&theme=${cell.theme}&lang=${cell.lang}`,
                { waitUntil: 'load' },
              );
            },
          };
          await view.prepare(ctx);
          // "State not established" contract: only ctx.stateNotEstablished is read; the nearest reachable state is captured
          // but the cell is never counted green (unmeasured; fail under --phase).
          stateNotEstablished =
            typeof ctx.stateNotEstablished === 'string' && ctx.stateNotEstablished.trim() !== ''
              ? ctx.stateNotEstablished.trim()
              : null;
          // The mouse cursor must not stay over the card (a tooltip makes the image nondeterministic). A view that measures the hover state
          // (`reader-personalize-hover`: selected-distinct) keeps the cursor with `ctx.keepPointer = true`.
          const keepPointer = ctx.keepPointer === true;
          if (!keepPointer) await page.mouse.move(0, 0);
          await settle(page);
          const measured = await page.evaluate(measureExpression());
          // In-page rule inputs are collected BEFORE the screenshot (read-only; no clicks).
          const ruleInput = await page.evaluate(ruleInputExpression({ wantSources: pngAvailable }));
          let axeList = [];
          let axeIncomplete = [];
          let axeError = null;
          try {
            const axe = await runAxeInApp(page);
            axeList = axe.violations;
            axeIncomplete = axe.incomplete;
          } catch (error) {
            axeError = error instanceof Error ? error.message : String(error);
          }
          const productFile = path.join(OUT, files.product);
          // Playwright's `page.screenshot` ignored the scale emulated over CDP and captured at the real screen scale (125%
          // on this machine): the 100% cell came out 1800x1125 and the 200% cell 900x563. The raw `Page.captureScreenshot` uses
          // the emulated `deviceScaleFactor`; the size is checked in every cell (`shot-size`).
          // If the real OS cursor is over the window, cards become :hover and the image becomes nondeterministic
          // (the --compare diff: a "…" button on the card). Right before capture, pointer events are disabled, the cursor is
          // moved outside and two frames are awaited; after capture they are re-enabled (measurements and axe ran before this).
          if (!keepPointer) {
            await page.evaluate(() => {
              document.documentElement.style.pointerEvents = 'none';
            });
            await page.mouse.move(0, 0);
          }
          await page.evaluate(
            () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
          );
          const shotData = await cdp.send('Page.captureScreenshot', { format: 'png' });
          if (!keepPointer) {
            await page.evaluate(() => {
              document.documentElement.style.pointerEvents = '';
            });
          }
          fs.writeFileSync(productFile, Buffer.from(shotData.data, 'base64'));
          const productBytes = fs.readFileSync(productFile);
          const shotSize = { actual: pngSize(productBytes), expected: expectedShotSize(scale) };

          // Rule verdicts. Pixel rules read the cell screenshot (device pixels, emulated dsf);
          // `click-has-effect`/`inert-hint` are probed with a real mouse click only in `probeClicks` views and
          // restore the state (run after the measurements in the same cell; the next cell rebuilds the page).
          const shot = pngAvailable ? await decodePng(productBytes) : null;
          const sources = {};
          for (const [url, b64] of Object.entries(ruleInput.sources ?? {})) {
            sources[url] = await decodePng(Buffer.from(b64, 'base64'));
          }
          let probes = [];
          let probesAborted = null;
          let probesTruncated = false;
          if (view.probeClicks && pngAvailable) {
            const grab = async () =>
              Buffer.from(
                (await cdp.send('Page.captureScreenshot', { format: 'png' })).data,
                'base64',
              );
            const probed = await probeClickEffects({
              page,
              shot: grab,
              pixelRatio: async (a, b, exclude) =>
                pixelDiffRatio(await decodePng(a), await decodePng(b), {
                  dsf: scale.dsf,
                  exclude,
                }),
            });
            probes = probed.probes;
            probesAborted = probed.aborted;
            if (probed.aborted)
              console.log(
                cell.view,
                cell.theme,
                cell.pct,
                String(probed.aborted).slice(0, 300),
                JSON.stringify(
                  probed.probes.map((x) => x.selector ?? x.label ?? Object.keys(x)[0]),
                ).slice(0, 300),
              );
            probesTruncated = probed.truncated;
          }
          // Book card correctness (truth-text): real data is taken only in the exe with `library_books` (read-only).
          let truth;
          if (!mockMode && ruleInput.cards.length > 0) {
            truth = await page
              .evaluate(async () => {
                const page = await window.__TAURI_INTERNALS__.invoke('library_books', {
                  offset: 0,
                  limit: 500,
                });
                return Object.fromEntries(page.items.map((b) => [b.id, b.last_opened_at ?? null]));
              })
              .catch(() => undefined);
          }
          // Rules a view must measure (probeClicks, reader, reading theme, quiet reading): even if not skipped,
          // examined 0 means unmeasured. quiet-hidden runs only in the quiet reading view (in other views a visible
          // bar is correct).
          // Rules a view must measure: a fixed base (`requiredRulesForView`) + this view's matrix claims in the state map
          // (a `minExamined` lower bound, e.g. blank-control >= 3). Scoped claims (themes/geometry/pct) are required
          // only in their own cells; an out-of-scope cell does not become unmeasured because examined is 0.
          const required = requiredRulesFromUMap(uMap, view.id, {
            package: args.package,
            base: requiredRulesForView(view),
            cell: { theme: cell.theme, lang: cell.lang, geom: cell.geom, pct: cell.pct },
          });
          const quiet = required['quiet-hidden'] !== undefined;
          const { rules } = classifyControls(
            { ...ruleInput, probes, probesAborted, probesTruncated },
            {
              shot,
              dsf: scale.dsf,
              sources,
              phrases,
              inventory,
              package: args.package,
              truth,
              quiet,
            },
          );
          const outcome = ruleOutcome(rules, { required });

          const consoleErrors =
            rec.console.slice(consoleFrom).filter((m) => m.type === 'error').length +
            (rec.pageErrors.length - errorsFrom);
          const consoleWarnings = rec.console
            .slice(consoleFrom)
            .filter((m) => m.type === 'warning').length;
          const external = externalRequests(
            rec.requests
              .slice(requestsFrom)
              .filter((url) => !(mockMode && url.startsWith(`${appBase}/`))),
          );

          let diff = null;
          if (args.baseline !== null)
            fs.writeFileSync(path.join(args.baseline, name), productBytes);
          if (args.compare !== null) {
            const baseFile = path.join(args.compare, name);
            diff = fs.existsSync(baseFile)
              ? await diffPng(fs.readFileSync(baseFile), productBytes, {
                  tolerance: args.tolerance,
                })
              : {
                  missing: true,
                  diffPixels: Number.POSITIVE_INFINITY,
                  ratio: 1,
                  sizeMismatch: false,
                };
          }

          // North Star counterpart: same CSS size and device pixel ratio, headless Chromium.
          const nsContext = await headless.newContext({
            viewport: { width: scale.width, height: scale.height },
            deviceScaleFactor: scale.dsf,
            reducedMotion: 'reduce',
          });
          let nsShotSize;
          try {
            const nsPage = await nsContext.newPage();
            await nsPage.goto(`${NS_INDEX}?${view.nsQuery}&theme=${cell.theme}&lang=${cell.lang}`, {
              waitUntil: 'load',
            });
            await settle(nsPage);
            await nsPage.screenshot({ path: path.join(OUT, files.ns) });
            nsShotSize = {
              actual: pngSize(fs.readFileSync(path.join(OUT, files.ns))),
              expected: expectedShotSize(scale),
            };
          } finally {
            await nsContext.close();
          }
          await compose(
            headless,
            path.join(OUT, files.product),
            path.join(OUT, files.ns),
            path.join(OUT, files.compare),
            [
              mockMode
                ? `product (mock preview: ${TARGET_LABELS.mock}; ${axisLabel(cell)} emulated)`
                : `product (real exe, ${axisLabel(cell)} emulated)`,
              'North Star (headless Chromium)',
            ],
            { width: scale.width, height: scale.height },
          );

          const { clipped: clippedList, truncated: truncatedList, ...scalars } = measured;
          // The theme/language measured in the page must match what the cell asked for (if `?theme=&lang=` were ignored, 72 cells would pass in a single theme).
          const themeLang = {
            cell: { theme: cell.theme, lang: cell.lang },
            measured: { theme: measured.theme, lang: measured.lang },
          };
          const consoleProbe = consoleProbeOk;
          const diffPixels = diff === null ? undefined : diff.diffPixels;
          const checks = cellChecks({
            pxProduct: measured.pxProduct,
            scrollW: measured.scrollW,
            innerW: measured.innerW,
            clipped: clippedList.length,
            truncated: truncatedList.length,
            consoleErrors,
            externalRequests: external.length,
            axeViolations: axeList.length,
            axeError,
            shotSize,
            nsShotSize,
            diffPixels,
            themeLang,
            consoleProbe,
            ruleFindings: outcome.findings,
          });
          const findings = cellFindings({
            ruleFindings: outcome.findings,
            pxProduct: measured.pxProduct,
            scrollW: measured.scrollW,
            innerW: measured.innerW,
            clippedList,
            truncatedList,
            consoleErrors,
            externalRequests: external.length,
            axeList,
            axeError,
            shotSize,
            nsShotSize,
            diffPixels,
            themeLang,
            consoleProbe,
          });
          results.push({
            ...cell,
            name,
            files,
            checks,
            findings,
            ...(stateNotEstablished === null ? {} : { stateNotEstablished }),
            // Was the rule measured (examined): if 0, the cell is `unmeasured` for this rule, never green evidence.
            // Each rule's examined count (the state map's minExamined check reads this). `required` comes from the state map;
            // until then only `clip` and (if present) the state-not-established input count as unmeasured.
            rules: { clip: { examined: scalars.examined }, ...ruleSummary(rules) },
            unmeasured: cellUnmeasured({
              clipMeasured: isMeasured({
                findings: [...clippedList, ...truncatedList],
                examined: scalars.examined,
              }),
              ruleUnmeasured: outcome.unmeasured,
              stateNotEstablished,
            }),
            measures: {
              ...scalars,
              shotSize,
              nsShotSize,
              clipped: clippedList.length,
              clippedList,
              truncated: truncatedList.length,
              truncatedList,
              consoleErrors,
              consoleWarnings,
              externalRequests: external.length,
              externalUrls: external.slice(0, 5),
              axeViolations: axeList.length,
              axeIncomplete: axeIncomplete.length,
              axeIncompleteIds: axeIncomplete.map((v) => v.id),
              axe: summarizeAxe(axeList),
              axeDetail: axeList,
              ...(diff === null ? {} : { diff }),
            },
            consoleSample: rec.console
              .slice(consoleFrom)
              .filter((m) => m.type === 'error')
              .slice(0, 3),
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          results.push({
            ...cell,
            name,
            files,
            checks: { ok: false, failures: [`cell: ${message.slice(0, 300)}`] },
            findings: cellFindings({ cellError: message.slice(0, 300) }),
            rules: {},
            ...(stateNotEstablished === null ? {} : { stateNotEstablished }),
            unmeasured: cellErrorUnmeasured(stateNotEstablished),
            measures: {},
          });
        }
        const last = results.at(-1);
        console.log(
          `  [${last.checks.ok ? 'ok' : 'issue'}] ${name}${last.checks.ok ? '' : ` — ${last.checks.failures.join(' | ')}`}`,
        );
        writePartial();
      }
    }
    await cdp.send('Emulation.clearDeviceMetricsOverride').catch(() => undefined);
  } finally {
    if (headless) await headless.close().catch(() => undefined);
    if (preview) preview.stop();
    if (current) await closeSession(current);
    // Cleanup is best effort: a closed exe may hold files briefly (EPERM); this must not corrupt the report or the exit code.
    if (!mockMode && !args.keep && !args.dataDir) {
      try {
        fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
      } catch (error) {
        console.log(
          `real-matrix: could not remove ${mask(work)} (${error?.code ?? 'error'}); left in place`,
        );
      }
    }
  }

  // Known-finding latch: a known finding does not break the cell (KNOWN), a new finding does (FAIL), an unmatched entry is stale (STALE).
  const built = buildReport(false);
  const { missing, stale, summary, report, uStatus: uStatusMap } = built;
  results.splice(0, results.length, ...built.cells);
  for (const entry of stale) {
    console.log(
      `  [STALE] ${entry.bug} ${entry.view} ${entry.check} ${entry.selector || '(cell)'} no longer matches any cell; remove it from scripts/smoke/matrix-known.json`,
    );
  }
  for (const r of results.filter((x) => x.status !== 'pass')) {
    const shown = (
      r.status === 'unmeasured'
        ? (r.unmeasured ?? []).map((rule) => ({
            check: rule.startsWith(STATE_NOT_ESTABLISHED_PREFIX) ? rule : `${rule} (examined 0)`,
            selector: '',
          }))
        : r.status === 'fail'
          ? r.newFindings
          : r.knownFindings
    )
      .map((x) => `${x.check}${x.selector ? ` ${x.selector}` : ''}${x.bug ? ` (${x.bug})` : ''}`)
      .join(' | ');
    const tag = r.status === 'fail' ? 'FAIL' : r.status === 'unmeasured' ? 'UNMEASURED' : 'KNOWN';
    console.log(`  [${tag}] ${r.name} — ${shown}`);
  }
  writeJsonAtomic(path.join(OUT, 'report.json'), report, 2);
  fs.writeFileSync(
    path.join(OUT, 'report.md'),
    reportMarkdown(results, { target: args.target, quick: args.quick, uStatus: uStatusMap }),
  );
  // State summary on one line (the gate passes only `green`; `red-wrong-reason`/`unmeasured`/`partial` do not).
  const uCounts = Object.values(uStatusMap).reduce((counts, status) => {
    const key = status.startsWith('waived(')
      ? 'waived'
      : status.startsWith('green-subset(')
        ? 'green-subset'
        : status;
    counts[key] = (counts[key] ?? 0) + 1;
    return counts;
  }, {});
  const uGreen = (uCounts.green ?? 0) + (uCounts['green-subset'] ?? 0);
  if (uGreen < Object.keys(uStatusMap).length) {
    console.log(
      `real-matrix: uStatus ${uGreen}/${Object.keys(uStatusMap).length} green — ${Object.entries(
        uCounts,
      )
        .filter(([key]) => key !== 'green')
        .map(([key, count]) => `${key} ${count}`)
        .join(', ')}`,
    );
  }

  console.log(
    `real-matrix: cells ${summary.cells}/${expected.length}, missing ${missing.length}, ` +
      `failed cells ${summary.failedCells}, known cells ${summary.knownCells}, stale ${stale.length}, ` +
      `axe ${summary.axeViolations} (incomplete ${summary.axeIncomplete}), truncated ${summary.truncated}, ` +
      `console errors ${summary.consoleErrors}, external requests ${summary.externalRequests}, ` +
      `${Math.round((Date.now() - startedAt) / 1000)} s`,
  );
  if (summary.unmeasuredCells > 0) {
    console.log(
      `real-matrix: ${summary.unmeasuredCells} cell(s) are unmeasured (examined 0 or a state that could not be established is never green${args.phase !== null ? '; --phase: exit 1' : ''})`,
    );
  }
  console.log(`real-matrix: report ${mask(path.join(OUT, 'report.md'))}`);
  if (matrixFailed(args, summary, { missing: missing.length, stale: stale.length }))
    process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`real-matrix: ${error instanceof Error ? error.stack : String(error)}`);
    process.exitCode = 1;
  });
}
