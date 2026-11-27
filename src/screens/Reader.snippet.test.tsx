// @vitest-environment jsdom

/**
 * Reader · Return: after progress is saved the sentence you stopped at is stored locally
 * (`resume_snippet_save`), the sentence is cleared on a page with no text layer, the slip appears at open after ≥ 3 days.
 * Fake PDF engine + fake IPC; jsdom produces no layout.
 */

import { screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { t } from '../i18n';
import type { BookDetail, CallMap, ProgressSummary, ResumeContext } from '../ipc';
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
  id: 'snip-b1',
  title: 'Dönüş Kitabı',
  format: 'pdf',
  file_size: 8192,
  quick_hash: 'q:snip-b1',
  author: 'Ada Yazar',
};
const PAGE_COUNT = 12;
const EMPTY: Rect[] = [];
const PAGE_TEXT =
  'Işık söndüğünde Marlow mektubu açmadı. Limanda fener yeniden yandı ve herkes sustu.';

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

function fakePdf(pageText: (page: number) => string): OpenedPdf {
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
      const container = document.createElement('div');
      container.className = 'bs-page';
      container.append(document.createElement('canvas'));
      host.replaceChildren(container);
      return fakePageView(pageNumber);
    },
    async renderThumbnail(_pageNumber, canvas) {
      canvas.width = 32;
      canvas.height = 44;
      return { width: 32, height: 44, scale: 0.5 };
    },
    async pageText(pageNumber) {
      return pageText(pageNumber);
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

type SnippetArgs = CallMap['resume_snippet_save']['args'];

function renderReader(options: {
  pageText: (page: number) => string;
  progress: ProgressSummary | null;
  context?: ResumeContext;
}): { ipc: FakeIpc; snippets: SnippetArgs[] } {
  engine.openPdf.mockResolvedValue(fakePdf(options.pageText));
  const snippets: SnippetArgs[] = [];
  const ipc = fakeIpc({
    app_info: async () => ({ name: 'BookSmith', version: '0.0.0-test', platform: 'test' }),
    book_get: async () => BOOK,
    progress_get: async () => options.progress,
    progress_save: async () => null,
    resume_snippet_save: async (args) => {
      snippets.push(args);
      return true;
    },
    resume_context: async () =>
      options.context ?? {
        book_id: BOOK.id,
        snippet: null,
        last_note: null,
        next_note: null,
        next_note_at: null,
        last_read_at: null,
      },
    book_prefs_get: async () => null,
    book_prefs_set: async () => {
      throw { code: 'not-found', message: 'The book is not in the library.' };
    },
    annotation_list: async () => [],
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
  renderWithIpc(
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
  return { ipc, snippets };
}

function progressAt(page: number, updatedAt: string): ProgressSummary {
  return {
    book_id: BOOK.id,
    locator_json: JSON.stringify({ v: 1, type: 'pdf', page }),
    anchored_hash: BOOK.quick_hash,
    percent: page / PAGE_COUNT,
    page_label: null,
    updated_at: updatedAt,
  };
}

beforeEach(() => {
  engine.openPdf.mockReset();
  window.localStorage.clear();
  window.localStorage.setItem('bs.viewMode', 'single');
  for (const name of Object.keys(document.documentElement.dataset)) {
    if (name.startsWith('bs')) delete document.documentElement.dataset[name];
  }
});

afterEach(() => {
  window.localStorage.clear();
});

describe('Reader · Dönüş', () => {
  it('ilerleme kaydından sonra görünür sayfanın cümlesi resume_snippet_save ile yazılır', async () => {
    const { snippets } = renderReader({
      pageText: () => PAGE_TEXT,
      progress: progressAt(5, new Date().toISOString()),
    });
    await screen.findByText(
      t('reader.pageOf', { page: 5, pages: PAGE_COUNT }),
      {},
      { timeout: 6000 },
    );
    await waitFor(() => expect(snippets.length).toBeGreaterThan(0), { timeout: 4000 });
    expect(snippets[0]).toEqual({
      bookId: BOOK.id,
      snippet: 'Işık söndüğünde Marlow mektubu açmadı.',
    });
  });

  it('metin katmanı olmayan (taranmış) sayfada cümle null gönderilir: kart yalnız sayfayı gösterir', async () => {
    const { snippets } = renderReader({
      pageText: () => '',
      progress: progressAt(5, new Date().toISOString()),
    });
    await screen.findByText(
      t('reader.pageOf', { page: 5, pages: PAGE_COUNT }),
      {},
      { timeout: 6000 },
    );
    await waitFor(() => expect(snippets.length).toBeGreaterThan(0), { timeout: 4000 });
    expect(snippets[0]).toEqual({ bookId: BOOK.id, snippet: null });
  });

  it('6 gün sonra açılışta fiş çıkar ve son notu taşır; 1 gün sonra çıkmaz', async () => {
    const context: ResumeContext = {
      book_id: BOOK.id,
      snippet: null,
      last_note: { text: 'Mektubu neden saklıyor?', page: 4 },
      next_note: null,
      next_note_at: null,
      last_read_at: null,
    };
    const old = renderReader({
      pageText: () => PAGE_TEXT,
      progress: progressAt(5, new Date(Date.now() - 6 * 86_400_000).toISOString()),
      context,
    });
    const slip = await screen.findByText('You left off here');
    expect(slip.closest('[data-bs-resume-slip]')?.textContent).toContain(
      '“Mektubu neden saklıyor?”',
    );
    expect(old.ipc.calls.resume_context).toBeGreaterThan(0);
  });

  it('1 günlük aradan sonra fiş çıkmaz', async () => {
    const { ipc } = renderReader({
      pageText: () => PAGE_TEXT,
      progress: progressAt(5, new Date(Date.now() - 86_400_000).toISOString()),
      context: {
        book_id: BOOK.id,
        snippet: null,
        last_note: { text: 'Bir not', page: 4 },
        next_note: null,
        next_note_at: null,
        last_read_at: null,
      },
    });
    await screen.findByText(
      t('reader.pageOf', { page: 5, pages: PAGE_COUNT }),
      {},
      { timeout: 6000 },
    );
    await waitFor(() => expect(ipc.calls.resume_context).toBeGreaterThan(0));
    expect(document.querySelector('[data-bs-resume-slip]')).toBeNull();
  });
});
