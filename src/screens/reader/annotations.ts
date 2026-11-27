/**
 * Bookmarks and panel notes.
 *
 * A bookmark is not a separate table: it is a `kind='bookmark'` row in the existing
 * `annotations` store (the IPC contract does not change). This module
 * converts `annotation_list` output to the panel's narrow face and writes the toggle of a single page's
 * bookmark. Pure transforms are tested without the DOM.
 */
import type { AnnotationSummary, Ipc } from '../../ipc';
import type { ReaderKind } from '../../readers/engine';
import { pageFromLocatorJson } from '../../readers/locator';
import { pageNoteLocatorJson } from './pageNotes';

export interface BookmarkEntry {
  id: string;
  /** 1-based physical page. */
  page: number;
  /** The user's label if any; otherwise the panel shows the page number. */
  label: string | null;
  created_at: string;
}

export interface ReaderNoteEntry {
  id: string;
  page: number;
  kind: string;
  quote: string | null;
  note: string | null;
  color: string | null;
  created_at: string;
}

/** Note kinds the panel lists: bookmarks are in a separate tab. */
const NOTE_KINDS = new Set(['highlight', 'region', 'page_note']);

function pageOf(summary: AnnotationSummary): number | null {
  return pageFromLocatorJson(summary.locator_json);
}

/** This book's bookmarks: ascending by page. A broken row is skipped. */
export function bookmarksFromAnnotations(
  annotations: readonly AnnotationSummary[],
): BookmarkEntry[] {
  const entries: BookmarkEntry[] = [];
  for (const summary of annotations) {
    if (summary.kind !== 'bookmark') continue;
    const page = pageOf(summary);
    if (page === null) continue;
    entries.push({
      id: summary.id,
      page,
      label: summary.note?.trim() === '' ? null : (summary.note ?? null),
      created_at: summary.created_at,
    });
  }
  return entries.sort((a, b) => a.page - b.page || a.created_at.localeCompare(b.created_at));
}

/** This book's highlights and notes: by page, then by creation order. */
export function notesFromAnnotations(annotations: readonly AnnotationSummary[]): ReaderNoteEntry[] {
  const entries: ReaderNoteEntry[] = [];
  for (const summary of annotations) {
    if (!NOTE_KINDS.has(summary.kind)) continue;
    const page = pageOf(summary);
    if (page === null) continue;
    entries.push({
      id: summary.id,
      page,
      kind: summary.kind,
      quote: summary.quote,
      note: summary.note,
      color: summary.color,
      created_at: summary.created_at,
    });
  }
  return entries.sort((a, b) => a.page - b.page || a.created_at.localeCompare(b.created_at));
}

/** Deletes a bookmark (Panel > Bookmarks row). */
export async function removeBookmark(ipc: Ipc, id: string): Promise<void> {
  await ipc.call('annotation_delete', { id });
}

/**
 * Toggles the current page's bookmark. If `existingId` is set the same record
 * is deleted; otherwise a `kind='bookmark'` row is written. The Rust signature does not change.
 */
export async function toggleBookmarkForPage(
  ipc: Ipc,
  bookId: string,
  anchoredHash: string,
  page: number,
  existingId: string | null,
  kind: ReaderKind = 'pdf',
): Promise<'added' | 'removed'> {
  if (existingId !== null) {
    await removeBookmark(ipc, existingId);
    return 'removed';
  }
  await ipc.call('annotation_create', {
    input: {
      book_id: bookId,
      kind: 'bookmark',
      color: null,
      quote: null,
      note: null,
      locator_json: pageNoteLocatorJson(page, kind),
      anchored_hash: anchoredHash,
    },
  });
  return 'added';
}
