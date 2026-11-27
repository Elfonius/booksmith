/**
 * Draggable progress bar.
 *
 * The ratio → page mapping is the same as North Star `views/reader.js` `wireSlider`:
 * `round(ratio * (total - 1)) + 1`; in the reverse direction position is `(page - 1) / (total - 1)`.
 * So the thumb position and a click give the same page (ends are 1 and `total`).
 *
 * Dragging has two phases: under pointer capture only the **preview** number is
 * updated (the reader page is not redrawn); on release a single `onCommit`
 * is called. `pointercancel` releases capture and does not commit. An external
 * `page` change does not overwrite the preview during dragging; the last position wins.
 *
 * Keyboard: ArrowLeft/Right ±1, PageUp back / PageDown forward ±10 (same direction
 * as the reader mapping), Home/End to the ends. Because it is `role=slider`, the reader's
 * general key mapping does not touch this control's keys (`readerKeys.ts`).
 *
 * Texts come via props; the component carries no embedded user text (i18n).
 */

import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';

import '../../styles/progress-track.css';

export interface ProgressTrackProps {
  page: number;
  totalPages: number;
  onCommit(page: number): void;
  pageText(current: number, total: number): string;
  label: string;
  disabled?: boolean;
}

/** PageUp/PageDown step (±10). */
const PAGE_STEP = 10;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Ratio (0…1) → page (1…total); the NS `wireSlider` mapping. */
function pageAtRatio(ratio: number, total: number): number {
  return clamp(Math.round(ratio * (total - 1)) + 1, 1, total);
}

/** Page → ratio (0…1); the inverse of `pageAtRatio`. */
function ratioOfPage(page: number, total: number): number {
  return total > 1 ? (page - 1) / (total - 1) : 0;
}

/**
 * Releases capture. If `hasPointerCapture` exists it is released only if actually
 * captured (otherwise the browser throws NotFoundError); jsdom does not define the method.
 */
function releaseCapture(track: HTMLElement, pointerId: number): void {
  if (typeof track.hasPointerCapture === 'function' && !track.hasPointerCapture(pointerId)) {
    return;
  }
  if (typeof track.releasePointerCapture === 'function') {
    track.releasePointerCapture(pointerId);
  }
}

export function ProgressTrack({
  page,
  totalPages,
  onCommit,
  pageText,
  label,
  disabled = false,
}: ProgressTrackProps) {
  const total = Math.max(1, Math.floor(totalPages));
  const current = clamp(Math.round(page), 1, total);
  const [previewPage, setPreviewPage] = useState<number | null>(null);
  const pointerIdRef = useRef<number | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);

  const shown = previewPage ?? current;
  const percent = ratioOfPage(shown, total) * 100;
  const previewText = previewPage === null ? null : pageText(previewPage, total);

  /** Page from the pointer position; `null` if there is no measurement. */
  function pageFromPointer(event: PointerEvent<HTMLDivElement>): number | null {
    const track = trackRef.current;
    if (track === null) return null;
    const rect = track.getBoundingClientRect();
    if (!(rect.width > 0)) return null;
    const ratio = clamp((event.clientX - rect.left) / rect.width, 0, 1);
    return pageAtRatio(ratio, total);
  }

  function handlePointerDown(event: PointerEvent<HTMLDivElement>): void {
    if (disabled || event.button !== 0) return;
    const next = pageFromPointer(event);
    if (next === null) return;
    pointerIdRef.current = event.pointerId;
    if (typeof event.currentTarget.setPointerCapture === 'function') {
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    event.currentTarget.focus();
    setPreviewPage(next);
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>): void {
    if (pointerIdRef.current !== event.pointerId) return;
    const next = pageFromPointer(event);
    if (next !== null) setPreviewPage(next);
  }

  function handlePointerUp(event: PointerEvent<HTMLDivElement>): void {
    if (pointerIdRef.current !== event.pointerId) return;
    pointerIdRef.current = null;
    releaseCapture(event.currentTarget, event.pointerId);
    // The last pointer position is more current than the preview; if there is none the preview wins.
    const next = pageFromPointer(event) ?? previewPage;
    setPreviewPage(null);
    if (next !== null && next !== current) onCommit(next);
  }

  function handlePointerCancel(event: PointerEvent<HTMLDivElement>): void {
    if (pointerIdRef.current !== event.pointerId) return;
    pointerIdRef.current = null;
    releaseCapture(event.currentTarget, event.pointerId);
    setPreviewPage(null);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (disabled) return;
    let next: number;
    switch (event.key) {
      case 'ArrowLeft':
        next = current - 1;
        break;
      case 'ArrowRight':
        next = current + 1;
        break;
      case 'PageUp':
        next = current - PAGE_STEP;
        break;
      case 'PageDown':
        next = current + PAGE_STEP;
        break;
      case 'Home':
        next = 1;
        break;
      case 'End':
        next = total;
        break;
      default:
        return;
    }
    event.preventDefault();
    const target = clamp(next, 1, total);
    if (target !== current) onCommit(target);
  }

  return (
    <div
      ref={trackRef}
      className="bs-progress"
      role="slider"
      aria-label={label}
      aria-valuemin={1}
      aria-valuemax={total}
      aria-valuenow={current}
      aria-valuetext={pageText(current, total)}
      aria-orientation="horizontal"
      aria-disabled={disabled ? 'true' : undefined}
      tabIndex={disabled ? -1 : 0}
      data-dragging={previewPage === null ? undefined : 'true'}
      style={{ '--bs-progress-p': String(percent) } as CSSProperties}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onKeyDown={handleKeyDown}
    >
      <div className="bs-progress-trough" aria-hidden="true" />
      <div className="bs-progress-fill" aria-hidden="true" />
      <div className="bs-progress-knob" aria-hidden="true" />
      {previewText === null ? null : (
        <span className="bs-progress-preview" data-bs-progress-preview="" aria-hidden="true">
          {previewText}
        </span>
      )}
    </div>
  );
}
