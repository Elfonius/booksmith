// @vitest-environment jsdom
/**
 * TXT/MD reader: Reader works with a format-independent engine. In the text engine
 * search/highlight are visible, the View window has a font-size control instead of fit
 * buttons and progress is written with the `text` locator.
 */
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { t } from '../i18n';
import type { AnnotationSummary, BookDetail, CallMap, ProviderEntry, SettingSummary } from '../ipc';
import { ReaderEngineError, type ReaderPageView, type ReaderTextEngine } from '../readers/engine';
import type { TextLocator } from '../readers/text/locator';
import type { TextLayout } from '../readers/typography';
import { fakeIpc, renderWithIpc, type FakeHandlers } from '../test/render';
import { Reader } from './Reader';

const opener = vi.hoisted(() => ({ openReaderEngine: vi.fn() }));
vi.mock('../readers/open', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../readers/open')>();
  return { ...actual, openReaderEngine: opener.openReaderEngine };
});

const BOOK: BookDetail = {
  id: 't1',
  title: 'Kızıl Haritacı',
  format: 'text',
  file_size: 4096,
  quick_hash: 'q:t1',
  author: null,
};
const PAGES = 3;
const APPRENTICE_SETTING: SettingSummary = {
  key: 'apprentice.enabled',
  value_json: 'true',
  updated_at: '2026-11-11T00:00:00Z',
};
const APPRENTICE_PROVIDER: ProviderEntry = {
  profile: {
    id: 'local',
    label: 'Local test',
    family: 'openai_compatible',
    base_url: 'http://127.0.0.1:11434/v1',
    model: 'sample',
    timeout_secs: 30,
  },
  key: { present: false, masked: null },
  network_class: 'local',
  key_reset: false,
};

function fakeText(sourceFormat: 'text' | 'markdown' = 'text'): {
  engine: ReaderTextEngine<TextLocator>;
  rendered: number[];
  layouts: (TextLayout | undefined)[];
} {
  const rendered: number[] = [];
  const layouts: (TextLayout | undefined)[] = [];
  const engine: ReaderTextEngine<TextLocator> = {
    kind: 'text',
    sourceFormat,
    capabilities: { text: true, outline: true, readingDirection: false, textZoom: true },
    bookId: BOOK.id,
    pageCount: PAGES,
    readMetadata: () => Promise.resolve({ title: BOOK.title, author: null, pageCount: PAGES }),
    readOutline: () => Promise.resolve([{ title: 'Bölüm', page: 1, depth: 0, children: [] }]),
    pageText: (page) => Promise.resolve(`Sayfa ${page} metni.`),
    onSelection: () => () => undefined,
    setHighlights: () => [],
    onHighlightActivated: () => () => undefined,
    renderPageView(host, pageNumber, options) {
      rendered.push(pageNumber);
      layouts.push(options?.layout);
      const container = document.createElement('div');
      container.className = 'bs-page bs-page-text';
      const article = document.createElement('article');
      article.className = 'bs-text-article';
      article.textContent = `Sayfa ${pageNumber} metni.`;
      container.append(article);
      if (options?.replace === true) host.replaceChildren(container);
      else host.append(container);
      const view: ReaderPageView = {
        pageNumber,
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
  return { engine, rendered, layouts };
}

function renderText(
  sourceFormat: 'text' | 'markdown' = 'text',
  handlers: FakeHandlers = {},
  options: { failWith?: unknown; fileName?: string } = {},
) {
  const text = fakeText(sourceFormat);
  if (options.failWith === undefined) {
    opener.openReaderEngine.mockResolvedValue(text.engine);
  } else {
    opener.openReaderEngine.mockRejectedValue(options.failWith);
  }
  const saves: CallMap['progress_save']['args'][] = [];
  const creates: CallMap['annotation_create']['args'][] = [];
  const stored: AnnotationSummary[] = [];
  const ipc = fakeIpc({
    app_info: async () => ({ name: 'BookSmith', version: '0.0.0-test', platform: 'test' }),
    book_get: async () => BOOK,
    book_details_get: async () => ({
      id: BOOK.id,
      title: BOOK.title,
      author: null,
      series: null,
      file_name: options.fileName ?? 'kitap.txt',
      edited: false,
      original_title: BOOK.title,
      original_author: null,
      original_series: null,
    }),
    setting_get: async () => null,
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
    ...handlers,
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
  return { ...text, saves, creates, ipc };
}

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem('bs.viewMode', 'single');
  opener.openReaderEngine.mockReset();
});

describe('Reader with a text (TXT/MD) engine', () => {
  it('shows text-only controls and saves progress with the text locator type', async () => {
    const harness = renderText();
    await screen.findByText(t('reader.pageOf', { page: 1, pages: PAGES }));
    // The text surface starts at the top: the root format marker selects the CSS.
    expect(document.querySelector('.bs-rd')?.getAttribute('data-bs-kind')).toBe('text');
    const bar = screen.getByRole('toolbar', { name: t('rd.bar.label') });
    expect(bar.querySelector('[data-act="search"]')).not.toBeNull();
    expect(bar.querySelector('[data-act="highlight"]')).not.toBeNull();
    await waitFor(() => expect(harness.saves.length).toBeGreaterThan(0), { timeout: 2000 });
    const progress = JSON.parse(harness.saves[0]?.locatorJson ?? '{}') as Record<string, unknown>;
    expect(progress).toMatchObject({ v: 1, type: 'text', page: 1 });

    fireEvent.keyDown(document, { key: 'b' });
    await waitFor(() => expect(harness.creates).toHaveLength(1));
    expect(harness.creates[0]?.input.locator_json).toBe(
      JSON.stringify({ v: 1, type: 'text', page: 1 }),
    );
  });

  it('replaces fit controls with text size controls and scales the text', async () => {
    renderText();
    await screen.findByText(t('reader.pageOf', { page: 1, pages: PAGES }));
    const bar = screen.getByRole('toolbar', { name: t('rd.bar.label') });
    fireEvent.click(bar.querySelector('[data-act="look"]') as HTMLElement);

    expect(screen.getByText(t('reader.fontSize'))).toBeTruthy();
    expect(document.querySelector('[data-bs-font-zoom]')).not.toBeNull();
    expect(document.querySelector('[data-value="fit-width"]')).toBeNull();
    expect(document.querySelector('[data-value="fit-page"]')).toBeNull();
    expect(document.querySelector('[data-bs-font-percent]')?.textContent).toBe(
      t('reader.fontSize.percent', { percent: 100 }),
    );

    const slider = document.querySelector('[data-bs-font-slider]') as HTMLInputElement;
    expect(slider).not.toBeNull();
    expect(slider.type).toBe('range');
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(document.querySelector('[data-bs-font-percent]')?.textContent).toBe(
      t('reader.fontSize.percent', { percent: 105 }),
    );
    expect(document.documentElement.dataset.bsFontScale).toBe('105');

    fireEvent.click(document.querySelector('[data-value="font-larger"]') as HTMLElement);
    expect(document.querySelector('[data-bs-font-percent]')?.textContent).toBe(
      t('reader.fontSize.percent', { percent: 115 }),
    );
    expect(document.documentElement.dataset.bsFontScale).toBe('115');
  });

  it('P-F: yazı düzeni hazır ayarı sayfayı yeni düzenle yeniden çizer, Rust ayarına yazar ve kayıtlıyı okur', async () => {
    const stored: { key: string; valueJson: string }[] = [];
    const harness = renderText('text', {
      setting_get: async (args) =>
        args.key === 'reader.typography.layout'
          ? {
              key: args.key,
              value_json: JSON.stringify({
                preset: 'compact',
                lineSpacing: 'tight',
                measure: 'wide',
                font: 'serif',
                margin: 'narrow',
              }),
              updated_at: '2026-11-13T00:00:00Z',
            }
          : null,
      setting_set: async (args) => {
        stored.push(args);
        return { key: args.key, value_json: args.valueJson, updated_at: '2026-11-13T00:00:00Z' };
      },
    });
    await screen.findByText(t('reader.pageOf', { page: 1, pages: PAGES }));
    // The saved layout is read and the next draw carries it.
    await waitFor(() => expect(harness.layouts.at(-1)?.lineSpacing).toBe('tight'));

    const bar = screen.getByRole('toolbar', { name: t('rd.bar.label') });
    fireEvent.click(bar.querySelector('[data-act="look"]') as HTMLElement);
    const popover = screen.getByRole('dialog', { name: t('rd.look') });
    const before = harness.rendered.length;
    fireEvent.click(popover.querySelector('[data-bs-typo-preset="comfortable"]') as HTMLElement);
    await waitFor(() => expect(harness.layouts.at(-1)?.lineSpacing).toBe('relaxed'));
    expect(harness.rendered.length).toBeGreaterThan(before);
    expect(harness.layouts.at(-1)).toMatchObject({ measure: 'narrow', margin: 'wide' });
    await waitFor(() => expect(stored).toHaveLength(1));
    expect(stored[0]?.key).toBe('reader.typography.layout');
    expect(JSON.parse(stored[0]?.valueJson ?? '{}')).toMatchObject({
      preset: 'comfortable',
      lineSpacing: 'relaxed',
    });
    // Section is active (fluid text): the hint is "applies instantly".
    expect(popover.querySelector('[data-bs-typography-supported="true"]')).not.toBeNull();
  });

  it('K7: derives the header format label from the text source (MD vs TXT)', async () => {
    renderText('markdown');
    await screen.findByText(t('reader.pageOf', { page: 1, pages: PAGES }));
    const subtitle = document.querySelector('.bs-rd-t2');
    expect(subtitle?.textContent).toBe(t('lib.fmt.md'));
    expect(subtitle?.textContent).not.toBe(t('lib.fmt.txt'));

    cleanup();
    renderText('text');
    await screen.findByText(t('reader.pageOf', { page: 1, pages: PAGES }));
    expect(document.querySelector('.bs-rd-t2')?.textContent).toBe(t('lib.fmt.txt'));
  });

  it('V-03: açılamayan DOCX kitapta üst çubuk kayıtlı biçimi (DOCX) gösterir', async () => {
    renderText(
      'text',
      {},
      {
        failWith: new ReaderEngineError(
          'encrypted-document',
          'This Word document is password protected.',
        ),
        fileName: 'sifreli.docx',
      },
    );
    await screen.findByRole('alert');
    await waitFor(() =>
      expect(document.querySelector('.bs-rd-t2')?.textContent).toBe(t('lib.fmt.docx')),
    );
  });

  it('Ctrl+F opens the search bar (text capability)', async () => {
    renderText();
    await screen.findByText(t('reader.pageOf', { page: 1, pages: PAGES }));
    fireEvent.keyDown(document, { key: 'f', ctrlKey: true });
    expect(document.querySelector('[data-bs-search-bar]')).not.toBeNull();
  });

  it('Çırak kapalıyken sekme yoktur ve hiçbir ai_* çağrısı yapılmaz', async () => {
    const harness = renderText();
    await screen.findByText(t('reader.pageOf', { page: 1, pages: PAGES }));
    fireEvent.click(document.querySelector('[data-act="panel"]') as HTMLElement);

    expect(screen.queryByRole('tab', { name: t('cirak.tab') })).toBeNull();
    // Only two settings are read: the Apprentice switch and the text layout; no provider/ai_* call.
    expect(harness.ipc.calls.setting_get).toBe(2);
    expect(harness.ipc.calls.ai_provider_list).toBeUndefined();
    expect(harness.ipc.calls.ai_complete).toBeUndefined();
    expect(harness.ipc.calls.ai_cancel).toBeUndefined();
  });

  it('Çırak açık ve sağlayıcı varken sekme görünür, gönderim kullanıcıyı bekler', async () => {
    const harness = renderText('text', {
      setting_get: async () => APPRENTICE_SETTING,
      ai_provider_list: async () => [APPRENTICE_PROVIDER],
    });
    await screen.findByText(t('reader.pageOf', { page: 1, pages: PAGES }));
    fireEvent.click(document.querySelector('[data-act="panel"]') as HTMLElement);

    const tab = await screen.findByRole('tab', { name: t('cirak.tab') });
    fireEvent.click(tab);
    expect(await screen.findByText(t('cirak.empty'))).toBeTruthy();
    expect(harness.ipc.calls.ai_provider_list).toBe(1);
    // Opening the tab is not a call: an answer is requested only when the user presses Send.
    expect(harness.ipc.calls.ai_complete).toBeUndefined();
  });
});
