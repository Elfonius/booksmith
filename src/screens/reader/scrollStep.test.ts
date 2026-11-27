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
  it('görünür alanın ~%11’i kadar adım atar', () => {
    expect(readerScrollStep(500)).toBe(55);
    expect(readerScrollStep(800)).toBe(88);
  });

  it('küçük görünür alanda bile en az 40 CSS px adım atar', () => {
    expect(readerScrollStep(100)).toBe(SCROLL_STEP_MIN_PX);
    expect(readerScrollStep(0)).toBe(SCROLL_STEP_MIN_PX);
    expect(readerScrollStep(Number.NaN)).toBe(SCROLL_STEP_MIN_PX);
  });

  it('sürekli kip adımı 40 CSS px’in altına düşmez', () => {
    expect(readerScrollStep(360)).toBeGreaterThanOrEqual(40);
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
    expect(element.scrollTop).toBe(55);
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
    expect(calls).toEqual([{ top: 55, behavior: 'smooth' }]);
  });
});

describe('scrollHostByStep', () => {
  it('sürekli kipte ölçü yoksa da en az 40 CSS px kaydırır', () => {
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
    expect(element.scrollLeft).toBe(55);
    element.scrollLeft = 400;
    expect(panHostHorizontally(element, 1, 'auto')).toBe(false);
    element.scrollLeft = 0;
    expect(panHostHorizontally(element, -1, 'auto')).toBe(false);
  });
});
