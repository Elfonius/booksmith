/**
 * Series stack: the volumes of the same series sit in the library as a SINGLE card. The cover is a stack of
 * 2-3 volume covers (the lower covers are offset by whole art pixels via CSS; no new sprite), with the volume count in the corner.
 * Clicking opens the series (`?series=<key>`) and volumes appear in order. The card is in the `.bs-bk` family: shelf, grid and
 * list modes apply their own layout. Data (members, order, read count) comes from Rust's `series_list` response.
 */

import type { CSSProperties, ReactNode } from 'react';

import { formatNumber, t, type Language } from '../../i18n';
import { formatDuration, lastReadValue, type LibraryBook, type LibraryMode } from '../libraryData';
import { stackId, type StackEntry } from './seriesView';

function barWidth(ratio: number, big: boolean): number {
  const full = big ? 62 : 38;
  return ratio >= 1 ? (big ? 62 : 28) : Math.max(3, Math.round(full * Math.min(1, ratio)));
}

export interface SeriesStackProps {
  entry: StackEntry;
  language: Language;
  mode: LibraryMode;
  tabbable: boolean;
  onOpen: (key: string) => void;
}

/** The stack's last-read moment: the newest `lastOpened` among the members. */
function latestRead(members: readonly LibraryBook[]): LibraryBook | null {
  let best: LibraryBook | null = null;
  for (const book of members) {
    if (book.lastOpened === null) continue;
    if (best === null || book.lastOpened > (best.lastOpened ?? '')) best = book;
  }
  return best;
}

export function SeriesStack({
  entry,
  language,
  mode,
  tabbable,
  onOpen,
}: SeriesStackProps): ReactNode {
  const { group, members, name, key } = entry;
  const read = group.finished;
  const total = group.members.length;
  const ratio = total === 0 ? 0 : read / total;
  const list = mode === 'list';
  const grid = mode === 'grid';
  const top = members.slice(0, 3);
  const lead = top[0];
  if (lead === undefined) return null;
  const state = read >= total ? 'finished' : read > 0 ? 'reading' : 'new';
  const frac = `${formatNumber(read)}/${formatNumber(total)}`;
  const last = latestRead(members);
  const lastText = last === null ? null : lastReadValue(last, language);
  const minutes = members.reduce((sum, book) => sum + (book.minutes ?? 0), 0);
  const time = formatDuration(minutes > 0 ? minutes : null, language);
  const bar =
    read > 0 ? (
      <span
        className={`bs-bk-bar${ratio >= 1 ? ' fin' : ''}${list ? ' big' : ''}`}
        aria-hidden="true"
        style={{ '--w': String(barWidth(ratio, list)) } as CSSProperties}
      >
        <i />
      </span>
    ) : null;

  return (
    <div
      className={list ? 'bs-bk bs-plate' : 'bs-bk'}
      role="listitem"
      data-id={stackId(key)}
      data-stack="1"
      data-kind={lead.kind ?? undefined}
      data-state={state}
    >
      <a
        className="bs-bk-link"
        href={`?view=library&series=${encodeURIComponent(key)}`}
        tabIndex={tabbable ? 0 : -1}
        aria-label={`${t('series.stack.aria', {
          name,
          count: formatNumber(members.length),
          read: formatNumber(read),
        })}, ${t('series.stack.open')}`}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          onOpen(key);
        }}
      >
        <span
          className="bs-bk-cover"
          aria-hidden="true"
          style={{ backgroundImage: `url(${lead.cover})` }}
        >
          {top[2] === undefined ? null : (
            <span className="bs-bk-under u2" style={{ backgroundImage: `url(${top[2].cover})` }} />
          )}
          {top[1] === undefined ? null : (
            <span className="bs-bk-under u1" style={{ backgroundImage: `url(${top[1].cover})` }} />
          )}
          <span className="bs-bk-count">{formatNumber(members.length)}</span>
        </span>

        <span className="bs-bk-plate bs-plate">
          <span className="bs-bk-title" title={mode === 'shelf' ? undefined : name}>
            {name}
          </span>
          <span className="bs-bk-author">{t('series.stack.meta', { count: members.length })}</span>
          {grid ? (
            <span className="bs-bk-meta">
              <span className="bs-bk-last">
                {t('series.stack.read', { read: formatNumber(read), total: formatNumber(total) })}
              </span>
            </span>
          ) : null}
          {bar !== null && !list ? (
            <span className="bs-bk-prog">
              {bar}
              <span className="bs-bk-pct">{frac}</span>
            </span>
          ) : null}
        </span>

        {list ? (
          <span className="bs-bk-wide">
            <span className="bs-bk-c-fmt">{lead.format.toLocaleUpperCase(language)}</span>
            <span className="bs-bk-c-type">
              {lead.kind === null ? '—' : t(`lib.kind1.${lead.kind}`)}
            </span>
            <span className="bs-bk-c-prog">
              {bar !== null ? (
                <>
                  {bar}
                  <span className="bs-bk-pct">{frac}</span>
                </>
              ) : (
                <span className="bs-bk-pct bs-faint">{t('lib.book.new')}</span>
              )}
            </span>
            <span className="bs-bk-c-last">{lastText ?? '—'}</span>
            <span className="bs-bk-c-time">{time === '' ? '—' : time}</span>
          </span>
        ) : null}
      </a>
    </div>
  );
}
