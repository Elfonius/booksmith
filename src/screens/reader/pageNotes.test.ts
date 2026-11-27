// Pure helper tests: page-note locator, filter and label.
import { describe, expect, it } from 'vitest';

import type { AnnotationSummary } from '../../ipc';
import {
  pageNoteLabel,
  pageNoteLocatorJson,
  pageNotesFromAnnotations,
  pageNotesOnPage,
} from './pageNotes';

function annotation(over: Partial<AnnotationSummary> & { id: string }): AnnotationSummary {
  return {
    book_id: 'b1',
    kind: 'page_note',
    color: null,
    quote: null,
    note: null,
    locator_json: JSON.stringify({ v: 1, type: 'pdf', page: 2 }),
    anchored_hash: 'q:b1',
    created_at: '2026-11-05T09:00:00Z',
    ...over,
  };
}

describe('sayfa notu yardımcıları', () => {
  it('locator yalnız sayfa taşır', () => {
    expect(JSON.parse(pageNoteLocatorJson(7))).toEqual({ v: 1, type: 'pdf', page: 7 });
  });

  it('yalnız page_note satırlarını ve okunabilir sayfaları alır', () => {
    const entries = pageNotesFromAnnotations([
      annotation({ id: 'n1' }),
      annotation({ id: 'h1', kind: 'highlight', locator_json: '{"v":1,"type":"pdf","page":1}' }),
      annotation({ id: 'bad', locator_json: '{"v":1,' }),
      annotation({ id: 'n2', locator_json: JSON.stringify({ v: 1, type: 'pdf', page: 4 }) }),
    ]);
    expect(entries.map((entry) => entry.id)).toEqual(['n1', 'n2']);
    expect(entries.map((entry) => entry.page)).toEqual([2, 4]);
    expect(entries.every((entry) => entry.note === '')).toBe(true);
  });

  it('sayfaya göre süzer; aynı sayfada birden çok not korunur', () => {
    const entries = pageNotesFromAnnotations([
      annotation({ id: 'a', note: 'ilk' }),
      annotation({ id: 'b' }),
    ]);
    expect(pageNotesOnPage(entries, 2).map((entry) => entry.id)).toEqual(['a', 'b']);
    expect(pageNotesOnPage(entries, 3)).toEqual([]);
  });

  it('etiket ilk boş olmayan satırı kırpar', () => {
    const entry = {
      id: 'a',
      page: 1,
      note: '  \n  İlk satır burada  \nİkinci satır',
      created_at: '2026-11-05T09:00:00Z',
    };
    expect(pageNoteLabel(entry)).toBe('İlk satır burada');
    expect(pageNoteLabel({ ...entry, note: '' })).toBe('');
    expect(pageNoteLabel({ ...entry, note: 'x'.repeat(120) })).toHaveLength(80);
  });
});
