// @vitest-environment jsdom
/**
 * PDF margin crop in the continuous view.
 *
 * The fake engine imitates the real engine's crop contract: the page is fitted to the cropped box, the full-size
 * `.bs-page` goes into a crop window (`applyCropWindow`), the view reports the cropped `width/height`.
 */

import { createRef, type ReactNode } from 'react';
import { render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { PageCrop, PageViewOptions } from '../../readers/engine';
import type { OpenedPdf, PdfPageView } from '../../readers/pdf/engine';
import { applyCropWindow, croppedSize, cropKey } from '../../readers/pdf/crop';
import { ContinuousView } from './ContinuousView';

const BASE = { width: 600, height: 800 };

function fakePdf(pageCount: number): {
  opened: OpenedPdf;
  crops: Array<PageCrop | null | undefined>;
} {
  const crops: Array<PageCrop | null | undefined> = [];
  const opened = {
    kind: 'pdf',
    capabilities: { text: true, outline: true, readingDirection: false, pageCrop: true },
    bookId: 'b1',
    sizeBytes: 1,
    mode: 'url',
    pageCount,
    openMs: 0,
    async renderPageView(host: HTMLElement, pageNumber: number, options?: PageViewOptions) {
      if (options?.signal?.aborted === true) throw new Error('aborted');
      crops.push(options?.crop);
      const cropped = options?.crop ?? null;
      const shown = croppedSize(BASE, cropped);
      const fit = options?.fit;
      const scale = fit === undefined ? 1 : (fit.width / shown.width) * (fit.zoom ?? 1);
      const container = document.createElement('div');
      container.className = 'bs-page';
      container.style.width = `${BASE.width * scale}px`;
      container.style.height = `${BASE.height * scale}px`;
      const placed =
        cropped === null
          ? container
          : applyCropWindow(container, BASE.width * scale, BASE.height * scale, cropped);
      host.replaceChildren(placed);
      const view = {
        pageNumber,
        scale,
        dpr: 1,
        width: shown.width * scale,
        height: shown.height * scale,
        viewport: {} as PdfPageView['viewport'],
        container,
        canvas: document.createElement('canvas'),
        textLayer: null,
        highlightLayer: document.createElement('div'),
        searchLayer: document.createElement('div'),
        text: '',
        metrics: {
          width: shown.width * scale,
          height: shown.height * scale,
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
        hitRects: () => [],
        paintHighlights: () => [],
        paintSearchHits: () => [],
        clearSearchHits: () => undefined,
        setHighlights: () => [],
        clearHighlights: () => undefined,
      } satisfies PdfPageView;
      return view;
    },
    async renderThumbnail(_p: number, canvas: HTMLCanvasElement) {
      canvas.width = 1;
      canvas.height = 1;
      return { width: 1, height: 1, scale: 1 };
    },
    async pageText() {
      return '';
    },
    async readMetadata() {
      return { title: null, author: null, pageCount };
    },
    async readOutline() {
      return [];
    },
    onSelection: () => () => undefined,
    setHighlights: () => [],
    onHighlightActivated: () => () => undefined,
    async close() {
      // The fake document close has no side effects.
    },
  } as unknown as OpenedPdf;
  return { opened, crops };
}

function view(
  opened: OpenedPdf,
  crop: PageCrop | null,
  overlay = false,
  position?: { start: number; onPosition: (page: number, ratio: number) => void },
): ReactNode {
  return (
    <ContinuousView
      hostRef={createRef<HTMLDivElement | null>()}
      opened={opened}
      pageCount={opened.pageCount}
      startPage={1}
      startRatio={position?.start}
      onPositionChange={position?.onPosition}
      zoom={1}
      crop={crop}
      pageTheme="paper"
      loading={false}
      noBookOpen={false}
      pageError={null}
      renderPageOverlay={overlay ? () => <div data-test-overlay="" /> : undefined}
    />
  );
}

const CROP: PageCrop = { l: 0.1, t: 0.05, r: 0.2, b: 0.05 };

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 768 });
});

describe('ContinuousView kenar kırpma', () => {
  it('crop motora iletilir ve sayfa kutusu kırpılmış en/boy oranıyla yerleşir', async () => {
    const { opened, crops } = fakePdf(3);
    const { container } = render(view(opened, CROP));
    await waitFor(() => expect(container.querySelectorAll('.bs-page-crop')).toHaveLength(3), {
      timeout: 3000,
    });
    expect(crops.every((crop) => cropKey(crop) === cropKey(CROP))).toBe(true);
    const slot = container.querySelector<HTMLElement>('[data-bs-page-index="1"]');
    expect(slot).not.toBeNull();
    // Width is the column (1024); height from the 420 × 720 ratio: 1024 × 720 / 420.
    expect(parseFloat(slot!.style.width)).toBeCloseTo(1024);
    expect(parseFloat(slot!.style.height)).toBeCloseTo((1024 * 720) / 420, 1);
    // The layout does not jump after the measurement completes either (the full size is recovered from the crop).
    await sleep(60);
    expect(parseFloat(slot!.style.height)).toBeCloseTo((1024 * 720) / 420, 1);
  });

  it('kırpma yokken kırpma penceresi ve katman çerçevesi yoktur', async () => {
    const { opened, crops } = fakePdf(2);
    const { container } = render(view(opened, null, true));
    await waitFor(() => expect(crops.length).toBeGreaterThanOrEqual(2), { timeout: 3000 });
    expect(container.querySelector('.bs-page-crop')).toBeNull();
    expect(container.querySelector('.bs-rd-crop-frame')).toBeNull();
    expect(container.querySelector('[data-test-overlay]')).not.toBeNull();
    const slot = container.querySelector<HTMLElement>('[data-bs-page-index="1"]');
    expect(parseFloat(slot!.style.height)).toBeCloseTo((1024 * 800) / 600, 1);
  });

  it('bölge katmanı TAM sayfa kutusunda durur: çerçeve tam boyutta ve kaymış, dış kap keser', async () => {
    const { opened } = fakePdf(2);
    const { container } = render(view(opened, CROP, true));
    await waitFor(() => expect(container.querySelector('.bs-rd-crop-frame')).not.toBeNull(), {
      timeout: 3000,
    });
    const frame = container.querySelector<HTMLElement>(
      '[data-bs-page-index="1"] .bs-rd-crop-frame',
    );
    const slot = container.querySelector<HTMLElement>('[data-bs-page-index="1"]');
    expect(frame).not.toBeNull();
    const slotWidth = parseFloat(slot!.style.width);
    const slotHeight = parseFloat(slot!.style.height);
    const fullWidth = slotWidth / (1 - CROP.l - CROP.r);
    const fullHeight = slotHeight / (1 - CROP.t - CROP.b);
    expect(parseFloat(frame!.style.width)).toBeCloseTo(fullWidth, 1);
    expect(parseFloat(frame!.style.height)).toBeCloseTo(fullHeight, 1);
    expect(parseFloat(frame!.style.left)).toBeCloseTo(-CROP.l * fullWidth, 1);
    expect(parseFloat(frame!.style.top)).toBeCloseTo(-CROP.t * fullHeight, 1);
    // The layer covers the same box as the full-page container in the crop window (the container shift is −l·W, −t·H).
    const page = container.querySelector<HTMLElement>('[data-bs-page-index="1"] .bs-page');
    expect(page).not.toBeNull();
    expect(parseFloat(page!.style.left)).toBeCloseTo(parseFloat(frame!.style.left), 1);
    expect(parseFloat(page!.style.top)).toBeCloseTo(parseFloat(frame!.style.top), 1);
    expect(parseFloat(page!.style.width)).toBeCloseTo(parseFloat(frame!.style.width), 1);
    expect(frame!.closest('[data-bs-crop-clip]')).not.toBeNull();
    expect(frame!.querySelector('[data-test-overlay]')).not.toBeNull();
  });

  it('kırpma değişince çizili sayfalar yeni kırpmayla yeniden çizilir', async () => {
    const { opened, crops } = fakePdf(2);
    const { container, rerender } = render(view(opened, null));
    await waitFor(() => expect(crops.length).toBeGreaterThanOrEqual(2), { timeout: 3000 });
    const before = crops.length;
    rerender(view(opened, CROP));
    await waitFor(
      () => expect(crops.slice(before).some((c) => cropKey(c) === cropKey(CROP))).toBe(true),
      { timeout: 3000 },
    );
    await waitFor(() => expect(container.querySelectorAll('.bs-page-crop')).toHaveLength(2), {
      timeout: 3000,
    });
    // When the crop is removed the window goes away too.
    const mid = crops.length;
    rerender(view(opened, null));
    await waitFor(() => expect(crops.slice(mid).some((c) => c === null)).toBe(true), {
      timeout: 3000,
    });
    await waitFor(() => expect(container.querySelector('.bs-page-crop')).toBeNull(), {
      timeout: 3000,
    });
  });

  it('aynı oranlarda yeni nesne yeniden çizim tetiklemez', async () => {
    const { opened, crops } = fakePdf(2);
    const { rerender } = render(view(opened, CROP));
    await waitFor(() => expect(crops.length).toBeGreaterThanOrEqual(2), { timeout: 3000 });
    await sleep(60);
    const before = crops.length;
    rerender(view(opened, { ...CROP }));
    await sleep(80);
    expect(crops.length).toBe(before);
  });
});

describe('ContinuousView kalıcı konum (ADR-061)', () => {
  it('bildirilen ve açılışta uygulanan sayfa-içi oran TAM sayfa oranıdır (kırpmayla değişmez)', async () => {
    for (const crop of [null, CROP]) {
      const { opened, crops } = fakePdf(3);
      const onPosition = vi.fn<(page: number, ratio: number) => void>();
      render(view(opened, crop, false, { start: 0.5, onPosition }));
      await waitFor(() => expect(crops.length).toBeGreaterThanOrEqual(2), { timeout: 3000 });
      await sleep(80);
      const last = onPosition.mock.calls.at(-1);
      expect(last?.[0]).toBe(1);
      // At open half the full page was targeted: the same full-page ratio is reported in the cropped box too.
      expect(last?.[1]).toBeCloseTo(0.5, 1);
    }
  });
});
