// @vitest-environment jsdom

/**
 * Reader zoom.
 *
 * Red-first gate: this file runs RED before `useZoom.ts` is written. Contract:
 * - `zoom` is a multiplier relative to the "fit page" scale (1 = fit).
 * - `Ctrl`+wheel and the step buttons step within `ZOOM_STEPS`, the continuous
 *   range is `[0.25, 5]`.
 * - A plain wheel does not change zoom in the default "scroll" mode; if the delta accumulated
 *   at the page boundary is ≥ 240 px it turns the page once, then there is a 350 ms
 *   inertia lock.
 * - The zoom point is the cursor for the wheel, the center of the visible area for the button/keyboard;
 *   the in-page fractional position is preserved within ±1 px.
 *
 * The stage is built in jsdom: there is no real layout; `clientWidth`, `scrollTop` and
 * `getBoundingClientRect` are read from the stage state. The same contract as product code:
 * surface size = fit size × zoom (Reader writes this size in the preview).
 */

import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { createElement, useEffect, useRef, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readerKeyAction, type ReaderKeyAction } from '../readerKeys';
import {
  DEFAULT_WHEEL_MODE,
  EDGE_FLIP_DELTA,
  EDGE_FLIP_LOCK_MS,
  REAL_SIZE_SCALE,
  WHEEL_MODE_STORAGE_KEY,
  ZOOM_MAX,
  ZOOM_MIN,
  ZOOM_PERCENT_MAX,
  ZOOM_PERCENT_MIN,
  ZOOM_PERCENT_STOPS,
  ZOOM_STEPS,
  clampFreeZoom,
  nextZoomStop,
  percentFromZoom,
  readWheelMode,
  zoomBounds,
  useZoom,
  writeWheelMode,
  type ZoomApi,
  type ZoomSnapshot,
} from './useZoom';

// ---------------------------------------------------------------- stage

interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

function asDomRect(rect: Rect): DOMRect {
  const { left, top, width, height } = rect;
  return {
    left,
    top,
    width,
    height,
    x: left,
    y: top,
    right: left + width,
    bottom: top + height,
    toJSON: () => rect,
  } as DOMRect;
}

interface Stage {
  host: HTMLDivElement;
  surface: HTMLDivElement;
  fit: { width: number; height: number };
  size: { width: number; height: number };
  scroll: { left: number; top: number };
  previews: ZoomSnapshot[];
  commits: ZoomSnapshot[];
  flips: Array<1 | -1>;
  /** `now` injection: the inertia lock is measured by this clock. */
  clock: { value: number };
  preview(snapshot: ZoomSnapshot): void;
}

/** 800×600 visible box; 1200×1600 fit page (an overflowing page). */
function createStage(): Stage {
  const host = document.createElement('div');
  const surface = document.createElement('div');
  const stage: Stage = {
    host,
    surface,
    fit: { width: 1200, height: 1600 },
    size: { width: 1200, height: 1600 },
    scroll: { left: 0, top: 0 },
    previews: [],
    commits: [],
    flips: [],
    clock: { value: 1000 },
    preview(snapshot: ZoomSnapshot): void {
      stage.previews.push(snapshot);
      stage.size = {
        width: stage.fit.width * snapshot.zoom,
        height: stage.fit.height * snapshot.zoom,
      };
    },
  };
  Object.defineProperty(host, 'clientWidth', { configurable: true, get: () => 800 });
  Object.defineProperty(host, 'clientHeight', { configurable: true, get: () => 600 });
  Object.defineProperty(host, 'scrollWidth', {
    configurable: true,
    get: () => stage.size.width,
  });
  Object.defineProperty(host, 'scrollHeight', {
    configurable: true,
    get: () => stage.size.height,
  });
  Object.defineProperty(host, 'scrollLeft', {
    configurable: true,
    get: () => stage.scroll.left,
    set: (value: number) => {
      const max = Math.max(0, stage.size.width - 800);
      stage.scroll.left = Math.max(0, Math.min(value, max));
    },
  });
  Object.defineProperty(host, 'scrollTop', {
    configurable: true,
    get: () => stage.scroll.top,
    set: (value: number) => {
      const max = Math.max(0, stage.size.height - 600);
      stage.scroll.top = Math.max(0, Math.min(value, max));
    },
  });
  host.getBoundingClientRect = () => asDomRect({ left: 0, top: 0, width: 800, height: 600 });
  surface.getBoundingClientRect = () =>
    asDomRect({
      left: -stage.scroll.left,
      top: -stage.scroll.top,
      width: stage.size.width,
      height: stage.size.height,
    });
  return stage;
}

// ---------------------------------------------------------------- harness

interface HarnessProps {
  stage: Stage;
  /** The zoom multiplier when the page is fit to width (engine fitWidthScale / fitScale). */
  fitWidthZoom?: number;
  onApi(api: ZoomApi): void;
  wheelMode?: 'scroll' | 'zoom';
  /** fit scale (CSS px / PDF point); if given, steps and bounds are in actual-size percent. */
  fitPageScale?: number;
  onZoomAnchor?: (anchor: { x: number; y: number } | null) => void;
}

function zoomActionOf(event: KeyboardEvent): ReaderKeyAction {
  const target = event.target instanceof HTMLElement ? event.target : null;
  return readerKeyAction({
    key: event.key,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    defaultPrevented: event.defaultPrevented,
    targetTag: target?.tagName.toUpperCase() ?? '',
    targetRole: target?.getAttribute('role') ?? null,
    targetEditable: target?.isContentEditable ?? false,
    searchOpen: false,
  });
}

/**
 * Reader's real wiring: `readerKeyAction` → `useZoom` actions. The hook
 * does not put nodes in the DOM; the scroll container and surface come from the stage.
 */
function Harness({
  stage,
  fitWidthZoom = 1.4,
  onApi,
  wheelMode = 'scroll',
  fitPageScale,
  onZoomAnchor,
}: HarnessProps): ReactNode {
  const hostRef = useRef<HTMLElement | null>(stage.host);
  const api = useZoom({
    hostRef,
    getSurface: () => stage.surface,
    getFit: () => stage.fit,
    getFitWidthZoom: () => fitWidthZoom,
    onPreview: (snapshot) => stage.preview(snapshot),
    onCommit: (snapshot) => stage.commits.push(snapshot),
    onFlipPage: (direction) => stage.flips.push(direction),
    ...(fitPageScale === undefined ? {} : { getFitPageScale: () => fitPageScale }),
    ...(onZoomAnchor === undefined ? {} : { onZoomAnchor }),
    wheelMode,
    now: () => stage.clock.value,
  });
  onApi(api);

  const apiRef = useRef(api);
  apiRef.current = api;
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const action = zoomActionOf(event);
      if (action === null) return;
      event.preventDefault();
      if (action === 'zoom-in') apiRef.current.stepIn();
      else if (action === 'zoom-out') apiRef.current.stepOut();
      else if (action === 'zoom-fit-page') apiRef.current.fitPage();
      else if (action === 'zoom-fit-width') apiRef.current.fitWidth();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  return null;
}

interface Mounted {
  stage: Stage;
  /** The current api refreshed on every draw (state is read after actions). */
  readonly api: ZoomApi;
}

function mount(
  stage = createStage(),
  props: Partial<Omit<HarnessProps, 'stage' | 'onApi'>> = {},
): Mounted {
  const box: { api: ZoomApi | null } = { api: null };
  render(
    createElement(Harness, {
      stage,
      ...props,
      onApi: (value: ZoomApi) => {
        box.api = value;
      },
    }),
  );
  if (box.api === null) throw new Error('useZoom did not return an api.');
  return {
    stage,
    get api(): ZoomApi {
      const current = box.api;
      if (current === null) throw new Error('useZoom did not return an api.');
      return current;
    },
  };
}

function run(action: () => void): void {
  act(() => action());
}

function wheel(stage: Stage, init: WheelEventInit): boolean {
  return fireEvent.wheel(stage.host, init);
}

afterEach(() => {
  cleanup();
});

// ---------------------------------------------------------------- tests

describe('useZoom — girdi ve sınırlar', () => {
  it('ctrl_wheel_up_zooms_in_clamped_5', () => {
    const mounted = mount();
    const { stage } = mounted;
    for (let index = 0; index < 60; index += 1) {
      wheel(stage, { deltaY: -100, ctrlKey: true });
    }
    expect(mounted.api.zoom).toBe(ZOOM_MAX);
    expect(mounted.api.mode).toBe('custom');
    expect(stage.previews.at(-1)?.zoom).toBe(ZOOM_MAX);
  });

  it('plain_wheel_never_changes_zoom_in_scroll_mode', () => {
    const mounted = mount();
    const { stage } = mounted;
    stage.scroll.top = 100; // the page overflows: not at the boundary
    const notPrevented = wheel(stage, { deltaY: -100 });
    expect(notPrevented).toBe(true);
    expect(mounted.api.zoom).toBe(1);
    expect(mounted.api.mode).toBe('fit-page');
    expect(stage.flips).toEqual([]);
    expect(stage.previews).toEqual([]);
  });

  it('step_buttons_follow_zoom_steps', () => {
    const mounted = mount();
    const seen: number[] = [];
    run(() => mounted.api.stepIn());
    seen.push(mounted.api.zoom);
    run(() => mounted.api.stepIn());
    seen.push(mounted.api.zoom);
    run(() => mounted.api.stepIn());
    seen.push(mounted.api.zoom);
    run(() => mounted.api.stepOut());
    seen.push(mounted.api.zoom);
    expect(seen).toEqual([1.25, 1.5, 2, 1.5]);

    run(() => mounted.api.fitPage());
    run(() => mounted.api.stepOut());
    expect(mounted.api.zoom).toBe(0.8);
    for (let index = 0; index < 20; index += 1) run(() => mounted.api.stepOut());
    expect(mounted.api.zoom).toBe(ZOOM_MIN);
    for (let index = 0; index < 20; index += 1) run(() => mounted.api.stepIn());
    expect(mounted.api.zoom).toBe(ZOOM_MAX);
    // The steps are the catalog itself (0.25/5 is only clamping).
    expect(ZOOM_STEPS).toEqual([0.5, 0.67, 0.8, 1, 1.25, 1.5, 2, 3, 4]);
  });

  it('ctrl_zero_resets_to_fit_page', () => {
    const mounted = mount();
    run(() => mounted.api.stepIn());
    run(() => mounted.api.stepIn());
    expect(mounted.api.zoom).toBe(1.5);
    expect(fireEvent.keyDown(document, { key: '0', ctrlKey: true })).toBe(false);
    expect(mounted.api.mode).toBe('fit-page');
    expect(mounted.api.zoom).toBe(1);
    // Ctrl+9 fits to width (fitWidthScale / fitScale = 1.4).
    expect(fireEvent.keyDown(document, { key: '9', ctrlKey: true })).toBe(false);
    expect(mounted.api.mode).toBe('fit-width');
    expect(mounted.api.zoom).toBeCloseTo(1.4, 10);
  });

  it('anchor_fraction_preserved_after_zoom', () => {
    const mounted = mount();
    const { stage } = mounted;
    stage.scroll.left = 200;
    stage.scroll.top = 400;
    const anchor = { x: 400, y: 300 }; // center of the visible area
    const before = stage.surface.getBoundingClientRect();
    const fx = (anchor.x - before.left) / before.width;
    const fy = (anchor.y - before.top) / before.height;

    run(() => mounted.api.stepIn()); // 1 → 1.25

    const after = stage.surface.getBoundingClientRect();
    const anchorPx = {
      x: after.left + fx * after.width,
      y: after.top + fy * after.height,
    };
    expect(Math.abs(anchorPx.x - anchor.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(anchorPx.y - anchor.y)).toBeLessThanOrEqual(1);
    expect(stage.scroll.left).toBe(350);
    expect(stage.scroll.top).toBe(575);
  });
});

/**
 * Wheel setting. `scroll` is the default; when `zoom`
 * is selected a plain wheel (without Ctrl) zooms. `Ctrl`+wheel zooms in both
 * settings and blocks the page's own scrolling.
 */
describe('useZoom — tekerlek ayarı (UR10)', () => {
  it('plain_wheel_zooms_when_wheel_mode_is_zoom', () => {
    const mounted = mount(createStage(), { wheelMode: 'zoom' });
    const notPrevented = wheel(mounted.stage, { deltaY: -100 });
    expect(notPrevented).toBe(false);
    expect(mounted.api.mode).toBe('custom');
    expect(mounted.api.zoom).toBeCloseTo(Math.exp(0.15), 10);
    expect(mounted.stage.previews).toHaveLength(1);
    expect(mounted.stage.flips).toEqual([]);
  });

  it('ctrl_wheel_zooms_in_both_modes', () => {
    for (const wheelMode of ['scroll', 'zoom'] as const) {
      const mounted = mount(createStage(), { wheelMode });
      const notPrevented = wheel(mounted.stage, { deltaY: -100, ctrlKey: true });
      expect(notPrevented, wheelMode).toBe(false);
      expect(mounted.api.mode, wheelMode).toBe('custom');
      expect(mounted.api.zoom, wheelMode).toBeGreaterThan(1);
      cleanup();
    }
  });
});

describe('useZoom — tekerlek ayarı kalıcılığı (UR10)', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('wheel_mode_defaults_to_scroll', () => {
    expect(DEFAULT_WHEEL_MODE).toBe('scroll');
    expect(readWheelMode()).toBe('scroll');
  });

  it('invalid_stored_wheel_mode_falls_back_to_scroll', () => {
    window.localStorage.setItem(WHEEL_MODE_STORAGE_KEY, 'sideways');
    expect(readWheelMode()).toBe('scroll');
  });

  it('write_wheel_mode_round_trips', () => {
    writeWheelMode('zoom');
    expect(window.localStorage.getItem(WHEEL_MODE_STORAGE_KEY)).toBe('zoom');
    expect(readWheelMode()).toBe('zoom');
    writeWheelMode('scroll');
    expect(readWheelMode()).toBe('scroll');
  });
});

describe('useZoom — düz tekerlek: kaydır ve sınırda çevir', () => {
  it('edge_flip_requires_accumulated_delta', () => {
    const { stage } = mount();
    stage.scroll.top = stage.size.height - 600; // lower bound
    wheel(stage, { deltaY: EDGE_FLIP_DELTA - 1 });
    expect(stage.flips).toEqual([]);
    wheel(stage, { deltaY: 1 });
    expect(stage.flips).toEqual([1]);
  });

  it('wheel_inertia_flips_at_most_once', () => {
    const { stage } = mount();
    stage.scroll.top = stage.size.height - 600;
    wheel(stage, { deltaY: 300 });
    wheel(stage, { deltaY: 300 });
    wheel(stage, { deltaY: 300 });
    expect(stage.flips).toEqual([1]);
    stage.clock.value += EDGE_FLIP_LOCK_MS + 1;
    wheel(stage, { deltaY: 300 });
    expect(stage.flips).toEqual([1, 1]);
    // The up direction also works with the same threshold.
    stage.scroll.top = 0;
    stage.clock.value += EDGE_FLIP_LOCK_MS + 1;
    wheel(stage, { deltaY: -EDGE_FLIP_DELTA });
    expect(stage.flips).toEqual([1, 1, -1]);
  });
});

/**
 * free zoom. The range is 25%-800% of actual size; button/keyboard steps are percent increments;
 * every zoom leaves fit mode; a point anchor is reported for continuous mode.
 */
describe('useZoom — serbest yakınlaştırma (ADR-064)', () => {
  /** Fit scale 1.5 CSS px/pt: zoom 1 = 112.5% of actual size. */
  const FIT = 1.5;

  it('bounds_are_real_size_25_to_800_percent', () => {
    const { min, max } = zoomBounds(FIT);
    expect(percentFromZoom(min, FIT)).toBe(ZOOM_PERCENT_MIN);
    expect(percentFromZoom(max, FIT)).toBe(ZOOM_PERCENT_MAX);
    // If the scale is unknown, the old multiplier range.
    expect(zoomBounds(undefined)).toEqual({ min: ZOOM_MIN, max: ZOOM_MAX });
    expect(clampFreeZoom(1000, FIT)).toBeCloseTo(max, 10);
    expect(clampFreeZoom(0, FIT)).toBeCloseTo(min, 10);
    expect(clampFreeZoom(Number.NaN, FIT)).toBe(1);
  });

  it('percent_stops_are_dense_and_cover_the_whole_range', () => {
    expect(ZOOM_PERCENT_STOPS[0]).toBe(ZOOM_PERCENT_MIN);
    expect(ZOOM_PERCENT_STOPS.at(-1)).toBe(ZOOM_PERCENT_MAX);
    for (let index = 1; index < ZOOM_PERCENT_STOPS.length; index += 1) {
      const previous = ZOOM_PERCENT_STOPS[index - 1] ?? 0;
      const current = ZOOM_PERCENT_STOPS[index] ?? 0;
      expect(current).toBeGreaterThan(previous);
      // Each step at most 2x (soft): 25%→33% ... 600%→800%.
      expect(current / previous).toBeLessThanOrEqual(2);
    }
  });

  it('step_in_and_out_walk_the_percent_stops', () => {
    const percents: number[] = [];
    let zoom = 1; // 112.5%
    for (let index = 0; index < 4; index += 1) {
      zoom = nextZoomStop(zoom, 1, FIT);
      percents.push(percentFromZoom(zoom, FIT));
    }
    expect(percents).toEqual([125, 150, 175, 200]);
    zoom = nextZoomStop(zoom, -1, FIT);
    expect(percentFromZoom(zoom, FIT)).toBe(175);
    // Stays at the bounds.
    for (let index = 0; index < 40; index += 1) zoom = nextZoomStop(zoom, 1, FIT);
    expect(percentFromZoom(zoom, FIT)).toBe(ZOOM_PERCENT_MAX);
    for (let index = 0; index < 40; index += 1) zoom = nextZoomStop(zoom, -1, FIT);
    expect(percentFromZoom(zoom, FIT)).toBe(ZOOM_PERCENT_MIN);
    expect(zoom).toBeCloseTo((0.25 * REAL_SIZE_SCALE) / FIT, 10);
  });

  it('ctrl_wheel_reaches_800_and_25_percent_and_leaves_fit_mode', () => {
    const mounted = mount(createStage(), { fitPageScale: FIT });
    const { stage } = mounted;
    expect(mounted.api.mode).toBe('fit-page');
    wheel(stage, { deltaY: -100, ctrlKey: true });
    expect(mounted.api.mode).toBe('custom');
    for (let index = 0; index < 80; index += 1) wheel(stage, { deltaY: -100, ctrlKey: true });
    expect(percentFromZoom(mounted.api.zoom, FIT)).toBe(ZOOM_PERCENT_MAX);
    for (let index = 0; index < 160; index += 1) wheel(stage, { deltaY: 100, ctrlKey: true });
    expect(percentFromZoom(mounted.api.zoom, FIT)).toBe(ZOOM_PERCENT_MIN);
  });

  it('every_zoom_input_reports_its_anchor_point', () => {
    const anchors: Array<{ x: number; y: number } | null> = [];
    const mounted = mount(createStage(), {
      fitPageScale: FIT,
      onZoomAnchor: (anchor) => anchors.push(anchor),
    });
    wheel(mounted.stage, { deltaY: -100, ctrlKey: true, clientX: 123, clientY: 77 });
    expect(anchors.at(-1)).toEqual({ x: 123, y: 77 });
    run(() => mounted.api.stepIn()); // button/keyboard: center of the visible area
    expect(anchors.at(-1)).toEqual({ x: 400, y: 300 });
    expect(anchors).toHaveLength(2);
  });

  it('unchanged_zoom_does_not_report_an_anchor', () => {
    const anchors: Array<{ x: number; y: number } | null> = [];
    const mounted = mount(createStage(), {
      fitPageScale: FIT,
      onZoomAnchor: (anchor) => anchors.push(anchor),
    });
    run(() => mounted.api.fitPage()); // already fit, zoom 1
    expect(anchors).toEqual([]);
  });
});
