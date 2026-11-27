/**
 * Reader keyboard mapping: which key goes to which reader action.
 * A pure function; does not touch the DOM. The event is converted to `KeyInput`
 * in `Reader.tsx` and if the action is not `null` the handler calls `preventDefault` and applies it.
 *
 * Rules:
 * - `defaultPrevented` first: if another handler already consumed the event, do nothing.
 * - Ctrl/Meta+F opens search; also inside a text field (today's behavior).
 *   Ctrl+F with Shift or Alt is not this shortcut.
 * - A focused control (button, select box, input, editable field; radio,
 *   menuitem, option, slider, tab roles) keeps Space, arrows, Home and End
 *   for itself: `null`, so the browser's native behavior runs.
 * - Escape closes search when it is open. In a text field (INPUT, TEXTAREA,
 *   editable) the field handles its own Escape: `null`.
 * - Shift+arrow and Shift+Home/End are text selection: `null`. Shift+Space goes back.
 *   Shift+PageUp/PageDown keep turning pages (today's behavior).
 * - Up/Down scroll a slice of the visible area in every mode (`scroll-up`/`scroll-down`).
 *   In single/double page, if there is no vertical overflow to scroll the handler does nothing;
 *   it does not turn pages. At the end of a page Down does not go to the next page (PageDown/Space do).
 * - Other combinations with Alt, Ctrl or Meta: `null`.
 * - Zoom: `Ctrl`/`Meta` + `0` fits the page,
 *   `Ctrl`/`Meta` + `9` fits the width, `Ctrl`/`Meta` + `=`/`+`/`-` zoom in
 *   steps. A plain `+`/`=`/`-` also zooms step by step; but in a text
 *   field and a focused control these keys are native (text is typed, the button
 *   uses its own key). Those with Shift or Alt are not this shortcut.
 * - Navigation history: `Alt+Left` / `Alt+Right` go back/forward in the jump history; the direction
 *   is independent of reading direction (RTL). `F11` is full screen: a function key, everywhere.
 * - Single-character shortcuts (B, T, N, 1-5, + / -, ?) are turned off with
 *   `singleKeys: false` per WCAG 2.1.4 (Settings > Reading, shortcut help). Those
 *   with Ctrl/Alt and function keys are not turned off. `T` is panel, `N` is a note on the selected text,
 *   `1`-`5` highlight the selected text with a color (without a selection the key stays native).
 * - These single keys do not work in text input (INPUT, TEXTAREA, editable).
 */

import type { MessageKey } from '../i18n';
export { formatShortcutLabel, isMacPlatform } from './shortcutLabel';

export type ReaderKeyAction =
  | 'next'
  | 'prev'
  | 'scroll-up'
  | 'scroll-down'
  | 'first'
  | 'last'
  | 'open-search'
  | 'close-search'
  | 'open-note'
  | 'toggle-bookmark'
  | 'open-help'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-fit-page'
  | 'zoom-fit-width'
  | 'history-back'
  | 'history-forward'
  | 'toggle-fullscreen'
  | 'toggle-panel'
  | 'toggle-region'
  | 'highlight-1'
  | 'highlight-2'
  | 'highlight-3'
  | 'highlight-4'
  | 'highlight-5'
  | null;

export interface KeyInput {
  key: string;
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  defaultPrevented: boolean;
  /** `tagName` of the target element (uppercase); empty string if there is no element. */
  targetTag: string;
  /** `role` attribute of the target element; `null` if none. */
  targetRole: string | null;
  /** `isContentEditable` of the target element. */
  targetEditable: boolean;
  /** Is the search panel open. */
  searchOpen: boolean;
  /** Is text selected in the book (`N` and `1`-`5` only then); if omitted, selection is treated as absent. */
  hasSelection?: boolean;
  /** Are single-character shortcuts on (WCAG 2.1.4); on if omitted. */
  singleKeys?: boolean;
}

const CONTROL_TAGS = new Set(['BUTTON', 'SELECT', 'INPUT', 'TEXTAREA']);
const TEXT_ENTRY_TAGS = new Set(['INPUT', 'TEXTAREA']);
const CONTROL_ROLES = new Set(['radio', 'menuitem', 'option', 'slider', 'tab']);

function ownsNavigationKeys(e: KeyInput): boolean {
  return (
    CONTROL_TAGS.has(e.targetTag) ||
    e.targetEditable ||
    (e.targetRole !== null && CONTROL_ROLES.has(e.targetRole))
  );
}

function isTextEntry(e: KeyInput): boolean {
  return TEXT_ENTRY_TAGS.has(e.targetTag) || e.targetEditable;
}

export function readerKeyAction(e: KeyInput): ReaderKeyAction {
  if (e.defaultPrevented) return null;

  // Ctrl+F and Cmd+F: no case distinction; two explicit values are used instead of
  // a text comparison (the Turkish I/i trap).
  const isFindShortcut =
    (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === 'f' || e.key === 'F');
  if (isFindShortcut) return 'open-search';

  // F11: a function key, not a character (outside WCAG 2.1.4 scope); works in a text field too.
  if (e.key === 'F11' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
    return 'toggle-fullscreen';
  }

  // Alt+Left/Right: jump history. Since it is an Alt combination it is not affected by the
  // single-key switch; stays native in text input. Independent of reading direction (RTL).
  if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !isTextEntry(e)) {
    if (e.key === 'ArrowLeft') return 'history-back';
    if (e.key === 'ArrowRight') return 'history-forward';
  }

  const single = e.singleKeys !== false;
  const isNoteShortcut =
    (e.ctrlKey || e.metaKey) &&
    !e.shiftKey &&
    !e.altKey &&
    !isTextEntry(e) &&
    (e.key === 'n' || e.key === 'N');
  if (isNoteShortcut) return 'open-note';

  if (e.key === 'Escape') {
    return e.searchOpen && !isTextEntry(e) ? 'close-search' : null;
  }

  // Zoom: Ctrl/Meta + 0/9 fit modes, Ctrl/Meta +
  // =/+/- steps; a plain +/=/- is a step except in a text field and a focused control.
  const modifierZoom = (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey;
  if (modifierZoom) {
    if (e.key === '0') return 'zoom-fit-page';
    if (e.key === '9') return 'zoom-fit-width';
    if (e.key === '=' || e.key === '+') return 'zoom-in';
    if (e.key === '-') return 'zoom-out';
  }
  if (single && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !ownsNavigationKeys(e)) {
    if (e.key === '=' || e.key === '+') return 'zoom-in';
    if (e.key === '-') return 'zoom-out';
  }

  if (e.altKey || e.ctrlKey || e.metaKey) return null;
  // B is bookmark, ? is shortcut help. Native behavior is kept in text input
  // (letters are typed); also works with focus on a button/tab.
  if (single && !isTextEntry(e)) {
    if (e.key === 'b' || e.key === 'B') return 'toggle-bookmark';
    if (e.key === 't' || e.key === 'T') return 'toggle-panel';
    // Region note tool: meaningful only in PDF/comics; Reader swallows the action in other formats.
    if (e.key === 'r' || e.key === 'R') return 'toggle-region';
    if (e.key === '?') return 'open-help';
    if (e.hasSelection === true && !ownsNavigationKeys(e)) {
      // With selected text: N is note, 1-5 are the five meaning colors (HIGHLIGHT_COLORS order). Only
      // while the reading surface has focus; a focused control (button, slider, tab) keeps its keys for itself.
      // Shifted keys such as `!` `@` are not these digits; `e.key` already differs.
      if (e.key === 'n' || e.key === 'N') return 'open-note';
      if (e.key === '1') return 'highlight-1';
      if (e.key === '2') return 'highlight-2';
      if (e.key === '3') return 'highlight-3';
      if (e.key === '4') return 'highlight-4';
      if (e.key === '5') return 'highlight-5';
    }
  }
  if (ownsNavigationKeys(e)) return null;

  switch (e.key) {
    case ' ':
      return e.shiftKey ? 'prev' : 'next';
    case 'PageDown':
      return 'next';
    case 'PageUp':
      return 'prev';
    case 'ArrowRight':
      return e.shiftKey ? null : 'next';
    case 'ArrowLeft':
      return e.shiftKey ? null : 'prev';
    case 'ArrowUp':
      return e.shiftKey ? null : 'scroll-up';
    case 'ArrowDown':
      return e.shiftKey ? null : 'scroll-down';
    case 'Home':
      return e.shiftKey ? null : 'first';
    case 'End':
      return e.shiftKey ? null : 'last';
    default:
      return null;
  }
}

/**
 * The SINGLE source of the shortcut help dialog: rows live in the same file as the real
 * mapping, so the dialog carries no hand-copied list. The `keysKey` value
 * produces key chips separated by ` · ` in the dictionary.
 *
 * Each row declares the action the mapping produces with a CONCRETE key event (`bindings`);
 * the test feeds each event to `readerKeyAction` and checks the action. So the key
 * written in the help and the key that really works cannot diverge. Shortcuts of mouse/wheel and
 * other surfaces (command palette, Esc) are only listed, with `bindings: []`.
 */
export interface ReaderShortcutBinding {
  action: NonNullable<ReaderKeyAction>;
  /** Example event to give `readerKeyAction` (base fields are filled in the test). */
  sample: Partial<KeyInput>;
}

export interface ReaderShortcutRow {
  labelKey: MessageKey;
  keysKey: MessageKey;
  /** Key chips from multiple dictionary keys (e.g. up and down as separate icons). */
  keys?: readonly MessageKey[];
  bindings: readonly ReaderShortcutBinding[];
  /** Is it a single-character shortcut: turning off the WCAG 2.1.4 switch disables it. */
  single: boolean;
  /** Works only when text is selected in the book; not listed if there is no text support. */
  needsSelection?: boolean;
  /** Listed only for formats with region notes (PDF, comics). */
  needsRegion?: boolean;
}

export interface ReaderShortcutGroup {
  id: string;
  labelKey: MessageKey;
  rows: readonly ReaderShortcutRow[];
}

export const READER_SHORTCUT_GROUPS: readonly ReaderShortcutGroup[] = [
  {
    id: 'read',
    labelKey: 'rd.kg.read',
    rows: [
      {
        labelKey: 'rd.k.page',
        keysKey: 'rd.k.page.v',
        single: false,
        bindings: [
          { action: 'next', sample: { key: 'ArrowRight' } },
          { action: 'next', sample: { key: ' ' } },
          { action: 'prev', sample: { key: 'ArrowLeft' } },
          { action: 'prev', sample: { key: ' ', shiftKey: true } },
        ],
      },
      {
        labelKey: 'rd.k.edge',
        keysKey: 'rd.k.edge.v',
        single: false,
        bindings: [
          { action: 'first', sample: { key: 'Home' } },
          { action: 'last', sample: { key: 'End' } },
        ],
      },
      {
        labelKey: 'personalize.wheel.scroll',
        keysKey: 'pal.key.up',
        keys: ['pal.key.up', 'pal.key.down'],
        single: false,
        bindings: [
          { action: 'scroll-up', sample: { key: 'ArrowUp' } },
          { action: 'scroll-down', sample: { key: 'ArrowDown' } },
        ],
      },
      {
        labelKey: 'rd.k.hist',
        keysKey: 'rd.k.hist.v',
        single: false,
        bindings: [
          { action: 'history-back', sample: { key: 'ArrowLeft', altKey: true } },
          { action: 'history-forward', sample: { key: 'ArrowRight', altKey: true } },
        ],
      },
      {
        labelKey: 'rd.k.toc',
        keysKey: 'rd.k.toc.v',
        single: true,
        bindings: [{ action: 'toggle-panel', sample: { key: 't' } }],
      },
    ],
  },
  {
    id: 'zoom',
    labelKey: 'rd.kg.zoom',
    rows: [
      {
        labelKey: 'rd.k.zoom',
        keysKey: 'rd.k.zoom.v',
        single: true,
        bindings: [
          { action: 'zoom-in', sample: { key: '+' } },
          { action: 'zoom-out', sample: { key: '-' } },
        ],
      },
      {
        labelKey: 'rd.k.fitw',
        keysKey: 'rd.k.fitw.v',
        single: false,
        bindings: [{ action: 'zoom-fit-width', sample: { key: '9', ctrlKey: true } }],
      },
      {
        labelKey: 'rd.k.fitp',
        keysKey: 'rd.k.fitp.v',
        single: false,
        bindings: [{ action: 'zoom-fit-page', sample: { key: '0', ctrlKey: true } }],
      },
      { labelKey: 'rd.k.wheel', keysKey: 'rd.k.wheel.v', single: false, bindings: [] },
    ],
  },
  {
    id: 'search',
    labelKey: 'rd.kg.search',
    rows: [
      {
        labelKey: 'rd.k.search',
        keysKey: 'rd.k.search.v',
        single: false,
        bindings: [{ action: 'open-search', sample: { key: 'f', ctrlKey: true } }],
      },
    ],
  },
  {
    id: 'mark',
    labelKey: 'rd.kg.mark',
    rows: [
      {
        labelKey: 'rd.k.note',
        keysKey: 'rd.k.note.v',
        single: false,
        bindings: [{ action: 'open-note', sample: { key: 'n', ctrlKey: true } }],
      },
      {
        labelKey: 'rd.k.bm',
        keysKey: 'rd.k.bm.v',
        single: true,
        bindings: [{ action: 'toggle-bookmark', sample: { key: 'b' } }],
      },
      {
        labelKey: 'rd.k.hl',
        keysKey: 'rd.k.hl.v',
        single: true,
        needsSelection: true,
        bindings: [
          { action: 'highlight-1', sample: { key: '1', hasSelection: true } },
          { action: 'highlight-2', sample: { key: '2', hasSelection: true } },
          { action: 'highlight-3', sample: { key: '3', hasSelection: true } },
          { action: 'highlight-4', sample: { key: '4', hasSelection: true } },
          { action: 'highlight-5', sample: { key: '5', hasSelection: true } },
        ],
      },
      {
        labelKey: 'rd.k.notesel',
        keysKey: 'rd.k.notesel.v',
        single: true,
        needsSelection: true,
        bindings: [{ action: 'open-note', sample: { key: 'n', hasSelection: true } }],
      },
      {
        labelKey: 'rd.k.region',
        keysKey: 'rd.k.region.v',
        single: true,
        needsRegion: true,
        bindings: [{ action: 'toggle-region', sample: { key: 'r' } }],
      },
    ],
  },
  {
    id: 'win',
    labelKey: 'rd.kg.win',
    rows: [
      { labelKey: 'rd.k.palette', keysKey: 'rd.k.palette.v', single: false, bindings: [] },
      {
        labelKey: 'rd.k.full',
        keysKey: 'rd.k.full.v',
        single: false,
        bindings: [{ action: 'toggle-fullscreen', sample: { key: 'F11' } }],
      },
      { labelKey: 'rd.k.esc', keysKey: 'rd.k.esc.v', single: false, bindings: [] },
      {
        labelKey: 'rd.k.help',
        keysKey: 'rd.k.help.v',
        single: true,
        bindings: [{ action: 'open-help', sample: { key: '?', shiftKey: true } }],
      },
    ],
  },
];
