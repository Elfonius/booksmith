// @vitest-environment jsdom
/**
 * "Add folder" window: skeleton + number, summary (new / duplicate / broken with reason / other types),
 * confirm → import → finish, cancel, error and rescanning a registered folder. The Rust job advances in two polls
 * in the mock; the real scan/classification is in the Rust tests (`booksmith-import::scan`, `import_roots.rs`).
 */

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { setLanguage } from '../../i18n';
import { createMockIpc, type MockIpc, type RootsJobStatus, type ScanSummary } from '../../ipc';
import { renderWithIpc } from '../../test/render';
import { FolderDialog } from './FolderDialog';
import type { FolderSource } from './useRootsJob';

const WAIT = { timeout: 4000 };

beforeEach(() => {
  setLanguage('en');
});

function open(
  ipc: MockIpc,
  source: FolderSource = { kind: 'path', path: 'C:\\Kitaplarim' },
): {
  onClose: ReturnType<typeof vi.fn>;
  onFinished: ReturnType<typeof vi.fn<(status: RootsJobStatus) => void>>;
  notify: ReturnType<typeof vi.fn<(text: string) => void>>;
} {
  const onClose = vi.fn();
  const onFinished = vi.fn<(status: RootsJobStatus) => void>();
  const notify = vi.fn<(text: string) => void>();
  renderWithIpc(
    <FolderDialog
      ipc={ipc}
      source={source}
      onClose={onClose}
      onFinished={onFinished}
      notify={notify}
      pollMs={5}
    />,
    ipc,
  );
  return { onClose, onFinished, notify };
}

describe('FolderDialog', () => {
  it('önce iskelet ve sayı gösterir, sonra özeti sayılarla ve açık gerekçeyle sunar', async () => {
    const ipc = createMockIpc();
    open(ipc);

    // Progress: no spinner; live region + progress bar.
    expect(screen.getByRole('dialog', { name: 'Add a folder' })).toBeTruthy();
    expect(screen.getByRole('progressbar')).toBeTruthy();

    expect(await screen.findByText('10 book files found in Kitaplarim.', {}, WAIT)).toBeTruthy();
    const rows = screen.getByLabelText('What BookSmith found').textContent ?? '';
    expect(rows).toContain('New books8');
    expect(rows).toContain('Copies of books you already have1');
    expect(rows).toContain('Can’t be read1');
    expect(rows).toContain('Other file types3');
    // The broken file name and its reason are visible; the duplicate note too.
    expect(screen.getByText('bozuk.epub')).toBeTruthy();
    expect(screen.getByText('not a valid file of its type')).toBeTruthy();
    expect(screen.getByText(/Copies are not added twice/)).toBeTruthy();
    expect(
      screen.getByText('Your files stay where they are. BookSmith only reads them.'),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add 8 books' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
  });

  it('onaydan önce hiçbir şey eklenmez; onayla ekler, bildirir ve listeyi yenilettirir', async () => {
    const ipc = createMockIpc();
    const { notify, onFinished } = open(ipc);
    fireEvent.click(await screen.findByRole('button', { name: 'Add 8 books' }, WAIT));

    expect(await screen.findByText('Adding books to your library…', {}, WAIT)).toBeTruthy();
    await waitFor(
      () => expect(notify).toHaveBeenCalledWith('Added 8 books from Kitaplarim.'),
      WAIT,
    );
    expect(onFinished).toHaveBeenCalledTimes(1);
    expect(onFinished.mock.calls[0]?.[0].root_id).not.toBeNull();
    // The folder is now registered.
    const roots = await ipc.call('roots_list');
    expect(roots.map((root) => root.name)).toEqual(['Kitaplarim']);
  });

  it('iptal: özet bekleyen iş durdurulur, klasör kaydedilmez, kitap eklenmez', async () => {
    const ipc = createMockIpc();
    const { onClose, notify } = open(ipc);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }, WAIT));

    expect(onClose).toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(await ipc.call('roots_list')).toEqual([]);
  });

  it('Esc taramayı durdurur ve pencereyi kapatır', async () => {
    const ipc = createMockIpc();
    const { onClose } = open(ipc);
    await screen.findByRole('progressbar');
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Add a folder' }), { key: 'Escape' });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('ağ yolu reddedilir ve nedeni söylenir', async () => {
    const ipc = createMockIpc();
    const { onClose } = open(ipc, { kind: 'path', path: '\\\\sunucu\\paylasim\\kitaplar' });
    const alert = await screen.findByRole('alert', {}, WAIT);
    expect(alert.textContent).toContain('The folder could not be added.');
    expect(alert.textContent).toContain('network');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('kitap dosyası bulunmayan klasörde yol gösterir ve klasörü yine de ekletir', async () => {
    const empty: ScanSummary = {
      folder_name: 'Bos',
      examined: 4,
      found: 0,
      new: 0,
      known: 0,
      duplicates: 0,
      moved: 0,
      corrupt: 0,
      unsupported: 4,
      skipped_links: 0,
      skipped_hidden: 0,
      truncated: false,
      duplicate_samples: [],
      moved_samples: [],
      corrupt_samples: [],
    };
    const ipc = createMockIpc({ folderScanSummary: empty });
    open(ipc);
    expect(await screen.findByText(/No book files were found in Bos/, {}, WAIT)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add this folder' })).toBeTruthy();
  });

  it('taşınmış kitaplar sayılır ve hiçbir şeyin kendiliğinden bağlanmadığı söylenir', async () => {
    const moved: ScanSummary = {
      folder_name: 'Yeni yer',
      examined: 3,
      found: 3,
      new: 0,
      known: 1,
      duplicates: 0,
      moved: 2,
      corrupt: 0,
      unsupported: 0,
      skipped_links: 1,
      skipped_hidden: 2,
      truncated: true,
      duplicate_samples: [],
      moved_samples: [{ file_name: 'eski-ad.pdf', detail: 'Roman' }],
      corrupt_samples: [],
    };
    const ipc = createMockIpc({ folderScanSummary: moved });
    open(ipc);
    expect(await screen.findByText('3 book files found in Yeni yer.', {}, WAIT)).toBeTruthy();
    expect(screen.getByText(/Nothing is linked on its own/)).toBeTruthy();
    expect(screen.getByText('3 hidden or linked items were skipped.')).toBeTruthy();
    expect(screen.getByText(/stopped looking after a limit/)).toBeTruthy();
    expect(screen.getByText('looks like Roman')).toBeTruthy();
  });

  it('kayıtlı klasörü yeniden tararken yeni yoksa kendiliğinden tamamlanır ve "yeni bir şey yok" der', async () => {
    const nothing: ScanSummary = {
      folder_name: 'Kitaplarim',
      examined: 5,
      found: 5,
      new: 0,
      known: 5,
      duplicates: 0,
      moved: 0,
      corrupt: 0,
      unsupported: 0,
      skipped_links: 0,
      skipped_hidden: 0,
      truncated: false,
      duplicate_samples: [],
      moved_samples: [],
      corrupt_samples: [],
    };
    const ipc = createMockIpc({
      folderScanSummary: nothing,
      roots: [
        {
          id: 'r1',
          path: 'C:\\Kitaplarim',
          name: 'Kitaplarim',
          added_at: '2026-11-01T10:00:00Z',
          last_scan_at: null,
          book_count: 5,
          reachable: true,
        },
      ],
    });
    const { notify } = open(ipc, { kind: 'root', rootId: 'r1' });
    await waitFor(() => expect(notify).toHaveBeenCalledWith('Nothing new in Kitaplarim.'), WAIT);
  });

  it('Türkçe metinler gerçek çeviridir', async () => {
    setLanguage('tr');
    const ipc = createMockIpc();
    open(ipc);
    expect(
      await screen.findByText('Kitaplarim içinde 10 kitap dosyası bulundu.', {}, WAIT),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: '8 kitabı ekle' })).toBeTruthy();
    expect(screen.getByText('türüne uygun geçerli bir dosya değil')).toBeTruthy();
  });
});
