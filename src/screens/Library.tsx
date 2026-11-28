/**
 * Library screen: the product counterpart of the North Star prototype.
 *
 * Behavior matches the prototype: shelf / grid / list, Turkish-folded search,
 * sorting, density, kind chips + format/shelf filter, "Continue reading", quote of the day,
 * the "Up next" queue (mock), the book context menu, empty state, skeleton, keyboard
 * (roving tabindex).
 *
 * Data: `?mock=1` -> `libraryData.MOCK_BOOKS`; real mode -> `library_books` IPC (only added books, in pages of 500).
 * In real mode, fields the IPC does not provide (author, progress, shelf, duration) stay `null`
 * and the UI does not show them; nothing is made up. In real mode only working
 * actions and options that match the data are shown: "Up next",
 * the quote card, "Continue reading", the shelf list, author/progress sorting,
 * non-matching kind/format chips and the "Show" item exist only in `mock` mode.
 * "Remove" works in both modes: `book_remove` in real mode, `book_restore` on undo;
 * there is no confirmation dialog (in either mode), the toast carries [Undo].
 * "Add book" is wired to the file picker (PDF only).
 * First 60 seconds: in real mode a "Resume" card (only if some book has progress),
 * adding by drag-and-drop (Tauri drag-drop event -> `open_picked_path`),
 * an empty-library drop zone, a one-time hint strip after the first book.
 * Info band: at most one at a time in the main column; priority hint > "Continue reading" (only when there is no right column) > the plaque of the day.
 * Shelves: the "Shelves" picker in the filter row selects a shelf and the library shows that shelf's books; shelf actions
 * (create, rename, delete, add book) are in the shelf strip above the list. Series: volumes of the same series are a single
 * stack card, clicking opens the volumes in order; when a volume is finished the Return card names the "Next volume". Series inference is in Rust.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

import {
  formatDate,
  formatNumber,
  getLanguage,
  subscribeLanguage,
  t,
  type Language,
  type MessageKey,
} from '../i18n';
import { EVENTS, LIBRARY_PAGE_MAX, isIpcError, type BookSummary, type Ipc } from '../ipc';
import { errorKeyOf } from '../ipc/errorKey';
import { fold } from '../readers/pdf/fold';
import { metadataArgs } from '../readers/pdf/metadata';
import { Icon, ThemedIcon } from '../shell/icons';
import { SpriteAnim } from '../shell/sprites';
import { WinterDiorama } from '../shell/WinterScene';
import { ADD_BOOK_EVENT, ADD_BOOK_PARAM } from '../shell/appEvents';
import { useLayoutTier, useInviteFit } from '../shell/layout';
import { SidebarSlot, TopBarSlot } from '../shell/slots';
import { LAST_BOOK_STORAGE, type Navigate } from '../shell/types';
import { Dialog, Menu, TooltipView, useToast, useTooltip, type MenuGroup } from '../shell/ui';
import type { AppTheme } from '../styles/theme';
import { readStored, writeStored } from '../styles/theme';
import { forgetLastBook } from './lastBook';
import { AddBooksDialog, AddToShelf, CreateShelfDialog, shelfDisplayName } from './Collections';
import { NextVolumeCard } from './library/NextVolumeCard';
import { RelinkPanel } from './library/RelinkPanel';
import { RenameSeriesDialog, SeriesDialog, SeriesStrip } from './library/SeriesBar';
import { SeriesStack } from './library/SeriesStack';
import { buildEntries, entryId, pickNextVolume, type LibraryEntry } from './library/seriesView';
import { ShelfStrip } from './library/ShelfStrip';
import { useSeries } from './library/useSeries';
import { useShelves } from './library/useShelves';
import { FolderAddController } from './roots/FolderAddController';
import { requestAddFolder } from './roots/events';
import { BookDetailsDialog } from './BookDetailsDialog';
import { DailyPlaque } from './workshop/DailyPlaque';
import { useWorkshopState } from './workshop/useWorkshop';
import {
  FORMATS,
  KINDS,
  MOCK_BOOKS,
  MOCK_QUEUE,
  MODES,
  REAL_FORMATS,
  REAL_KINDS,
  REAL_SORTS,
  SHELVES,
  SORTS,
  SUPPORTED_FORMATS,
  authorLine,
  countUnit,
  formatDuration,
  formatList,
  formatMatchesFilter,
  formatPercent,
  lastReadValue,
  parseLibraryDate,
  fromSummary,
  nextCardId,
  quoteOfDay,
  removeBook as removeBookRow,
  alsoReading,
  resumeBook,
  shelfDevicePx,
  searchText,
  type BookKind,
  type Density,
  type LibraryBook,
  type LibraryMode,
  type Shelf,
  type SortKey,
} from './libraryData';
import { dropPathsOf } from './libraryDrop';
import type { DroppedImport } from '../ipc/generated/DroppedImport';
import { AlsoReading } from './library/AlsoReading';
import { ResumeCard } from './library/ResumeCard';
import { SideDrawer } from './library/SideDrawer';
import { createMetadataQueue, type MetadataOpener, type MetadataQueue } from './metadataQueue';

const MODE_STORAGE = 'bs.lib.mode';
const SORT_STORAGE = 'bs.lib.sort';
const DENSITY_STORAGE = 'bs.lib.density';
/** Settings key that records the first-book hint strip was shown once (`settings`, no new command). */
const HINT_SETTING = 'library.hint.done';
/** Settings key for the side drawer open state (`settings`, JSON boolean); defaults to closed. */
const DRAWER_SETTING = 'library.drawer.open';

/** Format filter labels: an explicit table instead of dynamic keys (typed i18n). */
const FORMAT_LABEL_KEYS: Readonly<Record<string, MessageKey>> = {
  all: 'lib.fmt.all',
  pdf: 'lib.fmt.pdf',
  epub: 'lib.fmt.epub',
  cbz: 'lib.fmt.cbz',
  cbr: 'lib.fmt.cbr',
  txt: 'lib.fmt.txt',
  md: 'lib.fmt.md',
  docx: 'lib.fmt.docx',
};

/**
 * Ids of books whose background metadata was attempted during the session. Even if the
 * library screen closes and reopens, a failed book is not retried.
 */
const metadataAttempted = new Set<string>();

/** The Sade theme has no shelf view; only grid and list are offered. */
const MINIMAL_MODES: readonly LibraryMode[] = ['grid', 'list'];
/** Shelf buttons in the Sade sidebar (order is visual order). */
const SHELF_FILTERS: readonly Shelf[] = ['reading', 'queued', 'toread', 'finished', 'dropped'];
/** Rust system shelf IDs backing the built-in kind tabs. */
const SYSTEM_SHELF_FOR_KIND: Readonly<Partial<Record<BookKind, string>>> = {
  book: 'sys-books',
  comic: 'sys-comics',
  article: 'sys-articles',
};

function pick<T extends string>(value: string | null, list: readonly T[], fallback: T): T {
  return value !== null && (list as readonly string[]).includes(value) ? (value as T) : fallback;
}

function queryParam(name: string): string | null {
  return new URLSearchParams(window.location.search).get(name);
}

/** Language subscription: translations and Intl formats refresh immediately. */
function useLanguage(): Language {
  const [language, setCurrent] = useState<Language>(() => getLanguage());
  useEffect(() => subscribeLanguage(() => setCurrent(getLanguage())), []);
  return language;
}

/**
 * Narrow top bar (<=760 css px, 200% scale): the view buttons move into the
 * toolbar; same layout as the North Star 200% screen.
 */
function useNarrowTopbar(): boolean {
  const [narrow, setNarrow] = useState(() => window.matchMedia('(max-width: 47.5rem)').matches);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 47.5rem)');
    const update = (): void => setNarrow(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return narrow;
}

function barWidth(progress: number, big: boolean): number {
  const full = big ? 62 : 38;
  const width = Math.round(full * Math.min(1, progress));
  return progress >= 1 ? (big ? 62 : 28) : Math.max(3, width);
}

function ProgressBar({ progress, big = false }: { progress: number; big?: boolean }) {
  const finished = progress >= 1;
  const className = `bs-bk-bar${finished ? ' fin' : ''}${big ? ' big' : ''}`;
  return (
    <span
      className={className}
      aria-hidden="true"
      style={{ '--w': String(barWidth(progress, big)) } as CSSProperties}
    >
      <i />
    </span>
  );
}

interface BookCardProps {
  book: LibraryBook;
  language: Language;
  mode: LibraryMode;
  selected: boolean;
  queued: boolean;
  tabbable: boolean;
  onOpen: (book: LibraryBook) => void;
  onMenu: (book: LibraryBook, anchor: HTMLElement) => void;
  /** Whether this card's "..." menu is open (`aria-expanded` on the trigger). */
  menuOpen: boolean;
  onRelink: (book: LibraryBook) => void;
  onHover: (book: LibraryBook, anchor: HTMLElement) => void;
  onLeave: () => void;
  /** Workshop life is on: a 12x12 seal in the corner of a finished book's cover. */
  stamped: boolean;
  /** Volume number (in the cover corner) while a series is open; `null` in the flat list. */
  volume?: number | null;
}

function bookAria(book: LibraryBook, language: Language, volume: number | null = null): string {
  const kind = book.kind === null ? '' : `, ${t(`lib.kind1.${book.kind}`)}`;
  let text = t('lib.book.aria', {
    title: book.title,
    author: book.author ?? '',
    kind,
    format: book.format.toLocaleUpperCase(language),
  });
  if (volume !== null) {
    text += `, ${t('series.vol', { n: new Intl.NumberFormat(language, { maximumFractionDigits: 2 }).format(volume) })}`;
  }
  if (book.missing) text += `, ${t('lib.missing.badge')}`;
  else if (book.progress !== null && book.progress >= 1) text += `, ${t('lib.book.finished')}`;
  else if (book.progress !== null && book.progress > 0) {
    text += `, ${t('lib.book.read', { pct: formatPercent(book.progress, language) })}`;
  }
  return text;
}

function BookCard({
  book,
  language,
  mode,
  selected,
  queued,
  tabbable,
  onOpen,
  onMenu,
  menuOpen,
  onRelink,
  onHover,
  onLeave,
  stamped,
  volume = null,
}: BookCardProps) {
  const started = book.progress !== null && book.progress > 0;
  const finished = book.progress !== null && book.progress >= 1;
  const list = mode === 'list';
  const grid = mode === 'grid';
  // "Last read" is written only when real reading data exists.
  // A never-opened or merely opened (no progress) book has NO row;
  // real progress/last-read data comes later.
  const last = lastReadValue(book, language);
  const author = authorLine(book);
  const time = formatDuration(book.minutes, language);
  const state = finished ? 'finished' : started ? 'reading' : 'new';

  return (
    <div
      className={list ? 'bs-bk bs-plate' : 'bs-bk'}
      role="listitem"
      data-id={book.id}
      data-kind={book.kind ?? undefined}
      data-missing={book.missing ? '1' : undefined}
      data-state={state}
      data-selected={selected ? '1' : undefined}
      data-queued={queued ? '1' : undefined}
      onContextMenu={(event) => {
        event.preventDefault();
        const more = event.currentTarget.querySelector<HTMLElement>('.bs-bk-more');
        if (more !== null) onMenu(book, more);
      }}
    >
      <a
        className="bs-bk-link"
        href={`?view=reader&book=${encodeURIComponent(book.id)}`}
        tabIndex={tabbable ? 0 : -1}
        aria-label={bookAria(book, language, volume)}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          if (book.missing) onRelink(book);
          else onOpen(book);
        }}
        onMouseEnter={(event) => onHover(book, event.currentTarget)}
        onMouseLeave={onLeave}
      >
        <span
          className="bs-bk-cover"
          aria-hidden="true"
          style={{ backgroundImage: `url(${book.cover})` }}
        >
          {book.kind === null ? null : (
            <span className="bs-bk-kind" data-kind={book.kind}>
              <span className="bs-bk-kind-t">{t(`lib.kind1.${book.kind}`)}</span>
            </span>
          )}
          {volume === null ? null : (
            <span className="bs-bk-vol">
              {new Intl.NumberFormat(language, { maximumFractionDigits: 2 }).format(volume)}
            </span>
          )}
          {stamped && finished && !book.missing ? (
            <span className="bs-bk-stamp" aria-hidden="true" />
          ) : null}
          {book.missing ? (
            <span className="bs-bk-warn">
              <Icon name="warn" />
            </span>
          ) : null}
        </span>

        <span className="bs-bk-plate bs-plate">
          <span className="bs-bk-title" title={mode === 'shelf' ? undefined : book.title}>
            {book.title}
          </span>
          {author === null ? null : (
            <span className="bs-bk-author" title={author} data-ellipsis="">
              {author}
            </span>
          )}

          {grid && (last !== null || time !== '') ? (
            <span className="bs-bk-meta">
              {last === null ? null : (
                <span className="bs-bk-last">{t('lib.book.lastRead', { when: last })}</span>
              )}
              {time === '' ? null : (
                <span className="bs-bk-time">{t('lib.book.time', { time })}</span>
              )}
            </span>
          ) : null}

          {started && !list && book.progress !== null ? (
            <span className="bs-bk-prog">
              <ProgressBar progress={book.progress} />
              {finished ? (
                <span className="bs-bk-seal" title={t('lib.book.seal')}>
                  <Icon name="check" />
                  <span className="bs-bk-seal-t">{t('lib.book.finished')}</span>
                </span>
              ) : (
                <span className="bs-bk-pct">{formatPercent(book.progress, language)}</span>
              )}
            </span>
          ) : null}

          {book.missing ? <span className="bs-bk-miss">{t('lib.missing.badge')}</span> : null}
        </span>

        {list ? (
          <span className="bs-bk-wide">
            <span className="bs-bk-c-fmt">{book.format.toLocaleUpperCase(language)}</span>
            <span className="bs-bk-c-type">
              {book.kind === null ? '—' : t(`lib.kind1.${book.kind}`)}
            </span>
            <span className="bs-bk-c-prog">
              {started && book.progress !== null ? (
                <>
                  <ProgressBar progress={book.progress} big />
                  <span className="bs-bk-pct">{formatPercent(book.progress, language)}</span>
                </>
              ) : (
                <span className="bs-bk-pct bs-faint">{t('lib.book.new')}</span>
              )}
            </span>
            <span className="bs-bk-c-last">{last ?? '—'}</span>
            <span className="bs-bk-c-time">{time === '' ? '—' : time}</span>
          </span>
        ) : null}
      </a>

      <button
        type="button"
        className="bs-bk-more"
        tabIndex={-1}
        aria-haspopup="menu"
        aria-expanded={menuOpen ? 'true' : 'false'}
        aria-label={t('lib.menu.more', { title: book.title })}
        title={t('lib.menu.more', { title: book.title })}
        onClick={(event) => {
          event.preventDefault();
          onMenu(book, event.currentTarget);
        }}
      >
        <Icon name="more" />
      </button>

      {book.missing ? (
        <button type="button" className="bs-bk-relink" tabIndex={-1} onClick={() => onRelink(book)}>
          {t('lib.relink')}
        </button>
      ) : null}
    </div>
  );
}

interface LibraryProps {
  ipc: Ipc;
  mock: boolean;
  theme: AppTheme;
  navigate: Navigate;
  /**
   * Opens a PDF document without rendering a page (background metadata). If not provided the queue
   * is not built: in mock/test mode the real engine is not reached.
   */
  openMetadata?: MetadataOpener;
}

export function Library({ ipc, mock, theme, navigate, openMetadata }: LibraryProps): ReactNode {
  const language = useLanguage();
  const narrowTopbar = useNarrowTopbar();
  const toast = useToast();
  const { layout } = useLayoutTier();
  const isSmithy = theme.startsWith('smithy');
  // Workshop: the plaque of the day and the cover seals share one payload; when life is off neither is drawn.
  const workshop = useWorkshopState(ipc, false);
  const stamps = workshop.load.status === 'ready' && workshop.load.state.enabled;

  const [mode, setMode] = useState<LibraryMode>(() =>
    pick(queryParam('mode') ?? readStored(MODE_STORAGE), MODES, isSmithy ? 'shelf' : 'grid'),
  );
  const [sort, setSort] = useState<SortKey>(() =>
    pick(queryParam('sort') ?? readStored(SORT_STORAGE), mock ? SORTS : REAL_SORTS, 'recent'),
  );
  const [density, setDensity] = useState<Density>(() =>
    pick(
      queryParam('density') ?? readStored(DENSITY_STORAGE),
      ['comfortable', 'compact'] as const,
      'comfortable',
    ),
  );
  const [kind, setKind] = useState<(typeof KINDS)[number]>(() =>
    pick(queryParam('kind'), mock ? KINDS : REAL_KINDS, 'all'),
  );
  const [format, setFormat] = useState<string>(() =>
    pick(queryParam('fmt'), mock ? FORMATS : REAL_FORMATS, 'all'),
  );
  // The shelf field is not in the real IPC: in real mode every book is "unshelved" and the shelf filter stays empty.
  const [shelf, setShelf] = useState<'all' | Shelf>(() =>
    mock ? pick(queryParam('shelf'), SHELVES, 'all') : 'all',
  );
  const [query, setQuery] = useState(() => queryParam('q') ?? '');
  // Shelves: the selected shelf is `collection=<id>` in the address; the old `?view=collections` address comes with `first`.
  const shelfView = useShelves(ipc, queryParam('collection'));
  const [createShelfOpen, setCreateShelfOpen] = useState(false);
  const [emptyShelfAddOpen, setEmptyShelfAddOpen] = useState(false);
  // Series: the open series is `series=<key>` in the address.
  const [seriesKey, setSeriesKey] = useState<string | null>(() => queryParam('series'));
  const [seriesBook, setSeriesBook] = useState<LibraryBook | null>(null);
  const [renamingSeries, setRenamingSeries] = useState(false);
  const [scene, setScene] = useState(() => queryParam('scene') !== 'off');
  // Side panel drawer (Smithy): closed by default; in real mode read once from settings and persisted on change.
  const [drawerOpen, setDrawerOpen] = useState(() => mock && queryParam('drawer') === 'open');
  const [state, setState] = useState<'ready' | 'loading' | 'empty'>(
    mock ? pick(queryParam('state'), ['ready', 'loading', 'empty'] as const, 'ready') : 'loading',
  );
  const [books, setBooks] = useState<LibraryBook[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(() => readStored(LAST_BOOK_STORAGE));
  const [focusId, setFocusId] = useState<string | null>(null);
  /** The card focus moves to when a card is removed: `{id: null}` = no cards left. */
  const [focusAfterRemove, setFocusAfterRemove] = useState<{ id: string | null } | null>(null);
  // The "Up next" queue is only a prototype sample (mock); in real mode it is not persistent and is empty.
  const [queue, setQueue] = useState<readonly string[]>(mock ? MOCK_QUEUE : []);
  const [menu, setMenu] = useState<{
    anchor: HTMLElement;
    groups: MenuGroup[];
    label: string;
    /** Id of the open trigger: `aria-expanded` is derived from it. */
    expandedKey: string;
    onPick: (id: string, group: string | undefined) => void;
  } | null>(null);
  const [dialog, setDialog] = useState<{
    title: string;
    body: ReactNode;
    actions: { label: string; primary?: boolean; onClick?: () => void }[];
  } | null>(null);
  /** "Add to shelf" dialog; draws its own Dialog. */
  const [shelfBook, setShelfBook] = useState<LibraryBook | null>(null);
  /** "Edit details" dialog: title/author/series change only in the database. */
  const [detailsBook, setDetailsBook] = useState<LibraryBook | null>(null);
  /** While the file picker is open a second click does not open another picker. */
  const [adding, setAdding] = useState(false);
  /** OS drag-and-drop: while a file is over the window an overlay is shown. */
  const [dragging, setDragging] = useState(() => mock && queryParam('drag') === '1');
  /**
   * First-book hint strip: in real mode 'unknown' until the `settings` key is read
   * (the strip is not drawn, no flicker); in mock it is shown only with `?hint=1` (prototype).
   */
  const [hint, setHint] = useState<'unknown' | 'show' | 'done'>(() =>
    mock ? (queryParam('hint') === '1' ? 'show' : 'done') : 'unknown',
  );
  /** Background metadata: the queue is built only in real mode and when the engine is provided. */
  const metadataQueueRef = useRef<MetadataQueue | null>(null);
  const mountedRef = useRef(true);
  const booksRef = useRef<readonly LibraryBook[]>([]);

  const tip = useTooltip();
  const scrollRef = useRef<HTMLDivElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  const inviteRef = useRef<HTMLDivElement>(null);
  const inviteArtRef = useRef<HTMLSpanElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [cols, setCols] = useState(6);
  const [gap, setGap] = useState(0);

  // Data (mock): immediate. `state` is read only in mock mode; in real mode this effect does nothing.
  useEffect(() => {
    if (!mock) return;
    setBooks(state === 'empty' ? [] : MOCK_BOOKS.map((book) => ({ ...book })));
  }, [mock, state]);

  // Data (real mode): from IPC, once on connect; "Retry" increments `reloadToken`.
  // All pages are loaded in order in chunks of 500 (the 21st and later books are visible too);
  // state does not change on intermediate chunks, there is a single "loading->ready" transition. A virtual list comes later.
  // `state` is not a dependency: the effect writes it, so the dependency would set up an infinite loop.
  const [reloadToken, setReloadToken] = useState(0);
  const reload = useCallback((): void => {
    setReloadToken((token) => token + 1);
  }, []);
  const series = useSeries(ipc, mock, reloadToken);
  useEffect(() => {
    if (mock) return;
    let active = true;
    setState('loading');
    void (async () => {
      try {
        const rows: BookSummary[] = [];
        for (;;) {
          const page = await ipc.call('library_books', {
            offset: rows.length,
            limit: LIBRARY_PAGE_MAX,
          });
          if (!active) return;
          rows.push(...page.items);
          // An empty chunk also stops: if the server gives less than `total` there is no infinite loop.
          if (page.items.length === 0 || rows.length >= page.total) break;
        }
        setBooks(rows.map(fromSummary));
        setLoadError(null);
        setState('ready');
      } catch (error: unknown) {
        if (!active) return;
        setLoadError(error instanceof Error ? error.message : String(error));
        setBooks([]);
        setState('ready');
      }
    })();
    return () => {
      active = false;
    };
  }, [ipc, mock, reloadToken]);

  // Background metadata: as `library_books` refreshes, PDFs missing author/page
  // count enter a low-priority queue. The document is opened with the engine,
  // no page is rendered; the result is written with `book_update_metadata` and the card
  // updates at the same time. When the screen closes the queue is cancelled (no timer leak).
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    booksRef.current = books;
  }, [books]);

  useEffect(() => {
    if (mock || openMetadata === undefined) return;
    const queue = createMetadataQueue({
      open: openMetadata,
      attempted: metadataAttempted,
      save: async (bookId, metadata) => {
        const updated = await ipc.call('book_update_metadata', metadataArgs(bookId, metadata));
        if (!mountedRef.current) return;
        setBooks((current) =>
          current.map((row) => (row.id === bookId ? fromSummary(updated) : row)),
        );
      },
    });
    metadataQueueRef.current = queue;
    queue.update(booksRef.current);
    return () => {
      queue.cancel();
      metadataQueueRef.current = null;
    };
  }, [ipc, mock, openMetadata]);

  useEffect(() => {
    if (mock) return;
    metadataQueueRef.current?.update(books);
  }, [books, mock]);

  const effectiveMode: LibraryMode = mode === 'shelf' && !isSmithy ? 'grid' : mode;

  // Write to the URL (so history does not bloat: replaceState).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const set = (key: string, value: string | null): void => {
      if (value === null) params.delete(key);
      else params.set(key, value);
    };
    set('mode', mode);
    set('sort', sort === 'recent' ? null : sort);
    set('density', density === 'comfortable' ? null : density);
    set('kind', kind === 'all' ? null : kind);
    set('fmt', format === 'all' ? null : format);
    set('shelf', shelf === 'all' ? null : shelf);
    set('q', query === '' ? null : query);
    set('collection', shelfView.selectedId);
    set('series', seriesKey);
    set('scene', scene ? null : 'off');
    try {
      history.replaceState(null, '', `?${params.toString()}`);
    } catch {
      // file:// or a restricted environment: state stays in memory.
    }
  }, [mode, sort, density, kind, format, shelf, query, scene, shelfView.selectedId, seriesKey]);

  const members = shelfView.memberIds;
  const shown = useMemo(() => {
    const tokens = fold(query).split(' ').filter(Boolean);
    const list = books.filter((book) => {
      if (kind !== 'all' && book.kind !== kind) return false;
      if (!formatMatchesFilter(book.format, format)) return false;
      if (shelf !== 'all' && book.shelf !== shelf) return false;
      if (members !== null && !members.has(book.id)) return false;
      const text = searchText(book);
      return tokens.every((token) => text.includes(token));
    });
    const collator = new Intl.Collator(language, { sensitivity: 'base' });
    const byTitle = (a: LibraryBook, b: LibraryBook): number =>
      collator.compare(fold(a.title), fold(b.title));
    const byDate = (a: string | null, b: string | null): number => (b ?? '').localeCompare(a ?? '');
    const comparators: Record<SortKey, (a: LibraryBook, b: LibraryBook) => number> = {
      // Server order: last opened DESC (never-opened last), ties by added DESC.
      recent: (a, b) =>
        byDate(a.lastOpened, b.lastOpened) || byDate(a.added, b.added) || byTitle(a, b),
      title: byTitle,
      // A book with an unknown author falls to the end (in real mode the author does not exist until first open).
      author: (a, b) => {
        const x = authorLine(a);
        const y = authorLine(b);
        if (x === null || y === null) {
          return x === y ? byTitle(a, b) : x === null ? 1 : -1;
        }
        return collator.compare(fold(x), fold(y)) || byTitle(a, b);
      },
      added: (a, b) => byDate(a.added, b.added) || byTitle(a, b),
      progress: (a, b) => (b.progress ?? -Infinity) - (a.progress ?? -Infinity) || byTitle(a, b),
    };
    return [...list].sort(comparators[sort]);
  }, [books, kind, format, shelf, members, query, sort, language]);

  // Stacks: the filtered list folds into Rust's series groups; when a series is open only that series' volumes, in volume order.
  const entries = useMemo(
    () => buildEntries(shown, series.groups, seriesKey),
    [shown, series.groups, seriesKey],
  );
  const openGroup =
    seriesKey === null ? null : (series.groups.find((row) => row.key === seriesKey) ?? null);
  // If the series in the address no longer exists (volume removed / manually taken out) the library returns to the normal view; untouched until the list loads.
  useEffect(() => {
    if (seriesKey !== null && series.ready && openGroup === null) setSeriesKey(null);
  }, [seriesKey, series.ready, openGroup]);
  // While a series is open the counted books are the filtered volumes.
  const shownCount = entries.reduce(
    (sum, entry) => sum + (entry.kind === 'stack' ? entry.members.length : 1),
    0,
  );

  // Empty-library invitation card: in a short window the scene strip is sacrificed, the text
  // and "Add book" stay (the card has no scrollbar of its own).
  useInviteFit(
    scrollRef,
    inviteRef,
    inviteArtRef,
    books.length === 0 && shown.length === 0 && state !== 'loading' && loadError === null,
  );

  // After remove/undo, focus moves to the rendered card. The DOM query is made
  // in the effect: cards re-render only once `books` updates.
  // If no card is left, focus goes to search; the keyboard flow is not wasted.
  useEffect(() => {
    if (focusAfterRemove === null) return;
    const targetId = focusAfterRemove.id;
    setFocusAfterRemove(null);
    const links = Array.from(rowsRef.current?.querySelectorAll<HTMLElement>('.bs-bk-link') ?? []);
    const target =
      targetId === null
        ? undefined
        : links.find((link) => link.closest('.bs-bk')?.getAttribute('data-id') === targetId);
    if (target === undefined) {
      searchRef.current?.focus();
      return;
    }
    links.forEach((link) => {
      link.tabIndex = -1;
    });
    target.tabIndex = 0;
    target.focus();
  }, [focusAfterRemove]);

  // Keep the drawer below the toolbar (`--bs-drawer-top`) so search, Add, Shelves/Filters/Sort/Display stay accessible.
  useEffect(() => {
    const toolbar = document.querySelector('.bs-lib-toolbar');
    const drawer = document.querySelector<HTMLElement>('.bs-drawer');
    if (toolbar === null || drawer === null) return undefined;
    const place = (): void => {
      const px = Number.parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue('--bs-px'),
      );
      const unit = Number.isFinite(px) && px > 0 ? px : 2;
      drawer.style.setProperty(
        '--bs-drawer-top',
        `${Math.ceil(toolbar.getBoundingClientRect().bottom + 4 * unit)}px`,
      );
    };
    place();
    // The toolbar can shift vertically without resizing when a band/hint appears: observe the shelf too.
    const observer = new ResizeObserver(place);
    observer.observe(toolbar);
    const shelf = document.querySelector('.bs-lib-scroll');
    if (shelf !== null) observer.observe(shelf);
    window.addEventListener('resize', place);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [isSmithy, state, layout]);

  // Shelf scale + column and gap: shelf cell 58, row step 112 (art pixels). Scales `--bs-px` in whole device pixels
  // on the shelf scroller when the window is large (`shelfDevicePx`) so covers, board, plaques and bars scale together.
  useEffect(() => {
    const scroller = scrollRef.current;
    if (scroller === null) return;
    const measure = (): void => {
      const dpr = window.devicePixelRatio || 1;
      const base = Math.max(1, Math.round(2 * dpr));
      const rect = scroller.getBoundingClientRect();
      const device =
        effectiveMode === 'shelf' && isSmithy ? shelfDevicePx(rect.width, rect.height, dpr) : base;
      const unit = device / dpr;
      if (device === base) {
        scroller.removeAttribute('data-scale');
        scroller.style.removeProperty('--bs-px');
      } else {
        scroller.setAttribute('data-scale', String(device));
        scroller.style.setProperty('--bs-px', `${unit}px`);
      }
      if (effectiveMode !== 'shelf') return;
      const available = scroller.clientWidth / unit - 2 * 24;
      const cell = 58;
      const effective = cell + (density === 'comfortable' ? 1 : 0);
      const nextCols = Math.max(1, Math.floor(available / effective));
      const nextGap = Math.max(0, Math.floor((available - nextCols * cell) / (nextCols + 1)));
      setCols(nextCols);
      setGap(nextGap);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [effectiveMode, density, shown.length, isSmithy]);

  const resume = useMemo(() => resumeBook(books), [books]);
  const also = useMemo(() => alsoReading(books, resume?.id ?? null), [books, resume]);
  // "Next volume": when a volume is finished it replaces the Return card; time decides the race (Rust made the volume decision).
  const nextVolume = useMemo(() => {
    const info = pickNextVolume(series.groups, books);
    if (info === null) return null;
    const at = info.group.last_read_at ?? '';
    return resume === null || at >= (resume.lastOpened ?? '') ? info : null;
  }, [series.groups, books, resume]);

  const quote = useMemo(() => quoteOfDay(language), [language]);
  const quoteBook =
    quote === null ? null : (books.find((book) => book.id === quote.bookId) ?? null);

  // In Smithy the card titles are in the pixel font and UPPERCASE; the uppercasing is
  // done with `toLocaleUpperCase(language)` (no CSS text-transform because of the İ/ı trap).
  const lab = (text: string): string => (isSmithy ? text.toLocaleUpperCase(language) : text);

  // The hint strip comes before the plaque of the day: the two do not appear at the same time.
  const hintVisible =
    hint === 'show' && books.length > 0 && state === 'ready' && loadError === null;

  const activeFilters = (format !== 'all' ? 1 : 0) + (shelf !== 'all' ? 1 : 0);
  const countText =
    shownCount === books.length
      ? t('lib.count', { count: books.length })
      : t('lib.count.of', { shown: shownCount, total: books.length });

  const tabbable = (id: string, index: number): boolean => {
    if (focusId !== null && entries.some((entry) => entryId(entry) === focusId))
      return id === focusId;
    if (selectedId !== null && entries.some((entry) => entryId(entry) === selectedId))
      return id === selectedId;
    return index === 0;
  };

  // First-book hint: the setting is read once; if it cannot be read the strip never appears (does not disturb).
  const hintRef = useRef(hint);
  useEffect(() => {
    hintRef.current = hint;
  }, [hint]);
  useEffect(() => {
    if (mock) return;
    let active = true;
    void (async () => {
      try {
        const row = await ipc.call('setting_get', { key: HINT_SETTING });
        if (active) setHint(row === null ? 'show' : 'done');
      } catch {
        if (active) setHint('done');
      }
    })();
    return () => {
      active = false;
    };
  }, [ipc, mock]);
  useEffect(() => {
    if (mock) return;
    let active = true;
    void (async () => {
      try {
        const row = await ipc.call('setting_get', { key: DRAWER_SETTING });
        if (active && row !== null) setDrawerOpen(row.value_json === 'true');
      } catch {
        // default to closed if unreadable
      }
    })();
    return () => {
      active = false;
    };
  }, [ipc, mock]);
  const changeDrawer = useCallback(
    (next: boolean): void => {
      setDrawerOpen(next);
      if (!mock) {
        void Promise.resolve(
          ipc.call('setting_set', { key: DRAWER_SETTING, valueJson: next ? 'true' : 'false' }),
        ).catch(() => undefined);
      }
    },
    [ipc, mock],
  );
  const finishHint = useCallback((): void => {
    if (hintRef.current !== 'show') return;
    hintRef.current = 'done';
    setHint('done');
    if (!mock) {
      void Promise.resolve(ipc.call('setting_set', { key: HINT_SETTING, valueJson: 'true' })).catch(
        () => undefined,
      );
    }
  }, [ipc, mock]);

  const openBook = useCallback(
    (book: LibraryBook) => {
      // When the user opens a book the background queue pauses (no new work).
      metadataQueueRef.current?.pause();
      // Already applied the hint: the strip never appears again.
      finishHint();
      // Reader writes `bs.lastBook`; here only the selection is kept.
      setSelectedId(book.id);
      navigate('reader', { book: book.id, mock: mock ? '1' : null });
    },
    [finishHint, mock, navigate],
  );

  /**
   * Undo: `book_restore` in real mode, then the row returns to its old
   * position. The row and position held during removal come from the caller;
   * the order is not re-filtered so the card appears where the user saw it.
   */
  const restoreToLibrary = useCallback(
    async (entry: { book: LibraryBook; index: number }): Promise<void> => {
      if (!mock) {
        try {
          await ipc.call('book_restore', { bookId: entry.book.id });
        } catch {
          toast(t('lib.remove.failed'));
          return;
        }
      }
      setBooks((current) => {
        if (current.some((row) => row.id === entry.book.id)) return current;
        const next = [...current];
        const at = entry.index < 0 ? next.length : Math.min(entry.index, next.length);
        next.splice(at, 0, entry.book);
        return next;
      });
      setFocusId(entry.book.id);
      setFocusAfterRemove({ id: entry.book.id });
    },
    [ipc, mock, toast],
  );

  /**
   * Removal from the library: NO confirmation dialog, since the action is
   * undoable. `book_remove` in real mode (soft removal; file, notes and progress
   * stay), memory only in mock. If `bs.lastBook` points at this book it is cleared;
   * focus goes to the next card (the previous one if it was the last).
   */
  const removeFromLibrary = useCallback(
    async (book: LibraryBook): Promise<void> => {
      // The position and focus target are computed BEFORE the list is filtered.
      const index = shown.findIndex((row) => row.id === book.id);
      const nextId = nextCardId(shown, book.id);
      if (!mock) {
        try {
          await ipc.call('book_remove', { bookId: book.id });
        } catch {
          toast(t('lib.remove.failed'));
          return;
        }
      }
      forgetLastBook(book.id);
      setSelectedId((current) => (current === book.id ? null : current));
      setBooks((current) => removeBookRow(current, book.id));
      setQueue((current) => current.filter((candidate) => candidate !== book.id));
      setFocusId(nextId);
      setFocusAfterRemove({ id: nextId });
      toast(t('lib.removed', { title: book.title }), {
        label: t('toast.undo'),
        onAction: () => void restoreToLibrary({ book, index }),
      });
    },
    [ipc, mock, restoreToLibrary, shown, toast],
  );

  /**
   * "Add book": local file picker -> the chosen path goes through the same
   * security gate as `open_picked_path` -> `library_books` refreshes. The book
   * is not forced open in the reader: the card stays visible and author/pages
   * are read in the background. Cancel and error are not silent: a short,
   * guiding notice is shown.
   */
  const addBooks = useCallback(async (): Promise<void> => {
    if (adding) return;
    setAdding(true);
    try {
      let picked: string | null;
      try {
        picked = await ipc.pickBookFile({
          title: t('lib.picker.title'),
          filterName: t('lib.picker.filter'),
        });
      } catch {
        toast(t('lib.picker.failed'));
        return;
      }
      if (picked === null) {
        toast(t('lib.picker.cancelled'));
        return;
      }
      try {
        const book = await ipc.call('open_picked_path', { grant: picked });
        if (book === null) {
          toast(t('lib.picker.cancelled'));
          return;
        }
        toast(t('lib.added', { title: book.title }));
        // Let the card appear at once; the queue fills in missing author/pages from the refreshed
        // `library_books` list (the book is not opened).
        reload();
      } catch (error: unknown) {
        const code = isIpcError(error) ? error.code : 'unknown';
        toast(t('lib.open.failed', { reason: t(errorKeyOf(code)) }));
      }
    } finally {
      setAdding(false);
    }
  }, [adding, ipc, reload, toast]);

  /**
   * Drag-and-drop: **Rust** captures the dropped files and adds them to the library
   * through the same security gate; the renderer does not process raw paths. The result
   * is reported with the `booksmith://drop-imported` event (summary + counts).
   */
  const addDropped = useCallback(
    (result: DroppedImport): void => {
      if (!mountedRef.current) return;
      const skipped = result.unsupported + result.failed;
      if (result.added.length > 0) {
        toast(
          skipped > 0
            ? t('lib.drop.mixed', {
                added: formatNumber(result.added.length),
                skipped: formatNumber(skipped),
              })
            : result.added.length === 1
              ? t('lib.added', { title: result.added[0]?.title ?? '' })
              : t('lib.drop.added', { count: formatNumber(result.added.length) }),
        );
        reload();
      } else if (result.failed > 0) {
        toast(t('lib.open.failed', { reason: t(errorKeyOf('io-error')) }));
      } else {
        toast(t('lib.drop.unsupported', { formats: formatList(SUPPORTED_FORMATS, language) }));
      }
    },
    [language, reload, toast],
  );
  useEffect(() => {
    let active = true;
    const offs: (() => void)[] = [];
    const watch = (event: Parameters<Ipc['on']>[0], handler: (payload: unknown) => void): void => {
      void ipc
        .on(event, handler)
        .then((off) => {
          if (active) offs.push(off);
          else off();
        })
        .catch(() => undefined);
    };
    watch(EVENTS.dragEnter, (payload) => setDragging(dropPathsOf(payload).length > 0));
    watch(EVENTS.dragLeave, () => setDragging(false));
    // Paths are not processed in the renderer; Rust captures them and reports the result via a separate event.
    watch(EVENTS.dragDrop, () => setDragging(false));
    watch(EVENTS.dropImported, (payload) => {
      addDropped(payload as DroppedImport);
    });
    return () => {
      active = false;
      offs.forEach((off) => off());
    };
  }, [ipc, addDropped]);

  // The welcome tour and the command palette request "Add book": same flow, same notices. When
  // coming from another screen `?add=1` is read once and removed from the address.
  const addBooksRef = useRef(addBooks);
  addBooksRef.current = addBooks;
  useEffect(() => {
    const onRequest = (): void => {
      void addBooksRef.current();
    };
    window.addEventListener(ADD_BOOK_EVENT, onRequest);
    const params = new URLSearchParams(window.location.search);
    if (params.get(ADD_BOOK_PARAM) === '1') {
      params.delete(ADD_BOOK_PARAM);
      try {
        history.replaceState(null, '', `?${params.toString()}`);
      } catch {
        // Restricted environment: the marker is consumed in memory.
      }
      onRequest();
    }
    return () => window.removeEventListener(ADD_BOOK_EVENT, onRequest);
  }, []);

  const openRelink = useCallback(
    (book: LibraryBook) => {
      setDialog({
        title: t('lib.missing.title'),
        body: (
          <>
            <div className="bs-warnrow">
              <Icon name="warn" />
              <p>
                {book.title}
                {book.author === null ? '' : ` — ${book.author}`}
              </p>
            </div>
            <p>{t('lib.missing.body')}</p>
            <p>{t('lib.missing.note')}</p>
            {/* Relinking: if a file with the same content is found a "Found: …" suggestion appears; confirmation is the user's. */}
            <RelinkPanel
              ipc={ipc}
              bookId={book.id}
              onLinked={() => {
                setDialog(null);
                reload();
              }}
            />
          </>
        ),
        // Removal is wired to the SAME flow as the card menu: no confirmation, the toast
        // carries [Undo]; `book_remove`/`book_restore` in real mode. The relink buttons are in RelinkPanel.
        actions: [
          { label: t('lib.missing.close') },
          {
            label: t('lib.missing.remove'),
            onClick: () => void removeFromLibrary(book),
          },
        ],
      });
    },
    [ipc, reload, removeFromLibrary],
  );

  const openMenu = useCallback(
    (book: LibraryBook, anchor: HTMLElement) => {
      // A second click on the same trigger closes; it does not reopen (smoke step 57
      // `57.toggle-noop`). Comparison is by node identity: a parent render
      // does not change the anchor.
      if (menu !== null && menu.anchor === anchor) {
        setMenu(null);
        return;
      }
      const queued = queue.includes(book.id);
      // In real mode only working actions are shown: "Open" and
      // "Remove" (`book_remove` exists); there is no Rust command for queue/show.
      const canUnshelf =
        shelfView.selected !== null &&
        (shelfView.selected.kind !== 'system' ||
          book.kind === null ||
          SYSTEM_SHELF_FOR_KIND[book.kind] !== shelfView.selected.id);
      const items: MenuGroup = {
        radio: false,
        items: [
          { id: 'open', label: t('lib.menu.open') },
          { id: 'shelf', label: t('col.menu.addto') },
          { id: 'details', label: t('bookedit.menu') },
          { id: 'series', label: t('series.menu') },
          ...(canUnshelf ? [{ id: 'unshelf', label: t('col.menu.remove') }] : []),
          ...(mock
            ? [
                {
                  id: queued ? 'unqueue' : 'queue',
                  label: queued ? t('lib.menu.queueRemove') : t('lib.menu.queueAdd'),
                },
              ]
            : []),
          ...(book.missing
            ? [{ id: 'relink', label: t('lib.menu.relink') }]
            : mock
              ? [{ id: 'reveal', label: t('lib.menu.reveal') }]
              : []),
          { id: 'remove', label: t('lib.menu.remove') },
        ],
      };
      setMenu({
        anchor,
        label: t('lib.menu.label'),
        groups: [items],
        expandedKey: `card:${book.id}`,
        onPick: (id) => {
          if (id === 'open') openBook(book);
          else if (id === 'shelf') setShelfBook(book);
          else if (id === 'details') setDetailsBook(book);
          else if (id === 'series') setSeriesBook(book);
          else if (id === 'unshelf') void shelfView.removeBook(book);
          else if (id === 'queue') {
            setQueue((current) => [...current, book.id]);
            toast(t('lib.queue.added', { title: book.title }));
          } else if (id === 'unqueue') {
            setQueue((current) => current.filter((candidate) => candidate !== book.id));
            toast(t('lib.queue.removed', { title: book.title }));
          } else if (id === 'relink') {
            openRelink(book);
          } else if (id === 'reveal') {
            // The file picker comes later; there is no fake function today.
            toast(t('lib.picker.soon'));
          } else if (id === 'remove') {
            // In both modes there is NO confirmation dialog: removal is soft and returns with the toast [Undo].
            void removeFromLibrary(book);
          }
        },
      });
    },
    [menu, mock, openBook, openRelink, queue, removeFromLibrary, shelfView, toast],
  );

  /**
   * Common rule for a trigger click: if the menu is already open on this trigger
   * close it, otherwise open it (toggle, no double open).
   */
  const toggleMenu = (anchor: HTMLElement, open: (target: HTMLElement) => void): void => {
    if (menu !== null && menu.anchor === anchor) setMenu(null);
    else open(anchor);
  };

  /** "Add book" menu: file or folder. */
  const openAddMenu = (anchor: HTMLElement): void => {
    setMenu({
      anchor,
      label: t('lib.add.menu'),
      groups: [
        {
          radio: false,
          items: [
            { id: 'file', label: t('lib.add.file'), icon: 'open' },
            { id: 'folder', label: t('lib.add.folder'), icon: 'folder' },
          ],
        },
      ],
      expandedKey: 'add',
      onPick: (id) => {
        if (id === 'file') void addBooks();
        else if (id === 'folder') requestAddFolder();
      },
    });
  };

  /** "Shelves" picker: All books + shelves + "New shelf...". If the shelf list failed to load the menu shows an error and retry. */
  const openShelves = (anchor: HTMLElement): void => {
    if (shelfView.status === 'error') {
      setMenu({
        anchor,
        label: t('shelf.menu.label'),
        expandedKey: 'shelves',
        groups: [
          {
            id: 'error',
            label: t('shelf.load.failed'),
            radio: false,
            items: [{ id: 'retry', label: t('col.error.retry') }],
          },
        ],
        onPick: (id) => {
          if (id === 'retry') shelfView.retry();
        },
      });
      return;
    }
    setMenu({
      anchor,
      label: t('shelf.menu.label'),
      expandedKey: 'shelves',
      groups: [
        {
          id: 'sh',
          items: [
            { id: 'all', label: t('shelf.menu.all'), checked: shelfView.selectedId === null },
            ...shelfView.shelves.map((row) => ({
              id: row.id,
              label: shelfDisplayName(row),
              hint: formatNumber(row.book_count),
              checked: shelfView.selectedId === row.id,
            })),
          ],
        },
        {
          id: 'new',
          radio: false,
          items: [{ id: 'new', label: t('shelf.menu.new'), icon: 'shelf' as const }],
        },
      ],
      onPick: (id, group) => {
        if (group === 'new') setCreateShelfOpen(true);
        else {
          shelfView.select(id === 'all' ? null : id);
          if (id !== 'all') setKind('all');
          setSeriesKey(null);
        }
      },
    });
  };

  const openDisplay = (anchor: HTMLElement): void => {
    const groups: MenuGroup[] = [
      {
        id: 'density',
        label: t('lib.density.label'),
        items: (['comfortable', 'compact'] as const).map((value) => ({
          id: value,
          label: t(`lib.density.${value}`),
          checked: density === value,
        })),
      },
    ];
    if (isSmithy && books.length > 0) {
      groups.push({
        id: 'scene',
        label: t('lib.scene.label'),
        items: [
          { id: 'show', label: t('lib.scene.show'), checked: scene },
          { id: 'hide', label: t('lib.scene.hide'), checked: !scene },
        ],
      });
    }
    setMenu({
      anchor,
      label: t('lib.display'),
      groups,
      expandedKey: 'display',
      onPick: (id, group) => {
        if (group === 'density' && (id === 'comfortable' || id === 'compact')) {
          setDensity(id);
          writeStored(DENSITY_STORAGE, id);
        } else if (group === 'scene') setScene(id === 'show');
      },
    });
  };

  const openFilters = (anchor: HTMLElement): void => {
    setMenu({
      anchor,
      label: t('lib.filters'),
      expandedKey: 'filters',
      groups: [
        {
          id: 'fmt',
          label: t('lib.fmt.h'),
          items: (mock ? FORMATS : REAL_FORMATS).map((value) => ({
            id: value,
            label: t(FORMAT_LABEL_KEYS[value] ?? 'lib.fmt.all'),
            checked: format === value,
          })),
        },
        // The shelf filter exists only in the prototype (mock); there are no shelves in real data.
        ...(mock
          ? [
              {
                id: 'shelf',
                label: t('lib.shelf.h'),
                items: SHELVES.map((value) => ({
                  id: value,
                  label: t(`lib.shelf.${value}`),
                  checked: shelf === value,
                })),
              },
            ]
          : []),
      ],
      onPick: (id, group) => {
        if (group === 'fmt') setFormat(id);
        else setShelf(id as 'all' | Shelf);
      },
    });
  };

  const openSort = (anchor: HTMLElement): void => {
    setMenu({
      anchor,
      label: t('lib.sort.label'),
      expandedKey: 'sort',
      groups: [
        {
          id: 'sort',
          items: (mock ? SORTS : REAL_SORTS).map((value) => ({
            id: value,
            label: t(`lib.sort.${value}`),
            checked: sort === value,
          })),
        },
      ],
      onPick: (id) => {
        if ((SORTS as readonly string[]).includes(id)) {
          setSort(id as SortKey);
          writeStored(SORT_STORAGE, id);
        }
      },
    });
  };

  // `/` goes to search, Esc clears search; arrows are roving tabindex.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      const inField =
        target !== null &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT');
      // "/" does not fire in an open menu: if focus escapes from the menu to search the menu's
      // keyboard contract (Esc/Tab) dies. When the menu closes the shortcut comes back.
      if (
        menu === null &&
        event.key === '/' &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !inField &&
        document.querySelector('dialog[open]') === null
      ) {
        event.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [menu]);

  const rowsColumns = (): number => {
    if (effectiveMode === 'shelf') return cols;
    if (effectiveMode === 'list') return 1;
    const links = Array.from(rowsRef.current?.querySelectorAll<HTMLElement>('.bs-bk') ?? []);
    if (links.length === 0) return 1;
    const top = links[0]?.offsetTop ?? 0;
    return Math.max(1, links.filter((node) => node.offsetTop === top).length);
  };

  const onRowsKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const target = event.target as HTMLElement;
    const item = target.closest('.bs-bk');
    if (item === null) return;
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      const book = books.find((candidate) => candidate.id === item.getAttribute('data-id'));
      const more = item.querySelector<HTMLElement>('.bs-bk-more');
      if (book !== undefined && more !== null) {
        event.preventDefault();
        openMenu(book, more);
      }
      return;
    }
    const link = target.closest<HTMLElement>('.bs-bk-link');
    if (link === null) return;
    const links = Array.from(rowsRef.current?.querySelectorAll<HTMLElement>('.bs-bk-link') ?? []);
    const index = links.indexOf(link);
    const columns = rowsColumns();
    const step =
      event.key === 'ArrowRight' && effectiveMode !== 'list'
        ? 1
        : event.key === 'ArrowLeft' && effectiveMode !== 'list'
          ? -1
          : event.key === 'ArrowDown'
            ? columns
            : event.key === 'ArrowUp'
              ? -columns
              : event.key === 'Home'
                ? -index
                : event.key === 'End'
                  ? links.length - 1 - index
                  : event.key === 'PageDown'
                    ? columns * 3
                    : event.key === 'PageUp'
                      ? -columns * 3
                      : 0;
    if (step === 0) return;
    event.preventDefault();
    const nextIndex = Math.max(0, Math.min(links.length - 1, index + step));
    const next = links[nextIndex];
    if (next === undefined) return;
    links.forEach((node) => {
      node.tabIndex = -1;
    });
    next.tabIndex = 0;
    next.focus();
    next.scrollIntoView({ block: 'nearest' });
    setFocusId(next.closest('.bs-bk')?.getAttribute('data-id') ?? null);
  };

  /** Open the series (stack clicked): volumes come in order, focus moves to the first volume. */
  const openSeries = (key: string): void => {
    const first = series.groups.find((row) => row.key === key)?.members[0]?.book_id ?? null;
    setSeriesKey(key);
    setFocusId(first);
    setFocusAfterRemove({ id: first });
    if (scrollRef.current !== null) scrollRef.current.scrollTop = 0;
  };
  /** Leave the series: the library returns to stacks, focus goes to the stack card. */
  const closeSeries = (): void => {
    const key = seriesKey;
    setSeriesKey(null);
    if (key !== null) {
      setFocusId(`stack:${key}`);
      setFocusAfterRemove({ id: `stack:${key}` });
    }
  };

  /* ---------------------------------------------------------------- cards */
  const resumeCard =
    nextVolume !== null ? (
      <NextVolumeCard info={nextVolume} language={language} lab={lab} onOpen={openBook} />
    ) : (
      <ResumeCard
        book={resume}
        ipc={ipc}
        mock={mock}
        language={language}
        lab={lab}
        onOpen={openBook}
      />
    );

  const quoteCard = (
    <section className="bs-lib-card bs-lib-quote bs-frame" aria-label={t('lib.quote.h')}>
      <p className="bs-lib-card-h">
        {lab(t('lib.quote.h'))}
        <span className="bs-rd-badge" title={t('ui.pv.tip')}>
          {t('ui.pv')}
        </span>
      </p>
      {quote === null || quoteBook === null ? null : (
        <>
          <blockquote
            className="bs-lq-text"
            lang={/[çğıöşüÇĞİÖŞÜ]/.test(quote.quote) ? 'tr' : 'en'}
          >
            {quote.quote}
          </blockquote>
          <div className="bs-lq-foot">
            <span className="bs-lq-hl" data-c={quote.color}>
              <i aria-hidden="true" />
              {t(`lib.hl.${quote.color}`)}
            </span>
            <a
              className="bs-lq-src"
              href={`?view=reader&book=${encodeURIComponent(quote.bookId)}`}
              title={t('lib.quote.open')}
              onClick={(event) => {
                event.preventDefault();
                openBook(quoteBook);
              }}
            >
              {t('lib.quote.src', { book: quoteBook.title, page: quote.page })}
            </a>
          </div>
        </>
      )}
    </section>
  );

  const queueStrip =
    !mock || books.length === 0 ? null : (
      <section className="bs-lib-queue" aria-label={t('lib.queue.h')}>
        <h2 className="bs-lib-card-h">{lab(t('lib.queue.h'))}</h2>
        {queue.length === 0 ? (
          <p className="bs-lib-muted bs-lq-empty">{t('lib.queue.empty')}</p>
        ) : (
          <ol className="bs-lq-list bs-scroll">
            {queue.map((id, index) => {
              const book = books.find((candidate) => candidate.id === id);
              if (book === undefined) return null;
              const move = (delta: number): void => {
                const from = queue.indexOf(id);
                const to = from + delta;
                if (from < 0 || to < 0 || to >= queue.length) return;
                const next = [...queue];
                next.splice(from, 1);
                next.splice(to, 0, id);
                setQueue(next);
                toast(t('lib.queue.moved', { title: book.title, n: to + 1 }));
              };
              return (
                <li className="bs-lq-i" data-id={id} key={id}>
                  <a
                    className="bs-lq-link"
                    href={`?view=reader&book=${encodeURIComponent(id)}`}
                    onClick={(event) => {
                      event.preventDefault();
                      openBook(book);
                    }}
                    onKeyDown={(event) => {
                      if (
                        event.altKey &&
                        (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
                      ) {
                        event.preventDefault();
                        move(event.key === 'ArrowLeft' ? -1 : 1);
                      }
                    }}
                  >
                    <span className="bs-lq-n">{index + 1}</span>
                    <span
                      className="bs-lq-cover"
                      aria-hidden="true"
                      style={{ backgroundImage: `url(${book.cover})` }}
                    />
                    <span className="bs-lq-t">{book.title}</span>
                  </a>
                  <span className="bs-lq-mv">
                    <button
                      type="button"
                      aria-label={t('lib.queue.earlier', { title: book.title })}
                      disabled={index === 0}
                      onClick={() => move(-1)}
                    >
                      <Icon name="arrowl" />
                    </button>
                    <button
                      type="button"
                      aria-label={t('lib.queue.later', { title: book.title })}
                      disabled={index === queue.length - 1}
                      onClick={() => move(1)}
                    >
                      <Icon name="arrowr" />
                    </button>
                  </span>
                </li>
              );
            })}
          </ol>
        )}
      </section>
    );

  // "Resume" is drawn in real mode only when a book with progress exists (no empty card).
  // "Quote of the day" exists only in mock because the IPC has no quote data.
  const showResume = books.length > 0 && (mock || resume !== null || nextVolume !== null);
  const showQuote = mock && books.length > 0;
  // Info band policy: AT MOST ONE info band in the main column at a time. Priority: hint > "Continue reading"
  // > plaque of the day. "Continue reading" is a compact one-line band in every theme and window size; the side drawer
  // holds only the scene + "Also reading". Until the hint setting is read ('unknown') no band is drawn so the shelf never jumps.
  // The quote of the day (mock only) stays only in the drawer so there is no second band.
  const bandsReady = hint !== 'unknown';
  const resumeBand = bandsReady && !hintVisible && showResume;
  const plaqueBand = bandsReady && !hintVisible && !resumeBand && books.length > 0;
  const home = resumeBand ? <div className="bs-lib-home">{resumeCard}</div> : null;

  // Empty library + full layout: keep the scene pinned on the right (no tab/Close).
  const pinnedDrawer = layout === 'full' && books.length === 0 && state !== 'loading';
  const diorama = isSmithy ? (
    <SideDrawer open={drawerOpen} onOpenChange={changeDrawer} pinned={pinnedDrawer} tip={tip}>
      <WinterDiorama
        framed
        empty={books.length === 0}
        hidden={!scene && books.length > 0}
        label={books.length === 0 ? t('lib.empty.scene') : undefined}
      />
      {showResume && nextVolume === null ? (
        <AlsoReading books={also} language={language} lab={lab} onOpen={openBook} />
      ) : null}
      {showQuote ? quoteCard : null}
    </SideDrawer>
  ) : null;

  // The shelf list exists only in the prototype; in real data every book's shelf is empty.
  const shelvesList =
    mock && !isSmithy && layout !== 'compact' ? (
      <SidebarSlot>
        <div className="bs-lib-shelves" role="group" aria-label={t('lib.shelves.h')}>
          <p className="bs-lib-shelves-h">{t('lib.shelves.h')}</p>
          {SHELF_FILTERS.map((value) => (
            <button
              key={value}
              type="button"
              className="bs-lib-shelf"
              aria-pressed={shelf === value ? 'true' : 'false'}
              onClick={() => setShelf(shelf === value ? 'all' : value)}
            >
              <span>{t(`lib.shelf.${value}`)}</span>
              <span className="bs-lib-shelf-c">
                {String(books.filter((book) => book.shelf === value).length)}
              </span>
            </button>
          ))}
        </div>
      </SidebarSlot>
    ) : null;

  /* ---------------------------------------------------------------- body */
  const skeleton = (): ReactNode => {
    const count = effectiveMode === 'list' ? 8 : effectiveMode === 'shelf' ? cols * 3 : 14;
    const card = (index: number) => (
      <div className="bs-bk bs-bk-skel" aria-hidden="true" key={`skel-${index}`}>
        <span className="bs-bk-cover bs-skel" />
        <span className="bs-bk-plate bs-plate">
          <span className="bs-bk-sk-l bs-skel" />
          <span className="bs-bk-sk-l short bs-skel" />
        </span>
      </div>
    );
    if (effectiveMode === 'shelf') {
      const rows: ReactNode[] = [];
      for (let row = 0; row < 3; row += 1) {
        rows.push(
          <div className="bs-lib-row" role="presentation" key={`skel-row-${row}`}>
            {Array.from({ length: cols }, (_, index) => card(row * cols + index))}
          </div>,
        );
      }
      return rows;
    }
    return Array.from({ length: count }, (_, index) => card(index));
  };

  const invite = (): ReactNode => {
    const libraryEmpty = books.length === 0;
    // Empty shelf: the selected shelf has no books and there is no filter/search either -> a guiding "this shelf is empty" + Add book.
    const emptyShelf =
      !libraryEmpty &&
      shelfView.selected !== null &&
      !shelfView.loading &&
      !shelfView.memberError &&
      (shelfView.memberIds?.size ?? 0) === 0 &&
      query === '' &&
      seriesKey === null;
    const heading = libraryEmpty
      ? t('lib.empty.h')
      : emptyShelf
        ? t('col.empty.h')
        : query !== ''
          ? t('lib.none.h', { q: query })
          : t('lib.none.hFilters');
    return (
      <div
        className={`bs-lib-invite bs-frame${libraryEmpty ? ' bs-lib-invite-empty' : ''}`}
        role="status"
        ref={inviteRef}
      >
        {/*
         * Empty library: cat + a single invitation (no forge strip: the full diorama is at the side). No result: lantern.
         * In a short window the ornaments (cat/lantern) are sacrificed; the text, drop area and "Add book" remain.
         */}
        <span
          className="bs-lib-invite-art"
          aria-hidden="true"
          data-bs-invite-art="1"
          ref={inviteArtRef}
          data-art={libraryEmpty ? 'cat' : 'lantern'}
          data-art-size={libraryEmpty ? '48x48' : '14x30'}
        >
          {libraryEmpty ? <SpriteAnim cycle="cat" className="bs-lib-invite-cat" /> : null}
          <Icon name={libraryEmpty ? 'library' : 'search'} />
        </span>
        <h2>{heading}</h2>
        <p>
          {libraryEmpty
            ? t(isSmithy ? 'lib.empty.p' : 'lib.empty.p.minimal')
            : emptyShelf
              ? t('col.empty.p')
              : query !== ''
                ? t('lib.none.p')
                : t('lib.none.pFilters')}
        </p>
        {libraryEmpty ? (
          <div className="bs-lib-drop" data-testid="lib-drop">
            <span className="bs-lib-drop-ic" data-px="import" aria-hidden="true">
              <Icon name="shelf" />
            </span>
            <span>{t('lib.drop.here')}</span>
            <span className="bs-lib-drop-fmt">
              {t('lib.empty.formats', { formats: formatList(SUPPORTED_FORMATS, language) })}
            </span>
          </div>
        ) : null}
        <div className="bs-lib-invite-row">
          {libraryEmpty ? (
            <>
              <button
                type="button"
                className="bs-btn bs-btn-primary"
                disabled={adding}
                onClick={() => void addBooks()}
              >
                <ThemedIcon name="plus" />
                {t('lib.add')}
              </button>
              {/* "Pick folder": scans the folder, shows the summary, adds on confirm. */}
              <button
                type="button"
                className="bs-btn bs-btn-plate"
                onClick={() => requestAddFolder()}
              >
                {t('lib.empty.folder')}
              </button>
            </>
          ) : (
            <>
              {emptyShelf && shelfView.selected !== null ? (
                <button
                  type="button"
                  className="bs-btn bs-btn-primary"
                  onClick={() => setEmptyShelfAddOpen(true)}
                >
                  <Icon name="plus" />
                  <span>{t('col.add')}</span>
                </button>
              ) : null}
              {query === '' ? null : (
                <button
                  type="button"
                  className="bs-btn bs-btn-plate"
                  onClick={() => {
                    setQuery('');
                    searchRef.current?.focus();
                  }}
                >
                  {t('lib.none.clear')}
                </button>
              )}
              {activeFilters > 0 || kind !== 'all' ? (
                <button
                  type="button"
                  className="bs-btn bs-btn-plate"
                  onClick={() => {
                    setKind('all');
                    setFormat('all');
                    setShelf('all');
                  }}
                >
                  {t('lib.none.reset')}
                </button>
              ) : null}
            </>
          )}
        </div>
      </div>
    );
  };

  const rows: ReactNode[] = [];
  if (state === 'loading' || shelfView.loading) {
    rows.push(...(skeleton() as ReactNode[]));
  } else if (loadError !== null) {
    rows.push(
      <div className="bs-lib-invite bs-lib-error bs-frame" role="alert" key="load-error">
        <h2>{t('lib.error.title')}</h2>
        <p>{t('lib.error.body')}</p>
        <div className="bs-lib-invite-row">
          <button type="button" className="bs-btn bs-btn-primary" onClick={reload}>
            {t('library.retry')}
          </button>
        </div>
      </div>,
    );
  } else if (shelfView.selected !== null && shelfView.memberError) {
    rows.push(
      <div className="bs-lib-invite bs-lib-error bs-frame" role="alert" key="shelf-error">
        <h2>{t('lib.error.title')}</h2>
        <p>{t('shelf.books.failed')}</p>
        <div className="bs-lib-invite-row">
          <button type="button" className="bs-btn bs-btn-primary" onClick={shelfView.retryMembers}>
            {t('library.retry')}
          </button>
        </div>
      </div>,
    );
  } else if (entries.length === 0 || state === 'empty') {
    rows.push(invite());
  } else if (effectiveMode === 'shelf') {
    for (let row = 0; row < Math.ceil(entries.length / cols); row += 1) {
      const slice = entries.slice(row * cols, (row + 1) * cols);
      rows.push(
        <div
          className="bs-lib-row"
          role="presentation"
          key={`row-${row}`}
          style={{ '--n': String(cols), '--gap': String(gap) } as CSSProperties}
        >
          {slice.map((entry, index) => renderEntry(entry, row * cols + index))}
        </div>,
      );
    }
  } else {
    if (effectiveMode === 'list') {
      rows.push(
        <div className="bs-lib-listhead bs-plate" aria-hidden="true" key="head">
          <span />
          <span>{t('lib.col.title')}</span>
          <span className="bs-c-fmt">{t('lib.col.format')}</span>
          <span className="bs-c-type">{t('lib.col.type')}</span>
          <span>{t('lib.col.progress')}</span>
          <span className="bs-c-last">{t('lib.col.last')}</span>
          <span className="bs-c-time">{t('lib.col.time')}</span>
        </div>,
      );
    }
    entries.forEach((entry, index) => rows.push(renderEntry(entry, index)));
  }

  function renderEntry(entry: LibraryEntry, index: number): ReactNode {
    if (entry.kind === 'stack') {
      return (
        <SeriesStack
          key={entryId(entry)}
          entry={entry}
          language={language}
          mode={effectiveMode}
          tabbable={tabbable(entryId(entry), index)}
          onOpen={openSeries}
        />
      );
    }
    return renderBook(entry.book, index, entry.volume);
  }

  function renderBook(book: LibraryBook, index: number, volume: number | null = null): ReactNode {
    return (
      <BookCard
        key={book.id}
        book={book}
        language={language}
        mode={effectiveMode}
        selected={book.id === selectedId}
        queued={queue.includes(book.id)}
        tabbable={tabbable(book.id, index)}
        volume={volume}
        onOpen={openBook}
        onMenu={openMenu}
        menuOpen={menu?.expandedKey === `card:${book.id}`}
        onRelink={openRelink}
        stamped={stamps}
        onHover={(target, anchor) => {
          if (effectiveMode !== 'shelf' || state === 'loading') return;
          const addedDate = target.added === null ? null : parseLibraryDate(target.added);
          // If there is no reading data the hint does not write "Last read" either (same rule as the card).
          const lastRead = lastReadValue(target, language);
          tip.show(
            anchor,
            <div>
              <b>{target.title}</b>
              <div>
                {[
                  target.author,
                  target.kind === null ? null : t(`lib.kind1.${target.kind}`),
                  target.format.toLocaleUpperCase(language),
                  target.pages === null
                    ? null
                    : t(
                        countUnit(target.format) === 'chapters'
                          ? 'lib.book.chapters'
                          : 'lib.book.pages',
                        { count: target.pages },
                      ),
                ]
                  .filter((part) => part !== null && part !== '')
                  .join(' · ')}
              </div>
              {target.missing ? (
                <div>{t('lib.missing.badge')}</div>
              ) : (
                <>
                  {lastRead === null ? null : (
                    <div>{t('lib.book.lastRead', { when: lastRead })}</div>
                  )}
                  {target.minutes === null ? null : (
                    <div>
                      {t('lib.book.time', { time: formatDuration(target.minutes, language) })}
                    </div>
                  )}
                  {addedDate === null ? null : (
                    <div>{t('lib.book.added', { when: formatDate(addedDate) })}</div>
                  )}
                </>
              )}
            </div>,
          );
        }}
        onLeave={tip.hide}
      />
    );
  }

  /** View buttons: in the wide top bar; in the narrow bar in the toolbar. */
  const viewSwitch = (
    <div className="bs-seg bs-lib-views" role="group" aria-label={t('lib.view.label')}>
      {(isSmithy ? MODES : MINIMAL_MODES).map((value) => (
        <button
          key={value}
          type="button"
          className="bs-chip"
          aria-pressed={effectiveMode === value ? 'true' : 'false'}
          onClick={() => {
            setMode(value);
            writeStored(MODE_STORAGE, value);
          }}
        >
          {t(`lib.view.${value}`)}
        </button>
      ))}
    </div>
  );

  const toolbar = (
    <div className="bs-lib-toolbar">
      <div className="bs-lib-chips" role="group" aria-label={t('lib.kinds.label')}>
        {(mock ? KINDS : REAL_KINDS).map((value) => {
          const sysId = !mock && value !== 'all' ? (SYSTEM_SHELF_FOR_KIND[value] ?? null) : null;
          const sysShelf =
            sysId === null ? undefined : shelfView.shelves.find((row) => row.id === sysId);
          const pressed =
            sysShelf !== undefined
              ? shelfView.selectedId === sysShelf.id
              : shelfView.selected === null && kind === value;
          return (
            <button
              key={value}
              type="button"
              className="bs-chip"
              aria-pressed={pressed ? 'true' : 'false'}
              onClick={() => {
                if (sysShelf !== undefined) {
                  shelfView.select(sysShelf.id);
                  setKind('all');
                } else {
                  setKind(value);
                  shelfView.select(null);
                }
                setSeriesKey(null);
              }}
            >
              {t(`lib.kind.${value}`)}
            </button>
          );
        })}
        <span className="bs-lib-chips-sep" aria-hidden="true" />
        {shelfView.shelves
          .filter((row) => row.kind !== 'system')
          .map((row) => {
            const label = shelfDisplayName(row);
            return (
              <button
                key={row.id}
                type="button"
                className="bs-chip bs-lib-shelf-chip"
                aria-pressed={shelfView.selectedId === row.id ? 'true' : 'false'}
                title={label}
                aria-label={label}
                onClick={() => {
                  shelfView.select(row.id);
                  setKind('all');
                  setSeriesKey(null);
                }}
              >
                <span className="bs-lib-shelf-chip-t">{label}</span>
              </button>
            );
          })}
        <button
          type="button"
          className="bs-chip bs-lib-shelf-add"
          onClick={() => setCreateShelfOpen(true)}
        >
          <Icon name="plus" />
          <span>{t('shelf.chip.new')}</span>
        </button>
      </div>
      <div className="bs-lib-tools">
        <p className="bs-lib-count" aria-hidden="true">
          {countText}
        </p>
        <button
          type="button"
          className="bs-chip bs-lib-shelves-btn"
          aria-haspopup="menu"
          aria-expanded={menu?.expandedKey === 'shelves' ? 'true' : 'false'}
          aria-pressed={shelfView.selected !== null ? 'true' : 'false'}
          onClick={(event) => toggleMenu(event.currentTarget, openShelves)}
        >
          <span className="bs-lib-shelves-btn-t">{t('shelf.btn')}</span>
          <Icon name="chevron" />
        </button>
        <button
          type="button"
          className="bs-chip bs-lib-menu-btn"
          aria-haspopup="menu"
          aria-expanded={menu?.expandedKey === 'filters' ? 'true' : 'false'}
          aria-pressed={activeFilters > 0 ? 'true' : 'false'}
          onClick={(event) => toggleMenu(event.currentTarget, openFilters)}
        >
          {activeFilters > 0 ? t('lib.filters.n', { n: activeFilters }) : t('lib.filters')}
          <Icon name="chevron" />
        </button>
        <button
          type="button"
          className="bs-chip bs-lib-menu-btn"
          aria-haspopup="menu"
          aria-expanded={menu?.expandedKey === 'sort' ? 'true' : 'false'}
          onClick={(event) => toggleMenu(event.currentTarget, openSort)}
        >
          {t('lib.sort.by', { name: t(`lib.sort.${sort}`) })}
          <Icon name="chevron" />
        </button>
        {narrowTopbar ? viewSwitch : null}
        <button
          type="button"
          className="bs-chip bs-lib-menu-btn"
          aria-haspopup="menu"
          aria-expanded={menu?.expandedKey === 'display' ? 'true' : 'false'}
          onClick={(event) => toggleMenu(event.currentTarget, openDisplay)}
        >
          {t('lib.display')}
          <Icon name="chevron" />
        </button>
      </div>
    </div>
  );

  return (
    <>
      <TopBarSlot>
        <div className="bs-lib-top">
          <div className="bs-lib-titleblock">
            <h1 className="bs-lib-title">{t('lib.title')}</h1>
            <p className="bs-lib-sub">{countText}</p>
          </div>
          <label className="bs-search" role="search">
            <ThemedIcon name="search" />
            <input
              ref={searchRef}
              type="search"
              autoComplete="off"
              spellCheck={false}
              placeholder={t('lib.search.placeholder')}
              aria-label={t('lib.search.label')}
              aria-controls="bs-lib-list"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && query !== '') {
                  event.preventDefault();
                  event.stopPropagation();
                  setQuery('');
                } else if (event.key === 'ArrowDown') {
                  const first = rowsRef.current?.querySelector<HTMLElement>('.bs-bk-link');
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
                aria-label={t('lib.search.clear')}
                onClick={() => {
                  setQuery('');
                  searchRef.current?.focus();
                }}
              >
                <Icon name="x" />
              </button>
            )}
          </label>
          {narrowTopbar ? null : viewSwitch}
          <button
            type="button"
            className="bs-btn bs-btn-primary bs-lib-add"
            disabled={adding}
            aria-haspopup="menu"
            aria-expanded={menu?.expandedKey === 'add' ? 'true' : 'false'}
            onClick={(event) => toggleMenu(event.currentTarget, openAddMenu)}
          >
            <ThemedIcon name="plus" />
            <span>{t('lib.add')}</span>
          </button>
        </div>
      </TopBarSlot>

      {diorama}
      {shelvesList}

      <div
        className="bs-lib"
        data-mode={effectiveMode}
        data-density={density}
        data-state={state}
        data-place={isSmithy ? 'drawer' : 'home'}
        data-pinned={isSmithy && pinnedDrawer ? '1' : undefined}
      >
        {hintVisible ? (
          <aside className="bs-lib-hint bs-plate" aria-label={t('lib.hint.text')}>
            <ThemedIcon name="reading" />
            <p className="bs-lib-hint-t">{t('lib.hint.text')}</p>
            <button type="button" className="bs-btn bs-btn-plate" onClick={finishHint}>
              {t('lib.hint.close')}
            </button>
          </aside>
        ) : plaqueBand ? (
          <DailyPlaque handle={workshop} navigate={navigate} mock={mock} />
        ) : null}
        {toolbar}
        {openGroup !== null ? (
          <SeriesStrip
            name={openGroup.name}
            read={openGroup.finished}
            total={openGroup.members.length}
            onBack={closeSeries}
            onRename={() => setRenamingSeries(true)}
          />
        ) : (
          <ShelfStrip ipc={ipc} view={shelfView} />
        )}
        {isSmithy ? home : null}
        {isSmithy ? queueStrip : null}

        <section className="bs-lib-case bs-frame" aria-label={t('lib.title')}>
          <div
            ref={scrollRef}
            className={`bs-lib-scroll bs-scroll${effectiveMode === 'shelf' ? ' bs-lib-board' : ''}`}
          >
            {isSmithy ? null : home}
            {isSmithy ? null : queueStrip}
            {/* The lantern and its light also burn in shelf mode for an empty/no-result library (the invitation card sits on the shelf wall). */}
            {effectiveMode === 'shelf' && state !== 'loading' ? (
              <>
                <span className="bs-lib-glow l" aria-hidden="true" />
                <span className="bs-lib-glow r" aria-hidden="true" />
                <span className="bs-lib-lamp l" aria-hidden="true" />
                <span className="bs-lib-lamp r" aria-hidden="true" />
              </>
            ) : null}
            <div
              ref={rowsRef}
              id="bs-lib-list"
              className={`bs-lib-rows${state !== 'loading' && entries.length === 0 ? ' bs-lib-empty' : ''}`}
              style={
                effectiveMode === 'shelf' ? ({ '--gap': String(gap) } as CSSProperties) : undefined
              }
              role={state !== 'loading' && entries.length === 0 ? undefined : 'list'}
              aria-label={state !== 'loading' && entries.length === 0 ? undefined : t('lib.title')}
              aria-busy={state === 'loading' ? 'true' : undefined}
              aria-hidden={dragging ? 'true' : undefined}
              onKeyDown={onRowsKeyDown}
              onFocus={(event) => {
                const item = (event.target as HTMLElement).closest('.bs-bk');
                if (
                  item !== null &&
                  (event.target as HTMLElement).classList.contains('bs-bk-link')
                ) {
                  setFocusId(item.getAttribute('data-id'));
                }
              }}
            >
              {rows}
            </div>
          </div>
        </section>
      </div>

      {menu === null ? null : (
        <Menu
          anchor={menu.anchor}
          groups={menu.groups}
          label={menu.label}
          onPick={menu.onPick}
          onClose={() => setMenu(null)}
        />
      )}

      {dialog === null ? null : (
        <Dialog
          title={dialog.title}
          body={dialog.body}
          actions={dialog.actions}
          onClose={() => setDialog(null)}
        />
      )}

      {/* Add-folder flow + the "N new books found — add" suggestion at launch (only counts, never adds on its own). */}
      <FolderAddController ipc={ipc} onImported={reload} startupCheck />

      {shelfBook === null ? null : (
        <AddToShelf
          ipc={ipc}
          book={shelfBook}
          onChanged={shelfView.refresh}
          onClose={() => setShelfBook(null)}
        />
      )}

      {emptyShelfAddOpen && shelfView.selected !== null ? (
        <AddBooksDialog
          ipc={ipc}
          shelf={shelfView.selected}
          existingIds={shelfView.memberIds ?? new Set<string>()}
          onClose={() => setEmptyShelfAddOpen(false)}
          onAdded={shelfView.added}
        />
      ) : null}

      {createShelfOpen ? (
        <CreateShelfDialog
          ipc={ipc}
          onClose={() => setCreateShelfOpen(false)}
          onCreated={(created) => {
            shelfView.created(created);
            setKind('all');
            setSeriesKey(null);
          }}
        />
      ) : null}

      {seriesBook === null
        ? null
        : (() => {
            const group = series.groups.find((row) =>
              row.members.some((member) => member.book_id === seriesBook.id),
            );
            const volume = group?.members.find(
              (member) => member.book_id === seriesBook.id,
            )?.volume;
            return (
              <SeriesDialog
                current={
                  group === undefined
                    ? null
                    : {
                        name: group.name,
                        volume: volume === null || volume === undefined ? null : String(volume),
                      }
                }
                onChoose={async (choice) => {
                  await series.choose(seriesBook.id, choice);
                  toast(
                    choice.mode === 'name'
                      ? t('series.live.joined', { title: seriesBook.title, name: choice.name })
                      : choice.mode === 'off'
                        ? t('series.live.removed', { title: seriesBook.title })
                        : t('series.live.auto', { title: seriesBook.title }),
                  );
                }}
                onClose={() => setSeriesBook(null)}
              />
            );
          })()}

      {renamingSeries && openGroup !== null ? (
        <RenameSeriesDialog
          name={openGroup.name}
          onSave={async (name) => {
            const first = openGroup.members[0]?.book_id;
            const list = await series.rename(openGroup.key, name);
            setSeriesKey(
              list.find((row) => row.members.some((m) => m.book_id === first))?.key ?? null,
            );
            toast(t('series.live.renamed', { name }));
          }}
          onClose={() => setRenamingSeries(false)}
        />
      ) : null}

      {detailsBook === null ? null : (
        <BookDetailsDialog
          ipc={ipc}
          mock={mock}
          book={detailsBook}
          onClose={() => setDetailsBook(null)}
          onChanged={(next) =>
            setBooks((current) =>
              current.map((row) =>
                row.id === detailsBook.id
                  ? { ...row, title: next.title, author: next.author }
                  : row,
              ),
            )
          }
        />
      )}

      <TooltipView tip={tip.tip} />

      {/* The drop is at window level (an OS event): the overlay is also pinned to the window and covers the sidebar too. */}
      {dragging
        ? createPortal(
            <div className="bs-lib-dropveil" aria-hidden="true">
              <div className="bs-lib-dropveil-in">
                <Icon name="shelf" />
                <span>{t('lib.drop.veil')}</span>
              </div>
            </div>,
            document.getElementById('bs-layer') ?? document.body,
          )
        : null}
    </>
  );
}
