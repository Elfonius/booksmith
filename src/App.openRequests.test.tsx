// @vitest-environment jsdom

import { act, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { OpenRequests } from './App';
import { EVENTS, type BookSummary, type Ipc, type OpenFileEvent } from './ipc';
import { ToastProvider } from './shell/ui';
import type { Navigate } from './shell/types';
import { fakeIpc } from './test/render';

const book: BookSummary = {
  id: 'b1',
  title: 'Kitap',
  format: 'pdf',
  file_size: 4096,
  quick_hash: 'q:b1',
  last_opened_at: null,
  added_at: '2026-11-03T09:00:00Z',
  author: null,
  page_count: null,
  current_page: null,
  progress: null,
  missing: false,
};

const opened: OpenFileEvent = { status: 'opened', book, code: null };
const rejected: OpenFileEvent = {
  status: 'rejected',
  book: null,
  code: 'unsupported-extension',
};

function renderRequests(ipc: Ipc, navigate: Navigate): void {
  render(
    <ToastProvider>
      <OpenRequests ipc={ipc} mock={false} navigate={navigate} />
    </ToastProvider>,
  );
}

afterEach(() => {
  vi.clearAllMocks();
});

describe('open-book akışı (K1)', () => {
  it('pencere hazır olmadan gelen isteği kuyruktan boşaltır ve okuyucuya gider', async () => {
    let drained = false;
    const ipc = fakeIpc({
      take_pending_events: async () => {
        const events = drained ? [] : [opened];
        drained = true;
        return events;
      },
    });
    const navigate = vi.fn();

    renderRequests(ipc, navigate);

    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith('reader', { book: 'b1', mock: null }),
    );
    expect(drained).toBe(true);
  });

  it('open-book olayından sonra kuyruğu boşaltıp doğru kitabı açar', async () => {
    let pending: OpenFileEvent[] = [];
    let emit: ((payload: unknown) => void) | null = null;
    const base = fakeIpc({
      take_pending_events: async () => pending,
    });
    const ipc: Ipc = {
      ...base,
      async on(event, cb) {
        expect(event).toBe(EVENTS.openBook);
        emit = cb;
        return () => undefined;
      },
    };
    const navigate = vi.fn();

    renderRequests(ipc, navigate);
    await waitFor(() => expect(emit).not.toBeNull());

    pending = [opened];
    act(() => emit?.(null));

    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith('reader', { book: 'b1', mock: null }),
    );
  });

  it('reddedilen isteği ham kod yerine yol gösterici bildirimle gösterir', async () => {
    let drained = false;
    const ipc = fakeIpc({
      take_pending_events: async () => {
        const events = drained ? [] : [rejected];
        drained = true;
        return events;
      },
    });
    const navigate = vi.fn();

    renderRequests(ipc, navigate);

    await waitFor(() =>
      expect(document.body.textContent).toMatch(/This file could not be opened|Bu dosya açılamadı/),
    );
    expect(navigate).not.toHaveBeenCalled();
  });
});
