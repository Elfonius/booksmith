import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ReaderMetadata } from '../readers/engine';
import {
  createMetadataQueue,
  scheduleIdle,
  type IdleSchedule,
  type MetadataBook,
  type MetadataDocument,
} from './metadataQueue';

function book(overrides: Partial<MetadataBook> = {}): MetadataBook {
  return {
    id: 'book-1',
    format: 'pdf',
    author: null,
    pages: null,
    missing: false,
    ...overrides,
  };
}

function documentOf(
  metadata: ReaderMetadata,
  close = vi.fn(async () => undefined),
): MetadataDocument {
  return { readMetadata: async () => metadata, close };
}

interface FakeScheduler {
  schedule: IdleSchedule;
  /** Runs the oldest non-cancelled task. */
  runNext(): void;
  /** Number of tasks (non-cancelled) waiting to run. */
  pending(): number;
}

/** Fake idle timer: the job does not run on its own, the test turns it on. */
function fakeScheduler(): FakeScheduler {
  const tasks: Array<{ task: () => void; cancelled: boolean }> = [];
  return {
    schedule(task) {
      const entry = { task, cancelled: false };
      tasks.push(entry);
      return () => {
        entry.cancelled = true;
      };
    },
    runNext() {
      for (;;) {
        const entry = tasks.shift();
        if (entry === undefined) return;
        if (entry.cancelled) continue;
        entry.task();
        return;
      }
    },
    pending() {
      return tasks.filter((entry) => !entry.cancelled).length;
    },
  };
}

/** Drains the queue's await chains (microtasks; no fake clock). */
async function flush(): Promise<void> {
  for (let index = 0; index < 12; index += 1) await Promise.resolve();
}

describe('metadataQueue', () => {
  it('queues_only_pdf_books_with_missing_metadata_and_present_files', async () => {
    const scheduler = fakeScheduler();
    const opened: string[] = [];
    const saved: Array<{ id: string; metadata: ReaderMetadata }> = [];
    const queue = createMetadataQueue({
      open: async (id) => {
        opened.push(id);
        return documentOf({ title: null, author: 'Mira Aksoy', pageCount: 12 });
      },
      save: async (id, metadata) => {
        saved.push({ id, metadata });
      },
      schedule: scheduler.schedule,
    });

    queue.update([
      book({ id: 'author-missing' }),
      book({ id: 'pages-missing', author: 'Mira Aksoy' }),
      book({ id: 'complete', author: 'Mira Aksoy', pages: 12 }),
      book({ id: 'cb7', format: 'cb7' }),
      book({ id: 'missing', missing: true }),
    ]);
    expect(scheduler.pending()).toBe(1);

    scheduler.runNext();
    await flush();
    expect(opened).toEqual(['author-missing']);
    expect(saved).toEqual([
      { id: 'author-missing', metadata: { title: null, author: 'Mira Aksoy', pageCount: 12 } },
    ]);
    expect(scheduler.pending()).toBe(1);

    scheduler.runNext();
    await flush();
    expect(opened).toEqual(['author-missing', 'pages-missing']);
    expect(scheduler.pending()).toBe(0);
  });

  it('passes_the_book_format_so_a_cbz_opens_with_its_own_engine', async () => {
    const scheduler = fakeScheduler();
    const opened: Array<[string, string]> = [];
    const queue = createMetadataQueue({
      open: async (id, format) => {
        opened.push([id, format]);
        return documentOf({ title: 'Seri #2', author: 'S. Dumas', pageCount: 64 });
      },
      save: async () => undefined,
      schedule: scheduler.schedule,
    });
    // CBR opens with the same comic engine; CB7 has no reader.
    queue.update([
      book({ id: 'comic', format: 'cbz' }),
      book({ id: 'rar', format: 'cbr' }),
      book({ id: 'cb7', format: 'cb7' }),
    ]);
    expect(scheduler.pending()).toBe(1);
    scheduler.runNext();
    await flush();
    expect(opened).toEqual([['comic', 'cbz']]);
    scheduler.runNext();
    await flush();
    expect(opened).toEqual([
      ['comic', 'cbz'],
      ['rar', 'cbr'],
    ]);
    expect(scheduler.pending()).toBe(0);
  });

  it('opens_one_document_at_a_time', async () => {
    const scheduler = fakeScheduler();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const opened: string[] = [];
    const queue = createMetadataQueue({
      open: async (id) => {
        opened.push(id);
        await gate;
        return documentOf({ title: null, author: 'Mira Aksoy', pageCount: 1 });
      },
      save: async () => undefined,
      schedule: scheduler.schedule,
    });

    queue.update([book({ id: 'a' }), book({ id: 'b' })]);
    scheduler.runNext();
    await flush();
    expect(opened).toEqual(['a']);
    // A second job is not scheduled before the first document closes.
    expect(scheduler.pending()).toBe(0);

    release();
    await flush();
    expect(scheduler.pending()).toBe(1);
    scheduler.runNext();
    await flush();
    expect(opened).toEqual(['a', 'b']);
  });

  it('swallows_failures_closes_the_document_and_does_not_retry', async () => {
    const scheduler = fakeScheduler();
    const close = vi.fn(async () => undefined);
    const saved = vi.fn(async () => undefined);
    let attempts = 0;
    const queue = createMetadataQueue({
      open: async () => {
        attempts += 1;
        return {
          readMetadata: async () => {
            throw new Error('broken metadata');
          },
          close,
        };
      },
      save: saved,
      schedule: scheduler.schedule,
    });

    const row = book({ id: 'broken' });
    queue.update([row]);
    scheduler.runNext();
    await flush();
    expect(attempts).toBe(1);
    expect(saved).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
    expect(scheduler.pending()).toBe(0);

    // The same book is not retried in this session.
    queue.update([row]);
    expect(scheduler.pending()).toBe(0);
    expect(attempts).toBe(1);
  });

  it('swallows_save_failures_closes_the_document_and_does_not_retry', async () => {
    const scheduler = fakeScheduler();
    const close = vi.fn(async () => undefined);
    const save = vi.fn(async () => {
      throw new Error('db locked');
    });
    const queue = createMetadataQueue({
      open: async () => documentOf({ title: null, author: 'A', pageCount: 1 }, close),
      save,
      schedule: scheduler.schedule,
    });

    const row = book({ id: 'locked' });
    queue.update([row]);
    scheduler.runNext();
    await flush();
    expect(save).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    queue.update([row]);
    expect(scheduler.pending()).toBe(0);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('swallows_open_failures_without_retrying', async () => {
    const scheduler = fakeScheduler();
    const saved = vi.fn(async () => undefined);
    let attempts = 0;
    const queue = createMetadataQueue({
      open: async () => {
        attempts += 1;
        throw new Error('cannot open');
      },
      save: saved,
      schedule: scheduler.schedule,
    });

    queue.update([book({ id: 'unreadable' })]);
    scheduler.runNext();
    await flush();
    expect(attempts).toBe(1);
    expect(saved).not.toHaveBeenCalled();
    queue.update([book({ id: 'unreadable' })]);
    expect(attempts).toBe(1);
    expect(scheduler.pending()).toBe(0);
  });

  it('pause_cancels_the_scheduled_work_and_blocks_new_work', async () => {
    const scheduler = fakeScheduler();
    const opened = vi.fn(async () => documentOf({ title: null, author: 'A', pageCount: 1 }));
    const queue = createMetadataQueue({
      open: opened,
      save: async () => undefined,
      schedule: scheduler.schedule,
    });

    queue.update([book({ id: 'a' })]);
    expect(scheduler.pending()).toBe(1);
    queue.pause();
    expect(scheduler.pending()).toBe(0);

    queue.update([book({ id: 'b' })]);
    expect(scheduler.pending()).toBe(0);
    scheduler.runNext();
    await flush();
    expect(opened).not.toHaveBeenCalled();
  });

  it('pause_while_running_finishes_current_but_schedules_no_next', async () => {
    const scheduler = fakeScheduler();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const opened: string[] = [];
    const queue = createMetadataQueue({
      open: async (id) => {
        opened.push(id);
        await gate;
        return documentOf({ title: null, author: 'A', pageCount: 1 });
      },
      save: async () => undefined,
      schedule: scheduler.schedule,
    });

    queue.update([book({ id: 'a' }), book({ id: 'b' })]);
    scheduler.runNext();
    await flush();
    expect(opened).toEqual(['a']);
    queue.pause();
    release();
    await flush();
    expect(opened).toEqual(['a']);
    expect(scheduler.pending()).toBe(0);
  });

  it('cancel_clears_the_timer_closes_the_document_and_skips_the_save', async () => {
    const scheduler = fakeScheduler();
    const close = vi.fn(async () => undefined);
    const saved = vi.fn(async () => undefined);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const queue = createMetadataQueue({
      open: async () => {
        await gate;
        return documentOf({ title: null, author: 'A', pageCount: 1 }, close);
      },
      save: saved,
      schedule: scheduler.schedule,
    });

    queue.update([book({ id: 'a' }), book({ id: 'b' })]);
    scheduler.runNext();
    await flush();
    queue.cancel();
    expect(scheduler.pending()).toBe(0);

    release();
    await flush();
    expect(close).toHaveBeenCalledTimes(1);
    expect(saved).not.toHaveBeenCalled();

    queue.update([book({ id: 'c' })]);
    expect(scheduler.pending()).toBe(0);
  });

  it('update_drops_books_that_are_no_longer_eligible', async () => {
    const scheduler = fakeScheduler();
    const opened = vi.fn(async () => documentOf({ title: null, author: 'A', pageCount: 1 }));
    const queue = createMetadataQueue({
      open: opened,
      save: async () => undefined,
      schedule: scheduler.schedule,
    });

    queue.update([book({ id: 'a' })]);
    expect(scheduler.pending()).toBe(1);
    queue.update([]);
    expect(scheduler.pending()).toBe(0);
    scheduler.runNext();
    await flush();
    expect(opened).not.toHaveBeenCalled();
  });

  it('successful_save_removes_the_book_from_the_next_queue', async () => {
    const scheduler = fakeScheduler();
    const opened: string[] = [];
    const saved: string[] = [];
    const queue = createMetadataQueue({
      open: async (id) => {
        opened.push(id);
        return documentOf({ title: null, author: 'A', pageCount: 1 });
      },
      save: async (id) => {
        saved.push(id);
      },
      schedule: scheduler.schedule,
    });

    queue.update([book({ id: 'a' })]);
    scheduler.runNext();
    await flush();
    expect(saved).toEqual(['a']);

    // Even if the card arrives updated (author/page still null) it is not retried.
    queue.update([book({ id: 'a' })]);
    expect(scheduler.pending()).toBe(0);
    expect(opened).toEqual(['a']);
  });

  it('shared_attempted_set_prevents_retry_after_queue_recreation', async () => {
    const attempted = new Set<string>();
    const first = fakeScheduler();
    const firstQueue = createMetadataQueue({
      open: async () => {
        throw new Error('cannot open');
      },
      save: async () => undefined,
      schedule: first.schedule,
      attempted,
    });
    firstQueue.update([book({ id: 'bad' })]);
    first.runNext();
    await flush();
    firstQueue.cancel();

    const second = fakeScheduler();
    const secondOpen = vi.fn(async () => documentOf({ title: null, author: 'A', pageCount: 1 }));
    const secondQueue = createMetadataQueue({
      open: secondOpen,
      save: async () => undefined,
      schedule: second.schedule,
      attempted,
    });
    secondQueue.update([book({ id: 'bad' })]);
    expect(second.pending()).toBe(0);
    expect(secondOpen).not.toHaveBeenCalled();
  });
});

describe('scheduleIdle', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('uses_requestIdleCallback_when_available', () => {
    let ran = false;
    const idle = vi.fn((callback: IdleRequestCallback) => {
      callback({ didTimeout: false, timeRemaining: () => 0 });
      return 7;
    });
    const cancel = vi.fn();
    vi.stubGlobal('requestIdleCallback', idle);
    vi.stubGlobal('cancelIdleCallback', cancel);

    const cancelTask = scheduleIdle(() => {
      ran = true;
    });
    expect(idle).toHaveBeenCalledTimes(1);
    expect(ran).toBe(true);
    cancelTask();
    expect(cancel).toHaveBeenCalledWith(7);
  });

  it('falls_back_to_setTimeout_when_idle_callback_is_absent', () => {
    vi.stubGlobal('requestIdleCallback', undefined);
    vi.useFakeTimers();
    let ran = false;
    scheduleIdle(() => {
      ran = true;
    });
    expect(ran).toBe(false);
    vi.runAllTimers();
    expect(ran).toBe(true);
  });

  it('fallback_cancel_clears_the_timeout', () => {
    vi.stubGlobal('requestIdleCallback', undefined);
    vi.useFakeTimers();
    let ran = false;
    const cancelTask = scheduleIdle(() => {
      ran = true;
    });
    cancelTask();
    vi.runAllTimers();
    expect(ran).toBe(false);
  });
});
