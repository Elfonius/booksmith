// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createProgressSaver, recordRenderedPage } from './progressSaver';

const DELAY = 500;

describe('createProgressSaver', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('pending_progress_flushes_on_unmount', async () => {
    const save = vi.fn<(page: number) => Promise<void>>(async () => undefined);
    const saver = createProgressSaver(save, DELAY);

    saver.schedule(87);
    await saver.dispose();

    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(87);

    // The timer no longer fires: the same page is not written a second time.
    await vi.advanceTimersByTimeAsync(DELAY * 4);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('schedule_coalesces', async () => {
    const save = vi.fn<(page: number) => Promise<void>>(async () => undefined);
    const saver = createProgressSaver(save, DELAY);

    saver.schedule(1);
    saver.schedule(2);
    saver.schedule(3);

    await vi.advanceTimersByTimeAsync(DELAY - 1);
    expect(save).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(3);
  });

  it('schedule_after_dispose_is_ignored', async () => {
    const save = vi.fn<(page: number) => Promise<void>>(async () => undefined);
    const saver = createProgressSaver(save, DELAY);

    await saver.dispose();
    saver.schedule(9);
    await vi.advanceTimersByTimeAsync(DELAY * 4);
    await saver.flush();

    expect(save).not.toHaveBeenCalled();
  });

  it('save_failure_reaches_flush_and_saver_keeps_working', async () => {
    const save = vi
      .fn<(page: number) => Promise<void>>()
      .mockRejectedValueOnce(new Error('disk busy'))
      .mockResolvedValue(undefined);
    const saver = createProgressSaver(save, DELAY);

    saver.schedule(4);
    await expect(saver.flush()).rejects.toThrow('disk busy');

    // An error does not close the saver: the next scheduling tries to write again.
    saver.schedule(5);
    await vi.advanceTimersByTimeAsync(DELAY);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith(5);
  });

  it('timer_save_failure_does_not_escape_as_unhandled', async () => {
    const save = vi.fn<(page: number) => Promise<void>>(async () => {
      throw new Error('disk busy');
    });
    const saver = createProgressSaver(save, DELAY);

    saver.schedule(4);
    await vi.advanceTimersByTimeAsync(DELAY);

    // An error from the timer is not tied to a pending call; flush
    // does not reject because there is no pending work.
    await expect(saver.flush()).resolves.toBeUndefined();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('carries_the_page_ratio_for_continuous_mode', async () => {
    const save = vi.fn<(page: number, ratio?: number) => Promise<void>>(async () => undefined);
    const saver = createProgressSaver(save, DELAY);

    saver.schedule(12, 0.5);
    await vi.advanceTimersByTimeAsync(DELAY);

    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(12, 0.5);
  });

  it('first_render_is_saved', async () => {
    const save = vi.fn<(page: number) => Promise<void>>(async () => undefined);
    const saver = createProgressSaver(save, DELAY);

    // When Reader draws the first page it calls this helper (since PDF.js does not
    // run in jsdom, this wiring is tested rather than Reader itself).
    recordRenderedPage(saver, 1);

    await vi.advanceTimersByTimeAsync(DELAY);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(1);
  });
});
