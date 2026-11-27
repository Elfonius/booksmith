// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { createPageQueue } from './pageQueue';
import { createPageFlow, type PageFlowEffects } from './readerPageFlow';

interface Probe {
  effects: PageFlowEffects;
  log: string[];
  pending: { value: boolean };
}

function probe(): Probe {
  const log: string[] = [];
  const pending = { value: false };
  return {
    log,
    pending,
    effects: {
      recordShown: (page) => log.push(`record:${page}`),
      clearErrors: () => log.push('clear'),
      showBookError: () => log.push('book-error'),
      showPageError: (_error, page) => log.push(`page-error:${page}`),
      rewindRequested: (page) => log.push(`rewind:${page}`),
      hasPendingRequest: () => pending.value,
    },
  };
}

describe('createPageFlow', () => {
  it('page_error_clears_on_next_success', () => {
    const { effects, log } = probe();
    const flow = createPageFlow(effects);

    flow.onShown(6);
    flow.onFailure(new Error('boom'), 7);
    flow.onShown(8);

    expect(log).toEqual(['clear', 'record:6', 'rewind:6', 'page-error:7', 'clear', 'record:8']);
  });

  it('records progress for the shown page before anything else slow can fail', () => {
    const { effects, log } = probe();
    createPageFlow(effects).onShown(3);
    expect(log).toEqual(['clear', 'record:3']);
  });

  it('first page failure is a book-level error and rewinds nothing', () => {
    const { effects, log } = probe();
    const flow = createPageFlow(effects);
    flow.onFailure(new Error('invalid'), 1);
    expect(log).toEqual(['book-error']);
    expect(flow.shownPage()).toBeNull();
  });

  it('keeps the newer pending request instead of rewinding to the shown page', () => {
    const { effects, log, pending } = probe();
    const flow = createPageFlow(effects);
    flow.onShown(6);
    pending.value = true;
    flow.onFailure(new Error('boom'), 7);
    expect(log).toEqual(['clear', 'record:6', 'page-error:7']);
  });

  it('works end to end with the queue: failure then retry of the same page', async () => {
    const { effects, log } = probe();
    const flow = createPageFlow(effects);
    let fail = true;
    const queue = createPageQueue(
      async (page) => {
        if (page === 2 && fail) throw new Error('boom');
        flow.onShown(page);
      },
      { onError: (error, page) => flow.onFailure(error, page) },
    );
    queue.request(1);
    await queue.idle();
    queue.request(2);
    await queue.idle();
    fail = false;
    queue.request(2);
    await queue.idle();

    expect(log).toEqual(['clear', 'record:1', 'rewind:1', 'page-error:2', 'clear', 'record:2']);
  });
});
