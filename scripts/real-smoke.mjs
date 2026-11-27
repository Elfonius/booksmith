#!/usr/bin/env node
// Real-exe end-to-end smoke test.
//
// Tests the fixes **on the real Tauri binary**, not a mock: the release exe is started with isolated data
// directories, WebView2 is attached over CDP (playwright-core `connectOverCDP`), and the app is
// driven **through the real UI** (click/keyboard/file picker).
//
//   First: pnpm tauri build --no-bundle
//   Then:  pnpm smoke:real            (exit 0 = all steps PASS)
//          node scripts/real-smoke.mjs --keep      (do not delete the isolated data directory)
//          node scripts/real-smoke.mjs --ipc-add   (IPC instead of file picker automation; see below)
//
// Isolation: in the process environment `APPDATA` and `LOCALAPPDATA` are redirected to a temporary directory (the
// database and the WebView2 profile live there); the user's real data is not touched. If a BookSmith is already
// running (the single-instance plugin would forward the request to it), the script does not start.
//
// The "add books" path: the product's library grid shows only books added through the file picker (`origin='library'`);
// CLI/`open_path` books go only to "Recently opened". So 25 books are added through the
// **real native Open dialog**: the dialog is driven with Win32 messages (PowerShell), only in a window belonging to
// the app's own process id (no global keyboard/mouse injection). If this does not work or `--ipc-add` is given, the
// picker result is passed directly to the `open_picked_path` command (same
// security gate; only the native window is skipped) and the report marks it as "ipc".
// The "open with" path (steps 5 and 7): a second exe instance is started with a command-line argument.
//
// Measurements: IPC calls are counted from network events (`http://ipc.localhost/<command>`; Tauri freezes
// `__TAURI_INTERNALS__.invoke` and `window.ipc.postMessage`, so a counter cannot be attached),
// a toast observer, console/network events (Playwright), a `pagehide` stamp (localStorage).
//
// Output: one PNG per step + `real-smoke-summary.json` under `%TEMP%\bs-a12\`; a human-readable summary on stdout.
// No network: external requests are counted while the app runs and must be 0.
//
// Environment keys: `BS_EXE` (exe path; otherwise the target directories), `BS_SMOKE_OUT` (output root; otherwise
// `%TEMP%\bs-a12`), `BS_SMOKE_ALLOW_SKIP="10"` (skipping only these steps lets the gate pass), `CI=true`
// (in step 10 it is skipped if there is no window; locally it FAILs). `%TEMP%\booksmith-exe.lock` is held for the whole
// run; the CDP port, if `--port` is not given, is a free port and is written to the summary.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { DIALOG_PS1, startDialogDriver } from './smoke/dialog.mjs';
import {
  createHelpers,
  ensureState,
  ipcInvoke,
  refreshLibrary,
  seedLibrary,
} from './smoke/helpers.mjs';
import {
  CLOSE_LIMIT_MS,
  attributeConsole,
  consoleListenerCheck,
  unexpectedConsole,
  CLOSE_PS1,
  classifyClose,
  countIpcRequests,
  countIpcRequestsSince,
  externalRequests,
  firstIs,
  ipcCommandCounts,
  parseErrorCodes,
} from './smoke/pure.mjs';
import {
  loadSteps,
  missingRequiredSteps,
  parseOnly,
  parseRunScope,
  planSteps,
  requiredStepIds,
  stepsForPackage,
  INLINE_IDS,
} from './smoke/registry.mjs';
import {
  closeStepResult,
  parseAllowSkip,
  smokePaths,
  stepResult,
  stepSkipped,
  summarizeSteps,
  writeJsonAtomic,
} from './smoke/result.mjs';
import { createStepRunner, serializeConsoleRanges } from './smoke/runner.mjs';
import { loadWaivers, uStatus, validateWaivers } from './smoke/u-status.mjs';
import {
  acquireExeLock,
  appProcessCount,
  closeSession,
  createSessionRef,
  createStepCtx,
  findFreePort,
  killTree,
  launchSession,
  maskProfilePaths,
  relaunch,
  requestClose,
  resolveExe,
  testEnv,
  waitExit,
} from './smoke/session.mjs';

export * from './smoke/pure.mjs';
export {
  stepResult,
  stepSkipped,
  summarizeSteps,
  parseAllowSkip,
  smokePaths,
} from './smoke/result.mjs';
export { acquireExeLock, findFreePort } from './smoke/session.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---------------------------------------------------------------- environment

/** CDP port: `--port` if given; otherwise a free port is picked at the start of the run. */
const PORT_FLAG = argValue('port', null);
/** Determined at the start of the run (see runSmoke). */
let cdpPort = null;
const KEEP = process.argv.includes('--keep');
/** Phase gate: the module of every id in `required-steps.json` must be loaded (not used during the full-suite run). */
const REQUIRE_ALL = process.argv.includes('--require-all');
const STEPS_DIR = path.join(REPO, 'scripts', 'smoke', 'steps');
const REQUIRED_STEPS_FILE = path.join(REPO, 'scripts', 'smoke', 'required-steps.json');
const STEP_SINCE_FILE = path.join(REPO, 'scripts', 'smoke', 'step-since.json');
const U_MAP_FILE = path.join(REPO, 'scripts', 'smoke', 'u-map.json');
const WAIVERS_FILE = path.join(REPO, 'scripts', 'smoke', 'waivers.json');
const IPC_ADD = process.argv.includes('--ipc-add');
/** Debugging: to run with fewer books (default 25; below 19 step 9 cannot run). */
const ADD_COUNT = Number(argValue('add-count', '25'));
/** Step 10: number of close attempts for each screen (library, reader). */
const CLOSE_TRIALS = 3;
/** Output paths: `BS_SMOKE_OUT` or `%TEMP%\bs-a12` (see smoke/result.mjs). */
const {
  outRoot: OUT_ROOT,
  shotDir: SHOT_DIR,
  summaryFile: SUMMARY_FILE,
} = smokePaths(process.env, os.tmpdir());

function argValue(name, fallback) {
  const prefix = `--${name}=`;
  const inline = process.argv.find((value) => value.startsWith(prefix));
  if (inline !== undefined) return inline.slice(prefix.length);
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 ? process.argv[index + 1] : fallback;
}

const helpers = createHelpers({ shotDir: SHOT_DIR, repo: REPO });
const {
  mask,
  sleep,
  shot,
  waitState,
  waitLibraryReady,
  libraryCards,
  openCard,
  backToLibrary,
  readState,
  clearStale,
  selectAndMeasure,
} = helpers;

// ---------------------------------------------------------------- fatal launch failure

/**
 * Fatal launch failure summary: even if the process dies without producing any step, a
 * `real-smoke-summary.json` that CI can upload can be written. `verdict.fatal` + `verdict.stage: 'launch'`; diagnostic
 * fields (stdout/stderr tail, WebView2 log path) go under `diagnostics`; the step states recorded up to that point are
 * kept. `partial: false`: the run finished (not cut short), it only failed.
 */
export function buildLaunchFailureSummary({
  meta,
  cdpPort,
  steps = [],
  allowSkip = new Set(),
  error,
  mask = (value) => String(value),
  profileVars = {},
}) {
  const ordered = [...steps].sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
  const verdict = summarizeSteps(ordered, { allowSkip });
  // The two maskers are independent: FIRST repo/temp (`mask`), THEN profile (`profileVars`). The reverse order would turn
  // the repo path into `%USERPROFILE%\Desktop\...` and defeat the repo mask.
  const scrub = (value) => maskProfilePaths(mask(String(value ?? '')), profileVars);
  const text = (value) => (typeof value === 'string' ? scrub(value) : null);
  return {
    ...meta,
    cdpPort: cdpPort ?? null,
    partial: false,
    finishedAt: new Date().toISOString(),
    verdict: {
      ...verdict,
      pass: false,
      fatal: true,
      stage: 'launch',
      error: scrub(String(error?.message ?? error ?? 'launch failed')),
      errorName: typeof error?.name === 'string' ? error.name : 'Error',
    },
    diagnostics: {
      outcome: typeof error?.outcome === 'string' ? error.outcome : null,
      stdoutTail: text(error?.stdoutTail ?? ''),
      stderrTail: text(error?.stderrTail ?? ''),
      webview2LogDir: text(error?.webview2LogDir),
      webview2LogFile: text(error?.webview2LogFile),
      spawnErrorCode: typeof error?.spawnErrorCode === 'string' ? error.spawnErrorCode : null,
      spawnErrorMessage: text(error?.spawnErrorMessage),
      exitCode: Number.isInteger(error?.exitCode) ? error.exitCode : null,
      signalCode: typeof error?.signalCode === 'string' ? error.signalCode : null,
      cdpPort: Number.isInteger(error?.cdpPort) ? error.cdpPort : null,
      cdpTimeoutMs: Number.isInteger(error?.cdpTimeoutMs) ? error.cdpTimeoutMs : null,
      elapsedMs: Number.isInteger(error?.elapsedMs) ? error.elapsedMs : null,
      // The `cdpSnapshot` output if CDP did not open (null: not probed). Only strings are carried.
      browserFlags: Array.isArray(error?.browserFlags) ? error.browserFlags.map(text) : null,
      listeners: Array.isArray(error?.listeners) ? error.listeners.map(text) : null,
    },
    consoleRanges: [],
    uSteps: [],
    uStatus: null,
    steps: ordered,
  };
}

/** Atomically writes the `buildLaunchFailureSummary` output to `real-smoke-summary.json` and returns the summary. */
export function writeLaunchFailureSummary(options) {
  const summary = buildLaunchFailureSummary(options);
  writeJsonAtomic(options.summaryFile, summary);
  return summary;
}

// ---------------------------------------------------------------- steps

/**
 * The whole run is under a single exe lock, restarts included; released on exit or on SIGINT.
 * The lock is taken AFTER the argument and exe validation: a run with a usage error does not wait in the queue.
 */
async function main() {
  let lock = null;
  try {
    await runSmoke(async () => {
      lock = await acquireExeLock();
    });
  } finally {
    lock?.release();
  }
}

async function runSmoke(acquireLock) {
  const only = parseOnly(process.argv);
  // `--phase U` turns the required set into the "U" group of `required-steps.json`, `--package U1|U2` limits it to those with
  // `since <= package` (registered steps go through the same filter too). This runner drives only the real exe: `--target mock` is rejected.
  const scope = parseRunScope(process.argv);
  if (scope.target !== 'exe') {
    throw new Error(
      'real-smoke drives the real exe only (--target exe); use `pnpm matrix:real -- --target mock` or `pnpm e2e` for pre-proof runs',
    );
  }
  const registeredAll = await loadSteps(STEPS_DIR);
  const registeredScoped = stepsForPackage(registeredAll, scope.package);
  // The state map and exemptions are read at the start of the run (a broken file/rule should fail the run early).
  const uMap = JSON.parse(fs.readFileSync(U_MAP_FILE, 'utf8'));
  const waivers = loadWaivers(WAIVERS_FILE);
  const waiverAudit = validateWaivers(waivers, { now: Date.now() });
  for (const entry of waiverAudit.invalid) {
    console.error(
      `real-smoke: invalid waiver ${JSON.stringify(entry.entry)}: ${entry.why} (the gate cannot pass)`,
    );
    process.exitCode = 1;
  }
  if (REQUIRE_ALL) {
    const required = requiredStepIds(JSON.parse(fs.readFileSync(REQUIRED_STEPS_FILE, 'utf8')), {
      phase: scope.phase,
      package: scope.package,
      since: JSON.parse(fs.readFileSync(STEP_SINCE_FILE, 'utf8')),
    });
    const missing = missingRequiredSteps(required, registeredAll);
    if (missing.length > 0) {
      console.error(
        `real-smoke: --require-all: ${missing.length} required step(s) have no module in scripts/smoke/steps: ${missing.join(', ')}`,
      );
      process.exitCode = 1;
      return;
    }
  }
  if (only !== null) {
    const known = new Set([...INLINE_IDS, ...registeredAll.map((def) => def.id)]);
    const unknown = [...only].filter((id) => !known.has(id));
    if (unknown.length > 0) {
      console.error(`real-smoke: --only: unknown step id(s): ${unknown.join(', ')}`);
      process.exitCode = 1;
      return;
    }
  }
  // If BS_EXE is given but missing, resolveExe errors; here only the existence of the default path is checked.
  const exe = resolveExe(process.env, REPO);
  if (!fs.existsSync(exe))
    throw new Error(`release exe missing: ${mask(exe)} (run: pnpm tauri build --no-bundle)`);
  if (PORT_FLAG !== null) {
    cdpPort = Number(PORT_FLAG);
    if (!Number.isInteger(cdpPort) || cdpPort < 1 || cdpPort > 65535)
      throw new Error(`--port: not a TCP port: ${PORT_FLAG}`);
  }
  await acquireLock();
  const running = appProcessCount();
  if (running !== 0)
    throw new Error(`booksmith-tauri is already running (${running}); close it first`);

  fs.rmSync(SHOT_DIR, { recursive: true, force: true });
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  // Paths given to the product must be absolute (the gate rejects `not-absolute`); even if BS_SMOKE_OUT
  // is given as relative, the test root comparison and `test_register_book` should see the same absolute path.
  const work = path.resolve(OUT_ROOT, `run-${Date.now()}`);
  // The corpus is deterministic and slow to generate (~2.5 min): it is cached between runs.
  const corpusDir = path.resolve(OUT_ROOT, `corpus-${ADD_COUNT}`);
  const appData = path.join(work, 'AppData', 'Roaming');
  const localAppData = path.join(work, 'AppData', 'Local');
  fs.mkdirSync(appData, { recursive: true });
  fs.mkdirSync(localAppData, { recursive: true });
  // Shared test root for the test hook; the corpus/working directory (`OUT_ROOT`) cannot lie outside it.
  const env = {
    vars: testEnv(
      { ...process.env, APPDATA: appData, LOCALAPPDATA: localAppData },
      { work: OUT_ROOT },
    ),
  };

  const { generateSmokeSet } = await import('./corpus/generate-smoke-set.mjs');
  const nn = (index) => String(index).padStart(2, '0');
  const corpusCached =
    fs.existsSync(path.join(corpusDir, 'smoke-rotate90.pdf')) &&
    fs.existsSync(path.join(corpusDir, `smoke-${nn(ADD_COUNT)}.pdf`));
  console.log(
    corpusCached
      ? `corpus: önbellekten (${ADD_COUNT} PDF + rotate90)`
      : `corpus: ${ADD_COUNT} PDF + rotate90 üretiliyor…`,
  );
  const corpus = corpusCached
    ? {
        files: Array.from({ length: ADD_COUNT }, (_, index) =>
          path.join(corpusDir, `smoke-${nn(index + 1)}.pdf`),
        ),
        rotated: path.join(corpusDir, 'smoke-rotate90.pdf'),
      }
    : await generateSmokeSet({ outDir: corpusDir, count: ADD_COUNT });
  const txtPath = path.join(corpusDir, 'smoke-notes.txt');
  fs.writeFileSync(txtPath, 'not a book\n');
  const dialogScript = path.join(work, 'pick-dialog.ps1');
  fs.writeFileSync(dialogScript, DIALOG_PS1, 'utf8');
  const closeScript = path.join(work, 'close-window.ps1');
  fs.writeFileSync(closeScript, CLOSE_PS1, 'utf8');

  const errorCodes = parseErrorCodes(
    fs.readFileSync(path.join(REPO, 'src', 'ipc', 'errorKey.ts'), 'utf8'),
  );
  const rec = { console: [], pageErrors: [], requests: [], probes: [] };
  const steps = [];
  /** Skipping these steps lets the gate pass (`BS_SMOKE_ALLOW_SKIP`); other skips count as FAIL. */
  const allowSkip = parseAllowSkip(process.env);
  const meta = {
    exe: mask(exe),
    exeBytes: fs.statSync(exe).size,
    dataDir: mask(work),
    addMethod: IPC_ADD ? 'ipc' : 'dialog',
    only: only === null ? null : [...only],
    phase: scope.phase,
    package: scope.package,
    target: scope.target,
    quick: false, // The smoke runner is always full (no quick); an explicit field for gate artifact trustworthiness.
    // A free port is picked fresh at every launch (restarts included); `sessions[].cdpPort` per session.
    cdpPortSource: PORT_FLAG !== null ? 'flag' : 'free-per-launch',
    ci: process.env.CI === 'true',
    allowSkip: [...allowSkip],
    sessions: [],
    startedAt: new Date().toISOString(),
  };
  /** Per-step console range (rec.console indices) and expected messages; consumed by the console check. */
  const consoleRanges = [];
  /**
   * Summary JSON: partial after every step (`partial: true`, the verdict is never pass), fully at the end of the run,
   * written atomically (temp file + rename). A CI run killed by a timeout can still upload the partial summary.
   */
  const writeSummary = (partial) => {
    const ordered = [...steps].sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
    const verdict = summarizeSteps(ordered, { allowSkip });
    // Per-step signature(s) and the state map. Matrix cells are absent in this run: only step claims
    // are evaluated (matrix ids are filled in the `pnpm matrix:real` report).
    const uSteps = ordered.map((step) => ({
      id: step.id,
      pass: step.pass === true,
      signature: typeof step.signature === 'string' ? step.signature : null,
      signatures: [
        ...new Set([
          ...(Array.isArray(step.signatures) ? step.signatures : []),
          ...(typeof step.signature === 'string' ? [step.signature] : []),
          ...(step.claims ?? [])
            .map((claim) => claim.signature)
            .filter((signature) => typeof signature === 'string' && signature !== ''),
        ]),
      ],
      ...(step.skipped === true ? { skipped: true, reason: step.reason ?? 'skipped' } : {}),
    }));
    const summary = {
      ...meta,
      cdpPort,
      partial,
      finishedAt: partial ? null : new Date().toISOString(),
      verdict: partial ? { ...verdict, pass: false } : verdict,
      consoleRanges: serializeConsoleRanges(consoleRanges),
      uSteps,
      uStatus: uStatus(uMap, {
        stepResults: ordered,
        quick: false,
        package: scope.package,
        waivers,
        now: Date.now(),
      }),
      steps: ordered,
    };
    try {
      writeJsonAtomic(SUMMARY_FILE, summary);
    } catch (error) {
      if (!partial) throw error;
      console.error(`real-smoke: partial summary not written: ${error?.message ?? error}`);
    }
    return { summary, verdict };
  };
  const record = (step) => {
    steps.push(step);
    const tag = step.skipped === true ? 'SKIP' : step.pass ? 'PASS' : 'FAIL';
    const tail = step.skipped === true ? ` — ${step.reason}` : step.note ? ` — ${step.note}` : '';
    console.log(`  [${tag}] ${step.id} ${step.name}${tail}`);
    writeSummary(true);
  };
  // Session contract: the single live session lives in `ref`; `session`/`page` are mapped at every (re)launch.
  let session = null;
  let page = null;
  const ref = createSessionRef({
    launch: async (label) => {
      if (PORT_FLAG === null) cdpPort = await findFreePort();
      // The repo/temp mask is applied to diagnostics from the start (BEFORE the profile mask).
      return launchSession({ env, exe, rec, label, port: cdpPort, mask });
    },
    onLaunch: (launched) => {
      session = launched;
      page = launched.page;
      meta.sessions.push({
        label: launched.label,
        cdpPort: launched.port,
        attachedAfterLoad: launched.attachedAfterLoad,
        observedFromStart: launched.observedFromStart,
        observedFromIndex: launched.observedFromIndex,
        libraryReadyBeforeReload: launched.libraryReadyBeforeReload,
        // Was the console listener probe captured (step 8 requires it for every session)
        consoleProbe: launched.consoleProbe === true,
      });
    },
  });
  let firstId = null;
  let cardsNow = [];
  let reopenedBookId = null;
  const addedIds = [];
  /** Session state: book count and the visible screen ('library' | 'reader' | 'unknown'). */
  const state = { cards: 0, screen: 'library' };
  const detectScreen = async () => {
    try {
      return (await readState(page)).search.includes('view=reader') ? 'reader' : 'library';
    } catch {
      return 'unknown';
    }
  };
  const openFirst = async () => {
    await waitLibraryReady(page);
    if (firstId === null) {
      cardsNow = await libraryCards(page);
      firstId = cardsNow[0]?.id ?? null;
    }
    if (firstId === null) throw new Error('no first card');
    await openCard(page, firstId);
    await waitState(
      page,
      (s) => s.bsBook === firstId && s.bsPage !== null,
      20_000,
      'first book (ensureState)',
    );
    state.screen = 'reader';
  };
  const ctx = createStepCtx(ref, {
    rec,
    env,
    exe,
    corpus,
    txtPath,
    ipcAdd: IPC_ADD,
    errorCodes,
    h: helpers,
    state,
    seed: () => seedLibrary(ctx, ADD_COUNT),
    openFirst,
    detectScreen,
  });
  /** If the first card is not known yet (e.g. `--only 3` skipped step 2), takes it from the library. */
  const prepareFirst = async () => {
    if (firstId !== null || state.screen !== 'library' || state.cards === 0) return;
    cardsNow = await libraryCards(page).catch(() => []);
    firstId = cardsNow[0]?.id ?? null;
  };

  /** Step runner (see smoke/runner.mjs): ensureState, console range, registered step checks. */
  const runStep = createStepRunner({
    ctx,
    ref,
    rec,
    record,
    consoleRanges,
    prepareFirst,
    detectScreen,
  });

  const inline = {};
  const trials = [];
  const pagehideSeen = [];

  // ---------------------------------------------------------------- inline steps

  // 1 — empty library + no loading loop -------------------------------------------------
  inline['1'] = {
    id: '1',
    name: 'empty library, no load loop',
    requires: { data: 'empty', screen: 'library' },
    leaves: { screen: 'library' },
    run: async () => {
      const t0 = Date.now();
      const ready = await waitLibraryReady(page);
      await sleep(Math.max(0, 5000 - (Date.now() - t0)));
      // Only requests after the observed document (the launchSession reload) are counted.
      const libraryCalls = countIpcRequestsSince(
        rec.requests,
        session.observedFromIndex,
        'library_books',
      );
      const byCmd = ipcCommandCounts(rec.requests);
      const empty = ready.cards === 0 && ready.invite > 0;
      return stepResult('1', 'empty library, no load loop', empty && libraryCalls === 1, {
        // Exactly 1 call measured in the observed document (after the launchSession reload; Open dialog and --ipc-add runs); 0 = not observed, 2+ = loading loop.
        libraryBooksRequests5s: libraryCalls,
        ipcRequestsByCommand: byCmd,
        emptyState: empty,
        screenshot: mask((await shot(page, '1-empty-library')) ?? ''),
        note: `library_books x${libraryCalls} in ~5 s`,
      });
    },
  };

  // 2 — add 25 books (real Open dialog) -----------------------------------------------------
  inline['2'] = {
    id: '2',
    name: 'add 25 books, 25 cards',
    requires: { data: 'empty', screen: 'library' },
    leaves: { screen: 'library' },
    after: async () => {
      cardsNow = await libraryCards(page).catch(() => []);
      firstId = cardsNow[0]?.id ?? null;
      state.cards = cardsNow.length;
    },
    run: async () => {
      const timings = [];
      let method = IPC_ADD ? 'ipc' : 'dialog';
      const failures = [];
      for (let index = 0; index < corpus.files.length; index += 1) {
        const file = corpus.files[index];
        const started = Date.now();
        await clearStale(page);
        let added = false;
        if (method === 'dialog') {
          const driver = startDialogDriver(dialogScript, session.pid, file);
          await page.locator('.bs-lib-add').first().click();
          const outcome = await driver;
          if (outcome.code !== 0 || outcome.out !== 'OK') {
            failures.push(`dialog #${index + 1}: ${outcome.out || `exit ${outcome.code}`}`);
            if (index === 0) {
              // Window automation does not work: give the picker result over IPC and mark this.
              method = 'ipc';
              await page.keyboard.press('Escape').catch(() => undefined);
              await sleep(500);
            } else {
              throw new Error(`dialog automation failed at #${index + 1}: ${outcome.out}`);
            }
          } else {
            added = true;
          }
        }
        if (!added) {
          // The path is first authorized through the test hook, then opened only with the grant.
          const grant = await ipcInvoke(page, 'test_register_book', { path: file });
          await ipcInvoke(page, 'open_picked_path', { grant });
          // On the IPC path there is no UI navigation; we open the reader with the book id right after the library add.
        }
        if (method === 'dialog') {
          const state = await waitState(
            page,
            (s) => s.search.includes('view=reader') && s.bsBook !== null && s.bsPage !== null,
            25_000,
            `reader after add #${index + 1}`,
          );
          addedIds.push(state.bsBook);
          await backToLibrary(page);
        } else {
          await refreshLibrary(page);
          await waitLibraryReady(page);
        }
        timings.push(Date.now() - started);
      }
      meta.addMethod = method;
      const cards = await libraryCards(page);
      const sub = await page.locator('.bs-lib-sub').first().textContent();
      await page.evaluate(() => window.scrollTo(0, 0));
      return stepResult('2', 'add 25 books, 25 cards', cards.length === ADD_COUNT, {
        method,
        cards: cards.length,
        distinctTitles: new Set(cards.map((card) => card.title)).size,
        countLabel: sub,
        addMsMedian: [...timings].sort((a, b) => a - b)[Math.floor(timings.length / 2)],
        addMsMax: Math.max(...timings),
        libraryBooksRequestsTotal: countIpcRequests(rec.requests, 'library_books'),
        failures,
        screenshot: mask((await shot(page, '2-library-25')) ?? ''),
        note: `${cards.length} cards via ${method}`,
      });
    },
  };

  // 3 — reader keys ---------------------------------------------------------------------
  inline['3'] = {
    id: '3',
    name: 'reader keys (Space, Shift+Space, Home, End, focused button)',
    requires: { data: 'seeded', screen: 'library' },
    leaves: { screen: 'reader' },
    run: async () => {
      if (firstId === null) throw new Error('no first card');
      const firstTitle = cardsNow[0].title;
      await openCard(page, firstId);
      const opened = await waitState(
        page,
        (s) => s.bsBook === firstId && s.bsPage === '1',
        20_000,
        'first page',
      );
      const pages = Number(opened.bsPages);
      const results = {};
      const goto = async (key, expected, label) => {
        const t0 = Date.now();
        await page.keyboard.press(key);
        const state = await waitState(
          page,
          (s) => s.bsPage === String(expected) && s.pageInput === String(expected),
          8000,
          label,
        );
        results[label] = { expected, got: state.bsPage, ms: Date.now() - t0 };
      };
      // The default view is continuous mode; Space/Shift+Space scrolls one viewport and does not turn the
      // page. In single/double page mode (not data-bs-view) the old contract applies: Space advances one page.
      const continuous = (await page.locator('.bs-rd-continuous[data-bs-continuous]').count()) > 0;
      const scrollTopOf = () =>
        page.evaluate(
          () => document.querySelector('.bs-rd-continuous[data-bs-continuous]')?.scrollTop ?? null,
        );
      let spaceExpect;
      if (continuous) {
        const top0 = await scrollTopOf();
        for (let i = 0; i < 3; i += 1) {
          await page.keyboard.press('Space');
          await sleep(400);
        }
        const afterSpace = await waitState(
          page,
          (s) => Number(s.bsPage) > 1 && s.pageInput === s.bsPage,
          8000,
          'Space x3 -> later page',
        );
        const top3 = await scrollTopOf();
        results['Space x3'] = {
          mode: 'continuous',
          page: afterSpace.bsPage,
          scrollTop: [top0, top3],
        };
        await page.keyboard.press('Shift+Space');
        await sleep(600);
        const top2 = await scrollTopOf();
        results['Shift+Space'] = { mode: 'continuous', scrollTop: [top3, top2] };
        spaceExpect = {
          space: top3 > top0 && Number(afterSpace.bsPage) > 1,
          shift: top2 < top3,
        };
        await goto('Home', 1, 'Home');
      } else {
        for (let i = 0; i < 3; i += 1) {
          await page.keyboard.press('Space');
          await sleep(120);
        }
        const afterSpace = await waitState(
          page,
          (s) => s.bsPage === '4' && s.pageInput === '4',
          8000,
          'Space x3 -> 4',
        );
        results['Space x3'] = { mode: 'paged', expected: 4, got: afterSpace.bsPage };
        await goto('Shift+Space', 3, 'Shift+Space');
        await goto('Home', 1, 'Home');
        spaceExpect = {
          space: afterSpace.bsPage === '4',
          shift: results['Shift+Space'].got === '3',
        };
      }
      // Focus is on a toolbar button: Space must not turn the page.
      await page.locator('[data-bs-open-search]').first().focus();
      await page.keyboard.press('Space');
      await sleep(900);
      const afterButton = await readState(page);
      results['Space on toolbar button'] = {
        expected: 1,
        got: afterButton.bsPage,
        searchOpened: afterButton.searchOpen,
      };
      await page.keyboard.press('Escape');
      await sleep(200);
      await page.evaluate(() => {
        const active = document.activeElement;
        if (active instanceof HTMLElement) active.blur();
      });
      await goto('End', pages, 'End');
      const pass =
        spaceExpect.space &&
        spaceExpect.shift &&
        results.Home.got === '1' &&
        results['Space on toolbar button'].got === '1' &&
        results.End.got === String(pages);
      return stepResult('3', 'reader keys (Space, Shift+Space, Home, End, focused button)', pass, {
        book: firstTitle,
        pages,
        results,
        screenshot: mask((await shot(page, '3-reader-keys')) ?? ''),
      });
    },
  };

  // 4 — progress is not lost on a quick exit ----------------------------------------------
  inline['4'] = {
    id: '4',
    name: 'page 5, exit within 200 ms, reopen -> page 5',
    requires: { data: 'seeded', screen: 'reader' },
    leaves: { screen: 'reader' },
    run: async () => {
      if (firstId === null) throw new Error('no first card');
      await page.locator('.bs-rd-pgin').fill('5');
      await page.locator('.bs-rd-pgin').press('Enter');
      await waitState(page, (s) => s.bsPage === '5', 8000, 'page 5 shown');
      const shownAt = Date.now();
      await page.locator('[data-bs-library]').first().click();
      const exitMs = Date.now() - shownAt;
      await waitLibraryReady(page);
      await openCard(page, firstId);
      const first = await waitState(
        page,
        (s) => s.bsPage !== null && s.bsBook === firstId,
        20_000,
        'reopened first page',
      );
      reopenedBookId = firstId;
      return stepResult('4', 'page 5, exit within 200 ms, reopen -> page 5', first.bsPage === '5', {
        exitAfterShownMs: exitMs,
        reopenedFirstRenderedPage: first.bsPage,
        pageInput: first.pageInput,
        resumePageAttr: first.resumePage,
        screenshot: mask((await shot(page, '4-resume')) ?? ''),
        note: `exit after ${exitMs} ms, reopened on page ${first.bsPage}`,
      });
    },
  };

  // 5 — selection bubble on a /Rotate 90 page (+ 5b: is the bubble near the selection; unrotated control) --
  inline['5'] = {
    id: '5',
    name: 'rotated page: select text -> balloon',
    requires: { data: 'seeded', screen: 'reader' },
    leaves: { screen: 'reader' },
    run: async () => {
      // Control: the same measurement on an unrotated page (first book, page 5); validates the "near" criterion.
      let control = null;
      const continuousNow =
        (await page.locator('.bs-rd-continuous[data-bs-continuous]').count()) > 0;
      try {
        await page.locator('.bs-rd-pgin').fill('5');
        await page.locator('.bs-rd-pgin').press('Enter');
        await waitState(page, (s) => s.bsPage === '5', 10_000, 'control page 5');
        await page.waitForFunction(
          () =>
            document.querySelectorAll(
              '.bs-rd-continuous-page[data-bs-page-index="5"] .bs-text-layer span, .bs-rd-page-host .bs-text-layer span',
            ).length > 0,
          null,
          { timeout: 15_000 },
        );
        await sleep(400);
        control = await selectAndMeasure(page, 'Pencereden', continuousNow ? 5 : null);
      } catch (error) {
        control = {
          error: error instanceof Error ? error.message : String(error),
          balloonDistancePx: null,
        };
      }
      const before = await readState(page);
      await clearStale(page);
      const child = spawn(exe, [corpus.rotated], {
        env: env.vars,
        stdio: 'ignore',
        windowsHide: true,
      });
      const exit = await waitExit(child, 15_000);
      const opened = await waitState(
        page,
        (s) => s.bsBook !== null && s.bsBook !== before.bsBook && s.bsPage !== null,
        25_000,
        'rotated book first page',
      );
      await page.locator('.bs-rd-pgin').fill('3');
      await page.locator('.bs-rd-pgin').press('Enter');
      await waitState(
        page,
        (s) => s.bsPage === '3' && s.bsBook === opened.bsBook,
        10_000,
        'rotated page 3',
      );
      const rotatedContinuous =
        (await page.locator('.bs-rd-continuous[data-bs-continuous]').count()) > 0;
      await page.waitForFunction(
        () =>
          document.querySelectorAll(
            '.bs-rd-continuous-page[data-bs-page-index="3"] .bs-text-layer span, .bs-rd-page-host .bs-text-layer span',
          ).length > 0,
        null,
        { timeout: 15_000 },
      );
      await sleep(400);
      const canvas = await page.evaluate((continuousMode) => {
        const element = continuousMode
          ? document.querySelector('.bs-rd-continuous-page[data-bs-page-index="3"] canvas')
          : document.querySelector('.bs-rd-page-host canvas');
        return element ? { w: element.width, h: element.height } : null;
      }, rotatedContinuous);
      const measured = await selectAndMeasure(page, 'Çağrı', rotatedContinuous ? 3 : null);
      const { info } = measured;
      const visible =
        info.balloon !== null &&
        info.balloon.w > 0 &&
        info.balloon.h > 0 &&
        info.balloon.x >= 0 &&
        info.balloon.y >= 0 &&
        info.balloon.x + info.balloon.w <= info.viewport.w + 1 &&
        info.balloon.y + info.balloon.h <= info.viewport.h + 1;
      const rotated = canvas !== null && canvas.w > canvas.h;
      const shotFile = await shot(page, '5-rotated-selection');
      // 5b: is the bubble near the selection? Threshold 100 px; the control (unrotated) page must pass this criterion.
      const NEAR_PX = 100;
      const INK_MIN = 0.02;
      const inkOf = (m) => m?.info?.inkFractionUnderSelection ?? null;
      const controlValid =
        control !== null &&
        inkOf(control) !== null &&
        inkOf(control) >= INK_MIN &&
        control.balloonDistancePx !== null &&
        control.balloonDistancePx <= NEAR_PX;
      const near = measured.balloonDistancePx !== null && measured.balloonDistancePx <= NEAR_PX;
      const overText = inkOf(measured) !== null && inkOf(measured) >= INK_MIN;
      record(
        stepResult(
          '5b',
          'rotated page: selection and balloon sit on the visible text',
          controlValid && near && overText,
          {
            thresholdPx: NEAR_PX,
            inkMin: INK_MIN,
            rotatedInkFractionUnderSelection: inkOf(measured),
            controlInkFractionUnderSelection: inkOf(control),
            rotatedBalloonDistancePx: measured.balloonDistancePx,
            rotatedSelectionRect: info.selectionRect,
            rotatedBalloonRect: info.balloon,
            controlUnrotatedBalloonDistancePx: control?.balloonDistancePx ?? null,
            controlValid,
            screenshot: mask(shotFile ?? ''),
            note: `rotated: ink under selection ${inkOf(measured)} (unrotated control ${inkOf(control)}, min ${INK_MIN}); balloon ${measured.balloonDistancePx} px from the selection`,
          },
        ),
      );
      return stepResult(
        '5',
        'rotated page: select text -> balloon',
        measured.selected && info.hasLocator && visible && rotated,
        {
          openedVia: 'second instance argv',
          secondInstanceExitMs: exit.ms,
          secondInstanceExited: exit.exited,
          canvas,
          landscapeCanvasProvesRotation: rotated,
          selectionMethod: measured.method,
          selection: info,
          screenshot: mask(shotFile ?? ''),
        },
      );
    },
  };

  // 6 — the last opened book is first -----------------------------------------------------
  inline['6'] = {
    id: '6',
    name: 'last opened book is first in the library',
    requires: { data: 'seeded', screen: 'reader' },
    leaves: { screen: 'library' },
    run: async () => {
      await backToLibrary(page);
      const cards = await libraryCards(page);
      const target = cards[9];
      if (!target) throw new Error('fewer than 10 cards');
      await openCard(page, target.id);
      await waitState(
        page,
        (s) => s.bsBook === target.id && s.bsPage !== null,
        20_000,
        'target page',
      );
      await sleep(1200);
      await backToLibrary(page);
      const after = await libraryCards(page);
      const primary = firstIs(
        after.map((card) => card.id),
        target.id,
      );
      // Informational: is the order updated even when the book is exited right after opening (< 200 ms)?
      const quickTarget = after[14];
      await openCard(page, quickTarget.id);
      await waitState(
        page,
        (s) => s.bsBook === quickTarget.id && s.bsPage !== null,
        20_000,
        'quick target page',
      );
      await sleep(80);
      await backToLibrary(page);
      const afterQuick = await libraryCards(page);
      const quick = firstIs(
        afterQuick.map((card) => card.id),
        quickTarget.id,
      );
      return stepResult('6', 'last opened book is first in the library', primary, {
        openedTitle: target.title,
        firstTitleAfter: after[0]?.title,
        quickExitVariant: {
          title: quickTarget.title,
          firstAfter: afterQuick[0]?.title,
          movedToFirst: quick,
        },
        screenshot: mask((await shot(page, '6-order')) ?? ''),
        note: `dwell 1.2 s: ${primary ? 'first' : 'NOT first'}; quick exit: ${quick ? 'first' : 'not first'}`,
      });
    },
  };

  // 7 — registered step: scripts/smoke/steps/07-txt-rejected.mjs (loaded by registry.mjs).

  // 9 — progress save on window close (three attempts, each a new process) -------------------
  inline['9'] = {
    id: '9',
    name: 'window close right after page change: progress persisted',
    requires: { data: 'seeded', screen: 'library' },
    leaves: { screen: 'any' },
    run: async () => {
      // Each attempt uses a separate, never-opened book (ids are taken up front; they do not get mixed even if the order changes).
      await backToLibrary(page).catch(() => undefined);
      const pool = (await libraryCards(page)).slice(15, 19);
      const plan = [
        { target: pool[0], page: 7, delayMs: 0 },
        { target: pool[1], page: 8, delayMs: 0 },
        { target: pool[2], page: 6, delayMs: 300 },
        { target: pool[3], page: 9, delayMs: 1200 },
      ];
      for (const [trialIndex, item] of plan.entries()) {
        const target = item.target;
        const trial = {
          title: target.title,
          pageSet: item.page,
          closeDelayAfterPageShownMs: item.delayMs,
          pass: false,
        };
        trials.push(trial);
        try {
          await backToLibrary(page).catch(() => undefined);
          await openCard(page, target.id);
          await waitState(
            page,
            (s) => s.bsBook === target.id && s.bsPage === '1',
            20_000,
            'trial first page',
          );
          await page.locator('.bs-rd-pgin').fill(String(item.page));
          await page.locator('.bs-rd-pgin').press('Enter');
          await waitState(page, (s) => s.bsPage === String(item.page), 8000, 'trial page shown');
          if (item.delayMs > 0) await sleep(item.delayMs);
          const closeReq = await requestClose(closeScript, session.pid);
          trial.closeRequestPosted = closeReq.posted;
          const exit = await waitExit(session.child, 10_000);
          trial.closeToExitMs = exit.ms;
          trial.exitedGracefully = exit.exited;
          if (!exit.exited) killTree(session.pid);
          // New process, same isolated data (a single relaunch helper: closes the old session, starts the new one).
          await relaunch(ref, { label: `B${trialIndex + 1}` });
          await waitLibraryReady(page);
          const hide = await page.evaluate(() => localStorage.getItem('bsSmokePageHide'));
          await openCard(page, target.id);
          const resumed = await waitState(
            page,
            (s) => s.bsBook === target.id && s.bsPage !== null,
            20_000,
            'trial resumed page',
          );
          pagehideSeen.push(hide !== null);
          trial.pagehideFiredBeforeExit = hide !== null;
          trial.reopenedPage = resumed.bsPage;
          trial.pass = resumed.bsPage === String(item.page);
          await page.evaluate(() => localStorage.removeItem('bsSmokePageHide'));
        } catch (error) {
          trial.error = error instanceof Error ? error.message : String(error);
          // A live session is needed for the next attempt.
          if (session.child.exitCode !== null || session.child.signalCode !== null) {
            try {
              await relaunch(ref, { label: `R${trialIndex + 1}` });
            } catch (relaunchError) {
              trial.error += ` | relaunch failed: ${relaunchError instanceof Error ? relaunchError.message : String(relaunchError)}`;
              break;
            }
          }
        }
      }
      const shotFile = await shot(page, '9-after-close-reopen');
      return stepResult(
        '9',
        'window close right after page change: progress persisted',
        trials.length === plan.length && trials.every((t) => t.pass),
        {
          trials,
          screenshot: mask(shotFile ?? ''),
          note: trials
            .map(
              (t) =>
                `${t.pageSet}->${t.reopenedPage ?? 'error'}${t.closeDelayAfterPageShownMs > 0 ? ` (close +${t.closeDelayAfterPageShownMs} ms)` : ''}`,
            )
            .join(', '),
        },
      );
    },
  };

  // 10 — on pressing X the window closes within 3 s: reader and library screens -------------
  inline['10'] = {
    id: '10',
    name: 'window close completes within 3 s (reader and library screens)',
    requires: { data: 'seeded', screen: 'any' },
    leaves: { screen: 'any' },
    run: async () => {
      const results = [];
      const screens = ['library', 'reader'];
      for (const screen of screens) {
        for (let attempt = 1; attempt <= CLOSE_TRIALS; attempt += 1) {
          // The previous session (from step 9 or a previous attempt) may still be alive: because of the single-instance plugin
          // the second process exits immediately (code 0). The single relaunch helper closes the old one first.
          await relaunch(ref, { label: `C-${screen}${attempt}` });
          // The launch may show the last book again (reader) or open the library: whichever comes,
          // bring up the requested screen.
          await waitState(
            page,
            (s) =>
              s.search.includes('view=reader')
                ? s.bsBook !== null && s.bsPage !== null
                : !s.search.includes('view=') || s.search.includes('view=library'),
            20_000,
            'close trial start screen',
          );
          const startedInReader = (await readState(page)).search.includes('view=reader');
          if (screen === 'library') {
            if (startedInReader) await backToLibrary(page);
            else await waitLibraryReady(page);
          } else if (!startedInReader) {
            await waitLibraryReady(page);
            if (firstId === null) throw new Error('no first card');
            await openCard(page, firstId);
            await waitState(
              page,
              (s) => s.bsBook === firstId && s.bsPage !== null,
              20_000,
              'close trial reader',
            );
          }
          await sleep(600);
          const req = await requestClose(closeScript, session.pid);
          const exit = await waitExit(session.child, CLOSE_LIMIT_MS + 7000);
          const measure = {
            screen,
            attempt,
            posted: req.posted,
            output: req.output,
            exited: exit.exited,
            exitCode: session.child.exitCode,
            ms: exit.ms,
          };
          measure.verdict = classifyClose(measure, process.env);
          measure.pass = measure.verdict === 'pass';
          results.push(measure);
          if (!exit.exited) killTree(session.pid);
        }
      }
      const slowest = Math.max(...results.map((entry) => entry.ms));
      const name = 'window close completes within 3 s (reader and library screens)';
      // Aggregation lives in a pure function (result.mjs, closeStepResult) and is unit tested.
      return closeStepResult('10', name, results, screens.length * CLOSE_TRIALS, {
        limitMs: CLOSE_LIMIT_MS,
        results,
        note: `${results.filter((entry) => entry.pass).length}/${results.length} closed <= ${CLOSE_LIMIT_MS} ms, slowest ${slowest} ms`,
      });
    },
  };

  // 8 — console and network across the whole process (all sessions); always last and always runs -----------
  const runConsoleAndNetwork = () => {
    const consoleErrors = rec.console.filter((entry) => entry.type === 'error');
    const consoleWarnings = rec.console.filter((entry) => entry.type === 'warning');
    const external = externalRequests(rec.requests);
    // Errors/warnings the step reports within its own range and budget are expected; everything else FAILs.
    // Warnings are also a FAIL criterion (there is no known-warning list): after the reload was removed, 0 warnings were measured.
    const attribution = attributeConsole(rec.console, consoleRanges);
    const unexpectedList = unexpectedConsole(rec.console, consoleRanges);
    const expectedTotal = attribution.expected.reduce((sum, item) => sum + item.count, 0);
    // If the listener is not live, "0 errors" is not evidence (every session's probe must have been captured).
    const listener = consoleListenerCheck(meta.sessions);
    steps.push(
      stepResult(
        '8',
        'console errors 0, external requests 0',
        listener.ok &&
          attribution.unexpectedErrors === 0 &&
          attribution.unexpectedWarnings === 0 &&
          rec.pageErrors.length === 0 &&
          external.length === 0,
        {
          consoleListenerAttached: listener.ok,
          consoleListenerMissing: listener.missing,
          consoleErrors: attribution.unexpectedErrors,
          consoleErrorsTotal: consoleErrors.length,
          consoleErrorSamples: unexpectedList.filter((entry) => entry.type === 'error').slice(0, 5),
          expectedConsole: attribution.expected,
          expectedConsoleTotal: expectedTotal,
          pageErrors: rec.pageErrors.length,
          pageErrorSamples: rec.pageErrors.slice(0, 5),
          consoleWarnings: attribution.unexpectedWarnings,
          consoleWarningsTotal: consoleWarnings.length,
          consoleWarningSamples: unexpectedList
            .filter((entry) => entry.type === 'warning')
            .slice(0, 5)
            .map((entry) => ({ session: entry.session, text: entry.text.slice(0, 160) })),
          totalRequests: rec.requests.length,
          externalRequests: external.length,
          externalSamples: external.slice(0, 5).map(mask),
          note: `${listener.ok ? '' : `console listener not attached (no probe from ${listener.sessions === 0 ? 'any session' : listener.missing.join(',')}); `}${attribution.unexpectedErrors} unexpected errors, ${attribution.unexpectedWarnings} unexpected warnings, ${expectedTotal} expected (${attribution.expected.map((item) => `${item.stepId}:${item.count}`).join(' ') || 'none'})`,
        },
      ),
    );
    const last = steps[steps.length - 1];
    writeSummary(true);
    console.log(
      `  [${last.pass ? 'PASS' : 'FAIL'}] 8 ${last.name}${last.consoleListenerAttached ? '' : ' — console listener not attached'} — errors ${last.consoleErrors} (expected ${expectedTotal}), page errors ${last.pageErrors}, warnings ${last.consoleWarnings}, external ${last.externalRequests}/${last.totalRequests}`,
    );
  };

  // Run plan: inline 1-6, registered steps, inline 9 and 10, step 8 last.
  const plan = planSteps({
    head: ['1', '2', '3', '4', '5', '6'],
    registered: registeredScoped,
    tail: ['9', '10'],
    final: '8',
  });
  console.log(
    `plan: ${plan.map((item) => item.id).join(' ')}${only === null ? '' : `  (--only ${[...only].join(',')})`}`,
  );
  // `--only 5b` runs step 5 (5b is recorded inside it).
  const selected = (id) => only === null || only.has(id) || (id === '5' && only.has('5b'));
  /** On a fatal launch failure the working directory (the WebView2 log is there) is not deleted; the CI artifact is collected from it. */
  let fatalLaunch = null;
  try {
    try {
      await ref.launch('A');
    } catch (error) {
      fatalLaunch = error;
      try {
        writeLaunchFailureSummary({
          summaryFile: SUMMARY_FILE,
          meta,
          cdpPort,
          steps,
          allowSkip,
          error,
          mask,
          profileVars: env.vars,
        });
        console.error(
          `real-smoke: launch failed; summary written to ${mask(SUMMARY_FILE)} (work dir kept: ${mask(work)})`,
        );
      } catch (writeError) {
        console.error(
          `real-smoke: launch failure summary not written: ${writeError?.message ?? writeError}`,
        );
      }
      throw error;
    }
    // If the recovery relaunch also fails, no session remains: the remaining steps are skipped, 8 still runs.
    let halted = false;
    for (const item of plan) {
      if (item.id === '8') {
        runConsoleAndNetwork();
        continue;
      }
      if (!selected(item.id)) {
        console.log(`  [SKIP] ${item.id} (not in --only)`);
        continue;
      }
      if (halted) {
        console.log(`  [SKIP] ${item.id} (run halted: no live session)`);
        continue;
      }
      halted =
        (await (item.kind === 'registered'
          ? runStep(item.def, () => item.def.run(ctx), true)
          : runStep(inline[item.id], inline[item.id].run, false))) === true;
      if (halted) console.error('real-smoke: no live session left; remaining steps are skipped');
    }
  } finally {
    if (session) await closeSession(session);
    // If the launch failed the working directory stays for diagnosis (WebView2 log, isolated profile); on a successful or
    // normal FAIL run the temporary directory is still deleted.
    if (!KEEP && fatalLaunch === null) {
      try {
        // Only the working directory we produced ourselves (`run-*` under OUT_ROOT).
        if (path.dirname(work) === OUT_ROOT && path.basename(work).startsWith('run-')) {
          fs.rmSync(work, { recursive: true, force: true });
        }
      } catch {
        /* temporary directory could not be deleted: unimportant */
      }
    }
  }

  steps.sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
  const { verdict } = writeSummary(false);
  // Every skipped step appears in the summary with its reason (no silent green).
  for (const id of verdict.skipped) {
    const skipped = steps.find((step) => step.id === id);
    console.log(
      `SKIP ${id}: ${skipped?.reason ?? 'skipped'}${allowSkip.has(id) ? ' (allowed by BS_SMOKE_ALLOW_SKIP)' : ''}`,
    );
  }
  const passed = steps.filter((step) => step.pass === true).length;
  console.log(
    `\nreal-smoke: ${verdict.pass ? 'GEÇTİ' : 'KAÇTI'} — ${passed}/${verdict.total} PASS` +
      `${verdict.skipped.length ? `, SKIP: ${verdict.skipped.join(', ')}` : ''}` +
      `${verdict.failed.length ? `, FAIL: ${verdict.failed.join(', ')}` : ''}` +
      `\ncdp port (last launch): ${cdpPort} (${PORT_FLAG !== null ? 'flag' : 'free-per-launch'}; ${meta.sessions.length} launches)` +
      `\nözet: ${mask(SUMMARY_FILE)}\nekran görüntüleri: ${mask(SHOT_DIR)}`,
  );
  if (!verdict.pass) process.exitCode = 1;
}

const MODULE_PATH = fileURLToPath(import.meta.url);
const ENTRY_PATH = typeof process.argv[1] === 'string' ? path.resolve(process.argv[1]) : '';
const invokedDirectly =
  ENTRY_PATH !== '' &&
  (ENTRY_PATH === MODULE_PATH ||
    (process.platform === 'win32' && ENTRY_PATH.toLowerCase() === MODULE_PATH.toLowerCase()));

if (invokedDirectly) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
