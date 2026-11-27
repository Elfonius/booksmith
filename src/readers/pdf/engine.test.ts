import { describe, expect, it } from 'vitest';

import {
  BOOK_ORIGIN,
  MAX_CANVAS_PIXELS,
  MAX_RANGE_BYTES,
  RANGE_CHUNK_BYTES,
  bsassetUrl,
  canvasBackingSize,
  clampChunk,
  fitScale,
  isRangeMode,
  pdfWorkerSource,
  pdfWorkerUrl,
  rangeHeader,
  textLayerCssVariables,
  unrotatedPageSize,
} from './engine';

// Pure helpers: no DOM or PDF.js needed. `engine.ts` loads pdfjs-dist dynamically only
// in `openPdf`; these tests run in a Node environment.

describe('bsassetUrl', () => {
  it('protokol biçimini üretir: http://bsasset.localhost/book/<id>', () => {
    expect(bsassetUrl('0190f3a1-7c2b-7d3e-8f40-9a1b2c3d4e5f')).toBe(
      `${BOOK_ORIGIN}/book/0190f3a1-7c2b-7d3e-8f40-9a1b2c3d4e5f`,
    );
  });

  it('kısa kimlikte çift eğik çizgi veya sorgu eklemez', () => {
    expect(bsassetUrl('book-a')).toBe('http://bsasset.localhost/book/book-a');
  });

  it('protokolün reddettiği kimlikleri URL kurmadan reddeder (yol sızdırmaz)', () => {
    for (const bad of [
      '',
      '../book/x',
      'BOOK-A',
      '-book',
      'book_a',
      'book a',
      'book/a',
      'book\\a',
      'a:ads',
      'a'.repeat(65),
    ]) {
      expect(() => bsassetUrl(bad)).toThrow(TypeError);
    }
  });
});

describe('pdfjs document scripting (G-07)', () => {
  it('pdf_document_is_opened_with_scripting_disabled', async () => {
    // PDF.js 6.4.299 has NO document-level `enableScripting` parameter
    // (it is an annotation-layer option); there is no document script-execution surface.
    // The version floor is above CVE-2024-4367 (>=4.2.67) and CVE-2026-16633 (>=6.2.108).
    const { readFileSync } = await import('node:fs');
    const pkg = JSON.parse(
      readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'),
    ) as { dependencies: Record<string, string> };
    const pinned = pkg.dependencies['pdfjs-dist'] ?? '';
    expect(pinned).toMatch(/6\.4\.299/);
    const engine = readFileSync(new URL('./engine.ts', import.meta.url), 'utf8');
    expect(engine).not.toContain('enableScripting: true');
    expect(engine).not.toContain('isEvalSupported: true');
  });
});

describe('pdf worker CSP (G-06)', () => {
  it('pdf_worker_loaded_from_self', () => {
    const url = pdfWorkerUrl('http://tauri.localhost');
    expect(url.startsWith('blob:')).toBe(true);
    const source = pdfWorkerSource('http://tauri.localhost');
    expect(source).toBe('import "http://tauri.localhost/pdfjs/pdf.worker.min.mjs";');
    expect(source).not.toContain('eval(');
  });

  it('the document policy allows the blob worker (and no wider script source)', async () => {
    const { readFileSync } = await import('node:fs');
    const config = JSON.parse(
      readFileSync(new URL('../../../src-tauri/tauri.conf.json', import.meta.url), 'utf8'),
    ) as { app: { security: { csp: string } } };
    expect(config.app.security.csp).toContain("worker-src 'self' blob:");
    expect(config.app.security.csp).toContain("script-src 'self';");
    expect(config.app.security.csp).not.toContain("script-src 'self' 'unsafe-eval'");
  });
});

describe('isRangeMode', () => {
  it('16 MiB tam sınırda url: kipindedir (protokol 200 döner)', () => {
    expect(isRangeMode(MAX_RANGE_BYTES)).toBe(false);
  });

  it('16 MiB + 1 bayt Range kipine geçer', () => {
    expect(isRangeMode(MAX_RANGE_BYTES + 1)).toBe(true);
  });

  it('küçük ve büyük dosyalarda karar', () => {
    expect(isRangeMode(1)).toBe(false);
    expect(isRangeMode(1_500_000)).toBe(false);
    expect(isRangeMode(31_135_783)).toBe(true); // pd-text-chinawhoswho-1922.pdf
  });
});

describe('rangeHeader', () => {
  it('RFC 9110 tek aralık başlığını üretir (uçlar dahil)', () => {
    expect(rangeHeader(0, 1023)).toBe('bytes=0-1023');
  });

  it('tek baytlık aralık', () => {
    expect(rangeHeader(0, 0)).toBe('bytes=0-0');
    expect(rangeHeader(4_194_304, 4_194_304)).toBe('bytes=4194304-4194304');
  });

  it('16 MiB parçanın son aralığı', () => {
    expect(rangeHeader(0, MAX_RANGE_BYTES - 1)).toBe('bytes=0-16777215');
  });

  it('geçersiz aralıkta RangeError (negatif, ters, tam sayı olmayan)', () => {
    expect(() => rangeHeader(-1, 10)).toThrow(RangeError);
    expect(() => rangeHeader(10, 9)).toThrow(RangeError);
    expect(() => rangeHeader(0, 1.5)).toThrow(RangeError);
    expect(() => rangeHeader(Number.NaN, 1)).toThrow(RangeError);
  });
});

describe('clampChunk', () => {
  it('4 MiB varsayılanı olduğu gibi geçirir', () => {
    expect(clampChunk(RANGE_CHUNK_BYTES)).toBe(RANGE_CHUNK_BYTES);
  });

  it('1 MiB altındaki değeri 1 bayta çeker', () => {
    expect(clampChunk(0)).toBe(1);
    expect(clampChunk(-5)).toBe(1);
  });

  it('16 MiB üstünü protokol tavanına kırpar', () => {
    expect(clampChunk(MAX_RANGE_BYTES + 1)).toBe(MAX_RANGE_BYTES);
    expect(clampChunk(200 * 1024 * 1024)).toBe(MAX_RANGE_BYTES);
  });

  it('geçersiz (sonlu olmayan) değerde varsayılana döner', () => {
    expect(clampChunk(Number.NaN)).toBe(RANGE_CHUNK_BYTES);
    expect(clampChunk(Number.POSITIVE_INFINITY)).toBe(RANGE_CHUNK_BYTES);
  });

  it('kesirli değeri aşağı yuvarlar', () => {
    expect(clampChunk(1024.9)).toBe(1024);
  });
});

describe('unrotatedPageSize (locator page_size, A7/I1)', () => {
  // PDF.js `PDFPageProxy.getViewport` contract: if `rotation` is not given the page's
  // own `/Rotate` applies; at 90/270 width/height swap.
  function fakePage(mediaBox: { w: number; h: number }, rotate: number) {
    return {
      getViewport({ scale, rotation = rotate }: { scale: number; rotation?: number }) {
        const swapped = rotation % 180 !== 0;
        return {
          width: (swapped ? mediaBox.h : mediaBox.w) * scale,
          height: (swapped ? mediaBox.w : mediaBox.h) * scale,
        };
      },
    };
  }

  it('/Rotate 90 portre MediaBox: döndürülmemiş boyut (w < h)', () => {
    const page = fakePage({ w: 612, h: 792 }, 90);
    // The display size (default) comes out swapped; it is not used for the locator.
    expect(page.getViewport({ scale: 1 })).toEqual({ width: 792, height: 612 });
    expect(unrotatedPageSize(page)).toEqual({ w: 612, h: 792 });
  });

  it('/Rotate 270 aynı döndürülmemiş boyutu verir', () => {
    expect(unrotatedPageSize(fakePage({ w: 612, h: 792 }, 270))).toEqual({ w: 612, h: 792 });
  });

  it('/Rotate 0: eski davranışla (görüntü boyutu) aynı', () => {
    const page = fakePage({ w: 612, h: 792 }, 0);
    const old = page.getViewport({ scale: 1 });
    expect(unrotatedPageSize(page)).toEqual({ w: old.width, h: old.height });
  });
});

describe('text layer CSS variables (UserUnit, P1-1)', () => {
  // PDF.js `PDFPageProxy.userUnit` (default 1) must pass to the text layer;
  // if a fixed 1 is written, selection/highlight drift on `/UserUnit ≠ 1` PDFs.
  function fakePage(userUnit?: number) {
    return { userUnit } as unknown as { userUnit?: number };
  }

  it('userunit_25_is_written_to_the_text_layer_variable', () => {
    const variables = textLayerCssVariables(fakePage(2.5), 1);
    expect(variables['--user-unit']).toBe('2.5');
    expect(variables['--scale-factor']).toBe('1');
    expect(variables['--total-scale-factor']).toBe('calc(var(--scale-factor) * var(--user-unit))');
  });

  it('missing_or_invalid_userunit_falls_back_to_one', () => {
    expect(textLayerCssVariables(fakePage(undefined), 2)['--user-unit']).toBe('1');
    expect(textLayerCssVariables(fakePage(0), 2)['--user-unit']).toBe('1');
    expect(textLayerCssVariables(fakePage(Number.NaN), 2)['--user-unit']).toBe('1');
  });
});

describe('yakınlaştırma (UR4, U4/S6): fit × zoom ve tuval piksel tavanı', () => {
  const base = { width: 612, height: 792 };

  it('viewport_scale_matches_zoom_times_fit', () => {
    const fit = { width: 400, height: 300, maxScale: 2 } as const;
    const page = fitScale(base, fit);
    // Fit: the smaller of the aspect ratios (300/792), the maxScale clamp is separate.
    expect(page).toBeCloseTo(300 / 792, 12);
    expect(fitScale(base, { ...fit, zoom: 2 })).toBeCloseTo(page * 2, 12);
    expect(fitScale(base, { ...fit, zoom: 4 })).toBeCloseTo(page * 4, 12);
    // `maxScale` clamps only the "fit page" base; the zoom multiplier stacks on top.
    const large = { width: 5000, height: 5000, maxScale: 2 };
    expect(fitScale(base, large)).toBe(2);
    expect(fitScale(base, { ...large, zoom: 2 })).toBe(4);
    // The lower-bound multiplier also stacks on the base (clamping is the caller's job).
    expect(fitScale(base, { ...fit, zoom: 0.25 })).toBeCloseTo(page * 0.25, 12);
  });

  it('zoom_canvas_pixel_cap_applies_at_dpr_2_and_zoom_4', () => {
    const cssWidth = base.width * 4;
    const cssHeight = base.height * 4;
    const capped = canvasBackingSize(cssWidth, cssHeight, 2);
    // 4896 × 6336 = 31.0 MP > 16 MP: the canvas is drawn with the cap, the CSS size does not change.
    expect(capped.width * capped.height).toBeLessThanOrEqual(MAX_CANVAS_PIXELS);
    expect(capped.width).toBeLessThan(cssWidth * 2);
    expect(capped.height).toBeLessThan(cssHeight * 2);
    expect(capped.width / capped.height).toBeCloseTo(cssWidth / cssHeight, 2);
    expect(capped.width).toBeGreaterThan(0);
    // Below the cap the canvas stays at full dpr resolution.
    expect(canvasBackingSize(600, 800, 2)).toEqual({
      width: 1200,
      height: 1600,
      scaleX: 2,
      scaleY: 2,
    });
    expect(canvasBackingSize(600, 800, 1)).toEqual({
      width: 600,
      height: 800,
      scaleX: 1,
      scaleY: 1,
    });
  });
});
