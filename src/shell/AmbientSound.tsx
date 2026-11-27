/**
 * App-level ambient-sound UI: the under-scene sound bar. The sidebar "Sound"
 * plaque was removed: the control is in a single place, Room > Workshop (and the reader ⋯ menu).
 *
 * One engine, one setting: it uses the `getAppAmbience()` controller (src/audio/appAmbience.ts).
 * Default is SILENT; sound starts only with a user gesture. If it "was on in the previous session" the state becomes `ready` and
 * on the first click or key it continues where it left off (a visible "Sound ready" hint). In the Minimal theme the control is not visible.
 */

import { useEffect, useSyncExternalStore, type ReactNode } from 'react';

import {
  AMBIENT_CONTROL_ATTR,
  getAppAmbience,
  type AppAmbience,
  type AppAmbienceSnapshot,
  type AppAmbienceStatus,
} from '../audio/appAmbience';
import { errorKeyFor } from '../audio/ambience';
import type { Ipc } from '../ipc';
import { t, type MessageKey } from '../i18n';
import { RangeSlider } from '../screens/reader/RangeSlider';
const CONTROL_ATTR = { [AMBIENT_CONTROL_ATTR]: '' };

/** Controller snapshot (React external-store subscription); tests pass their own controller. */
export function useAppAmbience(controller: AppAmbience = getAppAmbience()): AppAmbienceSnapshot {
  return useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
}

/**
 * Once at the app root: loads the setting (`ipc`) and enables the controller. Sound is now usable in every theme
 * (in Minimal from the Workshop screen and Settings; the library scene bar is visible only in
 * Smithy). When not active (`false`) sound stops and the control is hidden; the saved setting does not change.
 */
export function useAppAmbienceBinding(ipc: Ipc, allowed: boolean): void {
  useEffect(() => getAppAmbience().bind(ipc), [ipc]);
  useEffect(() => {
    getAppAmbience().setActive(allowed);
  }, [allowed]);
}

const STATUS_KEYS: Readonly<Record<AppAmbienceStatus, MessageKey>> = {
  off: 'ambient.status.off',
  ready: 'ambient.status.ready',
  starting: 'ambient.status.starting',
  on: 'ambient.status.on',
  paused: 'ambient.status.paused',
  error: 'ambient.status.off',
};

/** Visible text of the state: the error from the translation key, if playing the type name. */
export function statusText(snapshot: AppAmbienceSnapshot): string {
  if (snapshot.status === 'error') {
    const key = snapshot.error?.key ?? errorKeyFor('init_failed');
    return t(key as MessageKey);
  }
  if (snapshot.status === 'on') {
    return t(STATUS_KEYS.on, { kind: t(`ambient.kind.${snapshot.kind}` as MessageKey) });
  }
  return t(STATUS_KEYS[snapshot.status]);
}

function isOn(status: AppAmbienceStatus): boolean {
  return status === 'on' || status === 'starting' || status === 'paused';
}

/**
 * Ambient sound bar: a single main ▶/❚❚ button + two layer switches
 * (Hearth, Piano) + volume. Default off; on the first visit there is only a prominent "Play ambient sound"
 * button, nothing starts on its own. The switches write the single
 * state through `getAppAmbience()`; Settings > Appearance uses the same controller. The reader ⋯ menu also uses the same
 * controller: there are not two separate sound engines.
 */
export function AmbientSoundBar({
  controller: injected,
}: {
  controller?: AppAmbience;
} = {}): ReactNode {
  const controller = injected ?? getAppAmbience();
  const snapshot = useAppAmbience(controller);
  if (!snapshot.active) return null;
  const on = isOn(snapshot.status);
  const armReady = snapshot.status === 'ready';
  const playLabel = on ? t('ambient.pause') : armReady ? t('ambient.resume') : t('ambient.play');
  return (
    <div
      className="bs-ws-sound bs-frame"
      role="group"
      aria-label={t('ambient.title')}
      data-bs-ambient-bar=""
      data-status={snapshot.status}
      data-hearth={snapshot.hearth ? 'on' : 'off'}
      data-piano={snapshot.piano ? 'on' : 'off'}
    >
      <div className="bs-ws-sound-row">
        <button
          type="button"
          role="switch"
          className="bs-btn bs-ws-play"
          aria-checked={on ? 'true' : 'false'}
          aria-label={t('ambient.switch')}
          {...CONTROL_ATTR}
          onClick={() => controller.toggle()}
        >
          <span className="bs-ws-glyph" aria-hidden="true">
            {on ? t('ambient.glyph.pause') : t('ambient.glyph.play')}
          </span>
          <span>{playLabel}</span>
        </button>
        <span
          className="bs-ws-status"
          role="status"
          aria-live="polite"
          data-status={snapshot.status}
        >
          {statusText(snapshot)}
        </span>
      </div>
      <div className="bs-ws-stems" role="group" aria-label={t('ambient.stems')}>
        <button
          type="button"
          role="switch"
          className="bs-btn bs-ws-stem"
          aria-checked={snapshot.hearth ? 'true' : 'false'}
          aria-label={t('ambient.stem.hearth')}
          {...CONTROL_ATTR}
          onClick={() => controller.setStem('hearth', !snapshot.hearth)}
        >
          <span className="bs-ws-dot" aria-hidden="true" />
          <span>{t('ambient.stem.hearth')}</span>
        </button>
        <button
          type="button"
          role="switch"
          className="bs-btn bs-ws-stem"
          aria-checked={snapshot.piano ? 'true' : 'false'}
          aria-label={t('ambient.stem.piano')}
          {...CONTROL_ATTR}
          onClick={() => controller.setStem('piano', !snapshot.piano)}
        >
          <span className="bs-ws-dot" aria-hidden="true" />
          <span>{t('ambient.stem.piano')}</span>
        </button>
      </div>
      <RangeSlider
        label={t('ambient.volume')}
        value={snapshot.volume}
        min={0}
        max={1}
        step={0.05}
        onChange={(value) => controller.setVolume(value)}
        formatValue={(value) => t('reader.fontSize.percent', { percent: Math.round(value * 100) })}
        data={{ 'data-bs-ambient-volume': '', ...CONTROL_ATTR }}
      />
      <p className="bs-ws-note">{t('ambient.note')}</p>
    </div>
  );
}
