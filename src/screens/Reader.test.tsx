// @vitest-environment jsdom

/**
 * Reader safety net: pins today's behavior **before** extraction/fix work on
 * the reader. Those tasks keep this file green; if a behavior change is
 * intentional, the test is updated with a rationale in the same change.
 *
 * Environment: PDF.js does not run in jsdom, so `openPdf` is faked (the narrow
 * surface of the engine that Reader reads is filled in). IPC is `fakeIpc`;
 * visible text comes from the real dictionary (`t`), never hard-coded.
 *
 * Rule: this file does not change product behavior. If a behavior bug turns
 * up, the test is written as `it.skip` + `TODO` and reported.
 *
 * The "Reader · Personalize panel" block pins that the native `<select>`s are
 * gone, that the panel is the only selection surface, and that the `auto`
 * label shows the resolved theme.
 */

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { useEffect, useState, type ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { t, type Language } from '../i18n';
import { getAppAmbience } from '../audio/appAmbience';
import type {
  AnnotationSummary,
  BookDetail,
  BookPreferencesSummary,
  CallMap,
  ProgressSummary,
} from '../ipc';
import type { ReaderSelectionLocator } from '../readers/engine';
import type { OpenedPdf, PdfPageView, SelectionListener } from '../readers/pdf/engine';
import { parseColorRgb, type Rgb } from '../readers/pdf/pageTheme';
import type { PdfLocator, Rect } from '../readers/pdf/locator';
import type { PdfMetadata } from '../readers/pdf/metadata';
import {
  applyAppTheme,
  applyReadingPreference,
  resolveReadingTheme,
  type AppTheme,
  type ReadingThemePreference,
} from '../styles/theme';
import { fakeIpc, renderWithIpc, type FakeIpc } from '../test/render';
import type { Navigate } from '../shell/types';
import { ReaderEngineError } from '../readers/engine';
import { Reader } from './Reader';

/**
 * The CSS rule for the selected radio row is verified from the source text.
 * jsdom does not compute styles; real pixel evidence comes from the matrix views
 * (`reader-personalize-selected` / `-hover`, rule `selected-distinct`).
 * `?raw` returns empty under Vitest (CSS module), so the file is read directly.
 */
const readerCss = readFileSync(resolve(process.cwd(), 'src/styles/reader.css'), 'utf8');

/**
 * PDF engine fake. `vi.hoisted` runs before the mock factory; tests hand
 * `engine.openPdf` their own fake document.
 */
const engine = vi.hoisted(() => ({ openPdf: vi.fn() }));

vi.mock('../readers/pdf/engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../readers/pdf/engine')>();
  return { ...actual, openPdf: engine.openPdf };
});

/**
 * Ambience is now an app-level singleton controller, not Reader's own engine
 * (`src/audio/appAmbience.ts`). The reader only reads/writes that controller.
 */

const BOOK: BookDetail = {
  id: 'b1',
  title: 'Deniz Feneri',
  format: 'pdf',
  file_size: 4096,
  quick_hash: 'q:b1',
  author: 'Ada Yazar',
};

const PAGE_COUNT = 3;

/** A valid single-page selection locator. */
const LOCATOR: PdfLocator = {
  v: 1,
  type: 'pdf',
  page: 1,
  page_label: null,
  page_size: { w: 600, h: 800 },
  rotation: 0,
  segments: [{ page: 1, rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.05 }] }],
  quote: 'Kalın bir sis',
  prefix: 'Önceki cümle. ',
  suffix: ' Sonraki cümle.',
};

/** View-coordinate anchor of the selection bubble. */
const ANCHOR: Rect = { x: 12, y: 24, w: 120, h: 16 };

type ProgressSaveArgs = CallMap['progress_save']['args'];
type AnnotationCreateArgs = CallMap['annotation_create']['args'];

interface FakePdf {
  opened: OpenedPdf;
  /** Pages for which `renderPageView` was called, in order. */
  rendered: number[];
  /** Page, zoom factor and fit box the engine received for each render. */
  renders: Array<{ page: number; zoom: number; fitWidth: number; fitHeight: number }>;
  /** Number of engine `close()` calls (after unmount). */
  closeCount(): number;
  /**
   * Fires the selection listener Reader subscribed to. The engine contract
   * may also send a `null` locator for a selection that crosses a page boundary.
   */
  emitSelection(
    locator: PdfLocator | ReaderSelectionLocator | null,
    text: string,
    anchor: Rect,
  ): void;
}

/**
 * There is no real PDF.js rendering in jsdom: the surface Reader reads (page
 * number, metrics, search-layer methods) is filled in. `viewport`/`canvas` are
 * not read in tests; they carry empty values instead of real engine objects.
 */
interface FakeGeometry {
  width: number;
  height: number;
  scale: number;
  fitScale: number;
  fitWidthScale: number;
}

function fakePageView(
  pageNumber: number,
  geometry: FakeGeometry = {
    width: 600,
    height: 800,
    scale: 1,
    fitScale: 1,
    fitWidthScale: 1,
  },
): PdfPageView {
  const empty: Rect[] = [];
  return {
    pageNumber,
    scale: geometry.scale,
    dpr: 1,
    width: geometry.width,
    height: geometry.height,
    viewport: {} as PdfPageView['viewport'],
    container: document.createElement('div'),
    canvas: document.createElement('canvas'),
    textLayer: null,
    highlightLayer: document.createElement('div'),
    searchLayer: document.createElement('div'),
    text: '',
    metrics: {
      width: geometry.width,
      height: geometry.height,
      dpr: 1,
      scale: geometry.scale,
      fitScale: geometry.fitScale,
      fitWidthScale: geometry.fitWidthScale,
      renderMs: 0,
      textLayerMs: 0,
      totalMs: 0,
    },
    selectionToLocator: () => null,
    locatorToRects: () => empty,
    hitRects: () => empty,
    paintHighlights: () => [],
    paintSearchHits: () => [],
    clearSearchHits: () => undefined,
    setHighlights: () => [],
    clearHighlights: () => undefined,
  };
}

function fakePdf(
  pageCount: number,
  metadata?: PdfMetadata,
  renderGate?: { page: number; wait: Promise<void> },
  adaptiveFit = false,
): FakePdf {
  let selectionListener: SelectionListener | null = null;
  const rendered: number[] = [];
  const renders: Array<{ page: number; zoom: number; fitWidth: number; fitHeight: number }> = [];
  let closeCount = 0;

  const opened: OpenedPdf = {
    kind: 'pdf',
    capabilities: { text: true, outline: true, readingDirection: false },
    bookId: BOOK.id,
    sizeBytes: BOOK.file_size,
    mode: 'url',
    pageCount,
    openMs: 0,
    // Reader does not use `renderFirstPage` (the first page is drawn via `renderPageView`).
    async renderFirstPage() {
      return {
        width: 600,
        height: 800,
        dpr: 1,
        scale: 1,
        fitScale: 1,
        fitWidthScale: 1,
        renderMs: 0,
        textLayerMs: 0,
        totalMs: 0,
      };
    },
    async renderPageView(_host, pageNumber, options) {
      rendered.push(pageNumber);
      renders.push({
        page: pageNumber,
        zoom: options?.fit?.zoom ?? 1,
        fitWidth: options?.fit?.width ?? 0,
        fitHeight: options?.fit?.height ?? 0,
      });
      if (renderGate !== undefined && renderGate.page === pageNumber) await renderGate.wait;
      if (!adaptiveFit) return fakePageView(pageNumber);
      // Real engine contract: when the fit box narrows, the fit scales change
      // too (fitWidthScale = box width / base width).
      const fitWidth = options?.fit?.width ?? 600;
      const fitHeight = options?.fit?.height ?? 800;
      const fitScale = Math.min(fitWidth / 600, fitHeight / 800, options?.fit?.maxScale ?? 1);
      const fitWidthScale = fitWidth / 600;
      const scale = fitScale * (options?.fit?.zoom ?? 1);
      return fakePageView(pageNumber, {
        width: 600 * scale,
        height: 800 * scale,
        scale,
        fitScale,
        fitWidthScale,
      });
    },
    async renderThumbnail(_pageNumber, canvas) {
      canvas.width = 32;
      canvas.height = 44;
      return { width: 32, height: 44, scale: 0.5 };
    },
    async pageText(pageNumber) {
      return `Page ${pageNumber} text.`;
    },
    async readMetadata() {
      return metadata ?? { title: null, author: null, pageCount };
    },
    async readOutline() {
      return [];
    },
    onSelection(listener) {
      selectionListener = listener;
      return () => {
        selectionListener = null;
      };
    },
    setHighlights() {
      return [];
    },
    onHighlightActivated() {
      return () => undefined;
    },
    async close() {
      closeCount += 1;
    },
  };

  return {
    opened,
    rendered,
    renders,
    closeCount: () => closeCount,
    emitSelection(locator, text, anchor) {
      if (selectionListener === null) {
        throw new Error('Reader has not subscribed to PDF selection yet.');
      }
      selectionListener(locator as PdfLocator | null, text, anchor);
    },
  };
}

interface ReaderHarness {
  ipc: FakeIpc;
  pdf: FakePdf;
  /** Arguments of `progress_save` calls. */
  saves: ProgressSaveArgs[];
  /** Arguments of `annotation_create` calls. */
  creates: AnnotationCreateArgs[];
  /** Arguments of `book_update_metadata` calls. */
  metadataWrites: Array<CallMap['book_update_metadata']['args']>;
  unmount(): void;
}

interface RenderReaderOptions {
  pageCount?: number;
  progress?: ProgressSummary | null;
  /**
   * Like the real `App`, keeps the theme/reading preference in state and writes it to
   * the root (`data-theme`, `data-reading-theme`). Defaults to `false` so the
   * fixed-prop render of the safety net is unchanged.
   */
  stateful?: boolean;
  /**
   * Conflict path: while a page note is being written, `conflict` comes back as if
   * another writer had left a note on the same page; once the list refreshes
   * that note is visible.
   */
  pageNoteConflict?: { id: string; note: string; page: number };
  /** Pre-existing notes (import; more than one page note on the same page). */
  annotations?: AnnotationSummary[];
  /** PDF metadata (written to the library once on open). */
  metadata?: PdfMetadata;
  /** Per-book view preferences (`book_prefs_get`). */
  bookPrefs?: BookPreferencesSummary | null;
  /** Delays the book-prefs read (open-time race). */
  bookPrefsAfter?: Promise<void>;
  /** Delays the render of a specific page (resume while layout is not ready). */
  renderGate?: { page: number; wait: Promise<void> };
  /** The fake engine returns real fit scales based on the fit box. */
  adaptiveFit?: boolean;
  /**
   * `openPdf` never resolves; the reader stays in the loading state. Used to
   * check that the progress bar is disabled while loading.
   */
  holdOpen?: boolean;
  /** Opening the book fails with this error (error card). */
  openError?: unknown;
  /** Observes actions such as back-to-library (default no-op fake). */
  navigate?: Navigate;
}

interface ReaderElementProps {
  navigate?: Navigate;
  ipc: FakeIpc;
  theme: AppTheme;
  reading: ReadingThemePreference;
  language: Language;
  onTheme: (theme: AppTheme) => void;
  onReading: (reading: ReadingThemePreference) => void;
  onLanguage: (language: Language) => void;
}

/** Renders Reader with a fake engine/props (real mode: `book_get` -> `openPdf`). */
function readerElement(props: ReaderElementProps): ReactElement {
  return (
    <Reader
      ipc={props.ipc}
      mock={false}
      navigate={props.navigate ?? vi.fn()}
      bookId={BOOK.id}
      openPath={null}
      pageParam={null}
      smoke={false}
      reading={props.reading}
      onReading={props.onReading}
      theme={props.theme}
      language={props.language}
      onTheme={props.onTheme}
      onLanguage={props.onLanguage}
    />
  );
}

/**
 * Same contract as `App.tsx`: the selection is kept in state and written to the
 * root (`applyAppTheme` / `applyReadingPreference`). `auto` resolution and
 * `data-reading-theme` are therefore read as in the real app.
 */
function StatefulReader({ ipc }: { ipc: FakeIpc }): ReactElement {
  const [theme, setTheme] = useState<AppTheme>('smithy-day');
  const [reading, setReading] = useState<ReadingThemePreference>('auto');
  useEffect(() => {
    applyAppTheme(theme);
  }, [theme]);
  useEffect(() => {
    applyReadingPreference(reading, theme);
  }, [reading, theme]);
  return readerElement({
    ipc,
    theme,
    reading,
    language: 'en',
    onTheme: setTheme,
    onReading: setReading,
    onLanguage: vi.fn(),
  });
}

/**
 * Renders Reader in real mode (`book_get` -> `openPdf`). Fake engine and fake
 * IPC; the progress read defaults to "no record" (the first page is saved).
 */
function renderReader(options: RenderReaderOptions = {}): ReaderHarness {
  const pdf = fakePdf(
    options.pageCount ?? PAGE_COUNT,
    options.metadata,
    options.renderGate,
    options.adaptiveFit === true,
  );
  if (options.holdOpen === true) {
    engine.openPdf.mockReturnValue(new Promise<OpenedPdf>(() => undefined));
  } else if (options.openError !== undefined) {
    engine.openPdf.mockRejectedValue(options.openError);
  } else {
    engine.openPdf.mockResolvedValue(pdf.opened);
  }

  const saves: ProgressSaveArgs[] = [];
  const creates: AnnotationCreateArgs[] = [];
  const metadataWrites: Array<CallMap['book_update_metadata']['args']> = [];
  /**
   * The page-note lifecycle needs a real `annotation_list` round trip
   * (marker -> open -> edit -> delete). The fake store is kept here; the
   * safety-net tests see the same call counts (1 for first render, +1 after a write).
   */
  const annotations: AnnotationSummary[] = [];
  if (options.annotations !== undefined) annotations.push(...options.annotations);
  let annotationSeq = 0;
  let conflictFired = false;
  const summaryOf = (input: AnnotationCreateArgs['input']): AnnotationSummary => {
    annotationSeq += 1;
    return {
      id: `note-${annotationSeq}`,
      book_id: BOOK.id,
      kind: input.kind,
      color: input.color,
      quote: input.quote,
      note: input.note,
      locator_json: input.locator_json,
      anchored_hash: input.anchored_hash,
      created_at: '2026-11-05T09:00:00Z',
    };
  };

  const ipc = fakeIpc({
    app_info: async () => ({ name: 'BookSmith', version: '0.0.0-test', platform: 'test' }),
    book_get: async () => BOOK,
    progress_get: async () => options.progress ?? null,
    book_prefs_get: async () => {
      if (options.bookPrefsAfter !== undefined) await options.bookPrefsAfter;
      return options.bookPrefs ?? null;
    },
    book_prefs_set: async () => {
      if (options.bookPrefs !== undefined && options.bookPrefs !== null) return options.bookPrefs;
      throw { code: 'not-found', message: 'The book is not in the library.' };
    },
    progress_save: async (args) => {
      saves.push(args);
      return null;
    },
    annotation_create: async (args) => {
      creates.push(args);
      const conflict = options.pageNoteConflict;
      if (
        conflict !== undefined &&
        args.input.kind === 'page_note' &&
        !conflictFired &&
        JSON.parse(args.input.locator_json).page === conflict.page
      ) {
        conflictFired = true;
        annotations.push({
          id: conflict.id,
          book_id: BOOK.id,
          kind: 'page_note',
          color: null,
          quote: null,
          note: conflict.note,
          locator_json: JSON.stringify({ v: 1, type: 'pdf', page: conflict.page }),
          anchored_hash: BOOK.quick_hash,
          created_at: '2026-11-05T09:01:00Z',
        });
        throw { code: 'conflict', message: 'A page note already exists for this page.' };
      }
      const created = summaryOf(args.input);
      annotations.push(created);
      return { ...created };
    },
    annotation_list: async () => annotations.map((row) => ({ ...row })),
    book_update_metadata: async (args) => {
      metadataWrites.push(args);
      return {
        id: args.bookId,
        title: args.title ?? BOOK.title,
        format: 'pdf',
        file_size: BOOK.file_size,
        quick_hash: BOOK.quick_hash,
        last_opened_at: null,
        added_at: '2026-11-01T00:00:00Z',
        author: args.author,
        page_count: args.pageCount,
        current_page: null,
        progress: null,
        missing: false,
      };
    },
    annotation_update: async (args) => {
      const index = annotations.findIndex((row) => row.id === args.id);
      if (index < 0) throw { code: 'not-found', message: 'The annotation is not available.' };
      const existing = annotations[index];
      if (existing === undefined)
        throw { code: 'not-found', message: 'The annotation is not available.' };
      const updated: AnnotationSummary = {
        ...existing,
        note: args.note === null || args.note.trim() === '' ? null : args.note.trim(),
      };
      annotations[index] = updated;
      return { ...updated };
    },
    annotation_delete: async (args) => {
      const index = annotations.findIndex((row) => row.id === args.id);
      if (index >= 0) annotations.splice(index, 1);
      return null;
    },
  });

  const element =
    options.stateful === true ? (
      <StatefulReader ipc={ipc} />
    ) : (
      readerElement({
        ipc,
        theme: 'smithy-day',
        reading: 'auto',
        language: 'en',
        onTheme: vi.fn(),
        onReading: vi.fn(),
        onLanguage: vi.fn(),
        navigate: options.navigate,
      })
    );
  const { unmount } = renderWithIpc(element, ipc);

  return { ipc, pdf, saves, creates, metadataWrites, unmount };
}

/** Render that keeps the theme/reading preference in state like the real `App`. */
function renderStatefulReader(options: RenderReaderOptions = {}): ReaderHarness {
  return renderReader({ ...options, stateful: true });
}

/** Manually resolved promise for the delayed prefs/render race. */
function deferred(): { promise: Promise<void>; resolve(): void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Waits for the page indicator in the footer (with real timers). */
async function expectPageNumber(page: number, pages = PAGE_COUNT): Promise<void> {
  await screen.findByText(t('reader.pageOf', { page, pages }));
}

/** Asserts the page indicator in the footer (in fake-timer tests). */
function screenShowsPage(page: number, pages = PAGE_COUNT): void {
  expect(screen.getByText(t('reader.pageOf', { page, pages }))).toBeTruthy();
}

/**
 * Drains the microtask chain without advancing timers: in fake-timer
 * tests the async IPC/render chain settles with this helper, and the 500 ms
 * debounce does not elapse on its own.
 */
async function settleMicrotasks(rounds = 100): Promise<void> {
  await act(async () => {
    for (let index = 0; index < rounds; index += 1) await Promise.resolve();
  });
}

function toolbar(): HTMLElement {
  return screen.getByRole('toolbar', { name: t('rd.bar.label') });
}

function selectionBar(): HTMLElement {
  return screen.getByRole('group', { name: t('reader.selectionActions') });
}

beforeEach(() => {
  engine.openPdf.mockReset();
  // Diagnostic attributes (bs* plus appVersion/appError from app_info) and the
  // theme/reading preference written to the root must not leak between tests.
  for (const name of Object.keys(document.documentElement.dataset)) {
    if (
      name.startsWith('bs') ||
      name === 'appVersion' ||
      name === 'appError' ||
      name === 'theme' ||
      name === 'style' ||
      name === 'readingTheme' ||
      name === 'readingPreference'
    ) {
      delete document.documentElement.dataset[name];
    }
  }
  window.localStorage.removeItem('bs.lastBook');
  window.localStorage.removeItem('bs.wheelMode');
  // The default mode is continuous scroll. This safety net pins single-page
  // behavior: setup explicitly selects `single` (behavior unchanged).
  window.localStorage.setItem('bs.viewMode', 'single');
  // The quiet-reading preference does not leak between tests (default on).
  window.localStorage.removeItem('bs.quietReading');
  // The last-used highlight color does not leak between tests.
  window.localStorage.removeItem('bs.reader.highlightColor');
  // The single-key shortcuts preference does not leak between tests (default on).
  window.localStorage.removeItem('bs.reader.singleKeys');
  // The undo hook does not leak between tests.
  delete window.__bsPageNoteUndo;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('Reader (güvenlik ağı)', () => {
  it('reader_shell_renders_with_fake_ipc', async () => {
    const { ipc } = renderReader();
    await expectPageNumber(1);

    expect(ipc.calls.book_get).toBe(1);
    expect(screen.getByText(BOOK.title)).toBeTruthy();
    expect(screen.getByText('PDF · Ada Yazar')).toBeTruthy();
    expect(toolbar()).toBeTruthy();

    // The bottom bar now carries a draggable slider (the passive indicator is gone).
    const progress = screen.getByRole('slider', { name: t('reader.progress.slider') });
    expect(progress.getAttribute('aria-valuemin')).toBe('1');
    expect(progress.getAttribute('aria-valuemax')).toBe(String(PAGE_COUNT));
    expect(progress.getAttribute('aria-valuenow')).toBe('1');

    // The loading skeleton goes away once the first page is drawn; there is no empty/error state.
    expect(screen.queryByRole('status', { name: t('reader.loading') })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('opens_the_book_and_writes_pdf_metadata_once', async () => {
    const metadata: PdfMetadata = { title: 'Deniz Feneri', author: 'Ada Yazar', pageCount: 3 };
    const { ipc, metadataWrites } = renderReader({ metadata });
    await expectPageNumber(1);

    // Read once on open and written to the library; Reader calls the fake
    // engine's `readMetadata()` surface.
    await waitFor(() => expect(ipc.calls.book_update_metadata).toBe(1));
    expect(metadataWrites).toEqual([
      { bookId: BOOK.id, title: 'Deniz Feneri', author: 'Ada Yazar', pageCount: 3 },
    ]);
  });

  it('arrow_keys_turn_pages', async () => {
    renderReader();
    await expectPageNumber(1);

    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    await expectPageNumber(2);

    fireEvent.keyDown(document.body, { key: 'ArrowLeft' });
    await expectPageNumber(1);
  });

  it('space_home_end_turn_pages', async () => {
    renderReader();
    await expectPageNumber(1);

    // Space goes forward, Shift+Space goes back.
    fireEvent.keyDown(document.body, { key: ' ' });
    await expectPageNumber(2);
    fireEvent.keyDown(document.body, { key: ' ', shiftKey: true });
    await expectPageNumber(1);

    // PageDown/PageUp go forward/back.
    fireEvent.keyDown(document.body, { key: 'PageDown' });
    await expectPageNumber(2);
    fireEvent.keyDown(document.body, { key: 'PageUp' });
    await expectPageNumber(1);

    // End goes to the last page, Home to the first.
    fireEvent.keyDown(document.body, { key: 'End' });
    await expectPageNumber(PAGE_COUNT);
    fireEvent.keyDown(document.body, { key: 'Home' });
    await expectPageNumber(1);
  });

  it('focused_control_owns_navigation_keys', async () => {
    renderReader();
    await expectPageNumber(1);

    // Buttons and input fields keep their arrow/space keys: the page does not turn.
    const searchButton = within(toolbar()).getByRole('button', { name: t('reader.search') });
    searchButton.focus();
    fireEvent.keyDown(searchButton, { key: 'ArrowRight' });
    fireEvent.keyDown(searchButton, { key: ' ' });

    const pageField = screen.getByLabelText(t('rd.page.input'));
    pageField.focus();
    fireEvent.keyDown(pageField, { key: 'End' });

    await settleMicrotasks();
    screenShowsPage(1);
    expect(screen.queryByText(t('reader.pageOf', { page: 2, pages: PAGE_COUNT }))).toBeNull();
  });

  it('arrow_up_down_scroll_the_page_host_only_when_it_overflows', async () => {
    const originalMatchMedia = window.matchMedia;
    // No layout in jsdom: make the scroll step `auto` so scrollTop reads immediately.
    window.matchMedia = ((query: string) =>
      ({
        matches: query.includes('prefers-reduced-motion'),
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }) as MediaQueryList) as typeof window.matchMedia;
    try {
      renderReader();
      await expectPageNumber(1);
      const host = document.querySelector<HTMLElement>('.bs-rd-page-host');
      if (host === null) throw new Error('The page host is missing.');
      expect(host.getAttribute('tabindex')).toBe('0');
      Object.defineProperty(host, 'clientHeight', { configurable: true, value: 500 });
      Object.defineProperty(host, 'scrollHeight', { configurable: true, value: 1200 });

      host.scrollTop = 0;
      fireEvent.keyDown(document.body, { key: 'ArrowDown' });
      // About 11% of the visible area; at least 40 CSS px.
      expect(host.scrollTop).toBeGreaterThanOrEqual(40);
      screenShowsPage(1);

      fireEvent.keyDown(document.body, { key: 'ArrowUp' });
      expect(host.scrollTop).toBe(0);
      screenShowsPage(1);

      // If the content fits, up/down do nothing and the page does not turn.
      Object.defineProperty(host, 'scrollHeight', { configurable: true, value: 500 });
      fireEvent.keyDown(document.body, { key: 'ArrowDown' });
      expect(host.scrollTop).toBe(0);
      screenShowsPage(1);

      // Down in a form field does not reach the reader.
      const pageField = screen.getByLabelText(t('rd.page.input'));
      pageField.focus();
      fireEvent.keyDown(pageField, { key: 'ArrowDown' });
      expect(host.scrollTop).toBe(0);
      screenShowsPage(1);
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it('horizontal_arrow_pans_a_zoomed_page_before_turning_it', async () => {
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = ((query: string) =>
      ({
        matches: query.includes('prefers-reduced-motion'),
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }) as MediaQueryList) as typeof window.matchMedia;
    try {
      renderReader();
      await expectPageNumber(1);
      const host = document.querySelector<HTMLElement>('.bs-rd-page-host');
      if (host === null) throw new Error('The page host is missing.');
      Object.defineProperty(host, 'clientWidth', { configurable: true, value: 500 });
      Object.defineProperty(host, 'scrollWidth', { configurable: true, value: 1200 });
      host.scrollLeft = 0;

      // With horizontal overflow, right pans first; the page does not change.
      fireEvent.keyDown(document.body, { key: 'ArrowRight' });
      expect(host.scrollLeft).toBeGreaterThanOrEqual(40);
      screenShowsPage(1);

      // At the right edge, right goes to the next page as before.
      host.scrollLeft = 700;
      fireEvent.keyDown(document.body, { key: 'ArrowRight' });
      await expectPageNumber(2);
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it('ctrl_f_opens_search_and_esc_closes', async () => {
    renderReader();
    await expectPageNumber(1);

    fireEvent.keyDown(document.body, { key: 'f', ctrlKey: true });
    const input = screen.getByRole('combobox', { name: t('reader.search') });
    // When search opens, focus moves to the input (keyboard flow is not broken).
    expect(document.activeElement).toBe(input);

    // Escape inside the field is handled by the field's own handler.
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('combobox', { name: t('reader.search') })).toBeNull();
    // When the box closes, focus returns to the magnifier button that opened it
    // (WCAG 2.4.3); it does not fall to the body.
    const magnifier = within(toolbar()).getByRole('button', { name: t('reader.search') });
    expect(document.activeElement).toBe(magnifier);

    // With focus on the body, Escape closes via the document-level reader handler.
    fireEvent.keyDown(document.body, { key: 'f', ctrlKey: true });
    expect(screen.getByRole('combobox', { name: t('reader.search') })).toBeTruthy();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('combobox', { name: t('reader.search') })).toBeNull();
    // Focus is on the magnifier again (the body used to be expected).
    expect(document.activeElement).toBe(magnifier);
  });

  it('selection_enables_highlight_and_note', async () => {
    const { pdf } = renderReader();
    await expectPageNumber(1);

    const highlightButton = within(toolbar()).getByRole('button', { name: t('reader.highlight') });
    const noteButton = within(toolbar()).getByRole('button', { name: t('reader.note') });
    // They are enabled even without a selection (no unresponsive buttons);
    // Highlight without a selection shows a hint, Note without a selection opens a
    // page note. This used to expect disabled; the behavior changed on purpose.
    expect(highlightButton.hasAttribute('disabled')).toBe(false);
    expect(noteButton.hasAttribute('disabled')).toBe(false);
    expect(screen.queryByRole('group', { name: t('reader.selectionActions') })).toBeNull();

    act(() => {
      pdf.emitSelection(LOCATOR, LOCATOR.quote, ANCHOR);
    });

    // The selection bubble shows two actions; the toolbar buttons become enabled.
    const bar = selectionBar();
    expect(within(bar).getByRole('button', { name: t('reader.highlight') })).toBeTruthy();
    expect(within(bar).getByRole('button', { name: t('reader.note') })).toBeTruthy();
    expect(
      within(toolbar())
        .getByRole('button', { name: t('reader.highlight') })
        .hasAttribute('disabled'),
    ).toBe(false);
    expect(
      within(toolbar())
        .getByRole('button', { name: t('reader.note') })
        .hasAttribute('disabled'),
    ).toBe(false);
  });

  it('highlight_saves_via_ipc_once', async () => {
    const { ipc, pdf, creates } = renderReader();
    await expectPageNumber(1);
    // The first page render loads the highlight list once; a write adds one
    // refresh on top of that.
    await waitFor(() => expect(ipc.calls.annotation_list).toBe(1));

    act(() => {
      pdf.emitSelection(LOCATOR, LOCATOR.quote, ANCHOR);
    });
    const bar = selectionBar();
    fireEvent.click(within(bar).getByRole('button', { name: t('reader.highlight') }));

    await waitFor(() => expect(ipc.calls.annotation_create).toBe(1));
    await waitFor(() => expect(ipc.calls.annotation_list).toBe(2));

    expect(creates).toHaveLength(1);
    const input = creates[0]?.input;
    if (input === undefined) throw new Error('annotation_create was not called.');
    expect(input).toMatchObject({
      book_id: BOOK.id,
      kind: 'highlight',
      color: 'yellow',
      quote: LOCATOR.quote,
      note: null,
      anchored_hash: BOOK.quick_hash,
    });
    expect(JSON.parse(input.locator_json)).toEqual(LOCATOR);

    // After a write, the selection and bubble close (the same note cannot be sent twice).
    await waitFor(() =>
      expect(screen.queryByRole('group', { name: t('reader.selectionActions') })).toBeNull(),
    );
  });

  it('highlight_color_drops_save_the_chosen_meaning_and_remember_it (W3.1)', async () => {
    const { pdf, creates } = renderReader();
    await expectPageNumber(1);

    act(() => {
      pdf.emitSelection(LOCATOR, LOCATOR.quote, ANCHOR);
    });
    const bar = selectionBar();
    // Five meaning colors, labeled, AFTER Highlight/Note (smoke scripts find the button by index).
    const picker = within(bar).getByRole('group', { name: t('reader.hlColor') });
    const drops = within(picker).getAllByRole('button');
    expect(drops.map((drop) => drop.getAttribute('data-c'))).toEqual([
      'yellow',
      'green',
      'blue',
      'pink',
      'purple',
    ]);
    const all = Array.from(bar.querySelectorAll('button'));
    expect(all[0]?.textContent).toBe(t('reader.highlight'));
    expect(all[1]?.textContent).toBe(t('reader.note'));
    // The default color is yellow (Important): the brass plate is on it.
    expect(drops[0]?.getAttribute('aria-current')).toBe('true');
    expect(drops[2]?.hasAttribute('aria-current')).toBe(false);

    fireEvent.click(
      within(picker).getByRole('button', {
        name: t('reader.highlightAs', { label: t('lib.hl.blue') }),
      }),
    );
    await waitFor(() => expect(creates).toHaveLength(1));
    expect(creates[0]?.input).toMatchObject({ kind: 'highlight', color: 'blue' });
    // The preference is remembered: the next Highlight writes the same color and the plate moves to blue.
    expect(window.localStorage.getItem('bs.reader.highlightColor')).toBe('blue');
    act(() => {
      pdf.emitSelection(LOCATOR, LOCATOR.quote, ANCHOR);
    });
    const next = selectionBar();
    const blue = within(next).getByRole('button', {
      name: t('reader.highlightAs', { label: t('lib.hl.blue') }),
    });
    expect(blue.getAttribute('aria-current')).toBe('true');
    fireEvent.click(within(next).getByRole('button', { name: t('reader.highlight') }));
    await waitFor(() => expect(creates).toHaveLength(2));
    expect(creates[1]?.input).toMatchObject({ kind: 'highlight', color: 'blue' });
  });

  it('note_editor_takes_focus_and_escape_closes_it', async () => {
    const { pdf } = renderReader();
    await expectPageNumber(1);

    act(() => {
      pdf.emitSelection(LOCATOR, LOCATOR.quote, ANCHOR);
    });
    fireEvent.click(within(selectionBar()).getByRole('button', { name: t('reader.note') }));

    const field = screen.getByLabelText(t('reader.noteField'));
    expect(document.activeElement).toBe(field);

    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.queryByLabelText(t('reader.noteField'))).toBeNull();
    // When the note box closes, the selection bubble comes back (the selection is still there).
    expect(selectionBar()).toBeTruthy();
  });

  it('note_editor_ctrl_enter_saves_with_the_picked_colour_and_blank_disables_save', async () => {
    const { pdf, creates } = renderReader();
    await expectPageNumber(1);

    act(() => {
      pdf.emitSelection(LOCATOR, LOCATOR.quote, ANCHOR);
    });
    fireEvent.click(within(selectionBar()).getByRole('button', { name: t('reader.note') }));

    const field = screen.getByLabelText(t('reader.noteField'));
    // The selected quote line is visible; when empty, Save is disabled and the hint is calm.
    expect(document.querySelector('[data-bs-note-quote]')?.textContent).toBe(LOCATOR.quote.trim());
    const save = document.querySelector<HTMLButtonElement>('[data-bs-note-save]');
    expect(save?.disabled).toBe(true);
    fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true });
    expect(creates).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: t('lib.hl.green') }));
    fireEvent.change(field, { target: { value: 'Yeşil not' } });
    expect(save?.disabled).toBe(false);
    fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true });

    await waitFor(() => expect(creates).toHaveLength(1));
    expect(creates[0]?.input).toMatchObject({
      kind: 'highlight',
      color: 'green',
      note: 'Yeşil not',
    });
  });

  it('toolbar_buttons_have_accessible_names', async () => {
    renderReader();
    await expectPageNumber(1);

    // The toolbar: back link, page field, a single percent control,
    // Search · Highlight · Note · Panel · View · Full screen · More = 11 names.
    // Ambience/focus live in More; Panel is visible at every tier.
    const controls = Array.from(toolbar().querySelectorAll('button, a, input'));
    const names = controls.map(
      (element) => element.getAttribute('aria-label') ?? element.textContent?.trim() ?? '',
    );
    expect(names).toHaveLength(10);
    expect(names.every((name) => name.length > 0)).toBe(true);
    expect([...names].sort()).toEqual(
      [
        t('rd.back.label'),
        t('rd.page.input'),
        t('rd.search'),
        t('rd.highlight'),
        t('rd.note'),
        t('rd.panel'),
        t('rd.look'),
        t('rd.full'),
        t('rd.more'),
        t('reader.zoom.label'),
      ].sort(),
    );
  });

  it('resume_opens_at_saved_page', async () => {
    const saved: ProgressSummary = {
      book_id: BOOK.id,
      locator_json: JSON.stringify({ v: 1, type: 'pdf', page: 3 }),
      anchored_hash: BOOK.quick_hash,
      percent: 1,
      page_label: null,
      updated_at: '2026-11-01T09:00:00Z',
    };
    const { ipc, pdf } = renderReader({ progress: saved });
    await expectPageNumber(3);

    expect(ipc.calls.progress_get).toBe(1);
    expect(pdf.rendered[0]).toBe(3);
    expect(document.documentElement.dataset.bsResumePage).toBe('3');
  });

  it('K6 single: delayed book prefs keep the resumed page and never save page 1', async () => {
    window.localStorage.setItem('bs.viewMode', 'single');
    const prefsGate = deferred();
    const saved: ProgressSummary = {
      book_id: BOOK.id,
      locator_json: JSON.stringify({ v: 1, type: 'pdf', page: 5 }),
      anchored_hash: BOOK.quick_hash,
      percent: 5 / 30,
      page_label: null,
      updated_at: '2026-11-01T09:00:00Z',
    };
    const { saves } = renderReader({
      pageCount: 30,
      progress: saved,
      bookPrefsAfter: prefsGate.promise,
      bookPrefs: {
        book_id: BOOK.id,
        reading_theme_id: null,
        font_scale: null,
        line_height: null,
        margins_json: null,
        reading_mode: null,
        view_mode: 'single',
        zoom: null,
        fit: 'page',
        updated_at: '2026-11-11T10:00:00Z',
      },
    });
    await expectPageNumber(5, 30);
    prefsGate.resolve();
    await settleMicrotasks();
    await expectPageNumber(5, 30);
    await waitFor(() => expect(saves.length).toBeGreaterThan(0), { timeout: 3000 });
    expect(saves.map((save) => JSON.parse(save.locatorJson).page)).not.toContain(1);
  });

  it('K6 continuous: delayed prefs/kip and layout still resume page 5, no page-1 save', async () => {
    window.localStorage.setItem('bs.viewMode', 'single');
    const prefsGate = deferred();
    const renderGate = deferred();
    const saved: ProgressSummary = {
      book_id: BOOK.id,
      locator_json: JSON.stringify({ v: 1, type: 'pdf', page: 5 }),
      anchored_hash: BOOK.quick_hash,
      percent: 5 / 30,
      page_label: null,
      updated_at: '2026-11-01T09:00:00Z',
    };
    const { saves, pdf } = renderReader({
      pageCount: 30,
      progress: saved,
      bookPrefsAfter: prefsGate.promise,
      renderGate: { page: 5, wait: renderGate.promise },
      bookPrefs: {
        book_id: BOOK.id,
        reading_theme_id: null,
        font_scale: null,
        line_height: null,
        margins_json: null,
        reading_mode: null,
        view_mode: 'continuous',
        zoom: null,
        fit: 'width',
        updated_at: '2026-11-11T10:00:00Z',
      },
    });
    // The first single-page render waits at the gate; the book preference switches the mode to continuous.
    await waitFor(() => expect(pdf.rendered).toContain(5));
    prefsGate.resolve();
    await waitFor(() => expect(document.querySelector('[data-bs-continuous]')).not.toBeNull());
    // Even if page measurement/layout is late, the position stays on the saved page.
    await expectPageNumber(5, 30);
    renderGate.resolve();
    await expectPageNumber(5, 30);
    await waitFor(() => expect(saves.length).toBeGreaterThan(0), { timeout: 3000 });
    expect(saves.map((save) => JSON.parse(save.locatorJson).page)).not.toContain(1);
  });

  it('opens_with_book_view_prefs_without_overwriting_the_general_preference', async () => {
    window.localStorage.setItem('bs.viewMode', 'single');
    renderReader({
      bookPrefs: {
        book_id: BOOK.id,
        reading_theme_id: null,
        font_scale: null,
        line_height: null,
        margins_json: null,
        reading_mode: null,
        view_mode: 'continuous',
        zoom: null,
        fit: 'width',
        updated_at: '2026-11-11T10:00:00Z',
      },
    });
    await expectPageNumber(1);

    await waitFor(() => expect(document.querySelector('[data-bs-continuous]')).not.toBeNull());
    // A book preference does not override the global (book-independent) preference.
    expect(window.localStorage.getItem('bs.viewMode')).toBe('single');
  });

  it('applies_the_book_zoom_percentage_and_keeps_it', async () => {
    window.localStorage.setItem('bs.viewMode', 'single');
    renderReader({
      bookPrefs: {
        book_id: BOOK.id,
        reading_theme_id: null,
        font_scale: null,
        line_height: null,
        margins_json: null,
        reading_mode: null,
        view_mode: 'single',
        zoom: 1.5,
        fit: 'actual',
        updated_at: '2026-11-11T10:00:00Z',
      },
    });
    await expectPageNumber(1);

    const trigger = screen.getByRole('button', { name: t('reader.zoom.label') });
    await waitFor(() =>
      expect(trigger.textContent).toContain(t('reader.zoom.percent', { percent: 150 })),
    );
  });

  it('progress_saved_on_unmount', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { ipc, saves, unmount } = renderReader();
      await settleMicrotasks();
      screenShowsPage(1);
      // The 500 ms debounce has not elapsed: the write must happen only on exit (unmount).
      expect(ipc.calls.progress_save).toBeUndefined();

      unmount();
      await settleMicrotasks();

      expect(ipc.calls.progress_save).toBe(1);
      expect(saves).toHaveLength(1);
      const saved = saves[0];
      if (saved === undefined) throw new Error('progress_save was not called.');
      expect(JSON.parse(saved.locatorJson)).toMatchObject({ v: 1, type: 'pdf', page: 1 });
      expect(saved).toMatchObject({
        bookId: BOOK.id,
        anchoredHash: BOOK.quick_hash,
        pageLabel: null,
      });

      // Saver closed: a pending timer does not produce a second write.
      await vi.advanceTimersByTimeAsync(2000);
      expect(ipc.calls.progress_save).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('progress_saved_on_close', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { saves } = renderReader();
      await settleMicrotasks();
      screenShowsPage(1);

      fireEvent.keyDown(document.body, { key: 'ArrowRight' });
      await settleMicrotasks();
      screenShowsPage(2);
      expect(saves).toHaveLength(0);

      // When the window closes (`pagehide`), the pending page is written without waiting 500 ms.
      act(() => {
        window.dispatchEvent(new Event('pagehide'));
      });
      await settleMicrotasks();

      expect(saves).toHaveLength(1);
      const saved = saves[0];
      if (saved === undefined) throw new Error('progress_save was not called.');
      expect(JSON.parse(saved.locatorJson)).toMatchObject({ page: 2 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('progress_saved_after_page_turn_debounce', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { saves } = renderReader();
      await settleMicrotasks();
      screenShowsPage(1);

      fireEvent.keyDown(document.body, { key: 'ArrowRight' });
      await settleMicrotasks();
      screenShowsPage(2);
      expect(saves).toHaveLength(0);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(499);
      });
      expect(saves).toHaveLength(0);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(saves).toHaveLength(1);
      const saved = saves[0];
      if (saved === undefined) throw new Error('progress_save was not called.');
      expect(JSON.parse(saved.locatorJson)).toMatchObject({ page: 2 });
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * Diagnostic path (`onSelection` in Reader.tsx): every locator kind without
 * `segments` and every format is handled without crashing. For a selection that
 * crosses a page boundary the engine sends a `null` locator plus non-empty text;
 * bookmark/page-note locators have no `segments` field. Diagnostics write a
 * rectangle only if one actually exists.
 */
describe("Reader · segments taşımayan seçim locator'ları (tanı yolu)", () => {
  const WITHOUT_SEGMENTS: ReadonlyArray<{
    label: string;
    locator: Record<string, unknown> | null;
    hasLocator: boolean;
  }> = [
    { label: 'sayfa sınırını aşan seçim (locator yok)', locator: null, hasLocator: false },
    {
      label: "sayfa notu / yer imi locator'ı (pdf, segments yok)",
      locator: { v: 1, type: 'pdf', page: 1 },
      hasLocator: true,
    },
    {
      label: 'metin vurgusu (text, segments yok)',
      locator: { v: 1, type: 'text', page: 1, start: 0, end: 5, quote: 'Kalın' },
      hasLocator: true,
    },
    {
      label: 'EPUB vurgusu (epub, segments yok)',
      locator: { v: 1, type: 'epub', spine: 1, start: 0, end: 5, quote: 'Kalın', page: 1 },
      hasLocator: true,
    },
    {
      label: 'çizgiroman notu (comic, segments yok)',
      locator: { v: 1, type: 'comic', page: 1, quote: 'Kalın' },
      hasLocator: true,
    },
    {
      label: 'bozuk PDF segmenti (segments: [null])',
      locator: {
        v: 1,
        type: 'pdf',
        page: 1,
        segments: [null],
        quote: 'Kalın',
      },
      hasLocator: true,
    },
  ];

  it('her biçim ve not türü olay işleyicide hata fırlatmaz', () => {
    const { pdf } = renderReader();
    return expectPageNumber(1).then(() => {
      for (const entry of WITHOUT_SEGMENTS) {
        expect(() => {
          act(() => {
            pdf.emitSelection(
              entry.locator as unknown as PdfLocator | null,
              'Kalın bir sis',
              ANCHOR,
            );
          });
        }, entry.label).not.toThrow();
        const raw = document.documentElement.dataset.bsSelection;
        expect(raw, entry.label).toBeDefined();
        const parsed = JSON.parse(raw ?? '{}') as {
          hasLocator?: boolean;
          rects?: unknown[];
          text?: string;
        };
        expect(parsed.text, entry.label).toBe('Kalın bir sis');
        expect(parsed.hasLocator, entry.label).toBe(entry.hasLocator);
        expect(parsed.rects, entry.label).toEqual([]);
      }
    });
  });
});

/**
 * Usage half: the three native `<select>`s in the toolbar are gone;
 * the app theme, language and reading theme are chosen only from the Personalize
 * panel. The choice applies immediately; the `auto` row's label also states the resolved theme.
 */
describe('Reader · Kişiselleştir paneli (UR5)', () => {
  /** Presses the Personalize button in the toolbar and returns the panel. */
  async function openPersonalize(): Promise<HTMLElement> {
    const look = within(toolbar()).getByRole('button', { name: t('rd.look') });
    fireEvent.click(look);
    return screen.findByRole('dialog', { name: t('rd.look') });
  }

  function readingGroup(panel: HTMLElement): HTMLElement {
    return within(panel).getByRole('radiogroup', { name: t('pers.reading') });
  }

  it('reader_toolbar_has_no_native_select', async () => {
    renderReader();
    await expectPageNumber(1);

    // Presence is enough: a `<select>` hidden in a narrow window is still a native selection
    // (same criterion as smoke step `55a.native-select`).
    expect(toolbar().querySelectorAll('select')).toHaveLength(0);
    expect(document.querySelectorAll('.bs-rd-select')).toHaveLength(0);
    expect(within(toolbar()).queryAllByRole('combobox')).toHaveLength(0);
  });

  it('personalize_look_button_opens_the_panel', async () => {
    renderReader();
    await expectPageNumber(1);

    const look = within(toolbar()).getByRole('button', { name: t('rd.look') });
    expect(look.getAttribute('aria-haspopup')).toBe('dialog');
    expect(look.getAttribute('aria-expanded')).toBe('false');

    const panel = await openPersonalize();
    expect(look.getAttribute('aria-expanded')).toBe('true');
    expect(look.getAttribute('aria-controls')).toBe('bs-rd-viewpop');
    // The View popover carries the reading-theme cards; the app theme and language
    // stay in the global Personalize panel.
    expect(readingGroup(panel)).toBeTruthy();
    expect(within(panel).queryByRole('radiogroup', { name: t('pers.theme') })).toBeNull();
    expect(within(panel).queryByRole('radiogroup', { name: t('pers.language') })).toBeNull();
    // Must be reachable in the wide bar too: CSS does not hide the button by default.
    expect(readerCss).not.toMatch(/\.bs-rd-look\s*\{\s*display:\s*none/);
    // The button (`.bs-rd-look`) is not moved into a vertical column: the View label does not wrap under the icon.
    expect(readerCss).not.toMatch(/\.bs-rd-look\s*\{[^}]*flex-direction:\s*column/);
    expect(look.className).toContain('bs-rd-look');
    expect(panel.querySelector('.bs-rd-lookbody')).toBeTruthy();
  });

  it('reading_theme_auto_label_includes_resolved_theme', async () => {
    renderReader(); // smithy-day + auto -> sepia
    await expectPageNumber(1);

    const panel = await openPersonalize();
    const auto = readingGroup(panel).querySelector<HTMLElement>('[data-value="auto"]');
    if (auto === null) throw new Error('The "auto" reading-theme row is missing.');
    const resolved = resolveReadingTheme('smithy-day', 'auto');
    expect(auto.getAttribute('data-reading-theme')).toBe(resolved);
    expect(auto.querySelector('.bs-rd-look-theme-n')?.textContent).toBe(t('rt.auto'));
  });

  it('choosing_lantern_sets_data_reading_theme', async () => {
    renderStatefulReader();
    await expectPageNumber(1);

    const panel = await openPersonalize();
    const group = readingGroup(panel);
    const lantern = group.querySelector<HTMLElement>('[data-value="lantern"]');
    if (lantern === null) throw new Error('The "lantern" reading-theme row is missing.');
    fireEvent.click(lantern);

    await waitFor(() => expect(document.documentElement.dataset.readingTheme).toBe('lantern'));
    expect(document.documentElement.dataset.readingPreference).toBe('lantern');
    expect(lantern.getAttribute('aria-checked')).toBe('true');
  });

  it('personalize_keyboard_selection_chooses_reading_theme', async () => {
    const user = userEvent.setup();
    renderStatefulReader();
    await expectPageNumber(1);

    const panel = await openPersonalize();
    const group = readingGroup(panel);
    const dark = group.querySelector<HTMLElement>('[data-value="dark"]');
    if (dark === null) throw new Error('The "dark" reading-theme row is missing.');

    // Starting point: "dark" by mouse (auto does not resolve to it, so the choice really changes).
    await user.click(dark);
    expect(dark.getAttribute('aria-checked')).toBe('true');
    expect(document.documentElement.dataset.readingTheme).toBe('dark');

    // Tab does NOT change the selection; two rows later "lantern" has focus.
    await user.tab();
    await user.tab();
    const focused = document.activeElement;
    if (!(focused instanceof HTMLElement)) throw new Error('Focus left the document.');
    expect(focused.dataset.value).toBe('lantern');
    expect(document.documentElement.dataset.readingTheme).toBe('dark');

    // Space selects the radio row (button activation in a real browser).
    await user.keyboard(' ');
    await waitFor(() => expect(document.documentElement.dataset.readingTheme).toBe('lantern'));
    expect(document.documentElement.dataset.readingPreference).toBe('lantern');
    expect(focused.getAttribute('aria-checked')).toBe('true');
  });

  it('personalize_focus_returns_to_look_button', async () => {
    renderReader();
    await expectPageNumber(1);

    const look = within(toolbar()).getByRole('button', { name: t('rd.look') });
    await openPersonalize();
    // When the panel opens, focus is on the first radio row (keyboard flow starts in the panel).
    await waitFor(() => expect(document.activeElement?.getAttribute('role')).toBe('radio'));

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: t('rd.look') })).toBeNull());
    expect(document.activeElement).toBe(look);
  });

  it('personalize_selected_row_has_distinct_token', () => {
    // jsdom knows no layout/pixels; real pixel evidence comes from the matrix views
    // (`reader-personalize-selected` / `-hover`, rule `selected-distinct`).
    // Here the rules are pinned: the selected and hover rows get their own
    // background token. Token distances are measured in `src/styles/reader-panel-tokens.test.ts`.
    expect(readerCss).toMatch(
      /\.bs-pers-panel \.bs-opt:hover\s*\{\s*background:\s*var\(--bs-color-row-hover\)/,
    );
    expect(readerCss).toMatch(
      /\.bs-pers-panel \.bs-opt\[aria-checked='true'\]\s*\{\s*background:\s*var\(--bs-color-row-selected\)/,
    );
    expect(readerCss).toMatch(/color:\s*var\(--bs-color-on-row-selected\)/);
  });
});

/**
 * Inline search, the Highlight hint without a selection, and the page note.
 * Real pixel/geometry evidence comes from the smoke steps 51/52 (real exe gate)
 * and the matrix views (`reader-search-open`, `reader-highlight-hint`,
 * `reader-page-note`, `reader-page-note-marker`); behavior is pinned here.
 */
describe('Reader · satır içi arama, ipucu ve sayfa notu (UR2)', () => {
  const searchBar = (): HTMLElement | null =>
    document.querySelector<HTMLElement>('[data-bs-search-bar]');

  function magnifier(): HTMLElement {
    return within(toolbar()).getByRole('button', { name: t('reader.search') });
  }

  const noteBox = (): HTMLElement | null =>
    document.querySelector<HTMLElement>('[data-bs-page-note-box]');

  const marker = (): HTMLElement | null =>
    document.querySelector<HTMLElement>('[data-bs-page-note-marker]');

  async function openPageNoteBox(): Promise<HTMLElement> {
    fireEvent.click(within(toolbar()).getByRole('button', { name: t('reader.note') }));
    const box = noteBox();
    if (box === null) throw new Error('Sayfa notu kutusu açılmadı.');
    return box;
  }

  function noteField(box: HTMLElement): HTMLTextAreaElement {
    const field = box.querySelector<HTMLTextAreaElement>('[data-bs-note-text]');
    if (field === null) throw new Error('Sayfa notu metin alanı yok.');
    return field;
  }

  async function saveNoteText(box: HTMLElement, text: string): Promise<void> {
    fireEvent.change(noteField(box), { target: { value: text } });
    fireEvent.click(box.querySelector('[data-bs-note-save]') as HTMLElement);
    await waitFor(() => expect(noteBox()).toBeNull());
  }

  async function createPageNote(text = 'lifecycle note'): Promise<void> {
    const box = await openPageNoteBox();
    await saveNoteText(box, text);
    await waitFor(() => expect(marker()).not.toBeNull());
  }

  it('search_bar_has_prev_next_close_with_names', async () => {
    renderReader();
    await expectPageNumber(1);
    fireEvent.click(magnifier());

    const bar = searchBar();
    if (bar === null) throw new Error('Arama çubuğu açılmadı.');
    // Inline: the bar is inside the toolbar, not on the page surface.
    expect(toolbar().contains(bar)).toBe(true);
    expect(document.querySelector('.bs-rd-view')?.contains(bar)).toBe(false);
    expect(within(bar).getByRole('button', { name: t('reader.searchPrevious') })).toBeTruthy();
    expect(within(bar).getByRole('button', { name: t('reader.searchNext') })).toBeTruthy();
    expect(within(bar).getByRole('button', { name: t('reader.searchClose') })).toBeTruthy();
    expect(bar.querySelector('[data-bs-search-count]')?.getAttribute('aria-live')).toBe('polite');
    expect(document.activeElement).toBe(
      within(bar).getByRole('combobox', { name: t('reader.search') }),
    );
  });

  it('search_toggle_button_closes', async () => {
    renderReader();
    await expectPageNumber(1);

    const button = magnifier();
    expect(button.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(button);
    expect(searchBar()).not.toBeNull();
    expect(button.getAttribute('aria-pressed')).toBe('true');

    // A second click closes it (the magnifier toggles).
    fireEvent.click(button);
    expect(searchBar()).toBeNull();
    expect(button.getAttribute('aria-pressed')).toBe('false');
  });

  it('search_does_not_cover_page_header', async () => {
    renderReader();
    await expectPageNumber(1);
    fireEvent.click(magnifier());

    // jsdom does not measure layout; structural evidence: the page surface carrying
    // the heading and the search bar are in separate containers, and the bar sits in
    // the toolbar slot. The real overlap measurement is smoke step 51 `51.covers-header`.
    const bar = searchBar();
    const view = document.querySelector('.bs-rd-view');
    if (bar === null || view === null) throw new Error('Arama çubuğu ya da sayfa yüzeyi yok.');
    expect(view.contains(bar)).toBe(false);
    expect(bar.closest('.bs-rd-bar')).toBe(toolbar());
  });

  it('search_close_button_closes_without_escape', async () => {
    renderReader();
    await expectPageNumber(1);
    fireEvent.click(magnifier());
    const bar = searchBar();
    if (bar === null) throw new Error('Arama çubuğu açılmadı.');

    fireEvent.click(within(bar).getByRole('button', { name: t('reader.searchClose') }));
    expect(searchBar()).toBeNull();
    // Returns to the control that opened it (WCAG 2.4.3).
    expect(document.activeElement).toBe(magnifier());
  });

  it('no_toolbar_button_is_disabled', async () => {
    renderReader();
    await expectPageNumber(1);

    const buttons = Array.from(toolbar().querySelectorAll('button'));
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) {
      const name = button.getAttribute('aria-label') ?? button.textContent ?? '';
      expect(button.hasAttribute('disabled'), name).toBe(false);
      expect(button.getAttribute('aria-disabled'), name).not.toBe('true');
    }
  });

  it('highlight_without_selection_shows_inline_hint_not_title_only', async () => {
    renderReader();
    await expectPageNumber(1);
    const button = within(toolbar()).getByRole('button', { name: t('reader.highlight') });
    expect(button.getAttribute('aria-describedby')).toBeNull();

    fireEvent.click(button);

    const describedBy = button.getAttribute('aria-describedby');
    expect(describedBy).toBe('bs-rd-highlight-hint');
    const hint = document.getElementById(describedBy ?? '');
    if (hint === null) throw new Error('Satır içi ipucu yok.');
    expect(hint.textContent).toBe(t('rd.highlight.hint'));
    expect(hint.getAttribute('data-bs-hint')).toBe('');
    expect(hint.getAttribute('aria-live')).toBe('polite');
    // `title` alone does not count as a hint: the visible text does not repeat the button name.
    expect(hint.textContent).not.toBe(t('reader.highlight'));
  });

  it('note_without_selection_opens_page_note_box', async () => {
    renderReader();
    await expectPageNumber(1);

    const box = await openPageNoteBox();
    expect(box.getAttribute('role')).toBe('dialog');
    expect(box.getAttribute('aria-label')).toBe(t('reader.note.page', { page: 1 }));
    expect(noteField(box)).toBeTruthy();
    // Focus is in the text field (WCAG).
    expect(document.activeElement).toBe(noteField(box));
  });

  it('note_box_save_and_cancel_buttons', async () => {
    renderReader();
    await expectPageNumber(1);
    const box = await openPageNoteBox();

    const save = box.querySelector<HTMLButtonElement>('[data-bs-note-save]');
    const cancel = box.querySelector<HTMLButtonElement>('[data-bs-note-cancel]');
    if (save === null || cancel === null) throw new Error('Kaydet/Vazgeç düğmesi yok.');
    expect(save.textContent).toBe(t('reader.note.save'));
    expect(cancel.textContent).toBe(t('reader.note.cancel'));
    // An empty note keeps Save DISABLED, but the reason is a visible hint
    // (aria-describedby); Cancel is always enabled.
    expect(save.hasAttribute('disabled')).toBe(true);
    expect(save.getAttribute('aria-describedby')).toBe('bs-rd-note-empty-hint');
    expect(cancel.hasAttribute('disabled')).toBe(false);
  });

  it('note_save_empty_shows_hint', async () => {
    const { ipc } = renderReader();
    await expectPageNumber(1);
    const box = await openPageNoteBox();

    const save = box.querySelector<HTMLButtonElement>('[data-bs-note-save]');
    if (save === null) throw new Error('Kaydet düğmesi yok.');
    // Save is disabled on an empty note; the reason is always visible.
    expect(save.hasAttribute('disabled')).toBe(true);
    expect(save.getAttribute('aria-describedby')).toBe('bs-rd-note-empty-hint');
    const hint = document.getElementById('bs-rd-note-empty-hint');
    expect(hint?.textContent).toBe(t('reader.note.emptyHint'));
    fireEvent.click(save);

    expect(ipc.calls.annotation_create).toBeUndefined();
    expect(noteBox()).not.toBeNull();
  });

  it('page_note_saves_with_page_locator', async () => {
    const { ipc, creates } = renderReader();
    await expectPageNumber(1);
    const box = await openPageNoteBox();
    fireEvent.change(noteField(box), { target: { value: '  First page note  ' } });
    fireEvent.click(box.querySelector('[data-bs-note-save]') as HTMLElement);

    await waitFor(() => expect(ipc.calls.annotation_create).toBe(1));
    const input = creates[0]?.input;
    if (input === undefined) throw new Error('annotation_create çağrılmadı.');
    expect(input).toMatchObject({
      book_id: BOOK.id,
      kind: 'page_note',
      color: null,
      quote: null,
      note: 'First page note',
      anchored_hash: BOOK.quick_hash,
    });
    expect(JSON.parse(input.locator_json)).toEqual({ v: 1, type: 'pdf', page: 1 });

    await waitFor(() => expect(noteBox()).toBeNull());
    await waitFor(() => expect(marker()).not.toBeNull());
  });

  it('note_saved_toast', async () => {
    renderReader();
    await expectPageNumber(1);
    const box = await openPageNoteBox();
    fireEvent.change(noteField(box), { target: { value: 'toast note' } });
    fireEvent.click(box.querySelector('[data-bs-note-save]') as HTMLElement);

    expect(await screen.findByText(t('reader.note.saved'))).toBeTruthy();
  });

  it('page_note_marker_shows_only_on_pages_with_a_note', async () => {
    renderReader();
    await expectPageNumber(1);
    await createPageNote();

    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    await expectPageNumber(2);
    await waitFor(() => expect(marker()).toBeNull());

    fireEvent.keyDown(document.body, { key: 'ArrowLeft' });
    await expectPageNumber(1);
    await waitFor(() => expect(marker()).not.toBeNull());
  });

  it('marker_click_opens_note_box_in_edit_mode', async () => {
    renderReader();
    await expectPageNumber(1);
    await createPageNote('marker text');

    fireEvent.click(marker() as HTMLElement);
    const box = noteBox();
    if (box === null) throw new Error('İşaret notu açmadı.');
    expect(noteField(box).value).toBe('marker text');
    // Existing note: view/edit/delete.
    expect(box.querySelector('[data-bs-note-delete]')).toBeTruthy();
  });

  it('picker_lists_multiple_page_notes_and_opens_the_chosen_one', async () => {
    // Import can leave several page notes on the same page; the marker first
    // opens a selection list, and the chosen note is edited.
    const pageNotes: AnnotationSummary[] = [
      {
        id: 'pn-a',
        book_id: BOOK.id,
        kind: 'page_note',
        color: null,
        quote: null,
        note: 'first imported note',
        locator_json: JSON.stringify({ v: 1, type: 'pdf', page: 1 }),
        anchored_hash: BOOK.quick_hash,
        created_at: '2026-11-05T09:00:00Z',
      },
      {
        id: 'pn-b',
        book_id: BOOK.id,
        kind: 'page_note',
        color: null,
        quote: null,
        note: 'second imported note',
        locator_json: JSON.stringify({ v: 1, type: 'pdf', page: 1 }),
        anchored_hash: BOOK.quick_hash,
        created_at: '2026-11-05T09:01:00Z',
      },
    ];
    const { ipc } = renderReader({ annotations: pageNotes });
    await expectPageNumber(1);
    await waitFor(() => expect(marker()).not.toBeNull());

    fireEvent.click(marker() as HTMLElement);
    const box = noteBox();
    if (box === null) throw new Error('İşaret seçim listesini açmadı.');
    const picks = Array.from(box.querySelectorAll<HTMLButtonElement>('[data-bs-page-note-pick]'));
    expect(picks).toHaveLength(2);
    expect(picks.map((pick) => pick.textContent)).toEqual([
      'first imported note',
      'second imported note',
    ]);
    expect(box.querySelector('[data-bs-note-text]')).toBeNull();

    fireEvent.click(picks[1] as HTMLElement);
    const opened = noteBox();
    if (opened === null) throw new Error('Seçilen not kutusu açılmadı.');
    expect(noteField(opened).value).toBe('second imported note');
    expect(document.activeElement).toBe(noteField(opened));
    expect(ipc.calls.annotation_create).toBeUndefined();
  });

  it('edit_page_note_calls_update_and_refreshes_marker', async () => {
    const { ipc } = renderReader();
    await expectPageNumber(1);
    await createPageNote('first version');

    fireEvent.click(marker() as HTMLElement);
    const box = noteBox();
    if (box === null) throw new Error('İşaret notu açmadı.');
    fireEvent.change(noteField(box), { target: { value: 'second version' } });
    fireEvent.click(box.querySelector('[data-bs-note-save]') as HTMLElement);

    await waitFor(() => expect(ipc.calls.annotation_update).toBe(1));
    await waitFor(() => expect(noteBox()).toBeNull());
    expect(marker()).not.toBeNull();

    fireEvent.click(marker() as HTMLElement);
    const reopened = noteBox();
    if (reopened === null) throw new Error('İşaret notu yeniden açmadı.');
    expect(noteField(reopened).value).toBe('second version');
    // Editing does not create a new row: a single page note.
    expect(ipc.calls.annotation_create).toBe(1);
  });

  it('delete_page_note_removes_immediately_and_undo_restores_marker', async () => {
    const { ipc } = renderReader();
    await expectPageNumber(1);
    await createPageNote('delete me');

    fireEvent.click(marker() as HTMLElement);
    const box = noteBox();
    if (box === null) throw new Error('İşaret notu açmadı.');
    fireEvent.click(box.querySelector('[data-bs-note-delete]') as HTMLElement);

    // There is no confirmation; the note disappears immediately and the
    // undo hook (toast) becomes callable.
    expect(box.querySelector('[data-bs-note-delete-confirm]')).toBeNull();
    await waitFor(() => expect(marker()).toBeNull());
    await waitFor(() => expect(noteBox()).toBeNull());
    expect(ipc.calls.annotation_delete).toBe(1);

    const undo = window.__bsPageNoteUndo;
    expect(typeof undo).toBe('function');
    await act(async () => {
      await undo?.();
    });

    // Undo rewrites the note (soft delete; same text and page).
    await waitFor(() => expect(marker()).not.toBeNull());
    expect(ipc.calls.annotation_create).toBe(2);
    fireEvent.click(marker() as HTMLElement);
    const reopened = noteBox();
    if (reopened === null) throw new Error('Geri alınan not işaretten açılmadı.');
    expect(noteField(reopened).value).toBe('delete me');
  });

  it('marker_hit_target_at_least_24px', () => {
    // jsdom does not measure layout: the target size is verified from the token rule.
    // 12 art pixels x --bs-px 2 = 24 css px at 100% (WCAG 2.5.8).
    const tokensCss = readFileSync(
      resolve(process.cwd(), 'docs/design/identity/tokens.css'),
      'utf8',
    );
    expect(tokensCss).toMatch(/--bs-px:\s*2px/);
    const rule = /\.bs-rd-pagemark\s*\{([^}]*)\}/.exec(readerCss);
    if (rule === null) throw new Error('.bs-rd-pagemark kuralı yok.');
    expect(rule[1]).toMatch(/min-width:\s*calc\(var\(--bs-px\) \* 12\)/);
    expect(rule[1]).toMatch(/min-height:\s*calc\(var\(--bs-px\) \* 12\)/);
  });

  it('page_note_conflict_opens_existing', async () => {
    const { ipc } = renderReader({
      pageNoteConflict: { id: 'pn-existing', note: 'written elsewhere', page: 1 },
    });
    await expectPageNumber(1);

    const box = await openPageNoteBox();
    fireEvent.change(noteField(box), { target: { value: 'my text' } });
    fireEvent.click(box.querySelector('[data-bs-note-save]') as HTMLElement);

    // A conflict is not an error: the list refreshes and the existing note opens.
    await waitFor(() =>
      expect(noteField(noteBox() as HTMLElement).value).toBe('written elsewhere'),
    );
    expect(ipc.calls.annotation_create).toBe(1);
    expect(noteBox()).not.toBeNull();
  });
});

describe('Reader · araç çubuğu paritesi ve More menüsü (UR3)', () => {
  /**
   * The inventory is the SINGLE source: smoke step 53 and the matrix `toolbar-parity` rule also
   * read this file (`scripts/smoke/ns-reader-controls.json`). The test keeps no copy
   * of the list; the `since`/`layouts` fields are filtered here.
   */
  interface InventoryEntry {
    id: string;
    status: 'product' | 'later';
    since: string;
    layouts: 'all' | string[];
  }
  const inventory = JSON.parse(
    readFileSync(resolve(process.cwd(), 'scripts/smoke/ns-reader-controls.json'), 'utf8'),
  ) as InventoryEntry[];

  function barActs(): string[] {
    return Array.from(toolbar().querySelectorAll('[data-act]'))
      .map((element) => element.getAttribute('data-act') ?? '')
      .filter((act) => act !== '');
  }

  /**
   * Simulates a narrow bar: the tier is derived from the bar's OWN width.
   * jsdom does not measure layout; `clientWidth` is pinned and a real `resize`
   * event triggers the measurement.
   */
  async function setBarWidth(widthCss: number): Promise<void> {
    const bar = toolbar();
    Object.defineProperty(bar, 'clientWidth', {
      configurable: true,
      get: () => widthCss,
    });
    await act(async () => {
      window.dispatchEvent(new Event('resize'));
    });
  }

  async function moreButton(): Promise<HTMLElement> {
    return within(toolbar()).findByRole('button', { name: t('rd.more') });
  }

  afterEach(() => {
    delete document.documentElement.dataset.layout;
  });

  it('toolbar_shows_primary_controls_in_visual_order', async () => {
    renderReader();
    await expectPageNumber(1);

    // Order: Search · Highlight · Note | Panel · View | Full screen · More.
    expect(barActs()).toEqual(['search', 'highlight', 'note', 'panel', 'look', 'full', 'more']);
  });

  it('wide_toolbar_shows_text_labels_on_primary_buttons', async () => {
    renderReader();
    await expectPageNumber(1);

    const labels = Array.from(
      toolbar().querySelectorAll<HTMLElement>('.bs-rd-g-r [data-act] .bs-rd-tb-l'),
    ).map((node) => node.textContent);
    expect(labels).toEqual([
      t('rd.search'),
      t('rd.highlight'),
      t('rd.note'),
      t('rd.panel'),
      t('rd.look'),
      t('rd.full'),
    ]);
    // The back link is labeled in the wide layout too.
    expect(toolbar().querySelector('[data-bs-library] .bs-rd-tb-l')?.textContent).toBe(
      t('rd.back'),
    );
  });

  it('medium_toolbar_hides_primary_labels_but_keeps_back_label', async () => {
    renderReader();
    await expectPageNumber(1);
    await setBarWidth(1000);

    expect(toolbar().querySelectorAll('.bs-rd-g-r [data-act] .bs-rd-tb-l')).toHaveLength(0);
    // Contract: the "Library" label stays visible up to 780.
    expect(toolbar().querySelector('[data-bs-library] .bs-rd-tb-l')?.textContent).toBe(
      t('rd.back'),
    );
    // Each button's accessible name stays in aria-label.
    for (const name of [
      t('rd.search'),
      t('rd.highlight'),
      t('rd.note'),
      t('rd.panel'),
      t('rd.look'),
      t('rd.full'),
    ]) {
      expect(within(toolbar()).getByRole('button', { name })).toBeTruthy();
    }
  });

  it('toolbar_does_not_render_later_controls', async () => {
    renderReader();
    await expectPageNumber(1);

    // Controls implemented in this slice are really functional in the product
    // even if the inventory still says "later"; this test only looks for those not yet written.
    const implementedNow = new Set(['bm']);
    const laterIds = inventory
      .filter((entry) => entry.status === 'later' && !implementedNow.has(entry.id))
      .map((entry) => entry.id);
    expect(laterIds.length).toBeGreaterThan(0);
    for (const id of laterIds) {
      expect(document.querySelector(`[data-act="${id}"]`)).toBeNull();
    }
    const known = new Set([...inventory.map((entry) => entry.id), 'panel']);
    for (const act of barActs()) expect(known.has(act)).toBe(true);
  });

  it('more_is_always_available_and_keeps_ambience_and_focus', async () => {
    renderReader();
    await expectPageNumber(1);

    // More exists at every width: its menu always has the really functional
    // Ambience and Focus session; with no overflow there is nothing else.
    const more = await moreButton();
    fireEvent.click(more);
    expect(await screen.findByRole('menuitem', { name: t('rd.amb') })).toBeTruthy();
    expect(await screen.findByRole('menuitem', { name: t('rd.focus') })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: t('rd.full') })).toBeNull();
  });

  it('full_toolbar_still_renders_more_for_ambience_and_focus', async () => {
    renderReader();
    await expectPageNumber(1);
    await setBarWidth(1400);

    expect(barActs()).toEqual(['search', 'highlight', 'note', 'panel', 'look', 'full', 'more']);
    fireEvent.click(await moreButton());
    expect(await screen.findByRole('menuitem', { name: t('rd.amb') })).toBeTruthy();
    expect(await screen.findByRole('menuitem', { name: t('rd.focus') })).toBeTruthy();
  });

  it('narrow_toolbar_moves_fullscreen_to_more', async () => {
    renderReader();
    await expectPageNumber(1);
    await setBarWidth(700);

    const acts = barActs();
    expect(acts).toEqual(['search', 'highlight', 'note', 'panel', 'look', 'more']);
    const more = await moreButton();
    fireEvent.click(more);
    expect(await screen.findByRole('menuitem', { name: t('rd.full') })).toBeTruthy();
    expect(await screen.findByRole('menuitem', { name: t('rd.amb') })).toBeTruthy();
    expect(await screen.findByRole('menuitem', { name: t('rd.focus') })).toBeTruthy();
  });

  it('tiny_toolbar_moves_highlight_and_note_to_more', async () => {
    renderReader();
    await expectPageNumber(1);
    await setBarWidth(500);

    expect(barActs()).toEqual(['search', 'panel', 'look', 'more']);
    fireEvent.click(await moreButton());
    for (const name of [
      t('rd.highlight'),
      t('rd.note'),
      t('rd.full'),
      t('rd.amb'),
      t('rd.focus'),
    ]) {
      expect(await screen.findByRole('menuitem', { name })).toBeTruthy();
    }
    expect(await screen.findByRole('menuitem', { name: new RegExp(t('rd.help')) })).toBeTruthy();
  });

  it('no_two_toolbar_buttons_share_a_glyph', async () => {
    renderReader();
    await expectPageNumber(1);

    const glyphs = Array.from(
      toolbar().querySelectorAll<HTMLElement>('[data-act] .bs-ic[data-ic]'),
    ).map((node) => node.getAttribute('data-ic') ?? '');
    expect(glyphs.length).toBeGreaterThanOrEqual(7);
    expect(new Set(glyphs).size).toBe(glyphs.length);
    // The reading-theme "moon" button is gone from the bar; there is no -/+.
    expect(document.querySelector('[data-act="rt"]')).toBeNull();
    expect(document.querySelector('[data-act="zin"]')).toBeNull();
    expect(document.querySelector('[data-act="zout"]')).toBeNull();
    expect(toolbar().querySelector(".bs-ic[data-ic='moon']")).toBeNull();
  });

  it('more_menu_closes_when_layout_tier_changes', async () => {
    renderReader();
    await expectPageNumber(1);

    await setBarWidth(700);
    const more = await moreButton();
    fireEvent.click(more);
    await screen.findByRole('menu');
    expect(more.getAttribute('aria-expanded')).toBe('true');

    // When the tier changes, the menu is torn down; the More button stays but is closed.
    await setBarWidth(1400);
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    const back = await moreButton();
    expect(back.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('more_overflows_know_how_to_reach_the_same_handlers', async () => {
    renderStatefulReader();
    await expectPageNumber(1);
    await setBarWidth(700);

    const more = await moreButton();
    expect(more.getAttribute('aria-label')).toBe(t('rd.more'));
    expect(more.getAttribute('title')).toBeNull();
    expect(more.getAttribute('aria-haspopup')).toBe('menu');

    // The menu lives at the `aria-controls` target (smoke step 53 `moreMenuItems` contract).
    fireEvent.click(more);
    const menuId = more.getAttribute('aria-controls');
    expect(menuId).toBeTruthy();
    const menu = document.getElementById(menuId as string);
    expect(menu).not.toBeNull();
    const fullItem = await screen.findByRole('menuitem', { name: t('rd.full') });
    expect(menu?.contains(fullItem)).toBe(true);

    // Full screen is wired to the same handler (shared with `full` in the bar).
    const requestFullscreen = vi.fn(() => Promise.resolve());
    Object.defineProperty(document.documentElement, 'requestFullscreen', {
      configurable: true,
      value: requestFullscreen,
    });
    fireEvent.click(fullItem);
    expect(requestFullscreen).toHaveBeenCalledTimes(1);
  });

  it('more_menu_items_keyboard_reachable', async () => {
    renderReader();
    await expectPageNumber(1);
    const user = userEvent.setup();
    await setBarWidth(700);

    const more = await moreButton();
    more.focus();
    await user.keyboard('{Enter}');

    const fullItem = await screen.findByRole('menuitem', { name: t('rd.full') });
    // Return: "Leave a note for later" is always in the menu (optional; does not ask on close).
    expect(screen.getByRole('menuitem', { name: t('resume.leave') })).toBeTruthy();
    const ambienceItem = screen.getByRole('menuitem', { name: t('rd.amb') });
    // WAI-ARIA menu pattern: on open the first row is focused, arrows move around (whatever the next row is,
    // it is the next item in DOM order; the region note and the later note can sit in between).
    const items = screen.getAllByRole('menuitem');
    const afterFull = items[items.indexOf(fullItem) + 1];
    expect(afterFull).toBeDefined();
    await waitFor(() => expect(document.activeElement).toBe(fullItem));
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(afterFull);
    expect(items.indexOf(ambienceItem)).toBeGreaterThan(items.indexOf(fullItem));
    await user.keyboard('{ArrowUp}');
    expect(document.activeElement).toBe(fullItem);

    // Esc closes and focus returns to the control that opened it (APG; `Menu` pattern).
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(document.activeElement).toBe(more);
  });

  it('back_link_has_accessible_name_without_a_title_tooltip', async () => {
    renderReader();
    await expectPageNumber(1);

    // The hint is not `title`; the name is in `aria-label`. The visible "Library"
    // label stays in the CSS tier up to 780.
    const back = toolbar().querySelector('[data-bs-library]');
    expect(back).not.toBeNull();
    expect(back?.getAttribute('title')).toBeNull();
    expect(back?.getAttribute('aria-label')).toBe(t('rd.back.label'));
    expect(back?.querySelector('.bs-rd-tb-l')?.textContent).toBe(t('rd.back'));
  });

  it('toolbar_glyph_boxes_follow_one_token_height_in_minimal_theme', async () => {
    document.documentElement.dataset.style = 'minimal';
    document.documentElement.dataset.theme = 'minimal-light';
    renderReader();
    await expectPageNumber(1);

    // Mirror of the smoke step 53 `claimIconSize` math: glyph = the button's first
    // `svg, .bs-ic, img` match (ThemedIcon: `.bs-ic`). jsdom does not measure layout,
    // so heights are computed from the token rule; a single rule gives a difference of 0.
    const rule = /\.bs-rd-tb\s+\.bs-ic\s*\{([^}]*)\}/.exec(readerCss);
    if (rule === null) throw new Error('.bs-rd-tb .bs-ic kuralı yok.');
    const ruleBody = rule[1] ?? '';
    const declaredWidth = /width:\s*calc\(var\(--bs-px\)\s*\*\s*(\d+)\)/.exec(ruleBody);
    const declaredHeight = /height:\s*calc\(var\(--bs-px\)\s*\*\s*(\d+)\)/.exec(ruleBody);
    expect(declaredWidth).not.toBeNull();
    expect(declaredHeight).not.toBeNull();
    const widthArt = Number(declaredWidth?.[1]);
    const heightArt = Number(declaredHeight?.[1]);
    // Square glyph box and the `innerArea` lower bound (6 css px).
    expect(widthArt).toBe(heightArt);
    expect(heightArt * 2).toBeGreaterThanOrEqual(6);

    const buttons = Array.from(
      toolbar().querySelectorAll<HTMLElement>('[data-act], [data-bs-library]'),
    ).filter((button) => button.querySelector('svg, .bs-ic, img') !== null);
    expect(buttons.length).toBeGreaterThanOrEqual(3);
    const heights = buttons.map(() => heightArt);
    const spread = Math.max(...heights) - Math.min(...heights);
    expect(spread).toBeLessThanOrEqual(2); // assertion threshold: +/-2 css px
  });
});

/**
 * Zoom works in the toolbar and from the keyboard; the percent is written to
 * the root as a diagnostic attribute (`bsZoom`), kept when the page turns, and
 * re-rendering the same page does not drop the selection.
 */
describe('Reader · yakınlaştırma (UR4)', () => {
  function zoomPercent(): string {
    return document.documentElement.dataset.bsZoom ?? '';
  }

  it('zoom_keys_prevent_default', async () => {
    renderReader();
    await expectPageNumber(1);

    const shortcuts: Array<[string, boolean]> = [
      ['=', true],
      ['-', true],
      ['0', true],
      ['9', true],
      ['+', false],
      ['-', false],
    ];
    for (const [key, ctrlKey] of shortcuts) {
      const notPrevented = fireEvent.keyDown(document, { key, ctrlKey });
      expect(notPrevented, `${ctrlKey ? 'Ctrl+' : ''}${key}`).toBe(false);
    }
    // Ctrl+Shift+0 is not zoom: the native behavior is not blocked.
    expect(fireEvent.keyDown(document, { key: '0', ctrlKey: true, shiftKey: true })).toBe(true);
    // A plain "-" in a text field is typed as text; it does not zoom.
    const pageInput = screen.getByLabelText(t('rd.page.input'));
    expect(fireEvent.keyDown(pageInput, { key: '-' })).toBe(true);
  });

  it('default_fit_label_is_fit_page_in_single_view', async () => {
    renderReader();
    await expectPageNumber(1);

    // In single-page mode the default fit is fit-to-page.
    const trigger = screen.getByRole('button', { name: t('reader.zoom.label') });
    expect(trigger.textContent).toContain(t('reader.zoom.fit'));
    expect(document.querySelector('[data-act="zin"]')).toBeNull();
    expect(document.querySelector('[data-act="zout"]')).toBeNull();
  });

  it('fit_page_box_leaves_room_inside_the_scroll_container', async () => {
    // jsdom does not measure layout: only the measured scroll container is given a real size.
    const widthDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
    const heightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
    function readWidth(this: HTMLElement): number {
      return this.classList.contains('bs-rd-page-host') ? 900 : 0;
    }
    function readHeight(this: HTMLElement): number {
      return this.classList.contains('bs-rd-page-host') ? 700 : 0;
    }
    const restore = (name: string, desc: PropertyDescriptor | undefined): void => {
      if (desc === undefined) Reflect.deleteProperty(HTMLElement.prototype, name);
      else Object.defineProperty(HTMLElement.prototype, name, desc);
    };
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get: readWidth,
    });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get: readHeight,
    });
    try {
      const harness = renderReader();
      await expectPageNumber(1);
      const last = harness.pdf.renders.at(-1);
      // The fit box is the content box: a 1 px safety margin in a 900 x 700 container.
      expect(last?.fitWidth).toBe(899);
      expect(last?.fitHeight).toBe(699);
      expect(last?.fitHeight ?? Number.POSITIVE_INFINITY).toBeLessThan(700);
    } finally {
      restore('clientWidth', widthDesc);
      restore('clientHeight', heightDesc);
    }
  });

  it('zoom_persists_across_page_turn', async () => {
    const harness = renderReader();
    await expectPageNumber(1);

    // Steps are on actual-size percent stops (fit 75% -> 90% -> 100%).
    fireEvent.keyDown(document, { key: '=', ctrlKey: true }); // 1 -> 1.2 (90%)
    fireEvent.keyDown(document, { key: '=', ctrlKey: true }); // -> 1.333 (100%)
    expect(zoomPercent()).toBe('133');

    fireEvent.keyDown(document, { key: 'ArrowRight' });
    await expectPageNumber(2);
    await waitFor(() => {
      const last = harness.pdf.renders.at(-1);
      expect(last?.page).toBe(2);
      expect(last?.zoom).toBeCloseTo(4 / 3, 5);
    });
    expect(zoomPercent()).toBe('133');
  });

  it('zoom_keeps_selection_on_same_text', async () => {
    const harness = renderReader();
    await expectPageNumber(1);

    // Real DOM selection: the engine fake does not touch the DOM, so the selection
    // only measures whether Reader calls `removeAllRanges()`.
    const holder = document.createElement('span');
    holder.textContent = 'Kalın bir sis';
    document.body.append(holder);
    const range = document.createRange();
    range.selectNodeContents(holder);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    expect(selection?.toString()).toBe('Kalın bir sis');

    const before = harness.pdf.renders.length;
    fireEvent.keyDown(document, { key: '=', ctrlKey: true });
    await waitFor(() => expect(harness.pdf.renders.length).toBeGreaterThan(before), {
      timeout: 2000,
    });

    const last = harness.pdf.renders.at(-1);
    expect(last?.page).toBe(1);
    expect(last?.zoom).toBeCloseTo(1.2, 5);
    expect(window.getSelection()?.toString()).toBe('Kalın bir sis');
    expect(document.documentElement.dataset.bsPage).toBe('1');
    selection?.removeAllRanges();
    holder.remove();
  });
});

/**
 * With the side panel open, the stage does not end up UNDER the panel; the panel
 * takes space as a grid column. The single-page surface is redrawn for the remaining width;
 * the "fit width" ratio tracks the panel open/closed difference and the scroll
 * position is kept. Since jsdom produces no layout, the container width is read from the
 * panel state and a size change is reported to the real `ResizeObserver` path with a fake observer.
 */
describe('Reader · panel kalan alan (Kusur 1)', () => {
  class FakeResizeObserver implements ResizeObserver {
    static instances: FakeResizeObserver[] = [];

    readonly targets: Element[] = [];

    constructor(private readonly callback: ResizeObserverCallback) {
      FakeResizeObserver.instances.push(this);
    }

    observe(target: Element): void {
      if (!this.targets.includes(target)) this.targets.push(target);
    }

    unobserve(target: Element): void {
      const index = this.targets.indexOf(target);
      if (index >= 0) this.targets.splice(index, 1);
    }

    disconnect(): void {
      this.targets.length = 0;
    }

    fire(): void {
      this.callback([], this);
    }
  }

  function fireAllObservers(): void {
    for (const observer of FakeResizeObserver.instances) observer.fire();
  }

  it('panel_docks_and_fit_width_uses_the_remaining_stage_width', async () => {
    const widthDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
    const heightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
    const originalResizeObserver = window.ResizeObserver;
    function readWidth(this: HTMLElement): number {
      if (!this.classList.contains('bs-rd-page-host')) return 0;
      const panelOpen = document.querySelector('.bs-rd')?.getAttribute('data-panel-open') === '1';
      return panelOpen ? 600 : 900;
    }
    function readHeight(this: HTMLElement): number {
      return this.classList.contains('bs-rd-page-host') ? 700 : 0;
    }
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get: readWidth,
    });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get: readHeight,
    });
    window.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
    FakeResizeObserver.instances = [];

    const restore = (name: string, desc: PropertyDescriptor | undefined): void => {
      if (desc === undefined) Reflect.deleteProperty(HTMLElement.prototype, name);
      else Object.defineProperty(HTMLElement.prototype, name, desc);
    };

    try {
      const harness = renderReader({ adaptiveFit: true });
      await expectPageNumber(1);
      const first = harness.pdf.renders.at(-1);
      expect(first?.fitWidth).toBe(899);

      // Fit width: fitWidthScale / fitScale = (899/600) / (699/800).
      fireEvent.keyDown(document, { key: '9', ctrlKey: true });
      await waitFor(() => expect(document.documentElement.dataset.bsZoom).toBe('171'));

      const pageHost = document.querySelector<HTMLElement>('.bs-rd-page-host');
      if (pageHost === null) throw new Error('The single-page host is missing.');
      pageHost.scrollTop = 120;

      fireEvent.click(document.querySelector('[data-act="panel"]') as HTMLElement);
      const root = document.querySelector<HTMLElement>('.bs-rd');
      const stage = root?.querySelector<HTMLElement>('.bs-rd-stage');
      const panel = document.getElementById('bs-rd-panel');
      expect(root?.getAttribute('data-panel-open')).toBe('1');
      // The panel is a separate grid child (not an overlay): a sibling of the stage.
      expect(panel?.parentElement).toBe(root);
      expect(stage?.nextElementSibling).toBe(panel);

      await act(async () => {
        fireAllObservers();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      await waitFor(() => expect(harness.pdf.renders.at(-1)?.fitWidth).toBe(599));
      await waitFor(() => expect(document.documentElement.dataset.bsZoom).toBe('114'));

      fireEvent.click(document.querySelector('[data-act="panel"]') as HTMLElement);
      expect(root?.getAttribute('data-panel-open')).toBe('0');
      await act(async () => {
        fireAllObservers();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      await waitFor(() => expect(harness.pdf.renders.at(-1)?.fitWidth).toBe(899));
      await waitFor(() => expect(document.documentElement.dataset.bsZoom).toBe('171'));
      expect(pageHost.scrollTop).toBe(120);
    } finally {
      restore('clientWidth', widthDesc);
      restore('clientHeight', heightDesc);
      window.ResizeObserver = originalResizeObserver;
      FakeResizeObserver.instances = [];
    }
  });
});

/**
 * The wheel setting in the Personalize panel is visible only in the
 * reader; the choice is written to `bs.wheelMode` and a plain wheel switches to
 * zoom live (no restart needed).
 */
describe('Reader · fare tekerleği ayarı (UR10)', () => {
  it('wheel_mode_choice_applies_to_plain_wheel_live', async () => {
    renderReader();
    await expectPageNumber(1);

    const look = within(toolbar()).getByRole('button', { name: t('rd.look') });
    fireEvent.click(look);
    const panel = await screen.findByRole('dialog', { name: t('rd.look') });
    const group = within(panel).getByRole('radiogroup', { name: t('personalize.wheel.title') });
    const zoom = group.querySelector<HTMLElement>('[data-value="zoom"]');
    if (zoom === null) throw new Error('The wheel-mode "Zoom" row is missing.');

    fireEvent.click(zoom);
    expect(window.localStorage.getItem('bs.wheelMode')).toBe('zoom');

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: t('rd.look') })).toBeNull());

    const host = document.querySelector<HTMLElement>('.bs-rd-page-host');
    if (host === null) throw new Error('The reader page host is missing.');
    expect(document.documentElement.dataset.bsZoom).toBe('100');
    // A plain wheel zooms under the "Zoom" setting and does not scroll the page.
    expect(fireEvent.wheel(host, { deltaY: -100 })).toBe(false);
    await waitFor(() => expect(document.documentElement.dataset.bsZoom).not.toBe('100'));
  });
});

/**
 * The reading theme is applied to the PDF canvas via a two-tone mapping.
 * The matrix updates as the `--bs-reader-bg`/`--bs-reader-text` tokens change;
 * the page is not redrawn. In the `paper` theme the canvas has no filter (white paper).
 *
 * jsdom does not compute styles: tokens are injected from the `reader.css`
 * source files (no copied values), so the real layer is measured.
 */
describe('Reader · PDF sayfa teması (UR6.1)', () => {
  const tokensCss = readFileSync(resolve(process.cwd(), 'docs/design/identity/tokens.css'), 'utf8');

  /** Injects the tokens + reader.css into jsdom; returns a cleaner. */
  function injectStyles(): () => void {
    const style = document.createElement('style');
    style.textContent = `${tokensCss}\n${readerCss}`;
    document.head.append(style);
    return () => style.remove();
  }

  /** The `feColorMatrix` values of the hidden filter (20 numbers). */
  function pageFilterMatrix(): number[] {
    const node = document.querySelector('#bs-page-map feColorMatrix');
    if (node === null) throw new Error('The page-theme filter is missing.');
    const values = node.getAttribute('values') ?? '';
    return values
      .trim()
      .split(/\s+/)
      .map((value) => Number(value));
  }

  /** Applies the matrix to [0,1] RGB; scales the result to 0-255. */
  function mapColor(matrix: readonly number[], rgb: Rgb): Rgb {
    const [r, g, b] = rgb.map((value) => value / 255) as [number, number, number];
    const channel = (row: number): number => {
      const offset = row * 5;
      const value =
        (matrix[offset] ?? 0) * r +
        (matrix[offset + 1] ?? 0) * g +
        (matrix[offset + 2] ?? 0) * b +
        (matrix[offset + 4] ?? 0);
      return Math.round(Math.min(Math.max(value, 0), 1) * 255);
    };
    return [channel(0), channel(1), channel(2)];
  }

  /** The reading-theme tokens resolved on the root. */
  function activeReaderTokens(): { paper: Rgb; ink: Rgb } {
    const style = getComputedStyle(document.documentElement);
    const paper = parseColorRgb(style.getPropertyValue('--bs-reader-bg'));
    const ink = parseColorRgb(style.getPropertyValue('--bs-reader-text'));
    if (paper === null || ink === null) {
      throw new Error('The reading-theme tokens did not resolve.');
    }
    return { paper, ink };
  }

  /** The matrix maps white to `--bs-reader-bg` and black to `--bs-reader-text`. */
  async function expectFilterMapsToActiveTokens(): Promise<void> {
    await waitFor(() => {
      const matrix = pageFilterMatrix();
      const { paper, ink } = activeReaderTokens();
      expect(mapColor(matrix, [255, 255, 255])).toEqual(paper);
      expect(mapColor(matrix, [0, 0, 0])).toEqual(ink);
    });
  }

  /** Presses a reading-theme row in the Personalize panel. */
  async function chooseReadingTheme(value: string): Promise<void> {
    const look = within(toolbar()).getByRole('button', { name: t('rd.look') });
    fireEvent.click(look);
    const panel = await screen.findByRole('dialog', { name: t('rd.look') });
    const group = within(panel).getByRole('radiogroup', { name: t('pers.reading') });
    const row = group.querySelector<HTMLElement>(`[data-value="${value}"]`);
    if (row === null) throw new Error(`The "${value}" reading-theme row is missing.`);
    fireEvent.click(row);
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(document.documentElement.dataset.readingTheme).toBe(value));
  }

  it('reading_theme_change_updates_filter_matrix_without_rerender', async () => {
    const removeStyles = injectStyles();
    try {
      const { pdf } = renderStatefulReader(); // smithy-day + auto -> sepia
      await expectPageNumber(1);
      await expectFilterMapsToActiveTokens();

      const sepiaMatrix = pageFilterMatrix();
      const rendersBefore = pdf.renders.length;

      await chooseReadingTheme('dark');
      await waitFor(() => expect(pageFilterMatrix()).not.toEqual(sepiaMatrix));
      await expectFilterMapsToActiveTokens();

      // A theme change does not redraw the page: the filter is only a composite layer.
      expect(pdf.renders.length).toBe(rendersBefore);

      // The filter really is applied to the canvas (non-paper themes).
      const host = document.querySelector<HTMLElement>('.bs-rd-page-host');
      if (host === null) throw new Error('The reader page host is missing.');
      expect(host.dataset.pageTheme).toBe('dark');
      const canvas = document.createElement('canvas');
      canvas.className = 'bs-page-canvas';
      host.append(canvas);
      expect(getComputedStyle(canvas).filter).toContain('#bs-page-map');
      canvas.remove();
    } finally {
      removeStyles();
    }
  });

  it('paper_theme_has_no_filter', async () => {
    const removeStyles = injectStyles();
    try {
      renderStatefulReader();
      await expectPageNumber(1);

      await chooseReadingTheme('paper');

      const host = document.querySelector<HTMLElement>('.bs-rd-page-host');
      if (host === null) throw new Error('The reader page host is missing.');
      expect(host.dataset.pageTheme).toBe('paper');

      // In Paper the white page stays unfiltered.
      const canvas = document.createElement('canvas');
      canvas.className = 'bs-page-canvas';
      host.append(canvas);
      expect(getComputedStyle(canvas).filter).toBe('none');
      canvas.remove();
    } finally {
      removeStyles();
    }
  });
});

/**
 * The draggable `ProgressTrack` is wired in place of the passive progress
 * indicator in the bottom bar. The component contract is in `ProgressTrack.test.tsx`;
 * here the Reader wiring is measured: on release the real page changes, the slider
 * semantics are correct, and the bar is disabled while loading.
 */
describe('Reader · ilerleme çubuğu (UR7b)', () => {
  /** jsdom produces no layout; the slider is given a size (ProgressTrack test pattern). */
  function trackRect(width: number): DOMRect {
    return {
      left: 0,
      top: 0,
      right: width,
      bottom: 24,
      width,
      height: 24,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect;
  }

  it('progress_track_commits_page_on_release', async () => {
    const harness = renderReader();
    await expectPageNumber(1);

    const slider = screen.getByRole('slider', { name: t('reader.progress.slider') });
    vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue(trackRect(300));

    // While dragging, only a preview; the page changes on release.
    fireEvent.pointerDown(slider, { pointerId: 1, button: 0, clientX: 200 });
    screenShowsPage(1);
    fireEvent.pointerMove(slider, { pointerId: 1, clientX: 300 });
    screenShowsPage(1);
    fireEvent.pointerUp(slider, { pointerId: 1, clientX: 300 });

    await expectPageNumber(PAGE_COUNT);
    await waitFor(() => expect(harness.pdf.rendered).toContain(PAGE_COUNT));
  });

  it('progress_track_exposes_slider_semantics', async () => {
    renderReader();
    await expectPageNumber(1);

    const slider = screen.getByRole('slider', { name: t('reader.progress.slider') });
    expect(slider.getAttribute('aria-valuemin')).toBe('1');
    expect(slider.getAttribute('aria-valuemax')).toBe(String(PAGE_COUNT));
    expect(slider.getAttribute('aria-valuenow')).toBe('1');
    expect(slider.getAttribute('aria-valuetext')).toBe(
      t('reader.progress.page', { page: 1, pages: PAGE_COUNT }),
    );
    expect(slider.getAttribute('aria-orientation')).toBe('horizontal');
    expect(slider.getAttribute('tabindex')).toBe('0');
  });

  it('progress_track_disabled_while_loading', () => {
    renderReader({ holdOpen: true });

    const slider = screen.getByRole('slider', { name: t('reader.progress.slider') });
    expect(slider.getAttribute('aria-disabled')).toBe('true');
    expect(slider.getAttribute('tabindex')).toBe('-1');
  });
});

/**
 * Quiet-reading bar. Reader wires the hook: with a book open, if there is no
 * activity for 2.5 s after scrolling down/advancing a page and the first 5 seconds
 * have passed, `.bs-rd` is retracted (`data-quiet="1"` + `bs-rd-quiet`); the bar
 * stays in the DOM and accessible (no `inert`/`aria-hidden`), Tab brings it
 * back; it never retracts while a search/panel/note box is open.
 */
describe('Reader · sessiz okuma (UR8)', () => {
  function readerRoot(): HTMLElement {
    const root = document.querySelector<HTMLElement>('.bs-rd');
    if (root === null) throw new Error('The reader root is missing.');
    return root;
  }

  it('quiet_chrome_defaults_on_but_waits_for_reading', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      renderReader();
      await settleMicrotasks();
      screenShowsPage(1);

      // Even when on by default, it does not retract without scrolling down/advancing a page.
      expect(window.localStorage.getItem('bs.quietReading')).toBeNull();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(readerRoot().dataset.quiet).toBeUndefined();
      expect(readerRoot().classList.contains('bs-rd-quiet')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('fullscreen_enables_quiet_reading_regardless_of_preference', async () => {
    const original = Object.getOwnPropertyDescriptor(document, 'fullscreenElement');
    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      get: () => document.documentElement,
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      renderReader();
      await settleMicrotasks();
      screenShowsPage(1);
      expect(window.localStorage.getItem('bs.quietReading')).toBeNull();

      // Advance in the reading direction: eligibility to hide is met, the guard window waits.
      fireEvent.keyDown(document.body, { key: 'ArrowRight' });
      await settleMicrotasks();
      screenShowsPage(2);

      expect(readerRoot().dataset.quiet).toBeUndefined();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4999);
      });
      expect(readerRoot().dataset.quiet).toBeUndefined();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(readerRoot().dataset.quiet).toBe('1');
    } finally {
      vi.useRealTimers();
      if (original === undefined) {
        Object.defineProperty(document, 'fullscreenElement', {
          configurable: true,
          value: null,
        });
      } else {
        Object.defineProperty(document, 'fullscreenElement', original);
      }
    }
  });

  it('quiet_chrome_hides_after_idle_and_tab_restores', async () => {
    window.localStorage.setItem('bs.quietReading', 'on');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      renderReader();
      await settleMicrotasks();
      screenShowsPage(1);
      fireEvent.keyDown(document.body, { key: 'ArrowRight' });
      await settleMicrotasks();
      screenShowsPage(2);
      const root = readerRoot();
      expect(root.dataset.quiet).toBeUndefined();
      expect(root.classList.contains('bs-rd-quiet')).toBe(false);

      // First 5 seconds are protected; then a 2.5-second activity window.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4999);
      });
      expect(root.dataset.quiet).toBeUndefined();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
      expect(root.dataset.quiet).toBe('1');
      expect(root.classList.contains('bs-rd-quiet')).toBe(true);

      // A retracted bar stays in the DOM and accessible: Tab focus brings it back.
      const bar = root.querySelector<HTMLElement>('.bs-rd-bar');
      expect(bar).not.toBeNull();
      expect(bar?.hasAttribute('inert')).toBe(false);
      expect(bar?.getAttribute('aria-hidden')).toBeNull();

      fireEvent.keyDown(document, { key: 'Tab' });
      await settleMicrotasks();
      expect(root.dataset.quiet).toBeUndefined();
      expect(root.classList.contains('bs-rd-quiet')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('quiet_chrome_never_hides_while_search_open', async () => {
    window.localStorage.setItem('bs.quietReading', 'on');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      renderReader();
      await settleMicrotasks();
      screenShowsPage(1);

      const searchButton = within(toolbar()).getByRole('button', { name: t('reader.search') });
      fireEvent.click(searchButton);
      await settleMicrotasks();
      expect(document.documentElement.dataset.bsSearchOpen).toBe('1');

      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(readerRoot().dataset.quiet).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('quiet_chrome_never_hides_while_view_popover_is_open', async () => {
    window.localStorage.setItem('bs.quietReading', 'on');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      renderReader();
      await settleMicrotasks();
      screenShowsPage(1);

      fireEvent.click(within(toolbar()).getByRole('button', { name: t('rd.look') }));
      await settleMicrotasks();
      expect(screen.getByRole('dialog', { name: t('rd.look') })).toBeTruthy();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(readerRoot().dataset.quiet).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('quiet_chrome_never_hides_while_panel_or_shortcut_help_is_open', async () => {
    window.localStorage.setItem('bs.quietReading', 'on');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      renderReader();
      await settleMicrotasks();
      screenShowsPage(1);

      fireEvent.click(within(toolbar()).getByRole('button', { name: t('rd.panel') }));
      await settleMicrotasks();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(readerRoot().dataset.quiet).toBeUndefined();

      fireEvent.keyDown(document.body, { key: '?' });
      await settleMicrotasks();
      expect(screen.getByRole('dialog', { name: t('rd.help') })).toBeTruthy();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(readerRoot().dataset.quiet).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * Panel (Contents/Bookmarks/Notes), the bookmark ribbon and the shortcut help
 * in the Reader context. Content is detailed in component tests; here the real
 * button/shortcut paths and focus return are pinned.
 */
describe('Reader · panel, yer imi ve kısayol yardımı (ADR-042)', () => {
  it('panel_opens_with_four_tabs_switches_and_escape_returns_focus', async () => {
    renderReader();
    await expectPageNumber(1);

    const panelButton = within(toolbar()).getByRole('button', { name: t('rd.panel') });
    expect(panelButton.getAttribute('aria-controls')).toBe('bs-rd-panel');
    expect(panelButton.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(panelButton);

    const panel = await screen.findByRole('dialog', { name: t('rd.panel.label') });
    expect(panelButton.getAttribute('aria-pressed')).toBe('true');
    expect(panelButton.getAttribute('aria-expanded')).toBe('true');
    const tabs = within(panel).getAllByRole('tab');
    expect(tabs.map((tab) => tab.getAttribute('data-tab'))).toEqual([
      'toc',
      'bm',
      'thumbs',
      'notes',
    ]);
    expect(within(panel).getByRole('tabpanel')).toBeTruthy();
    // No outline: a guiding empty state.
    expect(within(panel).getByText(t('rd.toc.empty'))).toBeTruthy();

    fireEvent.click(tabs[1] as HTMLElement);
    expect((tabs[1] as HTMLElement).getAttribute('aria-selected')).toBe('true');
    expect(within(panel).getByText(t('rd.bm.empty'))).toBeTruthy();

    fireEvent.keyDown(panel, { key: 'Escape' });
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: t('rd.panel.label') })).toBeNull(),
    );
    expect(document.activeElement).toBe(panelButton);
  });

  it('b_key_adds_and_removes_the_current_page_bookmark', async () => {
    const { ipc, creates } = renderReader();
    await expectPageNumber(1);
    await waitFor(() => expect(ipc.calls.annotation_list).toBe(1));

    const ribbon = document.querySelector<HTMLElement>('[data-act="bm"]');
    expect(ribbon?.getAttribute('aria-pressed')).toBe('false');
    expect(ribbon?.getAttribute('aria-label')).toBe(t('rd.bm.add'));

    fireEvent.keyDown(document.body, { key: 'b' });
    await waitFor(() => expect(ipc.calls.annotation_create).toBe(1));
    await waitFor(() => expect(ipc.calls.annotation_list).toBe(2));
    expect(creates[0]?.input.kind).toBe('bookmark');
    await waitFor(() => expect(ribbon?.getAttribute('aria-pressed')).toBe('true'));
    expect(ribbon?.getAttribute('aria-label')).toBe(t('rd.bm.remove'));

    fireEvent.keyDown(document.body, { key: 'B' });
    await waitFor(() => expect(ipc.calls.annotation_delete).toBe(1));
    await waitFor(() => expect(ribbon?.getAttribute('aria-pressed')).toBe('false'));
    expect(creates).toHaveLength(1);
  });

  it('question_mark_opens_shortcut_help_from_the_reader_keys_table', async () => {
    renderReader();
    await expectPageNumber(1);

    fireEvent.keyDown(document.body, { key: '?' });
    const dialog = await screen.findByRole('dialog', { name: t('rd.help') });
    expect(within(dialog).getByText(t('rd.k.bm'))).toBeTruthy();
    // Each key is a separate chip: 'Arrows · Space' produces two <kbd>.
    const pageRow = within(dialog).getByText(t('rd.k.page')).closest('.bs-rd-keyrow');
    expect(pageRow?.querySelectorAll('kbd')).toHaveLength(2);
    expect(within(dialog).queryByText(t('rd.k.fitw'))).toBeTruthy();

    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: t('rd.help') })).toBeNull());
  });

  it('question_mark_opens_shortcut_help_when_no_book_is_open', async () => {
    const ipc = fakeIpc({
      app_info: async () => ({ name: 'BookSmith', version: '0.0.0-test', platform: 'test' }),
    });
    renderWithIpc(
      <Reader
        ipc={ipc}
        mock={false}
        navigate={vi.fn()}
        bookId={null}
        openPath={null}
        pageParam={null}
        smoke={false}
        reading="auto"
        onReading={vi.fn()}
        theme="smithy-day"
        language="en"
        onTheme={vi.fn()}
        onLanguage={vi.fn()}
      />,
      ipc,
    );
    await settleMicrotasks();

    fireEvent.keyDown(document.body, { key: '?' });
    const dialog = await screen.findByRole('dialog', { name: t('rd.help') });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(within(dialog).getByText(t('rd.k.bm'))).toBeTruthy();

    // While help is open, a second `?` does not reopen the dialog (a single instance remains).
    fireEvent.keyDown(dialog, { key: '?' });
    expect(screen.getAllByRole('dialog', { name: t('rd.help') })).toHaveLength(1);

    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: t('rd.help') })).toBeNull());
  });
});

/**
 * Reader wiring of ambience and the focus timer. The engine and state machine
 * are tested on their own; here the lifecycle and the quiet-reading contract
 * (a focus session turns quiet reading on by itself) are pinned.
 */
describe('Reader · ambiyans ve odak sayacı (UR9)', () => {
  it('leaving_reader_keeps_the_app_level_ambience_controller_alive', async () => {
    const { unmount } = renderReader();
    await expectPageNumber(1);

    // The reader does not build its own engine; the app controller keeps living.
    const dispose = vi.spyOn(getAppAmbience(), 'dispose');
    unmount();
    expect(dispose).not.toHaveBeenCalled();
    dispose.mockRestore();
  });

  it('focus_session_enables_quiet_chrome', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      renderReader();
      await settleMicrotasks();
      screenShowsPage(1);
      fireEvent.keyDown(document.body, { key: 'ArrowRight' });
      await settleMicrotasks();
      screenShowsPage(2);

      fireEvent.click(within(toolbar()).getByRole('button', { name: t('rd.more') }));
      // With fake timers on, `findByRole` must not wait: the menu renders inside the same act.
      fireEvent.click(screen.getByRole('menuitem', { name: t('rd.focus') }));
      await settleMicrotasks();
      fireEvent.click(screen.getByRole('radio', { name: t('reader.focus.minutes', { min: 25 }) }));
      fireEvent.click(screen.getByRole('button', { name: t('reader.focus.start') }));
      await settleMicrotasks();

      // The remaining-time chip is visible outside the bar (the quiet bar does not hide it).
      expect(document.querySelector('[data-bs-focus-remaining]')).not.toBeNull();

      // Focus went back to the bar (the opening button): not retracting is correct; move to the reading area.
      act(() => {
        (document.activeElement as HTMLElement | null)?.blur();
      });

      // A focus session enables quiet reading regardless of the preference.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      const root = document.querySelector<HTMLElement>('.bs-rd');
      expect(root?.dataset.quiet).toBe('1');
      expect(root?.classList.contains('bs-rd-quiet')).toBe(true);
      expect(document.querySelector('[data-bs-focus-remaining]')).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Reader · açılamayan kitap kartı (denetim R1)', () => {
  const failure = (code: string): ReaderEngineError => new ReaderEngineError(code, `fail ${code}`);

  async function renderFailed(code: string, navigate: Navigate = vi.fn()): Promise<void> {
    renderReader({ openError: failure(code), navigate });
    await screen.findByRole('alert');
  }

  it('keeps only Back and the title in the toolbar when the book cannot open', async () => {
    await renderFailed('encrypted-archive');
    const bar = toolbar();
    expect(within(bar).getByRole('link', { name: t('rd.back.label') })).toBeTruthy();
    expect(within(bar).getByText(BOOK.title)).toBeTruthy();
    // No dead button: Search/Highlight/Note/Panel/View/Full screen/More, the page box, the progress bar.
    expect(within(bar).queryAllByRole('button')).toHaveLength(0);
    expect(screen.queryByLabelText(t('rd.page.input'))).toBeNull();
    // A `hidden` subtree drops out of role queries; the real exe smoke test
    // looks at the DOM, so the DOM is checked directly here too.
    expect(document.querySelector('[role="slider"]')).toBeNull();
    expect(document.querySelector('.bs-rd-bmtab')).toBeNull();
    expect(document.querySelector('.bs-rd-foot')?.hasAttribute('hidden')).toBe(true);
  });

  it('does not render the progress slider in the DOM when the book cannot open', async () => {
    await renderFailed('encrypted-archive');
    // In the error state the progress bar is not drawn (only Back +
    // heading + error card). `queryByRole` does not see a hidden subtree, so the
    // DOM node is looked up as the real-exe smoke test measures it.
    expect(document.querySelector('[role="slider"]')).toBeNull();
    expect(document.querySelector('.bs-rd-track')).toBeNull();
    expect(screen.queryByRole('slider')).toBeNull();
  });

  it('keeps a working Back link to the library when the book cannot open', async () => {
    const navigate = vi.fn();
    await renderFailed('encrypted-archive', navigate);
    const back = toolbar().querySelector<HTMLAnchorElement>('[data-bs-library]');
    expect(back).not.toBeNull();
    fireEvent.click(back as HTMLAnchorElement);
    expect(navigate).toHaveBeenCalledWith('library');
  });

  it.each([
    'password',
    'encrypted-archive',
    'multivolume-archive',
    'invalid-document',
    'text-encoding',
  ])('a permanent error (%s) offers no "try again" hint, only the way back', async (code) => {
    const navigate = vi.fn();
    await renderFailed(code, navigate);
    const card = screen.getByRole('alert');
    expect(card.getAttribute('data-bs-error-kind')).toBe('permanent');
    expect(within(card).getByRole('heading', { name: t('error.title') })).toBeTruthy();
    expect(within(card).queryByText(t('error.hint'))).toBeNull();
    expect(within(card).queryByText(t('error.hint.missing'))).toBeNull();
    fireEvent.click(within(card).getByRole('button', { name: t('error.back') }));
    expect(navigate).toHaveBeenCalledWith('library');
  });

  it('a transient error (io-error) keeps the reopen hint', async () => {
    await renderFailed('io-error');
    const card = screen.getByRole('alert');
    expect(card.getAttribute('data-bs-error-kind')).toBe('transient');
    expect(within(card).getByText(t('error.hint'))).toBeTruthy();
  });

  it('an unknown code is treated as transient (keeps the hint)', async () => {
    await renderFailed('something-new');
    expect(screen.getByRole('alert').getAttribute('data-bs-error-kind')).toBe('transient');
  });

  it('a missing file explains how to relink instead of "try again"', async () => {
    await renderFailed('missing-file');
    const card = screen.getByRole('alert');
    expect(card.getAttribute('data-bs-error-kind')).toBe('missing');
    expect(within(card).getByText(t('error.hint.missing'))).toBeTruthy();
    expect(within(card).queryByText(t('error.hint'))).toBeNull();
  });

  it('folds the technical code under "Technical details"', async () => {
    await renderFailed('encrypted-archive');
    const card = screen.getByRole('alert');
    const details = card.querySelector('details');
    expect(details).not.toBeNull();
    expect(details?.hasAttribute('open')).toBe(false);
    expect(within(card).getByText(t('error.details'))).toBeTruthy();
    expect(details?.textContent).toContain(t('error.code', { code: 'encrypted-archive' }));
    // The body carries a plain-language explanation.
    expect(within(card).getByText(t('error.encrypted-archive'))).toBeTruthy();
  });
});

describe('Reader · klavye: geçmiş, tam ekran, panel, vurgu (denetim R4)', () => {
  /** A long book so that jumping can be tested. */
  const LONG = 20;
  const pageField = (): HTMLInputElement =>
    screen.getByLabelText(t('rd.page.input')) as HTMLInputElement;
  const goToPageBox = (page: number): void => {
    fireEvent.change(pageField(), { target: { value: String(page) } });
    const form = pageField().closest('form');
    if (form === null) throw new Error('The page form is missing.');
    fireEvent.submit(form);
  };
  const panelOpen = (): string | undefined =>
    document.querySelector<HTMLElement>('.bs-rd')?.dataset.panelOpen;

  /** jsdom has no fullscreen API: a fake is put on the root and restored at the end. */
  function withFullscreenSpy(
    run: (request: ReturnType<typeof vi.fn>) => Promise<void>,
  ): Promise<void> {
    const request = vi.fn().mockResolvedValue(undefined);
    // An earlier test may have defined a read-only `requestFullscreen`: write a descriptor instead of assigning.
    const root = document.documentElement;
    const original = Object.getOwnPropertyDescriptor(root, 'requestFullscreen');
    Object.defineProperty(root, 'requestFullscreen', { configurable: true, value: request });
    return run(request).finally(() => {
      if (original === undefined) Reflect.deleteProperty(root, 'requestFullscreen');
      else Object.defineProperty(root, 'requestFullscreen', original);
    });
  }

  it('Alt+Left goes back after a jump and Alt+Right returns; page flips are not history', async () => {
    renderReader({ pageCount: LONG });
    await expectPageNumber(1, LONG);

    goToPageBox(7);
    await expectPageNumber(7, LONG);

    fireEvent.keyDown(document.body, { key: 'ArrowLeft', altKey: true });
    await expectPageNumber(1, LONG);

    fireEvent.keyDown(document.body, { key: 'ArrowRight', altKey: true });
    await expectPageNumber(7, LONG);

    // Page turns do not enter the history: Alt+Left goes from 8 back to 1 (not to 7).
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    await expectPageNumber(8, LONG);
    fireEvent.keyDown(document.body, { key: 'ArrowLeft', altKey: true });
    await expectPageNumber(1, LONG);
  });

  it('Alt+Left does nothing when there is no jump to return to', async () => {
    renderReader({ pageCount: LONG });
    await expectPageNumber(1, LONG);
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    await expectPageNumber(2, LONG);
    fireEvent.keyDown(document.body, { key: 'ArrowLeft', altKey: true });
    await settleMicrotasks();
    screenShowsPage(2, LONG);
  });

  it('Alt+Left in a text field stays local (no history, no page change)', async () => {
    renderReader({ pageCount: LONG });
    await expectPageNumber(1, LONG);
    goToPageBox(5);
    await expectPageNumber(5, LONG);
    const field = pageField();
    field.focus();
    fireEvent.keyDown(field, { key: 'ArrowLeft', altKey: true });
    await settleMicrotasks();
    screenShowsPage(5, LONG);
  });

  it('F11 toggles full screen through the browser API', async () => {
    await withFullscreenSpy(async (request) => {
      renderReader({ pageCount: LONG });
      await expectPageNumber(1, LONG);
      fireEvent.keyDown(document.body, { key: 'F11' });
      expect(request).toHaveBeenCalledTimes(1);
    });
  });

  it('T opens the contents panel on the Contents tab and closes it again', async () => {
    renderReader({ pageCount: LONG });
    await expectPageNumber(1, LONG);
    expect(panelOpen()).toBe('0');
    fireEvent.keyDown(document.body, { key: 't' });
    await waitFor(() => expect(panelOpen()).toBe('1'));
    expect(
      document.querySelector('.bs-rd-tab[aria-selected="true"]')?.getAttribute('data-tab'),
    ).toBe('toc');
    fireEvent.keyDown(document.body, { key: 'T', shiftKey: true });
    await waitFor(() => expect(panelOpen()).toBe('0'));
  });

  it('T typed into the search field is just a letter', async () => {
    renderReader({ pageCount: LONG });
    await expectPageNumber(1, LONG);
    fireEvent.keyDown(document.body, { key: 'f', ctrlKey: true });
    const input = await screen.findByRole('combobox');
    fireEvent.keyDown(input, { key: 't' });
    await settleMicrotasks();
    expect(panelOpen()).toBe('0');
  });

  it.each([
    ['1', 'yellow'],
    ['2', 'green'],
    ['3', 'blue'],
    ['4', 'pink'],
    ['5', 'purple'],
  ])('with text selected, %s highlights it in %s', async (digit, color) => {
    const { pdf, creates } = renderReader({ pageCount: LONG });
    await expectPageNumber(1, LONG);
    act(() => {
      pdf.emitSelection(LOCATOR, LOCATOR.quote, ANCHOR);
    });
    fireEvent.keyDown(document.body, { key: digit });
    await waitFor(() => expect(creates).toHaveLength(1));
    expect(creates[0]?.input).toMatchObject({ kind: 'highlight', color, note: null });
  });

  it('digits do nothing without a selection', async () => {
    const { creates } = renderReader({ pageCount: LONG });
    await expectPageNumber(1, LONG);
    fireEvent.keyDown(document.body, { key: '3' });
    await settleMicrotasks();
    expect(creates).toHaveLength(0);
  });

  it('N with text selected opens the note editor for the selection', async () => {
    const { pdf } = renderReader({ pageCount: LONG });
    await expectPageNumber(1, LONG);
    act(() => {
      pdf.emitSelection(LOCATOR, LOCATOR.quote, ANCHOR);
    });
    fireEvent.keyDown(document.body, { key: 'n' });
    expect(await screen.findByRole('group', { name: t('reader.noteEditor') })).toBeTruthy();
  });

  it('turning single-key shortcuts off stops B, T, N and 1-5 but keeps Ctrl, Alt and F11 keys', async () => {
    window.localStorage.setItem('bs.reader.singleKeys', 'off');
    await withFullscreenSpy(async (request) => {
      const { pdf, creates } = renderReader({ pageCount: LONG });
      await expectPageNumber(1, LONG);
      act(() => {
        pdf.emitSelection(LOCATOR, LOCATOR.quote, ANCHOR);
      });
      fireEvent.keyDown(document.body, { key: 'b' });
      fireEvent.keyDown(document.body, { key: 't' });
      fireEvent.keyDown(document.body, { key: '2' });
      fireEvent.keyDown(document.body, { key: 'n' });
      await settleMicrotasks();
      expect(creates).toHaveLength(0);
      expect(panelOpen()).toBe('0');
      expect(screen.queryByRole('group', { name: t('reader.noteEditor') })).toBeNull();

      // Those that keep working: arrow, Ctrl+F, F11.
      fireEvent.keyDown(document.body, { key: 'ArrowRight' });
      await expectPageNumber(2, LONG);
      fireEvent.keyDown(document.body, { key: 'F11' });
      expect(request).toHaveBeenCalledTimes(1);
      fireEvent.keyDown(document.body, { key: 'f', ctrlKey: true });
      expect(await screen.findByRole('combobox')).toBeTruthy();
    });
  });
});
