/**
 * Reading-session hook: when a book opens a session starts,
 * while the user is active it writes heartbeats, and the session ends when the tab is hidden /
 * the book closes / the component unmounts.
 *
 * Rules:
 * - A session starts only when `bookId` changes; a page change does not open a new session.
 * - Activity: scrolling, page change, key, mouse or touch within the last
 *   60 s. Idle time is not added to `durationSeconds`.
 * - A heartbeat is written every 30 s, only while the activity window is open. Values
 *   increase monotonically on the Rust side; a late small value does not roll data back.
 * - All IPC calls swallow errors: writing statistics never breaks reading.
 * - Timers and event listeners are cleaned up; ending is idempotent.
 */

import { useEffect, useRef } from 'react';

import type { Ipc } from '../../ipc';
import type { ReaderKind } from '../../readers/engine';
import { pageLocatorJson } from '../../readers/locator';

/** Heartbeat interval (about 60 s by design; the product decision is 30 s). */
const HEARTBEAT_MS = 30_000;
/** Activity window: the user is active if there was movement within the last 60 s. */
const ACTIVE_WINDOW_MS = 60_000;
/** Internal clock for accumulating active seconds. */
const TICK_MS = 1_000;

type SessionIpc = Pick<Ipc, 'call'>;

interface SessionRuntime {
  /** Marks a page change as both activity and a read page. */
  notePage(page: number): void;
}

function normalizePage(page: number): number {
  return Number.isFinite(page) && page >= 1 ? Math.trunc(page) : 1;
}

/** Minimal page locator compatible with Rust `validate_locator_json`. */
function locatorJson(page: number, kind: ReaderKind): string {
  return pageLocatorJson(kind, normalizePage(page));
}

/**
 * Manages the reading session as long as `bookId` is open. `page` is the
 * current page on every render; heartbeats and the final write carry it.
 */
export function useReadingSession(
  ipc: SessionIpc,
  bookId: string | null,
  page: number,
  kind: ReaderKind = 'pdf',
): void {
  const kindRef = useRef(kind);
  kindRef.current = kind;
  const pageRef = useRef(normalizePage(page));
  pageRef.current = normalizePage(page);
  const ipcRef = useRef(ipc);
  ipcRef.current = ipc;
  const runtimeRef = useRef<SessionRuntime | null>(null);

  useEffect(() => {
    if (bookId === null) return;
    const client = ipcRef.current;
    let finished = false;
    let sessionId: string | null = null;
    let activeSeconds = 0;
    let lastTick = Date.now();
    let lastActivity = Date.now();
    let tickTimer: ReturnType<typeof setInterval> | null = null;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    /** Incremented on every new session; distinguishes a late-returning `session_start` response. */
    let generation = 0;
    const pages = new Set<number>([pageRef.current]);

    const currentPage = (): number => normalizePage(pageRef.current);
    const counts = (): {
      durationSeconds: number;
      pagesRead: number;
      endLocatorJson: string;
    } => ({
      durationSeconds: activeSeconds,
      pagesRead: pages.size,
      endLocatorJson: locatorJson(currentPage(), kindRef.current),
    });

    const stopTimers = (): void => {
      if (tickTimer !== null) {
        clearInterval(tickTimer);
        tickTimer = null;
      }
      if (heartbeatTimer !== null) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
    };

    const sendFinish = (id: string): void => {
      const { durationSeconds, pagesRead, endLocatorJson } = counts();
      void client
        .call('session_finish', {
          sessionId: id,
          durationSeconds,
          pagesRead,
          endLocatorJson,
        })
        .catch(() => undefined);
    };

    const tick = (): void => {
      const now = Date.now();
      if (now - lastActivity <= ACTIVE_WINDOW_MS) {
        activeSeconds += Math.max(0, Math.floor((now - lastTick) / 1000));
      }
      lastTick = now;
    };

    /** Ending happens once; if the start has not returned yet, it is closed when the response arrives. */
    const finish = (): void => {
      if (finished) return;
      // Count the last interval too: a session ending in the same second as a heartbeat must not be under-recorded.
      tick();
      finished = true;
      stopTimers();
      if (sessionId !== null) sendFinish(sessionId);
    };

    const heartbeat = (): void => {
      // If a heartbeat and accumulation fall in the same second, an ordering difference must not lose a second.
      tick();
      if (sessionId === null) return;
      if (Date.now() - lastActivity > ACTIVE_WINDOW_MS) return;
      const { durationSeconds, pagesRead, endLocatorJson } = counts();
      void client
        .call('session_heartbeat', {
          sessionId,
          durationSeconds,
          pagesRead,
          endLocatorJson,
        })
        .catch(() => undefined);
    };

    const markActive = (): void => {
      lastActivity = Date.now();
    };

    const notePage = (next: number): void => {
      pages.add(normalizePage(next));
      lastActivity = Date.now();
    };
    runtimeRef.current = { notePage };

    const startTimers = (): void => {
      stopTimers();
      tickTimer = setInterval(tick, TICK_MS);
      heartbeatTimer = setInterval(heartbeat, HEARTBEAT_MS);
    };

    /** New session: resets counters and binds the `session_start` response. */
    const startSession = (): void => {
      const token = ++generation;
      const now = Date.now();
      activeSeconds = 0;
      lastTick = now;
      lastActivity = now;
      pages.clear();
      pages.add(currentPage());
      void client
        .call('session_start', { bookId })
        .then((session) => {
          // If this response was invalidated by hiding/restarting, it is closed empty.
          if (token !== generation) {
            void client
              .call('session_finish', {
                sessionId: session.id,
                durationSeconds: 0,
                pagesRead: 0,
                endLocatorJson: locatorJson(currentPage(), kindRef.current),
              })
              .catch(() => undefined);
            return;
          }
          // If the close came before the start response, the session is still closed.
          if (finished) {
            sendFinish(session.id);
            return;
          }
          sessionId = session.id;
        })
        .catch(() => undefined);
    };

    /** When the tab returns, opens a new session; no time is written while hidden. */
    const restart = (): void => {
      if (!finished) return;
      finished = false;
      sessionId = null;
      startSession();
      startTimers();
    };

    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'hidden') {
        finish();
        return;
      }
      restart();
    };
    const onPageHide = (): void => finish();

    const passive: AddEventListenerOptions = { passive: true };
    const passiveCapture: AddEventListenerOptions = { passive: true, capture: true };
    window.addEventListener('pointerdown', markActive, passive);
    window.addEventListener('pointermove', markActive, passive);
    window.addEventListener('keydown', markActive, passive);
    window.addEventListener('wheel', markActive, passive);
    window.addEventListener('touchstart', markActive, passive);
    window.addEventListener('scroll', markActive, passiveCapture);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);

    startTimers();
    startSession();

    return () => {
      finish();
      window.removeEventListener('pointerdown', markActive, passive);
      window.removeEventListener('pointermove', markActive, passive);
      window.removeEventListener('keydown', markActive, passive);
      window.removeEventListener('wheel', markActive, passive);
      window.removeEventListener('touchstart', markActive, passive);
      window.removeEventListener('scroll', markActive, passiveCapture);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
      runtimeRef.current = null;
    };
  }, [bookId]);

  /** A page change is activity and enters the set of read pages. */
  useEffect(() => {
    pageRef.current = normalizePage(page);
    runtimeRef.current?.notePage(page);
  }, [page]);
}
