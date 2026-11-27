// @vitest-environment jsdom

import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { App, readRoute } from './App';

/** Unimplemented/foreign view names: their addresses redirect to the library. */
const HIDDEN_VIEWS = ['future'] as const;

beforeEach(() => {
  stubBrowserApis();
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

describe('US4 — bilinmeyen görünüm adresi kütüphanede açılır', () => {
  it('unknown_view_url_falls_back_to_library', () => {
    for (const view of HIDDEN_VIEWS) {
      window.history.replaceState(null, '', `/?view=${view}&mock=1`);

      const route = readRoute();

      expect(route.view).toBe('library');
      const params = new URLSearchParams(window.location.search);
      // An unrecognized name is deliberately kept in the address: the user does not
      // lose their address; the screen is the library (known but disabled screens write the address).
      expect(params.get('view')).toBe(view);
      expect(params.get('mock')).toBe('1');
    }
  });

  it('available_view_routes_are_kept', () => {
    window.history.replaceState(null, '', '/?view=reader&mock=1');
    expect(readRoute().view).toBe('reader');
    expect(new URLSearchParams(window.location.search).get('view')).toBe('reader');

    // The raw-path route (`?open=`) no longer opens the reader: an unknown name is the library.
    window.history.replaceState(null, '', '/?open=C%3A%5Cbooks%5Ca.pdf');
    expect(readRoute().view).toBe('library');
    expect(new URLSearchParams(window.location.search).get('open')).not.toBeNull();
  });

  it('legacy_highlights_address_redirects_to_notes_with_the_highlight_filter', () => {
    // Highlights are not a separate screen: the old address becomes Notes and highlights + type=hl.
    window.history.replaceState(null, '', '/?view=highlights&mock=1');

    expect(readRoute().view).toBe('notes');
    const params = new URLSearchParams(window.location.search);
    expect(params.get('view')).toBe('notes');
    expect(params.get('type')).toBe('hl');
    expect(params.get('mock')).toBe('1');

    // If an explicit type is given it is not overwritten.
    window.history.replaceState(null, '', '/?view=highlights&type=note');
    readRoute();
    expect(new URLSearchParams(window.location.search).get('type')).toBe('note');
  });

  it('notes_notebook_bookmarks_settings_and_stats_routes_are_kept_and_render_their_screens', async () => {
    for (const view of ['notes', 'notebook', 'bookmarks', 'settings', 'stats'] as const) {
      window.history.replaceState(null, '', `/?view=${view}&mock=1`);
      expect(readRoute().view).toBe(view);
      expect(new URLSearchParams(window.location.search).get('view')).toBe(view);
    }

    window.history.replaceState(null, '', '/?view=notes&mock=1');
    const { container, unmount } = render(<App />);
    await waitFor(() => expect(container.querySelector('.bs-nt')).not.toBeNull());
    unmount();

    window.history.replaceState(null, '', '/?view=notebook&mock=1');
    const notebook = render(<App />);
    await waitFor(() => expect(notebook.container.querySelector('.bs-nb')).not.toBeNull());
    // Notebook pages open by default to the derived Book pages; linked pages are in the section.
    expect(notebook.container.querySelector('.bs-nbd')).not.toBeNull();
    fireEvent.click(await notebook.findByRole('button', { name: 'Linked pages' }));
    expect(await notebook.findByText('Ahab')).toBeTruthy();
    notebook.unmount();

    window.history.replaceState(null, '', '/?view=bookmarks&mock=1');
    const second = render(<App />);
    await waitFor(() => expect(second.container.querySelector('.bs-bm')).not.toBeNull());
    second.unmount();

    window.history.replaceState(null, '', '/?view=settings&mock=1');
    const third = render(<App />);
    await waitFor(() => expect(third.container.querySelector('.bs-se')).not.toBeNull());
    third.unmount();

    // the old collection address redirects to the shelves view in the library (first shelf selected, seeded shelves are really loaded).
    window.history.replaceState(null, '', '/?view=collections&mock=1');
    expect(readRoute().view).toBe('library');
    expect(new URLSearchParams(window.location.search).get('collection')).toBe('first');
    const fourth = render(<App />);
    await waitFor(() => expect(fourth.container.querySelector('.bs-lib')).not.toBeNull());
    expect(await fourth.findByRole('region', { name: 'Shelf: Sea and voyages' })).toBeTruthy();
    fourth.unmount();

    window.history.replaceState(null, '', '/?view=stats&mock=1');
    const fifth = render(<App />);
    await waitFor(() => expect(fifth.container.querySelector('.bs-stats')).not.toBeNull());
    expect(await fifth.findByText(/^reading days$/i)).toBeTruthy();
    expect(fifth.container.querySelector('.bs-stats-heat-grid')).not.toBeNull();
  });

  it('unknown_view_address_renders_the_library_without_a_placeholder', async () => {
    window.history.replaceState(null, '', '/?view=future&mock=1');

    const { container } = render(<App />);

    await waitFor(() => {
      expect(container.querySelector('.bs-lib')).not.toBeNull();
    });
    expect(container.textContent ?? '').not.toContain('This screen arrives in the next stage');
  });
});

/** The smallest fake of browser APIs missing in jsdom (product code does not change). */
function stubBrowserApis(): void {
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
        // No layout in jsdom: measurement does not change.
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
