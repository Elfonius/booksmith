// @vitest-environment jsdom
// Search results list: location label, row drawing, the 500 cap, ARIA.
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { t } from '../../i18n';
import type { OutlineItem } from '../../readers/engine';
import { searchPage } from '../../readers/pdf/search';
import {
  SEARCH_RESULTS_MAX,
  SearchResults,
  searchResultId,
  searchResultLocation,
} from './SearchResults';

afterEach(cleanup);

const outline: OutlineItem[] = [
  {
    title: 'Giriş',
    page: 1,
    depth: 0,
    children: [{ title: 'Alt başlık', page: 3, depth: 1, children: [] }],
  },
  { title: '  ', page: 5, depth: 0, children: [] },
  { title: 'İkinci bölüm', page: 8, depth: 0, children: [] },
];

function hitsFor(text: string, count: number): ReturnType<typeof searchPage> {
  const one = searchPage(text, 1, ['needle']);
  return Array.from({ length: count }, (_, i) => ({ ...(one[0] as (typeof one)[0]), page: i + 1 }));
}

function renderList(over: Partial<Parameters<typeof SearchResults>[0]> = {}) {
  const onSelect = vi.fn();
  render(
    <SearchResults
      open
      hits={hitsFor('önce needle sonra', 3)}
      activeIndex={1}
      truncated={false}
      query="needle"
      engineKind="pdf"
      outline={[]}
      onSelect={onSelect}
      {...over}
    />,
  );
  return onSelect;
}

describe('searchResultLocation', () => {
  it('PDF ve çizgiromanda sayfa etiketi', () => {
    expect(searchResultLocation('pdf', 12, [])).toBe(t('rd.search.loc.page', { page: 12 }));
    expect(searchResultLocation('comic', 2, outline)).toBe(t('rd.search.loc.page', { page: 2 }));
  });

  it('EPUB: eşleşmeyi kapsayan son içindekiler başlığı; yoksa "Bölüm N"', () => {
    expect(searchResultLocation('epub', 4, outline)).toBe('Alt başlık');
    // An empty heading is skipped: page 6 is still in the "Subheading" section.
    expect(searchResultLocation('epub', 6, outline)).toBe('Alt başlık');
    expect(searchResultLocation('epub', 9, outline)).toBe('İkinci bölüm');
    expect(searchResultLocation('epub', 2, [])).toBe(t('rd.search.loc.chapter', { n: 2 }));
  });

  it('TXT/MD/DOCX: başlık varsa başlık, yoksa sayfa', () => {
    expect(searchResultLocation('text', 9, outline)).toBe('İkinci bölüm');
    expect(searchResultLocation('text', 4, [])).toBe(t('rd.search.loc.page', { page: 4 }));
  });
});

describe('SearchResults', () => {
  it('kapalıyken hiçbir DOM çizmez', () => {
    renderList({ open: false });
    expect(document.querySelector('[data-bs-search-results]')).toBeNull();
  });

  it('sayı canlı bölgede, satırlar listbox/option; seçili satır aria-selected', () => {
    renderList();
    expect(screen.getByRole('status').textContent).toBe(t('rd.search.count', { count: 3 }));
    expect(screen.getByRole('listbox', { name: t('rd.search.listlabel') })).toBeTruthy();
    const rows = screen.getAllByRole('option');
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.getAttribute('aria-selected'))).toEqual([
      'false',
      'true',
      'false',
    ]);
    expect(rows[1]?.id).toBe(searchResultId(1));
    expect(rows[0]?.querySelector('mark')?.textContent).toBe('needle');
  });

  it('tek sonuçta tekil sayı metni', () => {
    renderList({ hits: hitsFor('needle', 1), activeIndex: 0 });
    expect(screen.getByRole('status').textContent).toBe(t('rd.search.count', { count: 1 }));
  });

  it('satıra tıklama dizini bildirir', () => {
    const onSelect = renderList();
    fireEvent.click(screen.getAllByRole('option')[2] as HTMLElement);
    expect(onSelect).toHaveBeenCalledWith(2);
  });

  it('500 sınırı: ilk 500 satır çizilir ve daraltma notu görünür', () => {
    renderList({ hits: hitsFor('needle', 620), truncated: true, activeIndex: 0 });
    expect(screen.getAllByRole('option')).toHaveLength(SEARCH_RESULTS_MAX);
    expect(screen.getByRole('status').textContent).toBe(
      t('rd.search.count', { count: SEARCH_RESULTS_MAX }),
    );
    expect(document.querySelector('[data-bs-search-more]')?.textContent).toBe(t('rd.search.more'));
  });

  it('motor tavanına takılmadıysa not yok', () => {
    renderList();
    expect(document.querySelector('[data-bs-search-more]')).toBeNull();
  });

  it('sonuçsuzda yol gösterici metin, listbox yok', () => {
    renderList({ hits: [], activeIndex: -1, query: 'zzz' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.querySelector('[data-bs-search-empty]')?.textContent).toBe(
      t('rd.search.none', { q: 'zzz' }),
    );
  });

  it('kırpılan bağlamda "…" işaretleri yalnız görsel (aria-hidden)', () => {
    const text = `${'başlangıç '.repeat(20)}needle${' devam'.repeat(20)}`;
    renderList({ hits: searchPage(text, 1, ['needle']), activeIndex: 0 });
    const clips = document.querySelectorAll('.bs-rd-result-clip');
    expect(clips).toHaveLength(2);
    clips.forEach((clip) => expect(clip.getAttribute('aria-hidden')).toBe('true'));
  });
});
