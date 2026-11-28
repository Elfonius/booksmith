/**
 * Side panel drawer (Library, Smithy; all window sizes): scene + "Also reading" + quote open from a
 * right-edge tab and overlay the shelf without reflow. Closed by default.
 *
 * Semantic role: the panel is an `<aside>` (complementary landmark), not a modal dialog. The main page
 * stays interactive while open and there is no focus trap. The tab carries `aria-expanded` + `aria-controls`.
 * Focus: moves to the Close button on open and returns to the tab on close; Esc closes. When closed, the panel
 * is `inert` (excluded from tab order and assistive tech).
 *
 * The tab slides with the drawer: vertical plaque on the right window edge when closed; top-left of the panel
 * header row when open so it never overlaps cards. When `pinned` (empty library at full layout), the tab and
 * Close button are omitted. Reduced motion / animations off disables the slide transition in CSS.
 * State persists in Rust settings (`library.drawer.open`). Prototype: `docs/design/north-star/views/library.js` `buildDrawer`.
 */

import { useCallback, useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';

import { t } from '../../i18n';
import { Icon } from '../../shell/icons';

/** Panel element ID (`aria-controls`). */
export const DRAWER_PANEL_ID = 'bs-drawer-panel';

export interface SideDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Pinned: panel stays visible with no tab or Close button (empty library at full layout). */
  pinned?: boolean;
  /** Shared delayed tooltip (`useTooltip`); omitted if not provided. */
  tip?: { show: (anchor: HTMLElement, content: ReactNode) => void; hide: () => void };
  children: ReactNode;
}

export function SideDrawer({
  open,
  onOpenChange,
  pinned = false,
  tip,
  children,
}: SideDrawerProps): ReactNode {
  const tabRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  /** Move focus only on explicit user toggle (never on initial render or when restoring saved state). */
  const moveFocus = useRef(false);

  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    if (open) closeRef.current?.focus();
    else tabRef.current?.focus();
  }, [open]);

  const toggle = useCallback(
    (next: boolean): void => {
      tip?.hide();
      moveFocus.current = true;
      onOpenChange(next);
    },
    [onOpenChange, tip],
  );

  const label = open ? t('lib.drawer.close') : t('lib.drawer.open');
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || !open) return;
    event.preventDefault();
    event.stopPropagation();
    toggle(false);
  };

  return (
    <div
      className="bs-drawer"
      data-open={open || pinned ? '1' : undefined}
      onKeyDown={pinned ? undefined : onKeyDown}
    >
      {pinned ? null : (
        <button
          ref={tabRef}
          type="button"
          className="bs-btn bs-btn-plate bs-drawer-tab"
          aria-expanded={open}
          aria-controls={DRAWER_PANEL_ID}
          aria-label={label}
          onMouseEnter={(event) => tip?.show(event.currentTarget, label)}
          onFocus={(event) => tip?.show(event.currentTarget, label)}
          onMouseLeave={() => tip?.hide()}
          onBlur={() => tip?.hide()}
          onClick={() => toggle(!open)}
        >
          <Icon name={open ? 'arrowr' : 'arrowl'} />
          <span className="bs-drawer-lbl">{t('lib.drawer.tab')}</span>
        </button>
      )}
      <aside
        id={DRAWER_PANEL_ID}
        className="bs-drawer-panel bs-scroll"
        aria-label={t('lib.drawer.h')}
        inert={!open && !pinned}
      >
        {pinned ? null : (
          <div className="bs-drawer-bar">
            <button
              ref={closeRef}
              type="button"
              className="bs-btn bs-btn-plate bs-drawer-close"
              aria-label={t('lib.drawer.close')}
              onClick={() => toggle(false)}
            >
              <Icon name="x" />
            </button>
          </div>
        )}
        {children}
      </aside>
    </div>
  );
}
