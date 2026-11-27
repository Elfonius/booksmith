// @vitest-environment jsdom

/**
 * Workshop screen: greeting (no title or address), returning quote, "Forged" shelf,
 * typographic page with no pixel scene in Minimal, only scene + sound when workshop life is off, skeleton/error/retry,
 * the greeting being consumed once per visit, and the vision rules (no notifications, titles, items, locked silhouettes).
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setLanguage } from '../i18n';
import type { WorkshopRequest, WorkshopState } from '../ipc';
import { fakeIpc } from '../test/render';
import { Workshop } from './Workshop';

function state(extra: Partial<WorkshopState> = {}): WorkshopState {
  return {
    enabled: true,
    greeting: 'welcome',
    first_open_today: true,
    quote: {
      annotation_id: 'a1',
      book_id: 'b1',
      book_title: 'Sefiller',
      book_author: 'Victor Hugo',
      quote: 'Kuşlar kanatlarını sevgiyle açar.',
      note: 'Geri döneceğim.',
      page: 42,
      span: 'month',
    },
    forged: [
      { id: 'b1', title: 'Sefiller', author: 'Victor Hugo', format: 'pdf' },
      { id: 'b2', title: 'Dönüşüm', author: null, format: 'epub' },
    ],
    ...extra,
  };
}

function ipcWith(next: WorkshopState | (() => Promise<WorkshopState>)) {
  const requests: WorkshopRequest[] = [];
  const ipc = fakeIpc({
    workshop_state: async ({ request }) => {
      requests.push(request);
      return typeof next === 'function' ? next() : next;
    },
  });
  return { ipc, requests };
}

function setStyle(kind: 'smithy' | 'minimal'): void {
  document.documentElement.dataset.style = kind;
}

beforeEach(() => {
  setLanguage('en');
  setStyle('smithy');
});

afterEach(() => {
  cleanup();
  setLanguage('en');
  delete document.documentElement.dataset.style;
});

describe('Workshop (Demirhane)', () => {
  it('renders_the_scene_greeting_quote_and_forged_shelf_without_rank_or_items', async () => {
    const { ipc } = ipcWith(state());
    const { container } = render(<Workshop ipc={ipc} navigate={vi.fn()} mock={false} />);
    expect(await screen.findByText('Welcome to your workshop.')).toBeTruthy();
    // The scene is announced as an image; the snow canvas and the sound bar come from the same scene component.
    expect(container.querySelector('[data-bs-scene]')).not.toBeNull();
    expect(container.querySelector('.bs-ws-snow')).not.toBeNull();
    // no title or item shelf.
    expect(container.querySelector('.bs-wk-rank, .bs-wk-shelf, .bs-wk-prop')).toBeNull();
    expect(screen.queryByText('Your rank')).toBeNull();
    // Quote: the user's text verbatim, the time-cluster sentence, source and note.
    expect(screen.getByText('Last month you marked this')).toBeTruthy();
    expect(screen.getByText('Kuşlar kanatlarını sevgiyle açar.')).toBeTruthy();
    expect(screen.getByText('Geri döneceğim.')).toBeTruthy();
    expect(screen.getByText('From Sefiller · Victor Hugo')).toBeTruthy();
    // Forged: two books, the seal only over the cover.
    expect(container.querySelectorAll('.bs-wk-book')).toHaveLength(2);
    expect(container.querySelectorAll('.bs-wk-stamp')).toHaveLength(2);
  });

  it('shows_no_rank_items_locked_silhouettes_counters_or_progress', async () => {
    const { ipc } = ipcWith(state());
    const { container } = render(<Workshop ipc={ipc} navigate={vi.fn()} mock={false} />);
    await screen.findByText('Welcome to your workshop.');
    expect(container.querySelector('.bs-wk-prop, .bs-wk-props, .bs-wk-rank')).toBeNull();
    // No goal pressure: no progress bar, counter, "x / y", percent, lock.
    expect(container.querySelector('[role="progressbar"], progress, meter')).toBeNull();
    expect(container.textContent ?? '').not.toMatch(
      /\d+\s*\/\s*\d+|%|locked|streak|Striker|Journeyman|Smith|Master/i,
    );
    // Not a notification: no live region or alert.
    expect(container.querySelector('[aria-live]:not(.bs-ws-status)')).toBeNull();
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('the_visit_consumes_the_greeting_exactly_once_even_in_strict_mode', async () => {
    const { ipc, requests } = ipcWith(state());
    render(
      <StrictMode>
        <Workshop ipc={ipc} navigate={vi.fn()} mock={false} />
      </StrictMode>,
    );
    await screen.findByText('Welcome to your workshop.');
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ mark_greeted: true });
    expect(requests[0]).not.toHaveProperty('mark_items_seen');
    expect(requests[0]?.local_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(requests[0]?.hour).toBeGreaterThanOrEqual(0);
    expect(requests[0]?.hour).toBeLessThanOrEqual(23);
  });

  it('go_to_the_page_opens_the_reader_at_the_quoted_page', async () => {
    const navigate = vi.fn();
    const { ipc } = ipcWith(state());
    render(<Workshop ipc={ipc} navigate={navigate} mock />);
    fireEvent.click(await screen.findByRole('button', { name: 'Go to the page in Sefiller' }));
    expect(navigate).toHaveBeenCalledWith('reader', { book: 'b1', page: '42', mock: '1' });
  });

  it('a_forged_cover_opens_its_book', async () => {
    const navigate = vi.fn();
    const { ipc } = ipcWith(state());
    render(<Workshop ipc={ipc} navigate={navigate} mock={false} />);
    fireEvent.click(await screen.findByRole('link', { name: 'Open Dönüşüm' }));
    expect(navigate).toHaveBeenCalledWith('reader', { book: 'b2', mock: null });
  });

  it('draws_no_quote_section_without_a_candidate_and_no_forged_shelf_without_books', async () => {
    const { ipc } = ipcWith(state({ quote: null, forged: [] }));
    const { container } = render(<Workshop ipc={ipc} navigate={vi.fn()} mock={false} />);
    await screen.findByText('Welcome to your workshop.');
    expect(container.querySelector('.bs-wk-quote')).toBeNull();
    expect(container.querySelector('.bs-wk-forged')).toBeNull();
  });

  it('speaks_turkish_with_real_translations', async () => {
    setLanguage('tr');
    const { ipc } = ipcWith(state({ greeting: 'evening' }));
    render(<Workshop ipc={ipc} navigate={vi.fn()} mock={false} />);
    // no title or address; the greeting is calm and natural.
    expect(await screen.findByText('İyi akşamlar.')).toBeTruthy();
    expect(screen.getByText('Geçen ay şunu işaretlemiştin')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sefiller kitabındaki sayfaya git' })).toBeTruthy();
    expect(screen.getByText('Dövüldü')).toBeTruthy();
  });

  it('time_of_day_greetings_are_the_four_calm_lines', async () => {
    for (const [greeting, text] of [
      ['morning', 'Good morning.'],
      ['afternoon', 'Good afternoon.'],
      ['evening', 'Good evening.'],
      ['night', 'A quiet night at the forge.'],
    ] as const) {
      const { ipc } = ipcWith(state({ greeting }));
      const view = render(<Workshop ipc={ipc} navigate={vi.fn()} mock={false} />);
      expect(await screen.findByText(text)).toBeTruthy();
      view.unmount();
    }
  });
});

describe('Workshop (hayat kapalı, iskelet, hata)', () => {
  it('shows_only_the_scene_and_sound_when_workshop_life_is_off', async () => {
    const { ipc } = ipcWith(state({ enabled: false, quote: null, forged: [] }));
    const { container } = render(<Workshop ipc={ipc} navigate={vi.fn()} mock={false} />);
    await waitFor(() => expect(ipc.calls.workshop_state).toBe(1));
    expect(container.querySelector('[data-bs-scene]')).not.toBeNull();
    expect(container.querySelector('.bs-wk-board')).toBeNull();
    expect(container.querySelector('.bs-wk-hello, .bs-wk-quote, .bs-wk-forged')).toBeNull();
    expect(screen.queryByText(/Welcome to your workshop/)).toBeNull();
  });

  it('renders_a_skeleton_then_an_error_with_retry', async () => {
    let attempts = 0;
    const ipc = fakeIpc({
      workshop_state: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('boom');
        return state();
      },
    });
    const { container } = render(<Workshop ipc={ipc} navigate={vi.fn()} mock={false} />);
    expect(container.querySelector('.bs-wk-skeleton')).not.toBeNull();
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Welcome to your workshop.')).toBeTruthy();
    expect(attempts).toBe(2);
  });
});

describe('Workshop (Sade)', () => {
  beforeEach(() => setStyle('minimal'));

  it('has_no_pixel_scene_and_no_stamps_but_the_same_content', async () => {
    const { ipc } = ipcWith(state());
    const { container } = render(<Workshop ipc={ipc} navigate={vi.fn()} mock={false} />);
    expect(await screen.findByText('Welcome to your workshop.')).toBeTruthy();
    expect(container.querySelector('[data-bs-scene], .bs-ws-snow, .bs-lib-diorama')).toBeNull();
    expect(container.querySelector('.bs-wk-stamp')).toBeNull();
    // Same content: greeting, quote, book links.
    expect(screen.getByText('Kuşlar kanatlarını sevgiyle açar.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open Sefiller' })).toBeTruthy();
  });
});

describe('Workshop (Sade): kart düzeni (denetim A3)', () => {
  beforeEach(() => setStyle('minimal'));

  it('forged_books_show_mini_covers_like_the_smithy_grid_but_without_the_pixel_seal', async () => {
    const { ipc } = ipcWith(state());
    const { container } = render(<Workshop ipc={ipc} navigate={vi.fn()} mock={false} />);
    await screen.findByText('Welcome to your workshop.');
    expect(container.querySelectorAll('.bs-wk-book .bs-wk-cover')).toHaveLength(2);
    expect(container.querySelectorAll('.bs-wk-stamp')).toHaveLength(0);
  });
});

describe('Workshop: Çırak köşesi (ADR-052)', () => {
  function withApprentice(enabled: boolean | 'error') {
    const requests: WorkshopRequest[] = [];
    const ipc = fakeIpc({
      workshop_state: async ({ request }) => {
        requests.push(request);
        return state();
      },
      setting_get: async () => {
        if (enabled === 'error') throw new Error('boom');
        return enabled
          ? { key: 'apprentice.enabled', value_json: 'true', updated_at: '2026-11-13T00:00:00Z' }
          : null;
      },
    });
    return ipc;
  }

  it('Çırak kapalıyken örsün yanında uyur; ağ/ai çağrısı yok, metin ve ayar bağlantısı var', async () => {
    const ipc = withApprentice(false);
    const navigate = vi.fn();
    const { container } = render(<Workshop ipc={ipc} navigate={navigate} mock={false} />);
    await screen.findByText('Welcome to your workshop.');
    const mascot = await waitFor(() => {
      const node = container.querySelector<HTMLElement>('.bs-wk-apprentice .bs-mascot');
      expect(node).not.toBeNull();
      return node as HTMLElement;
    });
    expect(mascot.dataset.pose).toBe('sleeping');
    expect(mascot.getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByText(/asleep by the anvil/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Apprentice settings' }));
    expect(navigate).toHaveBeenCalledWith('settings', { tab: 'cirak', mock: null });
    expect(Object.keys(ipc.calls).filter((name) => name.startsWith('ai_'))).toEqual([]);
  });

  it('Çırak açıkken tabureye oturmuş okur (reading)', async () => {
    const ipc = withApprentice(true);
    const { container } = render(<Workshop ipc={ipc} navigate={vi.fn()} mock={false} />);
    await waitFor(() =>
      expect(
        container.querySelector('.bs-wk-apprentice .bs-mascot')?.getAttribute('data-pose'),
      ).toBe('reading'),
    );
    expect(screen.getByText(/on the stool with a book/)).toBeTruthy();
  });

  it('ayar okunamazsa kapalı sayılır (sleeping), TR metni gerçek çeviridir', async () => {
    setLanguage('tr');
    const ipc = withApprentice('error');
    const { container } = render(<Workshop ipc={ipc} navigate={vi.fn()} mock={false} />);
    await waitFor(() =>
      expect(
        container.querySelector('.bs-wk-apprentice .bs-mascot')?.getAttribute('data-pose'),
      ).toBe('sleeping'),
    );
    expect(screen.getByText(/Çırak örsün yanında uyuyor/)).toBeTruthy();
  });
});
