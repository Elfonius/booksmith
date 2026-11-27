import { describe, expect, it } from 'vitest';

import {
  createMockIpc,
  isIpcError,
  type AnnotationSummary,
  type BookSummary,
  type Ipc,
} from '../../ipc';
import {
  highlightsFromAnnotations,
  loadHighlights,
  loadHighlightsOrEmpty,
  saveSelectionHighlight,
  specsForPage,
} from './highlights';
import { paintHighlightsSafely } from './engine';
import type { PdfLocator } from './locator';

// Persistence helpers: with the IPC mock adapter, without the DOM/PDF.js.

const BOOK: BookSummary = {
  id: 'b1',
  title: 'Kitap',
  format: 'pdf',
  file_size: 4096,
  quick_hash: 'q:b1',
  last_opened_at: null,
  added_at: '2026-10-01T10:00:00Z',
  author: null,
  page_count: null,
  current_page: null,
  progress: null,
  missing: false,
};

function locator(page: number, quote = 'Işık'): PdfLocator {
  return {
    v: 1,
    type: 'pdf',
    page,
    page_label: String(page),
    page_size: { w: 612, h: 792 },
    rotation: 0,
    segments: [{ page, rects: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.02 }] }],
    quote,
    prefix: '',
    suffix: '',
  };
}

function annotation(overrides: Partial<AnnotationSummary> = {}): AnnotationSummary {
  return {
    id: 'a1',
    book_id: 'b1',
    kind: 'highlight',
    color: 'yellow',
    quote: 'Işık',
    note: null,
    locator_json: JSON.stringify(locator(3)),
    anchored_hash: 'q:b1',
    created_at: '2026-10-29T12:00:00Z',
    ...overrides,
  };
}

describe('highlightsFromAnnotations', () => {
  it('highlight satırlarını locatorlarıyla çözer', () => {
    const loaded = highlightsFromAnnotations([annotation(), annotation({ id: 'a2' })]);
    expect(loaded.map((item) => item.summary.id)).toEqual(['a1', 'a2']);
    expect(loaded[0]?.locator.page).toBe(3);
  });

  it('highlight olmayan türleri ve bozuk locator satırlarını atlar', () => {
    const loaded = highlightsFromAnnotations([
      annotation(),
      annotation({ id: 'region', kind: 'region' }),
      annotation({ id: 'broken', locator_json: '{"v":2}' }),
      annotation({ id: 'junk', locator_json: 'not json' }),
    ]);
    expect(loaded.map((item) => item.summary.id)).toEqual(['a1']);
  });

  // If fields Rust treats as optional are missing the highlight stays in the list,
  // only marked as unpositioned/orphan; it does not drop silently.
  it('optional_locator_fields_keep_highlight_visible_as_unpositioned', () => {
    const loaded = highlightsFromAnnotations([
      annotation({ id: 'minimal', locator_json: '{"v":1,"type":"pdf","page":7}' }),
    ]);
    expect(loaded).toHaveLength(1);
    expect(loaded[0]?.summary.id).toBe('minimal');
    expect(loaded[0]?.positioned).toBe(false);
    expect(specsForPage(loaded, 7)).toHaveLength(1);
  });
});

describe('specsForPage', () => {
  it("yalnız istenen sayfanın spec'lerini üretir", () => {
    const loaded = highlightsFromAnnotations([
      annotation({ id: 'p3' }),
      annotation({ id: 'p7', locator_json: JSON.stringify(locator(7)) }),
    ]);
    expect(specsForPage(loaded, 3)).toEqual([
      { id: 'p3', color: 'yellow', locator: expect.objectContaining({ page: 3 }) },
    ]);
    expect(specsForPage(loaded, 7).map((spec) => spec.id)).toEqual(['p7']);
    expect(specsForPage(loaded, 1)).toEqual([]);
  });
});

describe('loadHighlights', () => {
  it('mock annotation_list çıktısını yükler', async () => {
    const ipc = createMockIpc({ books: [BOOK], annotations: [annotation()] });
    const loaded = await loadHighlights(ipc, 'b1');
    expect(loaded).toHaveLength(1);
    expect(loaded[0]?.summary.id).toBe('a1');
  });

  it('bilinmeyen kitapta boş liste döner (mock)', async () => {
    const ipc = createMockIpc({ books: [BOOK] });
    await expect(loadHighlights(ipc, 'b1')).resolves.toEqual([]);
  });
});

describe('saveSelectionHighlight', () => {
  it("seçimi not olarak yazar: quote locator'dan, note seçenekten", async () => {
    const ipc = createMockIpc({ books: [BOOK] });
    const saved = await saveSelectionHighlight(ipc, {
      bookId: 'b1',
      anchoredHash: 'q:b1',
      color: 'yellow',
      locator: locator(3),
    });
    expect(saved.kind).toBe('highlight');
    expect(saved.color).toBe('yellow');
    expect(saved.quote).toBe('Işık');
    expect(saved.note).toBeNull();
    expect(saved.anchored_hash).toBe('q:b1');
    expect(JSON.parse(saved.locator_json)).toEqual(locator(3));

    const noted = await saveSelectionHighlight(ipc, {
      bookId: 'b1',
      anchoredHash: 'q:b1',
      color: 'yellow',
      locator: locator(3),
      note: 'kısa not',
    });
    expect(noted.note).toBe('kısa not');

    const listed = await ipc.call('annotation_list', { bookId: 'b1' });
    expect(listed.map((row) => row.id)).toEqual([saved.id, noted.id]);
  });

  it('geçersiz locator tipli hataya düşer (mock ikizi)', async () => {
    const ipc = createMockIpc({ books: [BOOK] });
    const broken = { ...locator(3), page: 0 } as PdfLocator;
    const thrown: unknown = await saveSelectionHighlight(ipc, {
      bookId: 'b1',
      anchoredHash: 'q:b1',
      color: 'yellow',
      locator: broken,
    }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(isIpcError(thrown) && thrown.code).toBe('invalid-locator');
  });
});

describe('paintHighlightsSafely', () => {
  it('skips a failing item, paints the rest and counts the failure', () => {
    const items = ['ok-1', 'bad', 'ok-2'];
    const failures: string[] = [];
    const result = paintHighlightsSafely(
      items,
      (item) => {
        if (item === 'bad') throw new RangeError('locatorToRects failed');
        return [`${item}:a`, `${item}:b`];
      },
      (item) => failures.push(item),
    );
    // A broken highlight is skipped, the others are drawn; the error is counted only for it.
    expect(result.painted).toEqual(['ok-1:a', 'ok-1:b', 'ok-2:a', 'ok-2:b']);
    expect(result.failed).toBe(1);
    expect(failures).toEqual(['bad']);
  });

  it('hatasız listede failed 0 döner', () => {
    expect(paintHighlightsSafely(['a'], (item) => [item])).toEqual({ painted: ['a'], failed: 0 });
  });
});

describe('loadHighlightsOrEmpty', () => {
  it('annotation_list hatası sayfayı düşürmez: boş liste + hata kodu', async () => {
    const failing = {
      call: () => Promise.reject({ code: 'db-busy', message: 'locked' }),
    } as unknown as Ipc; // only `call` is used; the full Ipc surface is not needed
    await expect(loadHighlightsOrEmpty(failing, 'b1')).resolves.toEqual({
      loaded: [],
      errorCode: 'db-busy',
    });
  });

  it('başarıda hata kodu null', async () => {
    const ipc = createMockIpc({ books: [BOOK], annotations: [annotation()] });
    const result = await loadHighlightsOrEmpty(ipc, 'b1');
    expect(result.errorCode).toBeNull();
    expect(result.loaded.map((item) => item.summary.id)).toEqual(['a1']);
  });
});
