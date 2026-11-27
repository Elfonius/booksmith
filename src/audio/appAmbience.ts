/**
 * App-level ambience control: ONE engine, ONE persisted setting, started only by the user.
 *
 * Rules (see also the ambience.ts header):
 * - Default is ON at quiet volume, armed as `ready` until the first user gesture:
 *   nothing creates an AudioContext until a user gesture; the controller only builds the engine object, and the
 *   engine creates its context inside `start()`. A saved `ambience.enabled = false` preference stays off.
 * - The setting lives in the `settings` table (`ambience.enabled`, `ambience.volume`, `ambience.kind`) through the
 *   existing `setting_get` / `setting_set` IPC; no new Rust command.
 * - "It was on last session" never starts sound by itself: the controller is `ready` (armed) and starts on the
 *   first click or key of the new session (WebView2 autoplay policy stays untouched). The control shows a small
 *   visible "sound ready" hint while armed.
 * - Sade (minimal) theme is silent: `setActive(false)` stops the engine without touching the saved setting.
 * - The engine keeps playing while the window is in the background: it uses no timers during playback (see
 *   ambience.ts), so throttling cannot stop it.
 */

import type { Ipc } from '../ipc';
import {
  DEFAULT_VOLUME,
  createAmbience,
  type AmbienceEngine,
  type AmbienceError,
  type AmbienceSound,
  type AmbienceState,
} from './ambience';

export const AMBIENT_SETTING_ENABLED = 'ambience.enabled';
export const AMBIENT_SETTING_VOLUME = 'ambience.volume';
export const AMBIENT_SETTING_KIND = 'ambience.kind';
/** Two independent layers; the single "Ambient sound" main state is their combination. */
export const AMBIENT_SETTING_HEARTH = 'ambience.hearth';
export const AMBIENT_SETTING_PIANO = 'ambience.piano';
/** The app-level sound; the reader popover keeps its own kinds. */
export const DEFAULT_APP_KIND: AmbienceSound = 'winter';
/** Slider writes are coalesced: only the value the reader stopped on reaches the database. */
export const VOLUME_SAVE_DELAY_MS = 400;
/** Elements carrying this attribute handle their own click; the first-gesture listener leaves them alone. */
export const AMBIENT_CONTROL_ATTR = 'data-bs-ambient-control';

/**
 * off: silent. ready: it was on last session; the next click or key starts it. starting/on/paused/error mirror the
 * engine (paused = the system suspended the context; one click resumes it).
 */
export type AppAmbienceStatus = 'off' | 'ready' | 'starting' | 'on' | 'paused' | 'error';

export interface AppAmbienceSnapshot {
  readonly status: AppAmbienceStatus;
  readonly volume: number;
  readonly kind: AmbienceSound;
  readonly error: AmbienceError | null;
  /** False in the Sade theme and before `setActive(true)`: the control is hidden and nothing plays. */
  readonly active: boolean;
  /** Both stems default on; at least one must be on to make sound. */
  readonly hearth: boolean;
  readonly piano: boolean;
}

/** The two layers the Room control exposes. */
export type AmbienceStem = 'hearth' | 'piano';

export type SettingsIpc = Pick<Ipc, 'call'>;

export interface AppAmbience {
  getSnapshot(): AppAmbienceSnapshot;
  subscribe(listener: () => void): () => void;
  /** Loads the saved setting and arms the first-gesture start. Returns the unbind function. */
  bind(ipc: SettingsIpc): () => void;
  /** User click on the sound control: starts, stops or resumes. Must run inside the click handler. */
  toggle(): void;
  /** Stops playback and clears the saved "was on" flag (focus session end); keeps the stem choice. */
  stop(fadeMs?: number): void;
  setVolume(value: number): void;
  /** Room switch: persists immediately; restarts the current loop with the new mix if it is playing. */
  setStem(stem: AmbienceStem, enabled: boolean): void;
  /** Theme gate: false (Sade) stops the sound and hides the control; the saved setting is untouched. */
  setActive(active: boolean): void;
  dispose(): void;
}

export interface AppAmbienceDeps {
  engine?: AmbienceEngine;
  /** Where the first-gesture listeners go (default `document`). */
  target?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
  /** Where visibilitychange goes (default `document`); tests can pass a double. */
  visibilityTarget?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
}

function isKind(value: unknown): value is AmbienceSound {
  return (
    value === 'forge' ||
    value === 'rain' ||
    value === 'quiet' ||
    value === 'winter' ||
    value === 'piano' ||
    value === 'winter-piano'
  );
}

/** The single engine kind to play from the active layers; null (silent) if both are off. */
export function appKindFor(hearth: boolean, piano: boolean): AmbienceSound | null {
  if (hearth && piano) return 'winter-piano';
  if (hearth) return 'winter';
  if (piano) return 'piano';
  return null;
}

function statusOf(engineState: AmbienceState, armed: boolean, active: boolean): AppAmbienceStatus {
  if (!active) return 'off';
  if (armed) return 'ready';
  switch (engineState) {
    case 'starting':
      return 'starting';
    case 'running':
      return 'on';
    case 'suspended':
      return 'paused';
    case 'error':
      return 'error';
    default:
      return 'off';
  }
}

const MODIFIER_KEYS = new Set([
  'Shift',
  'Control',
  'Alt',
  'Meta',
  'AltGraph',
  'CapsLock',
  'Escape',
]);

export function createAppAmbience(deps: AppAmbienceDeps = {}): AppAmbience {
  const engine = deps.engine ?? createAmbience();
  const target: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> | undefined =
    deps.target ?? (typeof document === 'undefined' ? undefined : document);
  const visibilityTarget:
    Pick<EventTarget, 'addEventListener' | 'removeEventListener'> | undefined =
    deps.visibilityTarget ?? (typeof document === 'undefined' ? undefined : document);
  const listeners = new Set<() => void>();
  let volume = DEFAULT_VOLUME;
  let kind: AmbienceSound = DEFAULT_APP_KIND;
  let hearth = true;
  let piano = true;
  /** Saved "was on" flag (defaults to true when unset) and whether this session has started yet. */
  let wanted = true;
  let armed = false;
  let active = false;
  let ipc: SettingsIpc | null = null;
  let loaded = false;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let snapshot: AppAmbienceSnapshot = {
    status: 'off',
    volume,
    kind,
    error: null,
    active,
    hearth,
    piano,
  };

  const refresh = (): void => {
    const next: AppAmbienceSnapshot = {
      status: statusOf(engine.state, armed, active),
      volume,
      kind,
      error: engine.state === 'error' ? engine.error : null,
      active,
      hearth,
      piano,
    };
    if (
      next.status === snapshot.status &&
      next.volume === snapshot.volume &&
      next.kind === snapshot.kind &&
      next.error === snapshot.error &&
      next.active === snapshot.active &&
      next.hearth === snapshot.hearth &&
      next.piano === snapshot.piano
    ) {
      return;
    }
    snapshot = next;
    for (const listener of [...listeners]) listener();
  };
  const unsubscribeEngine = engine.subscribe(refresh);

  const save = (key: string, value: unknown): void => {
    if (ipc === null) return;
    void Promise.resolve(ipc.call('setting_set', { key, valueJson: JSON.stringify(value) })).catch(
      () => undefined,
    );
  };

  // ---------------------------------------------------------------- first-gesture start
  const onGesture = (event: Event): void => {
    if (!armed || !active) return;
    const node = event.target as { closest?: (selector: string) => unknown } | null;
    if (node?.closest?.(`[${AMBIENT_CONTROL_ATTR}]`) != null) return;
    if (event.type === 'keydown' && MODIFIER_KEYS.has((event as KeyboardEvent).key)) return;
    startNow();
  };
  let listening = false;
  const listen = (): void => {
    if (listening || target === undefined) return;
    listening = true;
    target.addEventListener('pointerdown', onGesture, true);
    target.addEventListener('keydown', onGesture, true);
  };
  const unlisten = (): void => {
    if (!listening || target === undefined) return;
    listening = false;
    target.removeEventListener('pointerdown', onGesture, true);
    target.removeEventListener('keydown', onGesture, true);
  };

  // Suspend the context when the tab/window is hidden; when visible again resume only what we suspended.
  let watchingVisibility = false;
  const onVisibility = (): void => {
    if (typeof document === 'undefined') return;
    if (document.hidden) {
      if (wanted) engine.suspendForVisibility();
    } else if (wanted) {
      void Promise.resolve(engine.resumeFromVisibility()).catch(() => undefined);
    }
  };
  const watchVisibility = (): void => {
    if (watchingVisibility || visibilityTarget === undefined) return;
    watchingVisibility = true;
    visibilityTarget.addEventListener('visibilitychange', onVisibility);
  };
  const unwatchVisibility = (): void => {
    if (!watchingVisibility || visibilityTarget === undefined) return;
    watchingVisibility = false;
    visibilityTarget.removeEventListener('visibilitychange', onVisibility);
  };

  function startNow(): void {
    armed = false;
    unlisten();
    const nextKind = appKindFor(hearth, piano);
    if (nextKind === null) {
      wanted = false;
      save(AMBIENT_SETTING_ENABLED, false);
      engine.stop();
      refresh();
      return;
    }
    kind = nextKind;
    engine.setVolume(volume);
    // The engine never rejects; the catch only guards a custom engine.
    void Promise.resolve(engine.start(kind)).catch(() => undefined);
    refresh();
  }

  const rearmIfWanted = (): void => {
    armed = wanted && active && loaded && engine.state === 'off';
    if (armed) listen();
    else unlisten();
  };

  // ---------------------------------------------------------------- loading
  const load = async (): Promise<void> => {
    if (ipc === null) return;
    const bound = ipc;
    try {
      const [enabled, vol, savedKind, savedHearth, savedPiano] = await Promise.all([
        bound.call('setting_get', { key: AMBIENT_SETTING_ENABLED }),
        bound.call('setting_get', { key: AMBIENT_SETTING_VOLUME }),
        bound.call('setting_get', { key: AMBIENT_SETTING_KIND }),
        bound.call('setting_get', { key: AMBIENT_SETTING_HEARTH }),
        bound.call('setting_get', { key: AMBIENT_SETTING_PIANO }),
      ]);
      if (ipc !== bound) return;
      const parse = (row: { value_json: string } | null): unknown => {
        if (row === null) return undefined;
        try {
          return JSON.parse(row.value_json);
        } catch {
          return undefined;
        }
      };
      const parsedEnabled = parse(enabled);
      wanted = parsedEnabled === undefined ? true : parsedEnabled === true;
      const savedVolume = parse(vol);
      if (typeof savedVolume === 'number' && Number.isFinite(savedVolume)) {
        volume = Math.min(Math.max(savedVolume, 0), 1);
      }
      const parsedKind = parse(savedKind);
      if (isKind(parsedKind)) kind = parsedKind;
      // If the new keys are missing the default is ON: old installs hear both layers on first open.
      const parsedHearth = parse(savedHearth);
      const parsedPiano = parse(savedPiano);
      hearth = parsedHearth === undefined ? true : parsedHearth === true;
      piano = parsedPiano === undefined ? true : parsedPiano === true;
      const derived = appKindFor(hearth, piano);
      if (derived !== null) kind = derived;
    } catch {
      // Unreadable settings: stay silent and use defaults.
      wanted = false;
    }
    loaded = true;
    if (engine.state === 'off') rearmIfWanted();
    refresh();
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    bind(next) {
      ipc = next;
      loaded = false;
      void load();
      return () => {
        if (ipc === next) ipc = null;
        unlisten();
      };
    },
    toggle() {
      if (!active) return;
      if (armed) {
        // The click itself is the gesture: start (do not toggle off what the user is trying to hear).
        save(AMBIENT_SETTING_ENABLED, true);
        startNow();
        return;
      }
      const state = engine.state;
      if (state === 'suspended') {
        void Promise.resolve(engine.resumeFromGesture()).catch(() => undefined);
        return;
      }
      if (state === 'starting' || state === 'running') {
        wanted = false;
        engine.stop();
        save(AMBIENT_SETTING_ENABLED, false);
        refresh();
        return;
      }
      if (appKindFor(hearth, piano) === null) {
        wanted = false;
        save(AMBIENT_SETTING_ENABLED, false);
        refresh();
        return;
      }
      wanted = true;
      save(AMBIENT_SETTING_ENABLED, true);
      startNow();
    },
    stop(fadeMs) {
      wanted = false;
      armed = false;
      unlisten();
      save(AMBIENT_SETTING_ENABLED, false);
      if (engine.state !== 'off') {
        if (fadeMs === undefined) engine.stop();
        else engine.stop(fadeMs);
      }
      refresh();
    },
    setVolume(value) {
      if (!Number.isFinite(value)) return;
      volume = Math.min(Math.max(value, 0), 1);
      engine.setVolume(volume);
      if (saveTimer !== null) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        saveTimer = null;
        save(AMBIENT_SETTING_VOLUME, volume);
      }, VOLUME_SAVE_DELAY_MS);
      refresh();
    },
    setStem(stem, enabled) {
      if (stem === 'hearth') hearth = enabled;
      else piano = enabled;
      save(stem === 'hearth' ? AMBIENT_SETTING_HEARTH : AMBIENT_SETTING_PIANO, enabled);
      const nextKind = appKindFor(hearth, piano);
      if (nextKind !== null) kind = nextKind;
      const playing = engine.state === 'running' || engine.state === 'starting';
      if (nextKind === null) {
        wanted = false;
        save(AMBIENT_SETTING_ENABLED, false);
        if (engine.state !== 'off') engine.stop();
      } else if (playing && active) {
        // The user toggled a switch with a click: start the new mix in the same context (crossfade happens inside the engine).
        engine.setVolume(volume);
        void Promise.resolve(engine.start(nextKind)).catch(() => undefined);
      }
      refresh();
    },
    setActive(next) {
      if (active === next) return;
      active = next;
      if (!next) {
        armed = false;
        unlisten();
        unwatchVisibility();
        if (engine.state !== 'off') engine.stop();
      } else {
        watchVisibility();
        rearmIfWanted();
      }
      refresh();
    },
    dispose() {
      unlisten();
      unwatchVisibility();
      if (saveTimer !== null) clearTimeout(saveTimer);
      saveTimer = null;
      unsubscribeEngine();
      engine.dispose();
      listeners.clear();
    },
  };
}

let shared: AppAmbience | null = null;

/** The one app-level controller (created on first use; the engine inside creates no AudioContext until a click). */
export function getAppAmbience(): AppAmbience {
  shared ??= createAppAmbience();
  return shared;
}
