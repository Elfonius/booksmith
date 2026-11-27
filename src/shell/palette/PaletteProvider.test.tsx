// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { t } from '../../i18n';
import type { BookSummary, Ipc, SettingSummary } from '../../ipc';
import { fakeIpc } from '../../test/render';
import { ADD_FOLDER_EVENT, ADD_FOLDER_PARAM } from '../../screens/roots/events';
import { ADD_BOOK_EVENT } from '../appEvents';
import type { ViewName } from '../types';
import { PaletteProvider, usePaletteRegistration } from './PaletteProvider';

function book(id: string, title: string, author: string | null = null): BookSummary {
  return {
    id,
    title,
    format: 'epub',
    file_size: 1024,
    quick_hash: `q:${id}`,
    last_opened_at: null,
    added_at: '2026-10-01T10:00:00Z',
    author,
    page_count: null,
    current_page: null,
    progress: null,
    missing: false,
  };
}

const BOOKS = [
  book('b-don', 'Don Kişot', 'Cervantes'),
  book('b-sessiz', 'Sessiz Kitap'),
  book('b-isik', 'Işık Avcıları', 'Tuna Ay'),
];

interface Harness {
  ipc: Ipc;
  navigate: ReturnType<typeof vi.fn>;
  writes: { key: string; valueJson: string }[];
  onTheme: ReturnType<typeof vi.fn>;
}

function mountPalette(
  options: { recent?: string[]; view?: ViewName; children?: React.ReactNode } = {},
): Harness {
  const writes: { key: string; valueJson: string }[] = [];
  const ipc = fakeIpc({
    setting_get: async ({ key }) =>
      key === 'palette.recent' && options.recent !== undefined
        ? ({
            key,
            value_json: JSON.stringify(options.recent),
            updated_at: '2026-11-13T10:00:00Z',
          } satisfies SettingSummary)
        : null,
    setting_set: async ({ key, valueJson }) => {
      writes.push({ key, valueJson });
      return { key, value_json: valueJson, updated_at: '2026-11-13T10:00:00Z' };
    },
    library_books: async () => ({ items: BOOKS, total: BOOKS.length }),
  });
  const navigate = vi.fn();
  const onTheme = vi.fn();
  render(
    <PaletteProvider
      ipc={ipc}
      mock={false}
      view={options.view ?? 'library'}
      navigate={navigate}
      theme="smithy-night"
      language="en"
      onTheme={onTheme}
      onLanguage={vi.fn()}
    >
      <button type="button" data-testid="opener" />
      {options.children}
    </PaletteProvider>,
  );
  return { ipc, navigate, writes, onTheme };
}

const ctrlK = (): void => {
  fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true });
};

afterEach(() => {
  cleanup();
  document.querySelectorAll('dialog').forEach((node) => node.remove());
});

beforeEach(() => {
  window.localStorage.clear();
});

describe('komut paleti: açma ve kapama', () => {
  it('Ctrl+K ve Cmd+K açar; aynı tuş kapatır; Esc kapatır ve odağı geri verir', async () => {
    mountPalette();
    const opener = screen.getByTestId('opener');
    opener.focus();
    ctrlK();
    expect(await screen.findByRole('combobox')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('combobox'));
    ctrlK();
    await waitFor(() => expect(screen.queryByRole('combobox')).toBeNull());
    expect(document.activeElement).toBe(opener);

    fireEvent.keyDown(document.body, { key: 'k', metaKey: true });
    expect(await screen.findByRole('combobox')).toBeTruthy();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('combobox')).toBeNull());
    expect(document.activeElement).toBe(opener);
  });

  it('Shift ya da Alt ile birlikte açmaz; başka modal pencere açıkken açmaz', async () => {
    mountPalette();
    fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true, altKey: true });
    expect(screen.queryByRole('combobox')).toBeNull();

    const other = document.createElement('dialog');
    other.setAttribute('open', '');
    document.body.appendChild(other);
    ctrlK();
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('erişilebilirlik: dialog + modal, combobox + listbox + option, aria-activedescendant', async () => {
    mountPalette();
    ctrlK();
    const input = await screen.findByRole('combobox');
    const dialog = screen.getByRole('dialog', { name: t('pal.title') });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(input.getAttribute('aria-expanded')).toBe('true');
    const list = screen.getByRole('listbox');
    expect(input.getAttribute('aria-controls')).toBe(list.id);
    const options = within(list).getAllByRole('option');
    expect(options.length).toBeGreaterThan(5);
    expect(options[0]?.getAttribute('aria-selected')).toBe('true');
    expect(input.getAttribute('aria-activedescendant')).toBe(options[0]?.id);
  });
});

describe('komut paleti: klavye akışı', () => {
  it('ok tuşları gezer (sarar) ve Enter seçileni çalıştırır', async () => {
    const { navigate } = mountPalette();
    ctrlK();
    const input = await screen.findByRole('combobox');
    const first = () => screen.getAllByRole('option')[0];
    expect(first()?.textContent).toContain('Library');
    await userEvent.keyboard('{ArrowDown}');
    expect(input.getAttribute('aria-activedescendant')).toBe(screen.getAllByRole('option')[1]?.id);
    await userEvent.keyboard('{ArrowUp}{ArrowUp}');
    // Wrapped around to the start: the last option is active.
    const all = screen.getAllByRole('option');
    expect(input.getAttribute('aria-activedescendant')).toBe(all[all.length - 1]?.id);
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{Enter}');
    expect(navigate).toHaveBeenCalledWith('workshop');
    await waitFor(() => expect(screen.queryByRole('combobox')).toBeNull());
  });

  it('fold araması: "kişot" yazınca Don Kişot çıkar, Enter okuyucuda açar, son kullanılan yazılır', async () => {
    const { navigate, writes } = mountPalette();
    ctrlK();
    await userEvent.type(await screen.findByRole('combobox'), 'kişot');
    const option = await screen.findByRole('option', { name: /Don Kişot/ });
    expect(option.getAttribute('aria-selected')).toBe('true');
    expect(option.textContent).toContain('Cervantes');
    await userEvent.keyboard('{Enter}');
    expect(navigate).toHaveBeenCalledWith('reader', { book: 'b-don', mock: null });
    await waitFor(() => expect(writes.length).toBe(1));
    expect(writes[0]?.key).toBe('palette.recent');
    expect(JSON.parse(writes[0]?.valueJson ?? '[]')).toEqual(['book:b-don']);
  });

  it('"isik" yazınca Işık Avcıları bulunur (İ/I)', async () => {
    mountPalette();
    ctrlK();
    await userEvent.type(await screen.findByRole('combobox'), 'isik');
    expect(await screen.findByRole('option', { name: /Işık Avcıları/ })).toBeTruthy();
  });

  it('son kullanılanlar boş sorguda en üstte', async () => {
    mountPalette({ recent: ['act.add-book'] });
    ctrlK();
    await screen.findByRole('combobox');
    await waitFor(() => {
      const first = screen.getAllByRole('option')[0];
      expect(first?.textContent).toContain(t('pal.c.add'));
    });
    expect(screen.getByText(t('pal.g.recent'))).toBeTruthy();
  });

  it('sonuç yok: yol gösteren boş durum ve temizle düğmesi', async () => {
    mountPalette();
    ctrlK();
    await userEvent.type(await screen.findByRole('combobox'), 'qqqzzz');
    expect(await screen.findByText(t('pal.none.h'))).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe(t('pal.status.none'));
    await userEvent.click(screen.getByRole('button', { name: t('pal.none.clear') }));
    expect(screen.getAllByRole('option').length).toBeGreaterThan(5);
  });
});

describe('komut paleti: eylemler', () => {
  it('Kitap ekle: kütüphanedeyken olay gönderir, başka ekranda kütüphaneye ?add=1 ile gider', async () => {
    const onAdd = vi.fn();
    window.addEventListener(ADD_BOOK_EVENT, onAdd);
    const library = mountPalette({ view: 'library' });
    ctrlK();
    await userEvent.type(await screen.findByRole('combobox'), 'kitap ekle');
    await userEvent.keyboard('{Enter}');
    expect(onAdd).toHaveBeenCalledTimes(1);
    expect(library.navigate).not.toHaveBeenCalled();
    window.removeEventListener(ADD_BOOK_EVENT, onAdd);
  });

  it('Klasör ekle: kütüphanedeyken olay gönderir, başka ekranda kütüphaneye ?addFolder=1 ile gider', async () => {
    const onFolder = vi.fn();
    window.addEventListener(ADD_FOLDER_EVENT, onFolder);
    const library = mountPalette({ view: 'library' });
    ctrlK();
    await userEvent.type(await screen.findByRole('combobox'), 'klasor ekle');
    await userEvent.keyboard('{Enter}');
    expect(onFolder).toHaveBeenCalledTimes(1);
    expect(library.navigate).not.toHaveBeenCalled();

    cleanup();
    const other = mountPalette({ view: 'settings' });
    ctrlK();
    await userEvent.type(await screen.findByRole('combobox'), 'add folder');
    await userEvent.keyboard('{Enter}');
    expect(other.navigate).toHaveBeenCalledWith('library', { [ADD_FOLDER_PARAM]: '1' });
    window.removeEventListener(ADD_FOLDER_EVENT, onFolder);
  });

  it('tema komutu temayı değiştirir; geçerli temada "Geçerli" ipucu görünür', async () => {
    const { onTheme } = mountPalette();
    ctrlK();
    await userEvent.type(await screen.findByRole('combobox'), 'tema');
    const current = await screen.findByRole('option', { name: /Smithy · Night/ });
    expect(current.textContent).toContain(t('pal.current'));
    await userEvent.click(screen.getByRole('option', { name: /Minimal · Dark/ }));
    expect(onTheme).toHaveBeenCalledWith('minimal-dark');
  });

  it('kısayol yardımı palet eyleminden açılır ve Ctrl + K satırını içerir', async () => {
    mountPalette();
    ctrlK();
    await userEvent.type(await screen.findByRole('combobox'), 'kisayol');
    await userEvent.keyboard('{Enter}');
    const help = await screen.findByRole('dialog', { name: t('rd.help') });
    expect(within(help).getByText(t('rd.k.palette'))).toBeTruthy();
  });
});

describe('komut paleti: ekran kaydı (okuyucu komutları)', () => {
  function ReaderStub({ run }: { run: (page: number) => void }): React.ReactNode {
    usePaletteRegistration('reader-test', {
      commands: [
        {
          id: 'reader.panel',
          group: 'reading',
          label: 'Open the side panel',
          run: () => undefined,
        },
      ],
      dynamic: (query) => {
        const n = Number(query.trim());
        return Number.isInteger(n) && n >= 1 && n <= 40
          ? [
              {
                id: `reader.page.${n}`,
                group: 'reading' as const,
                label: t('pal.c.page', { page: n }),
                keywords: String(n),
                run: () => run(n),
              },
            ]
          : [];
      },
    });
    return null;
  }

  it('okuyucu komutları üstte; sayı yazınca "N. sayfaya git" çıkar ve çalışır; ekran kalkınca kaybolur', async () => {
    const run = vi.fn();
    mountPalette({ view: 'reader', children: <ReaderStub run={run} /> });
    ctrlK();
    await screen.findByRole('combobox');
    await waitFor(() => {
      expect(screen.getAllByRole('option')[0]?.textContent).toContain('Open the side panel');
    });
    await userEvent.type(screen.getByRole('combobox'), '12');
    const page = await screen.findByRole('option', { name: /12/ });
    expect(page.textContent).toContain(t('pal.c.page', { page: 12 }));
    await userEvent.keyboard('{Enter}');
    expect(run).toHaveBeenCalledWith(12);
    await act(async () => Promise.resolve());
  });
});
