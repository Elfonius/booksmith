// @vitest-environment jsdom
/**
 * Settings > Data > Library folders: list, rescan, remove (books stay), empty state,
 * inaccessible folder, the "N new books found — add" row.
 */

import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { setLanguage } from '../../i18n';
import { createMockIpc, type LibraryRootInfo } from '../../ipc';
import { renderWithIpc } from '../../test/render';
import { ADD_FOLDER_EVENT, setNewFound } from './events';
import { RootsSection } from './RootsSection';

const ROOT: LibraryRootInfo = {
  id: 'r1',
  path: 'D:\\Kitaplar',
  name: 'Kitaplar',
  added_at: '2026-11-01T10:00:00Z',
  last_scan_at: '2026-11-10T09:30:00Z',
  book_count: 1,
  reachable: true,
};

beforeEach(() => {
  setLanguage('en');
  setNewFound([]);
});

afterEach(() => {
  setNewFound([]);
});

describe('RootsSection', () => {
  it('klasörleri ad, yol, kitap sayısı ve son bakışla listeler', async () => {
    const ipc = createMockIpc({
      roots: [
        ROOT,
        { ...ROOT, id: 'r2', name: 'Roman', path: 'E:\\Roman', book_count: 12, last_scan_at: null },
      ],
    });
    renderWithIpc(<RootsSection ipc={ipc} />, ipc);

    expect(await screen.findByText('Kitaplar')).toBeTruthy();
    expect(screen.getByText('D:\\Kitaplar')).toBeTruthy();
    expect(screen.getByText(/1 book · Last checked/)).toBeTruthy();
    expect(screen.getByText('12 books · Not checked yet')).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Library folders' })).toBeTruthy();
  });

  it('boş durum yol gösterir', async () => {
    const ipc = createMockIpc();
    renderWithIpc(<RootsSection ipc={ipc} />, ipc);
    expect(await screen.findByText(/No folders yet/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add a folder…' })).toBeTruthy();
  });

  it('"Klasör ekle" ve "Yeniden tara" ilgili akışı başlatır (olay)', async () => {
    const ipc = createMockIpc({ roots: [ROOT] });
    const seen: (string | undefined)[] = [];
    const listener = (event: Event): void => {
      seen.push((event as CustomEvent<{ rootId?: string }>).detail.rootId);
    };
    window.addEventListener(ADD_FOLDER_EVENT, listener);
    try {
      renderWithIpc(<RootsSection ipc={ipc} />, ipc);
      await screen.findByText('Kitaplar');
      fireEvent.click(screen.getByRole('button', { name: 'Add a folder…' }));
      fireEvent.click(screen.getByRole('button', { name: 'Rescan Kitaplar' }));
    } finally {
      window.removeEventListener(ADD_FOLDER_EVENT, listener);
    }
    expect(seen).toEqual([undefined, 'r1']);
  });

  it('kaldırma onay ister, kitaplara ve dosyalara dokunulmadığını söyler ve yalnız klasörü siler', async () => {
    const ipc = createMockIpc({ roots: [ROOT] });
    renderWithIpc(<RootsSection ipc={ipc} />, ipc);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Kitaplar' }));

    expect(screen.getByRole('dialog', { name: 'Stop watching Kitaplar?' })).toBeTruthy();
    expect(
      screen.getByText(/Your books, notes and progress stay exactly as they are/),
    ).toBeTruthy();
    expect(ipc.portableProbe.removedRoots).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Stop watching' }));
    await waitFor(() => expect(ipc.portableProbe.removedRoots).toEqual(['r1']));
    expect(await screen.findByText(/No folders yet/)).toBeTruthy();
  });

  it('vazgeç: hiçbir şey kaldırılmaz', async () => {
    const ipc = createMockIpc({ roots: [ROOT] });
    renderWithIpc(<RootsSection ipc={ipc} />, ipc);
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Kitaplar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(ipc.portableProbe.removedRoots).toEqual([]);
    expect(screen.getByText('Kitaplar')).toBeTruthy();
  });

  it('erişilemeyen klasör uyarılır ve yeniden taranamaz', async () => {
    const ipc = createMockIpc({ roots: [{ ...ROOT, reachable: false }] });
    renderWithIpc(<RootsSection ipc={ipc} />, ipc);
    expect(await screen.findByText(/Can’t be reached right now/)).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: 'Rescan Kitaplar' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('açılışta bulunan yeni kitaplar satırda öneri olarak çıkar; kendiliğinden eklenmez', async () => {
    const ipc = createMockIpc({ roots: [ROOT] });
    renderWithIpc(<RootsSection ipc={ipc} />, ipc);
    await screen.findByText('Kitaplar');
    act(() => setNewFound([{ root_id: 'r1', name: 'Kitaplar', count: 3 }]));
    expect(await screen.findByText(/3 new books found in Kitaplar\./)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Add' }).length).toBeGreaterThan(0);
  });

  it('liste yüklenemezse nazik hata gösterir', async () => {
    const ipc = createMockIpc();
    const broken = {
      ...ipc,
      call: () => Promise.reject(new Error('boom')),
    } as unknown as typeof ipc;
    renderWithIpc(<RootsSection ipc={broken} />, broken);
    expect(await screen.findByText('The folders could not be listed.')).toBeTruthy();
  });

  it('Türkçe', async () => {
    setLanguage('tr');
    const ipc = createMockIpc({ roots: [ROOT] });
    renderWithIpc(<RootsSection ipc={ipc} />, ipc);
    expect(await screen.findByText('Kütüphane klasörleri')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Kitaplar klasörünü yeniden tara' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Klasör ekle…' })).toBeTruthy();
  });
});
