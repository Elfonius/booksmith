/**
 * "Also reading" (side drawer): up to 3 in-progress books other than the main "Continue reading" book;
 * cover thumbnail, title, mini progress bar, page/percent. Clicking a row opens the book where you left off.
 * Omitted completely when empty (no placeholder). Selection rule lives in `libraryData.ts` (`alsoReading`).
 * Prototype: `docs/design/north-star/views/library.js` `buildAlso`.
 */

import type { CSSProperties, ReactNode } from 'react';

import { formatNumber, t, type Language } from '../../i18n';
import { countUnit, formatPercent, type LibraryBook } from '../libraryData';

/** Mini bar width (art pixels; full width inside the 40 px `.bs-bk-bar` trough is 38). */
function barWidth(progress: number): number {
  return Math.max(3, Math.round(38 * Math.min(1, progress)));
}

export interface AlsoReadingProps {
  books: readonly LibraryBook[];
  language: Language;
  /** Uppercase pixel label transform in Smithy (for the section heading). */
  lab: (text: string) => string;
  onOpen: (book: LibraryBook) => void;
}

export function AlsoReading({ books, language, lab, onOpen }: AlsoReadingProps): ReactNode {
  if (books.length === 0) return null;
  return (
    <section className="bs-lib-card bs-lib-also bs-frame" aria-label={t('lib.also.h')}>
      <h2 className="bs-lib-card-h">{lab(t('lib.also.h'))}</h2>
      <ul className="bs-la-list">
        {books.map((book) => {
          const progress = book.progress ?? 0;
          const pct = formatPercent(progress, language);
          const meta =
            book.page === null || book.pages === null
              ? t('lib.book.read', { pct })
              : t(
                  countUnit(book.format) === 'chapters' ? 'lib.resume.chapter' : 'lib.resume.page',
                  {
                    page: formatNumber(book.page),
                    pages: formatNumber(book.pages),
                    pct,
                  },
                );
          return (
            <li key={book.id} className="bs-la-i">
              <a
                className="bs-la-link"
                href={`?view=reader&book=${encodeURIComponent(book.id)}`}
                aria-label={t('lib.also.open', { title: book.title, pct })}
                onClick={(event) => {
                  event.preventDefault();
                  onOpen(book);
                }}
              >
                <span
                  className="bs-la-cover"
                  aria-hidden="true"
                  style={{ backgroundImage: `url(${book.cover})` }}
                />
                <span className="bs-la-body">
                  <span className="bs-la-title">{book.title}</span>
                  <span
                    className="bs-bk-bar bs-la-bar"
                    aria-hidden="true"
                    style={{ '--w': String(barWidth(progress)) } as CSSProperties}
                  >
                    <i />
                  </span>
                  <span className="bs-la-meta">{meta}</span>
                </span>
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
