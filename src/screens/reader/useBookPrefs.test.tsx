// @vitest-environment jsdom

/**
 * Per-book view preferences: read-apply, write only the changed fields
 * with an 800 ms debounce, flush on book change, error swallowing and boundary values.
 */

import { act, renderHook } from '@testing-library/react';
import { useCallback, useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BookPreferencesInput, BookPreferencesSummary } from '../../ipc';
import { fakeIpc, type FakeIpc } from '../../test/render';
import {
  BOOK_PREFS_DEBOUNCE_MS,
  bookPrefsFromSummary,
  changedBookPrefs,
  resolveBookPrefs,
  useBookPrefs,
  type BookPrefsOverride,
  type BookPrefsValues,
} from './useBookPrefs';

const DEFAULT_VALUES: BookPrefsValues = {
  viewMode: 'continuous',
  fit: 'actual',
  zoom: 1,
};

function summary(over: Partial<BookPreferencesSummary> = {}): BookPreferencesSummary {
  return {
    book_id: 'b1',
    reading_theme_id: null,
    font_scale: null,
    line_height: null,
    margins_json: null,
    reading_mode: null,
    view_mode: null,
    zoom: null,
    fit: null,
    updated_at: '2026-11-11T10:00:00Z',
    ...over,
  };
}

function mount(
  ipc: FakeIpc,
  initialBook: string | null = 'b1',
  initialValues: BookPrefsValues = DEFAULT_VALUES,
) {
  return renderHook(() => {
    const [bookId, setBookId] = useState<string | null>(initialBook);
    const [values, setValues] = useState<BookPrefsValues>(initialValues);
    const loads = useRef<BookPrefsOverride[]>([]);
    const onLoad = useCallback((prefs: BookPrefsOverride) => {
      loads.current.push(prefs);
      setValues((current) => resolveBookPrefs(current, prefs));
    }, []);
    useBookPrefs({ ipc, bookId, values, onLoad });
    return {
      bookId,
      values,
      loads: loads.current,
      update: setValues,
      openBook: setBookId,
    };
  });
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 4; index += 1) await Promise.resolve();
  });
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('useBookPrefs · oku ve uygula', () => {
  it('loads_view_mode_zoom_and_fit_and_applies_them', async () => {
    const ipc = fakeIpc({
      book_prefs_get: async () => summary({ view_mode: 'single', fit: 'actual', zoom: 1.5 }),
      book_prefs_set: async () => summary(),
    });
    const { result } = mount(ipc);
    await settle();

    expect(ipc.calls.book_prefs_get).toBe(1);
    expect(result.current.loads).toEqual([{ viewMode: 'single', fit: 'actual', zoom: 1.5 }]);
    expect(result.current.values).toEqual({ viewMode: 'single', fit: 'actual', zoom: 1.5 });

    // Loading alone does not produce a write.
    await advance(BOOK_PREFS_DEBOUNCE_MS);
    expect(ipc.calls.book_prefs_set).toBeUndefined();
  });

  it('missing_record_keeps_the_general_values', async () => {
    const ipc = fakeIpc({
      book_prefs_get: async () => null,
      book_prefs_set: async () => summary(),
    });
    const { result } = mount(ipc);
    await settle();

    expect(result.current.loads).toEqual([{ viewMode: null, fit: null, zoom: null }]);
    expect(result.current.values).toEqual(DEFAULT_VALUES);
    await advance(BOOK_PREFS_DEBOUNCE_MS);
    expect(ipc.calls.book_prefs_set).toBeUndefined();
  });

  it('ignores_invalid_values_and_falls_back_to_general', async () => {
    const ipc = fakeIpc({
      book_prefs_get: async () => summary({ view_mode: 'double', fit: 'weird', zoom: -2 }),
      book_prefs_set: async () => summary(),
    });
    const { result } = mount(ipc);
    await settle();

    expect(result.current.loads).toEqual([{ viewMode: null, fit: null, zoom: null }]);
    expect(result.current.values).toEqual(DEFAULT_VALUES);
  });

  it('fit_without_zoom_maps_to_the_fit_name', async () => {
    const ipc = fakeIpc({
      book_prefs_get: async () => summary({ view_mode: 'continuous', fit: 'width' }),
      book_prefs_set: async () => summary(),
    });
    const { result } = mount(ipc);
    await settle();

    expect(result.current.values).toEqual({ viewMode: 'continuous', fit: 'width', zoom: 1 });
  });
});

describe('useBookPrefs · debounce yazım', () => {
  it('writes_only_the_changed_field_after_800ms', async () => {
    const writes: Array<{ bookId: string; input: BookPreferencesInput }> = [];
    const ipc = fakeIpc({
      book_prefs_get: async () => null,
      book_prefs_set: async (args) => {
        writes.push(args);
        return summary();
      },
    });
    const { result } = mount(ipc);
    await settle();

    act(() => {
      result.current.update((current) => ({ ...current, viewMode: 'single' }));
    });
    await advance(BOOK_PREFS_DEBOUNCE_MS - 1);
    expect(writes).toHaveLength(0);
    await advance(1);
    await settle();

    expect(writes).toHaveLength(1);
    expect(writes[0]?.bookId).toBe('b1');
    expect(writes[0]?.input).toMatchObject({
      view_mode: 'single',
      zoom: null,
      fit: null,
      clear: [],
    });
  });

  it('merges_changes_and_writes_once', async () => {
    const writes: Array<{ bookId: string; input: BookPreferencesInput }> = [];
    const ipc = fakeIpc({
      book_prefs_get: async () => null,
      book_prefs_set: async (args) => {
        writes.push(args);
        return summary();
      },
    });
    const { result } = mount(ipc);
    await settle();

    act(() => {
      result.current.update((current) => ({ ...current, viewMode: 'single' }));
    });
    await advance(400);
    act(() => {
      result.current.update((current) => ({ ...current, fit: 'actual', zoom: 1.5 }));
    });
    await advance(BOOK_PREFS_DEBOUNCE_MS);
    await settle();

    expect(writes).toHaveLength(1);
    expect(writes[0]?.input).toMatchObject({
      view_mode: 'single',
      fit: null,
      zoom: 1.5,
    });
  });

  it('does_not_write_zoom_while_fit_mode_owns_the_scale', async () => {
    const ipc = fakeIpc({
      book_prefs_get: async () => null,
      book_prefs_set: async () => summary(),
    });
    const { result } = mount(ipc, 'b1', { ...DEFAULT_VALUES, fit: 'width' });
    await settle();

    act(() => {
      result.current.update((current) => ({ ...current, zoom: 2 }));
    });
    await advance(BOOK_PREFS_DEBOUNCE_MS);
    expect(ipc.calls.book_prefs_set).toBeUndefined();
  });
});

describe('useBookPrefs · kitap değişimi ve hatalar', () => {
  it('flushes_the_pending_write_before_loading_the_next_book', async () => {
    const order: string[] = [];
    const writes: Array<{ bookId: string; input: BookPreferencesInput }> = [];
    const ipc = fakeIpc({
      book_prefs_get: async ({ bookId }) => {
        order.push(`get:${bookId}`);
        return null;
      },
      book_prefs_set: async (args) => {
        order.push(`set:${args.bookId}`);
        writes.push(args);
        return summary();
      },
    });
    const { result } = mount(ipc);
    await settle();
    order.length = 0;

    act(() => {
      result.current.update((current) => ({ ...current, viewMode: 'single' }));
    });
    await advance(200);
    act(() => {
      result.current.openBook('b2');
    });
    await settle();

    expect(writes).toHaveLength(1);
    expect(writes[0]?.bookId).toBe('b1');
    expect(order).toEqual(['set:b1', 'get:b2']);

    // The old book's debounce is not carried to the new book.
    await advance(BOOK_PREFS_DEBOUNCE_MS);
    expect(writes).toHaveLength(1);
  });

  it('flushes_on_unmount', async () => {
    const writes: Array<{ bookId: string; input: BookPreferencesInput }> = [];
    const ipc = fakeIpc({
      book_prefs_get: async () => null,
      book_prefs_set: async (args) => {
        writes.push(args);
        return summary();
      },
    });
    const { result, unmount } = mount(ipc);
    await settle();

    act(() => {
      result.current.update((current) => ({ ...current, viewMode: 'single' }));
    });
    await advance(100);
    unmount();
    await settle();

    expect(writes).toHaveLength(1);
    expect(writes[0]?.bookId).toBe('b1');
  });

  it('swallows_get_and_set_errors', async () => {
    const ipc = fakeIpc({
      book_prefs_get: async () => {
        throw new Error('get failed');
      },
      book_prefs_set: async () => {
        throw new Error('set failed');
      },
    });
    const { result } = mount(ipc);
    await settle();
    expect(result.current.loads).toEqual([]);
    expect(result.current.values).toEqual(DEFAULT_VALUES);

    // A read error leaves no write baseline: the change is not silently written.
    act(() => {
      result.current.update((current) => ({ ...current, viewMode: 'single' }));
    });
    await advance(BOOK_PREFS_DEBOUNCE_MS);
    expect(ipc.calls.book_prefs_set).toBeUndefined();

    // When loading succeeded, a write error is swallowed too.
    const second = fakeIpc({
      book_prefs_get: async () => null,
      book_prefs_set: async () => {
        throw new Error('set failed');
      },
    });
    const mounted = mount(second);
    await settle();
    act(() => {
      mounted.result.current.update((current) => ({ ...current, viewMode: 'single' }));
    });
    await advance(BOOK_PREFS_DEBOUNCE_MS);
    await settle();
    expect(second.calls.book_prefs_set).toBe(1);
  });
});

describe('useBookPrefs · saf yardımcılar', () => {
  it('changedBookPrefs_returns_only_differences', () => {
    expect(changedBookPrefs(DEFAULT_VALUES, DEFAULT_VALUES)).toBeNull();
    expect(
      changedBookPrefs(DEFAULT_VALUES, { viewMode: 'single', fit: 'actual', zoom: 1.25 }),
    ).toEqual({ viewMode: 'single', fit: null, zoom: 1.25 });
  });

  it('bookPrefsFromSummary_infers_actual_fit_from_a_bare_zoom', () => {
    expect(bookPrefsFromSummary(summary({ zoom: 1.4 }))).toEqual({
      viewMode: null,
      fit: 'actual',
      zoom: 1.4,
    });
  });

  it('resolveBookPrefs_keeps_the_fallback_for_null_fields', () => {
    expect(resolveBookPrefs(DEFAULT_VALUES, { viewMode: 'single', fit: null, zoom: null })).toEqual(
      {
        viewMode: 'single',
        fit: 'actual',
        zoom: 1,
      },
    );
  });
});

describe('useBookPrefs · PDF kenar kırpma (ADR-061)', () => {
  const OFF = { mode: 'off', margins: { l: 0, t: 0, r: 0, b: 0 } } as const;
  const AUTO = { mode: 'auto', margins: { l: 0.05, t: 0.04, r: 0.05, b: 0.03 } } as const;
  const AUTO_JSON = JSON.stringify({
    v: 1,
    crop: { mode: 'auto', l: 0.05, t: 0.04, r: 0.05, b: 0.03 },
  });

  it('margins_json kırpma ayarına çözülür; bozuk ya da yok ise alan eklenmez', () => {
    expect(bookPrefsFromSummary(summary({ margins_json: AUTO_JSON })).crop).toEqual(AUTO);
    expect(bookPrefsFromSummary(summary({ margins_json: '{"top":1}' }))).not.toHaveProperty('crop');
    expect(bookPrefsFromSummary(summary())).not.toHaveProperty('crop');
  });

  it('changedBookPrefs yalnız gerçek kırpma değişimini döner; aynı JSON değişiklik değildir', () => {
    const base = { ...DEFAULT_VALUES, crop: OFF };
    expect(changedBookPrefs(base, { ...DEFAULT_VALUES, crop: { ...OFF } })).toBeNull();
    expect(changedBookPrefs(DEFAULT_VALUES, { ...DEFAULT_VALUES, crop: OFF })).toBeNull();
    expect(changedBookPrefs(base, { ...DEFAULT_VALUES, crop: AUTO })).toEqual({
      viewMode: null,
      fit: null,
      zoom: null,
      crop: AUTO,
    });
  });

  it('kırpma ayarını margins_json olarak yazar; diğer alanlara dokunmaz', async () => {
    const writes: Array<{ bookId: string; input: BookPreferencesInput }> = [];
    const ipc = fakeIpc({
      book_prefs_get: async () => null,
      book_prefs_set: async (args) => {
        writes.push(args);
        return summary();
      },
    });
    const { result } = mount(ipc, 'b1', { ...DEFAULT_VALUES, crop: OFF });
    await settle();
    act(() => {
      result.current.update((current) => ({ ...current, crop: AUTO }));
    });
    await advance(BOOK_PREFS_DEBOUNCE_MS);
    await settle();
    expect(writes).toHaveLength(1);
    expect(writes[0]?.input).toMatchObject({
      view_mode: null,
      zoom: null,
      fit: null,
      reading_mode: null,
      clear: [],
    });
    expect(JSON.parse(writes[0]?.input.margins_json ?? 'null')).toEqual({
      v: 1,
      crop: { mode: 'auto', l: 0.05, t: 0.04, r: 0.05, b: 0.03 },
    });
  });

  it('kayıtlı kırpma yüklenir ve uygulandığı için geri yazılmaz', async () => {
    const writes: Array<{ bookId: string; input: BookPreferencesInput }> = [];
    const ipc = fakeIpc({
      book_prefs_get: async () => summary({ margins_json: AUTO_JSON }),
      book_prefs_set: async (args) => {
        writes.push(args);
        return summary();
      },
    });
    const { result } = mount(ipc, 'b1', { ...DEFAULT_VALUES, crop: OFF });
    await settle();
    expect(result.current.loads[0]?.crop).toEqual(AUTO);
    expect(result.current.values.crop).toEqual(AUTO);
    await advance(BOOK_PREFS_DEBOUNCE_MS * 2);
    await settle();
    expect(writes).toHaveLength(0);
  });

  it('crop vermeyen motor (EPUB/çizgiroman) hiçbir zaman margins_json yazmaz', async () => {
    const writes: Array<{ bookId: string; input: BookPreferencesInput }> = [];
    const ipc = fakeIpc({
      book_prefs_get: async () => null,
      book_prefs_set: async (args) => {
        writes.push(args);
        return summary();
      },
    });
    const { result } = mount(ipc);
    await settle();
    act(() => {
      result.current.update((current) => ({ ...current, viewMode: 'single' }));
    });
    await advance(BOOK_PREFS_DEBOUNCE_MS);
    await settle();
    expect(writes[0]?.input.margins_json).toBeNull();
  });
});
