/**
 * PDF margin-crop state: mode (Off / Auto / Manual), margin ratios, automatic measurement.
 *
 * Contract:
 * - `setting` is the UI's instantaneous value (sliders turn smoothly) and is written to the book preference; `crop` is the value the
 *   engine uses. During manual margin adjustment `crop` updates after a short delay (`CROP_APPLY_DEBOUNCE_MS`):
 *   the page is not redrawn at every step while dragging. A mode change applies immediately.
 * - Auto: the blank margin of pages chosen with `sampleCropPages` is measured in the engine
 *   (`measurePageMargins`) and the MEDIAN per margin is taken. The result is written to the book preference; when the book is reopened
 *   the measurement is not repeated (the saved ratios are used). If no content is found at all, no crop is applied and
 *   `measureFailed` is true (a calm hint).
 * - If there is no crop or the engine does not support it (`supported = false`), `crop` is always `null`.
 * - The setting resets when the book changes; the saved setting is applied with `load`.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { PageCrop, ReaderEngine } from '../../readers/engine';
import {
  CROP_MAX_EDGE,
  CROP_OFF,
  activeCrop,
  clampCrop,
  medianCrop,
  sampleCropPages,
  type CropMode,
  type CropSetting,
} from '../../readers/pdf/crop';

/** Redraw delay (ms) while manual margin adjustment continues. */
export const CROP_APPLY_DEBOUNCE_MS = 150;

export type CropEdge = 'l' | 't' | 'r' | 'b';

export interface CropApi {
  /** Does the open book support margin crop (PDF)? */
  supported: boolean;
  /** The UI's instantaneous setting (the value written to the book preference). */
  setting: CropSetting;
  /** Effective crop given to the engine; off/none = `null`. */
  crop: PageCrop | null;
  /** Automatic measurement in progress. */
  measuring: boolean;
  /** Automatic measurement found no content bounds on any page. */
  measureFailed: boolean;
  chooseMode(mode: CropMode): void;
  /** Manual margin adjustment; `percent` 0..40 (at most 40% per margin). */
  setEdge(edge: CropEdge, percent: number): void;
  /** Applies the saved setting (book open); `null` = no crop. */
  load(setting: CropSetting | null): void;
}

export interface UseCropOptions {
  bookId: string | null;
  opened: ReaderEngine | null;
  /** `capabilities.pageCrop`; `false` if there is no engine or it does not support it. */
  supported: boolean;
}

export function useCrop({ bookId, opened, supported }: UseCropOptions): CropApi {
  const [setting, setSetting] = useState<CropSetting>(CROP_OFF);
  const [applied, setApplied] = useState<CropSetting>(CROP_OFF);
  const [measuring, setMeasuring] = useState(false);
  const [measureFailed, setMeasureFailed] = useState(false);
  /** Incremented on each automatic selection; the measurement effect depends on it (works even if the engine arrives later). */
  const [autoTick, setAutoTick] = useState(0);
  const settingRef = useRef(setting);
  settingRef.current = setting;
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = useCallback((): void => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  // The setting resets when the book changes (the saved setting arrives with `load`).
  useEffect(() => {
    clearTimer();
    setSetting(CROP_OFF);
    setApplied(CROP_OFF);
    setMeasuring(false);
    setMeasureFailed(false);
    setAutoTick(0);
  }, [bookId, clearTimer]);

  useEffect(() => clearTimer, [clearTimer]);

  const apply = useCallback(
    (next: CropSetting): void => {
      clearTimer();
      settingRef.current = next;
      setSetting(next);
      setApplied(next);
    },
    [clearTimer],
  );

  const load = useCallback(
    (stored: CropSetting | null): void => {
      setMeasureFailed(false);
      apply(stored ?? CROP_OFF);
      // Auto setting is saved but there are no ratios (the measurement was left unfinished): measure again.
      if (stored !== null && stored.mode === 'auto' && activeCrop(stored) === null) {
        setAutoTick((tick) => tick + 1);
      }
    },
    [apply],
  );

  const chooseMode = useCallback(
    (mode: CropMode): void => {
      setMeasureFailed(false);
      const current = settingRef.current;
      if (mode === 'auto') {
        // The old manual setting stays in place; once the measurement finishes the median replaces it.
        apply({ mode: 'auto', margins: current.margins });
        setAutoTick((tick) => tick + 1);
        return;
      }
      setMeasuring(false);
      apply({ mode, margins: current.margins });
    },
    [apply],
  );

  const setEdge = useCallback(
    (edge: CropEdge, percent: number): void => {
      const value = Number.isFinite(percent)
        ? Math.min(CROP_MAX_EDGE, Math.max(0, percent / 100))
        : 0;
      const current = settingRef.current;
      const next: CropSetting = {
        mode: 'manual',
        margins: clampCrop({ ...current.margins, [edge]: value }),
      };
      settingRef.current = next;
      setSetting(next);
      clearTimer();
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        setApplied(settingRef.current);
      }, CROP_APPLY_DEBOUNCE_MS);
    },
    [clearTimer],
  );

  // Automatic measurement: blank margin of sample pages → per-margin median.
  useEffect(() => {
    if (autoTick === 0 || !supported || opened === null) return;
    const measure = opened.measurePageMargins;
    if (measure === undefined) return;
    const controller = new AbortController();
    setMeasuring(true);
    void (async () => {
      const samples: PageCrop[] = [];
      for (const page of sampleCropPages(opened.pageCount)) {
        if (controller.signal.aborted) return;
        try {
          const margins = await measure.call(opened, page, controller.signal);
          if (margins !== null) samples.push(margins);
        } catch {
          // A single page could not be measured (broken page, cancel): the remaining samples are enough.
          if (controller.signal.aborted) return;
        }
      }
      if (controller.signal.aborted) return;
      const median = medianCrop(samples);
      setMeasuring(false);
      if (median === null) {
        setMeasureFailed(true);
        return;
      }
      // If the user switched to another mode in the meantime, the result is not written.
      if (settingRef.current.mode !== 'auto') return;
      apply({ mode: 'auto', margins: median });
    })();
    return () => {
      controller.abort();
      setMeasuring(false);
    };
  }, [apply, autoTick, opened, supported]);

  const crop = useMemo(() => (supported ? activeCrop(applied) : null), [applied, supported]);

  return { supported, setting, crop, measuring, measureFailed, chooseMode, setEdge, load };
}
