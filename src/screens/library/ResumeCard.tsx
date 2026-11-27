/**
 * Resume card: the single "Pick up where you left off" card in the library.
 * The sentence you stopped at (≤ 160 characters, local only) + the last note or a note left for "later" +
 * a neutral date ("today", "yesterday", "12 November"). NO duration-judging language like "you haven't read in X days".
 * On a comic or a page with no text layer there is no sentence: only the "Page N / M" line remains.
 * Data is in the `resume_context` IPC; React holds no business rules (cleaning and limits are in Rust).
 * Prototype: `docs/design/north-star/views/library.js` `buildResume`.
 */

import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';

import { formatNumber, t, type Language } from '../../i18n';
import type { Ipc, ResumeContext } from '../../ipc';
import resumeMock from './resumeMock.json';
import {
  MOCK_LAST_NOTE,
  countUnit,
  formatPercent,
  parseLibraryDate,
  type LibraryBook,
} from '../libraryData';

/** Sample "sentence you stopped at" for prototype (mock) books (`resumeMock.json`); not used in real mode. */
const MOCK_SNIPPETS: Readonly<Record<string, string>> = resumeMock.snippets;

/** Width of the large progress bar (art pixels); same as Library.tsx `barWidth(…, true)`. */
function barWidth(progress: number): number {
  return progress >= 1 ? 62 : Math.max(3, Math.round(62 * Math.min(1, progress)));
}

/** Start of the local calendar day. */
function dayStart(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/**
 * Neutral date label: today / yesterday / "12 November" (with the year if it is another year). `null` for invalid or
 * empty input (the line is not drawn). Never produces duration-judging text ("N days").
 */
export function resumeDateLabel(iso: string | null, language: Language, now: Date): string | null {
  if (iso === null) return null;
  const date = parseLibraryDate(iso);
  if (date === null) return null;
  const days = Math.round((dayStart(now) - dayStart(date)) / 86_400_000);
  if (days <= 0) return t('resume.today');
  if (days === 1) return t('resume.yesterday');
  const sameYear = date.getFullYear() === now.getFullYear();
  return new Intl.DateTimeFormat(language, {
    day: 'numeric',
    month: 'long',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(date);
}

export interface ResumeCardProps {
  /** The book to continue; if `null`, the "Open a book…" empty state. */
  book: LibraryBook | null;
  ipc: Ipc;
  /** Prototype mode (`?mock=1`): context comes from sample data, not IPC. */
  mock: boolean;
  language: Language;
  /** Uppercase pixel label in Smithy (heading). */
  lab: (text: string) => string;
  onOpen: (book: LibraryBook) => void;
}

/** Loads `resume_context`; an error does not take the card down (a context-free card is still drawn). */
function useResumeContext(ipc: Ipc, bookId: string | null, mock: boolean): ResumeContext | null {
  const [state, setState] = useState<{ id: string; context: ResumeContext } | null>(null);
  useEffect(() => {
    if (bookId === null || mock) return undefined;
    let active = true;
    ipc
      .call('resume_context', { bookId })
      .then((context) => {
        if (active) setState({ id: bookId, context });
      })
      .catch(() => {
        if (active) setState(null);
      });
    return () => {
      active = false;
    };
  }, [ipc, bookId, mock]);
  return state !== null && state.id === bookId ? state.context : null;
}

export function ResumeCard({ book, ipc, mock, language, lab, onOpen }: ResumeCardProps): ReactNode {
  const context = useResumeContext(ipc, book?.id ?? null, mock);
  if (book === null) {
    return (
      <section className="bs-lib-card bs-lib-resume bs-frame" aria-label={t('lib.resume.h')}>
        <p className="bs-lib-card-h">{lab(t('lib.resume.h'))}</p>
        <p className="bs-lib-muted">{t('lib.resume.none')}</p>
      </section>
    );
  }

  const mockNote = mock ? MOCK_LAST_NOTE[book.id] : undefined;
  const snippet = mock ? (MOCK_SNIPPETS[book.id] ?? null) : (context?.snippet ?? null);
  const nextNote = mock ? null : (context?.next_note ?? null);
  const lastNote = mock
    ? mockNote === undefined
      ? null
      : { text: mockNote, page: null }
    : (context?.last_note ?? null);
  const note =
    nextNote !== null
      ? { kind: 'next', label: t('resume.next'), text: nextNote }
      : lastNote !== null
        ? {
            kind: 'last',
            label:
              lastNote.page === null
                ? t('lib.resume.note')
                : t('resume.noteAt', { page: formatNumber(lastNote.page) }),
            text: lastNote.text,
          }
        : null;
  const when = resumeDateLabel(context?.last_read_at ?? book.lastOpened, language, new Date());

  return (
    <section className="bs-lib-card bs-lib-resume bs-frame" aria-label={t('lib.resume.h')}>
      <span
        className="bs-lr-cover"
        aria-hidden="true"
        style={{ backgroundImage: `url(${book.cover})` }}
        onClick={() => onOpen(book)}
      />
      <div className="bs-lr-body">
        <p className="bs-lib-card-h">{lab(t('lib.resume.h'))}</p>
        <h2 className="bs-lr-title">{book.title}</h2>
        {book.author === null ? null : <p className="bs-lr-author">{book.author}</p>}
        {book.progress === null ? null : (
          <div className="bs-lr-prog">
            <span
              className="bs-bk-bar big bs-lr-bar"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(book.progress * 100)}
              aria-label={t('lib.book.read', { pct: formatPercent(book.progress, language) })}
              style={{ '--w': String(barWidth(book.progress)) } as CSSProperties}
            >
              <i />
            </span>
          </div>
        )}
        <p className="bs-lr-meta">
          {book.page === null || book.pages === null || book.progress === null
            ? t('lib.book.read', { pct: formatPercent(book.progress ?? 0, language) })
            : t(countUnit(book.format) === 'chapters' ? 'lib.resume.chapter' : 'lib.resume.page', {
                page: formatNumber(book.page),
                pages: formatNumber(book.pages),
                pct: formatPercent(book.progress, language),
              })}
        </p>
        <a
          className="bs-btn bs-btn-primary bs-lr-go"
          href={`?view=reader&book=${encodeURIComponent(book.id)}`}
          onClick={(event) => {
            event.preventDefault();
            onOpen(book);
          }}
        >
          {t('lib.resume.go')}
        </a>
      </div>
      {snippet === null && note === null && when === null ? null : (
        <div className="bs-lr-ret" data-bs-resume-return="">
          {snippet === null ? null : (
            <blockquote className="bs-lr-snip" lang={/[çğıöşüÇĞİÖŞÜ]/.test(snippet) ? 'tr' : 'en'}>
              “{snippet}”
            </blockquote>
          )}
          {note === null ? null : (
            <div className="bs-lr-note" data-note={note.kind}>
              {/* Uppercase like all pixel labels in Smithy (`lab`); the note text stays as it is. */}
              <p className="bs-lib-card-h">{lab(note.label)}</p>
              <p className="bs-lr-note-t">“{note.text}”</p>
            </div>
          )}
          {when === null ? null : <p className="bs-lr-when">{t('resume.when', { when })}</p>}
        </div>
      )}
    </section>
  );
}
