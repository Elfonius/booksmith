/**
 * In-memory twin of the Notebook commands (`notebook_*`): the same as the Rust `booksmith-store::{digest, echo}`
 * rules, for the mock adapter and design preview. The real rule is in Rust; this file is only for
 * `createMockIpc` (no made-up content: input is the note/book/session data the caller supplies).
 */

import { fold } from '../readers/pdf/fold';
import type { AnnotationSummary } from './generated/AnnotationSummary';
import type { BookSummary } from './generated/BookSummary';
import type { NotebookBookPage } from './generated/NotebookBookPage';
import type { NotebookBookRow } from './generated/NotebookBookRow';
import type { NotebookEcho } from './generated/NotebookEcho';
import type { NotebookGroup } from './generated/NotebookGroup';
import type { NotebookJournalDay } from './generated/NotebookJournalDay';
import type { ReadingSessionSummary } from './generated/ReadingSessionSummary';

export const ECHO_MAX = 3;
export const ECHO_MIN_TERMS = 3;
export const ECHO_MIN_SHARED = 2;
export const ECHO_SNIPPET_CHARS = 80;
const PREFIX_MIN_CHARS = 4;

const STOPWORDS = new Set<string>([
  'ama',
  'bana',
  'bazi',
  'ben',
  'beni',
  'benim',
  'bir',
  'biri',
  'biz',
  'bize',
  'bizim',
  'bu',
  'buna',
  'bunu',
  'bunun',
  'cok',
  'cunku',
  'da',
  'daha',
  'de',
  'diye',
  'en',
  'gibi',
  'hem',
  'hep',
  'her',
  'hic',
  'icin',
  'ile',
  'ise',
  'kadar',
  'kendi',
  'ki',
  'mi',
  'mu',
  'ne',
  'nasil',
  'ola',
  'olan',
  'olarak',
  'oldu',
  'oldugu',
  'olmak',
  'onu',
  'onun',
  'ona',
  'orada',
  'oysa',
  'sadece',
  'sen',
  'sey',
  'siz',
  'su',
  'sonra',
  'ta',
  've',
  'veya',
  'ya',
  'yani',
  'yok',
  'zaman',
  'about',
  'after',
  'all',
  'also',
  'and',
  'any',
  'are',
  'because',
  'been',
  'but',
  'can',
  'could',
  'did',
  'does',
  'for',
  'from',
  'had',
  'has',
  'have',
  'her',
  'him',
  'his',
  'how',
  'into',
  'its',
  'just',
  'more',
  'not',
  'now',
  'one',
  'only',
  'other',
  'our',
  'out',
  'she',
  'should',
  'some',
  'such',
  'than',
  'that',
  'the',
  'their',
  'them',
  'then',
  'there',
  'these',
  'they',
  'this',
  'was',
  'were',
  'what',
  'when',
  'where',
  'which',
  'while',
  'who',
  'will',
  'with',
  'would',
  'you',
  'your',
]);

export interface NotebookMockInput {
  /** Library books (non-removed). */
  books: readonly BookSummary[];
  annotations: readonly AnnotationSummary[];
  nextNotes: ReadonlyMap<string, { text: string; at: string }>;
  sessions: readonly ReadingSessionSummary[];
}

interface Place {
  order: number;
  section: string | null;
  spine: boolean;
  page: number | null;
  within: number;
}

const OPEN_ORDER = Number.MAX_SAFE_INTEGER;

function placeOf(locatorJson: string): Place {
  let value: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(locatorJson);
    if (typeof parsed === 'object' && parsed !== null) value = parsed as Record<string, unknown>;
  } catch {
    // A broken locator counts as unpositioned (Rust twin).
  }
  const int = (key: string): number | null => {
    const raw = value[key];
    return typeof raw === 'number' && Number.isInteger(raw) ? raw : null;
  };
  const spine = int('spine');
  const page = int('page');
  const sectionRaw = value['section'];
  const section =
    typeof sectionRaw === 'string' && sectionRaw.trim() !== '' ? sectionRaw.trim() : null;
  return {
    order: spine ?? page ?? OPEN_ORDER,
    section,
    spine: spine !== null,
    page: page !== null && page >= 0 ? page : null,
    within: int('start') ?? 0,
  };
}

function marksOf(input: NotebookMockInput, bookId: string): AnnotationSummary[] {
  return input.annotations.filter((row) => row.book_id === bookId && row.kind !== 'bookmark');
}

function libraryIds(input: NotebookMockInput): Set<string> {
  return new Set(input.books.map((book) => book.id));
}

export function mockBookPages(input: NotebookMockInput): NotebookBookRow[] {
  const rows: NotebookBookRow[] = [];
  for (const book of input.books) {
    const marks = marksOf(input, book.id);
    const hasNext = (input.nextNotes.get(book.id)?.text ?? '') !== '';
    if (marks.length === 0 && !hasNext) continue;
    const last = marks.map((row) => row.created_at).sort();
    rows.push({
      book_id: book.id,
      title: book.title,
      author: book.author,
      format: book.format,
      marks: marks.length,
      has_next_note: hasNext,
      last_mark_at: last.length === 0 ? null : (last[last.length - 1] ?? null),
    });
  }
  rows.sort(
    (left, right) =>
      (right.last_mark_at ?? '').localeCompare(left.last_mark_at ?? '') ||
      left.title.localeCompare(right.title) ||
      left.book_id.localeCompare(right.book_id),
  );
  return rows;
}

/** `null` = unknown book (the caller throws `not-found`). */
export function mockBookPage(input: NotebookMockInput, bookId: string): NotebookBookPage | null {
  const book = input.books.find((row) => row.id === bookId);
  if (book === undefined) return null;
  const placed = marksOf(input, bookId)
    .slice()
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
    .map((row) => ({ row, place: placeOf(row.locator_json) }));
  placed.sort(
    (a, b) =>
      a.place.order - b.place.order ||
      (a.place.section ?? '').localeCompare(b.place.section ?? '') ||
      a.place.within - b.place.within,
  );
  const groups: NotebookGroup[] = [];
  let lastKey = '';
  for (const { row, place } of placed) {
    const key = `${place.order}|${place.section ?? ''}`;
    const mark = {
      id: row.id,
      kind: row.kind,
      color: row.color,
      quote: row.quote,
      note: row.note,
      page: place.page,
      locator_json: row.locator_json,
      created_at: row.created_at,
    };
    const current = groups[groups.length - 1];
    if (key === lastKey && current !== undefined) {
      current.marks.push(mark);
      continue;
    }
    lastKey = key;
    const unplaced = place.order === OPEN_ORDER;
    groups.push({
      heading_kind:
        place.section !== null
          ? 'section'
          : unplaced
            ? 'unplaced'
            : place.spine
              ? 'chapter'
              : 'page',
      heading: place.section,
      number: place.section !== null || unplaced ? null : place.order,
      marks: [mark],
    });
  }
  const next = input.nextNotes.get(bookId);
  return {
    book_id: book.id,
    title: book.title,
    author: book.author,
    format: book.format,
    groups,
    next_note: next !== undefined && next.text !== '' ? next.text : null,
    next_note_at: next !== undefined && next.text !== '' ? next.at : null,
  };
}

function localDay(iso: string, offsetMinutes: number): string {
  return new Date(Date.parse(iso) + offsetMinutes * 60_000).toISOString().slice(0, 10);
}

export function mockJournal(
  input: NotebookMockInput,
  offsetMinutes: number,
  days: number,
): NotebookJournalDay[] {
  const ids = libraryIds(input);
  const titles = new Map(input.books.map((book) => [book.id, book.title] as const));
  const acc = new Map<string, Map<string, { seconds: number; marks: number }>>();
  const cell = (day: string, bookId: string): { seconds: number; marks: number } => {
    const perDay = acc.get(day) ?? new Map<string, { seconds: number; marks: number }>();
    acc.set(day, perDay);
    const value = perDay.get(bookId) ?? { seconds: 0, marks: 0 };
    perDay.set(bookId, value);
    return value;
  };
  for (const session of input.sessions) {
    if (!ids.has(session.book_id)) continue;
    cell(localDay(session.started_at, offsetMinutes), session.book_id).seconds += Math.max(
      0,
      session.duration_seconds,
    );
  }
  for (const row of input.annotations) {
    if (row.kind === 'bookmark' || !ids.has(row.book_id)) continue;
    cell(localDay(row.created_at, offsetMinutes), row.book_id).marks += 1;
  }
  const limit = Math.min(400, Math.max(1, days));
  const out: NotebookJournalDay[] = [];
  for (const day of [...acc.keys()].sort().reverse()) {
    const entries = [...(acc.get(day) ?? new Map()).entries()]
      .map(([bookId, value]) => ({
        book_id: bookId,
        title: titles.get(bookId) ?? '',
        minutes: Math.floor((value.seconds + 30) / 60),
        last_page: null as number | null,
        marks: value.marks,
      }))
      .filter((entry) => entry.minutes > 0 || entry.marks > 0)
      .sort(
        (a, b) =>
          b.minutes - a.minutes ||
          a.title.localeCompare(b.title) ||
          a.book_id.localeCompare(b.book_id),
      );
    if (entries.length === 0) continue;
    out.push({ day, entries });
    if (out.length >= limit) break;
  }
  return out;
}

/** Meaningful words: ≥ 3 letters, not a stop word or number; descending by length (Rust `meaningful_terms`). */
export function meaningfulTerms(text: string): string[] {
  const seen = new Set<string>();
  for (const token of fold(text).split(/[^\p{L}\p{N}]+/u)) {
    if ([...token].length >= 3 && !STOPWORDS.has(token) && !/^\p{N}+$/u.test(token)) {
      seen.add(token);
    }
  }
  return [...seen].sort((a, b) => [...b].length - [...a].length || (a < b ? -1 : a > b ? 1 : 0));
}

function termMatches(term: string, token: string): boolean {
  return [...term].length >= PREFIX_MIN_CHARS ? token.startsWith(term) : token === term;
}

export function echoSnippet(text: string): string {
  const collapsed = text
    .split(/\s+/u)
    .filter((part) => part !== '')
    .join(' ');
  const chars = [...collapsed];
  if (chars.length <= ECHO_SNIPPET_CHARS) return collapsed;
  return `${chars
    .slice(0, ECHO_SNIPPET_CHARS - 1)
    .join('')
    .trimEnd()}…`;
}

export interface EchoQuery {
  annotationId: string | null;
  bookId: string | null;
  text: string | null;
}

/** `null` = source mark unknown (the caller throws `not-found`). */
export function mockEchoes(
  input: NotebookMockInput,
  query: EchoQuery,
  dismissed: ReadonlySet<string>,
): NotebookEcho[] | null {
  let sourceId: string | null = null;
  let bookId: string;
  let text: string;
  if (query.annotationId !== null) {
    const source = input.annotations.find((row) => row.id === query.annotationId);
    if (source === undefined) return null;
    sourceId = source.id;
    bookId = source.book_id;
    text = `${source.quote ?? ''} ${source.note ?? ''}`;
  } else {
    bookId = query.bookId ?? '';
    text = query.text ?? '';
  }
  const terms = meaningfulTerms(text);
  if (terms.length < ECHO_MIN_TERMS) return [];
  const ids = libraryIds(input);
  const titles = new Map(input.books.map((book) => [book.id, book.title] as const));
  const scored: { row: AnnotationSummary; shared: number }[] = [];
  for (const row of input.annotations) {
    if (row.kind === 'bookmark' || row.book_id === bookId || row.id === sourceId) continue;
    if (!ids.has(row.book_id)) continue;
    const tokens = fold(`${row.quote ?? ''} ${row.note ?? ''}`)
      .split(/[^\p{L}\p{N}]+/u)
      .filter((token) => token !== '');
    const shared = terms.filter((term) => tokens.some((token) => termMatches(term, token))).length;
    if (shared >= ECHO_MIN_SHARED) scored.push({ row, shared });
  }
  scored.sort((a, b) => b.shared - a.shared || a.row.id.localeCompare(b.row.id));
  const seenBooks = new Set<string>();
  const out: NotebookEcho[] = [];
  for (const { row } of scored) {
    if (out.length >= ECHO_MAX) break;
    if (seenBooks.has(row.book_id)) continue;
    if (dismissed.has(`${sourceId ?? '*'}|${row.id}`) || dismissed.has(`*|${row.id}`)) continue;
    seenBooks.add(row.book_id);
    const shown = row.quote !== null && row.quote.trim() !== '' ? row.quote : (row.note ?? '');
    let page: number | null = null;
    try {
      const parsed: unknown = JSON.parse(row.locator_json);
      const raw = (parsed as { page?: unknown }).page;
      if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) page = raw;
    } catch {
      // Stays unpositioned.
    }
    out.push({
      annotation_id: row.id,
      book_id: row.book_id,
      book_title: titles.get(row.book_id) ?? '',
      kind: row.kind,
      page,
      snippet: echoSnippet(shown),
      locator_json: row.locator_json,
    });
  }
  return out;
}
