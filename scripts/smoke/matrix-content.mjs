// Matrix seed: synthetic POPULATED content. The Notes / Bookmarks / Collections / Stats screens used to be measured
// only in the EMPTY state; this module writes highlights, notes, page notes, bookmarks, collections and reading sessions on top of
// the synthetic books through the product's own IPC paths (annotation_create, shelf_create/shelf_add_book,
// session_start/session_finish). There are no personal files/text; everything is fixed text defined in this file (same input = same data).
//
// Book choice: the first book (`books[0]`) is left clean ON PURPOSE; reader views (`reader*`) open the first book and
// keep measuring its state without highlights/bookmarks (`reader-no-selection` etc.). The content is on the 2nd-4th books.
//
// The pure plan (`contentPlan`) and the IPC executor (`seedContent`) are separate: the plan is unit tested, the executor is
// tested with a fake `invoke`; only `real-matrix.mjs` wires it to the real exe.

/** Index of the books to write content to (0 = clean; reader views open this one). */
export const CONTENT_BOOK_INDEXES = Object.freeze([1, 2, 3]);

const COLORS = Object.freeze(['yellow', 'green', 'blue', 'pink']);

// For each book: highlights (color; the note may be empty), one page note, two bookmarks. Page numbers are within the synthetic
// PDFs (`generate-smoke-set`, >= 3 pages). The texts include Turkish characters and one long note (line wrapping).
const PER_BOOK = Object.freeze([
  Object.freeze({
    highlights: Object.freeze([
      Object.freeze({
        page: 1,
        quote: 'Işık yayıldı ve gölgeler geri çekildi',
        note: 'Açılış cümlesi; sonra yeniden oku.',
      }),
      Object.freeze({
        page: 2,
        quote: 'İstanbul’da kâğıt ve mürekkep kokusu',
        note: null,
      }),
      Object.freeze({
        page: 3,
        quote: 'Şiirin ritmi nefesle başlar, dizeyle sürer',
        note: 'Bu bölümün tamamı çok önemli: ritim, tekrar ve sessizlik üzerine uzun bir not. Başka bir kitapla karşılaştır, sayfa kenarına da yaz, sonra dışa aktarırken eksiksiz gelip gelmediğine bak.',
      }),
    ]),
    pageNote: Object.freeze({ page: 2, note: 'Bu sayfa için genel not: haritayı tekrar çiz.' }),
    bookmarks: Object.freeze([1, 3]),
  }),
  Object.freeze({
    highlights: Object.freeze([
      Object.freeze({
        page: 1,
        quote: 'The harbour lamps came on one by one',
        note: 'Good image for the opening.',
      }),
      Object.freeze({
        page: 2,
        quote: 'Ustanın elleri, deri ciltli kitabın sırtını özenle yeniden dikti',
        note: null,
      }),
      Object.freeze({
        page: 3,
        quote: 'ÖĞRENCİ okul yolunda yürüdü',
        note: 'ğüşiöç denemesi: ılık süt',
      }),
    ]),
    pageNote: Object.freeze({ page: 1, note: 'Start here next time.' }),
    bookmarks: Object.freeze([2]),
  }),
  Object.freeze({
    highlights: Object.freeze([
      Object.freeze({ page: 2, quote: 'Kar yağarken kimse acele etmez', note: 'Kış bölümü.' }),
      Object.freeze({ page: 3, quote: 'A good book is a lit window in a long street', note: null }),
    ]),
    pageNote: Object.freeze({ page: 3, note: 'Son sayfa: sonuç paragrafını özetle.' }),
    bookmarks: Object.freeze([1, 2, 3]),
  }),
]);

/** Two collections (names are user data: not language dependent). `bookIndexes` points to the book index. */
export const SHELVES = Object.freeze([
  Object.freeze({ name: 'Denizler ve yolculuklar', bookIndexes: Object.freeze([1, 2]) }),
  Object.freeze({ name: 'Kış okumaları', bookIndexes: Object.freeze([2, 3, 4]) }),
]);

/** Reading sessions: (book index, duration s, pages read). The durations vary the minutes/hours display. */
export const SESSIONS = Object.freeze([
  Object.freeze({ bookIndex: 1, seconds: 1260, pages: 14 }),
  Object.freeze({ bookIndex: 2, seconds: 2700, pages: 31 }),
  Object.freeze({ bookIndex: 3, seconds: 480, pages: 6 }),
  Object.freeze({ bookIndex: 1, seconds: 3420, pages: 38 }),
  Object.freeze({ bookIndex: 4, seconds: 900, pages: 9 }),
]);

/** Locator for a page-only bookmark / page note (the product's `pageNoteLocatorJson` format, PDF). */
function pageLocator(page) {
  return JSON.stringify({ v: 1, type: 'pdf', page });
}

/** Highlight locator (PDF): page, normalized rectangle, quote. */
function highlightLocator(page, quote, row) {
  const y = Math.round((0.12 + (row % 6) * 0.11) * 1000) / 1000;
  return JSON.stringify({
    v: 1,
    type: 'pdf',
    page,
    page_label: String(page),
    page_size: { w: 612, h: 792 },
    rotation: 0,
    segments: [{ page, rects: [{ x: 0.1, y, w: 0.42, h: 0.02 }] }],
    quote,
    prefix: '',
    suffix: '',
  });
}

/**
 * Pure plan: `books` are book summaries (`{ id, quick_hash }`, at least 5 records are expected; with fewer it makes do with what it has).
 * The returned `annotations` are directly `annotation_create` input; `shelves` and `sessions` have their ids resolved.
 * @param {Array<{ id: string; quick_hash: string }>} books
 */
export function contentPlan(books) {
  const annotations = [];
  CONTENT_BOOK_INDEXES.forEach((bookIndex, slot) => {
    const book = books[bookIndex];
    const spec = PER_BOOK[slot];
    if (book === undefined || spec === undefined) return;
    spec.highlights.forEach((h, n) => {
      annotations.push({
        book_id: book.id,
        kind: 'highlight',
        color: COLORS[(slot + n) % COLORS.length],
        quote: h.quote,
        note: h.note,
        locator_json: highlightLocator(h.page, h.quote, n + slot),
        anchored_hash: book.quick_hash,
      });
    });
    annotations.push({
      book_id: book.id,
      kind: 'page_note',
      color: null,
      quote: null,
      note: spec.pageNote.note,
      locator_json: pageLocator(spec.pageNote.page),
      anchored_hash: book.quick_hash,
    });
    for (const page of spec.bookmarks) {
      annotations.push({
        book_id: book.id,
        kind: 'bookmark',
        color: null,
        quote: null,
        note: null,
        locator_json: pageLocator(page),
        anchored_hash: book.quick_hash,
      });
    }
  });
  const shelves = SHELVES.map((shelf) => ({
    name: shelf.name,
    bookIds: shelf.bookIndexes.map((i) => books[i]?.id).filter((id) => id !== undefined),
  }));
  const sessions = SESSIONS.flatMap((session) => {
    const book = books[session.bookIndex];
    return book === undefined
      ? []
      : [{ book_id: book.id, seconds: session.seconds, pages: session.pages }];
  });
  return { annotations, shelves, sessions };
}

/**
 * Writes the plan through the product's IPC paths. `invoke(cmd, args)` returns a Promise (in-page `__TAURI_INTERNALS__.invoke`).
 * The returned summary goes into the harness report/log. Throws on error (no silent partial seed): the caller stops the run.
 * @param {(cmd: string, args?: object) => Promise<unknown>} invoke
 * @param {Array<{ id: string; quick_hash: string }>} books
 */
export async function seedContent(invoke, books) {
  const plan = contentPlan(books);
  for (const input of plan.annotations) await invoke('annotation_create', { input });
  for (const shelf of plan.shelves) {
    const created = await invoke('shelf_create', { name: shelf.name });
    for (const bookId of shelf.bookIds) {
      await invoke('shelf_add_book', { shelfId: created.id, bookId });
    }
  }
  for (const session of plan.sessions) {
    const started = await invoke('session_start', { bookId: session.book_id });
    await invoke('session_finish', {
      sessionId: started.id,
      durationSeconds: session.seconds,
      pagesRead: session.pages,
      endLocatorJson: null,
    });
  }
  return {
    annotations: plan.annotations.length,
    highlights: plan.annotations.filter((a) => a.kind === 'highlight').length,
    notes: plan.annotations.filter((a) => a.note !== null).length,
    bookmarks: plan.annotations.filter((a) => a.kind === 'bookmark').length,
    shelves: plan.shelves.length,
    sessions: plan.sessions.length,
  };
}

/**
 * From the page: reads the book summaries (id + `quick_hash`) in library order (`library_books`, read-only).
 * The order of the given book ids `ids` is preserved (the matrix `ctx.books` order = the order the views use).
 * @param {import('playwright-core').Page} page
 * @param {string[]} ids
 */
export async function readBookSummaries(page, ids) {
  const items = await page.evaluate(async () => {
    const result = await window.__TAURI_INTERNALS__.invoke('library_books', {
      offset: 0,
      limit: 500,
    });
    return result.items.map((b) => ({ id: b.id, quick_hash: b.quick_hash }));
  });
  const byId = new Map(items.map((b) => [b.id, b]));
  return ids.map((id) => byId.get(id)).filter((b) => b !== undefined);
}
