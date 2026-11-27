// @vitest-environment jsdom

/**
 * Reading-session hook: start, heartbeat only when active, no counting while idle,
 * finishing on close and error swallowing. Timers are fake.
 */

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ReadingSessionSummary } from '../../ipc';
import { fakeIpc, type FakeIpc } from '../../test/render';
import { useReadingSession } from './useReadingSession';

const START = new Date('2026-11-10T10:00:00Z');

interface Counts {
  sessionId: string;
  durationSeconds: number;
  pagesRead: number;
  endLocatorJson: string | null;
}

function session(over: Partial<ReadingSessionSummary> = {}): ReadingSessionSummary {
  return {
    id: 's1',
    book_id: 'b1',
    started_at: START.toISOString(),
    ended_at: null,
    duration_seconds: 0,
    pages_read: 0,
    ...over,
  };
}

function mount(ipc: FakeIpc) {
  return renderHook(
    ({ bookId, page }: { bookId: string | null; page: number }) =>
      useReadingSession(ipc, bookId, page),
    { initialProps: { bookId: 'b1', page: 1 } },
  );
}

/** Advances the fake timers and drains IPC microtasks. */
async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe('useReadingSession', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts_once_when_the_book_opens_and_not_on_page_change', async () => {
    const ipc = fakeIpc({
      session_start: async () => session(),
      session_heartbeat: async () => null,
      session_finish: async () => null,
    });
    const { rerender } = mount(ipc);

    await act(async () => {
      await Promise.resolve();
    });
    expect(ipc.calls.session_start).toBe(1);

    rerender({ bookId: 'b1', page: 2 });
    await act(async () => {
      await Promise.resolve();
    });
    expect(ipc.calls.session_start).toBe(1);
  });

  it('heartbeats_only_while_active_and_carries_the_current_page', async () => {
    const beats: Counts[] = [];
    const ipc = fakeIpc({
      session_start: async () => session(),
      session_heartbeat: async (args) => {
        beats.push(args);
        return null;
      },
      session_finish: async () => null,
    });
    const { rerender } = mount(ipc);
    await act(async () => {
      await Promise.resolve();
    });

    rerender({ bookId: 'b1', page: 3 });
    await advance(30_000);

    expect(beats).toHaveLength(1);
    expect(beats[0]).toMatchObject({ sessionId: 's1', durationSeconds: 30, pagesRead: 2 });
    expect(JSON.parse(beats[0]?.endLocatorJson ?? '{}')).toMatchObject({ v: 1, page: 3 });
  });

  it('does_not_count_idle_time', async () => {
    const finishes: Counts[] = [];
    const ipc = fakeIpc({
      session_start: async () => session(),
      session_heartbeat: async () => null,
      session_finish: async (args) => {
        finishes.push(args);
        return null;
      },
    });
    const { unmount } = mount(ipc);
    await act(async () => {
      await Promise.resolve();
    });

    // The first 60 s is the activity window; after that the heartbeat and duration stop.
    await advance(90_000);
    const beatsBeforeIdle = ipc.calls.session_heartbeat;
    expect(beatsBeforeIdle).toBe(2);
    await advance(30_000);
    expect(ipc.calls.session_heartbeat).toBe(beatsBeforeIdle);

    unmount();
    await act(async () => {
      await Promise.resolve();
    });
    expect(finishes).toHaveLength(1);
    expect(finishes[0]?.durationSeconds).toBe(60);
  });

  it('finishes_on_unmount_and_does_not_write_again', async () => {
    const ipc = fakeIpc({
      session_start: async () => session(),
      session_heartbeat: async () => null,
      session_finish: async () => null,
    });
    const { unmount } = mount(ipc);
    await act(async () => {
      await Promise.resolve();
    });
    await advance(30_000);

    unmount();
    await act(async () => {
      await Promise.resolve();
    });
    expect(ipc.calls.session_finish).toBe(1);

    await advance(30_000);
    expect(ipc.calls.session_heartbeat).toBe(1);
    expect(ipc.calls.session_finish).toBe(1);
  });

  it('finishes_when_the_tab_is_hidden', async () => {
    const ipc = fakeIpc({
      session_start: async () => session(),
      session_heartbeat: async () => null,
      session_finish: async () => null,
    });
    mount(ipc);
    await act(async () => {
      await Promise.resolve();
    });

    const original = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(ipc.calls.session_finish).toBe(1);

    // When the tab returns a new session opens; time spent while hidden is not written.
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });
    document.dispatchEvent(new Event('visibilitychange'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(ipc.calls.session_start).toBe(2);

    if (original === undefined) {
      delete (document as { visibilityState?: string }).visibilityState;
    } else {
      Object.defineProperty(document, 'visibilityState', original);
    }
  });

  it('swallows_heartbeat_and_finish_errors', async () => {
    const ipc = fakeIpc({
      session_start: async () => session(),
      session_heartbeat: async () => {
        throw new Error('db busy');
      },
      session_finish: async () => {
        throw new Error('db busy');
      },
    });
    const { unmount } = mount(ipc);
    await act(async () => {
      await Promise.resolve();
    });
    await advance(30_000);

    unmount();
    await act(async () => {
      await Promise.resolve();
    });
    // The error was swallowed: calls were made, no unhandled rejection occurred in the test.
    expect(ipc.calls.session_start).toBe(1);
    expect(ipc.calls.session_heartbeat).toBe(1);
    expect(ipc.calls.session_finish).toBe(1);
  });
});
