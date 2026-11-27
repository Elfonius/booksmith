/**
 * Data section: export notes to a file, import from a file, the list of automatic backups and
 * "Restore from this backup", plus "Library folders" (`RootsSection`).
 *
 * Bound to the Settings > Data and backup tab. The component talks only through the `Ipc` prop, and the file
 * pickers are the save/open dialogs on the **Rust** side; the renderer sees no raw path,
 * it only receives a single-use token. The write is done in the Rust command
 * (`export_annotations_to_file`); there is no file system here.
 *
 * When the Markdown export format is chosen `bookId` is required: the existing
 * Markdown generator writes one book's notebook. JSON carries the whole library.
 * The import report puts the added/skipped counts in the notification.
 */

import { useEffect, useState, type ReactNode } from 'react';

import { formatDate, getLanguage, subscribeLanguage, t, type Language } from '../../i18n';
import { isIpcError, type BackupSummary, type Ipc } from '../../ipc';
import { errorKeyOf } from '../../ipc/errorKey';
import { ThemedSelect, type SelectOption } from '../../shell/Select';
import { useToast } from '../../shell/ui';
import { RESTORE_DONE_KEY, RestoreDialog } from '../roots/RestoreDialog';
import { RootsSection } from '../roots/RootsSection';
import '../../styles/data-section.css';

type ExportFormat = 'json' | 'markdown';

const FORMAT_VALUES: readonly ExportFormat[] = ['json', 'markdown'];

/** Backup date format: Intl options are not visible text. */
const BACKUP_DATE_FORMAT: Intl.DateTimeFormatOptions = {
  dateStyle: 'medium',
  timeStyle: 'short',
};

/** So date/size formats refresh when the language changes (i18n contract). */
function useLanguage(): Language {
  const [language, setCurrent] = useState<Language>(() => getLanguage());
  useEffect(() => subscribeLanguage(() => setCurrent(getLanguage())), []);
  return language;
}

/** Converts bytes to a unit readable in the local language (`Intl`, no embedded text). */
function formatBytes(value: number, language: Language): string {
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte'] as const;
  let amount = value;
  let index = 0;
  while (amount >= 1024 && index < units.length - 1) {
    amount /= 1024;
    index += 1;
  }
  return new Intl.NumberFormat(language, {
    style: 'unit',
    unit: units[index] ?? units[0],
    unitDisplay: 'short',
    maximumFractionDigits: 1,
  }).format(amount);
}

export interface DataSectionProps {
  ipc: Ipc;
  /**
   * The book for the Markdown export. If not given, the Markdown choice tells the user
   * to pick a book; JSON exports the whole library.
   */
  bookId?: string;
  /**
   * Books selectable for Markdown (Settings wiring): if given, a book picker appears
   * for the Markdown format and the chosen book is used when there is no `bookId`.
   */
  books?: readonly { id: string; title: string }[];
  /**
   * In Smithy the heading is written in UPPERCASE as a pixel label (same language as the Settings section headings);
   * with `toLocaleUpperCase(lang)`, no CSS `text-transform` (Turkish İ/I).
   */
  pixelCase?: boolean;
}

export function DataSection({
  ipc,
  bookId,
  books,
  pixelCase = false,
}: DataSectionProps): ReactNode {
  const toast = useToast();
  const language = useLanguage();
  const [format, setFormat] = useState<ExportFormat>('json');
  const [busy, setBusy] = useState(false);
  const [pickedBook, setPickedBook] = useState<string | null>(null);
  const [backups, setBackups] = useState<BackupSummary[] | null>(null);
  const [backupsFailed, setBackupsFailed] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [restoring, setRestoring] = useState<BackupSummary | null>(null);

  // After a restore the front end reloads; report the result once.
  useEffect(() => {
    let when: string | null = null;
    try {
      when = window.sessionStorage.getItem(RESTORE_DONE_KEY);
      if (when !== null) window.sessionStorage.removeItem(RESTORE_DONE_KEY);
    } catch {
      // Storage is disabled: the notification is skipped.
    }
    if (when !== null) {
      toast(t('restore.done', { when: formatDate(new Date(when), BACKUP_DATE_FORMAT) }));
    }
  }, [toast]);

  useEffect(() => {
    let active = true;
    setBackups(null);
    setBackupsFailed(false);
    ipc.call('backups_list').then(
      (rows) => {
        if (active) setBackups(rows);
      },
      () => {
        if (active) setBackupsFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [ipc, reloadToken]);

  const options: SelectOption<ExportFormat>[] = FORMAT_VALUES.map((value) => ({
    value,
    label: t(value === 'json' ? 'data.format.json' : 'data.format.markdown'),
  }));

  const reasonOf = (error: unknown): string =>
    t(errorKeyOf(isIpcError(error) ? error.code : 'unknown'));

  const markdownBook = bookId ?? pickedBook ?? books?.[0]?.id;
  const bookOptions: SelectOption<string>[] = (books ?? []).map((book) => ({
    value: book.id,
    label: book.title,
  }));
  const showBookPicker = format === 'markdown' && bookId === undefined && bookOptions.length > 0;

  const exportNotes = async (): Promise<void> => {
    if (format === 'markdown' && markdownBook === undefined) {
      toast(t('data.markdown.needsBook'));
      return;
    }
    setBusy(true);
    try {
      const extension = format === 'json' ? 'json' : 'md';
      let grant: string | null;
      try {
        grant = await ipc.pickSaveFile({
          title: t('data.export.title'),
          filterName: t(format === 'json' ? 'data.filter.json' : 'data.filter.markdown'),
          extensions: [extension],
          defaultPath: `booksmith-notes.${extension}`,
        });
      } catch {
        toast(t('data.picker.failed'));
        return;
      }
      if (grant === null) return;
      try {
        await ipc.call('export_annotations_to_file', {
          bookId: format === 'markdown' ? (markdownBook ?? null) : (bookId ?? null),
          format,
          grant,
        });
        toast(t('data.export.done'));
      } catch (error: unknown) {
        toast(t('data.export.failed', { reason: reasonOf(error) }));
      }
    } finally {
      setBusy(false);
    }
  };

  const importNotes = async (): Promise<void> => {
    setBusy(true);
    try {
      let grant: string | null;
      try {
        grant = await ipc.pickOpenFile({
          title: t('data.import.title'),
          filterName: t('data.filter.json'),
          extensions: ['json'],
        });
      } catch {
        toast(t('data.picker.failed'));
        return;
      }
      if (grant === null) return;
      try {
        const report = await ipc.call('import_annotations_from_file', { grant });
        toast(
          t('data.import.done', {
            added: report.annotations_added,
            skipped: report.annotations_skipped,
          }),
        );
      } catch (error: unknown) {
        toast(t('data.import.failed', { reason: reasonOf(error) }));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="bs-data" aria-labelledby="bs-data-title" aria-busy={busy}>
      <div className="bs-data-head">
        <h2 id="bs-data-title" className="bs-ptitle">
          {pixelCase ? t('data.title').toLocaleUpperCase(language) : t('data.title')}
        </h2>
        <p className="bs-pn">{t('data.hint')}</p>
      </div>

      <div className="bs-data-controls">
        <ThemedSelect
          id="bs-data-format"
          label={t('data.format')}
          value={format}
          options={options}
          onChange={(value) => setFormat(value === 'markdown' ? 'markdown' : 'json')}
          disabled={busy}
        />
        {showBookPicker ? (
          <ThemedSelect
            id="bs-data-book"
            label={t('data.book')}
            value={markdownBook ?? ''}
            options={bookOptions}
            onChange={setPickedBook}
            disabled={busy}
          />
        ) : null}
        <button
          type="button"
          className="bs-btn bs-btn-primary"
          onClick={exportNotes}
          disabled={busy}
        >
          {t('data.export')}
        </button>
        <button type="button" className="bs-btn bs-btn-plate" onClick={importNotes} disabled={busy}>
          {t('data.import')}
        </button>
      </div>

      <div className="bs-data-backups">
        <h3 className="bs-ph">{t('data.backups')}</h3>
        <p className="bs-pn">{t('data.backups.hint')}</p>
        {backupsFailed ? (
          <div className="bs-data-backups-state">
            <p className="bs-pn" role="status">
              {t('data.backups.failed')}
            </p>
            <button
              type="button"
              className="bs-btn bs-btn-quiet"
              onClick={() => setReloadToken((value) => value + 1)}
            >
              {t('data.backups.retry')}
            </button>
          </div>
        ) : backups === null ? (
          <p className="bs-pn" role="status">
            {t('data.backups.loading')}
          </p>
        ) : backups.length === 0 ? (
          <p className="bs-pn">{t('data.backups.empty')}</p>
        ) : (
          <ul className="bs-data-backup-list" aria-label={t('data.backups')}>
            {backups.map((backup) => (
              <li className="bs-data-backup" key={backup.name}>
                <span className="bs-data-backup-name">{backup.name}</span>
                <span className="bs-data-backup-meta">
                  {formatDate(new Date(backup.created_at), BACKUP_DATE_FORMAT)}
                </span>
                <span className="bs-data-backup-meta">
                  {formatBytes(backup.size_bytes, language)}
                </span>
                <span className="bs-data-backup-kind">
                  {t(
                    backup.kind === 'premigrate'
                      ? 'data.backup.kind.premigrate'
                      : backup.kind === 'prerestore'
                        ? 'data.backup.kind.prerestore'
                        : 'data.backup.kind.daily',
                  )}
                </span>
                <button
                  type="button"
                  className="bs-btn bs-btn-plate bs-data-backup-act"
                  aria-label={t('restore.action.label', { name: backup.name })}
                  disabled={busy}
                  onClick={() => setRestoring(backup)}
                >
                  {t('restore.action')}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {restoring === null ? null : (
        <RestoreDialog ipc={ipc} backup={restoring} onClose={() => setRestoring(null)} />
      )}

      <RootsSection ipc={ipc} />
    </section>
  );
}
