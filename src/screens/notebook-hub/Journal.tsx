/**
 * Notebook > Reading log: a calm, DERIVED page telling what was done in which book on which
 * day. Only days with reading or marks are listed; there is NO empty day, "today 0", goal, percent, streak
 * or comparison (the i18n scan verifies this). Duration is written only if ≥ 1 minute; nothing is stored.
 *
 * The day is the reader's LOCAL day (`utcOffsetMinutes`, same rule as Stats). Rust: `notebook_journal`.
 */

import { useEffect, useState, type ReactNode } from 'react';

import { formatDate, t } from '../../i18n';
import type { Ipc, NotebookJournalDay } from '../../ipc';
import { EmptySprite } from '../../shell/sprites';
import { ThemedIcon } from '../../shell/icons';
import { PageHead } from '../../shell/PageHead';
import { TopBarSlot } from '../../shell/slots';
import type { Navigate } from '../../shell/types';
import '../../styles/notebook.css';

type LoadState = 'loading' | 'ready' | 'error';

/** Maximum days shown in the log. */
const JOURNAL_DAYS = 120;

export interface JournalProps {
  ipc: Ipc;
  mock: boolean;
  navigate: Navigate;
  sections: ReactNode;
}

/** `YYYY-MM-DD` (local day) -> readable date; since the day is already local it is pinned to UTC noon. */
function dayText(day: string): string {
  const time = Date.parse(`${day}T12:00:00Z`);
  return Number.isNaN(time)
    ? day
    : formatDate(new Date(time), { dateStyle: 'full', timeZone: 'UTC' });
}

export function Journal({ ipc, mock, navigate, sections }: JournalProps): ReactNode {
  const [state, setState] = useState<LoadState>('loading');
  const [reload, setReload] = useState(0);
  const [days, setDays] = useState<NotebookJournalDay[]>([]);

  useEffect(() => {
    let active = true;
    setState('loading');
    ipc
      .call('notebook_journal', {
        utcOffsetMinutes: -new Date().getTimezoneOffset(),
        days: JOURNAL_DAYS,
      })
      .then(
        (rows) => {
          if (!active) return;
          setDays(rows);
          setState('ready');
        },
        () => {
          if (active) setState('error');
        },
      );
    return () => {
      active = false;
    };
  }, [ipc, reload]);

  const empty = state === 'ready' && days.length === 0;
  const sub =
    state === 'ready' && days.length > 0 ? t('nb.journal.sub', { count: days.length }) : '';

  const body: ReactNode = (() => {
    if (state === 'loading') {
      return (
        <div className="bs-nb-page-skel" aria-busy="true">
          <p className="bs-sr" role="status">
            {t('nb.loading')}
          </p>
          <span className="bs-nb-skel-title bs-skel" aria-hidden="true" />
          <span className="bs-nb-skel-line bs-skel" aria-hidden="true" />
          <span className="bs-nb-skel-line short bs-skel" aria-hidden="true" />
        </div>
      );
    }
    if (state === 'error') {
      return (
        <div className="bs-nb-invite bs-frame" role="alert">
          <h2>{t('nb.error.h')}</h2>
          <p>{t('nb.error.p')}</p>
          <button
            type="button"
            className="bs-btn bs-btn-primary"
            onClick={() => setReload((value) => value + 1)}
          >
            {t('nb.error.retry')}
          </button>
        </div>
      );
    }
    if (empty) {
      return (
        <div className="bs-nb-invite bs-frame" role="status">
          <span className="bs-nb-invite-art bs-empty-host" aria-hidden="true">
            <EmptySprite name="notes" />
            <span className="bs-empty-icon">
              <ThemedIcon name="notebook" />
            </span>
          </span>
          <h2>{t('nb.journal.empty.h')}</h2>
          <p>{t('nb.journal.empty.p')}</p>
          <button
            type="button"
            className="bs-btn bs-btn-primary"
            onClick={() => navigate('library')}
          >
            {t('nb.empty.go')}
          </button>
        </div>
      );
    }
    return (
      <article className="bs-nb-page bs-nbd-page bs-plate" aria-labelledby="bs-nbj-title">
        <header className="bs-nb-page-head">
          <div className="bs-nb-page-titleblock">
            <h2 className="bs-nb-page-title" id="bs-nbj-title" tabIndex={-1}>
              {t('nb.journal.label')}
            </h2>
          </div>
        </header>
        <p className="bs-nbd-hint">{t('nb.journal.hint')}</p>
        <ol className="bs-nbj-days">
          {days.map((day) => (
            <li className="bs-nbj-day" key={day.day}>
              <h3 className="bs-nbd-gh">
                <time dateTime={day.day}>{dayText(day.day)}</time>
              </h3>
              <ul className="bs-nbj-entries">
                {day.entries.map((entry) => {
                  const parts: string[] = [];
                  if (entry.minutes > 0)
                    parts.push(t('nb.journal.minutes', { count: entry.minutes }));
                  if (entry.last_page !== null) {
                    parts.push(t('nb.journal.page', { page: entry.last_page }));
                  }
                  if (entry.marks > 0) parts.push(t('nb.journal.marks', { count: entry.marks }));
                  return (
                    <li className="bs-nbj-entry" key={entry.book_id}>
                      <a
                        className="bs-nbj-book"
                        href={`?view=reader&book=${encodeURIComponent(entry.book_id)}`}
                        title={t('nb.journal.open', { title: entry.title })}
                        onClick={(event) => {
                          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
                            return;
                          }
                          event.preventDefault();
                          navigate('reader', { book: entry.book_id, mock: mock ? '1' : null });
                        }}
                      >
                        {entry.title}
                      </a>
                      <span className="bs-nbj-facts">{parts.join(' · ')}</span>
                    </li>
                  );
                })}
              </ul>
            </li>
          ))}
        </ol>
      </article>
    );
  })();

  return (
    <>
      <TopBarSlot>
        <div className="bs-nb-top">
          <PageHead title={t('notebook.title')} sub={sub} />
        </div>
      </TopBarSlot>
      <div className="bs-nb bs-nbd" data-state={state} data-section="journal">
        {sections}
        <div className="bs-nb-body" data-empty="">
          <section
            className="bs-nb-case bs-frame bs-nbd-emptycase"
            aria-label={t('notebook.title')}
          >
            <div className="bs-nb-scroll bs-scroll">{body}</div>
          </section>
        </div>
      </div>
    </>
  );
}
