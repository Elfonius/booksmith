// Step 62: removing a book + Undo + notes and progress coming back when the same file is
// re-added.
// The claims are collected in the pure function `assert62(page, h, options)`; each claim returns
// `{ ok, signature, examined }`.
// Positive control: `fixtures/u/62-remove.html` + `u-controls.test.mjs` (the fixture has no Open
// dialog; "Add books" re-registers the same file).
// Expected red signature on the old exe: `62.no-remove-item` -- in real mode the card menu has no
// "Remove" item (only "Open"; the `mock` condition in `Library.tsx`). Extra signatures: `62.undo-missing`
// (no toast + Undo button, or it does not work) and `62.readd-lost-notes` (re-adding does not bring back
// the card/notes/progress).
//
// CONTRACT:
//   1) the card menu has a "Remove from library" (EN) / "Kütüphaneden kaldır" (TR) item.
//   2) when selected the card disappears; a toast is visible and carries an action button (Undo).
//   3) Undo brings the card back.
//   4) when a book is removed `bs.lastBook` does NOT point to that book (it is cleared).
//   5) remove -> re-add the same file via the Open dialog -> card + notes + progress come back
//      (soft removal: the row with the same `path_key` is revived).
// INPUT IS REAL: page.mouse / page.keyboard; no DOM `.click()`. The Open dialog is driven by a real
// Win32 driver (`dialog.mjs`); if the driver cannot be set up that is not a PRODUCT red
// (`error:dialog`) -- and there is no silent PASS either.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { centerOf, secondsRemaining, signature } from './_u-helpers.mjs';
import { hitAt, pickVisible, realClick, sleep, waitForValue, waitTrue } from './_u-page.mjs';
import {
  BACK_CONTROL,
  CARD,
  CARD_MORE,
  CARD_REMOVE,
  CARD_REMOVE_PATTERN,
  CARD_TITLE,
  LIB_ADD,
  LIB_MENU,
  LIB_MENU_ITEM,
  NOTE_BUTTON,
  NOTE_BUTTONS,
  NOTE_BUTTON_PATTERNS,
  PAGE_AREA,
  PAGE_NOTE_BOX,
  PAGE_NOTE_FIELD,
  PAGE_NOTE_FIELD_HIT,
  PAGE_NOTE_MARKER,
  PAGE_READOUT,
  TOAST,
  TOAST_ACTION,
  UNDO_PATTERN,
  join,
} from './_u-selectors.mjs';
import { DIALOG_PS1, startDialogDriver } from '../dialog.mjs';
import { ipcInvoke, refreshLibrary } from '../helpers.mjs';
import { defineStep } from '../registry.mjs';
import { stepResult } from '../result.mjs';

const NAME =
  'book remove: card menu removes with an Undo toast; re-adding the same file restores notes and progress';

const NOTE_TEXT = 'u62 kept note — anchor text';
const MENU_ITEM_SELECTOR = `${LIB_MENU_ITEM}, ${LIB_MENU} button, ${LIB_MENU} [role="button"]`;
const TOAST_SELECTOR = join(TOAST);
const NOTE_BOX_SELECTOR = join(PAGE_NOTE_BOX);
const NOTE_FIELD_HIT_SELECTOR = join(PAGE_NOTE_FIELD_HIT);
const NOTE_MARKER_SELECTOR = join(PAGE_NOTE_MARKER);
const LIB_ADD_SELECTOR = join(LIB_ADD);
const CARD_SELECTOR = `${CARD}:not(.bs-bk-skel)`;

/** Exported set whose selector identity the tests check (all references to `_u-selectors.mjs`). */
export const STEP62_SELECTORS = Object.freeze({
  card: CARD,
  cardMore: CARD_MORE,
  remove: CARD_REMOVE,
  removePattern: CARD_REMOVE_PATTERN,
  menu: LIB_MENU,
  menuItem: LIB_MENU_ITEM,
  toast: TOAST,
  toastAction: TOAST_ACTION,
  undoPattern: UNDO_PATTERN,
  add: LIB_ADD,
  noteBox: PAGE_NOTE_BOX,
  noteField: PAGE_NOTE_FIELD,
  noteFieldHit: PAGE_NOTE_FIELD_HIT,
  noteMarker: PAGE_NOTE_MARKER,
  pageReadout: PAGE_READOUT,
});

const fail = (claimSignature, examined) => ({ ok: false, signature: claimSignature, examined });
const errorClaim = (error) => {
  const message = error instanceof Error ? error.message : String(error);
  const type = /timeout|timed out/i.test(message) ? 'timeout' : 'claim';
  return { ok: false, signature: `error:${type}`, examined: { error: message } };
};
const round = (value) => (value === null ? null : Math.round(value * 100) / 100);

/** Open-dialog driver script; written once per step to a temp dir (no personal path). */
let dialogScriptPath = null;
function dialogScript() {
  if (dialogScriptPath !== null) return dialogScriptPath;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-u62-'));
  dialogScriptPath = path.join(dir, 'pick-dialog.ps1');
  fs.writeFileSync(dialogScriptPath, DIALOG_PS1, 'utf8');
  return dialogScriptPath;
}

/** Library state: visible cards (id + title + box), visible toast, view name. */
async function readLibrary(page) {
  return page.evaluate(
    ({ cardSelector, titleSelectors, toastSelector }) => {
      const visible = (el) => {
        if (el === null || el === undefined) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none') return false;
        return Number(style.opacity) > 0.05;
      };
      const boxOf = (el) => {
        const rect = el.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      };
      const cards = [];
      for (const el of document.querySelectorAll(cardSelector)) {
        if (!visible(el)) continue;
        let title = null;
        for (const sel of titleSelectors) {
          const node = el.querySelector(sel);
          if (node !== null) {
            title = (node.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 160);
            break;
          }
        }
        cards.push({ id: el.getAttribute('data-id'), title, box: boxOf(el) });
      }
      let toast = null;
      for (const node of document.querySelectorAll(toastSelector)) {
        if (!visible(node)) continue;
        toast = {
          text: (node.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 300),
          box: boxOf(node),
        };
        break;
      }
      return {
        view: new URLSearchParams(window.location.search).get('view') ?? 'library',
        cards,
        toast,
      };
    },
    { cardSelector: CARD_SELECTOR, titleSelectors: CARD_TITLE, toastSelector: TOAST_SELECTOR },
  );
}

/** Reader state: URL view, book id, page, marker, `bs.lastBook`. */
async function readReader(page) {
  return page.evaluate(
    ({ readoutSelectors, markerSelector }) => {
      const visible = (el) => {
        if (el === null || el === undefined) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none') return false;
        return Number(style.opacity) > 0.05;
      };
      const boxOf = (el) => {
        const rect = el.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      };
      let readout = null;
      let readoutSelector = null;
      for (const sel of readoutSelectors) {
        const el = document.querySelector(sel);
        if (visible(el)) {
          readout = (el.textContent ?? '').trim().replace(/\s+/g, ' ');
          readoutSelector = sel;
          break;
        }
      }
      const markers = [];
      for (const el of document.querySelectorAll(markerSelector)) {
        if (!visible(el)) continue;
        markers.push({
          text: (el.getAttribute('data-note') || el.getAttribute('title') || el.textContent || '')
            .trim()
            .slice(0, 200),
          box: boxOf(el),
        });
      }
      let lastBook;
      try {
        lastBook = { available: true, value: window.localStorage.getItem('bs.lastBook') };
      } catch (error) {
        lastBook = { available: false, error: String(error) };
      }
      return {
        view: new URLSearchParams(window.location.search).get('view') ?? 'library',
        search: window.location.search,
        readerUi: visible(document.querySelector('[data-act="note"]')),
        bookId: document.documentElement.dataset.bsBook ?? null,
        pageAttr: document.documentElement.dataset.bsPage ?? null,
        progressPage: document.documentElement.dataset.bsProgressPage ?? null,
        readout,
        readoutSelector,
        markers,
        lastBook,
      };
    },
    { readoutSelectors: PAGE_READOUT, markerSelector: NOTE_MARKER_SELECTOR },
  );
}

/** Are we on the reader screen? URL view `reader` or a visible reader UI. */
const isReaderState = (state) =>
  state !== null && state !== undefined && (state.view === 'reader' || state.readerUi === true);

/** Page number: `data-bs-page`; otherwise the first number in the page indicator. */
const pageNumberOf = (state) => {
  if (state === null || state === undefined) return null;
  const attr = Number(state.pageAttr);
  if (Number.isInteger(attr) && attr >= 1) return attr;
  const parsed = secondsRemaining(state.readout);
  return parsed !== null && parsed >= 1 ? Math.round(parsed) : null;
};

/**
 * The app's READ-ONLY IPC data (same technique as step 1's `library_books`). `progress_get` and
 * `annotation_list` return real store rows; DOM diagnostic attributes alone are not evidence.
 * If there is no Tauri bridge (fixture) `available:false` -- the fixture sets up its own fake bridge.
 */
async function readStoredData(page, bookId) {
  return page.evaluate(async (id) => {
    const invoke = window.__TAURI_INTERNALS__?.invoke;
    if (typeof invoke !== 'function') return { available: false, reason: 'no-tauri-internals' };
    try {
      const [progress, annotations] = await Promise.all([
        invoke('progress_get', { bookId: id }),
        invoke('annotation_list', { bookId: id }),
      ]);
      return { available: true, progress, annotations };
    } catch (error) {
      return { available: false, reason: String(error) };
    }
  }, bookId);
}

/** Page number from the `progress_get` locator; null if there is no data. */
function progressPageOf(data) {
  if (data === null || data === undefined || data.available !== true) return null;
  const raw = data.progress?.locator_json;
  if (typeof raw !== 'string') return null;
  try {
    const locator = JSON.parse(raw);
    return Number.isInteger(locator.page) && locator.page >= 1 ? locator.page : null;
  } catch {
    return null;
  }
}

/** `page_note` notes in the store. */
const pageNotesOf = (data) =>
  data !== null && data !== undefined && data.available === true && Array.isArray(data.annotations)
    ? data.annotations.filter((entry) => entry.kind === 'page_note')
    : [];

/** `page_note` rows containing the text. */
const matchingNotes = (data, text) =>
  pageNotesOf(data).filter((entry) => typeof entry.note === 'string' && entry.note.includes(text));

/** Visible items of the open menu + the "Remove from library" candidate (canonical name first, name pattern fallback). */
async function readMenu(page) {
  return page.evaluate(
    ({ menuSelector, itemSelector, removeSelectors, removePatternSource, removePatternFlags }) => {
      const visible = (el) => {
        if (el === null || el === undefined) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none') return false;
        return Number(style.opacity) > 0.05;
      };
      const boxOf = (el) => {
        const rect = el.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      };
      const nameOf = (el) =>
        (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ');
      const menu = Array.from(document.querySelectorAll(menuSelector)).find(visible) ?? null;
      if (menu === null) return { open: false, items: [], remove: null };
      const items = Array.from(menu.querySelectorAll(itemSelector))
        .filter(visible)
        .map((el) => ({ text: nameOf(el).slice(0, 120), box: boxOf(el) }));
      const pattern = new RegExp(removePatternSource, removePatternFlags);
      let candidate = null;
      let source = null;
      for (const sel of removeSelectors) {
        const el = menu.querySelector(sel);
        if (visible(el)) {
          candidate = el;
          source = 'selector';
          break;
        }
      }
      if (candidate === null) {
        candidate = Array.from(menu.querySelectorAll(itemSelector)).find(
          (el) => visible(el) && pattern.test(nameOf(el)),
        );
        if (candidate !== undefined) source = 'item-name';
      }
      if (candidate === undefined || candidate === null) {
        candidate =
          Array.from(menu.querySelectorAll('button, [role="button"]')).find(
            (el) => visible(el) && pattern.test(nameOf(el)),
          ) ?? null;
        if (candidate !== null) source = 'button-name';
      }
      let remove = null;
      if (candidate !== null) {
        const box = boxOf(candidate);
        const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        const hit = document.elementFromPoint(point.x, point.y);
        remove = {
          source,
          name: nameOf(candidate).slice(0, 160),
          box,
          point,
          hitSelf: hit !== null && (hit === candidate || candidate.contains(hit)),
        };
      }
      return { open: true, items, remove };
    },
    {
      menuSelector: LIB_MENU,
      itemSelector: MENU_ITEM_SELECTOR,
      removeSelectors: CARD_REMOVE,
      removePatternSource: CARD_REMOVE_PATTERN.source,
      removePatternFlags: CARD_REMOVE_PATTERN.flags,
    },
  );
}

const menuOpen = async (page) => (await readMenu(page)).open === true;

/** To make the card "..." button visible, hover over the card with the REAL mouse, then click. */
async function openCardMenu(page, cardId) {
  const library = await readLibrary(page);
  const card = library.cards.find((entry) => entry.id === cardId);
  if (card === undefined) return { ok: false, reason: 'card-missing', cardId, library };
  const center = centerOf(card.box);
  await page.mouse.move(center.x, center.y);
  await sleep(page, 200);
  const more = await page.evaluate(
    ({ cardSelector, moreSelectors, id }) => {
      const visible = (el) => {
        if (el === null || el === undefined) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none') return false;
        return Number(style.opacity) > 0.05;
      };
      const card = Array.from(document.querySelectorAll(cardSelector)).find(
        (el) => el.getAttribute('data-id') === id && visible(el),
      );
      if (card === undefined) return { found: false };
      for (const sel of moreSelectors) {
        const el = card.querySelector(sel);
        if (!visible(el)) continue;
        const rect = el.getBoundingClientRect();
        const point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
        const hit = document.elementFromPoint(point.x, point.y);
        return {
          found: true,
          selector: sel,
          box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
          point,
          hitSelf: hit !== null && (hit === el || el.contains(hit)),
        };
      }
      return { found: false };
    },
    { cardSelector: CARD_SELECTOR, moreSelectors: CARD_MORE, id: cardId },
  );
  if (more.found !== true) return { ok: false, reason: 'card-more-missing', card, more };
  if (more.hitSelf !== true) return { ok: false, reason: 'card-more-not-hit-testable', card, more };
  await page.mouse.click(more.point.x, more.point.y);
  const opened = await waitTrue(page, () => menuOpen(page), 1500);
  return { ok: opened, card, more, opened };
}

/** Closes the open menu with Esc (or, failing that, a real click outside). */
async function closeMenu(page) {
  if (!(await menuOpen(page).catch(() => false))) return true;
  await page.keyboard.press('Escape');
  let closed = await waitTrue(page, async () => !(await menuOpen(page)), 800);
  if (closed) return true;
  const outside = await pickVisible(page, ['h1', '.bs-lib-title', 'body']);
  const point = outside === null ? { x: 2, y: 2 } : centerOf(outside.box);
  await page.mouse.click(Math.max(2, point.x), Math.max(2, point.y));
  closed = await waitTrue(page, async () => !(await menuOpen(page)), 800);
  return closed;
}

/** The action button (Undo) in the visible toast: canonical name -> name pattern. */
async function findToastUndo(page) {
  return page.evaluate(
    ({ toastSelector, actionSelectors, patternSource, patternFlags }) => {
      const visible = (el) => {
        if (el === null || el === undefined) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none') return false;
        return Number(style.opacity) > 0.05;
      };
      const nameOf = (el) =>
        (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\s+/g, ' ');
      const boxOf = (el) => {
        const rect = el.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      };
      const toast = Array.from(document.querySelectorAll(toastSelector)).find(visible) ?? null;
      if (toast === null) return { found: false, reason: 'toast-missing' };
      const pattern = new RegExp(patternSource, patternFlags);
      let candidate = null;
      let source = null;
      for (const sel of actionSelectors) {
        for (const el of toast.querySelectorAll(sel)) {
          if (!visible(el)) continue;
          const action = el.getAttribute('data-bs-action');
          if (action === null || action === 'undo') {
            candidate = el;
            source = 'selector';
            break;
          }
        }
        if (candidate !== null) break;
      }
      if (candidate === null) {
        candidate =
          Array.from(toast.querySelectorAll('button, [role="button"]')).find(
            (el) => visible(el) && pattern.test(nameOf(el)),
          ) ?? null;
        if (candidate !== null) source = 'name';
      }
      if (candidate === null)
        return { found: false, reason: 'undo-missing', toastText: nameOf(toast) };
      const box = boxOf(candidate);
      const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      const hit = document.elementFromPoint(point.x, point.y);
      return {
        found: true,
        source,
        name: nameOf(candidate),
        box,
        point,
        hitSelf: hit !== null && (hit === candidate || candidate.contains(hit)),
      };
    },
    {
      toastSelector: TOAST_SELECTOR,
      actionSelectors: TOAST_ACTION,
      patternSource: UNDO_PATTERN.source,
      patternFlags: UNDO_PATTERN.flags,
    },
  );
}

/** State of the page-note box (a small copy of step 52's; only what this step needs). */
async function noteBoxState(page) {
  return page.evaluate(
    ({ boxSelector, fieldSelectors, buttonAttrs, buttonNames }) => {
      const visible = (el) => {
        if (el === null || el === undefined) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none') return false;
        return Number(style.opacity) > 0.05;
      };
      const nameOf = (el) =>
        (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || '').trim();
      const box = document.querySelector(boxSelector);
      if (box === null) return { present: false, open: false };
      let field = null;
      for (const sel of fieldSelectors) {
        const node = box.querySelector(sel);
        if (node !== null) {
          field = node;
          break;
        }
      }
      const button = (kind) => {
        for (const sel of buttonAttrs[kind]) {
          const el = box.querySelector(sel);
          if (visible(el) && el.disabled !== true) return true;
        }
        const pattern = new RegExp(buttonNames[kind].source, buttonNames[kind].flags);
        return Array.from(box.querySelectorAll('button')).some(
          (el) => visible(el) && el.disabled !== true && pattern.test(nameOf(el)),
        );
      };
      return {
        present: true,
        open: visible(box),
        fieldVisible: field !== null && visible(field),
        text: field !== null && 'value' in field ? field.value : null,
        save: button('save'),
        cancel: button('cancel'),
      };
    },
    {
      boxSelector: NOTE_BOX_SELECTOR,
      fieldSelectors: PAGE_NOTE_FIELD,
      buttonAttrs: NOTE_BUTTONS,
      buttonNames: NOTE_BUTTON_PATTERNS,
    },
  );
}

/** Real click point of a button in the box (save/cancel); must be hit-testable. */
async function noteButtonPoint(page, kind) {
  return page.evaluate(
    ({ boxSelector, buttonAttrs, patternSource, patternFlags, wanted }) => {
      const visible = (el) => {
        if (el === null || el === undefined) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none') return false;
        return Number(style.opacity) > 0.05;
      };
      const nameOf = (el) =>
        (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || '').trim();
      const box = document.querySelector(boxSelector);
      if (box === null) return { found: false, reason: 'box-missing' };
      let candidate = null;
      for (const sel of buttonAttrs[wanted]) {
        const el = box.querySelector(sel);
        if (visible(el) && el.disabled !== true) {
          candidate = el;
          break;
        }
      }
      if (candidate === null) {
        const pattern = new RegExp(patternSource, patternFlags);
        candidate =
          Array.from(box.querySelectorAll('button, [role="button"]')).find(
            (el) => visible(el) && el.disabled !== true && pattern.test(nameOf(el)),
          ) ?? null;
      }
      if (candidate === null) return { found: false, reason: 'button-missing' };
      const rect = candidate.getBoundingClientRect();
      const point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      const hit = document.elementFromPoint(point.x, point.y);
      const control = hit === null ? null : hit.closest('button, [role="button"]');
      return {
        found: true,
        point,
        hitTestable: control === candidate,
        name: nameOf(candidate),
        box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      };
    },
    {
      boxSelector: NOTE_BOX_SELECTOR,
      buttonAttrs: NOTE_BUTTONS,
      patternSource: NOTE_BUTTON_PATTERNS[kind].source,
      patternFlags: NOTE_BUTTON_PATTERNS[kind].flags,
      wanted: kind,
    },
  );
}

/** TEXT FIELD box of the note box + hit-test (scoped to the box; a generic `input` does not pick the wrong element). */
async function noteFieldPoint(page) {
  return page.evaluate(
    ({ boxSelector, fieldSelectors, hitSelector }) => {
      const visible = (el) => {
        if (el === null || el === undefined) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none') return false;
        return Number(style.opacity) > 0.05;
      };
      const box = document.querySelector(boxSelector);
      if (box === null) return { found: false, reason: 'box-missing' };
      let field = null;
      for (const sel of fieldSelectors) {
        const el = box.querySelector(sel);
        if (visible(el)) {
          field = el;
          break;
        }
      }
      if (field === null) return { found: false, reason: 'field-missing' };
      const rect = field.getBoundingClientRect();
      const point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      const hit = document.elementFromPoint(point.x, point.y);
      return {
        found: true,
        point,
        hitTestable: hit !== null && hit.closest(hitSelector) !== null,
        box: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      };
    },
    {
      boxSelector: NOTE_BOX_SELECTOR,
      fieldSelectors: PAGE_NOTE_FIELD,
      hitSelector: NOTE_FIELD_HIT_SELECTOR,
    },
  );
}

/** Opens the note box, types the text, presses Save and waits for the marker to appear. */
async function createPageNote(page) {
  const stale = await noteBoxState(page);
  if (stale.open) return { ok: false, reason: 'note-box-already-open', stale };
  const noteClick = await realClick(page, NOTE_BUTTON);
  if (!noteClick.ok) return { ok: false, reason: 'note-button-not-clickable', noteClick };
  const opened = await waitTrue(page, async () => (await noteBoxState(page)).open, 1500);
  if (!opened) return { ok: false, reason: 'note-box-not-open', state: await noteBoxState(page) };
  const field = await noteFieldPoint(page);
  if (field.found !== true || field.hitTestable !== true) {
    return { ok: false, reason: 'note-field-not-clickable', field };
  }
  await page.mouse.click(field.point.x, field.point.y);
  await page.keyboard.press('Control+a');
  await page.keyboard.type(NOTE_TEXT);
  const save = await noteButtonPoint(page, 'save');
  if (save.found !== true || save.hitTestable !== true) {
    return { ok: false, reason: 'save-not-clickable', save };
  }
  await page.mouse.click(save.point.x, save.point.y);
  const closed = await waitTrue(page, async () => !(await noteBoxState(page)).open, 2000);
  const marker = await waitTrue(
    page,
    async () => (await readReader(page).catch(() => null))?.markers.length > 0,
    2500,
  );
  return { ok: closed && marker, closed, marker, save };
}

/** Closes the open note box with Cancel (or Esc). */
async function closeNoteBox(page) {
  if (!(await noteBoxState(page)).open) return true;
  const cancel = await noteButtonPoint(page, 'cancel');
  if (cancel.found === true && cancel.hitTestable === true) {
    await page.mouse.click(cancel.point.x, cancel.point.y);
    if (await waitTrue(page, async () => !(await noteBoxState(page)).open, 1500)) return true;
  }
  await page.keyboard.press('Escape');
  return waitTrue(page, async () => !(await noteBoxState(page)).open, 1000);
}

/** Is the library ready? (the product helper if present; otherwise view + card/invite). */
async function waitLibrary(page, h, timeoutMs = 10_000) {
  if (h && typeof h.waitLibraryReady === 'function') {
    const ok = await h.waitLibraryReady(page, timeoutMs).then(
      () => true,
      () => false,
    );
    if (ok) return true;
  }
  const end = Date.now() + timeoutMs;
  for (;;) {
    const state = await readLibrary(page).catch(() => null);
    if (state !== null && state.view !== 'reader' && state.cards.length > 0) return true;
    if (Date.now() >= end) return false;
    await sleep(page, 100);
  }
}

/** Return to the reader: real click on the card link; wait until the view is `reader`. */
async function openBookCard(page, cardId) {
  const library = await readLibrary(page);
  const card = library.cards.find((entry) => entry.id === cardId);
  if (card === undefined) return { ok: false, reason: 'card-missing', cardId };
  const link = await page.evaluate(
    ({ cardSelector, id }) => {
      const visible = (el) => {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        return style.visibility !== 'hidden' && style.display !== 'none';
      };
      const card = Array.from(document.querySelectorAll(cardSelector)).find(
        (el) => el.getAttribute('data-id') === id && visible(el),
      );
      if (card === undefined) return null;
      const anchor = card.querySelector('a.bs-bk-link, a');
      if (anchor === null || !visible(anchor)) return null;
      const rect = anchor.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    },
    { cardSelector: CARD_SELECTOR, id: cardId },
  );
  if (link === null) return { ok: false, reason: 'card-link-missing', cardId };
  const point = centerOf(link);
  // After re-adding, the first click could be swallowed if it coincided with the add flow's temporary
  // overlay or a layout shift (the card was visible but the reader did not open). We measure whether the
  // point lands on the link and repeat the click ONCE; the witness is recorded.
  const attempts = [];
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const hit = await hitAt(page, point, 'a.bs-bk-link').catch(() => false);
    await page.mouse.click(point.x, point.y);
    const opened = await waitTrue(
      page,
      async () => {
        const state = await readReader(page).catch(() => null);
        return isReaderState(state);
      },
      attempt === 0 ? 5000 : 10_000,
    );
    attempts.push({ hit, opened });
    if (opened) return { ok: true, point, attempts };
    await sleep(page, 300);
  }
  return { ok: false, point, attempts };
}

/** Return to the library (the product helper if present; otherwise a real click on the Back control). */
async function backToLibrary(page, h) {
  if (h && typeof h.backToLibrary === 'function') {
    const ok = await h.backToLibrary(page).then(
      () => true,
      () => false,
    );
    if (ok) return { ok: true, method: 'helper' };
  }
  const click = await realClick(page, BACK_CONTROL);
  const left = await waitTrue(
    page,
    async () => {
      const state = await readReader(page).catch(() => null);
      return state !== null && !isReaderState(state);
    },
    10_000,
  );
  const ready = left && (await waitLibrary(page, h, 10_000));
  return { ok: ready, method: 'click', click, left };
}

/**
 * Progress + note setup: open the book, move the page forward from 1 (real keyboard), wait for the
 * progress record to be written, create a page note, verify the `bs.lastBook` pointer, return to the
 * library.
 */
async function setupNoteAndProgress(page, h, cardId) {
  const open = await openBookCard(page, cardId);
  if (!open.ok) return { ok: false, stage: 'open-book', open };
  // Wait for the reader's initial page attribute instead of a fixed 250 ms sleep
  // (continuous PDF open + progress_get + layout can exceed 250 ms; after page.goto data-bs-page starts empty).
  const state = await waitForValue(
    page,
    () => readReader(page).catch(() => null),
    (current) => isReaderState(current) && pageNumberOf(current) !== null,
    5000,
    100,
  );
  const startPage = pageNumberOf(state);
  if (startPage === null) {
    return { ok: false, stage: 'page-unknown', state: state ?? (await readReader(page)) };
  }
  let pageNo = startPage;
  // If the opening page is 1, or the progress saved at open does not match the displayed page (if a book
  // opens on its last page `bsProgressPage` carries a stale value from the previous book and no new write
  // occurs), go one page: to page 3 at 5 and above, otherwise forward (the target is >= 2 in every case);
  // so the progress write happens in this step.
  const staleProgress = Number(state.progressPage) !== startPage;
  if (pageNo < 2 || staleProgress) {
    // Target 3: targets near the last page (e.g. 10 -> 9) cannot be aligned at the scroll limit in
    // continuous mode (the top of page 9 cannot come into view; the current page stays 10); 3 aligns in
    // every mode and every book.
    const target = startPage >= 5 ? 3 : startPage + 1;
    const area = await pickVisible(page, PAGE_AREA);
    if (area === null) return { ok: false, stage: 'page-area-missing', state };
    const point = centerOf(area.box);
    await page.mouse.click(point.x, point.y);
    // In continuous mode (the default) left/right arrows are small scroll steps, not page turns; to navigate
    // there, go to the target page by really typing into the page box. In single-page mode (and in the
    // fixture) the arrow key turns pages.
    const continuousMode = await page
      .evaluate(() => document.querySelector('.bs-rd-continuous[data-bs-continuous]') !== null)
      .catch(() => false);
    if (continuousMode) {
      await realClick(page, '.bs-rd-pgin');
      await page.keyboard.press('Control+a');
      await page.keyboard.type(String(target));
      await page.keyboard.press('Enter');
    } else {
      await page.keyboard.press(target > startPage ? 'ArrowRight' : 'ArrowLeft');
    }
    const changed = await waitTrue(
      page,
      async () => pageNumberOf(await readReader(page).catch(() => null)) === target,
      4000,
    );
    if (!changed) return { ok: false, stage: 'page-turn', startPage, target };
    pageNo = target;
  }
  // Progress is written with a debounce; see that it was written before removal (bsProgressPage
  // diagnostic attribute).
  const persisted = await waitTrue(
    page,
    async () => {
      const current = await readReader(page).catch(() => null);
      return current !== null && Number(current.progressPage) === pageNo;
    },
    6000,
  );
  if (!persisted) {
    return { ok: false, stage: 'progress-not-persisted', pageNo, state: await readReader(page) };
  }
  const note = await createPageNote(page);
  if (!note.ok) return { ok: false, stage: 'note', pageNo, note };
  // Verify the real store write with READ-ONLY IPC (no fixed sleep; predicate + deadline).
  const stored = await waitForValue(
    page,
    () => readStoredData(page, cardId).catch(() => null),
    (data) => progressPageOf(data) === pageNo && matchingNotes(data, NOTE_TEXT).length > 0,
    3000,
    100,
  );
  if (
    stored === null ||
    stored === undefined ||
    progressPageOf(stored) !== pageNo ||
    matchingNotes(stored, NOTE_TEXT).length === 0
  ) {
    return { ok: false, stage: 'ipc-data-not-persisted', pageNo, stored };
  }
  const noteIds = matchingNotes(stored, NOTE_TEXT).map((entry) => entry.id);
  const afterNote = await readReader(page);
  if (!afterNote.lastBook.available) {
    return { ok: false, stage: 'local-storage-unavailable', lastBook: afterNote.lastBook };
  }
  if (afterNote.lastBook.value !== cardId) {
    return {
      ok: false,
      stage: 'last-book-precondition',
      expected: cardId,
      lastBook: afterNote.lastBook,
    };
  }
  const back = await backToLibrary(page, h);
  if (!back.ok) return { ok: false, stage: 'back-to-library', back };
  return {
    ok: true,
    stage: 'done',
    pageNo,
    noteText: NOTE_TEXT,
    noteIds,
    storedPage: progressPageOf(stored),
    annotations: pageNotesOf(stored).length,
    lastBook: afterNote.lastBook,
  };
}

/** Removes the card via the menu; waits for the card to disappear and the toast to appear. */
async function removeCard(page, cardId) {
  const menu = await openCardMenu(page, cardId);
  if (!menu.ok) return { ok: false, reason: menu.reason ?? 'menu-not-open', menu };
  const state = await readMenu(page);
  const remove = state.remove;
  if (remove === null || remove.hitSelf !== true) {
    await closeMenu(page).catch(() => undefined);
    return { ok: false, reason: 'remove-not-clickable', menuItems: state.items, remove };
  }
  await page.mouse.click(remove.point.x, remove.point.y);
  const gone = await waitTrue(
    page,
    async () => {
      const library = await readLibrary(page).catch(() => null);
      return library !== null && !library.cards.some((entry) => entry.id === cardId);
    },
    4000,
  );
  const toast = await waitTrue(
    page,
    async () => {
      const library = await readLibrary(page).catch(() => null);
      return library !== null && library.toast !== null;
    },
    2500,
  );
  const library = await readLibrary(page);
  return {
    ok: gone,
    gone,
    toast,
    toastText: library.toast?.text ?? null,
    remove,
    menuItems: state.items,
  };
}

/**
 * Remove -> toast -> Undo -> re-add the same file. If `options.addWithDialog` is given, the Open dialog
 * is opened with the real driver (exe); otherwise the fixture's "Add books" control re-registers the
 * same file. Returned claims: `62.remove-hides`, `62.last-book`, `62.undo`, `62.readd`.
 */
async function claimRemoveUndoReadd(page, h, cardId, expected, options) {
  const removed = await removeCard(page, cardId);
  if (!removed.ok) {
    return [
      fail(signature('62', 'remove-hides'), { stage: 'remove', removed }),
      fail('62.last-book-stale', { stage: 'remove-missing', removed }),
      fail('62.undo-missing', { stage: 'remove-missing', removed }),
      fail('62.readd-lost-notes', { stage: 'remove-missing', removed }),
    ];
  }
  const claims = [];

  // Removal hides the card (the toast's presence is in the evidence; its absence is red in the Undo claim).
  claims.push({
    ok: true,
    signature: signature('62', 'remove-hides'),
    examined: {
      cardId,
      gone: removed.gone,
      toast: removed.toast,
      toastText: removed.toastText,
      menuItems: removed.menuItems,
      remove: { source: removed.remove.source, name: removed.remove.name },
    },
  });

  // `bs.lastBook` does not point to the removed book.
  const afterRemove = await readReader(page);
  const lastBookOk = afterRemove.lastBook.available && afterRemove.lastBook.value !== cardId;
  claims.push({
    ok: lastBookOk,
    signature: lastBookOk ? signature('62', 'last-book') : '62.last-book-stale',
    examined: {
      cardId,
      lastBook: afterRemove.lastBook,
      cleared: afterRemove.lastBook.available && afterRemove.lastBook.value === null,
    },
  });

  // Toast action button + Undo brings the card back.
  const undo = await findToastUndo(page);
  let undoOk = false;
  let undoEvidence = { undo };
  if (undo.found === true && undo.hitSelf === true) {
    await page.mouse.click(undo.point.x, undo.point.y);
    undoOk = await waitTrue(
      page,
      async () => {
        const library = await readLibrary(page).catch(() => null);
        return library !== null && library.cards.some((entry) => entry.id === cardId);
      },
      4000,
    );
    undoEvidence = { undo, restored: undoOk, library: await readLibrary(page) };
  }
  claims.push({
    ok: undoOk,
    signature: undoOk ? signature('62', 'undo') : '62.undo-missing',
    examined: undoEvidence,
  });
  if (!undoOk) {
    // Without a working Undo the re-add scene cannot be set up; the remaining claim could not be measured
    // (no vacuous PASS).
    claims.push(
      fail('62.readd-lost-notes', { stage: 'undo-failed', reason: 're-add scene unavailable' }),
    );
    return claims;
  }

  // Second removal -> re-add the same file.
  const again = await removeCard(page, cardId);
  if (!again.ok) {
    claims.push(fail('62.readd-lost-notes', { stage: 'remove-again', again }));
    return claims;
  }
  let readd;
  if (typeof options.addWithDialog === 'function') {
    readd = await options.addWithDialog();
  } else {
    readd = await defaultReadd(page, cardId);
  }
  if (readd.ok !== true) {
    // A SETUP failure of the Add control/Open dialog is not a product red; `62.readd-lost-notes` is given
    // only if data was really lost after a completed add.
    if (readd.reason === 'dialog' || readd.reason === 'bad-dialog-args') {
      claims.push(fail('error:dialog', { stage: 'open-dialog', readd }));
    } else if (readd.reason === 'add-control-missing' || readd.reason === 'add-not-hit-testable') {
      claims.push(fail('error:selector', { stage: 'add-control', readd }));
    } else {
      claims.push(fail('62.readd-lost-notes', { stage: 'readd', readd }));
    }
    return claims;
  }
  // The app may open the added book in the reader or stay in the library; wait for both.
  const visibleAgain = await waitTrue(
    page,
    async () => {
      const reader = await readReader(page).catch(() => null);
      if (isReaderState(reader)) return true;
      const library = await readLibrary(page).catch(() => null);
      return library !== null && library.cards.some((entry) => entry.id === cardId);
    },
    30_000,
  );
  if (!visibleAgain) {
    claims.push(fail('62.readd-lost-notes', { stage: 'readd-not-visible', readd }));
    return claims;
  }
  const current = await readReader(page).catch(() => null);
  const inReader = isReaderState(current);
  if (inReader) {
    const back = await backToLibrary(page, h);
    if (!back.ok) {
      claims.push(fail('62.readd-lost-notes', { stage: 'readd-back-to-library', back }));
      return claims;
    }
  }
  const libraryAfter = await readLibrary(page);
  const cardBack = libraryAfter.cards.some((entry) => entry.id === cardId);
  if (!cardBack) {
    claims.push(
      fail('62.readd-lost-notes', { stage: 'card-missing-after-readd', library: libraryAfter }),
    );
    return claims;
  }
  const open = await openBookCard(page, cardId);
  if (!open.ok) {
    claims.push(fail('62.readd-lost-notes', { stage: 'reopen', open }));
    return claims;
  }
  // No fixed sleep -- page + marker + STORE rows are awaited with a predicate (<= 3 s, 100 ms polling).
  const restored = await waitForValue(
    page,
    async () => {
      const reader = await readReader(page).catch(() => null);
      const data = await readStoredData(page, cardId).catch(() => null);
      return { reader, data };
    },
    (value) => {
      const reader = value?.reader;
      const data = value?.data;
      if (!isReaderState(reader) || pageNumberOf(reader) !== expected.pageNo) return false;
      // The product's page marker does not carry the note TEXT (`aria-label` = "Sayfa notu – aç"); the text is
      // verified by clicking the marker and reading it from the box (below). So the wait criterion is the
      // marker's PRESENCE (a text search produced a false red).
      if ((reader.markers ?? []).length === 0) return false;
      if (progressPageOf(data) !== expected.pageNo) return false;
      return matchingNotes(data, NOTE_TEXT).some((entry) => expected.noteIds.includes(entry.id));
    },
    3000,
    100,
  );
  const reader = (restored?.reader ?? (await readReader(page))) || {};
  const storedData = restored?.data ?? null;
  const pageNow = pageNumberOf(reader);
  const pageOk = pageNow === expected.pageNo;
  const marker = (reader.markers ?? [])[0] ?? null;
  let noteText = null;
  if (marker !== null) {
    // Secondary evidence: real click on the marker, read the text from the box.
    // In continuous mode the markers of several pages are in the DOM (including notes on other pages from
    // earlier steps); the marker of the page of the note set up in the re-added book is chosen, otherwise it
    // falls back to the generic selector.
    const pageMarkerSelector = `[data-bs-page-note-marker][data-bs-page-note-page="${expected.pageNo}"]`;
    const hasPageMarker = (await page.locator(pageMarkerSelector).count()) > 0;
    const markerClick = await realClick(
      page,
      hasPageMarker ? pageMarkerSelector : NOTE_MARKER_SELECTOR,
    );
    if (
      markerClick.ok &&
      (await waitTrue(page, async () => (await noteBoxState(page)).open, 1500))
    ) {
      noteText = (await noteBoxState(page)).text;
      await closeNoteBox(page);
    }
  }
  const noteOk = noteText === NOTE_TEXT;
  const storedPageOk = progressPageOf(storedData) === expected.pageNo;
  const storedNotes = matchingNotes(storedData, NOTE_TEXT);
  const storedIds = storedNotes.map((entry) => entry.id);
  const sameRows = storedNotes.some((entry) => expected.noteIds.includes(entry.id));
  const storedOk = storedPageOk && sameRows;
  const readdOk = cardBack && pageOk && noteOk && storedOk;
  claims.push({
    ok: readdOk,
    signature: readdOk ? signature('62', 'readd') : '62.readd-lost-notes',
    examined: {
      readd,
      cardBack,
      expectedPage: expected.pageNo,
      page: pageNow,
      pageOk,
      markers: (reader.markers ?? []).map((entry) => entry.text),
      markerFound: marker !== null,
      noteText,
      noteOk,
      bookId: reader.bookId,
      ipc: {
        available: storedData?.available === true,
        progressPage: progressPageOf(storedData),
        storedPageOk,
        noteIdsBefore: expected.noteIds,
        noteIdsAfter: storedIds,
        sameRows,
        annotations: pageNotesOf(storedData).length,
      },
      storedOk,
    },
  });
  if (readdOk) {
    const back = await backToLibrary(page, h);
    if (!back.ok) claims.push(fail(signature('62', 'leaves'), { back }));
  }
  return claims;
}

/** Fixture path: real click on the "Add books" control; waits for the card to come back. */
async function defaultReadd(page, cardId) {
  const add = await pickVisible(page, LIB_ADD);
  if (add === null) return { ok: false, reason: 'add-control-missing' };
  const point = centerOf(add.box);
  const hit = await hitAt(page, point, LIB_ADD_SELECTOR);
  if (!hit) return { ok: false, reason: 'add-not-hit-testable', point };
  await page.mouse.click(point.x, point.y);
  const returned = await waitTrue(
    page,
    async () => {
      const library = await readLibrary(page).catch(() => null);
      return library !== null && library.cards.some((entry) => entry.id === cardId);
    },
    6000,
  );
  return { ok: returned, method: 'fixture-add' };
}

/**
 * All step 62 claims. The order preserves the target signature on the old exe: FIRST the removal item
 * in the card menu (`62.no-remove-item`). If the item is absent the long scene is not set up (the
 * old-exe negative control returns quickly with the right signature); if present, note/progress are set
 * up and the remove -> Undo -> re-add chain is measured.
 * @param {import('playwright-core').Page} page
 * @param {{ waitLibraryReady?: Function, backToLibrary?: Function, shot?: Function } | undefined} h
 * @param {{ pid?: number | null, files?: string[], addWithDialog?: Function }} [options]
 */
export async function assert62(page, h, options = {}) {
  const claims = [];
  try {
    const ready = await waitLibrary(page, h, 10_000);
    if (!ready) {
      claims.push(fail(signature('62', 'precondition'), { reason: 'library-not-ready' }));
      return finish(claims);
    }
    const library = await readLibrary(page);
    const card = library.cards[0] ?? null;
    if (card === null || typeof card.id !== 'string' || card.id === '') {
      claims.push(fail(signature('62', 'precondition'), { reason: 'no-card', library }));
      return finish(claims);
    }
    const cardId = card.id;

    // 1) Removal item in the card menu (the red on the old exe).
    const menu = await openCardMenu(page, cardId);
    const menuState = menu.ok ? await readMenu(page) : { open: false, items: [], remove: null };
    await closeMenu(page).catch(() => undefined);
    // If the menu COULD NOT BE OPENED, that is a selector/setup error (`error:selector`), NOT a product red.
    // `62.no-remove-item` is given only when the menu really opened and the item was not found.
    if (!menu.ok) {
      claims.push(
        fail('error:selector', {
          stage: 'card-menu-open',
          reason: menu.reason ?? 'menu-not-open',
          cardId,
          menu,
        }),
      );
      return finish(claims);
    }
    const removeItemOk = menuState.remove !== null;
    claims.push({
      ok: removeItemOk,
      signature: removeItemOk ? signature('62', 'remove-item') : '62.no-remove-item',
      examined: {
        cardId,
        menuOpened: true,
        items: menuState.items,
        remove: menuState.remove,
        pattern: CARD_REMOVE_PATTERN.source,
      },
    });
    if (!removeItemOk) return finish(claims);

    // 2) Note + progress scene (a setup failure is NOT a PRODUCT red).
    // A raw path is no longer accepted from the renderer: in an `--ipc-add` run, re-adding goes through a
    // test hook (`test_register_book` -> `open_picked_path` + grant) that passes the same Rust path gate,
    // instead of the Open dialog.
    const useIpc = options.ipcAdd === true && Array.isArray(options.files);
    const useDialog =
      !useIpc && Number.isInteger(options.pid) && options.pid > 0 && Array.isArray(options.files);
    const file = useDialog || useIpc ? fileForCard(card, options) : null;
    if ((useDialog || useIpc) && file === null) {
      claims.push(
        fail(signature('62', 'precondition'), {
          reason: 'no-corpus-file-for-card',
          card,
          files: Array.isArray(options.files) ? options.files.length : 0,
        }),
      );
      return finish(claims);
    }
    const setup = await setupNoteAndProgress(page, h, cardId);
    if (!setup.ok) {
      claims.push(fail(signature('62', 'precondition'), setup));
      return finish(claims);
    }

    const sceneOptions = useIpc
      ? { addWithDialog: () => addFileViaIpc(page, file) }
      : useDialog
        ? { addWithDialog: () => addFileViaDialog(page, options.pid, file) }
        : {};
    claims.push(...(await claimRemoveUndoReadd(page, h, cardId, setup, sceneOptions)));
    return finish(claims);
  } catch (error) {
    claims.push(errorClaim(error));
    return finish(claims);
  }
}

/**
 * Corpus file from the card title. Synthetic titles come in two forms: the old
 * "Smoke Book NN" and the new file-name title "smoke-25" (the body of `smoke-25.pdf`);
 * both capture the number. If there is no match a single file is assumed.
 */
export function fileForCard(card, options) {
  const files = Array.isArray(options.files) ? options.files : [];
  const match = /smoke[-\s]*(?:book[-\s]*)?(\d+)/i.exec(card.title ?? '');
  if (match !== null) {
    const index = Number(match[1]) - 1;
    if (Number.isInteger(index) && index >= 0 && typeof files[index] === 'string') {
      return files[index];
    }
  }
  return files.length === 1 ? files[0] : null;
}

/**
 * Re-adding via IPC (exe, `--ipc-add`): the path gate on the Rust side + a single-use grant. The book is
 * added; the library list is refreshed (so the card comes back). There is no native Open dialog
 * automation.
 */
async function addFileViaIpc(page, file) {
  if (typeof file !== 'string' || file === '') return { ok: false, reason: 'bad-dialog-args' };
  try {
    const grant = await ipcInvoke(page, 'test_register_book', { path: file });
    await ipcInvoke(page, 'open_picked_path', { grant });
    await refreshLibrary(page);
    return { ok: true, method: 'ipc' };
  } catch (error) {
    return {
      ok: false,
      reason: 'readd',
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

/** Re-adding with the Open dialog (exe): the driver starts FIRST, then "Add books" is really clicked. */
async function addFileViaDialog(page, pid, file) {
  if (!Number.isInteger(pid) || pid <= 0 || typeof file !== 'string' || file === '') {
    return { ok: false, reason: 'bad-dialog-args' };
  }
  const driver = startDialogDriver(dialogScript(), pid, file);
  const add = await pickVisible(page, LIB_ADD);
  if (add === null) {
    await driver;
    return { ok: false, reason: 'add-control-missing' };
  }
  const point = centerOf(add.box);
  const hit = await hitAt(page, point, LIB_ADD_SELECTOR);
  if (!hit) {
    await driver;
    return { ok: false, reason: 'add-not-hit-testable', point };
  }
  await page.mouse.click(point.x, point.y);
  const outcome = await driver;
  if (outcome.code !== 0 || outcome.out !== 'OK') {
    return { ok: false, reason: 'dialog', outcome };
  }
  return { ok: true, method: 'dialog', outcome };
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
  id: '62',
  name: NAME,
  requires: { data: 'seeded', screen: 'library' },
  leaves: { screen: 'library' },
  needs: 'exe',
  phase: 'U',
  since: 'U2',
  fixture: 'fixtures/u/62-remove.html',
  async run(ctx) {
    const { page, h } = ctx;
    const pid = typeof ctx.session?.pid === 'number' ? ctx.session.pid : null;
    const files = Array.isArray(ctx.corpus?.files) ? ctx.corpus.files : [];
    let result;
    try {
      result = await assert62(page, h, { pid, files, ipcAdd: ctx.ipcAdd === true });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result = { ok: false, signature: 'error:claim', examined: { error: message }, claims: [] };
    }
    const shot = h && typeof h.shot === 'function' ? await h.shot(page, '62-remove-undo') : null;
    return stepResult('62', NAME, result.ok, {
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
