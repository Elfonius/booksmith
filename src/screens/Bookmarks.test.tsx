// @vitest-environment jsdom
/**
 * Bookmarks: the bookmarks of all library books grouped by book,
 * click-to-go, remove + Undo, search, empty state.
 */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setLanguage } from '../i18n';
import { createMockIpc, type AnnotationSummary, type BookSummary, type Ipc } from '../ipc';
import { SlotProvider, useSlotTargets } from '../shell/slots';
import { ToastProvider } from '../shell/ui';
import { Bookmarks } from './Bookmarks';

function TopbarTarget(): ReactNode {
  const { setTopbar } = useSlotTargets();
  return <div ref={setTopbar} />;
}

function book(id: string, title: string): BookSummary {
  return {
    id,
    title,
    format: 'pdf',
    file_size: 1,
    quick_hash: `q:${id}`,
    last_opened_at: null,
    added_at: '2026-11-01T10:00:00Z',
    author: null,
    page_count: 100,
    current_page: null,
    progress: null,
    missing: false,
  };
}

function mark(
  id: string,
  bookId: string,
  page: number,
  note: string | null = null,
): AnnotationSummary {
  return {
    id,
    book_id: bookId,
    kind: 'bookmark',
    color: null,
    quote: null,
    note,
    locator_json: JSON.stringify({ v: 1, type: 'pdf', page }),
    anchored_hash: `q:${bookId}`,
    created_at: '2026-11-02T10:00:00Z',
  };
}

const BOOKS = [book('b1', 'Işık Avcıları'), book('b2', 'Zeytin')];
const ANNOTATIONS: AnnotationSummary[] = [
  mark('m1', 'b1', 9),
  mark('m2', 'b2', 7, 'Kaldığım yer'),
  mark('m3', 'b1', 2),
  { ...mark('h1', 'b1', 4), kind: 'highlight', quote: 'vurgu' },
];

function setup(
  ipc: Ipc = createMockIpc({ books: BOOKS, annotations: ANNOTATIONS }),
  navigate = vi.fn(),
) {
  const view = render(
    <SlotProvider>
      <ToastProvider>
        <TopbarTarget />
        <Bookmarks ipc={ipc} mock={false} navigate={navigate} />
      </ToastProvider>
    </SlotProvider>,
  );
  return { ...view, navigate, ipc };
}

function rowIds(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll('.bs-bm-row[data-id]')).map(
    (node) => node.getAttribute('data-id') ?? '',
  );
}

beforeEach(() => {
  setLanguage('en');
});

afterEach(() => {
  cleanup();
});

describe('Bookmarks', () => {
  it('yalnız yer imlerini kitaba göre gruplu, sayfa sırasıyla gösterir', async () => {
    const { container } = setup();
    await waitFor(() => expect(rowIds(container)).toHaveLength(3));
    // Işık Avcıları (2, 9) then Zeytin (7); the highlight (h1) is not visible.
    expect(rowIds(container)).toEqual(['m3', 'm1', 'm2']);
    expect(screen.getByText('Kaldığım yer')).toBeTruthy();
    expect(screen.getAllByText('Page 9').length).toBeGreaterThan(0);
  });

  it('tıklayınca kitabı o sayfada açar', async () => {
    const { container, navigate } = setup();
    await waitFor(() => expect(rowIds(container)).toHaveLength(3));
    const row = container.querySelector('.bs-bm-row[data-id="m2"]') as HTMLElement;
    fireEvent.click(within(row).getByRole('link', { name: 'Open at this page' }));
    expect(navigate).toHaveBeenCalledWith('reader', { book: 'b2', mock: null, page: '7' });
  });

  it('kaldırır ve Geri al ile geri getirir', async () => {
    const ipc = createMockIpc({ books: BOOKS, annotations: ANNOTATIONS });
    const { container } = setup(ipc);
    await waitFor(() => expect(rowIds(container)).toHaveLength(3));
    const row = container.querySelector('.bs-bm-row[data-id="m1"]') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Remove bookmark' }));
    await waitFor(() => expect(rowIds(container)).not.toContain('m1'));
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(rowIds(container)).toContain('m1'));
    expect(
      (await ipc.call('annotation_list_all')).filter((a) => a.kind === 'bookmark'),
    ).toHaveLength(3);
  });

  it('Delete tuşu odaktaki yer imini kaldırır', async () => {
    const { container } = setup();
    await waitFor(() => expect(rowIds(container)).toHaveLength(3));
    const row = container.querySelector('.bs-bm-row[data-id="m3"]') as HTMLElement;
    row.focus();
    fireEvent.keyDown(row, { key: 'Delete' });
    await waitFor(() => expect(rowIds(container)).not.toContain('m3'));
  });

  it('arama kitap adına göre, Türkçe katlamalı (isik → Işık)', async () => {
    const { container } = setup();
    await waitFor(() => expect(rowIds(container)).toHaveLength(3));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'ISIK' } });
    await waitFor(() => expect(rowIds(container)).toEqual(['m3', 'm1']));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzz' } });
    expect(await screen.findByText('No bookmarks match')).toBeTruthy();
    const invite = container.querySelector('.bs-nt-invite') as HTMLElement;
    fireEvent.click(within(invite).getByRole('button', { name: 'Clear search' }));
    await waitFor(() => expect(rowIds(container)).toHaveLength(3));
  });

  it('yer imi yoksa yol gösteren boş durum', async () => {
    setup(createMockIpc({ books: BOOKS, annotations: [] }));
    expect(await screen.findByText('No bookmarks yet')).toBeTruthy();
  });

  it('Türkçe arayüzde çevrilir', async () => {
    setLanguage('tr');
    const { container } = setup();
    await waitFor(() => expect(rowIds(container)).toHaveLength(3));
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Yer imleri');
    expect(screen.getAllByText('Sayfa 9').length).toBeGreaterThan(0);
    setLanguage('en');
  });
});

// Matrix (real exe, filled content): the Delete/Open buttons revealed on hover do not swallow a click while hidden and the stretched row link
// is reported as the hit area.
describe('Notes/Bookmarks hidden row actions and the stretched row link', () => {
  const notesCss = readFileSync(resolve(process.cwd(), 'src/styles/notes.css'), 'utf8');

  it('row_actions_are_not_clickable_while_hidden_and_become_clickable_when_revealed', () => {
    const base = /\.bs-nt-actions\s*\{([^}]*)\}/.exec(notesCss)?.[1] ?? '';
    expect(base).toMatch(/opacity:\s*0/);
    expect(base).toMatch(/pointer-events:\s*none/);
    const revealed =
      /\.bs-nt-card:hover \.bs-nt-actions,[^{]*\{([^}]*)\}/s.exec(notesCss)?.[1] ?? '';
    expect(revealed).toMatch(/opacity:\s*1/);
    expect(revealed).toMatch(/pointer-events:\s*auto/);
    // In the row, actions are never unconditionally clickable (there is no `.bs-bm-row .bs-nt-actions { pointer-events: auto }`).
    expect(notesCss).not.toMatch(/\.bs-bm-row \.bs-nt-actions\s*\{\s*pointer-events:\s*auto/);
    expect(notesCss).not.toMatch(/\.bs-bm-row \.bs-nt-actions \*\s*\{/);
  });

  it('the_stretched_bookmark_link_declares_itself_as_a_hit_area', async () => {
    const { container } = setup();
    await waitFor(() => expect(container.querySelector('.bs-bm-link')).not.toBeNull());
    const links = container.querySelectorAll('.bs-bm-link');
    expect(links.length).toBe(3);
    for (const link of links) {
      expect(link.hasAttribute('data-hit-area')).toBe(true);
      expect(link.getAttribute('aria-label')).not.toBeNull();
    }
  });
});
