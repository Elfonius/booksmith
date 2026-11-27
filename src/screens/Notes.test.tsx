// @vitest-environment jsdom
/**
 * Notes and highlights: list grouped by book, type/book filter,
 * Turkish-folded search (`İ`/`ı`), jump to source, delete + Undo, empty and error
 * states. The real mock adapter (`createMockIpc`) is used.
 */

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setLanguage } from '../i18n';
import { createMockIpc, type AnnotationSummary, type BookSummary, type Ipc } from '../ipc';
import { SlotProvider, useSlotTargets } from '../shell/slots';
import { ToastProvider } from '../shell/ui';
import { fakeIpc } from '../test/render';
import { Notes } from './Notes';

function TopbarTarget(): ReactNode {
  const { setTopbar } = useSlotTargets();
  return <div ref={setTopbar} />;
}

function book(id: string, title: string, author: string | null = null): BookSummary {
  return {
    id,
    title,
    format: 'pdf',
    file_size: 1,
    quick_hash: `q:${id}`,
    last_opened_at: null,
    added_at: '2026-11-01T10:00:00Z',
    author,
    page_count: 100,
    current_page: null,
    progress: null,
    missing: false,
  };
}

function ann(
  partial: Partial<AnnotationSummary> & { id: string; page: number },
): AnnotationSummary {
  const { page, ...rest } = partial;
  return {
    book_id: 'b1',
    kind: 'highlight',
    color: 'yellow',
    quote: 'Metin',
    note: null,
    locator_json: JSON.stringify({ v: 1, type: 'pdf', page }),
    anchored_hash: 'q:b1',
    created_at: `2026-11-0${page > 9 ? 9 : page}T10:00:00Z`,
    ...rest,
  };
}

const BOOKS = [book('b1', 'Işık Avcıları', 'Yazar Bir'), book('b2', 'Zeytin')];
const ANNOTATIONS: AnnotationSummary[] = [
  ann({ id: 'a1', page: 3, quote: 'Işık bir kapıdır' }),
  ann({ id: 'a2', page: 5, quote: 'Karanlık çöker', note: 'Önemli bir not' }),
  ann({
    id: 'a3',
    page: 2,
    book_id: 'b2',
    kind: 'page_note',
    quote: null,
    note: 'Sayfa notu metni',
  }),
  ann({ id: 'm1', page: 7, book_id: 'b2', kind: 'bookmark', quote: null }),
];

function setup(
  ipc: Ipc = createMockIpc({ books: BOOKS, annotations: ANNOTATIONS }),
  navigate = vi.fn(),
) {
  const view = render(
    <SlotProvider>
      <ToastProvider>
        <TopbarTarget />
        <Notes ipc={ipc} mock={false} navigate={navigate} />
      </ToastProvider>
    </SlotProvider>,
  );
  return { ...view, navigate, ipc };
}

function cardIds(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('.bs-nt-card[data-id]')).map(
    (node) => node.getAttribute('data-id') ?? '',
  );
}

beforeEach(() => {
  setLanguage('en');
  window.history.replaceState(null, '', '/?view=notes');
});

afterEach(() => {
  window.history.replaceState(null, '', '/');
});

describe('Notes', () => {
  it('kitaba göre gruplar; yer imi bu ekranda görünmez', async () => {
    const { container } = setup();
    await waitFor(() => expect(cardIds(container)).toHaveLength(3));
    expect(cardIds(container).sort()).toEqual(['a1', 'a2', 'a3']);
    const groups = Array.from(container.querySelectorAll('.bs-nt-group'));
    expect(groups).toHaveLength(2);
    expect(within(groups[0] as HTMLElement).getByText('Işık Avcıları')).toBeTruthy();
    expect(within(groups[1] as HTMLElement).getByText('Zeytin')).toBeTruthy();
    expect(screen.getByText('Yazar Bir')).toBeTruthy();
  });

  it('toplam sayaç yalnız başlık levhasında bir kez görünür (ahenk A6)', async () => {
    const { container } = setup();
    await waitFor(() => expect(cardIds(container)).toHaveLength(3));
    expect(container.querySelector('.bs-nt-count')).toBeNull();
    expect(screen.getAllByText('3 items')).toHaveLength(1);
    expect(document.querySelector('.bs-pagehead-sub')?.textContent).toBe('3 items');
  });

  it('tür süzgeci: Vurgular sayfa notunu gizler, Notlar yalnız not metnini tutar; adres güncellenir', async () => {
    const { container } = setup();
    await waitFor(() => expect(cardIds(container)).toHaveLength(3));

    fireEvent.click(screen.getByRole('button', { name: 'Highlights' }));
    expect(cardIds(container).sort()).toEqual(['a1', 'a2']);
    expect(new URLSearchParams(window.location.search).get('type')).toBe('hl');

    fireEvent.click(screen.getByRole('button', { name: 'Notes' }));
    expect(cardIds(container).sort()).toEqual(['a2', 'a3']);
    expect(new URLSearchParams(window.location.search).get('type')).toBe('note');

    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    expect(cardIds(container)).toHaveLength(3);
    expect(new URLSearchParams(window.location.search).has('type')).toBe(false);
  });

  it('adresteki ?type=hl ile açılır (eski highlights adresi)', async () => {
    window.history.replaceState(null, '', '/?view=notes&type=hl');
    const { container } = setup();
    await waitFor(() => expect(cardIds(container)).toHaveLength(2));
    expect(screen.getByRole('button', { name: 'Highlights' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
  });

  it('Türkçe katlamalı arama: "ISIK" yazınca "Işık" bulunur, süzgeçle birlikte çalışır', async () => {
    const { container } = setup();
    await waitFor(() => expect(cardIds(container)).toHaveLength(3));

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ISIK' } });
    await waitFor(() => expect(cardIds(container)).toEqual(['a1']));
    // Esc clears the search box.
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' });
    await waitFor(() => expect(cardIds(container)).toHaveLength(3));

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ışık' } });
    await waitFor(() => expect(cardIds(container)).toEqual(['a1']));
    // When the type is Notes this highlight (without a note) is not visible: the no-result state.
    fireEvent.click(screen.getByRole('button', { name: 'Notes' }));
    expect(await screen.findByText('Nothing matches “ışık”')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }));
    // Reset also clears the search box and the type: everything comes back.
    await waitFor(() => expect(cardIds(container)).toHaveLength(3));
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('');
  });

  it('kaynağa atlar: kitabı o sayfada açar', async () => {
    const { container, navigate } = setup();
    await waitFor(() => expect(cardIds(container)).toHaveLength(3));
    const card = container.querySelector('.bs-nt-card[data-id="a2"]') as HTMLElement;
    fireEvent.click(within(card).getByRole('link', { name: 'Işık Avcıları · p. 5' }));
    expect(navigate).toHaveBeenCalledWith('reader', { book: 'b1', mock: null, page: '5' });
  });

  it('Enter kartta kaynağa atlar', async () => {
    const { container, navigate } = setup();
    await waitFor(() => expect(cardIds(container)).toHaveLength(3));
    const card = container.querySelector('.bs-nt-card[data-id="a3"]') as HTMLElement;
    card.focus();
    fireEvent.keyDown(card, { key: 'Enter' });
    expect(navigate).toHaveBeenCalledWith('reader', { book: 'b2', mock: null, page: '2' });
  });

  it('siler ve Geri al ile geri getirir', async () => {
    const ipc = createMockIpc({ books: BOOKS, annotations: ANNOTATIONS });
    const { container } = setup(ipc);
    await waitFor(() => expect(cardIds(container)).toHaveLength(3));
    const card = container.querySelector('.bs-nt-card[data-id="a1"]') as HTMLElement;
    fireEvent.click(within(card).getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(cardIds(container)).not.toContain('a1'));
    // Of 4 records including the bookmark, 3 remain.
    expect(await ipc.call('annotation_list_all')).toHaveLength(3);
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));

    await waitFor(() => expect(cardIds(container)).toContain('a1'));
    expect(await ipc.call('annotation_list_all')).toHaveLength(4);
  });

  it('silme hatası bildirilir ve satır kalır', async () => {
    const base = createMockIpc({ books: BOOKS, annotations: ANNOTATIONS });
    const ipc = fakeIpc({
      library_books: (args) => base.call('library_books', args),
      annotation_list_all: () => base.call('annotation_list_all'),
      annotation_delete: async () => {
        throw { code: 'internal', message: 'x' };
      },
    });
    const { container } = setup(ipc);
    await waitFor(() => expect(cardIds(container)).toHaveLength(3));
    const card = container.querySelector('.bs-nt-card[data-id="a1"]') as HTMLElement;
    fireEvent.click(within(card).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText(/It could not be deleted/)).toBeTruthy();
    expect(cardIds(container)).toContain('a1');
  });

  it('hiç not yoksa yol gösteren boş durum; "Go to Library" kütüphaneye gider', async () => {
    const ipc = createMockIpc({ books: BOOKS, annotations: [] });
    const { navigate } = setup(ipc);
    expect(await screen.findByText('Your notes will gather here')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Go to Library' }));
    expect(navigate).toHaveBeenCalledWith('library');
  });

  it('yükleme hatasında uyarı ve Try again', async () => {
    let attempt = 0;
    const base = createMockIpc({ books: BOOKS, annotations: ANNOTATIONS });
    const ipc = fakeIpc({
      library_books: (args) => base.call('library_books', args),
      annotation_list_all: async () => {
        attempt += 1;
        if (attempt === 1) throw new Error('db locked');
        return base.call('annotation_list_all');
      },
    });
    const { container } = setup(ipc);
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(cardIds(container)).toHaveLength(3));
  });

  it('Defter kaynak çipinden gelen ?note= kimliğine odaklanır', async () => {
    window.history.replaceState(null, '', '/?view=notes&note=a2');
    const { container } = setup();
    await waitFor(() => expect(cardIds(container)).toHaveLength(3));
    await waitFor(() => expect(document.activeElement?.getAttribute('data-id')).toBe('a2'));
  });

  it('Türkçe arayüzde başlıklar ve türler çevrilir', async () => {
    setLanguage('tr');
    const { container } = setup();
    await waitFor(() => expect(cardIds(container)).toHaveLength(3));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Notlar ve vurgular');
    expect(screen.getByRole('button', { name: 'Vurgular' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Notlar' })).toBeTruthy();
    setLanguage('en');
  });
});
