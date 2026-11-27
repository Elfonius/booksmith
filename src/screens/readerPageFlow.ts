/**
 * Result flow of the reader's page draw: what happens when a page settles
 * on screen and when a draw fails, in one place. A pure module; it knows nothing about React,
 * the DOM or IPC, side effects come from outside via `effects`. Reader uses this;
 * `readerPageFlow.test.ts` tests the rules.
 *
 * Rules:
 * - `onShown(page)`: called as soon as a page settles on screen (the highlight IPC
 *   is not awaited, progress is not lost): the previous error is cleared, the page is written
 *   to the progress record.
 * - `onFailure(error, page)`: if there is no page on screen (book open) a book-level
 *   error; if there is a page on screen only a page-level error. In the second
 *   case the requested page, unless a newer request is pending, is
 *   rolled back to the page on screen; arrow keys continue from the page on screen.
 */

export interface PageFlowEffects {
  /** The page is scheduled to the progress record. */
  recordShown(page: number): void;
  /** Book and page error indicators are cleared. */
  clearErrors(): void;
  /** The book could not be opened (no page has been shown yet). */
  showBookError(error: unknown): void;
  /** A single page could not be drawn; the book is open, the toolbar is usable. */
  showPageError(error: unknown, failedPage: number): void;
  /** The requested page is rolled back to the page on screen. */
  rewindRequested(shownPage: number): void;
  /** After the failed draw, is there a newer request waiting to be drawn? */
  hasPendingRequest(): boolean;
}

export interface PageFlow {
  onShown(page: number): void;
  onFailure(error: unknown, page: number): void;
  /** The last successful page on screen; null if none. */
  shownPage(): number | null;
}

export function createPageFlow(effects: PageFlowEffects): PageFlow {
  let shown: number | null = null;
  return {
    onShown(page: number): void {
      shown = page;
      effects.clearErrors();
      effects.recordShown(page);
    },
    onFailure(error: unknown, page: number): void {
      if (shown === null) {
        effects.showBookError(error);
        return;
      }
      if (!effects.hasPendingRequest()) effects.rewindRequested(shown);
      effects.showPageError(error, page);
    },
    shownPage(): number | null {
      return shown;
    },
  };
}
