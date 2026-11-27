/**
 * Workshop state hook: a single IPC command `workshop_state`. There are NO business rules here (quote
 * selection and greeting type are in Rust); only the local date/time is produced and the payload carried.
 *
 * Two uses: the Workshop screen (`consume: true`: the greeting of the day counts as seen in this visit) and
 * the library plaque (`consume: false`: read-only; only `dismiss()` consumes the day).
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import type { Ipc, WorkshopState } from '../../ipc';

/** The client's LOCAL date (`YYYY-MM-DD`) and hour (0..=23); there is no time-zone dependency in Rust. */
export function localMoment(now: Date = new Date()): { localDate: string; hour: number } {
  const pad = (value: number): string => String(value).padStart(2, '0');
  return {
    localDate: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    hour: now.getHours(),
  };
}

export type WorkshopLoad =
  { status: 'loading' } | { status: 'error' } | { status: 'ready'; state: WorkshopState };

export interface WorkshopHandle {
  load: WorkshopLoad;
  reload: () => void;
  /** Consumes today's greeting (`mark_greeted`) and refreshes the state; the plaque does not appear again. */
  dismissGreeting: () => Promise<void>;
}

async function request(ipc: Ipc, markGreeted: boolean): Promise<WorkshopState> {
  const { localDate, hour } = localMoment();
  return ipc.call('workshop_state', {
    request: {
      local_date: localDate,
      hour,
      utc_offset_minutes: -new Date().getTimezoneOffset(),
      mark_greeted: markGreeted,
    },
  });
}

/**
 * `consume`: the Workshop screen was visited. The first call returns the state BEFORE the write (the "welcome" greeting appears
 * once); later calls would have faded, so the first payload is held until the user leaves the screen.
 */
export function useWorkshopState(ipc: Ipc, consume: boolean): WorkshopHandle {
  const [load, setLoad] = useState<WorkshopLoad>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const consumed = useRef(false);

  useEffect(() => {
    let active = true;
    // So React StrictMode's double run or a language change does not consume a second time: the payload is fetched once.
    if (consume && consumed.current && attempt === 0) return;
    if (consume) consumed.current = true;
    setLoad((current) => (current.status === 'ready' ? current : { status: 'loading' }));
    void request(ipc, consume).then(
      (state) => {
        if (active || consume) setLoad({ status: 'ready', state });
      },
      () => {
        if (active) setLoad({ status: 'error' });
      },
    );
    return () => {
      active = false;
    };
  }, [ipc, consume, attempt]);

  const reload = useCallback((): void => {
    setAttempt((value) => value + 1);
  }, []);

  const dismissGreeting = useCallback(async (): Promise<void> => {
    try {
      const state = await request(ipc, true);
      // The response carries the state BEFORE the write (first launch is still true); the day has now been consumed.
      setLoad({ status: 'ready', state: { ...state, first_open_today: false } });
    } catch {
      setLoad({ status: 'error' });
    }
  }, [ipc]);

  return { load, reload, dismissGreeting };
}
