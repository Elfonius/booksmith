import { describe, expect, it } from 'vitest';

import { t } from '../i18n';
import { BOOK_PICKER_EXTENSIONS, type BookSummary } from '../ipc';
import {
  COVER_POOL,
  MOCK_BOOKS,
  authorLine,
  coverFor,
  formatList,
  formatMatchesFilter,
  formatRelative,
  fromSummary,
  kindFromFormat,
  lastReadValue,
  nextCardId,
  parseLibraryDate,
  REAL_FORMATS,
  REAL_SORTS,
  removeBook,
  alsoReading,
  resumeBook,
  shelfDevicePx,
  SUPPORTED_FORMATS,
  SUPPORTED_KINDS,
} from './libraryData';

describe('parseLibraryDate', () => {
  it('geçerli RFC 3339 damgasını doğru Date yapar', () => {
    const date = parseLibraryDate('2026-11-03T12:00:00Z');
    expect(date?.toISOString()).toBe('2026-11-03T12:00:00.000Z');
  });

  it('yalnız gün (mock veri) yerel öğlen olur', () => {
    const date = parseLibraryDate('2026-11-03');
    expect(date).not.toBeNull();
    expect(date?.getHours()).toBe(12);
  });

  it('geçersiz ya da boş girdide null döner', () => {
    expect(parseLibraryDate('garbage')).toBeNull();
    expect(parseLibraryDate('')).toBeNull();
  });

  it('formatRelative geçersiz girdide boş metin döner, fırlatmaz', () => {
    expect(formatRelative('garbage', 'en')).toBe('');
    expect(formatRelative('', 'en')).toBe('');
    expect(formatRelative(null, 'en')).toBe('');
    expect(formatRelative('2026-11-03T12:00:00Z', 'en')).not.toBe('');
  });
});

/** Fresh (newly added) book summary; fields can be overridden one by one. */
function summary(overrides: Partial<BookSummary> = {}): BookSummary {
  return {
    id: 'b1',
    title: 'The Quiet Forge',
    format: 'pdf',
    file_size: 4096,
    quick_hash: 'q:b1',
    last_opened_at: null,
    added_at: '2026-11-05T10:00:00Z',
    author: null,
    page_count: null,
    current_page: null,
    progress: null,
    missing: false,
    ...overrides,
  };
}

/** Real card fields are mapped from the contract to the row (nothing made up). */
describe('gerçek kart alanları (P2.3)', () => {
  it('fromSummary_maps_author_pages_progress_and_missing', () => {
    const book = fromSummary(
      summary({
        author: 'Mira Aksoy',
        page_count: 321,
        current_page: 7,
        progress: 0.35,
        missing: true,
      }),
    );
    expect(book).toMatchObject({
      author: 'Mira Aksoy',
      pages: 321,
      page: 7,
      progress: 0.35,
      missing: true,
      minutes: null,
      shelf: null,
    });
    // If there is no data the fields stay null/false; the cover is stable from the id.
    const bare = fromSummary(summary());
    expect(bare).toMatchObject({
      author: null,
      pages: null,
      page: null,
      progress: null,
      missing: false,
    });
    expect(fromSummary(summary()).cover).toBe(bare.cover);
  });

  it('real_mode_offers_every_sort', () => {
    expect([...REAL_SORTS]).toEqual(['recent', 'title', 'author', 'added', 'progress']);
  });
});

/**
 * Cover stability: the choice is derived from the book id. The same id gets the same cover on every
 * open, even if sorting/filtering changes; 200 different ids use all the covers in the
 * pool (the chance of side-by-side repeats drops).
 */
describe('kapak seçimi (P2.1)', () => {
  it('cover_is_stable_for_one_id_across_1000_calls', () => {
    const first = coverFor('book-42');
    for (let index = 0; index < 1000; index += 1) {
      expect(coverFor('book-42')).toBe(first);
    }
    expect(first.startsWith('/art/covers/')).toBe(true);
    expect(COVER_POOL).toContain(first.slice('/art/covers/'.length, -'.png'.length));
  });

  it('cover_uses_every_pool_cover_for_distinct_ids', () => {
    const used = new Set(Array.from({ length: 2000 }, (_, index) => coverFor(`book-${index}`)));
    expect(used.size).toBe(COVER_POOL.length);
  });

  it('cover_follows_the_format_pool_and_is_stable', () => {
    const comic = new Set(Array.from({ length: 800 }, (_, index) => coverFor(`c-${index}`, 'cbz')));
    for (const cover of comic) expect(cover).toMatch(/\/(spare\/)?graphic-\d+\.png$/);
    expect(comic.size).toBe(17);
    expect(comic.has('/art/covers/graphic-9.png')).toBe(true);
    expect(comic.has('/art/covers/graphic-17.png')).toBe(true);
    const text = new Set(Array.from({ length: 400 }, (_, index) => coverFor(`t-${index}`, 'text')));
    expect([...text].sort()).toEqual([
      '/art/covers/article-1.png',
      '/art/covers/article-10.png',
      '/art/covers/article-11.png',
      '/art/covers/article-12.png',
      '/art/covers/article-13.png',
      '/art/covers/article-14.png',
      '/art/covers/article-15.png',
      '/art/covers/article-16.png',
      '/art/covers/article-2.png',
      '/art/covers/article-3.png',
      '/art/covers/article-4.png',
      '/art/covers/article-5.png',
      '/art/covers/article-6.png',
      '/art/covers/article-7.png',
      '/art/covers/article-8.png',
      '/art/covers/article-9.png',
      '/art/covers/classicA-10.png',
      '/art/covers/classicA-9.png',
    ]);
    for (const format of ['pdf', 'epub']) {
      const book = new Set(
        Array.from({ length: 2000 }, (_, index) => coverFor(`b-${index}`, format)),
      );
      expect(book.has('/art/covers/graphic-17.png')).toBe(false);
      expect(book.has('/art/covers/article-1.png')).toBe(false);
      expect(book.has('/art/covers/classicA-9.png')).toBe(false);
      expect(book.has('/art/covers/scenic-9.png')).toBe(true);
      expect(book.has('/art/covers/scenic-20.png')).toBe(true);
    }
    expect(coverFor('book-42', 'epub')).toBe(coverFor('book-42', 'epub'));
  });

  it('pdf_and_epub_books_weight_leather_classics_at_about_70_percent', () => {
    const isClassic = (cover: string) => /\/(classic[AB]|smithy)-\d+\.png$/.test(cover);
    for (const format of ['pdf', 'epub']) {
      const covers = Array.from({ length: 1000 }, (_, index) =>
        coverFor(`synthetic-${index}`, format),
      );
      const classic = covers.filter(isClassic).length;
      const ratio = classic / covers.length;
      expect(ratio).toBeGreaterThanOrEqual(0.6);
      expect(ratio).toBeLessThanOrEqual(0.8);
      for (const cover of covers) {
        expect(cover).toMatch(/\/(spare\/)?(classic[AB]|smithy|scenic)-\d+\.png$/);
      }
    }
    // The same id gets the same cover in both book formats (stable choice).
    expect(coverFor('weighted-7', 'pdf')).toBe(coverFor('weighted-7', 'epub'));
  });

  it('cover_pool_includes_the_16_smithy_leather_covers_in_the_classic_family', () => {
    for (let index = 1; index <= 16; index += 1) {
      expect(COVER_POOL).toContain(`smithy-${index}`);
    }
    const book = new Set(Array.from({ length: 3000 }, (_, index) => coverFor(`s-${index}`, 'pdf')));
    for (let index = 1; index <= 16; index += 1) {
      expect(book.has(`/art/covers/smithy-${index}.png`)).toBe(true);
    }
    // Comic and text pools do not take the smithy covers.
    const other = [
      ...Array.from({ length: 500 }, (_, index) => coverFor(`c-${index}`, 'cbz')),
      ...Array.from({ length: 500 }, (_, index) => coverFor(`t-${index}`, 'txt')),
    ];
    expect(other.some((cover) => cover.includes('smithy-'))).toBe(false);
  });

  it('cover_pool_includes_the_8_spare_covers', () => {
    expect(COVER_POOL).toHaveLength(87);
    for (const name of [
      'spare/classicB-8',
      'spare/graphic-6',
      'spare/graphic-7',
      'spare/graphic-8',
      'spare/scenic-5',
      'spare/scenic-6',
      'spare/scenic-7',
      'spare/scenic-8',
    ]) {
      expect(COVER_POOL).toContain(name);
    }
  });

  it('cover_pool_includes_the_32_new_codex_covers_without_duplicates', () => {
    for (let index = 1; index <= 16; index += 1) {
      expect(COVER_POOL).toContain(`article-${index}`);
    }
    for (let index = 10; index <= 17; index += 1) {
      expect(COVER_POOL).toContain(`graphic-${index}`);
    }
    for (let index = 13; index <= 20; index += 1) {
      expect(COVER_POOL).toContain(`scenic-${index}`);
    }
    expect(new Set(COVER_POOL).size).toBe(COVER_POOL.length);
  });

  it('mock_cards_use_distinct_covers_from_the_pool', () => {
    const used = new Set(MOCK_BOOKS.map((book) => book.cover));
    expect(used.size).toBe(MOCK_BOOKS.length);
    const pool = new Set(COVER_POOL.map((name) => `/art/covers/${name}.png`));
    for (const cover of used) expect(pool).toContain(cover);
  });

  it('cover_does_not_depend_on_input_order', () => {
    const ids = Array.from({ length: 40 }, (_, index) => `book-${index}`);
    const byId = new Map(ids.map((id) => [id, coverFor(id)]));
    const reordered = [...ids].reverse();
    for (const id of reordered) expect(coverFor(id)).toBe(byId.get(id));
    // Even if sorting changes, every id's cover is the same.
    const sorted = [...ids].sort();
    for (const id of sorted) expect(coverFor(id)).toBe(byId.get(id));
  });
});

/**
 * Honest text: the format filter and lists derive only from formats that can actually
 * be opened; when a new format is added the text widens on its own.
 */
describe('desteklenen biçimler (C)', () => {
  it('format_filter_is_derived_from_the_picker_extensions', () => {
    expect([...SUPPORTED_FORMATS]).toEqual([...BOOK_PICKER_EXTENSIONS]);
    expect([...SUPPORTED_KINDS]).toEqual(['book', 'comic', 'article']);
    expect([...REAL_FORMATS]).toEqual(['all', ...BOOK_PICKER_EXTENSIONS]);
    expect(REAL_FORMATS).toContain('cbz');
    expect(REAL_FORMATS).toContain('txt');
    expect(REAL_FORMATS).toContain('md');
    expect(REAL_FORMATS).toContain('epub');
    expect(REAL_FORMATS).toContain('cbr');
    expect(REAL_FORMATS).toContain('docx');
  });

  it('text_filters_match_the_stored_text_format_and_kind_is_article', () => {
    expect(formatMatchesFilter('text', 'txt')).toBe(true);
    expect(formatMatchesFilter('text', 'md')).toBe(true);
    // DOCX is the `text` subtype on disk: the `docx` filter shows text books.
    expect(formatMatchesFilter('text', 'docx')).toBe(true);
    expect(formatMatchesFilter('cbr', 'cbr')).toBe(true);
    expect(formatMatchesFilter('cbz', 'cbr')).toBe(false);
    expect(formatMatchesFilter('pdf', 'txt')).toBe(false);
    expect(formatMatchesFilter('pdf', 'docx')).toBe(false);
    expect(kindFromFormat('text')).toBe('article');
    expect(kindFromFormat('txt')).toBe('article');
    expect(kindFromFormat('md')).toBe('article');
  });

  it('format_text_names_only_the_supported_formats', () => {
    const onlyPdf = formatList(['pdf'], 'en');
    expect(onlyPdf).toBe('PDF');
    expect(onlyPdf).not.toMatch(/EPUB|CBZ|CBR/);

    const withEpub = formatList(['pdf', 'epub'], 'en');
    expect(withEpub).toContain('EPUB');
    expect(withEpub).not.toContain('CBZ');
    expect(withEpub).not.toContain('CBR');
    expect(formatList(['pdf', 'epub'], 'tr')).toContain('ve');
  });

  it('empty_library_format_text_names_only_supported_formats', () => {
    const onlyPdf = t('lib.empty.formats', {
      formats: formatList(SUPPORTED_FORMATS, 'en'),
    });
    expect(onlyPdf).toContain('CBZ');
    expect(onlyPdf).toContain('EPUB');
    expect(onlyPdf).toContain('CBR');
    expect(onlyPdf).toContain('DOCX');

    const withEpub = t('lib.empty.formats', {
      formats: formatList(['pdf', 'epub'], 'en'),
    });
    expect(withEpub).toContain('EPUB');
    expect(withEpub).not.toContain('CBZ');
    expect(withEpub).not.toContain('CBR');
  });
});

/**
 * Truth in text: the card writes only reading data it really knows.
 * If `lastReadValue` is null the "Last read" line is not drawn at all (an empty row reserves no space).
 */
describe('kart doğruluğu (U18)', () => {
  it('fresh_book_has_no_last_read_text', () => {
    const fresh = fromSummary(summary());
    expect(fresh.lastOpened).toBeNull();
    expect(lastReadValue(fresh, 'en')).toBeNull();

    // The add flow stamps `last_opened_at` but that is not reading: if there is no progress
    // the card still does not write "Last read" (a bug the user saw).
    const openedOnly = fromSummary(summary({ last_opened_at: '2026-11-06T10:00:00Z' }));
    expect(openedOnly.lastOpened).not.toBeNull();
    expect(lastReadValue(openedOnly, 'en')).toBeNull();

    // Behavior is unchanged for a book being read.
    const read = { ...fresh, progress: 0.42, lastOpened: new Date().toISOString() };
    expect(lastReadValue(read, 'en')).toBe(formatRelative(read.lastOpened, 'en'));
  });

  it('book_without_author_has_no_second_line', () => {
    const fresh = fromSummary(summary());
    expect(authorLine(fresh)).toBeNull();
    // Both sources of the second line are empty: no author, no reading status.
    expect(lastReadValue(fresh, 'en')).toBeNull();
    expect(authorLine({ ...fresh, author: '   ' })).toBeNull();
    expect(authorLine({ ...fresh, author: 'Mira Aksoy' })).toBe('Mira Aksoy');
  });
});

/**
 * Remove helpers are pure and order-preserving. Focus of a removed
 * card goes to the next card, or to the previous if it was the last.
 */
describe('kaldırma yardımcıları (UD3)', () => {
  const row = (id: string) => fromSummary(summary({ id, title: id }));
  const list = [row('b1'), row('b2'), row('b3')];

  it('removeBook_removes_only_the_named_row', () => {
    expect(removeBook(list, 'b2').map((book) => book.id)).toEqual(['b1', 'b3']);
    expect(removeBook(list, 'missing').map((book) => book.id)).toEqual(['b1', 'b2', 'b3']);
    // The input is unchanged (pure function).
    expect(list.map((book) => book.id)).toEqual(['b1', 'b2', 'b3']);
  });

  it('nextCardId_prefers_the_next_card_then_the_previous', () => {
    expect(nextCardId(list, 'b1')).toBe('b2');
    expect(nextCardId(list, 'b3')).toBe('b2');
    expect(nextCardId(list, 'missing')).toBeNull();
    expect(nextCardId([row('b1')], 'b1')).toBeNull();
  });
});

/** The "Continue" book: most recently opened, with progress, unfinished, file in place; null if there is no candidate. */
describe('resumeBook (Devam et kartı)', () => {
  const row = (id: string, extra: Partial<BookSummary>) =>
    fromSummary(summary({ id, title: id, ...extra }));

  it('picks_the_latest_opened_book_that_has_progress', () => {
    const books = [
      row('old', { last_opened_at: '2026-11-01T10:00:00Z', progress: 0.2 }),
      row('new', { last_opened_at: '2026-11-09T10:00:00Z', progress: 0.5 }),
      row('newer-no-progress', { last_opened_at: '2026-11-11T10:00:00Z', progress: null }),
    ];
    expect(resumeBook(books)?.id).toBe('new');
  });

  it('is_null_without_progress_and_skips_finished_zero_and_missing_books', () => {
    expect(resumeBook([])).toBeNull();
    const none = [
      row('never', {}),
      row('open-only', { last_opened_at: '2026-11-09T10:00:00Z' }),
      row('zero', { last_opened_at: '2026-11-09T10:00:00Z', progress: 0 }),
      row('done', { last_opened_at: '2026-11-09T10:00:00Z', progress: 1 }),
      row('gone', { last_opened_at: '2026-11-09T10:00:00Z', progress: 0.3, missing: true }),
    ];
    expect(resumeBook(none)).toBeNull();
  });

  it('does_not_mutate_its_input', () => {
    const books = [
      row('a', { last_opened_at: '2026-11-01T10:00:00Z', progress: 0.2 }),
      row('b', { last_opened_at: '2026-11-02T10:00:00Z', progress: 0.2 }),
    ];
    resumeBook(books);
    expect(books.map((book) => book.id)).toEqual(['a', 'b']);
  });
});

/** "Also reading": in-progress books excluding the main resume book, up to 3, newest first. */
describe('alsoReading', () => {
  const row = (id: string, extra: Partial<BookSummary>) =>
    fromSummary(summary({ id, title: id, ...extra }));
  const at = (day: number, progress = 0.3): Partial<BookSummary> => ({
    last_opened_at: `2026-11-${String(day).padStart(2, '0')}T10:00:00Z`,
    progress,
  });

  it('lists_up_to_three_unfinished_books_newest_first_without_the_main_book', () => {
    const books = [
      row('a', at(1)),
      row('main', at(20)),
      row('b', at(5)),
      row('c', at(9)),
      row('d', at(7)),
    ];
    expect(alsoReading(books, 'main').map((book) => book.id)).toEqual(['c', 'd', 'b']);
  });

  it('skips_finished_untouched_zero_progress_and_missing_books', () => {
    const books = [
      row('never', {}),
      row('zero', at(3, 0)),
      row('done', at(4, 1)),
      row('gone', { ...at(5), missing: true }),
      row('open-only', { last_opened_at: '2026-11-09T10:00:00Z' }),
    ];
    expect(alsoReading(books, null)).toEqual([]);
  });

  it('is_empty_when_only_the_main_book_qualifies_and_does_not_mutate_its_input', () => {
    const books = [row('main', at(20)), row('x', at(2))];
    const before = books.map((book) => book.id);
    expect(alsoReading([books[0]!], 'main')).toEqual([]);
    alsoReading(books, 'main');
    expect(books.map((book) => book.id)).toEqual(before);
  });

  it('honours_a_custom_limit', () => {
    const books = [row('a', at(1)), row('b', at(2)), row('c', at(3))];
    expect(alsoReading(books, null, 2).map((book) => book.id)).toEqual(['c', 'b']);
    expect(alsoReading(books, null, 0)).toEqual([]);
  });
});

/** Shelf scale: keeps laptop density on larger windows in whole device pixels. */
describe('shelfDevicePx', () => {
  it('keeps_the_base_scale_on_the_laptop_1536x864_at_125_percent', () => {
    expect(shelfDevicePx(1224, 492, 1.25)).toBe(3); // d = 3, no scale-up
    expect(shelfDevicePx(1224, 600, 1.25)).toBe(3);
  });

  it('keeps_the_base_scale_on_small_windows_at_100_percent', () => {
    expect(shelfDevicePx(1000, 700, 1)).toBe(2);
    expect(shelfDevicePx(1230, 700, 1)).toBe(2); // 1536x864 CSS 100%
  });

  it('steps_up_to_1_5x_on_a_1920x1080_window_at_100_percent', () => {
    expect(shelfDevicePx(1660, 808, 1)).toBe(3); // same 8-column density as laptop
  });

  it('steps_up_to_2x_on_2560x1440_at_100_percent', () => {
    expect(shelfDevicePx(2300, 1168, 1)).toBe(4);
  });

  it('never_scales_beyond_what_shows_one_and_a_half_rows', () => {
    // Wide but short shelf: height cap brings scale back down (at least base).
    expect(shelfDevicePx(3000, 300, 1)).toBe(2);
    expect(shelfDevicePx(3000, 400, 1)).toBe(2);
    expect(shelfDevicePx(3000, 800, 1)).toBe(4);
  });

  it('always_returns_an_integer_number_of_device_pixels_for_any_dpr', () => {
    for (const dpr of [1, 1.25, 1.5, 1.75, 2, 2.5, 3]) {
      for (const [w, h] of [
        [500, 400],
        [1200, 500],
        [2000, 1000],
        [3000, 1800],
      ] as const) {
        const device = shelfDevicePx(w, h, dpr);
        expect(Number.isInteger(device)).toBe(true);
        expect(device).toBeGreaterThanOrEqual(Math.max(1, Math.round(2 * dpr)));
      }
    }
  });

  it('falls_back_to_a_sane_value_for_a_bad_dpr', () => {
    expect(shelfDevicePx(2300, 1168, 0)).toBe(4);
    expect(shelfDevicePx(2300, 1168, Number.NaN)).toBe(4);
  });
});
