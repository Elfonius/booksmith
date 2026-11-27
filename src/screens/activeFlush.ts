/**
 * Shared registry of active progress savers ("progress is never lost").
 *
 * When the window closes Rust emits the `bs://flush-before-close` event and waits for
 * `close_ready` from the front end (src-tauri `close_guard`). The reader registers its saver's
 * `flush()` function here; the `App`-level listener
 * (`CloseFlushBridge`) waits for all of them with `flushAll()`. A pure module: it knows nothing
 * about the DOM or IPC.
 */

type Flusher = () => Promise<void>;

const flushers = new Set<Flusher>();

/** Registers the flusher; the returned function removes the registration (called on unmount). */
export function registerFlush(flush: Flusher): () => void {
  flushers.add(flush);
  return () => {
    flushers.delete(flush);
  };
}

/**
 * Runs all registered flushers in parallel and waits for all to finish.
 * Resolves immediately if there are none. If a flusher throws/rejects the others still
 * complete, then the first error is **passed on** to the caller (not swallowed).
 */
export async function flushAll(): Promise<void> {
  const results = await Promise.allSettled(
    [...flushers].map(async (flush) => {
      await flush();
    }),
  );
  for (const result of results) {
    if (result.status === 'rejected') throw result.reason;
  }
}
