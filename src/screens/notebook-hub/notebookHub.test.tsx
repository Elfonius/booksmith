// @vitest-environment jsdom
/**
 * Notebook > Book pages, Reading log and Similar marks: derived page, filled
 * even without the Apprentice, empty state, no pressure language in the log, the similar-marks strip (draws nothing if there is no result, the irrelevant
 * button, no request on a short draft). The real mock adapter (`createMockIpc`) and a per-command `fakeIpc` are used.
 */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { en } from '../../i18n/en';
import { tr } from '../../i18n/tr';
import { setLanguage } from '../../i18n';
import {
  createMockIpc,
  type AnnotationSummary,
  type BookSummary,
  type Ipc,
  type NotebookBookPage,
  type NotebookBookRow,
  type NotebookJournalDay,
} from '../../ipc';
import { SlotProvider, useSlotTargets } from '../../shell/slots';
import { ToastProvider } from '../../shell/ui';
import { fakeIpc } from '../../test/render';
import { Notebook } from '../Notebook';
import { EchoStrip } from './EchoStrip';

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
    author: 'Yazar',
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
  quote: string,
  note: string | null = null,
  createdAt = '2026-11-10T10:00:00Z',
): AnnotationSummary {
  return {
    id,
    book_id: bookId,
    kind: 'highlight',
    color: 'yellow',
    quote,
    note,
    locator_json: JSON.stringify({ v: 1, type: 'pdf', page }),
    anchored_hash: 'h',
    created_at: createdAt,
  };
}

const BOOKS = [book('b1', 'Kızıl Haritacı'), book('b2', 'Moby Dick')];
const MARKS = [
  mark('a1', 'b1', 40, 'Işık gölge oyununu pencereye düşürüyordu.'),
  mark('a2', 'b1', 4, 'İlk sayfa notu.', 'not'),
  mark('a3', 'b1', 5, 'Üçüncü işaret burada.'),
  mark('a4', 'b2', 3, 'IŞIK ve GÖLGE duvarlarda dans etti.', null, '2026-11-12T10:00:00Z'),
  mark('a5', 'b2', 1, 'Call me Ishmael.', null, '2026-11-13T10:00:00Z'),
];

function setup(ipc: Ipc, defaultSection?: 'books' | 'journal' | 'linked') {
  const navigate = vi.fn();
  const view = render(
    <SlotProvider>
      <ToastProvider>
        <TopbarTarget />
        <Notebook ipc={ipc} mock={false} navigate={navigate} defaultSection={defaultSection} />
      </ToastProvider>
    </SlotProvider>,
  );
  return { ...view, navigate };
}

beforeEach(() => setLanguage('en'));
afterEach(() => setLanguage('en'));

describe('Defter > Kitap sayfaları (türetilmiş)', () => {
  it('Çırak kapalıyken iki kitap için işaretlerden sayfa üretir; kitap sırası ve bölüm başlıkları', async () => {
    const ipc = createMockIpc({ books: BOOKS, annotations: MARKS });
    const { container } = setup(ipc);
    // The newest mark first: Moby Dick.
    await waitFor(() => expect(container.querySelectorAll('[data-book]')).toHaveLength(2));
    const titles = Array.from(container.querySelectorAll('.bs-nb-item-title')).map(
      (node) => node.textContent,
    );
    expect(titles).toEqual(['Moby Dick', 'Kızıl Haritacı']);

    fireEvent.click(container.querySelector('[data-book="b1"]') as HTMLElement);
    await waitFor(() => expect(screen.getByRole('heading', { level: 2, name: 'Kızıl Haritacı' })));
    const headings = Array.from(container.querySelectorAll('.bs-nbd-gh')).map(
      (node) => node.textContent,
    );
    expect(headings).toEqual(['Page 4', 'Page 5', 'Page 40']);
    expect(
      screen.getByText(
        'Built from your marks, in book order. Nothing is written here without you.',
      ),
    );
    // No command tied to the Apprentice was called.
    expect(Object.keys(ipc).filter((name) => name.startsWith('mem_'))).toEqual([]);
  });

  it('silinen işaret sayfadan kendiliğinden düşer ve son işaret gidince kitap listeden çıkar', async () => {
    const ipc = createMockIpc({ books: BOOKS, annotations: MARKS });
    await ipc.call('annotation_delete', { id: 'a5' });
    const { container } = setup(ipc);
    await waitFor(() => expect(container.querySelectorAll('[data-book]')).toHaveLength(2));
    fireEvent.click(container.querySelector('[data-book="b2"]') as HTMLElement);
    await waitFor(() => expect(container.querySelectorAll('.bs-nbd-mark')).toHaveLength(1));
    await ipc.call('annotation_delete', { id: 'a4' });
    const again = setup(ipc);
    await waitFor(() => expect(again.container.querySelectorAll('[data-book]')).toHaveLength(1));
    expect(again.container.querySelector('[data-book="b2"]')).toBeNull();
  });

  it('seçilen işaretin altında benzer işaretler şeridi çıkar; ilgisiz düğmesi satırı gizler', async () => {
    const ipc = createMockIpc({ books: BOOKS, annotations: MARKS });
    const { container, navigate } = setup(ipc);
    await waitFor(() => expect(container.querySelectorAll('[data-book]')).toHaveLength(2));
    fireEvent.click(container.querySelector('[data-book="b1"]') as HTMLElement);
    await waitFor(() => expect(container.querySelectorAll('.bs-nbd-mark')).toHaveLength(3));
    // No strip before selecting.
    expect(container.querySelector('[data-bs-echo]')).toBeNull();
    const first = within(container.querySelectorAll<HTMLElement>('.bs-nbd-mark')[2] as HTMLElement);
    fireEvent.click(first.getByTitle('Select this mark'));
    const strip = await waitFor(() => {
      const found = container.querySelector<HTMLElement>('[data-bs-echo]');
      if (found === null) throw new Error('strip yet missing');
      return found;
    });
    expect(within(strip).getByRole('heading', { level: 3, name: 'Similar marks' }));
    expect(strip.textContent).toContain('Moby Dick · p. 3');
    expect(strip.querySelectorAll('[data-bs-echo-row]')).toHaveLength(1);
    // Clicking the row opens that book at that page.
    fireEvent.click(within(strip).getByTitle('Open this mark in its book'));
    expect(navigate).toHaveBeenCalledWith('reader', { book: 'b2', mock: null, page: '3' });
    // Irrelevant: the row disappears and the strip vanishes entirely (no empty heading).
    fireEvent.click(within(strip).getByRole('button', { name: /Mark as not related: Moby Dick/ }));
    await waitFor(() => expect(container.querySelector('[data-bs-echo]')).toBeNull());
  });

  it('benzer işareti olmayan işaretin altında hiçbir şey çizilmez', async () => {
    const ipc = createMockIpc({ books: BOOKS, annotations: MARKS });
    const { container } = setup(ipc);
    await waitFor(() => expect(container.querySelectorAll('[data-book]')).toHaveLength(2));
    fireEvent.click(container.querySelector('[data-book="b2"]') as HTMLElement);
    await waitFor(() => expect(container.querySelectorAll('.bs-nbd-mark')).toHaveLength(2));
    // Fewer than 3 meaningful words for `a5` (Call me Ishmael): nothing comes out.
    const marks = container.querySelectorAll<HTMLElement>('.bs-nbd-mark');
    fireEvent.click(within(marks[0] as HTMLElement).getByTitle('Select this mark'));
    await waitFor(() => expect(container.querySelector('.bs-nbd-sel')).not.toBeNull());
    expect(container.querySelector('[data-bs-echo]')).toBeNull();
    expect(container.textContent).not.toContain('Similar marks');
  });

  it('boş durum Çırak kapalıyken de anlamlıdır ve kitaplığa götürür', async () => {
    const ipc = fakeIpc({ notebook_book_pages: async () => [] });
    const { navigate } = setup(ipc);
    expect(await screen.findByRole('heading', { name: 'Your marks turn into pages here' }));
    fireEvent.click(screen.getByRole('button', { name: 'Go to Library' }));
    expect(navigate).toHaveBeenCalledWith('library');
    setLanguage('tr');
  });

  it('TR: boş durum metni kendiliğinden dolan sayfa vaadini söyler', async () => {
    setLanguage('tr');
    const ipc = fakeIpc({ notebook_book_pages: async () => [] });
    setup(ipc);
    expect(
      await screen.findByRole('heading', {
        name: 'İşaretlerin burada kendiliğinden sayfalara dönüşür',
      }),
    );
  });

  it('hata durumunda yol gösterici ileti ve yeniden dene düğmesi çıkar', async () => {
    let fail = true;
    const rows: NotebookBookRow[] = [];
    const ipc = fakeIpc({
      notebook_book_pages: async () => {
        if (fail) throw new Error('boom');
        return rows;
      },
    });
    setup(ipc);
    expect(await screen.findByRole('alert')).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'Your marks turn into pages here' }));
  });

  it('kitap sayfasında sonraya not ve bölge notu işareti gösterilir', async () => {
    const page: NotebookBookPage = {
      book_id: 'b1',
      title: 'Kızıl Haritacı',
      author: null,
      format: 'pdf',
      groups: [
        {
          heading_kind: 'page',
          heading: null,
          number: 4,
          marks: [
            {
              id: 'r1',
              kind: 'region',
              color: 'yellow',
              quote: null,
              note: 'harita',
              page: 4,
              locator_json: '{}',
              created_at: '2026-11-10T10:00:00Z',
            },
          ],
        },
      ],
      next_note: 'Bölüm 3 ten devam',
      next_note_at: '2026-11-10T10:05:00Z',
    };
    const ipc = fakeIpc({
      notebook_book_pages: async () => [
        {
          book_id: 'b1',
          title: 'Kızıl Haritacı',
          author: null,
          format: 'pdf',
          marks: 1,
          has_next_note: true,
          last_mark_at: '2026-11-10T10:00:00Z',
        },
      ],
      notebook_book_page: async () => page,
    });
    setup(ipc);
    expect(await screen.findByText('Region on page 4')).toBeTruthy();
    expect(screen.getByText('Note for later')).toBeTruthy();
    expect(screen.getByText('Bölüm 3 ten devam')).toBeTruthy();
  });
});

describe('Defter > Okuma günlüğü', () => {
  const DAYS: NotebookJournalDay[] = [
    {
      day: '2026-11-14',
      entries: [
        { book_id: 'b1', title: 'Kızıl Haritacı', minutes: 38, last_page: 12, marks: 3 },
        { book_id: 'b2', title: 'Moby Dick', minutes: 0, last_page: null, marks: 1 },
      ],
    },
  ];

  it('yalnız gelen günleri listeler; süre, son sayfa ve işaret yazılır; kitaba gider', async () => {
    const ipc = fakeIpc({ notebook_journal: async () => DAYS });
    const { navigate, container } = setup(ipc, 'journal');
    expect(await screen.findByText('Kızıl Haritacı')).toBeTruthy();
    expect(container.querySelectorAll('.bs-nbj-day')).toHaveLength(1);
    const facts = Array.from(container.querySelectorAll('.bs-nbj-facts')).map((n) => n.textContent);
    expect(facts).toEqual(['38 min · last page 12 · 3 marks', '1 mark']);
    fireEvent.click(screen.getByRole('link', { name: 'Kızıl Haritacı' }));
    expect(navigate).toHaveBeenCalledWith('reader', { book: 'b1', mock: null });
  });

  it('boş günlükte yol gösterici metin çıkar; sayaç, sıfır ya da baskı ifadesi yoktur', async () => {
    const ipc = fakeIpc({ notebook_journal: async () => [] });
    const { container } = setup(ipc, 'journal');
    expect(await screen.findByRole('heading', { name: 'Your reading days will appear here' }));
    expect(container.textContent ?? '').not.toMatch(/\b0\b/);
  });

  it('günlük metinleri hedef, seri, yüzde ve kıyas ifadeleri taşımaz (EN ve TR)', () => {
    const forbidden = /goal|streak|percent|%|target|compare|hedef|seri\b|yüzde|kıyas|karşılaştır/i;
    for (const dictionary of [en, tr] as Array<Record<string, string>>) {
      for (const [key, value] of Object.entries(dictionary)) {
        if (key.startsWith('nb.journal.')) expect(value, key).not.toMatch(forbidden);
      }
    }
  });

  it('günlük istenen UTC ofsetini ve gün sayısını gönderir', async () => {
    const seen: unknown[] = [];
    const ipc = fakeIpc({
      notebook_journal: async (args: unknown) => {
        seen.push(args);
        return [];
      },
    });
    setup(ipc, 'journal');
    await screen.findByRole('heading', { name: 'Your reading days will appear here' });
    expect(seen).toEqual([{ utcOffsetMinutes: -new Date().getTimezoneOffset(), days: 120 }]);
  });
});

describe('EchoStrip', () => {
  it('kısa taslakta (3 sözcükten az) istek atmaz ve hiçbir şey çizmez', async () => {
    vi.useFakeTimers();
    try {
      const ipc = fakeIpc({ notebook_echoes: async () => [] });
      const { container } = render(
        <EchoStrip ipc={ipc} source={{ kind: 'draft', bookId: 'b1', text: 'ışık gölge' }} />,
      );
      await vi.advanceTimersByTimeAsync(2000);
      expect(ipc.calls['notebook_echoes']).toBeUndefined();
      expect(container.textContent).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });

  it('taslakta yazmayı bekler (debounce) ve tek istek atar; bilgilendirici satırlar düğme değildir', async () => {
    vi.useFakeTimers();
    try {
      const ipc = fakeIpc({
        notebook_echoes: async () => [
          {
            annotation_id: 'x1',
            book_id: 'b2',
            book_title: 'Moby Dick',
            kind: 'highlight',
            page: 88,
            snippet: 'IŞIK ve GÖLGE',
            locator_json: '{}',
          },
        ],
      });
      const { container, rerender } = render(
        <EchoStrip ipc={ipc} source={{ kind: 'draft', bookId: 'b1', text: 'ışık gölge pen' }} />,
      );
      rerender(
        <EchoStrip
          ipc={ipc}
          source={{ kind: 'draft', bookId: 'b1', text: 'ışık gölge pencere' }}
        />,
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      expect(ipc.calls['notebook_echoes']).toBeUndefined();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(800);
      });
      expect(ipc.calls['notebook_echoes']).toBe(1);
      expect(container.textContent).toContain('Moby Dick · p. 88');
      // No `onOpen`: the row is not a clickable button (no data-loss risk in the editor).
      expect(container.querySelector('button.bs-echo-row')).toBeNull();
      expect(container.querySelector('.bs-echo-no')).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('hata sessiz kalır: şerit hiçbir şey çizmez', async () => {
    const ipc = fakeIpc({
      notebook_echoes: async () => {
        throw new Error('boom');
      },
    });
    const { container } = render(
      <EchoStrip ipc={ipc} source={{ kind: 'annotation', annotationId: 'a1' }} />,
    );
    await waitFor(() => expect(ipc.calls['notebook_echoes']).toBe(1));
    expect(container.textContent).toBe('');
  });
});
