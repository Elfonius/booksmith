// @vitest-environment jsdom
/**
 * EPUB reader: Reader uses the format-independent engine; the chapter label,
 * `textZoom` controls and progress writing with the `epub` locator are tested.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { t } from '../i18n';
import type { BookDetail, CallMap } from '../ipc';
import type { ReaderPageView, ReaderTextEngine } from '../readers/engine';
import type { EpubLocator } from '../readers/epub/locator';
import { fakeIpc, renderWithIpc } from '../test/render';
import { Reader } from './Reader';

const opener = vi.hoisted(() => ({ openReaderEngine: vi.fn() }));
vi.mock('../readers/open', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../readers/open')>();
  return { ...actual, openReaderEngine: opener.openReaderEngine };
});

const BOOK: BookDetail = {
  id: 'e1',
  title: 'Kızıl Haritacı',
  format: 'epub',
  file_size: 4096,
  quick_hash: 'q:e1',
  author: 'S. Dumas',
};
const CHAPTERS = 4;

function fakeEpub(): {
  engine: ReaderTextEngine<EpubLocator> & {
    progressPercent: (page: number, ratio?: number) => number;
    onInternalLink: (listener: (spine: number, fragment: string | null) => void) => () => void;
  };
} {
  const engine = {
    kind: 'epub' as const,
    capabilities: { text: true, outline: true, readingDirection: false, textZoom: true },
    bookId: BOOK.id,
    pageCount: CHAPTERS,
    progressPercent: () => 0.6,
    onInternalLink: () => () => undefined,
    readMetadata: () =>
      Promise.resolve({ title: BOOK.title, author: BOOK.author, pageCount: CHAPTERS }),
    readOutline: () =>
      Promise.resolve([{ title: 'Birinci bölüm', page: 1, depth: 0, children: [] }]),
    pageText: (spine: number) => Promise.resolve(`Bölüm ${spine} metni.`),
    onSelection: () => () => undefined,
    setHighlights: () => [],
    onHighlightActivated: () => () => undefined,
    renderPageView(host: HTMLElement, spine: number, options?: { replace?: boolean }) {
      const container = document.createElement('div');
      container.className = 'bs-page bs-page-text bs-page-epub';
      const article = document.createElement('article');
      article.className = 'bs-text-article bs-epub-article';
      article.textContent = `Bölüm ${spine} metni.`;
      container.append(article);
      if (options?.replace === true) host.replaceChildren(container);
      else host.append(container);
      const view: ReaderPageView = {
        pageNumber: spine,
        scale: 1,
        dpr: 1,
        width: 600,
        height: 800,
        container,
        canvas: document.createElement('canvas'),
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
      };
      return Promise.resolve(view);
    },
    renderThumbnail: () => Promise.resolve({ width: 1, height: 1, scale: 1 }),
    close: () => Promise.resolve(),
  };
  return { engine };
}

function renderEpub() {
  const epub = fakeEpub();
  opener.openReaderEngine.mockResolvedValue(epub.engine);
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
    progress_get: async () => null,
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
  return { ...epub, saves };
}

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem('bs.viewMode', 'single');
  opener.openReaderEngine.mockReset();
});

describe('Reader with an EPUB engine', () => {
  it('labels chapters, hides fit controls and saves the EPUB spine locator', async () => {
    const harness = renderEpub();
    await screen.findByText(
      t('reader.chapterOf', { page: 1, pages: CHAPTERS }),
      {},
      { timeout: 2000 },
    );
    expect(document.querySelector('.bs-rd')?.getAttribute('data-bs-kind')).toBe('epub');
    // Fluid-page marker turns off the vertical centering rule (PDF unchanged).
    expect(document.querySelector('.bs-rd')?.getAttribute('data-bs-reflow')).toBe('1');
    const bar = screen.getByRole('toolbar', { name: t('rd.bar.label') });
    fireEvent.click(bar.querySelector('[data-act="look"]') as HTMLElement);
    expect(screen.getByText(t('reader.fontSize'))).toBeTruthy();
    expect(document.querySelector('[data-bs-font-zoom]')).not.toBeNull();

    await waitFor(() => expect(harness.saves.length).toBeGreaterThan(0), { timeout: 2000 });
    const progress = JSON.parse(harness.saves[0]?.locatorJson ?? '{}') as Record<string, unknown>;
    expect(progress).toMatchObject({
      v: 1,
      type: 'epub',
      spine: 1,
      start: 0,
      end: 0,
    });
    expect(harness.saves[0]?.percent).toBeCloseTo(0.6);
  });
});
