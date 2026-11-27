import { describe, expect, it } from 'vitest';

import { createMockIpc, isIpcError } from './index';
import type { AnnotationSummary, BookSummary, ProgressSummary, WorkshopRequest } from './index';

/** Mock twin of the Rust `booksmith-store::workshop` tests: same rules, same boundary values. */

const book = (id: string): BookSummary => ({
  id,
  title: `Kitap ${id}`,
  format: 'pdf',
  file_size: 1,
  quick_hash: `q:${id}`,
  last_opened_at: null,
  added_at: '2026-01-01T10:00:00Z',
  author: 'Ada Yazar',
  page_count: null,
  current_page: null,
  progress: null,
  missing: false,
});

const done = (bookId: string): ProgressSummary => ({
  book_id: bookId,
  locator_json: '{"v":1,"type":"pdf","page":9}',
  anchored_hash: 'h',
  percent: 1,
  page_label: null,
  updated_at: '2026-11-12T10:00:00Z',
});

const note = (id: string, bookId: string, created: string, quote: string): AnnotationSummary => ({
  id,
  book_id: bookId,
  kind: 'highlight',
  color: 'yellow',
  quote,
  note: null,
  locator_json: '{"v":1,"type":"pdf","page":12}',
  anchored_hash: 'h',
  created_at: created,
});

const ask = (
  date: string,
  hour: number,
  extra: Partial<WorkshopRequest> = {},
): { request: WorkshopRequest } => ({
  request: {
    local_date: date,
    hour,
    utc_offset_minutes: 0,
    mark_greeted: false,
    ...extra,
  },
});

describe('workshop_state mock (ADR-046, ADR-058)', () => {
  it('boş atölye: alıntı yok, Dövüldü rafı boş, günün ilk açılışı; unvan/eşya alanı yok', async () => {
    const ipc = createMockIpc({ books: [] });
    const state = await ipc.call('workshop_state', ask('2026-11-12', 20));
    expect(Object.keys(state).sort()).toEqual(
      ['enabled', 'first_open_today', 'forged', 'greeting', 'quote'].sort(),
    );
    expect(state).toMatchObject({
      enabled: true,
      quote: null,
      forged: [],
      greeting: 'welcome',
      first_open_today: true,
    });
  });

  it('geçersiz tarih ve saat invalid-argument verir', async () => {
    const ipc = createMockIpc();
    for (const [date, hour] of [
      ['2026-02-30', 9],
      ['12.11.2026', 9],
      ['2026-11-12', 24],
    ] as const) {
      const error = await ipc.call('workshop_state', ask(date, hour)).catch((e: unknown) => e);
      expect(isIpcError(error) && error.code).toBe('invalid-argument');
    }
  });

  it('bitirilen kitap Dövüldü rafını doldurur; kitap kaldırılınca raftan çıkar', async () => {
    const ipc = createMockIpc({
      books: [book('b1'), book('b2')],
      progress: { b1: done('b1') },
    });
    const first = await ipc.call('workshop_state', ask('2026-11-12', 9));
    expect(first.forged.map((b) => b.id)).toEqual(['b1']);
    await ipc.call('book_remove', { bookId: 'b1' });
    await ipc.call('book_remove', { bookId: 'b2' });
    const after = await ipc.call('workshop_state', ask('2026-11-13', 9));
    expect(after.forged).toEqual([]);
  });

  it('eski unvan/eşya ayarları okunmaz ve yazılmaz (ADR-058)', async () => {
    const ipc = createMockIpc({ books: [book('b1')], progress: { b1: done('b1') } });
    await ipc.call('setting_set', { key: 'workshop.rank_peak', valueJson: '3' });
    await ipc.call('setting_set', { key: 'workshop.unlocked', valueJson: '["candle"]' });
    const state = await ipc.call('workshop_state', ask('2026-11-12', 9, { mark_greeted: true }));
    expect(state.forged.map((b) => b.id)).toEqual(['b1']);
    const rows = Object.fromEntries(
      (await ipc.call('setting_list')).map((row) => [row.key, row.value_json]),
    );
    expect(rows['workshop.rank_peak']).toBe('3');
    expect(rows['workshop.unlocked']).toBe('["candle"]');
    expect(rows).not.toHaveProperty('workshop.seen');
    expect(rows['workshop.greeted_on']).toBe('"2026-11-12"');
  });

  it('selam günde bir "hoş geldin", sonra saate göre; salt okuma günü tüketmez', async () => {
    const ipc = createMockIpc({ books: [] });
    expect((await ipc.call('workshop_state', ask('2026-11-12', 19))).first_open_today).toBe(true);
    expect((await ipc.call('workshop_state', ask('2026-11-12', 19))).first_open_today).toBe(true);
    const greeted = await ipc.call('workshop_state', ask('2026-11-12', 19, { mark_greeted: true }));
    expect(greeted.greeting).toBe('welcome');
    const evening = await ipc.call('workshop_state', ask('2026-11-12', 19));
    expect(evening).toMatchObject({ greeting: 'evening', first_open_today: false });
    for (const [hour, expected] of [
      [4, 'night'],
      [5, 'morning'],
      [11, 'morning'],
      [12, 'afternoon'],
      [17, 'afternoon'],
      [18, 'evening'],
      [21, 'evening'],
      [22, 'night'],
      [0, 'night'],
    ] as const) {
      expect((await ipc.call('workshop_state', ask('2026-11-12', hour))).greeting).toBe(expected);
    }
    expect((await ipc.call('workshop_state', ask('2026-11-13', 7))).greeting).toBe('welcome');
  });

  it('alıntı: 7 günden yeni çıkmaz, gün içinde sabit, kullanıcının metni aynen', async () => {
    const recent = note('a-recent', 'b1', '2026-11-06T09:00:00Z', 'Çok taze');
    const week = note('a-week', 'b1', '2026-11-05T09:00:00Z', 'Tam bir hafta önce');
    const ipc = createMockIpc({ books: [book('b1')], annotations: [recent] });
    expect((await ipc.call('workshop_state', ask('2026-11-12', 9))).quote).toBeNull();

    const withWeek = createMockIpc({ books: [book('b1')], annotations: [recent, week] });
    const quote = (await withWeek.call('workshop_state', ask('2026-11-12', 9))).quote;
    expect(quote).toMatchObject({
      annotation_id: 'a-week',
      quote: 'Tam bir hafta önce',
      page: 12,
      span: 'week',
      book_title: 'Kitap b1',
    });

    const many = createMockIpc({
      books: [book('b1')],
      annotations: Array.from({ length: 12 }, (_, n) =>
        note(`a-${String(n).padStart(2, '0')}`, 'b1', '2026-09-01T09:00:00Z', `Satır ${n}`),
      ),
    });
    const morning = (await many.call('workshop_state', ask('2026-11-12', 7))).quote?.annotation_id;
    const night = (await many.call('workshop_state', ask('2026-11-12', 23))).quote?.annotation_id;
    expect(morning).toBeDefined();
    expect(night).toBe(morning);
    const spread = new Set<string | undefined>();
    for (let day = 13; day <= 28; day += 1) {
      spread.add(
        (await many.call('workshop_state', ask(`2026-11-${day}`, 12))).quote?.annotation_id,
      );
    }
    expect(spread.size).toBeGreaterThan(1);
  });

  it('Rust ile aynı seçim: FNV-1a("2026-11-12") mod 17 = 7 (Rust birim testinin sabiti)', async () => {
    // booksmith-core::workshop::pick_quote_index("2026-11-12", 17) gives the same number; red if the two sides diverge.
    const many = createMockIpc({
      books: [book('b1')],
      annotations: Array.from({ length: 17 }, (_, n) =>
        note(`a-${String(n).padStart(2, '0')}`, 'b1', '2026-09-01T09:00:00Z', `Satır ${n}`),
      ),
    });
    const picked = (await many.call('workshop_state', ask('2026-11-12', 7))).quote?.annotation_id;
    expect(picked).toBe('a-07');
  });

  it('kapalıyken boş durum ve sıfır yazma; açılınca her şey geri gelir', async () => {
    const ipc = createMockIpc({ books: [book('b1')], progress: { b1: done('b1') } });
    await ipc.call('setting_set', { key: 'workshop.enabled', valueJson: 'false' });
    const off = await ipc.call('workshop_state', ask('2026-11-12', 9, { mark_greeted: true }));
    expect(off).toMatchObject({ enabled: false, quote: null, forged: [] });
    const keys = (await ipc.call('setting_list')).map((row) => row.key);
    expect(keys).toEqual(['workshop.enabled']);
    await ipc.call('setting_set', { key: 'workshop.enabled', valueJson: 'true' });
    const on = await ipc.call('workshop_state', ask('2026-11-12', 9));
    expect(on.enabled).toBe(true);
    expect(on.forged.map((b) => b.id)).toEqual(['b1']);
  });
});
