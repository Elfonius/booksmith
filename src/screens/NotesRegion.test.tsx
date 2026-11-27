// @vitest-environment jsdom
/**
 * Region note on the Notes screen: crop thumbnail + page label; on click the reader opens at that page and
 * with the `region` id. If the file cannot be opened the page schematic is drawn and the row stays visible.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setLanguage, t } from '../i18n';
import { createMockIpc, type AnnotationSummary, type BookSummary } from '../ipc';
import { SlotProvider, useSlotTargets } from '../shell/slots';
import { ToastProvider } from '../shell/ui';
import { Notes } from './Notes';

vi.mock('../readers/open', () => ({
  openReaderEngine: vi.fn(() => Promise.reject(new Error('file missing'))),
}));

function TopbarTarget(): ReactNode {
  const { setTopbar } = useSlotTargets();
  return <div ref={setTopbar} />;
}

const BOOK: BookSummary = {
  id: 'b1',
  title: 'Seri Bir',
  format: 'cbz',
  file_size: 1,
  quick_hash: 'q:b1',
  last_opened_at: null,
  added_at: '2026-11-01T10:00:00Z',
  author: null,
  page_count: 100,
  current_page: null,
  progress: null,
  missing: false,
};

const REGION: AnnotationSummary = {
  id: 'r1',
  book_id: 'b1',
  kind: 'region',
  color: 'green',
  quote: null,
  note: 'Mühür yalnız 2. ve 5. panelde parlıyor.',
  locator_json: '{"v":1,"type":"comic","page":44,"region":{"x":0.12,"y":0.18,"w":0.5,"h":0.34}}',
  anchored_hash: 'q:b1',
  created_at: '2026-11-05T10:00:00Z',
};

beforeEach(() => {
  setLanguage('en');
  window.history.replaceState(null, '', '/?view=notes');
});
afterEach(() => window.history.replaceState(null, '', '/'));

describe('Notes: region note row', () => {
  it('shows the region preview with its page and note, and jumps to the page and region', async () => {
    const navigate = vi.fn();
    const ipc = createMockIpc({ books: [BOOK], annotations: [REGION] });
    const { container } = render(
      <SlotProvider>
        <ToastProvider>
          <TopbarTarget />
          <Notes ipc={ipc} mock={false} navigate={navigate} />
        </ToastProvider>
      </SlotProvider>,
    );
    await waitFor(() =>
      expect(container.querySelector('.bs-nt-card[data-id="r1"]')).not.toBeNull(),
    );
    expect(screen.getAllByText(t('region.thumb.page', { page: 44 })).length).toBeGreaterThan(0);
    expect(screen.getByText('Mühür yalnız 2. ve 5. panelde parlıyor.')).toBeTruthy();
    // File could not be opened: the page schematic + the region's place is drawn.
    await waitFor(() =>
      expect(container.querySelector('[data-bs-region-thumb="schematic"]')).not.toBeNull(),
    );
    const box = container.querySelector<HTMLElement>('.bs-nt-region-box');
    expect(box?.style.left).toBe('12%');
    expect(box?.style.width).toBe('50%');
    expect(container.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe(
      t('region.thumb.alt', { page: 44 }),
    );

    const link = container.querySelector<HTMLAnchorElement>('a.bs-nt-src');
    expect(link?.getAttribute('href')).toContain('&page=44&region=r1');
    fireEvent.click(link as HTMLAnchorElement);
    expect(navigate).toHaveBeenCalledWith('reader', {
      book: 'b1',
      mock: null,
      page: '44',
      region: 'r1',
    });
  });
});
