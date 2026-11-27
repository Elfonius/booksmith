#!/usr/bin/env node
// PDF smoke test. Two modes:
//
// 1) First page (default): drives the release exe over CDP, opens a PDF with `?open=<path>`,
//    and proves the page is rendered and shows the network behaviour.
//
//    node scripts/pdf-smoke.mjs --pdf test-corpus/public/pdf/pd-text-chinawhoswho-1922.pdf \
//      --label big --runs 3 --shot page1.png
//
// 2) Selection (`--select-sentence`): opens with `&page=N` (default 3); on the text layer it
//    (a) makes a programmatic Range selection, (b) makes a real mouse drag with CDP
//    `Input.dispatchMouseEvent`; (c) verifies the `dataset.bsSelection` locator;
//    (d) measures the `locatorToRects` round trip against the DOM range centers
//    within +-2 px. `--dsf 1,2` runs 100%/200% display scales by emulation
//    (`--force-device-scale-factor`; the Windows display setting is not touched).
//
//    node scripts/pdf-smoke.mjs --pdf test-corpus/synthetic/synthetic-pdf-tr-10p.pdf \
//      --page 3 --select-sentence --dsf 1,2
//
// 3) Persistence (`--persist`): end-to-end proof across three separate processes.
//    (A) Opens with `&page=3&smoke=1`, selects the sentence, makes a real CDP click on the
//        "Highlight" button (`data-bs-highlights` 1, rect >= 1); deletes this record
//        through the smoke bridge. Selects the sentence again and clicks "Note", types the
//        note with the real keyboard and saves with Enter (one highlight + note). Walks
//        3->4->3 with `ArrowRight`/`ArrowLeft` and waits for the 500 ms debounced
//        `progress_save` (page 3); the process is killed.
//        Evidence: the `annotation_list` IPC response + the live SQLite row.
//    (B) a new process opens with `?open=` (no page parameter): the opened page is 3
//        (resume), the loaded highlight is 1, the note text is identical in `annotation_list`;
//        the note is deleted with `window.__bsSmoke.deleteAnnotation`, the highlight drops
//        to 0; the process is killed.
//    (C) a new process again with `?open=`: page 3 (progress stays), highlight 0
//        (soft delete persists).
//
//    node scripts/pdf-smoke.mjs --persist
//
// 4) Search (`--search`): opens the search bar with `Ctrl+F` and types the query with the real
//    keyboard; Turkish folded search `isik` ≡ `ISIK` ≡ `ışık` (same hit counts), 3 hits on
//    page 5, page jumps with `Enter`/`Shift+Enter` + hit rectangles, closing with `Esc`.
//    A non-folding `toLowerCase` check finds 0 on the same page (negative control).
//
//    node scripts/pdf-smoke.mjs --search
//    node scripts/pdf-smoke.mjs --search --pdf test-corpus/public/pdf/pd-text-chinawhoswho-1922.pdf \
//      --label big-search --page 1 --queries isik,the
//
// 5) Theme and language (`--themes`): 4 app themes x 2 languages = 8 processes. Each
//    run opens with `?theme=<t>&lang=<l>&rt=auto`; `<html data-theme>`,
//    `<html lang>`, `data-bs-reading-theme` (auto -> the expected reading theme),
//    the search bar label/placeholder and `data-bs-px` are verified; the search
//    bar is opened and closed; theme and language are switched **with the product's own
//    selectors** and measured (`data-bs-theme-switch-ms`, `data-bs-lang-switch-ms`) and
//    then reverted. Screenshot at `%TEMP%\bs-s9\<theme>-<lang>.png`.
//
//    node scripts/pdf-smoke.mjs --themes
//    node scripts/pdf-smoke.mjs --theme=minimal-dark --lang=tr     (single run)
//
// What it does (first page mode):
// 1. Starts the `pnpm tauri build --no-bundle` output (the release exe) with `--remote-debugging-port=19227`
//    passed through `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` (a new process for every run).
// 2. Opens `http://tauri.localhost/?open=<url-encoded absolute path>` with `Page.navigate`.
// 3. Polls the `document.documentElement.dataset` attributes with `Runtime.evaluate` (<= 30 s).
// 4. Records book requests and `/pdfjs/` assets in the `Network` domain; proves there is no
//    unbroken full GET, shows `Range` + 206 responses, and that worker/font requests are 200
//    and come from the same origin.
// 5. Counts console errors and CSP violations, takes a screenshot, closes the process.
// 6. Writes raw JSON + a summary (median/max) per run; the summary is printed to stdout.
//
// Node standard library only (WebSocket is built in on Node 24). No personal path is
// printed/written: reports use the file name and the `<repo>` shorthand.

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { testEnv } from './smoke/session.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 19227;
// Release exe: `CARGO_TARGET_DIR` if set, otherwise the repo `target/`; an old build output may sit
// in LOCALAPPDATA. The newest timestamped exe is chosen (a stale binary is never run).
const EXE_CANDIDATES = [
  ...(process.env.CARGO_TARGET_DIR ? [path.join(process.env.CARGO_TARGET_DIR, 'release', 'booksmith-tauri.exe')] : []),
  path.join(REPO, 'target', 'release', 'booksmith-tauri.exe'),
  path.join(process.env.LOCALAPPDATA ?? '', 'booksmith', 'target', 'release', 'booksmith-tauri.exe'),
];
const EXE =
  EXE_CANDIDATES.filter((candidate) => fs.existsSync(candidate)).sort(
    (a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs,
  )[0] ?? EXE_CANDIDATES[0];
const OUT_DIR = path.join(os.tmpdir(), 'bs-s5b');
/** Theme/language matrix: screenshots and the summary are written here (no personal path). */
const S9_OUT_DIR = path.join(os.tmpdir(), 'bs-s9');
const APP_ORIGIN = 'http://tauri.localhost';
const POLL_TIMEOUT_MS = 30_000;
/** The product's SQLite file: persistence proof is read after the process has died. */
const DB_PATH = path.join(process.env.APPDATA ?? '', 'BookSmith', 'booksmith.db');

// Theme/language matrix: four app themes, two languages, `auto` reading mapping.
const APP_THEMES_MATRIX = ['smithy-day', 'smithy-night', 'minimal-light', 'minimal-dark'];
const READING_BY_APP = {
  'smithy-day': 'sepia',
  'smithy-night': 'lantern',
  'minimal-light': 'paper',
  'minimal-dark': 'dark',
};
/** The search button/placeholder come from the dictionary; the smoke test matches the expected text. */
const SEARCH_LABEL = { en: 'Search in book', tr: 'Kitapta ara' };

// Selection sentence: identical to SENTENCE_P3 in `scripts/corpus/generate-pdf.mjs` (page 3).
const SENTENCE_P3 = "İstanbul'da ılık bir öğleden sonra, Çağrı şiir okuyordu.";
// Note text: Turkish characters + spaces; saved with Enter, and must appear identically in the
// `annotation_list` response after reopening.
const NOTE_TEXT = "S12 kabul notu: ışık ve gölge, Çağrı'nın şiiri.";
// tr-10p page labels: pages 1-2 roman (i, ii), from 3 on decimal -> page 3 = "1".
const EXPECTED_PAGE_LABEL = '1';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function arg(name, fallback) {
  // Two forms: `--name value` and `--name=value` (the theme/language flags use the latter).
  const prefix = `--${name}=`;
  const inline = process.argv.find((value) => value.startsWith(prefix));
  if (inline !== undefined) return inline.slice(prefix.length);
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 ? process.argv[index + 1] : fallback;
}

const SELECT = process.argv.includes('--select-sentence');
const PERSIST = process.argv.includes('--persist');
const SEARCH = process.argv.includes('--search');
const THEMES_MATRIX = process.argv.includes('--themes');
/** Theme/language flags for a single run (`?theme=`, `?lang=`, `?rt=`). */
const THEME = arg('theme', '');
const LANG = arg('lang', '');
const RT = arg('rt', '');
const PDF = path.resolve(
  REPO,
  arg(
    'pdf',
    SELECT || PERSIST || SEARCH
      ? 'test-corpus/synthetic/synthetic-pdf-tr-10p.pdf'
      : 'test-corpus/public/pdf/pd-text-chinawhoswho-1922.pdf',
  ),
);
const RUNS = Number(arg('runs', '3'));
const LABEL = arg('label', path.basename(PDF, '.pdf'));
const SHOT = arg('shot', `${LABEL}.png`);
const PAGE = Number(arg('page', SELECT || PERSIST ? '3' : '0'));
const DSFS = String(arg('dsf', '1'))
  .split(',')
  .map((value) => Number(value.trim()))
  .filter((value) => Number.isFinite(value) && value > 0);

const mask = (value) =>
  String(value)
    .replaceAll(REPO.replaceAll('\\', '/'), '<repo>')
    .replaceAll(REPO, '<repo>')
    .replaceAll(os.tmpdir().replaceAll('\\', '/'), '%TEMP%')
    .replaceAll(os.tmpdir(), '%TEMP%');

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

/**
 * Reads live (deleted_at NULL) notes from SQLite after the process has died.
 * Read-only; returns `null` if there is no DB, `{error}` on failure.
 */
function readDbAnnotations(bookId) {
  if (!bookId || !fs.existsSync(DB_PATH)) return null;
  try {
    const db = new DatabaseSync(DB_PATH, { readOnly: true });
    try {
      return db
        .prepare(
          'SELECT id, quote, note, color, created_at FROM annotations WHERE book_id = ? AND deleted_at IS NULL ORDER BY created_at',
        )
        .all(bookId);
    } finally {
      db.close();
    }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/** Whether `booksmith-tauri.exe` is running (cold-run precondition; user processes are not touched). */
function appProcessCount() {
  try {
    const out = execFileSync(
      'powershell',
      ['-NoProfile', '-Command', "(Get-Process booksmith-tauri -ErrorAction SilentlyContinue | Measure-Object).Count"],
      { encoding: 'utf8' },
    );
    return Number(out.trim());
  } catch {
    return -1;
  }
}

function killTree(pid) {
  try {
    execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  } catch {
    /* already exited */
  }
}

async function waitForPageTarget(timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page;
    } catch {
      /* port not open yet */
    }
    await sleep(150);
  }
  throw new Error('no CDP page target');
}

/** CDP client; child targets (workers) are routed with `sessionId`. */
function connectCdp(wsUrl, onEvent) {
  const ws = new WebSocket(wsUrl);
  const pending = new Map();
  let nextId = 0;
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id !== undefined && pending.has(message.id)) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(`${message.error.message} (${message.error.code})`));
      else resolve(message.result);
      return;
    }
    if (message.method) onEvent(message.method, message.params ?? {}, message.sessionId);
  });
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      const payload = { id, method, params };
      if (sessionId) payload.sessionId = sessionId;
      ws.send(JSON.stringify(payload));
    });
  return {
    send,
    close: () => ws.close(),
    opened: new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', () => reject(new Error('CDP websocket error')), { once: true });
    }),
  };
}

/** A single run: process + CDP session, measurement, network/console evidence, screenshot, shutdown. */
async function runOnce(runIndex, options = {}) {
  // Wall clock measured from process spawn (auxiliary information; the binding "first page"
  // time is the product's `data-bs-first-page-ms` value).
  const launchAt = Date.now();
  const browserArgs = [`--remote-debugging-port=${PORT}`];
  if (options.dsf) browserArgs.push(`--force-device-scale-factor=${options.dsf}`);
  const child = spawn(EXE, [], {
    // The test hook works only with `BOOKSMITH_TEST_ROOT`, read once at process start;
    // the same shared helper as the other harness launchers (one common root).
    env: testEnv({
      ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: browserArgs.join(' '),
    }),
    stdio: 'ignore',
    windowsHide: false,
  });

  const requests = new Map();
  const order = [];
  const consoleMessages = [];
  const workerSessions = [];

  const record = (id, patch) => {
    const existing = requests.get(id);
    if (existing) Object.assign(existing, patch);
  };

  const onEvent = (method, params, sessionId) => {
    const p = params;
    switch (method) {
      case 'Network.requestWillBeSent': {
        const entry = {
          requestId: p.requestId,
          session: sessionId ?? 'page',
          url: p.request.url,
          method: p.request.method,
          range: header(p.request.headers, 'range'),
          origin: header(p.request.headers, 'origin'),
          type: p.type,
          status: null,
          mimeType: null,
          contentLength: null,
          contentRange: null,
          failed: null,
        };
        requests.set(p.requestId, entry);
        order.push(entry);
        break;
      }
      case 'Network.requestWillBeSentExtraInfo': {
        const range = header(p.headers, 'range');
        if (range) record(p.requestId, { range });
        break;
      }
      case 'Network.responseReceived':
        record(p.requestId, {
          status: p.response.status,
          mimeType: p.response.mimeType,
          contentLength: header(p.response.headers, 'content-length'),
          contentRange: header(p.response.headers, 'content-range'),
          fromDiskCache: p.response.fromDiskCache ?? false,
        });
        break;
      case 'Network.loadingFailed':
        record(p.requestId, { failed: p.errorText });
        break;
      case 'Target.attachedToTarget': {
        workerSessions.push({ sessionId: p.sessionId, type: p.targetInfo?.type, url: p.targetInfo?.url });
        if (p.sessionId) {
          // The worker was paused before its script loaded (`waitForDebuggerOnStart`): we enable
          // Network now and resume it, so the worker script's 200 response is recorded too.
          void (async () => {
            await cdp.send('Network.enable', {}, p.sessionId).catch(() => undefined);
            await cdp.send('Network.setCacheDisabled', { cacheDisabled: true }, p.sessionId).catch(() => undefined);
            await cdp.send('Runtime.runIfWaitingForDebugger', {}, p.sessionId).catch(() => undefined);
          })();
        }
        break;
      }
      case 'Runtime.consoleAPICalled': {
        const text = (p.args ?? []).map((a) => a.value ?? a.description ?? '').join(' ');
        consoleMessages.push({ source: `console.${p.type}`, level: p.type, text: String(text).slice(0, 500) });
        break;
      }
      case 'Runtime.exceptionThrown':
        consoleMessages.push({
          source: 'exception',
          level: 'error',
          text: String(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text).slice(0, 500),
        });
        break;
      case 'Log.entryAdded':
        consoleMessages.push({
          source: `log.${p.entry?.source}`,
          level: p.entry?.level,
          text: String(p.entry?.text ?? '').slice(0, 500),
          url: p.entry?.url,
        });
        break;
      default:
        break;
    }
  };

  let cdp = null;
  let dataset = null;
  let wallMs = null;
  let selection = null;
  let persist = null;
  let screenshot = null;
  let error = null;
  try {
    const target = await waitForPageTarget(POLL_TIMEOUT_MS);
    cdp = connectCdp(target.webSocketDebuggerUrl, onEvent);
    await cdp.opened;
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    // Auto-attach to worker targets: the worker script and the standard font/JS decoder
    // requests come from there. `waitForDebuggerOnStart`: so Network is enabled before the
    // worker script; the `attachedToTarget` handler resumes it immediately.
    await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }).catch(() => undefined);

    // If we navigate before the first (default) load finishes, two navigations race and one
    // ends in `net::ERR_ABORTED`. Wait for `complete` first.
    for (let i = 0; i < 100; i += 1) {
      try {
        const state = await cdp.send('Runtime.evaluate', { expression: 'document.readyState', returnByValue: true });
        if (state.result?.value === 'complete') break;
      } catch {
        /* no context yet */
      }
      await sleep(100);
    }

    const themeParam = options.theme ?? THEME;
    const langParam = options.lang ?? LANG;
    const rtParam = options.rt ?? RT;
    const url = `${APP_ORIGIN}/?open=${encodeURIComponent(PDF)}${options.page ? `&page=${options.page}` : ''}${
      options.smoke ? '&smoke=1' : ''
    }${themeParam ? `&theme=${encodeURIComponent(themeParam)}` : ''}${
      langParam ? `&lang=${encodeURIComponent(langParam)}` : ''
    }${rtParam ? `&rt=${encodeURIComponent(rtParam)}` : ''}`;
    let navigations = 1;
    await cdp.send('Page.navigate', { url });
    let lastNavigationAt = Date.now();

    const readDataset = () =>
      cdp.send('Runtime.evaluate', {
        expression:
          "(() => { const d = document.documentElement.dataset; return { book: d.bsBook ?? null, pages: d.bsPages ?? null, page: d.bsPage ?? null, firstPageMs: d.bsFirstPageMs ?? null, textLayerMs: d.bsTextLayerMs ?? null, pageTextLen: d.bsPageTextLen ?? null, error: d.bsError ?? null, csp: d.bsCsp ?? '0', appVersion: d.appVersion ?? null, theme: d.bsTheme ?? null, lang: document.documentElement.lang || null, readingTheme: d.bsReadingTheme ?? null, readingPreference: d.bsReadingPreference ?? null, px: d.bsPx ?? null }; })()",
        returnByValue: true,
      });

    const deadline = Date.now() + POLL_TIMEOUT_MS;
    while (Date.now() < deadline) {
      try {
        const result = await readDataset();
        const value = result.result?.value ?? null;
        if (value && (value.error !== null || (value.firstPageMs !== null && value.pageTextLen !== null))) {
          dataset = value;
          wallMs = Date.now() - launchAt;
          break;
        }
        // If the navigation lost the race (the default shell loaded), retry.
        const href =
          (await cdp.send('Runtime.evaluate', { expression: 'location.href', returnByValue: true })).result?.value ?? '';
        if (
          !href.includes('open=') &&
          navigations < 3 &&
          Date.now() - lastNavigationAt > 3000
        ) {
          navigations += 1;
          lastNavigationAt = Date.now();
          await cdp.send('Page.navigate', { url });
        }
      } catch {
        /* the execution context may disappear during navigation */
      }
      await sleep(200);
    }
    if (dataset === null) throw new Error('dataset did not report a page or an error within 30 s');

    if (options.selectSentence) {
      selection = await probeSelection(cdp, options);
    }
    if (options.probe) {
      persist = await options.probe(cdp);
    }

    await sleep(700); // let the network settle (disableAutoFetch: no further requests are expected)
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const outDir = options.outDir ?? OUT_DIR;
    fs.mkdirSync(outDir, { recursive: true });
    screenshot = path.join(outDir, options.shot ?? SHOT);
    fs.writeFileSync(screenshot, Buffer.from(shot.data, 'base64'));
  } catch (thrown) {
    error = thrown instanceof Error ? thrown.message : String(thrown);
  } finally {
    if (cdp) cdp.close();
    killTree(child.pid);
    await sleep(400);
  }

  return {
    run: runIndex,
    dataset,
    wallMs,
    error,
    requests: order,
    console: consoleMessages,
    workerSessions,
    screenshot,
    selection,
    persist,
    probe: persist,
  };
}

// ---------------------------------------------------------------- selection probe
// Evaluates an expression in the page; turns an exception into an error (never returns a silent undefined).
async function evaluate(cdp, expression) {
  const result = await cdp.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    throw new Error(
      `eval failed: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`,
    );
  }
  return result.result?.value ?? null;
}

// Polls the expression until the condition holds; errors on timeout.
async function waitForValue(cdp, expression, predicate, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await evaluate(cdp, expression).catch(() => null);
    if (predicate(last)) return last;
    await sleep(100);
  }
  throw new Error(`timeout (${timeoutMs} ms): ${JSON.stringify(last)}`);
}

// Selection state: dataset JSON + DOM range rectangles (relative to the page container)
// + page box size (independent pageSize x scale check).
const READ_SELECTION = `(() => {
  const raw = document.documentElement.dataset.bsSelection ?? null;
  const selection = window.getSelection();
  const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
  const page = document.querySelector('.bs-page');
  const origin = page ? page.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
  const rects = range ? Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0) : [];
  return {
    raw,
    dpr: window.devicePixelRatio || 1,
    selectionText: selection ? selection.toString() : '',
    pageBox: { w: origin.width, h: origin.height },
    domRects: rects.map((r) => ({ x: r.left - origin.left, y: r.top - origin.top, w: r.width, h: r.height })),
  };
})()`;

function parseSelection(raw) {
  if (typeof raw !== 'string') return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** (c) locator fields + (d) the `locatorToRects` round trip (DOM range centers). */
function checkLocator(state, expectedPage, expectedContext) {
  const data = state ? parseSelection(state.raw) : null;
  const rects = Array.isArray(data?.rects) ? data.rects : [];
  const pageSize = data?.pageSize ?? null;
  const scale = Number(data?.scale ?? 0);
  const unitOk =
    rects.length > 0 &&
    rects.every(
      (r) =>
        ['x', 'y', 'w', 'h'].every(
          (key) => typeof r[key] === 'number' && Number.isFinite(r[key]) && r[key] >= 0 && r[key] <= 1,
        ) &&
        r.x + r.w <= 1 + 1e-9 &&
        r.y + r.h <= 1 + 1e-9,
    );
  const predicted =
    pageSize && scale > 0
      ? rects.map((r) => ({
          x: r.x * pageSize.w * scale,
          y: r.y * pageSize.h * scale,
          w: r.w * pageSize.w * scale,
          h: r.h * pageSize.h * scale,
        }))
      : [];
  const measured = state?.domRects ?? [];
  const centers = (list) => list.map((r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 }));
  const predictedCenters = centers(predicted);
  const measuredCenters = centers(measured);
  let maxCenterDeviationPx = null;
  if (predictedCenters.length > 0 && measuredCenters.length > 0) {
    maxCenterDeviationPx = Math.max(
      ...predictedCenters.map((p) => Math.min(...measuredCenters.map((m) => Math.hypot(p.x - m.x, p.y - m.y)))),
    );
  }
  const pageBox = state?.pageBox ?? null;
  return {
    hasLocator: data?.hasLocator === true,
    page: data?.page ?? null,
    pageOk: data?.page === expectedPage,
    quoteLen: data?.quoteLen ?? null,
    quoteLenOk: data?.quoteLen === SENTENCE_P3.length,
    pageLabel: data?.pageLabel ?? null,
    pageLabelOk: data?.pageLabel === EXPECTED_PAGE_LABEL,
    // Are `prefix`/`suffix` identical to the page text rebuilt from the DOM text layer?
    // (pageText() join + 32 characters of context.)
    prefixOk: expectedContext !== null && data?.prefix === expectedContext.prefix,
    suffixOk: expectedContext !== null && data?.suffix === expectedContext.suffix,
    prefixLen: typeof data?.prefix === 'string' ? data.prefix.length : null,
    suffixLen: typeof data?.suffix === 'string' ? data.suffix.length : null,
    rectCount: rects.length,
    domRectCount: measured.length,
    rectCountMatchesDom: rects.length === measured.length,
    rectsInUnitSquare: unitOk,
    pageSize,
    scale: data?.scale ?? null,
    // Does pageSize x scale match the page box in the DOM (+-1 px)?
    pageBoxOk:
      pageBox !== null && pageSize !== null && scale > 0
        ? Math.abs(pageSize.w * scale - pageBox.w) <= 1 && Math.abs(pageSize.h * scale - pageBox.h) <= 1
        : false,
    maxCenterDeviationPx:
      maxCenterDeviationPx === null ? null : Math.round(maxCenterDeviationPx * 1000) / 1000,
    within2px: maxCenterDeviationPx !== null && maxCenterDeviationPx <= 2,
  };
}

/** Selection probe: (a) programmatic selection, (b) real mouse drag, (c)+(d) locator,
 *  (e) a selection that spills outside the text layer -> `hasLocator:false`. */
async function probeSelection(cdp, options) {
  const expectedPage = options.page ?? 3;
  const startedAt = Date.now();
  const textLayer = await waitForValue(
    cdp,
    `(() => {
      const layer = document.querySelector('.bs-text-layer');
      return { ready: Boolean(layer) && layer.querySelectorAll('span').length > 0, spans: layer ? layer.querySelectorAll('span').length : 0 };
    })()`,
    (value) => value?.ready === true,
    15_000,
  );
  // `doc.pageText()` diagnostics: the App writes the page text asynchronously (input for search/anchor repair).
  const pageTextAttributeLen = await waitForValue(
    cdp,
    `(() => document.documentElement.dataset.bsPageTextLen ?? null)()`,
    (value) => typeof value === 'string' && value.length > 0,
    15_000,
  );

  // (a) programmatic: a Range selection in the text node of the span containing the sentence. The same
  // expression rebuilds the DOM text layer (span texts + br -> \n); the locator's
  // `prefix`/`suffix` fields are verified against it (the pageText() join).
  const programmaticRun = await evaluate(
    cdp,
    `(() => {
      const sentence = ${JSON.stringify(SENTENCE_P3)};
      const page = document.querySelector('.bs-page');
      const layer = document.querySelector('.bs-text-layer');
      const spans = layer ? Array.from(layer.querySelectorAll('span')) : [];
      const span = spans.find((s) => (s.textContent ?? '').includes(sentence)) ?? null;
      if (!page || !span || !span.firstChild) {
        return { ok: false, spans: spans.length, hasPage: Boolean(page), hasSpan: Boolean(span) };
      }
      const collect = (node) => {
        if (node.nodeType === 3) return node.textContent ?? '';
        if (node.nodeType !== 1) return '';
        if (node.tagName === 'BR') return '\\n';
        return Array.from(node.childNodes).map(collect).join('');
      };
      const pageTextFromDom = layer ? collect(layer) : '';
      const node = span.firstChild;
      const at = node.textContent.indexOf(sentence);
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + sentence.length);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return { ok: true, spans: spans.length, spanText: node.textContent, text: selection.toString(), exact: selection.toString() === sentence, pageTextLen: pageTextFromDom.length, pageTextFromDom };
    })()`,
  );

  // Expected 32-character context: the surroundings of the sentence in the page text built from the DOM.
  let expectedContext = null;
  if (programmaticRun?.ok === true && typeof programmaticRun.pageTextFromDom === 'string') {
    const pageText = programmaticRun.pageTextFromDom;
    const at = pageText.indexOf(SENTENCE_P3);
    if (at >= 0) {
      expectedContext = {
        prefix: pageText.slice(Math.max(0, at - 32), at),
        suffix: pageText.slice(at + SENTENCE_P3.length, at + SENTENCE_P3.length + 32),
      };
    }
  }
  // The `pageText()` length must match the length built from the DOM text layer exactly.
  const pageTextCheck =
    programmaticRun?.ok === true && typeof programmaticRun.pageTextLen === 'number'
      ? {
          attributeLen: Number(pageTextAttributeLen),
          textLayerLen: programmaticRun.pageTextLen,
          ok: Number(pageTextAttributeLen) === programmaticRun.pageTextLen,
        }
      : { attributeLen: Number(pageTextAttributeLen), textLayerLen: null, ok: false };

  let programmaticState = null;
  let programmaticChecks = null;
  if (programmaticRun?.ok === true) {
    programmaticState = await waitForValue(
      cdp,
      READ_SELECTION,
      (value) => {
        const data = parseSelection(value?.raw ?? null);
        return data !== null && data.text === SENTENCE_P3 && data.hasLocator === true;
      },
      5_000,
    );
    programmaticChecks = checkLocator(programmaticState, expectedPage, expectedContext);
  }

  // (b) real mouse drag: from the sentence's first glyph to its last glyph (CDP Input).
  // The drag endpoints are found with caret hit-testing: a fixed px inset misses the
  // first/last glyph at a high display scale (measured at dsf 2).
  const dragTarget = await evaluate(
    cdp,
    `(() => {
      const selection = window.getSelection();
      if (selection) selection.removeAllRanges();
      const page = document.querySelector('.bs-page');
      const layer = document.querySelector('.bs-text-layer');
      const sentence = ${JSON.stringify(SENTENCE_P3)};
      const spans = layer ? Array.from(layer.querySelectorAll('span')) : [];
      const span = spans.find((s) => (s.textContent ?? '').includes(sentence)) ?? null;
      if (!page || !span || !span.firstChild) return { ok: false };
      const rect = span.getBoundingClientRect();
      const node = span.firstChild;
      const y = (rect.top + rect.bottom) / 2;
      const acceptsStart = (range) =>
        Boolean(range) &&
        ((range.startContainer === node && range.startOffset === 0) ||
          (range.startContainer === span && range.startOffset === 0));
      const acceptsEnd = (range) =>
        Boolean(range) &&
        ((range.startContainer === node && range.startOffset === node.textContent.length) ||
          (range.startContainer === span && range.startOffset === 1));
      let startLo = null;
      let startHi = null;
      let endLo = null;
      let endHi = null;
      if (typeof document.caretRangeFromPoint === 'function') {
        for (let x = rect.left; x <= rect.right; x += 0.25) {
          const range = document.caretRangeFromPoint(x, y);
          if (acceptsStart(range)) {
            if (startLo === null) startLo = x;
            startHi = x;
          }
          if (acceptsEnd(range)) {
            if (endLo === null) endLo = x;
            endHi = x;
          }
        }
      }
      const caretStartFound = startLo !== null && startHi !== null;
      const caretEndFound = endLo !== null && endHi !== null;
      let startX = startLo !== null && startHi !== null ? (startLo + startHi) / 2 : rect.left + 1.5;
      let endX = endLo !== null && endHi !== null ? (endLo + endHi) / 2 : rect.right - 1.5;
      // If the region collapsed to a single point, nudge it in from the edge (hit-testing can overflow exactly on the border).
      if (caretStartFound && startHi === startLo) startX = Math.min(startLo + 0.25, rect.right);
      if (caretEndFound && endHi === endLo) endX = Math.max(endLo - 0.25, rect.left);
      return { ok: true, left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, y, startX, endX, caretStartFound, caretEndFound, caretStartRegion: [startLo, startHi], caretEndRegion: [endLo, endHi], spanText: span.textContent };
    })()`,
  );

  let dragState = null;
  let dragChecks = null;
  if (dragTarget?.ok === true) {
    const y = dragTarget.y;
    const x0 = dragTarget.startX;
    const x1 = dragTarget.endX;
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: x0,
      y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    });
    const steps = 10;
    for (let i = 1; i <= steps; i += 1) {
      await cdp.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: x0 + ((x1 - x0) * i) / steps,
        y,
        button: 'left',
        buttons: 1,
      });
    }
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: x1,
      y,
      button: 'left',
      buttons: 0,
      clickCount: 1,
    });
    dragState = await waitForValue(
      cdp,
      READ_SELECTION,
      (value) => {
        const data = parseSelection(value?.raw ?? null);
        return data !== null && data.hasLocator === true && (value?.selectionText ?? '').length > 0;
      },
      5_000,
    ).catch(() => null);
    if (dragState) dragChecks = checkLocator(dragState, expectedPage, expectedContext);
  }

  // (e) a selection spilling outside the text layer: the locator must be null (no made-up locator).
  const escapedRun = await evaluate(
    cdp,
    `(() => {
      const layer = document.querySelector('.bs-text-layer');
      const span = layer ? layer.querySelector('span') : null;
      if (!span || !span.firstChild) return { ok: false };
      const range = document.createRange();
      range.setStart(span.firstChild, 0);
      range.setEnd(document.body, document.body.childNodes.length);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return { ok: true, text: selection.toString() };
    })()`,
  );
  let escapedState = null;
  if (escapedRun?.ok === true) {
    escapedState = await waitForValue(
      cdp,
      READ_SELECTION,
      (value) => {
        const data = parseSelection(value?.raw ?? null);
        return data !== null && data.hasLocator === false && typeof data.text === 'string' && data.text.length > 0;
      },
      5_000,
    ).catch(() => null);
  }

  // Clear the selection; the attribute must be removed (the App leaves no `data-bs-selection` without a selection).
  await evaluate(cdp, `(() => { const s = window.getSelection(); if (s) s.removeAllRanges(); return true; })()`);
  let cleared = false;
  try {
    const clearedState = await waitForValue(cdp, READ_SELECTION, (value) => value?.raw === null, 3_000);
    cleared = clearedState !== null;
  } catch {
    cleared = false;
  }

  const stateOf = (state) =>
    state === null
      ? null
      : { raw: state.raw, dpr: state.dpr, selectionText: state.selectionText, pageBox: state.pageBox };

  return {
    mode: 'selection',
    expectedPage,
    emulatedDeviceScaleFactor: options.dsf ?? 1,
    emulation: `--force-device-scale-factor=${options.dsf ?? 1} (emulation; Windows display setting not changed)`,
    sentence: SENTENCE_P3,
    expectedContext,
    pageText: pageTextCheck,
    textLayer,
    programmatic: {
      run: programmaticRun,
      state: stateOf(programmaticState),
      checks: programmaticChecks,
      exactText: programmaticRun?.text === SENTENCE_P3,
    },
    drag: {
      target: dragTarget,
      state: stateOf(dragState),
      checks: dragChecks,
      exactText: (dragState?.selectionText ?? null) === SENTENCE_P3,
      trimmedExactText: (dragState?.selectionText ?? null)?.trim() === SENTENCE_P3,
    },
    escapedSelection: {
      run: escapedRun,
      dataset: escapedState ? parseSelection(escapedState.raw) : null,
      hasLocatorFalse: escapedState !== null,
    },
    cleared,
    dpr: programmaticState?.dpr ?? null,
    probeMs: Date.now() - startedAt,
  };
}

function header(headers, name) {
  if (!headers) return null;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name) return value;
  }
  return null;
}

/** Evidence for book + `/pdfjs/` requests. */
function analyzeBook(requests, bookBaseUrl, sizeBytes) {
  // `bookBaseUrl` is the book's full URL (…/book/<id>); forms with a query/fragment appended also count.
  const book = requests.filter((r) => r.url === bookBaseUrl || r.url.startsWith(`${bookBaseUrl}?`));
  const gets = book.filter((r) => r.method === 'GET');
  const getWithRange = gets.filter((r) => r.range);
  const getWithoutRange = gets.filter((r) => !r.range);
  const fullGet = getWithoutRange.filter(
    (r) => r.status === 200 && Number(r.contentLength ?? 0) >= sizeBytes,
  );
  const r206 = book.filter((r) => r.status === 206);
  const assets = requests.filter((r) => r.url.includes('/pdfjs/'));

  return {
    sizeBytes,
    bookRequests: book.length,
    head: book.filter((r) => r.method === 'HEAD').length,
    preflight: book.filter((r) => r.method === 'OPTIONS').length,
    getWithRange: getWithRange.length,
    range206: r206.filter((r) => r.range).length,
    getWithoutRange: getWithoutRange.length,
    fullSizeGet200: fullGet.length,
    status416: book.filter((r) => r.status === 416).length,
    // HEAD has no body; Chromium reports `ERR_ABORTED` after the response. This is not an error but
    // expected behaviour (counted separately). A real error: a failed request with no status.
    headAborted: book.filter((r) => r.method === 'HEAD' && r.failed).length,
    failed: book.filter((r) => r.failed && r.status === null).length,
    maxRangeBytes: Math.max(0, ...r206.map((r) => Number(r.contentLength ?? 0))),
    bytes206: r206.reduce((sum, r) => sum + Number(r.contentLength ?? 0), 0),
    statuses: book.reduce((acc, r) => {
      const key = r.status ?? (r.failed ? 'failed' : 'none');
      acc[key] = (acc[key] ?? 0) + 1;
      return acc;
    }, {}),
    assetRequests: assets.map((r) => ({
      url: mask(r.url),
      status: r.status,
      sameOrigin: safeOrigin(r.url) === APP_ORIGIN,
      failed: r.failed,
    })),
  };
}

function safeOrigin(url) {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

function hostsOf(requests) {
  const hosts = new Map();
  for (const r of requests) {
    const origin = safeOrigin(r.url);
    if (!origin) continue;
    hosts.set(origin, (hosts.get(origin) ?? 0) + 1);
  }
  return Object.fromEntries([...hosts.entries()].sort());
}

function isCspMessage(message) {
  return /content security policy|refused to (load|execute|connect|apply|frame)|violates the following/i.test(
    message.text,
  );
}

const INTERNAL_ORIGINS = new Set([
  'http://tauri.localhost',
  'http://ipc.localhost',
  'http://bsasset.localhost',
]);

/** Run evidence: network, console, CSP, screenshot (all modes write the same format). */
function buildEvidence(result, runIndex, sizeBytes) {
  const bookUrl = result.dataset?.book ? `http://bsasset.localhost/book/${result.dataset.book}` : null;
  const network = analyzeBook(bookUrl ? result.requests : [], bookUrl ?? '', sizeBytes);
  const cspMessages = result.console.filter(isCspMessage);
  const errors = result.console.filter((m) => m.level === 'error');
  const warnings = result.console.filter((m) => m.level === 'warning');
  const hosts = hostsOf(result.requests);
  const externalHosts = Object.keys(hosts).filter((origin) => !INTERNAL_ORIGINS.has(origin));
  return {
    label: LABEL,
    run: runIndex,
    timestamp: new Date().toISOString(),
    build: 'release',
    file: mask(PDF),
    sizeBytes,
    dataset: result.dataset,
    wallMs: result.wallMs ?? null,
    error: result.error,
    network,
    requests: result.requests.map((r) => ({ ...r, url: mask(r.url) })),
    hosts,
    externalHosts,
    externalRequestCount: externalHosts.reduce((sum, origin) => sum + (hosts[origin] ?? 0), 0),
    workerTargets: result.workerSessions,
    console: {
      total: result.console.length,
      errors: errors.length,
      warnings: warnings.length,
      messages: result.console.map((m) => ({ ...m, text: mask(m.text) })),
    },
    csp: { datasetCount: Number(result.dataset?.csp ?? 0), consoleMessages: cspMessages.length },
    screenshot: result.screenshot ? mask(result.screenshot) : null,
    selection: result.selection ?? null,
  };
}

// ---------------------------------------------------------------- persistence probe
// Persistence counters in the dataset (App.tsx diagnostic attributes). All converted to numbers;
// null if missing. `annotationIds` is a JSON array (the id source for the delete bridge).
const READ_PERSIST = `(() => {
  const d = document.documentElement.dataset;
  const num = (value) => (value === undefined ? null : Number(value));
  let ids = [];
  try {
    ids = d.bsAnnotationIds ? JSON.parse(d.bsAnnotationIds) : [];
  } catch {
    ids = [];
  }
  return {
    book: d.bsBook ?? null,
    page: num(d.bsPage),
    pages: num(d.bsPages),
    highlights: num(d.bsHighlights),
    rects: num(d.bsHighlightRects),
    annotationIds: ids,
    highlightPaintMs: num(d.bsHighlightPaintMs),
    saveAnnotationMs: num(d.bsSaveAnnotationMs),
    progressPage: num(d.bsProgressPage),
    progressMs: num(d.bsProgressMs),
    saveCount: num(d.bsSaveCount),
    resumeMs: num(d.bsResumeMs),
    resumePage: num(d.bsResumePage),
    error: d.bsError ?? null,
  };
})()`;

const READ_SELECTION_STATE = `(() => {
  const raw = document.documentElement.dataset.bsSelection ?? null;
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
})()`;

/** The same sentence/expression as the programmatic selection in the selection probe (tr-10p page 3). */
const SELECT_SENTENCE_EXPRESSION = `(() => {
  const sentence = ${JSON.stringify(SENTENCE_P3)};
  const layer = document.querySelector('.bs-text-layer');
  const spans = layer ? Array.from(layer.querySelectorAll('span')) : [];
  const span = spans.find((s) => (s.textContent ?? '').includes(sentence)) ?? null;
  if (!span || !span.firstChild) return { ok: false, spans: spans.length };
  const node = span.firstChild;
  const at = node.textContent.indexOf(sentence);
  const range = document.createRange();
  range.setStart(node, at);
  range.setEnd(node, at + sentence.length);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  return { ok: true, text: selection.toString(), exact: selection.toString() === sentence, spans: spans.length };
})()`;

async function waitForPersist(cdp, predicate, timeoutMs = 15_000) {
  return waitForValue(cdp, READ_PERSIST, predicate, timeoutMs);
}

/** Arrow key (CDP): the real keyboard path for advancing a page. */
async function pressArrow(cdp, keyName) {
  const code = keyName === 'ArrowRight' ? 39 : 37;
  const key = {
    key: keyName,
    code: keyName,
    windowsVirtualKeyCode: code,
    nativeVirtualKeyCode: code,
  };
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...key });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
}

const pressArrowRight = (cdp) => pressArrow(cdp, 'ArrowRight');
const pressArrowLeft = (cdp) => pressArrow(cdp, 'ArrowLeft');

/** Makes a real CDP mouse click on a visible, enabled element. */
async function clickSelector(cdp, selector) {
  const rect = await waitForValue(
    cdp,
    `(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el || el.disabled) return null;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return null;
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, label: el.getAttribute('aria-label') };
    })()`,
    (value) => value !== null,
    5_000,
  );
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: rect.x,
    y: rect.y,
    button: 'left',
    buttons: 1,
    clickCount: 1,
  });
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: rect.x,
    y: rect.y,
    button: 'left',
    buttons: 0,
    clickCount: 1,
  });
  return rect;
}

/** Selects the sentence with a programmatic Range and waits for the locator to be built. */
async function selectSentence(cdp) {
  const selected = await evaluate(cdp, SELECT_SENTENCE_EXPRESSION);
  if (selected?.ok !== true || selected.exact !== true) {
    throw new Error(`persist: sentence selection failed (${JSON.stringify(selected)})`);
  }
  const state = await waitForValue(
    cdp,
    READ_SELECTION_STATE,
    (value) => value?.hasLocator === true && value?.text === SENTENCE_P3,
    5_000,
  );
  return { ...selected, state };
}

/**
 * Reads the live note list through the product's own IPC bridge (`window.__TAURI_INTERNALS__.invoke`):
 * proof that the note text comes back in the reopened process.
 * If there is no access, nothing is made up: returns `ok:false` and the reason.
 */
async function readAnnotations(cdp, bookId) {
  if (!bookId) return { ok: false, reason: 'no-book-id', rows: [] };
  try {
    return await evaluate(
      cdp,
      `(async () => {
        const internals = window.__TAURI_INTERNALS__;
        if (!internals || typeof internals.invoke !== 'function') {
          return { ok: false, reason: 'no-internals', rows: [] };
        }
        const rows = await internals.invoke('annotation_list', { bookId: ${JSON.stringify(bookId)} });
        return {
          ok: true,
          rows: rows.map((row) => ({ id: row.id, kind: row.kind, color: row.color, quote: row.quote, note: row.note })),
        };
      })()`,
    );
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error), rows: [] };
  }
}

/** (A) select -> Highlight (verify, clear) -> select -> type Note -> 3->4->3 -> kill. */
async function persistStepA(cdp) {
  const spans = await waitForValue(
    cdp,
    `(() => { const l = document.querySelector('.bs-text-layer'); return l ? l.querySelectorAll('span').length : 0; })()`,
    (value) => typeof value === 'number' && value > 0,
    15_000,
  );
  const opened = await waitForPersist(cdp, (value) => value?.page === 3, 15_000);

  // Repeatable run: clear notes left over from a previous smoke run (only with
  // `?smoke=1`; the product UI has no delete, `annotation_delete` is a soft delete).
  const baseline = await waitForPersist(cdp, (value) => value?.highlights !== null, 15_000);
  for (const id of baseline.annotationIds) {
    await evaluate(cdp, `window.__bsSmoke.deleteAnnotation(${JSON.stringify(id)})`);
  }
  if (baseline.annotationIds.length > 0) {
    await waitForPersist(cdp, (value) => value?.highlights === 0, 15_000);
  }

  // 1) Highlight button: a real click from the selection toolbar; 1 highlight + rect.
  const highlightSelection = await selectSentence(cdp);
  const highlightButton = await clickSelector(cdp, '[data-bs-toolbar-action="highlight"]');
  const highlightOnly = await waitForPersist(
    cdp,
    (value) => value?.highlights === 1 && (value?.rects ?? 0) >= 1,
    15_000,
  );
  // Clear this record: the persistence proof should be a highlight carrying a single note.
  const highlightId = highlightOnly.annotationIds[0];
  await evaluate(cdp, `window.__bsSmoke.deleteAnnotation(${JSON.stringify(highlightId)})`);
  await waitForPersist(cdp, (value) => value?.highlights === 0, 15_000);

  // 2) Note button: highlight + note as a single record; the text is typed with the keyboard, Enter saves.
  const noteSelection = await selectSentence(cdp);
  const noteButton = await clickSelector(cdp, '[data-bs-toolbar-action="note"]');
  const editor = await waitForValue(
    cdp,
    `(() => {
      const input = document.querySelector('.bs-rd-note-input');
      return input ? { focused: document.activeElement === input, value: input.value } : null;
    })()`,
    (value) => value !== null && value.focused === true,
    5_000,
  );
  await cdp.send('Input.insertText', { text: NOTE_TEXT });
  const typed = await waitForValue(
    cdp,
    `(() => document.querySelector('.bs-rd-note-input')?.value ?? null)()`,
    (value) => value === NOTE_TEXT,
    5_000,
  );
  await pressKey(cdp, KEY.enter, 0);
  const afterNote = await waitForPersist(
    cdp,
    (value) => value?.highlights === 1 && (value?.rects ?? 0) >= 1,
    15_000,
  );
  const editorClosed = await waitForValue(
    cdp,
    `(() => document.querySelector('.bs-rd-note-input') === null)()`,
    (value) => value === true,
    5_000,
  );
  const annotations = await readAnnotations(cdp, afterNote.book);

  // 3) Write the same page (3) as progress: 3->4->3 and wait for the debounced save.
  const pageSteps = [];
  const before = await evaluate(cdp, READ_PERSIST);
  await pressArrowRight(cdp);
  const page4 = await waitForPersist(cdp, (value) => value?.page === 4, 10_000);
  pageSteps.push({ from: before?.page ?? null, to: page4.page });
  await pressArrowLeft(cdp);
  const page3 = await waitForPersist(cdp, (value) => value?.page === 3, 10_000);
  pageSteps.push({ from: page4.page, to: page3.page });
  const saved = await waitForPersist(cdp, (value) => value?.progressPage === 3, 20_000);

  return {
    textLayerSpans: spans,
    opened,
    highlightSelection: highlightSelection.state,
    highlightButton: { label: highlightButton.label, x: highlightButton.x, y: highlightButton.y },
    highlightOnly,
    noteSelection: noteSelection.state,
    noteButton: { label: noteButton.label, x: noteButton.x, y: noteButton.y },
    noteEditor: { focused: editor.focused, typed },
    editorClosed,
    afterNote,
    annotations,
    pageSteps,
    saved,
  };
}

/** (B) resume + highlight/note persistence, then `annotation_delete`, then highlight 0. */
async function persistStepB(cdp) {
  const opened = await waitForPersist(
    cdp,
    (value) => value?.page !== null && value?.highlights !== null,
    20_000,
  );
  const annotationsBeforeDelete = await readAnnotations(cdp, opened.book);
  const before = {
    page: opened.page,
    highlights: opened.highlights,
    rects: opened.rects,
    annotationIds: opened.annotationIds,
    resumeMs: opened.resumeMs,
    resumePage: opened.resumePage,
    highlightPaintMs: opened.highlightPaintMs,
  };
  if (before.annotationIds.length > 0) {
    await evaluate(cdp, `window.__bsSmoke.deleteAnnotation(${JSON.stringify(before.annotationIds[0])})`);
  }
  const afterDelete = await waitForPersist(cdp, (value) => value?.highlights === 0, 15_000);
  return { opened: before, annotationsBeforeDelete, afterDelete };
}

/** (C) reopen: page 3 (progress), highlight 0 (delete persists). */
async function persistStepC(cdp) {
  const opened = await waitForPersist(
    cdp,
    (value) => value?.page !== null && value?.highlights !== null,
    20_000,
  );
  return {
    opened: {
      page: opened.page,
      highlights: opened.highlights,
      rects: opened.rects,
      resumeMs: opened.resumeMs,
      resumePage: opened.resumePage,
      highlightPaintMs: opened.highlightPaintMs,
      progressPage: opened.progressPage,
    },
  };
}

// ---------------------------------------------------------------- search probe
// The search bar is driven with the real keyboard: Ctrl+F opens it, Input.insertText types,
// Enter/Shift+Enter move between hits, Esc closes. Counts are read from the App's
// `data-bs-search-*` diagnostic attributes (diagnostics, not product UI).

const KEY = {
  f: { key: 'f', code: 'KeyF', vk: 70 },
  a: { key: 'a', code: 'KeyA', vk: 65 },
  enter: { key: 'Enter', code: 'Enter', vk: 13 },
  escape: { key: 'Escape', code: 'Escape', vk: 27 },
};
const MOD_CTRL = 2;
const MOD_SHIFT = 8;

async function pressKey(cdp, def, modifiers = 0) {
  const payload = {
    key: def.key,
    code: def.code,
    windowsVirtualKeyCode: def.vk,
    nativeVirtualKeyCode: def.vk,
    modifiers,
  };
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...payload });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...payload });
}

const READ_SEARCH = `(() => {
  const d = document.documentElement.dataset;
  const num = (value) => (value === undefined ? null : Number(value));
  let counts = [];
  try {
    counts = d.bsSearchCounts ? JSON.parse(d.bsSearchCounts) : [];
  } catch {
    counts = [];
  }
  const page5 = counts.find((entry) => entry.page === 5) ?? null;
  const layer = document.querySelector('.bs-search-layer');
  return {
    open: d.bsSearchOpen ?? null,
    query: d.bsSearchQuery ?? null,
    terms: d.bsSearchTerms ?? null,
    hits: num(d.bsSearchHits),
    pagesScanned: num(d.bsSearchPagesScanned),
    truncated: d.bsSearchTruncated ?? null,
    ms: num(d.bsSearchMs),
    counts,
    countsJson: d.bsSearchCounts ?? null,
    countsPage5: page5 === null ? null : page5.count,
    active: num(d.bsSearchActive),
    activePage: num(d.bsSearchActivePage),
    activeQuote: d.bsSearchActiveQuote ?? null,
    rects: num(d.bsSearchRects),
    activeRects: num(d.bsSearchActiveRects),
    jumpMs: num(d.bsSearchJumpMs),
    page: num(d.bsPage),
    error: d.bsError ?? null,
    inputExists: Boolean(document.querySelector('[data-bs-search-input]')),
    inputFocused: document.activeElement ? document.activeElement.hasAttribute('data-bs-search-input') : false,
    domHits: document.querySelectorAll('.bs-search-hit').length,
    domActiveHits: document.querySelectorAll('.bs-search-hit[data-bs-search-active="true"]').length,
    layerPointerEvents: layer === null ? null : getComputedStyle(layer).pointerEvents,
  };
})()`;

/** Rebuilds the page text from the DOM text layer (for the non-folding check). */
const READ_PAGE_TEXT_CONTROL = `(() => {
  const layer = document.querySelector('.bs-text-layer');
  if (!layer) return null;
  const collect = (node) => {
    if (node.nodeType === 3) return node.textContent ?? '';
    if (node.nodeType !== 1) return '';
    if (node.tagName === 'BR') return '\\n';
    return Array.from(node.childNodes).map(collect).join('');
  };
  const text = collect(layer);
  return {
    len: text.length,
    naiveIsik: text.toLowerCase().includes('isik'),
    naiveIsikUpper: text.toLowerCase().includes('ISIK'.toLowerCase()),
    hits: Number(document.documentElement.dataset.bsSearchHits ?? 0),
    page: Number(document.documentElement.dataset.bsPage ?? 0),
  };
})()`;

async function probeSearch(cdp, options) {
  const startedAt = Date.now();
  const queries = options.queries;
  const expectTurkish = options.turkish === true;
  const textLayerSpans = await waitForValue(
    cdp,
    `(() => { const layer = document.querySelector('.bs-text-layer'); return layer ? layer.querySelectorAll('span').length : 0; })()`,
    (value) => typeof value === 'number' && value > 0,
    15_000,
  );

  // Ctrl+F opens the search bar and the input is focused (there is no Ctrl+K command palette in the product).
  await pressKey(cdp, KEY.f, MOD_CTRL);
  const bar = await waitForValue(
    cdp,
    READ_SEARCH,
    (value) => value !== null && value.inputExists && value.inputFocused,
    8_000,
  );

  const variants = {};
  for (let index = 0; index < queries.length; index += 1) {
    const query = queries[index];
    if (index > 0) await pressKey(cdp, KEY.a, MOD_CTRL); // select: typing overwrites
    await cdp.send('Input.insertText', { text: query });
    variants[query] = await waitForValue(
      cdp,
      READ_SEARCH,
      (value) =>
        value !== null &&
        value.query === query &&
        value.hits !== null &&
        (expectTurkish ? value.hits >= 3 && value.countsPage5 === 3 : true),
      30_000,
    );
  }

  // Navigation (Turkish file): jump to the first page-5 hit with Enter, walk the three hits
  // on page 5, move to page 6 and come back to page 5 with Shift+Enter.
  // At every step `bsPage === bsSearchActivePage` is expected (rendering finished).
  let navigation = null;
  if (expectTurkish) {
    const before = await evaluate(cdp, READ_SEARCH);
    const settled = (value, previousActive) =>
      value !== null && value.active !== previousActive && value.page === value.activePage;
    let state = before;
    const toPage5 = [];
    for (let step = 1; step <= 25 && (state?.page ?? 0) !== 5; step += 1) {
      const previousActive = state?.active ?? 0;
      await pressKey(cdp, KEY.enter, 0);
      state = await waitForValue(cdp, READ_SEARCH, (value) => settled(value, previousActive), 20_000);
      toPage5.push({
        active: state.active,
        page: state.page,
        rects: state.rects,
        activeRects: state.activeRects,
        activeQuote: state.activeQuote,
      });
    }
    const withinPage5 = [];
    for (let step = 0; step < 2; step += 1) {
      const previousActive = state?.active ?? 0;
      await pressKey(cdp, KEY.enter, 0);
      state = await waitForValue(cdp, READ_SEARCH, (value) => settled(value, previousActive), 20_000);
      withinPage5.push({ active: state.active, page: state.page });
    }
    const previousActive = state?.active ?? 0;
    await pressKey(cdp, KEY.enter, 0);
    const page6 = await waitForValue(
      cdp,
      READ_SEARCH,
      (value) => value !== null && value.active !== previousActive && value.page === 6,
      20_000,
    );
    await pressKey(cdp, KEY.enter, MOD_SHIFT);
    const back = await waitForValue(
      cdp,
      READ_SEARCH,
      (value) => value !== null && value.active === page6.active - 1 && value.page === 5,
      20_000,
    );
    navigation = { before, toPage5, withinPage5, page6, back };
  } else {
    const before = await evaluate(cdp, READ_SEARCH);
    await pressKey(cdp, KEY.enter, 0);
    const afterNext = await waitForValue(
      cdp,
      READ_SEARCH,
      (value) => value !== null && value.active !== before?.active,
      20_000,
    ).catch(() => null);
    navigation = { before, afterNext };
  }

  // The negative control is read on page 5: a non-folding `toLowerCase()` cannot find `isik`.
  const naiveControl = await evaluate(cdp, READ_PAGE_TEXT_CONTROL);

  // Visual evidence: a screenshot with the bar and hit rectangles **open**.
  const openShotFile = path.join(OUT_DIR, `search-open-${LABEL}.png`);
  const openShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(openShotFile, Buffer.from(openShot.data, 'base64'));

  // Esc: the bar closes, hit highlights are cleared.
  await pressKey(cdp, KEY.escape, 0);
  const closed = await waitForValue(
    cdp,
    READ_SEARCH,
    (value) => value !== null && value.open === '0' && !value.inputExists && value.domHits === 0,
    8_000,
  ).catch(() => null);

  return {
    mode: 'search',
    page: options.page,
    queries,
    textLayerSpans,
    bar,
    variants,
    naiveControl,
    navigation,
    openScreenshot: mask(openShotFile),
    closed,
    probeMs: Date.now() - startedAt,
  };
}

/** Search scenario: folded search, page-5 evidence, navigation, closing. */
async function runSearch() {
  if (!fs.existsSync(EXE)) {
    throw new Error(`release exe missing: ${EXE} (run: pnpm tauri build --no-bundle)`);
  }
  if (!fs.existsSync(PDF)) throw new Error(`pdf not found: ${PDF}`);
  const running = appProcessCount();
  if (running !== 0) throw new Error(`booksmith-tauri is already running (${running}); close it first`);
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const sizeBytes = fs.statSync(PDF).size;
  const turkish = path.basename(PDF).includes('tr-10p');
  const page = PAGE > 0 ? PAGE : 1;
  const queries = String(arg('queries', turkish ? 'isik,ISIK,ışık' : 'isik'))
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value.length > 0);

  process.stdout.write(`[${LABEL}] search ${queries.join(' / ')} … `);
  const result = await runOnce(1, {
    page,
    probe: (cdp) => probeSearch(cdp, { page, turkish, queries }),
    shot: `${LABEL}-search.png`,
  });

  const evidence = buildEvidence(result, 1, sizeBytes);
  const search = result.probe;
  const evidenceFile = path.join(OUT_DIR, `search-${LABEL}.json`);
  fs.writeFileSync(evidenceFile, JSON.stringify({ ...evidence, search }, null, 1));

  const variantRows = queries.map((query) => {
    const state = search?.variants?.[query] ?? null;
    return {
      query,
      hits: state?.hits ?? null,
      page5: state?.countsPage5 ?? null,
      terms: state?.terms ?? null,
      ms: state?.ms ?? null,
      pagesScanned: state?.pagesScanned ?? null,
      truncated: state?.truncated ?? null,
      activePage: state?.activePage ?? null,
      activeQuote: state?.activeQuote ?? null,
      rects: state?.rects ?? null,
      countsJson: state?.countsJson ?? null,
    };
  });

  const countsEqual =
    variantRows.length === 3 &&
    variantRows.every((row) => row.countsJson !== null && row.countsJson === variantRows[0]?.countsJson);
  const variantPass = turkish
    ? variantRows.every((row) => (row.hits ?? 0) >= 3 && row.page5 === 3 && row.terms === '["isik"]')
    : variantRows.every((row) => row.hits !== null && row.ms !== null);
  let naiveOk = true;
  if (turkish) {
    const control = search?.naiveControl ?? null;
    naiveOk =
      control !== null &&
      control.naiveIsik === false &&
      control.naiveIsikUpper === false &&
      control.hits >= 3 &&
      control.page === 5;
  }
  const nav = search?.navigation;
  const navigationPass = turkish
    ? nav !== null &&
      nav !== undefined &&
      (nav.toPage5?.length ?? 0) >= 1 &&
      nav.toPage5?.at(-1)?.page === 5 &&
      (nav.toPage5?.at(-1)?.rects ?? 0) >= 1 &&
      (nav.toPage5?.at(-1)?.activeRects ?? 0) >= 1 &&
      (nav.toPage5?.at(-1)?.activeQuote ?? '').length > 0 &&
      nav.withinPage5?.length === 2 &&
      nav.withinPage5.every((state) => state.page === 5) &&
      nav.page6?.page === 6 &&
      (nav.page6?.rects ?? 0) >= 1 &&
      (nav.page6?.activeRects ?? 0) >= 1 &&
      nav.back?.page === 5 &&
      nav.back?.activePage === 5 &&
      (nav.back?.rects ?? 0) >= 1
    : nav !== null && nav !== undefined;
  const layerOk = (search?.variants?.[queries[0]]?.layerPointerEvents ?? null) === 'none';
  const closedOk = search?.closed !== null && search?.closed !== undefined && search.closed.open === '0';
  const pass =
    result.error === null &&
    result.dataset?.error == null &&
    evidence.csp.datasetCount === 0 &&
    evidence.console.errors === 0 &&
    variantPass &&
    (turkish ? countsEqual && naiveOk : true) &&
    navigationPass &&
    layerOk &&
    closedOk;

  const summary = {
    label: LABEL,
    mode: 'search',
    file: mask(PDF),
    sizeBytes,
    page,
    queries,
    rows: variantRows,
    countsEqual,
    naiveControl: search?.naiveControl ?? null,
    navigation: turkish
      ? {
          beforePage: nav?.before?.page ?? null,
          toPage5: nav?.toPage5 ?? [],
          withinPage5: nav?.withinPage5 ?? [],
          page6: nav?.page6
            ? {
                active: nav.page6.active,
                page: nav.page6.page,
                rects: nav.page6.rects,
                activeRects: nav.page6.activeRects,
              }
            : null,
          back: nav?.back
            ? {
                active: nav.back.active,
                page: nav.back.page,
                rects: nav.back.rects,
                activeQuote: nav.back.activeQuote,
              }
            : null,
        }
      : {
          beforePage: nav?.before?.page ?? null,
          afterNext: nav?.afterNext
            ? { active: nav.afterNext.active, page: nav.afterNext.page }
            : null,
        },
    closed: search?.closed ?? null,
    openScreenshot: search?.openScreenshot ?? null,
    evidenceFile: mask(evidenceFile),
    pass,
    timestamp: new Date().toISOString(),
  };
  const summaryFile = path.join(OUT_DIR, `search-${LABEL}-summary.json`);
  fs.writeFileSync(summaryFile, JSON.stringify(summary, null, 1));

  for (const row of variantRows) {
    console.log(
      `[${LABEL}] "${row.query}": ${row.hits ?? 'n/a'} isabet, 5. sayfa ${row.page5 ?? '—'}, ` +
        `${row.ms ?? 'n/a'} ms, ${row.pagesScanned ?? '?'} sayfa, etkin s.${row.activePage ?? '—'} "${row.activeQuote ?? ''}"` +
        (row.truncated === '1' ? ' (tavan)' : ''),
    );
  }
  console.log(
    `[${LABEL}] arama ${pass ? 'GEÇTİ' : 'KAÇTI'} — 5. sayfa 3 isabet: ${
      turkish ? variantRows[0]?.page5 === 3 : 'n/a'
    }, üç yazım aynı: ${turkish ? countsEqual : 'n/a'}, toLowerCase bulamıyor: ${
      turkish ? naiveOk : 'n/a'
    }, gezinti: ${navigationPass}, Esc: ${closedOk} — kanıt: ${mask(summaryFile)}`,
  );
  if (!pass) process.exitCode = 1;
}

/** Three-process persistence scenario (A -> B -> C); every step is written to JSON. */
async function runPersist() {
  if (!fs.existsSync(EXE)) {
    throw new Error(`release exe missing: ${EXE} (run: pnpm tauri build --no-bundle)`);
  }
  if (!fs.existsSync(PDF)) throw new Error(`pdf not found: ${PDF}`);
  const running = appProcessCount();
  if (running !== 0) throw new Error(`booksmith-tauri is already running (${running}); close it first`);
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const sizeBytes = fs.statSync(PDF).size;
  const startPage = PAGE > 0 ? PAGE : 3;

  const evidenceOf = (result, step) => {
    const errors = result.console.filter((message) => message.level === 'error');
    const warnings = result.console.filter((message) => message.level === 'warning');
    const cspMessages = result.console.filter(isCspMessage);
    return {
      label: LABEL,
      mode: 'persist',
      step,
      timestamp: new Date().toISOString(),
      build: 'release',
      file: mask(PDF),
      sizeBytes,
      dataset: result.dataset,
      error: result.error,
      persist: result.persist,
      hosts: hostsOf(result.requests),
      console: {
        total: result.console.length,
        errors: errors.length,
        warnings: warnings.length,
        messages: result.console.map((message) => ({ ...message, text: mask(message.text) })),
      },
      csp: { datasetCount: Number(result.dataset?.csp ?? 0), consoleMessages: cspMessages.length },
      screenshot: result.screenshot ? mask(result.screenshot) : null,
    };
  };

  process.stdout.write(`[${LABEL}] persist A: sayfa ${startPage} seç + Highlight + Note + 3→4→3 … `);
  const runA = await runOnce(1, {
    page: startPage,
    smoke: true,
    probe: persistStepA,
    shot: `${LABEL}-persist-a.png`,
  });
  const dbA = readDbAnnotations(runA.dataset?.book ?? null);
  const evidenceA = { ...evidenceOf(runA, 'A'), db: dbA };
  const fileA = path.join(OUT_DIR, `persist-${LABEL}-a.json`);
  fs.writeFileSync(fileA, JSON.stringify(evidenceA, null, 1));
  const a = runA.persist;
  const aAnnotation = a?.annotations?.rows?.[0] ?? null;
  const aDbNote = Array.isArray(dbA) ? (dbA[0]?.note ?? null) : null;
  const aPass =
    runA.error === null &&
    runA.dataset?.error == null &&
    a !== null &&
    a.highlightSelection?.hasLocator === true &&
    a.highlightOnly.highlights === 1 &&
    a.highlightOnly.rects >= 1 &&
    a.noteSelection?.hasLocator === true &&
    a.noteEditor.typed === NOTE_TEXT &&
    a.editorClosed === true &&
    a.afterNote.highlights === 1 &&
    a.afterNote.rects >= 1 &&
    a.annotations?.ok === true &&
    a.annotations.rows.length === 1 &&
    aAnnotation?.note === NOTE_TEXT &&
    aAnnotation?.quote === SENTENCE_P3 &&
    a.pageSteps.length === 2 &&
    a.pageSteps.at(-1)?.to === 3 &&
    a.saved.progressPage === 3 &&
    Array.isArray(dbA) &&
    dbA.length === 1 &&
    aDbNote === NOTE_TEXT;
  console.log(
    `highlight ${a?.highlightOnly?.highlights ?? 'n/a'} (${a?.highlightOnly?.rects ?? 0} rect), not yazıldı ${a?.noteEditor?.typed === NOTE_TEXT ? 'birebir' : 'FARKLI'}, ` +
      `canlı not ${a?.annotations?.rows?.length ?? 'n/a'} (${aAnnotation?.note === NOTE_TEXT ? 'metin birebir' : 'metin YOK'}), ` +
      `sayfa ${a?.opened?.page ?? '?'}→${a?.pageSteps?.at(-1)?.to ?? '?'}, progress ${a?.saved?.progressPage ?? 'n/a'}, DB ${Array.isArray(dbA) ? dbA.length : 'n/a'} — ` +
      `${aPass ? 'geçti' : 'KAÇTI'}`,
  );

  process.stdout.write(`[${LABEL}] persist B: page'siz açılış (resume + highlight + not) ve silme … `);
  const runB = await runOnce(1, {
    page: 0,
    smoke: true,
    probe: persistStepB,
    shot: `${LABEL}-persist-b.png`,
  });
  const evidenceB = evidenceOf(runB, 'B');
  const fileB = path.join(OUT_DIR, `persist-${LABEL}-b.json`);
  fs.writeFileSync(fileB, JSON.stringify(evidenceB, null, 1));
  const b = runB.persist;
  const bAnnotation = b?.annotationsBeforeDelete?.rows?.[0] ?? null;
  const bPass =
    runB.error === null &&
    runB.dataset?.error == null &&
    b !== null &&
    b.opened.page === 3 &&
    b.opened.highlights === 1 &&
    b.opened.resumePage === 3 &&
    b.annotationsBeforeDelete?.ok === true &&
    b.annotationsBeforeDelete.rows.length === 1 &&
    bAnnotation?.note === NOTE_TEXT &&
    bAnnotation?.quote === SENTENCE_P3 &&
    b.afterDelete.highlights === 0;
  console.log(
    `açılan ${b?.opened?.page ?? '?'}, highlight ${b?.opened?.highlights ?? 'n/a'}, ` +
      `resume ${b?.opened?.resumePage ?? 'n/a'} (${b?.opened?.resumeMs ?? 'n/a'} ms), ` +
      `not ${bAnnotation?.note === NOTE_TEXT ? 'birebir' : 'YOK'}, silme sonrası ${b?.afterDelete?.highlights ?? 'n/a'} — ` +
      `${bPass ? 'geçti' : 'KAÇTI'}`,
  );

  process.stdout.write(`[${LABEL}] persist C: yeniden açılış (sayfa 3 + highlight 0) … `);
  const runC = await runOnce(1, {
    page: 0,
    probe: persistStepC,
    shot: `${LABEL}-persist-c.png`,
  });
  const evidenceC = evidenceOf(runC, 'C');
  const fileC = path.join(OUT_DIR, `persist-${LABEL}-c.json`);
  fs.writeFileSync(fileC, JSON.stringify(evidenceC, null, 1));
  const c = runC.persist;
  const cPass =
    runC.error === null &&
    runC.dataset?.error == null &&
    c !== null &&
    c.opened.page === 3 &&
    c.opened.highlights === 0;
  console.log(
    `açılan ${c?.opened?.page ?? '?'}, highlight ${c?.opened?.highlights ?? 'n/a'} — ${cPass ? 'geçti' : 'KAÇTI'}`,
  );

  const pass = aPass && bPass && cPass;
  const summary = {
    label: LABEL,
    mode: 'persist',
    file: mask(PDF),
    sizeBytes,
    startPage,
    sentence: SENTENCE_P3,
    steps: {
      A: {
        pass: aPass,
        page: a?.opened?.page ?? null,
        highlightSelectionHasLocator: a?.highlightSelection?.hasLocator === true,
        highlightOnly: {
          highlights: a?.highlightOnly?.highlights ?? null,
          rects: a?.highlightOnly?.rects ?? null,
          saveAnnotationMs: a?.highlightOnly?.saveAnnotationMs ?? null,
        },
        noteSelectionHasLocator: a?.noteSelection?.hasLocator === true,
        noteTypedExactly: a?.noteEditor?.typed === NOTE_TEXT,
        noteText: NOTE_TEXT,
        editorClosed: a?.editorClosed === true,
        highlightsWithNote: a?.afterNote?.highlights ?? null,
        rectsWithNote: a?.afterNote?.rects ?? null,
        noteSaveMs: a?.afterNote?.saveAnnotationMs ?? null,
        annotationList: a?.annotations ?? null,
        annotationsLiveInDb: Array.isArray(dbA) ? dbA.length : null,
        dbNote: Array.isArray(dbA) ? (dbA[0]?.note ?? null) : null,
        pagesWalked: a?.pageSteps ?? [],
        progressPage: a?.saved?.progressPage ?? null,
        progressMs: a?.saved?.progressMs ?? null,
        saveCount: a?.saved?.saveCount ?? null,
      },
      B: {
        pass: bPass,
        page: b?.opened?.page ?? null,
        highlights: b?.opened?.highlights ?? null,
        resumePage: b?.opened?.resumePage ?? null,
        resumeMs: b?.opened?.resumeMs ?? null,
        annotationList: b?.annotationsBeforeDelete ?? null,
        highlightsAfterDelete: b?.afterDelete?.highlights ?? null,
      },
      C: {
        pass: cPass,
        page: c?.opened?.page ?? null,
        highlights: c?.opened?.highlights ?? null,
      },
    },
    pass,
    timestamp: new Date().toISOString(),
  };
  const summaryFile = path.join(OUT_DIR, `persist-${LABEL}-summary.json`);
  fs.writeFileSync(summaryFile, JSON.stringify(summary, null, 1));
  console.log(
    `[${LABEL}] persist ${pass ? 'GEÇTİ' : 'KAÇTI'} — kanıt: ${mask(summaryFile)} ` +
      `(A ${mask(fileA)}, B ${mask(fileB)}, C ${mask(fileC)})`,
  );
  if (!pass) process.exitCode = 1;
}

// ---------------------------------------------------------------- theme/language matrix
// Theme/language are no longer a native `<select>` but radio rows of the Personalize panel:
// the panel is opened with the `look` button, the row is pressed with a real `.click()`,
// and the panel is closed with Esc. Measurement is read from the product's own diagnostic
// attributes (`data-bs-theme-switch-ms`, `data-bs-lang-switch-ms`).
// The screenshot is taken **after the revert**.

const READ_S9 = `(() => {
  const d = document.documentElement.dataset;
  const num = (value) => (value === undefined ? null : Number(value));
  const searchButton = document.querySelector('[data-bs-open-search]');
  const searchInput = document.querySelector('[data-bs-search-input]');
  const pageInput = document.querySelector('.bs-rd-pgin');
  const pageTotal = document.querySelector('.bs-rd-pgof');
  return {
    dpr: window.devicePixelRatio || 1,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    theme: d.bsTheme ?? null,
    lang: document.documentElement.lang || null,
    langDataset: d.bsLang ?? null,
    readingTheme: d.bsReadingTheme ?? null,
    readingPreference: d.bsReadingPreference ?? null,
    px: d.bsPx ?? null,
    searchOpen: d.bsSearchOpen ?? '0',
    searchLabel: searchButton ? searchButton.getAttribute('aria-label') : null,
    placeholder: searchInput ? searchInput.getAttribute('placeholder') : null,
    searchInputFocused: searchInput ? document.activeElement === searchInput : false,
    personalizeOpen: document.querySelector('[data-bs-look-panel], .bs-pers-panel') !== null,
    pageIndicator: pageInput ? pageInput.value + (pageTotal ? ' ' + pageTotal.textContent : '') : null,
    themeSwitchMs: num(d.bsThemeSwitchMs),
    themeApplyMs: num(d.bsThemeApplyMs),
    langSwitchMs: num(d.bsLangSwitchMs),
    error: d.bsError ?? null,
    csp: d.bsCsp ?? '0',
  };
})()`;

async function probeThemeLanguage(cdp, expected) {
  const startedAt = Date.now();
  const wait = (predicate, timeoutMs = 20_000) => waitForValue(cdp, READ_S9, predicate, timeoutMs);

  const initial = await wait(
    (value) =>
      value !== null &&
      value.theme === expected.theme &&
      value.lang === expected.lang &&
      value.readingTheme === expected.readingTheme &&
      value.searchLabel === expected.searchLabel &&
      value.px !== null,
  );

  // Does the search bar text match the language? (Ctrl+F opens, Esc closes.)
  await pressKey(cdp, KEY.f, MOD_CTRL);
  const bar = await wait(
    (value) =>
      value !== null &&
      value.searchOpen === '1' &&
      value.placeholder === expected.searchLabel &&
      value.searchInputFocused,
    8_000,
  );
  await pressKey(cdp, KEY.escape, 0);
  const barClosed = await wait((value) => value !== null && value.searchOpen === '0', 8_000);

  // Open the Personalize panel, press the row, close the panel with Esc.
  const PANEL_QUERY = `(document.querySelector('[data-bs-look-panel]') || document.querySelector('.bs-pers-panel'))`;
  const openPersonalize = async () => {
    const clicked = await evaluate(
      cdp,
      `(() => {
        if (${PANEL_QUERY} !== null) return true;
        const look = document.querySelector('[data-act="look"]');
        if (!look) return false;
        look.click();
        return true;
      })()`,
    );
    if (clicked !== true) return false;
    await waitForValue(
      cdp,
      `(() => {
        const panel = ${PANEL_QUERY};
        return panel !== null && panel.querySelectorAll('[role="radio"]').length > 0;
      })()`,
      (value) => value === true,
      8_000,
    );
    return true;
  };
  const pickPersonalize = (value) =>
    evaluate(
      cdp,
      `(() => {
        const panel = ${PANEL_QUERY};
        if (panel === null) return null;
        const option = panel.querySelector(${JSON.stringify(`.bs-opt[data-value="${value}"]`)});
        if (option === null) return null;
        option.click();
        return option.getAttribute('data-value');
      })()`,
    );
  const closePersonalize = async () => {
    if ((await evaluate(cdp, `(${PANEL_QUERY} !== null)`)) !== true) return true;
    await pressKey(cdp, KEY.escape, 0);
    await waitForValue(
      cdp,
      `(${PANEL_QUERY} === null)`,
      (value) => value === true,
      4_000,
    );
    return true;
  };

  // Theme switch: from the panel to another theme, then back.
  const otherTheme = APP_THEMES_MATRIX.find((theme) => theme !== expected.theme) ?? 'minimal-light';
  await openPersonalize();
  const themePicked = await pickPersonalize(otherTheme);
  const themeSwitched = await wait(
    (value) =>
      value !== null &&
      value.theme === otherTheme &&
      value.readingTheme === READING_BY_APP[otherTheme] &&
      value.themeSwitchMs !== null,
    10_000,
  );
  await closePersonalize();
  await openPersonalize();
  const themeRestorePicked = await pickPersonalize(expected.theme);
  const themeRestored = await wait(
    (value) =>
      value !== null &&
      value.theme === expected.theme &&
      value.readingTheme === expected.readingTheme,
    10_000,
  );
  await closePersonalize();

  // Language switch: the UI text changes immediately, `<html lang>` is updated.
  const otherLang = expected.lang === 'en' ? 'tr' : 'en';
  await openPersonalize();
  const langPicked = await pickPersonalize(otherLang);
  const langSwitched = await wait(
    (value) =>
      value !== null &&
      value.lang === otherLang &&
      value.searchLabel === SEARCH_LABEL[otherLang] &&
      value.langSwitchMs !== null,
    10_000,
  );
  await closePersonalize();
  await openPersonalize();
  const langRestorePicked = await pickPersonalize(expected.lang);
  const langRestored = await wait(
    (value) =>
      value !== null &&
      value.lang === expected.lang &&
      value.searchLabel === expected.searchLabel,
    10_000,
  );
  await closePersonalize();

  // The theme test must not leave a persistent preference: storage is cleared when the matrix ends
  // (the in-session look is unchanged; the next launch returns to the default).
  await evaluate(
    cdp,
    `(() => {
      try {
        localStorage.removeItem('bs.theme');
        localStorage.removeItem('bs.readingTheme');
        localStorage.removeItem('bs.lang');
      } catch {}
      return true;
    })()`,
  );

  return {
    mode: 'themes',
    expected,
    initial,
    bar,
    barClosed,
    otherTheme,
    themePicked,
    themeSwitched,
    themeRestored,
    themeRestorePicked,
    otherLang,
    langPicked,
    langSwitched,
    langRestored,
    langRestorePicked,
    probeMs: Date.now() - startedAt,
  };
}

const round1 = (value) => (typeof value === 'number' ? Math.round(value * 10) / 10 : null);

async function runThemeMatrix() {
  if (!fs.existsSync(EXE)) {
    throw new Error(`release exe missing: ${EXE} (run: pnpm tauri build --no-bundle)`);
  }
  if (!fs.existsSync(PDF)) throw new Error(`pdf not found: ${PDF}`);
  const running = appProcessCount();
  if (running !== 0) throw new Error(`booksmith-tauri is already running (${running}); close it first`);
  fs.mkdirSync(S9_OUT_DIR, { recursive: true });

  const sizeBytes = fs.statSync(PDF).size;
  const rows = [];
  for (const theme of APP_THEMES_MATRIX) {
    for (const lang of ['en', 'tr']) {
      const expected = {
        theme,
        lang,
        readingTheme: READING_BY_APP[theme],
        searchLabel: SEARCH_LABEL[lang],
      };
      process.stdout.write(`[${LABEL}] S9 ${theme} · ${lang} … `);
      const result = await runOnce(1, {
        page: 1,
        theme,
        lang,
        rt: 'auto',
        outDir: S9_OUT_DIR,
        shot: `${theme}-${lang}.png`,
        probe: (cdp) => probeThemeLanguage(cdp, expected),
      });
      const evidence = buildEvidence(result, 1, sizeBytes);
      const evidenceFile = path.join(S9_OUT_DIR, `${theme}-${lang}.json`);
      fs.writeFileSync(evidenceFile, JSON.stringify({ ...evidence, s9: result.probe }, null, 1));

      const probe = result.probe;
      const row = {
        theme,
        lang,
        dpr: probe?.initial?.dpr ?? null,
        viewport: probe?.initial?.viewport ?? null,
        readingTheme: result.dataset?.readingTheme ?? null,
        htmlLang: result.dataset?.lang ?? null,
        px: result.dataset?.px ?? null,
        searchLabel: probe?.initial?.searchLabel ?? null,
        placeholder: probe?.bar?.placeholder ?? null,
        pageIndicator: result.dataset?.page ?? null,
        themeSwitchMs: round1(probe?.themeSwitched?.themeSwitchMs),
        themeApplyMs: round1(probe?.themeSwitched?.themeApplyMs),
        langSwitchMs: round1(probe?.langSwitched?.langSwitchMs),
        themeRestored: probe?.themeRestored?.theme === theme,
        langRestored: probe?.langRestored?.lang === lang,
        csp: evidence.csp.datasetCount,
        consoleErrors: evidence.console.errors,
        error: result.error ?? result.dataset?.error ?? null,
        screenshot: evidence.screenshot,
        evidenceFile: mask(evidenceFile),
      };
      row.pass =
        row.error === null &&
        row.csp === 0 &&
        row.consoleErrors === 0 &&
        row.readingTheme === READING_BY_APP[theme] &&
        row.htmlLang === lang &&
        row.searchLabel === SEARCH_LABEL[lang] &&
        row.placeholder === SEARCH_LABEL[lang] &&
        row.px !== null &&
        row.themeSwitchMs !== null &&
        row.langSwitchMs !== null &&
        row.themeRestored &&
        row.langRestored;
      rows.push(row);
      console.log(
        `${row.pass ? 'GEÇTİ' : 'KAÇTI'} — okuma ${row.readingTheme}, arama "${row.searchLabel}", ` +
          `tema ${row.themeSwitchMs ?? 'n/a'} ms, dil ${row.langSwitchMs ?? 'n/a'} ms, ` +
          `CSP ${row.csp}, konsol hata ${row.consoleErrors}` +
          (row.error ? ` — HATA: ${row.error}` : ''),
      );
    }
  }

  const themeTimes = rows.map((row) => row.themeSwitchMs).filter((value) => typeof value === 'number');
  const langTimes = rows.map((row) => row.langSwitchMs).filter((value) => typeof value === 'number');
  const pass = rows.every((row) => row.pass);
  const summary = {
    label: LABEL,
    mode: 'themes',
    file: mask(PDF),
    sizeBytes,
    rows,
    medians: {
      themeSwitchMs: round1(themeTimes.length > 0 ? median(themeTimes) : null),
      langSwitchMs: round1(langTimes.length > 0 ? median(langTimes) : null),
    },
    pass,
    timestamp: new Date().toISOString(),
  };
  const summaryFile = path.join(S9_OUT_DIR, 'matrix-summary.json');
  fs.writeFileSync(summaryFile, JSON.stringify(summary, null, 1));
  console.log(
    `[${LABEL}] S9 matris ${pass ? 'GEÇTİ' : 'KAÇTI'} — ${rows.filter((row) => row.pass).length}/${rows.length}; ` +
      `medyan tema ${summary.medians.themeSwitchMs} ms, dil ${summary.medians.langSwitchMs} ms — ` +
      `kanıt: ${mask(summaryFile)}`,
  );
  if (!pass) process.exitCode = 1;
}

/**
 * Pass decision for the default (first page) mode — a pure function; needs no exe/browser/network.
 * The criteria match the real fields of the summary at the end of `main()` exactly
 * (thresholds do not change: `under3s` stands for 3 s):
 *   - `under3s === true` (every run < 3000 ms),
 *   - `consoleErrors === 0` and `status416 === 0` in every run,
 *   - `externalRequestCount === 0` (no external requests),
 *   - `medianMs` and `maxMs` are measured (not null),
 *   - if `sizeBytes` is given, the summary belongs to the same file size (a stale summary must not pass).
 */
export function defaultModePass(summary, sizeBytes) {
  if (summary === null || typeof summary !== 'object') return false;
  const runs = Array.isArray(summary.runs) ? summary.runs : [];
  if (runs.length === 0) return false;
  const sizeOk = typeof sizeBytes !== 'number' || summary.sizeBytes === sizeBytes;
  return (
    summary.under3s === true &&
    Number.isFinite(summary.medianMs) &&
    Number.isFinite(summary.maxMs) &&
    summary.externalRequestCount === 0 &&
    runs.every((run) => run !== null && run.consoleErrors === 0 && run.status416 === 0) &&
    sizeOk
  );
}

async function main() {
  // Pre-check before dispatch: for a missing exe/PDF the same clear error and exit code 1
  // in every mode (the PERSIST/SEARCH/THEMES branches would expect this too).
  if (!fs.existsSync(EXE)) {
    throw new Error(`release exe missing: ${EXE} (run: pnpm tauri build --no-bundle)`);
  }
  if (!fs.existsSync(PDF)) throw new Error(`pdf not found: ${PDF}`);
  if (THEMES_MATRIX) {
    await runThemeMatrix();
    return;
  }
  if (PERSIST) {
    await runPersist();
    return;
  }
  if (SEARCH) {
    await runSearch();
    return;
  }
  const running = appProcessCount();
  if (running !== 0) throw new Error(`booksmith-tauri is already running (${running}); close it first`);
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const sizeBytes = fs.statSync(PDF).size;

  if (SELECT) {
    const page = PAGE > 0 ? PAGE : 3;
    const rows = [];
    for (const dsf of DSFS.length > 0 ? DSFS : [1]) {
      process.stdout.write(`[${LABEL}] selection dsf ${dsf} … `);
      const result = await runOnce(1, {
        page,
        dsf,
        selectSentence: true,
        shot: `${LABEL}-sel-dsf${dsf}.png`,
      });
      const evidence = buildEvidence(result, dsf, sizeBytes);
      const evidenceFile = path.join(OUT_DIR, `sel-${LABEL}-dsf${dsf}.json`);
      fs.writeFileSync(evidenceFile, JSON.stringify(evidence, null, 1));

      const selection = result.selection;
      const programmatic = selection?.programmatic?.checks ?? null;
      const drag = selection?.drag?.checks ?? null;
      const row = {
        dsf,
        dpr: selection?.dpr ?? null,
        page,
        emulation: selection?.emulation ?? null,
        programmaticExact: selection?.programmatic?.exactText === true,
        dragExact: selection?.drag?.exactText === true,
        dragTrimmedExact: selection?.drag?.trimmedExactText === true,
        programmaticMaxCenterDeviationPx: programmatic?.maxCenterDeviationPx ?? null,
        dragMaxCenterDeviationPx: drag?.maxCenterDeviationPx ?? null,
        programmaticWithin2px: programmatic?.within2px === true,
        dragWithin2px: drag?.within2px === true,
        rectsInUnitSquare: programmatic?.rectsInUnitSquare === true,
        rectCount: programmatic?.rectCount ?? 0,
        pageOk: programmatic?.pageOk === true,
        quoteLenOk: programmatic?.quoteLenOk === true,
        pageLabelOk: programmatic?.pageLabelOk === true && drag?.pageLabelOk === true,
        pageTextLenOk: selection?.pageText?.ok === true,
        pageTextLen: selection?.pageText ?? null,
        prefixOk: programmatic?.prefixOk === true && drag?.prefixOk === true,
        suffixOk: programmatic?.suffixOk === true && drag?.suffixOk === true,
        pageBoxOk: programmatic?.pageBoxOk === true,
        escapedHasLocatorFalse: selection?.escapedSelection?.hasLocatorFalse === true,
        cleared: selection?.cleared === true,
        probeMs: selection?.probeMs ?? null,
        firstPageMs: result.dataset?.firstPageMs ? Number(result.dataset.firstPageMs) : null,
        textLayerMs: result.dataset?.textLayerMs ? Number(result.dataset.textLayerMs) : null,
        csp: evidence.csp.datasetCount,
        consoleErrors: evidence.console.errors,
        error: result.error ?? result.dataset?.error ?? null,
        screenshot: evidence.screenshot,
        evidenceFile: mask(evidenceFile),
      };
      rows.push(row);
      console.log(
        `prog ${row.programmaticExact ? 'birebir' : 'FARKLI'}, drag ${row.dragTrimmedExact ? 'birebir' : 'FARKLI'}, ` +
          `sapma ${row.programmaticMaxCenterDeviationPx ?? 'n/a'}/${row.dragMaxCenterDeviationPx ?? 'n/a'} px, ` +
          `rect ${row.rectCount}, 0..1 ${row.rectsInUnitSquare}, page ${row.pageOk}, etiket ${row.pageLabelOk}, metin ${row.pageTextLenOk}, bağlam ${row.prefixOk && row.suffixOk}, ` +
          `kaçış null ${row.escapedHasLocatorFalse}, CSP ${row.csp}` +
          (row.error ? ` — HATA: ${row.error}` : ''),
      );
    }
    const pass = rows.every(
      (row) =>
        row.error === null &&
        row.programmaticExact &&
        row.dragTrimmedExact &&
        row.programmaticWithin2px &&
        row.dragWithin2px &&
        row.rectsInUnitSquare &&
        row.pageOk &&
        row.quoteLenOk &&
        row.pageLabelOk &&
        row.pageTextLenOk &&
        row.prefixOk &&
        row.suffixOk &&
        row.pageBoxOk &&
        row.escapedHasLocatorFalse &&
        row.cleared,
    );
    const summary = {
      label: LABEL,
      mode: 'selection',
      file: mask(PDF),
      sizeBytes,
      page,
      sentence: SENTENCE_P3,
      rows,
      pass,
      timestamp: new Date().toISOString(),
    };
    const summaryFile = path.join(OUT_DIR, `sel-${LABEL}-summary.json`);
    fs.writeFileSync(summaryFile, JSON.stringify(summary, null, 1));
    console.log(
      `[${LABEL}] selection ${pass ? 'GEÇTİ' : 'KAÇTI'}; dsf ${rows.map((row) => row.dsf).join('/')} — ` +
        `kanıt: ${mask(summaryFile)}`,
    );
    if (!pass) process.exitCode = 1;
    return;
  }

  const runs = [];
  for (let i = 1; i <= RUNS; i += 1) {
    process.stdout.write(`[${LABEL}] run ${i}/${RUNS} … `);
    const result = await runOnce(i);
    const evidence = buildEvidence(result, i, sizeBytes);
    fs.writeFileSync(path.join(OUT_DIR, `${LABEL}-run${i}.json`), JSON.stringify(evidence, null, 1));
    runs.push(evidence);
    const firstPageMs = result.dataset?.firstPageMs ? Number(result.dataset.firstPageMs) : null;
    console.log(
      `first page ${firstPageMs ?? 'n/a'} ms, pages ${result.dataset?.pages ?? '?'}, ` +
        `HEAD ${evidence.network.head}, range GET ${evidence.network.getWithRange}, 206 ${evidence.network.range206}, ` +
        `range'siz GET ${evidence.network.getWithoutRange}, tam GET(200) ${evidence.network.fullSizeGet200}, ` +
        `CSP ${evidence.csp.datasetCount}, konsol hata ${evidence.console.errors}` +
        (result.error ? ` — HATA: ${result.error}` : ''),
    );
  }

  const times = runs.map((r) => Number(r.dataset?.firstPageMs)).filter((v) => Number.isFinite(v));
  const summary = {
    label: LABEL,
    file: mask(PDF),
    sizeBytes,
    runs: runs.map((r) => ({
      run: r.run,
      firstPageMs: r.dataset?.firstPageMs ? Number(r.dataset.firstPageMs) : null,
      wallMs: r.wallMs ?? null,
      pages: r.dataset?.pages ? Number(r.dataset.pages) : null,
      error: r.dataset?.error ?? r.error,
      head: r.network.head,
      getWithRange: r.network.getWithRange,
      range206: r.network.range206,
      getWithoutRange: r.network.getWithoutRange,
      fullSizeGet200: r.network.fullSizeGet200,
      status416: r.network.status416,
      maxRangeBytes: r.network.maxRangeBytes,
      csp: r.csp.datasetCount,
      consoleErrors: r.console.errors,
      externalHosts: r.externalHosts,
      externalRequestCount: r.externalRequestCount,
      workerAssets: r.network.assetRequests,
    })),
    externalHosts: [...new Set(runs.flatMap((r) => r.externalHosts ?? []))],
    externalRequestCount: runs.reduce((sum, r) => sum + (r.externalRequestCount ?? 0), 0),
    medianMs: times.length ? Math.round(median(times) * 10) / 10 : null,
    maxMs: times.length ? Math.round(Math.max(...times) * 10) / 10 : null,
    minMs: times.length ? Math.round(Math.min(...times) * 10) / 10 : null,
    under3s: times.length ? Math.max(...times) < 3000 : null,
    timestamp: new Date().toISOString(),
  };
  const pass = defaultModePass(summary, sizeBytes);
  summary.pass = pass;
  fs.writeFileSync(path.join(OUT_DIR, `${LABEL}-summary.json`), JSON.stringify(summary, null, 1));
  console.log(
    `[${LABEL}] median ${summary.medianMs} ms, max ${summary.maxMs} ms, <3s: ${summary.under3s} — ` +
      `${pass ? 'GEÇTİ' : 'KAÇTI'} — kanıt: ${mask(path.join(OUT_DIR, `${LABEL}-summary.json`))}`,
  );
  if (!pass) process.exitCode = 1;
}

// main() only when run directly; importing the module in tests does not trigger a
// side effect (`import { defaultModePass } from './pdf-smoke.mjs'`).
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
