/**
 * Quiet reading bar hook.
 *
 * Contract:
 * - While a book is open, if the user has scrolled down or advanced a page and
 *   there is then no activity for 2.5 s, the bar retracts (`hidden`).
 * - It is not hidden during the first 5 seconds after the book opens.
 * - `busy` (open panel/search/menu/note box/selection/help), focus inside the bar
 *   and the cursor over the bar prevent hiding. `isBusy` is queried live:
 *   portaled menus that are not in Reader's state (`Menu`) do not race.
 * - Coming back is immediate: scrolling up, the cursor entering the top edge zone (bar
 *   height), the cursor entering the BOTTOM edge zone (bottom progress bar
 *   height), any key (Tab included), `focusin`, touch and
 *   other pointer activity.
 * - Together with the top bar, the bottom progress bar retracts in the SAME `data-quiet` state;
 *   they come back together. The bottom strip does not leave the layout: height
 *   and top margin stay reserved, and the page area does not shift.
 * - The scroll-down direction comes from the reading container (`scrollHostRef`): in continuous mode the
 *   scroll event happens on the `ContinuousView` container; in single-page mode hiding
 *   is fed only by page advances (`noteAdvance`).
 * - `hidden` is only a state; the hiding style is in CSS
 *   (`opacity: 0; pointer-events: none`, not `inert`/`aria-hidden`).
 * - `reducedMotion`: when `prefers-reduced-motion` is on, the CSS transition is 0.
 *
 * Persistence: `bs.quietReading` (same pattern as `bs.readingTheme`/`bs.wheelMode`),
 * on by default. A user with a saved preference is unaffected.
 * Activity from full screen and focus session is the caller's (`Reader`) `enabled` binding.
 * If storage is disabled the preference silently falls back to the default.
 */

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';

export const QUIET_IDLE_MS = 2500;
/** Grace window (ms) after a book opens during which hiding does not start. */
export const QUIET_OPEN_GUARD_MS = 5000;
export const QUIET_POINTER_THRESHOLD_PX = 4;
export const QUIET_READING_STORAGE_KEY = 'bs.quietReading';
export const DEFAULT_QUIET_READING = true;

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

interface Point {
  x: number;
  y: number;
}

export interface QuietChromeOptions {
  /** Is the setting on? When off the bar never retracts. */
  enabled: boolean;
  /**
   * Id of the open book; `null` means no book. Hiding happens only while a book is
   * open and after that book's grace window has elapsed.
   */
  bookKey: string | null;
  /** Open panel/search/menu/note box/selection/help: the bar does not retract. */
  busy?: boolean;
  /** Toolbar: a `focusin` inside it wakes the bar, and it does not retract while focus is inside. */
  barRef?: RefObject<HTMLElement | null>;
  /**
   * Bottom progress strip. Its height sets the window's bottom edge wake zone:
   * when the cursor enters the top of the strip or the last `height`-sized slice of the window
   * the bars come back together and do not retract while the cursor is there.
   */
  footRef?: RefObject<HTMLElement | null>;
  /** Live conditions that are not in `busy` (such as a portaled menu). */
  isBusy?: () => boolean;
  /**
   * Reading scroll container. In continuous mode scrolling happens in this container; since the scroll event
   * does not bubble to the document, the downward direction is fed directly from here. It can also be given in
   * single-page mode: scrolling up wakes the bar but does not count as advancing
   * (`scrollEngages: false`).
   */
  scrollHostRef?: RefObject<HTMLElement | null> | null;
  /** Does the container's downward scroll count as "reading advance"? Default true. */
  scrollEngages?: boolean;
  /** When the container changes in the DOM the listener is rebound (view mode). */
  scrollHostKey?: unknown;
}

export interface QuietChromeApi {
  /** Has the bar retracted? Visibility is in CSS (`opacity`/`pointer-events`). */
  hidden: boolean;
  /** Is `prefers-reduced-motion` on? The CSS transition duration is 0. */
  reducedMotion: boolean;
  /** Manual wake-up (such as restoring focus from outside). */
  wake(): void;
  /** The user advanced a page: hiding eligibility + the timer restarts. */
  noteAdvance(): void;
}

/** Stored preference: only `'on'`/`'off'` is valid; a missing/corrupt value gives the default. */
export function readQuietReading(): boolean {
  if (typeof window === 'undefined') return DEFAULT_QUIET_READING;
  try {
    const stored = window.localStorage.getItem(QUIET_READING_STORAGE_KEY);
    if (stored === 'off') return false;
    if (stored === 'on') return true;
    return DEFAULT_QUIET_READING;
  } catch {
    return DEFAULT_QUIET_READING;
  }
}

/** Writes the preference; if storage is disabled it is silently swallowed (try/catch is mandatory). */
export function writeQuietReading(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(QUIET_READING_STORAGE_KEY, enabled ? 'on' : 'off');
  } catch {
    // Storage is disabled; the preference lives only in this session.
  }
}

/** Initial value: if `matchMedia` is missing (jsdom/surface without CSS) the motion restriction is ignored. */
function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

/** Reads the vertical position from the scroll event's target; `null` if unknown. */
function scrollTopOf(target: EventTarget | null): number | null {
  if (target instanceof Element) return target.scrollTop;
  if (target instanceof Document) {
    return target.scrollingElement?.scrollTop ?? target.documentElement.scrollTop;
  }
  return null;
}

export function useQuietChrome(options: QuietChromeOptions): QuietChromeApi {
  const [hidden, setHidden] = useState(false);
  const [reducedMotion, setReducedMotion] = useState<boolean>(prefersReducedMotion);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Book open time and last activity; the grace window is computed from these. */
  const openedAtRef = useRef(0);
  const lastActivityRef = useRef(0);
  /** Has the user scrolled down / advanced a page in this book? */
  const engagedRef = useRef(false);
  /** Is there focus inside the bar? If so it does not retract (no invisible focus trap). */
  const focusWithinRef = useRef(false);
  /** Last pointer point: the top edge and over-bar checks are measured from this. */
  const pointerRef = useRef<Point | null>(null);
  /** Last position per scroll target: the direction (down/up) is inferred from this. */
  const scrollTopsRef = useRef(new Map<EventTarget, number>());

  const clearTimer = useCallback((): void => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const barRect = useCallback((): DOMRect | null => {
    const bar = optionsRef.current.barRef?.current ?? null;
    return bar === null ? null : bar.getBoundingClientRect();
  }, []);

  const footRect = useCallback((): DOMRect | null => {
    const foot = optionsRef.current.footRef?.current ?? null;
    return foot === null ? null : foot.getBoundingClientRect();
  }, []);

  const pointOverBar = useCallback(
    (point: Point | null): boolean => {
      const rect = barRect();
      if (rect === null || point === null) return false;
      return (
        point.x >= rect.left &&
        point.x <= rect.right &&
        point.y >= rect.top &&
        point.y <= rect.bottom
      );
    },
    [barRect],
  );

  /**
   * Is the cursor in the bottom edge zone? The zone is as tall as the bottom progress
   * strip and is pinned to the bottom of the window; the strip itself is also covered
   * (because of the app frame the strip can sit a few pixels above the window's bottom).
   * Horizontally the whole window width applies.
   */
  const pointOverFoot = useCallback(
    (point: Point | null): boolean => {
      if (point === null) return false;
      const rect = footRect();
      const height = rect?.height ?? 0;
      if (!(height > 0)) return false;
      const bottom = typeof window === 'undefined' ? (rect?.bottom ?? 0) : window.innerHeight;
      const bandTop = Math.min(rect?.top ?? bottom, bottom - height);
      return point.y >= bandTop;
    },
    [footRect],
  );

  /** Is hiding eligible now? A book must be open, the user must have read, and the grace window must have elapsed. */
  const canHide = useCallback((): boolean => {
    const current = optionsRef.current;
    if (!current.enabled || current.bookKey === null || !engagedRef.current) return false;
    return Date.now() - openedAtRef.current >= QUIET_OPEN_GUARD_MS;
  }, []);

  /** Live conditions that block hiding (panel/menu/focus/cursor over the bar). */
  const isBlocked = useCallback((): boolean => {
    const current = optionsRef.current;
    return (
      current.busy === true ||
      focusWithinRef.current ||
      pointOverBar(pointerRef.current) ||
      pointOverFoot(pointerRef.current) ||
      current.isBusy?.() === true
    );
  }, [pointOverBar, pointOverFoot]);

  const hide = useCallback((): void => {
    timerRef.current = null;
    if (!canHide()) return;
    if (isBlocked()) {
      // Retried when the condition clears; a blocked state does not count as activity.
      timerRef.current = setTimeout(hide, QUIET_IDLE_MS);
      return;
    }
    setHidden(true);
  }, [canHide, isBlocked]);

  const scheduleHide = useCallback((): void => {
    clearTimer();
    const current = optionsRef.current;
    // The timer is set even if the grace window has not elapsed; the delay is moved to the end of the grace
    // by `guardWait` (the user does not wait).
    if (!current.enabled || current.bookKey === null || !engagedRef.current) return;
    const now = Date.now();
    const idleWait = Math.max(0, QUIET_IDLE_MS - (now - lastActivityRef.current));
    const guardWait = Math.max(0, QUIET_OPEN_GUARD_MS - (now - openedAtRef.current));
    timerRef.current = setTimeout(hide, Math.max(idleWait, guardWait));
  }, [clearTimer, hide]);

  const wake = useCallback((): void => {
    lastActivityRef.current = Date.now();
    setHidden(false);
    scheduleHide();
  }, [scheduleHide]);

  const noteAdvance = useCallback((): void => {
    engagedRef.current = true;
    wake();
  }, [wake]);

  // Motion restriction: makes the CSS `prefers-reduced-motion` rule testable.
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia(REDUCED_MOTION_QUERY);
    const update = (): void => setReducedMotion(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  // New book: the grace window and the "reading started" state are reset.
  useEffect(() => {
    const now = Date.now();
    openedAtRef.current = now;
    lastActivityRef.current = now;
    engagedRef.current = false;
    scrollTopsRef.current.clear();
    clearTimer();
    setHidden(false);
  }, [options.bookKey, clearTimer]);

  useEffect(() => {
    if (!options.enabled || options.bookKey === null) {
      clearTimer();
      setHidden(false);
      return;
    }

    const bar = optionsRef.current.barRef?.current ?? null;
    focusWithinRef.current =
      bar !== null &&
      document.activeElement instanceof Node &&
      bar.contains(document.activeElement);
    setHidden(false);
    wake();

    const onPointerMove = (event: PointerEvent): void => {
      const previous = pointerRef.current;
      const point = { x: event.clientX, y: event.clientY };
      pointerRef.current = point;
      const rect = barRect();
      // The top edge zone (bar height) wakes the bar without waiting for a threshold.
      if (rect !== null && point.y >= rect.top && point.y <= rect.bottom) {
        wake();
        return;
      }
      // The bottom edge zone (bottom progress bar height) wakes it the same way;
      // while the cursor stays there isBlocked prevents re-hiding.
      if (pointOverFoot(point)) {
        wake();
        return;
      }
      const moved =
        previous === null
          ? Number.POSITIVE_INFINITY
          : Math.hypot(point.x - previous.x, point.y - previous.y);
      if (moved < QUIET_POINTER_THRESHOLD_PX) return;
      wake();
    };
    const onPointerDown = (): void => wake();
    const onKeyDown = (): void => wake();
    const onTouchStart = (): void => wake();
    const onWheel = (): void => wake();
    const onFocusIn = (event: FocusEvent): void => {
      const barElement = optionsRef.current.barRef?.current ?? null;
      const target = event.target;
      focusWithinRef.current =
        barElement !== null && target instanceof Node && barElement.contains(target);
      wake();
    };
    /** When focus leaves the bar the timer runs again (`blur()` does not produce focusin). */
    const onFocusOut = (event: FocusEvent): void => {
      const barElement = optionsRef.current.barRef?.current ?? null;
      const next = event.relatedTarget;
      if (barElement !== null && next instanceof Node && barElement.contains(next)) return;
      if (!focusWithinRef.current) return;
      focusWithinRef.current = false;
      wake();
    };
    /**
     * Scroll direction: increase = down (reading advance), decrease = up (bring
     * back). The listener is bound directly to the reading container; in continuous mode the scroll
     * event does not bubble to the document, so a window listener is not enough.
     */
    const onScroll = (event: Event): void => {
      const target = event.target;
      if (target === null) return;
      const top = scrollTopOf(target);
      if (top === null) return;
      const previous = scrollTopsRef.current.get(target);
      scrollTopsRef.current.set(target, top);
      if (
        optionsRef.current.scrollEngages !== false &&
        (previous === undefined ? top > 0 : top > previous + 0.5)
      ) {
        engagedRef.current = true;
      }
      wake();
    };
    const scrollHost = optionsRef.current.scrollHostRef?.current ?? null;
    if (scrollHost !== null) {
      // The opening position (resume) does not count as "scrolling down": a baseline is taken so the
      // direction of the first event is read from real user movement.
      scrollTopsRef.current.set(scrollHost, scrollHost.scrollTop);
      scrollHost.addEventListener('scroll', onScroll, { passive: true });
    }

    document.addEventListener('pointermove', onPointerMove, { passive: true });
    document.addEventListener('pointerdown', onPointerDown, { passive: true });
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('touchstart', onTouchStart, { passive: true });
    document.addEventListener('wheel', onWheel, { passive: true });
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('focusout', onFocusOut, true);
    return () => {
      document.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('touchstart', onTouchStart);
      document.removeEventListener('wheel', onWheel);
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('focusout', onFocusOut, true);
      scrollHost?.removeEventListener('scroll', onScroll);
      clearTimer();
    };
  }, [
    options.enabled,
    options.bookKey,
    options.busy,
    options.scrollHostKey,
    barRect,
    pointOverFoot,
    clearTimer,
    wake,
  ]);

  return { hidden, reducedMotion, wake, noteAdvance };
}
