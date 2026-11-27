// @vitest-environment jsdom
/**
 * Continuous-scroll view — component tests.
 *
 * The fake engine does not touch real PDF.js; on a `renderPageView` call it adds a
 * `.bs-page` + canvas to the host (the real engine's placement contract). The measured
 * page size is derived from the viewport, so layout correction is tested too.
 *
 * Scope: live-canvas cap at 500 pages, the current page changing while scrolling,
 * jumping to the opening page (mode switch/reopen keeps the page).
 */

import { createRef, type ReactNode, type RefObject } from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  HighlightSpec,
  OpenedPdf,
  PdfPageView,
  SearchHitHighlight,
} from '../../readers/pdf/engine';
import {
  CONTINUOUS_POOL_LIMIT,
  layoutContinuousPages,
  locationToOffset,
  type PageSize,
} from '../../readers/pdf/continuous';
import type { SearchHit } from '../../readers/pdf/search';
import { PRESETS, type TextLayout } from '../../readers/typography';
import { artPx } from '../../shell/layout';
import { ContinuousView, type ContinuousViewHandle } from './ContinuousView';
import { QUIET_OPEN_GUARD_MS, useQuietChrome } from './useQuietChrome';

const readerCss = readFileSync(resolve(process.cwd(), 'src/styles/reader.css'), 'utf8');
const shellCss = readFileSync(resolve(process.cwd(), 'src/styles/shell.css'), 'utf8');
const tokensCss = readFileSync(resolve(process.cwd(), 'docs/design/identity/tokens.css'), 'utf8');

const BASE: PageSize = { width: 600, height: 800 };

interface LayerCalls {
  highlights: Array<{ page: number; items: readonly HighlightSpec[] }>;
  searches: Array<{ page: number; items: readonly SearchHitHighlight[] }>;
  clears: Array<{ page: number; kind: 'highlight' | 'search' }>;
}

function fakePageView(
  pageNumber: number,
  container: HTMLDivElement,
  scale: number,
  layers: LayerCalls,
): PdfPageView {
  return {
    pageNumber,
    scale,
    dpr: 1,
    width: BASE.width * scale,
    height: BASE.height * scale,
    viewport: {} as PdfPageView['viewport'],
    container,
    canvas: document.createElement('canvas'),
    // The text layer is present (the engine's shared `renderPageView` path).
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
    locatorToRects: () => [],
    hitRects: () => [{ x: 0.1, y: 0.1, w: 0.2, h: 0.02 }],
    paintHighlights: () => [],
    paintSearchHits(items) {
      layers.searches.push({ page: pageNumber, items });
      return [];
    },
    clearSearchHits() {
      layers.clears.push({ page: pageNumber, kind: 'search' });
    },
    setHighlights(items) {
      layers.highlights.push({ page: pageNumber, items });
      return [];
    },
    clearHighlights() {
      layers.clears.push({ page: pageNumber, kind: 'highlight' });
    },
  };
}

interface FakePdf {
  opened: OpenedPdf;
  calls: Array<{ page: number; width: number; zoom: number; text: boolean }>;
  layers: LayerCalls;
}

/** Fake engine: on every render adds a `.bs-page` + canvas to the host. */
function fakePdf(pageCount: number): FakePdf {
  const calls: Array<{ page: number; width: number; zoom: number; text: boolean }> = [];
  const layers: LayerCalls = { highlights: [], searches: [], clears: [] };
  const opened: OpenedPdf = {
    kind: 'pdf',
    capabilities: { text: true, outline: true, readingDirection: false },
    bookId: 'b1',
    sizeBytes: 4096,
    mode: 'url',
    pageCount,
    openMs: 0,
    async renderFirstPage() {
      return {
        width: BASE.width,
        height: BASE.height,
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
      const width = options?.fit?.width ?? BASE.width;
      const zoom = options?.fit?.zoom ?? 1;
      const scale = (width / BASE.width) * zoom;
      calls.push({ page: pageNumber, width, zoom, text: options?.text !== false });
      const container = document.createElement('div');
      container.className = 'bs-page';
      const canvas = document.createElement('canvas');
      container.append(canvas);
      host.replaceChildren(container);
      return fakePageView(pageNumber, container, scale, layers);
    },
    async pageText() {
      return '';
    },
    async renderThumbnail(_pageNumber, canvas) {
      canvas.width = 32;
      canvas.height = 44;
      return { width: 32, height: 44, scale: 0.5 };
    },
    async readMetadata() {
      return { title: null, author: null, pageCount };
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
  return { opened, calls, layers };
}

interface ViewProps {
  pdf: OpenedPdf;
  startPage?: number;
  startRatio?: number;
  overscanPages?: number;
  highlights?: readonly HighlightSpec[];
  searchHits?: readonly SearchHit[];
  searchActiveIndex?: number;
  notedPages?: ReadonlySet<number>;
  onPageChange: (page: number) => void;
  onOpenPageNote?: (page: number, opener: HTMLElement) => void;
}

function pageCountOf(pdf: OpenedPdf): number {
  return pdf.pageCount;
}

function continuousView(
  hostRef: ReturnType<typeof createRef<HTMLDivElement | null>>,
  handle: ReturnType<typeof createRef<ContinuousViewHandle | null>>,
  props: ViewProps,
) {
  return (
    <ContinuousView
      ref={handle}
      hostRef={hostRef}
      opened={props.pdf}
      pageCount={pageCountOf(props.pdf)}
      startPage={props.startPage ?? 1}
      startRatio={props.startRatio}
      zoom={1}
      pageTheme="paper"
      loading={false}
      noBookOpen={false}
      pageError={null}
      highlights={props.highlights}
      searchHits={props.searchHits}
      searchActiveIndex={props.searchActiveIndex}
      notedPages={props.notedPages}
      overscanPages={props.overscanPages}
      onPageChange={props.onPageChange}
      onOpenPageNote={props.onOpenPageNote}
    />
  );
}

function readerHost(container: HTMLElement): HTMLElement {
  const host = container.querySelector<HTMLElement>('.bs-rd-continuous');
  if (host === null) throw new Error('The continuous scroller is missing.');
  return host;
}

/** Quiet-bar contract: hiding/returning through the same continuous container. */
function QuietProbe({ hostRef }: { hostRef: RefObject<HTMLDivElement | null> }): ReactNode {
  const quiet = useQuietChrome({
    enabled: true,
    bookKey: 'b1',
    scrollHostRef: hostRef,
    scrollEngages: true,
  });
  return <output data-quiet-state={quiet.hidden ? 'hidden' : 'shown'} />;
}

function emptyContinuous(hostRef: RefObject<HTMLDivElement | null>) {
  return (
    <ContinuousView
      hostRef={hostRef}
      opened={null}
      pageCount={0}
      startPage={1}
      zoom={1}
      pageTheme="paper"
      loading={false}
      noBookOpen
      pageError={null}
    />
  );
}

beforeEach(() => {
  // jsdom produces no layout; the column/page size comes from the window default.
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 768 });
});

describe('ContinuousView', () => {
  it('caps_live_canvases_on_a_500_page_document', async () => {
    const { opened, calls } = fakePdf(500);
    const hostRef = createRef<HTMLDivElement | null>();
    const handle = createRef<ContinuousViewHandle | null>();
    const { container } = render(
      continuousView(hostRef, handle, { pdf: opened, overscanPages: 10, onPageChange: vi.fn() }),
    );

    await waitFor(
      () => {
        expect(container.querySelectorAll('[data-bs-page-index] canvas')).toHaveLength(
          CONTINUOUS_POOL_LIMIT,
        );
      },
      { timeout: 3000 },
    );

    // 500 pages are not dumped into the DOM: only visible + buffer boxes are bound.
    const mounted = container.querySelectorAll('[data-bs-page-index]');
    expect(mounted.length).toBeLessThan(50);
    expect(calls.length).toBeGreaterThanOrEqual(CONTINUOUS_POOL_LIMIT);
    // The visible page is drawn first (render queue priority).
    expect(calls[0]?.page).toBe(1);
    expect(calls[0]?.zoom).toBe(1);
  });

  it('text_layout_and_font_scale_changes_redraw_pages_that_are_already_drawn', async () => {
    const { opened } = fakePdf(3);
    const seen: { layout: TextLayout | undefined; fontScale: number | undefined }[] = [];
    const original = opened.renderPageView.bind(opened);
    opened.renderPageView = (host, pageNumber, options) => {
      seen.push({ layout: options?.layout, fontScale: options?.fontScale });
      return original(host, pageNumber, options);
    };
    const hostRef = createRef<HTMLDivElement | null>();
    const handle = createRef<ContinuousViewHandle | null>();
    const view = (layout: TextLayout, fontScale: number): ReactNode => (
      <ContinuousView
        ref={handle}
        hostRef={hostRef}
        opened={opened}
        pageCount={3}
        startPage={1}
        zoom={1}
        fontScale={fontScale}
        textLayout={layout}
        pageTheme="paper"
        loading={false}
        noBookOpen={false}
        pageError={null}
        onPageChange={vi.fn()}
      />
    );
    const { rerender } = render(view(PRESETS.balanced, 1));
    await waitFor(() => expect(seen.at(-1)?.layout?.lineSpacing).toBe('normal'), {
      timeout: 3000,
    });
    await waitFor(() => expect(seen.length).toBeGreaterThanOrEqual(3), { timeout: 3000 });

    const beforeLayout = seen.length;
    rerender(view(PRESETS.comfortable, 1));
    await waitFor(() => expect(seen.at(-1)?.layout).toEqual(PRESETS.comfortable), {
      timeout: 3000,
    });
    expect(seen.length).toBeGreaterThan(beforeLayout);

    const beforeScale = seen.length;
    rerender(view(PRESETS.comfortable, 1.5));
    await waitFor(() => expect(seen.at(-1)?.fontScale).toBe(1.5), { timeout: 3000 });
    expect(seen.length).toBeGreaterThan(beforeScale);
  });

  it('zoom_keeps_the_old_canvas_stretched_until_the_sharp_render_replaces_it', async () => {
    const { opened } = fakePdf(3);
    const hostRef = createRef<HTMLDivElement | null>();
    const handle = createRef<ContinuousViewHandle | null>();
    const view = (zoom: number): ReactNode => (
      <ContinuousView
        ref={handle}
        hostRef={hostRef}
        opened={opened}
        pageCount={3}
        startPage={1}
        zoom={zoom}
        pageTheme="paper"
        loading={false}
        noBookOpen={false}
        pageError={null}
      />
    );
    const { container, rerender } = render(view(1));
    await waitFor(() =>
      expect(container.querySelector('[data-bs-page-index="1"] canvas')).not.toBeNull(),
    );
    // The gate holding the new (zoom 2) draw: the page must not go blank until the sharp render is ready.
    const realRender = opened.renderPageView.bind(opened);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    opened.renderPageView = async (host, pageNumber, options) => {
      await gate;
      return realRender(host, pageNumber, options);
    };
    rerender(view(2));
    await waitFor(() => {
      const stale = container.querySelector<HTMLElement>('[data-bs-page-index="1"] .bs-page');
      expect(stale).not.toBeNull();
      expect(stale?.style.transform).toBe('scale(2)');
      expect(stale?.style.transformOrigin).toBe('0 0');
    });
    release();
    await waitFor(() => {
      const fresh = container.querySelector<HTMLElement>('[data-bs-page-index="1"] .bs-page');
      expect(fresh).not.toBeNull();
      expect(fresh?.style.transform).toBe('');
    });
  });

  it('scrolling_updates_the_current_page', async () => {
    const { opened } = fakePdf(500);
    const hostRef = createRef<HTMLDivElement | null>();
    const handle = createRef<ContinuousViewHandle | null>();
    const onPageChange = vi.fn();
    const { container } = render(
      continuousView(hostRef, handle, { pdf: opened, overscanPages: 3, onPageChange }),
    );
    const host = readerHost(container);
    await waitFor(() => expect(onPageChange).toHaveBeenLastCalledWith(1));

    // Fit width on the first measurement: 1024 css width, 3:4 page → 1365.33 height.
    const layout = layoutContinuousPages({
      pageCount: 500,
      columnWidth: 1024,
      gap: 12,
      fallbackSize: BASE,
    });
    const page20Top = layout.pages[19]?.top ?? 0;
    host.scrollTop = page20Top + 10;
    fireEvent.scroll(host);

    await waitFor(() => expect(onPageChange).toHaveBeenLastCalledWith(20));
    // The visible range changed: boxes of page 20 came into the DOM.
    expect(container.querySelector('[data-bs-page-index="20"]')).not.toBeNull();
  });

  it('start_page_jump_keeps_the_page_on_remount', async () => {
    const { opened } = fakePdf(500);
    const hostRef = createRef<HTMLDivElement | null>();
    const handle = createRef<ContinuousViewHandle | null>();
    const onPageChange = vi.fn();
    const view = (startPage: number) =>
      continuousView(hostRef, handle, { pdf: opened, startPage, onPageChange });

    const { container, rerender } = render(view(1));
    await waitFor(() => expect(onPageChange).toHaveBeenLastCalledWith(1));

    // Mode switch / reopen: the same component with a new start page.
    rerender(view(12));
    await waitFor(() => expect(onPageChange).toHaveBeenLastCalledWith(12));
    expect(container.querySelector('[data-bs-page-index="12"]')).not.toBeNull();

    // An explicit client call also uses the same path (page box/progress).
    handle.current?.scrollToPage(30);
    await waitFor(() => expect(onPageChange).toHaveBeenLastCalledWith(30));
  });

  it('requests_the_shared_text_layer_and_paints_page_layers', async () => {
    const { opened, calls, layers } = fakePdf(20);
    const hostRef = createRef<HTMLDivElement | null>();
    const handle = createRef<ContinuousViewHandle | null>();
    const locator = (page: number): HighlightSpec['locator'] => ({
      v: 1,
      type: 'pdf',
      page,
      page_label: null,
      page_size: { w: 600, h: 800 },
      rotation: 0,
      segments: [{ page, rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.05 }] }],
      quote: 'q',
      prefix: '',
      suffix: '',
    });
    const onOpenPageNote = vi.fn();
    const { container } = render(
      continuousView(hostRef, handle, {
        pdf: opened,
        highlights: [{ id: 'h1', color: 'yellow', locator: locator(1) }],
        searchHits: [
          {
            page: 1,
            startChar: 0,
            endChar: 3,
            quote: 'abc',
            term: 'abc',
            context: {
              before: '',
              match: 'abc',
              after: '',
              clippedStart: false,
              clippedEnd: false,
            },
          },
        ],
        searchActiveIndex: 0,
        notedPages: new Set([1]),
        onPageChange: vi.fn(),
        onOpenPageNote,
      }),
    );

    // Visible + buffer (default overscan 2): the first three pages are bound.
    await waitFor(() =>
      expect(container.querySelectorAll('[data-bs-page-index] canvas').length).toBeGreaterThan(0),
    );
    // The text layer is requested from the engine: no `text: false` (the single-page path).
    expect(calls.every((call) => call.text)).toBe(true);
    await waitFor(() =>
      expect(
        layers.highlights.some(
          (paint) => paint.page === 1 && paint.items.some((item) => item.id === 'h1'),
        ),
      ).toBe(true),
    );
    expect(
      layers.searches.some((paint) => paint.page === 1 && paint.items.some((item) => item.active)),
    ).toBe(true);

    // Page-note marker: at the top edge of the page that has a note, it opens that page.
    const marker = container.querySelector<HTMLElement>('[data-bs-page-note-marker]');
    expect(marker).not.toBeNull();
    if (marker !== null) fireEvent.click(marker);
    expect(onOpenPageNote).toHaveBeenCalledWith(1, expect.any(HTMLElement));
  });

  it('evicts_highlight_and_search_layers_with_the_page', async () => {
    const { opened, layers } = fakePdf(500);
    const hostRef = createRef<HTMLDivElement | null>();
    const handle = createRef<ContinuousViewHandle | null>();
    const { container } = render(
      continuousView(hostRef, handle, {
        pdf: opened,
        overscanPages: 2,
        onPageChange: vi.fn(),
      }),
    );
    await waitFor(() =>
      expect(container.querySelectorAll('[data-bs-page-index] canvas').length).toBeGreaterThan(0),
    );

    const host = readerHost(container);
    const layout = layoutContinuousPages({
      pageCount: 500,
      columnWidth: 1024,
      gap: 12,
      fallbackSize: BASE,
    });
    host.scrollTop = layout.pages[100]?.top ?? 0;
    fireEvent.scroll(host);

    await waitFor(() =>
      expect(container.querySelector('[data-bs-page-index="101"]')).not.toBeNull(),
    );
    await waitFor(() =>
      expect(layers.clears.some((clear) => clear.page === 1 && clear.kind === 'highlight')).toBe(
        true,
      ),
    );
    expect(layers.clears.some((clear) => clear.page === 1 && clear.kind === 'search')).toBe(true);
  });

  it('start_ratio_scrolls_inside_the_page', async () => {
    const { opened } = fakePdf(500);
    const hostRef = createRef<HTMLDivElement | null>();
    const handle = createRef<ContinuousViewHandle | null>();
    const onPageChange = vi.fn();
    const { container } = render(
      continuousView(hostRef, handle, {
        pdf: opened,
        startPage: 12,
        startRatio: 0.5,
        onPageChange,
      }),
    );
    await waitFor(() => expect(onPageChange).toHaveBeenLastCalledWith(12));

    const layout = layoutContinuousPages({
      pageCount: 500,
      columnWidth: 1024,
      gap: 12,
      fallbackSize: BASE,
    });
    expect(readerHost(container).scrollTop).toBeCloseTo(locationToOffset(layout, 12, 0.5), 0);
  });

  it('fit_page_zoom_fits_the_whole_page_and_fit_width_stays_1', async () => {
    const { opened } = fakePdf(3);
    const hostRef = createRef<HTMLDivElement | null>();
    const handle = createRef<ContinuousViewHandle | null>();
    render(continuousView(hostRef, handle, { pdf: opened, onPageChange: vi.fn() }));
    await waitFor(() => expect(handle.current).not.toBeNull());

    // Base fit width: 1024 width → page height 1365.33.
    // Viewport height 768 → the fit-page multiplier is 768 / 1365.33.
    expect(handle.current?.getFitWidthZoom()).toBe(1);
    expect(handle.current?.getFitPageZoom() ?? 1).toBeCloseTo(768 / (1024 * (800 / 600)), 4);
    expect(handle.current?.getFitPageZoom() ?? 1).toBeLessThan(1);
    expect(handle.current?.getLocation()?.page).toBe(1);
  });

  it('continuous_host_scroll_hides_quiet_chrome_and_up_scroll_wakes_it', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const hostRef = createRef<HTMLDivElement | null>();
      const { container } = render(
        <>
          {emptyContinuous(hostRef)}
          <QuietProbe hostRef={hostRef} />
        </>,
      );
      const host = readerHost(container);
      let top = 0;
      Object.defineProperty(host, 'scrollTop', {
        configurable: true,
        get: () => top,
        set: (value: number) => {
          top = value;
        },
      });
      const state = (): string | null =>
        container.querySelector('[data-quiet-state]')?.getAttribute('data-quiet-state') ?? null;

      // Scrolling down happens in the container: the scroll event arrives at this container, not the window.
      act(() => {
        top = 600;
        fireEvent.scroll(host);
      });
      act(() => {
        vi.advanceTimersByTime(QUIET_OPEN_GUARD_MS);
      });
      expect(state()).toBe('hidden');

      // Scrolling up brings it back instantly.
      act(() => {
        top = 200;
        fireEvent.scroll(host);
      });
      expect(state()).toBe('shown');
    } finally {
      vi.useRealTimers();
    }
  });

  // a11y matrix (axe scrollable-region-focusable): a scrollable region is keyboard-focusable; the ring rule exists.
  it('continuous_scroll_region_is_keyboard_focusable_with_a_focus_ring', () => {
    const hostRef = createRef<HTMLDivElement | null>();
    const { container } = render(emptyContinuous(hostRef));
    const host = readerHost(container);
    expect(host.getAttribute('tabindex')).toBe('0');
    expect(host.getAttribute('role')).toBe('region');
    expect(readerCss).toMatch(/\.bs-rd-view:focus-visible\s*\{[^}]*box-shadow/s);
  });

  it('continuous_scroller_uses_themed_thin_scrollbars', () => {
    const hostRef = createRef<HTMLDivElement | null>();
    const { container } = render(emptyContinuous(hostRef));
    const host = readerHost(container);

    // The scrollable-area marker is kept; the scrollbar rule is in a single root pattern.
    expect(host.classList.contains('bs-scroll')).toBe(true);
    expect(shellCss).toMatch(/\*::-webkit-scrollbar\s*\{[^}]*width:\s*var\(--bs-scrollbar-w\)/s);
    expect(shellCss).toMatch(
      /\*::-webkit-scrollbar-thumb\s*\{[^}]*background:\s*var\(--bs-color-scrollbar-thumb\)/s,
    );
    // Standard properties on the root: thin bar + token colors.
    expect(shellCss).toMatch(
      /(?:^|\n)\s*\*\s*\{[^}]*scrollbar-width:\s*thin;[^}]*scrollbar-color:\s*var\(--bs-color-scrollbar-thumb\)\s+var\(--bs-color-scrollbar-track\)/s,
    );
    // The continuous container does not define its own copy (shared pattern).
    expect(readerCss).not.toMatch(/scrollbar-color|scrollbar-width|::-webkit-scrollbar/);
    // All four themes define the same semantic bar tokens.
    expect(tokensCss.match(/--bs-color-scrollbar-track:/g)).toHaveLength(4);
    expect(tokensCss.match(/--bs-color-scrollbar-thumb:/g)).toHaveLength(4);
    expect(tokensCss.match(/--bs-color-scrollbar-thumb-hover:/g)).toHaveLength(4);
  });

  // Root cause of the 200% horizontal overflow: `clientWidth` is a rounded integer; a column without a 1 px safety margin exceeds a fractional container.
  describe('horizontal overflow (fit modes)', () => {
    const widthDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
    const heightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
    const restore = (name: string, desc: PropertyDescriptor | undefined): void => {
      if (desc === undefined) Reflect.deleteProperty(HTMLElement.prototype, name);
      else Object.defineProperty(HTMLElement.prototype, name, desc);
    };
    beforeEach(() => {
      // With real content at 637.2 px the browser reports `clientWidth` = 638 (200%, Smithy).
      Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
        configurable: true,
        get(this: HTMLElement) {
          return this.classList.contains('bs-rd-continuous') ? 638 : 0;
        },
      });
      Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
        configurable: true,
        get(this: HTMLElement) {
          return this.classList.contains('bs-rd-continuous') ? 320 : 0;
        },
      });
    });
    afterEach(() => {
      restore('clientWidth', widthDesc);
      restore('clientHeight', heightDesc);
    });

    function renderAt(zoom: number): HTMLElement {
      const { opened } = fakePdf(3);
      const hostRef = createRef<HTMLDivElement | null>();
      const { container } = render(
        <ContinuousView
          hostRef={hostRef}
          opened={opened}
          pageCount={3}
          startPage={1}
          zoom={zoom}
          pageTheme="paper"
          loading={false}
          noBookOpen={false}
          pageError={null}
          onPageChange={vi.fn()}
        />,
      );
      return container;
    }

    it('fit_width_column_stays_inside_the_rounded_client_width', () => {
      const container = renderAt(1);
      const content = container.querySelector<HTMLElement>('.bs-rd-continuous-content');
      const page = container.querySelector<HTMLElement>('[data-bs-page-index]');
      // The real equivalent of a 638 px clientWidth may be 637.2: the column is 637 px (<= 637.2).
      expect(parseFloat(content?.style.width ?? '')).toBe(637);
      expect(parseFloat(page?.style.width ?? '')).toBe(637);
      expect(parseFloat(page?.style.left ?? '')).toBe(0);
    });

    it('fit_page_zoom_never_widens_the_column_and_centers_the_page', () => {
      const container = renderAt(0.4);
      const content = container.querySelector<HTMLElement>('.bs-rd-continuous-content');
      const page = container.querySelector<HTMLElement>('[data-bs-page-index]');
      const pageWidth = parseFloat(page?.style.width ?? '');
      expect(parseFloat(content?.style.width ?? '')).toBeLessThanOrEqual(637.2);
      expect(pageWidth).toBeCloseTo(637 * 0.4, 5);
      const left = parseFloat(page?.style.left ?? '');
      expect(left).toBeGreaterThan(0);
      expect(left + pageWidth).toBeLessThanOrEqual(638);
    });

    it('a_deliberate_zoom_above_one_keeps_horizontal_scrolling_available', () => {
      const container = renderAt(1.5);
      const content = container.querySelector<HTMLElement>('.bs-rd-continuous-content');
      const page = container.querySelector<HTMLElement>('[data-bs-page-index]');
      expect(parseFloat(content?.style.width ?? '')).toBeCloseTo(637 * 1.5, 5);
      expect(parseFloat(page?.style.left ?? '')).toBe(0);
    });
  });
});

/**
 * free zoom. In continuous mode the zoom point (page, in-page position) stays in place on both
 * axes with its anchor; a page that does not fit scrolls horizontally; the PDF desk has two side margins.
 */
describe('ContinuousView — serbest yakınlaştırma (ADR-064)', () => {
  const widthDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
  const heightDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
  const restore = (name: string, desc: PropertyDescriptor | undefined): void => {
    if (desc === undefined) Reflect.deleteProperty(HTMLElement.prototype, name);
    else Object.defineProperty(HTMLElement.prototype, name, desc);
  };
  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains('bs-rd-continuous') ? 1001 : 0;
      },
    });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains('bs-rd-continuous') ? 700 : 0;
      },
    });
  });
  afterEach(() => {
    restore('clientWidth', widthDesc);
    restore('clientHeight', heightDesc);
  });

  function view(
    hostRef: RefObject<HTMLDivElement | null>,
    handle: RefObject<ContinuousViewHandle | null>,
    pdf: OpenedPdf,
    zoom: number,
    tableMargin = false,
  ): ReactNode {
    return (
      <ContinuousView
        ref={handle}
        hostRef={hostRef}
        opened={pdf}
        pageCount={pdf.pageCount}
        startPage={1}
        zoom={zoom}
        tableMargin={tableMargin}
        pageTheme="paper"
        loading={false}
        noBookOpen={false}
        pageError={null}
        onPageChange={vi.fn()}
      />
    );
  }

  /** (page, in-page fractions) under the point; read from the page box in the DOM. */
  function underPoint(
    host: HTMLElement,
    container: HTMLElement,
    point: { x: number; y: number },
  ): { page: number; fy: number; fx: number } {
    let found: { page: number; fy: number; fx: number } | null = null;
    for (const node of container.querySelectorAll<HTMLElement>('[data-bs-page-index]')) {
      const top = Number.parseFloat(node.style.top);
      const left = Number.parseFloat(node.style.left);
      const width = Number.parseFloat(node.style.width);
      const height = Number.parseFloat(node.style.height);
      const y = host.scrollTop + point.y;
      if (y >= top && y <= top + height) {
        found = {
          page: Number(node.dataset.bsPageIndex),
          fy: (y - top) / height,
          fx: (host.scrollLeft + point.x - left) / width,
        };
      }
    }
    if (found === null) throw new Error('No page under the point.');
    return found;
  }

  it('zoom_in_keeps_the_point_under_the_cursor_in_both_axes', async () => {
    const { opened } = fakePdf(40);
    const hostRef = createRef<HTMLDivElement | null>();
    const handle = createRef<ContinuousViewHandle | null>();
    const { container, rerender } = render(view(hostRef, handle, opened, 1));
    await waitFor(() => expect(handle.current).not.toBeNull());
    const host = readerHost(container);

    host.scrollTop = 2300;
    fireEvent.scroll(host);
    const point = { x: 400, y: 260 };
    const before = underPoint(host, container, point);

    act(() => handle.current?.captureZoomAnchor(point));
    rerender(view(hostRef, handle, opened, 2.5));
    await waitFor(() => {
      const after = underPoint(host, container, point);
      expect(after.page).toBe(before.page);
      expect(after.fy).toBeCloseTo(before.fy, 2);
      expect(after.fx).toBeCloseTo(before.fx, 2);
    });
    // Actually scrolled horizontally (the page is wider than the window).
    expect(host.scrollLeft).toBeGreaterThan(0);

    // Zooming out also keeps the point (the page is narrower than the window: horizontal scroll 0, page centered).
    const mid = underPoint(host, container, point);
    act(() => handle.current?.captureZoomAnchor(point));
    rerender(view(hostRef, handle, opened, 0.4));
    await waitFor(() => {
      const after = underPoint(host, container, point);
      expect(after.page).toBe(mid.page);
      expect(after.fy).toBeCloseTo(mid.fy, 1);
    });
    expect(host.scrollLeft).toBe(0);
  });

  it('small_pages_are_centered_on_the_table', async () => {
    const { opened } = fakePdf(3);
    const hostRef = createRef<HTMLDivElement | null>();
    const handle = createRef<ContinuousViewHandle | null>();
    const { container } = render(view(hostRef, handle, opened, 0.5));
    await waitFor(() => expect(container.querySelector('[data-bs-page-index="1"]')).not.toBeNull());
    const page = container.querySelector<HTMLElement>('[data-bs-page-index="1"]');
    const width = Number.parseFloat(page?.style.width ?? '');
    const left = Number.parseFloat(page?.style.left ?? '');
    // Centered horizontally: the gaps on both sides (1001 px container) differ by at most 1 px.
    expect(Math.abs(left - (1001 - width - left))).toBeLessThanOrEqual(1);
  });

  it('pdf_table_leaves_side_margins_at_fit_width_and_keeps_them_when_zoomed', async () => {
    const { opened } = fakePdf(3);
    const hostRef = createRef<HTMLDivElement | null>();
    const handle = createRef<ContinuousViewHandle | null>();
    const margin = 6 * artPx();
    const { container, rerender } = render(view(hostRef, handle, opened, 1, true));
    await waitFor(() => expect(container.querySelector('[data-bs-page-index="1"]')).not.toBeNull());
    let page = container.querySelector<HTMLElement>('[data-bs-page-index="1"]');
    expect(Number.parseFloat(page?.style.left ?? '')).toBe(margin);
    expect(Number.parseFloat(page?.style.width ?? '')).toBe(1000 - 2 * margin);

    rerender(view(hostRef, handle, opened, 2, true));
    await waitFor(() => {
      page = container.querySelector<HTMLElement>('[data-bs-page-index="1"]');
      expect(Number.parseFloat(page?.style.width ?? '')).toBe(2 * (1000 - 2 * margin));
    });
    const content = container.querySelector<HTMLElement>('.bs-rd-continuous-content');
    expect(Number.parseFloat(content?.style.width ?? '')).toBe(
      2 * (1000 - 2 * margin) + 2 * margin,
    );
    expect(Number.parseFloat(page?.style.left ?? '')).toBe(margin);
  });

  it('pan_line_scrolls_horizontally_only_when_the_content_overflows', async () => {
    const { opened } = fakePdf(3);
    const hostRef = createRef<HTMLDivElement | null>();
    const handle = createRef<ContinuousViewHandle | null>();
    const { container } = render(view(hostRef, handle, opened, 1));
    await waitFor(() => expect(handle.current).not.toBeNull());
    const host = readerHost(container);
    Object.defineProperty(host, 'scrollWidth', { configurable: true, value: 1001 });
    expect(handle.current?.panLine(1)).toBe(false);
    Object.defineProperty(host, 'scrollWidth', { configurable: true, value: 2500 });
    expect(handle.current?.panLine(1)).toBe(true);
    expect(host.scrollLeft).toBeGreaterThan(0);
    const after = host.scrollLeft;
    expect(handle.current?.panLine(-1)).toBe(true);
    expect(host.scrollLeft).toBeLessThan(after);
  });

  it('stale_canvases_are_stretched_immediately_and_redrawn_only_after_the_settle_delay', async () => {
    const { opened, calls } = fakePdf(3);
    const hostRef = createRef<HTMLDivElement | null>();
    const handle = createRef<ContinuousViewHandle | null>();
    const { container, rerender } = render(view(hostRef, handle, opened, 1));
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    const initial = calls.length;
    rerender(view(hostRef, handle, opened, 3));
    const stale = container.querySelector<HTMLElement>('.bs-rd-continuous-page-host > .bs-page');
    expect(stale?.style.transform).toMatch(/scale\(3/);
    // No new draw started before the settle time; it starts after and draws at the new width.
    expect(calls.length).toBe(initial);
    await waitFor(() => expect(calls.length).toBeGreaterThan(initial), { timeout: 2000 });
    expect(calls.at(-1)?.zoom).toBe(3);
  });
});
