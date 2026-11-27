/**
 * Reader zoom hook.
 *
 * Contract:
 * - `zoom` is a multiplier relative to the "fit to page" scale: 1.00 = fit (today's
 *   behavior). Steps are `ZOOM_STEPS`, the continuous range is `[ZOOM_MIN, ZOOM_MAX]`;
 *   clamping is on the multiplier itself, modes are only labels (`fit-page`,
 *   `fit-width`, `custom`).
 * - The displayed percent is relative to **actual size**: 100% = PDF point
 *   at 72 dpi -> CSS pixel at 96 dpi. The conversion is for display/selection only
 *   (`percentFromZoom`/`zoomFromPercent`); the internal multiplier is still fit-based.
 * - Input: `Ctrl`+wheel (a pinch also produces `ctrlKey`) gives smooth zoom with
 *   `exp(-deltaY*0.0015)`; `+`/`=`/`-` step; `Ctrl+0` fits the page;
 *   `Ctrl+9` fits the width; buttons step. Key mapping is in `readerKeys.ts`,
 *   the wheel here (bound only to the scroll container: library/settings do not use
 *   this hook).
 * - A plain wheel defaults to "scroll": if the page overflows it scrolls natively
 *   (browser); once delta accumulated at the edge passes `EDGE_FLIP_DELTA` it turns
 *   a page; after a turn there is an `EDGE_FLIP_LOCK_MS` inertia lock
 *   (prevents wheel inertia from turning several pages).
 * - Position preservation: the zoom point is the cursor for the wheel and the center of the
 *   visible area for buttons/keyboard; the surface's fractional position `(fx, fy)` is held constant.
 *   The surface size contract is Reader's: `fitCSS x zoom`.
 * - Preview/real render split: every change goes **instantly** through `onPreview`
 *   (CSS `transform: scale()`), and `ZOOM_SETTLE_MS` after the last change a real
 *   render comes once via `onCommit`.
 * - Free zoom: the reader is an infinite desk. Scale is a single state; fitting
 *   ("fit width/page") is only a preset, not a lock: any zoom leaves fit
 *   mode (`custom`). The free range is actual-size percent
 *   (25%-800%, `ZOOM_PERCENT_MIN/MAX`); button/keyboard steps are on percent stops
 *   (`ZOOM_PERCENT_STOPS`, ~10-25% apart), the wheel/pinch is a continuous multiplier. The zoom
 *   point (cursor/pinch/visible-area center) stays put: in single/double page the
 *   surface fraction, in continuous mode the (page, in-page position) anchor (`onZoomAnchor`).
 * - There is no global (book-independent) zoom preference: the value lives in the session.
 *   Per-book persistence is written through `useBookPrefs` (`book_preferences`).
 */

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

import { t } from '../../i18n';

export type ZoomMode = 'fit-page' | 'fit-width' | 'custom';
/** Wheel setting: a plain wheel scrolls (default) or zooms. */
export type ZoomWheelMode = 'scroll' | 'zoom';

/** Wheel setting preference (same localStorage pattern as `bs.readingTheme`). */
export const WHEEL_MODE_STORAGE_KEY = 'bs.wheelMode';
export const DEFAULT_WHEEL_MODE: ZoomWheelMode = 'scroll';

export const ZOOM_STEPS: readonly number[] = [0.5, 0.67, 0.8, 1, 1.25, 1.5, 2, 3, 4];
/**
 * Percent preset list: after the fit modes, actual-size
 * percents. The internal multiplier steps (`ZOOM_STEPS`) are unchanged for the keyboard.
 */
export const ZOOM_PERCENT_PRESETS: readonly number[] = [50, 75, 100, 125, 150, 200, 300, 400];
export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 5;
/** Free zoom range, as actual-size percent. */
export const ZOOM_PERCENT_MIN = 25;
export const ZOOM_PERCENT_MAX = 800;
/**
 * Actual-size percent stops for button/keyboard steps: closely spaced and smooth
 * (~10-25% at low percent, 50-200% at high), covering the whole free range.
 */
export const ZOOM_PERCENT_STOPS: readonly number[] = [
  25, 33, 50, 67, 75, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500, 600, 800,
];
/** Actual size: PDF point is 72 dpi, CSS pixel is 96 dpi. */
export const REAL_SIZE_SCALE = 96 / 72;
/** Announcing a scale change to the screen reader: jittery wheel steps merge within this time (ms). */
export const ZOOM_ANNOUNCE_MS = 400;
/** Switch from gesture to real render: settle time waited after the last change (ms). */
export const ZOOM_SETTLE_MS = 150;
/** `factor = exp(-deltaY * rate)`: wheel delta -> multiplier. */
export const WHEEL_ZOOM_RATE = 0.0015;
/** Wheel delta that must accumulate at a page edge (px). */
export const EDGE_FLIP_DELTA = 240;
/** Time the wheel is ignored after a page turn (ms). */
export const EDGE_FLIP_LOCK_MS = 350;

export interface ZoomSnapshot {
  mode: ZoomMode;
  zoom: number;
}

export interface ZoomApi extends ZoomSnapshot {
  /** Percent label: `Math.round(zoom * 100)` (1.00 = fit baseline). */
  percent: number;
  /** "Fit to page" CSS scale of the current page (CSS px / PDF point). */
  fitPageScale: number;
  stepIn(): void;
  stepOut(): void;
  fitPage(): void;
  fitWidth(): void;
  /** From the preset list (step value); switches to `custom` mode. */
  setZoom(zoom: number): void;
}

export interface ZoomOptions {
  /** Scroll container; the wheel listener and scroll position come from here. */
  hostRef: RefObject<HTMLElement | null>;
  /** The zoomed surface (the page's visual box); the fraction is measured from this box. */
  getSurface: () => HTMLElement | null;
  /** CSS size of the page at its "fit" scale; if missing, preview geometry is skipped. */
  getFit: () => { width: number; height: number } | null;
  /** Instant preview (CSS transform); called synchronously on every change. */
  onPreview: (snapshot: ZoomSnapshot) => void;
  /** Real render request after settling (150 ms). */
  onCommit: (snapshot: ZoomSnapshot) => void;
  /**
   * The zoom point was determined and the scale will change: a view with no surface (continuous mode) captures the
   * (page, in-page position) anchor under the point and adjusts scrolling to it in the new layout.
   * `anchor` is a screen (client) coordinate; `null` = no point.
   */
  onZoomAnchor?: (anchor: { x: number; y: number } | null) => void;
  /** A plain wheel wanted to turn a page at the page edge. */
  onFlipPage?: (direction: 1 | -1) => void;
  /** Fit-width multiplier (fitWidthScale / fitScale); default 1. */
  getFitWidthZoom?: () => number;
  /**
   * Fit-page multiplier; default 1 (in single-page mode the base is already
   * fit-page). In continuous mode the base is fit-width: Ctrl+0
   * gives a multiplier below 1 to fit the whole page into the viewport.
   */
  getFitPageZoom?: () => number;
  /**
   * "Fit to page" CSS scale of the current page (CSS px / PDF point);
   * the actual-size percent is computed from it. 1 if unknown.
   */
  getFitPageScale?: () => number;
  /** Initial mode: `fit-width` in continuous mode, `fit-page` in single page. */
  initialMode?: ZoomMode;
  /** Default `scroll`; `zoom` comes via the wheel setting. */
  wheelMode?: ZoomWheelMode;
  /**
   * Scroll container identity: when the view mode changes the container changes in the DOM;
   * the wheel listener rebinds to the new container when this value changes.
   * If not given the listener stays on the first container (existing single-page behavior).
   */
  hostKey?: unknown;
  /** Test injection: clock for the inertia lock. */
  now?: () => number;
  /**
   * Text formats: Ctrl+wheel and the "zoom" wheel setting change the font size
   * instead of page scale. When given, page zoom is not applied
   * (`capabilities.textZoom`; Reader keeps the font size itself).
   */
  onTextZoom?: (direction: 1 | -1) => void;
}

/** Clamps to the range; a non-finite value falls back to fit. */
export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));
}

/** Is the fit scale (CSS px / PDF point) valid? */
function validScale(fitScale: number | undefined): fitScale is number {
  return fitScale !== undefined && Number.isFinite(fitScale) && fitScale > 0;
}

/**
 * Multiplier bounds of free zoom: the equivalent of actual-size 25%-800%. If the scale is unknown,
 * the old multiplier range. The fit multiplier itself (may be below `ZOOM_MIN`) is unaffected by this bound.
 */
export function zoomBounds(fitScale: number | undefined): { min: number; max: number } {
  if (!validScale(fitScale)) return { min: ZOOM_MIN, max: ZOOM_MAX };
  return {
    min: (ZOOM_PERCENT_MIN / 100) * (REAL_SIZE_SCALE / fitScale),
    max: (ZOOM_PERCENT_MAX / 100) * (REAL_SIZE_SCALE / fitScale),
  };
}

/** Clamps the free (`custom`) multiplier to actual-size bounds; a non-finite value falls back to fit. */
export function clampFreeZoom(zoom: number, fitScale: number | undefined): number {
  if (!Number.isFinite(zoom)) return 1;
  const { min, max } = zoomBounds(fitScale);
  return Math.min(max, Math.max(min, zoom));
}

/**
 * Percent-stop step: the next/previous stop from the current actual-size percent. If the scale is unknown,
 * the old multiplier steps (`nextZoomStep`). If the same value comes back there is no change.
 */
export function nextZoomStop(
  zoom: number,
  direction: 1 | -1,
  fitScale: number | undefined,
): number {
  if (!validScale(fitScale)) return nextZoomStep(zoom, direction);
  const percent = (zoom * fitScale * 100) / REAL_SIZE_SCALE;
  let target: number | undefined;
  if (direction > 0) {
    target = ZOOM_PERCENT_STOPS.find((stop) => stop > percent + 0.5);
    if (target === undefined) target = ZOOM_PERCENT_MAX;
  } else {
    for (let index = ZOOM_PERCENT_STOPS.length - 1; index >= 0; index -= 1) {
      const stop = ZOOM_PERCENT_STOPS[index];
      if (stop !== undefined && stop < percent - 0.5) {
        target = stop;
        break;
      }
    }
    if (target === undefined) target = ZOOM_PERCENT_MIN;
  }
  return clampFreeZoom(((target / 100) * REAL_SIZE_SCALE) / fitScale, fitScale);
}

/**
 * Fit-based multiplier -> actual-size percent (rounded).
 *
 * `fitPageScale` is the current page's "fit to page" CSS scale (CSS px /
 * PDF point). The actual-size scale is `REAL_SIZE_SCALE`: for 100%,
 * `zoom * fitPageScale / REAL_SIZE_SCALE = 1`. If the scale is unknown (0/infinite)
 * the display falls back to the old internal multiplier; bounds are `ZOOM_MIN`/`ZOOM_MAX`.
 */
export function percentFromZoom(zoom: number, fitPageScale: number): number {
  if (!Number.isFinite(fitPageScale) || fitPageScale <= 0) return Math.round(clampZoom(zoom) * 100);
  // If the scale is known the percent states the real scale; the old multiplier ceiling (5) is not applied (up to 800%).
  const safe = Number.isFinite(zoom) ? Math.max(0, zoom) : 1;
  return Math.round((safe * fitPageScale * 100) / REAL_SIZE_SCALE);
}

/**
 * Actual-size percent -> fit-based multiplier; clamped to `ZOOM_MIN`/`ZOOM_MAX`.
 * If the scale is unknown the old internal percent mapping is used.
 */
export function zoomFromPercent(percent: number, fitPageScale: number): number {
  if (!Number.isFinite(percent)) return 1;
  if (!Number.isFinite(fitPageScale) || fitPageScale <= 0) return clampZoom(percent / 100);
  return clampFreeZoom(((percent / 100) * REAL_SIZE_SCALE) / fitPageScale, fitPageScale);
}

/**
 * Visible label of the percent control: the mode name in fit mode, the rounded
 * actual-size percent in free zoom. The toolbar (`ZoomControl`) and the View popover
 * use the same helper; there is no copy.
 */
export function zoomLabel(zoom: Pick<ZoomApi, 'mode' | 'zoom' | 'fitPageScale'>): string {
  if (zoom.mode === 'fit-width') return t('reader.zoom.fitWidth');
  if (zoom.mode === 'fit-page') return t('reader.zoom.fit');
  return t('reader.zoom.percent', {
    percent: percentFromZoom(zoom.zoom, zoom.fitPageScale),
  });
}

/** Is the stored value a valid wheel setting? If not, the default is used. */
export function isZoomWheelMode(value: string | null | undefined): value is ZoomWheelMode {
  return value === 'scroll' || value === 'zoom';
}

/** Saved preference: an invalid/missing/unreachable value falls back to the default "scroll". */
export function readWheelMode(): ZoomWheelMode {
  if (typeof window === 'undefined') return DEFAULT_WHEEL_MODE;
  try {
    const stored = window.localStorage.getItem(WHEEL_MODE_STORAGE_KEY);
    return isZoomWheelMode(stored) ? stored : DEFAULT_WHEEL_MODE;
  } catch {
    return DEFAULT_WHEEL_MODE;
  }
}

/** Writes the preference; silently swallowed if storage is disabled (rule: try/catch required). */
export function writeWheelMode(mode: ZoomWheelMode): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(WHEEL_MODE_STORAGE_KEY, mode);
  } catch {
    // Storage is disabled; the preference lives only in this session.
  }
}

/**
 * The next/previous value in the step catalog; outside the catalog it goes to the range bound
 * (`ZOOM_MIN`/`ZOOM_MAX`). If the same value comes back there is no change.
 */
export function nextZoomStep(zoom: number, direction: 1 | -1): number {
  if (direction > 0) {
    for (const step of ZOOM_STEPS) {
      if (step > zoom + 1e-9) return step;
    }
    return ZOOM_MAX;
  }
  for (let index = ZOOM_STEPS.length - 1; index >= 0; index -= 1) {
    const step = ZOOM_STEPS[index];
    if (step !== undefined && step < zoom - 1e-9) return step;
  }
  return ZOOM_MIN;
}

/** Wheel delta -> multiplier (wheel up is negative delta: zooms in). */
export function wheelZoomFactor(deltaY: number): number {
  return Math.exp(-deltaY * WHEEL_ZOOM_RATE);
}

/** Converts wheel delta to pixels (devices in line/page mode). */
function wheelDelta(event: WheelEvent, host: HTMLElement): number {
  const unit =
    event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? Math.max(host.clientHeight, 1) : 1;
  return event.deltaY * unit;
}

/** Clamps the scroll position to the valid range; keeps the value if there is no measurement (jsdom). */
function clampScroll(value: number, scrollSize: number, clientSize: number): number {
  if (scrollSize <= 0 || clientSize <= 0) return value;
  return Math.max(0, Math.min(value, Math.max(0, scrollSize - clientSize)));
}

interface Point {
  x: number;
  y: number;
}

export function useZoom(options: ZoomOptions): ZoomApi {
  const [state, setState] = useState<ZoomSnapshot>({
    mode: options.initialMode ?? 'fit-page',
    zoom: 1,
  });
  const stateRef = useRef(state);
  stateRef.current = state;
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const settleRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const edgeRef = useRef<{ direction: 0 | 1 | -1; delta: number; lockUntil: number }>({
    direction: 0,
    delta: 0,
    lockUntil: 0,
  });

  const clearSettle = useCallback((): void => {
    if (settleRef.current !== null) {
      clearTimeout(settleRef.current);
      settleRef.current = null;
    }
  }, []);

  useEffect(() => clearSettle, [clearSettle]);

  const scheduleCommit = useCallback((): void => {
    clearSettle();
    settleRef.current = setTimeout(() => {
      settleRef.current = null;
      optionsRef.current.onCommit(stateRef.current);
    }, ZOOM_SETTLE_MS);
  }, [clearSettle]);

  /** Center of the visible area (zoom point for button/keyboard). */
  const viewportCenter = (): Point | null => {
    const host = optionsRef.current.hostRef.current;
    if (host === null) return null;
    const rect = host.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  };

  const apply = useCallback(
    (next: ZoomSnapshot, anchor: Point | null): void => {
      const current = stateRef.current;
      if (next.mode === current.mode && next.zoom === current.zoom) return;
      const { hostRef, getSurface, onPreview } = optionsRef.current;
      const host = hostRef.current;
      const surface = getSurface();
      // Fraction BEFORE the preview: the point's relative position on the surface.
      let fraction: { fx: number; fy: number } | null = null;
      if (host !== null && surface !== null && anchor !== null) {
        const rect = surface.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          fraction = {
            fx: (anchor.x - rect.left) / rect.width,
            fy: (anchor.y - rect.top) / rect.height,
          };
        }
      }
      optionsRef.current.onZoomAnchor?.(anchor);
      stateRef.current = next;
      setState(next);
      onPreview(next);
      // Scroll AFTER the preview: the surface moved to its new size, keep the fraction
      // at the same point (in-page position preserved within +/-1 px).
      if (host !== null && surface !== null && anchor !== null && fraction !== null) {
        const rect = surface.getBoundingClientRect();
        host.scrollLeft = clampScroll(
          rect.left + host.scrollLeft + fraction.fx * rect.width - anchor.x,
          host.scrollWidth,
          host.clientWidth,
        );
        host.scrollTop = clampScroll(
          rect.top + host.scrollTop + fraction.fy * rect.height - anchor.y,
          host.scrollHeight,
          host.clientHeight,
        );
      }
      scheduleCommit();
    },
    [scheduleCommit],
  );

  const zoomAt = useCallback(
    (zoom: number, mode: ZoomMode, anchor: Point | null): void => {
      // The fit multiplier (baseline) stays in its own bounds; free scale is clamped to actual-size 25%-800%.
      const next =
        mode === 'custom'
          ? clampFreeZoom(zoom, optionsRef.current.getFitPageScale?.())
          : clampZoom(zoom);
      apply({ mode, zoom: next }, anchor);
    },
    [apply],
  );

  const stepIn = (): void => {
    zoomAt(
      nextZoomStop(stateRef.current.zoom, 1, optionsRef.current.getFitPageScale?.()),
      'custom',
      viewportCenter(),
    );
  };
  const stepOut = (): void => {
    zoomAt(
      nextZoomStop(stateRef.current.zoom, -1, optionsRef.current.getFitPageScale?.()),
      'custom',
      viewportCenter(),
    );
  };
  const fitPage = (): void => {
    zoomAt(optionsRef.current.getFitPageZoom?.() ?? 1, 'fit-page', viewportCenter());
  };
  const fitWidth = (): void => {
    zoomAt(optionsRef.current.getFitWidthZoom?.() ?? 1, 'fit-width', viewportCenter());
  };
  const setZoom = (zoom: number): void => {
    zoomAt(zoom, 'custom', viewportCenter());
  };

  const onWheel = useCallback(
    (event: WheelEvent): void => {
      const option = optionsRef.current;
      const host = option.hostRef.current;
      if (host === null) return;
      const delta = wheelDelta(event, host);
      // In text formats zoom is the font size (not page scale).
      if (option.onTextZoom !== undefined && (event.ctrlKey || option.wheelMode === 'zoom')) {
        event.preventDefault();
        if (delta !== 0) option.onTextZoom(delta > 0 ? -1 : 1);
        return;
      }
      // Ctrl+wheel (and pinch) zooms under both wheel settings.
      if (event.ctrlKey) {
        event.preventDefault();
        if (delta === 0) return;
        zoomAt(stateRef.current.zoom * wheelZoomFactor(delta), 'custom', {
          x: event.clientX,
          y: event.clientY,
        });
        return;
      }
      if (option.wheelMode === 'zoom') {
        event.preventDefault();
        if (delta === 0) return;
        zoomAt(stateRef.current.zoom * wheelZoomFactor(delta), 'custom', {
          x: event.clientX,
          y: event.clientY,
        });
        return;
      }
      // "Scroll" (default): NO preventDefault; if the page overflows the browser
      // scrolls. Only intent accumulated at the page edge turns a page.
      if (delta === 0) return;
      const direction: 1 | -1 = delta > 0 ? 1 : -1;
      const atEdge =
        direction > 0
          ? host.scrollHeight - host.scrollTop - host.clientHeight <= 1
          : host.scrollTop <= 1;
      const edge = edgeRef.current;
      if (!atEdge) {
        edge.direction = 0;
        edge.delta = 0;
        return;
      }
      const now = option.now?.() ?? Date.now();
      if (now < edge.lockUntil) return;
      if (edge.direction !== direction) {
        edge.direction = direction;
        edge.delta = 0;
      }
      edge.delta += Math.abs(delta);
      if (edge.delta < EDGE_FLIP_DELTA) return;
      edge.delta = 0;
      edge.lockUntil = now + EDGE_FLIP_LOCK_MS;
      option.onFlipPage?.(direction);
    },
    [zoomAt],
  );
  const wheelRef = useRef(onWheel);
  wheelRef.current = onWheel;
  const hostKey = options.hostKey;

  useEffect(() => {
    const host = optionsRef.current.hostRef.current;
    if (host === null) return;
    const listener = (event: WheelEvent): void => wheelRef.current(event);
    host.addEventListener('wheel', listener, { passive: false });
    return () => host.removeEventListener('wheel', listener);
  }, [hostKey]);

  return {
    mode: state.mode,
    zoom: state.zoom,
    percent: Math.round(state.zoom * 100),
    fitPageScale: options.getFitPageScale?.() ?? 1,
    stepIn,
    stepOut,
    fitPage,
    fitWidth,
    setZoom,
  };
}
