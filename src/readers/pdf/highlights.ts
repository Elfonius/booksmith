/**
 * PDF highlight persistence: loads notes from IPC and writes the selection
 * as a note (`setHighlights` / `ReaderEngine`, the note model).
 *
 * Boundary: IPC calls are here, drawing is in `engine.ts`. `engine.ts` knows nothing
 * about IPC (renderer boundary); the UI sees only these two modules.
 * The `locator_json` coming from the store is untrusted input:
 * `parsePdfLocatorJson` validates the format, a broken row is silently skipped —
 * a made-up locator is never drawn.
 */
import { isIpcError, type AnnotationSummary, type Ipc } from '../../ipc';
import type { HighlightSpec } from './engine';
import { isPdfLocatorPositioned, parsePdfLocatorJson, type PdfLocator } from './locator';

/** A note from the store + the resolved locator. */
export interface LoadedHighlight {
  summary: AnnotationSummary;
  locator: PdfLocator;
  /**
   * Does the locator carry a drawable box? False if the `page_size`/`segments` that Rust
   * treats as optional are missing or the rotation is invalid:
   * the highlight stays in the list, no box is drawn on the page and the engine reports it as "orphan";
   * it does not vanish silently.
   */
  positioned: boolean;
}

/**
 * Converts `annotation_list` output into drawable highlights.
 * Only rows with `kind === 'highlight'` and a valid PDF locator are included
 * (region-note drawing is out of scope here). A missing
 * optional field that Rust accepts does **not** drop the row; `positioned` becomes false.
 */
export function highlightsFromAnnotations(
  annotations: readonly AnnotationSummary[],
): LoadedHighlight[] {
  const loaded: LoadedHighlight[] = [];
  for (const summary of annotations) {
    if (summary.kind !== 'highlight') continue;
    const locator = parsePdfLocatorJson(summary.locator_json);
    if (locator === null) continue;
    loaded.push({ summary, locator, positioned: isPdfLocatorPositioned(locator) });
  }
  return loaded;
}

/** The book's non-deleted highlights (an IPC error propagates up). */
export async function loadHighlights(ipc: Ipc, bookId: string): Promise<LoadedHighlight[]> {
  const annotations = await ipc.call('annotation_list', { bookId });
  return highlightsFromAnnotations(annotations);
}

/**
 * Like `loadHighlights`, but an error does not take the page down:
 * if `annotation_list` fails it returns an empty list and the error code; the caller draws the page without highlights.
 */
export async function loadHighlightsOrEmpty(
  ipc: Ipc,
  bookId: string,
): Promise<{ loaded: LoadedHighlight[]; errorCode: string | null }> {
  try {
    return { loaded: await loadHighlights(ipc, bookId), errorCode: null };
  } catch (error: unknown) {
    return { loaded: [], errorCode: isIpcError(error) ? error.code : 'unknown' };
  }
}

/** Declarative specs for a single page (draws a single page). */
export function specsForPage(loaded: readonly LoadedHighlight[], page: number): HighlightSpec[] {
  return loaded
    .filter((item) => item.locator.page === page)
    .map((item) => ({ id: item.summary.id, color: item.summary.color, locator: item.locator }));
}

export interface SaveHighlightOptions {
  bookId: string;
  /** `books.quick_hash`: the file identity at the moment the note was created. */
  anchoredHash: string;
  /** Semantic token name; a single color `yellow` for now. */
  color: string;
  locator: PdfLocator;
  /** Note text; null for a highlight without a note. */
  note?: string | null;
}

/**
 * Writes the locator produced from a selection as a persistent note (`annotation_create`).
 * `quote` comes from the locator itself; the `locator_json` envelope
 * is stored as is.
 */
export async function saveSelectionHighlight(
  ipc: Ipc,
  options: SaveHighlightOptions,
): Promise<AnnotationSummary> {
  return ipc.call('annotation_create', {
    input: {
      book_id: options.bookId,
      kind: 'highlight',
      color: options.color,
      quote: options.locator.quote,
      note: options.note ?? null,
      locator_json: JSON.stringify(options.locator),
      anchored_hash: options.anchoredHash,
    },
  });
}
