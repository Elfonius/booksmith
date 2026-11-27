/**
 * "Restore from this backup" confirmation window: the backup's date, book/note counts and
 * the current state side by side; before restoring, a safety backup of the current library is taken and this is stated.
 * No restart is needed: on success the front end reloads itself (`reload`). An error always says
 * "library unchanged" or "restored to its old state"; there is no silent failure.
 *
 * Business rules are in Rust (`booksmith-store::restore`): validation, safety backup, copy, migration, rollback.
 */

import { useEffect, useState, type ReactNode } from 'react';

import { formatDate, t } from '../../i18n';
import { isIpcError, type BackupSummary, type Ipc, type RestorePreview } from '../../ipc';
import { errorKeyOf } from '../../ipc/errorKey';
import { Dialog, type DialogAction } from '../../shell/ui';
import { useLanguage } from '../workshop/hooks';
import '../../styles/roots.css';

/** Marker left for the notification after the reload (session storage). */
export const RESTORE_DONE_KEY = 'bs.restore.done';

const WHEN_FORMAT: Intl.DateTimeFormatOptions = { dateStyle: 'long', timeStyle: 'short' };

export interface RestoreDialogProps {
  ipc: Ipc;
  backup: BackupSummary;
  onClose: () => void;
  /** Reloads the front end after success; tests fake it. */
  reload?: () => void;
}

function Counts({ books, notes }: { books: number; notes: number }): ReactNode {
  return (
    <>
      {t('restore.books', { count: books })}
      {' · '}
      {t('restore.notes', { count: notes })}
    </>
  );
}

export function RestoreDialog({
  ipc,
  backup,
  onClose,
  reload = () => window.location.reload(),
}: RestoreDialogProps): ReactNode {
  useLanguage();
  const [preview, setPreview] = useState<RestorePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  useEffect(() => {
    let active = true;
    ipc.call('backup_restore_preview', { name: backup.name }).then(
      (row) => {
        if (active) setPreview(row);
      },
      (thrown: unknown) => {
        if (active) setError(t(errorKeyOf(isIpcError(thrown) ? thrown.code : 'unknown')));
      },
    );
    return () => {
      active = false;
    };
  }, [ipc, backup.name]);

  const when = formatDate(new Date(backup.created_at), WHEN_FORMAT);

  const restore = async (): Promise<void> => {
    setWorking(true);
    setError(null);
    try {
      await ipc.call('backup_restore', { name: backup.name });
      try {
        window.sessionStorage.setItem(RESTORE_DONE_KEY, backup.created_at);
      } catch {
        // Storage is disabled: only the "restored" notification is skipped, the restore is complete.
      }
      reload();
    } catch (thrown: unknown) {
      setWorking(false);
      const reason = t(errorKeyOf(isIpcError(thrown) ? thrown.code : 'unknown'));
      setError(t('restore.failed', { reason }));
    }
  };

  const actions: DialogAction[] = [
    { label: t('restore.cancel'), disabled: working },
    {
      label: t('restore.confirm'),
      primary: true,
      disabled: preview === null || working,
      keepOpen: true,
      onClick: () => void restore(),
    },
  ];

  let body: ReactNode;
  if (preview === null && error === null) {
    body = (
      <div aria-busy="true">
        <p role="status">{t('restore.loading')}</p>
        <div className="bs-roots-skel" aria-hidden="true">
          <span className="bs-skel" />
          <span className="bs-skel" />
        </div>
      </div>
    );
  } else if (preview === null) {
    body = <p role="alert">{error}</p>;
  } else {
    body = (
      <>
        <dl className="bs-roots-sum">
          <div className="bs-roots-row">
            <dt>{t('restore.then', { when })}</dt>
            <dd>
              <Counts books={preview.books} notes={preview.annotations} />
            </dd>
          </div>
          <div className="bs-roots-row">
            <dt>{t('restore.now')}</dt>
            <dd>
              <Counts books={preview.current_books} notes={preview.current_annotations} />
            </dd>
          </div>
        </dl>
        <p>{t('restore.safety')}</p>
        <p className="bs-pn">{t('restore.warn', { when })}</p>
        {preview.needs_migration ? <p className="bs-pn">{t('restore.migrate')}</p> : null}
        {preview.foreign_paths.length > 0 ? (
          <div className="bs-pn">
            <p>{t('restore.foreign', { count: preview.foreign_paths.length })}</p>
            <ul>
              {preview.foreign_paths.slice(0, 5).map((path) => (
                <li key={path}>
                  <code>{path}</code>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <p className="bs-pn">{t('restore.reload')}</p>
        {working ? (
          <p role="status" aria-live="polite">
            {t('restore.working')}
          </p>
        ) : null}
        {error === null ? null : <p role="alert">{error}</p>}
      </>
    );
  }
  return (
    <Dialog
      title={t('restore.title')}
      body={body}
      actions={actions}
      onClose={onClose}
      className="bs-roots-dlg"
    />
  );
}
