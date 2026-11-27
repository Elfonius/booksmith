/**
 * Visual marks for highlight nodes. The three engines (PDF, text, EPUB) paint the same rectangle
 * layer; color, style and note hint are drawn in `highlight.css` from these data attributes.
 * It does not touch persistence: marks are only a visual layer (color → underline style is mapped in CSS).
 */
import type { HighlightSpec } from './engine';

/** Reduces page rotation to 0/90/180/270; an invalid value counts as 0. */
function normalizedTurn(rotation: number | undefined): 0 | 90 | 180 | 270 {
  if (rotation === undefined || !Number.isFinite(rotation)) return 0;
  const turn = (((Math.round(rotation / 90) * 90) % 360) + 360) % 360;
  return turn === 90 || turn === 180 || turn === 270 ? turn : 0;
}

/**
 * Writes the id, color, rotation and note marker onto a highlight's rectangle nodes.
 * `rotation`: the displayed page's rotation (PDF only; the text/EPUB flow is always 0).
 * The note hint sits only on the last node (line end): the marker appears once at the end of the highlight.
 */
export function markHighlightNodes(
  nodes: readonly HTMLElement[],
  item: Pick<HighlightSpec, 'id' | 'color' | 'hasNote'>,
  rotation?: number,
): void {
  const turn = normalizedTurn(rotation);
  for (const node of nodes) {
    node.dataset.bsHighlightId = item.id;
    if (item.color !== null) node.dataset.bsHighlightColor = item.color;
    if (turn !== 0) node.dataset.bsHighlightRot = String(turn);
  }
  const last = nodes[nodes.length - 1];
  if (item.hasNote === true && last !== undefined) last.dataset.bsHighlightNote = '1';
}
