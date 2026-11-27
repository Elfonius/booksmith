// @vitest-environment jsdom
import { render, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { EVENTS, type EventName, type Ipc } from '../ipc';
import { registerFlush } from '../screens/activeFlush';
import { fakeIpc } from '../test/render';
import { CloseFlushBridge } from './CloseFlushBridge';

/** A fake Ipc that holds the `on` event; tests trigger the event by hand. */
function ipcWithEvents(closeReady: () => Promise<null>): {
  ipc: Ipc;
  emit: (event: EventName) => void;
  closeReadyCalls: () => number;
} {
  let calls = 0;
  const base = fakeIpc({
    close_ready: async () => {
      calls += 1;
      return closeReady();
    },
  });
  const listeners = new Map<EventName, Array<(payload: unknown) => void>>();
  const ipc: Ipc = {
    ...base,
    async on(event, cb) {
      listeners.set(event, [...(listeners.get(event) ?? []), cb]);
      return () => {
        listeners.set(
          event,
          (listeners.get(event) ?? []).filter((candidate) => candidate !== cb),
        );
      };
    },
  };
  return {
    ipc,
    emit: (event) => {
      for (const cb of listeners.get(event) ?? []) cb(null);
    },
    closeReadyCalls: () => calls,
  };
}

/** Draws the component and waits one turn for the `on` subscription to register. */
async function mount(ipc: Ipc): Promise<void> {
  render(<CloseFlushBridge ipc={ipc} />);
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('CloseFlushBridge (A13)', () => {
  it('okuyucu yokken kapanış olayında hemen close_ready gönderir', async () => {
    const { ipc, emit, closeReadyCalls } = ipcWithEvents(async () => null);
    await mount(ipc);
    emit(EVENTS.flushBeforeClose);
    await waitFor(() => {
      expect(closeReadyCalls()).toBe(1);
    });
  });

  it('kayıtlı saver bitmeden close_ready göndermez, bitince gönderir', async () => {
    const { ipc, emit, closeReadyCalls } = ipcWithEvents(async () => null);
    let finish: () => void = () => undefined;
    const off = registerFlush(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    await mount(ipc);
    emit(EVENTS.flushBeforeClose);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(closeReadyCalls(), 'saver bitmeden pencere kapanmamalı').toBe(0);
    finish();
    await waitFor(() => {
      expect(closeReadyCalls()).toBe(1);
    });
    off();
  });

  it('boşaltma hata verse de close_ready yine gönderilir', async () => {
    const { ipc, emit, closeReadyCalls } = ipcWithEvents(async () => null);
    const off = registerFlush(() => Promise.reject(new Error('disk full')));
    await mount(ipc);
    emit(EVENTS.flushBeforeClose);
    await waitFor(() => {
      expect(closeReadyCalls()).toBe(1);
    });
    off();
  });

  it('close_ready reddedilirse yakalanır (işlenmemiş ret yok)', async () => {
    const { ipc, emit, closeReadyCalls } = ipcWithEvents(() =>
      Promise.reject({ code: 'internal', message: 'x' }),
    );
    await mount(ipc);
    emit(EVENTS.flushBeforeClose);
    await waitFor(() => {
      expect(closeReadyCalls()).toBe(1);
    });
  });
});
