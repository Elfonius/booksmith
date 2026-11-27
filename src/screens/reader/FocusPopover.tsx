/**
 * Focus timer popover, remaining-time chip and completion summary
 * (state machine in `focusTimer.ts`).
 *
 * Contract:
 * - 15 / 25 / 45 minute and open-ended presets; the selection is in radio chips.
 * - While a session runs the remaining time is shown OUTSIDE the bar (readable even if the
 *   quiet reading bar is retracted) and announced with `aria-live="polite"`; while a session
 *   continues Reader counts quiet reading as active regardless of preference.
 * - When time runs out nothing is cut off: the completion summary arrives with real counts
 *   ("14 pages · 3 notes"); there is NO line ruler/curtain (deferred).
 * - The summary and chips are `aria-live="polite"`; the summary closes with a single "Done" button.
 * - The ambience stopping with a 1 s fade is Reader's wiring (ambience engine).
 *
 * The component is pure: time comes only from the injected clock of the timer; there is no
 * `Date.now`/`setInterval` here (testability and the single-clock rule).
 */

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import type { FocusPreset, FocusState, FocusTimer } from '../../focus/focusTimer';
import { t } from '../../i18n';
import { Icon } from '../../shell/icons';
import { useAnchoredPopover } from '../../shell/ui';
import { useLatest } from '../../shell/useLatest';

/** Preset order and `data-bs-focus-preset` values (smoke-test contract). */
export const FOCUS_PRESETS: ReadonlyArray<{
  preset: FocusPreset;
  value: string;
  minutes: number | null;
}> = Object.freeze([
  Object.freeze({ preset: 15 as FocusPreset, value: '15', minutes: 15 }),
  Object.freeze({ preset: 25 as FocusPreset, value: '25', minutes: 25 }),
  Object.freeze({ preset: 45 as FocusPreset, value: '45', minutes: 45 }),
  Object.freeze({ preset: 'open' as FocusPreset, value: 'open', minutes: null }),
]);

/** m:ss — durations come from the clock difference; that it is tabular is fixed in CSS. */
export function formatFocusClock(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${seconds < 10 ? '0' : ''}${seconds}`;
}

function layer(): HTMLElement {
  return document.getElementById('bs-layer') ?? document.body;
}

function presetLabel(entry: (typeof FOCUS_PRESETS)[number]): string {
  return entry.minutes === null
    ? t('reader.focus.none')
    : t('reader.focus.minutes', { min: entry.minutes });
}

export interface FocusPopoverProps {
  /** The button the popover opened from; when `null` only the chip and summary live. */
  anchor: HTMLElement | null;
  /** The state machine; Reader builds it (single clock). */
  timer: FocusTimer;
  /** The state snapshot (Reader subscribes). */
  state: FocusState;
  onClose: () => void;
}

/**
 * Focus timer surface: dropdown panel, remaining-time chip and completion summary. All three
 * live in a portal; the chip and summary stay visible even when the popover is closed.
 */
export function FocusPopover({ anchor, timer, state, onClose }: FocusPopoverProps): ReactNode {
  const [duration, setDuration] = useState<FocusPreset>(25);
  const closeRef = useLatest(onClose);
  const running = state.phase === 'running';
  const paused = state.phase === 'paused';
  const active = running || paused;

  const { boxRef, style } = useAnchoredPopover({
    anchor,
    onPlaced: (box) => {
      const checked = box.querySelector<HTMLElement>('.bs-chip[aria-checked="true"]');
      (checked ?? box.querySelector<HTMLElement>('button'))?.focus();
    },
  });

  const close = useCallback(
    (restoreFocus: boolean): void => {
      if (restoreFocus && anchor !== null && anchor.isConnected) anchor.focus();
      closeRef.current();
    },
    [anchor, closeRef],
  );

  // Esc and an outside click close it (Esc gives focus to the opener control).
  useEffect(() => {
    if (anchor === null) return;
    const onDown = (event: MouseEvent): void => {
      const box = boxRef.current;
      const target = event.target as Node | null;
      if (box === null || target === null) return;
      if (!box.contains(target) && !anchor.contains(target)) close(false);
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close(true);
    };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [anchor, boxRef, close]);

  const start = (): void => {
    timer.start(duration);
    close(true);
  };

  const remainingText =
    state.remainingMs === null
      ? t('reader.focus.notimer')
      : t('reader.focus.left', { time: formatFocusClock(state.remainingMs) });

  const popover =
    anchor === null
      ? null
      : createPortal(
          <div
            ref={boxRef}
            className="bs-pop bs-panel"
            role="dialog"
            aria-label={t('reader.focus.title')}
            style={style}
          >
            <div className="bs-pers-panel bs-focus-pop" data-bs-focus-panel="">
              <div className="bs-ph-row">
                <h2 className="bs-ptitle">
                  {t(active ? 'reader.focus.active' : 'reader.focus.title')}
                </h2>
                <button
                  type="button"
                  className="bs-btn bs-btn-quiet"
                  aria-label={t('pers.close')}
                  onClick={() => close(true)}
                >
                  <Icon name="x" />
                </button>
              </div>

              {active ? (
                <>
                  <p className="bs-pn" aria-live="polite">
                    {remainingText}
                  </p>
                  <div className="bs-pfoot">
                    <button
                      type="button"
                      className="bs-btn"
                      data-bs-focus-pause=""
                      onClick={() => {
                        if (running) timer.pause();
                        else timer.resume();
                      }}
                    >
                      {t(running ? 'reader.focus.pause' : 'reader.focus.resume')}
                    </button>
                    <button
                      type="button"
                      className="bs-btn bs-btn-primary"
                      data-bs-focus-end=""
                      onClick={() => timer.finish()}
                    >
                      {t('reader.focus.end')}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p className="bs-pn">{t('reader.focus.hint')}</p>
                  <div className="bs-pgroup">
                    <h3 className="bs-ph">{t('reader.focus.length')}</h3>
                    <div
                      className="bs-popts"
                      role="radiogroup"
                      aria-label={t('reader.focus.length')}
                      aria-live="polite"
                    >
                      {FOCUS_PRESETS.map((entry) => (
                        <button
                          key={entry.value}
                          type="button"
                          role="radio"
                          aria-checked={duration === entry.preset ? 'true' : 'false'}
                          className="bs-chip"
                          data-bs-focus-preset={entry.value}
                          data-min={entry.minutes ?? 0}
                          data-k={entry.value === 'open' ? 'd0' : `d${entry.value}`}
                          onClick={() => setDuration(entry.preset)}
                        >
                          {presetLabel(entry)}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="bs-pfoot">
                    <button
                      type="button"
                      className="bs-btn bs-btn-primary"
                      data-bs-focus-start=""
                      onClick={start}
                    >
                      {t('reader.focus.start')}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>,
          layer(),
        );

  const chip = active ? (
    <div className="bs-rd-status bs-rd-status-focus" aria-live="polite">
      <span className="bs-focus-clock" data-bs-focus-remaining="">
        {formatFocusClock(state.remainingMs ?? state.elapsedMs)}
      </span>
      <button
        type="button"
        className="bs-focus-end"
        data-bs-focus-end=""
        onClick={() => timer.finish()}
      >
        {t('reader.focus.end')}
      </button>
    </div>
  ) : null;

  const summary =
    state.phase === 'done' ? (
      <div
        className="bs-rd-summary bs-panel"
        role="status"
        aria-live="polite"
        data-bs-focus-summary=""
      >
        <h2 className="bs-rd-summary-title">{t('reader.focus.summary.title')}</h2>
        <p className="bs-rd-summary-line">
          {t('reader.focus.summary', {
            pages: t('reader.focus.pages', { count: state.pages }),
            notes: t('reader.focus.notes', { count: state.notes }),
          })}
        </p>
        <button type="button" className="bs-btn bs-btn-primary" onClick={() => timer.cancel()}>
          {t('reader.focus.summary.done')}
        </button>
      </div>
    ) : null;

  return (
    <>
      {popover}
      {chip === null ? null : createPortal(chip, layer())}
      {summary === null ? null : createPortal(summary, layer())}
    </>
  );
}
