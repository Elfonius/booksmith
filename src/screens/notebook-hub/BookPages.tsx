/**
 * Notebook > Book pages: a DERIVED page for every book that has a note, highlight or region note.
 * Nothing is stored; Rust (`notebook_book_pages`, `notebook_book_page`) produces it from `annotations` each time. When a
 * mark is deleted the page updates on its own. It is filled even when the Apprentice is off and is not tied to the Apprentice.
 *
 * On the left the books with marks, on the right the selected book's page: the tag and "note for later" on top, below the marks
 * under chapter/page headings in book order. When a mark is selected, an open-in-book button and the
 * "Similar marks" strip (`EchoStrip`) appear under it; if there is no result the strip is not drawn at all.
 *
 * Business rules are in Rust; here there is drawing, selection, keyboard and navigation.
 */

import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';

import { formatDate, t } from '../../i18n';
import {
  type Ipc,
  type NotebookBookPage,
  type NotebookBookRow,
  type NotebookEcho,
  type NotebookGroup,
  type NotebookMark,
} from '../../ipc';
import { EmptySprite } from '../../shell/sprites';
import { ThemedIcon } from '../../shell/icons';
import { NtIcon } from '../NotesIcons';
import { PageHead } from '../../shell/PageHead';
import { TopBarSlot } from '../../shell/slots';
import type { Navigate } from '../../shell/types';
import '../../styles/notebook.css';
import { EchoStrip } from './EchoStrip';

type LoadState = 'loading' | 'ready' | 'error';

export interface BookPagesProps {
  ipc: Ipc;
  mock: boolean;
  navigate: Navigate;
  /** Section selector (Book pages · Log · Linked pages); drawn above the screen. */
  sections: ReactNode;
}

function dateOf(iso: string): string {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? '' : formatDate(new Date(time), { dateStyle: 'medium' });
}

function groupHeading(group: NotebookGroup): string {
  if (group.heading_kind === 'section' && group.heading !== null) return group.heading;
  if (group.heading_kind === 'chapter' && group.number !== null) {
    return t('nb.group.chapter', { number: group.number });
  }
  if (group.heading_kind === 'page' && group.number !== null) {
    return t('nb.group.page', { number: group.number });
  }
  return t('nb.group.unplaced');
}

const MARK_LABEL = {
  highlight: 'nb.mark.highlight',
  page_note: 'nb.mark.page_note',
  region: 'nb.mark.region',
} as const;

function markLabel(kind: string): string {
  return t(kind in MARK_LABEL ? MARK_LABEL[kind as keyof typeof MARK_LABEL] : 'nb.mark.highlight');
}

export function BookPages({ ipc, mock, navigate, sections }: BookPagesProps): ReactNode {
  const [state, setState] = useState<LoadState>('loading');
  const [reload, setReload] = useState(0);
  const [rows, setRows] = useState<NotebookBookRow[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [page, setPage] = useState<NotebookBookPage | null>(null);
  const [pageState, setPageState] = useState<LoadState>('loading');
  const [pageReload, setPageReload] = useState(0);
  const [markId, setMarkId] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    setState('loading');
    ipc.call('notebook_book_pages').then(
      (list) => {
        if (!active) return;
        setRows(list);
        setSelectedId((current) =>
          current !== null && list.some((row) => row.book_id === current)
            ? current
            : (list[0]?.book_id ?? null),
        );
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

  useEffect(() => {
    if (selectedId === null) {
      setPage(null);
      setPageState('ready');
      return undefined;
    }
    let active = true;
    setPageState('loading');
    ipc.call('notebook_book_page', { bookId: selectedId }).then(
      (found) => {
        if (!active) return;
        setPage(found);
        setMarkId((current) =>
          current !== null && found.groups.some((g) => g.marks.some((m) => m.id === current))
            ? current
            : null,
        );
        setPageState('ready');
      },
      () => {
        if (active) setPageState('error');
      },
    );
    return () => {
      active = false;
    };
  }, [ipc, selectedId, pageReload]);

  const openMark = (bookId: string, pageNumber: number | null, regionId: string | null): void => {
    const params: Record<string, string | null> = { book: bookId, mock: mock ? '1' : null };
    params.page = pageNumber === null ? null : String(pageNumber);
    if (regionId !== null) params.region = regionId;
    navigate('reader', params);
  };

  const openEcho = (echo: NotebookEcho): void =>
    openMark(echo.book_id, echo.page, echo.kind === 'region' ? echo.annotation_id : null);

  const total = rows.length;
  const sub = state === 'ready' ? t('nb.books.sub', { count: total }) : '';
  const activeRowId =
    selectedId !== null && rows.some((row) => row.book_id === selectedId)
      ? selectedId
      : (rows[0]?.book_id ?? null);

  const onListKey = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const current = (event.target as HTMLElement).closest<HTMLElement>('[data-book]');
    if (current === null) return;
    const buttons = Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>('[data-book]') ?? [],
    );
    const index = buttons.findIndex((button) => button.dataset.book === current.dataset.book);
    let next = -1;
    if (event.key === 'ArrowDown') next = index + 1;
    else if (event.key === 'ArrowUp') next = index - 1;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = buttons.length - 1;
    if (next < 0) return;
    event.preventDefault();
    buttons[Math.max(0, Math.min(buttons.length - 1, next))]?.focus();
  };

  const retry = (
    <button
      type="button"
      className="bs-btn bs-btn-primary"
      onClick={() => {
        setReload((value) => value + 1);
        setPageReload((value) => value + 1);
      }}
    >
      {t('nb.error.retry')}
    </button>
  );

  const markView = (mark: NotebookMark, book: NotebookBookPage): ReactNode => {
    const selected = markId === mark.id;
    const quote = mark.quote ?? '';
    const note = mark.note ?? '';
    const regionOnly = mark.kind === 'region' && quote === '';
    return (
      <li
        className="bs-nbd-mark"
        key={mark.id}
        data-c={mark.color ?? 'yellow'}
        data-kind={mark.kind}
        data-sel={selected ? '' : undefined}
      >
        <button
          type="button"
          className="bs-nbd-mark-btn"
          aria-pressed={selected ? 'true' : 'false'}
          title={t('nb.mark.pick')}
          onClick={() => setMarkId(selected ? null : mark.id)}
        >
          <span className="bs-nbd-bar" aria-hidden="true" />
          <span className="bs-nbd-mark-head">
            <span className="bs-nbd-kind">{markLabel(mark.kind)}</span>
            <span className="bs-nbd-date">{dateOf(mark.created_at)}</span>
          </span>
          {quote === '' ? null : <span className="bs-nbd-quote">{quote}</span>}
          {regionOnly && mark.page !== null ? (
            <span className="bs-nbd-quote bs-nbd-region">
              {t('nb.mark.region.page', { page: mark.page })}
            </span>
          ) : null}
          {note === '' ? null : <span className="bs-nbd-note">{note}</span>}
        </button>
        {selected ? (
          <div className="bs-nbd-sel">
            <div className="bs-nbd-actions">
              <button
                type="button"
                className="bs-btn bs-btn-plate"
                onClick={() =>
                  openMark(book.book_id, mark.page, mark.kind === 'region' ? mark.id : null)
                }
              >
                <NtIcon name="jump" />
                <span>{t('nb.mark.open')}</span>
              </button>
            </div>
            <EchoStrip
              ipc={ipc}
              source={{ kind: 'annotation', annotationId: mark.id }}
              onOpen={openEcho}
            />
          </div>
        ) : null}
      </li>
    );
  };

  const pageBody: ReactNode = (() => {
    if (pageState === 'loading') {
      return (
        <div className="bs-nb-page-skel" aria-busy="true">
          <p className="bs-sr" role="status">
            {t('nb.loading')}
          </p>
          <span className="bs-nb-skel-title bs-skel" aria-hidden="true" />
          <span className="bs-nb-skel-line bs-skel" aria-hidden="true" />
          <span className="bs-nb-skel-line short bs-skel" aria-hidden="true" />
          <span className="bs-nb-skel-line bs-skel" aria-hidden="true" />
        </div>
      );
    }
    if (pageState === 'error' || page === null) {
      return (
        <div className="bs-nb-invite bs-frame" role="alert">
          <h2>{t('nb.error.h')}</h2>
          <p>{t('nb.error.p')}</p>
          {retry}
        </div>
      );
    }
    return (
      <article className="bs-nb-page bs-nbd-page" aria-labelledby="bs-nbd-title">
        <header className="bs-nb-page-head">
          <div className="bs-nb-page-titleblock">
            <h2 className="bs-nb-page-title" id="bs-nbd-title" tabIndex={-1}>
              {page.title}
            </h2>
            <p className="bs-nb-page-meta">
              {page.author === null ? null : <span>{page.author}</span>}
              <span>
                {t('nb.marks', {
                  count: page.groups.reduce((sum, group) => sum + group.marks.length, 0),
                })}
              </span>
            </p>
          </div>
        </header>
        <p className="bs-nbd-hint">{t('nb.page.hint')}</p>
        {page.next_note === null ? null : (
          <p className="bs-nbd-next">
            <span className="bs-nbd-next-l">{t('nb.page.next')}</span>
            <span className="bs-nbd-next-t">{page.next_note}</span>
            {page.next_note_at === null ? null : (
              <span className="bs-nbd-date">{dateOf(page.next_note_at)}</span>
            )}
          </p>
        )}
        {page.groups.length === 0 ? (
          <p className="bs-nb-page-empty">{t('nb.page.nomarks')}</p>
        ) : (
          page.groups.map((group, index) => (
            <section
              className="bs-nbd-group"
              key={`${group.heading_kind}-${group.number ?? group.heading ?? 'x'}-${index}`}
              aria-label={groupHeading(group)}
            >
              <h3 className="bs-nbd-gh">{groupHeading(group)}</h3>
              <ul className="bs-nbd-marks">{group.marks.map((mark) => markView(mark, page))}</ul>
            </section>
          ))
        )}
      </article>
    );
  })();

  const empty = state === 'ready' && total === 0;

  return (
    <>
      <TopBarSlot>
        <div className="bs-nb-top">
          <PageHead title={t('notebook.title')} sub={sub} />
        </div>
      </TopBarSlot>

      <div className="bs-nb bs-nbd" data-state={state} data-section="books">
        {sections}
        <div className="bs-nb-body" data-empty={empty ? '' : undefined}>
          {empty ? (
            <section
              className="bs-nb-case bs-frame bs-nbd-emptycase"
              aria-label={t('notebook.title')}
            >
              <div className="bs-nb-invite bs-frame" role="status">
                <span className="bs-nb-invite-art bs-empty-host" aria-hidden="true">
                  <EmptySprite name="notes" />
                  <span className="bs-empty-icon">
                    <ThemedIcon name="notebook" />
                  </span>
                </span>
                <h2>{t('nb.empty.h')}</h2>
                <p>{t('nb.empty.p')}</p>
                <button
                  type="button"
                  className="bs-btn bs-btn-primary"
                  onClick={() => navigate('library')}
                >
                  {t('nb.empty.go')}
                </button>
              </div>
            </section>
          ) : state === 'error' ? (
            <section
              className="bs-nb-case bs-frame bs-nbd-emptycase"
              aria-label={t('notebook.title')}
            >
              <div className="bs-nb-invite bs-frame" role="alert">
                <h2>{t('nb.error.h')}</h2>
                <p>{t('nb.error.p')}</p>
                {retry}
              </div>
            </section>
          ) : (
            <>
              <aside className="bs-nb-railbox bs-panel" aria-label={t('nb.books.label')}>
                <div className="bs-nb-rail">
                  <div className="bs-nb-listwrap">
                    {state === 'loading' ? (
                      <>
                        <p className="bs-sr" role="status">
                          {t('nb.loading')}
                        </p>
                        {Array.from({ length: 5 }, (_, index) => (
                          <span
                            className="bs-nb-skel bs-skel"
                            aria-hidden="true"
                            key={`skel-${index}`}
                          />
                        ))}
                      </>
                    ) : (
                      <div
                        ref={listRef}
                        className="bs-nb-list"
                        role="group"
                        aria-label={t('nb.books.label')}
                        onKeyDown={onListKey}
                      >
                        {rows.map((row) => (
                          <button
                            type="button"
                            className="bs-nb-item"
                            key={row.book_id}
                            data-book={row.book_id}
                            aria-current={selectedId === row.book_id ? 'true' : undefined}
                            tabIndex={activeRowId === row.book_id ? 0 : -1}
                            onClick={() => setSelectedId(row.book_id)}
                          >
                            <span className="bs-nb-item-top">
                              <span className="bs-nb-item-title">{row.title}</span>
                            </span>
                            <span className="bs-nb-item-date">
                              {row.marks > 0
                                ? t('nb.marks', { count: row.marks })
                                : t('nb.page.next')}
                              {row.last_mark_at === null ? '' : ` · ${dateOf(row.last_mark_at)}`}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </aside>
              <section className="bs-nb-case bs-frame" aria-label={t('notebook.title')}>
                <div className="bs-nb-scroll bs-scroll">{pageBody}</div>
              </section>
            </>
          )}
        </div>
        <p className="bs-sr" aria-live="polite">
          {state === 'ready' && total > 0 ? t('nb.books.sub', { count: total }) : ''}
        </p>
      </div>
    </>
  );
}
