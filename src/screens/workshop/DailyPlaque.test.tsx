// @vitest-environment jsdom

/**
 * Plaque of the day: a thin, dismissible plaque at the day's first open; when dismissed or when the user goes to the Workshop it does not appear again
 * that day; not drawn at all when life is off; not a notification or modal (steals no focus, no live region).
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setLanguage } from '../../i18n';
import { createMockIpc } from '../../ipc';
import { fakeIpc } from '../../test/render';
import { DailyPlaque } from './DailyPlaque';
import { localMoment, useWorkshopState } from './useWorkshop';

function Harness({
  ipc,
  navigate,
}: {
  ipc: Parameters<typeof useWorkshopState>[0];
  navigate: () => void;
}) {
  const handle = useWorkshopState(ipc, false);
  return <DailyPlaque handle={handle} navigate={navigate} mock={false} />;
}

beforeEach(() => setLanguage('en'));
afterEach(() => {
  cleanup();
  setLanguage('en');
});

describe('localMoment', () => {
  it('yerel (UTC değil) tarih ve saat üretir', () => {
    const moment = localMoment(new Date(2026, 10, 12, 23, 5));
    expect(moment).toEqual({ localDate: '2026-11-12', hour: 23 });
    expect(localMoment(new Date(2026, 0, 3, 0, 0))).toEqual({ localDate: '2026-01-03', hour: 0 });
  });
});

describe('DailyPlaque', () => {
  it('shows_once_then_dismiss_hides_it_for_the_day', async () => {
    const ipc = createMockIpc({ books: [] });
    const { container } = render(<Harness ipc={ipc} navigate={vi.fn()} />);
    expect(await screen.findByText('Welcome to your workshop.')).toBeTruthy();
    // Not a notification: no live region, alert or modal; focus does not steal the plaque.
    expect(container.querySelector('[aria-live], [role="alert"], [role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(document.body);

    fireEvent.click(screen.getByRole('button', { name: 'Hide for today' }));
    await waitFor(() => expect(screen.queryByText(/Welcome to your workshop/)).toBeNull());

    // If rebuilt the same day the plaque does not appear (a read-only view also sees the consumed day).
    cleanup();
    render(<Harness ipc={ipc} navigate={vi.fn()} />);
    await waitFor(() => expect(screen.queryByText(/Welcome to your workshop/)).toBeNull());
  });

  it('look_in_on_the_workshop_navigates_without_dismissing', async () => {
    const navigate = vi.fn();
    render(<Harness ipc={createMockIpc({ books: [] })} navigate={navigate} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Look in on the workshop' }));
    expect(navigate).toHaveBeenCalledWith('workshop', { mock: null });
  });

  it('is_never_drawn_when_workshop_life_is_off', async () => {
    const ipc = createMockIpc({ books: [] });
    await ipc.call('setting_set', { key: 'workshop.enabled', valueJson: 'false' });
    render(<Harness ipc={ipc} navigate={vi.fn()} />);
    await waitFor(() => expect(document.querySelector('.bs-wk-today')).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText(/Welcome to your workshop/)).toBeNull();
  });

  it('a_failed_load_draws_nothing_and_never_throws_into_the_library', async () => {
    const ipc = fakeIpc({
      workshop_state: async () => {
        throw new Error('down');
      },
    });
    render(<Harness ipc={ipc} navigate={vi.fn()} />);
    await waitFor(() => expect(ipc.calls.workshop_state).toBe(1));
    expect(document.querySelector('.bs-wk-today')).toBeNull();
  });

  it('speaks_turkish', async () => {
    setLanguage('tr');
    render(<Harness ipc={createMockIpc({ books: [] })} navigate={vi.fn()} />);
    expect(await screen.findByText('Atölyene hoş geldin.')).toBeTruthy();
    expect(screen.getByRole('button', { name: "Atölye'ye bak" })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Bugünlük gizle' })).toBeTruthy();
  });
});
