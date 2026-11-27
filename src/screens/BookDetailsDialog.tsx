/**
 * "Edit details": the book's title, author and series change ONLY in the BookSmith database;
 * the book file NEVER changes. Cleaning, empty title → file name, `fold` sort keys and
 * keeping the original values are in Rust (`book_details_set`); this component only draws the form.
 * "Revert to the file's info" writes the original values back (`book_details_reset`). An empty title disables Save.
 * When there is no real IPC (prototype mode, `mock`) the change stays only in memory and reset is not offered.
 */

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';

import { t } from '../i18n';
import type { BookEditDetails, Ipc } from '../ipc';
import { Dialog, useToast } from '../shell/ui';
import type { LibraryBook } from './libraryData';
import '../styles/collections.css';
import '../styles/typography.css';

const TITLE_MAX = 300;
const AUTHOR_MAX = 200;

export interface BookDetailsDialogProps {
  ipc: Ipc;
  /** Prototype mode: no IPC call, the change is only in memory. */
  mock: boolean;
  book: Pick<LibraryBook, 'id' | 'title' | 'author'>;
  onClose: () => void;
  /** Save or reset finished: the library row is refreshed with the current values. */
  onChanged: (next: { title: string; author: string | null }) => void;
}

function blankToNull(value: string): string | null {
  return value.trim() === '' ? null : value;
}

export function BookDetailsDialog({
  ipc,
  mock,
  book,
  onClose,
  onChanged,
}: BookDetailsDialogProps): ReactNode {
  const toast = useToast();
  const [details, setDetails] = useState<BookEditDetails | null>(() =>
    mock
      ? {
          id: book.id,
          title: book.title,
          author: book.author,
          series: null,
          file_name: book.title,
          edited: false,
          original_title: book.title,
          original_author: book.author,
          original_series: null,
        }
      : null,
  );
  const [failed, setFailed] = useState(false);
  const [title, setTitle] = useState(book.title);
  const [author, setAuthor] = useState(book.author ?? '');
  const [series, setSeries] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const busyRef = useRef(false);

  useEffect(() => {
    if (mock) return;
    let active = true;
    ipc.call('book_details_get', { bookId: book.id }).then(
      (row) => {
        if (!active) return;
        setDetails(row);
        setTitle(row.title);
        setAuthor(row.author ?? '');
        setSeries(row.series ?? '');
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [book.id, ipc, mock]);

  const ready = details !== null;
  useEffect(() => {
    if (!ready) return;
    titleRef.current?.focus();
    titleRef.current?.select();
  }, [ready]);

  const blank = title.trim() === '';
  const unchanged =
    details !== null &&
    title.trim() === details.title &&
    author.trim() === (details.author ?? '') &&
    series.trim() === (details.series ?? '');

  const finish = (next: { title: string; author: string | null }, message: string): void => {
    onChanged(next);
    toast(message);
    onClose();
  };

  const save = async (): Promise<void> => {
    if (busyRef.current || details === null || blank) return;
    busyRef.current = true;
    setBusy(true);
    setError(false);
    try {
      const next: BookEditDetails = mock
        ? {
            ...details,
            title: title.trim(),
            author: blankToNull(author)?.trim() ?? null,
            series: blankToNull(series)?.trim() ?? null,
          }
        : await ipc.call('book_details_set', {
            bookId: book.id,
            title,
            author: blankToNull(author),
            series: blankToNull(series),
          });
      finish(
        { title: next.title, author: next.author },
        t('bookedit.saved', { title: next.title }),
      );
    } catch {
      setError(true);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const reset = async (): Promise<void> => {
    if (busyRef.current || details === null || mock) return;
    busyRef.current = true;
    setBusy(true);
    setError(false);
    try {
      const next = await ipc.call('book_details_reset', { bookId: book.id });
      finish(
        { title: next.title, author: next.author },
        t('bookedit.restored', { title: next.title }),
      );
    } catch {
      setError(true);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  let body: ReactNode;
  if (failed) {
    body = (
      <p className="bs-col-error" role="alert">
        {t('bookedit.error')}
      </p>
    );
  } else if (details === null) {
    body = (
      <div aria-busy="true">
        <p className="bs-sr" role="status">
          {t('bookedit.loading')}
        </p>
        {[0, 1, 2].map((index) => (
          <span
            className={`bs-col-skel-row${index % 3 === 0 ? ' short' : ''}`}
            aria-hidden="true"
            key={`skeleton-${index}`}
          />
        ))}
      </div>
    );
  } else {
    body = (
      <form
        className="bs-bd-form"
        data-bs-book-details=""
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void save();
        }}
      >
        <label className="bs-col-label">
          {t('bookedit.f.title')}
          <input
            ref={titleRef}
            className="bs-col-input"
            type="text"
            name="title"
            maxLength={TITLE_MAX}
            value={title}
            aria-invalid={blank ? 'true' : 'false'}
            aria-describedby={blank ? 'bs-bd-title-err' : undefined}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        {blank ? (
          <p className="bs-col-error" id="bs-bd-title-err" role="alert">
            {t('bookedit.title.empty')}
          </p>
        ) : null}
        <label className="bs-col-label">
          {t('bookedit.f.author')}
          <input
            className="bs-col-input"
            type="text"
            name="author"
            maxLength={AUTHOR_MAX}
            value={author}
            onChange={(event) => setAuthor(event.target.value)}
          />
        </label>
        <label className="bs-col-label">
          {t('bookedit.f.series')}
          <input
            className="bs-col-input"
            type="text"
            name="series"
            maxLength={AUTHOR_MAX}
            value={series}
            onChange={(event) => setSeries(event.target.value)}
          />
        </label>
        <p className="bs-col-hint">{t('bookedit.hint')}</p>
        {details.edited ? (
          <p className="bs-col-hint" data-bs-book-original="">
            {t('bookedit.original', { title: details.original_title })}
          </p>
        ) : null}
        {error ? (
          <p className="bs-col-error" role="alert">
            {t('bookedit.error')}
          </p>
        ) : null}
        {/* Saving with Enter: a hidden submit button submits the form while the field is focused. */}
        <input type="submit" hidden />
      </form>
    );
  }

  return (
    <Dialog
      title={t('bookedit.title')}
      className="bs-bd-dialog"
      onClose={onClose}
      body={body}
      actions={[
        { label: t('ui.cancel') },
        ...(details?.edited === true && !mock
          ? [
              {
                label: t('bookedit.reset'),
                keepOpen: true,
                disabled: busy,
                onClick: () => void reset(),
              },
            ]
          : []),
        {
          label: t('bookedit.save'),
          primary: true,
          keepOpen: true,
          disabled: details === null || blank || unchanged || busy,
          onClick: () => void save(),
        },
      ]}
    />
  );
}
