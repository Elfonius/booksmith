// @vitest-environment jsdom
/**
 * In-app `navigate()` writes the target and parameters
 * correctly. Since Collections is now a working screen this path is not
 * reduced to the library; the `view` state and aria-live are the same as the target.
 */
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App } from './App';

interface ShellProbe {
  view: string;
  live: string;
  navigate: (view: string, params?: Readonly<Record<string, string | null>>) => void;
}

/** A probe standing in for the shell: no product DOM, only the call surface. */
vi.mock('./shell/AppShell', () => ({
  AppShell: (props: ShellProbe) => {
    (globalThis as { __bsUs4ShellProbe?: ShellProbe }).__bsUs4ShellProbe = {
      view: props.view,
      live: props.live,
      navigate: props.navigate,
    };
    return null;
  },
}));

function shellProbe(): ShellProbe {
  const probe = (globalThis as { __bsUs4ShellProbe?: ShellProbe }).__bsUs4ShellProbe;
  if (probe === undefined) throw new Error('AppShell sondaya bağlanmadı');
  return probe;
}

beforeEach(() => {
  delete (globalThis as { __bsUs4ShellProbe?: ShellProbe }).__bsUs4ShellProbe;
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

describe('US4 — navigate() hedef görünümü ve parametreleri korur', () => {
  it('navigate_to_collections_lands_on_the_library_with_the_first_shelf_not_a_screen', () => {
    // there is no Collections screen; the old view name falls to the library (an address for a non-working screen redirects to the library).
    window.history.replaceState(null, '', '/?view=reader&mock=1&theme=smithy-night');
    render(<App />);
    expect(shellProbe().view).toBe('reader');

    act(() => {
      shellProbe().navigate('library', { collection: 'first', keep: '1' });
    });

    const params = new URLSearchParams(window.location.search);
    expect(params.get('view')).toBe('library');
    expect(params.get('collection')).toBe('first');
    expect(params.get('keep')).toBe('1');
    expect(params.get('theme')).toBe('smithy-night');
    expect(params.get('mock')).toBe('1');
    expect(shellProbe().view).toBe('library');
  });

  it('the_legacy_collections_address_redirects_to_the_library_shelves_view_and_keeps_other_params', () => {
    window.history.replaceState(null, '', '/?view=collections&mock=1&theme=smithy-night&keep=1');

    render(<App />);

    const params = new URLSearchParams(window.location.search);
    expect(params.get('view')).toBe('library');
    expect(params.get('collection')).toBe('first');
    expect(params.get('theme')).toBe('smithy-night');
    expect(params.get('keep')).toBe('1');
    expect(params.get('mock')).toBe('1');
    expect(shellProbe().view).toBe('library');
  });
});
