/**
 * Preference for small pixel animations ("Animations", View).
 *
 * Default on. When off `<html data-animations="off">` is written and all
 * `SpriteAnim` elements stop at the first frame (CSS, `sprites.css`). Persistence is the same
 * localStorage pattern as `bs.quietReading`: only `'on'`/`'off'`
 * are valid; a missing or broken value is the default.
 */

export const ANIMATIONS_STORAGE_KEY = 'bs.animations';
export const DEFAULT_ANIMATIONS = true;

/** The stored preference; the default if there is no storage. */
export function readAnimations(): boolean {
  if (typeof window === 'undefined') return DEFAULT_ANIMATIONS;
  try {
    const stored = window.localStorage.getItem(ANIMATIONS_STORAGE_KEY);
    if (stored === 'off') return false;
    if (stored === 'on') return true;
    return DEFAULT_ANIMATIONS;
  } catch {
    return DEFAULT_ANIMATIONS;
  }
}

/** Applies the preference on `<html>` (CSS reads it). */
export function applyAnimations(enabled: boolean): void {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.animations = enabled ? 'on' : 'off';
}

/** User choice: applies and stores; if storage is disabled it lives only in this session. */
export function writeAnimations(enabled: boolean): void {
  applyAnimations(enabled);
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(ANIMATIONS_STORAGE_KEY, enabled ? 'on' : 'off');
  } catch {
    // Storage is disabled; the preference stays applied in this session.
  }
}

/** Applies the saved preference at startup (before React). */
export function initAnimations(): void {
  applyAnimations(readAnimations());
}
