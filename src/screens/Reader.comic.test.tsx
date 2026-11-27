// @vitest-environment jsdom
/**
 * CBZ reader: Reader works with a format-independent engine. On an engine with
 * no text support search/highlight are hidden; bookmark, page note and progress are written with the `comic`
 * locator; right-to-left direction flips the horizontal arrows in single-page mode.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { t } from '../i18n';
import type { AnnotationSummary, BookDetail, CallMap } from '../ipc';
import type { ReaderEngine, ReaderPageView } from '../readers/engine';
import { fakeIpc, renderWithIpc } from '../test/render';
import { Reader } from './Reader';

const opener = vi.hoisted(() => ({ openReaderEngine: vi.fn() }));
vi.mock('../readers/open', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../readers/open')>();
  return { ...actual, openReaderEngine: opener.openReaderEngine };
});

const BOOK: BookDetail = {
  id: 'c1',
  title: 'Kızıl Haritacı',
  format: 'cbz',
  file_size: 4096,
  quick_hash: 'q:c1',
  author: null,
};
const PAGES = 4;

function fakeComic(direction: 'ltr' | 'rtl'): { engine: ReaderEngine; rendered: number[] } {
  const rendered: number[] = [];
  const engine: ReaderEngine = {
    kind: 'comic',
    capabilities: { text: false, outline: false, readingDirection: true },
    bookId: BOOK.id,
    pageCount: PAGES,
    readMetadata: () => Promise.resolve({ title: null, author: null, pageCount: PAGES, direction }),
    readOutline: () => Promise.resolve([]),
    renderPageView(host, pageNumber, options) {
      rendered.push(pageNumber);
      const container = document.createElement('div');
      container.className = 'bs-page bs-page-comic';
      if (options?.replace === true) host.replaceChildren(container);
      else host.append(container);
      const view: ReaderPageView = {
        pageNumber,
        scale: 1,
        dpr: 1,
        width: 600,
        height: 900,
        container,
        canvas: document.createElement('canvas'),
        metrics: {
          width: 600,
          height: 900,
          dpr: 1,
          scale: 1,
          fitScale: 1,
          fitWidthScale: 1,
          renderMs: 0,
          textLayerMs: 0,
          totalMs: 0,
        },
      };
      return Promise.resolve(view);
    },
    renderThumbnail: () => Promise.resolve({ width: 1, height: 1, scale: 1 }),
    close: () => Promise.resolve(),
  };
  return { engine, rendered };
}

function renderComic(direction: 'ltr' | 'rtl' = 'ltr') {
  const comic = fakeComic(direction);
  opener.openReaderEngine.mockResolvedValue(comic.engine);
  const saves: CallMap['progress_save']['args'][] = [];
  const creates: CallMap['annotation_create']['args'][] = [];
  const stored: AnnotationSummary[] = [];
  const ipc = fakeIpc({
    app_info: async () => ({ name: 'BookSmith', version: '0.0.0-test', platform: 'test' }),
    book_get: async () => BOOK,
    book_update_metadata: async () => {
      throw new Error('not needed');
    },
    book_prefs_get: async () => null,
    book_prefs_set: async () => {
      throw new Error('not needed');
    },
    session_start: async () => {
      throw new Error('not needed');
    },
    progress_get: async () => null,
    progress_save: async (args) => {
      saves.push(args);
      return null;
    },
    annotation_list: async () => [...stored],
    annotation_create: async (args) => {
      creates.push(args);
      const summary: AnnotationSummary = {
        id: `a${creates.length}`,
        book_id: args.input.book_id,
        kind: args.input.kind,
        color: args.input.color,
        quote: args.input.quote,
        note: args.input.note,
        locator_json: args.input.locator_json,
        anchored_hash: args.input.anchored_hash,
        created_at: '2026-11-11T00:00:00Z',
      };
      stored.push(summary);
      return summary;
    },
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
  return { ...comic, saves, creates };
}

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem('bs.viewMode', 'single');
  opener.openReaderEngine.mockReset();
});

describe('Reader with a comic (CBZ) engine', () => {
  it('opens through the format dispatcher and hides text-only controls', async () => {
    renderComic();
    await screen.findByText(t('reader.pageOf', { page: 1, pages: PAGES }));
    // The page frame is the image itself: the root format marker selects the CSS.
    expect(document.querySelector('.bs-rd')?.getAttribute('data-bs-kind')).toBe('comic');
    expect(opener.openReaderEngine).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'c1', format: 'cbz' }),
      expect.anything(),
    );
    const bar = screen.getByRole('toolbar', { name: t('rd.bar.label') });
    expect(bar.querySelector('[data-act="search"]')).toBeNull();
    expect(bar.querySelector('[data-act="highlight"]')).toBeNull();
    // Page note and Panel work.
    expect(bar.querySelector('[data-act="note"]')).not.toBeNull();
    expect(bar.querySelector('[data-act="panel"]')).not.toBeNull();
    // Ctrl+F opens no search bar.
    fireEvent.keyDown(document, { key: 'f', ctrlKey: true });
    expect(document.querySelector('[data-bs-search-bar]')).toBeNull();
  });

  it('saves progress and bookmarks with the comic locator type', async () => {
    const harness = renderComic();
    await screen.findByText(t('reader.pageOf', { page: 1, pages: PAGES }));
    await waitFor(() => expect(harness.saves.length).toBeGreaterThan(0), { timeout: 2000 });
    const progress = JSON.parse(harness.saves[0]?.locatorJson ?? '{}') as Record<string, unknown>;
    expect(progress).toMatchObject({ v: 1, type: 'comic', page: 1 });

    fireEvent.keyDown(document, { key: 'b' });
    await waitFor(() => expect(harness.creates).toHaveLength(1));
    const created = harness.creates[0]?.input;
    expect(created?.kind).toBe('bookmark');
    expect(JSON.parse(created?.locator_json ?? '{}')).toEqual({ v: 1, type: 'comic', page: 1 });
  });

  it('right-to-left (ComicInfo Manga) swaps the horizontal arrows in single page view', async () => {
    const harness = renderComic('rtl');
    await screen.findByText(t('reader.pageOf', { page: 1, pages: PAGES }));
    await waitFor(() => expect(harness.rendered).toEqual([1]));
    // Right-to-left: the left arrow is the NEXT page.
    fireEvent.keyDown(document, { key: 'ArrowLeft' });
    await screen.findByText(t('reader.pageOf', { page: 2, pages: PAGES }));
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    await screen.findByText(t('reader.pageOf', { page: 1, pages: PAGES }));
  });

  it('left-to-right keeps the default arrows', async () => {
    renderComic('ltr');
    await screen.findByText(t('reader.pageOf', { page: 1, pages: PAGES }));
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    await screen.findByText(t('reader.pageOf', { page: 2, pages: PAGES }));
  });
});
