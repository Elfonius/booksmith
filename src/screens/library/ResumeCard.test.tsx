// @vitest-environment jsdom

/**
 * Resume card: the sentence you stopped at, last note / note for later, neutral date.
 * Acceptance: if there is no note the line is not drawn; on a comic/scanned page there is no sentence but the page line stays;
 * there is no duration-judging expression like "days" in the dictionary.
 */

import { render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { en } from '../../i18n/en';
import { setLanguage, t } from '../../i18n';
import { tr } from '../../i18n/tr';
import type { ResumeContext } from '../../ipc';
import { fakeIpc } from '../../test/render';
import type { LibraryBook } from '../libraryData';
import { ResumeCard, resumeDateLabel } from './ResumeCard';

const DAY = 86_400_000;

const BOOK: LibraryBook = {
  id: 'b1',
  title: 'Kızıl Haritacı',
  author: 'Mira Aksoy',
  format: 'epub',
  kind: 'book',
  progress: 0.39,
  lastOpened: '2026-11-12T20:00:00Z',
  added: '2026-10-01',
  minutes: null,
  shelf: null,
  cover: '/art/covers/classicA-1.png',
  pages: 540,
  page: 212,
  missing: false,
  quickHash: 'q:b1',
};

function context(patch: Partial<ResumeContext> = {}): ResumeContext {
  return {
    book_id: 'b1',
    snippet: null,
    last_note: null,
    next_note: null,
    next_note_at: null,
    last_read_at: new Date(Date.now() - 5 * DAY).toISOString(),
    ...patch,
  };
}

const lab = (text: string): string => text;

function renderCard(ctx: ResumeContext, book: LibraryBook | null = BOOK) {
  const ipc = fakeIpc({ resume_context: async () => ctx });
  return render(
    <ResumeCard book={book} ipc={ipc} mock={false} language="tr" lab={lab} onOpen={vi.fn()} />,
  );
}

beforeEach(() => setLanguage('tr'));
afterEach(() => setLanguage('en'));

describe('ResumeCard', () => {
  it('kaldığın cümleyi tırnaklı, son notu sayfasıyla ve nötr tarihi gösterir', async () => {
    const { container } = renderCard(
      context({
        snippet: 'Limanda fener yeniden yandığında Marlow mektubu açmadı.',
        last_note: { text: 'Mektubu neden saklıyor?', page: 198 },
      }),
    );
    await waitFor(() => expect(container.querySelector('.bs-lr-snip')).not.toBeNull());
    expect(container.querySelector('.bs-lr-snip')?.textContent).toBe(
      '“Limanda fener yeniden yandığında Marlow mektubu açmadı.”',
    );
    const note = container.querySelector('.bs-lr-note');
    expect(note?.getAttribute('data-note')).toBe('last');
    expect(note?.textContent).toContain('Son notun · s. 198');
    expect(note?.textContent).toContain('“Mektubu neden saklıyor?”');
    const when = container.querySelector('.bs-lr-when')?.textContent ?? '';
    expect(when.startsWith('Son okuma: ')).toBe(true);
    expect(when).not.toMatch(/gündür|days/i);
    expect(container.querySelector('.bs-lr-meta')?.textContent).toContain('Bölüm 212 / 540');
  });

  it('sonraya bırakılan not son notun önüne geçer', async () => {
    const { container } = renderCard(
      context({
        next_note: 'Mektubun sonunu yarın oku',
        last_note: { text: 'Eski not', page: 3 },
      }),
    );
    await waitFor(() => expect(container.querySelector('.bs-lr-note')).not.toBeNull());
    const note = container.querySelector('.bs-lr-note');
    expect(note?.getAttribute('data-note')).toBe('next');
    expect(note?.textContent).toContain('Sonraya bıraktığın not');
    expect(note?.textContent).toContain('Mektubun sonunu yarın oku');
    expect(container.textContent).not.toContain('Eski not');
  });

  it('çizgiroman ya da taranmış sayfada cümle satırı çizilmez, sayfa satırı kalır, hata yok', async () => {
    const comic: LibraryBook = { ...BOOK, format: 'cbz', page: 42, pages: 120, progress: 0.35 };
    const { container } = renderCard(context({ snippet: null, last_note: null }), comic);
    await waitFor(() => expect(container.querySelector('.bs-lr-when')).not.toBeNull());
    expect(container.querySelector('.bs-lr-snip')).toBeNull();
    expect(container.querySelector('.bs-lr-note')).toBeNull();
    expect(container.querySelector('.bs-lr-meta')?.textContent).toContain('Sayfa 42 / 120');
  });

  it('not silinince satır kalkar (bağlam notsuz)', async () => {
    const first = renderCard(context({ last_note: { text: 'Silinecek not', page: null } }));
    await waitFor(() => expect(first.container.querySelector('.bs-lr-note')).not.toBeNull());
    expect(first.container.textContent).toContain('Son notun');
    first.unmount();
    const second = renderCard(context({ last_note: null }));
    await waitFor(() => expect(second.container.querySelector('.bs-lr-when')).not.toBeNull());
    expect(second.container.querySelector('.bs-lr-note')).toBeNull();
  });

  it('Demirhane etiketi: not etiketi de diğer kart etiketleri gibi büyük harf olur (TR İ/I doğru)', async () => {
    const upper = (text: string): string => text.toLocaleUpperCase('tr');
    const ipc = fakeIpc({
      resume_context: async () => context({ next_note: 'Haritayı tekrar bak', last_note: null }),
    });
    const { container } = render(
      <ResumeCard book={BOOK} ipc={ipc} mock={false} language="tr" lab={upper} onOpen={vi.fn()} />,
    );
    await waitFor(() => expect(container.querySelector('.bs-lr-note')).not.toBeNull());
    const labels = Array.from(container.querySelectorAll('.bs-lib-card-h')).map(
      (node) => node.textContent,
    );
    // The card title and note label behave the same; the note text (quote) is not uppercased.
    expect(labels).toEqual([upper(t('lib.resume.h')), upper(t('resume.next'))]);
    expect(labels[1]).toBe('SONRAYA BIRAKTIĞIN NOT');
    expect(container.querySelector('.bs-lr-note-t')?.textContent).toBe('“Haritayı tekrar bak”');
  });

  it('IPC hatasında kart bağlamsız yine çizilir', async () => {
    const ipc = fakeIpc({
      resume_context: async () => {
        throw new Error('boom');
      },
    });
    const { container } = render(
      <ResumeCard book={BOOK} ipc={ipc} mock={false} language="tr" lab={lab} onOpen={vi.fn()} />,
    );
    await waitFor(() => expect(ipc.calls.resume_context).toBe(1));
    expect(container.querySelector('.bs-lr-title')?.textContent).toBe('Kızıl Haritacı');
    expect(container.querySelector('.bs-lr-snip')).toBeNull();
  });

  it('kitap yokken boş durum yol gösterir', () => {
    const { container } = renderCard(context(), null);
    expect(container.textContent).toContain(t('lib.resume.none'));
  });
});

describe('resumeDateLabel', () => {
  const now = new Date(2026, 10, 17, 15, 0, 0);

  it('bugün, dün, aynı yılda gün + ay, başka yılda yıl ile', () => {
    setLanguage('tr');
    expect(resumeDateLabel(new Date(2026, 10, 17, 1, 0).toISOString(), 'tr', now)).toBe('bugün');
    expect(resumeDateLabel(new Date(2026, 10, 16, 23, 0).toISOString(), 'tr', now)).toBe('dün');
    expect(resumeDateLabel(new Date(2026, 10, 12, 12, 0).toISOString(), 'tr', now)).toBe(
      '12 Kasım',
    );
    expect(resumeDateLabel(new Date(2025, 2, 3, 12, 0).toISOString(), 'tr', now)).toBe(
      '3 Mart 2025',
    );
    setLanguage('en');
    expect(resumeDateLabel(new Date(2026, 10, 12, 12, 0).toISOString(), 'en', now)).toBe(
      'November 12',
    );
    expect(resumeDateLabel(new Date(2026, 10, 16, 23, 0).toISOString(), 'en', now)).toBe(
      'yesterday',
    );
  });

  it('boş ya da geçersiz girdide etiket yok', () => {
    expect(resumeDateLabel(null, 'tr', now)).toBeNull();
    expect(resumeDateLabel('', 'tr', now)).toBeNull();
    expect(resumeDateLabel('yarın', 'tr', now)).toBeNull();
  });
});

describe('resume.* sözlüğü', () => {
  it('iki dilde de aynı anahtarlar var ve süre-yargı / baskı dili içermez', () => {
    const keys = (dict: Record<string, string>): string[] =>
      Object.keys(dict)
        .filter((key) => key.startsWith('resume.'))
        .sort();
    expect(keys(tr)).toEqual(keys(en));
    expect(keys(en).length).toBeGreaterThan(10);
    const judgement = /gündür|günlük|gün önce|\bdays?\b|\bstreak|\bseri\b|\bago\b|hedef|goal/i;
    for (const dict of [en, tr] as Record<string, string>[]) {
      for (const key of keys(dict)) {
        expect(dict[key], key).not.toMatch(judgement);
      }
    }
  });
});
