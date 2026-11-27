// @vitest-environment jsdom
/**
 * Relinking in the missing-file tag: a "Found: <name>" suggestion, link on confirm (never automatic),
 * guidance when nothing is found and picking the file yourself, content mismatch and conflict messages.
 */

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { setLanguage } from '../../i18n';
import { createMockIpc, type RelinkSuggestion } from '../../ipc';
import { fakeIpc, renderWithIpc } from '../../test/render';
import { RelinkPanel } from './RelinkPanel';

const SUGGESTION: RelinkSuggestion = {
  book_id: 'b1',
  file_name: 'yeniden-adlandirilmis.pdf',
  path: 'D:\\Yeni\\yeniden-adlandirilmis.pdf',
};

beforeEach(() => {
  setLanguage('en');
});

describe('RelinkPanel', () => {
  it('aynı içerikli dosyayı önerir; onaylamadan hiçbir şey bağlanmaz', async () => {
    const ipc = createMockIpc({ relinkSuggestions: [SUGGESTION] });
    renderWithIpc(<RelinkPanel ipc={ipc} bookId="b1" onLinked={vi.fn()} />, ipc);

    expect(screen.getByText('Looking for this book in your library folders…')).toBeTruthy();
    expect(await screen.findByText('Found: yeniden-adlandirilmis.pdf')).toBeTruthy();
    expect(screen.getByText(/Same content, found in your library folders/)).toBeTruthy();
    expect(ipc.portableProbe.relinked).toEqual([]);
  });

  it('[Bağla] onayıyla bağlar, bildirir ve çağıranı bilgilendirir', async () => {
    const ipc = createMockIpc({ relinkSuggestions: [SUGGESTION] });
    const onLinked = vi.fn();
    renderWithIpc(<RelinkPanel ipc={ipc} bookId="b1" onLinked={onLinked} />, ipc);
    fireEvent.click(await screen.findByRole('button', { name: 'Link' }));
    await waitFor(() => expect(onLinked).toHaveBeenCalledTimes(1));
    expect(ipc.portableProbe.relinked).toEqual([{ bookId: 'b1', path: SUGGESTION.path }]);
  });

  it('öneri yoksa yol gösterir ve dosyayı kullanıcının seçmesine izin verir', async () => {
    const ipc = createMockIpc({ pickedPath: 'D:\\Baska\\kitap.pdf' });
    renderWithIpc(<RelinkPanel ipc={ipc} bookId="b1" onLinked={vi.fn()} />, ipc);
    expect(await screen.findByText(/Not found in your library folders yet/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Choose the file…' }));
    // A path outside the suggestions: the mock (twin of Rust's hash comparison) gives a content mismatch.
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('different content');
  });

  it('seçici iptal edilirse sessizce kalır', async () => {
    const ipc = createMockIpc({ pickedPath: null });
    renderWithIpc(<RelinkPanel ipc={ipc} bookId="b1" onLinked={vi.fn()} />, ipc);
    fireEvent.click(await screen.findByRole('button', { name: 'Choose the file…' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('arama düşerse bile dosyayı kendin seçme yolu açık kalır', async () => {
    const ipc = fakeIpc({
      library_relink_candidates: async () => {
        throw new Error('boom');
      },
    });
    renderWithIpc(<RelinkPanel ipc={ipc} bookId="b1" onLinked={vi.fn()} />, ipc);
    expect(await screen.findByRole('button', { name: 'Choose the file…' })).toBeTruthy();
  });

  it('başka kitabın kaydı olan dosya birleştirilmez; neden söylenir', async () => {
    const ipc = fakeIpc({
      library_relink_candidates: async () => [SUGGESTION],
      library_relink_apply: async () => {
        throw { code: 'relink-taken', message: 'x' };
      },
    });
    const onLinked = vi.fn();
    renderWithIpc(<RelinkPanel ipc={ipc} bookId="b1" onLinked={onLinked} />, ipc);
    fireEvent.click(await screen.findByRole('button', { name: 'Link' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('already in your library as another book');
    expect(onLinked).not.toHaveBeenCalled();
  });

  it('Türkçe', async () => {
    setLanguage('tr');
    const ipc = createMockIpc({ relinkSuggestions: [SUGGESTION] });
    renderWithIpc(<RelinkPanel ipc={ipc} bookId="b1" onLinked={vi.fn()} />, ipc);
    expect(await screen.findByText('Bulundu: yeniden-adlandirilmis.pdf')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Bağla' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Dosyayı seç…' })).toBeTruthy();
  });
});
