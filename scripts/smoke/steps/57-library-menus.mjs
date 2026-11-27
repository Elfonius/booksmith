// Step 57: library menus are usable with the keyboard.
// The claims are collected in the pure function `assert57(page, h)`; each claim returns
// `{ ok, signature, examined }`.
// Positive control: `fixtures/u/57-menus.html` + `u-controls.test.mjs`.
// Negative control: on the old menus focus is in the menu when opened (passes), but when Esc closes it
// focus does NOT return to the trigger -> `57.esc-noop`; a second click does not close the menu ->
// `57.toggle-noop`. If focus never enters the menu -> `57.focus-not-in-menu`.
//
// FOUR MENUS: Filters / Sort / Display ("Filters · n", "Sort: ...", "Display" / their TR spellings;
// `aria-haspopup="menu"`) and the card "..." button (`.bs-bk-more`; visible on card HOVER).
// ITEM COUNT: in real mode the card menu currently has a single real action ("Open"; mock-only
// reorder/show/remove items are hidden). This step's contract is not the item count but the
// focus/arrow/Esc/open-close behavior: the card type accepts >= 1 real item (with a single item the arrow
// keys keep focus in the menu; no movement is expected). The >= 2 items condition is KEPT for
// Filters/Sort/Display.
// In every menu: when opened, focus is inside the menu; ArrowDown/Up + Home/End navigate; Esc closes and
// returns focus to the trigger; a SECOND click on the trigger closes. INPUT IS REAL: page.mouse/keyboard;
// no DOM `.click()`.
import { centerOf } from './_u-helpers.mjs';
import { pickVisible, sleep, waitTrue } from './_u-page.mjs';
import {
  CARD,
  CARD_MORE,
  LIB_MENU,
  LIB_MENU_ITEM,
  LIB_MENU_TRIGGER,
  LIB_TOOLBAR,
  LIB_TOOLS,
} from './_u-selectors.mjs';
import { defineStep } from '../registry.mjs';
import { stepResult } from '../result.mjs';

const NAME =
  'library menus: focus enters, arrows/Home/End move, Esc and second click close to trigger';
const KINDS = [
  { id: 'filters', label: 'Filters', pattern: 'filters?|filtre' },
  { id: 'sort', label: 'Sort', pattern: 'sort|sırala' },
  { id: 'display', label: 'Display', pattern: 'display|görüntü|görünüm' },
  { id: 'card', label: 'Card actions', pattern: null },
];

/** Exported set whose selector identity the tests check (all references to `_u-selectors.mjs`). */
export const STEP57_SELECTORS = Object.freeze({
  toolbar: LIB_TOOLBAR,
  tools: LIB_TOOLS,
  trigger: LIB_MENU_TRIGGER,
  menu: LIB_MENU,
  item: LIB_MENU_ITEM,
  card: CARD,
  cardMore: CARD_MORE,
});

const fail = (claimSignature, examined) => ({ ok: false, signature: claimSignature, examined });
const errorClaim = (error) => {
  const message = error instanceof Error ? error.message : String(error);
  const type = /timeout|timed out/i.test(message) ? 'timeout' : 'claim';
  return { ok: false, signature: `error:${type}`, examined: { error: message } };
};

/**
 * State of a menu trigger. Filters/Sort/Display are found by accessible name (TR + EN); the card "..."
 * button by `.bs-bk-more` (or `[data-bs-card-more]`).
 */
async function triggerInfo(page, kind) {
  return page.evaluate(
    ({ id, pattern, triggerSelector, toolbarSelector, toolsSelector, cardSelector, cardMore }) => {
      const visible = (el) => {
        if (el === null || el === undefined) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        return style.visibility !== 'hidden' && style.display !== 'none';
      };
      const nameOf = (el) =>
        (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ');
      let element = null;
      if (id === 'card') {
        for (const selector of cardMore) {
          const candidate = document.querySelector(selector);
          if (visible(candidate)) {
            element = candidate;
            break;
          }
        }
      } else {
        const re = new RegExp(pattern, 'i');
        const scope =
          document.querySelector(toolsSelector) ??
          document.querySelector(toolbarSelector) ??
          document;
        const candidates = Array.from(document.querySelectorAll(triggerSelector)).filter(
          (el) => visible(el) && !el.closest(cardSelector),
        );
        const inScope = candidates.filter((el) => scope.contains(el));
        element =
          (inScope.length > 0 ? inScope : candidates).find((el) => re.test(nameOf(el))) ?? null;
      }
      if (element === null) return { found: false };
      const rect = element.getBoundingClientRect();
      const point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      const hit = document.elementFromPoint(point.x, point.y);
      return {
        found: true,
        name: nameOf(element),
        box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        point,
        hitSelf: hit !== null && (hit === element || element.contains(hit)),
        focused: document.activeElement === element,
      };
    },
    {
      id: kind.id,
      pattern: kind.pattern,
      triggerSelector: LIB_MENU_TRIGGER,
      toolbarSelector: LIB_TOOLBAR,
      toolsSelector: LIB_TOOLS,
      cardSelector: CARD,
      cardMore: CARD_MORE,
    },
  );
}

/** Snapshot of the visible menu and the focus state. */
async function menuState(page) {
  return page.evaluate(
    ({ menuSelector, itemSelector }) => {
      const visible = (el) => {
        if (el === null || el === undefined) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        return style.visibility !== 'hidden' && style.display !== 'none';
      };
      const menu = Array.from(document.querySelectorAll(menuSelector)).find(visible) ?? null;
      if (menu === null) return { open: false, items: [], focusInside: false, activeIndex: -1 };
      const items = Array.from(menu.querySelectorAll(itemSelector)).filter(visible);
      const active = document.activeElement;
      const focusInside = active !== null && menu.contains(active);
      return {
        open: true,
        items: items.map((el) => ({
          text: (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 80),
        })),
        focusInside,
        activeIndex: items.indexOf(active),
        activeText: active === null ? null : (active.textContent ?? '').trim().slice(0, 80),
      };
    },
    { menuSelector: LIB_MENU, itemSelector: LIB_MENU_ITEM },
  );
}

/** To make the card "..." button visible, first hover over the card with the REAL mouse. */
async function hoverCard(page) {
  const card = await pickVisible(page, [CARD]);
  if (card === null) return { ok: false, reason: 'card-missing' };
  const point = centerOf(card.box);
  await page.mouse.move(point.x, point.y);
  await sleep(page, 180);
  return { ok: true, point };
}

/** Opens the menu with a real mouse click; the trigger must be hit-testable at its center. */
async function openMenu(page, kind) {
  if (kind.id === 'card') {
    const hovered = await hoverCard(page);
    if (!hovered.ok) return { ok: false, reason: hovered.reason };
  }
  const trigger = await triggerInfo(page, kind);
  if (!trigger.found) return { ok: false, reason: 'trigger-missing', trigger };
  if (trigger.hitSelf !== true) return { ok: false, reason: 'trigger-not-hit-testable', trigger };
  await page.mouse.click(trigger.point.x, trigger.point.y);
  const open = await waitTrue(page, async () => (await menuState(page)).open, 1500);
  return { ok: open, trigger, open };
}

/** If a menu is open, closes it with Esc (cleanup); if Esc does not work, a real click OUTSIDE the menu
 *  (the product's click-outside rule; clicking another trigger would open a new menu). */
async function closeMenu(page) {
  const state = await menuState(page);
  if (!state.open) return true;
  await page.keyboard.press('Escape');
  const closed = await waitTrue(page, async () => !(await menuState(page)).open, 800);
  if (closed) return true;
  const outside = await pickVisible(page, ['h1', '.bs-lib-title', '.bs-lib-top', 'body']);
  const point = outside === null ? { x: 2, y: 2 } : centerOf(outside.box);
  await page.mouse.click(Math.max(2, point.x), Math.max(2, point.y));
  return waitTrue(page, async () => !(await menuState(page)).open, 800);
}

/** The whole contract on a single menu; returns the signature of the first step that breaks. */
async function checkMenu(page, kind) {
  // If cleanup fails, a stale menu could be mistaken for a new one; stop with a separate signature.
  const cleaned = await closeMenu(page).catch(() => false);
  if (cleaned !== true) {
    return fail('57.menu-stuck', { kind: kind.id, cleaned });
  }
  const opened = await openMenu(page, kind);
  if (!opened.ok) {
    const selectorProblem =
      opened.reason === 'trigger-missing' ||
      opened.reason === 'card-missing' ||
      opened.reason === 'trigger-not-hit-testable';
    return selectorProblem
      ? fail('error:selector', { kind: kind.id, opened })
      : fail('57.focus-not-in-menu', { kind: kind.id, opened });
  }
  // Focus enters the menu in the mount effect; it may not be in the same frame as visibility.
  await waitTrue(page, async () => (await menuState(page)).focusInside, 1200);
  const menuOpened = await menuState(page);
  if (!menuOpened.focusInside) {
    await closeMenu(page).catch(() => undefined);
    return fail('57.focus-not-in-menu', { kind: kind.id, opened, menuOpened });
  }
  const itemCount = menuOpened.items.length;
  // In real mode the card menu has a single action ("Open"); the other three menus need at least two items.
  const minItems = kind.id === 'card' ? 1 : 2;
  if (itemCount < minItems) {
    await closeMenu(page).catch(() => undefined);
    return fail('57.focus-not-in-menu', {
      kind: kind.id,
      reason: 'too-few-items',
      required: minItems,
      menuOpened,
    });
  }

  // Arrow keys / Home / End.
  const startIndex = menuOpened.activeIndex;
  await page.keyboard.press('ArrowDown');
  await sleep(page, 80);
  const down = await menuState(page);
  await page.keyboard.press('ArrowUp');
  await sleep(page, 80);
  const up = await menuState(page);
  await page.keyboard.press('End');
  await sleep(page, 80);
  const end = await menuState(page);
  await page.keyboard.press('Home');
  await sleep(page, 80);
  const home = await menuState(page);
  // In a single-item menu the arrow keys keep focus INSIDE the menu; no movement (index change) is expected.
  const arrowMoves = itemCount >= 2;
  const arrowOk =
    down.focusInside &&
    up.focusInside &&
    end.focusInside &&
    home.focusInside &&
    (arrowMoves ? down.activeIndex !== startIndex : true) &&
    end.activeIndex === itemCount - 1 &&
    home.activeIndex === 0;
  if (!arrowOk) {
    await closeMenu(page).catch(() => undefined);
    return fail('57.arrow-nav', { kind: kind.id, startIndex, down, up, end, home });
  }

  // Esc: closes and focus returns to the trigger.
  await page.keyboard.press('Escape');
  const closed = await waitTrue(page, async () => !(await menuState(page)).open, 1000);
  await sleep(page, 80);
  const triggerAfterEsc = await triggerInfo(page, kind);
  const escOk = closed && triggerAfterEsc.found && triggerAfterEsc.focused === true;
  if (!escOk) {
    await closeMenu(page).catch(() => undefined);
    return fail('57.esc-noop', { kind: kind.id, closed, triggerAfterEsc });
  }

  // Second click: the trigger closes the menu.
  const reopened = await openMenu(page, kind);
  if (!reopened.ok) {
    await closeMenu(page).catch(() => undefined);
    return fail('57.toggle-noop', { kind: kind.id, reopened });
  }
  const secondTrigger = await triggerInfo(page, kind);
  if (secondTrigger.found && secondTrigger.hitSelf === true) {
    await page.mouse.click(secondTrigger.point.x, secondTrigger.point.y);
  }
  const closedByToggle = await waitTrue(page, async () => !(await menuState(page)).open, 1200);
  if (!closedByToggle) await closeMenu(page).catch(() => undefined);
  return {
    ok: closedByToggle,
    signature: closedByToggle ? `57.${kind.id}` : '57.toggle-noop',
    examined: {
      kind: kind.id,
      trigger: opened.trigger,
      items: itemCount,
      startIndex,
      arrowMoves,
      arrowOk,
      escOk,
      toggleOk: closedByToggle,
    },
  };
}

/**
 * All step 57 claims: the four menus are tested in order; the step signature is the first claim that breaks.
 * @param {import('playwright-core').Page} page
 * @param {{ sleep?: Function } | undefined} h
 */
export async function assert57(page, h) {
  void h;
  const claims = [];
  for (const kind of KINDS) {
    try {
      claims.push(await checkMenu(page, kind));
    } catch (error) {
      claims.push(errorClaim(error));
    }
  }
  await closeMenu(page).catch(() => undefined);
  const failed = claims.find((claim) => claim.ok !== true);
  return {
    ok: failed === undefined,
    signature: failed === undefined ? null : failed.signature,
    examined: {
      claims: claims.length,
      failing: failed === undefined ? null : failed.signature,
      details: claims.map((claim) => ({
        signature: claim.signature,
        ok: claim.ok,
        kind: claim.examined?.kind ?? null,
      })),
    },
    claims,
  };
}

export default defineStep({
  id: '57',
  name: NAME,
  requires: { data: 'seeded', screen: 'library' },
  leaves: { screen: 'library' },
  needs: 'exe',
  phase: 'U',
  since: 'U1',
  fixture: 'fixtures/u/57-menus.html',
  async run(ctx) {
    const { page, h } = ctx;
    let result;
    try {
      result = await assert57(page, h);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result = { ok: false, signature: 'error:claim', examined: { error: message }, claims: [] };
    }
    const shot = h && typeof h.shot === 'function' ? await h.shot(page, '57-library-menus') : null;
    return stepResult('57', NAME, result.ok, {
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
