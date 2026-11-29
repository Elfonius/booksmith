/**
 * Library data layer.
 *
 * Sample library for `?mock=1`: the first 24 of the 33 books in the prototype's `content.js`
 * (a set matching exactly the 24 covers used from the cover pool). Title/author are in
 * the book's own language and are not translated.
 *
 * In real mode the only data source is the `library_books` IPC (`BookSummary`, only
 * `origin='library'` books): title, author, page count, saved progress
 * (page and ratio), last opened and file state (`missing`) are in the contract.
 * Duration (`minutes`), shelf and genre are NOT in the contract; in real mode they
 * stay `null` and the UI does not invent them. Author/page count may be unknown (`null`)
 * until the PDF is first opened.
 */

import { fold } from '../readers/pdf/fold';
import { BOOK_PICKER_EXTENSIONS, type BookSummary } from '../ipc';
import { formatNumber } from '../i18n';

export type BookKind = 'book' | 'manga' | 'comic' | 'article';
export type Shelf = 'reading' | 'queued' | 'toread' | 'finished' | 'dropped';

export const KINDS: readonly ('all' | BookKind)[] = ['all', 'book', 'manga', 'comic', 'article'];
export const FORMATS = ['all', 'pdf', 'epub', 'cbz', 'cbr'] as const;
export const SHELVES: readonly ('all' | Shelf)[] = [
  'all',
  'reading',
  'queued',
  'toread',
  'finished',
  'dropped',
];
export const SORTS = ['recent', 'title', 'author', 'added', 'progress'] as const;
export type SortKey = (typeof SORTS)[number];

/*
 * Real-mode options. `library_books` provides title, author,
 * format, progress, added and last opened; there is no genre or shelf. So in
 * real mode only options that match the data are offered: all sorts
 * work with real data (without an author it goes last, without progress it goes last).
 * `REAL_FORMATS` is the same as Rust `SUPPORTED_EXT` (src-tauri/src/paths.rs).
 */
export const REAL_SORTS: readonly SortKey[] = ['recent', 'title', 'author', 'added', 'progress'];
export const REAL_KINDS: readonly ('all' | BookKind)[] = ['all', 'book', 'comic', 'article'];

/**
 * Single source of formats that can really be opened: the same list as the file picker
 * (`BOOK_PICKER_EXTENSIONS`). When a new format becomes openable the picker, format filter and
 * empty-library text widen automatically; none is written separately.
 */
export const SUPPORTED_FORMATS: readonly (typeof BOOK_PICKER_EXTENSIONS)[number][] =
  BOOK_PICKER_EXTENSIONS;

/** Real-mode format filter: "All" + supported formats (no made-up option). */
export const REAL_FORMATS: readonly string[] = ['all', ...SUPPORTED_FORMATS];

/**
 * Format filter match. TXT, MD and DOCX carry the same `books.format = 'text'` value on
 * disk (DB CHECK list); all three filters show text books.
 * PDF/CBZ match exactly.
 */
export function formatMatchesFilter(bookFormat: string, filter: string): boolean {
  if (filter === 'all') return true;
  if (filter === 'txt' || filter === 'md' || filter === 'docx') return bookFormat === 'text';
  return bookFormat === filter;
}
export type LibraryMode = 'shelf' | 'grid' | 'list';
export const MODES: readonly LibraryMode[] = ['shelf', 'grid', 'list'];
export type Density = 'comfortable' | 'compact';

export interface LibraryBook {
  id: string;
  title: string;
  author: string | null;
  format: string;
  kind: BookKind | null;
  /** 0..1; null if unknown in real mode (not invented). */
  progress: number | null;
  /** ISO date (day); null in real mode. */
  lastOpened: string | null;
  added: string | null;
  minutes: number | null;
  shelf: Shelf | null;
  /** `/art/covers/<name>.png` — chosen deterministically from the pool. */
  cover: string;
  /** `page_count`: pages for PDF/CBZ, section count for EPUB (label via `countUnit`). */
  pages: number | null;
  page: number | null;
  missing: boolean;
  quickHash: string;
}

/**
 * Cover pool: the prototype's 24 covers + 8 spares + 7 new + 16 leather-bound smithy covers
 * + 16 article + 8 comic + 8 scenic covers (Codex 4x2 sheets, 2026-11-28).
 */
export const COVER_POOL = [
  'classicA-1',
  'classicA-2',
  'classicA-3',
  'classicA-4',
  'classicA-5',
  'classicA-6',
  'classicA-7',
  'classicA-8',
  'classicB-1',
  'classicB-2',
  'classicB-3',
  'classicB-4',
  'classicB-5',
  'classicB-6',
  'classicB-7',
  'graphic-1',
  'graphic-2',
  'graphic-3',
  'graphic-4',
  'graphic-5',
  'scenic-1',
  'scenic-2',
  'scenic-3',
  'scenic-4',
  'spare/classicB-8',
  'spare/graphic-6',
  'spare/graphic-7',
  'spare/graphic-8',
  'spare/scenic-5',
  'spare/scenic-6',
  'spare/scenic-7',
  'spare/scenic-8',
  'scenic-9',
  'scenic-10',
  'scenic-11',
  'scenic-12',
  'graphic-9',
  'classicA-9',
  'classicA-10',
  'smithy-1',
  'smithy-2',
  'smithy-3',
  'smithy-4',
  'smithy-5',
  'smithy-6',
  'smithy-7',
  'smithy-8',
  'smithy-9',
  'smithy-10',
  'smithy-11',
  'smithy-12',
  'smithy-13',
  'smithy-14',
  'smithy-15',
  'smithy-16',
  'article-1',
  'article-2',
  'article-3',
  'article-4',
  'article-5',
  'article-6',
  'article-7',
  'article-8',
  'article-9',
  'article-10',
  'article-11',
  'article-12',
  'article-13',
  'article-14',
  'article-15',
  'article-16',
  'graphic-10',
  'graphic-11',
  'graphic-12',
  'graphic-13',
  'graphic-14',
  'graphic-15',
  'graphic-16',
  'graphic-17',
  'scenic-13',
  'scenic-14',
  'scenic-15',
  'scenic-16',
  'scenic-17',
  'scenic-18',
  'scenic-19',
  'scenic-20',
] as const;

/** FNV-1a 32-bit: seed → cover (prototype `BS.hash`). */
export function hashOf(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Comic pool (cbz/cbr): the "graphic" family (including spares and the 8 new covers). */
const COMIC_COVER_POOL: readonly string[] = COVER_POOL.filter((name) =>
  name.replace(/^spare\//, '').startsWith('graphic-'),
);
/** Text and article pool (txt/md): essay booklet, parchment and the 16 article covers. */
const TEXT_COVER_POOL: readonly string[] = [
  'classicA-9',
  'classicA-10',
  'article-1',
  'article-2',
  'article-3',
  'article-4',
  'article-5',
  'article-6',
  'article-7',
  'article-8',
  'article-9',
  'article-10',
  'article-11',
  'article-12',
  'article-13',
  'article-14',
  'article-15',
  'article-16',
];
/** Book pool (pdf/epub and unknown format): the remaining covers. */
const BOOK_COVER_POOL: readonly string[] = COVER_POOL.filter(
  (name) => !COMIC_COVER_POOL.includes(name) && !TEXT_COVER_POOL.includes(name),
);

/*
 * Family weight in book covers (percent): leather-bound classics (classic* and
 * smithy-*) 70, landscape 30. The ratio applies at family level; within a family every cover gets an equal share.
 * Selection is still derived only from the seed's FNV-1a digest: the same book always
 * gets the same cover, there is no randomness.
 */
const CLASSIC_COVER_POOL: readonly string[] = BOOK_COVER_POOL.filter((name) => {
  const base = name.replace(/^spare\//, '');
  return base.startsWith('classic') || base.startsWith('smithy-');
});
const SCENIC_COVER_POOL: readonly string[] = BOOK_COVER_POOL.filter((name) =>
  name.replace(/^spare\//, '').startsWith('scenic-'),
);
const BOOK_COVER_FAMILIES = [
  { key: 'classic', weight: 70, covers: CLASSIC_COVER_POOL },
  { key: 'scenic', weight: 30, covers: SCENIC_COVER_POOL },
] as const;
const BOOK_COVER_WEIGHT_TOTAL = BOOK_COVER_FAMILIES.reduce(
  (total, family) => total + family.weight,
  0,
);

/** Weighted cover name from the book pool; family and within-family index come from separate digests. */
function weightedBookCover(seed: string): string {
  let ticket = hashOf(seed) % BOOK_COVER_WEIGHT_TOTAL;
  for (const family of BOOK_COVER_FAMILIES) {
    if (ticket < family.weight) {
      const index = hashOf(`${seed}#${family.key}`) % family.covers.length;
      // Pools are fixed and non-empty; the fallback is only for type safety.
      return family.covers[index] ?? family.covers[0] ?? 'classicA-1';
    }
    ticket -= family.weight;
  }
  return 'classicA-1';
}

/** Cover pool by format; the whole pool if no format is given. */
export function coverPoolFor(format?: string): readonly string[] {
  if (format === undefined) return COVER_POOL;
  if (format === 'cbz' || format === 'cbr') return COMIC_COVER_POOL;
  if (format === 'text' || format === 'txt' || format === 'md') return TEXT_COVER_POOL;
  return BOOK_COVER_POOL;
}

/**
 * Cover selection: a STABLE cover derived from the book id in the format's pool.
 * The same book gets the same cover on every screen and every launch.
 */
export function coverFor(seed: string, format?: string): string {
  const pool = coverPoolFor(format);
  const name =
    pool === BOOK_COVER_POOL
      ? weightedBookCover(seed)
      : (pool[hashOf(seed) % pool.length] ?? pool[0]);
  return `/art/covers/${name}.png`;
}

function isoDaysAgo(days: number | null): string | null {
  if (days === null) return null;
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() - days);
  return date.toISOString().slice(0, 10);
}

// [id, title, author, genre, format, pages, progress, last opened (days ago), added (days ago),
//  total min, shelf, cover] — the first 24 rows of the prototype content.js RAW.
type MockRow = readonly [
  string,
  string,
  string,
  BookKind,
  string,
  number,
  number,
  number | null,
  number,
  number,
  Shelf,
  string,
  boolean?,
];

const MOCK_ROWS: readonly MockRow[] = [
  [
    'b01',
    'Sefiller',
    'Victor Hugo',
    'book',
    'epub',
    514,
    0.42,
    0,
    120,
    745,
    'reading',
    'classicA-1',
  ],
  [
    'b00',
    'Işığın Zanaatı',
    'Mira Aksoy',
    'book',
    'epub',
    310,
    0.14,
    1,
    14,
    150,
    'reading',
    'scenic-3',
  ],
  [
    'b02',
    'Moby Dick',
    'Herman Melville',
    'book',
    'epub',
    635,
    0.12,
    6,
    90,
    190,
    'reading',
    'classicA-2',
  ],
  [
    'b03',
    'Çalıkuşu',
    'Reşat Nuri Güntekin',
    'book',
    'epub',
    420,
    1,
    40,
    200,
    610,
    'finished',
    'classicA-3',
  ],
  [
    'b04',
    'Don Kişot',
    'Cervantes',
    'book',
    'epub',
    880,
    0.67,
    2,
    160,
    1320,
    'reading',
    'classicA-4',
  ],
  [
    'b05',
    'Saatleri Ayarlama Enstitüsü',
    'Ahmet Hamdi Tanpınar',
    'book',
    'epub',
    360,
    0,
    null,
    3,
    0,
    'toread',
    'classicA-5',
  ],
  [
    'b06',
    'Kürk Mantolu Madonna',
    'Sabahattin Ali',
    'book',
    'epub',
    160,
    0.9,
    1,
    45,
    240,
    'reading',
    'classicA-6',
  ],
  [
    'b07',
    'Suç ve Ceza',
    'Dostoyevski',
    'book',
    'epub',
    720,
    0,
    null,
    30,
    0,
    'queued',
    'classicA-7',
  ],
  [
    'b08',
    'Madame Bovary',
    'Gustave Flaubert',
    'book',
    'epub',
    400,
    0.5,
    15,
    75,
    260,
    'dropped',
    'classicA-8',
  ],
  ['b09', 'Dönüşüm', 'Franz Kafka', 'book', 'epub', 96, 1, 70, 150, 130, 'finished', 'classicB-1'],
  ['b10', 'İlyada', 'Homeros', 'book', 'epub', 620, 0.33, 11, 95, 330, 'reading', 'classicB-2'],
  ['b11', 'Dracula', 'Bram Stoker', 'book', 'epub', 430, 0, null, 8, 0, 'queued', 'classicB-3'],
  [
    'b12',
    'Frankenstein',
    'Mary Shelley',
    'book',
    'epub',
    280,
    0.6,
    4,
    60,
    215,
    'reading',
    'classicB-4',
  ],
  [
    'b13',
    'Anna Karenina',
    'L. Tolstoy',
    'book',
    'epub',
    864,
    0.02,
    200,
    210,
    25,
    'toread',
    'classicB-5',
    true,
  ],
  [
    'b14',
    'Monte Kristo Kontu',
    'Alexandre Dumas',
    'book',
    'epub',
    1250,
    0.8,
    20,
    180,
    1500,
    'reading',
    'classicB-6',
  ],
  [
    'b15',
    "Alice's Adventures in Wonderland",
    'Lewis Carroll',
    'book',
    'epub',
    200,
    0,
    null,
    10,
    0,
    'queued',
    'classicB-7',
  ],
  [
    'b16',
    'Mühürlü Şehir',
    'Aoi Takeda',
    'manga',
    'cbz',
    192,
    0.3,
    5,
    35,
    95,
    'reading',
    'graphic-1',
  ],
  [
    'b17',
    'Gece Postacısı',
    'M. Lenoir',
    'comic',
    'cbr',
    96,
    0.55,
    9,
    50,
    70,
    'reading',
    'graphic-4',
  ],
  [
    'b18',
    'Altıncı Kule',
    'Ren Ishikawa',
    'manga',
    'cbz',
    210,
    0.08,
    33,
    64,
    22,
    'toread',
    'graphic-2',
  ],
  ['b19', 'Kızıl Haritacı', 'S. Dumas', 'comic', 'cbr', 64, 0, null, 6, 0, 'queued', 'graphic-5'],
  [
    'b20',
    'Yıldız Tamircisi',
    'K. Mori',
    'manga',
    'cbz',
    180,
    0.21,
    17,
    55,
    48,
    'reading',
    'graphic-3',
  ],
  [
    'b21',
    'Sessiz Liman',
    'Ayla Torun',
    'book',
    'epub',
    310,
    0.74,
    3,
    40,
    410,
    'reading',
    'scenic-1',
  ],
  ['b22', 'Beyaz Diş', 'Jack London', 'book', 'epub', 300, 0, null, 12, 0, 'toread', 'scenic-2'],
  ['b23', 'Walden', 'H. D. Thoreau', 'book', 'pdf', 352, 0.16, 25, 85, 120, 'reading', 'scenic-4'],
];

export const MOCK_BOOKS: readonly LibraryBook[] = MOCK_ROWS.map((row) => ({
  id: row[0],
  title: row[1],
  author: row[2],
  kind: row[3],
  format: row[4],
  pages: row[5],
  progress: row[6],
  page: Math.round(row[5] * row[6]),
  lastOpened: isoDaysAgo(row[7]),
  added: isoDaysAgo(row[8]),
  minutes: row[9],
  shelf: row[10],
  cover: `/art/covers/${row[11]}.png`,
  missing: row[12] === true,
  quickHash: `mock-${row[0]}`,
}));

/** "Up next" queue (prototype sample; shown only in mock mode). */
export const MOCK_QUEUE: readonly string[] = ['b11', 'b07', 'b19', 'b15', 'b05'];

export interface MockQuote {
  bookId: string;
  quote: string;
  color: 'yellow' | 'green' | 'blue' | 'pink' | 'purple';
  page: number;
}

/** Quote of the day: from its own sample highlights, deterministic by day. */
export const MOCK_QUOTES: readonly MockQuote[] = [
  { bookId: 'b02', quote: 'Call me Ishmael.', color: 'yellow', page: 1 },
  {
    bookId: 'b02',
    quote: 'It is not down on any map; true places never are.',
    color: 'purple',
    page: 61,
  },
  { bookId: 'b15', quote: 'Curiouser and curiouser!', color: 'green', page: 12 },
  {
    bookId: 'b23',
    quote: 'The mass of men lead lives of quiet desperation.',
    color: 'yellow',
    page: 8,
  },
  {
    bookId: 'b23',
    quote: 'I went to the woods because I wished to live deliberately.',
    color: 'blue',
    page: 72,
  },
  {
    bookId: 'b12',
    quote: 'Nothing is so painful to the human mind as a great and sudden change.',
    color: 'pink',
    page: 112,
  },
];

/** Last note (Continue card): prototype h13 — mock only. */
export const MOCK_LAST_NOTE: Readonly<Record<string, string>> = {
  b01: 'Javert’s doubt starts here, right after the confrontation in Book IV.',
  b02: 'Use as the epigraph for the travel notes.',
  b12: 'Is this about Victor or about the creature?',
};

export function quoteOfDay(language: string): MockQuote | null {
  if (MOCK_QUOTES.length === 0) return null;
  const day = Math.floor(Date.now() / 86_400_000);
  const offset = language === 'tr' ? 1 : 0;
  return MOCK_QUOTES[(day + offset) % MOCK_QUOTES.length] ?? null;
}

/** Genre on the library card: the only mapping that can be safely derived from the format. */
export function kindFromFormat(format: string): BookKind | null {
  if (format === 'pdf' || format === 'epub') return 'book';
  if (format === 'cbz' || format === 'cbr') return 'comic';
  // TXT and MD are stored as `books.format = 'text'`; both extensions count as articles.
  if (format === 'text' || format === 'txt' || format === 'md') return 'article';
  return null;
}

/**
 * Genres derived from supported formats (single source `SUPPORTED_FORMATS`).
 * Stats show a row only for formats that can actually be opened.
 */
export const SUPPORTED_KINDS: readonly BookKind[] = [
  ...new Set(
    SUPPORTED_FORMATS.map((format) => kindFromFormat(format)).filter(
      (kind): kind is BookKind => kind !== null,
    ),
  ),
];

/** `library_books` summary → library row; fields not in the contract (`minutes`, `shelf`) are null. */
export function fromSummary(book: BookSummary): LibraryBook {
  return {
    id: book.id,
    title: book.title,
    author: book.author,
    format: book.format,
    kind: kindFromFormat(book.format),
    progress: book.progress,
    lastOpened: book.last_opened_at,
    added: book.added_at,
    minutes: null,
    shelf: null,
    cover: coverFor(book.id, book.format),
    pages: book.page_count,
    page: book.current_page,
    missing: book.missing,
    quickHash: book.quick_hash,
  };
}

/**
 * Removes a book from the library list: pure, order preserved, the list is unchanged
 * if the id is absent. The real removal is soft in Rust via `book_remove` (file/notes/progress
 * remain); this only drops the row on screen. For undo the caller keeps the row and its position itself.
 */
export function removeBook(list: readonly LibraryBook[], id: string): LibraryBook[] {
  return list.filter((book) => book.id !== id);
}

/**
 * Card to focus after the removed card: the next card, the previous one
 * if it was the last; `null` if the list does not contain the removed one.
 */
export function nextCardId(list: readonly LibraryBook[], id: string): string | null {
  const index = list.findIndex((book) => book.id === id);
  if (index < 0) return null;
  return list[index + 1]?.id ?? list[index - 1]?.id ?? null;
}

/** Search text: from the single `fold()` source. */
export function searchText(book: LibraryBook): string {
  return fold([book.title, book.author ?? '', book.format, book.kind ?? ''].join(' '));
}

/**
 * Format's count unit: in EPUB `page_count` is the section count (a misleading "page"
 * label is not written); pages in other formats.
 */
export function countUnit(format: string): 'chapters' | 'pages' {
  return format === 'epub' ? 'chapters' : 'pages';
}

/** Percentage (Intl; decimal separator per language). */
export function formatPercent(value: number, language: string): string {
  return new Intl.NumberFormat(language, { style: 'percent', maximumFractionDigits: 0 }).format(
    value,
  );
}

/**
 * Language-dependent reading of the format list ("PDF, EPUB ve CBZ" / "PDF, EPUB, and CBZ").
 * Input comes from a single source (`SUPPORTED_FORMATS`); no format name is embedded.
 */
export function formatList(formats: readonly string[], language: string): string {
  return new Intl.ListFormat(language, { style: 'long', type: 'conjunction' }).format(
    formats.map((format) => format.toLocaleUpperCase(language)),
  );
}

/**
 * Library date → `Date`. Mock data carries only the day (`YYYY-MM-DD`, local
 * noon); `library_books` gives a full RFC 3339 UTC stamp (`...T10:00:00Z`).
 * Returns `null` on empty or invalid input (the caller shows no date text).
 */
export function parseLibraryDate(iso: string): Date | null {
  if (iso === '') return null;
  const date = new Date(iso.length <= 10 ? `${iso}T12:00:00` : iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Relative day: "today", "yesterday", "3 days ago" (Intl.RelativeTimeFormat). */
export function formatRelative(iso: string | null, language: string): string {
  if (iso === null) return '';
  const date = parseLibraryDate(iso);
  if (date === null) return '';
  const days = Math.round((date.getTime() - Date.now()) / 86_400_000);
  const format = new Intl.RelativeTimeFormat(language, { numeric: 'auto' });
  if (days > -7) return format.format(days, 'day');
  if (days > -60) return format.format(Math.round(days / 7), 'week');
  if (days > -540) return format.format(Math.round(days / 30), 'month');
  return format.format(Math.round(days / 365), 'year');
}

/**
 * The card's "last read" value: only when real reading data exists.
 *
 * `null` → the "Last read" row is NOT drawn on the card at all (an empty row reserves no space).
 * Rule: a book never opened (`lastOpened === null`) or with no reading progress
 * (`progress` absent/zero) shows no reading status. The add flow stamps
 * `last_opened_at` but that is not "reading"; real progress/last-read
 * data comes with the progress feature. Behavior for a read book (mock data) is unchanged.
 */
export function lastReadValue(book: LibraryBook, language: string): string | null {
  if (book.lastOpened === null) return null;
  if (book.progress === null || book.progress <= 0) return null;
  return formatRelative(book.lastOpened, language) || null;
}

/**
 * The card's author line: if there is no author there is no line — it reserves no space.
 * An empty/whitespace author is also ignored (in real mode the author field arrives as `null`).
 */
export function authorLine(book: LibraryBook): string | null {
  const author = book.author?.trim() ?? '';
  return author === '' ? null : author;
}

/** Reading time: "12 sa 25 dk" / "12 hr 25 min" (Intl unit, short). */
export function formatDuration(minutes: number | null, language: string): string {
  if (minutes === null || minutes <= 0) return '';
  const hours = Math.floor(minutes / 60);
  const rest = Math.round(minutes % 60);
  const unit = (value: number, name: 'hour' | 'minute'): string =>
    new Intl.NumberFormat(language, { style: 'unit', unit: name, unitDisplay: 'short' }).format(
      value,
    );
  if (hours === 0) return unit(rest, 'minute');
  return rest === 0 ? unit(hours, 'hour') : `${unit(hours, 'hour')} ${unit(rest, 'minute')}`;
}

/** Page text: "Sayfa 216 / 514" — prototype `lib.resume.page`. */
export function formatPages(page: number | null, pages: number | null): string {
  if (page === null || pages === null) return '';
  return `${formatNumber(page)} / ${formatNumber(pages)}`;
}

/**
 * Book for the "Resume" card: the most recently opened one that has progress (> 0), is unfinished and
 * whose file is in place. Progress/last-opened fields come from Rust (`library_books`);
 * only these fields are sorted here and no value is invented. If there is no candidate `null`:
 * the card is NOT drawn at all (no empty card).
 */
export function resumeBook(books: readonly LibraryBook[]): LibraryBook | null {
  let best: LibraryBook | null = null;
  for (const book of books) {
    if (book.lastOpened === null || book.progress === null) continue;
    if (book.progress <= 0 || book.progress >= 1 || book.missing) continue;
    if (best === null || book.lastOpened.localeCompare(best.lastOpened ?? '') > 0) best = book;
  }
  return best;
}

/**
 * Shelf scale (Smithy shelf view): keeps the library at laptop density (~512 art px wide) across window
 * sizes while preserving whole device pixels (`d = round(2 * dpr)`): `n = round(width [device px] / 512)`,
 * clamped between `d` and the max that still shows at least 1.5 rows.
 * Covers, shelf board, plaques, bars and props scale together via `--bs-px` on the shelf scroller.
 */
export const SHELF_TARGET_WIDTH = 512;
export const SHELF_MIN_ROWS = 1.5;

/** Device-pixel size of one shelf art pixel (always an integer; at least the base `d`). */
export function shelfDevicePx(widthCss: number, heightCss: number, dpr: number): number {
  const ratio = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const d = Math.max(1, Math.round(2 * ratio));
  const byWidth = Math.round((widthCss * ratio) / SHELF_TARGET_WIDTH);
  const byHeight = Math.floor((heightCss * ratio) / (112 * SHELF_MIN_ROWS));
  return Math.max(d, Math.min(byWidth, byHeight));
}

/** Upper bound for the "Also reading" list so the side drawer stays compact. */
export const ALSO_READING_MAX = 3;

/**
 * "Also reading": up to 3 most-recently-opened in-progress books (0 < progress < 1, file present)
 * other than the main "Continue reading" book (`exclude`). Returns an empty array if none qualify.
 */
export function alsoReading(
  books: readonly LibraryBook[],
  exclude: string | null,
  max: number = ALSO_READING_MAX,
): LibraryBook[] {
  return books
    .filter(
      (book) =>
        book.id !== exclude &&
        book.lastOpened !== null &&
        book.progress !== null &&
        book.progress > 0 &&
        book.progress < 1 &&
        !book.missing,
    )
    .sort(
      (a, b) => (b.lastOpened ?? '').localeCompare(a.lastOpened ?? '') || a.id.localeCompare(b.id),
    )
    .slice(0, Math.max(0, max));
}
