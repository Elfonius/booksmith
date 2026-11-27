// Page and library helpers (moved out of real-smoke.mjs).
// createHelpers carries the bodies over unchanged; SHOT_DIR -> shotDir, REPO -> repo (closure parameters).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { isIpcIdle, rectGap, sleep } from './pure.mjs';
// When the quiet bar has `pointer-events: none`, Playwright's hit-test treats the Back button as
// "not actionable" and retries for 30 s; it is woken with a real mouse BEFORE the click.
import { wakePointer } from './steps/_u-page.mjs';

/**
 * Calls the in-page Tauri invoke. An IPC rejection can be a plain object (`{ code, message }`) or a string;
 * because Playwright summarizes an object thrown to the outside as "Object", the error is turned into text
 * IN THE PAGE and thrown on the Node side together with the command name: `"<cmd>: <JSON|text>"`.
 */
export async function ipcInvoke(page, cmd, args = {}) {
  const result = await page.evaluate(
    async ([command, payload]) => {
      try {
        const value = await window.__TAURI_INTERNALS__.invoke(command, payload);
        return { ok: true, value };
      } catch (error) {
        let detail;
        if (typeof error === 'string') {
          detail = error;
        } else {
          try {
            detail = JSON.stringify(error);
          } catch {
            detail = undefined;
          }
        }
        if (detail === undefined || detail === '{}') {
          detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
        }
        return { ok: false, error: `${command}: ${detail}` };
      }
    },
    [cmd, args],
  );
  if (!result?.ok) throw new Error(result?.error ?? `${cmd}: IPC failed`);
  return result.value;
}

const STALE_KEYS = [
  'bsPage',
  'bsBook',
  'bsPages',
  'bsProgressPage',
  'bsSaveCount',
  'bsResumePage',
  'bsResumeMs',
  'bsError',
  'bsSelection',
  'bsFirstPageMs',
  'bsPageTextLen',
];

/** Page and library helpers; shotDir (screenshot directory) and repo (masking) are closure parameters. */
export function createHelpers({ shotDir, repo }) {
  const mask = (value) =>
    String(value)
      .replaceAll(repo.replaceAll('\\', '/'), '<repo>')
      .replaceAll(repo, '<repo>')
      .replaceAll(os.tmpdir().replaceAll('\\', '/'), '%TEMP%')
      .replaceAll(os.tmpdir(), '%TEMP%');

  /** When moving from reader to reader, stale diagnostic attributes must not be mistaken for the new page. */
  const clearStale = (page) =>
    page.evaluate((keys) => {
      for (const key of keys) delete document.documentElement.dataset[key];
    }, STALE_KEYS);

  const readState = (page) =>
    page.evaluate(() => {
      const d = document.documentElement.dataset;
      const input = document.querySelector('.bs-rd-pgin');
      return {
        bsPage: d.bsPage ?? null,
        bsBook: d.bsBook ?? null,
        bsPages: d.bsPages ?? null,
        bsError: d.bsError ?? null,
        progressPage: d.bsProgressPage ?? null,
        saveCount: d.bsSaveCount ?? null,
        resumePage: d.bsResumePage ?? null,
        searchOpen: d.bsSearchOpen ?? null,
        pageInput: input ? input.value : null,
        search: location.search,
      };
    });

  /** Polls the state until the condition holds; if time runs out, errors with the last state. */
  async function waitState(page, predicate, timeoutMs = 12_000, label = 'state') {
    const end = Date.now() + timeoutMs;
    let last = null;
    while (Date.now() < end) {
      last = await readState(page).catch(() => null);
      if (last !== null && predicate(last)) return last;
      await sleep(40);
    }
    throw new Error(`timeout waiting for ${label}: ${JSON.stringify(last)}`);
  }

  /** The library is loaded: no skeleton, and cards or the invitation box are visible. */
  async function waitLibraryReady(page, timeoutMs = 20_000) {
    const end = Date.now() + timeoutMs;
    let last = null;
    while (Date.now() < end) {
      const state = await page
        .evaluate(() => ({
          search: location.search,
          view: new URLSearchParams(location.search).get('view') ?? 'library',
          skeleton: document.querySelectorAll('.bs-bk-skel').length,
          cards: document.querySelectorAll('.bs-bk:not(.bs-bk-skel)').length,
          invite: document.querySelectorAll('.bs-lib-invite').length,
        }))
        .catch(() => null);
      last = state;
      if (
        state &&
        state.view === 'library' &&
        state.skeleton === 0 &&
        (state.cards > 0 || state.invite > 0)
      ) {
        return state;
      }
      await sleep(60);
    }
    throw new Error(`library did not become ready: ${JSON.stringify(last)}`);
  }

  const libraryCards = (page) =>
    page.evaluate(() =>
      Array.from(document.querySelectorAll('.bs-bk:not(.bs-bk-skel)')).map((card) => ({
        id: card.getAttribute('data-id'),
        title: card.querySelector('.bs-bk-title')?.textContent ?? '',
      })),
    );

  const ipcLog = (page) => page.evaluate(() => window.__bsIpc ?? { toasts: [] });

  async function shot(page, name) {
    fs.mkdirSync(shotDir, { recursive: true });
    const file = path.join(shotDir, `${name}.png`);
    try {
      await page.screenshot({ path: file });
      return file;
    } catch {
      return null;
    }
  }

  async function openCard(page, id) {
    await clearStale(page);
    await page.locator(`.bs-bk[data-id="${id}"] .bs-bk-link`).first().click();
  }

  async function backToLibrary(page) {
    // When the bar is quiet the Back button receives no pointer events; wake it first.
    await wakePointer(page);
    await page.locator('[data-bs-library]').first().click();
    await waitLibraryReady(page);
  }

  /**
   * Selects the line containing `needle` in the text layer (first a real mouse triple click; failing that, a Range) and
   * measures the selection bubble's position relative to the selection's DOM rectangle.
   */
  async function selectAndMeasure(page, needle, scopePage = null) {
    // In continuous mode (the default) there are several page layers; `scopePage` (1-based) limits the searched text to that
    // page. In single page mode there is one layer and no scope is needed.
    const scope =
      scopePage === null ? '' : `.bs-rd-continuous-page[data-bs-page-index="${scopePage}"] `;
    const span = page.locator(`${scope}.bs-text-layer span`, { hasText: needle }).first();
    let method = 'mouse-triple-click';
    await span.click({ clickCount: 3 });
    const waitSelection = () =>
      page
        .waitForFunction(() => document.documentElement.dataset.bsSelection !== undefined, null, {
          timeout: 4000,
        })
        .then(() => true)
        .catch(() => false);
    let selected = await waitSelection();
    if (!selected) {
      method = 'programmatic-range';
      await page.evaluate((text) => {
        const node = Array.from(document.querySelectorAll('.bs-text-layer span')).find(
          (candidate) => (candidate.textContent ?? '').includes(text),
        );
        if (!node || !node.firstChild) return;
        const range = document.createRange();
        range.selectNodeContents(node.firstChild);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }, needle);
      selected = await waitSelection();
    }
    const info = await page.evaluate(() => {
      const raw = document.documentElement.dataset.bsSelection;
      const balloon = document.querySelector('.bs-rd-sel');
      const rect = balloon ? balloon.getBoundingClientRect() : null;
      const selection = window.getSelection();
      const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
      const selectionRect = range ? range.getBoundingClientRect() : null;
      let parsed = null;
      try {
        parsed = raw ? JSON.parse(raw) : null;
      } catch {
        parsed = null;
      }
      // Is there "ink" on the canvas under the selection? If the visible text is where the selection is, some of the pixels
      // stand clearly apart from the background; if the text layer is misaligned with the page, the selection falls on empty ground.
      let ink = null;
      // The canvas of the page the selection falls on: in continuous mode the page container holding the selection, in single page the main page container.
      const anchor = range ? range.startContainer : null;
      const anchorEl = anchor instanceof Element ? anchor : (anchor?.parentElement ?? null);
      const pageBox =
        anchorEl?.closest('.bs-rd-continuous-page') ?? document.querySelector('.bs-rd-page-host');
      const canvas = pageBox ? pageBox.querySelector('canvas') : null;
      if (canvas && selectionRect && selectionRect.width > 0 && selectionRect.height > 0) {
        try {
          const cr = canvas.getBoundingClientRect();
          const sx = canvas.width / cr.width;
          const sy = canvas.height / cr.height;
          const x0 = Math.max(0, Math.floor((selectionRect.left - cr.left) * sx));
          const y0 = Math.max(0, Math.floor((selectionRect.top - cr.top) * sy));
          const x1 = Math.min(canvas.width, Math.ceil((selectionRect.right - cr.left) * sx));
          const y1 = Math.min(canvas.height, Math.ceil((selectionRect.bottom - cr.top) * sy));
          const ctx = canvas.getContext('2d');
          if (ctx && x1 > x0 && y1 > y0) {
            const lum = (d, i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
            const bgPixel = ctx.getImageData(2, 2, 1, 1).data;
            const bg = lum(bgPixel, 0);
            const data = ctx.getImageData(x0, y0, x1 - x0, y1 - y0).data;
            let dark = 0;
            for (let i = 0; i < data.length; i += 4)
              if (Math.abs(lum(data, i) - bg) > 80) dark += 1;
            ink = Math.round((dark / (data.length / 4)) * 1000) / 1000;
          } else {
            ink = 0;
          }
        } catch (error) {
          ink = null;
        }
      }
      return {
        hasLocator: parsed?.hasLocator === true,
        selectionText: parsed?.text ?? null,
        inkFractionUnderSelection: ink,
        balloon: rect ? { x: rect.x, y: rect.y, w: rect.width, h: rect.height } : null,
        selectionRect: selectionRect
          ? {
              x: selectionRect.x,
              y: selectionRect.y,
              w: selectionRect.width,
              h: selectionRect.height,
            }
          : null,
        buttons: balloon ? balloon.querySelectorAll('button').length : 0,
        viewport: { w: window.innerWidth, h: window.innerHeight },
      };
    });
    const distance =
      info.balloon && info.selectionRect
        ? Math.round(rectGap(info.balloon, info.selectionRect))
        : null;
    return { method, selected, info, balloonDistancePx: distance };
  }

  return {
    mask,
    sleep,
    waitState,
    waitLibraryReady,
    libraryCards,
    ipcLog,
    shot,
    openCard,
    backToLibrary,
    readState,
    clearStale,
    selectAndMeasure,
  };
}

// ---------------------------------------------------------------- session state

/**
 * Waits until the in-page IPC in-flight counter (`window.__bsIpc`) drops to zero and stays quiet for `quietMs`. A
 * reload/navigation that cuts an in-flight call makes the console log an "IPC custom protocol failed" / "Couldn't find
 * callback id" warning; the warning can appear AFTER the navigation, within the next step's range.
 */
export async function waitIpcIdle(
  page,
  { quietMs = 300, timeoutMs = 10_000, pollMs = 50, allowMissing = false } = {},
) {
  const end = Date.now() + timeoutMs;
  let last = null;
  for (;;) {
    const probe = await page.evaluate(() => {
      const b = window.__bsIpc;
      return b && typeof b.inflight === 'number'
        ? { inflight: b.inflight, lastActivityMs: b.lastActivity, nowMs: performance.now() }
        : null;
    });
    if ((probe === null || probe === undefined) && allowMissing) return; // the fixture does not install a counter
    if (probe === null || probe === undefined) {
      throw new Error('refreshLibrary: window.__bsIpc counter is missing (observer not installed)');
    }
    last = probe;
    if (isIpcIdle({ ...probe, quietMs })) break;
    if (Date.now() >= end) {
      throw new Error(`IPC not idle after ${timeoutMs / 1000} s: ${last.inflight} in flight`);
    }
    await sleep(pollMs);
  }
}

/**
 * Reloads the library (so the card of a book added over IPC becomes visible). First it waits until the in-page in-flight
 * counter (`window.__bsIpc`, see hooks.mjs) drops to zero: a reload that cuts an in-flight call makes the console log
 * an "IPC custom protocol failed" / "Couldn't find callback id" warning. If time runs out it does NOT RELOAD but raises an
 * explicit error (a stuck IPC must not be hidden); if the counter is missing it also errors (the observer is broken).
 * This is the only reload call in this file (console.test.mjs checks); `launchSession` uses it too.
 */
export async function refreshLibrary(
  page,
  { quietMs = 300, timeoutMs = 10_000, pollMs = 50, beforeReload } = {},
) {
  await waitIpcIdle(page, { quietMs, timeoutMs, pollMs });
  beforeReload?.(); // right before reloading (e.g. to stamp the request directory)
  await page.reload({ waitUntil: 'domcontentloaded' });
}

/**
 * Tops the library up to `addCount` books (idempotent). Missing books are added over IPC `open_picked_path`, starting
 * from the first missing one of the synthetic corpus (the `--ipc-add` path of step 2: same security gate, only the native
 * Open window is absent); after each addition the library is refreshed with `refreshLibrary` and awaited until it is ready.
 */
export async function seedLibrary(ctx, addCount) {
  if ((ctx.state.cards ?? 0) >= addCount) return;
  const { h } = ctx;
  if (ctx.state.screen === 'reader') await h.backToLibrary(ctx.page);
  await h.waitLibraryReady(ctx.page);
  const have = (await h.libraryCards(ctx.page)).length;
  for (const file of ctx.corpus.files.slice(have, addCount)) {
    const grant = await ipcInvoke(ctx.page, 'test_register_book', { path: file });
    await ipcInvoke(ctx.page, 'open_picked_path', { grant });
    await refreshLibrary(ctx.page);
    await h.waitLibraryReady(ctx.page);
  }
  ctx.state.cards = (await h.libraryCards(ctx.page)).length;
  ctx.state.screen = 'library';
}

/**
 * Step skip signal: the runner records this as SKIP, not FAIL. If `requires.data='empty'` cannot be met in a
 * populated library, the step does not turn red like a product bug; it is skipped with its reason
 * (the gate passes only with a maintainer exemption).
 */
export class StepSkipError extends Error {
  constructor(reason) {
    super(String(reason));
    this.name = 'StepSkipError';
    this.code = 'BS_STEP_SKIP';
    this.reason = String(reason);
  }
}

/** Is an error a step skip signal? (for the runner's SKIP record) */
export function isStepSkip(error) {
  return error !== null && typeof error === 'object' && error.code === 'BS_STEP_SKIP';
}

/**
 * Satisfies the step's `requires` declaration: for `data: 'seeded'`, `ctx.seed()`; for `data: 'empty'` the
 * library must be EMPTY (`ctx.state.cards`; if populated, `StepSkipError` — never PASS, never a product
 * red). For `screen: 'library'`, if in the reader it returns to the library; for `screen: 'reader'`, if not
 * in the reader it opens the first card. `ctx.state.screen` ('library' | 'reader' | 'unknown')
 * is measured by the runner after every step.
 */
export async function ensureState(ctx, requires) {
  if (requires.data === 'empty') {
    const cards = Number(ctx.state?.cards);
    if (Number.isFinite(cards) && cards > 0) {
      throw new StepSkipError('requires empty library (seeded run)');
    }
  }
  if (requires.data === 'seeded') await ctx.seed();
  // If the screen is unknown (the measurement had failed), first determine the real screen; if it cannot be determined, raise an explicit error
  // (otherwise it would be taken as 'not in the reader' and the first card would be opened on the wrong screen).
  if (requires.screen !== 'any' && ctx.state.screen === 'unknown') {
    if (typeof ctx.detectScreen === 'function') ctx.state.screen = await ctx.detectScreen();
    if (ctx.state.screen === 'unknown') {
      throw new Error(`cannot establish the ${requires.screen} screen: current screen is unknown`);
    }
  }
  if (requires.screen === 'library' && ctx.state.screen === 'reader') {
    await ctx.h.backToLibrary(ctx.page);
    ctx.state.screen = 'library';
  } else if (requires.screen === 'reader' && ctx.state.screen !== 'reader') {
    await ctx.openFirst();
    ctx.state.screen = 'reader';
  }
}
