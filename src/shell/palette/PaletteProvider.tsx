/**
 * Command palette provider: the Ctrl+K / Cmd+K listener, built-in commands (books, screens, actions,
 * appearance), the screens' registration API (`usePaletteRegistration`) and shortcut help.
 *
 * Rules:
 * - The palette opens on every screen; it does not open while another modal window (`dialog[open]`) is open (welcome tour, help).
 * - Book search is done on the client with the single `fold()` (`search.ts`; no `toLowerCase()`). Books are read from library data
 *   each time the palette opens (`library_books`; a sample list in the mock); there is no network.
 * - Recents are in the `settings` key `palette.recent` (a JSON array, at most 5); there is no new Rust command.
 * - Reader-specific commands (go to page, panel, spread/single) are registered by the reader; removed when the screen closes.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { LANGUAGES, t, type Language, type MessageKey } from '../../i18n';
import { LIBRARY_PAGE_MAX, type BookSummary, type Ipc, type LibraryPage } from '../../ipc';
import { getAppAmbience } from '../../audio/appAmbience';
import { useAppAmbience } from '../AmbientSound';
import { ShortcutHelp } from '../../screens/reader/ShortcutHelp';
import { MOCK_BOOKS, authorLine, fromSummary, type LibraryBook } from '../../screens/libraryData';
import { APP_THEMES, readStored, type AppTheme } from '../../styles/theme';
import { requestAddFolderFrom } from '../../screens/roots/events';
import { requestAddBook, requestOnboarding } from '../appEvents';
import { isViewAvailable } from '../Sidebar';
import { LAST_BOOK_STORAGE, type Navigate, type ViewName } from '../types';
import { aliases } from './aliases';
import { CommandPalette } from './CommandPalette';
import { parseRecent, pushRecent } from './search';
import type { PaletteCommand } from './types';

/** `settings` key for recents. */
export const RECENT_SETTING = 'palette.recent';

const THEME_LABEL = {
  'smithy-day': 'theme.smithy-day',
  'smithy-night': 'theme.smithy-night',
  'minimal-light': 'theme.minimal-light',
  'minimal-dark': 'theme.minimal-dark',
} as const;

/** Commands a screen gives to the palette (+ those that depend on the query). */
export interface PaletteRegistration {
  readonly commands: readonly PaletteCommand[];
  readonly dynamic?: (query: string) => readonly PaletteCommand[];
}

interface PaletteApi {
  register: (owner: string, registration: PaletteRegistration | null) => void;
  open: () => void;
}

const PaletteContext = createContext<PaletteApi | null>(null);

/**
 * Registers a screen's commands with the palette; removes them when the component unmounts. `registration` can be new on every render
 * (the functions inside stay current); the registration is refreshed only when its identity/length changes.
 */
export function usePaletteRegistration(owner: string, registration: PaletteRegistration): void {
  const api = useContext(PaletteContext);
  const latest = useRef(registration);
  latest.current = registration;
  const signature = registration.commands
    .map((command) => `${command.id}|${command.label}`)
    .join('\n');
  useEffect(() => {
    if (api === null) return undefined;
    api.register(owner, {
      commands: latest.current.commands.map((command) => ({
        ...command,
        run: () => {
          const current = latest.current.commands.find((entry) => entry.id === command.id);
          (current ?? command).run();
        },
      })),
      dynamic: (query) => latest.current.dynamic?.(query) ?? [],
    });
    return () => api.register(owner, null);
  }, [api, owner, signature]);
}

/** Palette-open function (sidebar button, tests). */
export function usePaletteOpen(): (() => void) | null {
  return useContext(PaletteContext)?.open ?? null;
}

/** Library books: a sample list in the mock, `library_books` pages (chunks of 500) in real mode. */
export async function loadPaletteBooks(ipc: Ipc, mock: boolean): Promise<LibraryBook[]> {
  if (mock) return MOCK_BOOKS.map((book) => ({ ...book }));
  const rows: BookSummary[] = [];
  for (;;) {
    const page: LibraryPage = await ipc.call('library_books', {
      offset: rows.length,
      limit: LIBRARY_PAGE_MAX,
    });
    rows.push(...page.items);
    if (page.items.length === 0 || rows.length >= page.total) break;
  }
  return rows.map(fromSummary);
}

export interface PaletteProviderProps {
  ipc: Ipc;
  mock: boolean;
  view: ViewName;
  navigate: Navigate;
  theme: AppTheme;
  language: Language;
  onTheme: (theme: AppTheme) => void;
  onLanguage: (language: Language) => void;
  children: ReactNode;
}

function isOtherModalOpen(): boolean {
  return Array.from(document.querySelectorAll('dialog[open]')).some(
    (node) => !node.hasAttribute('data-bs-palette'),
  );
}

/**
 * "Go to" entries: the sidebar has 4+1 items but each tab is its own palette entry ("Room · Stats",
 * "Notebook · Bookmarks"); like the old addresses, each tab can be reached directly from the keyboard.
 */
const GO_ENTRIES: ReadonlyArray<{
  /** Entry id (default: the view name). */
  id?: string;
  view: ViewName;
  /** Address parameters added on navigation (e.g. the first shelf in the library). */
  params?: Readonly<Record<string, string>>;
  label: MessageKey;
  /** Name of the tabbed screen; if present the entry is written like "Room · Stats". */
  hub?: MessageKey;
  keywords: MessageKey;
}> = [
  { view: 'library', label: 'nav.library', keywords: 'pal.k.go.library' },
  { view: 'workshop', hub: 'nav.room', label: 'nav.workshop', keywords: 'pal.k.go.workshop' },
  { view: 'stats', hub: 'nav.room', label: 'nav.stats', keywords: 'pal.k.go.stats' },
  { view: 'notes', hub: 'nav.notebook', label: 'notebook.hub.notes', keywords: 'pal.k.go.notes' },
  {
    view: 'bookmarks',
    hub: 'nav.notebook',
    label: 'nav.bookmarks',
    keywords: 'pal.k.go.bookmarks',
  },
  {
    view: 'notebook',
    hub: 'nav.notebook',
    label: 'notebook.hub.pages',
    keywords: 'pal.k.go.notebook',
  },
  {
    id: 'shelves',
    view: 'library',
    hub: 'nav.library',
    label: 'shelf.btn',
    keywords: 'pal.k.go.collections',
    params: { collection: 'first' },
  },
  { view: 'reader', label: 'nav.reading', keywords: 'pal.k.go.reader' },
  { view: 'settings', label: 'nav.settings', keywords: 'pal.k.go.settings' },
];

export function PaletteProvider({
  ipc,
  mock,
  view,
  navigate,
  theme,
  language,
  onTheme,
  onLanguage,
  children,
}: PaletteProviderProps): ReactNode {
  const [open, setOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [books, setBooks] = useState<readonly LibraryBook[]>([]);
  const [booksLoading, setBooksLoading] = useState(false);
  const [recent, setRecent] = useState<readonly string[]>([]);
  const ambienceStatus = useAppAmbience().status;
  const [registry, setRegistry] = useState<ReadonlyMap<string, PaletteRegistration>>(new Map());
  const latest = useRef({ ipc, mock, navigate, view, theme, language, onTheme, onLanguage });
  latest.current = { ipc, mock, navigate, view, theme, language, onTheme, onLanguage };
  const recentRef = useRef<readonly string[]>([]);
  recentRef.current = recent;

  const register = useCallback((owner: string, registration: PaletteRegistration | null): void => {
    setRegistry((current) => {
      const next = new Map(current);
      if (registration === null) next.delete(owner);
      else next.set(owner, registration);
      return next;
    });
  }, []);

  const openPalette = useCallback((): void => {
    setOpen(true);
  }, []);

  // Books and recents are read on open (every time: the library may have changed).
  useEffect(() => {
    if (!open) return undefined;
    let active = true;
    setBooksLoading(true);
    void (async () => {
      try {
        const rows = await loadPaletteBooks(latest.current.ipc, latest.current.mock);
        if (active) setBooks(rows);
      } catch {
        // If the book list cannot be read the palette works with screens and actions; silent.
      } finally {
        if (active) setBooksLoading(false);
      }
    })();
    void (async () => {
      try {
        const row = await latest.current.ipc.call('setting_get', { key: RECENT_SETTING });
        if (active) setRecent(parseRecent(row?.value_json ?? null));
      } catch {
        // Recents are optional.
      }
    })();
    return () => {
      active = false;
    };
  }, [open]);

  // Ctrl+K / Cmd+K: on every screen. Listened to in the capture phase; the reader's own key handler already does not
  // recognize this key (`readerKeys`), but text fields on other screens must not swallow the key either.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented) return;
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
      if (event.key !== 'k' && event.key !== 'K') return;
      event.preventDefault();
      if (open) {
        setOpen(false);
        return;
      }
      if (isOtherModalOpen()) return;
      setOpen(true);
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [open]);

  const builtin = useMemo<PaletteCommand[]>(() => {
    const out: PaletteCommand[] = [];
    for (const book of books) {
      out.push({
        id: `book:${book.id}`,
        group: 'books',
        label: book.title,
        detail: authorLine(book) ?? undefined,
        keywords: `${book.format} ${book.kind ?? ''}`,
        onlyWithQuery: true,
        run: () => {
          const now = latest.current;
          now.navigate('reader', { book: book.id, mock: now.mock ? '1' : null });
        },
      });
    }
    for (const entry of GO_ENTRIES) {
      if (!isViewAvailable(entry.view)) continue;
      out.push({
        id: `go.${entry.id ?? entry.view}`,
        group: 'go',
        label: t('pal.c.go', {
          screen: entry.hub === undefined ? t(entry.label) : `${t(entry.hub)} · ${t(entry.label)}`,
        }),
        keywords: aliases(entry.keywords),
        run: () => {
          const now = latest.current;
          if (entry.view === 'reader') {
            const last = readStored(LAST_BOOK_STORAGE);
            now.navigate('reader', last === null || last === '' ? {} : { book: last });
          } else if (entry.params === undefined) now.navigate(entry.view);
          else now.navigate(entry.view, entry.params);
        },
      });
    }
    out.push({
      id: 'act.add-book',
      group: 'actions',
      label: t('pal.c.add'),
      keywords: aliases('pal.k.add'),
      run: () => requestAddBook(latest.current.view, latest.current.navigate),
    });
    out.push({
      id: 'act.add-folder',
      group: 'actions',
      label: t('pal.c.add.folder'),
      keywords: aliases('pal.k.add.folder'),
      run: () => requestAddFolderFrom(latest.current.view, latest.current.navigate),
    });
    const soundOn =
      ambienceStatus === 'on' || ambienceStatus === 'starting' || ambienceStatus === 'paused';
    out.push({
      id: 'act.sound',
      group: 'actions',
      label: soundOn ? t('pal.c.sound.off') : t('pal.c.sound.on'),
      keywords: aliases('pal.k.sound'),
      run: () => getAppAmbience().toggle(),
    });
    out.push({
      id: 'act.help',
      group: 'actions',
      label: t('pal.c.help'),
      keywords: aliases('pal.k.help'),
      run: () => setHelpOpen(true),
    });
    out.push({
      id: 'act.welcome',
      group: 'actions',
      label: t('pal.c.welcome'),
      keywords: aliases('pal.k.welcome'),
      run: () => requestOnboarding(),
    });
    for (const value of APP_THEMES) {
      out.push({
        id: `theme.${value}`,
        group: 'appearance',
        label: t('pal.c.theme', { theme: t(THEME_LABEL[value]) }),
        keywords: aliases('pal.k.theme'),
        hint: value === theme ? t('pal.current') : undefined,
        run: () => latest.current.onTheme(value),
      });
    }
    for (const value of LANGUAGES) {
      out.push({
        id: `lang.${value}`,
        group: 'appearance',
        label: t('pal.c.lang', { language: t(value === 'en' ? 'lang.en' : 'lang.tr') }),
        keywords: aliases('pal.k.lang'),
        hint: value === language ? t('pal.current') : undefined,
        run: () => latest.current.onLanguage(value),
      });
    }
    return out;
    // When the language/theme/sound state changes the labels are refreshed.
  }, [books, theme, language, ambienceStatus]);

  const commands = useMemo<PaletteCommand[]>(() => {
    const extra: PaletteCommand[] = [];
    for (const registration of registry.values()) extra.push(...registration.commands);
    return [...extra, ...builtin];
  }, [registry, builtin]);

  const dynamic = useCallback(
    (query: string): readonly PaletteCommand[] => {
      const out: PaletteCommand[] = [];
      for (const registration of registry.values()) {
        out.push(...(registration.dynamic?.(query) ?? []));
      }
      return out;
    },
    [registry],
  );

  const run = useCallback((command: PaletteCommand): void => {
    const next = pushRecent(recentRef.current, command.id);
    setRecent(next);
    setOpen(false);
    void Promise.resolve(
      latest.current.ipc.call('setting_set', {
        key: RECENT_SETTING,
        valueJson: JSON.stringify(next),
      }),
    ).catch(() => undefined);
    command.run();
  }, []);

  const api = useMemo<PaletteApi>(() => ({ register, open: openPalette }), [register, openPalette]);

  return (
    <PaletteContext.Provider value={api}>
      {children}
      {open ? (
        <CommandPalette
          commands={commands}
          dynamic={dynamic}
          recentIds={recent}
          booksLoading={booksLoading}
          onRun={run}
          onClose={() => setOpen(false)}
        />
      ) : null}
      <ShortcutHelp open={helpOpen} onClose={() => setHelpOpen(false)} />
    </PaletteContext.Provider>
  );
}
