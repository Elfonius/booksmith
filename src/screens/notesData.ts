/**
 * Shared data logic for the Notes, highlights and bookmarks screens.
 *
 * Pure functions + a single loader: no React, no persistence decisions (delete/undo
 * are in the Rust commands; here rows are only built, filtered and grouped).
 *
 * Contract (North Star "Notes and highlights", `type=all|hl|note`):
 * - Highlight: `kind` is `highlight` or `region` (not a page note or a bookmark).
 * - Note: every record that has note text (including those tied to a highlight, and page notes).
 * - Bookmark: `kind` `bookmark`; not visible on the Notes screen, visible on the Bookmarks screen.
 * Notes whose book is not in the library (removed / only "Open with") do not become rows.
 */

import type { AnnotationSummary, BookSummary, Ipc } from '../ipc';

export type NoteType = 'all' | 'hl' | 'note';
export const NOTE_TYPES: readonly NoteType[] = ['all', 'hl', 'note'];

/** `?type=` value → type; an unknown value is "all". */
export function noteTypeFrom(value: string | null): NoteType {
  return value === 'hl' || value === 'note' ? value : 'all';
}

export interface AnnotationRow {
  annotation: AnnotationSummary;
  book: BookSummary;
  /** `locator_json.page` (1-based); null if unreadable. */
  page: number | null;
}

/** Page from the locator envelope; a broken/missing page is null. */
export function locatorPage(locatorJson: string): number | null {
  try {
    const parsed: unknown = JSON.parse(locatorJson);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const page = (parsed as { page?: unknown }).page;
    return typeof page === 'number' && Number.isInteger(page) && page >= 1 ? page : null;
  } catch {
    return null;
  }
}

export function isHighlight(annotation: AnnotationSummary): boolean {
  return annotation.kind === 'highlight' || annotation.kind === 'region';
}

export function hasNote(annotation: AnnotationSummary): boolean {
  return annotation.note !== null && annotation.note.trim() !== '';
}

export function matchesType(annotation: AnnotationSummary, type: NoteType): boolean {
  if (type === 'hl') return isHighlight(annotation);
  if (type === 'note') return hasNote(annotation);
  return true;
}

function toRow(annotation: AnnotationSummary, book: BookSummary): AnnotationRow {
  return { annotation, book, page: locatorPage(annotation.locator_json) };
}

/**
 * Builds the rows: only `keep` kinds and notes with a known book. If the book is missing the
 * row drops (the notes of a removed book reappear on restore).
 */
export function buildRows(
  annotations: readonly AnnotationSummary[],
  books: ReadonlyMap<string, BookSummary>,
  keep: (annotation: AnnotationSummary) => boolean,
): AnnotationRow[] {
  const rows: AnnotationRow[] = [];
  for (const annotation of annotations) {
    if (!keep(annotation)) continue;
    const book = books.get(annotation.book_id);
    if (book === undefined) continue;
    rows.push(toRow(annotation, book));
  }
  return rows;
}

/** Notes screen: everything except bookmarks. */
export const isNoteScreenKind = (annotation: AnnotationSummary): boolean =>
  annotation.kind !== 'bookmark';
/** Bookmarks screen. */
export const isBookmark = (annotation: AnnotationSummary): boolean =>
  annotation.kind === 'bookmark';

export interface BookGroup {
  book: BookSummary;
  rows: AnnotationRow[];
}

/** Page, then creation time, then id: a stable order. */
export function compareRows(a: AnnotationRow, b: AnnotationRow): number {
  const pageA = a.page ?? Number.MAX_SAFE_INTEGER;
  const pageB = b.page ?? Number.MAX_SAFE_INTEGER;
  if (pageA !== pageB) return pageA - pageB;
  if (a.annotation.created_at !== b.annotation.created_at) {
    return a.annotation.created_at < b.annotation.created_at ? -1 : 1;
  }
  return a.annotation.id < b.annotation.id ? -1 : a.annotation.id > b.annotation.id ? 1 : 0;
}

/** Groups by book: groups by title (locale rules), rows in page order. */
export function groupByBook(rows: readonly AnnotationRow[], language: string): BookGroup[] {
  const collator = new Intl.Collator(language, { sensitivity: 'base' });
  const byBook = new Map<string, BookGroup>();
  for (const row of rows) {
    const group = byBook.get(row.book.id) ?? { book: row.book, rows: [] };
    group.rows.push(row);
    byBook.set(row.book.id, group);
  }
  const groups = [...byBook.values()];
  for (const group of groups) group.rows.sort(compareRows);
  groups.sort(
    (a, b) => collator.compare(a.book.title, b.book.title) || (a.book.id < b.book.id ? -1 : 1),
  );
  return groups;
}

/** Book filter: `all` is every book. */
export function filterByBook(rows: readonly AnnotationRow[], bookId: string): AnnotationRow[] {
  return bookId === 'all' ? [...rows] : rows.filter((row) => row.book.id === bookId);
}

/** Count of books in these rows (for the filter list), sorted by title. */
export function booksOf(
  rows: readonly AnnotationRow[],
  language: string,
): { book: BookSummary; count: number }[] {
  const collator = new Intl.Collator(language, { sensitivity: 'base' });
  const counts = new Map<string, { book: BookSummary; count: number }>();
  for (const row of rows) {
    const entry = counts.get(row.book.id) ?? { book: row.book, count: 0 };
    entry.count += 1;
    counts.set(row.book.id, entry);
  }
  return [...counts.values()].sort((a, b) => collator.compare(a.book.title, b.book.title));
}

/** Puts a deleted row back in the right place (the list does not change if the id exists). */
export function insertRow(rows: readonly AnnotationRow[], row: AnnotationRow): AnnotationRow[] {
  if (rows.some((candidate) => candidate.annotation.id === row.annotation.id)) return [...rows];
  return [...rows, row];
}

export function removeRow(rows: readonly AnnotationRow[], id: string): AnnotationRow[] {
  return rows.filter((row) => row.annotation.id !== id);
}

/** Page size that reads all of a page's books in one call (upper bound of `library_books`). */
const LIBRARY_PAGE = 500;

export interface LoadedAnnotations {
  annotations: AnnotationSummary[];
  books: Map<string, BookSummary>;
}

/**
 * Library books + all notes. Two calls in parallel; if one fails the
 * caller shows the error state (partial data is not drawn).
 */
export async function loadAnnotations(ipc: Ipc): Promise<LoadedAnnotations> {
  const [books, annotations] = await Promise.all([
    loadLibraryBooks(ipc),
    ipc.call('annotation_list_all'),
  ]);
  return { annotations, books };
}

/** More than 500 books are read page by page; stops on an empty page or when the total is reached. */
async function loadLibraryBooks(ipc: Ipc): Promise<Map<string, BookSummary>> {
  const books = new Map<string, BookSummary>();
  for (;;) {
    const page = await ipc.call('library_books', { offset: books.size, limit: LIBRARY_PAGE });
    for (const book of page.items) books.set(book.id, book);
    if (page.items.length === 0 || books.size >= page.total) break;
  }
  return books;
}
