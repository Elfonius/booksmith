/**
 * Window-close bridge: Rust stops the main window from closing and emits
 * `bs://flush-before-close`; here the pending progress is written and
 * `close_ready` tells Rust "you may close". If the reader is not open the registry
 * is empty and the reply goes immediately. Even if the write errors `close_ready` is sent:
 * the user is not locked into a window that will not close (Rust also closes after 1500 ms).
 */

import { useEffect, type ReactNode } from 'react';

import { EVENTS, type Ipc } from '../ipc';
import { flushAll } from '../screens/activeFlush';

export function CloseFlushBridge({ ipc }: { ipc: Ipc }): ReactNode {
  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | null = null;

    const onClose = async (): Promise<void> => {
      try {
        await flushAll();
      } catch {
        // The window is closing; there is no surface to show. The reader already writes its own
        // `saveProgress` error to `data-bs-error`. Closing
        // must continue anyway.
      } finally {
        try {
          await ipc.call('close_ready');
        } catch {
          // The Rust side closes again after 1500 ms.
        }
      }
    };

    void ipc
      .on(EVENTS.flushBeforeClose, () => {
        void onClose();
      })
      .then((stop) => {
        if (active) unsubscribe = stop;
        else stop();
      })
      .catch(() => {
        // No event bridge (browser preview): nothing blocks closing either.
      });

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [ipc]);

  return null;
}
