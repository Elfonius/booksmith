import { describe, expect, it } from 'vitest';

import type { AnnotationSummary, BookSummary } from '../ipc';
import {
  booksOf,
  buildRows,
  filterByBook,
  groupByBook,
  hasNote,
  insertRow,
  isBookmark,
  isHighlight,
  isNoteScreenKind,
  locatorPage,
  matchesType,
  noteTypeFrom,
  removeRow,
} from './notesData';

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
    page_count: null,
    current_page: null,
    progress: null,
    missing: false,
  };
}

function ann(partial: Partial<AnnotationSummary> & { id: string }): AnnotationSummary {
  return {
    book_id: 'b1',
    kind: 'highlight',
    color: 'yellow',
    quote: 'q',
    note: null,
    locator_json: '{"v":1,"type":"pdf","page":1}',
    anchored_hash: 'q:b1',
    created_at: '2026-11-01T10:00:00Z',
    ...partial,
  };
}

describe('noteTypeFrom', () => {
  it('yalnız hl ve note tanınır; bilinmeyen değer "tümü"', () => {
    expect(noteTypeFrom('hl')).toBe('hl');
    expect(noteTypeFrom('note')).toBe('note');
    expect(noteTypeFrom('all')).toBe('all');
    expect(noteTypeFrom('x')).toBe('all');
    expect(noteTypeFrom(null)).toBe('all');
  });
});

describe('locatorPage', () => {
  it('sayfayı okur; bozuk ya da eksik sayfa null', () => {
    expect(locatorPage('{"v":1,"type":"pdf","page":12}')).toBe(12);
    expect(locatorPage('{"v":1,"type":"pdf"}')).toBeNull();
    expect(locatorPage('{"page":0}')).toBeNull();
    expect(locatorPage('{"page":"3"}')).toBeNull();
    expect(locatorPage('not json')).toBeNull();
    expect(locatorPage('[]')).toBeNull();
  });
});

describe('tür sözleşmesi', () => {
  const highlight = ann({ id: 'h' });
  const highlightWithNote = ann({ id: 'hn', note: 'not' });
  const pageNote = ann({ id: 'p', kind: 'page_note', quote: null, note: 'sayfa notu' });
  const region = ann({ id: 'r', kind: 'region', quote: null });
  const bookmark = ann({ id: 'm', kind: 'bookmark', quote: null });

  it('vurgu = highlight/region; not = not metni olan her kayıt', () => {
    expect(matchesType(highlight, 'hl')).toBe(true);
    expect(matchesType(region, 'hl')).toBe(true);
    expect(matchesType(pageNote, 'hl')).toBe(false);
    expect(matchesType(highlightWithNote, 'hl')).toBe(true);

    expect(matchesType(highlight, 'note')).toBe(false);
    expect(matchesType(highlightWithNote, 'note')).toBe(true);
    expect(matchesType(pageNote, 'note')).toBe(true);
    expect(matchesType(ann({ id: 'blank', note: '   ' }), 'note')).toBe(false);

    for (const row of [highlight, pageNote, region]) expect(matchesType(row, 'all')).toBe(true);
    expect(isHighlight(bookmark)).toBe(false);
    expect(hasNote(bookmark)).toBe(false);
  });

  it('Notlar ekranı yer imini, Yer imleri ekranı yalnız yer imini tutar', () => {
    expect(isNoteScreenKind(bookmark)).toBe(false);
    expect(isNoteScreenKind(pageNote)).toBe(true);
    expect(isBookmark(bookmark)).toBe(true);
    expect(isBookmark(highlight)).toBe(false);
  });
});

describe('satırlar ve gruplar', () => {
  const books = new Map([
    ['b1', book('b1', 'Işık')],
    ['b2', book('b2', 'Zeytin')],
    ['b3', book('b3', 'Çay')],
  ]);

  it('kitabı kütüphanede olmayan not satır olmaz', () => {
    const rows = buildRows(
      [ann({ id: 'a' }), ann({ id: 'gone', book_id: 'removed' })],
      books,
      isNoteScreenKind,
    );
    expect(rows.map((row) => row.annotation.id)).toEqual(['a']);
    expect(rows[0]?.page).toBe(1);
  });

  it('gruplar başlığa göre (Türkçe kurallı), satırlar sayfaya göre sıralanır', () => {
    const rows = buildRows(
      [
        ann({ id: 'z1', book_id: 'b2', locator_json: '{"page":4}' }),
        ann({ id: 'i2', book_id: 'b1', locator_json: '{"page":9}' }),
        ann({ id: 'i1', book_id: 'b1', locator_json: '{"page":2}' }),
        ann({ id: 'c1', book_id: 'b3', locator_json: '{"page":1}' }),
      ],
      books,
      isNoteScreenKind,
    );
    const groups = groupByBook(rows, 'tr');
    // Turkish: Çay < Işık < Zeytin (Ç after C; I/ı before İ).
    expect(groups.map((group) => group.book.title)).toEqual(['Çay', 'Işık', 'Zeytin']);
    expect(groups[1]?.rows.map((row) => row.annotation.id)).toEqual(['i1', 'i2']);
  });

  it('kitap süzgeci ve kitap sayıları', () => {
    const rows = buildRows(
      [ann({ id: 'a' }), ann({ id: 'b', book_id: 'b2' }), ann({ id: 'c', book_id: 'b2' })],
      books,
      isNoteScreenKind,
    );
    expect(filterByBook(rows, 'all')).toHaveLength(3);
    expect(filterByBook(rows, 'b2').map((row) => row.annotation.id)).toEqual(['b', 'c']);
    expect(booksOf(rows, 'en').map((entry) => [entry.book.id, entry.count])).toEqual([
      ['b1', 1],
      ['b2', 2],
    ]);
  });

  it('insertRow aynı kimliği iki kez eklemez; removeRow çıkarır', () => {
    const rows = buildRows([ann({ id: 'a' })], books, isNoteScreenKind);
    const first = rows[0];
    if (first === undefined) throw new Error('satır yok');
    expect(insertRow(rows, first)).toHaveLength(1);
    expect(removeRow(rows, 'a')).toHaveLength(0);
    expect(removeRow(rows, 'nope')).toHaveLength(1);
  });
});
