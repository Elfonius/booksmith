// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { fitBaseMetrics, fitScale } from '../engine';
import { layoutContinuousPages } from './continuous';
import {
  AUTO_CROP_PAD,
  AUTO_CROP_SAMPLES,
  CROP_MAX_EDGE,
  CROP_MAX_PAIR,
  CROP_OFF,
  NO_CROP,
  activeCrop,
  applyCropWindow,
  clampCrop,
  cropFromMarginsJson,
  cropKey,
  cropToMarginsJson,
  cropWindowGeometry,
  croppedSize,
  detectContentMargins,
  effectiveCrop,
  isCropActive,
  keptFraction,
  medianCrop,
  sameCrop,
  sampleCropPages,
  uncroppedSize,
} from './crop';

/** White page; the `ink` rectangle (pixels) is black. RGBA. */
function page(
  width: number,
  height: number,
  ink: ReadonlyArray<{ x: number; y: number; w: number; h: number }>,
  background = 255,
): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    data[i * 4] = background;
    data[i * 4 + 1] = background;
    data[i * 4 + 2] = background;
    data[i * 4 + 3] = 255;
  }
  for (const box of ink) {
    for (let y = box.y; y < box.y + box.h; y += 1) {
      for (let x = box.x; x < box.x + box.w; x += 1) {
        const o = (y * width + x) * 4;
        data[o] = 0;
        data[o + 1] = 0;
        data[o + 2] = 0;
      }
    }
  }
  return data;
}

describe('clampCrop / isCropActive / effectiveCrop', () => {
  it('kenarı 0..CROP_MAX_EDGE aralığına çeker; sonlu olmayan değer 0 olur', () => {
    expect(clampCrop({ l: -1, t: 0.9, r: Number.NaN, b: 0.1 })).toEqual({
      l: 0,
      t: CROP_MAX_EDGE,
      r: 0,
      b: 0.1,
    });
  });

  it('karşılıklı iki kenar toplamı üst sınırı aşmaz (orantılı kısılır)', () => {
    const c = clampCrop({ l: 0.4, r: 0.4, t: 0.4, b: 0.4 });
    expect(c.l + c.r).toBeLessThanOrEqual(CROP_MAX_PAIR + 1e-12);
    expect(c.t + c.b).toBeLessThanOrEqual(CROP_MAX_PAIR + 1e-12);
  });

  it('görünmez kırpma "yok" sayılır', () => {
    expect(isCropActive(NO_CROP)).toBe(false);
    expect(isCropActive(null)).toBe(false);
    expect(isCropActive({ l: 0.0005, t: 0, r: 0, b: 0 })).toBe(false);
    expect(isCropActive({ l: 0.05, t: 0, r: 0, b: 0 })).toBe(true);
    expect(effectiveCrop({ l: 0.0005, t: 0, r: 0, b: 0 })).toBeNull();
    expect(effectiveCrop({ l: 0.05, t: 0, r: 0, b: 0 })).toEqual({ l: 0.05, t: 0, r: 0, b: 0 });
  });

  it('cropKey: kırpma yokken boş, aynı oranlarda aynı; sameCrop buna dayanır', () => {
    expect(cropKey(null)).toBe('');
    expect(cropKey(NO_CROP)).toBe('');
    const a = { l: 0.05, t: 0.04, r: 0.05, b: 0.03 };
    expect(cropKey(a)).toBe(cropKey({ ...a }));
    expect(sameCrop(a, { ...a })).toBe(true);
    expect(sameCrop(a, null)).toBe(false);
    expect(sameCrop(null, NO_CROP)).toBe(true);
  });
});

describe('geometri', () => {
  const crop = { l: 0.1, t: 0.05, r: 0.2, b: 0.05 };

  it('croppedSize / uncroppedSize birbirinin tersidir', () => {
    const full = { width: 600, height: 800 };
    const cut = croppedSize(full, crop);
    expect(cut.width).toBeCloseTo(420);
    expect(cut.height).toBeCloseTo(720);
    const back = uncroppedSize(cut, crop);
    expect(back.width).toBeCloseTo(600);
    expect(back.height).toBeCloseTo(800);
    expect(croppedSize(full, null)).toEqual(full);
    expect(keptFraction(null)).toEqual({ w: 1, h: 1 });
  });

  it('cropWindowGeometry: tam sayfa sol-üstten (−l·W, −t·H) kayar', () => {
    const g = cropWindowGeometry(600, 800, crop);
    expect(g.width).toBeCloseTo(420);
    expect(g.height).toBeCloseTo(720);
    expect(g.left).toBeCloseTo(-60);
    expect(g.top).toBeCloseTo(-40);
  });

  it('genişliğe sığdır kırpılmış kutuya göredir: sayfa daha çok büyür, kırpılmış genişlik sütuna eşit olur', () => {
    const base = { width: 600, height: 800 };
    const fit = { width: 900, height: 900 * 16, maxScale: Number.POSITIVE_INFINITY };
    const plain = fitScale(base, fit);
    const cropped = fitScale(croppedSize(base, crop), fit);
    expect(cropped).toBeGreaterThan(plain);
    // The visible width (full width × remaining ratio) is exactly the column width.
    expect(cropped * base.width * (1 - crop.l - crop.r)).toBeCloseTo(900);
  });

  it('sayfaya sığdır kırpılmış kutuya göredir; metriklerdeki taban ölçekler de', () => {
    const base = { width: 600, height: 800 };
    const fit = { width: 500, height: 700, maxScale: 2 };
    const cut = croppedSize(base, crop);
    const metrics = fitBaseMetrics(cut, fit, fitScale(cut, fit));
    expect(metrics.fitScale).toBeCloseTo(Math.min(500 / cut.width, 700 / cut.height));
    expect(metrics.fitWidthScale).toBeCloseTo(500 / cut.width);
    expect(metrics.fitScale).toBeGreaterThan(fitScale(base, fit));
  });

  it('sürekli yerleşim kırpılmış oranla yükseklik üretir; kırpma yoksa eskisi gibi', () => {
    const sizes = new Map([[1, { width: 600, height: 800 }]]);
    const plain = layoutContinuousPages({ pageCount: 1, columnWidth: 600, pageSizes: sizes });
    const cut = layoutContinuousPages({ pageCount: 1, columnWidth: 600, pageSizes: sizes, crop });
    expect(plain.pages[0]?.height).toBeCloseTo(800);
    // 420 × 720 ratio: at 600 width it reaches a height of 1028.57.
    expect(cut.pages[0]?.height).toBeCloseTo(600 * (720 / 420));
    expect(cut.pages[0]?.width).toBe(600);
    expect(
      layoutContinuousPages({ pageCount: 1, columnWidth: 600, pageSizes: sizes, crop: null }),
    ).toEqual(plain);
  });
});

describe('applyCropWindow (DOM)', () => {
  it('kırpma penceresi daralır, tam sayfa kabı boyutunu korur ve ters yönde kayar', () => {
    const container = document.createElement('div');
    container.className = 'bs-page';
    container.style.width = '600px';
    container.style.height = '800px';
    const frame = applyCropWindow(container, 600, 800, { l: 0.1, t: 0.05, r: 0.2, b: 0.05 });
    expect(frame.className).toBe('bs-page-crop');
    expect(frame.firstElementChild).toBe(container);
    expect(parseFloat(frame.style.width)).toBeCloseTo(420);
    expect(parseFloat(frame.style.height)).toBeCloseTo(720);
    // The container is still the FULL page: layers and region percentages stay in full-page coordinates.
    expect(container.style.width).toBe('600px');
    expect(container.style.height).toBe('800px');
    expect(parseFloat(container.style.left)).toBeCloseTo(-60);
    expect(parseFloat(container.style.top)).toBeCloseTo(-40);
    expect(frame.dataset.bsCrop).toBe(cropKey({ l: 0.1, t: 0.05, r: 0.2, b: 0.05 }));
  });
});

describe('detectContentMargins', () => {
  it('içerik sınırını bulur ve çevresinde pay bırakır', () => {
    const w = 200;
    const h = 300;
    // Content: x 30..169, y 40..259; ink is only thin lines (the white background stays the most common brightness).
    const data = page(w, h, [
      { x: 30, y: 40, w: 140, h: 4 },
      { x: 30, y: 256, w: 140, h: 4 },
      { x: 30, y: 40, w: 4, h: 220 },
      { x: 166, y: 40, w: 4, h: 220 },
    ]);
    const m = detectContentMargins(data, w, h);
    expect(m).not.toBeNull();
    if (m === null) return;
    expect(m.l).toBeCloseTo(30 / w - AUTO_CROP_PAD, 3);
    expect(m.t).toBeCloseTo(40 / h - AUTO_CROP_PAD, 3);
    expect(m.r).toBeCloseTo((w - 170) / w - AUTO_CROP_PAD, 3);
    expect(m.b).toBeCloseTo((h - 260) / h - AUTO_CROP_PAD, 3);
  });

  it('boş sayfa için null döner', () => {
    expect(detectContentMargins(page(100, 100, []), 100, 100)).toBeNull();
  });

  it('tek piksellik toz içerik sayılmaz', () => {
    const data = page(200, 200, [
      { x: 60, y: 60, w: 80, h: 80 },
      { x: 2, y: 2, w: 1, h: 1 },
    ]);
    const m = detectContentMargins(data, 200, 200);
    expect(m).not.toBeNull();
    expect(m?.l).toBeGreaterThan(0.25);
    expect(m?.t).toBeGreaterThan(0.25);
  });

  it('koyu zeminde açık içerik de bulunur (zemin en sık parlaklıktır)', () => {
    const data = page(200, 200, [], 20);
    for (let y = 50; y < 150; y += 1) {
      for (let x = 50; x < 150; x += 1) {
        const o = (y * 200 + x) * 4;
        data[o] = 240;
        data[o + 1] = 240;
        data[o + 2] = 240;
      }
    }
    const m = detectContentMargins(data, 200, 200);
    expect(m).not.toBeNull();
    expect(m?.l).toBeCloseTo(50 / 200 - AUTO_CROP_PAD, 3);
  });

  it('tam kenara dayanan içerikte kırpma sıfırdır', () => {
    const data = page(100, 100, [{ x: 0, y: 0, w: 100, h: 100 }]);
    // Single-color page: the background is black, no separated pixel → blank page.
    expect(detectContentMargins(data, 100, 100)).toBeNull();
    const text = page(100, 100, [
      { x: 0, y: 10, w: 100, h: 5 },
      { x: 0, y: 80, w: 100, h: 5 },
    ]);
    const m = detectContentMargins(text, 100, 100);
    expect(m?.l).toBe(0);
    expect(m?.r).toBe(0);
  });

  it('geçersiz boyutta null', () => {
    expect(detectContentMargins(new Uint8ClampedArray(0), 0, 0)).toBeNull();
    expect(detectContentMargins(new Uint8ClampedArray(4), 10, 10)).toBeNull();
  });
});

describe('medianCrop / sampleCropPages', () => {
  it('medyan aykırı sayfadan etkilenmez', () => {
    const typical = { l: 0.1, t: 0.08, r: 0.1, b: 0.06 };
    const outlier = { l: 0, t: 0, r: 0, b: 0 }; // full-page image
    const m = medianCrop([typical, typical, outlier, typical, typical]);
    expect(m).toEqual(typical);
    expect(medianCrop([])).toBeNull();
  });

  it('çift sayıda örnekte iki ortanın ortalaması', () => {
    const m = medianCrop([
      { l: 0.1, t: 0, r: 0, b: 0 },
      { l: 0.2, t: 0, r: 0, b: 0 },
    ]);
    expect(m?.l).toBeCloseTo(0.15);
  });

  it('kısa belgede tüm sayfalar, uzunda kapak dışı eşit aralıklı dokuz sayfa', () => {
    expect(sampleCropPages(0)).toEqual([]);
    expect(sampleCropPages(3)).toEqual([1, 2, 3]);
    const pages = sampleCropPages(500);
    expect(pages).toHaveLength(AUTO_CROP_SAMPLES);
    expect(pages[0]).toBe(2);
    expect(pages[pages.length - 1]).toBe(40);
    expect(new Set(pages).size).toBe(pages.length);
    expect(pages).toEqual([...pages].sort((a, b) => a - b));
    expect(sampleCropPages(12).every((p) => p >= 2 && p <= 12)).toBe(true);
  });
});

describe('kitap tercihi (margins_json)', () => {
  it('yazma → okuma gidiş-dönüşü', () => {
    const setting = {
      mode: 'auto' as const,
      margins: { l: 0.0512, t: 0.04, r: 0.05, b: 0.03 },
    };
    const json = cropToMarginsJson(setting);
    expect(JSON.parse(json)).toEqual({
      v: 1,
      crop: { mode: 'auto', l: 0.051, t: 0.04, r: 0.05, b: 0.03 },
    });
    expect(cropFromMarginsJson(json)).toEqual({
      mode: 'auto',
      margins: { l: 0.051, t: 0.04, r: 0.05, b: 0.03 },
    });
  });

  it('kapalı kip oranları saklar (elle ayar kaybolmaz)', () => {
    const json = cropToMarginsJson({ mode: 'off', margins: { l: 0.1, t: 0, r: 0.1, b: 0 } });
    expect(cropFromMarginsJson(json)).toEqual({
      mode: 'off',
      margins: { l: 0.1, t: 0, r: 0.1, b: 0 },
    });
  });

  it('yok, bozuk, bilinmeyen sürüm ve geçersiz kip null döner', () => {
    expect(cropFromMarginsJson(null)).toBeNull();
    expect(cropFromMarginsJson('')).toBeNull();
    expect(cropFromMarginsJson('{')).toBeNull();
    expect(cropFromMarginsJson('[]')).toBeNull();
    expect(cropFromMarginsJson('{"v":2,"crop":{"mode":"auto"}}')).toBeNull();
    expect(cropFromMarginsJson('{"v":1,"crop":{"mode":"zoom"}}')).toBeNull();
    expect(cropFromMarginsJson('{"v":1}')).toBeNull();
  });

  it('aşırı değerler okunurken sınırlanır', () => {
    const s = cropFromMarginsJson('{"v":1,"crop":{"mode":"manual","l":5,"t":-1,"r":"x","b":0.1}}');
    expect(s).toEqual({ mode: 'manual', margins: { l: CROP_MAX_EDGE, t: 0, r: 0, b: 0.1 } });
  });

  it('activeCrop: kapalı kip ya da sıfır oranlar etkin kırpma değildir', () => {
    expect(activeCrop(CROP_OFF)).toBeNull();
    expect(activeCrop(null)).toBeNull();
    expect(activeCrop({ mode: 'off', margins: { l: 0.1, t: 0.1, r: 0.1, b: 0.1 } })).toBeNull();
    expect(activeCrop({ mode: 'auto', margins: NO_CROP })).toBeNull();
    expect(activeCrop({ mode: 'manual', margins: { l: 0.1, t: 0, r: 0, b: 0 } })).toEqual({
      l: 0.1,
      t: 0,
      r: 0,
      b: 0,
    });
  });
});
