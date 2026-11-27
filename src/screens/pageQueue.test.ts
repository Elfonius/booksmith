// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { createPageQueue } from './pageQueue';

interface Deferred {
  page: number;
  signal: AbortSignal;
  resolve(): void;
  reject(error: unknown): void;
}

/** A manually completed render: falls into the `calls` array in order. */
function manualRender(): {
  render: (page: number, signal: AbortSignal) => Promise<void>;
  calls: Deferred[];
} {
  const calls: Deferred[] = [];
  const render = (page: number, signal: AbortSignal): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      calls.push({ page, signal, resolve, reject });
    });
  return { render, calls };
}

async function tick(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe('createPageQueue', () => {
  it('held_key_renders_latest_page_once', async () => {
    const { render, calls } = manualRender();
    const rendered: number[] = [];
    const queue = createPageQueue(render, { onRendered: (page) => rendered.push(page) });

    // While page 1 is drawn the arrow key is held: 2, 3, 4, 5 are requested.
    queue.request(1);
    queue.request(2);
    queue.request(3);
    queue.request(4);
    queue.request(5);
    expect(calls.map((call) => call.page)).toEqual([1]);

    calls[0]?.resolve();
    await tick();
    // Intermediate pages were skipped: only the last requested is drawn.
    expect(calls.map((call) => call.page)).toEqual([1, 5]);

    calls[1]?.resolve();
    await queue.idle();
    expect(calls.map((call) => call.page)).toEqual([1, 5]);
    // The saver sees only pages actually drawn (no intermediate pages).
    expect(rendered).toEqual([1, 5]);
  });

  it('keeps draining after a failed render and reports it once', async () => {
    const attempts: number[] = [];
    const errors: Array<[string, number]> = [];
    const rendered: number[] = [];
    const queue = createPageQueue(
      async (page) => {
        attempts.push(page);
        if (page === 7) throw new Error('render-failed');
      },
      {
        onError: (error, page) =>
          errors.push([error instanceof Error ? error.message : 'unknown', page]),
        onRendered: (page) => rendered.push(page),
      },
    );

    queue.request(6);
    await queue.idle();
    queue.request(7);
    await queue.idle();
    queue.request(8);
    await queue.idle();

    expect(attempts).toEqual([6, 7, 8]);
    expect(errors).toEqual([['render-failed', 7]]);
    expect(rendered).toEqual([6, 8]);
  });

  it('retries the same page after a failed render', async () => {
    let fail = true;
    const render = vi.fn(async () => {
      if (fail) throw new Error('boom');
    });
    const onRendered = vi.fn();
    const queue = createPageQueue(render, { onError: () => undefined, onRendered });

    queue.request(3);
    await queue.idle();
    fail = false;
    queue.request(3);
    await queue.idle();

    expect(render).toHaveBeenCalledTimes(2);
    expect(onRendered).toHaveBeenCalledWith(3);
  });

  it('does not redraw the page that is already shown', async () => {
    const render = vi.fn(async () => undefined);
    const queue = createPageQueue(render);

    queue.request(4);
    await queue.idle();
    queue.request(4);
    await queue.idle();

    expect(render).toHaveBeenCalledTimes(1);
  });

  it('does not redraw when the key returns to the page being shown', async () => {
    const { render, calls } = manualRender();
    const rendered: number[] = [];
    const queue = createPageQueue(render, { onRendered: (page) => rendered.push(page) });

    queue.request(1);
    queue.request(2);
    queue.request(1);
    calls[0]?.resolve();
    await queue.idle();

    // The last requested page is already the 1 on screen: a second draw is not needed.
    expect(calls.map((call) => call.page)).toEqual([1]);
    expect(rendered).toEqual([1]);
  });

  it('dispose aborts the running render and drops the pending request', async () => {
    const { render, calls } = manualRender();
    const onRendered = vi.fn();
    const onError = vi.fn();
    const queue = createPageQueue(render, { onRendered, onError });

    queue.request(1);
    queue.request(2);
    queue.dispose();
    expect(calls[0]?.signal.aborted).toBe(true);

    calls[0]?.reject(new DOMException('aborted', 'AbortError'));
    await queue.idle();
    queue.request(9);

    expect(calls.map((call) => call.page)).toEqual([1]);
    expect(onRendered).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it('hasPending reports a request that waits behind the running render', async () => {
    const { render, calls } = manualRender();
    const queue = createPageQueue(render);
    expect(queue.hasPending()).toBe(false);
    queue.request(1);
    expect(queue.hasPending()).toBe(false);
    queue.request(2);
    expect(queue.hasPending()).toBe(true);
    calls[0]?.resolve();
    await tick();
    expect(queue.hasPending()).toBe(false);
    calls[1]?.resolve();
    await queue.idle();
  });

  it('idle resolves immediately when nothing is queued', async () => {
    const queue = createPageQueue(async () => undefined);
    await expect(queue.idle()).resolves.toBeUndefined();
  });

  it('invalidate_lets_the_same_page_render_again_after_a_surface_change', async () => {
    const rendered: number[] = [];
    const queue = createPageQueue(async (page) => void rendered.push(page));
    queue.request(2);
    await queue.idle();
    queue.request(2);
    await queue.idle();
    expect(rendered).toEqual([2]);
    queue.invalidate();
    queue.request(2);
    await queue.idle();
    expect(rendered).toEqual([2, 2]);
  });
});
