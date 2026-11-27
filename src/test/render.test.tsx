// @vitest-environment jsdom

import { useEffect, useState } from 'react';
import { getConfig } from '@testing-library/dom';
import { describe, expect, it, vi } from 'vitest';

import type { Ipc } from '../ipc';
import { Library } from '../screens/Library';
import { MOCK_BOOKS } from '../screens/libraryData';
import { fakeIpc, renderWithIpc } from './render';
import { ASYNC_UTIL_TIMEOUT_MS } from './setup';

describe('ortak kurulum (bug #129)', () => {
  it('findBy/waitFor süresi yük altında yanlış kırmızı üretmeyecek kadar geniştir', () => {
    expect(getConfig().asyncUtilTimeout).toBe(ASYNC_UTIL_TIMEOUT_MS);
    expect(ASYNC_UTIL_TIMEOUT_MS).toBeGreaterThanOrEqual(5000);
  });
});

describe('fakeIpc', () => {
  it('counts calls', async () => {
    const ipc = fakeIpc({ recent_books: async () => [] });
    await expect(ipc.call('recent_books')).resolves.toEqual([]);
    expect(ipc.calls.recent_books).toBe(1);
  });

  it('rejects an unhandled command with an explicit error (never undefined)', async () => {
    const ipc = fakeIpc({});
    await expect(ipc.call('recent_books')).rejects.toThrow(/recent_books/);
    expect(ipc.calls.recent_books).toBe(1);
  });

  it('does not resolve inherited object keys such as toString as commands', async () => {
    const ipc = fakeIpc({});
    // @ts-expect-error: "toString" is not a command; the call is rejected by the type check.
    await expect(ipc.call('toString')).rejects.toThrow(/toString/);
    expect(Object.hasOwn(ipc.calls, 'toString')).toBe(true);
    expect(ipc.calls.toString).toBe(1);
  });
});

/**
 * A small component that gets Ipc only from the `ipc` prop. `ipc` is not passed in JSX:
 * the display name appears only if `renderWithIpc` injects the prop (the injection
 * is tested).
 */
function AppNameProbe({ ipc }: { ipc?: Ipc }) {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    if (!ipc) {
      setName('no ipc');
      return;
    }
    void ipc.call('app_info').then((info) => setName(info.name));
  }, [ipc]);
  if (name === null) return <p>loading</p>;
  return <p>{name === 'no ipc' ? 'no ipc' : `name: ${name}`}</p>;
}

describe('renderWithIpc', () => {
  it('injects the fake Ipc into the root element prop', async () => {
    const ipc = fakeIpc({
      app_info: async () => ({ name: 'BookSmith', version: '0.0.0-test', platform: 'test' }),
    });
    const { findByText } = renderWithIpc(<AppNameProbe />, ipc);
    expect(await findByText('name: BookSmith')).toBeTruthy();
    expect(ipc.calls.app_info).toBe(1);
  });

  it('renders the Library in mock mode without errors and lists the mock books', async () => {
    const ipc = fakeIpc({});
    const navigate = vi.fn();
    const first = MOCK_BOOKS[0];
    if (first === undefined) throw new Error('mock library is empty');
    const { findAllByText } = renderWithIpc(
      <Library ipc={ipc} mock={true} theme="smithy-day" navigate={navigate} />,
      ipc,
    );
    expect((await findAllByText(first.title)).length).toBeGreaterThan(0);
    // In mock mode the library does not go to IPC.
    expect(ipc.calls.recent_books).toBeUndefined();
  });
});
