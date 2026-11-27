// @vitest-environment jsdom

/**
 * Shelves inside the library: the "Shelves" selector, the selected shelf's strip, create (empty name + conflict),
 * rename, delete + [Undo], add book to shelf (Turkish-folded search), remove book from shelf + [Undo],
 * empty states and the old `?view=collections` address (`collection=first`). It continues the old Collections screen tests;
 * the pieces (`CreateShelfDialog`, `AddBooksDialog`, `RenameField`) are in `Collections.tsx`, the logic in `library/useShelves.ts`.
 */

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setLanguage } from '../i18n';
import type { BookSummary, ShelfSummary } from '../ipc';
import { fakeIpc, renderWithIpc, type FakeHandlers } from '../test/render';
import { Library } from './Library';

function book(id: string, title: string, author: string): BookSummary {
  return {
    id,
    title,
    format: 'epub',
    file_size: 4096,
    quick_hash: `q:${id}`,
    last_opened_at: null,
    added_at: '2026-10-01T10:00:00Z',
    author,
    page_count: 120,
    current_page: null,
    progress: 0,
    missing: false,
  };
}

const LIBRARY: BookSummary[] = [
  book('b1', 'Işığın Zanaatı', 'Mira Aksoy'),
  book('b2', 'Sefiller', 'Victor Hugo'),
  book('b3', 'Işık Ülkesi', 'Ayla Torun'),
];

interface ShelfState {
  shelves: ShelfSummary[];
  members: Record<string, string[]>;
}

function shelf(id: string, name: string, order: number): ShelfSummary {
  return {
    id,
    name,
    kind: 'manual',
    sort_order: order,
    created_at: '2026-10-01T10:00:00Z',
    book_count: 0,
  };
}

function makeHandlers(state: ShelfState): FakeHandlers {
  let counter = 2;
  return {
    library_books: async ({ offset, limit }) => ({
      items: LIBRARY.slice(offset, offset + limit),
      total: LIBRARY.length,
    }),
    series_list: async () => [],
    shelf_list: async () =>
      state.shelves.map((row) => ({ ...row, book_count: state.members[row.id]?.length ?? 0 })),
    shelf_books: async ({ shelfId }) =>
      (state.members[shelfId] ?? [])
        .map((id) => LIBRARY.find((row) => row.id === id))
        .filter((row): row is BookSummary => row !== undefined),
    shelf_create: async ({ name }) => {
      counter += 1;
      const created = shelf(`s${counter}`, name.trim(), state.shelves.length);
      state.shelves.push(created);
      state.members[created.id] = [];
      return { ...created, book_count: 0 };
    },
    shelf_rename: async ({ shelfId, name }) => {
      const found = state.shelves.find((row) => row.id === shelfId);
      if (found === undefined) throw { code: 'not-found', message: 'missing' };
      found.name = name.trim();
      return { ...found, book_count: state.members[shelfId]?.length ?? 0 };
    },
    shelf_delete: async ({ shelfId }) => {
      state.shelves = state.shelves.filter((row) => row.id !== shelfId);
      delete state.members[shelfId];
      return null;
    },
    shelf_add_book: async ({ shelfId, bookId }) => {
      const rows = state.members[shelfId] ?? [];
      if (!rows.includes(bookId)) rows.push(bookId);
      state.members[shelfId] = rows;
      return null;
    },
    shelf_remove_book: async ({ shelfId, bookId }) => {
      state.members[shelfId] = (state.members[shelfId] ?? []).filter((id) => id !== bookId);
      return null;
    },
    shelves_for_book: async ({ bookId }) =>
      state.shelves
        .filter((row) => (state.members[row.id] ?? []).includes(bookId))
        .map((row) => ({ ...row, book_count: state.members[row.id]?.length ?? 0 })),
  };
}

function filledState(): ShelfState {
  return {
    shelves: [shelf('s1', 'Deniz ve yolculuk', 0), shelf('s2', 'Türk klasikleri', 1)],
    members: { s1: ['b1'], s2: ['b2'] },
  };
}

function renderLibrary(handlers: FakeHandlers, search = '') {
  window.history.replaceState(null, '', search === '' ? '/' : `/?${search}`);
  const ipc = fakeIpc(handlers);
  renderWithIpc(<Library ipc={ipc} mock={false} theme="minimal-light" navigate={vi.fn()} />, ipc);
  return ipc;
}

async function pickShelf(name: string): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: /^Shelves/ }));
  fireEvent.click(await screen.findByRole('menuitemradio', { name: new RegExp(`^${name}`) }));
}

beforeEach(() => {
  setLanguage('en');
});

afterEach(() => {
  setLanguage('en');
  window.history.replaceState(null, '', '/');
});

describe('Raflar (kütüphane içinde)', () => {
  it('selecting_a_shelf_filters_the_library_and_shows_the_strip_with_actions', async () => {
    const ipc = renderLibrary(makeHandlers(filledState()));
    expect((await screen.findAllByText('Işığın Zanaatı')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('region', { name: /^Shelf:/ })).toBeNull();

    await pickShelf('Türk klasikleri');
    const strip = await screen.findByRole('region', { name: 'Shelf: Türk klasikleri' });
    expect(within(strip).getByRole('heading', { name: 'Türk klasikleri' })).toBeTruthy();
    expect(within(strip).getByText('1 book')).toBeTruthy();
    for (const action of ['Rename', 'Delete shelf', 'Add to this shelf']) {
      expect(within(strip).getByRole('button', { name: action })).toBeTruthy();
    }
    await waitFor(() => expect(screen.queryByText('Işığın Zanaatı')).toBeNull());
    expect(screen.getAllByText('Sefiller').length).toBeGreaterThan(0);
    expect(ipc.calls.shelf_books).toBe(1);
    expect(new URLSearchParams(window.location.search).get('collection')).toBe('s2');

    fireEvent.click(within(strip).getByRole('button', { name: 'All books' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: /^Shelf:/ })).toBeNull());
    expect((await screen.findAllByText('Işığın Zanaatı')).length).toBeGreaterThan(0);
    expect(new URLSearchParams(window.location.search).get('collection')).toBeNull();
  });

  it('the_legacy_collections_address_opens_the_first_shelf', async () => {
    renderLibrary(makeHandlers(filledState()), 'collection=first');
    expect(await screen.findByRole('region', { name: 'Shelf: Deniz ve yolculuk' })).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('Sefiller')).toBeNull());
  });

  it('creates_a_shelf_through_the_selector_and_selects_it', async () => {
    const ipc = renderLibrary(makeHandlers(filledState()));
    await screen.findAllByText('Sefiller');
    fireEvent.click(screen.getByRole('button', { name: /^Shelves/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^New shelf/ }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
      target: { value: 'Kış okumaları' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByRole('region', { name: 'Shelf: Kış okumaları' })).toBeTruthy();
    expect(await screen.findByText('This shelf is empty')).toBeTruthy();
    expect(screen.getByText('Created Kış okumaları.')).toBeTruthy();
    expect(ipc.calls.shelf_create).toBe(1);
  });

  it('keeps_the_create_dialog_open_with_an_explicit_empty_name_and_folded_conflict_text', async () => {
    let code = 'invalid-argument';
    renderLibrary({
      ...makeHandlers(filledState()),
      shelf_create: async () => {
        throw { code, message: 'x' };
      },
    });
    await screen.findAllByText('Sefiller');
    fireEvent.click(screen.getByRole('button', { name: /^Shelves/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^New shelf/ }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('Give the shelf a name.')).toBeTruthy();

    code = 'conflict';
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
      target: { value: 'ISTANBUL' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('You already have a shelf with this name.')).toBeTruthy();
  });

  it('renames_the_selected_shelf_inline_and_keeps_the_input_on_conflict', async () => {
    const state = filledState();
    let conflict = false;
    renderLibrary(
      {
        ...makeHandlers(state),
        shelf_rename: async ({ shelfId, name }) => {
          if (conflict) throw { code: 'conflict', message: 'conflict' };
          const found = state.shelves.find((row) => row.id === shelfId);
          if (found === undefined) throw { code: 'not-found', message: 'missing' };
          found.name = name.trim();
          return { ...found, book_count: 1 };
        },
      },
      'collection=first',
    );
    await screen.findByRole('region', { name: 'Shelf: Deniz ve yolculuk' });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    const input = screen.getByRole('textbox', { name: 'Shelf name' });
    fireEvent.change(input, { target: { value: 'Deniz' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(await screen.findByRole('region', { name: 'Shelf: Deniz' })).toBeTruthy();
    expect(screen.getByText('Renamed to Deniz.')).toBeTruthy();

    conflict = true;
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    const second = screen.getByRole('textbox', { name: 'Shelf name' });
    fireEvent.change(second, { target: { value: 'Türk' } });
    fireEvent.keyDown(second, { key: 'Enter' });
    expect(await screen.findByText('You already have a shelf with this name.')).toBeTruthy();
  });

  it('deletes_without_confirmation_and_undo_restores_the_shelf_and_its_memberships', async () => {
    const ipc = renderLibrary(makeHandlers(filledState()), 'collection=first');
    await screen.findByRole('region', { name: 'Shelf: Deniz ve yolculuk' });
    // While membership loads Delete is inactive (so there is no Undo record with half the information).
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Delete shelf' }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delete shelf' }));

    expect(document.querySelector('dialog[open]')).toBeNull();
    expect(
      await screen.findByText('Deleted Deniz ve yolculuk. Your books are still in the library.'),
    ).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('region', { name: /^Shelf:/ })).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(await screen.findByRole('region', { name: 'Shelf: Deniz ve yolculuk' })).toBeTruthy();
    expect(ipc.calls.shelf_create).toBe(1);
    expect(ipc.calls.shelf_add_book).toBe(1);
  });

  it('adds_a_book_through_the_folded_search_and_removes_it_with_undo', async () => {
    const ipc = renderLibrary(makeHandlers(filledState()), 'collection=first');
    await screen.findByRole('region', { name: 'Shelf: Deniz ve yolculuk' });
    fireEvent.click(screen.getByRole('button', { name: 'Add to this shelf' }));
    const search = await screen.findByRole('searchbox', { name: 'Search books to add' });
    fireEvent.change(search, { target: { value: 'ISIK' } });

    expect(await screen.findByText('Işık Ülkesi')).toBeTruthy();
    const dialog = document.querySelector('dialog') as HTMLElement;
    expect(within(dialog).queryByText('Işığın Zanaatı')).toBeNull();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Add selected' }));
    await waitFor(() => expect(ipc.calls.shelf_add_book).toBe(1));
    expect((await screen.findAllByText('Işık Ülkesi')).length).toBeGreaterThan(0);

    fireEvent.click(await screen.findByRole('button', { name: 'More actions for Işık Ülkesi' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Remove from this shelf' }));
    expect(await screen.findByText('Removed “Işık Ülkesi” from Deniz ve yolculuk.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(ipc.calls.shelf_add_book).toBe(2));
    expect((await screen.findAllByText('Işık Ülkesi')).length).toBeGreaterThan(0);
  });

  it('shows_only_all_books_and_new_shelf_when_there_are_no_shelves', async () => {
    renderLibrary(makeHandlers({ shelves: [], members: {} }));
    await screen.findAllByText('Sefiller');
    fireEvent.click(screen.getByRole('button', { name: /^Shelves/ }));
    expect(await screen.findByRole('menuitemradio', { name: /^All books/ })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /^New shelf/ })).toBeTruthy();
    expect(screen.getAllByRole('menuitemradio')).toHaveLength(1);
  });

  it('shows_the_empty_shelf_state_with_add_books_in_the_strip', async () => {
    renderLibrary(
      makeHandlers({ shelves: [shelf('s1', 'Boş raf', 0)], members: { s1: [] } }),
      'collection=first',
    );
    expect(await screen.findByText('This shelf is empty')).toBeTruthy();
    const buttons = screen.getAllByRole('button', { name: 'Add to this shelf' });
    expect(buttons.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(buttons[buttons.length - 1] as HTMLElement);
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });

  it('a_failed_shelf_load_retries_from_the_selector_without_hiding_the_library', async () => {
    const state = filledState();
    let failing = true;
    const ipc = renderLibrary({
      ...makeHandlers(state),
      shelf_list: async () => {
        if (failing) throw new Error('db busy');
        return state.shelves.map((row) => ({ ...row, book_count: 1 }));
      },
    });
    expect((await screen.findAllByText('Işığın Zanaatı')).length).toBeGreaterThan(0);
    await waitFor(() => expect(ipc.calls.shelf_list).toBe(1));
    failing = false;
    fireEvent.click(screen.getByRole('button', { name: /^Shelves/ }));
    expect(await screen.findByText('Shelves could not be loaded. Try again.')).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Try again' }));
    await waitFor(() => expect(ipc.calls.shelf_list).toBe(2));
    fireEvent.click(screen.getByRole('button', { name: /^Shelves/ }));
    expect(await screen.findByRole('menuitemradio', { name: /^Deniz ve yolculuk/ })).toBeTruthy();
  });

  it('shelf_chip_selects_shelf_resets_kind_and_keeps_the_shelves_button_label', async () => {
    renderLibrary(makeHandlers(filledState()));
    await screen.findByRole('button', { name: 'Deniz ve yolculuk' });
    const booksChip = screen.getByRole('button', { name: 'Books' });
    fireEvent.click(booksChip);
    expect(booksChip.getAttribute('aria-pressed')).toBe('true');

    const shelfChip = screen.getByRole('button', { name: 'Deniz ve yolculuk' });
    fireEvent.click(shelfChip);
    expect(await screen.findByRole('region', { name: 'Shelf: Deniz ve yolculuk' })).toBeTruthy();
    expect(shelfChip.getAttribute('aria-pressed')).toBe('true');
    expect(booksChip.getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByRole('button', { name: 'All' }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryAllByRole('listitem')).toHaveLength(1);
    // The shelf name only in the tab; the menu button keeps its fixed label.
    expect(screen.getAllByRole('button', { name: 'Deniz ve yolculuk' })).toHaveLength(1);
    const shelvesButton = screen.getByRole('button', { name: 'Shelves' });
    expect(shelvesButton.getAttribute('aria-pressed')).toBe('true');
    expect(shelvesButton.textContent).toBe('Shelves');
  });

  it('new_shelf_chip_opens_create_dialog_and_selects_created_shelf', async () => {
    const ipc = renderLibrary(makeHandlers(filledState()));
    await screen.findByRole('button', { name: 'New shelf' });
    fireEvent.click(screen.getByRole('button', { name: 'New shelf' }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Name' }), {
      target: { value: 'Bilim kurgu' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByRole('region', { name: 'Shelf: Bilim kurgu' })).toBeTruthy();
    expect(ipc.calls.shelf_create).toBe(1);
    expect(screen.getAllByRole('button', { name: 'Bilim kurgu' }).length).toBeGreaterThanOrEqual(1);
  });

  it('add_to_shelf_refreshes_shelves_and_member_counts', async () => {
    const state = filledState();
    const ipc = renderLibrary(makeHandlers(state));
    await screen.findByRole('button', { name: 'Deniz ve yolculuk' });

    fireEvent.click(screen.getByRole('button', { name: 'More actions for Sefiller' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Add to shelf' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Name' }), {
      target: { value: 'Anadolu' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(ipc.calls.shelf_create).toBe(1));
    await waitFor(() => expect(ipc.calls.shelf_list).toBeGreaterThanOrEqual(2));
    expect(await screen.findByRole('button', { name: 'Anadolu' })).toBeTruthy();
  });

  it('shelf_books_error_shows_visible_alert_and_retries', async () => {
    const state = filledState();
    const handlers = makeHandlers(state);
    let failing = true;
    const ipc = renderLibrary(
      {
        ...handlers,
        shelf_books: async (args) => {
          if (failing) throw new Error('read failed');
          return (await handlers.shelf_books?.(args)) ?? [];
        },
      },
      'collection=first',
    );
    expect(
      await screen.findByText('Books on this shelf could not be loaded. Try again.'),
    ).toBeTruthy();
    expect(screen.queryByText('This shelf is empty')).toBeNull();
    failing = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(ipc.calls.shelf_books).toBe(2));
    expect((await screen.findAllByText('Işığın Zanaatı')).length).toBeGreaterThan(0);
  });
});
