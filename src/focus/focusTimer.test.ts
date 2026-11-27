import { describe, expect, it, vi } from 'vitest';

import { createFocusTimer, type FocusClock, type FocusState } from './focusTimer';

const MIN = 60_000;
const TICK = 1_000;

// Fake clock: time advances only with `advance`/`jump`. Registered timers
// fire only at whole-second boundaries; `advance` does not have to end on a boundary
// (unaligned tick progress). `fireTimers` forces firing.
function fakeClock() {
  let t = 0;
  let nextId = 1;
  const timers = new Map<number, () => void>();
  const clock: FocusClock & {
    advance(ms: number): void;
    jump(ms: number): void;
    fireTimers(): void;
    activeTimers(): number;
  } = {
    now: () => t,
    setInterval(fn) {
      const id = nextId++;
      timers.set(id, fn);
      return id;
    },
    clearInterval(id) {
      timers.delete(id);
    },
    advance(ms) {
      const target = t + ms;
      for (;;) {
        const boundary = (Math.floor(t / TICK) + 1) * TICK;
        if (boundary > target) break;
        t = boundary;
        for (const fn of [...timers.values()]) fn();
      }
      t = target;
    },
    // Clock jump: time advances without timers firing (sleep/clock change).
    jump(ms) {
      t += ms;
    },
    fireTimers() {
      for (const fn of [...timers.values()]) fn();
    },
    activeTimers: () => timers.size,
  };
  return clock;
}

const IDLE: FocusState = { phase: 'idle', remainingMs: null, elapsedMs: 0, pages: 0, notes: 0 };

describe('focusTimer', () => {
  it('countdown_reaches_done_after_preset', () => {
    const clock = fakeClock();
    const timer = createFocusTimer(clock);
    timer.start(15);
    clock.advance(15 * MIN - 1);
    clock.fireTimers();
    expect(timer.state.phase).toBe('running');
    expect(timer.state.remainingMs).toBe(1);
    clock.advance(1);
    expect(timer.state.phase).toBe('done');
    expect(timer.state.remainingMs).toBe(0);
    expect(clock.activeTimers()).toBe(0);
  });

  it('open_ended_counts_up', () => {
    const clock = fakeClock();
    const timer = createFocusTimer(clock);
    timer.start('open');
    clock.advance(90_000);
    expect(timer.state.phase).toBe('running');
    expect(timer.state.remainingMs).toBeNull();
    expect(timer.state.elapsedMs).toBe(90_000);
  });

  it('pause_resume_preserves_remaining', () => {
    const clock = fakeClock();
    const timer = createFocusTimer(clock);
    timer.start(25);
    clock.advance(5 * MIN);
    timer.pause();
    expect(timer.state.phase).toBe('paused');
    clock.advance(10 * MIN);
    expect(timer.state.remainingMs).toBe(20 * MIN);
    timer.resume();
    clock.advance(1 * MIN);
    expect(timer.state.phase).toBe('running');
    expect(timer.state.remainingMs).toBe(19 * MIN);
  });

  it('cancel_resets_to_idle', () => {
    const clock = fakeClock();
    const timer = createFocusTimer(clock);
    timer.start(15);
    timer.notePageTurn(1);
    timer.noteAnnotation();
    clock.advance(TICK);
    expect(timer.state.phase).toBe('running');
    expect(timer.state.pages).toBe(1);
    expect(timer.state.notes).toBe(1);
    timer.cancel();
    expect(timer.state).toEqual(IDLE);
    expect(clock.activeTimers()).toBe(0);
  });

  it('done_reports_pages_and_notes', () => {
    const clock = fakeClock();
    const timer = createFocusTimer(clock);
    timer.start(15);
    timer.notePageTurn(1);
    timer.notePageTurn(2);
    timer.notePageTurn(3);
    timer.noteAnnotation();
    timer.noteAnnotation();
    clock.advance(15 * MIN);
    expect(timer.state.phase).toBe('done');
    expect(timer.state.pages).toBe(3);
    expect(timer.state.notes).toBe(2);
    expect(timer.state.elapsedMs).toBe(15 * MIN);
  });

  it('timer_survives_clock_jump_by_using_elapsed_not_ticks', () => {
    const clock = fakeClock();
    const timer = createFocusTimer(clock);
    timer.start(15);
    clock.advance(1 * MIN);
    // The clock jumps 10 min; duration is computed from the clock, not the tick count. A single
    // tick (after the jump) is enough: the counter recovers from its own clock.
    clock.jump(10 * MIN);
    clock.fireTimers();
    expect(timer.state.elapsedMs).toBe(11 * MIN);
    expect(timer.state.remainingMs).toBe(4 * MIN);
    expect(timer.state.phase).toBe('running');
    clock.jump(5 * MIN);
    clock.fireTimers();
    expect(timer.state.phase).toBe('done');
    expect(timer.state.remainingMs).toBe(0);
  });

  it('subscribe_unsubscribe', () => {
    const clock = fakeClock();
    const timer = createFocusTimer(clock);
    const seen: FocusState[] = [];
    const unsubscribe = timer.subscribe((s) => seen.push(s));
    timer.start(15);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen[seen.length - 1]?.phase).toBe('running');
    const before = seen.length;
    unsubscribe();
    timer.notePageTurn(1);
    clock.advance(TICK);
    expect(seen.length).toBe(before);
  });

  it('start_while_running_is_ignored', () => {
    const clock = fakeClock();
    const timer = createFocusTimer(clock);
    timer.start(15);
    clock.advance(2 * MIN);
    timer.start(45);
    expect(timer.state.remainingMs).toBe(13 * MIN);
  });

  it('backward_clock_jump_does_not_refund_time', () => {
    const clock = fakeClock();
    const timer = createFocusTimer(clock);
    timer.start(15);
    clock.advance(5 * MIN);
    clock.jump(-3 * MIN);
    clock.advance(TICK);
    expect(timer.state.elapsedMs).toBeGreaterThanOrEqual(5 * MIN);
    expect(timer.state.remainingMs).toBeLessThanOrEqual(10 * MIN);
  });

  it('pages_counts_distinct_pages', () => {
    const clock = fakeClock();
    const timer = createFocusTimer(clock);
    timer.start(15);
    timer.notePageTurn(4);
    timer.notePageTurn(5);
    timer.notePageTurn(4);
    timer.notePageTurn(5);
    timer.notePageTurn(6);
    expect(timer.state.pages).toBe(3);
    timer.pause();
    timer.notePageTurn(7);
    expect(timer.state.pages).toBe(4);
  });

  it('finish_open_ended_reports_summary', () => {
    const clock = fakeClock();
    const timer = createFocusTimer(clock);
    timer.start('open');
    timer.notePageTurn(1);
    timer.notePageTurn(2);
    timer.noteAnnotation();
    clock.advance(3 * MIN);
    timer.finish();
    expect(timer.state.phase).toBe('done');
    expect(timer.state.remainingMs).toBeNull();
    expect(timer.state.elapsedMs).toBe(3 * MIN);
    expect(timer.state.pages).toBe(2);
    expect(timer.state.notes).toBe(1);
    expect(clock.activeTimers()).toBe(0);
    timer.notePageTurn(3);
    expect(timer.state.pages).toBe(2);
  });

  it('finish_countdown_early_reports_elapsed', () => {
    const clock = fakeClock();
    const timer = createFocusTimer(clock);
    timer.start(25);
    clock.advance(7 * MIN);
    timer.pause();
    clock.advance(4 * MIN);
    timer.finish();
    expect(timer.state.phase).toBe('done');
    expect(timer.state.elapsedMs).toBe(7 * MIN);
    expect(timer.state.remainingMs).toBe(0);
    expect(clock.activeTimers()).toBe(0);
  });

  it('pause_at_non_tick_aligned_time_keeps_elapsed', () => {
    const clock = fakeClock();
    const timer = createFocusTimer(clock);
    timer.start(15);
    clock.advance(5 * MIN + 400);
    timer.pause();
    expect(timer.state.phase).toBe('paused');
    expect(timer.state.elapsedMs).toBe(5 * MIN + 400);
    expect(timer.state.remainingMs).toBe(10 * MIN - 400);
  });

  it('finish_at_non_tick_aligned_time_keeps_elapsed', () => {
    const clock = fakeClock();
    const timer = createFocusTimer(clock);
    timer.start(15);
    clock.advance(3 * MIN + 250);
    timer.finish();
    expect(timer.state.phase).toBe('done');
    expect(timer.state.elapsedMs).toBe(3 * MIN + 250);
  });

  it('state_is_pure_and_cached', () => {
    const clock = fakeClock();
    const timer = createFocusTimer(clock);
    const subscriber = vi.fn();
    timer.subscribe(subscriber);
    timer.start(15);
    const reading = timer.state;
    expect(timer.state).toBe(reading);
    // The clock jumps but there is no tick: reading does not observe, the same object is returned, the subscriber is not called.
    clock.jump(20 * MIN);
    subscriber.mockClear();
    expect(timer.state).toBe(reading);
    expect(timer.state.phase).toBe('running');
    expect(subscriber).not.toHaveBeenCalled();
    clock.fireTimers();
    expect(timer.state).not.toBe(reading);
    expect(timer.state.phase).toBe('done');
    expect(subscriber).toHaveBeenCalledTimes(1);
  });

  it('state_identity_changes_only_on_real_change', () => {
    const clock = fakeClock();
    const timer = createFocusTimer(clock);
    timer.start(15);
    timer.notePageTurn(1);
    const afterPage = timer.state;
    timer.notePageTurn(1);
    expect(timer.state).toBe(afterPage);
    timer.notePageTurn(2);
    expect(timer.state).not.toBe(afterPage);
  });

  it('each_transition_notifies_subscribers', () => {
    const clock = fakeClock();
    const timer = createFocusTimer(clock);
    const phases: FocusState['phase'][] = [];
    timer.subscribe((s) => phases.push(s.phase));
    timer.start(15);
    expect(phases).toEqual(['running']);
    timer.pause();
    expect(phases).toEqual(['running', 'paused']);
    timer.resume();
    expect(phases).toEqual(['running', 'paused', 'running']);
    clock.advance(15 * MIN);
    expect(phases.at(-1)).toBe('done');
    timer.start('open');
    expect(phases.at(-1)).toBe('running');
    timer.cancel();
    expect(phases.at(-1)).toBe('idle');
    timer.start('open');
    timer.finish();
    expect(phases.at(-1)).toBe('done');
  });

  it('same_fn_subscribed_twice_is_independent', () => {
    const clock = fakeClock();
    const timer = createFocusTimer(clock);
    const fn = vi.fn();
    const first = timer.subscribe(fn);
    timer.subscribe(fn);
    timer.start(15);
    expect(fn).toHaveBeenCalledTimes(2);
    first();
    fn.mockClear();
    timer.notePageTurn(1);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('throwing_subscriber_does_not_block_others', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const clock = fakeClock();
      const timer = createFocusTimer(clock);
      timer.subscribe(() => {
        throw new Error('boom');
      });
      const good = vi.fn();
      timer.subscribe(good);
      expect(() => timer.start(15)).not.toThrow();
      expect(good).toHaveBeenCalledTimes(1);
      expect(() => clock.advance(TICK)).not.toThrow();
      expect(good).toHaveBeenCalledTimes(2);
      expect(errorSpy).toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('notes_and_pages_ignored_when_idle', () => {
    const clock = fakeClock();
    const timer = createFocusTimer(clock);
    timer.notePageTurn(1);
    timer.noteAnnotation();
    expect(timer.state).toEqual(IDLE);
  });
});
