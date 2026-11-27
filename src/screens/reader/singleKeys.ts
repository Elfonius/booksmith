/**
 * Single-key shortcuts preference (WCAG 2.1.4).
 *
 * Reader shortcuts that work with a single character key (B bookmark, T panel, N note,
 * 1-5 colored highlight, + / - zoom, ?) can be triggered accidentally by screen reader and voice command
 * users. If this preference is turned off only shortcuts involving Ctrl/Alt or function keys (Ctrl+F, Ctrl+N, Alt+←/→, F11, arrows and
 * Space) work. Default ON. The store follows the `bs.quietReading` pattern:
 * only `'on'` / `'off'` are valid; a missing or broken value falls to the default.
 */

export const SINGLE_KEYS_STORAGE_KEY = 'bs.reader.singleKeys';
export const DEFAULT_SINGLE_KEYS = true;

export function readSingleKeys(): boolean {
  if (typeof window === 'undefined') return DEFAULT_SINGLE_KEYS;
  try {
    const stored = window.localStorage.getItem(SINGLE_KEYS_STORAGE_KEY);
    if (stored === 'off') return false;
    if (stored === 'on') return true;
    return DEFAULT_SINGLE_KEYS;
  } catch {
    return DEFAULT_SINGLE_KEYS;
  }
}

export function writeSingleKeys(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SINGLE_KEYS_STORAGE_KEY, enabled ? 'on' : 'off');
  } catch {
    // Storage is disabled; the preference lives only in this session.
  }
}
