// @vitest-environment jsdom

/**
 * Quiet reading bar.
 *
 * Contract:
 * - While a book is open, if there is no activity for 2.5 s after scrolling down/advancing a page,
 *   the bar retracts; it is not hidden during the first 5 seconds.
 * - It does not retract without a scroll down, while busy, while the pointer is over the bar and while focus is
 *   inside the bar.
 * - Coming back: scroll up, top edge (bar height), any key
 *   (including Tab), `focusin` and touch.
 * - A retracted bar is hidden only with `opacity: 0; pointer-events: none`;
 *   there is no `inert`/`aria-hidden`/`display: none`, it stays in the DOM.
 * - With `prefers-reduced-motion` the transition duration is 0.
 * - The page box does not change while hiding (the bar does not leave the layout; the top margin
 *   stays reserved as `--bs-rd-bar-h`).
 */

import { act, cleanup, fireEvent, renderHook } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_QUIET_READING,
  QUIET_IDLE_MS,
  QUIET_OPEN_GUARD_MS,
  QUIET_POINTER_THRESHOLD_PX,
  QUIET_READING_STORAGE_KEY,
  readQuietReading,
  useQuietChrome,
  writeQuietReading,
  type QuietChromeOptions,
} from './useQuietChrome';

const readerCss = readFileSync(resolve(process.cwd(), 'src/styles/reader.css'), 'utf8');
const tokensCss = readFileSync(resolve(process.cwd(), 'docs/design/identity/tokens.css'), 'utf8');

/** Only timers and the clock are faked; `requestAnimationFrame` stays real. */
function fakeIdleTimers(): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
}

function advance(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

interface BarFixture {
  bar: HTMLDivElement;
  barRef: { current: HTMLDivElement | null };
}

/** The bar's real size: jsdom `getBoundingClientRect` returns zero. */
function makeBar(height = 40, width = 800): BarFixture {
  const bar = document.createElement('div');
  bar.getBoundingClientRect = () =>
    ({
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      right: width,
      bottom: height,
      width,
      height,
      toJSON: () => ({}),
    }) as DOMRect;
  document.body.append(bar);
  return { bar, barRef: { current: bar } };
}

interface FootFixture {
  foot: HTMLElement;
  footRef: { current: HTMLElement | null };
}

/**
 * The real size of the bottom progress strip. The strip leans on the window floor;
 * its height determines the bottom-edge wake zone.
 */
function makeFoot(height = 44, width = 1200): FootFixture {
  const foot = document.createElement('footer');
  const top = window.innerHeight - height;
  foot.getBoundingClientRect = () =>
    ({
      x: 0,
      y: top,
      top,
      left: 0,
      right: width,
      bottom: window.innerHeight,
      width,
      height,
      toJSON: () => ({}),
    }) as DOMRect;
  document.body.append(foot);
  return { foot, footRef: { current: foot } };
}

function makeScroller(): {
  host: HTMLDivElement;
  hostRef: { current: HTMLDivElement | null };
  scrollTo(top: number): void;
} {
  const host = document.createElement('div');
  let top = 0;
  // No jsdom layout: `scrollTop` stays at 0 without a real scroll container.
  Object.defineProperty(host, 'scrollTop', {
    configurable: true,
    get: () => top,
    set: (value: number) => {
      top = value;
    },
  });
  document.body.append(host);
  return {
    host,
    hostRef: { current: host },
    scrollTo(value: number): void {
      top = value;
      fireEvent.scroll(host);
    },
  };
}

function mountQuiet(overrides: Partial<QuietChromeOptions> = {}, scroller = makeScroller()) {
  const view = renderHook((props: QuietChromeOptions) => useQuietChrome(props), {
    initialProps: {
      enabled: true,
      bookKey: 'b1',
      scrollHostRef: scroller.hostRef,
      scrollEngages: true,
      ...overrides,
    },
  });
  return { ...view, scroller };
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  document.body.replaceChildren();
  for (const style of document.querySelectorAll('style[data-ur8]')) style.remove();
});

describe('useQuietChrome · gizlenme koşulları', () => {
  it('never_hides_without_reading_forward', () => {
    fakeIdleTimers();
    const { result } = mountQuiet();

    advance(QUIET_OPEN_GUARD_MS + QUIET_IDLE_MS * 2);
    expect(result.current.hidden).toBe(false);
  });

  it('never_hides_without_an_open_book', () => {
    fakeIdleTimers();
    const { result, scroller } = mountQuiet({ bookKey: null });
    scroller.scrollTo(120);

    advance(QUIET_OPEN_GUARD_MS + QUIET_IDLE_MS * 2);
    expect(result.current.hidden).toBe(false);
  });

  it('hides_after_downward_scroll_then_idle', () => {
    fakeIdleTimers();
    const { result, scroller } = mountQuiet();

    scroller.scrollTo(120);
    advance(QUIET_OPEN_GUARD_MS - 1);
    expect(result.current.hidden).toBe(false);
    advance(1);
    expect(result.current.hidden).toBe(true);
  });

  it('single_page_host_scroll_does_not_count_as_page_advance', () => {
    fakeIdleTimers();
    const { result, scroller } = mountQuiet({ scrollEngages: false });

    scroller.scrollTo(120);
    advance(QUIET_OPEN_GUARD_MS + QUIET_IDLE_MS * 2);
    expect(result.current.hidden).toBe(false);

    // In single-page mode hiding is fed only by page advance.
    act(() => {
      result.current.noteAdvance();
    });
    advance(QUIET_IDLE_MS);
    expect(result.current.hidden).toBe(true);
  });

  it('host_scroll_direction_uses_scroll_top_not_window', () => {
    fakeIdleTimers();
    const { result, scroller } = mountQuiet();
    expect(scroller.host.isConnected).toBe(true);

    scroller.scrollTo(300);
    advance(QUIET_OPEN_GUARD_MS);
    expect(result.current.hidden).toBe(true);

    scroller.scrollTo(120);
    expect(result.current.hidden).toBe(false);
  });

  it('page_advance_note_qualifies', () => {
    fakeIdleTimers();
    const { result } = mountQuiet();

    advance(QUIET_OPEN_GUARD_MS);
    act(() => {
      result.current.noteAdvance();
    });
    advance(QUIET_IDLE_MS - 1);
    expect(result.current.hidden).toBe(false);
    advance(1);
    expect(result.current.hidden).toBe(true);
  });

  it('first_five_seconds_after_book_open_never_hide', () => {
    fakeIdleTimers();
    const { result, scroller } = mountQuiet();

    scroller.scrollTo(120);
    advance(QUIET_OPEN_GUARD_MS - 1);
    expect(result.current.hidden).toBe(false);
    advance(1);
    expect(result.current.hidden).toBe(true);
  });

  it('never_hides_while_busy', () => {
    fakeIdleTimers();
    const scroller = makeScroller();
    const { result, rerender } = renderHook(
      (busy: boolean) =>
        useQuietChrome({
          enabled: true,
          bookKey: 'b1',
          busy,
          scrollHostRef: scroller.hostRef,
          scrollEngages: true,
        }),
      { initialProps: true },
    );
    scroller.scrollTo(120);

    advance(QUIET_OPEN_GUARD_MS + QUIET_IDLE_MS * 2);
    expect(result.current.hidden).toBe(false);

    rerender(false);
    advance(QUIET_IDLE_MS);
    expect(result.current.hidden).toBe(true);
  });

  it('never_hides_while_pointer_is_over_the_bar', () => {
    fakeIdleTimers();
    const { barRef } = makeBar();
    const { result, scroller } = mountQuiet({ barRef });
    scroller.scrollTo(120);

    act(() => {
      fireEvent.pointerMove(document, { clientX: 10, clientY: 10 });
    });
    advance(QUIET_OPEN_GUARD_MS + QUIET_IDLE_MS);
    expect(result.current.hidden).toBe(false);

    act(() => {
      fireEvent.pointerMove(document, { clientX: 400, clientY: 500 });
    });
    advance(QUIET_IDLE_MS);
    expect(result.current.hidden).toBe(true);
  });

  it('never_hides_while_focus_is_inside_the_bar', () => {
    fakeIdleTimers();
    const { bar, barRef } = makeBar();
    const button = document.createElement('button');
    bar.append(button);
    const { result, scroller } = mountQuiet({ barRef });
    scroller.scrollTo(120);

    act(() => {
      button.focus();
    });
    advance(QUIET_OPEN_GUARD_MS + QUIET_IDLE_MS);
    expect(result.current.hidden).toBe(false);

    act(() => {
      button.blur();
    });
    advance(QUIET_IDLE_MS);
    expect(result.current.hidden).toBe(true);
  });

  it('disabled_setting_never_hides', () => {
    fakeIdleTimers();
    const scroller = makeScroller();
    const { result, rerender } = renderHook(
      (enabled: boolean) =>
        useQuietChrome({
          enabled,
          bookKey: 'b1',
          scrollHostRef: scroller.hostRef,
          scrollEngages: true,
        }),
      { initialProps: false },
    );
    scroller.scrollTo(120);
    advance(QUIET_OPEN_GUARD_MS + QUIET_IDLE_MS * 2);
    expect(result.current.hidden).toBe(false);

    rerender(true);
    scroller.scrollTo(200);
    advance(QUIET_IDLE_MS);
    expect(result.current.hidden).toBe(true);

    rerender(false);
    expect(result.current.hidden).toBe(false);
    advance(QUIET_IDLE_MS * 4);
    expect(result.current.hidden).toBe(false);
  });
});

describe('useQuietChrome · geri gelme tetikleyicileri', () => {
  it('scroll_up_wakes_immediately', () => {
    fakeIdleTimers();
    const { result, scroller } = mountQuiet();

    scroller.scrollTo(120);
    advance(QUIET_OPEN_GUARD_MS);
    expect(result.current.hidden).toBe(true);

    scroller.scrollTo(40);
    expect(result.current.hidden).toBe(false);
  });

  it('pointer_at_top_edge_wakes_immediately', () => {
    fakeIdleTimers();
    const { barRef } = makeBar();
    const { result, scroller } = mountQuiet({ barRef });
    scroller.scrollTo(120);
    advance(QUIET_OPEN_GUARD_MS);
    expect(result.current.hidden).toBe(true);

    act(() => {
      fireEvent.pointerMove(document, { clientX: 50, clientY: 10 });
    });
    expect(result.current.hidden).toBe(false);
  });

  it('pointer_at_bottom_edge_wakes_immediately', () => {
    fakeIdleTimers();
    const { footRef } = makeFoot();
    const { result, scroller } = mountQuiet({ footRef });
    scroller.scrollTo(120);
    advance(QUIET_OPEN_GUARD_MS);
    expect(result.current.hidden).toBe(true);

    // A zone as tall as the strip at the window floor: horizontal position is free.
    act(() => {
      fireEvent.pointerMove(document, { clientX: 30, clientY: window.innerHeight - 4 });
    });
    expect(result.current.hidden).toBe(false);
  });

  it('never_hides_while_pointer_is_over_the_foot', () => {
    fakeIdleTimers();
    const { footRef } = makeFoot();
    const { result, scroller } = mountQuiet({ footRef });
    scroller.scrollTo(120);
    advance(QUIET_OPEN_GUARD_MS);
    expect(result.current.hidden).toBe(true);

    act(() => {
      fireEvent.pointerMove(document, { clientX: 600, clientY: window.innerHeight - 2 });
    });
    expect(result.current.hidden).toBe(false);

    advance(QUIET_OPEN_GUARD_MS + QUIET_IDLE_MS * 2);
    expect(result.current.hidden).toBe(false);

    act(() => {
      fireEvent.pointerMove(document, { clientX: 600, clientY: 300 });
    });
    advance(QUIET_IDLE_MS);
    expect(result.current.hidden).toBe(true);
  });

  it('any_key_including_tab_wakes_immediately', () => {
    fakeIdleTimers();
    const { result, scroller } = mountQuiet();
    scroller.scrollTo(120);
    advance(QUIET_OPEN_GUARD_MS);
    expect(result.current.hidden).toBe(true);

    act(() => {
      fireEvent.keyDown(document, { key: 'Tab' });
    });
    expect(result.current.hidden).toBe(false);
  });

  it('focusin_wakes_immediately', () => {
    fakeIdleTimers();
    const { result, scroller } = mountQuiet();
    const button = document.createElement('button');
    document.body.append(button);
    scroller.scrollTo(120);
    advance(QUIET_OPEN_GUARD_MS);
    expect(result.current.hidden).toBe(true);

    act(() => {
      button.focus();
    });
    expect(result.current.hidden).toBe(false);
  });

  it('touch_wakes_immediately', () => {
    fakeIdleTimers();
    const { result, scroller } = mountQuiet();
    scroller.scrollTo(120);
    advance(QUIET_OPEN_GUARD_MS);
    expect(result.current.hidden).toBe(true);

    act(() => {
      fireEvent.touchStart(document);
    });
    expect(result.current.hidden).toBe(false);
  });

  it('pointer_move_threshold_is_respected', () => {
    fakeIdleTimers();
    const { result, scroller } = mountQuiet();
    scroller.scrollTo(120);
    advance(QUIET_OPEN_GUARD_MS);
    expect(result.current.hidden).toBe(true);

    act(() => {
      fireEvent.pointerMove(document, { clientX: 100, clientY: 500 });
    });
    expect(result.current.hidden).toBe(false);

    advance(QUIET_IDLE_MS);
    expect(result.current.hidden).toBe(true);
    act(() => {
      fireEvent.pointerMove(document, { clientX: 102, clientY: 501 });
    });
    expect(result.current.hidden).toBe(true);
    act(() => {
      fireEvent.pointerMove(document, {
        clientX: 102 + QUIET_POINTER_THRESHOLD_PX,
        clientY: 500,
      });
    });
    expect(result.current.hidden).toBe(false);
  });
});

describe('useQuietChrome · hareket ve yerleşim', () => {
  it('reduced_motion_zero_duration', () => {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) =>
      ({
        matches: query === '(prefers-reduced-motion: reduce)',
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }) as MediaQueryList) as typeof window.matchMedia;
    try {
      const { result } = mountQuiet();
      expect(result.current.reducedMotion).toBe(true);
      // CSS also disables motion: transition duration 0.
      expect(readerCss).toMatch(
        /@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]{0,200}?\.bs-rd-bar[^{}]*\{[^}]*transition:\s*none/,
      );
      // The normal transition is the fast-motion token below the 150 ms bound.
      expect(readerCss).toMatch(
        /\.bs-rd-bar\s*\{[^}]*transition:\s*opacity var\(--bs-motion-fast\)/,
      );
    } finally {
      if (original === undefined) {
        delete (window as unknown as { matchMedia?: typeof window.matchMedia }).matchMedia;
      } else {
        window.matchMedia = original;
      }
    }
  });

  it('page_box_unchanged_when_chrome_hides', () => {
    const style = document.createElement('style');
    style.dataset.ur8 = '';
    style.textContent = `${tokensCss}\n${readerCss}`;
    document.head.append(style);

    document.body.innerHTML = `
      <div class="bs-rd">
        <div class="bs-rd-stage">
          <div class="bs-rd-bar" role="toolbar"></div>
          <div class="bs-rd-sheet"><div class="bs-rd-view"></div></div>
          <footer class="bs-rd-foot"><div class="bs-rd-track"></div></footer>
        </div>
      </div>`;
    const root = document.querySelector<HTMLElement>('.bs-rd');
    const bar = document.querySelector<HTMLElement>('.bs-rd-bar');
    const sheet = document.querySelector<HTMLElement>('.bs-rd-sheet');
    const foot = document.querySelector<HTMLElement>('.bs-rd-foot');
    if (root === null || bar === null || sheet === null || foot === null) {
      throw new Error('The reader layout probe is missing.');
    }
    const before = {
      marginTop: getComputedStyle(sheet).marginTop,
      display: getComputedStyle(sheet).display,
      footHeight: getComputedStyle(foot).height,
      footMarginTop: getComputedStyle(foot).marginTop,
    };

    act(() => {
      root.setAttribute('data-quiet', '1');
    });

    // The top bar and the bottom progress bar retract in the SAME state...
    expect(getComputedStyle(bar).opacity).toBe('0');
    expect(getComputedStyle(bar).pointerEvents).toBe('none');
    expect(getComputedStyle(foot).opacity).toBe('0');
    expect(getComputedStyle(foot).pointerEvents).toBe('none');
    // ...but do not leave the layout: the page box and the reserved bottom margin stay the same.
    expect(getComputedStyle(bar).display).not.toBe('none');
    expect(getComputedStyle(sheet).marginTop).toBe(before.marginTop);
    expect(getComputedStyle(sheet).display).toBe(before.display);
    expect(getComputedStyle(foot).display).not.toBe('none');
    expect(getComputedStyle(foot).height).toBe(before.footHeight);
    expect(getComputedStyle(foot).marginTop).toBe(before.footMarginTop);
    // Hiding is only opacity + pointer; there is no visibility/inert rule.
    expect(readerCss).toMatch(
      /\.bs-rd\[data-quiet='1'\]\s+\.bs-rd-bar\s*\{[^}]*opacity:\s*0[^}]*pointer-events:\s*none/,
    );
    expect(readerCss).toMatch(
      /\.bs-rd\[data-quiet='1'\]\s+\.bs-rd-foot\s*\{[^}]*opacity:\s*0[^}]*pointer-events:\s*none/,
    );
    expect(readerCss).not.toMatch(
      /\.bs-rd\[data-quiet='1'\][\s\S]{0,160}(display:\s*none|visibility:\s*hidden)/,
    );
    // The bottom strip also uses the same fast transition and motion restriction.
    expect(readerCss).toMatch(
      /\.bs-rd-foot\s*\{[^}]*transition:\s*opacity var\(--bs-motion-fast\)/s,
    );
    expect(readerCss).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]{0,200}?\.bs-rd-foot\s*\{[^}]*transition:\s*none/,
    );
  });
});

describe('useQuietChrome · tercih (bs.quietReading)', () => {
  it('quiet_reading_defaults_on', () => {
    expect(DEFAULT_QUIET_READING).toBe(true);
    expect(readQuietReading()).toBe(true);
  });

  it('quiet_reading_persists_off_and_back_on', () => {
    writeQuietReading(false);
    expect(window.localStorage.getItem(QUIET_READING_STORAGE_KEY)).toBe('off');
    expect(readQuietReading()).toBe(false);

    writeQuietReading(true);
    expect(window.localStorage.getItem(QUIET_READING_STORAGE_KEY)).toBe('on');
    expect(readQuietReading()).toBe(true);
  });
});
