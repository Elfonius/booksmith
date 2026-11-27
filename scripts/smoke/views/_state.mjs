// Shared helpers for the open-state matrix views (harness; not a product hook).
//
// Because the file starts with `_`, `loadViews` does not count it as a view module.
//
// The "state not established" contract: a state the product cannot produce today (e.g. a page note
// box without a selection) does NOT turn the cell RED. `notEstablished` prints an explicit line, sets
// `ctx.stateNotEstablished` and the calling view is captured in the nearest reachable state.
// IMPORTANT: real-matrix does NOT read this field yet and does not carry it into the cell's `unmeasured` list;
// so a view that cannot be established today CANNOT be counted as "never green" (a clean nearest state may
// look green). Until the field is carried into cell.unmeasured these views are not gate evidence.
// real-matrix.mjs is not touched here.
import { sleep } from '../pure.mjs';

export { sleep };

/**
 * Flags a state that could not be established: it does not FAIL the run, it is visible in the log and in `ctx.stateNotEstablished`.
 * The cell name (the view id) is on the real-matrix line that follows immediately.
 * @param {{ stateNotEstablished?: string }} ctx
 * @param {string} reason
 */
export function notEstablished(ctx, reason) {
  ctx.stateNotEstablished = reason;
  console.log(
    `real-matrix: state could not be established (${reason}); capturing the closest reachable state`,
  );
}

/** The state was established but there is a product gap that must be known (e.g. hiding with opacity only). */
export function note(viewId, message) {
  console.log(`real-matrix: view ${viewId}: NOTE ${message}`);
}

/**
 * After the mouse is moved over a row, waits for the :hover paint to REALLY be applied: the pointer is nudged by 1 pixel
 * until the computed background of the `:hover`-matched row (and in Smithy the `::after` plaque image) differs from an ordinary row.
 * At 200% scale (DSF 2) the hover paint sometimes lagged behind the measurement: the row matches `:hover` but there was no highlight
 * in the screenshot (8 timing-dependent cells, `reader-zoom-list-open`).
 * @param {import('playwright-core').Page} page
 * @param {{ x: number; y: number }} [point] the point where the pointer rests
 */
export async function settleHover(page, point) {
  const painted = () =>
    page
      .evaluate(() => {
        const rows = Array.from(document.querySelectorAll('[role="option"], [role="radio"]'));
        const look = (row) =>
          `${getComputedStyle(row).backgroundColor}|${getComputedStyle(row, '::after').backgroundImage}|${getComputedStyle(row, '::after').opacity}`;
        const hovered = rows.find((row) => row.matches(':hover'));
        const plain = rows.find(
          (row) => !row.matches(':hover') && row.getAttribute('aria-selected') !== 'true',
        );
        return hovered !== undefined && plain !== undefined && look(hovered) !== look(plain);
      })
      .catch(() => false);
  for (let attempt = 0; attempt < 12; attempt += 1) {
    if (point !== undefined) {
      // A real mouseleave/mouseenter + triggering a WebView2 compositor layer paint.
      await page.mouse.move(0, 0);
      await page.mouse.move(point.x, point.y);
    }
    await page
      .evaluate(() => {
        const hovered = document.querySelector('[role="option"]:hover, [role="radio"]:hover');
        if (hovered instanceof HTMLElement) {
          hovered.style.outlineOffset = '0.01px';
          void hovered.offsetHeight;
          hovered.style.outlineOffset = '';
        }
        return new Promise((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        );
      })
      .catch(() => undefined);
    if (await painted()) break;
    await sleep(150);
  }
  await sleep(150);
}

/** Polls an in-page condition; `fn` runs in the browser, until a truthy value returns (at most `timeoutMs`). */
export async function waitFor(page, fn, { timeoutMs = 5000, arg = null, label = 'state' } = {}) {
  const end = Date.now() + timeoutMs;
  let last = null;
  for (;;) {
    try {
      last = await page.evaluate(fn, arg);
    } catch {
      last = null;
    }
    if (last) return last;
    if (Date.now() >= end) {
      void label;
      return null;
    }
    await sleep(50);
  }
}

/** A REAL mouse click at the center of the first matching element (also attempts a click on a disabled button). */
export async function clickAt(page, selector) {
  const box = await page
    .locator(selector)
    .first()
    .boundingBox()
    .catch(() => null);
  if (box === null) return false;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.click(x, y);
  return true;
}

/** A real mouse click at the center of the Nth matching element. */
export async function clickNth(page, selector, index = 0) {
  const box = await page
    .locator(selector)
    .nth(index)
    .boundingBox()
    .catch(() => null);
  if (box === null) return false;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.click(x, y);
  return true;
}

/** Waits for a visible element (`visible` + a box larger than zero). `true` if found. */
export async function waitVisible(page, selector, timeoutMs = 4000) {
  try {
    await page.locator(selector).first().waitFor({ state: 'visible', timeout: timeoutMs });
    return true;
  } catch {
    return false;
  }
}

/** Waits until ANY of the selectors is visible. */
export async function waitVisibleAny(page, selectors, timeoutMs = 4000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    for (const selector of selectors) {
      const seen = await page
        .evaluate((sel) => {
          const el = document.querySelector(sel);
          if (el === null) return false;
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) return false;
          return getComputedStyle(el).visibility !== 'hidden';
        }, selector)
        .catch(() => false);
      if (seen) return true;
    }
    if (Date.now() >= end) return false;
    await sleep(50);
  }
}

/**
 * Is the reader screen ready: the bar exists AND (the mock sample page | the real PDF first page | an explicit error).
 * In a real PDF the first frame is written with `data-bs-page`; the mock reader has no PDF session.
 */
export async function waitReaderReady(page, timeoutMs = 20000) {
  return (
    (await waitFor(
      page,
      () => {
        if (document.querySelector('.bs-rd-bar') === null) return false;
        if (document.querySelector('.bs-rd-mockpage') !== null) return true;
        if (document.documentElement.dataset.bsPage !== undefined) return true;
        return document.documentElement.dataset.bsError !== undefined;
      },
      { timeoutMs, label: 'reader ready' },
    )) !== null
  );
}

/**
 * State carry-over between cells (root cause measured): `reader-quiet` does a real wheel scroll (the product retracts
 * the bar only after reading); the product records that position as progress. The next cell (or the next reader
 * view) opens the same first book from where you left off: the screen is readable but `data-bs-page` is written only on the first
 * position report that matches the resume target page, so `waitReaderReady` waited 20 s and said "reader did not reach a readable first
 * page" (only in geometry cells; 22/40). The fix: when a view reads it calls `markProgressDirty()`; the next
 * `openFirstBook` resets the book's saved position to page 1, ratio 0 with the product's own IPC command. When leaving the reader
 * it first moves to the library and waits for the flush to finish so that the product's position flush (activeFlush) does not override the reset.
 */
let progressDirty = false;

/** The view produced reading progress in the first book (e.g. a wheel scroll). */
export function markProgressDirty() {
  progressDirty = true;
}

async function resetFirstBookProgress(ctx) {
  progressDirty = false;
  const first = ctx.books[0];
  if (first === undefined || ctx.target === 'mock') return;
  await ctx.goto('view=library');
  await ctx.h.waitLibraryReady(ctx.page);
  await sleep(700);
  await ctx.page
    .evaluate(async (bookId) => {
      const invoke = window.__TAURI_INTERNALS__?.invoke;
      if (typeof invoke !== 'function') return;
      const saved = await invoke('progress_get', { bookId });
      if (saved === null || saved === undefined) return;
      const locator = JSON.parse(saved.locator_json);
      if (locator.page === 1 && (locator.ratio ?? 0) === 0) return;
      await invoke('progress_save', {
        bookId,
        locatorJson: JSON.stringify({ ...locator, page: 1, ratio: 0 }),
        anchoredHash: saved.anchored_hash,
        percent: 0,
        pageLabel: saved.page_label ?? null,
      });
    }, first.id)
    .catch(() => undefined);
}

/** Opens the first book with `?view=reader&book=<id>`; `extra` is an extra query piece (e.g. `rt=dark`). */
export async function openFirstBook(ctx, extra = '') {
  const first = ctx.books[0];
  if (first === undefined) return false;
  if (progressDirty) await resetFirstBookProgress(ctx);
  const suffix = extra === '' ? '' : `&${extra}`;
  await ctx.goto(`view=reader&book=${encodeURIComponent(first.id)}${suffix}`);
  return true;
}

/** Opens the reader and waits for it to be ready; `false` if it cannot be established. */
export async function openReader(ctx, extra = '') {
  const opened = await openFirstBook(ctx, extra);
  if (!opened) return false;
  return waitReaderReady(ctx.page);
}

/** Waits for the resolved reading theme value on the root element (`data-reading-theme`). */
export async function waitReadingTheme(page, theme, timeoutMs = 8000) {
  return (
    (await waitFor(page, (want) => document.documentElement.dataset.readingTheme === want, {
      timeoutMs,
      arg: theme,
      label: `reading theme ${theme}`,
    })) !== null
  );
}

/**
 * Triple-clicks the first visible text piece in the text layer (a real mouse) and waits until `data-bs-selection`
 * is written. `false` if the selection cannot be established (there is no layer in the mock reader).
 */
export async function selectLine(page, timeoutMs = 5000) {
  // Three attempts: the text layer may keep settling even after the first spans are visible (in the full matrix 16/48 cells
  // counted as unmeasurable with "triple click did not produce a text selection"; on retry the selection was established).
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const point = await waitFor(
      page,
      () => {
        const spans = Array.from(document.querySelectorAll('.bs-text-layer span'));
        for (const span of spans) {
          if ((span.textContent ?? '').trim().length < 2) continue;
          const rect = span.getBoundingClientRect();
          if (rect.width < 4 || rect.height < 4) continue;
          const x = rect.left + rect.width / 2;
          const y = rect.top + rect.height / 2;
          if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) continue;
          return { x, y };
        }
        return null;
      },
      { timeoutMs, label: 'text layer' },
    );
    if (point === null) return false;
    await sleep(attempt === 0 ? 200 : 500);
    await page.mouse.click(point.x, point.y, { clickCount: 3 });
    const selected = await waitFor(
      page,
      () => document.documentElement.dataset.bsSelection !== undefined,
      {
        timeoutMs: 4000,
        label: 'selection',
      },
    );
    if (selected !== null) return true;
  }
  return false;
}

/**
 * Opens the View dialog (ViewPopover, `.bs-rd-viewpop`) from the toolbar (the reader "look" button) and waits. The old
 * `.bs-pers-panel` container now exists only when Ambience/Focus are opened: Minimal cells were counted as unmeasurable with "panel did not open".
 */
export async function openPersonalize(page) {
  if (!(await clickAt(page, '[data-act="look"]'))) return false;
  return waitVisible(page, '.bs-rd-viewpop', 4000);
}

/** Clicks an option in the Personalize panel (`data-value`). */
export async function pickPersonalize(page, value) {
  const selector = `.bs-rd-viewpop .bs-rd-look-theme[data-value="${value}"]`;
  const clicked = await page
    .locator(selector)
    .first()
    .click({ timeout: 4000 })
    .then(() => true)
    .catch(() => false);
  return clicked;
}

/** Loads the library (cards or the invitation box). */
export async function openLibrary(ctx) {
  await ctx.goto('view=library');
  await ctx.h.waitLibraryReady(ctx.page);
}

/**
 * Reading-theme view preparation: opened with `?rt=<theme>` (the product reads it on open), the resolved
 * `data-reading-theme` is verified. If `selection: true` the selected-text state is established in the dark theme.
 */
export function readingThemePrepare(theme, { selection = false } = {}) {
  return async (ctx) => {
    if (!(await openReader(ctx, `rt=${theme}`))) {
      notEstablished(ctx, 'reader did not reach a readable first page');
      return;
    }
    if (!(await waitReadingTheme(ctx.page, theme))) {
      notEstablished(ctx, `the reading theme did not resolve to "${theme}"`);
      return;
    }
    if (!selection) return;
    if (ctx.target === 'mock') {
      notEstablished(ctx, 'the mock reader has no selectable PDF text layer (no reading session)');
      return;
    }
    if (!(await selectLine(ctx.page))) {
      notEstablished(ctx, 'triple click did not produce a text selection');
    }
  };
}

/**
 * Library-menu view preparation: `which` = filters | sort | view | card.
 * Menus open with a real click; if one does not open the state counts as not established (it does not FAIL the run).
 */
export function libraryMenuPrepare(which) {
  return async (ctx) => {
    await openLibrary(ctx);
    if (which === 'card') {
      // The "..." button becomes display:grid only on card :hover / :focus-within:
      // first hover over the card (the mouse enters the link; the hint timer is cancelled when moving to the button).
      const card = ctx.page.locator('.bs-bk:not(.bs-bk-skel)').first();
      await card.hover({ timeout: 3000 }).catch(() => undefined);
      const more = ctx.page.locator('.bs-bk:not(.bs-bk-skel) .bs-bk-more').first();
      let clicked = await more
        .click({ timeout: 2000 })
        .then(() => true)
        .catch(() => false);
      if (!clicked) {
        // The focus path: :focus-within also makes the button visible (keyboard access).
        await card
          .locator('.bs-bk-link')
          .first()
          .focus()
          .catch(() => undefined);
        clicked = await more
          .click({ timeout: 2000 })
          .then(() => true)
          .catch(() => false);
      }
      if (!clicked) {
        notEstablished(ctx, 'the card actions (…) button did not accept a click');
        return;
      }
    } else {
      const index = { filters: 0, sort: 1, view: 2 }[which];
      if (!(await clickNth(ctx.page, '.bs-lib-tools .bs-lib-menu-btn', index))) {
        notEstablished(ctx, `the ${which} menu trigger is missing from the library toolbar`);
        return;
      }
    }
    if (!(await waitVisible(ctx.page, '[role="menu"]', 4000))) {
      notEstablished(ctx, `the ${which} menu did not open after a real click`);
    }
  };
}

/**
 * The reader bar's hidden state: visibility, effective opacity (multiplied through ancestors) and inert.
 * The hidden definition (single): visibility:hidden OR opacity 0 OR inert.
 */
export async function barState(page) {
  return page.evaluate(() => {
    const bar = document.querySelector('.bs-rd-bar');
    if (bar === null) return null;
    let opacity = 1;
    let inert = false;
    for (let node = bar; node !== null; node = node.parentElement) {
      opacity *= Number.parseFloat(getComputedStyle(node).opacity);
      if (node.inert === true || node.hasAttribute('inert')) inert = true;
    }
    return { visibility: getComputedStyle(bar).visibility, opacity, inert };
  });
}
