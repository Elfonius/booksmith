/**
 * Independence of positions from scale in free zoom.
 *
 * Selection/highlight/search/region-note positions (locator) are in the page's 0..1 coordinates; whatever the screen scale (25%-800%)
 * and edge crop, the same page point must produce the same value. Here the scale is swept:
 * normalize + layout inverse + crop full-page ratio.
 */
import { describe, expect, it } from 'vitest';

import {
  layoutContinuousPages,
  locationToOffset,
  positionToLocation,
  ratioFromFullPage,
  ratioToFullPage,
} from './continuous';
import { normalizeRect } from './locator';

/** 25%-800% of actual size, plus the fit scales: CSS px / PDF point = percent/100 · 96/72. */
const PERCENTS = [25, 33, 50, 67, 100, 137, 250, 400, 800];
const PAGE = { width: 612, height: 792 };
const POINT_RECT = { x: 100, y: 200, w: 150, h: 18 };
const EXPECTED = {
  x: 100 / 612,
  y: 200 / 792,
  w: 150 / 612,
  h: 18 / 792,
};

describe('locator ölçekten bağımsızdır (ADR-064)', () => {
  it.each(PERCENTS)('aynı PDF dikdörtgeni %i%% ölçekte aynı normalize değeri verir', (percent) => {
    const scale = (percent / 100) * (96 / 72);
    const css = {
      x: POINT_RECT.x * scale,
      y: POINT_RECT.y * scale,
      w: POINT_RECT.w * scale,
      h: POINT_RECT.h * scale,
    };
    const unit = normalizeRect(css, PAGE.width * scale, PAGE.height * scale);
    expect(unit).not.toBeNull();
    expect(unit?.x).toBeCloseTo(EXPECTED.x, 9);
    expect(unit?.y).toBeCloseTo(EXPECTED.y, 9);
    expect(unit?.w).toBeCloseTo(EXPECTED.w, 9);
    expect(unit?.h).toBeCloseTo(EXPECTED.h, 9);
  });
});

describe('sürekli yerleşimde tam sayfa konumu her ölçekte aynı kalır (ADR-064)', () => {
  const crops = [null, { l: 0.08, t: 0.12, r: 0.05, b: 0.1 }];
  it.each(PERCENTS)(
    '%i%%: (sayfa, tam sayfa oranı) → konum → (sayfa, oran) gidiş-dönüş',
    (percent) => {
      for (const crop of crops) {
        const scale = (percent / 100) * (96 / 72);
        const layout = layoutContinuousPages({
          pageCount: 40,
          columnWidth: PAGE.width * scale,
          zoom: 1,
          gap: 12,
          fallbackSize: PAGE,
          crop,
        });
        for (const full of [0.2, 0.5, 0.9]) {
          const box = ratioFromFullPage(full, layout.crop);
          const offset = locationToOffset(layout, 17, box);
          const back = positionToLocation(layout, offset);
          expect(back?.page).toBe(17);
          expect(ratioToFullPage(back?.ratio ?? -1, layout.crop)).toBeCloseTo(
            Math.min(Math.max(full, crop?.t ?? 0), 1 - (crop?.b ?? 0)),
            6,
          );
        }
      }
    },
  );
});
