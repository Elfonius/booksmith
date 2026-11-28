/**
 * Reader screen: single-page and continuous reading inside the shell, with the toolbar
 * and page stage.
 *
 * Reading behavior:
 * - `?open=<absolute path>` saves the file to the library and opens it; `&page=N`
 *   selects the opening page (overrides resume).
 * - Selection → `selectionToLocator` → `annotation_create`; highlights are painted
 *   from `annotation_list` → `locatorToRects`.
 * - A page change saves `progress_save` after a 500 ms debounce. The first page shown
 *   on open is also saved; on exit (unmount, `pagehide`) the pending page is flushed
 *   (`progressSaver.ts`).
 * - `Ctrl+F` searches; `Enter`/`Shift+Enter` move between hits; `Esc` closes.
 * - `&smoke=1` is a smoke-test bridge only (`window.__bsSmoke`).
 *
 * Toolbar: sized to the prototype's `.rd-bar`; diorama strip on the edge; a warming ingot
 * progress bar at the bottom. Theme/language/reading choices live only in the Personalize
 * panel: no native `<select>` in the toolbar; the panel opens from the `look` (View)
 * button at every width. The reading-theme "moon" button was removed from the toolbar;
 * the reading theme is in the View popover.
 *
 * Without `?mock=1` or a file parameter: the PDF engine is not called; the page surface
 * shows the prototype's sample passage (`sample.*`). This path exists only in mock mode;
 * it is unreachable in the real app and shows no developer note to the user.
 *
 * The single-page surface is `reader/SinglePageView.tsx`, continuous vertical scrolling
 * is `reader/ContinuousView.tsx`; `viewMode` is held here and chosen from the View
 * popover (`reader/ViewPopover.tsx`). The default is `continuous`; a saved preference
 * takes precedence. In continuous mode text/selection, highlights, notes, the page-note
 * marker and search use the same engine paths as single page.
 *
 * The search bar opens inline in the toolbar's middle slot (it does not cover the page);
 * the magnifier closes it on a second click. Highlight and Note are never disabled:
 * Highlight without a selection shows a visible inline hint (`aria-describedby`), Note
 * without a selection opens that page's **page note** box. The page-note marker sits in
 * the page's top margin and opens the note in view/edit/delete mode. The note box has
 * Save/Cancel/Delete; deletion is two-step and after the real deletion the
 * `window.__bsPageNoteUndo` hook is called (the undo toast attaches to it).
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';

import { getAppAmbience } from '../audio/appAmbience';
import { createFocusTimer, type FocusState, type FocusTimer } from '../focus/focusTimer';
import { getLanguage, t, type Language } from '../i18n';
import { isIpcError, type AnnotationSummary, type Ipc } from '../ipc';
import { errorKeyOf } from '../ipc/errorKey';
import {
  ReaderEngineError,
  isTextEngine,
  isTextPageView,
  visibleRegion,
  type HighlightSpec,
  type OutlineItem,
  type ReaderCapabilities,
  type ReaderEngine,
  type ReaderKind,
  type ReaderPageView,
  type ReaderSelectionLocator,
  type PageBand,
  type ReadingDirection,
} from '../readers/engine';
import { pageLocationFromLocatorJson, progressLocatorJson } from '../readers/locator';
import { metadataArgs } from '../readers/metadata';
import { hasReader, openReaderEngine } from '../readers/open';
import { epubHighlightsFromAnnotations } from '../readers/epub/highlights';
import { highlightsFromAnnotations } from '../readers/pdf/highlights';
import type { PdfLocator, Rect } from '../readers/pdf/locator';
import { searchDocument, type SearchHit } from '../readers/pdf/search';
import {
  SPREAD_GAP_ART,
  nextSpreadStart,
  prevSpreadStart,
  spreadActive,
  spreadPageWidth,
  spreadSlots,
  spreadStart,
  spreadSupported,
} from '../readers/spread';
import { textHighlightsFromAnnotations } from '../readers/text/highlights';
import { ThemedIcon } from '../shell/icons';
import { artPx } from '../shell/layout';
import { useToast } from '../shell/ui';
import type { Navigate } from '../shell/types';
import { resolveReadingTheme, type AppTheme, type ReadingThemePreference } from '../styles/theme';
import { MOCK_BOOKS } from './libraryData';
import { createPageQueue, type PageQueue } from './pageQueue';
import { createPageFlow, type PageFlow } from './readerPageFlow';
import { readerKeyAction } from './readerKeys';
import { createNavHistory, type NavHistory } from './reader/navHistory';
import { placeBeside } from './reader/placeBeside';
import { readSingleKeys } from './reader/singleKeys';
import { resumeSnippet } from '../readers/resumeSnippet';
import { aliases } from '../shell/palette/aliases';
import { usePaletteRegistration } from '../shell/palette/PaletteProvider';
import type { PaletteCommand } from '../shell/palette/types';
import { registerFlush } from './activeFlush';
import { rememberLastBook } from './lastBook';
import { createProgressSaver, recordRenderedPage, type ProgressSaver } from './progressSaver';
import {
  loadBookAnnotations,
  loadBookAnnotationsOrEmpty,
  pageNoteLabel,
  pageNoteLocatorJson,
  pageNotesFromAnnotations,
  pageNotesOnPage,
  type PageNoteEntry,
} from './reader/pageNotes';
import {
  createFirstShownFilter,
  shouldRecordFirstPage,
  type ProgressReadResult,
} from './resumePolicy';
import { PageThemeFilter } from './reader/PageThemeFilter';
import { ProgressTrack } from './reader/ProgressTrack';
import { ResumeNoteDialog } from './reader/ResumeNoteDialog';
import { ResumeSlip } from './reader/ResumeSlip';
import { ReaderToolbar } from './reader/Toolbar';
import { ReaderPanel, type ReaderPanelTab } from './reader/ReaderPanel';
import { SEARCH_RESULTS_ID, SearchResults, searchResultId } from './reader/SearchResults';
import { ApprenticePanel } from './reader/ApprenticePanel';
import {
  apprenticeTabVisible,
  loadApprenticeAvailability,
  type ApprenticeAvailability,
} from './reader/apprenticeAvailability';
import { BookmarkRibbon } from './reader/BookmarkRibbon';
import { NoteEditor } from './reader/NoteEditor';
import { RegionLayer, RegionPageOverlay, type RegionHost } from './reader/RegionLayer';
import {
  consumeRegionParam,
  pageGeometryFor,
  regionSupportedFor,
  useRegionNotes,
} from './reader/useRegionNotes';
import { ShortcutHelp } from './reader/ShortcutHelp';
import { ViewPopover } from './reader/ViewPopover';
import { useTypography } from './reader/useTypography';
import { layoutSignature } from '../readers/typography';
import {
  bookmarksFromAnnotations,
  notesFromAnnotations,
  removeBookmark,
  toggleBookmarkForPage,
} from './reader/annotations';
import { ContinuousView, type ContinuousViewHandle } from './reader/ContinuousView';
import { SinglePageView, type SinglePageViewHandle } from './reader/SinglePageView';
import {
  panHostHorizontally,
  prefersReducedMotion,
  readerScrollBehavior,
  scrollHostVertically,
} from './reader/scrollStep';
import { fitViewportSize } from './reader/fitViewport';
import { AmbiencePopover } from './reader/AmbiencePopover';
import { FocusPopover } from './reader/FocusPopover';
import { readQuietReading, useQuietChrome, writeQuietReading } from './reader/useQuietChrome';
import { useReadingSession } from './reader/useReadingSession';
import {
  fitFromZoomMode,
  useBookPrefs,
  type BookPrefsValues,
  type BookPrefsOverride,
} from './reader/useBookPrefs';
import { cropKey } from '../readers/pdf/crop';
import { useCrop } from './reader/useCrop';
import { ZoomControl } from './reader/ZoomControl';
import {
  percentFromZoom,
  zoomLabel,
  readWheelMode,
  useZoom,
  ZOOM_ANNOUNCE_MS,
  writeWheelMode,
  zoomFromPercent,
  type ZoomApi,
  type ZoomSnapshot,
  type ZoomWheelMode,
} from './reader/useZoom';
import {
  measureReadingAnchor,
  restoreReadingAnchor,
  type ReadingAnchor,
} from './reader/readingAnchor';
import { readViewMode, writeViewMode, type ViewMode } from './reader/viewMode';
import {
  HIGHLIGHT_COLORS,
  HIGHLIGHT_LABEL_KEY,
  readLastHighlightColor,
  writeLastHighlightColor,
  type HighlightColor,
} from './reader/highlightColors';

const PROGRESS_DEBOUNCE_MS = 500;
const SEARCH_MAX_HITS = 500;
const SEARCH_DEBOUNCE_MS = 250;
/** The visible slice is refreshed this long after scrolling settles. */
const BAND_REPAINT_DEBOUNCE_MS = 100;
/** After a focus session ends, ambience fades out over this duration (the fade runs on the audio clock). */
const FOCUS_END_FADE_MS = 1000;
/** How long the Highlight-without-selection hint stays visible (a few seconds). */
const HIGHLIGHT_HINT_MS = 3000;

declare global {
  interface Window {
    __bsSmoke?: {
      deleteAnnotation(id: string): Promise<void>;
    };
    /**
     * Restores the last deleted page note: the note is deleted immediately, and the
     * undo toast binds to this hook. Does nothing if there is no note.
     */
    __bsPageNoteUndo?: () => Promise<void> | void;
  }
}

let cspViolationCount = 0;
document.addEventListener('securitypolicyviolation', () => {
  cspViolationCount += 1;
  document.documentElement.dataset.bsCsp = String(cspViolationCount);
});

function errorCodeOf(error: unknown): string {
  if (isIpcError(error)) return error.code;
  if (error instanceof ReaderEngineError) return error.code;
  return 'unknown';
}

interface SelectionState {
  locator: ReaderSelectionLocator;
  text: string;
  anchor: Rect;
}

/**
 * Extracts diagnostic rectangles from the selection locator. Only the PDF locator
 * carries `segments`; text/EPUB locators, bookmarks and page-note locators do not.
 * For a selection spanning a page boundary the locator arrives as `null`. Malformed or
 * missing fields yield an empty array instead of crashing (diagnostics never break reading).
 */
function selectionRectsOf(locator: ReaderSelectionLocator | null): Rect[] {
  if (locator === null) return [];
  const segments: unknown = (locator as Partial<PdfLocator>).segments;
  if (!Array.isArray(segments)) return [];
  const rects: Rect[] = [];
  for (const segment of segments) {
    if (typeof segment !== 'object' || segment === null) continue;
    const candidate: unknown = (segment as { rects?: unknown }).rects;
    if (!Array.isArray(candidate)) continue;
    for (const rect of candidate) {
      if (typeof rect !== 'object' || rect === null) continue;
      const value = rect as Partial<Rect>;
      if (
        typeof value.x === 'number' &&
        typeof value.y === 'number' &&
        typeof value.w === 'number' &&
        typeof value.h === 'number'
      ) {
        rects.push({ x: value.x, y: value.y, w: value.w, h: value.h });
      }
    }
  }
  return rects;
}

/**
 * Text font-size steps (`1` = 100%). The percentage label is the rounded form of this
 * multiplier; it scales the reading text's point size, not the page scale.
 */
const FONT_SCALE_STEPS: readonly number[] = [0.75, 0.85, 1, 1.15, 1.3, 1.5, 1.75, 2];
/** Slider range and step; the ends match `FONT_SCALE_STEPS`. */
const FONT_PERCENT_MIN = Math.round((FONT_SCALE_STEPS[0] ?? 0.75) * 100);
const FONT_PERCENT_MAX = Math.round((FONT_SCALE_STEPS.at(-1) ?? 2) * 100);
const FONT_PERCENT_STEP = 5;

function fontScaleFromPercent(percent: number): number {
  if (!Number.isFinite(percent)) return 1;
  return Math.min(4, Math.max(0.5, percent / 100));
}

function nextFontScale(current: number, direction: 1 | -1): number {
  if (direction > 0) {
    for (const step of FONT_SCALE_STEPS) {
      if (step > current + 1e-9) return step;
    }
    return FONT_SCALE_STEPS[FONT_SCALE_STEPS.length - 1] ?? current;
  }
  for (let index = FONT_SCALE_STEPS.length - 1; index >= 0; index -= 1) {
    const step = FONT_SCALE_STEPS[index];
    if (step !== undefined && step < current - 1e-9) return step;
  }
  return FONT_SCALE_STEPS[0] ?? current;
}

/**
 * State of the page-note box. If `id` is set the box edits the existing note
 * (`annotation_update`), otherwise it writes a new one (`annotation_create`).
 * `picker`: the same page has several notes (import); a selection list comes first.
 * Deletion asks for no confirmation: the note disappears at once and
 * `window.__bsPageNoteUndo` restores it (the undo toast calls this hook).
 */
interface PageNoteBoxState {
  page: number;
  id: string | null;
  text: string;
  picker: boolean;
}

interface SearchSummary {
  query: string;
  terms: string[];
  hits: number;
  truncated: boolean;
  index: number;
  page: number | null;
  ms: number;
}

interface ReadingSession {
  saveSelection(note: string | null, color: HighlightColor): Promise<void>;
  /**
   * Writes a page note or updates its text. `conflict`: a live note already exists on
   * the same page (one note per page); the caller opens the existing one.
   */
  savePageNote(
    page: number,
    text: string,
    id: string | null,
  ): Promise<{ conflict: false } | { conflict: true; existing: PageNoteEntry | null }>;
  deletePageNote(id: string): Promise<void>;
  search(query: string): Promise<SearchSummary>;
  stepSearchHit(delta: number): SearchSummary | null;
  /** Absolute row selection from the result list (click/arrow keys). */
  selectSearchHit(index: number): SearchSummary | null;
  clearSearch(): void;
}

/**
 * Narrow view of the book the reader opened. `open_path` (`?open=`) and `book_get`
 * (`?book=`) provide the same identity fields; the PDF engine uses only `id`, and
 * `title`/`author` are used for the heading.
 */
interface OpenedBook {
  id: string;
  title: string;
  format: string;
  quick_hash: string;
  author?: string | null;
}

/** File extension from the file name (empty if no dot). The saved FILE name carries the TXT/MD/DOCX distinction that `books.format` loses. */
function fileNameExtension(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot < 0 ? '' : fileName.slice(dot + 1).toLowerCase();
}

export interface ReaderProps {
  ipc: Ipc;
  mock: boolean;
  navigate: Navigate;
  bookId: string | null;
  openPath: string | null;
  pageParam: number | null;
  smoke: boolean;
  reading: ReadingThemePreference;
  onReading: (reading: ReadingThemePreference) => void;
  theme: AppTheme;
  language: Language;
  onTheme: (theme: AppTheme) => void;
  onLanguage: (language: Language) => void;
}

export function Reader({
  ipc,
  mock,
  navigate,
  bookId,
  openPath,
  pageParam,
  smoke,
  reading,
  onReading,
  theme,
}: ReaderProps): ReactNode {
  const hostRef = useRef<HTMLDivElement | null>(null);
  /** Right group of the toolbar: overflow measurement comes from this box. */
  const barGroupRef = useRef<HTMLDivElement | null>(null);
  /** The toolbar's box; focus inside it wakes quiet reading. */
  const barRef = useRef<HTMLDivElement | null>(null);
  /** Bottom progress strip; the window's bottom edge measures the reveal zone. */
  const footRef = useRef<HTMLElement | null>(null);
  /** Container of the draggable bar in the bottom bar (canonical smoke selector). */
  const trackHostRef = useRef<HTMLDivElement | null>(null);
  const sessionRef = useRef<ReadingSession | null>(null);
  /** Page jump in a real PDF: hooked to the queue inside the effect. */
  const goToPageRef = useRef<(target: number) => void>(() => undefined);
  /** Requests the page that failed to render again (page-level error button). */
  const retryPageRef = useRef<() => void>(() => undefined);
  const toast = useToast();
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const noteOpenRef = useRef(false);

  const mockBook =
    mock && openPath === null && bookId !== null
      ? (MOCK_BOOKS.find((book) => book.id === bookId) ?? null)
      : null;
  /** In real mode `?book=<id>` or the legacy `?open=<path>` opens a session. */
  const liveSession = openPath !== null || (!mock && bookId !== null);

  const [book, setBook] = useState<OpenedBook | null>(null);
  /** Saved file extension for the format label on an open error. */
  const [registeredTextExt, setRegisteredTextExt] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  /**
   * Furthest 0-based position seen in this session, for the Apprentice spoiler limit.
   * Seeded by the persisted `reading_progress.furthest_ord` (progress_get); `progress_save`
   * also advances it in the DB. It survives closing and reopening the panel; when the book
   * changes the persisted seed switches to the new book's.
   */
  const [furthestOrd, setFurthestOrd] = useState(-1);
  const furthestBookRef = useRef<string | null>(null);
  /** Persisted limit from `progress_get` (with the book id); must not drop in a race. */
  const furthestSeedRef = useRef<{ bookId: string; ord: number } | null>(null);
  const [pageCount, setPageCount] = useState(mockBook?.pages ?? 0);
  const [loading, setLoading] = useState(liveSession);
  const [pageError, setPageError] = useState<string | null>(null);
  /** The book is open but a single page failed to render: error code. */
  const [pageFailure, setPageFailure] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState<boolean>(
    () => (document.fullscreenElement ?? null) !== null,
  );
  const [pageInput, setPageInput] = useState('1');
  const [lookAnchor, setLookAnchor] = useState<HTMLElement | null>(null);
  /** Wheel setting is loaded from `bs.wheelMode`; written as soon as it is chosen. */
  const [wheelMode, setWheelMode] = useState<ZoomWheelMode>(() => readWheelMode());
  const chooseWheelMode = useCallback((mode: ZoomWheelMode): void => {
    writeWheelMode(mode);
    setWheelMode(mode);
  }, []);

  /** Quiet reading is loaded from `bs.quietReading`; written as soon as it is chosen. */
  const [quietReading, setQuietReading] = useState<boolean>(() => readQuietReading());
  const chooseQuietReading = useCallback((enabled: boolean): void => {
    writeQuietReading(enabled);
    setQuietReading(enabled);
  }, []);

  /**
   * View mode. Default `continuous`; a saved preference takes precedence
   * (`bs.viewMode`). `spread` (two-page) renders only on fixed-page engines (PDF,
   * comics) and when the window fits two pages; otherwise the single-page path runs
   * (`readers/spread.ts`) and the saved preference is unchanged.
   */
  const [viewMode, setViewMode] = useState<ViewMode>(() => readViewMode());
  const viewModeRef = useRef(viewMode);
  viewModeRef.current = viewMode;
  /** Second page on screen in spread mode (`null` if none); read by the footer and page-note marker. */
  const [spreadEnd, setSpreadEnd] = useState<number | null>(null);
  /** Mode is `spread` but the window/engine cannot show two pages: showing a single page. */
  const [spreadFallback, setSpreadFallback] = useState(false);
  /** "Fit page" CSS scale for the real-size percentage in continuous mode. */
  const [continuousFitPageScale, setContinuousFitPageScale] = useState(1);
  /** The same scale in single-page mode; comes from the engine's last render metric. */
  const [singleFitPageScale, setSingleFitPageScale] = useState(1);
  /** Continuous-mode scroll surface: page jumps and keyboard actions come from here. */
  const continuousRef = useRef<ContinuousViewHandle | null>(null);
  /** Feeds the footer when the current page changes in continuous mode (set up in the engine). */
  const continuousRecordRef = useRef<((page: number) => void) | null>(null);
  /** Writes progress when (page, ratio) changes in continuous mode. */
  const continuousProgressRef = useRef<((page: number, ratio: number) => void) | null>(null);
  /** Forces the same page to be requested again on return to single page (the surface was rebound). */
  const forceGoToPageRef = useRef<(target: number) => void>(() => undefined);
  /** Engine given to the continuous view; filled when the session is set up. */
  const [openedDoc, setOpenedDoc] = useState<ReaderEngine | null>(null);
  /** Family (locator type) and capabilities of the opened engine; PDF is assumed while closed. */
  const [engineKind, setEngineKind] = useState<ReaderKind>('pdf');
  const [engineCaps, setEngineCaps] = useState<ReaderCapabilities | null>(null);
  /** Text-dependent features (search, highlight) are visible only if the engine supports them. */
  const textSupported = engineCaps === null ? true : engineCaps.text;
  /** Reading direction: user/book preference, else the file's suggestion (`ComicInfo.xml`), else left-to-right. */
  const [directionChoice, setDirectionChoice] = useState<ReadingDirection | null>(null);
  const [fileDirection, setFileDirection] = useState<ReadingDirection>('ltr');
  const direction: ReadingDirection = directionChoice ?? fileDirection;
  const directionRef = useRef(direction);
  directionRef.current = direction;
  /** Opening/jump page in continuous mode; does not change with scrolling. */
  const [startPage, setStartPage] = useState(1);
  /** Opening in-page ratio in continuous mode (resume; 0 in old records). */
  const [startRatio, setStartRatio] = useState(0);
  /** Continuous-mode layers: the book's highlights and the search result. */
  const [highlightSpecs, setHighlightSpecs] = useState<
    readonly HighlightSpec<ReaderSelectionLocator>[]
  >([]);
  const [searchHitList, setSearchHitList] = useState<readonly SearchHit[]>([]);
  const [searchActiveIndex, setSearchActiveIndex] = useState(-1);
  const pageRef = useRef(page);
  pageRef.current = page;
  /**
   * Position left on open. Until the first layout/render is applied the progress
   * record is locked: a transient page 1 seen in a race does not overwrite the saved position.
   * `applyViewMode` keeps this target while book preferences load.
   */
  const resumeTargetRef = useRef<{ page: number; ratio: number } | null>(null);
  useReadingSession(ipc, book?.id ?? null, page, engineKind);

  // The spoiler limit only moves forward: jumping back does not lower `furthestOrd`.
  // The persisted `furthest_ord` seed (progress_get) is the floor for the same book.
  useEffect(() => {
    const bookId = book?.id ?? null;
    const shownOrd = Math.max(0, page - 1);
    setFurthestOrd((previous) => {
      const seeded =
        furthestSeedRef.current?.bookId === bookId ? (furthestSeedRef.current?.ord ?? -1) : -1;
      if (furthestBookRef.current !== bookId) {
        furthestBookRef.current = bookId;
        return Math.max(seeded, shownOrd);
      }
      return Math.max(previous, seeded, shownOrd);
    });
  }, [book?.id, page]);

  const [selection, setSelection] = useState<SelectionState | null>(null);
  /** Last used highlight color: the Highlight button, shortcut and note write this color. */
  const [highlightColor, setHighlightColor] = useState<HighlightColor>(readLastHighlightColor);
  /**
   * Selection snapshot for Apprentice context: clicking the panel can drop the DOM
   * selection in the book; the context must not be lost at that moment.
   * A new click on the book and a page change clear the snapshot.
   */
  const [apprenticeSelectionText, setApprenticeSelectionText] = useState<string | null>(null);
  useEffect(() => {
    if (selection !== null && selection.text.trim() !== '') {
      setApprenticeSelectionText(selection.text);
    }
  }, [selection]);
  useEffect(() => {
    setApprenticeSelectionText(null);
  }, [page]);
  useEffect(() => {
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      // Only a click on the book surface clears the selection; a panel/toolbar click
      // keeps the snapshot (same intent as the selection bar).
      if (target.closest('.bs-rd-sheet') === null) return;
      setApprenticeSelectionText(null);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, []);
  const [noteOpen, setNoteOpen] = useState(false);
  // Selection bubble: measured and clamped into the window; hidden and measured at top left on the first frame.
  const selBubbleRef = useRef<HTMLDivElement | null>(null);
  const [selBubblePos, setSelBubblePos] = useState<{ left: number; top: number } | null>(null);
  const selAnchor = selection?.anchor ?? null;
  const selBubbleShown = selection !== null && !noteOpen;
  useLayoutEffect(() => {
    const box = selBubbleRef.current;
    if (!selBubbleShown || selAnchor === null || box === null) {
      setSelBubblePos(null);
      return;
    }
    setSelBubblePos(
      placeBeside(
        selAnchor,
        { width: box.offsetWidth, height: box.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
      ),
    );
  }, [selAnchor, selBubbleShown]);
  const [noteText, setNoteText] = useState('');
  /** Ember paint selected in the selection-note editor; starts with the last used color on open. */
  const [noteColor, setNoteColor] = useState<HighlightColor>(highlightColor);

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchSummary, setSearchSummary] = useState<SearchSummary | null>(null);
  /** Is the result list open? Enter/Esc closes the list while the search bar stays open. */
  const [searchListOpen, setSearchListOpen] = useState(false);
  /** Row navigated with arrow keys (`-1`: none; the highlight stays on the active hit). Enter confirms. */
  const [searchCursor, setSearchCursor] = useState(-1);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchButtonRef = useRef<HTMLButtonElement | null>(null);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchQueryRef = useRef('');
  const searchOpenRef = useRef(false);
  const openSearchRef = useRef<() => void>(() => undefined);
  const closeSearchRef = useRef<() => void>(() => undefined);

  /** Page notes (book-wide): the marker shows only on the current page's note. */
  const [pageNotes, setPageNotes] = useState<PageNoteEntry[]>([]);
  const [pageNoteBox, setPageNoteBox] = useState<PageNoteBoxState | null>(null);
  const pageNoteFieldRef = useRef<HTMLTextAreaElement | null>(null);
  const pageNoteOpenerRef = useRef<HTMLElement | null>(null);
  const noteButtonRef = useRef<HTMLButtonElement | null>(null);
  /** Panel button; focus returns here when the panel closes. */
  const panelButtonRef = useRef<HTMLButtonElement | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [panelTab, setPanelTab] = useState<ReaderPanelTab>('toc');
  /**
   * Gate of the Apprentice tab: setting + provider + text support. When `null`
   * there is no tab; while it is off no `ai_*` command is called.
   */
  const [apprenticeAvailability, setApprenticeAvailability] =
    useState<ApprenticeAvailability | null>(null);
  /** Flushes the pending `progress_save` debounce before `ai_complete`. */
  const progressFlushRef = useRef<() => Promise<void>>(async () => undefined);
  /** All annotation rows of the book: bookmarks + panel notes are derived from here. */
  const [annotations, setAnnotations] = useState<readonly AnnotationSummary[]>([]);
  const [outline, setOutline] = useState<readonly OutlineItem[]>([]);
  /** Refreshes the annotation list when the session is set up (after a bookmark write). */
  const reloadAnnotationsRef = useRef<(() => Promise<void>) | null>(null);
  /** Keyboard actions: B bookmark, Ctrl+N note, ? shortcut help. */
  const bookmarkActionRef = useRef<() => void>(() => undefined);
  const noteActionRef = useRef<() => void>(() => undefined);
  const helpActionRef = useRef<() => void>(() => undefined);
  /** Region note: the `R` action and the page containers the layer binds to in single/spread mode. */
  const regionActionRef = useRef<() => void>(() => undefined);
  const [regionHosts, setRegionHosts] = useState<readonly RegionHost[]>([]);
  const regionHostsRef = useRef<readonly RegionHost[]>([]);
  regionHostsRef.current = regionHosts;
  const [regionParam] = useState(consumeRegionParam);
  /** Navigation history (Alt+←/→), F11, T and 1-5 actions; the session listener calls them through a ref. */
  const navHistoryRef = useRef<NavHistory>(createNavHistory());
  const historyStepRef = useRef<(direction: -1 | 1) => void>(() => undefined);
  const fullscreenActionRef = useRef<() => void>(() => undefined);
  const panelActionRef = useRef<() => void>(() => undefined);
  const highlightKeyRef = useRef<(index: number) => void>(() => undefined);
  /** Is text selected in the book: `N` and `1`-`5` only then (readerKeys `hasSelection`). */
  const selectionPresentRef = useRef(false);
  const [helpOpen, setHelpOpen] = useState(false);
  /** Return: the last progress stamp before opening (for the receipt) and the "Leave a note for later" dialog. */
  const [resumeSeed, setResumeSeed] = useState<{ bookId: string; lastReadAt: string } | null>(null);
  const [leaveNoteOpen, setLeaveNoteOpen] = useState(false);
  const helpOpenerRef = useRef<HTMLElement | null>(null);
  /** Last deleted page note: `window.__bsPageNoteUndo` rewrites it. */
  const lastDeletedPageNoteRef = useRef<{ page: number; note: string } | null>(null);
  const undoPageNoteRef = useRef<() => Promise<void>>(async () => undefined);

  /** Highlight-without-selection hint: visible for 3 s, announced via `aria-live`. */
  const [highlightHintVisible, setHighlightHintVisible] = useState(false);
  const highlightHintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /* ---------------------------------------------------------------- ambience and focus */
  /** The reader does NOT build its own engine; it uses the same app controller as Room and Settings. */
  const ambience = getAppAmbience();
  const ambienceState = useSyncExternalStore(
    ambience.subscribe,
    ambience.getSnapshot,
    ambience.getSnapshot,
  );
  const ambienceOn =
    ambienceState.status === 'on' ||
    ambienceState.status === 'starting' ||
    ambienceState.status === 'paused';
  const [ambAnchor, setAmbAnchor] = useState<HTMLElement | null>(null);
  const [focusAnchor, setFocusAnchor] = useState<HTMLElement | null>(null);

  /** Focus state machine: the single clock lives in Reader; the popover only calls actions. */
  const [focusTimer] = useState<FocusTimer>(() =>
    createFocusTimer({
      now: () => Date.now(),
      setInterval: (fn, ms) => window.setInterval(fn, ms),
      clearInterval: (id) => window.clearInterval(id),
    }),
  );
  const focusSubscribe = useCallback(
    (listener: () => void) => focusTimer.subscribe(listener),
    [focusTimer],
  );
  const focusState = useSyncExternalStore(focusSubscribe, () => focusTimer.state);
  /** Focus chip/summary: drawn while a session or end summary is visible. */
  const focusActive =
    focusState.phase === 'running' || focusState.phase === 'paused' || focusState.phase === 'done';
  const focusRunning = focusState.phase === 'running' || focusState.phase === 'paused';

  /**
   * Quiet reading. The default preference is ON; in fullscreen and during a focus session
   * it is active regardless of the preference. With a book open, the bar retracts after
   * 2.5 s of no activity following a downward scroll/page advance, once the first
   * 5 seconds have passed; it does not retract while an open panel/search/note box/selection
   * bar (`busy`) exists. The `More` menu is portaled and absent from Reader's state:
   * live `isBusy` is queried.
   */
  const quietChrome = useQuietChrome({
    enabled: quietReading || fullscreen || focusRunning,
    bookKey: mockBook?.id ?? book?.id ?? null,
    busy:
      lookAnchor !== null ||
      ambAnchor !== null ||
      focusAnchor !== null ||
      searchOpen ||
      noteOpen ||
      pageNoteBox !== null ||
      panelOpen ||
      helpOpen ||
      selection !== null,
    barRef,
    footRef,
    isBusy: () => document.querySelector('[role="menu"]') !== null,
    // In continuous mode the scroll container is ContinuousView; in single-page mode the same
    // container only wakes the bar (page advance is a separate path, `noteAdvance`).
    scrollHostRef: hostRef,
    scrollEngages: viewMode === 'continuous',
    scrollHostKey: viewMode,
  });
  const quietNoteAdvance = quietChrome.noteAdvance;

  /** When a focus session ends, ambience fades out over 1 s and stops; the summary is visible. */
  const focusPhaseRef = useRef<FocusState['phase']>('idle');
  useEffect(() => {
    const previous = focusPhaseRef.current;
    focusPhaseRef.current = focusState.phase;
    if (focusState.phase === 'done' && previous !== 'done') {
      ambience.stop(FOCUS_END_FADE_MS);
    }
  }, [focusState.phase, ambience]);

  /** Page counter: pages visited while the session runs (real state). */
  useEffect(() => {
    if (!focusActive) return;
    focusTimer.notePageTurn(page);
  }, [page, focusActive, focusTimer]);

  const toggleAmbiencePanel = useCallback((button: HTMLButtonElement): void => {
    setAmbAnchor((current) => (current === null ? button : null));
  }, []);

  const toggleFocusPanel = useCallback(
    (button: HTMLButtonElement): void => {
      // Opening a panel while a summary is open closes the summary (a new session starts clean).
      if (focusTimer.state.phase === 'done') focusTimer.cancel();
      setFocusAnchor((current) => (current === null ? button : null));
    },
    [focusTimer],
  );

  /* ---------------------------------------------------------------- zoom */
  /** Font-size multiplier in text formats (not the page scale). */
  const [fontScale, setFontScale] = useState(1);
  const fontScaleRef = useRef(fontScale);
  fontScaleRef.current = fontScale;
  /** Text layout (line spacing, measure, font, margin); TXT/MD/EPUB, Rust `settings`. */
  const [typography, setTypography] = useTypography(ipc);
  const typographyRef = useRef(typography);
  typographyRef.current = typography;
  /**
   * PDF margin crop: mode + ratios, automatic measurement. Loaded/written with the book preference; given to the engine
   * as `crop` (render option in single/spread, supported by `ContinuousView` in continuous mode).
   */
  const cropApi = useCrop({
    bookId: mockBook?.id ?? book?.id ?? null,
    opened: openedDoc,
    supported: engineCaps?.pageCrop === true,
  });
  const cropRef = useRef(cropApi.crop);
  cropRef.current = cropApi.crop;
  /** Bound to single/spread re-rendering when the session is set up; the position anchor is kept. */
  const layoutCommitRef = useRef<() => void>(() => undefined);
  const stepFontScale = useCallback((direction: 1 | -1): void => {
    setFontScale((current) => nextFontScale(current, direction));
  }, []);
  const stepFontScaleRef = useRef(stepFontScale);
  stepFontScaleRef.current = stepFontScale;
  /** Single-page surface: DOM and zoom-preview geometry live in the component. */
  const singlePageRef = useRef<SinglePageViewHandle | null>(null);
  /**
   * When the reading container is resized (panel open/close, window/fullscreen)
   * the page is re-rendered to the remaining area. Bound when the session is set up.
   */
  const resizeRenderRef = useRef<() => void>(() => undefined);
  /** Last applied zoom: used when the engine re-renders. */
  const zoomStateRef = useRef<ZoomSnapshot>({ mode: 'fit-page', zoom: 1 });
  const zoomApiRef = useRef<ZoomApi | null>(null);
  /** Bound to real zoom re-rendering when the session is set up. */
  const zoomCommitRef = useRef<() => void>(() => undefined);
  const zoomFlipRef = useRef<(direction: 1 | -1) => void>(() => undefined);

  /**
   * Instant preview: surface = `fit × zoom`, the page is stretched with CSS
   * `transform: scale()` (GPU). While the wheel is moving there is no real render;
   * when it settles (150 ms) the engine renders at the new scale and the multiplier
   * returns to 1. The surface size is always `fit × zoom`, so the scroll range is correct too.
   */
  const applyZoomPreview = useCallback((next: ZoomSnapshot): void => {
    zoomStateRef.current = next;
    document.documentElement.dataset.bsZoom = String(Math.round(next.zoom * 100));
    singlePageRef.current?.preview(next);
    // In continuous mode layout is refreshed from React state with zoom; there is no preview surface.
    continuousRef.current?.preview(next);
  }, []);

  const zoomApi = useZoom({
    hostRef,
    getSurface: () =>
      viewModeRef.current !== 'continuous' ? (singlePageRef.current?.getSurface() ?? null) : null,
    getFit: () =>
      viewModeRef.current !== 'continuous' ? (singlePageRef.current?.getFit() ?? null) : null,
    getFitWidthZoom: () =>
      viewModeRef.current !== 'continuous' ? (singlePageRef.current?.getFitWidthZoom() ?? 1) : 1,
    // In continuous mode Ctrl+0 fits the whole page to the viewport (the base is
    // fit-to-width); in single page the base is already fit-to-page.
    getFitPageZoom: () =>
      viewModeRef.current === 'continuous' ? (continuousRef.current?.getFitPageZoom() ?? 1) : 1,
    // The displayed percentage is relative to actual size; the fit scale comes
    // from the view (single page: the engine's fitScale, continuous: page/viewport).
    getFitPageScale: () =>
      viewModeRef.current !== 'continuous' ? singleFitPageScale : continuousFitPageScale,
    // Default fit: width in continuous mode, page in single page.
    initialMode: viewMode === 'continuous' ? 'fit-width' : 'fit-page',
    onPreview: applyZoomPreview,
    onCommit: () => zoomCommitRef.current(),
    onFlipPage: (direction) => zoomFlipRef.current(direction),
    // In continuous mode the zoom point (page, in-page position) is held in place by its anchor.
    onZoomAnchor: (anchor) => {
      if (viewModeRef.current === 'continuous') continuousRef.current?.captureZoomAnchor(anchor);
    },
    onTextZoom: engineCaps?.textZoom === true ? (direction) => stepFontScale(direction) : undefined,
    wheelMode,
    // When the view mode changes the scroll container changes: the wheel listener is rebound.
    hostKey: viewMode,
  });
  zoomApiRef.current = zoomApi;

  /**
   * Fit is only a preset, but while selected it refits when the window/panel size changes. In continuous mode
   * the "fit width" multiplier is already derived in layout; the "fit page" multiplier depends on height and is refreshed here.
   */
  const refitOnResize = useCallback((): void => {
    const api = zoomApiRef.current;
    if (api !== null && api.mode === 'fit-page') api.fitPage();
  }, []);

  /** Scale changes are announced to screen readers (aria-live). Jittery wheel steps are merged within 400 ms. */
  const zoomLiveValue = zoomLabel(zoomApi);
  const [zoomLive, setZoomLive] = useState('');
  const zoomLiveSeenRef = useRef<string | null>(null);
  useEffect(() => {
    if (zoomLiveSeenRef.current === null) {
      zoomLiveSeenRef.current = zoomLiveValue;
      return;
    }
    if (zoomLiveSeenRef.current === zoomLiveValue) return;
    zoomLiveSeenRef.current = zoomLiveValue;
    const timer = setTimeout(
      () => setZoomLive(t('rd.zoom.live', { value: zoomLiveValue })),
      ZOOM_ANNOUNCE_MS,
    );
    return () => clearTimeout(timer);
  }, [zoomLiveValue]);

  /** Font size changed: the text engine re-renders the page at the new point size. */
  useEffect(() => {
    document.documentElement.dataset.bsFontScale = String(Math.round(fontScale * 100));
    if (engineCaps?.textZoom === true) zoomCommitRef.current();
  }, [fontScale, engineCaps]);

  /**
   * Text layout changed. Single/spread re-renders and the reading position is kept by the
   * scroll-range ratio (`readingAnchor`); in continuous mode `ContinuousView` refreshes its
   * measurements and keeps the (page, ratio) anchor. The first render does not trigger it.
   */
  const layoutSigRef = useRef(layoutSignature(typography));
  useEffect(() => {
    const signature = layoutSignature(typography);
    if (layoutSigRef.current === signature) return;
    layoutSigRef.current = signature;
    if (engineCaps?.textZoom === true) layoutCommitRef.current();
  }, [typography, engineCaps]);

  /**
   * Margin crop changed: single/spread is refitted and re-rendered for the new cropped box (the fit-width ratio and
   * reading anchor are kept on the `resizeRenderRef` path); in continuous mode `ContinuousView` refreshes its layout
   * from the `crop` prop. The first render and identical ratios do not trigger it.
   */
  const cropIdRef = useRef(cropKey(cropApi.crop));
  useEffect(() => {
    const id = cropKey(cropApi.crop);
    if (cropIdRef.current === id) return;
    cropIdRef.current = id;
    if (viewModeRef.current !== 'continuous') resizeRenderRef.current();
  }, [cropApi.crop]);

  useEffect(() => {
    const onChange = (): void => setFullscreen((document.fullscreenElement ?? null) !== null);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  useEffect(() => {
    if (!searchOpen) return;
    const input = searchInputRef.current;
    if (input !== null) {
      input.focus();
      input.select();
    }
  }, [searchOpen]);

  /**
   * When the page-note box opens, focus goes to the text field (WCAG). The key
   * is only the box id: focus is not re-taken on every keystroke.
   */
  const pageNoteFocusKey =
    pageNoteBox === null || pageNoteBox.picker
      ? null
      : `${pageNoteBox.page}:${pageNoteBox.id ?? 'new'}`;
  useEffect(() => {
    if (pageNoteFocusKey === null) return;
    const field = pageNoteFieldRef.current;
    if (field === null) return;
    field.focus();
    const end = field.value.length;
    field.setSelectionRange(end, end);
  }, [pageNoteFocusKey]);

  useEffect(
    () => () => {
      if (highlightHintTimerRef.current !== null) {
        clearTimeout(highlightHintTimerRef.current);
        highlightHintTimerRef.current = null;
      }
    },
    [],
  );

  /* ---------------------------------------------------------------- mock page */
  useEffect(() => {
    if (mockBook === null) return;
    setPageCount(mockBook.pages ?? 1);
    const start = pageParam ?? mockBook.page ?? 1;
    setPage(Math.min(Math.max(1, start), mockBook.pages ?? 1));
    setLoading(false);
  }, [mockBook, pageParam]);

  useEffect(() => {
    setPageInput(String(page));
  }, [page]);

  /*
   * The canonical selector `[data-bs-progress-track]` is written onto the real slider.
   * `ProgressTrack` accepts no extra props; the attribute is set once here, from the bar's host.
   */
  useEffect(() => {
    trackHostRef.current
      ?.querySelector('[role="slider"]')
      ?.setAttribute('data-bs-progress-track', '');
  }, []);

  /* ---------------------------------------------------------------- PDF session */
  useEffect(() => {
    const requestedBookId = bookId;
    if (openPath === null && (requestedBookId === null || mock)) return;
    const ipcClient = ipc;
    const root = document.documentElement;
    let active = true;
    // Fresh open: the previous book's resume lock and navigation history are not carried over.
    resumeTargetRef.current = null;
    navHistoryRef.current.clear();
    setRegisteredTextExt(null);
    let doc: ReaderEngine | null = null;
    /** Used to resolve the saved file name on an open error. */
    let summaryForError: OpenedBook | null = null;
    /** Pending progress write: flushed on close, not dropped. */
    let progressSaver: ProgressSaver | null = null;
    /** Page-turn queue: the render is cancelled on close. */
    let pageQueue: PageQueue | null = null;
    /** Running zoom re-render; cancelled on close. */
    let zoomController: AbortController | null = null;
    /** Code of the last page error; cleared with the diagnostic attribute on a successful render. */
    let pageErrorCode: string | null = null;
    /** Last page that failed to render: "Retry" requests it again. */
    let failedPage: number | null = null;
    /** Page for which a highlight warning was given: not reported again for the same page. */
    let noticedPage: number | null = null;
    let flow: PageFlow | null = null;
    let unsubscribeSelection: (() => void) | null = null;
    let unsubscribeInternalLink: (() => void) | null = null;
    let unsubscribeBandScroll: (() => void) | null = null;
    let keydownHandler: ((event: KeyboardEvent) => void) | null = null;
    let smokeHook = false;
    let pendingSelection: SelectionState | null = null;
    let currentScale = 1;
    /** When the window closes (`pagehide`) the pending page is written immediately. */
    const onPageHide = (): void => {
      void progressSaver?.flush().catch(() => undefined);
    };
    window.addEventListener('pagehide', onPageHide);
    // The `App`-level bridge waits for this saver when the window closes.
    const unregisterFlush = registerFlush(async () => {
      await progressSaver?.flush();
    });

    let searchHits: SearchHit[] = [];
    let searchTerms: string[] = [];
    let searchTruncated = false;
    let lastSearchQuery = '';
    let lastSearchMs = 0;
    let activeSearchIndex = -1;
    let searchGeneration = 0;
    let renderView: ReaderPageView | null = null;
    /** Page views on screen: one in single page, two in spread (lower number first). */
    let shownViews: ReaderPageView[] = [];
    /** Book-wide page notes: to open the existing one on conflict and to draw the marker. */
    let pageNoteEntries: PageNoteEntry[] = [];

    const reportError = (error: unknown): void => {
      const code = errorCodeOf(error);
      root.dataset.bsError = code;
      pageErrorCode = code;
      setPageError(code);
      setLoading(false);
    };

    /** After a successful page render the error curtain and stale diagnostics are cleared. */
    const clearPageError = (): void => {
      if (pageErrorCode !== null && root.dataset.bsError === pageErrorCode) {
        delete root.dataset.bsError;
      }
      pageErrorCode = null;
      failedPage = null;
      setPageError(null);
      setPageFailure(null);
    };

    /** A single page failed to render with the book open: no full-screen curtain, the toolbar stays. */
    const reportPageFailure = (error: unknown, page: number): void => {
      const code = errorCodeOf(error);
      root.dataset.bsError = code;
      pageErrorCode = code;
      failedPage = page;
      setPageFailure(code);
      setLoading(false);
    };

    /** Highlights failed to load/render: the page renders, with a single non-blocking notice. */
    const noticeHighlightProblem = (pageNumber: number, problem: boolean): void => {
      if (!problem || noticedPage === pageNumber) return;
      noticedPage = pageNumber;
      toastRef.current(t('reader.highlightsPartial'));
    };

    /** Paints search hits on all pages on screen (two pages in spread). */
    const paintSearchForViews = (views: readonly ReaderPageView[]): void => {
      const textViews = views.filter(isTextPageView);
      if (textViews.length === 0) {
        root.dataset.bsSearchRects = '0';
        root.dataset.bsSearchActiveRects = '0';
        return;
      }
      let paintedCount = 0;
      let activeRects = 0;
      for (const view of textViews) {
        view.clearSearchHits();
        const pageHits: Array<{ hit: SearchHit; index: number }> = [];
        searchHits.forEach((hit, index) => {
          if (hit.page === view.pageNumber) pageHits.push({ hit, index });
        });
        const groups = pageHits.map(({ hit, index }) => ({
          rects: view.hitRects(hit.startChar, hit.endChar),
          active: index === activeSearchIndex,
        }));
        paintedCount += view.paintSearchHits(groups).length;
        const activeGroup = groups.find((group) => group.active);
        activeRects += activeGroup?.rects.length ?? 0;
      }
      root.dataset.bsSearchRects = String(paintedCount);
      root.dataset.bsSearchActiveRects = String(activeRects);
      const activeHit = activeSearchIndex >= 0 ? searchHits[activeSearchIndex] : undefined;
      root.dataset.bsSearchActivePage = activeHit === undefined ? '0' : String(activeHit.page);
      root.dataset.bsSearchActiveQuote = activeHit?.quote ?? '';
    };

    const closeNote = (): void => {
      noteOpenRef.current = false;
      setNoteOpen(false);
      setNoteText('');
    };

    void ipcClient
      .call('app_info')
      .then((info) => {
        if (active) root.dataset.appVersion = info.version;
      })
      .catch((error: unknown) => {
        if (active) root.dataset.appError = errorCodeOf(error);
      });

    void (async () => {
      try {
        let summary: OpenedBook;
        if (requestedBookId !== null) {
          // From the library `?view=reader&book=<id>`; the id is validated in Rust.
          // The raw path (`?open=`) was removed: a book opens only by id.
          summary = await ipcClient.call('book_get', { id: requestedBookId });
        } else {
          return;
        }
        if (!hasReader(summary.format)) {
          // A format with no reader (EPUB, CBR) gives an explicit error; no silent blank
          // screen on open. A new format is opened in `readers/open.ts`.
          throw new ReaderEngineError('unsupported-format', 'This format cannot be opened yet.');
        }
        if (!active) return;
        summaryForError = summary;
        setBook(summary);
        root.dataset.bsBook = summary.id;
        // The "Reading" sign goes to the last book: every open path goes through here.
        rememberLastBook(summary.id);

        doc = await openReaderEngine(summary, ipcClient);
        if (!active) {
          await doc.close();
          return;
        }
        const opened = doc;
        // Text-dependent features (search, highlight, selection) exist only on engines
        // with text support; otherwise the UI hides them.
        const textEngine = isTextEngine<ReaderSelectionLocator>(opened) ? opened : null;
        const textZoomMode = opened.capabilities.textZoom === true;
        setEngineKind(opened.kind);
        setEngineCaps(opened.capabilities);
        root.dataset.bsPages = String(opened.pageCount);
        setPageCount(opened.pageCount);

        let firstPage = pageParam ?? 1;
        /** Resume ratio in continuous mode; single-page mode ignores it. */
        let firstRatio = 0;
        // If the real progress could not be read, the first render does not overwrite it with page 1.
        let recordFirstPage = true;
        if (pageParam === null) {
          const resumeStartedAt = performance.now();
          let progressRead: ProgressReadResult = { ok: false };
          try {
            const progress = await ipcClient.call('progress_get', { bookId: summary.id });
            progressRead = { ok: true, progress };
            if (progress !== null) {
              setResumeSeed({ bookId: summary.id, lastReadAt: progress.updated_at });
              // Seeds the persisted spoiler limit; it only moves forward.
              const persistedFurthest = progress.furthest_ord ?? -1;
              if (persistedFurthest >= 0) {
                furthestSeedRef.current = { bookId: summary.id, ord: persistedFurthest };
                setFurthestOrd((previous) =>
                  Math.max(
                    furthestBookRef.current === summary.id ? previous : -1,
                    persistedFurthest,
                  ),
                );
              }
            }
            root.dataset.bsResumeMs = (performance.now() - resumeStartedAt).toFixed(1);
            const resume =
              progress === null ? null : pageLocationFromLocatorJson(progress.locator_json);
            const resumePage = resume?.page ?? null;
            root.dataset.bsResumePage = resumePage === null ? '0' : String(resumePage);
            root.dataset.bsResumeRatio = String(resume?.ratio ?? 0);
            if (resume !== null && resume.page <= opened.pageCount) {
              firstPage = resume.page;
              firstRatio = resume.ratio;
              resumeTargetRef.current = { page: firstPage, ratio: firstRatio };
            }
          } catch (error: unknown) {
            root.dataset.bsError = errorCodeOf(error);
          }
          if (!active) return;
          recordFirstPage = shouldRecordFirstPage(progressRead, opened.pageCount);
        }

        // When the document opens successfully the PDF metadata is written to the library
        // once (title/author/page count). Best effort: an error does not stop the reading flow.
        void opened
          .readMetadata()
          .then((meta) => {
            // Direction suggested by the file (e.g. `ComicInfo.xml` Manga): the default when there is no book preference.
            if (active && meta.direction !== undefined && meta.direction !== null) {
              setFileDirection(meta.direction);
            }
            return ipcClient.call('book_update_metadata', metadataArgs(summary.id, meta));
          })
          .catch(() => undefined);

        // Table of contents is best effort; if there is no outline or it cannot be resolved an empty array
        // is returned and the panel shows a guiding empty state. Reading does not wait.
        void opened.readOutline().then((items) => {
          if (!active) return;
          setOutline(items);
          root.dataset.bsOutline = String(items.length);
        });

        // The continuous view takes the engine; the opening page and in-page ratio
        // (resume/pageParam) are the scroll start. The single-page path queues the same
        // first page and ignores the ratio.
        setOpenedDoc(opened);
        // The start position is prepared INDEPENDENT of the view mode. Even if the book
        // preference (useBookPrefs) later changes the mode, the resume target is kept;
        // the single-page queue already uses `firstPage`.
        setStartPage(firstPage);
        setStartRatio(firstRatio);
        if (viewModeRef.current === 'continuous') {
          // If the mode changes before the state update commits, `pageRef` should
          // show the correct page (the resume target is not lost in a race).
          pageRef.current = firstPage;
          setPage(firstPage);
        }

        // Each highlight is tried separately: failures are counted in `bsHighlightFailed`.
        // In continuous mode drawing happens in ContinuousView's page layers;
        // the spec list is passed there (in a single engine `activeView` is only one page).
        const paintLoadedHighlights = (
          loaded: readonly {
            summary: AnnotationSummary;
            locator: ReaderSelectionLocator;
          }[],
          paintStartedAt: number,
        ): number => {
          const specs = loaded.map((item) => ({
            id: item.summary.id,
            color: item.summary.color,
            locator: item.locator,
            ...((item.summary.note ?? '').trim() === '' ? {} : { hasNote: true }),
          }));
          setHighlightSpecs(specs);
          let failed = 0;
          // One view is painted in single page, two in spread (each into its own layer).
          const painted: unknown[] =
            viewModeRef.current === 'continuous' || textEngine === null
              ? specs
              : shownViews.filter(isTextPageView).flatMap((view) =>
                  view.setHighlights(specs, () => {
                    failed += 1;
                  }),
                );
          root.dataset.bsHighlights = String(loaded.length);
          root.dataset.bsHighlightRects = String(painted.length);
          root.dataset.bsHighlightFailed = String(failed);
          root.dataset.bsAnnotationIds = JSON.stringify(loaded.map((item) => item.summary.id));
          root.dataset.bsHighlightPaintMs = (performance.now() - paintStartedAt).toFixed(1);
          return failed;
        };

        // After note save / delete: a list error goes to the caller (whether the note was written must be known).
        const reloadHighlights = async (): Promise<void> => {
          const paintStartedAt = performance.now();
          const annotations = await loadBookAnnotations(ipcClient, summary.id);
          root.dataset.bsHighlightLoadError = '';
          setAnnotations(annotations);
          pageNoteEntries = pageNotesFromAnnotations(annotations);
          setPageNotes(pageNoteEntries);
          root.dataset.bsPageNotes = String(pageNoteEntries.length);
          const failed = paintLoadedHighlights(
            [
              ...highlightsFromAnnotations(annotations),
              ...textHighlightsFromAnnotations(annotations),
              ...epubHighlightsFromAnnotations(annotations),
            ],
            paintStartedAt,
          );
          if (renderView !== null) noticeHighlightProblem(renderView.pageNumber, failed > 0);
        };

        // The write (save/delete) succeeded; if the list cannot be refreshed the user is informed
        // and it is not thrown up like a write error.
        const reloadHighlightsAfterWrite = async (): Promise<void> => {
          try {
            await reloadHighlights();
          } catch (error: unknown) {
            root.dataset.bsHighlightLoadError = errorCodeOf(error);
            toastRef.current(t('reader.highlightsReloadFailed'));
          }
        };
        reloadAnnotationsRef.current = reloadHighlightsAfterWrite;

        // On page render: an `annotation_list` error does not drop the page; it renders without highlights.
        const reloadHighlightsForPage = async (pageNumber: number): Promise<void> => {
          const paintStartedAt = performance.now();
          const { annotations, errorCode } = await loadBookAnnotationsOrEmpty(
            ipcClient,
            summary.id,
          );
          root.dataset.bsHighlightLoadError = errorCode ?? '';
          setAnnotations(annotations);
          pageNoteEntries = pageNotesFromAnnotations(annotations);
          setPageNotes(pageNoteEntries);
          root.dataset.bsPageNotes = String(pageNoteEntries.length);
          const failed = paintLoadedHighlights(
            [
              ...highlightsFromAnnotations(annotations),
              ...textHighlightsFromAnnotations(annotations),
              ...epubHighlightsFromAnnotations(annotations),
            ],
            paintStartedAt,
          );
          noticeHighlightProblem(pageNumber, errorCode !== null || failed > 0);
        };

        // A write error goes to bsError and is not thrown up: the saver does not receive the error,
        // and the close-time write and later writes are not broken.
        // In continuous mode the locator carries `ratio` (0..1). Rust
        // `validate_locator_json` only checks known fields, so the extra
        // field needs no Rust change; old records are read without a ratio.
        /** Return: only the sentence of the latest record is written (a late old page's sentence must not go stale). */
        let snippetSeq = 0;
        const saveProgress = async (targetPage: number, ratio?: number): Promise<void> => {
          const saveStartedAt = performance.now();
          const savedRatio =
            ratio !== undefined && Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0;
          try {
            const percent =
              opened.progressPercent?.(targetPage, ratio) ?? targetPage / opened.pageCount;
            await ipcClient.call('progress_save', {
              bookId: summary.id,
              locatorJson: progressLocatorJson(opened.kind, targetPage, ratio),
              anchoredHash: summary.quick_hash,
              percent,
              pageLabel: null,
            });
            root.dataset.bsProgressMs = (performance.now() - saveStartedAt).toFixed(1);
            root.dataset.bsProgressPage = String(targetPage);
            root.dataset.bsProgressRatio = String(savedRatio);
            root.dataset.bsSaveCount = String(Number(root.dataset.bsSaveCount ?? '0') + 1);
            // Return: in text-layer formats the sentence where you left off is stored locally
            // (best effort, does not wait for the save; a write error does not affect reading).
            if (textEngine !== null) {
              snippetSeq += 1;
              const seq = snippetSeq;
              void textEngine
                .pageText(targetPage)
                .then((text) => {
                  if (seq !== snippetSeq) return undefined;
                  return ipcClient.call('resume_snippet_save', {
                    bookId: summary.id,
                    snippet: resumeSnippet(text, ratio),
                  });
                })
                .catch(() => undefined);
            }
          } catch (error: unknown) {
            root.dataset.bsError = errorCodeOf(error);
          }
        };
        const saver = createProgressSaver(saveProgress, PROGRESS_DEBOUNCE_MS);
        progressSaver = saver;
        // Apprentice: before `ai_complete` the SAME saver's pending write is flushed
        // (no new mechanism; the `furthest_ord` spoiler limit is refreshed by this write).
        progressFlushRef.current = () => saver.flush();

        // In continuous mode a (page, ratio) change writes progress with the same debounce
        // pattern; the first display follows the resume policy.
        const continuousRatioRef = { current: 0 };
        /**
         * Open lock. The resume-position target is resolved at the first real position report;
         * if the first report differs from the target (transient page 1) it is NOT written.
         * Later user movements are saved normally.
         */
        const recordResumedPosition = (shownPage: number, ratio?: number): void => {
          const target = resumeTargetRef.current;
          if (target !== null) {
            resumeTargetRef.current = null;
            if (shownPage !== target.page) return;
          }
          recordRenderedPage(saver, shownPage, ratio);
        };
        const recordFirstShownContinuous = createFirstShownFilter({
          firstPage,
          recordFirst: recordFirstPage,
          record: (shownPage) => recordResumedPosition(shownPage, continuousRatioRef.current),
        });
        continuousRecordRef.current = (shownPage): void => {
          if (!active) return;
          const target = resumeTargetRef.current;
          if (target !== null && shownPage !== target.page) return;
          root.dataset.bsPage = String(shownPage);
          // `applyViewMode` can be called before commit: refresh the ref immediately.
          pageRef.current = shownPage;
          setPage(shownPage);
          setPageCount(opened.pageCount);
          setLoading(false);
          clearPageError();
        };
        continuousProgressRef.current = (shownPage, ratio): void => {
          if (!active) return;
          continuousRatioRef.current = ratio;
          root.dataset.bsPageRatio = ratio.toFixed(4);
          recordFirstShownContinuous(shownPage);
        };

        /** A function so the ref property does not narrow: the mode can change while rendering. */
        const isContinuousNow = (): boolean => viewModeRef.current === 'continuous';
        const sum = (values: readonly number[]): number =>
          values.reduce((total, value) => total + value, 0);

        /** Visible vertical range of the scroll container (viewport coordinates). */
        const hostViewBox = (): { top: number; bottom: number } | null => {
          const scrollHost = hostRef.current;
          if (scrollHost === null) return null;
          const box = scrollHost.getBoundingClientRect();
          const top = box.top + scrollHost.clientTop;
          return { top, bottom: top + scrollHost.clientHeight };
        };
        /** Pre-render estimate: the visible slice of the surface (page box). */
        const visibleOfSurface = (surface: HTMLElement): PageBand | null => {
          const viewBox = hostViewBox();
          if (viewBox === null) return null;
          const box = surface.getBoundingClientRect();
          return visibleRegion({ top: box.top, height: box.height }, viewBox, box.height);
        };
        /**
         * For pages that exceed the canvas ceiling (high zoom) the visible slice
         * shifts with scrolling; when scrolling settles the slice is rendered to the new visible area.
         */
        let bandTimer: ReturnType<typeof setTimeout> | null = null;
        const repaintShownBands = (): void => {
          const viewBox = hostViewBox();
          if (viewBox === null || !active) return;
          for (const view of shownViews) {
            if (
              view.repaintVisible === undefined ||
              view.band === null ||
              view.band === undefined
            ) {
              continue;
            }
            const region = visibleRegion(
              view.container.getBoundingClientRect(),
              viewBox,
              view.height,
            );
            if (region === null) continue;
            void view.repaintVisible(region).catch(() => undefined);
          }
        };
        const scheduleBandRepaint = (): void => {
          if (bandTimer !== null) clearTimeout(bandTimer);
          bandTimer = setTimeout(() => {
            bandTimer = null;
            repaintShownBands();
          }, BAND_REPAINT_DEBOUNCE_MS);
        };
        const onHostScroll = (event: Event): void => {
          if (event.target !== hostRef.current) return;
          if (shownViews.length > 0) scheduleBandRepaint();
        };
        document.addEventListener('scroll', onHostScroll, true);
        unsubscribeBandScroll = (): void => {
          document.removeEventListener('scroll', onHostScroll, true);
          if (bandTimer !== null) clearTimeout(bandTimer);
          bandTimer = null;
        };

        const showPage = async (
          pageNumber: number,
          signal: AbortSignal,
          renderOptions: { keepReading?: boolean } = {},
        ): Promise<void> => {
          if (!active || signal.aborted) return;
          // While the view mode is continuous there is no single-page surface: a stale queue job
          // (at the moment of the mode switch) is skipped without producing a page error.
          if (viewModeRef.current === 'continuous') return;
          // A zoom re-render does not drop reading state (selection, note box,
          // page note stay the same); a page change closes all of them.
          const keepReading = renderOptions.keepReading === true;
          if (!keepReading) {
            window.getSelection()?.removeAllRanges();
            pendingSelection = null;
            setSelection(null);
            closeNote();
            // When the page changes the page-note box closes (the marker refreshes from that page's note).
            setPageNoteBox(null);
            pageNoteOpenerRef.current = null;
          }
          const renderHost = singlePageRef.current?.getSurface() ?? null;
          if (renderHost === null) {
            throw new ReaderEngineError('no-host', 'The render host is not mounted.');
          }
          // Measured from the scroll container's CONTENT box: padding and a rounding
          // margin are subtracted; in fit-page the content does not exceed the container height
          // and no vertical scrollbar appears (fitViewport.ts).
          const fitBox = fitViewportSize(hostRef.current, {
            width: window.innerWidth,
            height: window.innerHeight,
          });
          const viewWidth = fitBox.width;
          const viewHeight = fitBox.height;
          // In text formats zoom is font size; the page scale stays 1.
          const zoomUsed = opened.capabilities.textZoom === true ? 1 : zoomStateRef.current.zoom;
          const pageFit = { height: viewHeight, maxScale: 2, zoom: zoomUsed };
          const visibleHint = visibleOfSurface(renderHost);
          const gapPx = SPREAD_GAP_ART * artPx();
          const spreadNow = spreadActive(viewModeRef.current, opened.kind, viewWidth, gapPx);
          let views: ReaderPageView[];
          let totalWidth: number;
          let totalHeight: number;
          if (!spreadNow) {
            // The host is not emptied: the engine replaces the old page when the new one is ready.
            const single = await opened.renderPageView(renderHost, pageNumber, {
              fit: { ...pageFit, width: viewWidth },
              fontScale: fontScaleRef.current,
              layout: typographyRef.current,
              crop: cropRef.current,
              replace: true,
              visible: visibleHint,
              signal,
            });
            views = [single];
            totalWidth = single.width;
            totalHeight = single.height;
          } else {
            // Spread: the two pages render in separate slots in a detached container and
            // are placed in one step when both are ready (a half spread is never visible).
            const first = spreadStart(pageNumber, opened.pageCount);
            const slots = spreadSlots(first, opened.pageCount, directionRef.current);
            const wrapper = document.createElement('div');
            wrapper.className = 'bs-rd-spread';
            wrapper.dataset.bsSpread = '1';
            wrapper.style.columnGap = `${gapPx}px`;
            const makeSlot = (kind: 'page' | 'blank'): HTMLDivElement => {
              const slot = document.createElement('div');
              slot.className = kind === 'page' ? 'bs-rd-spread-slot' : 'bs-rd-spread-blank';
              wrapper.append(slot);
              return slot;
            };
            const leftSlot = makeSlot(slots.left === null ? 'blank' : 'page');
            const rightSlot = makeSlot(slots.right === null ? 'blank' : 'page');
            if (slots.left !== null) leftSlot.dataset.pageNumber = String(slots.left);
            if (slots.right !== null) rightSlot.dataset.pageNumber = String(slots.right);
            const pageWidth = spreadPageWidth(viewWidth, gapPx);
            const draw = (
              slot: HTMLElement,
              pageOf: number | null,
            ): Promise<ReaderPageView | null> =>
              pageOf === null
                ? Promise.resolve(null)
                : opened.renderPageView(slot, pageOf, {
                    fit: { ...pageFit, width: pageWidth },
                    fontScale: fontScaleRef.current,
                    layout: typographyRef.current,
                    crop: cropRef.current,
                    replace: true,
                    visible: visibleHint,
                    signal,
                  });
            const [leftView, rightView] = await Promise.all([
              draw(leftSlot, slots.left),
              draw(rightSlot, slots.right),
            ]);
            if (!active || signal.aborted || isContinuousNow()) return;
            const drawn = [leftView, rightView].filter((v): v is ReaderPageView => v !== null);
            const widest = Math.max(...drawn.map((v) => v.width));
            // Page with an empty facing side (cover, lone last page): a slot of the same width as its neighbor.
            for (const [slot, v] of [
              [leftSlot, leftView],
              [rightSlot, rightView],
            ] as const) {
              if (v === null) slot.style.width = `${widest}px`;
            }
            wrapper.dataset.bsSpreadPages = drawn.map((v) => v.pageNumber).join(',');
            renderHost.replaceChildren(wrapper);
            views = [...drawn].sort((x, y) => x.pageNumber - y.pageNumber);
            totalWidth =
              drawn.length === 1 ? widest * 2 + gapPx : sum(drawn.map((v) => v.width)) + gapPx;
            totalHeight = Math.max(...drawn.map((v) => v.height));
          }
          const view = views[0];
          if (view === undefined) return;
          if (!active || signal.aborted) return;
          // If the mode switch happened while rendering, a late-finishing single-page
          // render does not overwrite continuous mode's page state.
          if (isContinuousNow()) return;
          currentScale = view.scale;
          // Base of the preview multiplier and the percentage/indicator scales.
          singlePageRef.current?.setRenderedGeometry(
            zoomUsed,
            totalWidth,
            totalHeight,
            view.metrics.fitScale,
            view.metrics.fitWidthScale,
          );
          setSingleFitPageScale(view.metrics.fitScale > 0 ? view.metrics.fitScale : 1);
          setSpreadEnd(views.length > 1 ? (views[1]?.pageNumber ?? null) : null);
          setSpreadFallback(
            viewModeRef.current === 'spread' && spreadSupported(opened.kind) && !spreadNow,
          );
          root.dataset.bsSpread = spreadNow ? '1' : '0';
          root.dataset.bsSpreadPages = views.map((v) => v.pageNumber).join(',');
          applyZoomPreview(zoomStateRef.current);
          if (!keepReading) {
            // The new page is read from the top (zoom kept, scroll reset).
            const host = hostRef.current;
            if (host !== null) {
              host.scrollTop = 0;
              host.scrollLeft = 0;
            }
          }
          root.dataset.bsPage = String(view.pageNumber);
          root.dataset.bsFirstPageMs = view.metrics.totalMs.toFixed(1);
          root.dataset.bsTextLayerMs = view.metrics.textLayerMs.toFixed(1);
          // If the mode/preference load arrives before the React commit,
          // `applyViewMode` reads the current page from the ref; it does not fall back to a transient 1.
          pageRef.current = view.pageNumber;
          setPage(view.pageNumber);
          setPageCount(opened.pageCount);
          setLoading(false);
          renderView = view;
          shownViews = views;
          setRegionHosts(
            views.map((shown) => ({
              page: shown.pageNumber,
              container: shown.container,
              view: shown,
            })),
          );
          if (noticedPage !== view.pageNumber) noticedPage = null;
          // Canvas is in place: the progress record does not wait for the highlight IPC.
          // A zoom re-render does not change the page: progress is not rewritten.
          if (keepReading) clearPageError();
          else flow?.onShown(view.pageNumber);
          // Diagnostic attribute only; a text-extraction error does not drop the page.
          if (textEngine !== null) {
            try {
              root.dataset.bsPageTextLen = String(
                (await textEngine.pageText(view.pageNumber)).length,
              );
            } catch {
              root.dataset.bsPageTextLen = '-1';
            }
          }
          if (!active || signal.aborted) return;
          await reloadHighlightsForPage(view.pageNumber);
          paintSearchForViews(shownViews);
          scheduleBandRepaint();
        };

        const onSelection = (
          locator: ReaderSelectionLocator | null,
          text: string,
          anchor: Rect | null,
        ): void => {
          if (!active) return;
          if (text.length === 0) {
            delete root.dataset.bsSelection;
            if (!noteOpenRef.current) {
              pendingSelection = null;
              setSelection(null);
            }
            return;
          }
          // The PDF locator carries geometry; the text/EPUB locator carries only a character
          // range. For a selection spanning a page boundary the engine produces no locator
          // (`null` arrives) and bookmark/page-note locators have no `segments`
          // field: diagnostic writing must not crash in either case.
          const detail = locator === null ? null : (locator as unknown as Partial<PdfLocator>);
          root.dataset.bsSelection = JSON.stringify({
            text,
            page: locator?.page ?? null,
            rects: selectionRectsOf(locator),
            quoteLen: typeof locator?.quote === 'string' ? locator.quote.length : 0,
            hasLocator: locator !== null,
            pageSize: detail?.page_size ?? null,
            scale: currentScale,
            pageLabel: detail?.page_label ?? null,
            prefix: detail?.prefix ?? '',
            suffix: detail?.suffix ?? '',
          });
          if (locator !== null && anchor !== null) {
            pendingSelection = { locator, text, anchor };
            setSelection({ locator, text, anchor });
            // A selection appeared: an open page-note box closes (two editors never stack).
            setPageNoteBox(null);
            pageNoteOpenerRef.current = null;
            return;
          }
          // A selection spanning a page boundary (continuous mode) produces no locator: it is rejected
          // instead of crashing, and the toolbar closes (no made-up box is written).
          if (!noteOpenRef.current) {
            pendingSelection = null;
            setSelection(null);
          }
        };
        unsubscribeSelection = textEngine?.onSelection(onSelection) ?? null;
        unsubscribeInternalLink =
          opened.onInternalLink?.((spine) => {
            if (!active) return;
            setPage(spine);
            if (viewModeRef.current === 'continuous') {
              setStartPage(spine);
              setStartRatio(0);
              continuousRef.current?.scrollToPage(spine);
            } else {
              forceGoToPageRef.current?.(spine);
            }
          }) ?? null;

        let requestedPage = firstPage;
        // One render runs; pages requested in between coalesce to the latest request.
        // Progress is scheduled only for a page actually rendered.
        const queue = createPageQueue(showPage, {
          onError: (error, page) => flow?.onFailure(error, page),
        });
        pageQueue = queue;
        flow = createPageFlow({
          recordShown: createFirstShownFilter({
            firstPage,
            recordFirst: recordFirstPage,
            record: (shownPage) => recordResumedPosition(shownPage),
          }),
          clearErrors: clearPageError,
          showBookError: reportError,
          showPageError: reportPageFailure,
          rewindRequested: (shownPage) => {
            requestedPage = shownPage;
          },
          hasPendingRequest: () => queue.hasPending(),
        });
        retryPageRef.current = () => {
          if (failedPage === null) return;
          requestedPage = failedPage;
          queue.request(failedPage);
        };
        /** Is spread currently rendering (mode + engine + window width)? */
        const spreadOn = (): boolean => {
          const fitBox = fitViewportSize(hostRef.current, {
            width: window.innerWidth,
            height: window.innerHeight,
          });
          return spreadActive(
            viewModeRef.current,
            opened.kind,
            fitBox.width,
            SPREAD_GAP_ART * artPx(),
          );
        };
        /** Where the requested page will sit on screen: in spread, the first page of the pair. */
        const pageTargetOf = (target: number): number => {
          const clamped = Math.min(Math.max(target, 1), opened.pageCount);
          return spreadOn() ? spreadStart(clamped, opened.pageCount) : clamped;
        };
        /** Next/previous page: in spread the pair is skipped (cover single, last single). */
        const stepPage = (from: number, direction: 1 | -1): number => {
          if (!spreadOn()) return from + direction;
          return direction > 0
            ? nextSpreadStart(from, opened.pageCount)
            : prevSpreadStart(from, opened.pageCount);
        };
        const goToPage = (target: number): void => {
          const clamped = pageTargetOf(target);
          if (clamped === requestedPage) return;
          // The user explicitly asked for a page: the open-time resume lock no longer waits.
          resumeTargetRef.current = null;
          requestedPage = clamped;
          queue.request(clamped);
        };
        goToPageRef.current = goToPage;
        // The single-page surface is rebound on a mode switch: the queue is requested
        // again even for the same page (otherwise an empty surface would remain).
        forceGoToPageRef.current = (target) => {
          const clamped = pageTargetOf(target);
          requestedPage = -1;
          queue.invalidate();
          goToPage(clamped);
        };

        /*
         * When zoom settles (150 ms) the visible page is re-rendered at the new scale.
         * It waits until the page-turn queue is empty; zooms arriving meanwhile merge into
         * one round: at most one zoom render runs at a time, the last zoom wins. Reading
         * state (selection, note box) is kept: only a page change closes them.
         */
        let zoomRendering = false;
        let zoomDirty = false;
        const rerenderForZoom = async (): Promise<void> => {
          if (zoomRendering) {
            zoomDirty = true;
            return;
          }
          zoomRendering = true;
          try {
            do {
              zoomDirty = false;
              await queue.idle();
              if (!active) return;
              const view = renderView;
              if (view === null) return;
              const scrollHost = hostRef.current;
              // Opening/closing the panel and window resizing re-render the reading page.
              // The scroll position is kept: the resume/reading spot does not jump; it is
              // refitted only to the newly remaining area.
              const keptScroll =
                scrollHost === null
                  ? null
                  : { top: scrollHost.scrollTop, left: scrollHost.scrollLeft };
              const zoomAtStart = zoomStateRef.current.zoom;
              const controller = new AbortController();
              zoomController = controller;
              try {
                await showPage(view.pageNumber, controller.signal, { keepReading: true });
              } catch (error: unknown) {
                if (active && !controller.signal.aborted) flow?.onFailure(error, view.pageNumber);
              } finally {
                zoomController = null;
              }
              // If the user kept zooming during rendering, the captured position is stale (the preview has already advanced the
              // scroll relative to the focus point); writing it back would make the page jump. The next round captures its own position.
              if (
                active &&
                scrollHost !== null &&
                keptScroll !== null &&
                zoomStateRef.current.zoom === zoomAtStart
              ) {
                scrollHost.scrollTop = keptScroll.top;
                scrollHost.scrollLeft = keptScroll.left;
              }
              if (active) applyZoomPreview(zoomStateRef.current);
            } while (zoomDirty && active);
          } finally {
            zoomRendering = false;
          }
        };
        zoomCommitRef.current = () => {
          // In continuous mode layout is already recomputed from the zoom state.
          if (viewModeRef.current !== 'continuous') void rerenderForZoom();
        };
        layoutCommitRef.current = () => {
          if (viewModeRef.current === 'continuous') return;
          const scrollHost = hostRef.current;
          const anchor = scrollHost === null ? null : measureReadingAnchor(scrollHost);
          void (async () => {
            await rerenderForZoom();
            const host = hostRef.current;
            if (active && anchor !== null && host !== null) restoreReadingAnchor(host, anchor);
          })();
        };
        /*
         * "Fit width" is relative to the remaining area: when the container narrows the new fit
         * ratio is re-measured and, if needed, the next render uses it
         * (the open/closed panel difference also shows in ZoomControl's percentage).
         */
        /*
         * If the scale changes (fit width) the scroll position is kept in proportion to the
         * scroll range: keeping the absolute scrollTop would clamp to the maximum on a
         * shrunken page and not return to the old place on the way back (position jump).
         */
        let resizeAnchor: ReadingAnchor | null = null;
        resizeRenderRef.current = () => {
          if (!active || viewModeRef.current === 'continuous') return;
          const scrollHost = hostRef.current;
          // The intermediate measurement of a half-finished re-render is not an anchor: the first anchor wins.
          if (resizeAnchor === null && scrollHost !== null) {
            resizeAnchor = measureReadingAnchor(scrollHost);
          }
          void (async () => {
            await rerenderForZoom();
            const anchor = resizeAnchor;
            resizeAnchor = null;
            if (!active || zoomStateRef.current.mode !== 'fit-width') return;
            const next = singlePageRef.current?.getFitWidthZoom() ?? 1;
            if (Math.abs(next - zoomStateRef.current.zoom) > 1e-4) {
              zoomApiRef.current?.fitWidth();
              if (anchor !== null && scrollHost !== null) restoreReadingAnchor(scrollHost, anchor);
            }
          })();
        };
        // A plain wheel at a page edge turns ±1 page; in continuous mode there is
        // no page turn at the last edge (scrolling is already continuous).
        zoomFlipRef.current = (direction) => {
          if (viewModeRef.current === 'continuous') return;
          if (direction > 0) quietNoteAdvance();
          goToPage(stepPage(requestedPage, direction));
        };
        keydownHandler = (event: KeyboardEvent): void => {
          const target = event.target instanceof HTMLElement ? event.target : null;
          const keyInput = {
            key: event.key,
            shiftKey: event.shiftKey,
            altKey: event.altKey,
            ctrlKey: event.ctrlKey,
            metaKey: event.metaKey,
            defaultPrevented: event.defaultPrevented,
            targetTag: target?.tagName.toUpperCase() ?? '',
            targetRole: target?.getAttribute('role') ?? null,
            targetEditable: target?.isContentEditable ?? false,
            searchOpen: searchOpenRef.current,
            hasSelection: selectionPresentRef.current,
            singleKeys: readSingleKeys(),
          };
          let action = readerKeyAction(keyInput);
          // Right-to-left reading (manga): in single and spread the horizontal arrows are reversed;
          // in continuous mode horizontal arrows are already a small scroll step and do not change.
          if (
            directionRef.current === 'rtl' &&
            viewModeRef.current !== 'continuous' &&
            (action === 'next' || action === 'prev') &&
            (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
          ) {
            action = action === 'next' ? 'prev' : 'next';
          }
          if (action === null) return;
          event.preventDefault();
          const continuous = viewModeRef.current === 'continuous';
          // On held keys (event.repeat) smooth scroll restarts on every repeat and stutters; scroll immediately.
          const scrollBehavior = readerScrollBehavior(prefersReducedMotion() || event.repeat);
          switch (action) {
            case 'scroll-up':
            case 'scroll-down': {
              const direction = action === 'scroll-down' ? 1 : -1;
              if (continuous) {
                continuousRef.current?.stepLine(direction);
                return;
              }
              // Single/spread: the page-host scrolls only if there is vertical overflow.
              // With no overflow, or at the edge, nothing happens; the page is not turned.
              const host = hostRef.current;
              if (host !== null) scrollHostVertically(host, direction, scrollBehavior);
              return;
            }
            case 'next':
              // Quiet reading: advancing a page counts as eligible for hiding.
              quietNoteAdvance();
              if (continuous) {
                // Space/PageDown moves one viewport; the right arrow is a small step.
                // On a page that overflows horizontally (zoomed) the right arrow scrolls horizontally; otherwise a small vertical step.
                if (event.key === 'ArrowRight') {
                  if (continuousRef.current?.panLine(1) !== true)
                    continuousRef.current?.stepLine(1);
                } else continuousRef.current?.stepViewport(1);
                return;
              }
              // Single/spread: zoomed content scrolls horizontally first; at the edge
              // (or with no horizontal overflow) the page turns as before.
              if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
                const host = hostRef.current;
                if (
                  host !== null &&
                  panHostHorizontally(host, event.key === 'ArrowRight' ? 1 : -1, scrollBehavior)
                ) {
                  return;
                }
              }
              goToPage(stepPage(requestedPage, 1));
              return;
            case 'prev':
              if (continuous) {
                if (event.key === 'ArrowLeft') {
                  if (continuousRef.current?.panLine(-1) !== true)
                    continuousRef.current?.stepLine(-1);
                } else continuousRef.current?.stepViewport(-1);
                return;
              }
              if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
                const host = hostRef.current;
                if (
                  host !== null &&
                  panHostHorizontally(host, event.key === 'ArrowRight' ? 1 : -1, scrollBehavior)
                ) {
                  return;
                }
              }
              goToPage(stepPage(requestedPage, -1));
              return;
            case 'first':
              if (continuous) {
                continuousRef.current?.scrollToPage(1);
                return;
              }
              goToPage(1);
              return;
            case 'last':
              quietNoteAdvance();
              if (continuous) {
                continuousRef.current?.scrollToPage(opened.pageCount);
                return;
              }
              goToPage(opened.pageCount);
              return;
            case 'open-search':
              // Ctrl+F opens search in both modes; on an engine without text support
              // (comics) there is no search: the key is swallowed and nothing opens.
              if (textEngine === null) return;
              openSearchRef.current();
              return;
            case 'open-note':
              noteActionRef.current();
              return;
            case 'toggle-bookmark':
              bookmarkActionRef.current();
              return;
            case 'open-help':
              helpActionRef.current();
              return;
            case 'toggle-region':
              regionActionRef.current();
              return;
            case 'close-search':
              closeSearchRef.current();
              return;
            case 'history-back':
              historyStepRef.current(-1);
              return;
            case 'history-forward':
              historyStepRef.current(1);
              return;
            case 'toggle-fullscreen':
              fullscreenActionRef.current();
              return;
            case 'toggle-panel':
              panelActionRef.current();
              return;
            case 'highlight-1':
            case 'highlight-2':
            case 'highlight-3':
            case 'highlight-4':
            case 'highlight-5':
              highlightKeyRef.current(Number(action.slice('highlight-'.length)) - 1);
              return;
            case 'zoom-in':
              if (textZoomMode) stepFontScaleRef.current(1);
              else zoomApiRef.current?.stepIn();
              return;
            case 'zoom-out':
              if (textZoomMode) stepFontScaleRef.current(-1);
              else zoomApiRef.current?.stepOut();
              return;
            case 'zoom-fit-page':
              if (textZoomMode) return;
              zoomApiRef.current?.fitPage();
              return;
            case 'zoom-fit-width':
              if (textZoomMode) return;
              zoomApiRef.current?.fitWidth();
              return;
          }
        };
        document.addEventListener('keydown', keydownHandler);

        if (!active) return;

        const summarizeSearch = (): SearchSummary => ({
          query: lastSearchQuery,
          terms: searchTerms,
          hits: searchHits.length,
          truncated: searchTruncated,
          index: activeSearchIndex >= 0 ? activeSearchIndex + 1 : 0,
          page: searchHits[activeSearchIndex]?.page ?? null,
          ms: lastSearchMs,
        });

        const searchCountsByPage = (): Array<{ page: number; count: number }> => {
          const counts = new Map<number, number>();
          for (const hit of searchHits) counts.set(hit.page, (counts.get(hit.page) ?? 0) + 1);
          return [...counts.entries()]
            .sort((a, b) => a[0] - b[0])
            .map(([countPage, count]) => ({ page: countPage, count }));
        };

        const nearestHitIndex = (targetPage: number): number => {
          for (let index = 0; index < searchHits.length; index += 1) {
            const hit = searchHits[index];
            if (hit !== undefined && hit.page >= targetPage) return index;
          }
          return 0;
        };

        const activateSearchHit = (index: number): SearchSummary => {
          const startedAt = performance.now();
          activeSearchIndex = index;
          setSearchActiveIndex(index);
          setSearchHitList([...searchHits]);
          root.dataset.bsSearchActive = String(index + 1);
          const hit = searchHits[index];
          if (hit === undefined) {
            root.dataset.bsSearchActivePage = '0';
            root.dataset.bsSearchActiveQuote = '';
            paintSearchForViews(shownViews);
            return summarizeSearch();
          }
          root.dataset.bsSearchActivePage = String(hit.page);
          root.dataset.bsSearchActiveQuote = hit.quote;
          // A search hit is a jump; the page you came from returns with Alt+← (hop-to-hop
          // moves between hits merge into one entry).
          navHistoryRef.current.jump(pageRef.current, hit.page, 'search');
          if (viewModeRef.current === 'continuous') {
            // In continuous mode the target page may not be rendered yet: scrolling is done
            // from the layout; the layer is painted in `ContinuousView` after rendering.
            if (hit.page !== pageRef.current) continuousRef.current?.scrollToPage(hit.page);
            root.dataset.bsSearchJumpMs = (performance.now() - startedAt).toFixed(1);
            return summarizeSearch();
          }
          if (pageTargetOf(hit.page) !== requestedPage) {
            goToPage(hit.page);
            void queue.idle().then(() => {
              if (active) root.dataset.bsSearchJumpMs = (performance.now() - startedAt).toFixed(1);
            });
          } else {
            paintSearchForViews(shownViews);
            root.dataset.bsSearchJumpMs = (performance.now() - startedAt).toFixed(1);
          }
          return summarizeSearch();
        };

        sessionRef.current = {
          async saveSelection(note: string | null, color: HighlightColor): Promise<void> {
            const current = pendingSelection;
            if (current === null) {
              throw new ReaderEngineError('no-selection', 'There is no selection to save.');
            }
            const saveStartedAt = performance.now();
            await ipcClient.call('annotation_create', {
              input: {
                book_id: summary.id,
                kind: 'highlight',
                color,
                quote: current.locator.quote,
                note: note === null || note.trim() === '' ? null : note.trim(),
                locator_json: JSON.stringify(current.locator),
                anchored_hash: summary.quick_hash,
              },
            });
            root.dataset.bsSaveAnnotationMs = (performance.now() - saveStartedAt).toFixed(1);
            // The focus-session summary shows the real note count.
            focusTimer.noteAnnotation();
            // Note written: the panel and selection close at once, the same note cannot be submitted twice.
            window.getSelection()?.removeAllRanges();
            pendingSelection = null;
            setSelection(null);
            closeNote();
            await reloadHighlightsAfterWrite();
          },
          /**
           * Writes/updates a page note. `conflict`: a live note exists on the same
           * page (Rust uniqueness); the list is refreshed and the existing one is
           * returned: no error is shown to the user, the box opens that note.
           */
          async savePageNote(
            pageNumber: number,
            text: string,
            id: string | null,
          ): Promise<{ conflict: false } | { conflict: true; existing: PageNoteEntry | null }> {
            const saveStartedAt = performance.now();
            const note = text.trim();
            if (id !== null) {
              await ipcClient.call('annotation_update', { id, note });
            } else {
              try {
                await ipcClient.call('annotation_create', {
                  input: {
                    book_id: summary.id,
                    kind: 'page_note',
                    color: null,
                    quote: null,
                    note,
                    locator_json: pageNoteLocatorJson(pageNumber, opened.kind),
                    anchored_hash: summary.quick_hash,
                  },
                });
                // A new page note counts toward the focus summary (an update does not).
                focusTimer.noteAnnotation();
              } catch (error: unknown) {
                if (isIpcError(error) && error.code === 'conflict') {
                  await reloadHighlightsAfterWrite();
                  const existing =
                    pageNoteEntries.find((entry) => entry.page === pageNumber) ?? null;
                  return { conflict: true, existing };
                }
                throw error;
              }
            }
            root.dataset.bsSavePageNoteMs = (performance.now() - saveStartedAt).toFixed(1);
            await reloadHighlightsAfterWrite();
            return { conflict: false };
          },
          async deletePageNote(id: string): Promise<void> {
            await ipcClient.call('annotation_delete', { id });
            await reloadHighlightsAfterWrite();
          },
          async search(query: string): Promise<SearchSummary> {
            // Search is not offered on an engine without text support (the UI hides it); if it is
            // still called it returns an empty result, no made-up hit.
            if (textEngine === null) return summarizeSearch();
            const generation = (searchGeneration += 1);
            const startedAt = performance.now();
            const result = await searchDocument(textEngine, query, { maxHits: SEARCH_MAX_HITS });
            const ms = performance.now() - startedAt;
            if (!active || generation !== searchGeneration) return summarizeSearch();
            searchHits = result.hits;
            searchTerms = result.terms;
            searchTruncated = result.truncated;
            lastSearchQuery = query;
            lastSearchMs = ms;
            activeSearchIndex = -1;
            setSearchHitList([...result.hits]);
            setSearchActiveIndex(-1);
            root.dataset.bsSearchQuery = query;
            root.dataset.bsSearchTerms = JSON.stringify(result.terms);
            root.dataset.bsSearchHits = String(result.hits.length);
            root.dataset.bsSearchTruncated = result.truncated ? '1' : '0';
            root.dataset.bsSearchMs = ms.toFixed(1);
            root.dataset.bsSearchCounts = JSON.stringify(searchCountsByPage());
            root.dataset.bsSearchPagesScanned = String(opened.pageCount);
            root.dataset.bsSearchActive = '0';
            if (result.hits.length === 0) {
              paintSearchForViews(shownViews);
              return summarizeSearch();
            }
            // In continuous mode search starts from the current page (requestedPage is the
            // single-page queue's target and is not updated by scrolling).
            const fromPage = viewModeRef.current === 'continuous' ? pageRef.current : requestedPage;
            return activateSearchHit(nearestHitIndex(fromPage));
          },
          stepSearchHit(delta: number): SearchSummary | null {
            if (searchHits.length === 0) return null;
            const size = searchHits.length;
            const current = activeSearchIndex >= 0 ? activeSearchIndex : 0;
            return activateSearchHit((((current + delta) % size) + size) % size);
          },
          selectSearchHit(index: number): SearchSummary | null {
            if (searchHits.length === 0) return null;
            const target = Math.max(0, Math.min(searchHits.length - 1, Math.trunc(index)));
            return activateSearchHit(target);
          },
          clearSearch(): void {
            searchGeneration += 1;
            searchHits = [];
            searchTerms = [];
            searchTruncated = false;
            lastSearchQuery = '';
            lastSearchMs = 0;
            activeSearchIndex = -1;
            setSearchHitList([]);
            setSearchActiveIndex(-1);
            for (const view of shownViews) if (isTextPageView(view)) view.clearSearchHits();
            root.dataset.bsSearchQuery = '';
            root.dataset.bsSearchTerms = '[]';
            root.dataset.bsSearchHits = '0';
            root.dataset.bsSearchCounts = '[]';
            root.dataset.bsSearchMs = '0';
            root.dataset.bsSearchTruncated = '0';
            root.dataset.bsSearchActive = '0';
            root.dataset.bsSearchActivePage = '0';
            root.dataset.bsSearchActiveQuote = '';
            root.dataset.bsSearchRects = '0';
            root.dataset.bsSearchActiveRects = '0';
          },
        };

        if (smoke) {
          smokeHook = true;
          window.__bsSmoke = {
            async deleteAnnotation(id: string): Promise<void> {
              await ipcClient.call('annotation_delete', { id });
              await reloadHighlightsAfterWrite();
            },
          };
        }

        // The first page shown on open is also saved: the `last_opened_at` stamp of a book
        // closed without a page turn comes from this write.
        // In continuous mode the first record comes from ContinuousView's position report.
        if (viewModeRef.current !== 'continuous') {
          queue.request(firstPage);
          await queue.idle();
        } else {
          // There is no single-page render in continuous mode: highlights and page-note
          // markers for the first page are loaded once here.
          await reloadHighlightsForPage(firstPage);
        }
      } catch (error: unknown) {
        if (active) {
          reportError(error);
          // `books.format='text'` does not distinguish TXT/MD/DOCX and the error occurs before the
          // engine opens; the label is resolved from the saved file name's extension (no path is carried).
          if (doc === null && summaryForError?.format === 'text') {
            const failedBook = summaryForError;
            void ipcClient
              .call('book_details_get', { bookId: failedBook.id })
              .then((details) => {
                if (active) setRegisteredTextExt(fileNameExtension(details.file_name));
              })
              .catch(() => undefined);
          }
        }
      }
    })();

    return () => {
      active = false;
      resumeTargetRef.current = null;
      window.removeEventListener('pagehide', onPageHide);
      unregisterFlush();
      // The pending progress is written, then the saver closes.
      pageQueue?.dispose();
      pageQueue = null;
      const closingSaver = progressSaver;
      progressSaver = null;
      progressFlushRef.current = async () => undefined;
      void closingSaver?.dispose();
      if (searchTimerRef.current !== null) {
        clearTimeout(searchTimerRef.current);
        searchTimerRef.current = null;
      }
      searchGeneration += 1;
      if (keydownHandler !== null) document.removeEventListener('keydown', keydownHandler);
      unsubscribeSelection?.();
      unsubscribeInternalLink?.();
      unsubscribeBandScroll?.();
      sessionRef.current = null;
      continuousRecordRef.current = null;
      continuousProgressRef.current = null;
      forceGoToPageRef.current = () => undefined;
      setOpenedDoc(null);
      setEngineCaps(null);
      setEngineKind('pdf');
      setDirectionChoice(null);
      setFileDirection('ltr');
      setAnnotations([]);
      setOutline([]);
      setPanelOpen(false);
      reloadAnnotationsRef.current = null;
      goToPageRef.current = () => undefined;
      retryPageRef.current = () => undefined;
      pendingSelection = null;
      if (smokeHook) delete window.__bsSmoke;
      // Pending zoom render is cancelled; external calls become no-ops.
      zoomController?.abort();
      zoomController = null;
      zoomCommitRef.current = () => undefined;
      layoutCommitRef.current = () => undefined;
      zoomFlipRef.current = () => undefined;
      const closing = doc;
      doc = null;
      void closing?.close();
    };
  }, [
    ipc,
    openPath,
    bookId,
    mock,
    pageParam,
    smoke,
    applyZoomPreview,
    focusTimer,
    quietNoteAdvance,
  ]);

  /** "Similar marks" footer: under the note editor; absent if the book is unknown. */
  const echoBookId = mockBook?.id ?? book?.id ?? null;
  const noteEcho = echoBookId === null ? undefined : { ipc, bookId: echoBookId };

  const saveHighlight = (note: string | null, color: HighlightColor = highlightColor): void => {
    const readingSession = sessionRef.current;
    if (readingSession === null) return;
    if (color !== highlightColor) {
      setHighlightColor(color);
      writeLastHighlightColor(color);
    }
    void readingSession.saveSelection(note, color).catch((error: unknown) => {
      document.documentElement.dataset.bsError = errorCodeOf(error);
    });
  };

  const openSearch = (): void => {
    // Search is not offered on an engine without text support (no half-feature).
    if (!textSupported) return;
    // The search bar opens in both modes (in continuous mode the result
    // list/jump and the hit layer work). Without a session the counter
    // shows 0 matches and no search command is sent.
    searchOpenRef.current = true;
    setSearchOpen(true);
    // With the bar open Ctrl+F reopens the list (if there is a query); with an empty bar the list does not open.
    setSearchListOpen(searchQueryRef.current.trim() !== '');
    setSearchCursor(-1);
    document.documentElement.dataset.bsSearchOpen = '1';
    const input = searchInputRef.current;
    if (input !== null) {
      input.focus();
      input.select();
    }
  };

  const closeSearch = (): void => {
    searchOpenRef.current = false;
    if (searchTimerRef.current !== null) {
      clearTimeout(searchTimerRef.current);
      searchTimerRef.current = null;
    }
    searchQueryRef.current = '';
    setSearchOpen(false);
    setSearchListOpen(false);
    setSearchCursor(-1);
    setSearchQuery('');
    setSearchSummary(null);
    sessionRef.current?.clearSearch();
    document.documentElement.dataset.bsSearchOpen = '0';
    // Focus returns to the control that opened it (WCAG 2.4.3).
    searchButtonRef.current?.focus();
  };

  /** Magnifier toggle (a second click closes search). */
  const toggleSearch = (): void => {
    if (searchOpenRef.current) closeSearch();
    else openSearch();
  };

  const runSearchNow = (query: string): void => {
    if (searchTimerRef.current !== null) {
      clearTimeout(searchTimerRef.current);
      searchTimerRef.current = null;
    }
    const readingSession = sessionRef.current;
    if (readingSession === null) return;
    void readingSession
      .search(query)
      .then((summary) => {
        if (searchQueryRef.current !== query) return;
        setSearchSummary(summary);
        // A result (even zero) opens the list; once the user closes it with Esc/Enter
        // it does not reopen by itself for the same query.
        if (query.trim() !== '') setSearchListOpen(true);
        setSearchCursor(-1);
      })
      .catch((error: unknown) => {
        if (searchQueryRef.current !== query) return;
        document.documentElement.dataset.bsError = errorCodeOf(error);
      });
  };

  const scheduleSearch = (query: string): void => {
    searchQueryRef.current = query;
    if (searchTimerRef.current !== null) {
      clearTimeout(searchTimerRef.current);
      searchTimerRef.current = null;
    }
    setSearchSummary(null);
    setSearchCursor(-1);
    if (query.trim() === '') {
      setSearchListOpen(false);
      sessionRef.current?.clearSearch();
      return;
    }
    searchTimerRef.current = setTimeout(() => {
      searchTimerRef.current = null;
      runSearchNow(query);
    }, SEARCH_DEBOUNCE_MS);
  };

  const stepSearch = (delta: number): void => {
    if (searchTimerRef.current !== null) {
      runSearchNow(searchQueryRef.current);
      return;
    }
    const readingSession = sessionRef.current;
    if (readingSession === null) return;
    const summary = readingSession.stepSearchHit(delta);
    setSearchCursor(-1);
    if (summary !== null) setSearchSummary(summary);
  };

  /**
   * Confirms a row from the result list (click or Enter): goes to the hit and
   * closes the list; the search bar and query are kept, the next/previous arrows work.
   * Stable identity: memoized rows (`memo`) are not re-rendered on every render.
   */
  const commitSearchHit = useCallback((index: number): void => {
    const summary = sessionRef.current?.selectSearchHit(index) ?? null;
    if (summary !== null) setSearchSummary(summary);
    setSearchListOpen(false);
    setSearchCursor(-1);
  }, []);

  openSearchRef.current = openSearch;
  closeSearchRef.current = closeSearch;

  /**
   * View mode choice applies immediately. `persist` writes the global preference (`bs.viewMode`)
   * only on a user choice; the global preference does not change while the book preference loads.
   * The current page is kept: the continuous view opens with `startPage`, and on returning
   * to single page the same page is forced into the queue. Open selection/note/search
   * surfaces close (search is supported in both modes).
   */
  const applyViewMode = useCallback((mode: ViewMode, persist: boolean): void => {
    const target: ViewMode = mode;
    if (target !== 'single' && target !== 'continuous' && target !== 'spread') return;
    if (target === viewModeRef.current) return;
    if (persist) writeViewMode(target);
    // If the mode changes before open completes (book preference loaded) the resume
    // target is kept; `pageRef` may still be a transient 1. Even on a user choice
    // (persist) the book resumes where it was if a target exists.
    const resumeTarget = resumeTargetRef.current;
    if (resumeTarget !== null) {
      setStartPage(resumeTarget.page);
      setStartRatio(resumeTarget.ratio);
    } else {
      setStartPage(pageRef.current);
      setStartRatio(0);
    }
    setSelection(null);
    setNoteOpen(false);
    setNoteText('');
    setPageNoteBox(null);
    pageNoteOpenerRef.current = null;
    if (searchOpenRef.current) closeSearchRef.current();
    setViewMode(target);
  }, []);

  const chooseViewMode = (mode: ViewMode): void => {
    applyViewMode(mode, true);
  };

  /**
   * The real-size percentage from the book preference is reapplied until the fit scale
   * settles (the scale can be 1 on the first frame). If the user zooms the
   * target is dropped; the book preference does not race with the user.
   */
  const bookZoomRef = useRef<{ percent: number; lastZoom: number } | null>(null);
  const applyBookZoom = useCallback((): void => {
    const pending = bookZoomRef.current;
    const api = zoomApiRef.current;
    if (pending === null || api === null) return;
    const current = percentFromZoom(api.zoom, api.fitPageScale);
    if (Math.abs(current - pending.percent) <= 1) return;
    if (Math.abs(api.zoom - pending.lastZoom) > 1e-9) {
      bookZoomRef.current = null;
      return;
    }
    const next = zoomFromPercent(pending.percent, api.fitPageScale);
    pending.lastZoom = next;
    api.setZoom(next);
  }, []);
  useEffect(() => {
    applyBookZoom();
  }, [applyBookZoom, continuousFitPageScale, singleFitPageScale]);

  /** Book preferences: writes user changes with a debounce. */
  const bookPrefValues: BookPrefsValues = {
    viewMode,
    fit: fitFromZoomMode(zoomApi.mode),
    zoom: percentFromZoom(zoomApi.zoom, zoomApi.fitPageScale) / 100,
    // Only an explicit choice is written; PDF has no direction option so it is never filled.
    direction: directionChoice,
    // The margin-crop setting is written only on engines that support cropping (PDF).
    ...(cropApi.supported ? { crop: cropApi.setting } : {}),
  };
  const cropLoad = cropApi.load;
  const applyBookPrefs = useCallback(
    (prefs: BookPrefsOverride): void => {
      if (prefs.direction !== undefined) setDirectionChoice(prefs.direction);
      cropLoad(prefs.crop ?? null);
      if (prefs.viewMode !== null) applyViewMode(prefs.viewMode, false);
      const api = zoomApiRef.current;
      if (api === null) return;
      if (prefs.fit === 'width') {
        bookZoomRef.current = null;
        api.fitWidth();
        return;
      }
      if (prefs.fit === 'page') {
        bookZoomRef.current = null;
        api.fitPage();
        return;
      }
      if (prefs.fit === 'actual' && prefs.zoom === null) return;
      if (prefs.zoom !== null) {
        bookZoomRef.current = { percent: prefs.zoom * 100, lastZoom: api.zoom };
        applyBookZoom();
      }
    },
    [applyBookZoom, applyViewMode, cropLoad],
  );
  useBookPrefs({
    ipc,
    bookId: mockBook?.id ?? book?.id ?? null,
    values: bookPrefValues,
    onLoad: applyBookPrefs,
  });

  /**
   * Reading direction is learned later (ComicInfo `readMetadata` / book preference): the
   * left-right order of a spread depends on direction; the spread on screen re-renders with the new direction.
   */
  const directionForSpreadRef = useRef(direction);
  useEffect(() => {
    if (directionForSpreadRef.current === direction) return;
    directionForSpreadRef.current = direction;
    if (viewModeRef.current === 'spread') forceGoToPageRef.current(pageRef.current);
  }, [direction]);

  const previousViewModeRef = useRef(viewMode);
  useEffect(() => {
    if (previousViewModeRef.current === viewMode) return;
    previousViewModeRef.current = viewMode;
    if (viewMode !== 'continuous') forceGoToPageRef.current(pageRef.current);
    // When the mode changes the fit label moves to the new base (continuous:
    // width, single page: page); a free percentage is kept.
    const api = zoomApiRef.current;
    if (api !== null && api.mode !== 'custom') {
      if (viewMode === 'continuous') api.fitWidth();
      else api.fitPage();
    }
  }, [viewMode]);

  /** Current page in continuous mode: footer and page-note context. */
  const onContinuousPageChange = (next: number): void => {
    continuousRecordRef.current?.(next);
  };

  /** (page, ratio) in continuous mode: progress record (debounced in the saver). */
  const onContinuousPositionChange = (nextPage: number, ratio: number): void => {
    continuousProgressRef.current?.(nextPage, ratio);
  };

  /** Page-note marker in continuous mode: opens the note of the marker's page. */
  const openContinuousPageNote = (pageNumber: number, opener: HTMLElement): void => {
    openPageNote(opener, pageNumber);
  };

  const openNoteEditor = (): void => {
    if (selection === null) return;
    // Closes if the page-note box is open: the selection editor is the only editor.
    setPageNoteBox(null);
    pageNoteOpenerRef.current = null;
    noteOpenRef.current = true;
    setNoteColor(highlightColor);
    setNoteOpen(true);
  };

  /**
   * Note without a selection: opens that page's page note. View/edit mode if a note
   * exists, a selection list first if there are several.
   */
  const openPageNote = (opener: HTMLElement | null, pageNumber: number = page): void => {
    pageNoteOpenerRef.current = opener;
    const entries = pageNotesOnPage(pageNotes, pageNumber);
    if (entries.length > 1) {
      setPageNoteBox({ page: pageNumber, id: null, text: '', picker: true });
      return;
    }
    const entry = entries[0];
    setPageNoteBox(
      entry === undefined
        ? { page: pageNumber, id: null, text: '', picker: false }
        : {
            page: entry.page,
            id: entry.id,
            text: entry.note,
            picker: false,
          },
    );
  };

  /** The box closes and focus returns to the control that opened it (the Note button if the marker was deleted). */
  const closePageNote = (): void => {
    const opener = pageNoteOpenerRef.current;
    setPageNoteBox(null);
    pageNoteOpenerRef.current = null;
    if (opener !== null && opener.isConnected) opener.focus();
    else noteButtonRef.current?.focus();
  };

  const pickPageNote = (entry: PageNoteEntry): void => {
    setPageNoteBox({
      page: entry.page,
      id: entry.id,
      text: entry.note,
      picker: false,
    });
  };

  /**
   * Save: empty text is not written; the reason is the box's visible hint.
   * An existing note is written with `annotation_update`, a new one with `annotation_create`;
   * on conflict (another path wrote a note to the same page) the existing one opens.
   */
  const submitPageNote = (): void => {
    const box = pageNoteBox;
    const readingSession = sessionRef.current;
    if (box === null || box.picker) return;
    const text = box.text.trim();
    if (text === '') {
      pageNoteFieldRef.current?.focus();
      return;
    }
    if (readingSession === null) return;
    void (async () => {
      try {
        const result = await readingSession.savePageNote(box.page, text, box.id);
        if (result.conflict) {
          const existing = result.existing;
          if (existing === null) {
            // The list was refreshed but the note is not visible (written to another page):
            // the box closes; the user reopens the note from the marker.
            closePageNote();
            return;
          }
          setPageNoteBox({
            page: existing.page,
            id: existing.id,
            text: existing.note,
            picker: false,
          });
          return;
        }
        toastRef.current(t('reader.note.saved'));
        closePageNote();
      } catch (error: unknown) {
        const code = errorCodeOf(error);
        document.documentElement.dataset.bsError = code;
        toastRef.current(t(errorKeyOf(code)));
      }
    })();
  };

  /**
   * Deletion asks for no confirmation: the note disappears at once; restoring is the
   * `window.__bsPageNoteUndo` hook (the undo toast binds to it).
   */
  const deletePageNoteNow = (): void => {
    const box = pageNoteBox;
    const readingSession = sessionRef.current;
    if (box === null || box.id === null) return;
    if (readingSession === null) return;
    const deleted = { page: box.page, note: box.text };
    void readingSession
      .deletePageNote(box.id)
      .then(() => {
        lastDeletedPageNoteRef.current = deleted;
        closePageNote();
      })
      .catch((error: unknown) => {
        const code = errorCodeOf(error);
        document.documentElement.dataset.bsError = code;
        toastRef.current(t(errorKeyOf(code)));
      });
  };

  /** Rewrites the last deleted page note (the deletion is a soft delete; new id). */
  undoPageNoteRef.current = async (): Promise<void> => {
    const entry = lastDeletedPageNoteRef.current;
    const readingSession = sessionRef.current;
    if (entry === null || readingSession === null) return;
    lastDeletedPageNoteRef.current = null;
    try {
      await readingSession.savePageNote(entry.page, entry.note, null);
    } catch (error: unknown) {
      const code = errorCodeOf(error);
      document.documentElement.dataset.bsError = code;
    }
  };

  useEffect(() => {
    window.__bsPageNoteUndo = () => undoPageNoteRef.current();
    return () => {
      delete window.__bsPageNoteUndo;
    };
  }, []);

  /** Highlight without a selection: a visible hint next to the button (title alone is not enough). */
  const showHighlightHint = (): void => {
    setHighlightHintVisible(true);
    if (highlightHintTimerRef.current !== null) {
      clearTimeout(highlightHintTimerRef.current);
    }
    highlightHintTimerRef.current = setTimeout(() => {
      highlightHintTimerRef.current = null;
      setHighlightHintVisible(false);
    }, HIGHLIGHT_HINT_MS);
  };

  const toggleFullscreen = useCallback((): void => {
    // On surfaces without a fullscreen API the property can come back undefined;
    // `undefined !== null` must not send us down the wrong (exit) branch.
    const current = document.fullscreenElement ?? null;
    if (current !== null) {
      void document.exitFullscreen().catch(() => undefined);
    } else {
      void document.documentElement.requestFullscreen().catch(() => undefined);
    }
  }, []);

  const searchCountText =
    searchSummary === null
      ? searchQuery.trim() === ''
        ? ''
        : t('reader.searchResultsNone')
      : searchSummary.hits === 0
        ? t('reader.searchResultsNone')
        : searchSummary.truncated
          ? t('reader.searchResultsTruncated', {
              index: searchSummary.index,
              hits: searchSummary.hits,
            })
          : t('reader.searchResults', { index: searchSummary.index, hits: searchSummary.hits });

  /**
   * If the counter text is of the form "3 / 17 matches" the number and word are split: in a narrow bar the word is
   * visually hidden (the reader stays on screen) and the number stays fixed on the right inside the field. If the format does not match the text is written as is.
   */
  const searchCountMatch = /^(\S+ \/ \S+)\s+(.+)$/.exec(searchCountText);
  const searchCountParts =
    searchCountMatch === null
      ? null
      : { num: searchCountMatch[1] ?? '', rest: searchCountMatch[2] ?? '' };

  /** Is the result list visible? If the query's result has arrived and the user has not closed it. */
  const searchListCount = Math.min(searchHitList.length, SEARCH_MAX_HITS);
  const searchListVisible =
    searchOpen && searchListOpen && searchSummary !== null && searchQuery.trim() !== '';
  const searchListHasRows = searchListVisible && searchListCount > 0;
  /** Highlighted row: the arrow-key cursor, otherwise the active hit. */
  const searchRowIndex =
    searchCursor >= 0 && searchCursor < searchListCount
      ? searchCursor
      : searchActiveIndex < searchListCount
        ? searchActiveIndex
        : -1;

  /** Resolved concrete theme of the reading preference; selects the PDF canvas filter. */
  const pageTheme = resolveReadingTheme(theme, reading);
  const title =
    mockBook !== null
      ? mockBook.title
      : (book?.title ??
        (openPath === null && bookId === null ? t('reader.noBookOpen') : t('reader.untitled')));
  /**
   * `books.format = 'text'` does not distinguish TXT, MD and DOCX. The label is derived from the text
   * engine's real source format (Rust `text_info.markdown`); if the engine cannot open, the saved
   * file name's extension is used. For other formats the `books.format` abbreviation is kept. The schema is unchanged.
   */
  const textFormat = openedDoc?.sourceFormat ?? registeredTextExt;
  const formatLabel =
    book === null
      ? ''
      : book.format === 'text'
        ? t(
            textFormat === 'docx'
              ? 'lib.fmt.docx'
              : textFormat === 'markdown' || textFormat === 'md'
                ? 'lib.fmt.md'
                : 'lib.fmt.txt',
          )
        : book.format.toLocaleUpperCase(getLanguage());
  const subtitle =
    mockBook !== null
      ? (mockBook.author ?? '')
      : book === null
        ? ''
        : book.author
          ? `${formatLabel} · ${book.author}`
          : formatLabel;
  /** No session was requested (including an unknown id in mock): no open book. */
  const noBookOpen = mockBook === null && openPath === null && (bookId === null || mock);
  /**
   * The book could not be opened (no page on screen). Only Back + title remain in the toolbar;
   * the non-functional Search/Highlight/Note/Panel/View buttons, page box and progress bar
   * are not shown (no half-feature).
   */
  const openFailed = pageError !== null;
  /** Page notes of the current page: the marker shows only on a page that has a note. */
  const currentPageNotes = pageNotesOnPage(pageNotes, page);
  /** In spread the marker is drawn for the page that has a note (left/lower-numbered first). */
  const markerPage =
    currentPageNotes.length === 0 && spreadEnd !== null && viewMode !== 'continuous'
      ? spreadEnd
      : page;
  const markerNotes =
    markerPage === page ? currentPageNotes : pageNotesOnPage(pageNotes, markerPage);
  /** In continuous mode the marker is drawn at the top edge of every page that has a note. */
  const notedPages = new Set(pageNotes.map((entry) => entry.page));

  /**
   * Path shared by the page input and the progress bar: local in mock,
   * goes to the engine queue in a real PDF. Zoom re-render stays separate via `keepReading`.
   */
  const commitPage = (target: number): void => {
    if (target > pageRef.current) quietNoteAdvance();
    setPage(target);
    if (mockBook !== null) return;
    if (viewModeRef.current === 'continuous') {
      // Page box / progress bar: scroll to the relevant page in continuous mode.
      setStartPage(target);
      setStartRatio(0);
      continuousRef.current?.scrollToPage(target);
      return;
    }
    goToPageRef.current(target);
  };

  /** Page input: local in mock, goes to the engine queue in a real PDF. */
  const jumpToPage = (): void => {
    const next = Number.parseInt(pageInput, 10);
    if (!Number.isInteger(next)) return;
    const total = pageCount || 1;
    const target = Math.min(Math.max(1, next), total);
    navHistoryRef.current.jump(pageRef.current, target, 'goto');
    commitPage(target);
  };

  /** Table of contents, bookmark, note and Apprentice quote jumps: the page you came from enters history. */
  const jumpFromPanel = (target: number): void => {
    navHistoryRef.current.jump(pageRef.current, target, 'panel');
    commitPage(target);
  };

  /** Panel/help and bookmark derivatives (annotation_list is the single source). */
  const bookmarks = bookmarksFromAnnotations(annotations);
  const notes = notesFromAnnotations(annotations);
  const bookmarkHere = bookmarks.find((entry) => entry.page === page) ?? null;

  /* ---------------------------------------------------------------- Apprentice gate */
  /** Engine that provides `pageText`; `null` for comics (no tab). */
  const apprenticeTextEngine =
    openedDoc !== null && isTextEngine<ReaderSelectionLocator>(openedDoc) ? openedDoc : null;
  const openedBookId = book?.id ?? null;
  const apprenticeProvider = apprenticeAvailability?.providers[0] ?? null;
  const apprenticeAvailable =
    apprenticeAvailability !== null &&
    apprenticeProvider !== null &&
    apprenticeTabVisible({
      enabled: apprenticeAvailability.enabled,
      providerCount: apprenticeAvailability.providers.length,
      pageTextSupported: apprenticeTextEngine !== null,
      kind: engineKind,
    });
  const readApprenticePageText = useCallback(
    (pageNumber: number): Promise<string> =>
      apprenticeTextEngine?.pageText(pageNumber) ?? Promise.resolve(''),
    [apprenticeTextEngine],
  );
  const flushBeforeApprentice = useCallback((): Promise<void> => progressFlushRef.current(), []);
  const openApprenticeSettings = useCallback((): void => {
    navigate('settings', { tab: 'cirak' });
  }, [navigate]);
  /** Apprentice memory chip: goes to another book's page or to the Notebook. */
  const openApprenticeSource = useCallback(
    (target: { view: 'reader' | 'notebook'; bookId: string; page: number | null }): void => {
      if (target.view === 'notebook') {
        navigate('notebook');
        return;
      }
      navigate('reader', {
        book: target.bookId,
        mock: mock ? '1' : null,
        page: target.page === null ? null : String(target.page),
      });
    },
    [navigate, mock],
  );

  useEffect(() => {
    let active = true;
    setApprenticeAvailability(null);
    if (openedBookId === null || !liveSession || apprenticeTextEngine === null) {
      return () => {
        active = false;
      };
    }
    // If the setting is off `loadApprenticeAvailability` never asks the providers:
    // a disabled Apprentice makes no `ai_*` call at all.
    void loadApprenticeAvailability(ipc)
      .then((availability) => {
        if (active) setApprenticeAvailability(availability);
      })
      .catch(() => {
        if (active) setApprenticeAvailability({ enabled: false, providers: [] });
      });
    return () => {
      active = false;
    };
  }, [apprenticeTextEngine, openedBookId, ipc, liveSession]);

  /**
   * When the reading container narrows in real layout (side panel open/close, fullscreen,
   * window size) the single-page surface is re-rendered to the remaining area.
   * In continuous mode `ContinuousView` refreshes layout with its own `ResizeObserver`;
   * this listener fires only on a real size change (no needless render at jsdom's 0×0 size).
   */
  useEffect(() => {
    if (typeof ResizeObserver !== 'function') return;
    const host = hostRef.current;
    if (host === null) return;
    let width = host.clientWidth;
    let height = host.clientHeight;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const measure = (): void => {
      if (timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        const nextWidth = host.clientWidth;
        const nextHeight = host.clientHeight;
        if (nextWidth === width && nextHeight === height) return;
        width = nextWidth;
        height = nextHeight;
        if (nextWidth > 0 && nextHeight > 0) resizeRenderRef.current();
      }, 0);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => {
      observer.disconnect();
      if (timer !== null) clearTimeout(timer);
    };
  }, [viewMode, openedDoc]);

  /**
   * The reading surface is a keyboard-scrollable focus target. When the reader opens and
   * the page changes, if focus fell to the body it is moved to the surface; if a form control,
   * search field, button or open dialog holds focus it is NOT stolen. The document-level
   * key handler already works regardless of focus; this only ties the visible focus
   * ring and native scrolling expectations to the right surface.
   */
  useEffect(() => {
    const host = hostRef.current;
    if (host === null) return;
    if (document.querySelector('dialog[open]') !== null) return;
    const active = document.activeElement;
    if (active === host) return;
    if (active !== null && active !== document.body) return;
    host.focus({ preventScroll: true });
  }, [book?.id, openedDoc, page, viewMode]);

  /** When a tab closes the current tab returns to a visible tab. */
  useEffect(() => {
    if (apprenticeAvailable) return;
    setPanelTab((current) => (current === 'apprentice' ? 'notes' : current));
  }, [apprenticeAvailable]);

  const apprenticePanel =
    apprenticeProvider === null ? null : (
      <ApprenticePanel
        ipc={ipc}
        bookId={book?.id ?? ''}
        bookTitle={book?.title ?? ''}
        provider={apprenticeProvider}
        kind={engineKind}
        page={page}
        furthestOrd={furthestOrd}
        selectionText={
          selection !== null && selection.text.trim() !== ''
            ? selection.text
            : apprenticeSelectionText
        }
        readPageText={readApprenticePageText}
        onBeforeSend={flushBeforeApprentice}
        onGoToPage={jumpFromPanel}
        onOpenSource={openApprenticeSource}
        onOpenSettings={openApprenticeSettings}
      />
    );

  const closePanel = (): void => {
    setPanelOpen(false);
    panelButtonRef.current?.focus();
  };

  /** On an engine with no table of contents (comics) there is no tab: the panel opens with Thumbnails. */
  useEffect(() => {
    if (engineCaps !== null && !engineCaps.outline) {
      setPanelTab((current) => (current === 'toc' ? 'thumbs' : current));
    }
  }, [engineCaps]);

  const togglePanel = (): void => {
    if (panelOpen) closePanel();
    else setPanelOpen(true);
  };

  /**
   * Command palette: reader-specific commands. The palette shows these commands only while a document is open; "go to page N"
   * is derived from the number in the query (not listed outside the page range). Ctrl+K does not clash with the reader key map.
   */
  const paletteReading = (
    id: string,
    label: string,
    keywords: string,
    run: () => void,
  ): PaletteCommand => ({ id, group: 'reading', label, keywords, run });
  usePaletteRegistration('reader', {
    commands:
      openedDoc === null
        ? []
        : [
            paletteReading(
              'reader.panel',
              panelOpen ? t('pal.c.panel.close') : t('pal.c.panel.open'),
              aliases('pal.k.panel'),
              togglePanel,
            ),
            ...(viewMode === 'single'
              ? []
              : [
                  paletteReading(
                    'reader.view.single',
                    t('pal.c.view.single'),
                    aliases('pal.k.view.single'),
                    () => chooseViewMode('single'),
                  ),
                ]),
            ...(spreadSupported(engineKind) && viewMode !== 'spread'
              ? [
                  paletteReading(
                    'reader.view.spread',
                    t('pal.c.view.spread'),
                    aliases('pal.k.view.spread'),
                    () => chooseViewMode('spread'),
                  ),
                ]
              : []),
            ...(viewMode === 'continuous'
              ? []
              : [
                  paletteReading(
                    'reader.view.continuous',
                    t('pal.c.view.continuous'),
                    aliases('pal.k.view.continuous'),
                    () => chooseViewMode('continuous'),
                  ),
                ]),
            paletteReading('reader.leaveNote', t('resume.leave'), aliases('resume.leave.kw'), () =>
              setLeaveNoteOpen(true),
            ),
            ...(textSupported
              ? [
                  paletteReading('reader.search', t('pal.c.search'), aliases('pal.k.search'), () =>
                    openSearch(),
                  ),
                ]
              : []),
          ],
    dynamic: (query) => {
      const typed = query.trim();
      if (openedDoc === null || !/^\d{1,6}$/.test(typed)) return [];
      const target = Number(typed);
      if (target < 1 || target > pageCount) return [];
      return [
        paletteReading(`reader.page.${target}`, t('pal.c.page', { page: target }), typed, () => {
          navHistoryRef.current.jump(pageRef.current, target, 'goto');
          commitPage(target);
        }),
      ];
    },
  });

  const openShortcutHelp = (opener?: HTMLElement | null): void => {
    const active = document.activeElement;
    const returnTo =
      active instanceof HTMLElement && active !== document.body
        ? active
        : (panelButtonRef.current ?? noteButtonRef.current);
    helpOpenerRef.current = opener ?? returnTo;
    setHelpOpen(true);
  };

  const closeShortcutHelp = (): void => {
    setHelpOpen(false);
    const opener = helpOpenerRef.current;
    helpOpenerRef.current = null;
    if (opener !== null && opener.isConnected) opener.focus();
  };

  const toggleBookmark = (): void => {
    if (book === null || openedDoc === null) return;
    const existing = bookmarkHere;
    const targetPage = page;
    void (async () => {
      try {
        const result = await toggleBookmarkForPage(
          ipc,
          book.id,
          book.quick_hash,
          targetPage,
          existing?.id ?? null,
          engineKind,
        );
        await reloadAnnotationsRef.current?.();
        document.documentElement.dataset.bsBookmark = result === 'added' ? '1' : '0';
        toastRef.current(
          t(result === 'added' ? 'rd.bm.added' : 'rd.bm.removed', { page: targetPage }),
        );
      } catch (error: unknown) {
        const code = errorCodeOf(error);
        document.documentElement.dataset.bsError = code;
        toastRef.current(t(errorKeyOf(code)));
      }
    })();
  };

  const deleteBookmark = (id: string): void => {
    const target = bookmarks.find((entry) => entry.id === id);
    void (async () => {
      try {
        await removeBookmark(ipc, id);
        await reloadAnnotationsRef.current?.();
        toastRef.current(t('rd.bm.removed', { page: target?.page ?? page }));
      } catch (error: unknown) {
        const code = errorCodeOf(error);
        document.documentElement.dataset.bsError = code;
        toastRef.current(t(errorKeyOf(code)));
      }
    })();
  };

  const regions = useRegionNotes({
    ipc,
    bookId: mockBook === null ? (book?.id ?? null) : null,
    bookHash: book?.quick_hash ?? '',
    kind: engineKind,
    annotations,
    currentPage: page,
    geometryOf: (pageNumber) =>
      pageGeometryFor(
        engineKind,
        viewMode === 'continuous'
          ? (continuousRef.current?.getPageView(pageNumber) ?? null)
          : (regionHostsRef.current.find((host) => host.page === pageNumber)?.view ?? null),
      ),
    reload: async () => {
      await reloadAnnotationsRef.current?.();
    },
    toast,
    initialFlashId: regionParam,
    crop: cropApi.crop,
  });
  regionActionRef.current = regions.toggle;
  bookmarkActionRef.current = toggleBookmark;
  noteActionRef.current = (): void => {
    if (selection === null) openPageNote(noteButtonRef.current);
    else openNoteEditor();
  };
  helpActionRef.current = (): void => openShortcutHelp();
  selectionPresentRef.current = selection !== null;
  historyStepRef.current = (direction): void => {
    const history = navHistoryRef.current;
    const target = direction < 0 ? history.back(pageRef.current) : history.forward(pageRef.current);
    if (target === null) return;
    commitPage(target);
  };
  fullscreenActionRef.current = toggleFullscreen;
  panelActionRef.current = (): void => {
    if (!panelOpen) setPanelTab(engineCaps !== null && !engineCaps.outline ? 'thumbs' : 'toc');
    togglePanel();
  };
  highlightKeyRef.current = (index): void => {
    const color = HIGHLIGHT_COLORS[index];
    if (color === undefined || selection === null) return;
    saveHighlight(null, color);
  };

  /** With the panel open, Esc closes it even if focus is on the page (focus returns to the Panel button). */
  useEffect(() => {
    if (!panelOpen) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('dialog[open]') !== null) return;
      event.preventDefault();
      setPanelOpen(false);
      panelButtonRef.current?.focus();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [panelOpen]);

  /**
   * The `?` shortcut help works even when no book is open: the session listener is
   * installed only when a book opens. If the session also sees the same key it is
   * handled once via `preventDefault` (`defaultPrevented` check).
   */
  useEffect(() => {
    const onHelpKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.key !== '?') return;
      if (document.querySelector('dialog[open]') !== null) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      const action = readerKeyAction({
        key: event.key,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        defaultPrevented: false,
        targetTag: target?.tagName.toUpperCase() ?? '',
        targetRole: target?.getAttribute('role') ?? null,
        targetEditable: target?.isContentEditable ?? false,
        searchOpen: false,
        singleKeys: readSingleKeys(),
      });
      if (action !== 'open-help') return;
      event.preventDefault();
      helpActionRef.current();
    };
    document.addEventListener('keydown', onHelpKey);
    return () => document.removeEventListener('keydown', onHelpKey);
  }, []);

  return (
    <>
      <div
        className={`bs-rd${mockBook === null ? '' : ' bs-rd-mock'}${
          quietChrome.hidden ? ' bs-rd-quiet' : ''
        }`}
        data-quiet={quietChrome.hidden ? '1' : undefined}
        data-panel-open={panelOpen ? '1' : '0'}
        /* With the Apprentice tab present the panel is wide enough for five tabs + close (reader.css). */
        data-panel-wide={apprenticeAvailable ? '1' : undefined}
        data-bs-kind={engineKind}
        /* Spread mode takes the stage paper out of the measure limit (so two pages fit side by side). */
        data-bs-layout={viewMode === 'spread' && spreadSupported(engineKind) ? 'spread' : undefined}
        /*
         * PDF is an infinite desk in every view mode (the stage is not squeezed into the reading measure); comics use the same
         * desk with their own CSS (`comic.css`); fluid formats stay in the paper column.
         */
        data-bs-table={engineKind === 'pdf' ? '1' : undefined}
        /*
         * TXT/MD/EPUB use the same fluid page layout; PDF/CBZ keep the
         * fixed-page surface. A single CSS rule selects this marker.
         */
        data-bs-reflow={engineKind === 'text' || engineKind === 'epub' ? '1' : undefined}
      >
        {/* A single hidden filter definition; the matrix is updated from the theme tokens. */}
        <PageThemeFilter />
        {/*
         * Decorative art window (matrix `art-visible`/`art-squash`): the strip is a SLICE of the room; its width follows the layout tier
         * (24/36/84 art pixels), its height is painted according to the screen, so the window size cannot be reported as a fixed WxH (`fluid`).
         */}
        <div
          className="bs-rd-strip"
          data-art="reader-strip"
          data-art-size="84x384"
          data-art-window="fluid"
          aria-hidden="true"
        />

        <div className="bs-rd-stage">
          <div
            className="bs-rd-bar bs-plate"
            role="toolbar"
            aria-label={t('rd.bar.label')}
            data-search={searchOpen && !openFailed ? '1' : undefined}
            ref={barRef}
          >
            <div className="bs-rd-grp bs-rd-g-l">
              <a
                className="bs-rd-tb bs-rd-back"
                href="?view=library"
                data-bs-library=""
                aria-label={t('rd.back.label')}
                data-tooltip={t('rd.back.label')}
                onClick={(event) => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  navigate('library');
                }}
              >
                <ThemedIcon name="back" />
                <span className="bs-rd-tb-l">{t('rd.back')}</span>
              </a>
              <div className="bs-rd-title">
                <span className="bs-rd-t1">{title}</span>
                {subtitle === '' ? null : <span className="bs-rd-t2">{subtitle}</span>}
              </div>
            </div>

            {openFailed ? null : (
              <div className="bs-rd-grp bs-rd-g-c">
                {searchOpen ? (
                  <form
                    className="bs-rd-search"
                    role="search"
                    data-bs-search-bar=""
                    aria-label={t('reader.search')}
                    onSubmit={(event) => {
                      event.preventDefault();
                      stepSearch(1);
                    }}
                    onBlur={(event) => {
                      // When focus leaves the bar (click on the page, Tab) the list closes;
                      // the search bar and query stay, ↓ reopens the list.
                      const next = event.relatedTarget;
                      if (next instanceof Node && event.currentTarget.contains(next)) return;
                      setSearchListOpen(false);
                      setSearchCursor(-1);
                    }}
                  >
                    <span className="bs-rd-search-field">
                      <input
                        ref={searchInputRef}
                        className="bs-rd-search-input"
                        data-bs-search-input=""
                        type="search"
                        role="combobox"
                        aria-autocomplete="list"
                        aria-expanded={searchListHasRows ? 'true' : 'false'}
                        aria-controls={searchListHasRows ? SEARCH_RESULTS_ID : undefined}
                        aria-activedescendant={
                          searchListHasRows && searchRowIndex >= 0
                            ? searchResultId(searchRowIndex)
                            : undefined
                        }
                        autoComplete="off"
                        aria-label={t('reader.search')}
                        placeholder={t('reader.search')}
                        value={searchQuery}
                        onChange={(event) => {
                          setSearchQuery(event.target.value);
                          scheduleSearch(event.target.value);
                        }}
                        onKeyDown={(event) => {
                          const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
                          if (
                            plain &&
                            (event.key === 'ArrowDown' || event.key === 'ArrowUp') &&
                            searchSummary !== null &&
                            searchListCount > 0
                          ) {
                            // ↓/↑: moves through rows; a closed list opens on the first press.
                            event.preventDefault();
                            if (!searchListVisible) {
                              setSearchListOpen(true);
                              setSearchCursor(-1);
                              return;
                            }
                            const down = event.key === 'ArrowDown';
                            const base = searchRowIndex >= 0 ? searchRowIndex : down ? -1 : 0;
                            setSearchCursor(
                              (base + (down ? 1 : -1) + searchListCount) % searchListCount,
                            );
                          } else if (event.key === 'Enter') {
                            event.preventDefault();
                            if (searchListHasRows && !event.shiftKey) {
                              // With the list open, Enter goes to the highlighted result and closes the list.
                              commitSearchHit(searchRowIndex >= 0 ? searchRowIndex : 0);
                            } else {
                              stepSearch(event.shiftKey ? -1 : 1);
                            }
                          } else if (event.key === 'Escape') {
                            event.preventDefault();
                            if (searchListVisible) {
                              // Esc first closes only the list; a second Esc closes search.
                              setSearchListOpen(false);
                              setSearchCursor(-1);
                            } else {
                              closeSearch();
                            }
                          }
                        }}
                      />
                    </span>
                    <span
                      className="bs-rd-search-count"
                      data-bs-search-count=""
                      aria-live="polite"
                      aria-atomic="true"
                    >
                      {searchCountParts === null ? (
                        searchCountText
                      ) : (
                        <>
                          <span className="bs-rd-search-num">{searchCountParts.num}</span>{' '}
                          <span className="bs-rd-search-rest">{searchCountParts.rest}</span>
                        </>
                      )}
                    </span>
                    <button
                      type="button"
                      className="bs-rd-tb"
                      data-bs-search-prev=""
                      aria-label={t('reader.searchPrevious')}
                      title={t('reader.searchPrevious')}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => stepSearch(-1)}
                    >
                      <ThemedIcon name="arrowl" />
                    </button>
                    <button
                      type="button"
                      className="bs-rd-tb"
                      data-bs-search-next=""
                      aria-label={t('reader.searchNext')}
                      title={t('reader.searchNext')}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => stepSearch(1)}
                    >
                      <ThemedIcon name="arrowr" />
                    </button>
                    <button
                      type="button"
                      className="bs-rd-tb"
                      data-bs-search-close=""
                      aria-label={t('reader.searchClose')}
                      title={t('reader.searchClose')}
                      onClick={closeSearch}
                    >
                      <ThemedIcon name="x" />
                    </button>
                    <SearchResults
                      open={searchListVisible}
                      hits={searchHitList}
                      activeIndex={searchRowIndex}
                      truncated={searchSummary?.truncated ?? false}
                      query={searchQuery}
                      engineKind={engineKind}
                      outline={outline}
                      onSelect={commitSearchHit}
                    />
                  </form>
                ) : (
                  <>
                    <form
                      className="bs-rd-pg"
                      id="bs-rd-pageform"
                      role="search"
                      aria-label={t('rd.page.go')}
                      onSubmit={(event) => {
                        event.preventDefault();
                        jumpToPage();
                      }}
                    >
                      <input
                        className="bs-rd-pgin"
                        type="number"
                        min={1}
                        max={pageCount || 1}
                        inputMode="numeric"
                        aria-label={t('rd.page.input')}
                        value={pageInput}
                        onChange={(event) => setPageInput(event.target.value)}
                        onBlur={() => {
                          // Blur navigation fires only if a different page was typed. If the value equals the
                          // current page (the box was merely focused, the user scrolled afterward) the jump would
                          // snap to the page top: every focus exit such as opening a panel or clicking a button
                          // reset the reading position within the page (observed in the real exe).
                          // Enter (form submit) is an explicit jump request and always goes.
                          if (Number.parseInt(pageInput, 10) === page) return;
                          jumpToPage();
                        }}
                      />
                      <span className="bs-rd-pgof" aria-hidden="true">
                        {t('rd.page.total', { pages: pageCount || 1 })}
                      </span>
                    </form>
                    {mockBook === null && liveSession && engineCaps?.textZoom !== true ? (
                      <ZoomControl zoom={zoomApi} />
                    ) : null}
                  </>
                )}
              </div>
            )}

            {openFailed ? null : (
              <div className="bs-rd-grp bs-rd-g-r" ref={barGroupRef}>
                <ReaderToolbar
                  barRef={barRef}
                  searchOpen={searchOpen}
                  fullscreen={fullscreen}
                  lookOpen={lookAnchor !== null}
                  panelOpen={panelOpen}
                  ambienceOn={ambienceOn}
                  focusOn={focusRunning}
                  highlightHintVisible={highlightHintVisible}
                  textSupported={textSupported}
                  regionSupported={regions.supported}
                  regionActive={regions.active}
                  onRegion={regions.toggle}
                  onLeaveNote={() => setLeaveNoteOpen(true)}
                  searchButtonRef={searchButtonRef}
                  noteButtonRef={noteButtonRef}
                  panelButtonRef={panelButtonRef}
                  onToggleSearch={toggleSearch}
                  onHighlight={() => {
                    if (selection === null) showHighlightHint();
                    else saveHighlight(null);
                  }}
                  onNote={(button) => {
                    if (selection === null) openPageNote(button);
                    else openNoteEditor();
                  }}
                  onTogglePanel={togglePanel}
                  onLook={(button) =>
                    setLookAnchor((current) => (current === button ? null : button))
                  }
                  onToggleFullscreen={toggleFullscreen}
                  onAmb={toggleAmbiencePanel}
                  onFocus={toggleFocusPanel}
                  onHelp={(button) => openShortcutHelp(button)}
                />
              </div>
            )}
          </div>

          <div className="bs-rd-sheet">
            {/* Zoom-change announcement (invisible, polite). */}
            <span
              className="bs-rd-visually-hidden"
              role="status"
              aria-live="polite"
              data-bs-zoom-live=""
            >
              {zoomLive}
            </span>
            {book === null || openFailed ? null : (
              <BookmarkRibbon
                bookmarked={bookmarkHere !== null}
                onToggle={toggleBookmark}
                anchorToPage={engineKind === 'comic' || engineKind === 'pdf'}
              />
            )}
            {viewMode === 'continuous' && mockBook === null ? (
              <ContinuousView
                ref={continuousRef}
                hostRef={hostRef}
                opened={openedDoc}
                pageCount={pageCount}
                startPage={startPage}
                startRatio={startRatio}
                zoom={zoomApi.zoom}
                fontScale={fontScale}
                textLayout={typography}
                crop={cropApi.crop}
                pageTheme={pageTheme}
                loading={loading}
                noBookOpen={noBookOpen}
                pageError={pageError}
                highlights={highlightSpecs}
                searchHits={searchHitList}
                searchActiveIndex={searchActiveIndex}
                notedPages={notedPages}
                onPageChange={onContinuousPageChange}
                onPositionChange={onContinuousPositionChange}
                onOpenPageNote={openContinuousPageNote}
                renderPageOverlay={(pageNumber) =>
                  regions.supported ? <RegionPageOverlay api={regions} page={pageNumber} /> : null
                }
                onFitPageScaleChange={setContinuousFitPageScale}
                onViewportResize={refitOnResize}
                tableMargin={engineKind === 'pdf'}
                onHighlightFailure={() => toastRef.current(t('reader.highlightsPartial'))}
                onBack={() => navigate('library')}
              />
            ) : (
              <SinglePageView
                ref={singlePageRef}
                hostRef={hostRef}
                mock={mockBook !== null}
                pageTheme={pageTheme}
                hasPageNotes={markerNotes.length > 0}
                loading={loading}
                noBookOpen={noBookOpen}
                pageError={pageError}
                pageFailure={pageFailure}
                onOpenPageNote={(opener) => openPageNote(opener, markerPage)}
                onRetryPage={() => retryPageRef.current()}
                onBack={() => navigate('library')}
              />
            )}
          </div>

          <footer className="bs-rd-foot" ref={footRef} hidden={openFailed}>
            {/*
             * If the book could not be opened at all, the progress bar is not written to the DOM; in the error
             * state there is only Back + title + the error card. `hidden`
             * drops it from the accessibility tree but the real-exe smoke test
             * looks for it in the DOM (`shots-formats-real.mjs` `slider`), so
             * drawing is conditional too.
             */}
            {openFailed ? null : (
              <>
                <div className="bs-rd-info">
                  <span className="bs-rd-fsp" />
                  {pageCount > 0 ? (
                    <span aria-live="polite">
                      {spreadEnd !== null && viewMode === 'spread'
                        ? t('reader.pagesOf', { from: page, to: spreadEnd, pages: pageCount })
                        : t(engineKind === 'epub' ? 'reader.chapterOf' : 'reader.pageOf', {
                            page,
                            pages: pageCount,
                          })}
                    </span>
                  ) : null}
                </div>
                {/*
                 * A draggable progress bar instead of a passive indicator;
                 * the layout stays in the existing bottom strip.
                 */}
                <div className="bs-rd-track" ref={trackHostRef}>
                  <ProgressTrack
                    page={page}
                    totalPages={pageCount || 1}
                    onCommit={commitPage}
                    pageText={(current, total) =>
                      t(
                        engineKind === 'epub' ? 'reader.progress.chapter' : 'reader.progress.page',
                        {
                          page: current,
                          pages: total,
                        },
                      )
                    }
                    label={t('reader.progress.slider')}
                    disabled={loading || pageCount <= 0}
                  />
                </div>
              </>
            )}
          </footer>

          <RegionLayer api={regions} hosts={regionHosts} continuous={viewMode === 'continuous'} />

          {pageNoteBox === null ? null : (
            <NoteEditor
              className="bs-rd-pagenote"
              role="dialog"
              label={t('reader.note.page', { page: pageNoteBox.page })}
              title={t('reader.note.page', { page: pageNoteBox.page })}
              icon="pagenote"
              attrs={{ 'data-bs-page-note-box': '' }}
              text={pageNoteBox.text}
              onText={(value) =>
                setPageNoteBox((current) => (current === null ? null : { ...current, text: value }))
              }
              textRef={pageNoteFieldRef}
              onSave={submitPageNote}
              onCancel={closePageNote}
              onDelete={pageNoteBox.id === null ? undefined : deletePageNoteNow}
              echo={noteEcho}
              onContainerKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  closePageNote();
                }
              }}
              list={
                pageNoteBox.picker ? (
                  <div
                    className="bs-rd-pagenote-list"
                    role="group"
                    aria-label={t('reader.pagenote.listLabel')}
                  >
                    {pageNotesOnPage(pageNotes, pageNoteBox.page).map((entry, index) => (
                      <button
                        key={entry.id}
                        type="button"
                        className="bs-rd-pagenote-pick"
                        data-bs-page-note-pick=""
                        autoFocus={index === 0}
                        onClick={() => pickPageNote(entry)}
                      >
                        {pageNoteLabel(entry) === ''
                          ? t('reader.note.page', { page: entry.page })
                          : pageNoteLabel(entry)}
                      </button>
                    ))}
                  </div>
                ) : undefined
              }
            />
          )}
        </div>

        <ReaderPanel
          open={panelOpen}
          tab={panelTab}
          onTab={setPanelTab}
          onClose={closePanel}
          outline={outline}
          bookmarks={bookmarks}
          notes={notes}
          currentPage={page}
          pageCount={pageCount}
          thumbnails={openedDoc}
          outlineSupported={engineCaps?.outline ?? true}
          textSupported={textSupported}
          apprenticeAvailable={apprenticeAvailable}
          apprentice={apprenticePanel}
          bookmarkedHere={bookmarkHere !== null}
          onGoToPage={jumpFromPanel}
          onToggleBookmark={toggleBookmark}
          onRemoveBookmark={deleteBookmark}
        />
      </div>

      {resumeSeed === null || resumeSeed.bookId !== openedBookId ? null : (
        <ResumeSlip ipc={ipc} bookId={resumeSeed.bookId} lastReadAt={resumeSeed.lastReadAt} />
      )}
      {leaveNoteOpen && openedBookId !== null ? (
        <ResumeNoteDialog
          ipc={ipc}
          bookId={openedBookId}
          flushProgress={() => progressFlushRef.current()}
          onClose={() => setLeaveNoteOpen(false)}
        />
      ) : null}

      <ShortcutHelp
        open={helpOpen}
        onClose={closeShortcutHelp}
        textSupported={textSupported}
        regionSupported={regionSupportedFor(engineKind)}
      />

      {lookAnchor === null ? null : (
        <ViewPopover
          anchor={lookAnchor}
          theme={theme}
          reading={reading}
          onReading={onReading}
          zoom={zoomApi}
          viewMode={viewMode === 'spread' && !spreadSupported(engineKind) ? 'single' : viewMode}
          onViewMode={chooseViewMode}
          spreadSupported={spreadSupported(engineKind)}
          spreadFallback={spreadFallback && spreadSupported(engineKind)}
          wheelMode={wheelMode}
          onWheelMode={chooseWheelMode}
          quietReading={quietReading}
          onQuietReading={chooseQuietReading}
          direction={direction}
          onDirection={engineCaps?.readingDirection === true ? setDirectionChoice : undefined}
          fontZoom={
            engineCaps?.textZoom === true
              ? {
                  percent: Math.round(fontScale * 100),
                  min: FONT_PERCENT_MIN,
                  max: FONT_PERCENT_MAX,
                  step: FONT_PERCENT_STEP,
                  onChange: (percent) => setFontScale(fontScaleFromPercent(percent)),
                  onDecrease: () => stepFontScale(-1),
                  onIncrease: () => stepFontScale(1),
                }
              : undefined
          }
          typography={{
            value: typography,
            supported: engineCaps?.textZoom === true,
            bookTypeface: engineCaps?.bookTypeface === true,
            onChange: setTypography,
          }}
          crop={
            cropApi.supported
              ? {
                  mode: cropApi.setting.mode,
                  margins: cropApi.setting.margins,
                  measuring: cropApi.measuring,
                  measureFailed: cropApi.measureFailed,
                  onMode: cropApi.chooseMode,
                  onEdge: cropApi.setEdge,
                }
              : undefined
          }
          onClose={() => setLookAnchor(null)}
        />
      )}

      {/*
       * Ambience and focus surfaces. Both live in a portal;
       * the ambience status chip and the focus summary stay visible even when the popover is closed.
       */}
      <AmbiencePopover
        anchor={ambAnchor}
        controller={ambience}
        onClose={() => setAmbAnchor(null)}
      />
      <FocusPopover
        anchor={focusAnchor}
        timer={focusTimer}
        state={focusState}
        onClose={() => setFocusAnchor(null)}
      />

      {selection !== null && !noteOpen ? (
        <div
          ref={selBubbleRef}
          className="bs-rd-sel"
          role="group"
          aria-label={t('reader.selectionActions')}
          style={selBubblePos ?? { left: 0, top: 0, visibility: 'hidden' }}
        >
          <button
            type="button"
            className="bs-rd-cbtn"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => saveHighlight(null)}
          >
            <ThemedIcon name="marker" />
            <span>{t('reader.highlight')}</span>
          </button>
          <button
            type="button"
            className="bs-rd-cbtn"
            onMouseDown={(event) => event.preventDefault()}
            onClick={openNoteEditor}
          >
            <ThemedIcon name="quill" />
            <span>{t('reader.note')}</span>
          </button>
          <span className="bs-rd-sel-sep" aria-hidden="true" />
          <div className="bs-rd-hlpick" role="group" aria-label={t('reader.hlColor')}>
            {HIGHLIGHT_COLORS.map((color) => {
              const label = t(HIGHLIGHT_LABEL_KEY[color]);
              return (
                <button
                  key={color}
                  type="button"
                  className="bs-rd-hl"
                  data-c={color}
                  title={label}
                  aria-label={t('reader.highlightAs', { label })}
                  aria-current={color === highlightColor ? 'true' : undefined}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => saveHighlight(null, color)}
                >
                  <span className="bs-rd-hl-drop" data-c={color} aria-hidden="true" />
                </button>
              );
            })}
          </div>
          <span className="bs-rd-hl-cap">{t(HIGHLIGHT_LABEL_KEY[highlightColor])}</span>
        </div>
      ) : null}

      {selection !== null && noteOpen ? (
        <NoteEditor
          className="bs-rd-note"
          role="group"
          label={t('reader.noteEditor')}
          quote={selection.text}
          title={t('reader.noteEditor')}
          icon="quill"
          placement={selection.anchor}
          text={noteText}
          onText={setNoteText}
          autoFocus
          enterSaves
          color={noteColor}
          onColor={setNoteColor}
          echo={noteEcho}
          onSave={() => saveHighlight(noteText, noteColor)}
          onCancel={() => {
            noteOpenRef.current = false;
            setNoteText('');
            setNoteOpen(false);
          }}
        />
      ) : null}
    </>
  );
}
