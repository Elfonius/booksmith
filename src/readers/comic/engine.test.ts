// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { ReaderEngineError, isTextEngine } from '../engine';
import {
  COMIC_CAPABILITIES,
  MAX_DECODE_EDGE,
  MAX_FULL_DECODE_PIXELS,
  MAX_SOURCE_PIXELS,
  PAGE_CACHE_MAX_ENTRIES,
  POINTS_PER_PIXEL,
  THUMBNAIL_FULL_DECODE_PIXELS,
  decodeTargetFor,
  openComic,
  type ComicEngineDeps,
  type ComicOpenInfo,
  type DecodedImage,
  type PageBytes,
  type PageMetrics,
} from './engine';

const be32 = (value: number): number[] => [
  (value >>> 24) & 0xff,
  (value >>> 16) & 0xff,
  (value >>> 8) & 0xff,
  value & 0xff,
];

/** Fake PNG bytes whose header `readImageSize` can read. */
function png(width: number, height: number): PageBytes {
  const bytes = Uint8Array.from([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    ...be32(13),
    0x49,
    0x48,
    0x44,
    0x52,
    ...be32(width),
    ...be32(height),
  ]);
  return { bytes, mime: 'image/png' };
}

const comicCss = readFileSync(resolve(process.cwd(), 'src/readers/comic/comic.css'), 'utf8');

const INFO: ComicOpenInfo = {
  page_count: 5,
  title: 'Seri #1',
  author: 'S. Dumas',
  right_to_left: false,
};

interface Harness {
  deps: ComicEngineDeps;
  fetched: string[];
  decodes: Array<{ target: { width: number; height: number } | null; closed: boolean }>;
  painted: Array<{ width: number; height: number }>;
}

/** Fake dependencies: no network/decoder/canvas; calls are recorded. */
function harness(
  size: () => { width: number; height: number } = () => ({ width: 1200, height: 1800 }),
): Harness {
  const fetched: string[] = [];
  const decodes: Harness['decodes'] = [];
  const painted: Harness['painted'] = [];
  const deps: ComicEngineDeps = {
    fetchPage(url, signal) {
      fetched.push(url);
      if (signal?.aborted) return Promise.reject(new ReaderEngineError('aborted', 'aborted'));
      const dims = size();
      return Promise.resolve(png(dims.width, dims.height));
    },
    decode(_page, target) {
      const dims = size();
      const record = { target, closed: false };
      decodes.push(record);
      const image: DecodedImage = {
        width: target?.width ?? dims.width,
        height: target?.height ?? dims.height,
        close: () => {
          record.closed = true;
        },
      };
      return Promise.resolve(image);
    },
    paint(canvas) {
      painted.push({ width: canvas.width, height: canvas.height });
    },
  };
  return { deps, fetched, decodes, painted };
}

describe('openComic', () => {
  it('reports a fixed-page, text-less engine with a direction option', () => {
    const { deps } = harness();
    const comic = openComic('book-1', INFO, deps);
    expect(comic.kind).toBe('comic');
    expect(comic.capabilities).toEqual(COMIC_CAPABILITIES);
    expect(comic.capabilities).toEqual({ text: false, outline: false, readingDirection: true });
    expect(comic.pageCount).toBe(5);
    expect(isTextEngine(comic)).toBe(false);
  });

  it('rejects bad book ids and empty archives', () => {
    const { deps } = harness();
    expect(() => openComic('../x', INFO, deps)).toThrow(TypeError);
    expect(() => openComic('book-1', { ...INFO, page_count: 0 }, deps)).toThrow(
      expect.objectContaining({ code: 'no-pages' }),
    );
  });

  it('maps ComicInfo to metadata and the preferred direction', async () => {
    const { deps } = harness();
    const comic = openComic('book-1', { ...INFO, right_to_left: true }, deps);
    expect(await comic.readMetadata()).toEqual({
      title: 'Seri #1',
      author: 'S. Dumas',
      pageCount: 5,
      direction: 'rtl',
    });
    expect(comic.defaultDirection).toBe('rtl');
    expect(await comic.readOutline()).toEqual([]);
    const plain = openComic('book-1', INFO, deps);
    expect((await plain.readMetadata()).direction).toBeNull();
    expect(plain.defaultDirection).toBe('ltr');
  });
});

describe('renderPageView', () => {
  it('draws the page into a host sized by the fit box (page units = 0.75 x pixels)', async () => {
    const { deps, fetched, painted } = harness();
    const comic = openComic('book-1', INFO, deps);
    const host = document.createElement('div');
    host.append(document.createElement('span'));
    const view = await comic.renderPageView(host, 2, {
      fit: { width: 600, height: 600 * 16, maxScale: Number.POSITIVE_INFINITY, zoom: 1 },
      replace: true,
    });
    // 1200 px × 0.75 = 900 pt; fit width: 600 / 900.
    expect(view.scale).toBeCloseTo(600 / (1200 * POINTS_PER_PIXEL));
    expect(view.width).toBeCloseTo(600);
    expect(view.height).toBeCloseTo(900);
    expect(view.pageNumber).toBe(2);
    expect(view.container.className).toContain('bs-page-comic');
    expect(view.canvas.className).toBe('bs-comic-canvas');
    expect(host.children).toHaveLength(1);
    expect(host.firstElementChild).toBe(view.container);
    expect(fetched).toEqual(['http://bsasset.localhost/book/book-1/page/2']);
    expect(painted).toHaveLength(1);
    // Base scales are carried for percent and fit width.
    expect(view.metrics.fitWidthScale).toBeCloseTo(600 / 900);
    expect(view.metrics.textLayerMs).toBe(0);
    // No text layer.
    expect('hitRects' in view).toBe(false);
  });

  it('preserves the aspect ratio for fit page and fills the column for fit width', async () => {
    const { deps } = harness();
    const comic = openComic('book-1', INFO, deps);
    const page = await comic.renderPageView(document.createElement('div'), 1, {
      fit: { width: 800, height: 900, maxScale: Number.POSITIVE_INFINITY, zoom: 1 },
    });
    // Fit page: 900×1350 pt → full height in an 800×900 box, aspect ratio preserved.
    expect(page.width).toBeCloseTo(600);
    expect(page.height).toBeCloseTo(900);
    expect(page.width / page.height).toBeCloseTo(1200 / 1800);

    const widthFill = await comic.renderPageView(document.createElement('div'), 2, {
      fit: {
        width: 800,
        height: 800 * 16,
        maxScale: Number.POSITIVE_INFINITY,
        zoom: 1,
      },
    });
    // Fit width: fills the column, height comes from the ratio.
    expect(widthFill.width).toBeCloseTo(800);
    expect(widthFill.height).toBeCloseTo(1200);
    expect(widthFill.width / widthFill.height).toBeCloseTo(1200 / 1800);
  });

  it('zoom multiplies the fit-page scale; the canvas follows device pixels under the cap', async () => {
    const { deps, painted } = harness();
    const comic = openComic('book-1', INFO, deps);
    const host = document.createElement('div');
    const view = await comic.renderPageView(host, 1, {
      fit: { width: 800, height: 900, maxScale: 2, zoom: 2 },
    });
    // Fit page: min(800/900, 900/1350, 2) = 0.667; zoom 2 → 1.333 (= 100% actual size).
    expect(view.scale).toBeCloseTo(2 * (900 / 1350));
    expect(view.width).toBeCloseTo(1200 * ((2 * 900) / 1350) * POINTS_PER_PIXEL);
    expect(painted[0]?.width).toBe(Math.floor(view.width * (window.devicePixelRatio || 1)));
  });

  it('caches page bytes so a zoom re-render does not hit the protocol again', async () => {
    const { deps, fetched } = harness();
    const comic = openComic('book-1', INFO, deps);
    const host = document.createElement('div');
    await comic.renderPageView(host, 3, { fit: { width: 500, height: 500 } });
    await comic.renderPageView(host, 3, { fit: { width: 500, height: 500, zoom: 1.5 } });
    expect(fetched).toEqual(['http://bsasset.localhost/book/book-1/page/3']);
  });

  it('keeps the byte cache bounded', async () => {
    const { deps, fetched } = harness();
    const comic = openComic('book-1', { ...INFO, page_count: 20 }, deps);
    const host = document.createElement('div');
    const last = PAGE_CACHE_MAX_ENTRIES + 2;
    for (let page = 1; page <= last; page += 1) {
      await comic.renderPageView(host, page, { fit: { width: 100, height: 100 } });
    }
    // The oldest page dropped from the cache: it is requested again; the newest is still in the cache.
    await comic.renderPageView(host, 1, { fit: { width: 100, height: 100 } });
    await comic.renderPageView(host, last, { fit: { width: 100, height: 100 } });
    expect(fetched.filter((url) => url.endsWith('/page/1'))).toHaveLength(2);
    expect(fetched.filter((url) => url.endsWith(`/page/${last}`))).toHaveLength(1);
  });

  it('closes every decoded image (no leaked bitmaps), also on abort', async () => {
    const { deps, decodes } = harness();
    const comic = openComic('book-1', INFO, deps);
    const host = document.createElement('div');
    await comic.renderPageView(host, 1, { fit: { width: 500, height: 500 } });
    expect(decodes.map((entry) => entry.closed)).toEqual([true]);

    const controller = new AbortController();
    const pending = comic.renderPageView(host, 2, {
      fit: { width: 500, height: 500 },
      signal: controller.signal,
    });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'aborted' });
    expect(decodes.every((entry) => entry.closed)).toBe(true);
  });

  it('an aborted render leaves the host untouched', async () => {
    const { deps } = harness();
    const comic = openComic('book-1', INFO, deps);
    const host = document.createElement('div');
    const previous = document.createElement('div');
    host.append(previous);
    const controller = new AbortController();
    controller.abort();
    await expect(
      comic.renderPageView(host, 1, { replace: true, signal: controller.signal }),
    ).rejects.toMatchObject({ code: 'aborted' });
    expect(host.firstElementChild).toBe(previous);
  });

  it('rejects out-of-range pages without touching the network', async () => {
    const { deps, fetched } = harness();
    const comic = openComic('book-1', INFO, deps);
    const host = document.createElement('div');
    for (const bad of [0, 6, 1.5, Number.NaN]) {
      await expect(comic.renderPageView(host, bad)).rejects.toMatchObject({
        code: 'page-out-of-range',
      });
    }
    expect(fetched).toEqual([]);
  });

  it('refuses a page whose header claims too many pixels before decoding', async () => {
    const side = Math.ceil(Math.sqrt(MAX_SOURCE_PIXELS)) + 10;
    const { deps, decodes } = harness(() => ({ width: side, height: side }));
    const comic = openComic('book-1', INFO, deps);
    await expect(
      comic.renderPageView(document.createElement('div'), 1, { fit: { width: 500, height: 500 } }),
    ).rejects.toMatchObject({ code: 'image-too-large' });
    expect(decodes).toHaveLength(0);
  });

  it('decodes every page at no more than the display size', async () => {
    const side = Math.ceil(Math.sqrt(MAX_FULL_DECODE_PIXELS)) + 50; // ≈ 5,050 px square
    const big = harness(() => ({ width: side, height: side }));
    const bigComic = openComic('book-1', INFO, big.deps);
    const view = await bigComic.renderPageView(document.createElement('div'), 1, {
      fit: { width: 400, height: 400 },
    });
    expect(big.decodes).toHaveLength(1);
    expect(big.decodes[0]?.target).toEqual({
      width: view.canvas.width,
      height: view.canvas.height,
    });

    const small = harness();
    const smallComic = openComic('book-1', INFO, small.deps);
    await smallComic.renderPageView(document.createElement('div'), 1, {
      fit: { width: 400, height: 400 },
    });
    // A 1200x1800 page fits a 266x400 canvas: decode at screen size, not full size.
    expect(small.decodes[0]?.target).toEqual({ width: 266, height: 400 });

    // The target is never larger than the natural size (no upscaling).
    const tiny = harness(() => ({ width: 100, height: 150 }));
    const tinyComic = openComic('book-1', INFO, tiny.deps);
    await tinyComic.renderPageView(document.createElement('div'), 1, {
      fit: { width: 400, height: 400 },
    });
    const tinyTarget = tiny.decodes[0]?.target;
    expect(tinyTarget === null || (tinyTarget?.width ?? 0) <= 100).toBe(true);
  });

  it('caps the decode target long edge and reports page metrics', async () => {
    const { deps, decodes } = harness(() => ({ width: 6000, height: 9000 }));
    const seen: PageMetrics[] = [];
    const comic = openComic('book-1', INFO, deps, { onPageMetrics: (m) => seen.push(m) });
    await comic.renderPageView(document.createElement('div'), 2, {
      fit: { width: 3000, height: 6000 },
    });
    const target = decodes[0]?.target;
    expect(target).not.toBeNull();
    expect(Math.max(target?.width ?? 0, target?.height ?? 0)).toBeLessThanOrEqual(MAX_DECODE_EDGE);
    expect(decodes[0]?.closed).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ page: 2, width: 6000, height: 9000 });
  });

  it('decodeTargetFor only ever shrinks and never exceeds the edge cap', () => {
    expect(decodeTargetFor({ width: 800, height: 1200 }, { width: 800, height: 1200 })).toBeNull();
    expect(decodeTargetFor({ width: 800, height: 1200 }, { width: 400, height: 600 })).toEqual({
      width: 400,
      height: 600,
    });
    const huge = decodeTargetFor({ width: 9000, height: 12000 }, { width: 5000, height: 7000 });
    expect(Math.max(huge?.width ?? 0, huge?.height ?? 0)).toBe(MAX_DECODE_EDGE);
  });
});

describe('renderThumbnail and close', () => {
  it('draws a low-scale thumbnail that keeps the page aspect ratio', async () => {
    const { deps, painted } = harness();
    const comic = openComic('book-1', INFO, deps);
    const canvas = document.createElement('canvas');
    const metrics = await comic.renderThumbnail(1, canvas, { width: 90 });
    expect(metrics.width).toBe(90);
    expect(metrics.height).toBe(135);
    expect(canvas.width).toBe(90);
    expect(canvas.height).toBe(135);
    expect(painted).toEqual([{ width: 90, height: 135 }]);
  });

  it('decodes a large page to the thumbnail size instead of a full-size bitmap', async () => {
    // 4000 x 6000 = 24 MP: a full decode would be ≈ 96 MB RGBA, so decode at 90 px wide.
    const { deps, decodes } = harness(() => ({ width: 4000, height: 6000 }));
    expect(4000 * 6000).toBeGreaterThan(THUMBNAIL_FULL_DECODE_PIXELS);
    const comic = openComic('book-1', INFO, deps);
    await comic.renderThumbnail(1, document.createElement('canvas'), { width: 90 });
    expect(decodes).toHaveLength(1);
    expect(decodes[0]?.target).toEqual({ width: 90, height: 135 });
    expect(decodes[0]?.closed).toBe(true);
  });

  it('a closed engine refuses further renders and aborts the one in flight', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const seen: AbortSignal[] = [];
    const deps: ComicEngineDeps = {
      async fetchPage(_url, signal) {
        if (signal !== undefined) seen.push(signal);
        await gate;
        if (signal?.aborted) throw new ReaderEngineError('aborted', 'aborted');
        return png(100, 100);
      },
      decode: vi.fn(),
      paint: vi.fn(),
    };
    const comic = openComic('book-1', INFO, deps);
    const pending = comic.renderPageView(document.createElement('div'), 1);
    await Promise.resolve();
    await comic.close();
    expect(seen[0]?.aborted).toBe(true);
    release();
    await expect(pending).rejects.toBeInstanceOf(ReaderEngineError);
    await expect(comic.renderPageView(document.createElement('div'), 1)).rejects.toMatchObject({
      code: 'closed',
    });
  });
});

describe('comic page frame', () => {
  it('uses the image itself as the page, on the reading-area background', () => {
    // No paper page frame, paper fill or padding.
    expect(comicCss).toMatch(
      /\.bs-rd\[data-bs-kind='comic'\] \.bs-rd-sheet\s*\{[^}]*background:\s*transparent;[^}]*box-shadow:\s*none/s,
    );
    expect(comicCss).toMatch(
      /\.bs-rd\[data-bs-kind='comic'\] \.bs-rd-page-host\s*\{[^}]*inset:\s*0/s,
    );
    expect(comicCss).toMatch(
      /\.bs-rd\[data-bs-kind='comic'\] \.bs-rd-continuous\s*\{[^}]*background:\s*transparent/s,
    );
    expect(comicCss).toMatch(
      /\.bs-rd\[data-bs-kind='comic'\] \.bs-rd-continuous-page\s*\{[^}]*background:\s*transparent;[^}]*box-shadow:\s*none/s,
    );
    // No paper-size limit: fit uses the visible area/column.
    expect(comicCss).toMatch(
      /\.bs-rd\[data-bs-kind='comic'\] \.bs-rd-sheet\s*\{[^}]*max-width:\s*none/s,
    );
  });

  it('centers a small continuous page once, in the component (no second auto-margin centering; ADR-064)', () => {
    // The content box fills the container and `pageLeftOffset` centers the page; `margin-inline: auto` would be a second centering and
    // push the page right.
    expect(comicCss).not.toMatch(/bs-rd-continuous-content\s*\{[^}]*margin-inline/s);
  });
});
