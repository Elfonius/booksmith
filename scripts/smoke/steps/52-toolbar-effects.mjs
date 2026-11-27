// Step 52: every reader toolbar control produces a VISIBLE, control-specific result on a real click.
// Note without a selection opens the page-note box, Highlight without a selection shows an inline hint,
// a triple-click selection plus Highlight paints rectangle(s) covering the selection, Save shows a
// "saved" toast, Cancel closes without saving, and the page-note lifecycle (create -> marker -> navigate
// -> edit -> re-read -> delete) works.
// The claims are collected in the pure function `assert52(page, h)`; each claim returns
// `{ ok, signature, examined }`.
// Positive control: `fixtures/u/52-toolbar.html` + `u-controls.test.mjs`.
// Negative control: on the old exe the first claim, `52.note-inert`, FAILs.
//
// CANONICAL PAGE-NOTE CONTRACT (the product implements it; the fixture implements the same thing):
//   page-note box  : [data-bs-page-note-box] (role=dialog) + text field (textarea or
//                    [data-bs-note-text]); Save [data-bs-note-save], Cancel [data-bs-note-cancel],
//                    Delete [data-bs-note-delete]. Delete asks for NO confirmation: the note
//                    disappears immediately and a call to window.__bsPageNoteUndo brings it back
//                    (the [Undo] toast calls this hook); no confirm button is awaited.
//                    Save may be disabled on an empty note; the reason must be a visible
//                    `aria-describedby` target ("no dead control without a hint").
//   page marker    : [data-bs-page-note-marker] (visible on the page, opens the box when clicked).
//   toast          : .bs-toast / [data-bs-toast], text "saved" / "kaydedildi".
//   hint           : the visible element the Highlight button binds with aria-describedby
//                    (canonical target; old forms are scanned only to detect a "stale hint").
//   highlight rect : .bs-highlight-layer .bs-highlight (also [data-bs-highlight-id]).
// OLD FORMS (compatibility, canonical first): box [data-bs-page-note], .bs-rd-pagenote, .bs-rd-note;
// text .bs-rd-note-input; marker .bs-rd-pagemark, .bs-rd-note-marker. The old two-step confirm
// selector still lives in `_u-selectors.mjs` for backward compatibility, but no claim waits for it.
// Input is real: page.mouse / page.keyboard; no DOM .click(). The selection is narrowed with a real click.
import { centerOf, intersectionArea } from './_u-helpers.mjs';
import { realClick, sleep, waitForValue, waitTrue } from './_u-page.mjs';
import {
  HIGHLIGHT_BUTTON as HIGHLIGHT_BUTTON_SELECTOR,
  HIGHLIGHT_RECTS,
  HINT,
  NOTE_BUTTON as NOTE_BUTTON_SELECTOR,
  NOTE_BUTTON_PATTERNS,
  NOTE_BUTTONS,
  PAGE_NOTE_BOX,
  PAGE_NOTE_FIELD,
  PAGE_NOTE_FIELD_HIT,
  PAGE_NOTE_MARKER,
  PAGE_NOTE_OPEN,
  TOAST,
  join,
} from './_u-selectors.mjs';
import { defineStep } from '../registry.mjs';
import { stepResult } from '../result.mjs';

const NAME =
  'reader toolbar: every control has a visible effect; page notes and selection highlight work';
/** The SINGLE selector contract (`_u-selectors.mjs`); all concepts are derived from here. */
const NOTE_BUTTON = NOTE_BUTTON_SELECTOR;
const HIGHLIGHT_BUTTON = HIGHLIGHT_BUTTON_SELECTOR;
const BOX_SELECTORS = PAGE_NOTE_BOX;
const MARKER_SELECTORS = PAGE_NOTE_MARKER;
const MARKER = join(MARKER_SELECTORS);
const BUTTON_ATTRS = NOTE_BUTTONS;
const BUTTON_NAMES = NOTE_BUTTON_PATTERNS;
const FIELD_HIT_SELECTOR = join(PAGE_NOTE_FIELD_HIT);
const TOAST_SELECTOR = join(TOAST);
const HINT_SELECTOR = join(HINT);
const CONTROLS = [
  { id: 'search', selector: '[data-act="search"]' },
  { id: 'highlight', selector: HIGHLIGHT_BUTTON },
  { id: 'note', selector: NOTE_BUTTON },
  { id: 'look', selector: '[data-act="look"]' },
  { id: 'full', selector: '[data-act="full"]' },
];

/** Exported set whose selector identity the tests check (all references to `_u-selectors.mjs`). */
export const STEP52_SELECTORS = Object.freeze({
  box: BOX_SELECTORS,
  open: PAGE_NOTE_OPEN,
  field: PAGE_NOTE_FIELD,
  fieldHit: PAGE_NOTE_FIELD_HIT,
  fieldHitSelector: FIELD_HIT_SELECTOR,
  marker: MARKER_SELECTORS,
  buttons: BUTTON_ATTRS,
  toast: TOAST_SELECTOR,
  hint: HINT_SELECTOR,
  noteButton: NOTE_BUTTON,
  highlightButton: HIGHLIGHT_BUTTON,
});

/**
 * Stale diagnostic keys that are cleared while waiting for the reader's FRESH render after
 * navigation (same set as `STALE_KEYS` in `helpers.mjs`). Back is a `pushState`/`popstate`
 * navigation within the same document (App.tsx): reader cleanup does NOT delete `data-bs-page`,
 * so a stale value could be mistaken for "page rendered" and the wait would end too early.
 */
const STALE_READER_KEYS = Object.freeze([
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
]);

const fail = (claimSignature, examined) => ({ ok: false, signature: claimSignature, examined });
const errorClaim = (error) => {
  const message = error instanceof Error ? error.message : String(error);
  const type = /timeout|timed out/i.test(message) ? 'timeout' : 'claim';
  return { ok: false, signature: `error:${type}`, examined: { error: message } };
};

/** State of the page-note box: ordered selection (canonical first), visibility, text, button states.
 *  Save may be DISABLED on an empty note; the reason is then a visible `aria-describedby`
 *  target (`saveReason`) -- a "dead but hintless" button is still a finding. */
async function noteBoxState(page) {
  return page.evaluate(
    ({ boxSelectors, fieldSelectors, buttonAttrs, buttonNames }) => {
      const visible = (el) => {
        if (!el || !el.getBoundingClientRect) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        return style.visibility !== 'hidden' && style.display !== 'none';
      };
      const enabled = (el) =>
        el !== null &&
        visible(el) &&
        el.disabled !== true &&
        el.getAttribute('aria-disabled') !== 'true';
      const nameOf = (el) =>
        (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || '').trim();
      const pick = (selectors, root) => {
        for (const selector of selectors) {
          const el = (root ?? document).querySelector(selector);
          if (el !== null) return { el, selector };
        }
        return null;
      };
      const found = pick(boxSelectors, null);
      if (found === null) return { present: false, open: false, boxSelector: null };
      const box = found.el;
      const fieldFound = pick(fieldSelectors, box);
      const field = fieldFound === null ? null : fieldFound.el;
      const findButton = (kind) => {
        for (const attr of buttonAttrs[kind]) {
          const el = box.querySelector(attr);
          if (el !== null) return el;
        }
        return (
          Array.from(box.querySelectorAll('button')).find((el) =>
            buttonNames[kind].test(nameOf(el)),
          ) ?? null
        );
      };
      const button = (kind) => enabled(findButton(kind));
      const saveEl = findButton('save');
      const saveReason = (() => {
        if (saveEl === null) return null;
        const ids = (saveEl.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
        for (const id of ids) {
          const el = document.getElementById(id);
          if (el !== null && visible(el) && (el.textContent ?? '').trim() !== '') {
            return (el.textContent ?? '').trim();
          }
        }
        return null;
      })();
      return {
        present: true,
        open: visible(box),
        boxSelector: found.selector,
        fieldSelector: fieldFound === null ? null : fieldFound.selector,
        hasField: field !== null && visible(field),
        text: field !== null && 'value' in field ? field.value : null,
        save: button('save'),
        savePresent: saveEl !== null && visible(saveEl),
        saveDisabled:
          saveEl !== null &&
          (saveEl.disabled === true || saveEl.getAttribute('aria-disabled') === 'true'),
        saveReason,
        cancel: button('cancel'),
        delete: button('delete'),
        confirm: button('confirm'),
      };
    },
    {
      boxSelectors: BOX_SELECTORS,
      fieldSelectors: PAGE_NOTE_FIELD,
      buttonAttrs: BUTTON_ATTRS,
      buttonNames: BUTTON_NAMES,
    },
  );
}

const noteBoxOpen = async (page) => (await noteBoxState(page)).open === true;

/** Opens the page-note box with a real click on the Note button if it is not already open. */
async function ensureNoteBoxOpen(page) {
  const state = await noteBoxState(page);
  if (state.open) return { ok: true, already: true };
  const click = await realClick(page, NOTE_BUTTON);
  const opened = click.ok && (await waitTrue(page, () => noteBoxOpen(page), 1500));
  return { ok: opened, already: false, click };
}

/** Closes the box with Cancel (or Esc if absent) and verifies it closed. */
async function closeNoteBox(page) {
  if (!(await noteBoxOpen(page))) return true;
  const cancel = await clickNoteButton(page, 'cancel');
  if (cancel.ok && (await waitTrue(page, async () => !(await noteBoxOpen(page)), 1200)))
    return true;
  await page.keyboard.press('Escape');
  return waitTrue(page, async () => !(await noteBoxOpen(page)), 800);
}

/**
 * Rect of a button in the box (save/cancel/delete/confirm); the button must be ENABLED, visible and
 * reachable by itself at the central hit-test. Otherwise `{ rect: null, reason }`.
 */
async function noteButtonRect(page, kind) {
  return page.evaluate(
    ({ boxSelectors, buttonAttrs, nameSource, nameFlags, wanted }) => {
      const visible = (el) => {
        if (!el || !el.getBoundingClientRect) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        return style.visibility !== 'hidden' && style.display !== 'none';
      };
      const enabled = (el) =>
        el !== null &&
        visible(el) &&
        el.disabled !== true &&
        el.getAttribute('aria-disabled') !== 'true';
      const nameOf = (el) =>
        (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || '').trim();
      const pick = (selectors, root) => {
        for (const selector of selectors) {
          const el = (root ?? document).querySelector(selector);
          if (el !== null) return el;
        }
        return null;
      };
      const box = pick(boxSelectors, null);
      if (box === null) return { rect: null, reason: 'box-missing' };
      const pattern = new RegExp(nameSource, nameFlags);
      let el = null;
      for (const attr of buttonAttrs[wanted]) {
        const candidate = box.querySelector(attr);
        if (enabled(candidate)) {
          el = candidate;
          break;
        }
      }
      if (el === null) {
        el =
          Array.from(box.querySelectorAll('button, [role="button"]')).find(
            (node) => enabled(node) && pattern.test(nameOf(node)),
          ) ?? null;
      }
      if (el === null) return { rect: null, reason: 'missing-or-disabled' };
      const rect = el.getBoundingClientRect();
      const point = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      const hit = document.elementFromPoint(point.x, point.y);
      const hitControl = hit === null ? null : hit.closest('button, [role="button"]');
      return {
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        reason: hitControl === el ? null : 'not-hit-testable',
        hitTestable: hitControl === el,
        name: nameOf(el),
      };
    },
    {
      boxSelectors: BOX_SELECTORS,
      buttonAttrs: BUTTON_ATTRS,
      nameSource: BUTTON_NAMES[kind].source,
      nameFlags: BUTTON_NAMES[kind].flags,
      wanted: kind,
    },
  );
}

async function clickNoteButton(page, kind) {
  const found = await noteButtonRect(page, kind);
  if (found.rect === null || found.hitTestable !== true) {
    return { ok: false, reason: found.reason ?? 'missing' };
  }
  const point = centerOf(found.rect);
  await page.mouse.click(point.x, point.y);
  return { ok: true, point };
}

/** Visible page-note markers (canonical + old forms). */
async function markerState(page) {
  return page.evaluate((markerSel) => {
    const visible = (el) => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const style = getComputedStyle(el);
      return style.visibility !== 'hidden' && style.display !== 'none';
    };
    const markers = Array.from(document.querySelectorAll(markerSel)).filter(visible);
    return {
      count: markers.length,
      rects: markers.map((el) => {
        const rect = el.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      }),
    };
  }, MARKER);
}

/** Toast state (text of the visible .bs-toast / [data-bs-toast]). */
async function toastState(page) {
  return page.evaluate((toastSelector) => {
    const visible = (el) => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      const style = getComputedStyle(el);
      return style.visibility !== 'hidden' && style.display !== 'none';
    };
    const node = Array.from(document.querySelectorAll(toastSelector)).find(visible);
    return { visible: !!node, text: node ? node.textContent.trim() : null };
  }, TOAST_SELECTOR);
}

/**
 * Highlight hint: the canonical path is the aria-describedby target. `hint` is filled only if the
 * described-by target is visible and has text; `staleHint` is any hint visible BEFORE the click.
 */
async function hintState(page) {
  return page.evaluate(
    ({ highlightSel, hintSelector }) => {
      const visible = (el) => {
        if (!el || !el.getBoundingClientRect) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        return style.visibility !== 'hidden' && style.display !== 'none';
      };
      const button = document.querySelector(highlightSel);
      if (!button)
        return { button: false, hint: null, staleHint: null, describedBy: [], source: null };
      const name = (button.getAttribute('aria-label') || button.getAttribute('title') || '').trim();
      const ids = (button.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
      const described = ids
        .map((id) => document.getElementById(id))
        .filter((el) => el !== null)
        .filter((el) => visible(el) && (el.textContent ?? '').trim() !== '');
      const legacy = Array.from(document.querySelectorAll(hintSelector)).filter(
        (el) => visible(el) && (el.textContent ?? '').trim() !== '',
      );
      const chosen = described[0] ?? legacy[0] ?? null;
      let distance = null;
      if (chosen !== null) {
        const br = button.getBoundingClientRect();
        const hr = chosen.getBoundingClientRect();
        const dx = Math.max(0, br.x - (hr.x + hr.width), hr.x - (br.x + br.width));
        const dy = Math.max(0, br.y - (hr.y + hr.height), hr.y - (br.y + br.height));
        distance = Math.round(Math.hypot(dx, dy));
      }
      const text = chosen === null ? null : (chosen.textContent ?? '').trim();
      return {
        button: true,
        name,
        describedBy: ids,
        describedVisible: described.length > 0,
        hint: described.length > 0 ? (described[0].textContent ?? '').trim() : null,
        staleHint: text,
        source: described.length > 0 ? 'describedby' : chosen !== null ? 'legacy' : null,
        distance,
        distinct: text !== null && text.toLowerCase() !== name.toLowerCase(),
      };
    },
    { highlightSel: HIGHLIGHT_BUTTON, hintSelector: HINT_SELECTOR },
  );
}

/** Narrows the selection with a REAL click and waits until the narrowing is observed. */
async function collapseSelection(page) {
  const point = await page.evaluate(() => {
    const view = document.querySelector('.bs-rd-view');
    if (view === null) return null;
    const rect = view.getBoundingClientRect();
    return { x: rect.x + rect.width - 6, y: rect.y + 6 };
  });
  let method = 'click';
  if (point === null || point.x <= 0 || point.y <= 0) {
    method = 'dom';
    await page.evaluate(() => window.getSelection()?.removeAllRanges());
  } else {
    await page.mouse.click(point.x, point.y);
  }
  const collapsed = await waitTrue(
    page,
    () =>
      page.evaluate(() => {
        const selection = window.getSelection();
        return selection === null || selection.rangeCount === 0 || selection.isCollapsed;
      }),
    1200,
  );
  return { collapsed, method, point };
}

/** Selection text and line rects (as boxes). */
async function selectionState(page) {
  return page.evaluate(() => {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return { text: '', rects: [] };
    const range = selection.getRangeAt(0);
    const rects = Array.from(range.getClientRects())
      .filter((rect) => rect.width > 0 && rect.height > 0)
      .map((rect) => ({ x: rect.x, y: rect.y, w: rect.width, h: rect.height }));
    return { text: selection.toString(), rects };
  });
}

/** Painted highlight rects: boxes, ids and rects (ids distinguish the new rects). */
async function highlightRectState(page) {
  return page.evaluate((rectSelector) => {
    const nodes = Array.from(document.querySelectorAll(rectSelector));
    return {
      count: nodes.length,
      ids: nodes.map((el) => el.getAttribute('data-bs-highlight-id')),
      rects: nodes.map((el) => {
        const rect = el.getBoundingClientRect();
        return { x: rect.x, y: rect.y, w: rect.width, h: rect.height };
      }),
    };
  }, HIGHLIGHT_RECTS);
}

/** Fraction (0..1) of a selection rect covered by the highlight rects. */
function coverageOf(rect, highlightRects) {
  const area = rect.w * rect.h;
  if (area <= 0) return 1;
  let covered = 0;
  for (const hl of highlightRects) covered += intersectionArea(rect, hl);
  return Math.min(1, covered / area);
}

/** Box of the box's text field; null if not visible. */
async function fieldRect(page) {
  return page.evaluate(
    ({ boxSelectors, fieldSelectors }) => {
      const visible = (el) => {
        if (!el || !el.getBoundingClientRect) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        return style.visibility !== 'hidden' && style.display !== 'none';
      };
      const pick = (selectors, root) => {
        for (const selector of selectors) {
          const el = (root ?? document).querySelector(selector);
          if (el !== null) return el;
        }
        return null;
      };
      const box = pick(boxSelectors, null);
      if (box === null) return null;
      const field = pick(fieldSelectors, box);
      if (!field || !visible(field)) return null;
      const rect = field.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    },
    { boxSelectors: BOX_SELECTORS, fieldSelectors: PAGE_NOTE_FIELD },
  );
}

/** Real click on the text field + Ctrl+A + real keyboard; the field must be hit-testable.
 *  The hit-test set is `PAGE_NOTE_FIELD_HIT`: the product's `<input class="bs-rd-note-input">` has no
 *  `type` attribute, so if a plain `input` were not covered, reusing the existing field would give a
 *  false red. */
async function typeIntoField(page, text) {
  const rect = await fieldRect(page);
  if (rect === null) return { ok: false, reason: 'field-missing' };
  const point = centerOf(rect);
  const hit = await page.evaluate(
    ({ x, y, hitSelector }) => !!document.elementFromPoint(x, y)?.closest(hitSelector),
    { ...point, hitSelector: FIELD_HIT_SELECTOR },
  );
  if (!hit) return { ok: false, reason: 'field-not-hit-testable' };
  await page.mouse.click(point.x, point.y);
  await page.keyboard.press('Control+a');
  await page.keyboard.type(text);
  return { ok: true, point };
}

async function pageNumber(page) {
  return page.evaluate(
    () =>
      document.documentElement.dataset.bsPage ??
      document.querySelector('[data-bs-page-total]')?.textContent?.trim() ??
      null,
  );
}

/** Goes to the target page via the page box (real click + real keyboard) and verifies `data-bs-page`. */
async function jumpToPage(page, target) {
  const clicked = await realClick(page, '.bs-rd-pgin');
  if (!clicked.ok) return false;
  await page.keyboard.press('Control+a');
  await page.keyboard.type(String(target));
  await page.keyboard.press('Enter');
  return waitTrue(page, async () => (await pageNumber(page)) === String(target), 2500);
}

/** Note without a selection -> page-note box opens; the claim closes the box and verifies it closed. */
async function claimNoteInert(page) {
  const before = await noteBoxState(page);
  if (before.open) {
    const closed = await closeNoteBox(page);
    if (!closed) {
      return fail('52.note-inert', { reason: 'pre-open box could not be closed', before });
    }
  }
  const afterClose = await noteBoxState(page);
  if (afterClose.open) {
    return fail('52.note-inert', { reason: 'box still open before the click', afterClose });
  }
  const collapse = await collapseSelection(page);
  if (!collapse.collapsed) {
    return fail('52.note-inert', { reason: 'selection did not collapse', collapse });
  }
  const click = await realClick(page, NOTE_BUTTON);
  const opened = click.ok && (await waitTrue(page, () => noteBoxOpen(page), 1500));
  const box = await noteBoxState(page);
  const closedAfter = opened ? await closeNoteBox(page) : false;
  const stillOpen = await noteBoxOpen(page);
  const ok = opened && box.open && box.hasField && closedAfter && !stillOpen;
  return {
    ok,
    signature: '52.note-inert',
    examined: {
      collapse,
      click,
      opened,
      box: { open: box.open, hasField: box.hasField },
      closedAfter,
      stillOpen,
    },
  };
}

/** Highlight without a selection -> visible inline hint next to the button; a stale/unbound hint FAILs. */
async function claimHighlightHint(page) {
  const collapse = await collapseSelection(page);
  await closeNoteBox(page);
  const before = await hintState(page);
  if (before.staleHint !== null) {
    return fail('52.highlight-no-hint', { reason: 'stale hint before the click', before });
  }
  const click = await realClick(page, HIGHLIGHT_BUTTON);
  const state = await waitForValue(
    page,
    () => hintState(page),
    (value) => value.hint !== null && value.hint !== undefined,
    1500,
  );
  const ok =
    click.ok &&
    collapse.collapsed &&
    before.staleHint === null &&
    before.describedVisible !== true &&
    state.hint !== null &&
    state.source === 'describedby' &&
    state.describedVisible === true &&
    state.distinct === true &&
    state.describedBy.length > 0 &&
    state.distance !== null &&
    state.distance <= 160;
  return {
    ok,
    signature: '52.highlight-no-hint',
    examined: { collapse, before, click, after: state },
  };
}

/** Save and Cancel are visible in the note box. Save may be disabled on an empty note;
 *  the REASON must then be visible and bound with `aria-describedby`.
 *  The point of the claim is not "always enabled" but "no dead control without a hint". */
async function claimNoteBoxHasSaveCancel(page) {
  const opened = await ensureNoteBoxOpen(page);
  if (!opened.ok) return fail('52.note-box-no-save', { opened });
  const box = await noteBoxState(page);
  const save = box.save === true ? await noteButtonRect(page, 'save') : null;
  const cancel = await noteButtonRect(page, 'cancel');
  const saveOk =
    box.save === true
      ? save !== null && save.hitTestable === true
      : box.savePresent === true &&
        box.saveDisabled === true &&
        typeof box.saveReason === 'string' &&
        box.saveReason !== '';
  const ok = box.open && saveOk && box.cancel === true && cancel.hitTestable === true;
  return {
    ok,
    signature: '52.note-box-no-save',
    examined: {
      box: {
        open: box.open,
        save: box.save,
        savePresent: box.savePresent,
        saveDisabled: box.saveDisabled,
        saveReason: box.saveReason,
        cancel: box.cancel,
      },
      save:
        save === null
          ? null
          : { hitTestable: save.hitTestable === true, reason: save.reason ?? null },
      cancel: { hitTestable: cancel.hitTestable === true, reason: cancel.reason ?? null },
    },
  };
}

/** Save -> "saved" toast and the box closes. */
async function claimSaveShowsToast(page) {
  await closeNoteBox(page);
  const opened = await ensureNoteBoxOpen(page);
  if (!opened.ok) return fail('52.save-toast', { opened });
  const typed = await typeIntoField(page, 'u52 saved note');
  if (!typed.ok) return fail('52.save-toast', { typed });
  const save = await clickNoteButton(page, 'save');
  const closed = save.ok && (await waitTrue(page, async () => !(await noteBoxOpen(page)), 1500));
  const toast = await waitForValue(
    page,
    () => toastState(page),
    (value) => value.visible && /saved|kaydedildi/i.test(value.text ?? ''),
    2000,
  );
  const ok = closed && toast.visible && /saved|kaydedildi/i.test(toast.text ?? '');
  return { ok, signature: '52.save-toast', examined: { save, closed, toast } };
}

/** Cancel -> box closes without saving: marker count and (if any) the existing note's text are unchanged. */
async function claimCancelDiscards(page) {
  await closeNoteBox(page);
  const before = await markerState(page);
  let textBefore = null;
  if (before.count > 0) {
    const reopen = await realClick(page, MARKER);
    if (reopen.ok && (await waitTrue(page, () => noteBoxOpen(page), 1200))) {
      textBefore = (await noteBoxState(page)).text;
      await closeNoteBox(page);
    }
  }
  const opened = await ensureNoteBoxOpen(page);
  if (!opened.ok) return fail('52.cancel-discards', { opened });
  const typed = await typeIntoField(page, 'u52 discarded note');
  if (!typed.ok) return fail('52.cancel-discards', { typed });
  const cancel = await clickNoteButton(page, 'cancel');
  const closed = cancel.ok && (await waitTrue(page, async () => !(await noteBoxOpen(page)), 1500));
  const after = await markerState(page);
  let textAfter = null;
  if (before.count > 0) {
    const reopen = await realClick(page, MARKER);
    if (reopen.ok && (await waitTrue(page, () => noteBoxOpen(page), 1200))) {
      textAfter = (await noteBoxState(page)).text;
      await closeNoteBox(page);
    }
  }
  const ok =
    closed &&
    after.count === before.count &&
    // The existing note's text must have been read BOTH times; null === null does not count as "read".
    (before.count === 0 || (textBefore !== null && textAfter !== null && textAfter === textBefore));
  return {
    ok,
    signature: '52.cancel-discards',
    examined: { before, after, textBefore, textAfter, closed, cancel },
  };
}

/**
 * Triple real click selects -> Highlight works and paints highlight rect(s) covering the selection
 * rect(s). A SINGLE-line selection yields 1 rect (the PDF text layer is line-based); so the
 * criterion is `>= 1` + the selection coverage ratio (each selection rect >= 70% covered).
 * If `targetSelector` is given, that element (e.g. a wrapped paragraph) is selected; the positive
 * control runs both cases.
 * @returns {Promise<{ ok: boolean, signature: string, examined: object }>}
 */
export async function assert52Highlight(page, targetSelector = null) {
  await collapseSelection(page);
  await closeNoteBox(page);
  await sleep(page, 120);
  const target = await page.evaluate(
    ({ selector }) => {
      const visible = (el) => {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        return style.visibility !== 'hidden' && style.display !== 'none';
      };
      let el = selector === null ? null : document.querySelector(selector);
      if (el === null) {
        const candidates = [
          ...Array.from(document.querySelectorAll('[data-bs-paragraph]')),
          ...Array.from(document.querySelectorAll('.bs-text-layer span')),
          ...Array.from(document.querySelectorAll('.bs-rd-view p')),
        ];
        // In continuous mode (the default) there are many page layers; text that is off-screen or under the
        // toolbar cannot be clicked. The first candidate in the central viewport whose topmost element is the
        // text itself is selected.
        const exposed = (node) => {
          const rect = node.getBoundingClientRect();
          const cx = rect.x + rect.width / 2;
          const cy = rect.y + rect.height / 2;
          if (cx < 4 || cy < 4 || cx > window.innerWidth - 4 || cy > window.innerHeight - 4) {
            return false;
          }
          const top = document.elementFromPoint(cx, cy);
          return top !== null && (node === top || node.contains(top) || top.contains(node));
        };
        el =
          candidates.find(
            (node) => visible(node) && node.textContent.trim().length >= 40 && exposed(node),
          ) ?? null;
      }
      if (el === null || !visible(el)) return null;
      const rect = el.getBoundingClientRect();
      return {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        text: el.textContent.trim().slice(0, 60),
      };
    },
    { selector: targetSelector },
  );
  if (target === null) {
    return fail('52.highlight-2rects', { reason: 'no selectable text', targetSelector });
  }
  const before = await highlightRectState(page);
  const point = centerOf(target);
  await page.mouse.click(point.x, point.y, { clickCount: 3 });
  const selection = await waitForValue(
    page,
    () => selectionState(page),
    (value) => value.text.length > 0,
    1500,
  );
  if (selection.text.length === 0) {
    return fail('52.highlight-2rects', { reason: 'selection did not appear', selection, target });
  }
  const enabled = await waitTrue(
    page,
    () =>
      page.evaluate((sel) => {
        const button = document.querySelector(sel);
        return !!button && !button.disabled;
      }, HIGHLIGHT_BUTTON),
    1500,
  );
  if (!enabled) {
    return fail('52.highlight-2rects', { reason: 'highlight disabled', selection, target });
  }
  // The browser (DOM) selection becomes visible before the app's selection state: once the tool takes
  // the selection from the engine it draws the `.bs-rd-sel` bubble. On a slow CI, an immediate click
  // makes Highlight fall into the 'no selection' hint (click ok, 0 rects). Wait until the app state is ready.
  const appSelection = await waitTrue(
    page,
    () => page.evaluate(() => document.querySelector('.bs-rd-sel') !== null),
    3000,
  );
  if (!appSelection) {
    return fail('52.highlight-2rects', {
      reason: 'the app never registered the selection (no selection bubble)',
      selection,
      target,
    });
  }
  const click = await realClick(page, HIGHLIGHT_BUTTON);
  const after = await waitForValue(
    page,
    () => highlightRectState(page),
    (value) => value.count - before.count >= 1,
    3500,
  );
  // Coverage is measured ONLY with the rects added by this click: if older highlights happen to lie
  // under the selection they must not inflate the coverage (by id if available, otherwise (fixture) the
  // whole after-set).
  const beforeIds = new Set(before.ids.filter((id) => id !== null));
  const newRects = after.rects.filter((rect, index) => {
    const id = after.ids[index];
    return id === null || !beforeIds.has(id);
  });
  const painted = newRects.length;
  const coverage = selection.rects.map((rect) => coverageOf(rect, newRects));
  const ok =
    click.ok && painted >= 1 && coverage.length > 0 && coverage.every((value) => value >= 0.7);
  return {
    ok,
    signature: '52.highlight-2rects',
    examined: {
      targetSelector,
      target,
      selection: { text: selection.text.slice(0, 80), rects: selection.rects.length },
      beforeCount: before.count,
      afterCount: after.count,
      painted,
      coverage: coverage.map((value) => Math.round(value * 1000) / 1000),
      click,
    },
  };
}

/** User-visible, control-specific state snapshot for a control. */
async function effectSnapshot(page, controlId) {
  return page.evaluate(
    ({ id, hintSelector, noteOpenSelectors, rectSelector }) => {
      const visible = (el) => {
        if (!el || !el.getBoundingClientRect) return false;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return false;
        const style = getComputedStyle(el);
        return style.visibility !== 'hidden' && style.display !== 'none';
      };
      const anyVisible = (selectors) =>
        selectors.some((selector) =>
          Array.from(document.querySelectorAll(selector)).some((el) => visible(el)),
        );
      const html = document.documentElement;
      const button = document.querySelector(`[data-act="${id}"]`);
      const hintButton = document.querySelector('[data-act="highlight"]');
      const hints = [];
      if (hintButton !== null) {
        const ids = (hintButton.getAttribute('aria-describedby') || '')
          .split(/\s+/)
          .filter(Boolean);
        for (const describedId of ids) {
          const el = document.getElementById(describedId);
          if (el !== null && visible(el)) hints.push(el);
        }
      }
      for (const el of document.querySelectorAll(hintSelector)) {
        if (visible(el)) hints.push(el);
      }
      return {
        url: location.href,
        fullscreen: document.fullscreenElement !== null,
        fullAttr: html.getAttribute('data-full'),
        pressed: button === null ? null : button.getAttribute('aria-pressed'),
        readingTheme: html.dataset.readingTheme ?? html.dataset.readingPreference ?? null,
        searchOpen: anyVisible(['[data-bs-search-bar]']),
        lookOpen: anyVisible(['[data-bs-look-panel]', '#bs-rd-viewpop', '.bs-opt']),
        noteOpen: anyVisible(noteOpenSelectors),
        hintVisible: hints.length > 0,
        highlights: document.querySelectorAll(rectSelector).length,
      };
    },
    {
      id: controlId,
      hintSelector: HINT_SELECTOR,
      noteOpenSelectors: PAGE_NOTE_OPEN,
      rectSelector: HIGHLIGHT_RECTS,
    },
  );
}

/** Expected control-specific effect: a generic DOM mutation does NOT COUNT as an effect. */
function effectSatisfied(id, before, after) {
  if (after === null) return false; // context loss is meaningful only for the navigation control
  switch (id) {
    case 'search':
      return after.searchOpen === true && before.searchOpen !== true;
    case 'highlight':
      return after.hintVisible === true || after.highlights > before.highlights;
    case 'note':
      return after.noteOpen === true && before.noteOpen !== true;
    case 'look':
      return after.lookOpen === true && before.lookOpen !== true;
    case 'rt':
      return after.readingTheme !== before.readingTheme;
    case 'full':
      return (
        after.fullscreen !== before.fullscreen ||
        after.fullAttr !== before.fullAttr ||
        after.pressed !== before.pressed
      );
    default:
      return false;
  }
}

/** Real-click a single control and wait up to 500 ms for its control-specific visible effect. */
async function effectOf(page, id, selector) {
  const before = await effectSnapshot(page, id);
  const click = await realClick(page, selector);
  if (!click.ok) return { effect: false, reason: 'not-clickable', before, after: null, click };
  let after = null;
  let effect = false;
  const end = Date.now() + 500;
  do {
    await sleep(page, 60);
    after = await effectSnapshot(page, id).catch(() => null);
    effect = effectSatisfied(id, before, after);
    if (effect) break;
  } while (Date.now() < end);
  return { effect, before, after, click };
}

/**
 * Waits for the FRESH render of the reader returned to via `goBack` after the Back click.
 * On same-document navigation (product) the stale `data-bs-page` is cleared; waits until the session
 * is bound and the first page is rendered (new `.bs-page` + `data-bs-page`). On a new document
 * (fixture, full load) the diagnostic keys are already fresh; nothing is cleared.
 * @returns {Promise<{ sameDocument: boolean, rendered: boolean, waited: boolean }>}
 */
async function awaitFreshReader(page, navMark) {
  const sameDocument = await page
    .evaluate((mark) => window.__bs52NavMark === mark, navMark)
    .catch(() => false);
  if (!sameDocument) return { sameDocument: false, rendered: true, waited: false };
  // React re-binds the reader after popstate; wait until the root appears.
  const mounted = await waitTrue(
    page,
    () =>
      page.evaluate(() => document.querySelector('.bs-rd-page-host') !== null).catch(() => false),
    8000,
  );
  if (!mounted) return { sameDocument: true, rendered: false, waited: true };
  // Atomic gate: if rendering is ALREADY done (canvas present) do not touch anything; otherwise clear
  // the stale keys. A render block cannot slip in between the two steps (single page task).
  const pre = await page.evaluate((keys) => {
    const host = document.querySelector('.bs-rd-page-host');
    const rendered = host !== null && host.querySelector('canvas') !== null;
    if (!rendered) {
      for (const key of keys) delete document.documentElement.dataset[key];
    }
    return { rendered };
  }, STALE_READER_KEYS);
  if (pre.rendered) return { sameDocument: true, rendered: true, waited: false };
  const fresh = await waitTrue(
    page,
    () =>
      page
        .evaluate(() => {
          const host = document.querySelector('.bs-rd-page-host');
          return (
            document.documentElement.dataset.bsPage !== undefined &&
            host !== null &&
            host.querySelector('canvas') !== null
          );
        })
        .catch(() => false),
    12_000,
  );
  return { sameDocument: true, rendered: fresh, waited: true };
}

/** Every toolbar control gives a user-visible, control-specific result; Back navigates + returns. */
async function claimClickHasEffect(page) {
  await collapseSelection(page);
  await closeNoteBox(page);
  const effects = [];
  for (const control of CONTROLS) {
    if (control.id === 'note') await closeNoteBox(page);
    if (control.id === 'look') await page.keyboard.press('Escape');
    effects.push({ id: control.id, ...(await effectOf(page, control.id, control.selector)) });
    if (control.id === 'search') {
      const close = await realClick(page, '[data-bs-search-close]');
      if (!close.ok) await page.keyboard.press('Escape');
    } else if (control.id === 'note') {
      await closeNoteBox(page);
    } else if (control.id === 'look') {
      await page.keyboard.press('Escape');
    } else if (control.id === 'full') {
      const full = await page
        .evaluate(() => document.fullscreenElement !== null)
        .catch(() => false);
      if (full) {
        await realClick(page, control.selector);
        const stillFull = await page
          .evaluate(() => document.fullscreenElement !== null)
          .catch(() => false);
        if (stillFull)
          await page.evaluate(() => document.exitFullscreen?.().catch(() => undefined));
      }
    }
    await sleep(page, 120);
  }
  // Back: the defined effect is navigation (URL change); context loss alone does not count as an effect.
  const urlBefore = await page.evaluate(() => location.href);
  // New document or popstate within the same document? The marker disappears on a full load.
  const navMark = `bs52-${Date.now()}`;
  await page.evaluate((mark) => {
    window.__bs52NavMark = mark;
  }, navMark);
  const backClick = await realClick(page, '[data-bs-library]');
  let navigated = false;
  const end = Date.now() + 2000;
  do {
    try {
      navigated = await page.evaluate((url) => location.href !== url, urlBefore);
    } catch {
      navigated = false;
    }
    if (navigated) break;
    await sleep(page, 100);
  } while (Date.now() < end);
  let fresh = { sameDocument: false, rendered: true, waited: false };
  if (navigated) {
    await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => null);
    fresh = await awaitFreshReader(page, navMark);
    await waitTrue(
      page,
      () => page.evaluate(() => !!document.querySelector('[data-act="search"]')).catch(() => false),
      8000,
    );
  }
  effects.push({
    id: 'back',
    effect: backClick.ok && navigated,
    click: backClick,
    after: { url: null, navigated, fresh },
  });
  const failed = effects.filter((entry) => entry.effect !== true);
  const missing = effects.filter(
    (entry) => entry.effect !== true && entry.click && entry.click.ok === false,
  );
  if (missing.length > 0) {
    return {
      ok: false,
      signature: 'error:selector',
      examined: { effects: effects.map(summary), missing },
    };
  }
  return {
    ok: failed.length === 0,
    signature: '52.click-has-effect',
    examined: { effects: effects.map(summary) },
  };
}

const summary = (entry) => ({
  id: entry.id,
  effect: entry.effect === true,
  reason: entry.click && entry.click.ok === false ? entry.click.reason : null,
  before: entry.before ? clipSnapshot(entry.before) : null,
  after: entry.after ? clipSnapshot(entry.after) : null,
});

function clipSnapshot(snapshot) {
  return {
    searchOpen: snapshot.searchOpen ?? null,
    lookOpen: snapshot.lookOpen ?? null,
    noteOpen: snapshot.noteOpen ?? null,
    hintVisible: snapshot.hintVisible ?? null,
    highlights: snapshot.highlights ?? null,
    readingTheme: snapshot.readingTheme ?? null,
    fullscreen: snapshot.fullscreen ?? null,
    fullAttr: snapshot.fullAttr ?? null,
    pressed: snapshot.pressed ?? null,
    navigated: snapshot.navigated ?? null,
    fresh: snapshot.fresh ?? null,
  };
}

/**
 * The lifecycle must test creation on a CLEAN page: if a page note remains on the current page, open
 * it from its marker and DELETE it (deletion is unconfirmed and immediate). If the page has several
 * notes, the marker opens a selection list; this step does not test deletion from that list, so a page
 * that cannot be cleaned is not silently passed -- it FAILs with an explicit reason.
 */
async function clearPageNote(page) {
  const before = await markerState(page);
  const markerClick = await realClick(page, MARKER);
  const opened = markerClick.ok && (await waitTrue(page, () => noteBoxOpen(page), 1500));
  if (!opened) {
    return { ok: false, reason: 'leftover-page-note-marker-did-not-open', markerClick, before };
  }
  const remove = await clickNoteButton(page, 'delete');
  if (!remove.ok) {
    return { ok: false, reason: 'leftover-page-note-has-no-delete-control', remove, before };
  }
  const after = await waitForValue(
    page,
    () => markerState(page),
    (value) => value.count === 0,
    2500,
  );
  return { ok: after.count === 0, before, markerClick, remove, after };
}

/**
 * Page-note lifecycle: create -> marker on the page -> change page/return -> click the marker (same
 * text) -> edit -> save (toast) -> REOPEN the marker and read the edited text -> delete (unconfirmed,
 * immediate) -> the undo hook is called and the marker comes back.
 */
async function claimPageNoteLifecycle(page) {
  const stage = { name: 'start' };
  try {
    await collapseSelection(page);
    if (!(await closeNoteBox(page))) return fail('52.page-note-lifecycle', { stage: 'start' });
    stage.name = 'fresh-page';
    // `52.save-toast` leaves a live page note. The lifecycle must test creating a NEW note (not an
    // update): first wait for the reader to render the page, return to page 1 (a page whose neighbour is
    // known) and delete the leftover note there; only then create.
    const pageReady = await waitTrue(
      page,
      () => page.evaluate(() => document.documentElement.dataset.bsPage !== undefined),
      8000,
    );
    if (!pageReady) {
      return fail('52.page-note-lifecycle', {
        stage: 'fresh-page',
        reason: 'the reader page did not render after the library round-trip',
      });
    }
    const jumped = await jumpToPage(page, 1);
    if (!jumped) return fail('52.page-note-lifecycle', { stage: 'fresh-page', jumped });
    // Let the page change reach React state: the marker list is recomputed this round.
    await sleep(page, 150);
    const leftovers = await markerState(page);
    let freshMarkers = leftovers;
    if (leftovers.count > 0) {
      const cleanup = await clearPageNote(page);
      if (!cleanup.ok) {
        return fail('52.page-note-lifecycle', { stage: 'fresh-page', leftovers, cleanup });
      }
      freshMarkers = cleanup.after;
    }
    if (freshMarkers.count !== 0) {
      return fail('52.page-note-lifecycle', { stage: 'fresh-page', freshMarkers });
    }
    stage.name = 'create';
    const opened = await ensureNoteBoxOpen(page);
    if (!opened.ok) return fail('52.page-note-lifecycle', { stage: 'note-inert', opened });
    const typed = await typeIntoField(page, 'lifecycle note');
    if (!typed.ok) return fail('52.page-note-lifecycle', { stage: 'type', typed });
    const save = await clickNoteButton(page, 'save');
    const closed = save.ok && (await waitTrue(page, async () => !(await noteBoxOpen(page)), 1500));
    if (!closed) return fail('52.page-note-lifecycle', { stage: 'save-close', save });
    const created = await waitForValue(
      page,
      () => markerState(page),
      (value) => value.count >= 1,
      2500,
    );
    if (created.count < 1)
      return fail('52.page-note-lifecycle', { stage: 'marker-missing', created });

    stage.name = 'navigate';
    const pageBefore = await pageNumber(page);
    // In continuous mode (the default) left/right arrows are small scroll steps, not page turns; for
    // mode-independent navigation, go to the second page via the page box and come back (the marker must
    // reappear on return).
    const moved = await jumpToPage(page, Number(pageBefore) + 1);
    const returned = moved && (await jumpToPage(page, Number(pageBefore)));
    if (!moved || !returned) {
      return fail('52.page-note-lifecycle', { stage: 'navigate', moved, returned, pageBefore });
    }
    const afterReturn = await waitForValue(
      page,
      () => markerState(page),
      (value) => value.count >= 1,
      1500,
    );
    if (afterReturn.count < 1) {
      return fail('52.page-note-lifecycle', { stage: 'marker-return', afterReturn });
    }

    stage.name = 'reopen';
    const markerClick = await realClick(page, MARKER);
    const reopened = markerClick.ok && (await waitTrue(page, () => noteBoxOpen(page), 1500));
    if (!reopened) return fail('52.page-note-lifecycle', { stage: 'marker-open', markerClick });
    const firstText = (await noteBoxState(page)).text;
    if (firstText !== 'lifecycle note') {
      return fail('52.page-note-lifecycle', { stage: 'text-mismatch', text: firstText });
    }

    stage.name = 'edit-save';
    const edited = 'lifecycle note edited';
    await typeIntoField(page, edited);
    const save2 = await clickNoteButton(page, 'save');
    // The `52.save-toast` toast lives ~3.2 s. Waiting for a toast while the PREVIOUS save's "Note saved"
    // toast is still visible would return early on the stale toast; the read-back would then click the
    // marker while the box is STILL OPEN (the central `.bs-rd-pagenote` would cover it). Wait for the box
    // to close first: close = IPC resolved = the visible toast belongs to this save; then verify the toast.
    const closed2 =
      save2.ok && (await waitTrue(page, async () => !(await noteBoxOpen(page)), 2500));
    if (!closed2) {
      return fail('52.page-note-lifecycle', { stage: 'edit-save', save2, closed2 });
    }
    const toast = await waitForValue(
      page,
      () => toastState(page),
      (value) => value.visible && /saved|kaydedildi/i.test(value.text ?? ''),
      2500,
    );
    if (!save2.ok || !closed2 || !toast.visible) {
      return fail('52.page-note-lifecycle', { stage: 'edit-save', save2, closed2, toast });
    }

    stage.name = 'read-back';
    const markerClick2 = await realClick(page, MARKER);
    const reopened2 = markerClick2.ok && (await waitTrue(page, () => noteBoxOpen(page), 1500));
    if (!reopened2)
      return fail('52.page-note-lifecycle', { stage: 'read-back-open', markerClick2 });
    const editedText = (await noteBoxState(page)).text;
    if (editedText !== edited) {
      return fail('52.page-note-lifecycle', {
        stage: 'read-back',
        text: editedText,
        expected: edited,
      });
    }

    stage.name = 'delete';
    const beforeDelete = await markerState(page);
    const remove = await clickNoteButton(page, 'delete');
    // No confirmation: deletion is immediate and the marker disappears right away.
    const gone = await waitForValue(
      page,
      () => markerState(page),
      (value) => value.count === 0,
      2500,
    );
    if (!remove.ok || gone.count !== 0) {
      return fail('52.page-note-lifecycle', { stage: 'delete', remove, gone });
    }
    // The undo hook (the Undo toast calls it) brings the deleted note back.
    const undoAvailable = await page.evaluate(() => typeof window.__bsPageNoteUndo === 'function');
    if (!undoAvailable) {
      return fail('52.page-note-lifecycle', { stage: 'undo-missing', beforeDelete, gone });
    }
    const undoResult = await page.evaluate(async () => {
      try {
        await window.__bsPageNoteUndo();
        return { ok: true };
      } catch (error) {
        return { ok: false, error: String(error) };
      }
    });
    const restored = await waitForValue(
      page,
      () => markerState(page),
      (value) => value.count >= 1,
      2500,
    );
    const ok = undoResult.ok === true && restored.count >= 1;
    return {
      ok,
      signature: '52.page-note-lifecycle',
      examined: {
        stage: 'done',
        beforeDelete,
        remove,
        gone,
        undoAvailable,
        undoResult,
        restored,
        editedText,
        toast,
      },
    };
  } catch (error) {
    return fail('52.page-note-lifecycle', { stage: stage.name, error: String(error) });
  }
}

/**
 * All step 52 claims. The order preserves the red signature targeted on the old exe:
 * `52.note-inert` first, then `52.highlight-no-hint`, then the box/toast claims.
 * @param {import('playwright-core').Page} page
 * @param {{ sleep?: Function } | undefined} h
 */
export async function assert52(page, h) {
  void h;
  const claims = [];
  const capture = async (fn) => {
    try {
      claims.push(await fn());
    } catch (error) {
      claims.push(errorClaim(error));
    }
  };
  await capture(() => claimNoteInert(page));
  await capture(() => claimHighlightHint(page));
  await capture(() => claimNoteBoxHasSaveCancel(page));
  await capture(() => claimSaveShowsToast(page));
  await capture(() => claimCancelDiscards(page));
  await capture(() => assert52Highlight(page));
  await capture(() => claimClickHasEffect(page));
  await capture(() => claimPageNoteLifecycle(page));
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
  id: '52',
  name: NAME,
  requires: { data: 'seeded', screen: 'reader' },
  leaves: { screen: 'reader' },
  needs: 'exe',
  phase: 'U',
  since: 'U1',
  fixture: 'fixtures/u/52-toolbar.html',
  async run(ctx) {
    const { page, h } = ctx;
    let result;
    try {
      result = await assert52(page, h);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result = { ok: false, signature: 'error:claim', examined: { error: message }, claims: [] };
    }
    const shot =
      h && typeof h.shot === 'function' ? await h.shot(page, '52-toolbar-effects') : null;
    return stepResult('52', NAME, result.ok, {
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
