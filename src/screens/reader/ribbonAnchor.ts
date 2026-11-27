/**
 * Bookmark ribbon position.
 *
 * On a paper-backed stage (text, EPUB, PDF) the stage itself is the page; the ribbon sits at the
 * stage corner (CSS default). In comics and spread mode the stage is a transparent
 * STAGE: the ribbon stayed at the window's top-right corner over the wood. Here the
 * ribbon is anchored to the top-right corner of the visible page box (the combined box of both pages in spread mode);
 * the edge offsets (10 from the right, -1 art pixel from the top) are the same as on the paper-backed
 * stage, so it sits in the same place in all formats.
 *
 * Pure computation: reading the DOM is the caller's job (`BookmarkRibbon`); only geometry here.
 */

export interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Offset from the right (art pixels): same as `reader.css` `.bs-rd-bmtab { right }`. */
export const RIBBON_RIGHT_ART = 10;
/** Overhang at the top (art pixels): `.bs-rd-bmtab { top: -1 }`. */
export const RIBBON_TOP_ART = -1;

export interface RibbonPlacement {
  /** From the stage's top edge to the ribbon's top edge (css px). */
  top: number;
  /** From the stage's right edge to the ribbon's right edge (css px). */
  right: number;
}

/**
 * `pages` are the page boxes visible inside the stage. They are clamped to the stage (continuous-mode pages that overflow by
 * scrolling cannot leave the stage). A box with no size or not intersecting the stage is
 * ignored; if no usable box remains it returns `null` (CSS default, stage corner).
 */
export function ribbonPlacement(
  stage: RectLike,
  pages: readonly RectLike[],
  artPx: number,
): RibbonPlacement | null {
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  for (const page of pages) {
    const width = page.right - page.left;
    const height = page.bottom - page.top;
    if (!(width > 0 && height > 0)) continue;
    if (page.bottom <= stage.top || page.top >= stage.bottom) continue;
    if (page.right <= stage.left || page.left >= stage.right) continue;
    top = Math.min(top, Math.max(page.top, stage.top));
    right = Math.max(right, Math.min(page.right, stage.right));
  }
  if (!Number.isFinite(top) || !Number.isFinite(right)) return null;
  return {
    top: top - stage.top + RIBBON_TOP_ART * artPx,
    right: stage.right - right + RIBBON_RIGHT_ART * artPx,
  };
}
