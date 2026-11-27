import { describe, expect, it } from 'vitest';
import { placeBeside } from './placeBeside';

const viewport = { width: 1200, height: 800 };
const box = { width: 269, height: 40 };

describe('placeBeside', () => {
  it('keeps the bubble right under the selection in the normal case', () => {
    expect(placeBeside({ x: 300, y: 200, w: 120, h: 20 }, box, viewport)).toEqual({
      left: 300,
      top: 220,
    });
  });

  it('shifts left when the selection is near the right edge', () => {
    const { left } = placeBeside({ x: 994, y: 200, w: 100, h: 20 }, box, viewport);
    expect(left).toBe(1200 - 269 - 8);
    expect(left + box.width).toBeLessThanOrEqual(1200 - 8);
  });

  it('keeps a margin from the left edge', () => {
    expect(placeBeside({ x: -30, y: 200, w: 50, h: 20 }, box, viewport).left).toBe(8);
  });

  it('flips above the selection near the bottom edge', () => {
    expect(placeBeside({ x: 300, y: 770, w: 100, h: 20 }, box, viewport).top).toBe(730);
  });

  it('clamps to the bottom edge when there is no room above either', () => {
    const tiny = { width: 1200, height: 60 };
    expect(placeBeside({ x: 300, y: 20, w: 100, h: 20 }, box, tiny).top).toBe(12);
  });

  it('pins to the left margin when the box is wider than the viewport', () => {
    expect(
      placeBeside({ x: 100, y: 100, w: 10, h: 10 }, box, { width: 200, height: 800 }).left,
    ).toBe(8);
  });
});
