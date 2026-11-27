import { describe, expect, it } from 'vitest';

import {
  CONTEXT_CHARS,
  clampUnitRect,
  contextAround,
  displayUnitRectToPage,
  LINE_MAX_GAP,
  mergeLineRects,
  pageUnitRectToDisplay,
  quarterTurns,
  isFiniteRect,
  isPdfLocatorPositioned,
  layoutTextItems,
  locatorToRects,
  normalizeRect,
  pageTextFromItems,
  pageFromPdfLocatorJson,
  parsePdfLocatorJson,
  progressLocationFromPdfLocatorJson,
  sliceRangesForCharRange,
  type PdfLocator,
} from './locator';

// Pure helpers: no DOM or PDF.js needed. `locator.ts` loads no module;
// these tests run in a Node environment.

describe('pageTextFromItems / layoutTextItems', () => {
  it('öğeleri sırayla birleştirir, hasEOL → \\n ekler', () => {
    const items = [
      { str: 'birinci satır', hasEOL: true },
      { str: 'ikinci satır', hasEOL: false },
    ];
    expect(pageTextFromItems(items)).toBe('birinci satır\nikinci satır');
  });

  it('boş öğeler metne bir şey eklemez ama ofset dilimi olarak durur', () => {
    const { text, slices } = layoutTextItems([
      { str: '', hasEOL: false },
      { str: 'a', hasEOL: true },
      { str: '', hasEOL: false },
      { str: 'b', hasEOL: false },
    ]);
    expect(text).toBe('a\nb');
    expect(slices.map((slice) => [slice.str, slice.start, slice.end])).toEqual([
      ['', 0, 0],
      ['a', 0, 1],
      ['', 2, 2],
      ['b', 2, 3],
    ]);
  });

  it('boşlukları kırpmaz (ham metin)', () => {
    expect(pageTextFromItems([{ str: '  a  b  ' }, { str: ' c' }])).toBe('  a  b   c');
  });

  it('tire birleştirme yapmaz: satır sonundaki tire ham kalır', () => {
    expect(pageTextFromItems([{ str: 'gözet-' }, { str: 'leme', hasEOL: true }])).toBe(
      'gözet-leme\n',
    );
  });

  it('`str` alanı olmayan (TextMarkedContent) öğeleri atlar', () => {
    const items = [
      { type: 'beginMarkedContent', id: 'x' },
      { str: 'metin', hasEOL: false },
      { type: 'endMarkedContent', id: 'x' },
    ];
    expect(pageTextFromItems(items)).toBe('metin');
  });

  it('hasEOL her öğede yoksa false sayılır', () => {
    expect(pageTextFromItems([{ str: 'a' }, { str: 'b' }])).toBe('ab');
  });
});

describe('contextAround', () => {
  const text = 'ABCDEFGHIJ';

  it('varsayılan 32 karakter bağlam verir', () => {
    expect(CONTEXT_CHARS).toBe(32);
    const long = `${'x'.repeat(50)}|arama|${'y'.repeat(50)}`;
    const start = long.indexOf('arama');
    const { prefix, suffix } = contextAround(long, start, start + 5);
    expect(prefix).toBe(`${'x'.repeat(31)}|`);
    expect(suffix).toBe(`|${'y'.repeat(31)}`);
    expect(prefix).toHaveLength(CONTEXT_CHARS);
    expect(suffix).toHaveLength(CONTEXT_CHARS);
  });

  it('sayfa başında prefix, sayfa sonunda suffix boş kalır', () => {
    expect(contextAround(text, 0, 3)).toEqual({ prefix: '', suffix: 'DEFGHIJ' });
    expect(contextAround(text, 7, 10)).toEqual({ prefix: 'ABCDEFG', suffix: '' });
  });

  it('kısa metinde tüm bağlamı verir', () => {
    expect(contextAround('abc', 1, 2)).toEqual({ prefix: 'a', suffix: 'c' });
  });

  it('n parametresini uygular', () => {
    expect(contextAround(text, 5, 6, 2)).toEqual({ prefix: 'DE', suffix: 'GH' });
  });

  it('aralık dışı ofsetleri kırpar (bozuk girdi patlatmaz)', () => {
    expect(contextAround(text, -5, 3)).toEqual({ prefix: '', suffix: 'DEFGHIJ' });
    expect(contextAround(text, 7, 999)).toEqual({ prefix: 'ABCDEFG', suffix: '' });
    expect(contextAround(text, Number.NaN, Number.NaN, -3)).toEqual({ prefix: '', suffix: '' });
  });
});

describe('normalizeRect', () => {
  it('sayfa uzayındaki dikdörtgeni 0..1 aralığına çevirir', () => {
    expect(normalizeRect({ x: 61.2, y: 396, w: 244.8, h: 16.6 }, 612, 792)).toEqual({
      x: expect.closeTo(0.1, 12),
      y: expect.closeTo(0.5, 12),
      w: expect.closeTo(0.4, 12),
      h: expect.closeTo(0.02095959595959596, 12),
    });
  });

  it('sayfa dışına taşan kısmı kırpar', () => {
    const rect = normalizeRect({ x: -100, y: -10, w: 712, h: 1200 }, 612, 792);
    expect(rect).not.toBeNull();
    expect(rect?.x).toBe(0);
    expect(rect?.y).toBe(0);
    expect(rect?.w).toBe(1);
    expect(rect?.h).toBe(1);
  });

  it('sağ/alt taşmayı ayrı kırpar', () => {
    const rect = normalizeRect({ x: 500, y: 700, w: 500, h: 500 }, 612, 792);
    expect(rect?.x).toBeCloseTo(500 / 612, 12);
    expect(rect?.y).toBeCloseTo(700 / 792, 12);
    expect(rect?.w).toBeCloseTo(1 - 500 / 612, 12);
    expect(rect?.h).toBeCloseTo(1 - 700 / 792, 12);
  });

  it('tamamen sayfa dışındaki ya da boş dikdörtgende null', () => {
    expect(normalizeRect({ x: 700, y: 10, w: 20, h: 20 }, 612, 792)).toBeNull();
    expect(normalizeRect({ x: 10, y: 10, w: 0, h: 20 }, 612, 792)).toBeNull();
    expect(normalizeRect({ x: 10, y: 10, w: -5, h: 20 }, 612, 792)).toBeNull();
  });

  it('geçersiz sayfa boyutunda / sonlu olmayan sayıda null', () => {
    expect(normalizeRect({ x: 1, y: 1, w: 1, h: 1 }, 0, 792)).toBeNull();
    expect(normalizeRect({ x: 1, y: 1, w: 1, h: 1 }, 612, Number.NaN)).toBeNull();
    expect(normalizeRect({ x: Number.NaN, y: 1, w: 1, h: 1 }, 612, 792)).toBeNull();
    expect(normalizeRect({ x: 1, y: 1, w: Number.POSITIVE_INFINITY, h: 1 }, 612, 792)).toBeNull();
  });
});

describe('clampUnitRect', () => {
  it('0..1 içindeki dikdörtgeni değiştirmeden geçirir', () => {
    const rect = clampUnitRect({ x: 0.1, y: 0.2, w: 0.3, h: 0.4 });
    expect(rect?.x).toBeCloseTo(0.1, 12);
    expect(rect?.y).toBeCloseTo(0.2, 12);
    expect(rect?.w).toBeCloseTo(0.3, 12);
    expect(rect?.h).toBeCloseTo(0.4, 12);
  });

  it('taşan dikdörtgeni birim kareye kırpar', () => {
    const rect = clampUnitRect({ x: -0.5, y: 0.8, w: 2, h: 0.5 });
    expect(rect?.x).toBe(0);
    expect(rect?.y).toBeCloseTo(0.8, 12);
    expect(rect?.w).toBe(1);
    expect(rect?.h).toBeCloseTo(0.2, 12);
  });

  it('kırpma sonrası alanı kalmayan ya da geçersiz dikdörtgende null', () => {
    expect(clampUnitRect({ x: 1.2, y: 0.1, w: 0.2, h: 0.2 })).toBeNull();
    expect(clampUnitRect({ x: 0.1, y: 0.1, w: 0, h: 0.2 })).toBeNull();
    expect(clampUnitRect({ x: Number.NaN, y: 0.1, w: 0.2, h: 0.2 })).toBeNull();
  });

  it('keeps the exact unit square and rejects infinities and negative sizes', () => {
    expect(clampUnitRect({ x: 0, y: 0, w: 1, h: 1 })).toEqual({ x: 0, y: 0, w: 1, h: 1 });
    expect(clampUnitRect({ x: 0.5, y: 0.5, w: Number.POSITIVE_INFINITY, h: 0.1 })).toBeNull();
    expect(clampUnitRect({ x: 0.5, y: 0.5, w: 0.1, h: Number.NEGATIVE_INFINITY })).toBeNull();
    expect(clampUnitRect({ x: 0.5, y: 0.5, w: -0.2, h: 0.1 })).toBeNull();
    expect(clampUnitRect({ x: 0.5, y: 0.5, w: 0.1, h: -0.2 })).toBeNull();
  });
});

describe('isFiniteRect', () => {
  it('sonlu sayıları kabul eder, NaN/Infinity reddeder', () => {
    expect(isFiniteRect({ x: 0, y: 0, w: 1, h: 1 })).toBe(true);
    expect(isFiniteRect({ x: 0, y: 0, w: 1, h: Number.NaN })).toBe(false);
    expect(isFiniteRect({ x: Number.POSITIVE_INFINITY, y: 0, w: 1, h: 1 })).toBe(false);
  });
});

describe('locatorToRects', () => {
  const locator: PdfLocator = {
    v: 1,
    type: 'pdf',
    page: 3,
    page_label: '1',
    page_size: { w: 612, h: 792 },
    rotation: 0,
    segments: [{ page: 3, rects: [{ x: 0.1, y: 0.25, w: 0.5, h: 0.02 }] }],
    quote: 'metin',
    prefix: '',
    suffix: '',
  };

  it("normalize dikdörtgeni sayfa boyutu × ölçek ile CSS px'e çevirir", () => {
    const at1 = locatorToRects(locator, 1);
    expect(at1).toHaveLength(1);
    expect(at1[0]?.x).toBeCloseTo(61.2, 12);
    expect(at1[0]?.y).toBeCloseTo(198, 12);
    expect(at1[0]?.w).toBeCloseTo(306, 12);
    expect(at1[0]?.h).toBeCloseTo(15.84, 12);
    const at2 = locatorToRects(locator, 2);
    expect(at2[0]?.x).toBeCloseTo(122.4, 12);
    expect(at2[0]?.w).toBeCloseTo(612, 12);
    expect(at2[0]?.h).toBeCloseTo(31.68, 12);
  });

  it('0..1 dışına taşan dikdörtgeni kırpar (güvenilmeyen import)', () => {
    const overflow: PdfLocator = {
      ...locator,
      segments: [{ page: 3, rects: [{ x: -0.2, y: 0.9, w: 1.5, h: 0.5 }] }],
    };
    const rects = locatorToRects(overflow, 1);
    expect(rects).toHaveLength(1);
    expect(rects[0]?.x).toBe(0);
    expect(rects[0]?.y).toBeCloseTo(0.9 * 792, 12);
    expect(rects[0]?.w).toBe(612);
    expect(rects[0]?.h).toBeCloseTo(0.1 * 792, 12);
  });

  it('başka sayfanın segmentini çizmez', () => {
    const other: PdfLocator = {
      ...locator,
      segments: [
        { page: 2, rects: [{ x: 0.1, y: 0.1, w: 0.1, h: 0.1 }] },
        { page: 3, rects: [{ x: 0.2, y: 0.2, w: 0.2, h: 0.2 }] },
      ],
    };
    const rects = locatorToRects(other, 1);
    expect(rects).toHaveLength(1);
    expect(rects[0]?.x).toBeCloseTo(0.2 * 612, 12);
  });

  it('segments boşsa boş dizi', () => {
    expect(locatorToRects({ ...locator, segments: [] }, 1)).toEqual([]);
  });

  it("geçersiz page_size'ta boş dizi", () => {
    expect(locatorToRects({ ...locator, page_size: { w: 0, h: 792 } }, 1)).toEqual([]);
  });

  it('90 katı olmayan dönüşte RangeError (sessiz yanlış kutu yok)', () => {
    expect(() => locatorToRects({ ...locator, rotation: 45 }, 1)).toThrow(RangeError);
    expect(() => locatorToRects(locator, 1, 91)).toThrow(RangeError);
    expect(() => locatorToRects({ ...locator, rotation: 360 }, 1)).not.toThrow();
    expect(() => locatorToRects({ ...locator, rotation: 90 }, 1)).not.toThrow();
    expect(() => locatorToRects({ ...locator, rotation: -90 }, 1)).not.toThrow();
  });

  it('dönüş saklanan kutuyu değil, görüntü kutusunu döndürür (A7)', () => {
    const base: PdfLocator = {
      ...locator,
      page_size: { w: 600, h: 800 },
      segments: [{ page: locator.page, rects: [{ x: 0, y: 0, w: 0.5, h: 0.25 }] }],
    };
    // Top-left box (300×200); at 90° clockwise it goes to the top right, the page is visible as 800×600.
    expect(locatorToRects({ ...base, rotation: 90 }, 1)).toEqual([
      { x: 600, y: 0, w: 200, h: 300 },
    ]);
    expect(locatorToRects({ ...base, rotation: 180 }, 1)).toEqual([
      { x: 300, y: 600, w: 300, h: 200 },
    ]);
    expect(locatorToRects({ ...base, rotation: 270 }, 1)).toEqual([
      { x: 0, y: 300, w: 200, h: 300 },
    ]);
    // An explicit display rotation overrides locator.rotation.
    expect(locatorToRects({ ...base, rotation: 90 }, 1, 0)).toEqual([
      { x: 0, y: 0, w: 300, h: 200 },
    ]);
  });

  it('geçersiz ölçekte RangeError', () => {
    expect(() => locatorToRects(locator, 0)).toThrow(RangeError);
    expect(() => locatorToRects(locator, -1)).toThrow(RangeError);
    expect(() => locatorToRects(locator, Number.NaN)).toThrow(RangeError);
  });

  it("boş/geçersiz rect'leri atlar", () => {
    const mixed: PdfLocator = {
      ...locator,
      segments: [
        {
          page: 3,
          rects: [
            { x: 0.1, y: 0.1, w: 0, h: 0.1 },
            { x: Number.NaN, y: 0.1, w: 0.1, h: 0.1 },
            { x: 0.5, y: 0.5, w: 0.25, h: 0.25 },
          ],
        },
      ],
    };
    expect(locatorToRects(mixed, 1)).toHaveLength(1);
  });
});

describe('sliceRangesForCharRange (S8a arama isabeti → metin katmanı)', () => {
  const slices = layoutTextItems([
    { str: 'birinci satır', hasEOL: true }, // 0..13, \n 13
    { str: 'ikinci satır', hasEOL: false }, // 14..26
  ]).slices;

  it('tek öğe içindeki aralığı yerel ofsetlere çevirir', () => {
    expect(sliceRangesForCharRange(slices, 4, 11)).toEqual([{ slice: 0, start: 4, end: 11 }]);
  });

  it('iki öğeye yayılan aralığı parçalar, aradaki \\n atlanır', () => {
    expect(sliceRangesForCharRange(slices, 10, 18)).toEqual([
      { slice: 0, start: 10, end: 13 },
      { slice: 1, start: 0, end: 4 },
    ]);
  });

  it('yalnız satır sonuna düşen aralık isabet üretmez (\\n hiçbir dilimde değil)', () => {
    expect(sliceRangesForCharRange(slices, 13, 14)).toEqual([]);
  });

  it('boş öğeleri atlar, taşan uçları kırpar', () => {
    const withEmpty = layoutTextItems([
      { str: '', hasEOL: false },
      { str: 'ab', hasEOL: true },
      { str: '', hasEOL: false },
    ]).slices;
    expect(sliceRangesForCharRange(withEmpty, 0, 999)).toEqual([{ slice: 1, start: 0, end: 2 }]);
  });

  it('boş, ters ve sonlu olmayan aralıkta boş dizi', () => {
    expect(sliceRangesForCharRange(slices, 5, 5)).toEqual([]);
    expect(sliceRangesForCharRange(slices, 9, 3)).toEqual([]);
    expect(sliceRangesForCharRange(slices, Number.NaN, 5)).toEqual([]);
    expect(sliceRangesForCharRange(slices, 0, Number.POSITIVE_INFINITY)).toEqual([]);
  });

  it('kesirli ofsetleri aşağı yuvarlar', () => {
    expect(sliceRangesForCharRange(slices, 4.9, 6.2)).toEqual([{ slice: 0, start: 4, end: 6 }]);
  });
});

describe('parsePdfLocatorJson (S7 kalıcılık)', () => {
  const valid = {
    v: 1,
    type: 'pdf',
    page: 3,
    page_label: '1',
    page_size: { w: 612, h: 792 },
    rotation: 0,
    segments: [{ page: 3, rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.02 }] }],
    quote: 'Işık',
    prefix: 'önce',
    suffix: 'sonra',
  };

  it('geçerli zarfı PdfLocator olarak çözer', () => {
    const locator = parsePdfLocatorJson(JSON.stringify(valid));
    expect(locator).not.toBeNull();
    expect(locator?.v).toBe(1);
    expect(locator?.type).toBe('pdf');
    expect(locator?.page).toBe(3);
    expect(locator?.page_label).toBe('1');
    expect(locator?.page_size).toEqual({ w: 612, h: 792 });
    // `clampUnitRect` recomputes after clamping: floating-point tolerance.
    expect(locator?.segments).toHaveLength(1);
    const rect = locator?.segments?.[0]?.rects[0];
    expect(rect?.x).toBeCloseTo(0.1, 12);
    expect(rect?.y).toBeCloseTo(0.2, 12);
    expect(rect?.w).toBeCloseTo(0.3, 12);
    expect(rect?.h).toBeCloseTo(0.02, 12);
    expect(locator?.quote).toBe('Işık');
    expect(locator?.prefix).toBe('önce');
    expect(locator?.suffix).toBe('sonra');
  });

  it('eksik isteğe bağlı alanları normalize eder', () => {
    const locator = parsePdfLocatorJson(
      JSON.stringify({
        v: 1,
        type: 'pdf',
        page: 1,
        page_size: { w: 100, h: 200 },
        segments: [{ page: 1, rects: [{ x: 0, y: 0, w: 1, h: 1 }] }],
      }),
    );
    expect(locator?.page_label).toBeNull();
    expect(locator?.rotation).toBe(0);
    expect(locator?.quote).toBe('');
    expect(locator?.prefix).toBe('');
    expect(locator?.suffix).toBe('');
  });

  it('bozuk JSON, yanlış sürüm/tür/sayfa ve bozuk page_size reddedilir', () => {
    for (const bad of [
      'not json',
      '[]',
      'null',
      '"pdf"',
      '42',
      JSON.stringify({ ...valid, v: 2 }),
      JSON.stringify({ ...valid, type: 'epub' }),
      JSON.stringify({ ...valid, page: 0 }),
      JSON.stringify({ ...valid, page: 1.5 }),
      JSON.stringify({ ...valid, page: '3' }),
      JSON.stringify({ ...valid, page_size: { w: 0, h: 792 } }),
      JSON.stringify({ ...valid, page_size: { w: '612', h: 792 } }),
      JSON.stringify({ ...valid, page_size: [612, 792] }),
      JSON.stringify({ ...valid, page_size: null }),
      JSON.stringify({ ...valid, segments: 'x' }),
    ]) {
      expect(parsePdfLocatorJson(bad)).toBeNull();
    }
  });

  // Rust treats the `page_size` and `segments` fields as optional
  // (`export.rs` `validate_page_size`/`validate_segments`). TS must accept the same envelope;
  // otherwise a highlight Rust accepted is silently never drawn.
  it('rust_optional_locator_fields_are_accepted_and_marked_unpositioned', () => {
    const locator = parsePdfLocatorJson('{"v":1,"type":"pdf","page":7}');
    expect(locator).not.toBeNull();
    expect(locator?.page).toBe(7);
    expect(locator?.page_size).toBeUndefined();
    expect(locator?.segments).toBeUndefined();
    expect(locator).not.toBeNull();
    expect(isPdfLocatorPositioned(locator as PdfLocator)).toBe(false);
    expect(locatorToRects(locator as PdfLocator, 1)).toEqual([]);

    // Empty `segments` is also valid in Rust; no box, unpositioned.
    const empty = parsePdfLocatorJson(JSON.stringify({ ...valid, segments: [] }));
    expect(empty).not.toBeNull();
    expect(isPdfLocatorPositioned(empty as PdfLocator)).toBe(false);
  });

  it('unsupported_rotation_is_accepted_but_not_positioned', () => {
    const locator = parsePdfLocatorJson(JSON.stringify({ ...valid, rotation: 45 }));
    expect(locator).not.toBeNull();
    expect(isPdfLocatorPositioned(locator as PdfLocator)).toBe(false);
  });

  it('normalizes non-string optional fields and drops unknown fields', () => {
    const locator = parsePdfLocatorJson(
      JSON.stringify({
        ...valid,
        page_label: 7,
        quote: 42,
        prefix: null,
        suffix: ['x'],
        rotation: 90,
        extra: 'ignored',
      }),
    );
    expect(locator).not.toBeNull();
    expect(locator?.page_label).toBeNull();
    expect(locator?.quote).toBe('');
    expect(locator?.prefix).toBe('');
    expect(locator?.suffix).toBe('');
    expect(locator?.rotation).toBe(90);
    expect(Object.keys(locator ?? {}).sort()).toEqual([
      'page',
      'page_label',
      'page_size',
      'prefix',
      'quote',
      'rotation',
      'segments',
      'suffix',
      'type',
      'v',
    ]);
  });

  it('skips structurally invalid segments and rects but keeps the valid ones', () => {
    const locator = parsePdfLocatorJson(
      JSON.stringify({
        ...valid,
        segments: [
          null,
          'x',
          [],
          42,
          { page: 0, rects: [] },
          { page: 1.5, rects: [] },
          { page: 3, rects: null },
          { page: 3, rects: [null, 7, [], { x: '0.1', y: 0.1, w: 0.1, h: 0.1 }] },
          { page: 3, rects: [{ x: 0.25, y: 0.25, w: 0.5, h: 0.5 }] },
        ],
      }),
    );
    expect(locator?.segments?.map((segment) => segment.page)).toEqual([3]);
    expect(locator?.segments?.[0]?.rects).toEqual([{ x: 0.25, y: 0.25, w: 0.5, h: 0.5 }]);
  });

  it('geçersiz dikdörtgenleri atlar; hepsi geçersizse locator konumsuz kalır', () => {
    const mixed = parsePdfLocatorJson(
      JSON.stringify({
        ...valid,
        segments: [
          {
            page: 3,
            rects: [
              { x: 1.4, y: 0.1, w: 0.2, h: 0.1 },
              { x: 0.2, y: 0.2, w: 0.2, h: 0.2 },
            ],
          },
        ],
      }),
    );
    expect(mixed?.segments?.[0]?.rects).toEqual([{ x: 0.2, y: 0.2, w: 0.2, h: 0.2 }]);

    const none = parsePdfLocatorJson(
      JSON.stringify({
        ...valid,
        segments: [{ page: 3, rects: [{ x: -1, y: 0, w: 0.2, h: 0.2 }] }],
      }),
    );
    // No silent loss: the locator is returned, there is no box to draw (the orphan stays visible).
    expect(none).not.toBeNull();
    expect(none?.segments).toEqual([]);
    expect(isPdfLocatorPositioned(none as PdfLocator)).toBe(false);
  });

  it('çözülen locator locatorToRects ile çizilebilir', () => {
    const locator = parsePdfLocatorJson(JSON.stringify(valid));
    expect(locator).not.toBeNull();
    if (locator !== null) {
      const rects = locatorToRects(locator, 1);
      expect(rects).toHaveLength(1);
      expect(rects[0]?.x).toBeCloseTo(0.1 * 612, 12);
    }
  });
});

describe('pageFromPdfLocatorJson (S7 resume)', () => {
  it("asgari ilerleme locator'ından sayfayı çıkarır", () => {
    expect(pageFromPdfLocatorJson('{"v":1,"type":"pdf","page":7}')).toBe(7);
    expect(
      pageFromPdfLocatorJson(JSON.stringify({ v: 1, type: 'pdf', page: 42, quote: 'x' })),
    ).toBe(42);
  });

  it('bozuk ya da yanlış zarfta null', () => {
    for (const bad of [
      'not json',
      '[]',
      'null',
      '{"v":2,"type":"pdf","page":7}',
      '{"v":1,"type":"epub","page":7}',
      '{"v":1,"type":"pdf","page":0}',
      '{"v":1,"type":"pdf","page":1.2}',
      '{"v":1,"type":"pdf","page":"7"}',
      '{"v":1,"type":"pdf"}',
    ]) {
      expect(pageFromPdfLocatorJson(bad)).toBeNull();
    }
  });
});

describe('progressLocationFromPdfLocatorJson (P1.4 sayfa-içi oran)', () => {
  it('oranı okur; eski kayıtta oran yoktur → sayfa tepesi', () => {
    expect(progressLocationFromPdfLocatorJson('{"v":1,"type":"pdf","page":7,"ratio":0.5}')).toEqual(
      { page: 7, ratio: 0.5 },
    );
    expect(progressLocationFromPdfLocatorJson('{"v":1,"type":"pdf","page":7}')).toEqual({
      page: 7,
      ratio: 0,
    });
  });

  it('geçersiz oranı güvenli aralığa kırpar', () => {
    expect(
      progressLocationFromPdfLocatorJson('{"v":1,"type":"pdf","page":7,"ratio":1.8}')?.ratio,
    ).toBe(1);
    expect(
      progressLocationFromPdfLocatorJson('{"v":1,"type":"pdf","page":7,"ratio":-0.2}')?.ratio,
    ).toBe(0);
    expect(
      progressLocationFromPdfLocatorJson('{"v":1,"type":"pdf","page":7,"ratio":"x"}')?.ratio,
    ).toBe(0);
  });

  it('bozuk zarfta null (sayfa kuralı aynı)', () => {
    for (const bad of ['not json', '[]', 'null', '{"v":2,"type":"pdf","page":7}']) {
      expect(progressLocationFromPdfLocatorJson(bad)).toBeNull();
    }
  });
});

describe('A7 dönüş yardımcıları', () => {
  it('quarterTurns: 90 katlarını indirger, diğerlerini reddeder', () => {
    expect(quarterTurns(0)).toBe(0);
    expect(quarterTurns(450)).toBe(90);
    expect(quarterTurns(-90)).toBe(270);
    expect(quarterTurns(45)).toBeNull();
    expect(quarterTurns(Number.NaN)).toBeNull();
  });

  it.each([0, 90, 180, 270])('sayfa ↔ görüntü kutusu gidiş-dönüş (rotation %i)', (rotation) => {
    const rect = { x: 0.1, y: 0.2, w: 0.3, h: 0.05 };
    const shown = pageUnitRectToDisplay(rect, rotation);
    const back = displayUnitRectToPage(shown, rotation);
    expect(back.x).toBeCloseTo(rect.x, 9);
    expect(back.y).toBeCloseTo(rect.y, 9);
    expect(back.w).toBeCloseTo(rect.w, 9);
    expect(back.h).toBeCloseTo(rect.h, 9);
  });

  const horizontal = (rect: { x: number; y: number; w: number; h: number }) => ({
    rect,
    vertical: false as const,
  });
  const vertical = (rect: { x: number; y: number; w: number; h: number }) => ({
    rect,
    vertical: true as const,
  });

  it('mergeLineRects: bitişik parçalar birleşir, uzak sütun ve alt satır ayrı kalır, sıra korunur', () => {
    const merged = mergeLineRects([
      horizontal({ x: 0.1, y: 0.1, w: 0.1, h: 0.02 }),
      horizontal({ x: 0.2, y: 0.14, w: 0.1, h: 0.02 }),
      horizontal({ x: 0.205, y: 0.1, w: 0.1, h: 0.02 }),
      horizontal({ x: 0.7, y: 0.1, w: 0.1, h: 0.02 }),
    ]);
    expect(merged).toHaveLength(3);
    expect(merged[0]?.x).toBeCloseTo(0.1, 9);
    expect(merged[0]?.w).toBeCloseTo(0.205, 9);
    expect(merged[1]?.y).toBeCloseTo(0.14, 9);
    expect(merged[2]?.x).toBeCloseTo(0.7, 9);
  });

  it('mergeLineRects dikey metinde ekseni değiştirir', () => {
    const merged = mergeLineRects([
      vertical({ x: 0.1, y: 0.1, w: 0.02, h: 0.1 }),
      vertical({ x: 0.1, y: 0.205, w: 0.02, h: 0.1 }),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.h).toBeCloseTo(0.205, 9);
  });

  it('mergeLineRects: yan yana iki dikey sütun birleşmez (C1)', () => {
    const merged = mergeLineRects([
      vertical({ x: 0.1, y: 0.1, w: 0.012, h: 0.3 }),
      vertical({ x: 0.14, y: 0.1, w: 0.012, h: 0.3 }),
    ]);
    expect(merged).toHaveLength(2);
  });

  it('mergeLineRects: yönleri farklı ya da belirsiz kutular birleşmez', () => {
    const a = { x: 0.1, y: 0.1, w: 0.1, h: 0.02 };
    const b = { x: 0.205, y: 0.1, w: 0.1, h: 0.02 };
    expect(mergeLineRects([horizontal(a), vertical(b)])).toHaveLength(2);
    expect(mergeLineRects([horizontal(a), { rect: b, vertical: null }])).toHaveLength(2);
    expect(
      mergeLineRects([
        { rect: a, vertical: null },
        { rect: b, vertical: null },
      ]),
    ).toHaveLength(2);
  });

  it('mergeLineRects eşikleri: kelime boşluğu (~0,25) birleşir, tablo hücresi boşluğu (0,6) birleşmez', () => {
    // Thickness (height) 0.02; gap = ratio × thickness.
    const pair = (gapRatio: number) => [
      horizontal({ x: 0.1, y: 0.1, w: 0.1, h: 0.02 }),
      horizontal({ x: 0.2 + gapRatio * 0.02, y: 0.1, w: 0.1, h: 0.02 }),
    ];
    expect(mergeLineRects(pair(0.25))).toHaveLength(1); // between words
    expect(mergeLineRects(pair(LINE_MAX_GAP - 0.01))).toHaveLength(1);
    expect(mergeLineRects(pair(0.6))).toHaveLength(2); // two cells / columns
    // In thickness an overlap below 60% (a shifted line) does not merge.
    expect(
      mergeLineRects([
        horizontal({ x: 0.1, y: 0.1, w: 0.1, h: 0.02 }),
        horizontal({ x: 0.2, y: 0.1 + 0.02 * 0.5, w: 0.1, h: 0.02 }),
      ]),
    ).toHaveLength(2);
  });
});
