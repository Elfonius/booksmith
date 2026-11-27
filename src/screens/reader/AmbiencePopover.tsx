/**
 * Reader ambient-sound popover — a SINGLE controller with Room.
 *
 * Contract:
 * - Sound state, hearth/piano layers and level live in the `getAppAmbience()` controller
 *   (src/audio/appAmbience.ts). The reader does NOT build its own engine; `AmbientSoundBar` in Room
 *   and Settings read the same snapshot. When one of the two surfaces turns it on the other sees the same state.
 * - Default is OFF and it does not start on its own: the controller calls `start()` only on a user
 *   gesture. The on/off state lives in the `ambience.enabled` setting.
 * - Layers are `ambience.hearth` / `ambience.piano`; if both are off the sound stops.
 * - `suspended`: the visible chip "Sound paused – tap to resume".
 * - An engine error is not a crash: the `errorKeyFor` key is resolved from the dictionary.
 * - Synthesis: no audio file, network request or `blob:` (ambience engine).
 *
 * The popover carries only the UI and user actions; the controller's lifecycle
 * is at the app root (`useAppAmbienceBinding`).
 */

import { useEffect, useSyncExternalStore, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import {
  getAppAmbience,
  type AppAmbience,
  type AppAmbienceSnapshot,
} from '../../audio/appAmbience';
import { errorKeyFor } from '../../audio/ambience';
import { t, type MessageKey } from '../../i18n';
import { Icon } from '../../shell/icons';
import { useAnchoredPopover } from '../../shell/ui';
import { useLatest } from '../../shell/useLatest';
import { RangeSlider } from './RangeSlider';

function useSnapshot(controller: AppAmbience): AppAmbienceSnapshot {
  return useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
}

function isPlaying(snapshot: AppAmbienceSnapshot): boolean {
  return snapshot.status === 'starting' || snapshot.status === 'on';
}

function isOn(snapshot: AppAmbienceSnapshot): boolean {
  return isPlaying(snapshot) || snapshot.status === 'paused';
}

function layer(): HTMLElement {
  return document.getElementById('bs-layer') ?? document.body;
}

/** Lifetime of the sound-on confirmation: short, fades on its own (product rule ≤3 s). */
const CONFIRM_MS = 3000;

export interface AmbiencePopoverProps {
  /** The button the popover opened from; when `null` only the status chip lives. */
  anchor: HTMLElement | null;
  /** Test injection; in production the single app-level controller. */
  controller?: AppAmbience;
  onClose: () => void;
}

/**
 * Reader ambient-sound popover. When the popover closes it does not leave a PERSISTENT "playing" chip:
 * the state is shown on the reader ⋯ button (`data-has`) and on the Room > Workshop sound bar. When sound
 * is turned on a 3 s confirmation row that can be dismissed with × or Esc appears only INSIDE the popover;
 * so the reading surface and toolbar are not covered.
 */
export function AmbiencePopover({ anchor, controller, onClose }: AmbiencePopoverProps): ReactNode {
  const app = controller ?? getAppAmbience();
  const snapshot = useSnapshot(app);
  const closeRef = useLatest(onClose);
  const playing = isPlaying(snapshot);
  const on = isOn(snapshot);
  const [confirmOpen, setConfirmOpen] = useState(false);

  // Short confirmation: fades on its own after 3 s; Esc closes only the confirmation (the popover stays open).
  useEffect(() => {
    if (!confirmOpen) return;
    const timer = setTimeout(() => setConfirmOpen(false), CONFIRM_MS);
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setConfirmOpen(false);
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [confirmOpen]);

  const { boxRef, style } = useAnchoredPopover({
    anchor,
    onPlaced: (box) => {
      const current = box.querySelector<HTMLElement>('.bs-opt[aria-checked="true"]');
      (current ?? box.querySelector<HTMLElement>('.bs-opt'))?.focus();
    },
  });

  // Esc and an outside click close; Esc gives focus back to the opener control.
  useEffect(() => {
    if (anchor === null) return;
    const onDown = (event: MouseEvent): void => {
      const box = boxRef.current;
      const target = event.target as Node | null;
      if (box === null || target === null) return;
      if (!box.contains(target) && !anchor.contains(target)) closeRef.current();
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (anchor.isConnected) anchor.focus();
      closeRef.current();
    };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [anchor, boxRef, closeRef]);

  const errorText =
    snapshot.status === 'error'
      ? t((snapshot.error?.key ?? errorKeyFor('init_failed')) as MessageKey)
      : null;

  // Only the suspend chip lives outside: inert, non-dismissable "playing/ready"
  // boxes were removed. The suspend chip is a
  // button; it is needed to resume the sound and disappears on its own when resumed.
  const chip =
    snapshot.status === 'paused' ? (
      <div className="bs-rd-status bs-rd-status-amb" aria-live="polite">
        <button
          type="button"
          className="bs-amb-chip"
          data-bs-amb-chip=""
          onClick={() => app.toggle()}
        >
          {t('reader.amb.suspended')}
        </button>
      </div>
    ) : null;

  const popover =
    anchor === null
      ? null
      : createPortal(
          <div
            ref={boxRef}
            className="bs-pop bs-panel"
            role="dialog"
            aria-label={t('reader.amb.title')}
            style={style}
          >
            <div className="bs-pers-panel bs-amb-pop" data-bs-amb-panel="">
              <div className="bs-ph-row">
                <h2 className="bs-ptitle">{t('reader.amb.title')}</h2>
                <button
                  type="button"
                  className="bs-btn bs-btn-quiet"
                  aria-label={t('pers.close')}
                  onClick={() => {
                    if (anchor.isConnected) anchor.focus();
                    closeRef.current();
                  }}
                >
                  <Icon name="x" />
                </button>
              </div>

              <div className="bs-pgroup">
                <div className="bs-popts">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={on ? 'true' : 'false'}
                    aria-label={t('reader.amb.switch')}
                    className="bs-opt"
                    data-bs-amb-toggle=""
                    {...(on ? { 'data-bs-amb-off': '' } : {})}
                    onClick={() => {
                      if (!on) setConfirmOpen(true);
                      app.toggle();
                    }}
                  >
                    <span className="bs-opt-mark" aria-hidden="true" />
                    <span>{t(on ? 'reader.amb.on' : 'reader.amb.off')}</span>
                  </button>
                </div>
                {confirmOpen && playing ? (
                  <p className="bs-amb-confirm" role="status" aria-live="polite">
                    <span className="bs-amb-confirm-t">
                      {t('reader.amb.playing', {
                        kind: t(`ambient.kind.${snapshot.kind}` as MessageKey),
                      })}
                    </span>
                    <button
                      type="button"
                      className="bs-btn bs-btn-quiet bs-amb-confirm-x"
                      aria-label={t('pers.close')}
                      onClick={() => setConfirmOpen(false)}
                    >
                      <Icon name="x" />
                    </button>
                  </p>
                ) : null}
              </div>

              <div className="bs-pgroup">
                <h3 className="bs-ph">{t('ambient.stems')}</h3>
                <div className="bs-popts" role="group" aria-label={t('ambient.stems')}>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={snapshot.hearth ? 'true' : 'false'}
                    aria-label={t('ambient.stem.hearth')}
                    className="bs-opt"
                    data-bs-amb-stem="hearth"
                    onClick={() => app.setStem('hearth', !snapshot.hearth)}
                  >
                    <span className="bs-opt-mark" aria-hidden="true" />
                    <span>{t('ambient.stem.hearth')}</span>
                  </button>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={snapshot.piano ? 'true' : 'false'}
                    aria-label={t('ambient.stem.piano')}
                    className="bs-opt"
                    data-bs-amb-stem="piano"
                    onClick={() => app.setStem('piano', !snapshot.piano)}
                  >
                    <span className="bs-opt-mark" aria-hidden="true" />
                    <span>{t('ambient.stem.piano')}</span>
                  </button>
                </div>
              </div>

              <div className="bs-pgroup">
                <h3 className="bs-ph">{t('reader.amb.volume')}</h3>
                {/* The SAME themed slider component as font size. */}
                <RangeSlider
                  label={t('reader.amb.volume')}
                  value={snapshot.volume}
                  min={0}
                  max={1}
                  step={0.05}
                  onChange={(next) => app.setVolume(next)}
                  formatValue={(value) =>
                    t('reader.fontSize.percent', { percent: Math.round(value * 100) })
                  }
                  data={{ 'data-bs-amb-volume': '' }}
                />
              </div>

              {errorText === null ? null : (
                <p className="bs-pn" role="alert">
                  {errorText}
                </p>
              )}
              <p className="bs-pn">{t('reader.amb.note')}</p>
            </div>
          </div>,
          layer(),
        );

  return (
    <>
      {popover}
      {chip === null ? null : createPortal(chip, layer())}
    </>
  );
}
