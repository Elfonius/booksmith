/**
 * Bookmarks (North Star `?view=bookmarks`): the bookmarks of all library books
 * grouped by book; click-to-go (the book opens at that page), remove +
 * "Undo" (`annotation_delete` / `annotation_restore`), search (book, author,
 * page; Turkish `fold()`), empty / no result / loading / error states.
 *
 * A bookmark is a `kind = 'bookmark'` record; business rules are in Rust.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { formatDate, getLanguage, t } from '../i18n';
import { isIpcError, type Ipc } from '../ipc';
import { errorKeyOf } from '../ipc/errorKey';
import { fold } from '../readers/pdf/fold';
import { Icon, ThemedIcon } from '../shell/icons';
import { PageHead } from '../shell/PageHead';
import { TopBarSlot } from '../shell/slots';
import type { Navigate } from '../shell/types';
import { EmptySprite } from '../shell/sprites';
import { useToast } from '../shell/ui';
import { coverFor } from './libraryData';
import {
  buildRows,
  groupByBook,
  insertRow,
  isBookmark,
  loadAnnotations,
  removeRow,
  type AnnotationRow,
} from './notesData';
import { NtIcon } from './NotesIcons';
import '../styles/notes.css';

const UNDO_MS = 10_000;

export interface BookmarksProps {
  ipc: Ipc;
  mock: boolean;
  navigate: Navigate;
}

type LoadState = 'loading' | 'ready' | 'error';

function reasonOf(error: unknown): string {
  return t(errorKeyOf(isIpcError(error) ? error.code : 'unknown'));
}

function dateOf(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : formatDate(date);
}

/** Search text: book, author, page number and bookmark label. */
function searchText(row: AnnotationRow): string {
  return fold(
    [row.book.title, row.book.author ?? '', row.page ?? '', row.annotation.note ?? ''].join(' '),
  );
}

function findRow(root: HTMLElement | null, id: string): HTMLElement | null {
  if (root === null) return null;
  for (const element of Array.from(root.querySelectorAll<HTMLElement>('.bs-bm-row'))) {
    if (element.getAttribute('data-id') === id) return element;
  }
  return null;
}

export function Bookmarks({ ipc, mock, navigate }: BookmarksProps): ReactNode {
  const toast = useToast();
  const [state, setState] = useState<LoadState>('loading');
  const [rows, setRows] = useState<AnnotationRow[]>([]);
  const [query, setQuery] = useState('');
  const [focusId, setFocusId] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<string | null>(null);
  const undoRef = useRef<(() => void) | null>(null);
  const language = getLanguage();

  useEffect(() => {
    let active = true;
    setState('loading');
    loadAnnotations(ipc).then(
      (loaded) => {
        if (!active) return;
        setRows(buildRows(loaded.annotations, loaded.books, isBookmark));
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

  const visible = useMemo(() => {
    const folded = fold(query.trim());
    const tokens = folded === '' ? [] : folded.split(' ').filter((token) => token !== '');
    if (tokens.length === 0) return rows;
    return rows.filter((row) => {
      const text = searchText(row);
      return tokens.every((token) => text.includes(token));
    });
  }, [rows, query]);
  const groups = useMemo(() => groupByBook(visible, language), [visible, language]);
  const order = useMemo(() => groups.flatMap((group) => group.rows), [groups]);
  const activeId =
    focusId !== null && order.some((row) => row.annotation.id === focusId)
      ? focusId
      : (order[0]?.annotation.id ?? null);

  const total = rows.length;
  const countText =
    visible.length === total
      ? t('bookmarks.count', { count: total })
      : t('bookmarks.count.of', { shown: visible.length, total });

  const jump = useCallback(
    (row: AnnotationRow): void => {
      navigate('reader', {
        book: row.book.id,
        mock: mock ? '1' : null,
        page: row.page === null ? null : String(row.page),
      });
    },
    [mock, navigate],
  );

  const restore = useCallback(
    async (row: AnnotationRow): Promise<void> => {
      try {
        const restored = await ipc.call('annotation_restore', { id: row.annotation.id });
        setRows((current) => insertRow(current, { ...row, annotation: restored }));
        pendingFocus.current = restored.id;
        setFocusId(restored.id);
        toast(t('bookmarks.restored'));
      } catch (error: unknown) {
        toast(t('bookmarks.restore.failed', { reason: reasonOf(error) }));
      }
    },
    [ipc, toast],
  );

  const remove = useCallback(
    async (row: AnnotationRow): Promise<void> => {
      const index = order.findIndex((candidate) => candidate.annotation.id === row.annotation.id);
      const neighbour = order[index + 1] ?? order[index - 1] ?? null;
      try {
        await ipc.call('annotation_delete', { id: row.annotation.id });
      } catch (error: unknown) {
        toast(t('bookmarks.remove.failed', { reason: reasonOf(error) }));
        return;
      }
      setRows((current) => removeRow(current, row.annotation.id));
      pendingFocus.current = neighbour === null ? null : neighbour.annotation.id;
      if (neighbour !== null) setFocusId(neighbour.annotation.id);
      let done = false;
      const undo = (): void => {
        if (done) return;
        done = true;
        undoRef.current = null;
        void restore(row);
      };
      undoRef.current = undo;
      window.setTimeout(() => {
        if (undoRef.current === undo) undoRef.current = null;
      }, UNDO_MS);
      toast(t('bookmarks.removed'), { label: t('toast.undo'), onAction: undo, ttlMs: UNDO_MS });
    },
    [ipc, order, restore, toast],
  );

  useEffect(() => {
    const id = pendingFocus.current;
    if (id === null) return;
    pendingFocus.current = null;
    findRow(listRef.current, id)?.focus();
  });

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      const typing = target !== null && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
      if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey && !typing) {
        if (document.querySelector('[role="dialog"], [role="listbox"]') !== null) return;
        event.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      } else if ((event.key === 'z' || event.key === 'Z') && (event.ctrlKey || event.metaKey)) {
        if (typing || undoRef.current === null) return;
        event.preventDefault();
        undoRef.current();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const onListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const target = event.target as HTMLElement;
    const element = target.closest<HTMLElement>('.bs-bm-row');
    if (element === null) return;
    const id = element.getAttribute('data-id');
    const row = order.find((candidate) => candidate.annotation.id === id);
    if (row === undefined) return;
    if (event.key === 'Delete') {
      event.preventDefault();
      void remove(row);
      return;
    }
    if (target !== element) return;
    const index = order.indexOf(row);
    let next = -1;
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = index + 1;
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = index - 1;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = order.length - 1;
    else if (event.key === 'Enter') {
      event.preventDefault();
      jump(row);
      return;
    }
    if (next < 0) return;
    event.preventDefault();
    const destination = order[Math.min(order.length - 1, next)];
    if (destination === undefined) return;
    setFocusId(destination.annotation.id);
    findRow(listRef.current, destination.annotation.id)?.focus();
  };

  const tile = (row: AnnotationRow): ReactNode => {
    const { annotation } = row;
    const active = annotation.id === activeId;
    const label = (annotation.note ?? '').trim();
    const page = row.page === null ? null : t('bookmarks.page', { page: row.page });
    const title = label.length > 0 ? label : (page ?? t('bookmarks.untitled'));
    const rowLabel = [title, row.book.title, page ?? ''].filter((part) => part !== '').join(', ');
    const href = `?view=reader&book=${encodeURIComponent(row.book.id)}${
      row.page === null ? '' : `&page=${row.page}`
    }`;
    return (
      <li
        key={annotation.id}
        className="bs-bm-row bs-plate"
        data-id={annotation.id}
        tabIndex={active ? 0 : -1}
        aria-label={rowLabel}
        onFocus={() => setFocusId(annotation.id)}
      >
        <a
          className="bs-bm-link"
          data-hit-area=""
          href={href}
          tabIndex={-1}
          aria-label={t('bookmarks.jump')}
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            jump(row);
          }}
        />
        <span
          className="bs-bm-pg"
          data-wide={String(row.page ?? '').length > 2 ? '1' : undefined}
          aria-hidden="true"
        >
          <span className="bs-bm-pg-n">{row.page ?? '—'}</span>
        </span>
        <div className="bs-bm-main">
          <p className="bs-bm-t">{title}</p>
          <p className="bs-bm-w">
            {row.book.title}
            {row.page !== null && label !== '' ? ` · ${page}` : ''}
          </p>
          <div className="bs-bm-m">
            <span className="bs-nt-date">{dateOf(annotation.created_at)}</span>
          </div>
        </div>
        <div className="bs-nt-actions bs-bm-actions">
          <button
            type="button"
            className="bs-nt-act"
            tabIndex={active ? 0 : -1}
            aria-label={t('bookmarks.remove')}
            title={t('bookmarks.remove')}
            onClick={() => void remove(row)}
          >
            <NtIcon name="trash" />
          </button>
        </div>
      </li>
    );
  };

  const emptyAll = state === 'ready' && rows.length === 0;
  const emptyFiltered = state === 'ready' && rows.length > 0 && visible.length === 0;

  const body: ReactNode = (() => {
    if (state === 'loading') {
      return (
        <>
          <p className="bs-sr" role="status">
            {t('bookmarks.loading')}
          </p>
          <div className="bs-bm-rows" aria-hidden="true">
            {Array.from({ length: 6 }, (_, index) => (
              <div className="bs-bm-row bs-plate" key={`skeleton-${index}`}>
                <span className="bs-bm-pg bs-skel" />
                <span className="bs-bm-main">
                  <span className="bs-nt-sk bs-skel" />
                  <span className="bs-nt-sk l2 bs-skel" />
                </span>
              </div>
            ))}
          </div>
        </>
      );
    }
    if (state === 'error') {
      return (
        <div className="bs-nt-invite bs-frame" role="alert">
          <h2>{t('bookmarks.error.h')}</h2>
          <p>{t('bookmarks.error.p')}</p>
          <div className="bs-nt-invite-row">
            <button
              type="button"
              className="bs-btn bs-btn-primary"
              onClick={() => setReload((value) => value + 1)}
            >
              {t('notes.error.retry')}
            </button>
          </div>
        </div>
      );
    }
    if (emptyAll || emptyFiltered) {
      return (
        <div className="bs-nt-invite bs-frame" role="status">
          <span
            className={emptyAll ? 'bs-nt-invite-art bs-empty-host' : 'bs-nt-invite-art'}
            aria-hidden="true"
          >
            {emptyAll ? <EmptySprite name="bookmarks" /> : null}
            <span className={emptyAll ? 'bs-empty-icon' : undefined}>
              {emptyAll ? <NtIcon name="ribbon" /> : <Icon name="search" />}
            </span>
          </span>
          <h2>{emptyAll ? t('bookmarks.empty.h') : t('bookmarks.none.h')}</h2>
          <p>{emptyAll ? t('bookmarks.empty.p') : t('bookmarks.none.p')}</p>
          <div className="bs-nt-invite-row">
            {emptyAll ? (
              <button
                type="button"
                className="bs-btn bs-btn-primary"
                onClick={() => navigate('library')}
              >
                {t('notes.empty.go')}
              </button>
            ) : (
              <button
                type="button"
                className="bs-btn bs-btn-plate"
                onClick={() => {
                  setQuery('');
                  searchRef.current?.focus();
                }}
              >
                {t('bookmarks.none.clearq')}
              </button>
            )}
          </div>
        </div>
      );
    }
    return groups.map((group) => {
      const titleId = `bs-bm-g-${group.book.id}`;
      return (
        <section className="bs-nt-group" key={group.book.id} aria-labelledby={titleId}>
          <div className="bs-nt-gh">
            <a
              className="bs-nt-gh-link"
              href={`?view=reader&book=${encodeURIComponent(group.book.id)}`}
              title={t('notes.open.book')}
              onClick={(event) => {
                if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                navigate('reader', { book: group.book.id, mock: mock ? '1' : null });
              }}
            >
              <span
                className="bs-nt-gh-cover"
                aria-hidden="true"
                style={{ backgroundImage: `url(${coverFor(group.book.id, group.book.format)})` }}
              />
              <span className="bs-nt-gh-t" id={titleId}>
                {group.book.title}
              </span>
              {group.book.author === null ? null : (
                <span className="bs-nt-gh-a">{group.book.author}</span>
              )}
              <span className="bs-nt-gh-n">
                {t('bookmarks.count', { count: group.rows.length })}
              </span>
            </a>
          </div>
          <ul className="bs-bm-rows">{group.rows.map(tile)}</ul>
        </section>
      );
    });
  })();

  return (
    <>
      <TopBarSlot>
        <div className="bs-nt-top">
          <PageHead title={t('bookmarks.title')} sub={state === 'ready' ? countText : ''} />
          <label className="bs-search" role="search">
            <ThemedIcon name="search" />
            <input
              ref={searchRef}
              type="search"
              autoComplete="off"
              spellCheck={false}
              placeholder={t('bookmarks.search.placeholder')}
              aria-label={t('bookmarks.search.label')}
              aria-controls="bs-bm-list"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && query !== '') {
                  event.preventDefault();
                  event.stopPropagation();
                  setQuery('');
                } else if (event.key === 'ArrowDown') {
                  const first = listRef.current?.querySelector<HTMLElement>('.bs-bm-row[data-id]');
                  if (first !== null && first !== undefined) {
                    event.preventDefault();
                    first.focus();
                  }
                }
              }}
            />
            {query === '' ? (
              <span className="bs-kbd" aria-hidden="true">
                /
              </span>
            ) : (
              <button
                type="button"
                className="bs-clear"
                aria-label={t('notes.search.clear')}
                onClick={() => {
                  setQuery('');
                  searchRef.current?.focus();
                }}
              >
                <Icon name="x" />
              </button>
            )}
          </label>
        </div>
      </TopBarSlot>

      <div className="bs-ann bs-bm" data-state={state}>
        <section className="bs-nt-case bs-frame" aria-label={t('bookmarks.title')}>
          <div className="bs-nt-scroll bs-scroll">
            <div
              ref={listRef}
              id="bs-bm-list"
              className="bs-nt-list bs-bm-groups"
              aria-label={t('bookmarks.list.label')}
              aria-busy={state === 'loading' ? 'true' : undefined}
              onKeyDown={onListKeyDown}
            >
              {body}
            </div>
          </div>
        </section>
        <p className="bs-sr" aria-live="polite">
          {state === 'ready' && query.trim() !== ''
            ? t('bookmarks.live', { shown: visible.length, total })
            : ''}
        </p>
      </div>
    </>
  );
}
