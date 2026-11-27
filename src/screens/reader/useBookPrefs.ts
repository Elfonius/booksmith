/**
 * Per-book view preferences: `book_prefs_get` / `book_prefs_set`.
 *
 * Contract:
 * - When a book opens, `view_mode`, `zoom`, `fit` are read and applied with `onLoad`.
 *   If there is no/broken record, the general preference (the caller's current values) is kept.
 * - When the user changes mode, fit or percentage, only the **changed fields** are written
 *   with an 800 ms debounce (`zoom` is meaningful only when `fit = actual`;
 *   zoom is not written in fit modes).
 * - When the book changes, the pending write is flushed first; the new book's
 *   preferences are read after that.
 * - All IPC errors are swallowed: writing preferences never breaks reading.
 * - The timer and the in-flight promise are cleaned up; on unmount the pending write is flushed.
 *
 * The `zoom` value is the actual-size multiplier (1.0 = 100%); the internal multiplier
 * conversion is done with `zoomFromPercent`/`percentFromZoom`.
 */

import { useCallback, useEffect, useRef } from 'react';

import type { BookPreferencesInput, BookPreferencesSummary, Ipc } from '../../ipc';
import type { ReadingDirection } from '../../readers/engine';
import { cropFromMarginsJson, cropToMarginsJson, type CropSetting } from '../../readers/pdf/crop';
import type { ZoomMode } from './useZoom';
import type { ViewMode } from './viewMode';

/** Preference write debounce time (ms). */
export const BOOK_PREFS_DEBOUNCE_MS = 800;
/** Upper bound for zoom in Rust `book_preferences` (`MAX_ZOOM`). */
export const BOOK_PREFS_MAX_ZOOM = 64;

/** Fit markers in the book preference. */
export type BookFit = 'width' | 'page' | 'actual';

export interface BookPrefsValues {
  viewMode: ViewMode;
  fit: BookFit;
  /** Actual-size multiplier (1.0 = 100%). */
  zoom: number;
  /**
   * The reading direction the user chose (`book_preferences.reading_mode`: `ltr`/`rtl`);
   * `null`/absent = no explicit choice (the file's suggestion or left-to-right applies).
   * Filled only for engines with a direction option (comics); never written for PDF.
   */
  direction?: ReadingDirection | null;
  /**
   * PDF margin-crop setting; stored in `book_preferences.margins_json` as `{v:1, crop:{...}}`
   * (Rust only requires valid JSON: no new column/migration). Filled only for engines that support crop.
   */
  crop?: CropSetting;
}

export interface BookPrefsOverride {
  viewMode: ViewMode | null;
  fit: BookFit | null;
  zoom: number | null;
  /** Present only if a valid direction is saved. */
  direction?: ReadingDirection;
  /** Present only if a valid crop setting is saved. */
  crop?: CropSetting;
}

/** Is the `reading_mode` marker a valid reading direction? */
export function directionFromPref(value: string | null | undefined): ReadingDirection | null {
  return value === 'ltr' || value === 'rtl' ? value : null;
}

type BookPrefsIpc = Pick<Ipc, 'call'>;

export interface UseBookPrefsOptions {
  ipc: BookPrefsIpc;
  bookId: string | null;
  /** The caller's current view values (coming from the general preference). */
  values: BookPrefsValues;
  /** The book preference was read; only filled fields are applied. */
  onLoad(prefs: BookPrefsOverride): void;
}

/** Book-preference marker for the current zoom mode. */
export function fitFromZoomMode(mode: ZoomMode): BookFit {
  if (mode === 'fit-width') return 'width';
  if (mode === 'fit-page') return 'page';
  return 'actual';
}

/** Is the book-preference marker valid? */
export function isBookFit(value: string | null | undefined): value is BookFit {
  return value === 'width' || value === 'page' || value === 'actual';
}

/** Saved view mode; `null` if invalid/absent (the general preference is kept). */
export function viewModeFromPref(value: string | null | undefined): ViewMode | null {
  return value === 'single' || value === 'continuous' || value === 'spread' ? value : null;
}

/** Zoom mode from the fit marker; `null` if invalid. */
export function zoomModeFromFit(fit: BookFit | null): ZoomMode | null {
  if (fit === 'width') return 'fit-width';
  if (fit === 'page') return 'fit-page';
  if (fit === 'actual') return 'custom';
  return null;
}

/** Is the zoom positive, finite and within the Rust bound (`MAX_ZOOM = 64`)? */
export function isBookPrefsZoom(value: number | null | undefined): value is number {
  return (
    typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= BOOK_PREFS_MAX_ZOOM
  );
}

/**
 * Converts the `book_prefs_get` response into a safe overlay. Unknown/broken
 * fields fall to `null`; the caller keeps its general preference.
 */
export function bookPrefsFromSummary(summary: BookPreferencesSummary | null): BookPrefsOverride {
  if (summary === null) return { viewMode: null, fit: null, zoom: null };
  const viewMode = viewModeFromPref(summary.view_mode);
  const fit = isBookFit(summary.fit)
    ? summary.fit
    : isBookPrefsZoom(summary.zoom)
      ? 'actual'
      : null;
  const zoom = isBookPrefsZoom(summary.zoom) ? summary.zoom : null;
  const direction = directionFromPref(summary.reading_mode);
  const crop = cropFromMarginsJson(summary.margins_json);
  return {
    viewMode,
    fit,
    zoom,
    ...(direction === null ? {} : { direction }),
    ...(crop === null ? {} : { crop }),
  };
}

function zoomChanged(previous: BookPrefsValues, next: BookPrefsValues): boolean {
  // In fit modes the percentage derives from the fit scale; it is not persisted.
  if (next.fit !== 'actual') return false;
  return Math.abs(previous.zoom - next.zoom) > 1e-9;
}

/** Only the fields that changed between two value sets; `null` if there is no change. */
export function changedBookPrefs(
  previous: BookPrefsValues,
  next: BookPrefsValues,
): BookPrefsOverride | null {
  const viewMode = previous.viewMode === next.viewMode ? null : next.viewMode;
  const fit = previous.fit === next.fit ? null : next.fit;
  const zoom = zoomChanged(previous, next) ? next.zoom : null;
  // Direction is written only when an explicit choice changes (a `null` choice is not written).
  const direction =
    next.direction != null && next.direction !== previous.direction ? next.direction : null;
  // The crop setting is written only when it really changes (same JSON = no change).
  const crop =
    next.crop !== undefined &&
    cropToMarginsJson(next.crop) !==
      cropToMarginsJson(previous.crop ?? { mode: 'off', margins: { l: 0, t: 0, r: 0, b: 0 } })
      ? next.crop
      : null;
  if (viewMode === null && fit === null && zoom === null && direction === null && crop === null) {
    return null;
  }
  return {
    viewMode,
    fit,
    zoom,
    ...(direction === null ? {} : { direction }),
    ...(crop === null ? {} : { crop }),
  };
}

/** Converts changed fields into `book_prefs_set` input (only filled fields). */
export function bookPrefsInput(changes: BookPrefsOverride): BookPreferencesInput {
  return {
    reading_theme_id: null,
    font_scale: null,
    line_height: null,
    margins_json: changes.crop === undefined ? null : cropToMarginsJson(changes.crop),
    reading_mode: changes.direction ?? null,
    view_mode: changes.viewMode,
    zoom: changes.zoom,
    fit: changes.fit,
    clear: [],
  };
}

/** Lays the overlay over the caller's values (loaded fields win). */
export function resolveBookPrefs(
  fallback: BookPrefsValues,
  override: BookPrefsOverride,
): BookPrefsValues {
  const resolved: BookPrefsValues = {
    viewMode: override.viewMode ?? fallback.viewMode,
    fit: override.fit ?? fallback.fit,
    zoom: override.zoom ?? fallback.zoom,
  };
  const direction = override.direction ?? fallback.direction;
  const crop = override.crop ?? fallback.crop;
  return {
    ...resolved,
    ...(direction === undefined ? {} : { direction }),
    ...(crop === undefined ? {} : { crop }),
  };
}

/**
 * Reads book preferences and writes changes with a debounce. On a `bookId`
 * change the old book's pending write is flushed first.
 */
export function useBookPrefs(options: UseBookPrefsOptions): void {
  const ipcRef = useRef(options.ipc);
  ipcRef.current = options.ipc;
  const valuesRef = useRef(options.values);
  valuesRef.current = options.values;
  const onLoadRef = useRef(options.onLoad);
  onLoadRef.current = options.onLoad;
  const { viewMode, fit, zoom, direction, crop } = options.values;

  /** Last known written/read values; the diff base. */
  const baselineRef = useRef<BookPrefsValues | null>(null);
  /** Pending (not yet written) changes and the book they belong to. */
  const pendingRef = useRef<BookPrefsOverride | null>(null);
  const pendingBookRef = useRef<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Write chain: the new book's read starts after the old write. */
  const inFlightRef = useRef<Promise<void>>(Promise.resolve());

  const clearTimer = useCallback((): void => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const flush = useCallback((): Promise<void> => {
    clearTimer();
    const pending = pendingRef.current;
    const bookId = pendingBookRef.current;
    pendingRef.current = null;
    pendingBookRef.current = null;
    if (pending === null || bookId === null) return inFlightRef.current;
    const input = bookPrefsInput(pending);
    inFlightRef.current = inFlightRef.current.then(async () => {
      try {
        await ipcRef.current.call('book_prefs_set', { bookId, input });
      } catch {
        // Writing preferences does not break reading; the next change tries a new write.
      }
    });
    return inFlightRef.current;
  }, [clearTimer]);

  // Book change: flush the pending write, then read the new preferences.
  useEffect(() => {
    let active = true;
    // Chain the old book's pending write immediately; the new book's diff base
    // and pending changes are reset in the same turn (the old write is not lost).
    const flushing = flush();
    baselineRef.current = null;
    pendingRef.current = null;
    pendingBookRef.current = null;
    clearTimer();
    void (async () => {
      await flushing;
      if (options.bookId === null) return;
      let summary: BookPreferencesSummary | null = null;
      try {
        summary = await ipcRef.current.call('book_prefs_get', {
          bookId: options.bookId,
        });
      } catch {
        return;
      }
      if (!active) return;
      const override = bookPrefsFromSummary(summary);
      baselineRef.current = resolveBookPrefs(valuesRef.current, override);
      try {
        onLoadRef.current(override);
      } catch {
        // An app error does not carry the preference read into the reading flow.
      }
    })();
    return () => {
      active = false;
    };
  }, [clearTimer, flush, options.bookId]);

  // Value change: accumulate only the changed fields and write with a debounce.
  useEffect(() => {
    const baseline = baselineRef.current;
    if (options.bookId === null || baseline === null) return;
    const values: BookPrefsValues = {
      viewMode,
      fit,
      zoom,
      ...(direction === undefined ? {} : { direction }),
      ...(crop === undefined ? {} : { crop }),
    };
    const changes = changedBookPrefs(baseline, values);
    if (changes === null) {
      pendingRef.current = null;
      pendingBookRef.current = null;
      clearTimer();
      return;
    }
    pendingRef.current = changes;
    pendingBookRef.current = options.bookId;
    clearTimer();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      baselineRef.current = valuesRef.current;
      void flush();
    }, BOOK_PREFS_DEBOUNCE_MS);
  }, [clearTimer, crop, direction, fit, flush, options.bookId, viewMode, zoom]);

  // A pending preference write is not lost on unmount.
  useEffect(() => () => void flush(), [flush]);
}
