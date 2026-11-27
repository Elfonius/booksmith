// Focus timer state machine. Pure TypeScript: no UI, no sound,
// no persistence (in-session only). Time is read only from the injected
// clock; duration is computed from clock difference (not tick count).
//
// Behavior notes:
// - A backward clock jump does not give time back and does not double count: duration does not grow until the clock
//   advances to the highest observed value. When time is up, elapsedMs
//   locks at the preset value.
// - start() does not silently reset a running or paused session (it is ignored).
//   In idle and done states counting actions are ignored; while paused they count.
// - `state` is a pure read: it does not observe the clock and has no side effects. Time is observed only
//   on ticks and actions. `state` returns the same object and becomes a new object only
//   when the state really changes (useSyncExternalStore compatible).
// - A subscriber's error does not block other subscribers; the error is written with console.error.

export type FocusPreset = 15 | 25 | 45 | 'open';

export interface FocusState {
  phase: 'idle' | 'running' | 'paused' | 'done';
  remainingMs: number | null;
  elapsedMs: number;
  pages: number;
  notes: number;
}

export interface FocusClock {
  now(): number;
  setInterval(fn: () => void, ms: number): number;
  clearInterval(id: number): void;
}

export interface FocusTimer {
  start(preset: FocusPreset): void;
  pause(): void;
  resume(): void;
  // Ends a running or paused session (timed or open-ended) early;
  // the summary (elapsed, pages, notes) stays in the done state. cancel discards it.
  finish(): void;
  cancel(): void;
  notePageTurn(page: number): void;
  noteAnnotation(): void;
  subscribe(fn: (s: FocusState) => void): () => void;
  readonly state: FocusState;
}

const MINUTE_MS = 60_000;
const TICK_MS = 1_000;
const IDLE_STATE: FocusState = {
  phase: 'idle',
  remainingMs: null,
  elapsedMs: 0,
  pages: 0,
  notes: 0,
};

function sameState(a: FocusState, b: FocusState): boolean {
  return (
    a.phase === b.phase &&
    a.remainingMs === b.remainingMs &&
    a.elapsedMs === b.elapsedMs &&
    a.pages === b.pages &&
    a.notes === b.notes
  );
}

export function createFocusTimer(clock: FocusClock): FocusTimer {
  let phase: FocusState['phase'] = 'idle';
  // null = open-ended session.
  let presetMs: number | null = null;
  // Sum of elapsed time since the last observation (grows only while running).
  let accumulatedMs = 0;
  // Highest observed clock value (for the backward-jump rule).
  let lastNow = 0;
  // Distinct pages visited in the session.
  const seenPages = new Set<number>();
  let notes = 0;
  let timerId: number | null = null;
  const subscribers = new Set<(s: FocusState) => void>();
  // Cached snapshot: only `publish` changes it.
  let current: FocusState = IDLE_STATE;

  function snapshot(): FocusState {
    let remainingMs: number | null = null;
    if (presetMs !== null) {
      if (phase === 'done') remainingMs = 0;
      else if (phase !== 'idle') remainingMs = Math.max(0, presetMs - accumulatedMs);
    }
    return {
      phase,
      remainingMs,
      elapsedMs: accumulatedMs,
      pages: seenPages.size,
      notes,
    };
  }

  // If the state changed, emits the new snapshot; otherwise does nothing.
  function publish(): void {
    const next = snapshot();
    if (sameState(next, current)) return;
    current = next;
    for (const fn of [...subscribers]) {
      try {
        fn(next);
      } catch (error) {
        console.error('focus timer subscriber failed', error);
      }
    }
  }

  function stopTicking(): void {
    if (timerId !== null) {
      clock.clearInterval(timerId);
      timerId = null;
    }
  }

  function startTicking(): void {
    if (timerId === null) timerId = clock.setInterval(onTick, TICK_MS);
  }

  // Advances the running session's time by the clock difference. If time is up, ends the
  // session and returns true (the counter stops, time stays exactly at the preset value).
  function observe(): boolean {
    if (phase !== 'running') return false;
    const now = clock.now();
    if (now > lastNow) {
      accumulatedMs += now - lastNow;
      lastNow = now;
    }
    if (presetMs !== null && accumulatedMs >= presetMs) {
      accumulatedMs = presetMs;
      phase = 'done';
      stopTicking();
      return true;
    }
    return false;
  }

  function onTick(): void {
    observe();
    publish();
  }

  // Counting actions work only in an active (running or paused) session.
  // If time ran out at this observation the action is not counted: the session summary freezes the moment time ran out.
  function noteActive(apply: () => void): void {
    if (phase !== 'running' && phase !== 'paused') return;
    if (!observe()) apply();
    publish();
  }

  return {
    start(preset: FocusPreset): void {
      // A running or paused session is not silently reset.
      if (phase === 'running' || phase === 'paused') return;
      presetMs = preset === 'open' ? null : preset * MINUTE_MS;
      accumulatedMs = 0;
      seenPages.clear();
      notes = 0;
      lastNow = clock.now();
      phase = 'running';
      startTicking();
      publish();
    },

    pause(): void {
      if (phase !== 'running') return;
      if (!observe()) {
        phase = 'paused';
        stopTicking();
      }
      publish();
    },

    resume(): void {
      if (phase !== 'paused') return;
      lastNow = clock.now();
      phase = 'running';
      startTicking();
      publish();
    },

    finish(): void {
      if (phase !== 'running' && phase !== 'paused') return;
      // While running, first add the clock difference; if time ran out at this observation it is already done.
      const alreadyDone = phase === 'running' && observe();
      if (!alreadyDone) {
        phase = 'done';
        stopTicking();
      }
      publish();
    },

    cancel(): void {
      stopTicking();
      phase = 'idle';
      presetMs = null;
      accumulatedMs = 0;
      seenPages.clear();
      notes = 0;
      publish();
    },

    notePageTurn(page: number): void {
      noteActive(() => {
        seenPages.add(page);
      });
    },

    noteAnnotation(): void {
      noteActive(() => {
        notes += 1;
      });
    },

    subscribe(fn: (s: FocusState) => void): () => void {
      const entry = (s: FocusState): void => fn(s);
      subscribers.add(entry);
      return () => {
        subscribers.delete(entry);
      };
    },

    get state(): FocusState {
      return current;
    },
  };
}
