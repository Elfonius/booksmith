/**
 * Page-note helpers.
 *
 * A page note carries `kind='page_note'` and its locator is **page only**
 * (`{v:1,type:'pdf'|'comic'|'text',page}`); selection fields (`segments`, `quote`, `rects`)
 * are not written (same rule as Rust `validate_page_only_locator`). A page can have
 * several page notes: import never drops a note, so the helpers return a list.
 *
 * This module is pure (no DOM): locator production, the `annotation_list` filter and
 * the selection list label. The IPC load wrappers use only the narrow `Ipc` face;
 * so the reader loads both highlights and page notes with one call.
 */
import { isIpcError, type AnnotationSummary, type Ipc } from '../../ipc';
import type { ReaderKind } from '../../readers/engine';
import { pageFromLocatorJson, pageLocatorJson } from '../../readers/locator';

/** The narrow face of a page note the reader needs. */
export interface PageNoteEntry {
  id: string;
  /** 1-based physical page. */
  page: number;
  /** Saved text; an empty note becomes `''` (Save does not write empty text). */
  note: string;
  created_at: string;
}

/** Page-note locator: page identity only; the type is the engine's family. */
export function pageNoteLocatorJson(page: number, kind: ReaderKind = 'pdf'): string {
  return pageLocatorJson(kind, page);
}

/**
 * Filters page notes from `annotation_list` output. A row with a malformed format or
 * an unreadable page is silently skipped (untrusted store input).
 */
export function pageNotesFromAnnotations(
  annotations: readonly AnnotationSummary[],
): PageNoteEntry[] {
  const entries: PageNoteEntry[] = [];
  for (const summary of annotations) {
    if (summary.kind !== 'page_note') continue;
    const page = pageFromLocatorJson(summary.locator_json);
    if (page === null) continue;
    entries.push({
      id: summary.id,
      page,
      note: summary.note ?? '',
      created_at: summary.created_at,
    });
  }
  return entries;
}

/** The page notes of the given page (creation order is kept). */
export function pageNotesOnPage(entries: readonly PageNoteEntry[], page: number): PageNoteEntry[] {
  return entries.filter((entry) => entry.page === page);
}

/**
 * Single-line label shown in the selection list: the note's first non-empty line,
 * at most 80 characters. Returns `''` for an empty note; the caller writes the localized fallback.
 */
export function pageNoteLabel(entry: PageNoteEntry): string {
  const line = entry.note
    .split(/\r?\n/)
    .map((part) => part.trim())
    .find((part) => part !== '');
  return line === undefined ? '' : line.slice(0, 80);
}

/** The book's non-deleted notes (an IPC error propagates up). */
export async function loadBookAnnotations(ipc: Ipc, bookId: string): Promise<AnnotationSummary[]> {
  return ipc.call('annotation_list', { bookId });
}

/**
 * `loadBookAnnotations` but the page does not go down: an error becomes an empty list + code.
 * The reader derives highlights and page notes with a single call.
 */
export async function loadBookAnnotationsOrEmpty(
  ipc: Ipc,
  bookId: string,
): Promise<{ annotations: AnnotationSummary[]; errorCode: string | null }> {
  try {
    return { annotations: await loadBookAnnotations(ipc, bookId), errorCode: null };
  } catch (error: unknown) {
    return { annotations: [], errorCode: isIpcError(error) ? error.code : 'unknown' };
  }
}
