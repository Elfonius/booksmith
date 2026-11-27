/**
 * Position of the selection bubble: a pure placement computation. The bubble sits right under the selection (does not
 * cover the ink); if it overflows the right/left edge it is clamped horizontally into the visible area, if there is no room below it goes above the selection,
 * if neither fits it is clamped to the bottom edge. CSS pixels only; it knows nothing about the DOM or React.
 */
export interface BesideRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface BesideSize {
  width: number;
  height: number;
}

export interface BesideViewport {
  width: number;
  height: number;
}

export const BESIDE_MARGIN_CSS_PX = 8;

export function placeBeside(
  anchor: BesideRect,
  box: BesideSize,
  viewport: BesideViewport,
  margin: number = BESIDE_MARGIN_CSS_PX,
): { left: number; top: number } {
  const maxLeft = viewport.width - box.width - margin;
  const left = Math.max(margin, Math.min(anchor.x, maxLeft));
  let top = anchor.y + anchor.h;
  if (top + box.height + margin > viewport.height) {
    const above = anchor.y - box.height;
    top = above >= margin ? above : Math.max(margin, viewport.height - box.height - margin);
  }
  return { left, top };
}
