// @vitest-environment jsdom
/**
 * Notebook: type filter + search, opening a page, add/edit/delete a row,
 * source and `[[link]]` navigation, suggestion accept/accept-with-edit/reject + undo,
 * the Forget flow's confirm → delete → backup scan/cleanup, and empty/error
 * states. The real mock adapter (`createMockIpc`) is used.
 */

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setLanguage, t } from '../i18n';
import {
  createMockIpc,
  type BookSummary,
  type Ipc,
  type MemPageDetail,
  type MemPageSummary,
} from '../ipc';
import { SlotProvider, useSlotTargets } from '../shell/slots';
import { ToastProvider } from '../shell/ui';
import { fakeIpc } from '../test/render';
import { Notebook } from './Notebook';
import { notebookMockSeed } from './notebookMock';

function TopbarTarget(): ReactNode {
  const { setTopbar } = useSlotTargets();
  return <div ref={setTopbar} />;
}

function book(id: string, title: string): BookSummary {
  return {
    id,
    title,
    format: 'epub',
    file_size: 1,
    quick_hash: `q:${id}`,
    last_opened_at: null,
    added_at: '2026-11-01T10:00:00Z',
    author: null,
    page_count: 500,
    current_page: null,
    progress: null,
    missing: false,
  };
}

const BOOKS = [book('b02', 'Moby Dick'), book('b01', 'Sefiller')];

function setup(ipc: Ipc = createMockIpc({ ...notebookMockSeed(), books: BOOKS }), mock = false) {
  const navigate = vi.fn();
  const view = render(
    <SlotProvider>
      <ToastProvider>
        <TopbarTarget />
        <Notebook ipc={ipc} mock={mock} navigate={navigate} defaultSection="linked" />
      </ToastProvider>
    </SlotProvider>,
  );
  return { ...view, navigate, ipc };
}

function itemTitles(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('.bs-nb-item-title')).map(
    (node) => node.textContent ?? '',
  );
}

function openPage(container: HTMLElement, id: string): void {
  const item = container.querySelector<HTMLElement>(`[data-page="${id}"]`);
  if (item === null) throw new Error(`page item not found: ${id}`);
  fireEvent.click(item);
}

function lineContaining(container: HTMLElement, text: string): HTMLElement {
  const found = Array.from(container.querySelectorAll<HTMLElement>('.bs-nb-line')).find((line) =>
    (line.textContent ?? '').includes(text),
  );
  if (found === undefined) throw new Error(`line not found: ${text}`);
  return found;
}

beforeEach(() => {
  setLanguage('en');
  window.history.replaceState(null, '', '/?view=notebook');
});

afterEach(() => {
  window.history.replaceState(null, '', '/');
});

describe('Notebook — tarayıcı', () => {
  it('tür süzgeci ve Türkçe katlamalı arama listeyi daraltır', async () => {
    const { container } = setup();
    await waitFor(() => expect(itemTitles(container)).toHaveLength(8));
    // The search box is the same as `.bs-search` in Notes: theme icon in a 16px box.
    expect(container.querySelector('.bs-nb-search .bs-ic')).not.toBeNull();
    expect(container.querySelector('.bs-nb-search > .bs-svg')).toBeNull();
    expect(itemTitles(container)).toContain('Ahab');
    expect(itemTitles(container)).toContain('Jean Valjean');
    expect(itemTitles(container)).toContain('Moby Dick');

    fireEvent.click(screen.getByRole('button', { name: 'Books' }));
    expect(itemTitles(container)).toEqual(['Moby Dick']);

    fireEvent.click(screen.getByRole('button', { name: 'People' }));
    expect(itemTitles(container).sort()).toEqual(['Ahab', 'Jean Valjean']);

    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'whale' } });
    await waitFor(() => expect(itemTitles(container)).toContain('White Whale'));
    expect(itemTitles(container)).toContain('Ahab');
    expect(container.querySelector('.bs-nb-item-snippet')).not.toBeNull();

    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' });
    await waitFor(() => expect(itemTitles(container)).toHaveLength(8));
  });

  it('sayfayı açar; kaynak çipi kitabı/notu açar ve [[bağlantı]] sayfaya gider', async () => {
    const { container, navigate } = setup();
    await waitFor(() => expect(itemTitles(container)).toHaveLength(8));

    openPage(container, 'mp_ahab');
    expect(await screen.findByRole('heading', { name: 'Ahab' })).toBeTruthy();

    fireEvent.click(await screen.findByRole('button', { name: 'Moby Dick · p. 42' }));
    expect(navigate).toHaveBeenCalledWith('reader', {
      book: 'b02',
      page: '42',
      mock: null,
    });

    openPage(container, 'mp_whale');
    expect(await screen.findByRole('heading', { name: 'White Whale' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Note' }));
    expect(navigate).toHaveBeenCalledWith('notes', { note: 'n02', mock: null });

    fireEvent.click(screen.getByRole('button', { name: 'Ahab' }));
    expect(await screen.findByRole('heading', { name: 'Ahab' })).toBeTruthy();
  });

  it('satır ekler, satır içinde düzenler ve satır menüsünden siler', async () => {
    const { container } = setup();
    await waitFor(() => expect(itemTitles(container)).toHaveLength(8));
    openPage(container, 'mp_ahab');
    await screen.findByRole('heading', { name: 'Ahab' });

    const composer = screen.getByLabelText('New line');
    fireEvent.change(composer, { target: { value: 'Yeni bir satır.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add line' }));
    await waitFor(() => expect(lineContaining(container, 'Yeni bir satır.')).toBeTruthy());

    const line = lineContaining(container, 'Yeni bir satır.');
    fireEvent.click(within(line).getByRole('button', { name: 'Edit line' }));
    const edit = screen.getByLabelText('Line text');
    fireEvent.change(edit, { target: { value: 'Düzenlenmiş satır.' } });
    fireEvent.keyDown(edit, { key: 'Enter' });
    await waitFor(() => expect(lineContaining(container, 'Düzenlenmiş satır.')).toBeTruthy());

    const edited = lineContaining(container, 'Düzenlenmiş satır.');
    fireEvent.click(within(edited).getByRole('button', { name: 'Line actions' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    await waitFor(() =>
      expect(
        Array.from(container.querySelectorAll('.bs-nb-line')).some((row) =>
          (row.textContent ?? '').includes('Düzenlenmiş satır.'),
        ),
      ).toBe(false),
    );
    expect(screen.getByText('Line deleted.')).toBeTruthy();
  });
});

describe('Notebook — öneriler', () => {
  function suggestion(text: RegExp): HTMLElement {
    const node = screen.getByText(text);
    const card = node.closest('article');
    if (card === null) throw new Error('suggestion card missing');
    return card as HTMLElement;
  }

  it('kabul + geri al; düzenleyerek kabul; ret', async () => {
    const { container } = setup();
    await waitFor(() => expect(itemTitles(container)).toHaveLength(8));
    openPage(container, 'mp_ahab');
    await screen.findByRole('heading', { name: 'Ahab' });

    fireEvent.click(screen.getByRole('button', { name: /Suggestions/ }));
    expect(await screen.findByText(/Ahab.s obsession/)).toBeTruthy();
    expect(screen.getByText(/Nothing is applied until you accept it/)).toBeTruthy();

    const dialog = screen.getByRole('dialog', { name: 'Suggestions' });
    expect(dialog.className).toContain('bs-nb-dialog');
    expect(dialog.querySelector('.bs-nb-sug-scroll.bs-scroll')).not.toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeTruthy();

    const append = suggestion(/Ahab.s obsession/);
    fireEvent.click(within(append).getByRole('button', { name: 'Accept' }));
    await waitFor(() =>
      expect(lineContaining(container, 'obsession is less about the whale')).toBeTruthy(),
    );
    expect(
      (await screen.findAllByText('Suggestion accepted. Undo removes what was added.')).length,
    ).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(
        Array.from(container.querySelectorAll('.bs-nb-line')).some((row) =>
          (row.textContent ?? '').includes('obsession is less about the whale'),
        ),
      ).toBe(false),
    );

    const correction = suggestion(
      /Ahab captains the Pequod; his pursuit of the whale drives the whole voyage/,
    );
    fireEvent.click(within(correction).getByRole('button', { name: 'Edit and accept' }));
    const field = within(correction).getByLabelText('Edit the proposed text');
    fireEvent.change(field, {
      target: { value: 'Ahab captains the Pequod; the voyage bends around the whale.' },
    });
    fireEvent.click(within(correction).getByRole('button', { name: 'Accept edited' }));
    await waitFor(() =>
      expect(lineContaining(container, 'the voyage bends around the whale')).toBeTruthy(),
    );
    expect(
      (await screen.findAllByText('Suggestion accepted with your edit.')).length,
    ).toBeGreaterThan(0);

    const create = suggestion(/New page: Lighthouse/);
    fireEvent.click(within(create).getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(screen.queryByText(/New page: Lighthouse/)).toBeNull());
    expect(screen.getByText('Suggestion rejected.')).toBeTruthy();
  });
});

describe('Notebook — Unut', () => {
  it('onay, silme, yedek taraması ve yedekleri temizleme adımlarını yürütür', async () => {
    const { container } = setup();
    await waitFor(() => expect(itemTitles(container)).toHaveLength(8));
    openPage(container, 'mp_ahab');
    await screen.findByRole('heading', { name: 'Ahab' });

    fireEvent.click(screen.getByRole('button', { name: 'Page actions' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Forget page' }));
    expect(await screen.findByText(/will be removed for good/)).toBeTruthy();
    expect(screen.getByText(/This deletes the page, 3 lines/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Forget' }));

    expect(await screen.findByText('Forgotten')).toBeTruthy();
    expect(await screen.findByText('booksmith-2026-11-10-120000.db')).toBeTruthy();
    expect(screen.getByText('booksmith-2026-11-09-200000.db')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clean backups too' }));
    expect((await screen.findAllByText('Backups cleaned: 2 files.')).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Keep backups' }));

    expect(screen.queryByText('Forgotten')).toBeNull();
    await waitFor(() => expect(itemTitles(container)).toHaveLength(7));
    expect(itemTitles(container)).not.toContain('Ahab');
  });

  it('satır menüsünden Unut: onay satırı ve atıfları açar, sonra satırı kaldırır', async () => {
    const { container } = setup();
    await waitFor(() => expect(itemTitles(container)).toHaveLength(8));
    openPage(container, 'mp_ahab');
    await screen.findByRole('heading', { name: 'Ahab' });

    const line = lineContaining(container, 'I read this as a study of obsession');
    fireEvent.click(within(line).getByRole('button', { name: 'Line actions' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Forget' }));

    expect(await screen.findByText('Forget line')).toBeTruthy();
    expect(screen.getByText(/This line and its citations will be removed/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Forget' }));
    expect(await screen.findByText('Forgotten')).toBeTruthy();
    expect(
      await screen.findByText(/Deleted: 1 line, 2 citations, 1 revision, 0 suggestions\./),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Keep backups' }));

    await waitFor(() =>
      expect(
        Array.from(container.querySelectorAll('.bs-nb-line')).some((row) =>
          (row.textContent ?? '').includes('I read this as a study of obsession'),
        ),
      ).toBe(false),
    );
  });
});

describe('Notebook — boş, hata ve mutabakat', () => {
  it('hiç sayfa yoksa yol gösterici boş durum ve dosya yolu görünür', async () => {
    const ipc = fakeIpc({
      mem_page_list: async () => [],
      mem_reconcile: async () => ({
        scanned: 0,
        imported: 0,
        rewritten: 0,
        conflicts: 0,
        invalid: 0,
        missing: 0,
        unknown_imported: 0,
        entries: [],
      }),
      mem_suggestion_list: async () => [],
      library_books: async () => ({ items: [], total: 0 }),
      mem_export_folder_path: async () => 'BookSmith/cirak',
    });
    setup(ipc);
    expect(await screen.findByText('Your notebook is empty')).toBeTruthy();
    // With no filter/search, a "no match" message in the left list would be misleading.
    expect(screen.queryByText('Nothing matches these filters')).toBeNull();
    expect(screen.queryByText('Clear the search or choose another page type.')).toBeNull();
    expect(screen.getByText('BookSmith/cirak')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Go to Notes' })).toBeTruthy();
    // The Notes vs Notebook distinction is stated in one sentence in the empty state.
    expect(
      screen.getByText(
        'Notes are your marks inside books; the notebook is your own linked pages of thought.',
      ),
    ).toBeTruthy();
  });

  it('öneri kutusu boşken okuyan Çırak (dekoratif) ve yol gösterici metin görünür', async () => {
    window.history.replaceState(null, '', '/?view=notebook&mock=1&state=empty');
    setup(createMockIpc({ ...notebookMockSeed(), books: BOOKS }), true);
    fireEvent.click(await screen.findByRole('button', { name: 'Suggestions, 0 waiting' }));
    const dialog = await screen.findByRole('dialog', { name: 'Suggestions' });
    expect(within(dialog).getByText('No suggestions right now')).toBeTruthy();
    const mascot = dialog.querySelector<HTMLElement>('.bs-nb-sug-empty .bs-mascot');
    expect(mascot?.dataset.pose).toBe('reading');
    expect(mascot?.getAttribute('aria-hidden')).toBe('true');
  });

  it('sayfa varken arama sonuçsuzsa "eşleşen yok" mesajını korur', async () => {
    const { container } = setup();
    await waitFor(() => expect(itemTitles(container)).toHaveLength(8));

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzzz' } });
    expect((await screen.findAllByText('Nothing matches “zzzz”')).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('button', { name: 'Reset filters' }).length).toBeGreaterThan(0);
    expect(itemTitles(container)).toHaveLength(0);
  });

  it('mock ?state=empty: sıfır sayfa ve öneriyle yol gösterici boş durum', async () => {
    window.history.replaceState(null, '', '/?view=notebook&mock=1&state=empty');
    const { container } = setup(createMockIpc({ ...notebookMockSeed(), books: BOOKS }), true);
    expect(await screen.findByText('Your notebook is empty')).toBeTruthy();
    expect(screen.getByText('0 pages')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Suggestions, 0 waiting' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Go to Notes' })).toBeTruthy();
    expect(container.querySelector('img.bs-empty-sprite')).not.toBeNull();
    expect(screen.queryByText('Reading journal')).toBeNull();
    expect(screen.queryByText(/Ahab.s obsession/)).toBeNull();
  });

  it('liste yüklenemezse hata ve yeniden dene gösterir', async () => {
    const ipc = fakeIpc({
      mem_page_list: async () => {
        throw new Error('fail');
      },
      mem_reconcile: async () => ({
        scanned: 0,
        imported: 0,
        rewritten: 0,
        conflicts: 0,
        invalid: 0,
        missing: 0,
        unknown_imported: 0,
        entries: [],
      }),
      mem_suggestion_list: async () => [],
      library_books: async () => ({ items: [], total: 0 }),
      mem_export_folder_path: async () => 'BookSmith/cirak',
    });
    setup(ipc);
    expect(await screen.findByText('The notebook could not be opened')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Try again' }).length).toBeGreaterThan(0);
  });

  it('dışarıda değişen dosya varsa sakin bilgi şeridi gösterir', async () => {
    const seed = notebookMockSeed();
    const pages = seed.memoryPages ?? [];
    const first = pages[0] as MemPageDetail;
    const summary: MemPageSummary = {
      id: first.id,
      kind: first.kind,
      title: first.title,
      slug: first.slug,
      rev: first.rev,
      updated_at: first.updated_at,
      book_id: first.book_ids[0] ?? null,
      sync_state: first.sync_state,
    };
    const ipc = fakeIpc({
      mem_page_list: async () => [summary],
      mem_page_get: async () => first,
      mem_backlinks: async () => [],
      mem_reconcile: async () => ({
        scanned: 1,
        imported: 2,
        rewritten: 0,
        conflicts: 0,
        invalid: 0,
        missing: 0,
        unknown_imported: 0,
        entries: [],
      }),
      mem_suggestion_list: async () => [],
      library_books: async () => ({ items: BOOKS, total: BOOKS.length }),
      mem_export_folder_path: async () => 'BookSmith/cirak',
    });
    setup(ipc);
    expect(await screen.findByText('2 pages updated from files.')).toBeTruthy();
    expect(t('notebook.reconcile', { count: 2 })).toBe('2 pages updated from files.');
  });
});
