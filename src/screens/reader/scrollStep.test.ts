// @vitest-environment jsdom

import { describe, expect, it } from 'vitest';

import {
  canScrollHorizontally,
  canScrollVertically,
  panHostHorizontally,
  prefersReducedMotion,
  readerScrollBehavior,
  readerScrollStep,
  SCROLL_STEP_MIN_PX,
  SCROLL_STEP_RATIO,
  scrollHostByStep,
  scrollHostVertically,
  type ScrollableHost,
} from './scrollStep';

function host(over: Partial<ScrollableHost> = {}): ScrollableHost {
  return {
    scrollTop: 0,
    scrollLeft: 0,
    scrollHeight: 1000,
    clientHeight: 500,
    scrollWidth: 500,
    clientWidth: 500,
    ...over,
  };
}

describe('readerScrollStep', () => {
  it('steps ~14% of the visible area', () => {
    expect(readerScrollStep(500)).toBe(70);
    expect(readerScrollStep(800)).toBe(112);
  });

  it('steps at least 50 CSS px even in a small viewport', () => {
    expect(readerScrollStep(100)).toBe(SCROLL_STEP_MIN_PX);
    expect(readerScrollStep(0)).toBe(SCROLL_STEP_MIN_PX);
    expect(readerScrollStep(Number.NaN)).toBe(SCROLL_STEP_MIN_PX);
  });

  it('never drops below 50 CSS px in continuous mode', () => {
    expect(readerScrollStep(360)).toBeGreaterThanOrEqual(50);
  });
});

describe('step increase', () => {
  it('is noticeably but moderately larger than the previous step (11%, min 40 px)', () => {
    expect(SCROLL_STEP_RATIO).toBeGreaterThan(0.11);
    expect(SCROLL_STEP_MIN_PX).toBeGreaterThan(40);
    expect(readerScrollStep(500)).toBeGreaterThan(55);
    expect(readerScrollStep(500)).toBeLessThanOrEqual(Math.round(55 * 1.3));
  });
});

describe('readerScrollBehavior', () => {
  it('normalde yumuşak, reduced-motion’da auto', () => {
    expect(readerScrollBehavior(false)).toBe('smooth');
    expect(readerScrollBehavior(true)).toBe('auto');
  });

  it('matchMedia yokken hareket kısıtı yok sayılır', () => {
    const original = window.matchMedia;
    try {
      // @ts-expect-error matchMedia can be removed in the jsdom environment.
      delete window.matchMedia;
      expect(prefersReducedMotion()).toBe(false);
    } finally {
      window.matchMedia = original;
    }
  });
});

describe('scrollHostVertically', () => {
  it('taşma yoksa kaydırmaz ve true dönmez', () => {
    const element = host({ scrollHeight: 500, clientHeight: 500 });
    expect(canScrollVertically(element)).toBe(false);
    expect(scrollHostVertically(element, 1, 'auto')).toBe(false);
    expect(element.scrollTop).toBe(0);
  });

  it('taşarken adım kadar kaydırır', () => {
    const element = host();
    expect(scrollHostVertically(element, 1, 'auto')).toBe(true);
    expect(element.scrollTop).toBe(70);
    expect(scrollHostVertically(element, -1, 'auto')).toBe(true);
    expect(element.scrollTop).toBe(0);
  });

  it('kenarda kalınca false döner (çağıran sayfa çevirmez)', () => {
    const element = host({ scrollTop: 500 });
    expect(scrollHostVertically(element, 1, 'auto')).toBe(false);
    expect(element.scrollTop).toBe(500);
  });

  it('yumuşak kipte scrollTo kullanır', () => {
    const calls: ScrollToOptions[] = [];
    const element = host({
      scrollTo: (options) => {
        calls.push(options);
      },
    });
    expect(scrollHostVertically(element, 1, 'smooth')).toBe(true);
    expect(calls).toEqual([{ top: 70, behavior: 'smooth' }]);
  });
});

describe('scrollHostByStep', () => {
  it('scrolls at least 50 CSS px even without layout metrics in continuous mode', () => {
    const element = host({ scrollHeight: 0, clientHeight: 0 });
    expect(scrollHostByStep(element, 1, 'auto')).toBe(true);
    expect(element.scrollTop).toBe(SCROLL_STEP_MIN_PX);
  });
});

describe('panHostHorizontally', () => {
  it('yatay taşma yoksa pan yapmaz (çağıran sayfa çevirir)', () => {
    const element = host();
    expect(canScrollHorizontally(element)).toBe(false);
    expect(panHostHorizontally(element, 1, 'auto')).toBe(false);
    expect(element.scrollLeft).toBe(0);
  });

  it('yatay taşarken önce pan yapar, kenarda false döner', () => {
    const element = host({ scrollWidth: 900 });
    expect(panHostHorizontally(element, 1, 'auto')).toBe(true);
    expect(element.scrollLeft).toBe(70);
    element.scrollLeft = 400;
    expect(panHostHorizontally(element, 1, 'auto')).toBe(false);
    element.scrollLeft = 0;
    expect(panHostHorizontally(element, -1, 'auto')).toBe(false);
  });
});
