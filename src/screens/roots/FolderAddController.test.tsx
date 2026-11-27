// @vitest-environment jsdom
/**
 * Folder-add controller: request event → folder picker → summary window; picker cancel; at launch
 * the "N new books found — add" suggestion (only counts, never adds on its own, once per session).
 */

import { act, fireEvent, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { setLanguage } from '../../i18n';
import { createMockIpc } from '../../ipc';
import { fakeIpc, renderWithIpc } from '../../test/render';
import {
  ADD_FOLDER_EVENT,
  ADD_FOLDER_PARAM,
  getNewFound,
  requestAddFolder,
  setNewFound,
} from './events';
import {
  FolderAddController,
  STARTUP_CHECK_DELAY_MS,
  resetStartupCheckForTest,
} from './FolderAddController';

beforeEach(() => {
  setLanguage('en');
  setNewFound([]);
  resetStartupCheckForTest();
  window.history.replaceState(null, '', '/');
});

describe('FolderAddController', () => {
  it('olay gelince klasör seçiciyi açar ve seçilen klasörün özetini gösterir', async () => {
    const ipc = createMockIpc({ pickedFolder: 'C:\\Kitaplarim' });
    renderWithIpc(<FolderAddController ipc={ipc} />, ipc);
    expect(screen.queryByRole('dialog')).toBeNull();

    act(() => requestAddFolder());

    expect(await screen.findByRole('dialog', { name: 'Add a folder' })).toBeTruthy();
    expect(
      await screen.findByText('10 book files found in Kitaplarim.', {}, { timeout: 4000 }),
    ).toBeTruthy();
  });

  it('seçici iptal edilirse kütüphane değişmez ve nazik bildirim çıkar', async () => {
    const ipc = createMockIpc({ pickedFolder: null });
    renderWithIpc(<FolderAddController ipc={ipc} />, ipc);
    act(() => requestAddFolder());
    expect(
      await screen.findByText('No folder was chosen. Your library was not changed.'),
    ).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('seçici açılamazsa yol gösterir', async () => {
    const base = createMockIpc();
    const ipc = {
      ...base,
      pickFolder: async () => {
        throw new Error('dialog');
      },
    };
    renderWithIpc(<FolderAddController ipc={ipc} />, ipc);
    act(() => requestAddFolder());
    expect(await screen.findByText('The folder picker could not open. Try again.')).toBeTruthy();
  });

  it('`?addFolder=1` işareti bir kez tüketilir ve akışı başlatır', async () => {
    window.history.replaceState(null, '', `/?view=library&${ADD_FOLDER_PARAM}=1`);
    const ipc = createMockIpc({ pickedFolder: 'C:\\Kitaplarim' });
    renderWithIpc(<FolderAddController ipc={ipc} />, ipc);
    expect(await screen.findByRole('dialog', { name: 'Add a folder' })).toBeTruthy();
    expect(window.location.search).not.toContain(ADD_FOLDER_PARAM);
  });

  it('olay `rootId` taşırsa seçici açılmadan o klasörü yeniden tarar', async () => {
    const pick = vi.fn(async () => null);
    const base = createMockIpc({
      roots: [
        {
          id: 'r1',
          path: 'C:\\Kitaplarim',
          name: 'Kitaplarim',
          added_at: '2026-11-01T10:00:00Z',
          last_scan_at: null,
          book_count: 3,
          reachable: true,
        },
      ],
    });
    const ipc = { ...base, pickFolder: pick };
    renderWithIpc(<FolderAddController ipc={ipc} />, ipc);
    act(() => {
      window.dispatchEvent(new CustomEvent(ADD_FOLDER_EVENT, { detail: { rootId: 'r1' } }));
    });
    expect(await screen.findByRole('dialog', { name: 'Add a folder' })).toBeTruthy();
    expect(pick).not.toHaveBeenCalled();
  });

  it('açılışta yeni kitap varsa öneri bildirimi çıkar; hiçbir şey kendiliğinden eklenmez', async () => {
    vi.useFakeTimers();
    try {
      const ipc = createMockIpc({
        newFound: [
          { root_id: 'r1', name: 'Kitaplarim', count: 4 },
          { root_id: 'r2', name: 'Roman', count: 1 },
        ],
      });
      renderWithIpc(<FolderAddController ipc={ipc} startupCheck />, ipc);
      expect(ipc.callCount('roots_check_new')).toBe(0);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(STARTUP_CHECK_DELAY_MS + 50);
      });

      expect(ipc.callCount('roots_check_new')).toBe(1);
      expect(screen.getByText('4 new books found in Kitaplarim.')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Add' })).toBeTruthy();
      expect(getNewFound()).toHaveLength(2);
      // No scan/import started.
      expect(ipc.callCount('roots_scan_start')).toBe(0);
      expect(ipc.callCount('roots_scan_import')).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('öneri bildirimindeki Ekle, klasörü özetle birlikte açar (onaysız ekleme yok)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const ipc = createMockIpc({
        newFound: [{ root_id: 'r1', name: 'Kitaplarim', count: 4 }],
        roots: [
          {
            id: 'r1',
            path: 'C:\\Kitaplarim',
            name: 'Kitaplarim',
            added_at: '2026-11-01T10:00:00Z',
            last_scan_at: null,
            book_count: 3,
            reachable: true,
          },
        ],
      });
      renderWithIpc(<FolderAddController ipc={ipc} startupCheck />, ipc);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(STARTUP_CHECK_DELAY_MS + 50);
      });
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));
      expect(await screen.findByRole('dialog', { name: 'Add a folder' })).toBeTruthy();
      expect(ipc.callCount('roots_scan_import')).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('açılış denetimi oturumda bir kez yapılır ve hata olursa sessiz geçer', async () => {
    vi.useFakeTimers();
    try {
      const calls = { count: 0 };
      const ipc = fakeIpc({
        roots_check_new: async () => {
          calls.count += 1;
          throw new Error('disk');
        },
      });
      const first = renderWithIpc(<FolderAddController ipc={ipc} startupCheck />, ipc);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(STARTUP_CHECK_DELAY_MS + 50);
      });
      first.unmount();
      renderWithIpc(<FolderAddController ipc={ipc} startupCheck />, ipc);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(STARTUP_CHECK_DELAY_MS + 50);
      });
      expect(calls.count).toBe(1);
      expect(screen.queryByRole('alert')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('startupCheck kapalıyken (Ayarlar) açılış denetimi yapılmaz', async () => {
    vi.useFakeTimers();
    try {
      const ipc = createMockIpc();
      renderWithIpc(<FolderAddController ipc={ipc} />, ipc);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(STARTUP_CHECK_DELAY_MS * 2);
      });
      expect(ipc.callCount('roots_check_new')).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
