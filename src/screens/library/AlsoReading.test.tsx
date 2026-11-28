// @vitest-environment jsdom

/**
 * "Also reading" (side drawer): each row has cover + title + mini bar + page/percent; clicking opens the book;
 * renders nothing when the list is empty.
 */

import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setLanguage } from '../../i18n';
import type { LibraryBook } from '../libraryData';
import { AlsoReading } from './AlsoReading';

const make = (id: string, extra: Partial<LibraryBook> = {}): LibraryBook => ({
  id,
  title: `Kitap ${id}`,
  author: null,
  format: 'pdf',
  kind: 'book',
  progress: 0.4,
  lastOpened: '2026-11-12T20:00:00Z',
  added: null,
  minutes: null,
  shelf: null,
  cover: '/art/covers/classicA-1.png',
  pages: 100,
  page: 40,
  missing: false,
  quickHash: `q:${id}`,
  ...extra,
});

const lab = (text: string): string => text;

beforeEach(() => setLanguage('en'));
afterEach(() => cleanup());

describe('AlsoReading', () => {
  it('draws_nothing_when_there_are_no_books', () => {
    const { container } = render(
      <AlsoReading books={[]} language="en" lab={lab} onOpen={vi.fn()} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it('draws_one_row_per_book_with_title_progress_and_page_line', () => {
    const { container, getAllByRole } = render(
      <AlsoReading
        books={[make('a'), make('b', { format: 'epub', page: 3, pages: 12, progress: 0.25 })]}
        language="en"
        lab={lab}
        onOpen={vi.fn()}
      />,
    );
    expect(container.querySelector('section')?.getAttribute('aria-label')).toBe('Also reading');
    expect(getAllByRole('link')).toHaveLength(2);
    const meta = [...container.querySelectorAll('.bs-la-meta')].map((node) => node.textContent);
    expect(meta).toEqual(['Page 40 of 100 · 40%', 'Chapter 3 of 12 · 25%']);
    const bar = container.querySelector('.bs-la-bar') as HTMLElement;
    expect(bar.style.getPropertyValue('--w')).toBe('15');
  });

  it('opens_the_book_on_click_and_names_the_link_with_title_and_percent', () => {
    const onOpen = vi.fn();
    const book = make('a');
    const { getByRole } = render(
      <AlsoReading books={[book]} language="en" lab={lab} onOpen={onOpen} />,
    );
    const link = getByRole('link', { name: 'Continue Kitap a (40% read)' });
    fireEvent.click(link);
    expect(onOpen).toHaveBeenCalledWith(book);
  });

  it('speaks_turkish', () => {
    setLanguage('tr');
    const { getByRole, container } = render(
      <AlsoReading books={[make('a')]} language="tr" lab={lab} onOpen={vi.fn()} />,
    );
    expect(container.querySelector('section')?.getAttribute('aria-label')).toBe(
      'Şunları da okuyorsun',
    );
    expect(getByRole('link').getAttribute('aria-label')).toContain('kitabına devam et');
  });
});
