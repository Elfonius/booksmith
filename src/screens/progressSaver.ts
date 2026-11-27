/**
 * Progress saver: the "progress is never lost" invariant.
 * A pure module; it knows nothing about the DOM or IPC, the save work comes from outside via `save`.
 *
 * Rules:
 * - `schedule(page, ratio?)` keeps the last position; if no new call
 *   arrives for `delayMs` only the last position is written (coalescing). `ratio` is the in-page
 *   ratio in continuous mode (0..1); it is not given in single-page mode and `save` is called with a single
 *   argument (existing behavior).
 * - `flush()` writes the pending page immediately and returns when done. A write error
 *   is passed to the caller; the saver does not become unusable, the next `schedule` tries
 *   again.
 * - A write triggered by the timer has its error swallowed inside the saver (there is no pending
 *   call). The reader writes the error to its own indicator inside `save`.
 * - `dispose()` writes the pending one, then closes. After closing `schedule`
 *   is ignored: a closed saver does not write.
 * - Writes run in order; an old page cannot overwrite a new page.
 */

/** Position to save: page and (in continuous mode) in-page ratio. */
interface PendingProgress {
  page: number;
  ratio?: number;
}

export interface ProgressSaver {
  schedule(page: number, ratio?: number): void;
  flush(): Promise<void>;
  dispose(): Promise<void>;
}

export function createProgressSaver(
  save: (page: number, ratio?: number) => Promise<void>,
  delayMs = 500,
): ProgressSaver {
  /** Serialize writes; this chain never rejects. */
  let chain: Promise<void> = Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: PendingProgress | null = null;
  let disposed = false;

  const cancelTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  /** Queues the position; the result is passed to the caller by rejecting. */
  const run = (next: PendingProgress): Promise<void> => {
    // Single-page mode keeps the `save(page)` contract: if there is no ratio the second
    // argument is never sent (the existing call shape and tests do not change).
    const result = chain.then(() =>
      next.ratio === undefined ? save(next.page) : save(next.page, next.ratio),
    );
    chain = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };

  const flush = (): Promise<void> => {
    cancelTimer();
    const due = pending;
    pending = null;
    if (due === null) return chain;
    return run(due);
  };

  return {
    schedule(page: number, ratio?: number): void {
      if (disposed) return;
      pending = ratio === undefined ? { page } : { page, ratio };
      cancelTimer();
      timer = setTimeout(() => {
        timer = null;
        const due = pending;
        pending = null;
        if (due !== null) {
          run(due).catch(() => undefined);
        }
      }, delayMs);
    },

    flush,

    async dispose(): Promise<void> {
      if (disposed) return chain;
      const finished = flush();
      disposed = true;
      await finished;
    },
  };
}

/**
 * Called when the reader finishes drawing a page (first open and page
 * turn). The drawn page is saved after `delayMs`; so even if a book is opened and
 * closed right away `last_opened_at` and the position are written.
 */
export function recordRenderedPage(
  saver: Pick<ProgressSaver, 'schedule'>,
  page: number,
  ratio?: number,
): void {
  saver.schedule(page, ratio);
}
