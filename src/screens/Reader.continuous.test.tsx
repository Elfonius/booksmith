// @vitest-environment jsdom
/**
 * Reader · continuous-scroll wiring.
 *
 * The fake engine does not touch real PDF.js; the narrow face ContinuousView reads
 * (renderPageView → canvas + layers into the host) is filled in. Scope: the continuous branch is
 * rendered, the search/highlight/note buttons are ENABLED, Ctrl+F works, page
 * selection → locator is saved with the right page, scrolling to a search hit, the page
 * note marker opens, the in-page ratio is persistent and the default mode is continuous.
 */

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { t } from '../i18n';
import type { AnnotationSummary, CallMap, ProgressSummary } from '../ipc';
import type {
  HighlightSpec,
  OpenedPdf,
  PdfPageView,
  SearchHitHighlight,
  SelectionListener,
} from '../readers/pdf/engine';
import type { PdfLocator, Rect } from '../readers/pdf/locator';
import { artPx } from '../shell/layout';
import { layoutContinuousPages, locationToOffset, type PageSize } from '../readers/pdf/continuous';
import { fakeIpc, renderWithIpc, type FakeIpc } from '../test/render';
import { Reader } from './Reader';

const engine = vi.hoisted(() => ({ openPdf: vi.fn() }));

vi.mock('../readers/pdf/engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../readers/pdf/engine')>();
  return { ...actual, openPdf: engine.openPdf };
});

const BOOK = {
  id: 'b1',
  title: 'Deniz Feneri',
  format: 'pdf',
  file_size: 4096,
  quick_hash: 'q:b1',
  author: 'Ada Yazar',
};

const PAGE_COUNT = 500;
const BASE: PageSize = { width: 600, height: 800 };
const ANCHOR: Rect = { x: 12, y: 24, w: 120, h: 16 };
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

type ProgressSaveArgs = CallMap['progress_save']['args'];
type AnnotationCreateArgs = CallMap['annotation_create']['args'];

interface LayerCalls {
  highlightPaints: Array<{ page: number; items: readonly HighlightSpec[] }>;
  searchPaints: Array<{ page: number; items: readonly SearchHitHighlight[] }>;
  clears: Array<{ page: number; kind: 'highlight' | 'search' }>;
}

interface FakePdf {
  opened: OpenedPdf;
  rendered: number[];
  /** Was the engine's text layer requested on every render (`text !== false`). */
  textRequested: boolean[];
  calls: LayerCalls;
  emitSelection(locator: PdfLocator, text: string, anchor: Rect): void;
}

function fakePageView(
  pageNumber: number,
  container: HTMLDivElement,
  scale: number,
  calls: LayerCalls,
): PdfPageView {
  const empty = () => [] as Rect[];
  return {
    pageNumber,
    scale,
    dpr: 1,
    width: BASE.width * scale,
    height: BASE.height * scale,
    viewport: {} as PdfPageView['viewport'],
    container,
    canvas: document.createElement('canvas'),
    textLayer: document.createElement('div'),
    highlightLayer: document.createElement('div'),
    searchLayer: document.createElement('div'),
    text: '',
    metrics: {
      width: BASE.width * scale,
      height: BASE.height * scale,
      dpr: 1,
      scale,
      fitScale: scale,
      fitWidthScale: scale,
      renderMs: 0,
      textLayerMs: 0,
      totalMs: 0,
    },
    selectionToLocator: () => null,
    locatorToRects: empty,
    hitRects: () => [{ x: 0.1, y: 0.1, w: 0.2, h: 0.02 }],
    paintHighlights: () => [],
    paintSearchHits(items) {
      calls.searchPaints.push({ page: pageNumber, items });
      return [];
    },
    clearSearchHits() {
      calls.clears.push({ page: pageNumber, kind: 'search' });
    },
    setHighlights(items) {
      calls.highlightPaints.push({ page: pageNumber, items });
      return [];
    },
    clearHighlights() {
      calls.clears.push({ page: pageNumber, kind: 'highlight' });
    },
  };
}

function fakePdf(pageTexts: Readonly<Record<number, string>> = {}): FakePdf {
  const rendered: number[] = [];
  const textRequested: boolean[] = [];
  const calls: LayerCalls = { highlightPaints: [], searchPaints: [], clears: [] };
  let selectionListener: SelectionListener | null = null;
  const opened: OpenedPdf = {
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
    async renderPageView(host, pageNumber, options) {
      if (options?.signal?.aborted === true) throw new Error('aborted');
      rendered.push(pageNumber);
      textRequested.push(options?.text !== false);
      const width = options?.fit?.width ?? BASE.width;
      const zoom = options?.fit?.zoom ?? 1;
      const scale = (width / BASE.width) * zoom;
      const container = document.createElement('div');
      container.className = 'bs-page';
      const canvas = document.createElement('canvas');
      container.append(canvas);
      host.replaceChildren(container);
      return fakePageView(pageNumber, container, scale, calls);
    },
    async pageText(pageNumber) {
      return pageTexts[pageNumber] ?? '';
    },
    async renderThumbnail(_pageNumber, canvas) {
      canvas.width = 32;
      canvas.height = 44;
      return { width: 32, height: 44, scale: 0.5 };
    },
    async readMetadata() {
      return { title: null, author: null, pageCount: PAGE_COUNT };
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
      // The fake document close has no side effects.
    },
  };
  return {
    opened,
    rendered,
    textRequested,
    calls,
    emitSelection(locator, text, anchor) {
      if (selectionListener === null) throw new Error('Reader has not subscribed to selection.');
      selectionListener(locator, text, anchor);
    },
  };
}

interface Harness {
  ipc: FakeIpc;
  saves: ProgressSaveArgs[];
  creates: AnnotationCreateArgs[];
  rendered: number[];
  pdf: FakePdf;
}

interface ContinuousOptions {
  progress?: ProgressSummary | null;
  annotations?: AnnotationSummary[];
  smoke?: boolean;
  pageTexts?: Readonly<Record<number, string>>;
}

function renderContinuous(options: ContinuousOptions = {}): Harness {
  const pdf = fakePdf(options.pageTexts);
  engine.openPdf.mockResolvedValue(pdf.opened);
  const saves: ProgressSaveArgs[] = [];
  const creates: AnnotationCreateArgs[] = [];
  const annotations: AnnotationSummary[] = [...(options.annotations ?? [])];
  let nextId = 1;
  const ipc = fakeIpc({
    app_info: async () => ({ name: 'BookSmith', version: '0.0.0-test', platform: 'test' }),
    book_get: async () => BOOK,
    progress_get: async () => options.progress ?? null,
    progress_save: async (args) => {
      saves.push(args);
      return null;
    },
    annotation_list: async () => [...annotations],
    annotation_create: async ({ input }) => {
      creates.push({ input });
      const summary: AnnotationSummary = {
        id: `a${nextId++}`,
        book_id: input.book_id,
        kind: input.kind,
        color: input.color,
        quote: input.quote,
        note: input.note,
        locator_json: input.locator_json,
        anchored_hash: input.anchored_hash,
        created_at: '2026-11-10T00:00:00Z',
      };
      annotations.push(summary);
      return summary;
    },
    annotation_update: async ({ id, note }) => {
      const index = annotations.findIndex((entry) => entry.id === id);
      if (index < 0) throw new Error('The annotation is missing.');
      const current = annotations[index] as AnnotationSummary;
      const updated: AnnotationSummary = { ...current, note };
      annotations[index] = updated;
      return updated;
    },
    annotation_delete: async ({ id }) => {
      const index = annotations.findIndex((entry) => entry.id === id);
      if (index >= 0) annotations.splice(index, 1);
      return null;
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
      smoke={options.smoke ?? false}
      reading="auto"
      onReading={vi.fn()}
      theme="smithy-day"
      language="en"
      onTheme={vi.fn()}
      onLanguage={vi.fn()}
    />,
    ipc,
  );
  return { ipc, saves, creates, rendered: pdf.rendered, pdf };
}

function host(): HTMLElement {
  const node = document.querySelector<HTMLElement>('.bs-rd-continuous');
  if (node === null) throw new Error('The continuous reader is missing.');
  return node;
}

function toolbar(): HTMLElement {
  return screen.getByRole('toolbar', { name: t('rd.bar.label') });
}

async function expectPage(page: number, pages = PAGE_COUNT): Promise<void> {
  await screen.findByText(t('reader.pageOf', { page, pages }));
}

beforeEach(() => {
  window.localStorage.clear();
  window.localStorage.setItem('bs.viewMode', 'continuous');
  engine.openPdf.mockReset();
});

afterEach(() => {
  window.localStorage.clear();
  vi.useRealTimers();
});

describe('Reader · sürekli kaydırma (P1.3)', () => {
  it('renders_continuous_view_and_enables_search_highlight_note', async () => {
    renderContinuous();
    await expectPage(1);
    expect(host()).toBeTruthy();
    // The single-page surface is not in the DOM: the two views are not drawn at the same time.
    expect(document.querySelector('.bs-rd-page-host')).toBeNull();
    expect(document.documentElement.dataset.bsPage).toBe('1');

    // The old `aria-disabled`/hint node and switch are gone.
    expect(document.getElementById('bs-rd-continuous-hint')).toBeNull();
    for (const name of [t('rd.search'), t('rd.highlight'), t('rd.note')]) {
      const button = within(toolbar()).getByRole('button', { name });
      expect(button.getAttribute('aria-disabled')).not.toBe('true');
      expect(button.hasAttribute('disabled')).toBe(false);
    }

    // Ctrl+F opens search in continuous mode.
    fireEvent.keyDown(document.body, { key: 'f', ctrlKey: true });
    expect(screen.getByRole('combobox', { name: t('reader.search') })).toBeTruthy();
  });

  it('default_fit_label_is_fit_width_in_continuous_view', async () => {
    renderContinuous();
    await expectPage(1);

    // in continuous mode the default fit is fit width.
    const trigger = screen.getByRole('button', { name: t('reader.zoom.label') });
    expect(trigger.textContent).toContain(t('reader.zoom.fitWidth'));
  });

  it('ctrl_0_fits_the_page_and_ctrl_9_fits_the_width', async () => {
    renderContinuous();
    await expectPage(1);
    const content = (): HTMLElement => {
      const node = document.querySelector<HTMLElement>('.bs-rd-continuous-content');
      if (node === null) throw new Error('The continuous content is missing.');
      return node;
    };
    expect(content().style.width).toBe('1024px');

    // Ctrl+0: the whole page fits the viewport (zoom < 1; base is fit width).
    fireEvent.keyDown(document.body, { key: '0', ctrlKey: true });
    await waitFor(() => {
      const width = Number.parseFloat(content().style.width);
      expect(width).toBeGreaterThan(0);
      expect(width).toBeLessThan(1024);
    });

    // Ctrl+9: fit width (zoom = 1).
    fireEvent.keyDown(document.body, { key: '9', ctrlKey: true });
    await waitFor(() => expect(content().style.width).toBe('1024px'));
  });

  it('page_down_scrolls_one_viewport_and_current_page_follows', async () => {
    renderContinuous();
    await expectPage(1);
    const scroller = host();
    expect(scroller.scrollTop).toBe(0);

    // Vertical arrows are a small step (they do not turn the page in single-page mode) and the step
    // is ~11% of the visible area, at least 40 CSS px.
    fireEvent.keyDown(document.body, { key: 'ArrowDown' });
    const afterDown = scroller.scrollTop;
    expect(afterDown).toBeGreaterThanOrEqual(40);
    fireEvent.keyDown(document.body, { key: 'ArrowUp' });
    expect(scroller.scrollTop).toBeLessThan(afterDown);

    fireEvent.keyDown(document.body, { key: 'PageDown' });
    // One viewport = the visible height in the container; jsdom produces no layout, so the component
    // falls back to the window height. A second PageDown continues scrolling.
    const firstStep = scroller.scrollTop;
    expect(firstStep).toBeGreaterThan(0);

    fireEvent.keyDown(document.body, { key: 'PageDown' });
    expect(scroller.scrollTop).toBeGreaterThan(firstStep);
    await expectPage(2);
  });

  it('page_input_blur_without_edit_keeps_the_in_page_scroll_position', async () => {
    // Real exe: with focus on the page box, scrolling and clicking a panel/button
    // drops focus; onBlur also committed the unchanged value and pulled the page to its top.
    renderContinuous();
    await expectPage(1);
    const scroller = host();
    const input = screen.getByLabelText(t('rd.page.input'));
    input.focus();
    scroller.scrollTop = 120;
    fireEvent.scroll(scroller);
    await expectPage(1);
    fireEvent.blur(input);
    // If page measurement arrives asynchronously the ratio is preserved but may shift a few pixels; the criterion is that it
    // does not return to the page top (0).
    expect(scroller.scrollTop).toBeGreaterThan(60);
  });

  it('page_input_jumps_and_view_mode_switch_keeps_the_page', async () => {
    const { saves, rendered } = renderContinuous();
    await expectPage(1);

    const input = screen.getByLabelText(t('rd.page.input'));
    fireEvent.change(input, { target: { value: '4' } });
    fireEvent.blur(input);
    await expectPage(4);
    expect(host().scrollTop).toBeGreaterThan(0);

    // Progress is written with the current page (500 ms debounce).
    await waitFor(
      () => {
        expect(saves.some((saved) => JSON.parse(saved.locatorJson).page === 4)).toBe(true);
      },
      { timeout: 2000 },
    );

    fireEvent.click(within(toolbar()).getByRole('button', { name: t('rd.look') }));
    const panel = await screen.findByRole('dialog', { name: t('rd.look') });
    const layoutGroup = within(panel).getByRole('radiogroup', {
      name: t('personalize.viewMode.title'),
    });
    const single = layoutGroup.querySelector<HTMLElement>('[data-value="single"]');
    if (single === null) throw new Error('The single-page row is missing.');
    fireEvent.click(single);

    await waitFor(() => expect(document.querySelector('.bs-rd-page-host')).not.toBeNull());
    await expectPage(4);
    await waitFor(() => expect(rendered).toContain(4));

    // Going back: continuous mode starts from the same page (position kept). The View
    // window stays open on a mode change; it continues from the same surface.
    const groupAgain = within(panel).getByRole('radiogroup', {
      name: t('personalize.viewMode.title'),
    });
    const continuous = groupAgain.querySelector<HTMLElement>('[data-value="continuous"]');
    if (continuous === null) throw new Error('The continuous row is missing.');
    fireEvent.click(continuous);

    await waitFor(() => expect(document.querySelector('.bs-rd-continuous')).not.toBeNull());
    await expectPage(4);
  });
});

describe('Reader · sürekli kipte seçim, vurgu, not (P1.4)', () => {
  it('selection_creates_and_deletes_a_highlight_on_the_right_page', async () => {
    const { pdf, creates, ipc } = renderContinuous({ smoke: true });
    await expectPage(1);

    act(() => {
      pdf.emitSelection(LOCATOR, LOCATOR.quote, ANCHOR);
    });
    const bar = await screen.findByRole('group', { name: t('reader.selectionActions') });
    fireEvent.click(within(bar).getByRole('button', { name: t('reader.highlight') }));

    await waitFor(() => expect(creates).toHaveLength(1));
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

    // The highlight is painted in continuous mode onto the page's own layer.
    await waitFor(() =>
      expect(
        pdf.calls.highlightPaints.some(
          (paint) =>
            paint.page === 1 &&
            paint.items.some((item) => item.id === 'a1' && item.locator.page === 1),
        ),
      ).toBe(true),
    );

    // Delete: the existing smoke bridge (the same IPC path as single page).
    await act(async () => {
      await window.__bsSmoke?.deleteAnnotation('a1');
    });
    expect(ipc.calls.annotation_delete).toBe(1);
    await waitFor(() =>
      expect(
        pdf.calls.highlightPaints.some((paint) => paint.page === 1 && paint.items.length === 0),
      ).toBe(true),
    );
  });

  it('selected_note_is_saved_with_the_locator', async () => {
    const { pdf, creates } = renderContinuous();
    await expectPage(1);

    act(() => {
      pdf.emitSelection(LOCATOR, LOCATOR.quote, ANCHOR);
    });
    const bar = await screen.findByRole('group', { name: t('reader.selectionActions') });
    fireEvent.click(within(bar).getByRole('button', { name: t('reader.note') }));

    const field = screen.getByLabelText(t('reader.noteField'));
    fireEvent.change(field, { target: { value: '  Deniz notu  ' } });
    fireEvent.keyDown(field, { key: 'Enter' });

    await waitFor(() => expect(creates).toHaveLength(1));
    const input = creates[0]?.input;
    if (input === undefined) throw new Error('annotation_create was not called.');
    expect(input.kind).toBe('highlight');
    expect(input.note).toBe('Deniz notu');
    expect(JSON.parse(input.locator_json).page).toBe(1);
  });

  it('page_note_saves_for_the_current_page_and_marker_opens_it', async () => {
    const { creates } = renderContinuous();
    await expectPage(1);

    // Note without selection: opens the current page's page note.
    fireEvent.click(within(toolbar()).getByRole('button', { name: t('rd.note') }));
    const box = await screen.findByRole('dialog', {
      name: t('reader.note.page', { page: 1 }),
    });
    const field = box.querySelector<HTMLTextAreaElement>('[data-bs-note-text]');
    if (field === null) throw new Error('The page note field is missing.');
    fireEvent.change(field, { target: { value: '  İlk sayfa notu  ' } });
    fireEvent.click(box.querySelector('[data-bs-note-save]') as HTMLElement);

    await waitFor(() => expect(creates).toHaveLength(1));
    const input = creates[0]?.input;
    if (input === undefined) throw new Error('annotation_create was not called.');
    expect(input.kind).toBe('page_note');
    expect(input.note).toBe('İlk sayfa notu');
    expect(JSON.parse(input.locator_json)).toEqual({ v: 1, type: 'pdf', page: 1 });

    // Note written: the marker appears at the page's top edge and reopens the note.
    const marker = await waitFor(() => {
      const node = document.querySelector<HTMLElement>(
        '[data-bs-page-note-marker][data-bs-page-note-page="1"]',
      );
      expect(node).not.toBeNull();
      return node as HTMLElement;
    });
    fireEvent.click(marker);
    const reopened = await screen.findByRole('dialog', {
      name: t('reader.note.page', { page: 1 }),
    });
    const reopenedField = reopened.querySelector<HTMLTextAreaElement>('[data-bs-note-text]');
    expect(reopenedField?.value).toBe('İlk sayfa notu');
  });
});

describe('Reader · sürekli kipte arama (P1.4)', () => {
  it('search_jumps_to_the_hit_page_and_paints_the_active_hit', async () => {
    const { pdf } = renderContinuous({ pageTexts: { 42: 'burada needle geçiyor' } });
    await expectPage(1);

    fireEvent.click(within(toolbar()).getByRole('button', { name: t('rd.search') }));
    const input = screen.getByRole('combobox', { name: t('reader.search') });
    fireEvent.change(input, { target: { value: 'needle' } });

    await waitFor(() => expect(document.documentElement.dataset.bsSearchActivePage).toBe('42'), {
      timeout: 5000,
    });
    expect(host().scrollTop).toBeGreaterThan(0);
    await expectPage(42);

    // If the page is not yet drawn, after render; if drawn, painted immediately.
    await waitFor(
      () =>
        expect(
          pdf.calls.searchPaints.some(
            (paint) => paint.page === 42 && paint.items.some((item) => item.active),
          ),
        ).toBe(true),
      { timeout: 3000 },
    );
  });
});

describe('Reader · arama sonuç listesi (denetim R2/EK1)', () => {
  const TEXTS = {
    10: 'Eski İstanbul sokaklarında ilk needle burada.',
    20: 'Ortada ikinci needle durur.',
    30: 'Sonda üçüncü needle ve İSTANBUL gecesi.',
  } as const;

  const openAndSearch = async (query: string): Promise<HTMLInputElement> => {
    renderContinuous({ pageTexts: TEXTS });
    await expectPage(1);
    fireEvent.click(within(toolbar()).getByRole('button', { name: t('rd.search') }));
    const input = screen.getByRole('combobox', { name: t('reader.search') }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: query } });
    await screen.findByRole('listbox', { name: t('rd.search.listlabel') }, { timeout: 5000 });
    return input;
  };

  it('lists_every_hit_with_location_context_and_mark', async () => {
    const input = await openAndSearch('needle');
    const rows = screen.getAllByRole('option');
    expect(rows).toHaveLength(3);
    expect(rows[0]?.textContent).toContain(t('rd.search.loc.page', { page: 10 }));
    expect(rows[1]?.querySelector('mark')?.textContent).toBe('needle');
    expect(rows[1]?.textContent).toContain('Ortada ikinci');
    expect(
      document.querySelector('[data-bs-search-results-count]')?.getAttribute('aria-live'),
    ).toBe('polite');
    expect(document.querySelector('[data-bs-search-results-count]')?.textContent).toBe(
      t('rd.search.count', { count: 3 }),
    );
    // combobox / listbox contract
    expect(input.getAttribute('aria-expanded')).toBe('true');
    expect(input.getAttribute('aria-controls')).toBe(screen.getByRole('listbox').id);
    expect(rows[0]?.getAttribute('aria-selected')).toBe('true');
    expect(input.getAttribute('aria-activedescendant')).toBe(rows[0]?.id);
  });

  it('folds_turkish_so_istanbul_finds_both_dotted_and_capital_forms', async () => {
    await openAndSearch('istanbul');
    const marks = screen
      .getAllByRole('option')
      .map((row) => row.querySelector('mark')?.textContent);
    expect(marks).toEqual(['İstanbul', 'İSTANBUL']);
  });

  it('arrow_down_then_enter_goes_to_the_second_hit_and_closes_the_list', async () => {
    const input = await openAndSearch('needle');
    await waitFor(() => expect(document.documentElement.dataset.bsSearchActivePage).toBe('10'));

    fireEvent.keyDown(input, { key: 'ArrowDown' });
    const rows = screen.getAllByRole('option');
    expect(rows[1]?.getAttribute('aria-selected')).toBe('true');
    expect(input.getAttribute('aria-activedescendant')).toBe(rows[1]?.id);
    // ↓ only moves between rows; the book does not go until Enter.
    expect(document.documentElement.dataset.bsSearchActivePage).toBe('10');

    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(document.documentElement.dataset.bsSearchActivePage).toBe('20'));
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(input.getAttribute('aria-expanded')).toBe('false');
    // Search is kept: the bar and query stay in place, the forward arrow works.
    expect(document.querySelector('[data-bs-search-bar]')).not.toBeNull();
    expect(input.value).toBe('needle');
    fireEvent.click(document.querySelector('[data-bs-search-next]') as HTMLElement);
    await waitFor(() => expect(document.documentElement.dataset.bsSearchActivePage).toBe('30'));
  });

  it('arrow_up_wraps_to_the_last_hit', async () => {
    const input = await openAndSearch('needle');
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(screen.getAllByRole('option')[2]?.getAttribute('aria-selected')).toBe('true');
  });

  it('click_on_a_row_goes_to_that_hit_and_closes_the_list', async () => {
    await openAndSearch('needle');
    fireEvent.click(screen.getAllByRole('option')[2] as HTMLElement);
    await waitFor(() => expect(document.documentElement.dataset.bsSearchActivePage).toBe('30'));
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('escape_closes_only_the_list_then_the_search', async () => {
    const input = await openAndSearch('needle');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.querySelector('[data-bs-search-bar]')).not.toBeNull();
    // ↓ reopens a closed list.
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(screen.getByRole('listbox')).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Escape' });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(document.querySelector('[data-bs-search-bar]')).toBeNull();
  });

  it('no_hits_shows_a_guiding_empty_state_without_a_listbox', async () => {
    renderContinuous({ pageTexts: TEXTS });
    await expectPage(1);
    fireEvent.click(within(toolbar()).getByRole('button', { name: t('rd.search') }));
    const input = screen.getByRole('combobox', { name: t('reader.search') });
    fireEvent.change(input, { target: { value: 'zzzqx' } });
    const empty = await waitFor(
      () => {
        const node = document.querySelector('[data-bs-search-empty]');
        expect(node).not.toBeNull();
        return node as HTMLElement;
      },
      { timeout: 5000 },
    );
    expect(empty.textContent).toBe(t('rd.search.none', { q: 'zzzqx' }));
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(input.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('Reader · sürekli kipte konum kalıcılığı (P1.4)', () => {
  it('saves_the_page_ratio_in_progress_locator', async () => {
    const { saves } = renderContinuous();
    await expectPage(1);

    const scroller = host();
    scroller.scrollTop = 7000;
    fireEvent.scroll(scroller);

    await waitFor(
      () => {
        const last = saves.at(-1);
        expect(last).toBeDefined();
        const locator = JSON.parse(last?.locatorJson ?? '{}') as {
          page?: number;
          ratio?: number;
        };
        expect(locator.ratio).toBeGreaterThan(0);
        expect(locator.ratio).toBeLessThan(1);
      },
      { timeout: 3000 },
    );
  });

  it('resumes_at_the_saved_page_and_ratio', async () => {
    const progress: ProgressSummary = {
      book_id: BOOK.id,
      locator_json: JSON.stringify({ v: 1, type: 'pdf', page: 4, ratio: 0.5 }),
      anchored_hash: BOOK.quick_hash,
      percent: 0.008,
      page_label: null,
      updated_at: '2026-11-10T00:00:00Z',
    };
    renderContinuous({ progress });
    await expectPage(4);
    expect(document.documentElement.dataset.bsResumeRatio).toBe('0.5');

    // PDF desk: the column is narrower than the window width by two side-desk margins (6 art pixels).
    const layout = layoutContinuousPages({
      pageCount: PAGE_COUNT,
      columnWidth: 1024 - 2 * 6 * artPx(),
      gap: 12,
      fallbackSize: BASE,
    });
    await waitFor(() => expect(host().scrollTop).toBeCloseTo(locationToOffset(layout, 4, 0.5), 0));
  });

  it('defaults_to_continuous_when_no_preference_is_stored', async () => {
    window.localStorage.clear();
    renderContinuous();
    await expectPage(1);
    expect(document.querySelector('.bs-rd-continuous')).not.toBeNull();
    expect(document.querySelector('.bs-rd-page-host')).toBeNull();
  });

  it('keeps_a_stored_single_preference', async () => {
    window.localStorage.setItem('bs.viewMode', 'single');
    renderContinuous();
    await waitFor(() => expect(document.querySelector('.bs-rd-page-host')).not.toBeNull());
    expect(document.querySelector('.bs-rd-continuous')).toBeNull();
  });
});
