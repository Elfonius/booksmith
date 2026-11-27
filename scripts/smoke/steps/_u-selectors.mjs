// The SINGLE selector contract of the smoke steps.
// Used by steps 52-61 and `u-helpers.test.mjs`; imports no other module (dependency-free, no browser).
// Rule: every use of the same concept (box, box visibility, text field, field hit-test, marker,
// buttons, toast, hint, highlight, toolbar, more menu) is derived FROM HERE. `u-helpers.test.mjs` checks
// the identity of the sets and that the step files use this module.
//
// Canonical names first; old product/prototype forms come later for backward compatibility and are
// selected IN ORDER (a CSS selector list gives no ordering guarantee).

/** Page-note box: canonical [data-bs-page-note-box], old forms as fallback. */
export const PAGE_NOTE_BOX = Object.freeze([
  '[data-bs-page-note-box]',
  '[data-bs-page-note]',
  '.bs-rd-pagenote',
  '.bs-rd-note',
]);

/** The "is the box open" concept is the SAME set as the box itself (single source). */
export const PAGE_NOTE_OPEN = PAGE_NOTE_BOX;

/** The box's text field: canonical [data-bs-note-text], the product's existing input and textarea. */
export const PAGE_NOTE_FIELD = Object.freeze([
  '[data-bs-note-text]',
  '.bs-rd-note-input',
  'textarea',
  'input[type="text"]',
]);

/**
 * Selector set for the REAL mouse hit-test of the text field. The product's existing
 * `<input class="bs-rd-note-input">` has no `type` attribute (Reader.tsx), so a plain `input` is covered
 * too; otherwise, when the product's existing field was used, the click would be "not hit-testable".
 */
export const PAGE_NOTE_FIELD_HIT = Object.freeze(['textarea', 'input', ...PAGE_NOTE_FIELD]);

/** Page-note marker: canonical [data-bs-page-note-marker], old forms as fallback. */
export const PAGE_NOTE_MARKER = Object.freeze([
  '[data-bs-page-note-marker]',
  '.bs-rd-pagemark',
  '.bs-rd-note-marker',
]);

/** Buttons in the box: canonical data attribute first, old class as fallback. */
export const NOTE_BUTTONS = Object.freeze({
  save: Object.freeze(['[data-bs-note-save]', '.bs-rd-note-save']),
  cancel: Object.freeze(['[data-bs-note-cancel]', '.bs-rd-note-cancel']),
  delete: Object.freeze(['[data-bs-note-delete]', '.bs-rd-note-delete']),
  confirm: Object.freeze(['[data-bs-note-delete-confirm]', '.bs-rd-note-delete-confirm']),
});

/** Patterns for a button's accessible name (if there is no data attribute). */
export const NOTE_BUTTON_PATTERNS = Object.freeze({
  save: /save|kaydet/i,
  cancel: /cancel|vazgeç|iptal|kapat/i,
  delete: /delete|sil/i,
  confirm: /confirm|onayla|evet/i,
});

/** Toast (save feedback). */
export const TOAST = Object.freeze(['.bs-toast', '[data-bs-toast]']);

/** Inline hint (stale-hint scan and the describedby target). */
export const HINT = Object.freeze([
  '[role="tooltip"]',
  '[data-bs-hint]',
  '.bs-rd-hint',
  '.bs-hint',
]);

/** Painted highlight rects (combined selector; not a list). */
export const HIGHLIGHT_RECTS = '.bs-highlight-layer .bs-highlight, [data-bs-highlight-id]';

/** Toolbar buttons. */
export const NOTE_BUTTON = '[data-act="note"]';
export const HIGHLIGHT_BUTTON = '[data-act="highlight"]';

/** Toolbar and overflow/more concepts (step 53; same menu selector as the collector). */
export const TOOLBAR_BAR = '.bs-rd-bar';
export const TOOLBAR_GROUP = '.bs-rd-g-r';
export const TOOLBAR_ITEM = '[data-act], [data-bs-library]';
export const BACK_CONTROL = '[data-bs-library]';
export const BACK_LINK = '.bs-rd-bar [data-bs-library], [data-bs-library]';
export const MORE_BUTTON = '[data-act="more"]';
export const MORE_MENU_ITEM = '[role="menuitem"], [data-act], button';

/** Converts a selector list to a combined CSS selector (when no ordering guarantee is needed). */
export const join = (selectors) => selectors.join(', ');

// ---------------------------------------------------------------- steps 54-57

/**
 * The rendered surface of the reading page: canvas first (PDF.js canvas), then the page container. Step 54
 * measures the rendered scale and step 56 the page pixel from this surface. The canonical name is
 * `[data-bs-page]` (fixture and canonical contract); the product's existing PDF canvas is
 * `.bs-rd-page-host canvas`.
 *
 * The product writes `data-bs-page` on `<html>` (`documentElement.dataset.bsPage`), so a plain
 * `[data-bs-page]` would select the WHOLE document (step 54's target would become the toolbar text).
 * `:not(html)` excludes the document root; the fixture's page `<div>` still matches.
 */
export const PAGE_CANVAS = Object.freeze([
  '[data-bs-page]:not(html) canvas',
  '[data-bs-page-canvas]',
  '.bs-rd-page-host canvas',
  '.bs-rd-view canvas',
]);

/** Page area (if there is no canvas): canonical `[data-bs-page]:not(html)`, product `bs-rd-page-host`, prototype page. */
export const PAGE_AREA = Object.freeze([
  '[data-bs-page]:not(html)',
  '.bs-rd-page-host',
  '.bs-rd-view',
  '.rd-fp',
  '.rd-view',
]);

/**
 * Zoom readout (percent text). Step 54's "user-visible zoom" criterion; the canonical name is
 * `[data-bs-zoom-readout]`. The product's readout is the percent label of the `ThemedSelect` trigger
 * (`ZoomControl.tsx` + `Select.tsx`): `#bs-rd-zoom-preset .bs-select-v`.
 */
export const ZOOM_READOUT = Object.freeze([
  '[data-bs-zoom-readout]',
  '[data-bs-zoom-value]',
  '.bs-rd-zoom-val',
  '#bs-rd-zoom-preset .bs-select-v',
]);

/** Zoom buttons (the same `data-act` ids as the ns-reader-controls inventory). */
export const ZOOM_IN_BUTTON = Object.freeze(['[data-act="zin"]', '[data-bs-zoom-in]']);
export const ZOOM_OUT_BUTTON = Object.freeze(['[data-act="zout"]', '[data-bs-zoom-out]']);

/**
 * The trigger of the zoom preset list (ThemedSelect). Step 55b finds the list from the `aria-controls`
 * target; canonical name `[data-bs-zoom-select]`.
 */
export const ZOOM_SELECT_TRIGGER = Object.freeze([
  '[data-bs-zoom-select]',
  '[role="combobox"][data-bs-zoom-presets]',
  // Product: the `ThemedSelect` trigger (`button#bs-rd-zoom-preset.bs-select-t`,
  // `aria-haspopup=listbox`; when open `aria-controls` gives the list id).
  'button#bs-rd-zoom-preset.bs-select-t',
]);

/** The ThemedSelect list and its rows. */
export const LISTBOX = '[role="listbox"]';
export const LISTBOX_OPTION = '[role="option"]';

/** The Personalize panel and its trigger (step 55a; step 52 `look` uses the same button). */
export const LOOK_BUTTON = '[data-act="look"]';
// The reader's View dialog (ViewPopover) is `#bs-rd-viewpop`; the shell Personalize panel is `[data-bs-look-panel]`.
export const LOOK_PANEL = Object.freeze([
  '[data-bs-look-panel]',
  '.bs-pers-panel',
  '#bs-rd-viewpop',
  '.bs-opt',
]);

/** Radio groups: reading theme rows `[role="radio"]` + `data-value` (product) or
 * `data-bs-reading-theme` (the contract). The value attribute names live in one place in step 55a. */
export const READING_GROUP = '[role="radiogroup"]';
export const READING_OPTION = '[role="radio"]';
export const READING_VALUE_ATTRS = Object.freeze(['data-value', 'data-bs-reading-theme']);

/** Library menus (step 57): four triggers and the shared menu/row concepts. */
export const LIB_TOOLBAR = '.bs-lib-toolbar';
export const LIB_TOOLS = '.bs-lib-tools';
export const LIB_MENU_TRIGGER = '[aria-haspopup="menu"]';
export const LIB_MENU = '[role="menu"]';
export const LIB_MENU_ITEM = '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]';
export const CARD = '.bs-bk';
export const CARD_MORE = Object.freeze(['.bs-bk-more', '[data-bs-card-more]']);

// ---------------------------------------------------------------- steps 58-61

/**
 * The reader progress bar (step 58). Canonical name `[data-bs-progress-track]`;
 * the prototype is `.rd-track` (role=slider + drag + keyboard), the product's existing indicator
 * is `.bs-rd-track` (role=progressbar in the older build, non-interactive -> `58.track-inert`).
 */
export const PROGRESS_TRACK = Object.freeze([
  '[data-bs-progress-track]',
  '.rd-track',
  '.bs-rd-track',
]);

/** The page indicator of the progress bar (a fallback value read if there is no aria-valuenow). */
export const PAGE_READOUT = Object.freeze([
  '[data-bs-page-readout]',
  '.rd-fpage',
  '.bs-rd-info [aria-live]',
  '.bs-rd-info',
]);

/** The sidebar (step 59): container, list, item link, lamp/ornament. */
export const SIDEBAR = Object.freeze(['[data-bs-sidebar]', 'nav.bs-side', '.ns-side']);
export const NAV_LIST = Object.freeze(['[data-bs-navlist]', '.bs-navlist', '.ns-navlist']);
export const NAV_ITEM_LINK = 'a[data-nav], .bs-navlist > li > a, .ns-navlist a';
export const NAV_DECOR = Object.freeze(['[data-bs-nav-decor]', '.bs-decor', '.ns-decor']);

/** The placeholder-screen marker (an unbuilt screen is not in the menu; the address redirects to the library). */
export const PLACEHOLDER = Object.freeze(['[data-bs-placeholder]', '.bs-todo', '.bs-placeholder']);

/** The screen content container: product `#bs-main .bs-body`, prototype `main`; the fixture applies the same contract. */
export const SCREEN_CONTENT = Object.freeze([
  '[data-bs-screen]',
  '#bs-main .bs-body',
  'main .bs-body',
  'main',
  '[role="main"]',
]);

/** The empty-library diorama, its scene and the invitation card's hearth strip (step 60). */
export const LIB_DIORAMA = Object.freeze(['[data-bs-diorama]', '.bs-lib-diorama', '.ns-diorama']);
export const LIB_SCENE = Object.freeze(['[data-bs-scene]', '.bs-lib-scene', '[data-scene]']);
export const INVITE_ART = Object.freeze([
  '[data-bs-invite-art]',
  '.bs-lib-invite-art[data-art="forge"]',
  '.bs-lib-invite-art',
]);

/** Card fresh state (step 61): title, second line, "Last read" line. */
export const CARD_TITLE = Object.freeze(['[data-bs-card-title]', '.bs-bk-title']);
export const CARD_LINE2 = Object.freeze(['[data-bs-card-line2]', '.bs-bk-author', '.bs-bk-meta']);
export const CARD_LAST_READ = Object.freeze(['[data-bs-card-last-read]', '.bs-bk-last']);
export const CARD_PLATE = Object.freeze(['[data-bs-card-plate]', '.bs-bk-plate']);

// ---------------------------------------------------------------- steps 62-65

/**
 * The "Remove from library" item in the card menu (step 62). Canonical name
 * `[data-bs-card-remove]`; if the product has not set a data attribute yet, a name pattern is used
 * (EN `lib.menu.remove` = "Remove from library", TR = "Kütüphaneden kaldır").
 */
export const CARD_REMOVE = Object.freeze([
  '[data-bs-card-remove]',
  '[data-menu-id="remove"]',
  '[data-bs-menu-item="remove"]',
]);
export const CARD_REMOVE_PATTERN = /remove\s+from\s+(the\s+)?library|kütüphaneden\s+kaldır/i;

/**
 * The toast action button (step 62 Undo). Canonical name `[data-bs-toast-action]` (with the action
 * kind `data-bs-action="undo"`) and `[data-bs-toast-undo]`; the class/role fallback is
 * filtered with a name pattern (a close button is not mistaken for Undo).
 */
export const TOAST_ACTION = Object.freeze(['[data-bs-toast-action]', '[data-bs-toast-undo]']);
export const UNDO_PATTERN = /undo|geri\s*al/i;

/** The library "add book" control (opens the Open box; step 62 re-adding). */
export const LIB_ADD = Object.freeze(['[data-bs-add-books]', '.bs-lib-add']);

/** The reader search surface (step 63: while search is open the quiet bar is not retracted). */
export const SEARCH_BAR = Object.freeze(['[data-bs-search-bar]', '.bs-rd-find']);
export const SEARCH_BUTTON = '[data-act="search"]';
export const SEARCH_CLOSE = Object.freeze(['[data-bs-search-close]', '.bs-rd-find-close']);

/**
 * Ambience (step 64): the button is `amb` in the inventory; the panel, visible status chip, volume slider,
 * sound kind options and the off control. The canonical names are the contract; the prototype forms
 * (`.rd-amb`, `input[type=range]`, `[data-k]`) are fallbacks.
 */
export const AMB_BUTTON = '[data-act="amb"]';
/** Product: ambience is in the More menu (`data-id="amb"`). There is no direct bar button. */
export const AMB_MENU_ITEM = '[data-id="amb"]';
export const AMB_PANEL = Object.freeze(['[data-bs-amb-panel]', '.bs-amb-pop', '.rd-amb']);
export const AMB_CHIP = Object.freeze(['[data-bs-amb-chip]', '.bs-amb-chip']);
export const AMB_VOLUME = Object.freeze(['[data-bs-amb-volume]', 'input[type="range"]']);
export const AMB_SOUND = Object.freeze(['[data-bs-amb-kind]', '[role="radio"]', '[data-k]']);
export const AMB_OFF = Object.freeze(['[data-bs-amb-off]', '[data-k="off"]']);
/** "Quiet workshop" is a SOUND KIND, not an off switch: `sessiz` does not enter the pattern. */
export const AMB_OFF_PATTERN = /^\s*off\s*$|kapat|kapalı|kapali|\bstop\b/i;

/**
 * The focus timer (step 65): the button is `focus` in the inventory; the panel, 15/25/45/open-ended presets,
 * start, cancel, remaining time and the end summary. The canonical names are the contract.
 */
export const FOCUS_BUTTON = '[data-act="focus"]';
/** Product: the focus timer is in the More menu (`data-id="focus"`). */
export const FOCUS_MENU_ITEM = '[data-id="focus"]';
export const FOCUS_PANEL = Object.freeze(['[data-bs-focus-panel]', '.bs-focus-pop', '.rd-focus']);
export const FOCUS_PRESET = Object.freeze([
  '[data-bs-focus-preset]',
  '[data-min]',
  '[data-k^="d"]',
]);
export const FOCUS_START = Object.freeze(['[data-bs-focus-start]']);
export const FOCUS_CANCEL = Object.freeze(['[data-bs-focus-cancel]', '[data-bs-focus-end]']);
export const FOCUS_REMAINING = Object.freeze(['[data-bs-focus-remaining]']);
export const FOCUS_SUMMARY = Object.freeze(['[data-bs-focus-summary]']);
export const LIVE_REGION = '[aria-live]';
