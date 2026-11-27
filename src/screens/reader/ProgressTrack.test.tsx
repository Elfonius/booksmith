// @vitest-environment jsdom
/**
 * Draggable progress bar.
 *
 * Contract: `role=slider`; ratio→page mapping is the same as NS
 * `reader.js` `wireSlider` (`round(ratio * (pages - 1)) + 1`);
 * pointer-capture dragging, a single `onCommit` on release (only a
 * preview while dragging); keyboard ArrowLeft/Right ±1, PageUp/Down ±10 (PageDown forward),
 * Home/End; `pointercancel` releases capture and does not commit; hit area at
 * least 24×24 CSS px.
 *
 * jsdom has no `setPointerCapture`/`releasePointerCapture` and produces no layout:
 * the capture methods are faked on the prototype, and sizes are given via `getBoundingClientRect`.
 * The hit area is read from the real CSS (Select.test.tsx pattern).
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import '../../test/render';
import { ProgressTrack } from './ProgressTrack';

const setPointerCapture = vi.fn();
const releasePointerCapture = vi.fn();

/** Visible texts come from the product dictionary; the test uses a fixed format. */
function pageText(current: number, total: number): string {
  return `Page ${current} of ${total}`;
}

function rect(left: number, width: number): DOMRect {
  return {
    left,
    top: 0,
    right: left + width,
    bottom: 24,
    width,
    height: 24,
    x: left,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect;
}

/** The preview count during dragging; `null` if none. */
function preview(slider: HTMLElement): string | null {
  const node = slider.querySelector('[data-bs-progress-preview]');
  return node === null ? null : node.textContent;
}

/** In the keyboard test the page behaves like a controlled component (commit → new prop). */
function Host({ onCommit }: { onCommit?: (page: number) => void }) {
  const [page, setPage] = useState(10);
  return (
    <ProgressTrack
      page={page}
      totalPages={20}
      onCommit={(next) => {
        onCommit?.(next);
        setPage(next);
      }}
      pageText={pageText}
      label="Reading progress"
    />
  );
}

beforeEach(() => {
  setPointerCapture.mockClear();
  releasePointerCapture.mockClear();
  // jsdom does not define these methods; the component checks for them with `typeof`.
  Object.assign(Element.prototype as unknown as Record<string, unknown>, {
    setPointerCapture,
    releasePointerCapture,
    hasPointerCapture: () => true,
  });
});

describe('ProgressTrack', () => {
  it('track_click_maps_ratio_to_page', () => {
    const onCommit = vi.fn();
    render(
      <ProgressTrack
        page={5}
        totalPages={10}
        onCommit={onCommit}
        pageText={pageText}
        label="Reading progress"
      />,
    );
    const slider = screen.getByRole('slider');
    vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue(rect(0, 900));

    // NS mapping: 900 px width, 10 pages → left edge 1, ratio 1/9 gives 2,
    // half ratio (4.5 → rounds up) 6, right edge 10.
    fireEvent.pointerDown(slider, { pointerId: 1, button: 0, clientX: 0 });
    fireEvent.pointerUp(slider, { pointerId: 1, clientX: 0 });
    expect(onCommit).toHaveBeenLastCalledWith(1);

    fireEvent.pointerDown(slider, { pointerId: 2, button: 0, clientX: 100 });
    fireEvent.pointerUp(slider, { pointerId: 2, clientX: 100 });
    expect(onCommit).toHaveBeenLastCalledWith(2);

    fireEvent.pointerDown(slider, { pointerId: 3, button: 0, clientX: 450 });
    fireEvent.pointerUp(slider, { pointerId: 3, clientX: 450 });
    expect(onCommit).toHaveBeenLastCalledWith(6);

    fireEvent.pointerDown(slider, { pointerId: 4, button: 0, clientX: 900 });
    fireEvent.pointerUp(slider, { pointerId: 4, clientX: 900 });
    expect(onCommit).toHaveBeenLastCalledWith(10);
    expect(onCommit).toHaveBeenCalledTimes(4);
  });

  it('drag_updates_preview_and_commits_on_release', () => {
    const onCommit = vi.fn();
    const view = render(
      <ProgressTrack
        page={1}
        totalPages={10}
        onCommit={onCommit}
        pageText={pageText}
        label="Reading progress"
      />,
    );
    const slider = screen.getByRole('slider');
    vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue(rect(0, 900));

    fireEvent.pointerDown(slider, { pointerId: 7, button: 0, clientX: 0 });
    expect(preview(slider)).toBe('Page 1 of 10');

    fireEvent.pointerMove(slider, { pointerId: 7, clientX: 500 });
    expect(preview(slider)).toBe('Page 6 of 10');

    fireEvent.pointerMove(slider, { pointerId: 7, clientX: 200 });
    expect(preview(slider)).toBe('Page 3 of 10');
    expect(onCommit).not.toHaveBeenCalled();

    // An external page change does not overwrite the preview; on release the last preview wins.
    view.rerender(
      <ProgressTrack
        page={8}
        totalPages={10}
        onCommit={onCommit}
        pageText={pageText}
        label="Reading progress"
      />,
    );
    expect(preview(slider)).toBe('Page 3 of 10');

    fireEvent.pointerUp(slider, { pointerId: 7, clientX: 200 });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(3);
    expect(preview(slider)).toBeNull();
  });

  it('keyboard_steps', () => {
    const onCommit = vi.fn();
    render(<Host onCommit={onCommit} />);
    const slider = screen.getByRole('slider');

    expect(fireEvent.keyDown(slider, { key: 'ArrowRight' })).toBe(false);
    expect(slider.getAttribute('aria-valuenow')).toBe('11');
    fireEvent.keyDown(slider, { key: 'ArrowLeft' });
    expect(slider.getAttribute('aria-valuenow')).toBe('10');
    fireEvent.keyDown(slider, { key: 'PageDown' });
    expect(slider.getAttribute('aria-valuenow')).toBe('20');
    fireEvent.keyDown(slider, { key: 'PageUp' });
    expect(slider.getAttribute('aria-valuenow')).toBe('10');
    fireEvent.keyDown(slider, { key: 'Home' });
    expect(slider.getAttribute('aria-valuenow')).toBe('1');
    fireEvent.keyDown(slider, { key: 'End' });
    expect(slider.getAttribute('aria-valuenow')).toBe('20');

    // Clamped at the boundary, not committed again.
    const calls = onCommit.mock.calls.length;
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(slider.getAttribute('aria-valuenow')).toBe('20');
    expect(onCommit).toHaveBeenCalledTimes(calls);
  });

  it('slider_aria_attributes', () => {
    const view = render(
      <ProgressTrack
        page={12}
        totalPages={340}
        onCommit={vi.fn()}
        pageText={pageText}
        label="Reading progress"
      />,
    );
    const slider = screen.getByRole('slider');
    expect(slider.getAttribute('aria-valuemin')).toBe('1');
    expect(slider.getAttribute('aria-valuemax')).toBe('340');
    expect(slider.getAttribute('aria-valuenow')).toBe('12');
    expect(slider.getAttribute('aria-valuetext')).toBe('Page 12 of 340');
    expect(slider.getAttribute('aria-orientation')).toBe('horizontal');
    expect(slider.getAttribute('aria-label')).toBe('Reading progress');
    expect(slider.getAttribute('tabindex')).toBe('0');

    view.rerender(
      <ProgressTrack
        page={12}
        totalPages={340}
        onCommit={vi.fn()}
        pageText={pageText}
        label="Reading progress"
        disabled
      />,
    );
    const disabled = screen.getByRole('slider');
    expect(disabled.getAttribute('aria-disabled')).toBe('true');
    expect(disabled.getAttribute('tabindex')).toBe('-1');
  });

  it('pointer_capture_released_on_cancel', () => {
    const onCommit = vi.fn();
    render(
      <ProgressTrack
        page={5}
        totalPages={10}
        onCommit={onCommit}
        pageText={pageText}
        label="Reading progress"
      />,
    );
    const slider = screen.getByRole('slider');
    vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue(rect(0, 900));

    fireEvent.pointerDown(slider, { pointerId: 9, button: 0, clientX: 450 });
    expect(setPointerCapture).toHaveBeenCalledWith(9);
    expect(preview(slider)).toBe('Page 6 of 10');

    fireEvent.pointerCancel(slider, { pointerId: 9, clientX: 450 });
    expect(releasePointerCapture).toHaveBeenCalledWith(9);
    expect(onCommit).not.toHaveBeenCalled();
    expect(preview(slider)).toBeNull();

    // Pointer movement after cancel does not open a preview.
    fireEvent.pointerMove(slider, { pointerId: 9, clientX: 800 });
    expect(preview(slider)).toBeNull();
  });

  it('hit_target_at_least_24px', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles/progress-track.css'), 'utf8');
    const block = /\.bs-progress\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    const minHeight = /min-height:\s*calc\(var\(--bs-px\)\s*\*\s*(\d+(?:\.\d+)?)\s*\)/.exec(block);
    const minWidth = /min-width:\s*calc\(var\(--bs-px\)\s*\*\s*(\d+(?:\.\d+)?)\s*\)/.exec(block);
    expect(minHeight, 'min-height --bs-px katı olmalı').not.toBeNull();
    expect(minWidth, 'min-width --bs-px katı olmalı').not.toBeNull();
    // `--bs-px` is at least 2 CSS px at every supported scale.
    expect(Number(minHeight?.[1]) * 2).toBeGreaterThanOrEqual(24);
    expect(Number(minWidth?.[1]) * 2).toBeGreaterThanOrEqual(24);
  });
});
