/**
 * Crop thumbnail of a region note: on the Notes screen it shows the region's place on the page and its
 * content.
 *
 * The crop is produced on the client from the page: the engine draws the page small, the region rectangle is copied onto a small canvas
 * (`planRegionCrop`, ≤ 320 px). There is no persistent cache (`thumbnails/regions` is a later slice); drawing
 * starts when visible (`IntersectionObserver`), runs in a single queue and engines are shared briefly. If the file
 * cannot be opened or in mock mode a schematic of the page is drawn: the page frame + the region's position. So the row
 * is never empty and the "file not found" note stays visible (the note is not deleted or moved).
 *
 * Nothing is written to the book file; drawing is on a canvas, the `alt` text is localized.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';

import { t } from '../../i18n';
import type { Ipc } from '../../ipc';
import type { ReaderEngine, Rect } from '../../readers/engine';
import { openReaderEngine } from '../../readers/open';
import { planRegionCrop, regionPercentStyle } from '../../readers/region';

/** Target CSS width of the crop (≤ 320 px). */
export const REGION_THUMB_WIDTH = 160;
const REGION_THUMB_MAX_HEIGHT = 120;
const REGION_THUMB_MAX_PAGE_WIDTH = 960;
/** The shared engine closes this long (ms) after its last user. */
const ENGINE_IDLE_MS = 8000;

interface EngineSlot {
  promise: Promise<ReaderEngine>;
  refs: number;
  timer: ReturnType<typeof setTimeout> | null;
}

const engines = new Map<string, EngineSlot>();
let renderQueue: Promise<unknown> = Promise.resolve();

function acquireEngine(
  book: { id: string; format: string },
  ipc: Pick<Ipc, 'call'>,
): Promise<ReaderEngine> {
  let slot = engines.get(book.id);
  if (slot === undefined) {
    const created: EngineSlot = {
      promise: openReaderEngine(book, ipc),
      refs: 0,
      timer: null,
    };
    // An open error is not cached: the next draw retries.
    created.promise.catch(() => engines.delete(book.id));
    engines.set(book.id, created);
    slot = created;
  }
  if (slot.timer !== null) clearTimeout(slot.timer);
  slot.timer = null;
  slot.refs += 1;
  return slot.promise;
}

function releaseEngine(bookId: string): void {
  const slot = engines.get(bookId);
  if (slot === undefined) return;
  slot.refs -= 1;
  if (slot.refs > 0) return;
  slot.timer = setTimeout(() => {
    engines.delete(bookId);
    void slot.promise.then((engine) => engine.close()).catch(() => undefined);
  }, ENGINE_IDLE_MS);
}

/** Thumbnail draws run in a single queue: no concurrent PDF draws with hundreds of region notes. */
function enqueue<T>(job: () => Promise<T>): Promise<T> {
  const next = renderQueue.then(job, job);
  renderQueue = next.catch(() => undefined);
  return next;
}

export interface RegionThumbProps {
  ipc: Pick<Ipc, 'call'>;
  book: { id: string; format: string };
  page: number;
  rect: Rect;
  /** In mock mode there is no file: the schematic is drawn. */
  mock?: boolean;
}

export function RegionThumb({ ipc, book, page, rect, mock = false }: RegionThumbProps): ReactNode {
  const { id: bookId, format } = book;
  const { x, y, w, h } = rect;
  const hostRef = useRef<HTMLSpanElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [state, setState] = useState<'idle' | 'ready' | 'schematic'>(mock ? 'schematic' : 'idle');
  const [visible, setVisible] = useState(typeof IntersectionObserver !== 'function');

  // Drawing starts when visible.
  useEffect(() => {
    if (mock || visible) return;
    const host = hostRef.current;
    if (host === null || typeof IntersectionObserver !== 'function') return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisible(true);
        observer.disconnect();
      }
    });
    observer.observe(host);
    return () => observer.disconnect();
  }, [mock, visible]);

  useEffect(() => {
    if (mock || !visible) return;
    let cancelled = false;
    const controller = new AbortController();
    void (async () => {
      try {
        const engine = await acquireEngine({ id: bookId, format }, ipc);
        try {
          await enqueue(async () => {
            if (cancelled) return;
            const scratch = document.createElement('canvas');
            const requested = Math.min(
              REGION_THUMB_MAX_PAGE_WIDTH,
              Math.max(64, Math.ceil(REGION_THUMB_WIDTH / w)),
            );
            const done = await engine.renderThumbnail(page, scratch, {
              width: requested,
              signal: controller.signal,
            });
            if (cancelled) return;
            const plan = planRegionCrop(
              { x, y, w, h },
              done.height / done.width,
              REGION_THUMB_WIDTH,
              REGION_THUMB_MAX_HEIGHT,
              done.width,
            );
            const target = canvasRef.current;
            const context = target?.getContext('2d') ?? null;
            if (plan === null || target === null || context === null) throw new Error('no-canvas');
            // The source page thumbnail is `done.width` pixels: the plan scales over it.
            const factor = done.width / plan.pageWidth;
            target.width = plan.width;
            target.height = plan.height;
            context.drawImage(
              scratch,
              plan.source.x * factor,
              plan.source.y * factor,
              plan.source.w * factor,
              plan.source.h * factor,
              0,
              0,
              plan.width,
              plan.height,
            );
            scratch.width = 0;
            scratch.height = 0;
          });
          if (!cancelled) setState('ready');
        } finally {
          releaseEngine(bookId);
        }
      } catch {
        // File could not be opened (moved, corrupt): the schematic is drawn, the row and note stay visible.
        if (!cancelled) setState('schematic');
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [bookId, format, h, ipc, mock, page, visible, w, x, y]);

  const alt = t('region.thumb.alt', { page });
  return (
    <span
      ref={hostRef}
      className="bs-nt-region-pg"
      data-bs-region-thumb={state}
      role="img"
      aria-label={alt}
    >
      <canvas
        ref={canvasRef}
        className="bs-nt-region-canvas"
        hidden={state !== 'ready'}
        aria-hidden="true"
      />
      {state === 'ready' ? null : (
        <span className="bs-nt-region-page" aria-hidden="true">
          <span className="bs-nt-region-box" style={regionPercentStyle({ x, y, w, h })} />
        </span>
      )}
    </span>
  );
}
