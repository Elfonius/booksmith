// @vitest-environment jsdom

/**
 * PDF margin-crop state: mode selection, automatic measurement (sample pages + median), manual margin adjustment
 * (debounce), loading a saved setting, `null` when there is no support.
 */

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PageCrop, ReaderEngine } from '../../readers/engine';
import { CROP_OFF, sampleCropPages } from '../../readers/pdf/crop';
import { CROP_APPLY_DEBOUNCE_MS, useCrop } from './useCrop';

function engine(
  pageCount: number,
  measure: (page: number) => Promise<PageCrop | null>,
): { opened: ReaderEngine; pages: number[] } {
  const pages: number[] = [];
  const opened = {
    kind: 'pdf',
    pageCount,
    capabilities: { text: true, outline: true, readingDirection: false, pageCrop: true },
    async measurePageMargins(page: number) {
      pages.push(page);
      return measure(page);
    },
  } as unknown as ReaderEngine;
  return { opened, pages };
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 20; index += 1) await Promise.resolve();
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useCrop', () => {
  it('otomatik: örnek sayfalar ölçülür, kenar başına medyan uygulanır', async () => {
    const typical = { l: 0.1, t: 0.08, r: 0.1, b: 0.06 };
    const { opened, pages } = engine(30, async (page) =>
      page === 2 ? { l: 0, t: 0, r: 0, b: 0 } : typical,
    );
    const { result } = renderHook(() => useCrop({ bookId: 'b1', opened, supported: true }));
    expect(result.current.crop).toBeNull();

    act(() => result.current.chooseMode('auto'));
    expect(result.current.setting.mode).toBe('auto');
    await settle();

    expect(pages).toEqual(sampleCropPages(30));
    expect(result.current.measuring).toBe(false);
    expect(result.current.measureFailed).toBe(false);
    expect(result.current.setting.margins).toEqual(typical);
    expect(result.current.crop).toEqual(typical);
  });

  it('otomatik ölçüm hiç içerik bulamazsa kırpma uygulanmaz ve sakin bir bayrak kalkar', async () => {
    const { opened } = engine(5, async () => null);
    const { result } = renderHook(() => useCrop({ bookId: 'b1', opened, supported: true }));
    act(() => result.current.chooseMode('auto'));
    await settle();
    expect(result.current.measureFailed).toBe(true);
    expect(result.current.crop).toBeNull();
    // When switching to another mode the flag goes out.
    act(() => result.current.chooseMode('manual'));
    expect(result.current.measureFailed).toBe(false);
  });

  it('tek sayfa ölçümü patlarsa kalan örneklerle sürer', async () => {
    const m = { l: 0.1, t: 0.1, r: 0.1, b: 0.1 };
    const { opened } = engine(4, async (page) => {
      if (page === 1) throw new Error('bozuk sayfa');
      return m;
    });
    const { result } = renderHook(() => useCrop({ bookId: 'b1', opened, supported: true }));
    act(() => result.current.chooseMode('auto'));
    await settle();
    expect(result.current.crop).toEqual(m);
  });

  it('elle: kenar ayarı anında arayüze yansır, motora kısa gecikmeyle gider', () => {
    const { opened } = engine(3, async () => null);
    const { result } = renderHook(() => useCrop({ bookId: 'b1', opened, supported: true }));
    act(() => result.current.setEdge('l', 10));
    expect(result.current.setting.mode).toBe('manual');
    expect(result.current.setting.margins.l).toBeCloseTo(0.1);
    // The crop sent to the engine does not change before the delay elapses (no redraw on every step).
    expect(result.current.crop).toBeNull();
    act(() => result.current.setEdge('l', 12));
    act(() => {
      vi.advanceTimersByTime(CROP_APPLY_DEBOUNCE_MS - 1);
    });
    expect(result.current.crop).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current.crop?.l).toBeCloseTo(0.12);
  });

  it('elle: kenar %40 ile sınırlıdır, negatif ve geçersiz değer 0 olur', () => {
    const { opened } = engine(3, async () => null);
    const { result } = renderHook(() => useCrop({ bookId: 'b1', opened, supported: true }));
    act(() => result.current.setEdge('t', 99));
    expect(result.current.setting.margins.t).toBeCloseTo(0.4);
    act(() => result.current.setEdge('t', -5));
    expect(result.current.setting.margins.t).toBe(0);
    act(() => result.current.setEdge('b', Number.NaN));
    expect(result.current.setting.margins.b).toBe(0);
  });

  it('kapat: oranlar saklanır (elle ayar kaybolmaz), kırpma uygulanmaz; yeniden elle seçince döner', () => {
    const { opened } = engine(3, async () => null);
    const { result } = renderHook(() => useCrop({ bookId: 'b1', opened, supported: true }));
    act(() => result.current.setEdge('l', 10));
    act(() => {
      vi.advanceTimersByTime(CROP_APPLY_DEBOUNCE_MS);
    });
    expect(result.current.crop).not.toBeNull();
    act(() => result.current.chooseMode('off'));
    expect(result.current.crop).toBeNull();
    expect(result.current.setting.margins.l).toBeCloseTo(0.1);
    act(() => result.current.chooseMode('manual'));
    expect(result.current.crop?.l).toBeCloseTo(0.1);
  });

  it('load: kayıtlı ayar uygulanır; kayıt yoksa kapalı', () => {
    const { opened } = engine(3, async () => null);
    const { result } = renderHook(() => useCrop({ bookId: 'b1', opened, supported: true }));
    act(() =>
      result.current.load({ mode: 'auto', margins: { l: 0.05, t: 0.04, r: 0.05, b: 0.03 } }),
    );
    expect(result.current.crop).toEqual({ l: 0.05, t: 0.04, r: 0.05, b: 0.03 });
    act(() => result.current.load(null));
    expect(result.current.setting).toEqual(CROP_OFF);
    expect(result.current.crop).toBeNull();
  });

  it('kayıtlı otomatik ayar oransızsa (ölçüm yarım kalmıştı) yeniden ölçülür', async () => {
    const m = { l: 0.07, t: 0.07, r: 0.07, b: 0.07 };
    const { opened, pages } = engine(3, async () => m);
    const { result } = renderHook(() => useCrop({ bookId: 'b1', opened, supported: true }));
    act(() => result.current.load({ mode: 'auto', margins: { l: 0, t: 0, r: 0, b: 0 } }));
    await settle();
    expect(pages.length).toBeGreaterThan(0);
    expect(result.current.crop).toEqual(m);
  });

  it('motor kırpmayı desteklemiyorsa crop her zaman null; kayıtlı ayar sessizce beklemede kalır', () => {
    const { opened } = engine(3, async () => null);
    const { result } = renderHook(() => useCrop({ bookId: 'b1', opened, supported: false }));
    act(() => result.current.load({ mode: 'manual', margins: { l: 0.1, t: 0.1, r: 0.1, b: 0.1 } }));
    expect(result.current.supported).toBe(false);
    expect(result.current.crop).toBeNull();
  });

  it('kitap değişince ayar sıfırlanır', () => {
    const { opened } = engine(3, async () => null);
    const { result, rerender } = renderHook(
      ({ bookId }) => useCrop({ bookId, opened, supported: true }),
      { initialProps: { bookId: 'b1' } },
    );
    act(() => result.current.load({ mode: 'manual', margins: { l: 0.1, t: 0.1, r: 0.1, b: 0.1 } }));
    expect(result.current.crop).not.toBeNull();
    rerender({ bookId: 'b2' });
    expect(result.current.setting).toEqual(CROP_OFF);
    expect(result.current.crop).toBeNull();
  });

  it('otomatik ölçüm sürerken başka kipe geçilirse sonuç yazılmaz', async () => {
    let release: (value: PageCrop | null) => void = () => undefined;
    const { opened } = engine(
      2,
      () =>
        new Promise<PageCrop | null>((resolve) => {
          release = resolve;
        }),
    );
    const { result } = renderHook(() => useCrop({ bookId: 'b1', opened, supported: true }));
    act(() => result.current.chooseMode('auto'));
    await settle();
    expect(result.current.measuring).toBe(true);
    act(() => result.current.chooseMode('off'));
    expect(result.current.measuring).toBe(false);
    release({ l: 0.2, t: 0.2, r: 0.2, b: 0.2 });
    await settle();
    expect(result.current.setting.mode).toBe('off');
    expect(result.current.crop).toBeNull();
  });
});
