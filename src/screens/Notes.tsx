/**
 * Notes and highlights: a SINGLE screen (North Star `?view=notes&type=all|hl|note`).
 *
 * All highlight/note records of library books are listed grouped by book.
 * Filters: type (All / Highlights / Notes), book, Turkish-folded search
 * (`search_annotations`: `İ`/`ı` match via Rust `fold()`). From a row you
 * jump to the source (the book opens at that page), delete + "Undo" (`annotation_delete` /
 * `annotation_restore`), keyboard: arrow keys between cards, Enter jumps,
 * Delete deletes, `/` searches, Esc clears the search.
 *
 * Business rules are in Rust; here there is only drawing, filtering and navigation.
 * Persistence: the type is in the `?type=` address.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { formatDate, getLanguage, t, type MessageKey } from '../i18n';
import { isIpcError, type AnnotationSummary, type Ipc, type NotebookEcho } from '../ipc';
import { errorKeyOf } from '../ipc/errorKey';
import { Icon, ThemedIcon } from '../shell/icons';
import { ThemedSelect, type SelectOption } from '../shell/Select';
import { EmptySprite } from '../shell/sprites';
import { PageHead } from '../shell/PageHead';
import { TopBarSlot } from '../shell/slots';
import type { Navigate } from '../shell/types';
import { useToast } from '../shell/ui';
import { parseRegionLocator } from '../readers/region';
import { RegionThumb } from './reader/RegionThumb';
import { coverFor } from './libraryData';
import {
  NOTE_TYPES,
  booksOf,
  buildRows,
  filterByBook,
  groupByBook,
  hasNote,
  insertRow,
  isNoteScreenKind,
  loadAnnotations,
  matchesType,
  noteTypeFrom,
  removeRow,
  type AnnotationRow,
  type NoteType,
} from './notesData';
import { NtIcon, type NtIconName } from './NotesIcons';
import { EchoStrip } from './notebook-hub/EchoStrip';
import '../styles/notes.css';

/** Undo window (10 s). */
const UNDO_MS = 10_000;
/** Wait (ms) after search keystrokes until the command goes out. */
const SEARCH_DEBOUNCE_MS = 150;

export interface NotesProps {
  ipc: Ipc;
  mock: boolean;
  navigate: Navigate;
}

type LoadState = 'loading' | 'ready' | 'error';

const TYPE_LABEL: Record<NoteType, MessageKey> = {
  all: 'notes.type.all',
  hl: 'notes.type.hl',
  note: 'notes.type.note',
};

function kindOf(annotation: AnnotationSummary): {
  icon: NtIconName;
  label: MessageKey;
} {
  if (annotation.kind === 'page_note') return { icon: 'note', label: 'notes.kind.page_note' };
  if (annotation.kind === 'region') return { icon: 'image', label: 'notes.kind.region' };
  return { icon: 'marker', label: 'notes.kind.highlight' };
}

function dateOf(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : formatDate(date);
}

/** Card element by id (the attribute is compared so no id escaping is needed). */
function findCard(root: HTMLElement | null, id: string): HTMLElement | null {
  if (root === null) return null;
  for (const element of Array.from(root.querySelectorAll<HTMLElement>('.bs-nt-card'))) {
    if (element.getAttribute('data-id') === id) return element;
  }
  return null;
}

/** Joins accessible-name parts (blanks are dropped). */
function joinLabel(parts: readonly string[]): string {
  return parts.filter((part) => part !== '').join('. ');
}

function reasonOf(error: unknown): string {
  return t(errorKeyOf(isIpcError(error) ? error.code : 'unknown'));
}

/** Updates the `?type=` value in the address bar in place (no history entry is added). */
function writeTypeToUrl(type: NoteType): void {
  try {
    const query = new URLSearchParams(window.location.search);
    if (type === 'all') query.delete('type');
    else query.set('type', type);
    window.history.replaceState(null, '', `?${query.toString()}`);
  } catch {
    // Restricted environment: the type stays in memory.
  }
}

export function Notes({ ipc, mock, navigate }: NotesProps): ReactNode {
  const toast = useToast();
  const [state, setState] = useState<LoadState>('loading');
  const [rows, setRows] = useState<AnnotationRow[]>([]);
  const [type, setType] = useState<NoteType>(() =>
    noteTypeFrom(new URLSearchParams(window.location.search).get('type')),
  );
  const [bookId, setBookId] = useState('all');
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<ReadonlySet<string> | null>(null);
  // The ?note= id coming from a source-note chip in Notebook: the card gets focus.
  const deepNote = useRef<string | null>(new URLSearchParams(window.location.search).get('note'));
  const [focusId, setFocusId] = useState<string | null>(deepNote.current);
  const [reload, setReload] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<string | null>(null);
  const undoRef = useRef<(() => void) | null>(null);
  const language = getLanguage();

  // ---------------------------------------------------------------- data
  useEffect(() => {
    let active = true;
    setState('loading');
    loadAnnotations(ipc).then(
      (loaded) => {
        if (!active) return;
        setRows(buildRows(loaded.annotations, loaded.books, isNoteScreenKind));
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

  // Search: command (Rust `fold()` + FTS); an old response does not overwrite a newer one.
  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed === '') {
      setHits(null);
      return undefined;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      ipc.call('search_annotations', { query: trimmed }).then(
        (found) => {
          if (active) setHits(new Set(found.map((hit) => hit.id)));
        },
        () => {
          if (active) setHits(new Set());
        },
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [ipc, query]);

  const changeType = useCallback((next: NoteType): void => {
    setType(next);
    writeTypeToUrl(next);
  }, []);

  // ---------------------------------------------------------------- derived
  const byType = useMemo(
    () => rows.filter((row) => matchesType(row.annotation, type)),
    [rows, type],
  );
  const bookOptions = useMemo(() => booksOf(byType, language), [byType, language]);
  const effectiveBook = bookOptions.some((entry) => entry.book.id === bookId) ? bookId : 'all';
  const visible = useMemo(() => {
    const byBook = filterByBook(byType, effectiveBook);
    return hits === null ? byBook : byBook.filter((row) => hits.has(row.annotation.id));
  }, [byType, effectiveBook, hits]);
  const groups = useMemo(() => groupByBook(visible, language), [visible, language]);
  const order = useMemo(() => groups.flatMap((group) => group.rows), [groups]);

  const total = byType.length;
  const countText =
    visible.length === total
      ? t('notes.count', { count: total })
      : t('notes.count.of', { shown: visible.length, total });
  const filtered = effectiveBook !== 'all' || query.trim() !== '' || type !== 'all';

  const activeId =
    focusId !== null && order.some((row) => row.annotation.id === focusId)
      ? focusId
      : (order[0]?.annotation.id ?? null);

  // ---------------------------------------------------------------- actions
  const jump = useCallback(
    (row: AnnotationRow): void => {
      const params: Record<string, string | null> = { book: row.book.id, mock: mock ? '1' : null };
      params.page = row.page === null ? null : String(row.page);
      // Region note: the reader opens at that page and the region is briefly highlighted.
      if (row.annotation.kind === 'region') params.region = row.annotation.id;
      navigate('reader', params);
    },
    [mock, navigate],
  );

  /** Similar mark: opens that mark of another book at that page. */
  const openEcho = useCallback(
    (echo: NotebookEcho): void => {
      const params: Record<string, string | null> = { book: echo.book_id, mock: mock ? '1' : null };
      params.page = echo.page === null ? null : String(echo.page);
      if (echo.kind === 'region') params.region = echo.annotation_id;
      navigate('reader', params);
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
        toast(t('notes.restored'));
      } catch (error: unknown) {
        toast(t('notes.restore.failed', { reason: reasonOf(error) }));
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
        toast(t('notes.delete.failed', { reason: reasonOf(error) }));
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
      toast(t('notes.deleted'), { label: t('toast.undo'), onAction: undo, ttlMs: UNDO_MS });
    },
    [ipc, order, restore, toast],
  );

  // After delete/undo, moves focus to the neighboring card.
  useEffect(() => {
    const id = pendingFocus.current;
    if (id === null) return;
    pendingFocus.current = null;
    findCard(listRef.current, id)?.focus();
  });

  // `?note=` link: when the list is ready bring the relevant card into view.
  useEffect(() => {
    if (state !== 'ready' || deepNote.current === null) return;
    const id = deepNote.current;
    deepNote.current = null;
    const card = findCard(listRef.current, id);
    if (card === null) return;
    card.focus();
    if (typeof card.scrollIntoView === 'function') card.scrollIntoView({ block: 'nearest' });
  }, [state, rows]);

  // Global shortcuts: `/` searches, Ctrl+Z undoes the last delete.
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
    const card = target.closest<HTMLElement>('.bs-nt-card');
    if (card === null) return;
    const id = card.getAttribute('data-id');
    const row = order.find((candidate) => candidate.annotation.id === id);
    if (row === undefined) return;
    const onCard = target === card;
    if (event.key === 'Delete') {
      event.preventDefault();
      void remove(row);
      return;
    }
    if (!onCard) return;
    const index = order.indexOf(row);
    let next = -1;
    if (event.key === 'ArrowDown') next = index + 1;
    else if (event.key === 'ArrowUp') next = index - 1;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = order.length - 1;
    else if (event.key === 'Enter') {
      event.preventDefault();
      jump(row);
      return;
    }
    if (next < 0) return;
    event.preventDefault();
    const target2 = order[Math.min(order.length - 1, next)];
    if (target2 === undefined) return;
    setFocusId(target2.annotation.id);
    pendingFocus.current = target2.annotation.id;
    // So focus moves even when the active card does not change: the effect runs on every draw; force a draw.
    findCard(listRef.current, target2.annotation.id)?.focus();
  };

  // ---------------------------------------------------------------- drawing
  const typeChips = (
    <div className="bs-seg bs-nt-types" role="group" aria-label={t('notes.type.label')}>
      {NOTE_TYPES.map((value) => (
        <button
          key={value}
          type="button"
          className="bs-chip"
          aria-pressed={type === value ? 'true' : 'false'}
          data-type={value}
          onClick={() => changeType(value)}
        >
          {t(TYPE_LABEL[value])}
        </button>
      ))}
    </div>
  );

  const bookSelect: SelectOption<string>[] = [
    { value: 'all', label: t('notes.book.all') },
    ...bookOptions.map((entry) => ({
      value: entry.book.id,
      label: `${entry.book.title} (${entry.count})`,
    })),
  ];

  const card = (row: AnnotationRow): ReactNode => {
    const { annotation } = row;
    const active = annotation.id === activeId;
    const kind = kindOf(annotation);
    const quote = annotation.quote ?? '';
    const note = hasNote(annotation) ? (annotation.note ?? '') : '';
    const source =
      row.page === null ? row.book.title : t('notes.src', { book: row.book.title, page: row.page });
    const region =
      annotation.kind === 'region' ? parseRegionLocator(annotation.locator_json) : null;
    const reader = `?view=reader&book=${encodeURIComponent(row.book.id)}${
      row.page === null ? '' : `&page=${row.page}`
    }${annotation.kind === 'region' ? `&region=${encodeURIComponent(annotation.id)}` : ''}`;
    const tab = active ? 0 : -1;
    const cardLabel = joinLabel([
      t(kind.label),
      quote,
      note === '' ? '' : `${t('notes.note.label')}: ${note}`,
      source,
    ]);
    return (
      <li
        key={annotation.id}
        className="bs-nt-card bs-plate"
        data-id={annotation.id}
        data-c={annotation.color ?? 'yellow'}
        data-kind={annotation.kind}
        tabIndex={tab}
        aria-label={cardLabel}
        onFocus={() => setFocusId(annotation.id)}
      >
        <span className="bs-nt-bar" aria-hidden="true" />
        <div className="bs-nt-head">
          <span className="bs-nt-mean">
            <span className="bs-nt-tile" aria-hidden="true">
              <NtIcon name={kind.icon} />
            </span>
            <span className="bs-nt-mean-t">{t(kind.label)}</span>
          </span>
          <span className="bs-nt-date">{dateOf(annotation.created_at)}</span>
        </div>
        <div className="bs-nt-body">
          {region === null ? null : (
            <div className="bs-nt-region">
              <RegionThumb
                ipc={ipc}
                book={row.book}
                page={region.page}
                rect={region.rect}
                mock={mock}
              />
              <span className="bs-nt-region-t">
                {t('region.thumb.page', { page: region.page })}
              </span>
            </div>
          )}
          {quote === '' ? null : <blockquote className="bs-nt-quote">{quote}</blockquote>}
          {note === '' ? null : (
            <p className="bs-nt-note">
              <NtIcon name="note" />
              <span className="bs-nt-note-t">{note}</span>
            </p>
          )}
        </div>
        <div className="bs-nt-meta">
          <a
            className="bs-nt-src"
            href={reader}
            tabIndex={tab}
            title={t('notes.jump')}
            onClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              jump(row);
            }}
          >
            {source}
          </a>
        </div>
        <div className="bs-nt-actions">
          <a
            className="bs-nt-act"
            href={reader}
            tabIndex={tab}
            aria-label={t('notes.jump')}
            title={t('notes.jump')}
            onClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              jump(row);
            }}
          >
            <NtIcon name="jump" />
          </a>
          <button
            type="button"
            className="bs-nt-act"
            tabIndex={tab}
            aria-label={t('notes.delete')}
            title={t('notes.delete')}
            onClick={() => void remove(row)}
          >
            <NtIcon name="trash" />
          </button>
        </div>
        {focusId === annotation.id && annotation.kind !== 'bookmark' ? (
          <EchoStrip
            ipc={ipc}
            source={{ kind: 'annotation', annotationId: annotation.id }}
            onOpen={openEcho}
          />
        ) : null}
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
            {t('notes.loading')}
          </p>
          {Array.from({ length: 6 }, (_, index) => (
            <div
              className="bs-nt-card bs-nt-skel bs-plate"
              aria-hidden="true"
              key={`skeleton-${index}`}
            >
              <span className="bs-nt-sk bs-skel" />
              <span className="bs-nt-sk l1 bs-skel" />
              <span className="bs-nt-sk l2 bs-skel" />
              <span className="bs-nt-sk l3 bs-skel" />
            </div>
          ))}
        </>
      );
    }
    if (state === 'error') {
      return (
        <div className="bs-nt-invite bs-frame" role="alert">
          <h2>{t('notes.error.h')}</h2>
          <p>{t('notes.error.p')}</p>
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
    if (emptyAll) {
      return (
        <div className="bs-nt-invite bs-frame" role="status">
          <span className="bs-nt-invite-art bs-empty-host" aria-hidden="true">
            <EmptySprite name="notes" />
            <span className="bs-empty-icon">
              <NtIcon name="note" />
            </span>
          </span>
          <h2>{t('notes.empty.h')}</h2>
          <p>{t('notes.empty.p')}</p>
          <ol className="bs-nt-steps">
            <li>{t('notes.empty.s1')}</li>
            <li>{t('notes.empty.s2')}</li>
            <li>{t('notes.empty.s3')}</li>
          </ol>
          <div className="bs-nt-invite-row">
            <button
              type="button"
              className="bs-btn bs-btn-primary"
              onClick={() => navigate('library')}
            >
              {t('notes.empty.go')}
            </button>
          </div>
        </div>
      );
    }
    if (emptyFiltered) {
      return (
        <div className="bs-nt-invite bs-frame" role="status">
          <span className="bs-nt-invite-art" aria-hidden="true">
            <Icon name="search" />
          </span>
          <h2>
            {query.trim().length === 0
              ? t('notes.none.h')
              : t('notes.none.hq', { q: query.trim() })}
          </h2>
          <p>{t('notes.none.p')}</p>
          <div className="bs-nt-invite-row">
            {query.trim() === '' ? null : (
              <button
                type="button"
                className="bs-btn bs-btn-plate"
                onClick={() => {
                  setQuery('');
                  searchRef.current?.focus();
                }}
              >
                {t('notes.none.clearq')}
              </button>
            )}
            {filtered ? (
              <button
                type="button"
                className="bs-btn bs-btn-plate"
                onClick={() => {
                  setQuery('');
                  setBookId('all');
                  changeType('all');
                }}
              >
                {t('notes.none.reset')}
              </button>
            ) : null}
          </div>
        </div>
      );
    }
    return groups.map((group) => {
      const titleId = `bs-nt-g-${group.book.id}`;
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
              <span className="bs-nt-gh-n">{t('notes.count', { count: group.rows.length })}</span>
            </a>
          </div>
          <ul className="bs-nt-items">{group.rows.map(card)}</ul>
        </section>
      );
    });
  })();

  return (
    <>
      <TopBarSlot>
        <div className="bs-nt-top">
          <PageHead title={t('notes.title')} sub={state === 'ready' ? countText : ''} />
          <label className="bs-search" role="search">
            <ThemedIcon name="search" />
            <input
              ref={searchRef}
              type="search"
              autoComplete="off"
              spellCheck={false}
              placeholder={t('notes.search.placeholder')}
              aria-label={t('notes.search.label')}
              aria-controls="bs-nt-list"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && query !== '') {
                  event.preventDefault();
                  event.stopPropagation();
                  setQuery('');
                } else if (event.key === 'ArrowDown') {
                  const first = listRef.current?.querySelector<HTMLElement>('.bs-nt-card');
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
          <button
            type="button"
            className="bs-btn bs-btn-primary bs-nt-export"
            onClick={() => navigate('settings', { tab: 'data', mock: mock ? '1' : null })}
          >
            <NtIcon name="download" />
            <span>{t('notes.export')}</span>
          </button>
        </div>
      </TopBarSlot>

      <div className="bs-ann bs-nt" data-state={state} data-type={type}>
        <div className="bs-nt-toolbar">
          <div className="bs-nt-row">
            <div className="bs-nt-segs">{typeChips}</div>
            <div className="bs-nt-tools">
              {bookOptions.length > 1 ? (
                <ThemedSelect
                  id="bs-nt-book"
                  label={t('notes.book.label')}
                  value={effectiveBook}
                  options={bookSelect}
                  onChange={setBookId}
                />
              ) : null}
            </div>
          </div>
        </div>

        <section className="bs-nt-case bs-frame" aria-label={t('notes.title')}>
          <div className="bs-nt-scroll bs-scroll">
            <div
              ref={listRef}
              id="bs-nt-list"
              className="bs-nt-list"
              aria-label={t('notes.list.label')}
              aria-busy={state === 'loading' ? 'true' : undefined}
              onKeyDown={onListKeyDown}
            >
              {body}
            </div>
          </div>
        </section>
        <p className="bs-sr" aria-live="polite">
          {state === 'ready' && filtered ? t('notes.live', { shown: visible.length, total }) : ''}
        </p>
      </div>
    </>
  );
}
