/**
 * Sample note/bookmark data for the `?mock=1` design preview.
 *
 * Library draws its own `MOCK_BOOKS` list in mock mode; Notes, Bookmarks and
 * Settings read through Ipc. This seed is given only to the mock Ipc of these three screens
 * (`App.tsx`): books come from `MOCK_BOOKS`, highlight/note/bookmark texts from
 * North Star's sample data (public-domain quotes + original short notes).
 * Not used in real mode and contains no personal data.
 */

import type { AnnotationSummary, BookSummary, MockIpcSeed } from '../ipc';
import { MOCK_BOOKS } from './libraryData';
import sample from './notesMock.json';

const BOOK_IDS = ['b02', 'b15', 'b23', 'b12', 'b01'] as const;

interface SampleRow {
  id: string;
  book: string;
  kind: 'highlight' | 'page_note' | 'bookmark';
  page: number;
  day: number;
  quote: string | null;
  note: string | null;
}

function summaryOf(id: string): BookSummary | null {
  const book = MOCK_BOOKS.find((candidate) => candidate.id === id);
  if (book === undefined) return null;
  return {
    id: book.id,
    title: book.title,
    format: book.format,
    file_size: 1_048_576,
    quick_hash: book.quickHash,
    last_opened_at: book.lastOpened === null ? null : `${book.lastOpened}T12:00:00Z`,
    added_at: `${book.added ?? '2026-10-01'}T12:00:00Z`,
    author: book.author,
    page_count: book.pages,
    current_page: book.page,
    progress: book.progress,
    missing: false,
  };
}

function annotationOf(row: SampleRow): AnnotationSummary {
  return {
    id: row.id,
    book_id: row.book,
    kind: row.kind,
    color: row.kind === 'bookmark' ? null : 'yellow',
    quote: row.quote,
    note: row.note,
    locator_json: JSON.stringify({ v: 1, type: 'pdf', page: row.page }),
    anchored_hash: `mock-${row.book}`,
    created_at: `2026-11-${String(row.day).padStart(2, '0')}T09:30:00Z`,
  };
}

export function notesMockSeed(): MockIpcSeed {
  const books: BookSummary[] = [];
  for (const id of BOOK_IDS) {
    const summary = summaryOf(id);
    if (summary !== null) books.push(summary);
  }
  const rows = sample.annotations as SampleRow[];
  return { books, annotations: rows.map(annotationOf) };
}
