/**
 * Reader side panel: Contents · Bookmarks · Thumbnails · Notes.
 *
 * Opens on the right; tabs use `role=tablist/tab/tabpanel` and move with the arrow keys,
 * Esc closes the panel and focus returns to the Panel button (the caller's `onClose`).
 * Icon-only tabs; the name is `title` + hidden text. When content is empty a guiding
 * text is drawn. Thumbnails are virtualized: only the visible window +
 * buffer rows are in the DOM, and the live canvas count is capped by `THUMB_LIVE_LIMIT`.
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';

import { t } from '../../i18n';
import { ThemedIcon } from '../../shell/icons';
import { artPx } from '../../shell/layout';
import { EmptySprite, type EmptySpriteName } from '../../shell/sprites';
import type { OutlineItem } from '../../readers/pdf/outline';
import type { BookmarkEntry, ReaderNoteEntry } from './annotations';
import { DEFAULT_HIGHLIGHT_COLOR, HIGHLIGHT_LABEL_KEY, isHighlightColor } from './highlightColors';
import { formatShortcutLabel } from '../shortcutLabel';

/** Color chip of a note row: drop/dot + meaning label (color alone does not carry meaning). */
function HighlightChip({ color }: { color: string | null }) {
  const name = isHighlightColor(color) ? color : DEFAULT_HIGHLIGHT_COLOR;
  const label = t(HIGHLIGHT_LABEL_KEY[name]);
  return (
    <span className="bs-rd-hl-drop" data-c={name} role="img" aria-label={label} title={label} />
  );
}

export type ReaderPanelTab = 'toc' | 'bm' | 'thumbs' | 'notes' | 'apprentice';

/**
 * Thumbnail source (the narrow face of the PDF Reader opened). The component
 * does not know the whole engine: it only calls the low-scale single-page render.
 */
export interface ReaderThumbnailSource {
  readonly pageCount: number;
  renderThumbnail(
    pageNumber: number,
    canvas: HTMLCanvasElement,
    options: { width: number; signal: AbortSignal },
  ): Promise<unknown>;
}

export interface ReaderPanelProps {
  open: boolean;
  tab: ReaderPanelTab;
  onTab: (tab: ReaderPanelTab) => void;
  onClose: () => void;
  outline: readonly OutlineItem[];
  bookmarks: readonly BookmarkEntry[];
  notes: readonly ReaderNoteEntry[];
  currentPage: number;
  pageCount: number;
  /** The open book's engine; without it, Thumbnails shows a guiding empty state. */
  thumbnails: ReaderThumbnailSource | null;
  /**
   * Does the engine offer a table of contents? If not (comics) the Contents tab is not
   * drawn at all: an always-empty tab is not shown. Default true.
   */
  outlineSupported?: boolean;
  /**
   * Does the engine support text? If not, the Notes tab speaks the language of page notes
   * rather than highlights (there is no text to select). Default true.
   */
  textSupported?: boolean;
  /**
   * Is the Apprentice tab visible? The caller decides (setting + provider + `pageText`);
   * when false the tab is not drawn and no Apprentice surface remains (silence).
   */
  apprenticeAvailable?: boolean;
  /** Content of the Apprentice tab; bound only while the tab is visible. */
  apprentice?: ReactNode;
  bookmarkedHere: boolean;
  onGoToPage: (page: number) => void;
  onToggleBookmark: () => void;
  onRemoveBookmark: (id: string) => void;
}

const BASE_TABS: readonly ReaderPanelTab[] = ['toc', 'bm', 'thumbs', 'notes'];

/** Tab icons: the same 16×16 multicolor family as the sidebar; Apprentice = hammer + spark. */
const TAB_ICON: Record<ReaderPanelTab, 'toc' | 'markline' | 'thumbs' | 'quill' | 'spark'> = {
  toc: 'toc',
  bm: 'markline',
  thumbs: 'thumbs',
  notes: 'quill',
  apprentice: 'spark',
};

/** Empty-state sprites: the 80×80 scenes of the library/bookmark/note screens are reused. */
function EmptyBlock({ sprite, children }: { sprite: EmptySpriteName; children: ReactNode }) {
  return (
    <div className="bs-rd-pnl-emptyblk">
      <EmptySprite name={sprite} />
      {children}
    </div>
  );
}

const TAB_LABEL = {
  toc: 'rd.tab.toc',
  bm: 'rd.tab.bm',
  thumbs: 'rd.tab.thumbs',
  notes: 'rd.tab.notes',
  apprentice: 'cirak.tab',
} as const;

/** Row height (art pixels) and live canvas cap. */
export const THUMB_ROW_ART = 58;
export const THUMB_LIVE_LIMIT = 12;
const THUMB_OVERSCAN = 4;
const THUMB_CANVAS_WIDTH_ART = 30;
const THUMB_FALLBACK_VIEWPORT = 480;

function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(
    root.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((element) => element.offsetParent !== null);
}

type ThumbState = 'idle' | 'loading' | 'ready' | 'failed';

/** A single thumbnail row: if in the visible window, draws a low-scale canvas. */
function ThumbRow({
  page,
  active,
  current,
  source,
  canvasWidth,
  rowHeight,
  top,
  onGoToPage,
  onKeyDown,
}: {
  page: number;
  active: boolean;
  current: boolean;
  source: ReaderThumbnailSource;
  canvasWidth: number;
  rowHeight: number;
  top: number;
  onGoToPage: (page: number) => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>, page: number) => void;
}): ReactNode {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [state, setState] = useState<ThumbState>('idle');

  useEffect(() => {
    if (!active) {
      setState('idle');
      return;
    }
    const canvas = canvasRef.current;
    if (canvas === null) return;
    const controller = new AbortController();
    let alive = true;
    setState('loading');
    void source
      .renderThumbnail(page, canvas, { width: canvasWidth, signal: controller.signal })
      .then(() => {
        if (alive) setState('ready');
      })
      .catch(() => {
        if (alive) setState('failed');
      });
    return () => {
      alive = false;
      controller.abort();
      canvas.width = 0;
      canvas.height = 0;
    };
  }, [active, canvasWidth, page, source]);

  return (
    <button
      type="button"
      className="bs-rd-thumb"
      data-bs-thumb-page={page}
      data-k={`tp-${page}`}
      aria-current={current ? 'true' : undefined}
      aria-label={t('rd.page.n', { page })}
      style={{ top, height: rowHeight }}
      onClick={() => onGoToPage(page)}
      onKeyDown={(event) => onKeyDown(event, page)}
    >
      <span className="bs-rd-thumb-frame" data-state={state}>
        {active ? (
          <canvas
            ref={canvasRef}
            className="bs-rd-thumb-canvas"
            data-bs-thumb-canvas={page}
            aria-hidden="true"
          />
        ) : (
          <span className="bs-rd-thumb-skel" aria-hidden="true" />
        )}
        {active && state !== 'ready' ? (
          <span className="bs-rd-thumb-skel bs-rd-thumb-skel-overlay" aria-hidden="true" />
        ) : null}
      </span>
      <span className="bs-rd-thumb-n">{t('rd.page.n', { page })}</span>
    </button>
  );
}

/**
 * Virtualized vertical thumbnail list.
 *
 * Only the visible window + buffer rows are bound to the DOM; a canvas lives only in the
 * `THUMB_LIVE_LIMIT` rows nearest the visible center. Scrolling/leaving
 * aborts the running `renderThumbnail` job with an `AbortController`. When the panel
 * opens the current page is scrolled into view; arrow keys move between pages,
 * Enter goes to that page through the button's own click.
 */
function ThumbnailList({
  source,
  pageCount,
  currentPage,
  onGoToPage,
}: {
  source: ReaderThumbnailSource;
  pageCount: number;
  currentPage: number;
  onGoToPage: (page: number) => void;
}): ReactNode {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ scrollTop: 0, height: 0 });
  const [focusPage, setFocusPage] = useState<number | null>(null);
  const positionedCountRef = useRef(-1);
  const art = artPx();
  const rowHeight = Math.max(1, THUMB_ROW_ART * art);
  const canvasWidth = Math.max(1, THUMB_CANVAS_WIDTH_ART * art);
  const count = Math.max(0, Math.min(source.pageCount, pageCount));
  const totalHeight = count * rowHeight;
  const viewportHeight =
    viewport.height > 0 ? viewport.height : window.innerHeight || THUMB_FALLBACK_VIEWPORT;

  const measure = useCallback((): void => {
    const host = scrollRef.current;
    if (host === null) return;
    const height =
      host.clientHeight > 0 ? host.clientHeight : window.innerHeight || THUMB_FALLBACK_VIEWPORT;
    const next = { scrollTop: host.scrollTop, height };
    setViewport((previous) =>
      previous.scrollTop === next.scrollTop && previous.height === next.height ? previous : next,
    );
  }, []);

  useLayoutEffect(() => {
    const host = scrollRef.current;
    if (host === null) return;
    measure();
    const onScroll = (): void => measure();
    host.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(onScroll) : null;
    observer?.observe(host);
    return () => {
      host.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      observer?.disconnect();
    };
  }, [measure]);

  /** When the panel tab opens the current page comes into view (once). */
  useLayoutEffect(() => {
    const host = scrollRef.current;
    if (host === null || count <= 0 || positionedCountRef.current === count) return;
    positionedCountRef.current = count;
    const height =
      host.clientHeight > 0 ? host.clientHeight : window.innerHeight || THUMB_FALLBACK_VIEWPORT;
    const target = (currentPage - 1) * rowHeight - Math.max(0, (height - rowHeight) / 2);
    host.scrollTop = Math.max(0, Math.min(target, Math.max(0, totalHeight - height)));
    measure();
  }, [count, currentPage, measure, rowHeight, totalHeight]);

  useLayoutEffect(() => {
    if (focusPage === null) return;
    const node =
      scrollRef.current?.querySelector<HTMLButtonElement>(`[data-bs-thumb-page="${focusPage}"]`) ??
      null;
    if (node === null) return;
    node.focus();
    setFocusPage(null);
  }, [focusPage, viewport.scrollTop]);

  const firstVisible = Math.max(0, Math.floor(viewport.scrollTop / rowHeight));
  const lastVisible = Math.min(
    Math.max(0, count - 1),
    Math.floor((viewport.scrollTop + viewportHeight - 1) / rowHeight),
  );
  const start = Math.max(0, firstVisible - THUMB_OVERSCAN);
  const end = Math.min(Math.max(0, count - 1), lastVisible + THUMB_OVERSCAN);

  const range: number[] = [];
  for (let page = start + 1; page <= end + 1; page += 1) range.push(page);
  const center = (viewport.scrollTop + viewportHeight / 2) / rowHeight + 1;
  const live = new Set(
    [...range]
      .sort((a, b) => Math.abs(a - center) - Math.abs(b - center) || a - b)
      .slice(0, THUMB_LIVE_LIMIT),
  );

  const scrollToPage = (page: number): void => {
    const host = scrollRef.current;
    if (host === null) return;
    const top = (page - 1) * rowHeight;
    if (top < host.scrollTop) host.scrollTop = top;
    else if (top + rowHeight > host.scrollTop + viewportHeight) {
      host.scrollTop = top - viewportHeight + rowHeight;
    }
    measure();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, page: number): void => {
    let next: number | null = null;
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = Math.min(count, page + 1);
    else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = Math.max(1, page - 1);
    else if (event.key === 'Home') next = 1;
    else if (event.key === 'End') next = count;
    if (next === null) return;
    event.preventDefault();
    scrollToPage(next);
    setFocusPage(next);
  };

  if (count <= 0) {
    return (
      <EmptyBlock sprite="collections">
        <p className="bs-rd-pnl-empty">{t('rd.thumbs.empty')}</p>
      </EmptyBlock>
    );
  }

  return (
    <div className="bs-rd-thumbwrap">
      <h3 className="bs-rd-ph">{t('rd.thumbs.h', { count })}</h3>
      <div
        className="bs-rd-thumbscroll"
        ref={scrollRef}
        role="group"
        aria-label={t('rd.tab.thumbs')}
      >
        <div className="bs-rd-thumbspace" style={{ height: totalHeight }}>
          {range.map((page) => (
            <ThumbRow
              key={page}
              page={page}
              active={live.has(page)}
              current={page === currentPage}
              source={source}
              canvasWidth={canvasWidth}
              rowHeight={rowHeight}
              top={(page - 1) * rowHeight}
              onGoToPage={onGoToPage}
              onKeyDown={onKeyDown}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

function OutlineRows({
  items,
  showPage,
  onGoToPage,
}: {
  items: readonly OutlineItem[];
  showPage: boolean;
  onGoToPage: (page: number) => void;
}): ReactNode {
  return (
    <ul className="bs-rd-pnl-list">
      {items.map((item, index) => (
        <li key={`${item.page}-${item.title}-${index}`}>
          <button
            type="button"
            className="bs-rd-pnl-item"
            data-k={`toc-${item.page}-${index}`}
            onClick={() => onGoToPage(item.page)}
          >
            <span className="bs-rd-pnl-label">
              {item.title.trim() === '' ? t('rd.page.n', { page: item.page }) : item.title}
            </span>
            {showPage ? <span className="bs-rd-pnl-page">{item.page}</span> : null}
          </button>
          {item.children.length === 0 ? null : (
            <div className="bs-rd-pnl-sub">
              <OutlineRows items={item.children} showPage={showPage} onGoToPage={onGoToPage} />
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

export function ReaderPanel({
  open,
  tab,
  onTab,
  onClose,
  outline,
  bookmarks,
  notes,
  currentPage,
  pageCount,
  thumbnails,
  outlineSupported = true,
  textSupported = true,
  apprenticeAvailable = false,
  apprentice = null,
  bookmarkedHere,
  onGoToPage,
  onToggleBookmark,
  onRemoveBookmark,
}: ReaderPanelProps): ReactNode {
  const tabs: ReaderPanelTab[] = [
    ...BASE_TABS.filter((id) => id !== 'toc' || outlineSupported),
    ...(apprenticeAvailable ? (['apprentice'] as const) : []),
  ];
  const rootRef = useRef<HTMLDivElement | null>(null);
  const tabRefs = useRef<Partial<Record<ReaderPanelTab, HTMLButtonElement | null>>>({});

  // When the panel opens the selected tab gets focus (the focus trap starts here).
  useEffect(() => {
    if (!open) return;
    tabRefs.current[tab]?.focus();
  }, [open, tab]);

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, current: ReaderPanelTab): void => {
    const index = tabs.indexOf(current);
    let next: ReaderPanelTab | null = null;
    if (event.key === 'ArrowRight') next = tabs[(index + 1) % tabs.length] ?? null;
    else if (event.key === 'ArrowLeft')
      next = tabs[(index - 1 + tabs.length) % tabs.length] ?? null;
    else if (event.key === 'Home') next = tabs[0] ?? null;
    else if (event.key === 'End') next = tabs[tabs.length - 1] ?? null;
    if (next === null) return;
    event.preventDefault();
    onTab(next);
    tabRefs.current[next]?.focus();
  };

  const onRootKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== 'Tab') return;
    const root = rootRef.current;
    if (root === null) return;
    const list = focusables(root);
    if (list.length === 0) return;
    const first = list[0];
    const last = list[list.length - 1];
    if (first === undefined || last === undefined) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const tabBody = (): ReactNode => {
    if (tab === 'toc') {
      return outline.length === 0 ? (
        <EmptyBlock sprite="collections">
          <p className="bs-rd-pnl-empty">{t('rd.toc.empty')}</p>
        </EmptyBlock>
      ) : (
        <OutlineRows items={outline} showPage={pageCount > 1} onGoToPage={onGoToPage} />
      );
    }
    if (tab === 'bm') {
      return (
        <>
          {/*
           * On top a SINGLE action only for the current page: add a bookmark if there is none,
           * remove it if there is. The current page's bookmark also appears in the list (all
           * bookmarks are listed) but is marked with `aria-current`; the top
           * button is not a list row. The separator + heading keep the two layers
           * apart (no double-view confusion).
           */}
          <button
            type="button"
            className="bs-rd-pnl-add"
            data-k="bm-toggle"
            aria-pressed={bookmarkedHere ? 'true' : 'false'}
            onClick={onToggleBookmark}
          >
            <ThemedIcon name="markline" />
            <span>{t(bookmarkedHere ? 'rd.bm.remove' : 'rd.bm.add')}</span>
          </button>
          <div className="bs-rd-pnl-sep" aria-hidden="true" />
          <h3 className="bs-rd-ph">{t('rd.bm.h')}</h3>
          {bookmarks.length === 0 ? (
            <EmptyBlock sprite="bookmarks">
              <p className="bs-rd-pnl-empty">{t('rd.bm.empty')}</p>
              <p className="bs-rd-pnl-hint">{t('rd.bm.empty.how')}</p>
            </EmptyBlock>
          ) : (
            <ul className="bs-rd-pnl-list">
              {bookmarks.map((bookmark) => (
                <li key={bookmark.id} className="bs-rd-pnl-row">
                  <button
                    type="button"
                    className="bs-rd-pnl-item"
                    data-k={`bm-${bookmark.id}`}
                    aria-current={bookmark.page === currentPage ? 'true' : undefined}
                    onClick={() => onGoToPage(bookmark.page)}
                  >
                    <span className="bs-rd-pnl-page">
                      {t('rd.page.n', { page: bookmark.page })}
                    </span>
                    {bookmark.label === null ? null : (
                      <span className="bs-rd-pnl-label">{bookmark.label}</span>
                    )}
                  </button>
                  <button
                    type="button"
                    className="bs-rd-pnl-del"
                    aria-label={t('rd.bm.del')}
                    title={t('rd.bm.del')}
                    onClick={() => onRemoveBookmark(bookmark.id)}
                  >
                    <ThemedIcon name="x" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      );
    }
    if (tab === 'thumbs') {
      return thumbnails === null ? (
        <EmptyBlock sprite="collections">
          <p className="bs-rd-pnl-empty">{t('rd.thumbs.empty')}</p>
        </EmptyBlock>
      ) : (
        <ThumbnailList
          source={thumbnails}
          pageCount={pageCount}
          currentPage={currentPage}
          onGoToPage={onGoToPage}
        />
      );
    }
    if (tab === 'apprentice') {
      return apprentice;
    }
    return (
      <>
        <h3 className="bs-rd-ph">
          {t(textSupported ? 'rd.notes.h' : 'rd.notes.h.pages', { count: notes.length })}
        </h3>
        {notes.length === 0 ? (
          <EmptyBlock sprite="notes">
            <p className="bs-rd-pnl-empty">
              {t(textSupported ? 'rd.notes.empty' : 'rd.notes.empty.pages')}
            </p>
            <p className="bs-rd-pnl-hint">
              {formatShortcutLabel(
                t(textSupported ? 'rd.notes.empty.how' : 'rd.notes.empty.how.pages'),
              )}
            </p>
          </EmptyBlock>
        ) : (
          <ul className="bs-rd-pnl-list">
            {notes.map((note) => (
              <li key={note.id}>
                <button
                  type="button"
                  className="bs-rd-pnl-item bs-rd-pnl-note"
                  data-k={`note-${note.id}`}
                  onClick={() => onGoToPage(note.page)}
                >
                  <span className="bs-rd-pnl-qrow">
                    {note.kind === 'highlight' ? <HighlightChip color={note.color} /> : null}
                    <span className="bs-rd-pnl-quote">
                      {note.quote?.trim() || note.note?.trim() || t('rd.notes.pagenote')}
                    </span>
                  </span>
                  {note.quote?.trim() && note.note?.trim() ? (
                    <span className="bs-rd-pnl-note-text">{note.note}</span>
                  ) : null}
                  <span className="bs-rd-pnl-page">{t('rd.page.n', { page: note.page })}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </>
    );
  };

  return (
    <aside className="bs-rd-panelhost" id="bs-rd-panel" data-bs-reader-panel="" hidden={!open}>
      {open ? (
        <div
          ref={rootRef}
          className="bs-rd-panel bs-panel"
          role="dialog"
          aria-label={t('rd.panel.label')}
          onKeyDown={onRootKeyDown}
        >
          <div className="bs-rd-phead">
            <div className="bs-rd-tabs" role="tablist" aria-label={t('rd.panel.label')}>
              {tabs.map((id) => (
                <button
                  key={id}
                  ref={(node) => {
                    tabRefs.current[id] = node;
                  }}
                  type="button"
                  className="bs-rd-tab"
                  role="tab"
                  id={`bs-rd-tab-${id}`}
                  data-tab={id}
                  title={t(TAB_LABEL[id])}
                  aria-label={t(TAB_LABEL[id])}
                  aria-selected={tab === id ? 'true' : 'false'}
                  aria-controls="bs-rd-panel-body"
                  tabIndex={tab === id ? 0 : -1}
                  onClick={() => onTab(id)}
                  onKeyDown={(event) => onTabKeyDown(event, id)}
                >
                  <ThemedIcon name={TAB_ICON[id]} />
                  <span className="bs-rd-visually-hidden">{t(TAB_LABEL[id])}</span>
                </button>
              ))}
            </div>
            <button
              type="button"
              className="bs-rd-pclose"
              aria-label={t('rd.panel.close')}
              onClick={onClose}
            >
              <ThemedIcon name="x" />
            </button>
          </div>
          <div className="bs-rd-pframe">
            <div
              className="bs-rd-pbody bs-scroll"
              id="bs-rd-panel-body"
              role="tabpanel"
              data-tab={tab}
              aria-labelledby={`bs-rd-tab-${tab}`}
              tabIndex={0}
            >
              {tabBody()}
            </div>
          </div>
        </div>
      ) : null}
    </aside>
  );
}
