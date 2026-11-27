// @vitest-environment jsdom

/**
 * Reader · resume where you left off (exact measurement).
 *
 * Four contracts are measured with a fake engine + fake IPC:
 *  (a) in single-page mode close at page 5 → reopen → page box 5,
 *  (b) in continuous mode page 5 + ratio 0.4 → reopen → 5 and ratio ≈ 0.4,
 *  (c) during open a progress record is not written with a page SMALLER than 5,
 *  (d) even when the per-book preference (view_mode) differs from the general preference the result is 5.
 *
 * jsdom produces no layout; PDF.js does not run. The narrow face of the engine that Reader reads
 * is filled in (page count, render, no selection). Visible texts come from the real
 * dictionary (`t`); there is no embedded text.
 */

import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { t } from '../i18n';
import type { BookDetail, BookPreferencesSummary, CallMap, ProgressSummary } from '../ipc';
import type { OpenedPdf, PdfPageView } from '../readers/pdf/engine';
import type { Rect } from '../readers/pdf/locator';
import { fakeIpc, renderWithIpc, type FakeIpc } from '../test/render';
import { Reader } from './Reader';

const engine = vi.hoisted(() => ({ openPdf: vi.fn() }));

vi.mock('../readers/pdf/engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../readers/pdf/engine')>();
  return { ...actual, openPdf: engine.openPdf };
});

const BOOK: BookDetail = {
  id: 'resume-b1',
  title: 'Kaldığı Yer',
  format: 'pdf',
  file_size: 8192,
  quick_hash: 'q:resume-b1',
  author: 'Ada Yazar',
};

const PAGE_COUNT = 40;
const EMPTY: Rect[] = [];

type ProgressSaveArgs = CallMap['progress_save']['args'];

interface Store {
  progress: ProgressSummary | null;
  saves: ProgressSaveArgs[];
}

interface HarnessOptions {
  store: Store;
  viewMode?: 'single' | 'continuous';
  bookPrefs?: BookPreferencesSummary | null;
  progress?: ProgressSummary | null;
}

interface Harness {
  ipc: FakeIpc;
  unmount(): void;
  rendered: number[];
}

function fakePageView(pageNumber: number): PdfPageView {
  return {
    pageNumber,
    scale: 1,
    dpr: 1,
    width: 600,
    height: 800,
    viewport: {} as PdfPageView['viewport'],
    container: document.createElement('div'),
    canvas: document.createElement('canvas'),
    textLayer: null,
    highlightLayer: document.createElement('div'),
    searchLayer: document.createElement('div'),
    text: '',
    metrics: {
      width: 600,
      height: 800,
      dpr: 1,
      scale: 1,
      fitScale: 1,
      fitWidthScale: 1,
      renderMs: 0,
      textLayerMs: 0,
      totalMs: 0,
    },
    selectionToLocator: () => null,
    locatorToRects: () => EMPTY,
    hitRects: () => EMPTY,
    paintHighlights: () => [],
    paintSearchHits: () => [],
    clearSearchHits: () => undefined,
    setHighlights: () => [],
    clearHighlights: () => undefined,
  };
}

function fakePdf(rendered: number[]): OpenedPdf {
  return {
    kind: 'pdf',
    capabilities: { text: true, outline: true, readingDirection: false },
    bookId: BOOK.id,
    sizeBytes: BOOK.file_size,
    mode: 'url',
    pageCount: PAGE_COUNT,
    openMs: 0,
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
    async renderPageView(host, pageNumber) {
      rendered.push(pageNumber);
      const container = document.createElement('div');
      container.className = 'bs-page';
      const canvas = document.createElement('canvas');
      container.append(canvas);
      host.replaceChildren(container);
      return fakePageView(pageNumber);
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
      return { title: null, author: null, pageCount: PAGE_COUNT };
    },
    async readOutline() {
      return [];
    },
    onSelection() {
      return () => undefined;
    },
    setHighlights() {
      return [];
    },
    onHighlightActivated() {
      return () => undefined;
    },
    async close() {
      // The fake document close has no side effects.
    },
  };
}

function savedProgress(page: number, ratio?: number): ProgressSummary {
  return {
    book_id: BOOK.id,
    locator_json: JSON.stringify(
      ratio === undefined ? { v: 1, type: 'pdf', page } : { v: 1, type: 'pdf', page, ratio },
    ),
    anchored_hash: BOOK.quick_hash,
    percent: page / PAGE_COUNT,
    page_label: null,
    updated_at: '2026-11-12T00:00:00Z',
  };
}

function renderReader(options: HarnessOptions): Harness {
  const rendered: number[] = [];
  engine.openPdf.mockResolvedValue(fakePdf(rendered));
  const ipc = fakeIpc({
    app_info: async () => ({ name: 'BookSmith', version: '0.0.0-test', platform: 'test' }),
    book_get: async () => BOOK,
    progress_get: async () => options.store.progress,
    progress_save: async (args) => {
      options.store.saves.push(args);
      options.store.progress = {
        book_id: args.bookId,
        locator_json: args.locatorJson,
        anchored_hash: args.anchoredHash,
        percent: 0,
        page_label: args.pageLabel,
        updated_at: '2026-11-12T00:00:01Z',
      };
      return null;
    },
    book_prefs_get: async () => options.bookPrefs ?? null,
    book_prefs_set: async () => {
      if (options.bookPrefs != null) return options.bookPrefs;
      throw { code: 'not-found', message: 'The book is not in the library.' };
    },
    annotation_list: async () => [],
    annotation_create: async (args) => ({
      id: 'a1',
      book_id: BOOK.id,
      kind: args.input.kind,
      color: args.input.color,
      quote: args.input.quote,
      note: args.input.note,
      locator_json: args.input.locator_json,
      anchored_hash: args.input.anchored_hash,
      created_at: '2026-11-12T00:00:00Z',
    }),
    annotation_delete: async () => null,
    book_update_metadata: async (args) => ({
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
    }),
  });
  const { unmount } = renderWithIpc(
    <Reader
      ipc={ipc}
      mock={false}
      navigate={vi.fn()}
      bookId={BOOK.id}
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
  return { ipc, unmount, rendered };
}

function pageField(): HTMLInputElement {
  return screen.getByLabelText(t('rd.page.input')) as HTMLInputElement;
}

async function expectPage(page: number): Promise<void> {
  await screen.findByText(t('reader.pageOf', { page, pages: PAGE_COUNT }));
}

/** Writes to the page box and commits with blur (the product path). */
async function jumpTo(page: number): Promise<void> {
  const field = pageField();
  fireEvent.change(field, { target: { value: String(page) } });
  fireEvent.blur(field);
  await expectPage(page);
}

function locatorPage(args: ProgressSaveArgs): number {
  return Number((JSON.parse(args.locatorJson) as { page?: number }).page ?? 0);
}

function bookPrefs(viewMode: 'single' | 'continuous'): BookPreferencesSummary {
  return {
    book_id: BOOK.id,
    reading_theme_id: null,
    font_scale: null,
    line_height: null,
    margins_json: null,
    reading_mode: null,
    view_mode: viewMode,
    zoom: null,
    fit: viewMode === 'continuous' ? 'width' : 'page',
    updated_at: '2026-11-12T00:00:00Z',
  };
}

beforeEach(() => {
  engine.openPdf.mockReset();
  window.localStorage.clear();
  for (const name of Object.keys(document.documentElement.dataset)) {
    if (name.startsWith('bs')) delete document.documentElement.dataset[name];
  }
});

afterEach(() => {
  window.localStorage.clear();
});

describe('Reader · kaldığı yerden devam', () => {
  it('tek sayfa kipinde 5. sayfada kapat → yeniden aç → sayfa kutusu 5', async () => {
    window.localStorage.setItem('bs.viewMode', 'single');
    const store: Store = { progress: null, saves: [] };
    const first = renderReader({ store });
    await expectPage(1);
    await jumpTo(5);
    expect(document.documentElement.dataset.bsPage).toBe('5');

    await act(async () => {
      first.unmount();
    });
    await waitFor(() => expect(store.saves.length).toBeGreaterThan(0));
    expect(store.saves.map(locatorPage)).toContain(5);

    renderReader({ store, progress: store.progress });
    await expectPage(5);
    await waitFor(() => expect(pageField().value).toBe('5'));
    expect(document.documentElement.dataset.bsPage).toBe('5');
  });

  it('sürekli kipte sayfa 5 + oran 0.4 → yeniden aç → 5 ve oran ≈ 0.4', async () => {
    window.localStorage.setItem('bs.viewMode', 'continuous');
    const store: Store = { progress: savedProgress(5, 0.4), saves: [] };
    const first = renderReader({ store, progress: store.progress });
    await expectPage(5);
    expect(Number(document.documentElement.dataset.bsResumeRatio)).toBeCloseTo(0.4, 3);
    expect(document.documentElement.dataset.bsPage).toBe('5');

    await act(async () => {
      first.unmount();
    });
    await waitFor(() => expect(store.saves.length).toBeGreaterThan(0));

    renderReader({ store, progress: store.progress });
    await expectPage(5);
    expect(Number(document.documentElement.dataset.bsResumeRatio)).toBeCloseTo(0.4, 3);
    expect(document.documentElement.dataset.bsPage).toBe('5');
  });

  it('açılış sırasında progress_save 5’ten KÜÇÜK sayfa ile çağrılmaz', async () => {
    window.localStorage.setItem('bs.viewMode', 'single');
    const store: Store = { progress: savedProgress(5), saves: [] };
    renderReader({ store, progress: store.progress });
    await expectPage(5);
    await waitFor(() => expect(store.saves.length).toBeGreaterThan(0), { timeout: 3000 });
    expect(store.saves.map(locatorPage).filter((page) => page < 5)).toEqual([]);
  });

  it('kitap başına tercih (view_mode farklı) yüklenirken de sonuç 5', async () => {
    window.localStorage.setItem('bs.viewMode', 'continuous');
    const store: Store = { progress: savedProgress(5), saves: [] };
    renderReader({
      store,
      progress: store.progress,
      bookPrefs: bookPrefs('single'),
    });
    await expectPage(5);
    await waitFor(() => expect(document.querySelector('.bs-rd-page-host')).not.toBeNull());
    expect(document.querySelector('.bs-rd-continuous')).toBeNull();
    expect(pageField().value).toBe('5');
    expect(document.documentElement.dataset.bsPage).toBe('5');
    await waitFor(() => expect(store.saves.length).toBeGreaterThan(0), { timeout: 3000 });
    expect(store.saves.map(locatorPage).filter((page) => page < 5)).toEqual([]);
  });
});
