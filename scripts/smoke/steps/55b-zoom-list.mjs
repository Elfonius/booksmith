// Step 55b: zoom preset list (`ThemedSelect`).
// The claims are collected in the pure function `assert55b(page, h)`; each claim returns
// `{ ok, signature, examined }`.
// Positive control: `fixtures/u/55b-zoomlist.html` + `u-controls.test.mjs`.
// Negative control: on the old exe there is no trigger -> FAIL with the `55b.list-not-reachable` signature.
// This step does NOT run in the early gate (filtered by the `since: 'U2'` filter; reported as
// "55b: not due"; no vacuous PASS).
//
// CANONICAL CONTRACT (the product implements it; the fixture implements the same thing):
//   trigger `[data-bs-zoom-select]` (`role="combobox"`, `aria-expanded`, `aria-controls`);
//   list `role="listbox"`; rows `role="option"`; selecting updates the trigger's text.
//   Open/close with a real click; arrow keys/Home/End move the active row; Enter selects and closes;
//   Esc closes; on both paths FOCUS returns to the trigger; the list is inside the viewport.
// INPUT IS REAL: page.mouse / page.keyboard; no DOM `.click()`.
import { pickVisible, realClick, resetFitView, sleep, waitTrue } from './_u-page.mjs';
import { LISTBOX, LISTBOX_OPTION, ZOOM_SELECT_TRIGGER } from './_u-selectors.mjs';
import { defineStep } from '../registry.mjs';
import { stepResult } from '../result.mjs';

const NAME =
  'reader zoom presets: ThemedSelect list by keyboard, focus returns, list stays in view';
const RED = '55b.list-not-reachable';

/** Exported set whose selector identity the tests check (all references to `_u-selectors.mjs`). */
export const STEP55B_SELECTORS = Object.freeze({
  trigger: ZOOM_SELECT_TRIGGER,
  listbox: LISTBOX,
  option: LISTBOX_OPTION,
});

const normalize = (text) =>
  String(text ?? '')
    .trim()
    .replace(/\s+/g, ' ');

const fail = (examined) => ({ ok: false, signature: RED, examined });
const errorClaim = (error) => {
  const message = error instanceof Error ? error.message : String(error);
  const type = /timeout|timed out/i.test(message) ? 'timeout' : 'claim';
  return { ok: false, signature: `error:${type}`, examined: { error: message } };
};

/** Trigger and listbox state: visibility, box, active row, focus. */
async function selectState(page, triggerSelector) {
  return page.evaluate(
    ({ triggerSel, listboxSel, optionSel }) => {
      const visible = (el) => {
        if (el === null || el === undefined) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        return style.visibility !== 'hidden' && style.display !== 'none';
      };
      const trigger = document.querySelector(triggerSel);
      if (trigger === null) return { trigger: null, open: false, listbox: null, active: null };
      const id = trigger.getAttribute('aria-controls');
      const listbox = id === null ? null : document.getElementById(id);
      const open = visible(listbox);
      const rect = trigger.getBoundingClientRect();
      const listRect = listbox === null ? null : listbox.getBoundingClientRect();
      const options = listbox === null ? [] : Array.from(listbox.querySelectorAll(optionSel));
      let active = null;
      if (open) {
        const activeId = trigger.getAttribute('aria-activedescendant');
        const byActiveDescendant = activeId === null ? null : document.getElementById(activeId);
        const focused = document.activeElement;
        const option =
          byActiveDescendant !== null
            ? byActiveDescendant
            : focused !== null && focused.getAttribute('role') === 'option'
              ? focused
              : null;
        if (option !== null && listbox.contains(option)) {
          active = {
            text: (option.textContent ?? '').trim().slice(0, 60),
            index: options.indexOf(option),
            focused: focused === option,
          };
        }
      }
      return {
        trigger: {
          text: (trigger.textContent ?? '').trim().slice(0, 60),
          box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
          expanded: trigger.getAttribute('aria-expanded'),
          focused: document.activeElement === trigger,
        },
        open,
        listbox:
          listRect === null
            ? null
            : {
                box: {
                  x: listRect.x,
                  y: listRect.y,
                  width: listRect.width,
                  height: listRect.height,
                },
                options: options.length,
              },
        active,
        viewport: { width: window.innerWidth, height: window.innerHeight },
      };
    },
    { triggerSel: triggerSelector, listboxSel: LISTBOX, optionSel: LISTBOX_OPTION },
  );
}

/** Is the list entirely inside the viewport (+-1 px)? */
export function listInsideViewport(listbox, viewport) {
  if (listbox === null || viewport === null) return false;
  const { x, y, width, height } = listbox;
  return x >= -1 && y >= -1 && x + width <= viewport.width + 1 && y + height <= viewport.height + 1;
}

/** Closes the open list with Esc (cleanup). */
async function closeList(page) {
  const trigger = await pickVisible(page, ZOOM_SELECT_TRIGGER);
  if (trigger === null) return true;
  const state = await selectState(page, trigger.selector);
  if (!state.open) return true;
  await page.keyboard.press('Escape');
  return waitTrue(page, async () => !(await selectState(page, trigger.selector)).open, 800);
}

/**
 * Is the list REALLY ready for the keyboard? The product gives focus to the active row in the frame AFTER
 * the surface becomes visible (`useAnchoredPopover.onPlaced`). If only `open` is awaited, `Escape` can be
 * pressed before focus reaches the list and the key does not reach the list (the 55b `escOk` flake).
 * Condition: open + active row FOCUSED.
 */
async function listFocused(page, selector) {
  const state = await selectState(page, selector);
  return state.open === true && state.active !== null && state.active.focused === true;
}

/**
 * Single claim: the whole ThemedSelect keyboard contract. If any step slips, the signature becomes
 * `55b.list-not-reachable` (the red signature on the old exe).
 */
async function claimThemedSelect(page) {
  const trigger = await pickVisible(page, ZOOM_SELECT_TRIGGER);
  if (trigger === null) {
    return fail({ reason: 'trigger-missing', step: 'trigger' });
  }
  const selector = trigger.selector;
  await closeList(page);
  const opened = await realClick(page, selector);
  // FOCUS is also awaited: even on the first open, do not move on to the arrow keys before the active row
  // is focused.
  const openState = await waitTrue(page, () => listFocused(page, selector), 1500);
  const initial = await selectState(page, selector);
  if (!opened.ok || !openState || initial.active === null || initial.listbox === null) {
    return fail({ step: 'open', opened, initial });
  }
  if (initial.listbox.options < 3) {
    return fail({ step: 'options', initial });
  }
  const startIndex = initial.active.index;

  await page.keyboard.press('ArrowDown');
  await sleep(page, 90);
  const down = await selectState(page, selector);
  await page.keyboard.press('ArrowUp');
  await sleep(page, 90);
  const up = await selectState(page, selector);
  const arrowOk =
    down.active !== null &&
    up.active !== null &&
    down.active.index !== startIndex &&
    up.active.index === startIndex;

  await page.keyboard.press('Home');
  await sleep(page, 90);
  const home = await selectState(page, selector);
  await page.keyboard.press('End');
  await sleep(page, 90);
  const end = await selectState(page, selector);
  const homeEndOk =
    home.active !== null &&
    end.active !== null &&
    home.active.index === 0 &&
    end.active.index === initial.listbox.options - 1;

  const inViewport = listInsideViewport(
    end.listbox === null ? null : end.listbox.box,
    end.viewport,
  );

  // Enter: SELECTS (the trigger value shows the chosen preset), closes, focus returns to the trigger.
  const chosenText = end.active === null ? null : normalize(end.active.text);
  await page.keyboard.press('Enter');
  await sleep(page, 120);
  const afterEnter = await selectState(page, selector);
  const triggerText = afterEnter.trigger === null ? '' : normalize(afterEnter.trigger.text);
  const applied =
    chosenText !== null &&
    chosenText !== '' &&
    (triggerText === chosenText || triggerText.includes(chosenText));
  const enterOk =
    afterEnter.open === false &&
    afterEnter.trigger !== null &&
    afterEnter.trigger.focused &&
    applied;

  // Reopen: Esc closes and returns focus to the trigger.
  const reopened = await realClick(page, selector);
  // Not only `open` but FOCUS is awaited: Esc reaches the list only while focus is in the list
  // (flake: when focus arrived after rAF, Esc stayed on the trigger).
  const reopenedReady = await waitTrue(page, () => listFocused(page, selector), 1500);
  await page.keyboard.press('Escape');
  // Instead of a fixed sleep, wait for the close + focus returning to the trigger.
  const escSettled = await waitTrue(
    page,
    async () => {
      const state = await selectState(page, selector);
      return state.open === false && state.trigger !== null && state.trigger.focused === true;
    },
    1500,
  );
  const afterEsc = await selectState(page, selector);
  const escOk =
    reopened.ok &&
    reopenedReady &&
    escSettled &&
    afterEsc.open === false &&
    afterEsc.trigger !== null &&
    afterEsc.trigger.focused;

  const ok = arrowOk && homeEndOk && inViewport && enterOk && escOk;
  return {
    ok,
    signature: ok ? '55b.zoom-list' : RED,
    examined: {
      selector,
      startIndex,
      arrow: {
        ok: arrowOk,
        down: down.active,
        up: up.active,
      },
      homeEnd: { ok: homeEndOk, home: home.active, end: end.active },
      inViewport,
      listbox: end.listbox,
      enterOk,
      chosenText,
      triggerText,
      applied,
      afterEnter,
      reopenedReady,
      escSettled,
      escOk,
      afterEsc,
    },
  };
}

/**
 * All step 55b claims (single claim; signature `55b.list-not-reachable`).
 * @param {import('playwright-core').Page} page
 * @param {{ sleep?: Function } | undefined} h
 */
export async function assert55b(page, h) {
  void h;
  const claims = [];
  try {
    claims.push(await claimThemedSelect(page));
  } catch (error) {
    claims.push(errorClaim(error));
  }
  await closeList(page).catch(() => undefined);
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
  id: '55b',
  name: NAME,
  requires: { data: 'seeded', screen: 'reader' },
  leaves: { screen: 'reader' },
  needs: 'exe',
  phase: 'U',
  since: 'U2',
  fixture: 'fixtures/u/55b-zoomlist.html',
  async run(ctx) {
    const { page, h } = ctx;
    let result;
    try {
      result = await assert55b(page, h);
      await resetFitView(page);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result = { ok: false, signature: 'error:claim', examined: { error: message }, claims: [] };
    }
    const shot = h && typeof h.shot === 'function' ? await h.shot(page, '55b-zoom-list') : null;
    return stepResult('55b', NAME, result.ok, {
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
