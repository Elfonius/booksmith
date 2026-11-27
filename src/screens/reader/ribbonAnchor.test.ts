import { describe, expect, it } from 'vitest';

import { RIBBON_RIGHT_ART, RIBBON_TOP_ART, ribbonPlacement } from './ribbonAnchor';

const STAGE = { left: 0, top: 100, right: 1000, bottom: 800 };
const ART = 2;

describe('ribbonPlacement (R7: kurdele sayfa kutusunun köşesine)', () => {
  it('anchors to the top-right corner of a single centred page', () => {
    const page = { left: 300, top: 140, right: 700, bottom: 760 };
    expect(ribbonPlacement(STAGE, [page], ART)).toEqual({
      top: 140 - 100 + RIBBON_TOP_ART * ART,
      right: 1000 - 700 + RIBBON_RIGHT_ART * ART,
    });
  });

  it('uses the combined box of a double-page spread (right edge of the right page, top of the higher one)', () => {
    const left = { left: 250, top: 150, right: 490, bottom: 750 };
    const right = { left: 500, top: 140, right: 740, bottom: 740 };
    expect(ribbonPlacement(STAGE, [left, right], ART)).toEqual({
      top: 140 - 100 + RIBBON_TOP_ART * ART,
      right: 1000 - 740 + RIBBON_RIGHT_ART * ART,
    });
  });

  it('clamps a continuous-mode page that is scrolled past the stage top to the stage top', () => {
    const scrolled = { left: 300, top: -400, right: 700, bottom: 300 };
    expect(ribbonPlacement(STAGE, [scrolled], ART)?.top).toBe(0 + RIBBON_TOP_ART * ART);
  });

  it('clamps a page wider than the stage to the stage right edge', () => {
    const wide = { left: -50, top: 120, right: 1200, bottom: 700 };
    expect(ribbonPlacement(STAGE, [wide], ART)?.right).toBe(RIBBON_RIGHT_ART * ART);
  });

  it('ignores zero-sized and off-stage boxes and falls back to null when nothing usable remains', () => {
    expect(ribbonPlacement(STAGE, [], ART)).toBeNull();
    expect(ribbonPlacement(STAGE, [{ left: 0, top: 0, right: 0, bottom: 0 }], ART)).toBeNull();
    expect(
      ribbonPlacement(STAGE, [{ left: 300, top: 900, right: 700, bottom: 1500 }], ART),
    ).toBeNull();
  });

  it('keeps the same margins as the paper-stage default so every format lines up', () => {
    // Stage = page (text/PDF): if the page box is the same as the stage the result is the CSS default.
    const same = { ...STAGE };
    expect(ribbonPlacement(STAGE, [same], ART)).toEqual({
      top: RIBBON_TOP_ART * ART,
      right: RIBBON_RIGHT_ART * ART,
    });
  });
});
