/**
 * Reader view mode.
 *
 * Contract:
 * - `continuous` (continuous vertical scroll) is the **default**.
 * - `single` is the single-page path; `spread` (two pages) falls back to single page
 *   until it is implemented. This module carries only the mode names and the preference, it makes no render decision.
 * - The preference is stored under the `bs.viewMode` key; the pattern is the same as the
 *   `bs.wheelMode` helpers in `useZoom.ts` (invalid/missing/unreachable → default).
 * - A user who has a saved preference is not affected: `readViewMode` returns the valid
 *   value in storage; the default is used only if storage is empty/invalid.
 *
 * Persistence: localStorage holds only the user preference (it is not personal
 * data). If storage is disabled the preference silently falls back to the default.
 */

export type ViewMode = 'single' | 'continuous' | 'spread';

/** The default mode is continuous vertical scroll (a saved preference takes priority). */
export const DEFAULT_VIEW_MODE: ViewMode = 'continuous';
export const VIEW_MODE_STORAGE_KEY = 'bs.viewMode';

/** Is the value in storage a valid view mode? If invalid the default is used. */
export function isViewMode(value: string | null | undefined): value is ViewMode {
  return value === 'single' || value === 'continuous' || value === 'spread';
}

/** Saved preference: an invalid/missing/unreachable storage value falls back to the default. */
export function readViewMode(): ViewMode {
  if (typeof window === 'undefined') return DEFAULT_VIEW_MODE;
  try {
    const stored = window.localStorage.getItem(VIEW_MODE_STORAGE_KEY);
    return isViewMode(stored) ? stored : DEFAULT_VIEW_MODE;
  } catch {
    return DEFAULT_VIEW_MODE;
  }
}

/** Writes the preference; swallowed silently if storage is disabled (rule: try/catch is mandatory). */
export function writeViewMode(mode: ViewMode): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode);
  } catch {
    // Storage is disabled; the preference lives only in this session.
  }
}
