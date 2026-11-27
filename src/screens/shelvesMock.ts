/**
 * Shelf and session seed for the design preview (`?mock=1`).
 *
 * The library mock draws `MOCK_BOOKS` itself; Collections, Stats
 * and Library's "Add to shelf" dialog read through Ipc. This module
 * wraps `createMockIpc`: the `shelf_*` commands are delegated to the real mock adapter
 * (name validation, Turkish-folded conflict and membership logic stay in one place), sample shelves are seeded on the first call;
 * `sessions_summary` and `book_totals` return deterministic sample data that shows the ember map.
 *
 * Not used in real mode, contains no personal data. There is no new npm package.
 */

import {
  createMockIpc,
  type BookSummary,
  type BookTotalSummary,
  type CallArgs,
  type CallMap,
  type DailyReadingSummary,
  type Ipc,
  type ProgressSummary,
  type WorkshopRequest,
} from '../ipc';
import { mockWorkshopState, workshopInvalid } from '../ipc/workshopMock';
import { t } from '../i18n';
import { MOCK_BOOKS, type LibraryBook } from './libraryData';
import { notebookMockSeed } from './notebookMock';
import { notesMockSeed } from './notesMock';

/** Sample shelves: the names come from the North Star dictionary (they stay as data). */
const SHELF_SEED: readonly { name: string; books: readonly string[] }[] = [
  { name: t('col.s.sea'), books: ['b02', 'b14', 'b21', 'b23'] },
  { name: t('col.s.tr'), books: ['b01', 'b03', 'b05', 'b06'] },
  { name: t('col.s.study'), books: ['b00', 'b10', 'b12'] },
];

const SHELF_COMMANDS: ReadonlySet<string> = new Set([
  'shelf_list',
  'shelf_create',
  'shelf_rename',
  'shelf_delete',
  'shelf_add_book',
  'shelf_remove_book',
  'shelves_for_book',
  'shelf_books',
]);

function summaryOf(book: LibraryBook): BookSummary {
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

function dayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Last 365 days: a deterministic pattern that shows all five levels of the ember map.
 * No day carries a "streak" claim; empty days are data too.
 */
function seedDays(): DailyReadingSummary[] {
  const now = new Date();
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const days: DailyReadingSummary[] = [];
  for (let back = 364; back >= 0; back -= 1) {
    const date = new Date(today.getTime());
    date.setUTCDate(date.getUTCDate() - back);
    const pattern = (back * 29 + 13) % 100;
    let seconds = 0;
    if (pattern >= 25 && pattern < 48) seconds = 300 + (pattern % 10) * 45;
    else if (pattern >= 48 && pattern < 70) seconds = 900 + (pattern % 10) * 60;
    else if (pattern >= 70 && pattern < 88) seconds = 1_800 + (pattern % 10) * 120;
    else if (pattern >= 88) seconds = 3_600 + (pattern % 10) * 300;
    if (back === 0) seconds = 2_400;
    days.push({
      day: dayKey(date),
      total_seconds: seconds,
      total_pages: seconds === 0 ? 0 : Math.round((seconds / 60) * 0.7),
      sessions: seconds === 0 ? 0 : 1 + (pattern % 3),
    });
  }
  return days;
}

function seedTotals(days: readonly DailyReadingSummary[]): BookTotalSummary[] {
  const total = days.reduce((sum, day) => sum + day.total_seconds, 0);
  const last = days[days.length - 1]?.day ?? dayKey(new Date());
  const weights = [
    { id: 'b01', share: 0.32 },
    { id: 'b02', share: 0.24 },
    { id: 'b15', share: 0.17 },
    { id: 'b23', share: 0.12 },
    { id: 'b12', share: 0.09 },
    { id: 'b00', share: 0.06 },
  ];
  return weights.map(({ id, share }) => {
    const seconds = Math.round(total * share);
    return {
      book_id: id,
      total_seconds: seconds,
      total_pages: Math.round((seconds / 60) * 0.7),
      sessions: Math.max(1, Math.round(seconds / 1_800)),
      last_started_at: `${last}T20:00:00Z`,
    };
  });
}

/**
 * Design-preview Ipc: library of 24 covers, North Star sample notes,
 * shelves and 365 days of reading history.
 */
export function designMockIpc(): Ipc {
  const books = MOCK_BOOKS.map(summaryOf);
  const base = createMockIpc({
    books,
    annotations: notesMockSeed().annotations,
    ...notebookMockSeed(),
  });
  const days = seedDays();
  const totals = seedTotals(days);
  const annotations = notesMockSeed().annotations ?? [];
  let seeding: Promise<void> | null = null;

  const ensureShelves = (): Promise<void> => {
    if (seeding === null) {
      seeding = (async (): Promise<void> => {
        for (const row of SHELF_SEED) {
          const shelf = await base.call('shelf_create', { name: row.name });
          for (const bookId of row.books) {
            await base.call('shelf_add_book', { shelfId: shelf.id, bookId });
          }
        }
      })();
    }
    return seeding;
  };

  return {
    async call<K extends keyof CallMap>(
      name: K,
      ...args: CallArgs<K>
    ): Promise<CallMap[K]['result']> {
      if (name === 'sessions_summary') {
        const range = (args as unknown as [{ fromDay: string; toDay: string }])[0];
        const rows = days.filter((day) => day.day >= range.fromDay && day.day <= range.toDay);
        return rows.map((day) => ({ ...day })) as CallMap[K]['result'];
      }
      if (name === 'workshop_state') {
        // Workshop: a state filled with a sample library, reading history and notes; settings stay in the real mock.
        const { request } = (args as unknown as [{ request: WorkshopRequest }])[0];
        const stored = await base.call('setting_list');
        const settings = new Map(stored.map((row) => [row.key, row]));
        const before = new Map(stored.map((row) => [row.key, row.value_json]));
        const progress = new Map<string, ProgressSummary>();
        for (const book of books) {
          if (book.progress === null) continue;
          progress.set(book.id, {
            book_id: book.id,
            locator_json: `{"v":1,"type":"pdf","page":${book.current_page ?? 1}}`,
            anchored_hash: book.quick_hash,
            percent: book.progress,
            page_label: null,
            updated_at: book.last_opened_at ?? book.added_at,
          });
        }
        const state = mockWorkshopState(
          {
            settings,
            books,
            progress,
            annotations,
            now: () => new Date().toISOString(),
            invalid: workshopInvalid,
          },
          request,
        );
        for (const [key, row] of settings) {
          if (before.get(key) !== row.value_json) {
            await base.call('setting_set', { key, valueJson: row.value_json });
          }
        }
        return state as CallMap[K]['result'];
      }
      if (name === 'book_totals') {
        return totals.map((row) => ({ ...row })) as CallMap[K]['result'];
      }
      if (SHELF_COMMANDS.has(name)) await ensureShelves();
      return base.call(name, ...args);
    },
    on: (event, callback) => base.on(event, callback),
    pickBookFile: (options) => base.pickBookFile(options),
    pickOpenFile: (options) => base.pickOpenFile(options),
    pickSaveFile: (options) => base.pickSaveFile(options),
    pickFolder: (options) => base.pickFolder(options),
  };
}
