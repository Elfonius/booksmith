/**
 * Continuous vertical scrolling view.
 *
 * Virtualization:
 * - Layout is computed purely in `src/readers/pdf/continuous.ts`; this component
 *   only binds the boxes of visible + buffer pages to the DOM.
 * - The canvas pool is bounded by `CONTINUOUS_POOL_LIMIT`: visible pages are drawn
 *   first, then the buffer; canvases of pages outside the pool are emptied.
 * - During scrolling the old render is cancelled (`AbortController`); with fast
 *   scrolling no stale job queue builds up.
 *
 * Zoom:
 * - Default is fit width. The `zoom` multiplier applies to the column width;
 *   when layout is recomputed the visible (page, ratio) is preserved.
 * - DPR and the canvas pixel ceiling live in the engine (`engine.canvasBackingSize`);
 *   this component leaves rendering to the engine.
 *
 * The engine is format-independent (`ReaderEngine`); the text layer exists only on
 * engines with text support. Every rendered page is drawn through the engine's **single-page
 * text-layer path** (the `renderPageView` default; there is no separate layer code). Per-page
 * highlight and search layers are painted onto the same view object; layers of a page that
 * drops out of the pool are emptied too. Selection→locator is on the engine's common path.
 */

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';

import { t } from '../../i18n';
import {
  isTextPageView,
  visibleRegion,
  type HighlightSpec,
  type PageBand,
  type PageCrop,
  type ReaderEngine,
  type ReaderPageView,
  type Rect,
} from '../../readers/engine';
import { layoutSignature, type TextLayout } from '../../readers/typography';
import {
  CONTINUOUS_ARROW_STEP_ART,
  CONTINUOUS_OVERSCAN_PAGES,
  CONTINUOUS_PAGE_GAP_ART,
  CONTINUOUS_POOL_LIMIT,
  fallbackPageSize,
  layoutContinuousPages,
  locationToOffset,
  mostVisiblePage,
  planRenderPool,
  positionToLocation,
  preserveScrollAnchor,
  ratioFromFullPage,
  ratioToFullPage,
  visiblePageRange,
  type ContinuousLayout,
  type PageSize,
} from '../../readers/pdf/continuous';
import { cropKey, croppedSize, effectiveCrop, uncroppedSize } from '../../readers/pdf/crop';
import type { SearchHit } from '../../readers/pdf/search';
import { ThemedIcon } from '../../shell/icons';
import { artPx } from '../../shell/layout';
import { fitColumnWidth, pageLeftOffset } from './fitViewport';
import { ReaderError } from './ReaderError';
import { prefersReducedMotion, readerScrollBehavior, scrollHostByStep } from './scrollStep';
import type { ReadingTheme } from '../../styles/theme';
import { ZOOM_SETTLE_MS, type ZoomSnapshot } from './useZoom';

/** Height of the fit box: large so that the width fit wins. */
const FIT_HEIGHT_FACTOR = 16;
const FALLBACK_WIDTH = 800;
const FALLBACK_HEIGHT = 720;
/** The visible slice is refreshed this long after scrolling settles. */
const BAND_REPAINT_DEBOUNCE_MS = 100;
/** PDF desk edge margin (art pixels): the column width narrows by this much on each side. */
const TABLE_MARGIN_ART = 6;
/** Empty defaults: avoid triggering needless re-renders/effects. */
const EMPTY_HIGHLIGHTS: readonly HighlightSpec[] = [];
const EMPTY_SEARCH_HITS: readonly SearchHit[] = [];
/** When no back action is given (tests only) the error card button does nothing. */
const noop = (): void => undefined;
const EMPTY_NOTED_PAGES: ReadonlySet<number> = new Set<number>();

export interface ContinuousViewHandle {
  /** Zoom hook surface: there is no separate CSS preview surface in continuous mode. */
  getSurface(): HTMLElement | null;
  /** Zoom hook preview: layout is updated from React state. */
  preview(snapshot: ZoomSnapshot): void;
  getFit(): { width: number; height: number } | null;
  /** Fit-width multiplier: in continuous mode the base is already width. */
  getFitWidthZoom(): number;
  /**
   * Fit-page multiplier: the base is fit-to-width; the multiplier (which can be below 1)
   * needed so the whole page fits the viewport.
   */
  getFitPageZoom(): number;
  /** Current position: the page at the top of the viewport and the in-page ratio (0..1). */
  getLocation(): { page: number; ratio: number } | null;
  /** Scrolls the page (with an optional in-page ratio) to the top of the viewport. */
  scrollToPage(page: number, ratio?: number): void;
  /** Scrolls by the given CSS pixels (the arrow-key small step). */
  scrollBy(delta: number): void;
  /** One viewport down/up (Space/PageDown/PageUp). */
  stepViewport(direction: 1 | -1): void;
  /** Small step (arrow keys). */
  stepLine(direction: 1 | -1): void;
  /**
   * Horizontal small step (left/right arrow): scrolls and returns `true` if content overflows horizontally;
   * `false` if it does not (the caller applies the arrow's existing behavior).
   */
  panLine(direction: 1 | -1): boolean;
  /**
   * Zoom anchor: captures the (page, in-page position) under a screen point; after the scale
   * changes and layout refreshes it scrolls so the same point stays at the same screen position.
   */
  captureZoomAnchor(point: { x: number; y: number } | null): void;
  /** View of a rendered page (for region-note geometry); `null` if not yet rendered. */
  getPageView(page: number): ReaderPageView | null;
}

export interface ContinuousViewProps {
  /** Scroll container; `useZoom` binds the wheel listener here. */
  hostRef: RefObject<HTMLDivElement | null>;
  /** The opened book (any format's engine); `null` while loading. */
  opened: ReaderEngine | null;
  /** Document page count (0 while loading). */
  pageCount: number;
  /** Page to scroll to on open / from the persisted position. */
  startPage: number;
  /** In-page ratio on open (0..1); 0 in old records = top of the page. */
  startRatio?: number;
  /** Fit-width multiplier (1 = fit). */
  zoom: number;
  /** Font-size multiplier in text formats (not the page scale); default 1. */
  fontScale?: number;
  /** Text layout in text formats (line spacing, measure, font, margin); default Balanced. */
  textLayout?: TextLayout;
  /**
   * Display-time margin crop (PDF): each page is fitted and laid out by the cropped box; the page
   * is rendered whole, and locator/highlight/region coordinates stay on the full page. Absent/empty = no crop.
   */
  crop?: PageCrop | null;
  pageTheme: ReadingTheme;
  loading: boolean;
  noBookOpen: boolean;
  pageError: string | null;
  /** All highlights of the book; painted onto each page layer with a page filter. */
  highlights?: readonly HighlightSpec[];
  /** Search hits; painted onto the page layers (empty if there is no result). */
  searchHits?: readonly SearchHit[];
  /** Index of the navigation cursor's hit (`-1` = no active hit). */
  searchActiveIndex?: number;
  /** Pages for which a page-note marker is drawn. */
  notedPages?: ReadonlySet<number>;
  /** Buffer page count; default `CONTINUOUS_OVERSCAN_PAGES`. */
  overscanPages?: number;
  /** Upper bound of live canvases; default `CONTINUOUS_POOL_LIMIT`. */
  poolLimit?: number;
  /** Called when the current page changes (footer). */
  onPageChange?(page: number): void;
  /** Called when the top-of-viewport position changes (page + ratio; progress record). */
  onPositionChange?(page: number, ratio: number): void;
  /** Clicking the page-note marker opens that page's note. */
  onOpenPageNote?(page: number, opener: HTMLElement): void;
  /**
   * Layer drawn over the page box (region note). The page box is positioned; the layer
   * covers it with `inset: 0`. Nothing is drawn if absent.
   */
  renderPageOverlay?(page: number): ReactNode;
  /** A highlight could not be painted on a page (non-blocking notice). */
  onHighlightFailure?(page: number): void;
  /** "Back to library" action of the card shown for a book that cannot be opened. */
  onBack?(): void;
  /**
   * The "fit page" scale changed (CSS px / PDF point; real-size percentage). Reader
   * listens to refresh its percentage control.
   */
  onFitPageScaleChange?(scale: number): void;
  /** Size of the visible area changed (window/panel); refitting in fit mode is triggered from here. */
  onViewportResize?(): void;
  /** PDF desk: the page does not stick to the window edge, a desk margin remains on both sides; off by default. */
  tableMargin?: boolean;
}

interface ViewportState {
  /** Column width: the base of the zoom multiplier (desk edge margins subtracted). */
  width: number;
  /** Full width of the scroll container (with a safety margin); the page-centering frame. */
  frame: number;
  height: number;
  scrollTop: number;
}

/**
 * If there is no measurement (jsdom/first frame) it falls back to the window size. The measured width is
 * `fitColumnWidth` (1 px safety): on a fractional container `clientWidth` rounds and the column could exceed it by 0.x px and cause a horizontal scrollbar.
 */
function measuredViewport(host: HTMLElement, margin: number): ViewportState {
  const frame =
    host.clientWidth > 0 ? fitColumnWidth(host.clientWidth) : window.innerWidth || FALLBACK_WIDTH;
  const width = Math.max(1, frame - 2 * margin);
  const height = host.clientHeight > 0 ? host.clientHeight : window.innerHeight || FALLBACK_HEIGHT;
  return { width, frame, height, scrollTop: host.scrollTop };
}

/** Captured zoom anchor: the point is identified by its relative position within the page box. */
interface ZoomAnchor {
  page: number;
  /** Vertical position relative to the page box height (can overflow the box: the gap). */
  fy: number;
  /** Horizontal position relative to the page box width (can overflow into the edge margin). */
  fx: number;
  /** Position of the point in the scroll container's content box (css px). */
  pointX: number;
  pointY: number;
}

/**
 * Layer frame on a cropped page: the region layer covers the FULL page box (percentages refer to the full page),
 * while the page box is only the visible part; the frame is full-page size and offset in the opposite direction,
 * and the outer container clips the invisible part. It does not capture mouse events (the region buttons and drawing surface inside do).
 */
function CropOverlayFrame({
  box,
  crop,
  children,
}: {
  box: { width: number; height: number };
  crop: PageCrop;
  children: ReactNode;
}): ReactNode {
  const full = uncroppedSize(box, crop);
  return (
    <div className="bs-rd-crop-clip" data-bs-crop-clip="">
      <div
        className="bs-rd-crop-frame"
        style={{
          left: -crop.l * full.width,
          top: -crop.t * full.height,
          width: full.width,
          height: full.height,
        }}
      >
        {children}
      </div>
    </div>
  );
}

export const ContinuousView = forwardRef<ContinuousViewHandle, ContinuousViewProps>(
  function ContinuousView(
    {
      hostRef,
      opened,
      pageCount,
      startPage,
      startRatio = 0,
      zoom,
      fontScale = 1,
      textLayout,
      crop: cropProp = null,
      pageTheme,
      loading,
      noBookOpen,
      pageError,
      highlights = EMPTY_HIGHLIGHTS,
      searchHits = EMPTY_SEARCH_HITS,
      searchActiveIndex = -1,
      notedPages = EMPTY_NOTED_PAGES,
      overscanPages = CONTINUOUS_OVERSCAN_PAGES,
      poolLimit = CONTINUOUS_POOL_LIMIT,
      onPageChange,
      onPositionChange,
      onOpenPageNote,
      renderPageOverlay,
      onHighlightFailure,
      onBack,
      onFitPageScaleChange,
      onViewportResize,
      tableMargin = false,
    },
    ref,
  ): ReactNode {
    const [viewport, setViewport] = useState<ViewportState>({
      width: 0,
      frame: 0,
      height: 0,
      scrollTop: 0,
    });
    const viewportRef = useRef(viewport);
    viewportRef.current = viewport;

    const [pageSizes, setPageSizes] = useState<ReadonlyMap<number, PageSize>>(
      () => new Map<number, PageSize>(),
    );
    const [failedPages, setFailedPages] = useState<ReadonlySet<number>>(() => new Set<number>());
    const [retryToken, setRetryToken] = useState(0);
    const [initialized, setInitialized] = useState(false);

    const pageHostsRef = useRef(new Map<number, HTMLDivElement>());
    /** Rendered page views: layer painting and clearing go through here. */
    const viewsRef = useRef(new Map<number, ReaderPageView>());
    const liveRef = useRef(new Map<number, { width: number; crop: string }>());
    const controllersRef = useRef(new Map<number, AbortController>());
    const reportedPageRef = useRef<number | null>(null);
    /** Last reported (page, ratio): progress is written only on a real change. */
    const reportedPositionRef = useRef<{ page: number; ratio: number } | null>(null);
    const onFitPageScaleChangeRef = useRef(onFitPageScaleChange);
    onFitPageScaleChangeRef.current = onFitPageScaleChange;
    const appliedStartRef = useRef<string | null>(null);
    const jumpedLayoutRef = useRef<ContinuousLayout | null>(null);
    const previousLayoutRef = useRef<ContinuousLayout | null>(null);

    const onPageChangeRef = useRef(onPageChange);
    onPageChangeRef.current = onPageChange;
    const onPositionChangeRef = useRef(onPositionChange);
    onPositionChangeRef.current = onPositionChange;
    const onOpenPageNoteRef = useRef(onOpenPageNote);
    onOpenPageNoteRef.current = onOpenPageNote;
    const onHighlightFailureRef = useRef(onHighlightFailure);
    onHighlightFailureRef.current = onHighlightFailure;
    const highlightsRef = useRef(highlights);
    highlightsRef.current = highlights;
    /** Page for which a warning was given: the same notice is not repeated on every repaint. */
    const notifiedFailurePagesRef = useRef(new Set<number>());
    const searchHitsRef = useRef(searchHits);
    searchHitsRef.current = searchHits;
    const searchActiveIndexRef = useRef(searchActiveIndex);
    searchActiveIndexRef.current = searchActiveIndex;

    const count = opened === null ? 0 : opened.pageCount || pageCount;
    const art = artPx();
    const gap = CONTINUOUS_PAGE_GAP_ART * art;
    // Desk edge margin: the PDF page sits on the desk and does not stick to the window edge; comics extend to the edge.
    const margin = tableMargin ? TABLE_MARGIN_ART * art : 0;
    const marginRef = useRef(margin);
    marginRef.current = margin;
    const columnWidth = Math.max(
      1,
      viewport.width > 0 ? viewport.width : window.innerWidth || FALLBACK_WIDTH,
    );
    const frameWidth = viewport.frame > 0 ? viewport.frame : columnWidth + 2 * margin;
    const fallbackSize = useMemo(() => fallbackPageSize(pageSizes), [pageSizes]);
    // Stable crop identity: identical ratios in a new object do not retrigger layout/render.
    const stableCropRef = useRef<PageCrop | null>(null);
    const nextCrop = effectiveCrop(cropProp);
    if (cropKey(nextCrop) !== cropKey(stableCropRef.current)) stableCropRef.current = nextCrop;
    const crop = stableCropRef.current;
    const cropId = cropKey(crop);
    const cropRef = useRef(crop);
    cropRef.current = crop;
    const layout = useMemo(
      () =>
        layoutContinuousPages({
          pageCount: count,
          columnWidth,
          zoom,
          gap,
          pageSizes,
          fallbackSize,
          crop,
        }),
      [count, columnWidth, zoom, gap, pageSizes, fallbackSize, crop],
    );
    /**
     * Zoom = 1 CSS scale (CSS px / PDF point): in continuous mode the base is fit-to-width, i.e. the ratio of
     * the shown page to the column width. The real-size percentage is computed from this value: `zoom · scale / (96/72)`
     * gives the real on-screen scale (the previous "page/viewport minimum" base showed the percentage wrong). It is 1
     * if there is no first measurement.
     */
    const fitPageScale = useMemo(() => {
      const visible = mostVisiblePage(layout, viewport.scrollTop, viewport.height);
      const size = visible === null ? undefined : pageSizes.get(visible.page);
      const base = croppedSize(size ?? fallbackSize, crop);
      if (!(base.width > 0) || !(base.height > 0)) return 1;
      const width = viewport.width || window.innerWidth || FALLBACK_WIDTH;
      return width / base.width;
    }, [crop, fallbackSize, layout, pageSizes, viewport]);

    /** Reader percentage control: refreshed as the fit scale is measured. */
    useEffect(() => {
      onFitPageScaleChangeRef.current?.(fitPageScale);
    }, [fitPageScale]);
    const range = useMemo(
      () => visiblePageRange(layout, viewport.scrollTop, viewport.height, overscanPages),
      [layout, viewport.scrollTop, viewport.height, overscanPages],
    );
    const currentPage = mostVisiblePage(layout, viewport.scrollTop, viewport.height)?.page ?? null;

    const layoutRef = useRef(layout);
    layoutRef.current = layout;
    const columnWidthRef = useRef(columnWidth);
    columnWidthRef.current = columnWidth;
    const zoomRef = useRef(zoom);
    zoomRef.current = zoom;

    const syncViewport = useCallback((): void => {
      const host = hostRef.current;
      if (host === null) return;
      const next = measuredViewport(host, marginRef.current);
      viewportRef.current = next;
      setViewport((previous) =>
        previous.width === next.width &&
        previous.frame === next.frame &&
        previous.height === next.height &&
        previous.scrollTop === next.scrollTop
          ? previous
          : next,
      );
    }, [hostRef]);

    /** Measurement: when the window is resized the column width and viewport are refreshed. */
    useLayoutEffect(() => {
      syncViewport();
      const onResize = (): void => syncViewport();
      window.addEventListener('resize', onResize);
      const observer =
        typeof ResizeObserver === 'function' ? new ResizeObserver(() => syncViewport()) : null;
      const host = hostRef.current;
      if (observer !== null && host !== null) observer.observe(host);
      return () => {
        window.removeEventListener('resize', onResize);
        observer?.disconnect();
      };
    }, [hostRef, syncViewport]);

    // The edge margin depends on the engine kind (known once the book opens): the measurement is retaken.
    useLayoutEffect(() => {
      syncViewport();
    }, [margin, syncViewport]);

    const onScroll = useCallback((): void => {
      syncViewport();
    }, [syncViewport]);

    /** Visible area size changed (not a scroll): refitting in fit mode lives in Reader. */
    const onViewportResizeRef = useRef(onViewportResize);
    onViewportResizeRef.current = onViewportResize;
    const lastSizeRef = useRef<{ width: number; height: number } | null>(null);
    useEffect(() => {
      if (!(viewport.width > 0 && viewport.height > 0)) return;
      const last = lastSizeRef.current;
      lastSizeRef.current = { width: viewport.width, height: viewport.height };
      if (last === null) return;
      if (last.width === viewport.width && last.height === viewport.height) return;
      onViewportResizeRef.current?.();
    }, [viewport.width, viewport.height]);

    /** New document: start/report states are reset. */
    useLayoutEffect(() => {
      appliedStartRef.current = null;
      reportedPageRef.current = null;
      reportedPositionRef.current = null;
      setInitialized(false);
    }, [opened]);

    const layoutKey = layoutSignature(textLayout);
    const lastFontScaleRef = useRef(`${fontScale}|${layoutKey}`);

    /**
     * Opening position: only when (page, ratio) changes (reopen/mode switch).
     * The ratio is 0 in old records → top of the page.
     */
    useLayoutEffect(() => {
      const host = hostRef.current;
      if (host === null || layout.pages.length === 0) return;
      const key = `${startPage}:${startRatio}`;
      if (appliedStartRef.current === key) return;
      appliedStartRef.current = key;
      const maxScroll = Math.max(0, layout.totalHeight - (host.clientHeight || viewport.height));
      // The saved ratio is the FULL-page ratio; if the box is cropped it is converted to the box ratio.
      const target = Math.min(
        maxScroll,
        locationToOffset(layout, startPage, ratioFromFullPage(startRatio, layout.crop)),
      );
      host.scrollTop = target;
      const next = { ...measuredViewport(host, marginRef.current), scrollTop: target };
      viewportRef.current = next;
      setViewport(next);
      jumpedLayoutRef.current = layout;
      setInitialized(true);
    }, [hostRef, layout, startPage, startRatio, viewport.height]);

    /** Pending zoom anchor: consumed on the next layout change. */
    const zoomAnchorRef = useRef<ZoomAnchor | null>(null);
    /** Time of the last zoom change: re-rendering is deferred until it settles (no wasted renders during the gesture). */
    const zoomChangedAtRef = useRef(0);
    const lastZoomRef = useRef(zoom);
    if (lastZoomRef.current !== zoom) {
      lastZoomRef.current = zoom;
      zoomChangedAtRef.current = performance.now();
    }

    /** Layout changed after measurement/zoom: the visible (page, ratio) is kept; on zoom the point stays in place. */
    useLayoutEffect(() => {
      const previous = previousLayoutRef.current;
      previousLayoutRef.current = layout;
      if (previous === null || previous === layout) return;
      if (jumpedLayoutRef.current === layout) {
        jumpedLayoutRef.current = null;
        zoomAnchorRef.current = null;
        return;
      }
      const host = hostRef.current;
      if (host === null) return;
      const anchor = zoomAnchorRef.current;
      zoomAnchorRef.current = null;
      const anchorBox = anchor === null ? undefined : layout.pages[anchor.page - 1];
      if (anchor !== null && anchorBox !== undefined) {
        // The point stays at the same screen position: the same fraction in the new page box lands at the same in-container position (both axes).
        const frame = viewportRef.current.frame > 0 ? viewportRef.current.frame : frameWidth;
        const contentWidth = Math.max(frame + 1, anchorBox.width + 2 * marginRef.current);
        const left = pageLeftOffset(frame, anchorBox.width, marginRef.current);
        const maxY = Math.max(
          0,
          layout.totalHeight - (host.clientHeight || viewportRef.current.height),
        );
        const maxX = Math.max(0, contentWidth - (host.clientWidth || frame));
        const top = Math.min(
          maxY,
          Math.max(0, anchorBox.top + anchor.fy * anchorBox.height - anchor.pointY),
        );
        const scrollLeft = Math.min(
          maxX,
          Math.max(0, left + anchor.fx * anchorBox.width - anchor.pointX),
        );
        host.scrollTop = top;
        host.scrollLeft = scrollLeft;
        const next = { ...viewportRef.current, scrollTop: top };
        viewportRef.current = next;
        setViewport(next);
        return;
      }
      const preserved = preserveScrollAnchor(previous, layout, viewportRef.current.scrollTop);
      const maxScroll = Math.max(
        0,
        layout.totalHeight - (host.clientHeight || viewportRef.current.height),
      );
      const target = Math.min(maxScroll, Math.max(0, preserved));
      if (Math.abs(host.scrollTop - target) < 0.5) return;
      host.scrollTop = target;
      const next = { ...viewportRef.current, scrollTop: target };
      viewportRef.current = next;
      setViewport(next);
    }, [hostRef, layout, frameWidth]);

    /** Current page: updated by scrolling once the first layout is applied. */
    useEffect(() => {
      if (!initialized || opened === null || currentPage === null) return;
      if (reportedPageRef.current === currentPage) return;
      reportedPageRef.current = currentPage;
      onPageChangeRef.current?.(currentPage);
    }, [initialized, opened, currentPage]);

    /**
     * In-page position: the page at the top of the viewport and the ratio. The progress record
     * is fed from here; the same position is not reported twice (debounce does no
     * needless work). The ratio is also recomputed after page measurement/zoom.
     */
    useEffect(() => {
      if (!initialized || opened === null) return;
      const boxLocation = positionToLocation(layout, viewport.scrollTop);
      if (boxLocation === null) return;
      // The reported ratio is the FULL-page ratio: the persisted position is independent of cropping.
      const location = {
        page: boxLocation.page,
        ratio: ratioToFullPage(boxLocation.ratio, layout.crop),
      };
      const last = reportedPositionRef.current;
      if (
        last !== null &&
        last.page === location.page &&
        Math.abs(last.ratio - location.ratio) < 1e-4
      ) {
        return;
      }
      reportedPositionRef.current = location;
      onPositionChangeRef.current?.(location.page, location.ratio);
    }, [initialized, opened, layout, viewport.scrollTop]);

    /**
     * Refreshes the page layers: highlights and search hits are painted onto
     * the page's own `PdfPageView` layers. It is the same path as `setHighlights`/`paintSearchHits`
     * in single-page mode; there is no duplicate geometry.
     */
    const paintPageLayers = useCallback((view: ReaderPageView): void => {
      // An engine without a text layer (comics) has no highlight/search layer.
      if (!isTextPageView(view)) return;
      let failed = 0;
      view.setHighlights(highlightsRef.current, () => {
        failed += 1;
      });
      if (failed > 0) {
        if (!notifiedFailurePagesRef.current.has(view.pageNumber)) {
          notifiedFailurePagesRef.current.add(view.pageNumber);
          onHighlightFailureRef.current?.(view.pageNumber);
        }
      } else {
        notifiedFailurePagesRef.current.delete(view.pageNumber);
      }
      const groups: Array<{ rects: Rect[]; active: boolean }> = [];
      const hits = searchHitsRef.current;
      for (let index = 0; index < hits.length; index += 1) {
        const hit = hits[index];
        if (hit === undefined || hit.page !== view.pageNumber) continue;
        groups.push({
          rects: view.hitRects(hit.startChar, hit.endChar),
          active: index === searchActiveIndexRef.current,
        });
      }
      view.paintSearchHits(groups);
    }, []);

    /** Visible slice of the page box: a page exceeding the canvas ceiling is centered on it. */
    const visibleOfElement = useCallback(
      (element: HTMLElement): PageBand | null => {
        const scrollHost = hostRef.current;
        if (scrollHost === null) return null;
        const hostBox = scrollHost.getBoundingClientRect();
        const top = hostBox.top + scrollHost.clientTop;
        const box = element.getBoundingClientRect();
        return visibleRegion(
          { top: box.top, height: box.height },
          { top, bottom: top + scrollHost.clientHeight },
          box.height,
        );
      },
      [hostRef],
    );

    /**
     * After scrolling settles the rendered slice of pages over the ceiling is refreshed to the new
     * visible area. A page under the ceiling has no `band` and nothing is done.
     */
    useEffect(() => {
      const timer = setTimeout(() => {
        for (const [page, view] of viewsRef.current) {
          if (view.repaintVisible === undefined || view.band === null || view.band === undefined) {
            continue;
          }
          const host = pageHostsRef.current.get(page);
          const region = host === undefined ? null : visibleOfElement(host);
          if (region !== null) void view.repaintVisible(region).catch(() => undefined);
        }
      }, BAND_REPAINT_DEBOUNCE_MS);
      return () => clearTimeout(timer);
    }, [viewport.scrollTop, viewport.height, layout, visibleOfElement]);

    const evictPage = useCallback((page: number, keepContent = false): void => {
      const controller = controllersRef.current.get(page);
      if (controller !== undefined) {
        controller.abort();
        controllersRef.current.delete(page);
      }
      // Layers of a page dropped from the pool are emptied too: search/highlight nodes
      // do not remain in the DOM or the engine map.
      const view = viewsRef.current.get(page);
      if (view !== undefined) {
        if (isTextPageView(view)) {
          view.clearHighlights();
          view.clearSearchHits();
        }
        viewsRef.current.delete(page);
      }
      const host = pageHostsRef.current.get(page);
      if (host !== undefined && !keepContent) {
        host.replaceChildren();
        host.dataset.bsPageState = 'pending';
      }
      liveRef.current.delete(page);
    }, []);

    /**
     * Font size or text layout changed: page measurements are stale, rendered pages are re-rendered with the new values.
     * The old content of pages inside the window stays in place until the new one arrives (no gap/flicker);
     * those outside the window are emptied. The reading position (page, ratio) anchor is kept across the layout
     * change with `preserveScrollAnchor`.
     */
    useEffect(() => {
      const signature = `${fontScale}|${layoutKey}`;
      if (lastFontScaleRef.current === signature) return;
      lastFontScaleRef.current = signature;
      for (const page of [...liveRef.current.keys()]) {
        const index = page - 1;
        evictPage(page, index >= range.startIndex && index <= range.endIndex);
      }
      setPageSizes(new Map<number, PageSize>());
      setRetryToken((token) => token + 1);
    }, [fontScale, layoutKey, evictPage, range.startIndex, range.endIndex]);

    /** When highlights/search change the live page layers are refreshed. */
    useEffect(() => {
      for (const view of viewsRef.current.values()) paintPageLayers(view);
    }, [highlights, searchHits, searchActiveIndex, paintPageLayers]);

    /**
     * Render pool: visible pages first, then the buffer; the number of live canvases
     * at once does not exceed `poolLimit`. The queue is ordered, stale jobs are cancelled.
     */
    useEffect(() => {
      if (opened === null || range.startIndex < 0 || range.endIndex < 0) {
        for (const [page, controller] of controllersRef.current) {
          controller.abort();
          controllersRef.current.delete(page);
        }
        for (const page of [...liveRef.current.keys()]) evictPage(page);
        return;
      }

      const boxForPage = (page: number): { width: number; height: number } | undefined => {
        const box = layout.pages[page - 1];
        return box === undefined ? undefined : { width: box.width, height: box.height };
      };

      // If zoom changed, canvases of the old width are stale: they are not emptied, they are
      // stretched to the new width with CSS (aligned, a temporary soft preview) and replaced
      // in one step when the new sharp render is ready; the page never goes blank.
      const livePages: number[] = [];
      const stalePages: number[] = [];
      for (const [page, rendered] of liveRef.current) {
        const box = boxForPage(page);
        if (box === undefined) {
          evictPage(page);
        } else if (rendered.crop !== cropId) {
          // Crop changed: the old render stays in place until the new one arrives, and is re-rendered at the same column width.
          stalePages.push(page);
        } else if (Math.abs(box.width - rendered.width) > 0.5) {
          stalePages.push(page);
          const stale = pageHostsRef.current.get(page)?.firstElementChild;
          if (stale instanceof HTMLElement && rendered.width > 0) {
            stale.style.transformOrigin = '0 0';
            stale.style.transform = `scale(${box.width / rendered.width})`;
          }
        } else {
          livePages.push(page);
        }
      }

      const visiblePages = layout.pages
        .slice(range.firstIndex, range.lastIndex + 1)
        .map((box) => box.page);
      const visibleSet = new Set(visiblePages);
      const bufferedPages = layout.pages
        .slice(range.startIndex, range.endIndex + 1)
        .map((box) => box.page)
        .filter((page) => !visibleSet.has(page));
      const plan = planRenderPool({ visiblePages, bufferedPages, livePages, limit: poolLimit });
      for (const page of plan.evict) evictPage(page);
      // A stale page left outside the pool (fast scroll): its preview is emptied too.
      for (const page of stalePages) if (!plan.keep.includes(page)) evictPage(page);

      const queue = [...plan.render];
      const desired = new Set(plan.keep);
      // While a zoom gesture runs, re-rendering is deferred (settling, `ZOOM_SETTLE_MS`): no PDF.js render
      // that starts on every wheel step and is cancelled; the stale canvas stays visible, stretched with CSS.
      const settleWait = Math.max(
        0,
        ZOOM_SETTLE_MS - (performance.now() - zoomChangedAtRef.current),
      );
      /** Jobs started by this effect; cleanup cancels them on a stale scroll. */
      const localControllers = new Map<number, AbortController>();
      let cancelled = false;

      let settleTimer: ReturnType<typeof setTimeout> | null = null;
      const run = async (): Promise<void> => {
        if (settleWait > 0 && stalePages.length > 0) {
          await new Promise<void>((resolve) => {
            settleTimer = setTimeout(resolve, settleWait);
          });
        }
        for (const page of queue) {
          if (cancelled) return;
          if (!desired.has(page)) continue;
          const box = boxForPage(page);
          const host = pageHostsRef.current.get(page);
          if (box === undefined || host === undefined || opened === null) continue;
          const controller = new AbortController();
          localControllers.set(page, controller);
          controllersRef.current.set(page, controller);
          host.dataset.bsPageState = 'rendering';
          try {
            const view = await opened.renderPageView(host, page, {
              // Fit width: the height box is large so that the width fit wins;
              // the real ratio corrects the layout via measurement.
              fit: {
                width: columnWidthRef.current,
                height: columnWidthRef.current * FIT_HEIGHT_FACTOR,
                maxScale: Number.POSITIVE_INFINITY,
                zoom: zoomRef.current,
              },
              // Text layer: the engine's common path in single-page mode
              // (the `renderPageView` default). There is no separate layer code.
              fontScale,
              layout: textLayout,
              crop: cropRef.current,
              replace: true,
              visible: visibleOfElement(host),
              signal: controller.signal,
            });
            if (cancelled || controller.signal.aborted) continue;
            const scale = view.scale > 0 ? view.scale : 1;
            // The measurement is always the FULL page: even if the view is cropped (`view.width`) the crop is undone.
            const measured: PageSize = uncroppedSize(
              { width: view.width / scale, height: view.height / scale },
              cropRef.current,
            );
            if (measured.width > 0 && measured.height > 0) {
              setPageSizes((previous) => {
                const existing = previous.get(page);
                if (
                  existing !== undefined &&
                  Math.abs(existing.width - measured.width) < 0.01 &&
                  Math.abs(existing.height - measured.height) < 0.01
                ) {
                  return previous;
                }
                const next = new Map(previous);
                next.set(page, measured);
                return next;
              });
            }
            liveRef.current.set(page, { width: box.width, crop: cropId });
            viewsRef.current.set(page, view);
            paintPageLayers(view);
            host.dataset.bsPageState = 'ready';
            setFailedPages((previous) => {
              if (!previous.has(page)) return previous;
              const next = new Set(previous);
              next.delete(page);
              return next;
            });
          } catch {
            if (cancelled || controller.signal.aborted) continue;
            host.replaceChildren();
            host.dataset.bsPageState = 'failed';
            setFailedPages((previous) => {
              if (previous.has(page)) return previous;
              const next = new Set(previous);
              next.add(page);
              return next;
            });
          } finally {
            localControllers.delete(page);
            controllersRef.current.delete(page);
          }
        }
      };

      void run();
      return () => {
        cancelled = true;
        if (settleTimer !== null) clearTimeout(settleTimer);
        for (const controller of localControllers.values()) controller.abort();
      };
    }, [
      opened,
      layout,
      range.firstIndex,
      range.lastIndex,
      range.startIndex,
      range.endIndex,
      poolLimit,
      retryToken,
      fontScale,
      textLayout,
      cropId,
      evictPage,
      paintPageLayers,
      visibleOfElement,
    ]);

    const retryPage = useCallback((page: number): void => {
      setFailedPages((previous) => {
        if (!previous.has(page)) return previous;
        const next = new Set(previous);
        next.delete(page);
        return next;
      });
      setRetryToken((token) => token + 1);
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        getSurface: () => null,
        preview: () => undefined,
        getFit: () => null,
        getFitWidthZoom: () => 1,
        getFitPageZoom() {
          const current = viewportRef.current;
          const visible = mostVisiblePage(layout, current.scrollTop, current.height);
          const box = visible === null ? undefined : layout.pages[visible.page - 1];
          if (box === undefined || !(box.width > 0) || !(box.height > 0)) return 1;
          const width = current.width || window.innerWidth || FALLBACK_WIDTH;
          const height = current.height || window.innerHeight || FALLBACK_HEIGHT;
          // The multiplier is relative to the "fit width" base: for both axes a target
          // proportional to the current zoom; the smaller one fits the whole page.
          const zoomNow = zoomRef.current;
          return Math.min((zoomNow * width) / box.width, (zoomNow * height) / box.height);
        },
        getLocation() {
          const location = positionToLocation(layout, viewportRef.current.scrollTop);
          return location === null
            ? null
            : { page: location.page, ratio: ratioToFullPage(location.ratio, layout.crop) };
        },
        scrollToPage(page, fullRatio = 0) {
          const ratio = ratioFromFullPage(fullRatio, layout.crop);
          const host = hostRef.current;
          const currentLayout = layout;
          const targetPage = Math.min(Math.max(1, Math.round(page)), currentLayout.pages.length);
          const maxScroll = Math.max(
            0,
            currentLayout.totalHeight - (host?.clientHeight || viewportRef.current.height),
          );
          const target = Math.min(
            maxScroll,
            Math.max(0, locationToOffset(currentLayout, targetPage, ratio)),
          );
          if (host !== null) host.scrollTop = target;
          const next = { ...viewportRef.current, scrollTop: target };
          viewportRef.current = next;
          setViewport(next);
        },
        scrollBy(delta) {
          const host = hostRef.current;
          if (host === null) return;
          host.scrollTop += delta;
          syncViewport();
        },
        stepViewport(direction) {
          const host = hostRef.current;
          if (host === null) return;
          host.scrollTop += direction * (host.clientHeight || viewportRef.current.height);
          syncViewport();
        },
        stepLine(direction) {
          const host = hostRef.current;
          if (host === null) return;
          // Same calculation as the single/spread container: ~11% of the visible area, at least 40 CSS px.
          scrollHostByStep(host, direction, readerScrollBehavior(prefersReducedMotion()));
          syncViewport();
        },
        panLine(direction) {
          const host = hostRef.current;
          if (host === null) return false;
          // If there is no horizontal overflow, left/right arrows keep their old behavior (a vertical step).
          if (host.scrollWidth <= host.clientWidth + 1) return false;
          host.scrollLeft += direction * CONTINUOUS_ARROW_STEP_ART * artPx();
          syncViewport();
          return true;
        },
        captureZoomAnchor(point) {
          zoomAnchorRef.current = null;
          const host = hostRef.current;
          if (point === null || host === null) return;
          const rect = host.getBoundingClientRect();
          const pointX = point.x - rect.left - host.clientLeft;
          const pointY = point.y - rect.top - host.clientTop;
          if (!Number.isFinite(pointX) || !Number.isFinite(pointY)) return;
          const current = layoutRef.current;
          const location = positionToLocation(current, host.scrollTop + pointY);
          const box = location === null ? undefined : current.pages[location.page - 1];
          if (location === null || box === undefined || !(box.width > 0) || !(box.height > 0))
            return;
          const frame = viewportRef.current.frame > 0 ? viewportRef.current.frame : frameWidth;
          const left = pageLeftOffset(frame, box.width, marginRef.current);
          zoomAnchorRef.current = {
            page: location.page,
            fy: (host.scrollTop + pointY - box.top) / box.height,
            fx: (host.scrollLeft + pointX - left) / box.width,
            pointX,
            pointY,
          };
        },
        getPageView: (page) => viewsRef.current.get(page) ?? null,
      }),
      [hostRef, layout, syncViewport, frameWidth],
    );

    const mountedPages =
      range.startIndex >= 0 && range.endIndex >= 0
        ? layout.pages.slice(range.startIndex, range.endIndex + 1)
        : [];

    return (
      <div
        ref={hostRef}
        className="bs-rd-view bs-rd-continuous bs-scroll"
        data-bs-continuous=""
        data-bs-view="continuous"
        data-page-theme={pageTheme}
        role="region"
        aria-label={t('reader.continuous.label')}
        // The scrollable region must be keyboard-focusable (axe scrollable-region-focusable); the focus
        // ring is in the .bs-rd-view:focus-visible rule in reader.css.
        tabIndex={0}
        onScroll={onScroll}
      >
        {opened === null ? null : (
          <div
            className="bs-rd-continuous-content"
            style={{ width: layout.width + 2 * margin, height: layout.totalHeight }}
          >
            {mountedPages.map((box) => (
              <div
                key={box.page}
                className="bs-rd-continuous-page"
                data-bs-page-index={box.page}
                data-bs-page-top={box.top}
                style={{
                  top: box.top,
                  left: pageLeftOffset(frameWidth, box.width, margin),
                  width: box.width,
                  height: box.height,
                }}
              >
                <div
                  className="bs-rd-continuous-page-host"
                  data-page-theme={pageTheme}
                  ref={(node) => {
                    if (node === null) pageHostsRef.current.delete(box.page);
                    else pageHostsRef.current.set(box.page, node);
                  }}
                />
                {renderPageOverlay === undefined ? null : crop === null ? (
                  renderPageOverlay(box.page)
                ) : (
                  <CropOverlayFrame box={box} crop={crop}>
                    {renderPageOverlay(box.page)}
                  </CropOverlayFrame>
                )}
                {notedPages.has(box.page) ? (
                  <button
                    type="button"
                    className="bs-rd-pagemark"
                    data-bs-page-note-marker=""
                    data-bs-page-note-page={box.page}
                    aria-label={t('reader.pagenote.open')}
                    title={t('reader.pagenote.open')}
                    aria-haspopup="dialog"
                    onClick={(event) => onOpenPageNoteRef.current?.(box.page, event.currentTarget)}
                  >
                    <ThemedIcon name="pagenote" />
                  </button>
                ) : null}
                {failedPages.has(box.page) ? (
                  <div className="bs-rd-pagefail bs-panel" role="alert">
                    <p className="bs-rd-pagefail-text">{t('reader.pageFailed')}</p>
                    <button
                      type="button"
                      className="bs-rd-cbtn"
                      data-bs-continuous-retry={box.page}
                      onClick={() => retryPage(box.page)}
                    >
                      {t('library.retry')}
                    </button>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        )}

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
            <ReaderError code={pageError} onBack={onBack ?? noop} />
          </div>
        )}
      </div>
    );
  },
);
