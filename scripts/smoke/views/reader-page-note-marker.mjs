// Matrix view: a page note is saved, the marker is visible in the page's top margin.
// Rules: blank-control (the marker is visible), rect-overlap.
// The canonical marker contract: [data-bs-page-note-marker]; the older forms
// (.bs-rd-pagemark, .bs-rd-note-marker) are accepted for backward compatibility. The product draws
// the marker; smoke-01's notes are on pages 6 and 9, while the reader opens on resume page 7
// (PROGRESS_PAGES[0]=7). So the view goes from the PAGE FIELD to a page that has a note and waits for the marker
// (at most 3 s); if there is no marker it is marked as not established with an explicit reason.
import { defineView } from '../view-registry.mjs';
import { clickAt, notEstablished, waitFor, waitReaderReady, waitVisibleAny } from './_state.mjs';

const MARKER_SELECTORS = ['[data-bs-page-note-marker]', '.bs-rd-pagemark', '.bs-rd-note-marker'];
/**
 * The matrix seed's (`matrix-content.mjs`) page note is on the 2nd book (`books[1]`, page 2); the first book is left clean ON PURPOSE.
 * The old view looked for the smoke-01 fixture's page 6/9 notes in the first book: the matrix seed does not write these, and 24 cells
 * were counted as unmeasurable with "page 9 shows no page-note marker".
 */
const NOTE_BOOK_INDEX = 1;
const NOTE_PAGES = [2];

/** Goes to the target page with a real click on the page field + the real keyboard; `data-bs-page` is verified. */
async function gotoPage(page, target) {
  if (!(await clickAt(page, '.bs-rd-pgin'))) return false;
  await page.keyboard.press('Control+a');
  await page.keyboard.type(String(target));
  await page.keyboard.press('Enter');
  const reached = await waitFor(page, (want) => document.documentElement.dataset.bsPage === want, {
    timeoutMs: 3000,
    arg: String(target),
    label: `page ${target}`,
  });
  return reached !== null;
}

export default defineView({
  id: 'reader-page-note-marker',
  nsQuery: 'view=reader&note=1',
  data: 'seeded',
  async prepare(ctx) {
    const noteBook = ctx.books[NOTE_BOOK_INDEX];
    if (noteBook === undefined) {
      notEstablished(ctx, 'the seeded library has no second book (page-note book)');
      return;
    }
    await ctx.goto(`view=reader&book=${encodeURIComponent(noteBook.id)}`);
    if (!(await waitReaderReady(ctx.page))) {
      notEstablished(ctx, 'reader did not reach a readable first page');
      return;
    }
    if (ctx.target === 'mock') {
      notEstablished(ctx, 'the mock reader has no page notes, so no top-margin marker exists');
      return;
    }
    let reached = null;
    let marked = false;
    for (const pageNumber of NOTE_PAGES) {
      if (!(await gotoPage(ctx.page, pageNumber))) continue;
      reached = pageNumber;
      marked = await waitVisibleAny(ctx.page, MARKER_SELECTORS, 3000);
      if (marked) break;
    }
    if (reached === null) {
      notEstablished(
        ctx,
        'the page field could not reach page 2, where the seeded second book has its page note',
      );
      return;
    }
    if (!marked) {
      notEstablished(
        ctx,
        `page ${reached} shows no page-note marker, although the seeded book has a page note there`,
      );
    }
  },
});
