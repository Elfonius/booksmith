import { describe, expect, it } from 'vitest';

import { SCENE_H, SCENE_W } from '../../shell/winterGeometry';
import { BOARD_MIN_WIDTH, COLUMN_GAP, planScene } from './plan';

describe('Atölye sahne planı (bug #69)', () => {
  it('varsayılan pencerede (1200x800, %125) sahne yan yana ve tam sayı cihaz pikseliyle çizilir', () => {
    // Content area about 1070x690 CSS px; 125% scale.
    const plan = planScene(1070, 690, 1.25);
    expect(plan.mode).toBe('side');
    expect(Number.isInteger(plan.k)).toBe(true);
    expect(plan.k).toBeGreaterThanOrEqual(2);
    // One source pixel = an integer device pixel.
    expect(plan.unit * 1.25).toBeCloseTo(plan.k, 10);
    expect(plan.width).toBeCloseTo(SCENE_W * plan.unit, 10);
    // The scene fits the area: room remains for the sign column.
    expect(plan.width).toBeLessThanOrEqual(1070 - BOARD_MIN_WIDTH - COLUMN_GAP + 1e-9);
    expect(plan.height).toBeLessThanOrEqual(690 + 1e-9);
  });

  it('dar pencerede sahne üstte tam genişlikte, yatay kırpılmadan küçük tam kat ölçekle durur', () => {
    const plan = planScene(700, 900, 1);
    expect(plan.mode).toBe('stack');
    expect(plan.k).toBe(1);
    expect(plan.width).toBe(SCENE_W);
    expect(plan.width).toBeLessThanOrEqual(700);
  });

  it('çok dar alanda bile k = 1 ve sahne asla sıfır ya da kesirli ölçeklenmez', () => {
    for (const [w, h, dpr] of [
      [300, 400, 1],
      [0, 0, 1],
      [500, 300, 1.5],
      [200, 200, 2],
    ] as const) {
      const plan = planScene(w, h, dpr);
      expect(plan.k).toBeGreaterThanOrEqual(1);
      expect(Number.isInteger(plan.k)).toBe(true);
      expect(plan.unit * dpr).toBeCloseTo(plan.k, 10);
    }
  });

  it('görünür yüksekliği aşmaz: yükseklik sınırı ölçeği düşürür', () => {
    const tall = planScene(2000, 2000, 1);
    const short = planScene(2000, 520, 1);
    expect(tall.k).toBeGreaterThan(short.k);
    expect(short.height).toBeLessThanOrEqual(520 + 1e-9);
    expect(short.k).toBe(Math.floor(520 / SCENE_H));
  });

  it('yüksek dpr (%200) daha çok cihaz pikseli verir ama sahne CSS px boyutu makul kalır', () => {
    const plan = planScene(1100, 700, 2);
    expect(plan.mode).toBe('side');
    expect(plan.k % 1).toBe(0);
    expect(plan.width).toBeLessThanOrEqual(1100);
  });

  it('tabelasız (Atölye hayatı kapalı) sahne tek başına tam genişliğe oturur', () => {
    const alone = planScene(1070, 690, 1.25, false);
    const withBoard = planScene(1070, 690, 1.25, true);
    expect(alone.mode).toBe('stack');
    expect(alone.k).toBeGreaterThanOrEqual(withBoard.k);
  });

  it('bozuk dpr 1 sayılır', () => {
    expect(planScene(1100, 700, Number.NaN).k).toBe(planScene(1100, 700, 1).k);
    expect(planScene(1100, 700, 0).k).toBe(planScene(1100, 700, 1).k);
  });
});
