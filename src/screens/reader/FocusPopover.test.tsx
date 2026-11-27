// @vitest-environment jsdom

/**
 * Focus timer popover, remaining-time chip and completion summary.
 *
 * Red tests: `focus_start_presets_15_25_45_open`,
 * `focus_done_shows_summary_with_counts`; also the contract of
 * `[data-bs-focus-remaining]` + `aria-live` and the early-finish match.
 * The state machine itself is tested in `src/focus/focusTimer.test.ts`.
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { FocusState, FocusTimer } from '../../focus/focusTimer';
import { t } from '../../i18n';
import { FocusPopover } from './FocusPopover';

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

const IDLE: FocusState = {
  phase: 'idle',
  remainingMs: null,
  elapsedMs: 0,
  pages: 0,
  notes: 0,
};

interface FakeTimer {
  start: ReturnType<typeof vi.fn>;
  pause: ReturnType<typeof vi.fn>;
  resume: ReturnType<typeof vi.fn>;
  finish: ReturnType<typeof vi.fn>;
  cancel: ReturnType<typeof vi.fn>;
  notePageTurn: ReturnType<typeof vi.fn>;
  noteAnnotation: ReturnType<typeof vi.fn>;
  subscribe: ReturnType<typeof vi.fn>;
  state: FocusState;
}

function fakeTimer(): FakeTimer {
  return {
    start: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    finish: vi.fn(),
    cancel: vi.fn(),
    notePageTurn: vi.fn(),
    noteAnnotation: vi.fn(),
    subscribe: vi.fn(() => () => undefined),
    state: IDLE,
  } as unknown as FakeTimer;
}

function renderFocus(state: FocusState, timer: FakeTimer, anchorOpen = true) {
  const anchor = document.createElement('button');
  anchor.type = 'button';
  document.body.appendChild(anchor);
  return render(
    <FocusPopover
      anchor={anchorOpen ? anchor : null}
      timer={timer as unknown as FocusTimer}
      state={state}
      onClose={vi.fn()}
    />,
  );
}

describe('FocusPopover (UR9)', () => {
  it('focus_start_presets_15_25_45_open', () => {
    renderFocus(IDLE, fakeTimer());

    const values = ['15', '25', '45', 'open'];
    for (const value of values) {
      expect(document.querySelector(`[data-bs-focus-preset="${value}"]`)).not.toBeNull();
    }
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(values.length);
    // Default 25 min is selected (same as NS).
    expect(
      document.querySelector('[data-bs-focus-preset="25"]')?.getAttribute('aria-checked'),
    ).toBe('true');
    // Chips are announced.
    expect(document.querySelector('[role="radiogroup"]')?.getAttribute('aria-live')).toBe('polite');
  });

  it('focus_done_shows_summary_with_counts', () => {
    renderFocus(
      { phase: 'done', remainingMs: 0, elapsedMs: 15 * 60_000, pages: 14, notes: 3 },
      fakeTimer(),
      false,
    );

    const summary = document.querySelector('[data-bs-focus-summary]');
    expect(summary).not.toBeNull();
    expect(summary?.getAttribute('role')).toBe('status');
    expect(summary?.textContent).toContain(t('reader.focus.pages', { count: 14 }));
    expect(summary?.textContent).toContain(t('reader.focus.notes', { count: 3 }));
    // Calm closing: a single "Done" button (no guilt language).
    expect(screen.getByRole('button', { name: t('reader.focus.summary.done') })).toBeTruthy();
  });

  it('focus_running_shows_countdown_and_end', () => {
    const timer = fakeTimer();
    renderFocus(
      { phase: 'running', remainingMs: 15 * 60_000, elapsedMs: 0, pages: 2, notes: 1 },
      timer,
      false,
    );

    const remaining = document.querySelector('[data-bs-focus-remaining]');
    expect(remaining).not.toBeNull();
    expect(remaining?.textContent).toBe('15:00');
    expect(remaining?.closest('[aria-live]')?.getAttribute('aria-live')).toBe('polite');

    const end = document.querySelector('[data-bs-focus-end]');
    expect(end).not.toBeNull();
    if (end !== null) fireEvent.click(end);
    expect(timer.finish).toHaveBeenCalledTimes(1);
  });
});
