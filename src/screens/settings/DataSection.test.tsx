// @vitest-environment jsdom
/**
 * Data section: export/import buttons, format selection, notifications and the
 * automatic backup list. Since the component is not wired in, the test checks only its own
 * contract; real file writing is in the Rust tests.
 */

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { formatDate, setLanguage } from '../../i18n';
import { createMockIpc, type BackupSummary } from '../../ipc';
import { fakeIpc } from '../../test/render';
import { renderWithIpc } from '../../test/render';
import { DataSection } from './DataSection';

const PREMIGRATE: BackupSummary = {
  name: 'booksmith-premigrate-v2-20261106-091500.db',
  size_bytes: 2048,
  created_at: '2026-11-06T09:15:00',
  kind: 'premigrate',
};

const DAILY: BackupSummary = {
  name: 'booksmith-20261105-101530.db',
  size_bytes: 1024,
  created_at: '2026-11-05T10:15:30',
  kind: 'daily',
};

const BACKUPS: BackupSummary[] = [PREMIGRATE, DAILY];

function selectFormat(name: string): void {
  fireEvent.click(screen.getByRole('button', { name: 'Format' }));
  fireEvent.click(screen.getByRole('option', { name }));
}

beforeEach(() => {
  setLanguage('en');
});

describe('DataSection — S12', () => {
  it('yedekleri ad, Intl tarihi, boyut ve türle listeler', async () => {
    const ipc = fakeIpc({ backups_list: async () => BACKUPS });
    renderWithIpc(<DataSection ipc={ipc} />, ipc);

    expect(await screen.findByText(PREMIGRATE.name)).toBeTruthy();
    expect(screen.getByText(DAILY.name)).toBeTruthy();
    const expectedDate = formatDate(new Date(DAILY.created_at), {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
    expect(screen.getByText(expectedDate)).toBeTruthy();
    expect(screen.getByText('1 kB')).toBeTruthy();
    expect(screen.getByText('Before update')).toBeTruthy();
    expect(screen.getByText('Daily')).toBeTruthy();
  });

  it('her yedek satırında "Bu yedekten geri yükle" vardır; güvenlik yedeği kendi türüyle listelenir (ADR-059)', async () => {
    const SAFETY: BackupSummary = {
      name: 'booksmith-prerestore-20261107-081500.db',
      size_bytes: 512,
      created_at: '2026-11-07T08:15:00',
      kind: 'prerestore',
    };
    const ipc = fakeIpc({ backups_list: async () => [SAFETY, ...BACKUPS] });
    renderWithIpc(<DataSection ipc={ipc} />, ipc);
    expect(await screen.findByText(SAFETY.name)).toBeTruthy();
    expect(screen.getByText('Before restore')).toBeTruthy();
    for (const backup of [SAFETY, ...BACKUPS]) {
      expect(screen.getByRole('button', { name: `Restore from ${backup.name}` })).toBeTruthy();
    }
    // The list is no longer read-only: the hint explains restore and the safety backup.
    expect(screen.getByText(/Restore goes back to one of them/)).toBeTruthy();
  });

  it('geri yükle onay penceresini açar ve vazgeçince hiçbir şey değişmez', async () => {
    const ipc = createMockIpc({ backups: BACKUPS });
    renderWithIpc(<DataSection ipc={ipc} />, ipc);
    fireEvent.click(await screen.findByRole('button', { name: `Restore from ${DAILY.name}` }));
    expect(await screen.findByRole('dialog', { name: 'Restore from this backup?' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Restore from this backup?' })).toBeNull(),
    );
    expect(ipc.portableProbe.restored).toEqual([]);
  });

  it('Kütüphane klasörleri bölümü bu sekmededir', async () => {
    const ipc = createMockIpc({ backups: [] });
    renderWithIpc(<DataSection ipc={ipc} />, ipc);
    expect(await screen.findByRole('heading', { name: 'Library folders' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add a folder…' })).toBeTruthy();
  });

  it('geri yüklemeden sonra yeniden yüklenen ekran sonucu bir kez bildirir', async () => {
    window.sessionStorage.setItem('bs.restore.done', DAILY.created_at);
    const ipc = fakeIpc({ backups_list: async () => BACKUPS });
    renderWithIpc(<DataSection ipc={ipc} />, ipc);
    const when = formatDate(new Date(DAILY.created_at), {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
    expect(
      await screen.findByText(
        `Restored from ${when}. Your previous library is saved as a safety backup.`,
      ),
    ).toBeTruthy();
    expect(window.sessionStorage.getItem('bs.restore.done')).toBeNull();
  });

  it('JSON dışa aktarmada kaydet kutusunu açar ve belirteci Rust komutuna verir', async () => {
    let exported: { bookId: string | null; format: string; grant: string } | null = null;
    const base = fakeIpc({
      backups_list: async () => [],
      export_annotations_to_file: async (args) => {
        exported = args;
        return null;
      },
    });
    const pickSaveFile = vi.fn(async () => 'C:\\out\\notes.json');
    const ipc = { ...base, pickSaveFile };
    renderWithIpc(<DataSection ipc={ipc} />, ipc);

    expect(await screen.findByText('No automatic backups yet.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Export notes…' }));

    await waitFor(() => expect(exported).not.toBeNull());
    expect(exported).toEqual({
      bookId: null,
      format: 'json',
      grant: 'C:\\out\\notes.json',
    });
    expect(await screen.findByText('Notes exported.')).toBeTruthy();
  });

  it('Markdown kitapsız reddedilir; kitapla .md hedefi ister', async () => {
    let exported: { bookId: string | null; format: string; grant: string } | null = null;
    const base = fakeIpc({
      backups_list: async () => [],
      export_annotations_to_file: async (args) => {
        exported = args;
        return null;
      },
    });
    const pickSaveFile = vi.fn(async () => 'C:\\out\\notes.md');
    const ipc = { ...base, pickSaveFile };

    const withoutBook = renderWithIpc(<DataSection ipc={ipc} />, ipc);
    await screen.findByText('No automatic backups yet.');
    selectFormat('Markdown');
    fireEvent.click(screen.getByRole('button', { name: 'Export notes…' }));
    expect(await screen.findByText('Choose a book before exporting Markdown.')).toBeTruthy();
    expect(pickSaveFile).not.toHaveBeenCalled();

    withoutBook.unmount();
    renderWithIpc(<DataSection ipc={ipc} bookId="b1" />, ipc);
    await screen.findByText('No automatic backups yet.');
    selectFormat('Markdown');
    fireEvent.click(screen.getByRole('button', { name: 'Export notes…' }));

    await waitFor(() => expect(exported).not.toBeNull());
    expect(exported).toEqual({ bookId: 'b1', format: 'markdown', grant: 'C:\\out\\notes.md' });
    expect(pickSaveFile).toHaveBeenCalledWith(
      expect.objectContaining({ extensions: ['md'], defaultPath: 'booksmith-notes.md' }),
    );
  });

  it('Ayarlar bağlaması: Markdown için kitap seçici çıkar; seçilen kitap .md dışa aktarmaya gider (P3.6)', async () => {
    let exported: { bookId: string | null; format: string; grant: string } | null = null;
    const base = fakeIpc({
      backups_list: async () => [],
      export_annotations_to_file: async (args) => {
        exported = args;
        return null;
      },
    });
    const target = String.raw`C:\out\notes.md`;
    const pickSaveFile = vi.fn(async () => target);
    const ipc = { ...base, pickSaveFile };
    const books = [
      { id: 'b1', title: 'Işık' },
      { id: 'b2', title: 'Zeytin' },
    ];
    renderWithIpc(<DataSection ipc={ipc} books={books} />, ipc);
    await screen.findByText('No automatic backups yet.');

    // No book picker for JSON; there is one for Markdown.
    expect(screen.queryByRole('button', { name: 'Book' })).toBeNull();
    selectFormat('Markdown');
    fireEvent.click(screen.getByRole('button', { name: 'Book' }));
    fireEvent.click(screen.getByRole('option', { name: 'Zeytin' }));
    fireEvent.click(screen.getByRole('button', { name: 'Export notes…' }));

    await waitFor(() => expect(exported).not.toBeNull());
    expect(exported).toEqual({ bookId: 'b2', format: 'markdown', grant: target });
  });

  it('içe aktarma düğmesi plaka biçimindedir; dışa aktarma birincil kalır (P-E, denetim A3)', async () => {
    const ipc = fakeIpc({ backups_list: async () => [] });
    renderWithIpc(<DataSection ipc={ipc} />, ipc);
    const importButton = await screen.findByRole('button', { name: 'Import notes…' });
    expect(importButton.classList.contains('bs-btn-plate')).toBe(true);
    expect(
      screen.getByRole('button', { name: 'Export notes…' }).classList.contains('bs-btn-primary'),
    ).toBe(true);
  });

  it('içe aktarmada aç kutusunu açar ve eklenen/atlanan raporunu bildirir', async () => {
    let sourceGrant: string | null = null;
    const base = fakeIpc({
      backups_list: async () => [],
      import_annotations_from_file: async (args) => {
        sourceGrant = args.grant;
        return {
          books_added: 0,
          books_skipped: 0,
          annotations_added: 2,
          annotations_skipped: 1,
          tombstones: 0,
          progress_updated: 0,
          progress_skipped: 0,
        };
      },
    });
    const ipc = { ...base, pickOpenFile: async () => 'C:\\in\\notes.json' };
    renderWithIpc(<DataSection ipc={ipc} />, ipc);

    await screen.findByText('No automatic backups yet.');
    fireEvent.click(screen.getByRole('button', { name: 'Import notes…' }));

    await waitFor(() => expect(sourceGrant).toBe('C:\\in\\notes.json'));
    expect(await screen.findByText('Notes imported: 2 added, 1 skipped.')).toBeTruthy();
  });

  it('dışa aktarma hatasını mevcut hata kodundan çevirir', async () => {
    const base = fakeIpc({
      backups_list: async () => [],
      export_annotations_to_file: async () => {
        throw { code: 'not-absolute', message: 'relative' };
      },
    });
    const ipc = { ...base, pickSaveFile: async () => 'C:\\out\\notes.json' };
    renderWithIpc(<DataSection ipc={ipc} />, ipc);

    await screen.findByText('No automatic backups yet.');
    fireEvent.click(screen.getByRole('button', { name: 'Export notes…' }));

    expect(
      await screen.findByText(
        'The notes could not be exported. The file path must be complete, including its drive letter.',
      ),
    ).toBeTruthy();
  });

  it('yedek listesi düşerse yol gösterici durum ve yeniden deneme sunar', async () => {
    let attempts = 0;
    const ipc = fakeIpc({
      backups_list: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('boom');
        return BACKUPS;
      },
    });
    renderWithIpc(<DataSection ipc={ipc} />, ipc);

    expect(await screen.findByText('Backups could not be listed.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(PREMIGRATE.name)).toBeTruthy();
  });

  it('Türkçe sözlük ve Intl biçimi anında uygulanır', async () => {
    setLanguage('tr');
    const ipc = fakeIpc({ backups_list: async () => BACKUPS });
    renderWithIpc(<DataSection ipc={ipc} />, ipc);

    expect(screen.getByRole('button', { name: 'Notları dışa aktar…' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Notları içe aktar…' })).toBeTruthy();
    expect(await screen.findByText(PREMIGRATE.name)).toBeTruthy();
    const expectedDate = formatDate(new Date(PREMIGRATE.created_at), {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
    expect(screen.getByText(expectedDate)).toBeTruthy();
    expect(screen.getByText('Güncelleme öncesi')).toBeTruthy();
  });
});
