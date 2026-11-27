// @vitest-environment jsdom
// Reading-position anchor: the ratio in the scroll range comes back when the page shrinks and grows.
import { describe, expect, it } from 'vitest';

import { measureReadingAnchor, restoreReadingAnchor } from './readingAnchor';

interface Scene {
  host: HTMLElement;
  /** Changes the surface (content size); like a browser, scroll is clamped to the maximum value. */
  resize(width: number, height: number): void;
}

/** jsdom produces no layout: container 600×400, content size variable, scroll position clamped to the maximum value. */
function makeScene(initial: { width: number; height: number }): Scene {
  const host = document.createElement('div');
  document.body.append(host);
  let size = initial;
  let left = 0;
  let top = 0;
  Object.defineProperty(host, 'clientWidth', { configurable: true, get: () => 600 });
  Object.defineProperty(host, 'clientHeight', { configurable: true, get: () => 400 });
  Object.defineProperty(host, 'scrollWidth', {
    configurable: true,
    get: () => Math.max(600, size.width),
  });
  Object.defineProperty(host, 'scrollHeight', {
    configurable: true,
    get: () => Math.max(400, size.height),
  });
  Object.defineProperty(host, 'scrollLeft', {
    configurable: true,
    get: () => left,
    set: (value: number) => {
      left = Math.max(0, Math.min(value, Math.max(0, size.width - 600)));
    },
  });
  Object.defineProperty(host, 'scrollTop', {
    configurable: true,
    get: () => top,
    set: (value: number) => {
      top = Math.max(0, Math.min(value, Math.max(0, size.height - 400)));
    },
  });
  host.getBoundingClientRect = () =>
    ({
      left: 0,
      top: 0,
      right: 600,
      bottom: 400,
      width: 600,
      height: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;
  return {
    host,
    resize(width, height) {
      size = { width, height };
      host.scrollLeft = left;
      host.scrollTop = top;
    },
  };
}

describe('readingAnchor', () => {
  it('keeps the page bottom at the bottom when the page shrinks and grows back', () => {
    const scene = makeScene({ width: 600, height: 825 });
    scene.host.scrollTop = 1000; // clamped to the end of the page: 425
    expect(scene.host.scrollTop).toBe(425);
    const open = measureReadingAnchor(scene.host);
    expect(open.ry).toBe(1);

    scene.resize(600, 550);
    restoreReadingAnchor(scene.host, open);
    expect(scene.host.scrollTop).toBe(150); // end of the new range

    const close = measureReadingAnchor(scene.host);
    scene.resize(600, 825);
    restoreReadingAnchor(scene.host, close);
    expect(scene.host.scrollTop).toBe(425); // returned exactly to its old place
  });

  it('still reads the page end as 1 while a transient scrollbar shortens the viewport', () => {
    const scene = makeScene({ width: 600, height: 825 });
    scene.host.scrollTop = 425; // end of the page (range 425)
    // Temporary horizontal scrollbar: clientHeight shrinks by 10 px; the box size (400) does not change.
    Object.defineProperty(scene.host, 'clientHeight', { configurable: true, get: () => 390 });
    expect(measureReadingAnchor(scene.host).ry).toBe(1);
    // The middle of the page is unaffected by the bar: 212.5 / 425 = 0.5 (it would come out 0.489 with the barred range).
    scene.host.scrollTop = 212.5;
    expect(measureReadingAnchor(scene.host).ry).toBeCloseTo(0.5, 6);
  });

  it('scales a mid-page position proportionally to the new scroll range', () => {
    const scene = makeScene({ width: 600, height: 1400 }); // range 1000
    scene.host.scrollTop = 250;
    const anchor = measureReadingAnchor(scene.host);
    expect(anchor.ry).toBeCloseTo(0.25, 6);
    scene.resize(600, 800); // range 400
    restoreReadingAnchor(scene.host, anchor);
    expect(scene.host.scrollTop).toBeCloseTo(100, 6);
  });

  it('restores the horizontal ratio too and leaves axes without a scroll range alone', () => {
    const scene = makeScene({ width: 1000, height: 300 }); // horizontal range 400, no vertical range
    scene.host.scrollLeft = 200;
    const anchor = measureReadingAnchor(scene.host);
    expect(anchor.rx).toBeCloseTo(0.5, 6);
    expect(anchor.ry).toBeNull();
    scene.resize(800, 300); // horizontal range 200
    restoreReadingAnchor(scene.host, anchor);
    expect(scene.host.scrollLeft).toBeCloseTo(100, 6);
    expect(scene.host.scrollTop).toBe(0);
  });

  it('is a no-op without layout (jsdom, hidden host)', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const anchor = measureReadingAnchor(host);
    expect(anchor).toEqual({ rx: null, ry: null });
    host.scrollTop = 0;
    restoreReadingAnchor(host, anchor);
    expect(host.scrollTop).toBe(0);
  });
});
