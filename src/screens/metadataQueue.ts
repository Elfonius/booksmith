/**
 * Library background metadata queue.
 *
 * Purpose: when a book is added, read an unknown author/page count from the format's engine (PDF, CBZ...)
 * without the user opening the book or drawing a page. The queue is low priority:
 * one document is open at a time, jobs run when idle (`requestIdleCallback`, otherwise
 * `setTimeout`). Errors are swallowed best-effort; the same book is not
 * retried in this session. When the library screen closes `cancel()` clears the queue and the
 * timer; when the user opens a book `pause()` schedules no new work.
 *
 * There is no engine dependency: `open`/`save` come from the caller, so the unit
 * test runs with a fake engine and fake timer (`metadataQueue.test.ts`).
 */

import type { ReaderMetadata } from '../readers/engine';
import { hasReader } from '../readers/open';

/** Book fields the queue needs; `LibraryBook` fits directly. */
export interface MetadataBook {
  id: string;
  format: string;
  author: string | null;
  pages: number | null;
  missing: boolean;
}

/** Metadata face of an opened document; every `ReaderEngine` fits directly. */
export interface MetadataDocument {
  readMetadata(): Promise<ReaderMetadata>;
  close(): Promise<void>;
}

/** Opens the book with the engine suited to its format (`format` = `books.format`). */
export type MetadataOpener = (bookId: string, format: string) => Promise<MetadataDocument>;

/**
 * Idle run: schedules the work and returns a cancel function. The queue keeps the returned
 * function; `pause`/`cancel`/a new `update` call does not leak the timer.
 */
export type IdleSchedule = (task: () => void) => () => void;

export interface MetadataQueueOptions {
  /** Opens the document; draws no page (`openReaderEngine`). */
  open: MetadataOpener;
  /** Persists the metadata read (`book_update_metadata`). */
  save: (bookId: string, metadata: ReaderMetadata) => Promise<void>;
  /** Timer for tests; default `scheduleIdle`. */
  schedule?: IdleSchedule;
  /**
   * Ids tried during the session. If given, a faulty book is not retried even if the queue
   * is rebuilt (the library screen closed and reopened).
   */
  attempted?: Set<string>;
}

export interface MetadataQueue {
  /** Syncs the list: queues eligible books, removes those dropped from the list. */
  update(books: readonly MetadataBook[]): void;
  /** Stops scheduling new work; if the running job finishes, writes its result. */
  pause(): void;
  /** Closes the queue: cancels the timer, closes the running document. */
  cancel(): void;
}

/** Browser idle call; otherwise a zero-delay `setTimeout`. */
export function scheduleIdle(task: () => void): () => void {
  if (typeof globalThis.requestIdleCallback === 'function') {
    const handle = globalThis.requestIdleCallback(task);
    return () => globalThis.cancelIdleCallback(handle);
  }
  const handle = globalThis.setTimeout(task, 0);
  return () => globalThis.clearTimeout(handle);
}

/** Format with a reader + file in place + author or page count missing. */
function needsMetadata(book: MetadataBook): boolean {
  return hasReader(book.format) && !book.missing && (book.author === null || book.pages === null);
}

export function createMetadataQueue(options: MetadataQueueOptions): MetadataQueue {
  const schedule = options.schedule ?? scheduleIdle;
  const pending: MetadataBook[] = [];
  /** Ids tried in this session: not retried even on error. */
  const attempted = options.attempted ?? new Set<string>();
  let cancelTimer: (() => void) | null = null;
  let running = false;
  let paused = false;
  let cancelled = false;

  const clearTimer = (): void => {
    if (cancelTimer === null) return;
    cancelTimer();
    cancelTimer = null;
  };

  const scheduleNext = (): void => {
    if (cancelled || paused || running || cancelTimer !== null || pending.length === 0) return;
    cancelTimer = schedule(() => {
      cancelTimer = null;
      void runNext();
    });
  };

  const runNext = async (): Promise<void> => {
    if (cancelled || paused || running) return;
    const book = pending.shift();
    if (book === undefined) return;
    running = true;
    attempted.add(book.id);
    let document: MetadataDocument | null = null;
    try {
      document = await options.open(book.id, book.format);
      if (cancelled) return;
      const metadata = await document.readMetadata();
      if (cancelled) return;
      await options.save(book.id, metadata);
    } catch {
      // Best effort: the error is swallowed; the book stays in `attempted` (no retry in this session).
    } finally {
      running = false;
      if (document !== null) {
        try {
          await document.close();
        } catch {
          // A close error does not stop the queue.
        }
      }
      scheduleNext();
    }
  };

  const update = (books: readonly MetadataBook[]): void => {
    if (cancelled) return;
    // Drop stale work: when the list changes the old timer is cancelled.
    clearTimer();
    pending.length = 0;
    for (const book of books) {
      if (needsMetadata(book) && !attempted.has(book.id)) pending.push(book);
    }
    scheduleNext();
  };

  const pause = (): void => {
    if (cancelled) return;
    paused = true;
    clearTimer();
  };

  const cancel = (): void => {
    cancelled = true;
    paused = true;
    clearTimer();
    pending.length = 0;
  };

  return { update, pause, cancel };
}
