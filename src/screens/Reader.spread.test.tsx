// @vitest-environment jsdom
/**
 * Spread: Reader draws two pages side by side, turns two at a time, the position is the first
 * page of the pair, right-to-left reverses the order, a narrow window falls to single page on its own
 * and the View window says so with a calm hint.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { t } from '../i18n';
import type { BookDetail, CallMap } from '../ipc';
import type { ReaderEngine, ReaderPageView } from '../readers/engine';
import { fakeIpc, renderWithIpc } from '../test/render';
import { Reader } from './Reader';

const opener = vi.hoisted(() => ({ openReaderEngine: vi.fn() }));
vi.mock('../readers/open', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../readers/open')>();
  return { ...actual, openReaderEngine: opener.openReaderEngine };
});

const BOOK: BookDetail = {
  id: 'c2',
  title: 'İki Sayfa',
  format: 'cbz',
  file_size: 4096,
  quick_hash: 'q:c2',
  author: null,
};

function fakeComic(
  pages: number,
  direction: 'ltr' | 'rtl',
): { engine: ReaderEngine; rendered: number[] } {
  const rendered: number[] = [];
  const engine: ReaderEngine = {
    kind: 'comic',
    capabilities: { text: false, outline: false, readingDirection: true },
    bookId: BOOK.id,
    pageCount: pages,
    readMetadata: () => Promise.resolve({ title: null, author: null, pageCount: pages, direction }),
    readOutline: () => Promise.resolve([]),
    renderPageView(host, pageNumber, options) {
      rendered.push(pageNumber);
      const container = document.createElement('div');
      container.className = 'bs-page bs-page-comic';
      container.dataset.testPage = String(pageNumber);
      if (options?.replace === true) host.replaceChildren(container);
      else host.append(container);
      const view: ReaderPageView = {
        pageNumber,
        scale: 1,
        dpr: 1,
        width: 300,
        height: 450,
        container,
        canvas: document.createElement('canvas'),
        metrics: {
          width: 300,
          height: 450,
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

function renderSpread(options: { pages?: number; direction?: 'ltr' | 'rtl'; resumePage?: number }) {
  const comic = fakeComic(options.pages ?? 5, options.direction ?? 'ltr');
  opener.openReaderEngine.mockResolvedValue(comic.engine);
  const saves: CallMap['progress_save']['args'][] = [];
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
    progress_get: async () =>
      options.resumePage === undefined
        ? null
        : {
            book_id: BOOK.id,
            locator_json: JSON.stringify({ v: 1, type: 'comic', page: options.resumePage }),
            anchored_hash: BOOK.quick_hash,
            percent: 0.5,
            page_label: null,
            updated_at: '2026-11-11T00:00:00Z',
          },
    progress_save: async (args) => {
      saves.push(args);
      return null;
    },
    annotation_list: async () => [],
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
  return { ...comic, saves };
}

/** LEFT → RIGHT order of the pages in the spread container (empty slot `-`). */
function spreadOrder(): string {
  const wrapper = document.querySelector('.bs-rd-spread');
  if (wrapper === null) return 'none';
  return Array.from(wrapper.children)
    .map((slot) => slot.querySelector<HTMLElement>('[data-test-page]')?.dataset.testPage ?? '-')
    .join(',');
}

const originalWidth = window.innerWidth;

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem('bs.viewMode', 'spread');
  opener.openReaderEngine.mockReset();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1300 });
});

afterEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
});

describe('Reader çift sayfa (P1.5)', () => {
  it('shows the cover alone on the recto side, then two-page spreads turned by two', async () => {
    const harness = renderSpread({ pages: 5 });
    await screen.findByText(t('reader.pageOf', { page: 1, pages: 5 }));
    expect(spreadOrder()).toBe('-,1');
    expect(harness.rendered).toEqual([1]);

    fireEvent.keyDown(document, { key: 'ArrowRight' });
    await screen.findByText(t('reader.pagesOf', { from: 2, to: 3, pages: 5 }));
    expect(spreadOrder()).toBe('2,3');

    fireEvent.keyDown(document, { key: 'ArrowRight' });
    await screen.findByText(t('reader.pagesOf', { from: 4, to: 5, pages: 5 }));
    expect(spreadOrder()).toBe('4,5');

    // There is no next page at the last pair: it stays in place.
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    await Promise.resolve();
    expect(spreadOrder()).toBe('4,5');

    fireEvent.keyDown(document, { key: 'ArrowLeft' });
    await screen.findByText(t('reader.pagesOf', { from: 2, to: 3, pages: 5 }));
    fireEvent.keyDown(document, { key: 'ArrowLeft' });
    await screen.findByText(t('reader.pageOf', { page: 1, pages: 5 }));
  });

  it('leaves the last page alone on the verso side when the count is even', async () => {
    renderSpread({ pages: 4 });
    await screen.findByText(t('reader.pageOf', { page: 1, pages: 4 }));
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    await screen.findByText(t('reader.pagesOf', { from: 2, to: 3, pages: 4 }));
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    await screen.findByText(t('reader.pageOf', { page: 4, pages: 4 }));
    expect(spreadOrder()).toBe('4,-');
  });

  it('right-to-left reverses the slot order and the arrow keys', async () => {
    renderSpread({ pages: 5, direction: 'rtl' });
    await screen.findByText(t('reader.pageOf', { page: 1, pages: 5 }));
    // The direction arrives later from `readMetadata`; the spread slots are redrawn with the new direction.
    await waitFor(() => expect(spreadOrder()).toBe('1,-'));
    fireEvent.keyDown(document, { key: 'ArrowLeft' });
    await screen.findByText(t('reader.pagesOf', { from: 2, to: 3, pages: 5 }));
    expect(spreadOrder()).toBe('3,2');
  });

  it('saves the first page of the spread so reopening shows the same spread', async () => {
    const first = renderSpread({ pages: 7 });
    await screen.findByText(t('reader.pageOf', { page: 1, pages: 7 }));
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    await screen.findByText(t('reader.pagesOf', { from: 4, to: 5, pages: 7 }));
    await waitFor(
      () => {
        const last = first.saves[first.saves.length - 1];
        expect(JSON.parse(last?.locatorJson ?? '{}')).toMatchObject({ type: 'comic', page: 4 });
      },
      { timeout: 2500 },
    );
  });

  it('resumes into the spread that contains the saved page', async () => {
    renderSpread({ pages: 7, resumePage: 5 });
    await screen.findByText(t('reader.pagesOf', { from: 4, to: 5, pages: 7 }));
    expect(spreadOrder()).toBe('4,5');
  });

  it('falls back to a single page in a narrow window and says so in the View popover', async () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 600 });
    renderSpread({ pages: 5 });
    await screen.findByText(t('reader.pageOf', { page: 1, pages: 5 }));
    expect(document.querySelector('.bs-rd-spread')).toBeNull();
    // Single-page path: the right arrow advances only one page.
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    await screen.findByText(t('reader.pageOf', { page: 2, pages: 5 }));
    fireEvent.click(document.querySelector('[data-act="look"]') as HTMLElement);
    const hint = await screen.findByText(t('rd.look.spread.narrow'));
    expect(hint.getAttribute('role')).toBe('status');
    // The saved preference did not change.
    expect(window.localStorage.getItem('bs.viewMode')).toBe('spread');
  });

  it('picking Two pages in the View popover persists the mode and renders a spread', async () => {
    window.localStorage.setItem('bs.viewMode', 'single');
    renderSpread({ pages: 5 });
    await screen.findByText(t('reader.pageOf', { page: 1, pages: 5 }));
    fireEvent.keyDown(document, { key: 'ArrowRight' });
    await screen.findByText(t('reader.pageOf', { page: 2, pages: 5 }));
    fireEvent.click(document.querySelector('[data-act="look"]') as HTMLElement);
    const card = await waitFor(() => {
      const node = document.querySelector<HTMLElement>('.bs-rd-look-card[data-value="spread"]');
      expect(node).not.toBeNull();
      return node as HTMLElement;
    });
    fireEvent.click(card);
    await screen.findByText(t('reader.pagesOf', { from: 2, to: 3, pages: 5 }));
    expect(window.localStorage.getItem('bs.viewMode')).toBe('spread');
    expect(spreadOrder()).toBe('2,3');
  });
});
