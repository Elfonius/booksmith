/**
 * PDF selection → locator, highlight rectangle painting and search
 * hit rectangles.
 *
 * This is the half that touches the DOM; pure geometry/text is in `locator.ts`. Renderer
 * boundary: PDF.js is called only from `engine.ts`; this file uses only
 * DOM APIs.
 *
 * Scope: single page, single segment; page rotation 0/90/180/270. If the selection
 * start/end falls outside the text layer `null` is returned (a made-up locator with
 * offset −1 is forbidden). Locator rectangles are always in unrotated
 * page space; the view→page transform is in `locator.ts`.
 */
import {
  contextAround,
  displayPageSize,
  displayUnitRectToPage,
  mergeLineRects,
  normalizeRect,
  quarterTurns,
  sliceRangesForCharRange,
  type LineRect,
  type PdfLocator,
  type Rect,
  type TextSlice,
} from './locator';

/** Displayed-page context the selection is converted against (built by `PdfPageView`). */
export interface SelectionPageContext {
  /** 1-based physical page. */
  page: number;
  /** `getPageLabels()` label; null if absent. */
  pageLabel: string | null;
  /** Unrotated page size (PDF units); `/Rotate` not applied. */
  pageSize: { w: number; h: number };
  /** Displayed page rotation (0/90/180/270, clockwise; PDF.js `viewport.rotation`). */
  rotation: number;
  /** Displayed scale: CSS px = page space × scale. */
  scale: number;
  /** Raw page text produced by `pageTextFromItems` (offsets come from here). */
  pageText: string;
  /** Page container (`.bs-page`): rectangles are measured relative to it. */
  container: Element;
  /** Text layer root (`.bs-text-layer`). */
  root: Element;
  /** Text layer div → `slices` index (PDF.js produces a div for each `str` item). */
  spanIndex: ReadonlyMap<Element, number>;
  /** Item slices of the page text (`TextSlice.start` is an absolute offset). */
  slices: readonly TextSlice[];
}

/**
 * Converts the DOM selection to a locator.
 *
 * - Rectangles come from `getClientRects()`: view coordinates → CSS px relative to the page
 *   container → displayed page space (÷ scale) → 0..1 normalized → adjacent boxes on
 *   the same line are merged → converted to unrotated page space (independent of rotation).
 * - `quote` comes from the DOM (`selection.toString()`), `prefix`/`suffix` 32 each from the page text.
 * - No selection, empty, or outside the text layer (offset −1): `null`. An unsupported
 *   rotation (not a multiple of 90) is also `null`: no wrong box is stored.
 */
export function selectionToLocator(
  selection: Selection | null,
  context: SelectionPageContext,
): PdfLocator | null {
  if (selection === null || selection.rangeCount === 0 || selection.isCollapsed) return null;
  if (quarterTurns(context.rotation) === null) return null;

  const range = selection.getRangeAt(0);
  const quote = selection.toString();
  if (quote.length === 0) return null;

  const start = pointOffset(context, range.startContainer, range.startOffset, true);
  const end = pointOffset(context, range.endContainer, range.endOffset, false);
  if (start < 0 || end < 0 || end <= start) return null;

  const origin = context.container.getBoundingClientRect();
  const lineRects: LineRect[] = [];
  for (const span of context.spanIndex.keys()) {
    if (!range.intersectsNode(span)) continue;
    const textNode = span.firstChild;
    if (textNode === null || textNode.nodeType !== Node.TEXT_NODE) continue;
    const piece = document.createRange();
    piece.selectNodeContents(textNode);
    if (range.startContainer === textNode) piece.setStart(textNode, range.startOffset);
    if (range.endContainer === textNode) piece.setEnd(textNode, range.endOffset);
    const vertical = textIsVertical(span, context.rotation);
    for (const rect of clientRectsToRect(context, origin, piece)) {
      lineRects.push({ rect, vertical });
    }
  }
  const pageRects = mergeLineRects(lineRects).map((rect) =>
    displayUnitRectToPage(rect, context.rotation),
  );
  // A locator without rectangles cannot be drawn; even anchor repair needs the primary box.
  if (pageRects.length === 0) return null;

  const { prefix, suffix } = contextAround(context.pageText, start, end);
  return {
    v: 1,
    type: 'pdf',
    page: context.page,
    page_label: context.pageLabel,
    page_size: { w: context.pageSize.w, h: context.pageSize.h },
    rotation: context.rotation,
    segments: [{ page: context.page, rects: pageRects }],
    quote,
    prefix,
    suffix,
  };
}

/**
 * Converts a character range in the page text to a text-layer DOM range and produces
 * 0..1 normalized rectangles — search hit highlighting.
 *
 * The same measurement as `selectionToLocator` (view → page container → ÷ `scale` →
 * normalize), but it stays in **display space** (not persisted; drawing goes straight to
 * the displayed page), so it works independent of rotation. For an unsupported
 * rotation (not a multiple of 90), when there is no text layer (`text: false`) or when the range falls on no
 * item it returns an empty array; the caller shows only the counter.
 */
export function charRangeToRects(
  context: SelectionPageContext,
  startChar: number,
  endChar: number,
): Rect[] {
  if (quarterTurns(context.rotation) === null) return [];
  const pieces = sliceRangesForCharRange(context.slices, startChar, endChar);
  if (pieces.length === 0) return [];

  // `spanIndex` is item → slice index; here the reverse direction (index → item) is needed.
  const bySlice = new Map<number, Element>();
  for (const [element, index] of context.spanIndex) bySlice.set(index, element);

  const origin = context.container.getBoundingClientRect();
  const rects: Rect[] = [];
  for (const piece of pieces) {
    const element = bySlice.get(piece.slice);
    const textNode = element?.firstChild;
    if (textNode === null || textNode === undefined || textNode.nodeType !== Node.TEXT_NODE)
      continue;
    const length = textNode.textContent?.length ?? 0;
    const start = Math.min(piece.start, length);
    const end = Math.min(piece.end, length);
    if (end <= start) continue;
    const range = document.createRange();
    range.setStart(textNode, start);
    range.setEnd(textNode, end);
    rects.push(...clientRectsToRect(context, origin, range));
  }
  return rects;
}

/**
 * Is the span's text direction vertical on screen? PDF.js `TextLayer` writes the text's angle
 * in **unrotated page space** to the `--rotate` custom property (NOT including the page `/Rotate`:
 * `TextLayer` uses only the `[1, 0, 0, -1, ...]` transform, and the view's rotation is applied by the
 * container's `data-main-rotation` CSS; see `text-layer.css`).
 * Screen angle = `--rotate` + page rotation. If the angle is zero the property is not written at all
 * (horizontal in page space). For an angle that deviates more than ±15° from an axis (skewed) or is
 * unreadable `null` is returned: that box is not merged at all (the safe side).
 */
function textIsVertical(span: Element, pageRotation: number): boolean | null {
  const raw = (span as HTMLElement).style?.getPropertyValue('--rotate') ?? '';
  const own = raw.trim() === '' ? 0 : Number.parseFloat(raw);
  if (!Number.isFinite(own)) return null;
  const degrees = own + pageRotation;
  const turn = ((degrees % 180) + 180) % 180; // 0 ≡ horizontal, 90 ≡ vertical
  const tolerance = 15;
  if (turn <= tolerance || turn >= 180 - tolerance) return false;
  if (Math.abs(turn - 90) <= tolerance) return true;
  return null;
}

/** Normalizes the range's view rectangles to 0..1 in displayed page space. */
function clientRectsToRect(context: SelectionPageContext, origin: DOMRect, range: Range): Rect[] {
  const rects: Rect[] = [];
  const shown = displayPageSize(context.pageSize, context.rotation);
  for (const clientRect of Array.from(range.getClientRects())) {
    if (clientRect.width === 0 || clientRect.height === 0) continue;
    const pageRect: Rect = {
      x: (clientRect.left - origin.left) / context.scale,
      y: (clientRect.top - origin.top) / context.scale,
      w: clientRect.width / context.scale,
      h: clientRect.height / context.scale,
    };
    const normalized = normalizeRect(pageRect, shown.w, shown.h);
    if (normalized !== null) rects.push(normalized);
  }
  return rects;
}

/**
 * The `.bs-page` container where the selection started. In continuous mode several
 * pages are rendered at once; the engine maps the selection to **which page** it belongs to
 * through this container (same result in single-page mode). `null` if there is no selection or it
 * is outside the text layer.
 *
 * For a selection crossing a page boundary only the start container is returned; the
 * selection's locator is rejected in `selectionToLocator` (no made-up multi-page box is written).
 */
export function selectionPageContainer(selection: Selection | null): Element | null {
  if (selection === null || selection.rangeCount === 0) return null;
  const node = selection.getRangeAt(0).startContainer;
  const element = node instanceof Element ? node : node.parentElement;
  return element?.closest('.bs-page') ?? null;
}

/**
 * Combined rectangle of the selection in view (viewport) coordinates — for the selection toolbar
 * position (`onSelection` `anchor`). `null` if there is no selection.
 */
export function selectionAnchor(selection: Selection | null): Rect | null {
  if (selection === null || selection.rangeCount === 0 || selection.isCollapsed) return null;
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;
  for (const rect of Array.from(selection.getRangeAt(0).getClientRects())) {
    if (rect.width === 0 || rect.height === 0) continue;
    left = Math.min(left, rect.left);
    top = Math.min(top, rect.top);
    right = Math.max(right, rect.right);
    bottom = Math.max(bottom, rect.bottom);
  }
  if (!(right > left) || !(bottom > top)) return null;
  return { x: left, y: top, w: right - left, h: bottom - top };
}

/**
 * Draws the given CSS px rectangles as absolutely positioned layer boxes in the container
 * (preparation for the highlight layer; persistence and management are elsewhere).
 * Invalid/empty rectangles are skipped; the drawn elements are returned.
 */
export function paintRects(container: HTMLElement, rects: readonly Rect[]): HTMLElement[] {
  const painted: HTMLElement[] = [];
  for (const rect of rects) {
    if (!(rect.w > 0) || !(rect.h > 0)) continue;
    if (![rect.x, rect.y, rect.w, rect.h].every((value) => Number.isFinite(value))) continue;
    const node = document.createElement('div');
    node.className = 'bs-highlight';
    node.style.left = `${rect.x}px`;
    node.style.top = `${rect.y}px`;
    node.style.width = `${rect.w}px`;
    node.style.height = `${rect.h}px`;
    container.append(node);
    painted.push(node);
  }
  return painted;
}

/** `slices` index of the text layer div containing the DOM node; −1 if none. */
function spanIndexOf(context: SelectionPageContext, node: Node): number {
  let element: Element | null = node instanceof Element ? node : node.parentElement;
  while (element !== null) {
    const index = context.spanIndex.get(element);
    if (index !== undefined) return index;
    element = element.parentElement;
  }
  return -1;
}

/**
 * Converts the selection boundary to a UTF-16 offset in the page text; −1 if outside the layer.
 * (−1 is never counted as a valid offset.)
 */
function pointOffset(
  context: SelectionPageContext,
  container: Node,
  offset: number,
  isStart: boolean,
): number {
  if (container.nodeType === Node.TEXT_NODE) {
    const index = spanIndexOf(context, container);
    const slice = index >= 0 ? context.slices[index] : undefined;
    return slice === undefined ? -1 : slice.start + offset;
  }
  const index = spanIndexOf(context, container);
  if (index >= 0) {
    const slice = context.slices[index];
    return slice === undefined ? -1 : slice.start + (isStart ? 0 : slice.str.length);
  }
  if (container !== context.root) return -1;
  // Text layer root: offset is a child index (a selection can start between two divs).
  const children = Array.from(container.childNodes);
  const pick = isStart ? children[offset] : children[offset - 1];
  if (pick === undefined) return isStart ? context.pageText.length : 0;
  const picked = spanIndexOf(context, pick);
  if (picked < 0) return -1;
  const slice = context.slices[picked];
  return slice === undefined ? -1 : slice.start + (isStart ? 0 : slice.str.length);
}
