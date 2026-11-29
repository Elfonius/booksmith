// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  HEAP_SAMPLE_MS,
  MAX_LINES,
  SAMPLING_WINDOW_MS,
  startComicDiagnostics,
} from './diagnostics';

function fakeIpc() {
  const calls: Array<{ cmd: string; args: unknown }> = [];
  const call = vi.fn((cmd: string, args?: unknown) => {
    calls.push({ cmd, args });
    return Promise.resolve(null);
  });
  return { ipc: { call } as never, calls };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('startComicDiagnostics', () => {
  it('marks the reader session, samples the heap for 60 s and clears the marker on stop', () => {
    const { ipc, calls } = fakeIpc();
    const diag = startComicDiagnostics(ipc);
    expect(calls[0]).toEqual({ cmd: 'diag_reader_session', args: { active: true } });
    vi.advanceTimersByTime(HEAP_SAMPLE_MS * 3);
    const heapLines = calls.filter((c) => c.cmd === 'diag_log');
    expect(heapLines.length).toBe(4); // open + 3 samples
    diag.stop();
    expect(calls.at(-1)).toEqual({ cmd: 'diag_reader_session', args: { active: false } });
    const before = calls.length;
    vi.advanceTimersByTime(SAMPLING_WINDOW_MS);
    expect(calls.length).toBe(before);
  });

  it('logs page metrics without paths and never exceeds the line cap', () => {
    const { ipc, calls } = fakeIpc();
    const diag = startComicDiagnostics(ipc);
    for (let page = 1; page <= MAX_LINES * 2; page += 1) {
      diag.onPageMetrics({ page, bytes: 2_000_000, width: 3000, height: 4500, decodeMs: 40 });
    }
    const lines = calls.filter((c) => c.cmd === 'diag_log');
    expect(lines.length).toBe(MAX_LINES);
    const text = JSON.stringify(lines[1]?.args);
    expect(text).toContain('page 1 bytes=2000000 decoded=3000x4500 decode=40ms');
    diag.stop();
  });

  it('stops sampling after the 60 s window', () => {
    const { ipc, calls } = fakeIpc();
    startComicDiagnostics(ipc);
    vi.advanceTimersByTime(SAMPLING_WINDOW_MS + HEAP_SAMPLE_MS * 4);
    expect(calls.filter((c) => c.cmd === 'diag_log').length).toBeLessThanOrEqual(
      SAMPLING_WINDOW_MS / HEAP_SAMPLE_MS + 2,
    );
  });
});
