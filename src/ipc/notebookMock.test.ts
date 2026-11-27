/**
 * Mock twin of the Notebook commands: same behavior as the Rust `digest`/`echo` rules, TR folding
 * ("İstanbul"/"istanbul", "ışık"/"IŞIK"), thresholds and the write contract.
 */

import { describe, expect, it } from 'vitest';

import { createMockIpc, type AnnotationSummary, type BookSummary } from './index';
import { echoSnippet, meaningfulTerms } from './notebookMock';

function book(id: string, title: string): BookSummary {
  return {
    id,
    title,
    format: 'pdf',
    file_size: 1,
    quick_hash: `q:${id}`,
    last_opened_at: null,
    added_at: '2026-11-01T10:00:00Z',
    author: null,
    page_count: 10,
    current_page: null,
    progress: null,
    missing: false,
  };
}

function mark(id: string, bookId: string, quote: string, page = 1): AnnotationSummary {
  return {
    id,
    book_id: bookId,
    kind: 'highlight',
    color: 'yellow',
    quote,
    note: null,
    locator_json: JSON.stringify({ v: 1, type: 'pdf', page }),
    anchored_hash: 'h',
    created_at: '2026-11-10T10:00:00Z',
  };
}

const BOOKS = [book('b1', 'A'), book('b2', 'B'), book('b3', 'C')];

describe('mock notebook_*', () => {
  it('terimler: kısa sözcük, durak sözcük ve sayı elenir; I/İ/ı katlaması aynı sözcüğe düşer', () => {
    expect(meaningfulTerms('Işık ve gölge, bir İstanbul akşamı')).toEqual([
      'istanbul',
      'aksami',
      'golge',
      'isik',
    ]);
    expect(meaningfulTerms('IŞIK')).toEqual(meaningfulTerms('ışık'));
    expect(meaningfulTerms('İSTANBUL')).toEqual(meaningfulTerms('istanbul'));
    expect(meaningfulTerms('bir de ve ile ama 123')).toEqual([]);
    expect(echoSnippet(`  ${'ışık '.repeat(40)}`)).toHaveLength(80);
  });

  it('benzer işaretler: ortak TR sözcükler eşleşir, tek sözcük ve ilgisiz çift çıkmaz, aynı kitap hariç', async () => {
    const ipc = createMockIpc({
      books: BOOKS,
      annotations: [
        mark('a1', 'b1', 'Işık gölge oyununu pencereye düşürüyordu.'),
        mark('a2', 'b2', "IŞIK ve GÖLGE İstanbul'un duvarlarında dans etti.", 88),
        mark('a3', 'b3', 'Kuşlar kışın güneye göç eder.'),
        mark('a4', 'b3', 'Küçük bir ışık yeter.'),
        mark('a5', 'b1', 'Işık gölge ikinci işaret kendi kitabında.'),
      ],
    });
    const echoes = await ipc.call('notebook_echoes', {
      annotationId: 'a1',
      bookId: null,
      text: null,
    });
    expect(echoes.map((echo) => [echo.annotation_id, echo.page])).toEqual([['a2', 88]]);
    const none = await ipc.call('notebook_echoes', {
      annotationId: 'a3',
      bookId: null,
      text: null,
    });
    expect(none).toEqual([]);
    // Draft: short text gives nothing; enough text matches.
    expect(
      await ipc.call('notebook_echoes', { annotationId: null, bookId: 'b3', text: 'ışık gölge' }),
    ).toEqual([]);
    const draft = await ipc.call('notebook_echoes', {
      annotationId: null,
      bookId: 'b3',
      text: 'ışık gölge pencere',
    });
    expect(new Set(draft.map((echo) => echo.book_id))).toEqual(new Set(['b1', 'b2']));
    // Irrelevant: the row does not come again.
    await ipc.call('notebook_echo_dismiss', { sourceId: 'a1', targetId: 'a2' });
    expect(
      await ipc.call('notebook_echoes', { annotationId: 'a1', bookId: null, text: null }),
    ).toEqual([]);
    await expect(
      ipc.call('notebook_echoes', { annotationId: 'yok', bookId: null, text: null }),
    ).rejects.toMatchObject({ code: 'not-found' });
    await expect(
      ipc.call('notebook_echoes', { annotationId: null, bookId: null, text: null }),
    ).rejects.toMatchObject({ code: expect.stringContaining('invalid') as unknown as string });
  });

  it('kitap sayfaları: yer imi sayılmaz, silinen işaret düşer, sayfa kitap sırasıyla gruplanır', async () => {
    const bookmark: AnnotationSummary = { ...mark('bm', 'b1', ''), kind: 'bookmark', quote: null };
    const ipc = createMockIpc({
      books: BOOKS,
      annotations: [mark('a1', 'b1', 'kırk', 40), mark('a2', 'b1', 'dört', 4), bookmark],
    });
    const rows = await ipc.call('notebook_book_pages');
    expect(rows.map((row) => [row.book_id, row.marks])).toEqual([['b1', 2]]);
    const page = await ipc.call('notebook_book_page', { bookId: 'b1' });
    expect(page.groups.map((group) => [group.heading_kind, group.number])).toEqual([
      ['page', 4],
      ['page', 40],
    ]);
    await ipc.call('annotation_delete', { id: 'a1' });
    expect((await ipc.call('notebook_book_page', { bookId: 'b1' })).groups).toHaveLength(1);
    await expect(ipc.call('notebook_book_page', { bookId: 'bilinmeyen' })).rejects.toMatchObject({
      code: 'not-found',
    });
  });

  it('günlük: yalnız işaret/okuma olan günler; geçersiz ofset reddedilir', async () => {
    const ipc = createMockIpc({ books: BOOKS, annotations: [mark('a1', 'b1', 'bir')] });
    const days = await ipc.call('notebook_journal', { utcOffsetMinutes: 0, days: 30 });
    expect(days).toEqual([
      {
        day: '2026-11-10',
        entries: [{ book_id: 'b1', title: 'A', minutes: 0, last_page: null, marks: 1 }],
      },
    ]);
    await expect(
      ipc.call('notebook_journal', { utcOffsetMinutes: 9999, days: 30 }),
    ).rejects.toMatchObject({ code: expect.stringContaining('invalid') as unknown as string });
  });

  it('Markdown aynası varsayılan kapalıdır; kapatınca dosya sayısı durumda kalır', async () => {
    const ipc = createMockIpc({ books: BOOKS, annotations: [mark('a1', 'b1', 'bir iki üç')] });
    const off = await ipc.call('notebook_mirror_status');
    expect([off.enabled, off.state, off.files, off.folder]).toEqual([
      false,
      'off',
      0,
      'BookSmith/Defter',
    ]);
    const on = await ipc.call('notebook_mirror_set', { enabled: true });
    expect([on.enabled, on.state, on.files]).toEqual([true, 'idle', 1]);
    const closed = await ipc.call('notebook_mirror_set', { enabled: false });
    expect([closed.enabled, closed.state, closed.files]).toEqual([false, 'off', 1]);
  });
});
