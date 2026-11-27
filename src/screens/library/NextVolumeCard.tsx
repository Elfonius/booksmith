/**
 * "Next volume" card: a gentle variant that takes the place of (or goes before) the Return card when a volume is finished.
 * No pressure: no counter, goal or "how many volumes are left"; only the finished volume, the next one and the open button.
 * The decision is in Rust (`series_list` → `next_book_id`); here it is only drawn. There is no popup at the end of a volume in the reader;
 * this card is in the library.
 */

import { type ReactNode } from 'react';

import { formatNumber, t, type Language } from '../../i18n';
import type { LibraryBook } from '../libraryData';
import { volumeNumber, type NextVolumeInfo } from './seriesView';

export interface NextVolumeCardProps {
  info: NextVolumeInfo;
  language: Language;
  /** Uppercase pixel label in Smithy (heading). */
  lab: (text: string) => string;
  onOpen: (book: LibraryBook) => void;
}

export function NextVolumeCard({ info, language, lab, onOpen }: NextVolumeCardProps): ReactNode {
  const { next, group, doneVolume, done } = info;
  const doneLabel =
    doneVolume !== null
      ? t('series.vol', { n: volumeNumber(doneVolume, language) })
      : (done?.title ?? null);
  return (
    <section
      className="bs-lib-card bs-lib-resume bs-lib-nextvol bs-frame"
      aria-label={t('series.next.h')}
    >
      <span
        className="bs-lr-cover"
        aria-hidden="true"
        style={{ backgroundImage: `url(${next.cover})` }}
        onClick={() => onOpen(next)}
      />
      <div className="bs-lr-body">
        <p className="bs-lib-card-h">{lab(t('series.next.h'))}</p>
        <h2 className="bs-lr-title">{next.title}</h2>
        {next.author === null ? null : <p className="bs-lr-author">{next.author}</p>}
        <p className="bs-lr-meta">
          {[
            doneLabel === null ? null : t('series.next.finished', { done: doneLabel }),
            t('series.stack.read', {
              read: formatNumber(group.finished),
              total: formatNumber(group.members.length),
            }),
          ]
            .filter((part): part is string => part !== null)
            .join(' · ')}
        </p>
        <a
          className="bs-btn bs-btn-primary bs-lr-go"
          href={`?view=reader&book=${encodeURIComponent(next.id)}`}
          onClick={(event) => {
            event.preventDefault();
            onOpen(next);
          }}
        >
          {t('series.next.go')}
        </a>
      </div>
    </section>
  );
}
