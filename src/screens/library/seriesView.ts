/**
 * Series view: turns Rust's `series_list` response into library cards. **This is presentation, not business rules:**
 * series inference, grouping, volume order and the "next volume" decision are in Rust (`booksmith_core::series`); here only the
 * filtered (search/filter/shelf) book list is folded into stacks, and in an open series volumes are laid out in the order Rust gives.
 *
 * Rules:
 * - A stack is drawn if the filtered list has **at least two** books of the same series; a lone remaining volume becomes a plain card
 *   (when a search types "volume 12" the user wants to see a single card).
 * - The stack stays in the place of its first member (in list order): ordering is not disturbed.
 * - While a series is open only that series' filtered volumes appear, in Rust's volume order (the sort choice is ignored).
 */

import type { SeriesGroup } from '../../ipc';
import type { LibraryBook } from '../libraryData';

export interface BookEntry {
  kind: 'book';
  book: LibraryBook;
  /** Volume number in an open series (`null` if none); always `null` in the plain list. */
  volume: number | null;
}

export interface StackEntry {
  kind: 'stack';
  key: string;
  name: string;
  group: SeriesGroup;
  /** Filtered members, in volume order. */
  members: readonly LibraryBook[];
}

export type LibraryEntry = BookEntry | StackEntry;

/** Card identity (`data-id`): stacks carry `stack:<key>`. */
export const STACK_ID_PREFIX = 'stack:';

export function stackId(key: string): string {
  return `${STACK_ID_PREFIX}${key}`;
}

export function stackKeyOf(id: string): string | null {
  return id.startsWith(STACK_ID_PREFIX) ? id.slice(STACK_ID_PREFIX.length) : null;
}

export function buildEntries(
  shown: readonly LibraryBook[],
  groups: readonly SeriesGroup[],
  openKey: string | null,
): LibraryEntry[] {
  const byBook = new Map<string, { group: SeriesGroup; volume: number | null; index: number }>();
  for (const group of groups) {
    group.members.forEach((member, index) =>
      byBook.set(member.book_id, { group, volume: member.volume, index }),
    );
  }
  if (openKey !== null) {
    const group = groups.find((row) => row.key === openKey);
    if (group !== undefined) {
      const visible = new Map(shown.map((book) => [book.id, book] as const));
      const entries: LibraryEntry[] = [];
      for (const member of group.members) {
        const book = visible.get(member.book_id);
        if (book !== undefined) entries.push({ kind: 'book', book, volume: member.volume });
      }
      return entries;
    }
  }
  const counts = new Map<string, number>();
  for (const book of shown) {
    const link = byBook.get(book.id);
    if (link !== undefined) counts.set(link.group.key, (counts.get(link.group.key) ?? 0) + 1);
  }
  const placed = new Set<string>();
  const entries: LibraryEntry[] = [];
  for (const book of shown) {
    const link = byBook.get(book.id);
    if (link === undefined || (counts.get(link.group.key) ?? 0) < 2) {
      entries.push({ kind: 'book', book, volume: null });
      continue;
    }
    if (placed.has(link.group.key)) continue;
    placed.add(link.group.key);
    const visible = new Set(shown.map((row) => row.id));
    const byId = new Map(shown.map((row) => [row.id, row] as const));
    const members = link.group.members
      .filter((member) => visible.has(member.book_id))
      .map((member) => byId.get(member.book_id))
      .filter((row): row is LibraryBook => row !== undefined);
    entries.push({
      kind: 'stack',
      key: link.group.key,
      name: link.group.name,
      group: link.group,
      members,
    });
  }
  return entries;
}

/** Identities of visible cards (for keyboard navigation and focus). */
export function entryId(entry: LibraryEntry): string {
  return entry.kind === 'book' ? entry.book.id : stackId(entry.key);
}

export interface NextVolumeInfo {
  group: SeriesGroup;
  /** The next volume to open. */
  next: LibraryBook;
  /** The most recently finished volume (`null` if none: the card only names the next one). */
  done: LibraryBook | null;
  /** Volume number (`null` if unknown). */
  doneVolume: number | null;
  nextVolume: number | null;
}

/**
 * "Next volume" candidate: among the groups Rust flagged (`next_book_id`), the one read most recently. A half-read
 * volume, a missing file or a volume not in the list is not a candidate. Whether it competes with the resume card is the caller's decision.
 */
export function pickNextVolume(
  groups: readonly SeriesGroup[],
  books: readonly LibraryBook[],
): NextVolumeInfo | null {
  const byId = new Map(books.map((book) => [book.id, book] as const));
  let best: NextVolumeInfo | null = null;
  let bestAt = '';
  for (const group of groups) {
    if (group.next_book_id === null || group.last_read_at === null) continue;
    const next = byId.get(group.next_book_id);
    if (next === undefined || next.missing) continue;
    if (best !== null && group.last_read_at <= bestAt) continue;
    const doneId = group.last_read_book_id;
    best = {
      group,
      next,
      done: doneId === null ? null : (byId.get(doneId) ?? null),
      doneVolume: group.members.find((member) => member.book_id === doneId)?.volume ?? null,
      nextVolume: group.members.find((member) => member.book_id === next.id)?.volume ?? null,
    };
    bestAt = group.last_read_at;
  }
  return best;
}

/** Writes the volume number as a number (`3`, `3.5`); locale-appropriate decimal via `Intl`. */
export function volumeNumber(volume: number, language: string): string {
  return new Intl.NumberFormat(language, { maximumFractionDigits: 2 }).format(volume);
}
