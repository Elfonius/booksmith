// Step 63: quiet reading -- after 3 s of inactivity the toolbar retracts and the page area does NOT
// shift; mouse movement brings it back within <= 150 ms, Tab brings it back; under reduced-motion the
// transition is 0 ms; it does not retract while a panel/search is open.
// The claims are collected in the pure function `assert63(page, h)`; each claim returns
// `{ ok, signature, examined }`.
// Positive control: `fixtures/u/63-quiet.html` + `u-controls.test.mjs`.
// Expected red signature on the old exe: `63.toolbar-never-hides` -- the old exe has no quiet toolbar.
//
// CONTRACT: the toolbar RESERVES the viewport's top space (the page does not shift); a retracted toolbar
// is hidden with `visibility:hidden` OR `opacity:0` OR `inert` (this step accepts all three; the product
// uses `opacity:0; pointer-events:none`, NOT `inert`); it comes back on `pointermove` (>= 4 px),
// `keydown` (including Tab), `focusin`, `touchstart`; it does not retract while an open
// panel/search/menu/note box/focus timer is running; under `prefers-reduced-motion` the transition
// duration is 0.
// INPUT IS REAL: page.mouse / page.keyboard; no DOM `.click()`. The timeout measurement is real time
// (`page.clock` is not used in this step: the product timer runs on the real clock under CDP).
import {
  hiddenByAnyMechanism,
  maxTransitionSeconds,
  rectsEqual,
  signature,
} from './_u-helpers.mjs';
import { boxOf, pickVisible, realClick, sleep, waitTrue } from './_u-page.mjs';
import {
  LOOK_BUTTON,
  LOOK_PANEL,
  PAGE_AREA,
  SEARCH_BAR,
  SEARCH_BUTTON,
  SEARCH_CLOSE,
  TOOLBAR_BAR,
} from './_u-selectors.mjs';
import { defineStep } from '../registry.mjs';
import { stepResult } from '../result.mjs';

const NAME =
  'quiet reading: idle hides the toolbar without shifting the page; pointer/Tab wake it; reduced motion is instant';

/** 3 s of inactivity. The product uses 2.5 s; the measurement is taken after 3.2 s of quiet. */
const IDLE_MS = 3200;
/** Product: the toolbar is not hidden during the first 5 s after a book opens (QUIET_OPEN_GUARD_MS). */
const GUARD_MS = 5000;
/** Mouse movement brings the toolbar back within 150 ms. */
const WAKE_MS = 150;
/** Upper bound for Tab (no duration is specified; a single frame + callback allowance). */
const TAB_WAKE_MS = 500;
const SEARCH_BAR_SELECTOR = SEARCH_BAR.join(', ');
const SEARCH_CLOSE_SELECTOR = SEARCH_CLOSE.join(', ');
const LOOK_PANEL_SELECTOR = LOOK_PANEL.join(', ');

/** Exported set whose selector identity the tests check (all references to `_u-selectors.mjs`). */
export const STEP63_SELECTORS = Object.freeze({
  bar: TOOLBAR_BAR,
  pageArea: PAGE_AREA,
  searchButton: SEARCH_BUTTON,
  searchBar: SEARCH_BAR,
  searchClose: SEARCH_CLOSE,
  lookButton: LOOK_BUTTON,
  lookPanel: LOOK_PANEL,
});

const fail = (claimSignature, examined) => ({ ok: false, signature: claimSignature, examined });
const errorClaim = (error) => {
  const message = error instanceof Error ? error.message : String(error);
  const type = /timeout|timed out/i.test(message) ? 'timeout' : 'claim';
  return { ok: false, signature: `error:${type}`, examined: { error: message } };
};

/** Measured state of the toolbar (the three mechanisms needed for the hidden definition + transition duration). */
async function toolbarState(page) {
  return page.evaluate((selector) => {
    const bar = document.querySelector(selector);
    if (bar === null) return { found: false, selector };
    const rect = bar.getBoundingClientRect();
    const style = getComputedStyle(bar);
    return {
      found: true,
      selector,
      box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      visibility: style.visibility,
      opacity: Number(style.opacity),
      inert: bar.hasAttribute('inert') || bar.inert === true,
      pointerEvents: style.pointerEvents,
      transitionDuration: style.transitionDuration,
    };
  }, TOOLBAR_BAR);
}

/** CSS box of the visible page area (first name that exists; null if none). */
async function pageAreaRect(page) {
  return page.evaluate((selectors) => {
    const visible = (el) => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none') return false;
      return Number(style.opacity) > 0.05;
    };
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      // The first name `[data-bs-page]:not(html)` does NOT match in the product; if null is passed to
      // `visible`, the `getBoundingClientRect` read blows up.
      if (el === null || el === undefined) continue;
      if (!visible(el)) continue;
      const rect = el.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    }
    return null;
  }, PAGE_AREA);
}

const clipBar = (state) =>
  state.found !== true
    ? state
    : {
        visibility: state.visibility,
        opacity: state.opacity,
        inert: state.inert,
        pointerEvents: state.pointerEvents,
        hidden: hiddenByAnyMechanism(state),
        box: state.box,
      };

const barHidden = async (page) => {
  const state = await toolbarState(page);
  return state.found === true && hiddenByAnyMechanism(state);
};

/** Wait quietly until the toolbar is hidden (NO input); returns whether it is hidden. */
async function waitIdleHidden(page, timeoutMs = IDLE_MS + 800) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    if (await barHidden(page)) return true;
    if (Date.now() >= end) return false;
    await sleep(page, 100);
  }
}

/**
 * 1) 3 s of inactivity -> the toolbar is hidden. It is first verified to be visible (otherwise an
 * "already hidden" would not count as green); the page-area box is recorded before/after.
 */
async function claimIdleHide(page) {
  let before = await toolbarState(page);
  if (before.found !== true) {
    // A selector/setup error is NOT the target product red (it does not let the negative control pass wrongly).
    return fail('error:selector', { reason: 'toolbar-missing', selector: TOOLBAR_BAR });
  }
  // When the step starts, the toolbar may already have retracted from the quiet of earlier steps: bring it
  // back with a REAL mouse movement (setup input), then measure 3.2 s of quiet.
  if (hiddenByAnyMechanism(before)) {
    await page.mouse.move(40, 40);
    await page.mouse.move(96, 48);
    await waitTrue(page, async () => !hiddenByAnyMechanism(await toolbarState(page)), 900, 20);
    await sleep(page, 80);
    before = await toolbarState(page);
  }
  if (hiddenByAnyMechanism(before)) {
    return fail('63.toolbar-never-hides', {
      reason: 'toolbar-hidden-before-idle',
      before: clipBar(before),
    });
  }
  // Product contract (useQuietChrome): the toolbar retracts only if the user HAS STARTED READING (scrolling
  // down or advancing a page), the first 5 s after the book opened have passed, and there has then been no
  // input for 2.5 s. So reading is started first with the real keyboard (Space = advance one viewport); the
  // page-area box is measured when that scroll settles, and no input is given afterwards.
  // The previous step's cursor may be left over the toolbar/bottom strip; while the cursor is there the
  // product does not retract the toolbar (useQuietChrome.isBlocked). The cursor is moved to the middle of
  // the page (this movement also starts the timer).
  await page.mouse.move(600, 420);
  await page.mouse.move(640, 440);
  await page.keyboard.press('Space');
  await sleep(page, 900);
  const stillVisibleAfterInput = !(await barHidden(page));
  const beforePage = await pageAreaRect(page);
  const quietSince = Date.now();
  // Worst case: 5 s open guard + 2.5 s idle + frame/timer allowance.
  const hidden = await waitIdleHidden(page, GUARD_MS + IDLE_MS + 1500);
  const hiddenAfterMs = Date.now() - quietSince;
  const after = await toolbarState(page);
  const afterPage = await pageAreaRect(page);
  // The toolbar must not retract right after input (2.5 s idle rule; still visible at 900 ms).
  const ok = hidden && stillVisibleAfterInput;
  return {
    ok,
    signature: ok ? signature('63', 'idle-hidden') : '63.toolbar-never-hides',
    examined: {
      idleMs: IDLE_MS,
      guardMs: GUARD_MS,
      stillVisibleAfterInput,
      hiddenAfterMs,
      before: clipBar(before),
      after: clipBar(after),
      beforePage,
      afterPage,
    },
  };
}

/** 2) The page area does NOT shift while the toolbar retracts (top space is reserved). */
function claimPageNoShift(claimIdle) {
  const before = claimIdle.examined?.beforePage ?? null;
  const after = claimIdle.examined?.afterPage ?? null;
  if (before === null || after === null) {
    return fail(signature('63', 'page-shift'), { reason: 'page-area-unmeasurable', before, after });
  }
  const ok = rectsEqual(before, after, 1);
  return {
    ok,
    signature: ok ? signature('63', 'page-no-shift') : signature('63', 'page-shift'),
    examined: { before, after, tolerancePx: 1 },
  };
}

/** 3) Real mouse movement brings the toolbar back in <= 150 ms. */
async function claimPointerWake(page) {
  if (!(await waitIdleHidden(page))) {
    return fail(signature('63', 'wake-pointer'), { reason: 'toolbar-not-hidden' });
  }
  await page.mouse.move(24, 24);
  await page.mouse.move(80, 24);
  // The duration is measured AFTER THE INPUT IS GIVEN TO THE BROWSER (the Playwright round trip does not
  // count against the 150 ms budget).
  const started = Date.now();
  const restored = await waitTrue(page, async () => !(await barHidden(page)), WAKE_MS, 10);
  const elapsedMs = Date.now() - started;
  const after = await toolbarState(page);
  // Not only "it came back" but the measured duration must also be within the 150 ms budget.
  const ok = restored && elapsedMs <= WAKE_MS;
  return {
    ok,
    signature: signature('63', 'wake-pointer'),
    examined: {
      elapsedMs,
      limitMs: WAKE_MS,
      withinLimit: elapsedMs <= WAKE_MS,
      restored,
      after: clipBar(after),
      points: [
        { x: 24, y: 24 },
        { x: 80, y: 24 },
      ],
    },
  };
}

/** 4) Tab brings the toolbar back (focus/keyboard activity). */
async function claimTabWake(page) {
  // The previous claim left the cursor over the toolbar; while the cursor is over the toolbar the product
  // does not retract it (useQuietChrome.isBlocked). The cursor is moved to the middle of the page (this
  // movement starts the timer) and then 2.5 s without input is awaited.
  await page.mouse.move(600, 420);
  await page.mouse.move(640, 440);
  if (!(await waitIdleHidden(page))) {
    return fail(signature('63', 'wake-keyboard'), { reason: 'toolbar-not-hidden' });
  }
  await page.keyboard.press('Tab');
  const started = Date.now();
  const restored = await waitTrue(page, async () => !(await barHidden(page)), TAB_WAKE_MS, 20);
  const elapsedMs = Date.now() - started;
  const after = await toolbarState(page);
  const ok = restored && elapsedMs <= TAB_WAKE_MS;
  return {
    ok,
    signature: signature('63', 'wake-keyboard'),
    examined: {
      elapsedMs,
      limitMs: TAB_WAKE_MS,
      withinLimit: elapsedMs <= TAB_WAKE_MS,
      restored,
      after: clipBar(after),
    },
  };
}

/** 5) prefers-reduced-motion: computed transition duration is 0 (the normal duration is in the evidence). */
async function claimReducedMotion(page) {
  const normal = await toolbarState(page);
  if (normal.found !== true) {
    return fail(signature('63', 'reduced-motion'), { reason: 'toolbar-missing' });
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await sleep(page, 80);
  const reduced = await toolbarState(page);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const normalSeconds = maxTransitionSeconds(normal.transitionDuration);
  const reducedSeconds = maxTransitionSeconds(reduced.transitionDuration);
  const ok = reduced.found === true && reducedSeconds === 0;
  return {
    ok,
    signature: ok ? signature('63', 'reduced-motion') : signature('63', 'reduced-motion'),
    examined: {
      normalDuration: normal.transitionDuration,
      normalSeconds,
      reducedDuration: reduced.transitionDuration,
      reducedSeconds,
    },
  };
}

/** Make a toolbar control visible (if hidden, wake it with a real mouse movement). */
async function ensureControlVisible(page, selector) {
  if ((await boxOf(page, selector)) !== null) return true;
  await page.mouse.move(40, 40);
  await page.mouse.move(96, 48);
  return waitTrue(page, async () => (await boxOf(page, selector)) !== null, 900, 20);
}

/** Opens the search bar (real click) and waits for it to appear. */
async function openSearch(page) {
  const visible = await ensureControlVisible(page, SEARCH_BUTTON);
  if (!visible) return { ok: false, reason: 'search-button-not-visible' };
  const click = await realClick(page, SEARCH_BUTTON);
  if (!click.ok) return { ok: false, reason: 'search-button-not-clickable', click };
  const open = await waitTrue(
    page,
    async () => (await pickVisible(page, SEARCH_BAR)) !== null,
    1500,
  );
  return { ok: open, click };
}

/** Closes the open search with the visible close button (or Esc). */
async function closeSearch(page) {
  if ((await pickVisible(page, SEARCH_BAR)) === null) return true;
  const close = await realClick(page, SEARCH_CLOSE_SELECTOR).catch(() => ({ ok: false }));
  if (!close.ok) await page.keyboard.press('Escape');
  const closed = await waitTrue(
    page,
    async () => (await pickVisible(page, SEARCH_BAR)) === null,
    1500,
  );
  return closed;
}

/** 6) 3.2 s of quiet does not retract the toolbar while search is open. */
async function claimSearchKeepsBar(page) {
  await closeSearch(page);
  const opened = await openSearch(page);
  if (!opened.ok) {
    return fail('error:selector', { reason: 'search-not-openable', opened });
  }
  await sleep(page, IDLE_MS);
  const state = await toolbarState(page);
  const stays = state.found === true && !hiddenByAnyMechanism(state);
  const closed = await closeSearch(page);
  return {
    ok: stays,
    signature: stays ? signature('63', 'search-open') : signature('63', 'hide-while-search'),
    examined: { idleMs: IDLE_MS, stays, state: clipBar(state), closed },
  };
}

/** 7) 3.2 s of quiet does not retract the toolbar while the Personalize panel is open. */
async function claimPanelKeepsBar(page) {
  const visible = await ensureControlVisible(page, LOOK_BUTTON);
  if (!visible) return fail('error:selector', { reason: 'look-button-not-visible' });
  const click = await realClick(page, LOOK_BUTTON);
  if (!click.ok) return fail('error:selector', { reason: 'look-not-clickable', click });
  const open = await waitTrue(
    page,
    async () => (await pickVisible(page, LOOK_PANEL)) !== null,
    1500,
  );
  if (!open) return fail('error:selector', { reason: 'look-panel-not-open' });
  await sleep(page, IDLE_MS);
  const state = await toolbarState(page);
  const stays = state.found === true && !hiddenByAnyMechanism(state);
  await page.keyboard.press('Escape');
  const closed = await waitTrue(
    page,
    async () => (await pickVisible(page, LOOK_PANEL)) === null,
    1200,
  );
  return {
    ok: stays,
    signature: stays ? signature('63', 'panel-open') : signature('63', 'hide-while-panel'),
    examined: { idleMs: IDLE_MS, stays, state: clipBar(state), closed },
  };
}

/**
 * All step 63 claims. The order preserves the target signature on the old exe: first "toolbar hidden
 * after 3 s idle".
 * @param {import('playwright-core').Page} page
 * @param {object | undefined} h
 */
export async function assert63(page, h) {
  void h;
  const claims = [];
  try {
    const idle = await claimIdleHide(page);
    claims.push(idle);
    if (idle.ok !== true) {
      // Old exe / broken fixture: the target red signature is here; later claims cannot be measured (no vacuous PASS).
      return finish(claims);
    }
    claims.push(claimPageNoShift(idle));
    claims.push(await claimPointerWake(page));
    claims.push(await claimTabWake(page));
    claims.push(await claimReducedMotion(page));
    claims.push(await claimSearchKeepsBar(page));
    claims.push(await claimPanelKeepsBar(page));
  } catch (error) {
    claims.push(errorClaim(error));
  }
  return finish(claims);
}

function finish(claims) {
  const failed = claims.find((claim) => claim.ok !== true);
  return {
    ok: failed === undefined,
    signature: failed === undefined ? null : failed.signature,
    examined: {
      claims: claims.length,
      failing: failed === undefined ? null : failed.signature,
      details: claims.map((claim) => ({ signature: claim.signature, ok: claim.ok })),
    },
    claims,
  };
}

export default defineStep({
  id: '63',
  name: NAME,
  requires: { data: 'seeded', screen: 'reader' },
  leaves: { screen: 'reader' },
  needs: 'exe',
  phase: 'U',
  since: 'U2',
  fixture: 'fixtures/u/63-quiet.html',
  async run(ctx) {
    const { page, h } = ctx;
    let result;
    try {
      result = await assert63(page, h);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result = { ok: false, signature: 'error:claim', examined: { error: message }, claims: [] };
    }
    const shot = h && typeof h.shot === 'function' ? await h.shot(page, '63-quiet-reading') : null;
    return stepResult('63', NAME, result.ok, {
      signature: result.signature,
      examined: result.examined,
      claims: result.claims.map((claim) => ({
        signature: claim.signature,
        ok: claim.ok,
        examined: claim.examined,
      })),
      screenshot: shot === null ? null : h.mask(shot),
    });
  },
});
