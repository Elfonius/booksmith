/**
 * Single-page view.
 *
 * The page layer split from `Reader.tsx` **without changing behavior**:
 * the `.bs-rd-view` subtree, DOM order, class names, `data-*` attributes and
 * ids are preserved exactly (the smoke/e2e selectors depend on them).
 *
 * Responsibility boundary:
 * - The component draws only the page surface and the status layers (skeleton, empty book,
 *   error, page-note marker); it knows nothing about the PDF engine, search, progress or
 *   toolbar.
 * - The zoom preview geometry (`fit × zoom`, page `scale()`) belongs to this surface
 *   and is bound to `useZoom` through `SinglePageViewHandle`. So the
 *   continuous/spread modes can carry their own surface geometry.
 * - `hostRef` is the scroll container: `useZoom` reads the wheel listener and scroll
 *   position from here; the component only binds the DOM node.
 *
 * There is no embedded user text: all visible texts come from the `t()` dictionary.
 */

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  type ReactNode,
  type RefObject,
} from 'react';

import { t } from '../../i18n';
import { ThemedIcon } from '../../shell/icons';
import type { ReadingTheme } from '../../styles/theme';
import { contentOverflowsViewport } from './fitViewport';
import { ReaderError } from './ReaderError';
import type { ZoomSnapshot } from './useZoom';

export interface SinglePageViewHandle {
  /** The engine's draw container (`.bs-rd-zoom-surface`); `null` in a mock book. */
  getSurface(): HTMLDivElement | null;
  /**
   * The engine drew a page at `zoom`: the base ("fit") size and the percent/
   * fit-width ratios are refreshed. The caller then applies the current zoom
   * with `preview`.
   */
  setRenderedGeometry(
    zoom: number,
    width: number,
    height: number,
    fitScale: number,
    fitWidthScale: number,
  ): void;
  /** Instant CSS preview: surface = fit size × zoom, page `scale()`. */
  preview(snapshot: ZoomSnapshot): void;
  /** The page's "fit" size (zoom = 1); `null` if nothing is drawn yet. */
  getFit(): { width: number; height: number } | null;
  /** `fitWidthScale / fitScale`; 1 if there is no measurement (fit page). */
  getFitWidthZoom(): number;
}

export interface SinglePageViewProps {
  /** Scroll container; `useZoom` binds the wheel listener here. */
  hostRef: RefObject<HTMLDivElement | null>;
  /** In a mock book a sample passage is drawn instead of the real PDF surface. */
  mock: boolean;
  /** The resolved reading theme; the canvas filter is selected from this attribute. */
  pageTheme: ReadingTheme;
  /** Is there a note on the current page? The marker appears only then. */
  hasPageNotes: boolean;
  loading: boolean;
  noBookOpen: boolean;
  pageError: string | null;
  pageFailure: string | null;
  onOpenPageNote(opener: HTMLElement): void;
  onRetryPage(): void;
  /** The "Back to library" action of the unopenable-book card. */
  onBack(): void;
}

export const SinglePageView = forwardRef<SinglePageViewHandle, SinglePageViewProps>(
  function SinglePageView(
    {
      hostRef,
      mock,
      pageTheme,
      hasPageNotes,
      loading,
      noBookOpen,
      pageError,
      pageFailure,
      onOpenPageNote,
      onRetryPage,
      onBack,
    },
    ref,
  ): ReactNode {
    /** Scroll surface: the engine draws the page here, its size grows with zoom. */
    const surfaceRef = useRef<HTMLDivElement | null>(null);
    /** Zoom of the last real draw: the live CSS multiplier is `zoom / renderZoom`. */
    const renderZoomRef = useRef(1);
    /** CSS size of the page at its "fit" scale (zoom = 1); preview geometry. */
    const fitSizeRef = useRef<{ width: number; height: number } | null>(null);
    /** The engine's base scales: the percentage and the "fit width" ratio come from here. */
    const fitScaleRef = useRef<{ page: number; width: number } | null>(null);

    /**
     * A stable scroll gutter is reserved only when the content exceeds the container. When fit page
     * fits, `data-bs-scroll='0'` stays; there is no gutter and the page is exactly centered.
     */
    const syncScrollGutter = useCallback((): void => {
      const host = hostRef.current;
      const surface = surfaceRef.current;
      if (host === null || surface === null) return;
      const overflow = contentOverflowsViewport(
        { width: surface.scrollWidth, height: surface.scrollHeight },
        { width: host.clientWidth, height: host.clientHeight },
      );
      const next = overflow ? '1' : '0';
      if (host.dataset.bsScroll !== next) host.dataset.bsScroll = next;
    }, [hostRef]);

    useImperativeHandle(
      ref,
      () => ({
        getSurface: () => surfaceRef.current,
        setRenderedGeometry(zoom, width, height, fitScale, fitWidthScale) {
          renderZoomRef.current = zoom;
          fitSizeRef.current = { width: width / zoom, height: height / zoom };
          fitScaleRef.current = { page: fitScale, width: fitWidthScale };
          syncScrollGutter();
        },
        preview(snapshot) {
          const surface = surfaceRef.current;
          const fit = fitSizeRef.current;
          if (surface === null || fit === null) return;
          surface.style.width = `${fit.width * snapshot.zoom}px`;
          surface.style.height = `${fit.height * snapshot.zoom}px`;
          const page = surface.firstElementChild;
          if (page instanceof HTMLElement) {
            const live = snapshot.zoom / renderZoomRef.current;
            page.style.transformOrigin = '0 0';
            page.style.transform = Math.abs(live - 1) < 1e-9 ? '' : `scale(${live})`;
          }
          syncScrollGutter();
        },
        getFit: () => fitSizeRef.current,
        getFitWidthZoom() {
          const scales = fitScaleRef.current;
          return scales === null || scales.page <= 0 ? 1 : scales.width / scales.page;
        },
      }),
      [syncScrollGutter],
    );

    // When the container is resized (window/panel/mode) the overflow state is refreshed.
    useEffect(() => {
      syncScrollGutter();
      if (typeof ResizeObserver !== 'function') return;
      const host = hostRef.current;
      if (host === null) return;
      const observer = new ResizeObserver(() => syncScrollGutter());
      observer.observe(host);
      return () => observer.disconnect();
    }, [hostRef, syncScrollGutter]);

    return (
      <div className="bs-rd-view">
        {mock ? (
          <div className="bs-rd-mockpage" aria-label={t('sample.title')}>
            <h2>{t('sample.title')}</h2>
            <p>{t('sample.p1')}</p>
            <p>{t('sample.p2')}</p>
            <p>{t('sample.p3')}</p>
          </div>
        ) : (
          <div
            className="bs-rd-page-host"
            ref={hostRef}
            /*
             * A region scrollable with ↑/↓/←/→ must be keyboard-focusable;
             * the visible focus ring is in the `.bs-rd-page-host:focus-visible` rule in `reader.css`.
             */
            tabIndex={0}
            /* Canvas wrapper; `reader.css` selects the filter from here. */
            data-page-theme={pageTheme}
          >
            {/* Scroll surface; its size = fit size × zoom. */}
            <div className="bs-rd-zoom-surface" ref={surfaceRef} />
          </div>
        )}

        {hasPageNotes ? (
          <button
            type="button"
            className="bs-rd-pagemark"
            data-bs-page-note-marker=""
            aria-label={t('reader.pagenote.open')}
            title={t('reader.pagenote.open')}
            aria-haspopup="dialog"
            onClick={(event) => onOpenPageNote(event.currentTarget)}
          >
            <ThemedIcon name="pagenote" />
          </button>
        ) : null}

        {loading ? (
          <div className="bs-rd-veil">
            <div className="bs-rd-skeleton" role="status" aria-label={t('reader.loading')} />
          </div>
        ) : null}

        {noBookOpen ? (
          <div className="bs-rd-veil">
            <div className="bs-rd-state" role="status">
              <h1 className="bs-rd-state-title">{t('reader.noBookOpen')}</h1>
              <p className="bs-rd-state-body">{t('reader.noBookHint')}</p>
            </div>
          </div>
        ) : null}

        {pageError === null ? null : (
          <div className="bs-rd-veil">
            <ReaderError code={pageError} onBack={onBack} />
          </div>
        )}

        {pageFailure === null ? null : (
          <div className="bs-rd-pagefail bs-panel" role="alert">
            <p className="bs-rd-pagefail-text">{t('reader.pageFailed')}</p>
            <button
              type="button"
              className="bs-rd-cbtn"
              data-bs-page-retry=""
              onClick={onRetryPage}
            >
              {t('library.retry')}
            </button>
          </div>
        )}
      </div>
    );
  },
);
