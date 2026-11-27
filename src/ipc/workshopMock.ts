/**
 * Mock of `workshop_state`: the IN-MEMORY counterpart of the Rust twin (`booksmith-core::workshop` +
 * `booksmith-store::workshop`). Only for the browser preview (`?mock=1`) and tests; the real rule is in Rust.
 * there are no title or item unlocks; the old
 * `workshop.rank_peak/unlocked/seen` settings are neither read nor written.
 *
 * The vision rules also apply in the mock: an empty state and zero writes while off.
 */

import type { AnnotationSummary } from './generated/AnnotationSummary';
import type { BookSummary } from './generated/BookSummary';
import type { IpcError } from './generated/IpcError';
import type { ProgressSummary } from './generated/ProgressSummary';
import type { SettingSummary } from './generated/SettingSummary';
import type { WorkshopRequest } from './generated/WorkshopRequest';
import type { WorkshopState } from './generated/WorkshopState';

const QUOTE_MIN_AGE_DAYS = 7;
const FORGED_LIMIT = 60;

/** Twin of Rust `invalid-argument`: invalid local date or time. */
export const workshopInvalid = (): IpcError => ({
  code: 'invalid-argument',
  message: 'The local date or hour is not valid.',
});

export interface WorkshopMockData {
  settings: Map<string, SettingSummary>;
  /** Library (non-removed) books. */
  books: readonly BookSummary[];
  progress: ReadonlyMap<string, ProgressSummary>;
  /** Only the non-deleted notes of library books. */
  annotations: readonly AnnotationSummary[];
  now: () => string;
  /** Twin of Rust `invalid-argument`. */
  invalid: () => IpcError;
}

function parseDate(date: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (match === null) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (year < 1970) return null;
  const ms = Date.UTC(year, month - 1, day);
  const check = new Date(ms);
  return check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
    ? Math.round(ms / 86_400_000)
    : null;
}

function isoDay(days: number): string {
  return new Date(days * 86_400_000).toISOString().slice(0, 10);
}

/** The LOCAL day (`YYYY-MM-DD`) of a UTC ISO stamp with the client's offset; twin of `date(x, ?)` in Rust. */
function localDay(iso: string, utcOffsetMinutes: number): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return iso.slice(0, 10);
  return new Date(time + utcOffsetMinutes * 60_000).toISOString().slice(0, 10);
}

/** FNV-1a 64 (BigInt): gives the same number as Rust `pick_quote_index`. */
function pickIndex(date: string, count: number): number | null {
  if (count === 0) return null;
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(date)) {
    hash ^= BigInt(byte);
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return Number(hash % BigInt(count));
}

function quoteSpan(ageDays: number): string {
  if (ageDays <= 20) return 'week';
  if (ageDays <= 59) return 'month';
  if (ageDays <= 364) return 'months';
  return 'year';
}

function timeOfDay(hour: number): string {
  if (hour >= 5 && hour <= 11) return 'morning';
  if (hour >= 12 && hour <= 17) return 'afternoon';
  if (hour >= 18 && hour <= 21) return 'evening';
  return 'night';
}

function readJson<T>(settings: Map<string, SettingSummary>, key: string): T | undefined {
  const row = settings.get(key);
  if (row === undefined) return undefined;
  try {
    return JSON.parse(row.value_json) as T;
  } catch {
    return undefined;
  }
}

function write(data: WorkshopMockData, key: string, value: unknown): void {
  data.settings.set(key, {
    key,
    value_json: JSON.stringify(value),
    updated_at: data.now(),
  });
}

function pageOf(locatorJson: string): number | null {
  try {
    const page = (JSON.parse(locatorJson) as { page?: unknown }).page;
    return typeof page === 'number' && Number.isInteger(page) && page >= 1 ? page : null;
  } catch {
    return null;
  }
}

export function mockWorkshopState(data: WorkshopMockData, request: WorkshopRequest): WorkshopState {
  const today = parseDate(request.local_date);
  if (today === null || !Number.isInteger(request.hour) || request.hour < 0 || request.hour > 23) {
    throw data.invalid();
  }
  const greetedOn = readJson<string>(data.settings, 'workshop.greeted_on');
  const firstOpenToday = greetedOn !== request.local_date;
  const empty = (): WorkshopState => ({
    enabled: false,
    greeting: 'welcome',
    first_open_today: firstOpenToday,
    quote: null,
    forged: [],
  });
  if (readJson<boolean>(data.settings, 'workshop.enabled') === false) return empty();

  const finished = data.books.filter((book) => (data.progress.get(book.id)?.percent ?? 0) >= 1);
  if (request.mark_greeted && firstOpenToday)
    write(data, 'workshop.greeted_on', request.local_date);

  const newestDay = isoDay(today - QUOTE_MIN_AGE_DAYS);
  const books = new Map(data.books.map((book) => [book.id, book]));
  const candidates = data.annotations
    .filter(
      (a) =>
        (a.kind === 'highlight' || a.kind === 'page_note') &&
        (a.quote ?? '').trim() !== '' &&
        localDay(a.created_at, request.utc_offset_minutes) <= newestDay &&
        books.has(a.book_id),
    )
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const index = pickIndex(request.local_date, candidates.length);
  const chosen = index === null ? undefined : candidates[index];
  const chosenBook = chosen === undefined ? undefined : books.get(chosen.book_id);
  const quote =
    chosen === undefined || chosenBook === undefined
      ? null
      : {
          annotation_id: chosen.id,
          book_id: chosen.book_id,
          book_title: chosenBook.title,
          book_author: chosenBook.author,
          quote: chosen.quote ?? '',
          note: (chosen.note ?? '').trim() === '' ? null : chosen.note,
          page: pageOf(chosen.locator_json),
          span: quoteSpan(
            today - (parseDate(localDay(chosen.created_at, request.utc_offset_minutes)) ?? today),
          ),
        };

  const forged = finished
    .slice()
    .sort((a, b) => {
      const pa = data.progress.get(a.id)?.updated_at ?? '';
      const pb = data.progress.get(b.id)?.updated_at ?? '';
      return pa < pb ? 1 : pa > pb ? -1 : a.id < b.id ? -1 : 1;
    })
    .slice(0, FORGED_LIMIT)
    .map((book) => ({ id: book.id, title: book.title, author: book.author, format: book.format }));

  return {
    enabled: true,
    greeting: firstOpenToday ? 'welcome' : timeOfDay(request.hour),
    first_open_today: firstOpenToday,
    quote,
    forged,
  };
}
