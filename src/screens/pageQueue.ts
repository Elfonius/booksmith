/**
 * Page-turn queue: a held-down arrow key should not
 * produce a full render for every page. A pure module; it knows nothing about the DOM, PDF.js or React, the draw work comes from outside via
 * `render`.
 *
 * Rules:
 * - At most one render runs. Requests arriving while one runs merge into a single "pending"
 *   page: only the last requested page is drawn, intermediate pages are skipped.
 * - A running render is not cancelled because of a new request (so no page is left
 *   unfinished with a held key); the `AbortSignal` fires only with `dispose()` (the PDF.js draw is
 *   cancelled when the screen closes).
 * - `onRendered(page)` is called only for a page actually drawn (not for skipped
 *   ones); the reader wires the progress record here. `onError` is for a failed
 *   render; the queue keeps working after an error.
 * - A page already visible on screen is not redrawn; after an error this information is
 *   reset, so the same page can be retried.
 */

export interface PageQueueOptions {
  /** Called when a page has been drawn. */
  onRendered?(page: number): void;
  /** Called when a render errors (not called for cancelled ones). */
  onError?(error: unknown, page: number): void;
}

export interface PageQueue {
  /** Requests `page` as the last page to draw. */
  request(page: number): void;
  /**
   * Forgets the "page already visible" information: if the same page is requested again it is drawn
   * (the surface changed: mode/direction switch, single ↔ spread).
   */
  invalidate(): void;
  /** Is there a request waiting to be drawn after the running render? */
  hasPending(): boolean;
  /** Resolves when the running and pending work finish. */
  idle(): Promise<void>;
  /** Cancels the running render, drops the pending one; later requests are ignored. */
  dispose(): void;
}

export function createPageQueue(
  render: (page: number, signal: AbortSignal) => Promise<void>,
  options: PageQueueOptions = {},
): PageQueue {
  let running = false;
  let disposed = false;
  let pending: number | null = null;
  let shown: number | null = null;
  let controller: AbortController | null = null;
  let waiters: Array<() => void> = [];

  const settleWaiters = (): void => {
    const ready = waiters;
    waiters = [];
    for (const resolve of ready) resolve();
  };

  const drain = async (): Promise<void> => {
    running = true;
    while (!disposed && pending !== null) {
      const page = pending;
      pending = null;
      if (page === shown) continue;
      const current = new AbortController();
      controller = current;
      try {
        await render(page, current.signal);
        if (current.signal.aborted) break;
        shown = page;
        options.onRendered?.(page);
      } catch (error: unknown) {
        shown = null;
        if (!current.signal.aborted) {
          try {
            options.onError?.(error, page);
          } catch {
            // An error notification must not take the queue down.
          }
        }
      } finally {
        controller = null;
      }
    }
    running = false;
    settleWaiters();
  };

  return {
    request(page: number): void {
      if (disposed) return;
      pending = page;
      if (!running) void drain();
    },
    invalidate(): void {
      shown = null;
    },
    hasPending(): boolean {
      return pending !== null;
    },
    idle(): Promise<void> {
      if (!running && pending === null) return Promise.resolve();
      return new Promise<void>((resolve) => {
        waiters.push(resolve);
      });
    },
    dispose(): void {
      disposed = true;
      pending = null;
      controller?.abort();
      if (!running) settleWaiters();
    },
  };
}
