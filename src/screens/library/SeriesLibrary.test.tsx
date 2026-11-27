// @vitest-environment jsdom

/**
 * Series stack in the library: the stack is a single card, volume order on click, "Next volume" card, manual correction
 * (the Series… dialog, remove from series, rename series). Series data comes from Rust (`series_list`); fake here.
 */

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setLanguage } from '../../i18n';
import type { BookSummary, SeriesGroup } from '../../ipc';
import { fakeIpc, renderWithIpc, type FakeHandlers } from '../../test/render';
import { Library } from '../Library';

function comic(
  id: string,
  title: string,
  progress: number | null,
  opened: string | null,
): BookSummary {
  return {
    id,
    title,
    format: 'cbz',
    file_size: 4096,
    quick_hash: `q:${id}`,
    last_opened_at: opened,
    added_at: '2026-10-01T10:00:00Z',
    author: null,
    page_count: 100,
    current_page: progress === null ? null : 10,
    progress,
    missing: false,
  };
}

const BOOKS: BookSummary[] = [
  comic('v1', 'Berserk Vol. 1', 1, '2026-11-01T10:00:00Z'),
  comic('v2', 'Berserk Vol. 2', 1, '2026-11-05T10:00:00Z'),
  comic('v3', 'Berserk Vol. 3', null, null),
  comic('solo', 'Tek Kitap', null, null),
];

function groupOf(over: Partial<SeriesGroup> = {}): SeriesGroup {
  return {
    key: 'berserk',
    name: 'Berserk',
    manual: false,
    members: [
      { book_id: 'v1', volume: 1 },
      { book_id: 'v2', volume: 2 },
      { book_id: 'v3', volume: 3 },
    ],
    finished: 2,
    next_book_id: 'v3',
    last_read_at: '2026-11-05T10:00:00Z',
    last_read_book_id: 'v2',
    ...over,
  };
}

function handlers(overrides: FakeHandlers = {}): FakeHandlers {
  return {
    library_books: async () => ({ items: BOOKS, total: BOOKS.length }),
    series_list: async () => [groupOf()],
    shelf_list: async () => [],
    ...overrides,
  };
}

function renderLibrary(h: FakeHandlers, search = '') {
  window.history.replaceState(null, '', search === '' ? '/' : `/?${search}`);
  const ipc = fakeIpc(h);
  renderWithIpc(<Library ipc={ipc} mock={false} theme="minimal-light" navigate={vi.fn()} />, ipc);
  return ipc;
}

beforeEach(() => {
  setLanguage('en');
});
afterEach(() => {
  setLanguage('en');
  window.history.replaceState(null, '', '/');
});

describe('Seri yığını (kütüphane)', () => {
  it('folds_the_volumes_into_one_stack_card_with_count_and_read_progress', async () => {
    renderLibrary(handlers());
    const stack = await screen.findByRole('link', { name: /^Series Berserk: 3 volumes, 2 read/ });
    expect(stack.closest('.bs-bk')?.getAttribute('data-stack')).toBe('1');
    expect(within(stack).getByText('3 volumes')).toBeTruthy();
    expect(screen.queryByText('Berserk Vol. 2')).toBeNull();
    expect(screen.getAllByText('Tek Kitap').length).toBeGreaterThan(0);
    expect(stack.querySelectorAll('.bs-bk-under')).toHaveLength(2);
  });

  it('opening_the_stack_lists_the_volumes_in_order_with_numbers_and_the_back_button_returns', async () => {
    renderLibrary(handlers());
    fireEvent.click(await screen.findByRole('link', { name: /^Series Berserk/ }));
    const strip = await screen.findByRole('region', { name: 'Series: Berserk' });
    expect(within(strip).getByText('2 of 3 volumes read')).toBeTruthy();
    const volumes = Array.from(document.querySelectorAll('.bs-bk-vol')).map((n) => n.textContent);
    expect(volumes).toEqual(['1', '2', '3']);
    expect(screen.queryByText('Tek Kitap')).toBeNull();
    expect(new URLSearchParams(window.location.search).get('series')).toBe('berserk');

    fireEvent.click(within(strip).getByRole('button', { name: 'All books' }));
    expect(await screen.findByRole('link', { name: /^Series Berserk/ })).toBeTruthy();
    expect(new URLSearchParams(window.location.search).get('series')).toBeNull();
  });

  it('an_address_with_a_series_key_opens_that_series_and_an_unknown_key_is_dropped', async () => {
    renderLibrary(handlers(), 'series=berserk');
    expect(await screen.findByRole('region', { name: 'Series: Berserk' })).toBeTruthy();
    document.body.innerHTML = '';
    renderLibrary(handlers(), 'series=yok');
    expect((await screen.findAllByText('Tek Kitap')).length).toBeGreaterThan(0);
    await waitFor(() =>
      expect(new URLSearchParams(window.location.search).get('series')).toBeNull(),
    );
  });

  it('shows_the_next_volume_card_after_a_finished_volume_without_pressure_text', async () => {
    renderLibrary(handlers());
    const card = await screen.findByRole('region', { name: 'Next volume' });
    expect(within(card).getByRole('heading', { name: 'Berserk Vol. 3' })).toBeTruthy();
    expect(within(card).getByText(/You finished Vol\. 2/)).toBeTruthy();
    expect(within(card).getByRole('link', { name: 'Open' })).toBeTruthy();
    expect(card.textContent ?? '').not.toMatch(/streak|goal|days|behind|left/i);
  });

  it('no_next_volume_card_when_the_cursor_volume_is_unfinished', async () => {
    renderLibrary(
      handlers({ series_list: async () => [groupOf({ next_book_id: null, finished: 1 })] }),
    );
    await screen.findByRole('link', { name: /^Series Berserk/ });
    expect(screen.queryByRole('region', { name: 'Next volume' })).toBeNull();
  });

  it('removes_a_volume_from_its_series_through_the_series_dialog', async () => {
    const calls: unknown[] = [];
    renderLibrary(
      handlers({
        book_series_set: async (args) => {
          calls.push(args);
          return [
            groupOf({
              members: [
                { book_id: 'v1', volume: 1 },
                { book_id: 'v3', volume: 3 },
              ],
              finished: 1,
              next_book_id: null,
            }),
          ];
        },
      }),
      'series=berserk',
    );
    await screen.findByRole('region', { name: 'Series: Berserk' });
    fireEvent.click(await screen.findByRole('button', { name: 'More actions for Berserk Vol. 2' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Series…' }));
    const dialog = await screen.findByRole('dialog');
    expect(
      (within(dialog).getByRole('textbox', { name: 'Series name' }) as HTMLInputElement).value,
    ).toBe('Berserk');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove from series' }));
    await waitFor(() => expect(calls).toEqual([{ bookId: 'v2', mode: 'off' }]));
    expect(await screen.findByText('“Berserk Vol. 2” removed from its series.')).toBeTruthy();
    await waitFor(() => expect(document.querySelectorAll('.bs-bk-vol')).toHaveLength(2));
  });

  it('puts_a_book_into_a_named_series_with_a_volume_and_rejects_a_bad_volume_locally', async () => {
    const calls: unknown[] = [];
    renderLibrary(
      handlers({
        book_series_set: async (args) => {
          calls.push(args);
          return [groupOf()];
        },
      }),
    );
    await screen.findByRole('link', { name: /^Series Berserk/ });
    fireEvent.click(await screen.findByRole('button', { name: 'More actions for Tek Kitap' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Series…' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Series name' }), {
      target: { value: 'Berserk' },
    });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Volume number (optional)' }), {
      target: { value: 'abc' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText('Use a number such as 3 or 3.5.')).toBeTruthy();
    expect(calls).toHaveLength(0);
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Volume number (optional)' }), {
      target: { value: '4' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(calls).toEqual([{ bookId: 'solo', mode: 'name', name: 'Berserk', volume: '4' }]),
    );
  });

  it('renames_the_series_for_every_volume_and_follows_the_new_key', async () => {
    const renamed = groupOf({ key: 'kara kilicli', name: 'Kara Kılıçlı' });
    const rename = vi.fn(async () => [renamed]);
    renderLibrary(handlers({ series_rename: rename }), 'series=berserk');
    await screen.findByRole('region', { name: 'Series: Berserk' });
    fireEvent.click(screen.getByRole('button', { name: 'Rename series' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Series name' }), {
      target: { value: 'Kara Kılıçlı' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rename' }));
    await waitFor(() =>
      expect(rename).toHaveBeenCalledWith({ key: 'berserk', name: 'Kara Kılıçlı' }),
    );
    expect(await screen.findByRole('region', { name: 'Series: Kara Kılıçlı' })).toBeTruthy();
    expect(new URLSearchParams(window.location.search).get('series')).toBe('kara kilicli');
  });

  it('falls_back_to_the_plain_list_when_series_cannot_be_loaded', async () => {
    renderLibrary(
      handlers({
        series_list: async () => {
          throw new Error('db busy');
        },
      }),
    );
    expect((await screen.findAllByText('Berserk Vol. 2')).length).toBeGreaterThan(0);
    expect(document.querySelector('[data-stack]')).toBeNull();
  });

  it('turkish_labels_use_cilt', async () => {
    setLanguage('tr');
    renderLibrary(handlers());
    expect(
      await screen.findByRole('link', { name: /^Berserk serisi: 3 cilt, 2 okundu/ }),
    ).toBeTruthy();
    expect(await screen.findByRole('region', { name: 'Sıradaki cilt' })).toBeTruthy();
  });
});
