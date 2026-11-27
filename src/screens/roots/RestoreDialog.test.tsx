// @vitest-environment jsdom
/**
 * Restore-from-backup confirmation window: preview (backup and current counts side by side), the safety backup
 * and the "no restart needed" explanation, confirm → reload, cancel, error (library unchanged).
 */

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { formatDate, setLanguage } from '../../i18n';
import { createMockIpc, type BackupSummary, type RestorePreview } from '../../ipc';
import { fakeIpc, renderWithIpc } from '../../test/render';
import { RESTORE_DONE_KEY, RestoreDialog } from './RestoreDialog';

const BACKUP: BackupSummary = {
  name: 'booksmith-20261105-101530.db',
  size_bytes: 1024,
  created_at: '2026-11-05T10:15:30',
  kind: 'daily',
};

const PREVIEW: RestorePreview = {
  name: BACKUP.name,
  created_at: BACKUP.created_at,
  kind: 'daily',
  schema_version: 6,
  books: 12,
  annotations: 87,
  current_books: 14,
  current_annotations: 91,
  needs_migration: false,
  foreign_paths: [],
};

beforeEach(() => {
  setLanguage('en');
  window.sessionStorage.clear();
});

describe('RestoreDialog', () => {
  it('yedeğin ve şimdiki durumun sayılarını yan yana gösterir ve güvenlik yedeğini söyler', async () => {
    const ipc = createMockIpc({ backups: [BACKUP], restorePreviews: { [BACKUP.name]: PREVIEW } });
    renderWithIpc(<RestoreDialog ipc={ipc} backup={BACKUP} onClose={vi.fn()} />, ipc);

    expect(screen.getByRole('dialog', { name: 'Restore from this backup?' })).toBeTruthy();
    expect(screen.getByText('Reading the backup…')).toBeTruthy();
    const when = formatDate(new Date(BACKUP.created_at), { dateStyle: 'long', timeStyle: 'short' });
    expect(await screen.findByText(`This backup (${when})`)).toBeTruthy();
    expect(screen.getByText('12 books · 87 notes')).toBeTruthy();
    expect(screen.getByText('14 books · 91 notes')).toBeTruthy();
    expect(screen.getByText(/saves your library as it is now, as a safety backup/)).toBeTruthy();
    expect(
      screen.getByText(
        new RegExp(`after ${when.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} will not be`),
      ),
    ).toBeTruthy();
    expect(screen.getByText(/You don’t need to restart it/)).toBeTruthy();
    expect(screen.queryByText(/older version/)).toBeNull();
  });

  it('eski şemalı yedekte güncelleneceğini söyler', async () => {
    const ipc = createMockIpc({
      backups: [BACKUP],
      restorePreviews: { [BACKUP.name]: { ...PREVIEW, schema_version: 5, needs_migration: true } },
    });
    renderWithIpc(<RestoreDialog ipc={ipc} backup={BACKUP} onClose={vi.fn()} />, ipc);
    expect(await screen.findByText(/older version/)).toBeTruthy();
  });

  it('onaylayınca geri yükler, bildirim için işaret bırakır ve ön yüzü yeniden yükler', async () => {
    const ipc = createMockIpc({ backups: [BACKUP], restorePreviews: { [BACKUP.name]: PREVIEW } });
    const reload = vi.fn();
    renderWithIpc(
      <RestoreDialog ipc={ipc} backup={BACKUP} onClose={vi.fn()} reload={reload} />,
      ipc,
    );
    const confirm = await screen.findByRole('button', { name: 'Restore' });
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
    expect(ipc.portableProbe.restored).toEqual([]);

    fireEvent.click(confirm);

    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(ipc.portableProbe.restored).toEqual([BACKUP.name]);
    expect(window.sessionStorage.getItem(RESTORE_DONE_KEY)).toBe(BACKUP.created_at);
  });

  it('vazgeç: hiçbir şey geri yüklenmez', async () => {
    const ipc = createMockIpc({ backups: [BACKUP], restorePreviews: { [BACKUP.name]: PREVIEW } });
    const onClose = vi.fn();
    renderWithIpc(<RestoreDialog ipc={ipc} backup={BACKUP} onClose={onClose} />, ipc);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalled();
    expect(ipc.portableProbe.restored).toEqual([]);
  });

  it('daha yeni şemalı yedek önizlemede reddedilir: neden söylenir, geri yükleme düğmesi kapalı', async () => {
    const ipc = fakeIpc({
      backup_restore_preview: async () => {
        throw { code: 'backup-too-new', message: 'newer' };
      },
    });
    renderWithIpc(<RestoreDialog ipc={ipc} backup={BACKUP} onClose={vi.fn()} />, ipc);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('newer BookSmith');
    expect(alert.textContent).toContain('Your library was not changed.');
    expect((screen.getByRole('button', { name: 'Restore' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('geri yükleme düşerse kütüphanenin eski hâline döndüğünü söyler ve yeniden yüklemez', async () => {
    const ipc = fakeIpc({
      backup_restore_preview: async () => PREVIEW,
      backup_restore: async () => {
        throw { code: 'restore-failed', message: 'x' };
      },
    });
    const reload = vi.fn();
    renderWithIpc(
      <RestoreDialog ipc={ipc} backup={BACKUP} onClose={vi.fn()} reload={reload} />,
      ipc,
    );
    const confirm = await screen.findByRole('button', { name: 'Restore' });
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(confirm);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('put back as it was');
    expect(reload).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem(RESTORE_DONE_KEY)).toBeNull();
  });

  it('Türkçe', async () => {
    setLanguage('tr');
    const ipc = createMockIpc({ backups: [BACKUP], restorePreviews: { [BACKUP.name]: PREVIEW } });
    renderWithIpc(<RestoreDialog ipc={ipc} backup={BACKUP} onClose={vi.fn()} />, ipc);
    expect(await screen.findByText('12 kitap · 87 not')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Bu yedekten geri yüklensin mi?' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Geri yükle' })).toBeTruthy();
  });
});
