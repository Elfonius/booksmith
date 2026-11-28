// @vitest-environment jsdom

import { act, fireEvent, render, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { BookSummary } from '../ipc';
import { SlotProvider, useSlotTargets } from '../shell/slots';
import type { AppTheme } from '../styles/theme';
import { ToastProvider } from '../shell/ui';
import { fakeIpc, renderWithIpc } from '../test/render';
import { Library } from './Library';

/** Opens the top-bar slot: so the search field, the target of the "/" shortcut, is rendered. */
function TopbarTarget() {
  const { setTopbar } = useSlotTargets();
  return <div ref={setTopbar} />;
}

/** Shell slots: top bar and sidebar extra (like AppShell). */
function ShellSlots() {
  const { setTopbar, setSidebar } = useSlotTargets();
  return (
    <>
      <div ref={setTopbar} />
      <div ref={setSidebar} />
    </>
  );
}

/** Window size: the layout tier is derived from the art-pixel = CSS/2 threshold (layout.ts). */
const setViewport = (width: number, height: number): void => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
};

const BOOK: BookSummary = {
  id: 'b1',
  title: 'Sessiz Kitap',
  format: 'pdf',
  file_size: 4096,
  quick_hash: 'q:b1',
  last_opened_at: null,
  added_at: '2026-10-01T10:00:00Z',
  author: null,
  page_count: null,
  current_page: null,
  progress: null,
  missing: false,
};

describe('Library (gerçek mod)', () => {
  it('library_does_not_refetch_on_state_change', async () => {
    const ipc = fakeIpc({ library_books: async () => ({ items: [BOOK], total: 1 }) });
    const { findAllByText } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    expect((await findAllByText(BOOK.title)).length).toBeGreaterThan(0);
    // A few microtasks + 100 ms: if there is a loading loop the counter climbs fast.
    for (let i = 0; i < 3; i += 1) await act(async () => Promise.resolve());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(ipc.calls.library_books).toBe(1);
  });

  it('library_retry_clears_error', async () => {
    let attempt = 0;
    const ipc = fakeIpc({
      library_books: async () => {
        attempt += 1;
        if (attempt === 1) throw new Error('db locked');
        return { items: [BOOK], total: 1 };
      },
    });
    const { findByRole, findAllByText, queryByText, getByRole } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    expect(await findByRole('alert')).toBeTruthy();
    expect(queryByText('The library could not be loaded')).toBeTruthy();
    expect(ipc.calls.library_books).toBe(1);

    fireEvent.click(getByRole('button', { name: 'Try again' }));

    expect((await findAllByText(BOOK.title)).length).toBeGreaterThan(0);
    await waitFor(() => {
      expect(queryByText('The library could not be loaded')).toBeNull();
    });
    expect(ipc.calls.library_books).toBe(2);
  });

  // The test timeout must be longer than the inner findByText wait (15 s);
  // otherwise vitest's 5 s default fails the test before the wait runs out.
  it('library_loads_all_pages_in_chunks', { timeout: 20_000 }, async () => {
    const all: BookSummary[] = Array.from({ length: 1200 }, (_, index) => ({
      ...BOOK,
      id: `b${index}`,
      title: `Kitap ${String(index).padStart(4, '0')}`,
    }));
    const offsets: number[] = [];
    const ipc = fakeIpc({
      library_books: async ({ offset, limit }) => {
        offsets.push(offset);
        return { items: all.slice(offset, offset + limit), total: all.length };
      },
    });
    const { findByText } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    // The count text becomes 1200 only after all chunks are loaded.
    // 1200 cards are rendered unvirtualized (changes later): a generous wait for slow machines.
    expect(await findByText(/1[.,\s]?200/, undefined, { timeout: 15000 })).toBeTruthy();
    expect(offsets).toEqual([0, 500, 1000]);
    expect(ipc.calls.library_books).toBe(3);
  });

  it('library_grid_follows_last_opened_order', async () => {
    // The title order (Ada, Bora, Cem) differs from the last-opened order (Bora, Cem, Ada).
    const summary = (id: string, title: string, last: string | null): BookSummary => ({
      ...BOOK,
      id,
      title,
      last_opened_at: last,
      added_at: '2026-10-01T10:00:00Z',
      author: null,
      page_count: null,
      current_page: null,
      progress: null,
      missing: false,
    });
    const ipc = fakeIpc({
      library_books: async () => ({
        items: [
          summary('bora', 'Bora', '2026-11-03T10:00:00Z'),
          summary('cem', 'Cem', '2026-11-02T10:00:00Z'),
          summary('ada', 'Ada', null),
        ],
        total: 3,
      }),
    });
    const { findAllByText, container } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    await findAllByText('Bora');
    const order = Array.from(container.querySelectorAll('[role="listitem"][data-id]')).map((node) =>
      node.getAttribute('data-id'),
    );
    expect(order).toEqual(['bora', 'cem', 'ada']);
  });

  it('real_cards_show_author_progress_and_missing_and_sort_by_them', async () => {
    const summary = (id: string, over: Partial<BookSummary>): BookSummary => ({
      ...BOOK,
      id,
      title: id.toUpperCase(),
      ...over,
    });
    const items = [
      summary('ada', { author: 'Zeynep Aksoy', page_count: 200, current_page: 20, progress: 0.1 }),
      summary('bora', { author: 'İpek Yalçın', progress: 0.9, current_page: 180, page_count: 200 }),
      summary('cem', {}),
      summary('dilek', { author: 'Can Demir', missing: true, progress: 0.5 }),
    ];
    const ipc = fakeIpc({ library_books: async () => ({ items, total: items.length }) });
    const { findAllByText, container, getByRole, getAllByText } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    await findAllByText('ADA');

    // The author is rendered; a card with no author has no author line.
    expect(getAllByText('Zeynep Aksoy').length).toBeGreaterThan(0);
    expect(container.querySelector('[data-id="cem"]')?.textContent ?? '').not.toContain('Aksoy');
    // Missing file: a status mark on the card.
    expect(container.querySelector('[data-id="dilek"]')?.getAttribute('data-missing')).toBe('1');
    expect(container.querySelector('[data-id="ada"]')?.getAttribute('data-missing')).toBeNull();

    const order = (): (string | null)[] =>
      Array.from(container.querySelectorAll('[role="listitem"][data-id]')).map((node) =>
        node.getAttribute('data-id'),
      );
    const sortBy = (name: string): void => {
      fireEvent.click(getByRole('button', { name: /^Sort:/ }));
      fireEvent.click(getByRole('menuitemradio', { name }));
    };

    // Author: Turkish folding (Ipek sorts like "i", after Can), no-author last.
    sortBy('Author');
    expect(order()).toEqual(['dilek', 'bora', 'ada', 'cem']);
    // Progress: most-read first, no-progress last.
    sortBy('Progress');
    expect(order()).toEqual(['bora', 'dilek', 'ada', 'cem']);
    // The sort choice is written to localStorage and the address bar (?sort=); must not leak into other tests.
    window.localStorage.removeItem('bs.lib.sort');
    window.history.replaceState(null, '', '/');
  });

  it('library_error_on_a_later_chunk_shows_the_error_card_without_a_partial_list', async () => {
    const first: BookSummary[] = Array.from({ length: 500 }, (_, index) => ({
      ...BOOK,
      id: `b${index}`,
      title: index === 0 ? 'Ilk Parca Kitabi' : `Kitap ${index}`,
    }));
    let attempt = 0;
    const ipc = fakeIpc({
      library_books: async ({ offset }) => {
        attempt += 1;
        if (offset === 0) return { items: first, total: 800 };
        if (attempt <= 2) throw new Error('db locked');
        return { items: [BOOK], total: 800 };
      },
    });
    const { findByRole, queryByText, getByRole } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    expect(await findByRole('alert')).toBeTruthy();
    expect(queryByText('The library could not be loaded')).toBeTruthy();
    expect(queryByText('Ilk Parca Kitabi'), 'yarım liste gösterilmez').toBeNull();
    expect(getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  // The test timeout must be longer than the inner findByText wait (15 s);
  // otherwise vitest's 5 s default fails the test before the wait runs out.
  it('library_empty_chunk_stops_the_loop', { timeout: 20_000 }, async () => {
    const first: BookSummary[] = Array.from({ length: 500 }, (_, index) => ({
      ...BOOK,
      id: `b${index}`,
      title: `Kitap ${index}`,
    }));
    const ipc = fakeIpc({
      // The server says total=1000 but returns empty on the second chunk: the loop must stop.
      library_books: async ({ offset }) =>
        offset === 0 ? { items: first, total: 1000 } : { items: [], total: 1000 },
    });
    const { findByText } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    expect(await findByText(/500/, undefined, { timeout: 15000 })).toBeTruthy();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(ipc.calls.library_books).toBe(2);
  });

  it('library_unmount_during_a_pending_chunk_does_not_continue_or_warn', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let release: (() => void) | undefined;
    const ipc = fakeIpc({
      library_books: () =>
        new Promise((resolve) => {
          release = () => resolve({ items: [BOOK], total: 1000 });
        }),
    });
    const { unmount } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    await waitFor(() => {
      expect(ipc.calls.library_books).toBe(1);
    });
    unmount();
    await act(async () => {
      release?.();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(ipc.calls.library_books, 'bağlantı kopunca sonraki parça istenmez').toBe(1);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it('library_grid_open_does_not_write_last_book', async () => {
    window.localStorage.removeItem('bs.lastBook');
    const navigate = vi.fn();
    const ipc = fakeIpc({ library_books: async () => ({ items: [BOOK], total: 1 }) });
    const { findAllByText, getByRole } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={navigate} />,
      ipc,
    );
    await findAllByText(BOOK.title);
    fireEvent.click(getByRole('button', { name: 'More actions for Sessiz Kitap' }));
    fireEvent.click(getByRole('menuitem', { name: 'Open' }));
    expect(navigate).toHaveBeenCalledWith('reader', { book: 'b1', mock: null });
    // The only writer is Reader: opening the grid does not touch bs.lastBook.
    expect(window.localStorage.getItem('bs.lastBook')).toBeNull();
  });

  it('book_menu_adds_to_a_shelf_and_can_create_one_inline', async () => {
    const shelf = {
      id: 's1',
      name: 'Deniz',
      kind: 'manual',
      sort_order: 0,
      created_at: '2026-10-01T10:00:00Z',
      book_count: 1,
    };
    const ipc = fakeIpc({
      library_books: async () => ({ items: [BOOK], total: 1 }),
      shelf_list: async () => [shelf],
      shelves_for_book: async () => [],
      shelf_add_book: async () => null,
      shelf_create: async ({ name }) => ({
        id: 's2',
        name,
        kind: 'manual',
        sort_order: 1,
        created_at: '2026-10-02T10:00:00Z',
        book_count: 0,
      }),
    });
    const { findAllByText, findByRole, findByText, getByRole } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    await findAllByText(BOOK.title);

    fireEvent.click(getByRole('button', { name: 'More actions for Sessiz Kitap' }));
    fireEvent.click(getByRole('menuitem', { name: 'Add to shelf' }));
    const addDialog = await findByRole('dialog');
    fireEvent.click(within(addDialog).getByRole('button', { name: /Deniz/ }));
    expect(await findByText('Added “Sessiz Kitap” to Deniz.')).toBeTruthy();
    expect(ipc.calls.shelf_add_book).toBe(1);

    // New-shelf shortcut: create and add the book directly.
    fireEvent.click(getByRole('button', { name: 'More actions for Sessiz Kitap' }));
    fireEvent.click(getByRole('menuitem', { name: 'Add to shelf' }));
    const createDialog = await findByRole('dialog');
    fireEvent.change(within(createDialog).getByRole('textbox', { name: 'Name' }), {
      target: { value: 'Kış okumaları' },
    });
    fireEvent.click(within(createDialog).getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(ipc.calls.shelf_create).toBe(1));
    expect(ipc.calls.shelf_add_book).toBe(2);
    expect(await findByText('Added “Sessiz Kitap” to Kış okumaları.')).toBeTruthy();
  });

  it('shelves_button_shows_the_constant_label_when_a_shelf_is_active', async () => {
    const shelf = {
      id: 's1',
      name: 'Denizler ve yolculuklar',
      kind: 'manual',
      sort_order: 0,
      created_at: '2026-10-01T10:00:00Z',
      book_count: 1,
    };
    window.history.replaceState(null, '', '/?collection=s1');
    const ipc = fakeIpc({
      library_books: async () => ({ items: [BOOK], total: 1 }),
      shelf_list: async () => [shelf],
      shelf_books: async () => [BOOK],
    });
    const { findByRole, getByRole } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="minimal-light" navigate={vi.fn()} />,
      ipc,
    );
    expect(await findByRole('region', { name: `Shelf: ${shelf.name}` })).toBeTruthy();
    // Shelves are tabs; the menu button writes a fixed label, not the active shelf name.
    const button = getByRole('button', { name: 'Shelves' });
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(button.textContent).toBe('Shelves');
    window.history.replaceState(null, '', '/');
  });

  it('long_shelf_tab_keeps_the_full_name_in_its_title', async () => {
    const name = 'Denizler ve yolculuklar üzerine kırk karakterden uzun raf adı';
    const shelf = {
      id: 's1',
      name,
      kind: 'manual',
      sort_order: 0,
      created_at: '2026-10-01T10:00:00Z',
      book_count: 0,
    };
    const ipc = fakeIpc({
      library_books: async () => ({ items: [BOOK], total: 1 }),
      shelf_list: async () => [shelf],
    });
    const { findByRole } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="minimal-light" navigate={vi.fn()} />,
      ipc,
    );
    // A truncated long name is not lost: the tab's title attribute gives the full name.
    const tab = await findByRole('button', { name });
    expect(tab.textContent).toBe(name);
    expect(tab.getAttribute('title')).toBe(name);
  });

  it('real_mode_hides_unbacked_actions', async () => {
    const ipc = fakeIpc({ library_books: async () => ({ items: [BOOK], total: 1 }) });
    const { findAllByText, getByRole, queryByRole, queryByText, queryAllByRole } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    await findAllByText(BOOK.title);

    // Fake card and queue strip: no quote (preview badge), no "Continue reading" and no "Up next".
    expect(queryByText('1A-2 preview')).toBeNull();
    expect(queryByText('Where you left off')).toBeNull();
    expect(queryByText('Up next')).toBeNull();

    // Book menu: only working actions ("Open"); no queue/show/remove.
    fireEvent.click(getByRole('button', { name: 'More actions for Sessiz Kitap' }));
    expect(getByRole('menuitem', { name: 'Open' })).toBeTruthy();
    expect(queryByRole('menuitem', { name: 'Add to Up next' })).toBeNull();
    expect(queryByRole('menuitem', { name: 'Show file' })).toBeNull();
    fireEvent.keyDown(getByRole('menuitem', { name: 'Open' }), { key: 'Escape' });

    // Sorting: author and progress data exist in real mode; the options are shown.
    fireEvent.click(getByRole('button', { name: 'Sort: Recently read' }));
    expect(queryAllByRole('menuitemradio', { name: 'Title' }).length).toBeGreaterThan(0);
    expect(queryAllByRole('menuitemradio', { name: 'Author' }).length).toBeGreaterThan(0);
    expect(queryAllByRole('menuitemradio', { name: 'Progress' }).length).toBeGreaterThan(0);
    fireEvent.keyDown(getByRole('menuitemradio', { name: 'Title' }), { key: 'Escape' });

    // Kind chips: the kinds of openable formats (Book, Comic, Article);
    // no Manga (the CBZ kind is comic); no shelf group.
    expect(queryByRole('button', { name: 'Comics' })).not.toBeNull();
    expect(queryByRole('button', { name: 'Manga' })).toBeNull();
    expect(queryByRole('button', { name: 'Articles' })).not.toBeNull();
    expect(queryByRole('group', { name: 'Shelves' })).toBeNull();
  });

  it.each([
    ['unsupported-extension', 'This file type cannot be opened yet.'],
    ['alternate-stream', 'This path points to a hidden data stream, not a book file.'],
  ])('open_failure_toast_shows_the_message_not_the_code (%s)', async (code, message) => {
    const base = fakeIpc({
      library_books: async () => ({ items: [], total: 0 }),
      open_picked_path: async () => {
        throw { code, message: 'rejected' };
      },
    });
    const ipc = { ...base, pickBookFile: async () => 'C:\\kitap\\x.txt' };
    const { findAllByText, queryAllByText, getAllByRole } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    await findAllByText('Your library is empty');
    fireEvent.click(getAllByRole('button', { name: 'Add books' })[0] as HTMLElement);

    const escaped = message.replace(/[.]/g, '\\.');
    expect((await findAllByText(new RegExp(escaped))).length).toBeGreaterThan(0);
    expect(queryAllByText(new RegExp(code))).toHaveLength(0);
  });

  it('real_mode_empty_library_offers_the_working_add_actions_file_and_folder', async () => {
    const ipc = fakeIpc({ library_books: async () => ({ items: [], total: 0 }) });
    const { findAllByText, queryByRole, queryAllByRole } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    expect((await findAllByText('Your library is empty')).length).toBeGreaterThan(0);
    // Adding a folder works in real mode (scan, summary, confirm); it is not hidden.
    expect(queryByRole('button', { name: 'Choose folder' })).not.toBeNull();
    expect(queryAllByRole('button', { name: 'Add books' }).length).toBeGreaterThan(0);
  });

  // An empty library's list container has no `role=list` (its only child is the invitation card; axe
  // `aria-required-children`); once a book arrives `role=list` and the `listitem`s come back.
  it('empty_library_list_container_has_no_list_role', async () => {
    const ipc = fakeIpc({ library_books: async () => ({ items: [], total: 0 }) });
    const { findAllByText, container } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    await findAllByText('Your library is empty');
    const rows = container.querySelector('#bs-lib-list');
    expect(rows).not.toBeNull();
    expect(rows?.getAttribute('role')).toBeNull();
    expect(rows?.getAttribute('aria-label')).toBeNull();
  });

  // A second click on the trigger closes the menu (smoke step 57 `57.toggle-noop`);
  // state is exposed through `aria-expanded` (DOM contract).
  it('menu_trigger_click_toggles_closed', async () => {
    const ipc = fakeIpc({ library_books: async () => ({ items: [BOOK], total: 1 }) });
    const { findAllByText, getByRole, queryByRole } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    await findAllByText(BOOK.title);

    const filters = getByRole('button', { name: 'Filters' });
    expect(filters.getAttribute('aria-haspopup')).toBe('menu');
    expect(filters.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(filters);
    expect(queryByRole('menu')).not.toBeNull();
    expect(filters.getAttribute('aria-expanded')).toBe('true');

    // A second click closes; it does not reopen (no double open).
    fireEvent.click(filters);
    expect(queryByRole('menu')).toBeNull();
    expect(filters.getAttribute('aria-expanded')).toBe('false');

    // The Sort and View triggers follow the same contract.
    const sort = getByRole('button', { name: 'Sort: Recently read' });
    fireEvent.click(sort);
    expect(sort.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(sort);
    expect(sort.getAttribute('aria-expanded')).toBe('false');
    const display = getByRole('button', { name: 'Display' });
    fireEvent.click(display);
    expect(display.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(display);
    expect(display.getAttribute('aria-expanded')).toBe('false');

    // The card "..." menu follows the same contract.
    const more = getByRole('button', { name: 'More actions for Sessiz Kitap' });
    expect(more.getAttribute('aria-haspopup')).toBe('menu');
    fireEvent.click(more);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(more);
    expect(queryByRole('menu')).toBeNull();
    expect(more.getAttribute('aria-expanded')).toBe('false');
  });

  // With a menu open, the "/" shortcut does not fire; if it did, focus would
  // escape to search, the menu would stay open and Esc/Tab would die.
  it('slash_shortcut_does_not_fire_while_a_menu_is_open', async () => {
    const ipc = fakeIpc({ library_books: async () => ({ items: [BOOK], total: 1 }) });
    const { findAllByText, getByRole, queryByRole } = renderWithIpc(
      <SlotProvider>
        <TopbarTarget />
        <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />
      </SlotProvider>,
      ipc,
    );
    await findAllByText(BOOK.title);
    const search = getByRole('searchbox', { name: 'Search the library' });

    const filters = getByRole('button', { name: 'Filters' });
    fireEvent.click(filters);
    const item = getByRole('menuitemradio', { name: 'All formats' });
    await waitFor(() => {
      expect(document.activeElement).toBe(item);
    });

    fireEvent.keyDown(item, { key: '/' });

    expect(queryByRole('menu')).not.toBeNull();
    expect(document.activeElement, 'odak arama alanına kaçmaz').toBe(item);

    // Esc still works: the menu closes and focus returns to the trigger.
    fireEvent.keyDown(item, { key: 'Escape' });
    expect(queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(filters);

    // With the menu closed the shortcut works: "/" focuses search (shortcut bound).
    fireEvent.keyDown(document.body, { key: '/' });
    expect(document.activeElement).toBe(search);
  });

  it('library_renders_books_with_missing_or_invalid_dates_without_crashing', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const ipc = fakeIpc({
      library_books: async () => ({
        items: [
          { ...BOOK, id: 'n1', title: 'Tarihsiz', last_opened_at: null, added_at: '' },
          { ...BOOK, id: 'n2', title: 'Bozuk Tarih', last_opened_at: 'garbage', added_at: 'x' },
        ],
        total: 2,
      }),
    });
    const { findAllByText } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    expect((await findAllByText('Tarihsiz')).length).toBeGreaterThan(0);
    expect((await findAllByText('Bozuk Tarih')).length).toBeGreaterThan(0);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});

/**
 * Empty-library diorama and the invitation card's hearth strip.
 * jsdom knows no layout; here the DOM contract (marks, which tier it renders at) is tested;
 * pixel/geometry evidence is in smoke step 60 and the matrix rules.
 */
describe('Library — boş kütüphane sanatı (US3)', () => {
  function renderEmptyLibrary(theme: AppTheme) {
    const ipc = fakeIpc({ library_books: async () => ({ items: [], total: 0 }) });
    return render(
      <ToastProvider>
        <SlotProvider>
          <ShellSlots />
          <Library ipc={ipc} mock={false} theme={theme} navigate={vi.fn()} />
        </SlotProvider>
      </ToastProvider>,
    );
  }

  it('empty_state_shows_the_framed_diorama_pinned_at_full_layout_and_in_the_closed_drawer_when_narrow', async () => {
    setViewport(1920, 1080);
    const full = renderEmptyLibrary('smithy-night');
    const diorama = await waitFor(() => {
      const node = full.container.querySelector('.bs-lib-diorama');
      expect(node).not.toBeNull();
      return node as HTMLElement;
    });
    // Empty library at full layout: scene stays pinned on the right (open drawer, no tab/Close), framed.
    const panel = full.container.querySelector('aside.bs-drawer-panel') as HTMLElement;
    expect(panel.contains(diorama)).toBe(true);
    expect(diorama.closest('.bs-ws-frame.bs-frame')).not.toBeNull();
    expect(panel.hasAttribute('inert')).toBe(false);
    expect(full.container.querySelector('.bs-drawer')?.getAttribute('data-open')).toBe('1');
    expect(full.container.querySelector('.bs-drawer-tab')).toBeNull();
    expect(diorama.getAttribute('data-empty')).toBe('1');
    expect(diorama.getAttribute('role')).toBe('img');

    const scene = diorama.querySelector('.bs-lib-scene') as HTMLElement;
    expect(scene.getAttribute('data-scene')).toBe('empty');
    // Art marks: declared size = source scene.
    expect(scene.getAttribute('data-art-scene')).toBe('empty');
    expect(scene.getAttribute('data-art-size')).toBe('384x256');
    expect(scene.getAttribute('data-art-focus')).toMatch(/^\d(\.\d+)?,\d(\.\d+)?$/);
    expect(scene.hasAttribute('data-art-window')).toBe(false);
    full.unmount();

    setViewport(800, 600); // narrow layout: scene inside closed drawer, opened by tab
    const narrow = renderEmptyLibrary('smithy-night');
    expect((await narrow.findAllByText('Your library is empty')).length).toBeGreaterThan(0);
    expect(narrow.container.querySelector('aside.bs-drawer-panel .bs-lib-diorama')).not.toBeNull();
    expect(narrow.container.querySelector('aside.bs-drawer-panel')?.hasAttribute('inert')).toBe(
      true,
    );
    expect(narrow.container.querySelector('.bs-drawer-tab')).not.toBeNull();
  });

  it('empty_state_has_a_cat_a_drop_zone_and_no_forge_strip', async () => {
    setViewport(1280, 720);
    const { container, findByTestId } = renderEmptyLibrary('smithy-night');
    const zone = await findByTestId('lib-drop');
    expect(zone.textContent ?? '').toContain('Drop a file here');
    const art = container.querySelector('.bs-lib-invite-art') as HTMLElement;
    // Hearth strip removed (no double scene): only the 48x48 cat is declared.
    expect(art.getAttribute('data-art')).toBe('cat');
    expect(art.getAttribute('data-art-size')).toBe('48x48');
    expect(art.hasAttribute('data-art-window')).toBe(false);
    expect(container.querySelector('.bs-lib-invite-art[data-art="forge"]')).toBeNull();
    expect(container.querySelector('.bs-lib-invite .bs-lib-invite-cat')).not.toBeNull();
    // A single primary action: the "Add books" plaque.
    const add = container.querySelector('.bs-lib-invite .bs-btn-primary');
    expect(add?.textContent).toBe('Add books');
    // In an empty library no strip (plaque of the day / hint) is rendered.
    expect(container.querySelector('.bs-wk-today, .bs-lib-hint')).toBeNull();
  });
});

/**
 * A card writes only the reading data it truly knows.
 * In real mode there is no progress data; a newly added (even if opened but unread)
 * card has no "Last read" row and no empty second row reserves space.
 * For read books (mock) the row is kept.
 */
describe('Library — kart doğruluğu (US5)', () => {
  /** Renders the card in real mode; `BOOK` fields can be overridden. */
  async function renderRealCard(overrides: Partial<BookSummary>): Promise<HTMLElement> {
    const book: BookSummary = { ...BOOK, ...overrides };
    const ipc = fakeIpc({ library_books: async () => ({ items: [book], total: 1 }) });
    const { findAllByText, container } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="minimal-light" navigate={vi.fn()} />,
      ipc,
    );
    await findAllByText(book.title);
    const card = container.querySelector('.bs-bk') as HTMLElement | null;
    expect(card, 'kitap kartı çizilmedi').not.toBeNull();
    return card as HTMLElement;
  }

  it('fresh_real_card_has_no_last_read_and_no_empty_second_line', async () => {
    const card = await renderRealCard({});
    expect(card.getAttribute('data-state')).toBe('new');
    expect(card.textContent ?? '').not.toMatch(/last\s*read|son\s*okuma/i);
    expect(card.querySelector('.bs-bk-last')).toBeNull();
    expect(card.querySelector('.bs-bk-author')).toBeNull();
    // The second row (author/meta) is not rendered at all: an empty box does not reserve space.
    expect(card.querySelector('.bs-bk-meta')).toBeNull();
  });

  it('opened_but_unread_real_card_has_no_last_read', async () => {
    // The add flow stamps `last_opened_at`; there is no reading progress -> "Last read" would be a lie.
    const card = await renderRealCard({ last_opened_at: '2026-11-06T10:00:00Z' });
    expect(card.getAttribute('data-state')).toBe('new');
    expect(card.textContent ?? '').not.toMatch(/last\s*read|son\s*okuma/i);
    expect(card.querySelector('.bs-bk-last')).toBeNull();
    expect(card.querySelector('.bs-bk-meta')).toBeNull();
  });

  it('read_mock_card_keeps_last_read_line', async () => {
    const ipc = fakeIpc({});
    const { findAllByText, container } = renderWithIpc(
      <Library ipc={ipc} mock={true} theme="minimal-light" navigate={vi.fn()} />,
      ipc,
    );
    // b01 "Sefiller": progress 0.42, last opened today -> a book being read.
    await findAllByText('Sefiller');
    const card = container.querySelector('.bs-bk[data-id="b01"]') as HTMLElement | null;
    expect(card, 'okunan kitabın kartı çizilmedi').not.toBeNull();
    expect(card?.getAttribute('data-state')).toBe('reading');
    const last = card?.querySelector('.bs-bk-last') as HTMLElement | null;
    expect(last, 'okunan kitapta "Last read" satırı korunur').not.toBeNull();
    expect(last?.textContent ?? '').toMatch(/^Last read /);
  });
});

/**
 * Removal UI and Undo.
 * In real mode the card menu has "Remove" and there is NO confirmation dialog
 * (undoable): `book_remove` -> toast + [Undo] -> `book_restore`.
 * A removed book clears the `bs.lastBook` mark; the "Continue reading" card
 * (mock) does not show that book; focus goes to the next card (the previous if it was the last).
 */
describe('Library — kaldırma ve geri al (UD3)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    // jsdom does not implement `<dialog>`'s modal API; so the mock confirm dialog can open.
    HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement): void {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement): void {
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    };
  });

  function removableIpc(books: BookSummary[]) {
    return fakeIpc({
      library_books: async () => ({ items: books, total: books.length }),
      book_remove: async ({ bookId }) => ({
        book_id: bookId,
        removed_from_status: 'ok',
        already_removed: false,
      }),
      book_restore: async () => null,
    });
  }

  type GetByRole = ReturnType<typeof renderWithIpc>['getByRole'];

  /** Picks "Remove from library" from the card menu (no confirmation dialog in real mode). */
  function pickRemove(title: string, getByRole: GetByRole): void {
    fireEvent.click(getByRole('button', { name: `More actions for ${title}` }));
    fireEvent.click(getByRole('menuitem', { name: 'Remove from library' }));
  }

  it('card_menu_has_remove_in_real_mode', async () => {
    const ipc = removableIpc([BOOK]);
    const { findAllByText, getByRole } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    await findAllByText(BOOK.title);
    fireEvent.click(getByRole('button', { name: `More actions for ${BOOK.title}` }));
    expect(getByRole('menuitem', { name: 'Remove from library' })).toBeTruthy();
  });

  it('remove_calls_ipc_and_hides_card', async () => {
    const ipc = removableIpc([BOOK]);
    const { findAllByText, getByRole, queryAllByText, queryByText } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    await findAllByText(BOOK.title);

    pickRemove(BOOK.title, getByRole);

    await waitFor(() => {
      expect(ipc.calls.book_remove).toBe(1);
    });
    await waitFor(() => {
      expect(queryAllByText(BOOK.title)).toHaveLength(0);
    });
    // The old "comes in the next update" toast is gone; there is a removal notice.
    expect(queryByText(/next update/i)).toBeNull();
    expect(queryByText(/removed from the library/)).not.toBeNull();
  });

  it('undo_calls_restore_and_card_returns', async () => {
    const ipc = removableIpc([BOOK]);
    const { findAllByText, findByRole, getByRole, queryAllByText } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    await findAllByText(BOOK.title);
    pickRemove(BOOK.title, getByRole);
    await waitFor(() => {
      expect(queryAllByText(BOOK.title)).toHaveLength(0);
    });

    fireEvent.click(await findByRole('button', { name: 'Undo' }));

    await waitFor(() => {
      expect(ipc.calls.book_restore).toBe(1);
    });
    expect((await findAllByText(BOOK.title)).length).toBeGreaterThan(0);
  });

  it('remove_clears_last_book_pointer', async () => {
    window.localStorage.setItem('bs.lastBook', 'b1');
    const ipc = removableIpc([BOOK]);
    const { findAllByText, getByRole } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    await findAllByText(BOOK.title);

    pickRemove(BOOK.title, getByRole);

    await waitFor(() => {
      expect(window.localStorage.getItem('bs.lastBook')).toBeNull();
    });
  });

  it('continue_card_never_shows_removed_book', async () => {
    const ipc = fakeIpc({});
    const { findAllByText, getByRole, container } = renderWithIpc(
      <Library ipc={ipc} mock={true} theme="minimal-light" navigate={vi.fn()} />,
      ipc,
    );
    await findAllByText('Sefiller');
    const resumeTitle = (): string | null =>
      container.querySelector('.bs-lr-title')?.textContent ?? null;
    expect(resumeTitle(), 'başlangıçta "Okumaya devam" Sefiller').toBe('Sefiller');

    // No confirmation dialog in mock mode either: menu -> removes directly, the toast carries [Undo].
    pickRemove('Sefiller', getByRole);
    expect(document.querySelector('dialog[open]')).toBeNull();

    await waitFor(() => {
      expect(resumeTitle()).not.toBe('Sefiller');
    });
    expect(resumeTitle(), 'kart başka bir kitaba geçer, boş kalmaz').not.toBeNull();
  });

  it('remove_focus_moves_to_next_card', async () => {
    const books: BookSummary[] = [
      { ...BOOK, id: 'b1', title: 'Alpha' },
      { ...BOOK, id: 'b2', title: 'Beta' },
      { ...BOOK, id: 'b3', title: 'Gamma' },
    ];
    const ipc = removableIpc(books);
    const { findAllByText, getByRole, container } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    await findAllByText('Alpha');

    pickRemove('Alpha', getByRole);

    await waitFor(() => {
      const next = container.querySelector<HTMLElement>('.bs-bk[data-id="b2"] .bs-bk-link');
      expect(next).not.toBeNull();
      expect(document.activeElement).toBe(next);
    });
    const next = container.querySelector<HTMLElement>('.bs-bk[data-id="b2"] .bs-bk-link');
    expect(next?.tabIndex).toBe(0);
  });
});

/**
 * A PDF missing author/page count is read via the engine without opening the book,
 * `book_update_metadata` is written and the card updates by itself.
 */
describe('Library — arka plan üst verisi (P2.2)', () => {
  it('reads_missing_metadata_and_updates_the_card_without_opening_the_reader', async () => {
    const close = vi.fn(async () => undefined);
    const updated: BookSummary = { ...BOOK, author: 'Mira Aksoy', page_count: 321 };
    const ipc = fakeIpc({
      library_books: async () => ({ items: [BOOK], total: 1 }),
      book_update_metadata: async () => updated,
    });
    const openMetadata = vi.fn(async () => ({
      readMetadata: async () => ({ title: null, author: 'Mira Aksoy', pageCount: 321 }),
      close,
    }));
    const navigate = vi.fn();
    const { findAllByText } = renderWithIpc(
      <Library
        ipc={ipc}
        mock={false}
        theme="smithy-day"
        navigate={navigate}
        openMetadata={openMetadata}
      />,
      ipc,
    );

    await findAllByText(BOOK.title);
    expect(await findAllByText('Mira Aksoy')).toBeTruthy();
    expect(ipc.calls.book_update_metadata).toBe(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('successful_add_refreshes_the_library_without_opening_the_reader', async () => {
    let added = false;
    const base = fakeIpc({
      library_books: async () => (added ? { items: [BOOK], total: 1 } : { items: [], total: 0 }),
      open_picked_path: async () => {
        added = true;
        return BOOK;
      },
    });
    const ipc = { ...base, pickBookFile: async () => 'C:\\books\\sessiz.pdf' };
    const navigate = vi.fn();
    const { findAllByText, getAllByRole } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={navigate} />,
      ipc,
    );

    await findAllByText('Your library is empty');
    fireEvent.click(getAllByRole('button', { name: 'Add books' })[0] as HTMLElement);

    expect(await findAllByText(BOOK.title)).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
    expect(base.calls.library_books).toBe(2);
  });

  it('skips_books_whose_file_is_missing', async () => {
    const ipc = fakeIpc({
      library_books: async () => ({ items: [{ ...BOOK, missing: true }], total: 1 }),
    });
    const openMetadata = vi.fn(async () => ({
      readMetadata: async () => ({ title: null, author: 'Mira Aksoy', pageCount: 321 }),
      close: async () => undefined,
    }));
    const { findAllByText } = renderWithIpc(
      <Library
        ipc={ipc}
        mock={false}
        theme="smithy-day"
        navigate={vi.fn()}
        openMetadata={openMetadata}
      />,
      ipc,
    );

    await findAllByText(BOOK.title);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(openMetadata).not.toHaveBeenCalled();
    expect(ipc.calls.book_update_metadata ?? 0).toBe(0);
  });
});

describe('Library: Atölye mührü ve günün plaketi (ADR-046)', () => {
  const FINISHED: BookSummary = { ...BOOK, id: 'b2', title: 'Bitmiş Kitap', progress: 1 };
  const READING: BookSummary = { ...BOOK, id: 'b3', title: 'Okunan Kitap', progress: 0.4 };

  function workshopIpc(enabled: boolean, firstOpen: boolean) {
    return fakeIpc({
      library_books: async () => ({ items: [FINISHED, READING], total: 2 }),
      workshop_state: async () => ({
        enabled,
        greeting: 'welcome',
        first_open_today: firstOpen,
        rank: 'journeyman',
        rank_level: 1,
        items: [],
        quote: null,
        forged: [],
      }),
    });
  }

  it('stamps_only_finished_books_and_shows_the_plaque_when_workshop_life_is_on', async () => {
    const ipc = workshopIpc(true, true);
    const { findAllByText, container } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    await findAllByText(FINISHED.title);
    await waitFor(() => expect(container.querySelectorAll('.bs-bk-stamp')).toHaveLength(1));
    const stamped = container.querySelector('.bs-bk-stamp')?.closest('.bs-bk');
    expect(stamped?.getAttribute('data-id')).toBe('b2');
    expect(stamped?.querySelector('.bs-bk-stamp')?.getAttribute('aria-hidden')).toBe('true');
    expect(container.querySelector('.bs-wk-today')).not.toBeNull();
  });

  it('draws_no_stamp_and_no_plaque_when_workshop_life_is_off', async () => {
    const ipc = workshopIpc(false, true);
    const { findAllByText, container } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    await findAllByText(FINISHED.title);
    await waitFor(() => expect(ipc.calls.workshop_state).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.querySelector('.bs-bk-stamp')).toBeNull();
    expect(container.querySelector('.bs-wk-today')).toBeNull();
  });

  it('shows_no_plaque_after_the_first_open_of_the_day_but_keeps_the_stamps', async () => {
    const ipc = workshopIpc(true, false);
    const { findAllByText, container } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    await findAllByText(FINISHED.title);
    await waitFor(() => expect(container.querySelectorAll('.bs-bk-stamp')).toHaveLength(1));
    expect(container.querySelector('.bs-wk-today')).toBeNull();
  });

  it('a_failing_workshop_command_never_breaks_the_library', async () => {
    const ipc = fakeIpc({ library_books: async () => ({ items: [FINISHED], total: 1 }) });
    const { findAllByText, container } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    expect((await findAllByText(FINISHED.title)).length).toBeGreaterThan(0);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.querySelector('.bs-bk-stamp')).toBeNull();
  });
});

/**
 * First 60 seconds: "Resume" card (only a book with progress), drag-and-drop,
 * first-book hint strip, undo window.
 */
describe('Library: Devam et kartı (gerçek mod, ADR-047)', () => {
  const READING: BookSummary = {
    ...BOOK,
    id: 'r1',
    title: 'Yarım Kalan',
    format: 'pdf',
    page_count: 100,
    current_page: 40,
    progress: 0.4,
    last_opened_at: '2026-11-10T10:00:00Z',
  };

  async function renderReal(items: BookSummary[], theme: AppTheme = 'minimal-light') {
    const ipc = fakeIpc({ library_books: async () => ({ items, total: items.length }) });
    const navigate = vi.fn();
    const view = renderWithIpc(
      <Library ipc={ipc} mock={false} theme={theme} navigate={navigate} />,
      ipc,
    );
    await view.findAllByText(items[0]?.title ?? '');
    return { ...view, navigate };
  }

  it('shows_the_most_recently_opened_book_with_progress_and_opens_it_in_one_click', async () => {
    const older: BookSummary = {
      ...READING,
      id: 'r0',
      title: 'Eski Okuma',
      last_opened_at: '2026-11-01T10:00:00Z',
    };
    const { container, getByRole, navigate } = await renderReal([older, READING]);
    expect(container.querySelector('.bs-lr-title')?.textContent).toBe('Yarım Kalan');
    expect(container.querySelector('.bs-lr-meta')?.textContent).toBe('Page 40 of 100 · 40%');
    // No quote card in real mode (no data).
    expect(container.querySelector('.bs-lib-quote')).toBeNull();
    fireEvent.click(getByRole('link', { name: 'Continue' }));
    expect(navigate).toHaveBeenCalledWith('reader', { book: 'r1', mock: null });
  });

  it('draws_no_card_when_no_book_has_progress_is_finished_or_is_missing', async () => {
    const never: BookSummary = { ...BOOK, id: 'n1', title: 'Hiç Açılmadı' };
    const noProgress: BookSummary = {
      ...BOOK,
      id: 'n2',
      title: 'Açıldı',
      last_opened_at: '2026-11-10T10:00:00Z',
    };
    const zero: BookSummary = { ...noProgress, id: 'n3', title: 'Sıfır', progress: 0 };
    const done: BookSummary = { ...READING, id: 'n4', title: 'Bitti', progress: 1 };
    const gone: BookSummary = { ...READING, id: 'n5', title: 'Kayıp', missing: true };
    const { container } = await renderReal([never, noProgress, zero, done, gone]);
    expect(container.querySelector('.bs-lib-resume')).toBeNull();
    expect(container.querySelector('.bs-lib-home')).toBeNull();
  });

  it('falls_back_to_the_percent_when_the_page_count_is_unknown', async () => {
    const { container } = await renderReal([{ ...READING, page_count: null }]);
    expect(container.querySelector('.bs-lr-meta')?.textContent).toBe('40% read');
  });

  it('keeps_the_resume_card_as_the_main_column_band_in_smithy_and_not_in_the_drawer', async () => {
    setViewport(1920, 1080);
    const ipc = fakeIpc({ library_books: async () => ({ items: [READING], total: 1 }) });
    const view = render(
      <ToastProvider>
        <SlotProvider>
          <ShellSlots />
          <Library ipc={ipc} mock={false} theme="smithy-night" navigate={vi.fn()} />
        </SlotProvider>
      </ToastProvider>,
    );
    await view.findAllByText('Yarım Kalan');
    expect(view.container.querySelector('.bs-lib-home .bs-lib-resume')).not.toBeNull();
    expect(view.container.querySelector('aside.bs-drawer-panel .bs-lib-resume')).toBeNull();
  });
});

describe('Library: sürükle-bırak ile ekleme (ADR-047)', () => {
  type Listener = (payload: unknown) => void;

  function droppable(extra: Parameters<typeof fakeIpc>[0] = {}) {
    const listeners = new Map<string, Listener>();
    const base = fakeIpc({ library_books: async () => ({ items: [], total: 0 }), ...extra });
    const ipc: typeof base = {
      ...base,
      async on(event, callback) {
        listeners.set(event, callback);
        return () => {
          listeners.delete(event);
        };
      },
    };
    const emit = async (event: string, payload: unknown): Promise<void> => {
      await act(async () => {
        listeners.get(event)?.(payload);
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    };
    return { ipc, emit, listeners };
  }

  async function renderDrop(ipc: ReturnType<typeof droppable>['ipc']) {
    const view = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="minimal-light" navigate={vi.fn()} />,
      ipc,
    );
    await view.findByTestId('lib-drop');
    return view;
  }

  it('shows_the_veil_while_dragging_and_hides_it_on_leave', async () => {
    const { ipc, emit } = droppable();
    await renderDrop(ipc);
    const list = document.getElementById('bs-lib-list');
    // The overlay is fixed to the window (portal): searched in the document; while the veil is up the empty state beneath is hidden.
    expect(document.querySelector('.bs-lib-dropveil')).toBeNull();
    expect(list?.getAttribute('aria-hidden')).toBeNull();
    await emit('tauri://drag-enter', { paths: ['C:/x/a.pdf'], position: { x: 1, y: 1 } });
    expect(document.querySelector('.bs-lib-dropveil')?.textContent).toContain(
      'Drop to add to your library',
    );
    expect(list?.getAttribute('aria-hidden')).toBe('true');
    await emit('tauri://drag-leave', null);
    expect(document.querySelector('.bs-lib-dropveil')).toBeNull();
    expect(list?.getAttribute('aria-hidden')).toBeNull();
  });

  it('adds_dropped_files_from_the_rust_drop_event_and_reloads', async () => {
    const { ipc, emit } = droppable({});
    const { findByText } = await renderDrop(ipc);
    // Raw paths are not processed in the renderer; the result comes from the Rust event.
    await emit('tauri://drag-drop', { paths: ['C:\\k\\a.pdf', 'C:\\k\\b.epub'], position: {} });
    await emit('booksmith://drop-imported', {
      added: [
        { ...BOOK, id: 'd1', title: 'Bırakılan 1' },
        { ...BOOK, id: 'd2', title: 'Bırakılan 2' },
      ],
      failed: 0,
      unsupported: 0,
    });
    expect(await findByText('2 books added to your library.')).toBeTruthy();
    expect(ipc.calls.library_books).toBe(2);
    expect(ipc.calls.open_picked_path ?? 0).toBe(0);
  });

  it('tells_the_user_calmly_when_only_unsupported_files_are_dropped', async () => {
    const { ipc, emit } = droppable({});
    const { findByText } = await renderDrop(ipc);
    await emit('booksmith://drop-imported', { added: [], failed: 0, unsupported: 1 });
    expect(
      await findByText(
        /That kind of file can.t be added\. Drop PDF, EPUB, CBZ, CBR, TXT, MD,? and DOCX files/,
      ),
    ).toBeTruthy();
    // Nothing was added so the library is not reloaded.
    expect(ipc.calls.library_books).toBe(1);
  });

  it('reports_a_mixed_drop_from_the_rust_result', async () => {
    const { ipc, emit } = droppable({});
    const { findByText } = await renderDrop(ipc);
    await emit('booksmith://drop-imported', {
      added: [{ ...BOOK, id: 'ok1', title: 'Tamam' }],
      failed: 1,
      unsupported: 1,
    });
    expect(await findByText('1 added; 2 could not be added.')).toBeTruthy();
  });

  it('ignores_malformed_payloads_and_empty_drops', async () => {
    const { ipc, emit } = droppable({});
    await renderDrop(ipc);
    await emit('tauri://drag-drop', null);
    await emit('tauri://drag-drop', { paths: [] });
    await emit('tauri://drag-drop', { paths: [42, ''] });
    expect(ipc.calls.open_picked_path ?? 0).toBe(0);
  });

  it('unsubscribes_when_the_screen_closes', async () => {
    const { ipc, emit, listeners } = droppable();
    const view = await renderDrop(ipc);
    expect(listeners.size).toBe(4);
    view.unmount();
    expect(listeners.size).toBe(0);
    await emit('tauri://drag-drop', { paths: ['C:\\k\\a.pdf'] });
    expect(ipc.calls.open_picked_path ?? 0).toBe(0);
  });
});

describe('Library: ilk kitap ipucu şeridi (ADR-047)', () => {
  function hintIpc(stored: boolean, extra: Parameters<typeof fakeIpc>[0] = {}) {
    return fakeIpc({
      library_books: async () => ({ items: [BOOK], total: 1 }),
      setting_get: async () =>
        stored ? { key: 'library.hint.done', value_json: 'true', updated_at: 'x' } : null,
      setting_set: async ({ key, valueJson }) => ({ key, value_json: valueJson, updated_at: 'x' }),
      workshop_state: async () => ({
        enabled: true,
        greeting: 'welcome',
        first_open_today: true,
        rank: 'journeyman',
        rank_level: 1,
        items: [],
        quote: null,
        forged: [],
      }),
      ...extra,
    });
  }

  it('shows_once_has_three_sentences_and_wins_over_the_daily_plaque', async () => {
    const ipc = hintIpc(false);
    const { findByText, container, getByRole } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    expect(
      await findByText(
        'Click a book to open it. Select text to highlight it. Your place is saved automatically.',
      ),
    ).toBeTruthy();
    // Even if the plaque is ready the two do not appear together: the hint has priority.
    await waitFor(() => expect(ipc.calls.workshop_state ?? 0).toBeGreaterThan(0));
    expect(container.querySelector('.bs-wk-today')).toBeNull();
    // No counter/progress/streak: only text and "Got it".
    expect(container.querySelector('.bs-lib-hint [role="progressbar"]')).toBeNull();
    fireEvent.click(getByRole('button', { name: 'Got it' }));
    await waitFor(() => expect(ipc.calls.setting_set).toBe(1));
    expect(container.querySelector('.bs-lib-hint')).toBeNull();
    // When closed it is replaced by the plaque of the day.
    await waitFor(() => expect(container.querySelector('.bs-wk-today')).not.toBeNull());
  });

  it('does_not_show_when_the_setting_exists_and_survives_a_settings_failure', async () => {
    const done = hintIpc(true);
    const first = renderWithIpc(
      <Library ipc={done} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      done,
    );
    await first.findAllByText(BOOK.title);
    // Two settings are read: first-book hint and side drawer state.
    await waitFor(() => expect(done.calls.setting_get).toBe(2));
    expect(first.container.querySelector('.bs-lib-hint')).toBeNull();
    first.unmount();

    const failing = hintIpc(false, {
      setting_get: async () => {
        throw new Error('db');
      },
    });
    const second = renderWithIpc(
      <Library ipc={failing} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      failing,
    );
    await second.findAllByText(BOOK.title);
    await waitFor(() => expect(failing.calls.setting_get).toBe(2));
    expect(second.container.querySelector('.bs-lib-hint')).toBeNull();
  });

  it('is_marked_done_when_the_first_book_is_opened', async () => {
    const ipc = hintIpc(false);
    const { findByText, findByRole } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    await findByText(/Click a book to open it/);
    // Waiting findByRole instead of a synchronous getByRole: stays within the time budget while the accessibility tree builds under load.
    fireEvent.click(await findByRole('link', { name: new RegExp(BOOK.title) }));
    await waitFor(() => expect(ipc.calls.setting_set).toBe(1));
  });
});

describe('Library: Geri al süresi (ADR-041, ADR-047)', () => {
  const REMOVABLE: BookSummary = { ...BOOK, id: 'u1', title: 'Geri Gelecek' };

  function undoIpc() {
    return fakeIpc({
      library_books: async () => ({ items: [REMOVABLE], total: 1 }),
      book_remove: async ({ bookId }) => ({
        book_id: bookId,
        removed_from_status: 'ok',
        already_removed: false,
      }),
      book_restore: async () => null,
    });
  }

  async function removeIt() {
    const ipc = undoIpc();
    const view = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    await view.findAllByText(REMOVABLE.title);
    fireEvent.click(view.getByRole('button', { name: `More actions for ${REMOVABLE.title}` }));
    fireEvent.click(view.getByRole('menuitem', { name: 'Remove from library' }));
    await waitFor(() => expect(view.queryAllByText(REMOVABLE.title)).toHaveLength(0));
    return { ipc, ...view };
  }

  it('keeps_the_undo_toast_at_least_eight_seconds_and_pauses_while_focused', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true });
    try {
      const { getByRole, queryByRole } = await removeIt();
      expect(getByRole('button', { name: 'Undo' })).toBeTruthy();
      // Still there after 7.5 s: duration is at least 8 s.
      await act(async () => {
        vi.advanceTimersByTime(7500);
      });
      expect(queryByRole('button', { name: 'Undo' })).not.toBeNull();
      // If it takes focus the timer stops: it stays even after 30 s.
      await act(async () => {
        getByRole('button', { name: 'Undo' }).focus();
        vi.advanceTimersByTime(30_000);
      });
      expect(queryByRole('button', { name: 'Undo' })).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('expires_after_eight_seconds_and_leaves_the_book_removed_without_calling_restore', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true });
    try {
      const { ipc, queryByRole, queryAllByText } = await removeIt();
      await act(async () => {
        vi.advanceTimersByTime(8100);
      });
      expect(queryByRole('button', { name: 'Undo' })).toBeNull();
      expect(ipc.calls.book_restore ?? 0).toBe(0);
      expect(queryAllByText(REMOVABLE.title)).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * "Edit details". Title/author/series change only in the database
 * (`book_details_*`); the card and search refresh with the new title; an empty title is blocked.
 */
describe('Library — ayrıntıları düzenle (P-F)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement): void {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement): void {
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    };
  });

  function detailsIpc(books: BookSummary[], edited = false) {
    const sets: { title: string; author: string | null; series: string | null }[] = [];
    const ipc = fakeIpc({
      library_books: async () => ({ items: books, total: books.length }),
      book_details_get: async ({ bookId }) => ({
        id: bookId,
        title: BOOK.title,
        author: null,
        series: null,
        file_name: 'sessiz-kitap.pdf',
        edited,
        original_title: edited ? 'Dosyadaki Başlık' : BOOK.title,
        original_author: null,
        original_series: null,
      }),
      book_details_set: async ({ bookId, title, author, series }) => {
        sets.push({ title, author, series });
        return {
          id: bookId,
          title: title.trim(),
          author,
          series,
          file_name: 'sessiz-kitap.pdf',
          edited: true,
          original_title: BOOK.title,
          original_author: null,
          original_series: null,
        };
      },
      book_details_reset: async ({ bookId }) => ({
        id: bookId,
        title: 'Dosyadaki Başlık',
        author: null,
        series: null,
        file_name: 'sessiz-kitap.pdf',
        edited: false,
        original_title: 'Dosyadaki Başlık',
        original_author: null,
        original_series: null,
      }),
    });
    return { ipc, sets };
  }

  it('menü "Edit details" açar; kaydedince kart ve arama yeni başlığı bulur', async () => {
    const { ipc, sets } = detailsIpc([BOOK]);
    const { findAllByText, findByRole, getByRole, queryAllByText, findByText } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    await findAllByText(BOOK.title);

    fireEvent.click(getByRole('button', { name: `More actions for ${BOOK.title}` }));
    fireEvent.click(getByRole('menuitem', { name: 'Edit details' }));
    const dialog = await findByRole('dialog', { name: 'Edit details' });
    const title = dialog.querySelector('input[name="title"]') as HTMLInputElement;
    await waitFor(() => expect(title.value).toBe(BOOK.title));

    // Save: disabled when unchanged; an empty title is blocked and the reason is written.
    const save = (): HTMLButtonElement =>
      Array.from(dialog.querySelectorAll('button')).find(
        (button) => button.textContent === 'Save',
      ) as HTMLButtonElement;
    expect(save().disabled).toBe(true);
    fireEvent.change(title, { target: { value: '   ' } });
    expect(save().disabled).toBe(true);
    expect(dialog.textContent).toContain('The title can’t be empty.');

    fireEvent.change(title, { target: { value: 'Yeni Başlık' } });
    fireEvent.change(dialog.querySelector('input[name="author"]') as HTMLInputElement, {
      target: { value: 'Orhan Pamuk' },
    });
    fireEvent.change(dialog.querySelector('input[name="series"]') as HTMLInputElement, {
      target: { value: 'Seri A' },
    });
    expect(save().disabled).toBe(false);
    fireEvent.click(save());

    await waitFor(() => expect(sets).toHaveLength(1));
    expect(sets[0]).toEqual({ title: 'Yeni Başlık', author: 'Orhan Pamuk', series: 'Seri A' });
    expect(await findByText('Saved “Yeni Başlık”.')).toBeTruthy();
    expect(queryAllByText(BOOK.title)).toHaveLength(0);
    expect((await findAllByText('Yeni Başlık')).length).toBeGreaterThan(0);
  });

  it('düzenlenmiş kitapta "Back to file info" özgün bilgiye döndürür', async () => {
    const { ipc } = detailsIpc([BOOK], true);
    const { findAllByText, findByRole, getByRole, findByText } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    await findAllByText(BOOK.title);
    fireEvent.click(getByRole('button', { name: `More actions for ${BOOK.title}` }));
    fireEvent.click(getByRole('menuitem', { name: 'Edit details' }));
    const dialog = await findByRole('dialog', { name: 'Edit details' });
    await findByText('From the file: Dosyadaki Başlık');
    const reset = Array.from(dialog.querySelectorAll('button')).find(
      (button) => button.textContent === 'Back to file info',
    ) as HTMLButtonElement;
    fireEvent.click(reset);
    await waitFor(() => expect(ipc.calls.book_details_reset).toBe(1));
    expect((await findAllByText('Dosyadaki Başlık')).length).toBeGreaterThan(0);
  });

  it('düzenlenmemiş kitapta sıfırlama düğmesi yoktur', async () => {
    const { ipc } = detailsIpc([BOOK], false);
    const { findAllByText, findByRole, getByRole } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    await findAllByText(BOOK.title);
    fireEvent.click(getByRole('button', { name: `More actions for ${BOOK.title}` }));
    fireEvent.click(getByRole('menuitem', { name: 'Edit details' }));
    const dialog = await findByRole('dialog', { name: 'Edit details' });
    await waitFor(() => expect(dialog.querySelector('input[name="title"]')).not.toBeNull());
    expect(
      Array.from(dialog.querySelectorAll('button')).some(
        (button) => button.textContent === 'Back to file info',
      ),
    ).toBe(false);
  });
});

describe('Library: bilgi bandı politikası (denetim A2)', () => {
  const READING_NOW: BookSummary = {
    ...BOOK,
    id: 'r1',
    title: 'Yarım Kalan',
    page_count: 100,
    current_page: 40,
    progress: 0.4,
    last_opened_at: '2026-11-10T10:00:00Z',
  };
  const UNREAD: BookSummary = { ...BOOK, id: 'n1', title: 'Hiç Açılmadı' };

  function bandIpc(items: BookSummary[], hintDone: boolean) {
    return fakeIpc({
      library_books: async () => ({ items, total: items.length }),
      setting_get: async () =>
        hintDone ? { key: 'library.hint.done', value_json: 'true', updated_at: 'x' } : null,
      setting_set: async ({ key, valueJson }) => ({ key, value_json: valueJson, updated_at: 'x' }),
      workshop_state: async () => ({
        enabled: true,
        greeting: 'welcome',
        first_open_today: true,
        rank: 'master',
        rank_level: 3,
        items: [],
        quote: null,
        forged: [],
      }),
    });
  }

  /** Info bands visible in the main column (the card in the right column is not a band). */
  const bandsIn = (container: HTMLElement): string[] =>
    ['.bs-lib-hint', '.bs-lib-home', '.bs-wk-today'].filter(
      (selector) => container.querySelector(selector) !== null,
    );

  function renderBand(ipc: ReturnType<typeof bandIpc>, theme: AppTheme) {
    return render(
      <ToastProvider>
        <SlotProvider>
          <ShellSlots />
          <Library ipc={ipc} mock={false} theme={theme} navigate={vi.fn()} />
        </SlotProvider>
      </ToastProvider>,
    );
  }

  it('narrow_layout_shows_only_the_resume_strip_when_a_resume_book_exists', async () => {
    setViewport(1280, 720); // 640x360 art pixels: narrow/mid layout, no right column
    const ipc = bandIpc([READING_NOW], true);
    const { container, findAllByText } = renderBand(ipc, 'smithy-day');
    await findAllByText('Yarım Kalan');
    await waitFor(() => expect(ipc.calls.workshop_state).toBe(1));
    await waitFor(() =>
      expect(container.querySelector('.bs-lib-home .bs-lib-resume')).not.toBeNull(),
    );
    // Even if the plaque of the day is ready, "Continue reading" takes priority: a single band.
    expect(bandsIn(container)).toEqual(['.bs-lib-home']);
  });

  it('narrow_layout_falls_back_to_the_plaque_when_there_is_no_resume_book', async () => {
    setViewport(1280, 720);
    const ipc = bandIpc([UNREAD], true);
    const { container, findAllByText } = renderBand(ipc, 'smithy-day');
    await findAllByText('Hiç Açılmadı');
    await waitFor(() => expect(container.querySelector('.bs-wk-today')).not.toBeNull());
    expect(bandsIn(container)).toEqual(['.bs-wk-today']);
  });

  it('the_hint_wins_over_the_resume_strip_and_the_plaque_then_hands_over_to_the_resume_strip', async () => {
    setViewport(1280, 720);
    const ipc = bandIpc([READING_NOW], false);
    const { container, findByText, getByRole } = renderBand(ipc, 'smithy-day');
    await findByText(/Click a book to open it/);
    await waitFor(() => expect(ipc.calls.workshop_state).toBe(1));
    expect(bandsIn(container)).toEqual(['.bs-lib-hint']);
    fireEvent.click(getByRole('button', { name: 'Got it' }));
    await waitFor(() => expect(bandsIn(container)).toEqual(['.bs-lib-home']));
  });

  it('draws_no_band_until_the_hint_setting_is_known_so_the_shelf_does_not_jump', async () => {
    setViewport(1280, 720);
    // setting_get is called for two keys (hint + side drawer): wait until all resolve.
    const pending: Array<(value: null) => void> = [];
    const release = (value: null): void => pending.forEach((resolve) => resolve(value));
    const ipc = fakeIpc({
      library_books: async () => ({ items: [READING_NOW], total: 1 }),
      setting_get: () => new Promise((resolve) => pending.push(resolve)),
      workshop_state: async () => ({
        enabled: true,
        greeting: 'welcome',
        first_open_today: true,
        rank: 'smith',
        rank_level: 2,
        items: [],
        quote: null,
        forged: [],
      }),
    });
    const { container, findAllByText } = renderBand(
      ipc as ReturnType<typeof bandIpc>,
      'smithy-day',
    );
    await findAllByText('Yarım Kalan');
    await waitFor(() => expect(ipc.calls.workshop_state).toBe(1));
    expect(bandsIn(container)).toEqual([]);
    release(null);
    await waitFor(() => expect(bandsIn(container)).toEqual(['.bs-lib-hint']));
  });

  it('wide_smithy_shows_the_resume_strip_as_the_single_band_like_the_laptop', async () => {
    setViewport(1920, 1080);
    const ipc = bandIpc([READING_NOW], true);
    const { container, findAllByText } = renderBand(ipc, 'smithy-night');
    await findAllByText('Yarım Kalan');
    await waitFor(() => expect(ipc.calls.workshop_state).toBe(1));
    await waitFor(() =>
      expect(container.querySelector('.bs-lib-home .bs-lib-resume')).not.toBeNull(),
    );
    expect(container.querySelector('.bs-lib-home .bs-lib-resume')).not.toBeNull();
    expect(container.querySelector('aside.bs-drawer-panel .bs-lib-resume')).toBeNull();
    expect(bandsIn(container)).toEqual(['.bs-lib-home']);
  });

  it('minimal_theme_uses_the_same_single_band_rule', async () => {
    setViewport(1920, 1080); // In Sade there is no right column at all
    const ipc = bandIpc([READING_NOW], true);
    const { container, findAllByText } = renderBand(ipc, 'minimal-light');
    await findAllByText('Yarım Kalan');
    await waitFor(() =>
      expect(container.querySelector('.bs-lib-home .bs-lib-resume')).not.toBeNull(),
    );
    expect(bandsIn(container)).toEqual(['.bs-lib-home']);
  });

  it('the_plaque_greets_without_a_rank_title_in_both_languages', async () => {
    setViewport(1280, 720);
    const ipc = bandIpc([UNREAD], true);
    const { container, findAllByText } = renderBand(ipc, 'smithy-day');
    await findAllByText('Hiç Açılmadı');
    await waitFor(() => expect(container.querySelector('.bs-wk-today')).not.toBeNull());
    const text = container.querySelector('.bs-wk-today-t')?.textContent ?? '';
    expect(text).toBe('Welcome to your workshop.');
    expect(text).not.toMatch(/Master|Smith|Journeyman|Striker/);
  });

  it('a_missing_book_card_keeps_title_relink_and_an_accessible_missing_state', async () => {
    setViewport(1280, 720);
    const gone: BookSummary = { ...BOOK, id: 'g1', title: 'Kayıp Kitap', missing: true };
    const ipc = bandIpc([gone], true);
    const { container, findAllByText, getByRole } = renderBand(ipc, 'smithy-day');
    await findAllByText('Kayıp Kitap');
    const card = container.querySelector('.bs-bk[data-missing]') as HTMLElement;
    expect(card.querySelector('.bs-bk-title')?.textContent).toBe('Kayıp Kitap');
    expect(card.querySelector('button.bs-bk-relink')?.textContent).toBe('Relink');
    // The warning badge is on the cover, the status in the card's accessible name; the second warning in the credits is hidden with CSS only.
    expect(card.querySelector('.bs-bk-cover .bs-bk-warn')).not.toBeNull();
    expect(getByRole('link', { name: /File not found/ })).toBeTruthy();
  });
});

/** Side drawer (Smithy, all window sizes): "Also reading" list, tab, focus, Esc and persistence. */
describe('Library: side drawer and Also reading', () => {
  const reading = (id: string, day: number, progress: number): BookSummary => ({
    ...BOOK,
    id,
    title: `Okuma ${id}`,
    page_count: 100,
    current_page: Math.round(progress * 100),
    progress,
    last_opened_at: `2026-11-${String(day).padStart(2, '0')}T10:00:00Z`,
  });

  function renderDrawer(
    items: BookSummary[],
    extra: Parameters<typeof fakeIpc>[0] = {},
    theme: AppTheme = 'smithy-night',
  ) {
    setViewport(1536, 864);
    const navigate = vi.fn();
    const ipc = fakeIpc({
      library_books: async () => ({ items, total: items.length }),
      // Hint strip already dismissed: main column shows the resume band; drawer setting absent = closed.
      setting_get: async ({ key }) =>
        key === 'library.hint.done' ? { key, value_json: 'true', updated_at: 'x' } : null,
      setting_set: async ({ key, valueJson }) => ({
        key,
        value_json: valueJson,
        updated_at: 'x',
      }),
      ...extra,
    });
    const view = render(
      <ToastProvider>
        <SlotProvider>
          <ShellSlots />
          <Library ipc={ipc} mock={false} theme={theme} navigate={navigate} />
        </SlotProvider>
      </ToastProvider>,
    );
    return { ...view, ipc, navigate };
  }

  it('lists_the_other_unfinished_books_under_the_main_card_and_opens_one_on_click', async () => {
    const { container, findAllByText, navigate } = renderDrawer([
      reading('a', 20, 0.5),
      reading('b', 18, 0.2),
      reading('c', 16, 0.7),
      reading('d', 14, 0.1),
      reading('e', 12, 0.1),
    ]);
    await findAllByText('Okuma a');
    const panel = container.querySelector('aside.bs-drawer-panel') as HTMLElement;
    // "Continue reading" stays as a band in the main view; the drawer holds only the scene + Also reading.
    expect(container.querySelector('.bs-lib-home .bs-lr-title')?.textContent).toBe('Okuma a');
    expect(panel.querySelector('.bs-lib-resume')).toBeNull();
    const titles = [...panel.querySelectorAll('.bs-lib-also .bs-la-title')].map(
      (node) => node.textContent,
    );
    expect(titles).toEqual(['Okuma b', 'Okuma c', 'Okuma d']);
    fireEvent.click(within(panel).getByRole('link', { name: /Continue Okuma c/ }));
    expect(navigate).toHaveBeenCalledWith('reader', { book: 'c', mock: null });
  });

  it('hides_the_section_when_no_other_book_is_in_progress', async () => {
    const { container, findAllByText } = renderDrawer([reading('a', 20, 0.5)]);
    await findAllByText('Okuma a');
    expect(container.querySelector('.bs-lib-home .bs-lr-title')).not.toBeNull();
    expect(container.querySelector('.bs-lib-also')).toBeNull();
  });

  it('is_closed_by_default_with_the_panel_inert_and_the_tab_collapsed', async () => {
    const { container, findAllByText, getByRole } = renderDrawer([reading('a', 20, 0.5)]);
    await findAllByText('Okuma a');
    const tab = getByRole('button', { name: 'Open side panel' });
    expect(tab.getAttribute('aria-expanded')).toBe('false');
    expect(tab.getAttribute('aria-controls')).toBe('bs-drawer-panel');
    const panel = container.querySelector('#bs-drawer-panel') as HTMLElement;
    expect(panel.tagName).toBe('ASIDE');
    expect(panel.hasAttribute('inert')).toBe(true);
    expect(container.querySelector('.bs-drawer')?.getAttribute('data-open')).toBeNull();
  });

  it('opens_moves_focus_into_the_panel_saves_the_setting_and_returns_focus_on_close', async () => {
    const { container, findAllByText, getByRole, ipc } = renderDrawer([reading('a', 20, 0.5)]);
    await findAllByText('Okuma a');
    const tab = getByRole('button', { name: 'Open side panel' });
    fireEvent.click(tab);
    const panel = container.querySelector('#bs-drawer-panel') as HTMLElement;
    await waitFor(() => expect(panel.hasAttribute('inert')).toBe(false));
    expect(container.querySelector('.bs-drawer')?.getAttribute('data-open')).toBe('1');
    expect(tab.getAttribute('aria-expanded')).toBe('true');
    expect(tab.getAttribute('aria-label')).toBe('Close side panel');
    await waitFor(() => expect(document.activeElement).toBe(within(panel).getByRole('button')));
    await waitFor(() => expect(ipc.calls.setting_set).toBe(1));

    fireEvent.click(within(panel).getByRole('button', { name: 'Close side panel' }));
    await waitFor(() => expect(panel.hasAttribute('inert')).toBe(true));
    expect(document.activeElement).toBe(tab);
    await waitFor(() => expect(ipc.calls.setting_set).toBe(2));
  });

  it('esc_closes_the_open_drawer_and_returns_focus_to_the_tab', async () => {
    const { container, findAllByText, getByRole } = renderDrawer([reading('a', 20, 0.5)]);
    await findAllByText('Okuma a');
    const tab = getByRole('button', { name: 'Open side panel' });
    fireEvent.click(tab);
    const panel = container.querySelector('#bs-drawer-panel') as HTMLElement;
    await waitFor(() => expect(panel.hasAttribute('inert')).toBe(false));
    fireEvent.keyDown(panel, { key: 'Escape' });
    await waitFor(() => expect(panel.hasAttribute('inert')).toBe(true));
    expect(document.activeElement).toBe(tab);
  });

  it('restores_the_open_state_from_the_saved_setting_without_stealing_focus', async () => {
    const { container, findAllByText, findByRole } = renderDrawer([reading('a', 20, 0.5)], {
      setting_get: async ({ key }) =>
        key === 'library.drawer.open' ? { key, value_json: 'true', updated_at: 'x' } : null,
    });
    await findAllByText('Okuma a');
    expect(await findByRole('button', { name: 'Close side panel', expanded: true })).toBeTruthy();
    const panel = container.querySelector('#bs-drawer-panel') as HTMLElement;
    await waitFor(() => expect(panel.hasAttribute('inert')).toBe(false));
    expect(panel.contains(document.activeElement)).toBe(false);
  });

  it('is_not_drawn_in_the_minimal_theme', async () => {
    const { findAllByText, container } = renderDrawer([reading('a', 20, 0.5)], {}, 'minimal-light');
    await findAllByText('Okuma a');
    expect(container.querySelector('.bs-drawer')).toBeNull();
  });
});
