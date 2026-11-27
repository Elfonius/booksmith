/**
 * Tiering of the reader toolbar by container width.
 *
 * The bar tiers by its own width, not by screen width; so the measure is
 * **CSS pixels** and `Toolbar.tsx` passes the `.bs-rd-bar` box's `clientWidth`
 * directly. The module is PURE: no DOM, React or browser API.
 *
 * Contract (North Star `NOTES.reader.md` · product handoff contract):
 * - `> 1100`: icon + visible text label.
 * - `<= 1100`: labels are hidden; the accessible name stays in `aria-label`.
 * - `<= 780`: Full screen moves into the `More` menu; the author line is hidden.
 * - `<= 560`: Highlight and Note also move into the `More` menu; the title and `/ total`
 *   are hidden.
 *
 * The Panel button stays in the bar at every tier; it only drops to an icon.
 *
 * If there is no measurement (`<= 0`, `NaN`) the wide tier is assumed: in jsdom, the first frame and
 * hidden surfaces no label is hidden just because "I couldn't measure".
 */

/** Buttons carried as primary controls in the bar (the order is a contract). */
export type ToolbarControlId = 'search' | 'highlight' | 'note' | 'panel' | 'look' | 'full';

/** Tiers: wide / medium / narrow / very narrow. */
export type ToolbarTier = 'wide' | 'medium' | 'narrow' | 'tiny';

/** Container width (CSS px) at which labels are hidden. */
export const TOOLBAR_LABEL_BREAKPOINT_CSS = 1100;
/** Container width (CSS px) at which Full screen moves into More. */
export const TOOLBAR_FULLSCREEN_BREAKPOINT_CSS = 780;
/** Container width (CSS px) at which Highlight and Note move into More. */
export const TOOLBAR_COMPACT_BREAKPOINT_CSS = 560;

/** Control order in the bar: Search · Highlight · Note | Panel · View | Fullscreen. */
export const TOOLBAR_CONTROLS: readonly ToolbarControlId[] = Object.freeze([
  'search',
  'highlight',
  'note',
  'panel',
  'look',
  'full',
]);

export interface ToolbarLayout {
  tier: ToolbarTier;
  /** Do the primary buttons show icon + text label? */
  showLabels: boolean;
  /** Is the "Library" label of the back link visible (hidden at <= 780)? */
  showBackLabel: boolean;
  /** Is the book title visible (hidden at <= 560)? */
  showTitle: boolean;
  /** Is the author line visible (hidden at <= 780)? */
  showAuthor: boolean;
  /** Is the `/ total` part of the page box visible (hidden at <= 560)? */
  showPageTotal: boolean;
  /** Controls remaining in the bar (inventory order). */
  bar: ToolbarControlId[];
  /** Controls moved into the `More` menu (inventory order). */
  more: ToolbarControlId[];
}

function makeLayout(
  tier: ToolbarTier,
  options: {
    showLabels: boolean;
    showBackLabel: boolean;
    showTitle: boolean;
    showAuthor: boolean;
    showPageTotal: boolean;
    drop: readonly ToolbarControlId[];
  },
): ToolbarLayout {
  const drop = new Set<ToolbarControlId>(options.drop);
  return {
    tier,
    showLabels: options.showLabels,
    showBackLabel: options.showBackLabel,
    showTitle: options.showTitle,
    showAuthor: options.showAuthor,
    showPageTotal: options.showPageTotal,
    bar: TOOLBAR_CONTROLS.filter((id) => !drop.has(id)),
    more: TOOLBAR_CONTROLS.filter((id) => drop.has(id)),
  };
}

/**
 * Tier and distribution by the measured bar width. Thresholds are inclusive
 * (`<=`): 1100 is exactly medium, 780 exactly narrow, 560 exactly very narrow.
 */
export function toolbarLayoutFor(widthCss: number): ToolbarLayout {
  if (!Number.isFinite(widthCss) || widthCss <= 0) {
    return makeLayout('wide', {
      showLabels: true,
      showBackLabel: true,
      showTitle: true,
      showAuthor: true,
      showPageTotal: true,
      drop: [],
    });
  }
  if (widthCss > TOOLBAR_LABEL_BREAKPOINT_CSS) {
    return makeLayout('wide', {
      showLabels: true,
      showBackLabel: true,
      showTitle: true,
      showAuthor: true,
      showPageTotal: true,
      drop: [],
    });
  }
  if (widthCss > TOOLBAR_FULLSCREEN_BREAKPOINT_CSS) {
    return makeLayout('medium', {
      showLabels: false,
      showBackLabel: true,
      showTitle: true,
      showAuthor: true,
      showPageTotal: true,
      drop: [],
    });
  }
  if (widthCss > TOOLBAR_COMPACT_BREAKPOINT_CSS) {
    return makeLayout('narrow', {
      showLabels: false,
      showBackLabel: false,
      showTitle: true,
      showAuthor: false,
      showPageTotal: true,
      drop: ['full'],
    });
  }
  return makeLayout('tiny', {
    showLabels: false,
    showBackLabel: false,
    showTitle: false,
    showAuthor: false,
    showPageTotal: false,
    drop: ['highlight', 'note', 'full'],
  });
}
