/**
 * Highlight colors (five meaningful colors) and the last-used color preference.
 *
 * Color names are the `annotations.color` values in persistent data (a token name, not hex). The last-used
 * color is only a "remember" preference (`localStorage`, like the ambience/language preference); it does not
 * change a saved highlight. A broken or unknown value falls to the default color (yellow, Important).
 */

export const HIGHLIGHT_COLORS = ['yellow', 'green', 'blue', 'pink', 'purple'] as const;
export type HighlightColor = (typeof HIGHLIGHT_COLORS)[number];

export const DEFAULT_HIGHLIGHT_COLOR: HighlightColor = 'yellow';

/** Translation key of the color meaning label (shared with library/notes: Important, Idea, Definition, Question, Quote). */
export const HIGHLIGHT_LABEL_KEY = {
  yellow: 'lib.hl.yellow',
  green: 'lib.hl.green',
  blue: 'lib.hl.blue',
  pink: 'lib.hl.pink',
  purple: 'lib.hl.purple',
} as const satisfies Record<HighlightColor, string>;

export const HIGHLIGHT_COLOR_STORAGE_KEY = 'bs.reader.highlightColor';

export function isHighlightColor(value: unknown): value is HighlightColor {
  return typeof value === 'string' && (HIGHLIGHT_COLORS as readonly string[]).includes(value);
}

/** Last-used color; the default if there is no storage/it is broken. */
export function readLastHighlightColor(): HighlightColor {
  try {
    const stored = window.localStorage.getItem(HIGHLIGHT_COLOR_STORAGE_KEY);
    return isHighlightColor(stored) ? stored : DEFAULT_HIGHLIGHT_COLOR;
  } catch {
    return DEFAULT_HIGHLIGHT_COLOR;
  }
}

export function writeLastHighlightColor(color: HighlightColor): void {
  try {
    window.localStorage.setItem(HIGHLIGHT_COLOR_STORAGE_KEY, color);
  } catch {
    // If storage cannot be written the preference stays only in this session.
  }
}
