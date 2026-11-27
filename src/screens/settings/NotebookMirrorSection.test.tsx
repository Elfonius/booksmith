// @vitest-environment jsdom
/**
 * Settings > Notebook files: the Markdown mirror is off by default; when turned on the status and folder are visible;
 * when turned off it says the files are not deleted; an error is not silent.
 */

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { setLanguage } from '../../i18n';
import { createMockIpc, type AnnotationSummary, type BookSummary } from '../../ipc';
import { fakeIpc } from '../../test/render';
import { NotebookMirrorSection } from './NotebookMirrorSection';

const BOOK: BookSummary = {
  id: 'b1',
  title: 'A',
  format: 'pdf',
  file_size: 1,
  quick_hash: 'q:b1',
  last_opened_at: null,
  added_at: '2026-11-01T10:00:00Z',
  author: null,
  page_count: 1,
  current_page: null,
  progress: null,
  missing: false,
};
const MARK: AnnotationSummary = {
  id: 'a1',
  book_id: 'b1',
  kind: 'highlight',
  color: 'yellow',
  quote: 'bir iki üç',
  note: null,
  locator_json: '{"v":1,"type":"pdf","page":1}',
  anchored_hash: 'h',
  created_at: '2026-11-10T10:00:00Z',
};

beforeEach(() => setLanguage('en'));

describe('NotebookMirrorSection', () => {
  it('varsayılan kapalı; açınca durum yazılır, kapatınca dosyaların kaldığı söylenir', async () => {
    const ipc = createMockIpc({ books: [BOOK], annotations: [MARK] });
    render(<NotebookMirrorSection ipc={ipc} />);
    const toggle = await screen.findByRole('switch', { name: 'Write a Markdown copy' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(await screen.findByText('Not writing files.')).toBeTruthy();
    expect(screen.getByText('Folder: BookSmith/Defter')).toBeTruthy();

    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    expect(await screen.findByText(/Up to date · 1 file/)).toBeTruthy();

    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
    expect(
      await screen.findAllByText(/stays in the folder; delete it yourself if you do not want it\./),
    ).not.toHaveLength(0);
  });

  it('TR: etiketler ve kapatma ileti metni gerçek çeviridir', async () => {
    setLanguage('tr');
    const ipc = createMockIpc({ books: [BOOK], annotations: [MARK] });
    render(<NotebookMirrorSection ipc={ipc} />);
    const toggle = await screen.findByRole('switch', { name: 'Markdown kopyası yaz' });
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(toggle);
    expect(
      await screen.findAllByText(/Kapatıldı\. Yazılmış 1 dosya klasörde duruyor/),
    ).not.toHaveLength(0);
  });

  it('yazım hatası ayar satırında görünür (sessiz değil)', async () => {
    const ipc = fakeIpc({
      notebook_mirror_status: async () => ({
        enabled: true,
        state: 'error',
        folder: 'BookSmith/Defter',
        files: 0,
        last_ok_at: null,
        last_error: 'The Notebook folder could not be written.',
      }),
    });
    render(<NotebookMirrorSection ipc={ipc} />);
    expect(
      await screen.findByText(
        'The files could not be written: The Notebook folder could not be written.',
      ),
    ).toBeTruthy();
  });

  it('anahtar değiştirilemezse neden uyarı olarak görünür ve durum eski kalır', async () => {
    const ipc = fakeIpc({
      notebook_mirror_status: async () => ({
        enabled: false,
        state: 'off',
        folder: 'BookSmith/Defter',
        files: 0,
        last_ok_at: null,
        last_error: null,
      }),
      notebook_mirror_set: async () => {
        throw new Error('boom');
      },
    });
    render(<NotebookMirrorSection ipc={ipc} />);
    const toggle = await screen.findByRole('switch');
    fireEvent.click(toggle);
    expect((await screen.findByRole('alert')).textContent).toContain(
      'The setting could not be changed.',
    );
    expect(toggle.getAttribute('aria-checked')).toBe('false');
  });
});
