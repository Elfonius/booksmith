// @vitest-environment jsdom
/**
 * Library and "Portable room": the "Add book" menu (file / folder) and the
 * "Found: … — link" suggestion in a missing-file tag. Folder scanning, duplicate and relinking rules are in the Rust tests.
 */

import { fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { setLanguage } from '../i18n';
import type { BookSummary, RelinkSuggestion } from '../ipc';
import { fakeIpc, renderWithIpc } from '../test/render';
import { SlotProvider, useSlotTargets } from '../shell/slots';
import { Library } from './Library';

/** Top bar slot: the "Add book" menu button is drawn there. */
function TopbarTarget() {
  const { setTopbar } = useSlotTargets();
  return <div ref={setTopbar} />;
}
import { ADD_FOLDER_EVENT } from './roots/events';
import { resetStartupCheckForTest } from './roots/FolderAddController';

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

const SUGGESTION: RelinkSuggestion = {
  book_id: 'g1',
  file_name: 'tasindi.pdf',
  path: 'D:\\Yeni\\tasindi.pdf',
};

beforeEach(() => {
  setLanguage('en');
  resetStartupCheckForTest();
});

describe('Library: Kitap ekle menüsü', () => {
  it('menü iki seçenek sunar; klasör seçeneği klasör ekleme akışını başlatır, dosya seçeneği dosya seçiciyi açar', async () => {
    const base = fakeIpc({ library_books: async () => ({ items: [BOOK], total: 1 }) });
    const pickBookFile = vi.fn(async () => null);
    const ipc = { ...base, pickBookFile };
    const asked = vi.fn();
    window.addEventListener(ADD_FOLDER_EVENT, asked);
    try {
      const { findAllByText, getByRole, findByRole } = renderWithIpc(
        <SlotProvider>
          <TopbarTarget />
          <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />
        </SlotProvider>,
        ipc,
      );
      await findAllByText(BOOK.title);

      const trigger = getByRole('button', { name: 'Add books' });
      expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      fireEvent.click(trigger);
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      const folder = await findByRole('menuitem', { name: 'Add a folder…' });
      expect(getByRole('menuitem', { name: 'Add a file…' })).toBeTruthy();

      fireEvent.click(folder);
      expect(asked).toHaveBeenCalledTimes(1);
      expect(pickBookFile).not.toHaveBeenCalled();

      fireEvent.click(getByRole('button', { name: 'Add books' }));
      fireEvent.click(await findByRole('menuitem', { name: 'Add a file…' }));
      await waitFor(() => expect(pickBookFile).toHaveBeenCalledTimes(1));
    } finally {
      window.removeEventListener(ADD_FOLDER_EVENT, asked);
    }
  });

  it('boş kütüphanede "Choose folder" çalışır: klasör ekleme akışını başlatır', async () => {
    const ipc = fakeIpc({ library_books: async () => ({ items: [], total: 0 }) });
    const asked = vi.fn();
    window.addEventListener(ADD_FOLDER_EVENT, asked);
    try {
      const { findAllByText, getByRole } = renderWithIpc(
        <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
        ipc,
      );
      await findAllByText('Your library is empty');
      fireEvent.click(getByRole('button', { name: 'Choose folder' }));
      expect(asked).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(ADD_FOLDER_EVENT, asked);
    }
  });

  it('Türkçe menü', async () => {
    setLanguage('tr');
    const ipc = fakeIpc({ library_books: async () => ({ items: [BOOK], total: 1 }) });
    const { findAllByText, getByRole, findByRole } = renderWithIpc(
      <SlotProvider>
        <TopbarTarget />
        <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />
      </SlotProvider>,
      ipc,
    );
    await findAllByText(BOOK.title);
    fireEvent.click(getByRole('button', { name: 'Kitap ekle' }));
    expect(await findByRole('menuitem', { name: 'Klasör ekle…' })).toBeTruthy();
    expect(getByRole('menuitem', { name: 'Dosya ekle…' })).toBeTruthy();
  });
});

describe('Library: kayıp dosya künyesinde yeniden bağlama', () => {
  const missing: BookSummary = { ...BOOK, id: 'g1', title: 'Kayıp Kitap', missing: true };

  it('aynı içerikli dosya bulunursa "Bulundu" önerir; [Bağla] onayıyla bağlar ve kütüphaneyi yeniler', async () => {
    const apply = vi.fn(async () => null);
    const ipc = fakeIpc({
      library_books: async () => ({ items: [missing], total: 1 }),
      library_relink_candidates: async () => [SUGGESTION],
      library_relink_apply: apply,
    });
    const { findAllByText, findByRole, findByText, getByRole } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    await findAllByText('Kayıp Kitap');

    fireEvent.click(getByRole('button', { name: 'Relink' }));
    expect(await findByText('Found: tasindi.pdf')).toBeTruthy();
    expect(apply).not.toHaveBeenCalled();

    fireEvent.click(await findByRole('button', { name: 'Link' }));
    await waitFor(() =>
      expect(apply).toHaveBeenCalledWith({ bookId: 'g1', path: SUGGESTION.path }),
    );
    await waitFor(() => expect(ipc.calls.library_books).toBe(2));
  });

  it('öneri yokken yol gösterir ve diyalog kaldır/kapat eylemlerini korur', async () => {
    const ipc = fakeIpc({
      library_books: async () => ({ items: [missing], total: 1 }),
      library_relink_candidates: async () => [],
    });
    const { findAllByText, findByText, getByRole } = renderWithIpc(
      <Library ipc={ipc} mock={false} theme="smithy-day" navigate={vi.fn()} />,
      ipc,
    );
    await findAllByText('Kayıp Kitap');
    fireEvent.click(getByRole('button', { name: 'Relink' }));
    expect(await findByText(/Not found in your library folders yet/)).toBeTruthy();
    expect(getByRole('button', { name: 'Choose the file…' })).toBeTruthy();
    expect(getByRole('button', { name: 'Remove from library' })).toBeTruthy();
    expect(getByRole('button', { name: 'Not now' })).toBeTruthy();
  });
});
