/**
 * Helpers for component tests.
 *
 * Ipc distribution: product code passes Ipc to components via the `ipc` prop (App.tsx →
 * Library.tsx); context is not used. `renderWithIpc` follows the same path: it sets the root
 * element's `ipc` prop. For notifications (`useToast`) the root is wrapped in `ToastProvider`
 * as in the product shell.
 *
 * This module uses `@testing-library/react`; a test file must be opened with the `// @vitest-environment
 * jsdom` comment. Vitest `globals` is off, so cleanup after every
 * render is registered here with an `afterEach`.
 */

import { cleanup, render, type RenderResult } from '@testing-library/react';
import { afterEach } from 'vitest';
import { cloneElement, type ReactElement } from 'react';

import type { CallArgs, CallMap, Ipc } from '../ipc';
import { ToastProvider } from '../shell/ui';

afterEach(() => {
  cleanup();
});

/** Handler of a single command; the return type comes from the command contract. */
type Handler<K extends keyof CallMap> = (...args: CallArgs<K>) => Promise<CallMap[K]['result']>;

/** Only commands given a handler work; others are rejected with an explicit error. */
export type FakeHandlers = Partial<{ [K in keyof CallMap]: Handler<K> }>;

/** Fake Ipc; each command's call count is kept under `calls`. */
export type FakeIpc = Ipc & { calls: Record<string, number> };

/**
 * In-memory Ipc for component tests. If an undefined command is called it does not
 * return `undefined`: the call is rejected with an error containing the command name. The call count
 * increases (whether or not there is a handler). Only its own keys are counted and
 * resolved (`call('toString')` does not find a handler from the prototype).
 *
 * `pickBookFile` always returns `null` (cancel) and `calls.pickBookFile` is counted.
 * The event subscription (`on`) emits no events; tests that need events write their own
 * fake subscription.
 */
export function fakeIpc(handlers: FakeHandlers): FakeIpc {
  const calls: Record<string, number> = {};
  // Deliberate narrowing: the generic command table is reduced to a handler with an `unknown` argument,
  // independent of the individual command types (no any).
  const table = handlers as unknown as Partial<
    Record<string, (...args: unknown[]) => Promise<unknown>>
  >;

  const count = (name: string): void => {
    calls[name] = Object.hasOwn(calls, name) ? (calls[name] ?? 0) + 1 : 1;
  };

  return {
    calls,
    async call<K extends keyof CallMap>(
      name: K,
      ...args: CallArgs<K>
    ): Promise<CallMap[K]['result']> {
      count(name);
      const handler = Object.hasOwn(table, name) ? table[name] : undefined;
      if (handler === undefined) {
        throw new Error(`fakeIpc: no handler registered for command "${name}"`);
      }
      const result = await handler(...(args as unknown[]));
      return result as CallMap[K]['result'];
    },
    async on(): Promise<() => void> {
      return () => undefined;
    },
    async pickBookFile(): Promise<string | null> {
      count('pickBookFile');
      return null;
    },
    async pickOpenFile(): Promise<string | null> {
      count('pickOpenFile');
      return null;
    },
    async pickSaveFile(): Promise<string | null> {
      count('pickSaveFile');
      return null;
    },
    async pickFolder(): Promise<string | null> {
      count('pickFolder');
      return null;
    },
  };
}

/**
 * The smallest fake for two browser APIs missing in jsdom (only if absent).
 * Library uses continuous `matchMedia` (narrow top bar) and `ResizeObserver` (grid
 * measurement); in tests neither produces a real layout.
 */
function ensureBrowserStubs(): void {
  if (typeof window.matchMedia !== 'function') {
    window.matchMedia = (query: string): MediaQueryList =>
      ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }) as MediaQueryList;
  }
  if (typeof window.ResizeObserver !== 'function') {
    class NoopResizeObserver {
      observe(): void {
        // No layout measurement: sizes do not change in the test environment.
      }
      unobserve(): void {
        // Yok.
      }
      disconnect(): void {
        // Yok.
      }
    }
    window.ResizeObserver = NoopResizeObserver as unknown as typeof ResizeObserver;
  }
}

/**
 * Draws the component with the `ipc` prop and inside `ToastProvider`. The `ui` root
 * element's `ipc` prop is set to the given instance; so the component uses the Ipc
 * the test gave. If the root element has its own `ipc` prop it is overwritten
 * with the same instance.
 */
export function renderWithIpc(ui: ReactElement, ipc: Ipc): RenderResult {
  ensureBrowserStubs();
  const rooted = cloneElement(ui as ReactElement<{ ipc?: Ipc }>, { ipc });
  return render(<ToastProvider>{rooted}</ToastProvider>);
}
