/**
 * App root: routing, theme/language/reading-theme state and the shell.
 *
 * URL contract (prototype `app.js`):
 *   ?view=library|workshop|reader|notes|notebook|bookmarks|stats|settings
 *   Room (workshop, stats) and Notebook (notes, bookmarks, notebook) are tabbed screens; each tab is its own
 *   view address, old addresses go to the relevant tab without breaking.
 *   notes: &type=all|hl|note (old ?view=highlights → notes&type=hl)   settings: &tab=…
 *   &book=<id>   &open=<absolute path>&page=N   &mock=1
 *   &theme=<t>&lang=<l>&rt=<reading theme>
 * If there is no `?view`, the reader opens if there is `?open`, otherwise the library.
 *
 * Theme and language persistence is as before (localStorage only "remembers");
 * if the reading theme is `auto` it follows the app theme.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';

import {
  getLanguage,
  isLanguage,
  setLanguagePreference,
  subscribeLanguage,
  t,
  type MessageKey,
} from './i18n';
import { EVENTS, createMockIpc, createTauriIpc, type Ipc, type OpenFileEvent } from './ipc';
import { errorKeyOf } from './ipc/errorKey';
import { AppShell } from './shell/AppShell';
import { useAppAmbienceBinding } from './shell/AmbientSound';
import { isViewAvailable } from './shell/Sidebar';
import { HW_ACCEL_SETTING_KEY } from './screens/diagReport';
import { useToast } from './shell/ui';
import { isViewName, type Navigate, type ViewName } from './shell/types';
import { CloseFlushBridge } from './shell/CloseFlushBridge';
import { OnboardingHost } from './shell/onboarding/Onboarding';
import { PaletteProvider } from './shell/palette/PaletteProvider';
import { Library } from './screens/Library';
import type { MetadataDocument } from './screens/metadataQueue';
import { NotebookHub } from './screens/notebook-hub/NotebookHub';
import { Room } from './screens/room/Room';
import { designMockIpc } from './screens/shelvesMock';
import { Reader } from './screens/Reader';
import { Settings } from './screens/Settings';
import {
  applyAppTheme,
  applyReadingPreference,
  currentAppTheme,
  currentReadingPreference,
  isAppTheme,
  isReadingThemePreference,
  type AppTheme,
  type ReadingThemePreference,
} from './styles/theme';

const VIEW_TITLE: Record<ViewName, MessageKey> = {
  library: 'nav.library',
  workshop: 'nav.workshop',
  reader: 'nav.reading',
  notes: 'nav.notes',
  notebook: 'nav.notebook',
  bookmarks: 'nav.bookmarks',
  stats: 'nav.stats',
  settings: 'nav.settings',
};

/**
 * Opens the document with its format's engine for library background metadata.
 * The engine is loaded dynamically; the library does not download the PDF.js bundle on first paint and no page is
 * drawn.
 */
function openMetadataDocument(
  ipc: Ipc,
): (bookId: string, format: string) => Promise<MetadataDocument> {
  return async (bookId, format) => {
    const { openReaderEngine } = await import('./readers/open');
    return openReaderEngine({ id: bookId, format }, ipc);
  };
}

interface Route {
  view: ViewName;
  params: URLSearchParams;
}

/**
 * URL → route. The address of an unimplemented screen redirects to the library
 * and the history entry is replaced with `replaceState`; "back" does not return the user to a
 * non-working screen. Other parameters (mock, smoke, language/theme) are kept.
 *
 * The old `?view=highlights` address redirects to the Notes and highlights screen (`notes&type=hl`):
 * Highlights are not a separate screen.
 *
 * Exported: the routing contract is tested directly in `App.test.tsx`.
 */
export function readRoute(): Route {
  const params = new URLSearchParams(window.location.search);
  let requested = params.get('view');
  if (requested === 'highlights') {
    requested = 'notes';
    params.set('view', 'notes');
    if (!params.has('type')) params.set('type', 'hl');
    try {
      window.history.replaceState(null, '', `?${params.toString()}`);
    } catch {
      // Restricted environment: routing stays in memory.
    }
  }
  // Collections moved into the library; the old address redirects to the shelves view in the library (first shelf).
  if (requested === 'collections') {
    requested = 'library';
    params.set('view', 'library');
    if (!params.has('collection')) params.set('collection', 'first');
    try {
      window.history.replaceState(null, '', `?${params.toString()}`);
    } catch {
      // Restricted environment: routing stays in memory.
    }
  }
  // The raw-path route (`?open=`) was removed: a book is opened only with `?book=<id>`.
  const view: ViewName = isViewName(requested) ? requested : 'library';
  if (isViewAvailable(view)) return { view, params };

  params.set('view', 'library');
  try {
    window.history.replaceState(null, '', `?${params.toString()}`);
  } catch {
    // Restricted environment: even if the address cannot be written the screen stays the library (view below).
  }
  return { view: 'library', params };
}

/** 1-based page parameter; null if invalid (resume applies). */
function pageFrom(params: URLSearchParams): number | null {
  const raw = params.get('page');
  if (raw === null) return null;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 1 ? value : null;
}

/**
 * Command-line/second-instance requests: `open-book` is only a signal;
 * the source of truth is the `take_pending_events` queue. An opened book
 * goes to the reader; a rejected file is not silently swallowed, a guiding notification appears.
 * The component is rendered inside `ToastProvider` (under AppShell).
 */
export function OpenRequests({
  ipc,
  mock,
  navigate,
}: {
  ipc: Ipc;
  mock: boolean;
  navigate: Navigate;
}): ReactNode {
  const toast = useToast();

  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | null = null;

    const handle = (event: OpenFileEvent): void => {
      if (event.status === 'opened' && event.book !== null) {
        navigate('reader', { book: event.book.id, mock: mock ? '1' : null });
        return;
      }
      toast(t('open.failed', { reason: t(errorKeyOf(event.code ?? 'unknown')) }));
    };

    const drain = async (report: boolean): Promise<void> => {
      try {
        const events = await ipc.call('take_pending_events');
        if (!active) return;
        for (const event of events) handle(event);
      } catch {
        // Background draining is silent; without a user action no misleading
        // notification appears. If draining after an event fails it is reported.
        if (active && report) toast(t('open.failed', { reason: t(errorKeyOf('internal')) }));
      }
    };

    void ipc
      .on(EVENTS.openBook, () => {
        void drain(true);
      })
      .then((stop) => {
        if (active) unsubscribe = stop;
        else stop();
      })
      .catch(() => {
        // No Tauri event bridge (browser preview): pass silently; the queue
        // is still read once and on desktop the bridge is always there.
      });

    // An event emitted before the window exists at first launch can be missed: the queue is drained here.
    void drain(false);

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [ipc, mock, navigate, toast]);

  return null;
}

/** How long the safe-mode offer stays on screen (hover/focus keeps it). */
const SAFE_OFFER_MS = 30_000;

/**
 * Safe-mode offer: if the previous session ended while the comic reader was open (the Rust session
 * marker), show a one-time notification with a "turn hardware acceleration off" action.
 * Nothing changes unless the user presses it; the change takes effect after a restart.
 */
export function SafeModeOffer({ ipc }: { ipc: Ipc }): ReactNode {
  const toast = useToast();
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const unclean = await ipc.call('diag_safe_mode_hint');
        if (!active || !unclean) return;
        const row = await ipc.call('setting_get', { key: HW_ACCEL_SETTING_KEY });
        if (!active || (row !== null && row.value_json.trim() === 'false')) return;
        toast(t('safe.offer'), {
          label: t('safe.offer.action'),
          ttlMs: SAFE_OFFER_MS,
          onAction: () => {
            void ipc
              .call('setting_set', { key: HW_ACCEL_SETTING_KEY, valueJson: 'false' })
              .then(() => toast(t('safe.offer.done')))
              .catch(() => undefined);
          },
        });
      } catch {
        // The diagnostic suggestion is optional; a failure is not the user's concern.
      }
    })();
    return () => {
      active = false;
    };
  }, [ipc, toast]);
  return null;
}

export function App(): ReactNode {
  const language = useSyncExternalStore(subscribeLanguage, getLanguage, getLanguage);
  const [appTheme, setAppTheme] = useState<AppTheme>(() => currentAppTheme());
  const [readingPreference, setReadingPreference] = useState<ReadingThemePreference>(() =>
    currentReadingPreference(),
  );
  const [route, setRoute] = useState<Route>(readRoute);
  const [live, setLive] = useState('');
  const readingPersistRef = useRef(false);
  const themePersistRef = useRef(false);
  const themeSwitchStartRef = useRef<number | null>(null);
  const langSwitchStartRef = useRef<number | null>(null);

  const mock = route.params.get('mock') === '1';
  const ipc: Ipc = useMemo(() => (mock ? createMockIpc() : createTauriIpc()), [mock]);
  const openMetadata = useMemo(() => openMetadataDocument(ipc), [ipc]);
  // Design preview (`?mock=1`): Notes, Bookmarks, Settings, Collections
  // and Stats read their own mock Ipc filled with sample book/note/shelf/session data;
  // in real mode the same `ipc` is used.
  const dataIpc: Ipc = useMemo(() => (mock ? designMockIpc() : ipc), [mock, ipc]);
  // App-level ambient sound: loads the saved setting; available in every theme, sound starts only with a
  // user gesture.
  useAppAmbienceBinding(ipc, true);

  useEffect(() => {
    const persist = themePersistRef.current;
    const startedAt = themeSwitchStartRef.current;
    themePersistRef.current = false;
    const applyStartedAt = performance.now();
    // Not written at startup: a value coming via `?theme=` must not overwrite the user's preference.
    applyAppTheme(appTheme, { persist });
    document.documentElement.dataset.bsThemeApplyMs = (performance.now() - applyStartedAt).toFixed(
      1,
    );
    themeSwitchStartRef.current = null;
    if (startedAt === null) return;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        document.documentElement.dataset.bsThemeSwitchMs = (performance.now() - startedAt).toFixed(
          1,
        );
      });
    });
  }, [appTheme]);

  // Language-change measurement (diagnostic): written after two frames.
  useEffect(() => {
    const startedAt = langSwitchStartRef.current;
    if (startedAt === null) return;
    langSwitchStartRef.current = null;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        document.documentElement.dataset.bsLangSwitchMs = (performance.now() - startedAt).toFixed(
          1,
        );
      });
    });
  }, [language]);

  useEffect(() => {
    const persist = readingPersistRef.current;
    readingPersistRef.current = false;
    applyReadingPreference(readingPreference, appTheme, { persist });
  }, [readingPreference, appTheme]);

  useEffect(() => {
    const onPop = (): void => setRoute(readRoute());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const navigate: Navigate = useCallback((view, params = {}) => {
    // A navigation request to an unimplemented screen falls to the library: the menu and
    // URL follow the same `NAV` flag, a wrong call cannot open a placeholder.
    const target: ViewName = isViewAvailable(view) ? view : 'library';
    const query = new URLSearchParams(window.location.search);
    query.set('view', target);
    // When returning to the library file context does not stay in the URL (book id,
    // opened path, page, smoke bridge). View preferences (mode, sort…)
    // are kept; screens write their own parameters.
    if (target === 'library') {
      for (const key of ['book', 'open', 'page', 'smoke']) query.delete(key);
    }
    // Screen-specific parameters (Notes type, Settings tab) are not carried when the screen changes.
    for (const key of ['type', 'tab']) query.delete(key);
    for (const [key, value] of Object.entries(params)) {
      if (value === null) query.delete(key);
      else query.set(key, value);
    }
    try {
      history.pushState(null, '', `?${query.toString()}`);
    } catch {
      // Restricted environment: state stays in memory, navigation still works.
    }
    setRoute(readRoute());
    setLive(t(VIEW_TITLE[target]));
  }, []);

  const changeTheme = (value: AppTheme): void => {
    if (!isAppTheme(value) || value === appTheme) return;
    themePersistRef.current = true;
    themeSwitchStartRef.current = performance.now();
    setAppTheme(value);
  };

  const changeReading = (value: ReadingThemePreference): void => {
    if (!isReadingThemePreference(value) || value === readingPreference) return;
    readingPersistRef.current = true;
    setReadingPreference(value);
  };

  const changeLanguage = (value: string): void => {
    if (!isLanguage(value) || value === language) return;
    langSwitchStartRef.current = performance.now();
    setLanguagePreference(value);
    setLive(t(VIEW_TITLE[route.view]));
  };

  const bookId = route.params.get('book');
  // There is no raw-path route: a book is opened only by id.
  const openPath = null;
  const pageParam = pageFrom(route.params);
  const smoke = route.params.get('smoke') === '1';

  let screen: ReactNode;
  if (route.view === 'reader') {
    screen = (
      <Reader
        key={`${bookId ?? ''}|${openPath ?? ''}`}
        ipc={ipc}
        mock={mock}
        navigate={navigate}
        bookId={bookId}
        openPath={openPath}
        pageParam={pageParam}
        smoke={smoke}
        reading={readingPreference}
        onReading={changeReading}
        theme={appTheme}
        language={language}
        onTheme={changeTheme}
        onLanguage={changeLanguage}
      />
    );
  } else if (route.view === 'workshop' || route.view === 'stats') {
    screen = <Room view={route.view} ipc={dataIpc} navigate={navigate} mock={mock} />;
  } else if (route.view === 'notes' || route.view === 'bookmarks' || route.view === 'notebook') {
    screen = <NotebookHub view={route.view} ipc={dataIpc} navigate={navigate} mock={mock} />;
  } else if (route.view === 'settings') {
    screen = (
      <Settings
        ipc={dataIpc}
        theme={appTheme}
        language={language}
        reading={readingPreference}
        onTheme={changeTheme}
        onLanguage={changeLanguage}
        onReading={changeReading}
      />
    );
  } else {
    // Library; there is no separate placeholder screen because unimplemented views are
    // redirected here in `readRoute`.
    screen = (
      <Library
        key={route.params.get('collection') ?? ''}
        ipc={dataIpc}
        mock={mock}
        theme={appTheme}
        navigate={navigate}
        openMetadata={openMetadata}
      />
    );
  }

  return (
    <AppShell
      view={route.view}
      navigate={navigate}
      theme={appTheme}
      language={language}
      reading={readingPreference}
      onTheme={changeTheme}
      onLanguage={changeLanguage}
      onReading={changeReading}
      live={live}
    >
      <PaletteProvider
        ipc={dataIpc}
        mock={mock}
        view={route.view}
        navigate={navigate}
        theme={appTheme}
        language={language}
        onTheme={changeTheme}
        onLanguage={changeLanguage}
      >
        {screen}
      </PaletteProvider>
      <OnboardingHost
        ipc={dataIpc}
        mock={mock}
        view={route.view}
        navigate={navigate}
        theme={appTheme}
        language={language}
        onTheme={changeTheme}
        onLanguage={changeLanguage}
      />
      <OpenRequests ipc={ipc} mock={mock} navigate={navigate} />
      <SafeModeOffer ipc={ipc} />
      <CloseFlushBridge ipc={ipc} />
    </AppShell>
  );
}
