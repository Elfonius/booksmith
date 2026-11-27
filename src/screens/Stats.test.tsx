// @vitest-environment jsdom

/**
 * Stats screen (prototype `misc-stats.js`): 12-month summary tiles,
 * ember map (365 days), duration chart of the last 12 weeks, genres read, book
 * table, empty/error/skeleton states and EN/TR `Intl` formats.
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setLanguage } from '../i18n';
import type { BookSummary, BookTotalSummary, DailyReadingSummary } from '../ipc';
import { fakeIpc } from '../test/render';
import { EMBER_CYCLE_MS, heatFit, Stats } from './Stats';

const TODAY = '2026-11-10';
/** Ember map: 365 days including today. */
const YEAR_START = '2025-11-11';
const HEAT_CELLS = 365;

function book(id: string, title: string, progress: number | null = null): BookSummary {
  return {
    id,
    title,
    format: 'pdf',
    file_size: 4096,
    quick_hash: `q:${id}`,
    last_opened_at: null,
    added_at: '2026-10-01T10:00:00Z',
    author: null,
    page_count: null,
    current_page: null,
    progress,
    missing: false,
  };
}

function day(dayKey: string, seconds: number, pages: number, sessions = 1): DailyReadingSummary {
  return { day: dayKey, total_seconds: seconds, total_pages: pages, sessions };
}

function total(bookId: string, seconds: number, pages: number): BookTotalSummary {
  return {
    book_id: bookId,
    total_seconds: seconds,
    total_pages: pages,
    sessions: 1,
    last_started_at: '2026-11-10T10:00:00Z',
  };
}

/** Total 14,700 s (4 h 5 min), 7 sessions, 71 pages. */
const DAYS: DailyReadingSummary[] = [
  day(TODAY, 1800, 10),
  day('2026-11-09', 600, 4),
  day('2026-11-05', 300, 2),
  day('2026-10-20', 3600, 20),
  day('2026-08-20', 7200, 30, 2),
  day('2026-09-15', 1200, 5),
];

const LIBRARY: BookSummary[] = [book('b1', 'Sessiz Kitap', 1), book('b2', 'İkinci Kitap')];

const BOOK_TOTALS: BookTotalSummary[] = [total('b1', 10_800, 42), total('b2', 3_900, 8)];

function ipcWith(
  days: DailyReadingSummary[] = DAYS,
  books: BookTotalSummary[] = BOOK_TOTALS,
  library: BookSummary[] = LIBRARY,
) {
  return fakeIpc({
    sessions_summary: async ({ fromDay }) => {
      if (fromDay !== YEAR_START) throw new Error(`unexpected range ${fromDay}`);
      return days;
    },
    book_totals: async () => books,
    library_books: async ({ offset }) => ({
      items: offset === 0 ? library : [],
      total: library.length,
    }),
  });
}

describe('Stats', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-10T12:00:00Z'));
    setLanguage('en');
  });

  afterEach(() => {
    cleanup();
    setLanguage('en');
    vi.useRealTimers();
  });

  it('loads_one_365_day_range_and_renders_tiles_heatmap_chart_and_books', async () => {
    const ipc = ipcWith();
    render(<Stats ipc={ipc} navigate={vi.fn()} />);
    expect(await screen.findByText('Most read books')).toBeTruthy();

    expect(ipc.calls.sessions_summary).toBe(1);
    expect(ipc.calls.book_totals).toBe(1);
    expect(ipc.calls.library_books).toBe(1);

    const tiles = Array.from(document.querySelectorAll('.bs-stats-tile-value')).map(
      (node) => node.textContent,
    );
    // Three tiles: there are no "Average session" and "Reading speed" cards (vision: not a performance table).
    expect(tiles).toEqual(['4 hr 5 min', '1', 'Books']);
    expect(screen.queryByText(/average session/i)).toBeNull();
    expect(screen.queryByText(/pages\/hour/)).toBeNull();

    const grid = screen.getByRole('grid', {
      name: 'Reading time for each day of the last 12 months',
    });
    expect(grid.querySelectorAll('[role="gridcell"]')).toHaveLength(HEAT_CELLS);
    expect(
      screen.getByRole('gridcell', { name: 'Tuesday, November 10, 2026: 30 min of reading' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('gridcell', { name: 'Monday, November 9, 2026: 10 min of reading' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('gridcell', { name: 'Wednesday, November 4, 2026: no reading' }),
    ).toBeTruthy();
    expect(screen.getByText('Less')).toBeTruthy();
    expect(screen.getByText('More')).toBeTruthy();
    expect(screen.getByText('Under 15 min')).toBeTruthy();

    const chart = screen.getByRole('img', { name: /Longest week: 1 hr, starting Oct 19/ });
    expect(chart).toBeTruthy();
    expect(chart.querySelectorAll('.bs-stats-wk-col')).toHaveLength(12);
    expect(screen.getByText('This week')).toBeTruthy();

    // Since PDF and CBZ can be opened the genre section is visible (Books + Comics).
    expect(screen.getByText('What you read')).toBeTruthy();
    expect(screen.getByText('Sessiz Kitap')).toBeTruthy();
    expect(screen.getByText('42 pages')).toBeTruthy();
    expect(screen.getByText('İkinci Kitap')).toBeTruthy();
    expect(screen.getByText('8 pages')).toBeTruthy();
  });

  it('heat_map_moves_with_arrow_keys_and_shows_the_focused_day_in_a_tooltip', async () => {
    render(<Stats ipc={ipcWith()} navigate={vi.fn()} />);
    const todayCell = await screen.findByRole('gridcell', {
      name: 'Tuesday, November 10, 2026: 30 min of reading',
    });
    expect(todayCell.tabIndex).toBe(0);
    todayCell.focus();
    fireEvent.keyDown(todayCell, { key: 'ArrowUp' });

    const monday = screen.getByRole('gridcell', {
      name: 'Monday, November 9, 2026: 10 min of reading',
    });
    expect(document.activeElement).toBe(monday);
    expect(monday.tabIndex).toBe(0);
    expect(todayCell.tabIndex).toBe(-1);
    expect(document.querySelector('.bs-stats-heat-tip')?.textContent).toBe(
      'Monday, November 9, 2026: 10 min of reading',
    );

    fireEvent.keyDown(monday, { key: 'ArrowLeft' });
    expect(screen.getByRole('gridcell', { name: 'Monday, November 2, 2026: no reading' })).toBe(
      document.activeElement,
    );

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'End' });
    expect(
      screen.getByRole('gridcell', { name: 'Tuesday, November 10, 2026: 30 min of reading' }),
    ).toBe(document.activeElement);
  });

  it('shows_the_tooltip_on_hover_and_hides_it_when_the_pointer_leaves', async () => {
    render(<Stats ipc={ipcWith()} navigate={vi.fn()} />);
    const cell = await screen.findByRole('gridcell', {
      name: 'Monday, November 9, 2026: 10 min of reading',
    });
    fireEvent.mouseEnter(cell);
    expect(document.querySelector('.bs-stats-heat-tip')?.textContent).toBe(
      'Monday, November 9, 2026: 10 min of reading',
    );
    fireEvent.mouseLeave(document.querySelector('.bs-stats-heat-grid') as HTMLElement);
    expect(document.querySelector('.bs-stats-heat-tip')).toBeNull();
  });

  it('shows_a_guiding_empty_state_with_an_open_library_action_when_there_are_no_sessions', async () => {
    const ipc = ipcWith([], [], []);
    const navigate = vi.fn();
    render(<Stats ipc={ipc} navigate={navigate} />);
    expect(await screen.findByText('Your embers will glow here')).toBeTruthy();
    expect(screen.getByText(/there is nothing to keep up/)).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Go to Library' }));
    expect(navigate).toHaveBeenCalledWith('library');
    // With an empty reading history 365 empty cells are not drawn: a single faint line, a gentle text.
    expect(screen.queryAllByRole('gridcell')).toHaveLength(0);
    expect(screen.queryByRole('grid')).toBeNull();
    expect(screen.getByText(/Nothing here yet, and that is fine/)).toBeTruthy();
  });

  it('shows_kind_rows_only_for_supported_formats', async () => {
    const library = [book('b1', 'Sessiz Kitap', 1), { ...book('b2', 'Yan Kitap'), format: 'cbz' }];
    render(<Stats ipc={ipcWith(DAYS, BOOK_TOTALS, library)} navigate={vi.fn()} />);
    expect(await screen.findByText('Most read books')).toBeTruthy();

    // The formats that can be opened are PDF, CBZ, TXT and MD: Books + Comics +
    // Articles rows; no Manga (the CBZ type is comics).
    expect(screen.getByText('What you read')).toBeTruthy();
    expect(screen.getAllByText('Books').length).toBeGreaterThan(0);
    expect(screen.getByText('Comics')).toBeTruthy();
    expect(screen.queryByText('Manga')).toBeNull();
    expect(screen.getByText('Articles')).toBeTruthy();
  });

  it('shows_an_error_and_retries', async () => {
    let failing = true;
    const base = ipcWith();
    const ipc = fakeIpc({
      sessions_summary: async (args) => {
        if (failing) throw new Error('db busy');
        return base.call('sessions_summary', args);
      },
      book_totals: async () => BOOK_TOTALS,
      library_books: async () => ({ items: LIBRARY, total: LIBRARY.length }),
    });

    render(<Stats ipc={ipc} navigate={vi.fn()} />);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('Statistics could not be loaded')).toBeTruthy();

    failing = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByText('Most read books')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(ipc.calls.sessions_summary).toBe(2);
  });

  it('formats_durations_and_dates_in_turkish', async () => {
    setLanguage('tr');
    render(
      <Stats
        ipc={ipcWith([day(TODAY, 1800, 10)], [total('b1', 1800, 42)], [book('b1', 'Sessiz Kitap')])}
        navigate={vi.fn()}
      />,
    );
    expect(await screen.findByText('Toplam süre')).toBeTruthy();

    const tiles = Array.from(document.querySelectorAll('.bs-stats-tile-value')).map(
      (node) => node.textContent,
    );
    expect(tiles[0]).toBe('30 dk.');
    expect(tiles).toHaveLength(3);
    expect(screen.getByRole('gridcell', { name: '10 Kasım 2026 Salı: 30 dk. okuma' })).toBeTruthy();
    expect(screen.getByText('42 sayfa')).toBeTruthy();
    expect(screen.getByText('Okuma süresine göre kitaplar')).toBeTruthy();
  });

  it('shows_a_skeleton_while_loading', () => {
    const ipc = fakeIpc({
      sessions_summary: () => new Promise<DailyReadingSummary[]>(() => undefined),
      book_totals: async () => [],
      library_books: async () => ({ items: [], total: 0 }),
    });

    render(<Stats ipc={ipc} navigate={vi.fn()} />);
    expect(screen.getByText('Loading your reading…')).toBeTruthy();
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(document.querySelectorAll('.bs-stats-skeleton-block').length).toBeGreaterThan(0);
  });

  it('uses_the_local_day_boundary_at_utc_plus_3_around_midnight', async () => {
    // UTC+3: getTimezoneOffset() = -180 → utcOffsetMinutes = +180.
    // 2026-11-10T21:30:00Z = local 2026-11-11 00:30 → "today" must be 2026-11-11 (not UTC 2026-11-10).
    const tzSpy = vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(-180);
    try {
      vi.setSystemTime(new Date('2026-11-10T21:30:00Z'));
      let asked: { fromDay: string; toDay: string; utcOffsetMinutes: number } | null = null;
      const ipc = fakeIpc({
        sessions_summary: async (args) => {
          asked = args;
          return [day('2026-11-11', 1800, 12)];
        },
        book_totals: async () => [total('b1', 1800, 12)],
        library_books: async () => ({ items: [book('b1', 'Gece Kitabı')], total: 1 }),
      });

      render(<Stats ipc={ipc} navigate={vi.fn()} />);
      expect(await screen.findByText('Most read books')).toBeTruthy();
      expect(asked).toEqual({
        fromDay: '2025-11-12',
        toDay: '2026-11-11',
        utcOffsetMinutes: 180,
      });
      expect(
        screen.getByRole('gridcell', {
          name: 'Wednesday, November 11, 2026: 30 min of reading',
        }),
      ).toBeTruthy();
    } finally {
      tzSpy.mockRestore();
    }
  });
});

describe('heatFit (kor sprite boyutu)', () => {
  it('picks the largest sprite size that fits and widens the gap only when there is room', () => {
    // 53 columns: 8 x 53 + 52 = 476 art pixels
    expect(heatFit(500, 53, true)).toEqual({ c: 8, g: 1 });
    expect(heatFit(476, 53, true)).toEqual({ c: 8, g: 1 });
    expect(heatFit(475, 53, true)).toEqual({ c: 6, g: 2 });
    // 6 x 53 + 52 = 370; for gap 2 6 x 53 + 104 = 422
    expect(heatFit(370, 53, true)).toEqual({ c: 6, g: 1 });
    expect(heatFit(422, 53, true)).toEqual({ c: 6, g: 2 });
    // if it does not fit the smallest sprite (4); horizontal scroll remains
    expect(heatFit(200, 53, true)).toEqual({ c: 4, g: 1 });
    expect(heatFit(-10, 53, true)).toEqual({ c: 4, g: 1 });
  });

  it('keeps the continuous 4-11 range in the minimal style', () => {
    expect(heatFit(300, 53, false)).toEqual({ c: 4, g: 1 });
    expect(heatFit(400, 53, false).c).toBeGreaterThanOrEqual(6);
    expect(heatFit(2000, 53, false)).toEqual({ c: 11, g: 2 });
  });
});

describe('Stats kor haritası (Demirhane)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-10T12:00:00Z'));
    setLanguage('en');
    document.documentElement.dataset.style = 'smithy';
  });

  afterEach(() => {
    cleanup();
    setLanguage('en');
    delete document.documentElement.dataset.style;
    vi.useRealTimers();
  });

  it('uses plates, uppercase pixel labels and splits tile values into number and unit', async () => {
    render(<Stats ipc={ipcWith()} navigate={vi.fn()} />);
    expect(await screen.findByText('MOST READ BOOKS')).toBeTruthy();
    expect(screen.getByText('TIME READ')).toBeTruthy();
    expect(screen.getByText('READING DAYS')).toBeTruthy();

    const tile = document.querySelector('.bs-stats-tile') as HTMLElement;
    expect(tile.classList.contains('bs-plate')).toBe(true);
    const value = tile.querySelector('.bs-stats-tile-value') as HTMLElement;
    expect(value.textContent).toBe('4 hr 5 min');
    expect(Array.from(value.querySelectorAll('.bs-stats-num')).map((n) => n.textContent)).toEqual([
      '4',
      '5',
    ]);
    expect(
      Array.from(value.querySelectorAll('.bs-stats-unit')).map((n) => n.textContent?.trim()),
    ).toEqual(['hr', 'min']);
    // a non-numeric value (the genre name) is entirely in number format
    const top = document.querySelectorAll('.bs-stats-tile-value')[2] as HTMLElement;
    expect(top.querySelectorAll('.bs-stats-num')).toHaveLength(1);
    expect(top.querySelectorAll('.bs-stats-unit')).toHaveLength(0);
    for (const card of document.querySelectorAll('.bs-stats-card')) {
      expect(card.classList.contains('bs-plate')).toBe(true);
    }
  });

  it('writes the sprite size, gap and the slow glow cycle on the heat map host', async () => {
    render(<Stats ipc={ipcWith()} navigate={vi.fn()} />);
    await screen.findByText('MOST READ BOOKS');
    const host = document.querySelector('.bs-stats-heat-wrap') as HTMLElement;
    // width 0 in jsdom: the smallest sprite that does not fit (4)
    await waitFor(() => expect(host.dataset.ember).toBe('4'));
    expect(host.style.getPropertyValue('--c')).toBe('4');
    expect(host.style.getPropertyValue('--g')).toBe('1');
    expect(host.style.getPropertyValue('--bs-ember-cycle')).toBe(`${EMBER_CYCLE_MS}ms`);
    expect(EMBER_CYCLE_MS).toBeGreaterThanOrEqual(2000);
    expect(host.dataset.paused).toBe('false');
  });

  it('pauses the glow while the tab is hidden and resumes when visible again', async () => {
    render(<Stats ipc={ipcWith()} navigate={vi.fn()} />);
    await screen.findByText('MOST READ BOOKS');
    const host = document.querySelector('.bs-stats-heat-wrap') as HTMLElement;
    // The listener is set up in a passive effect and the first `sync()` writes the value; when the DOM appears the effect may
    // not have run yet (loaded CI), so that first write is awaited first.
    await waitFor(() => expect(host.dataset.paused).toBe('false'));
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(host.dataset.paused).toBe('true');
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(host.dataset.paused).toBe('false');
  });

  it('keeps tooltip and accessible names (minutes and day) on every cell', async () => {
    render(<Stats ipc={ipcWith()} navigate={vi.fn()} />);
    const cell = await screen.findByRole('gridcell', {
      name: 'Tuesday, November 10, 2026: 30 min of reading',
    });
    expect(cell.getAttribute('data-level')).toBe('3');
    fireEvent.mouseEnter(cell);
    expect(document.querySelector('.bs-stats-heat-tip')?.textContent).toBe(
      'Tuesday, November 10, 2026: 30 min of reading',
    );
  });

  it('draws no heat map cells when nothing was read, only one quiet line beside the guiding empty state', async () => {
    render(<Stats ipc={ipcWith([], [], [])} navigate={vi.fn()} />);
    expect(await screen.findByText('Your embers will glow here')).toBeTruthy();
    expect(screen.queryAllByRole('gridcell')).toHaveLength(0);
    expect(document.querySelectorAll('.bs-heat-cell')).toHaveLength(0);
    expect(document.querySelectorAll('.bs-stats-heat-quiet')).toHaveLength(1);
    expect(document.querySelector('.bs-stats-empty')?.classList.contains('bs-plate')).toBe(true);
  });

  it('uppercases Turkish labels correctly (dotted and dotless i)', async () => {
    setLanguage('tr');
    render(
      <Stats
        ipc={ipcWith([day(TODAY, 1800, 10)], [total('b1', 1800, 42)], [book('b1', 'Sessiz Kitap')])}
        navigate={vi.fn()}
      />,
    );
    expect(await screen.findByText('BİTİRİLEN')).toBeTruthy();
    expect(screen.queryByText('ORTALAMA OTURUM')).toBeNull();
    expect(screen.getByText('OKUMA GÜNLERİ')).toBeTruthy();
    const value = document.querySelector('.bs-stats-tile-value') as HTMLElement;
    expect(value.textContent).toBe('30 dk.');
  });
});

describe('Stats Sade', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-10T12:00:00Z'));
    setLanguage('en');
    document.documentElement.dataset.style = 'minimal';
  });

  afterEach(() => {
    cleanup();
    delete document.documentElement.dataset.style;
    vi.useRealTimers();
  });

  it('keeps mixed-case labels and no sprite size attribute', async () => {
    render(<Stats ipc={ipcWith()} navigate={vi.fn()} />);
    expect(await screen.findByText('Most read books')).toBeTruthy();
    expect(screen.getByText('Time read')).toBeTruthy();
    const host = document.querySelector('.bs-stats-heat-wrap') as HTMLElement;
    expect(host.dataset.ember).toBeUndefined();
  });
});
