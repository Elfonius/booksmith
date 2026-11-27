/**
 * Bookmark ribbon: toggle at the top right corner of the page.
 * `aria-pressed` says whether the record exists, the name says the action; a closed ribbon is short
 * and dim, hover/focus extends it, when on it becomes full-length brass (CSS).
 *
 * `anchorToPage`: if the stage itself is not the page (comics, spread)
 * the ribbon is bound to the corner of the visible page box (`ribbonAnchor.ts`); the position is
 * refreshed on scroll/resize/page change. On a paper-backed stage
 * (text, EPUB, PDF single page) the CSS default is the stage corner.
 */
import { useEffect, useRef, type ReactNode } from 'react';

import { t } from '../../i18n';
import { artPx } from '../../shell/layout';
import { TooltipView, useTooltip } from '../../shell/ui';
import { ribbonPlacement } from './ribbonAnchor';

export interface BookmarkRibbonProps {
  bookmarked: boolean;
  onToggle: () => void;
  /** In comics and spread the ribbon is bound to the corner of the page box. */
  anchorToPage?: boolean;
}

/** Measures the page boxes visible on the same stage as the ribbon and writes the position; with no box it returns to the default. */
function useRibbonAnchor(buttonRef: { current: HTMLButtonElement | null }, enabled: boolean): void {
  useEffect(() => {
    const button = buttonRef.current;
    const stage = button?.parentElement ?? null;
    if (button === null || stage === null) return;
    const clear = (): void => {
      button.style.removeProperty('top');
      button.style.removeProperty('right');
    };
    if (!enabled) {
      clear();
      return;
    }
    let frame = 0;
    const apply = (): void => {
      frame = 0;
      // With edge crop the ribbon sits at the corner of the VISIBLE page: the crop window is measured, not the full page.
      const pages = Array.from(stage.querySelectorAll<HTMLElement>('.bs-page')).map((page) =>
        (page.closest('.bs-page-crop') ?? page).getBoundingClientRect(),
      );
      const placement = ribbonPlacement(stage.getBoundingClientRect(), pages, artPx());
      if (placement === null) {
        clear();
        return;
      }
      button.style.top = `${placement.top}px`;
      button.style.right = `${placement.right}px`;
    };
    const schedule = (): void => {
      if (frame === 0) frame = window.requestAnimationFrame(apply);
    };
    schedule();
    const observed = new Set<Element>();
    const resizeObserver =
      typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null;
    const observePages = (): void => {
      if (resizeObserver === null) return;
      for (const page of stage.querySelectorAll('.bs-page')) {
        if (observed.has(page)) continue;
        observed.add(page);
        resizeObserver.observe(page);
      }
    };
    resizeObserver?.observe(stage);
    observePages();
    // Page turning/mode change adds, removes or moves boxes.
    const mutationObserver =
      typeof MutationObserver === 'function'
        ? new MutationObserver((records) => {
            // The ribbon's own style write does not trigger re-measuring (to avoid a loop).
            if (records.every((record) => record.target === button)) return;
            observePages();
            schedule();
          })
        : null;
    mutationObserver?.observe(stage, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'class'],
    });
    stage.addEventListener('scroll', schedule, true);
    window.addEventListener('resize', schedule);
    return () => {
      if (frame !== 0) window.cancelAnimationFrame(frame);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      stage.removeEventListener('scroll', schedule, true);
      window.removeEventListener('resize', schedule);
      clear();
    };
  }, [buttonRef, enabled]);
}

export function BookmarkRibbon({
  bookmarked,
  onToggle,
  anchorToPage = false,
}: BookmarkRibbonProps): ReactNode {
  const { tip, show, hide } = useTooltip();
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  useRibbonAnchor(buttonRef, anchorToPage);
  const label = t(bookmarked ? 'rd.bm.remove' : 'rd.bm.add');
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="bs-rd-bmtab"
        data-act="bm"
        aria-label={label}
        data-tooltip={t('rd.bm.tip')}
        aria-pressed={bookmarked ? 'true' : 'false'}
        onMouseEnter={(event) => show(event.currentTarget, t('rd.bm.tip'))}
        onMouseLeave={hide}
        onFocus={(event) => show(event.currentTarget, t('rd.bm.tip'))}
        onBlur={hide}
        onClick={() => {
          hide();
          onToggle();
        }}
      >
        <i className="bs-rd-ribbon" aria-hidden="true" />
      </button>
      <TooltipView tip={tip} />
    </>
  );
}
