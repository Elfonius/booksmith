/**
 * Left menu: hanging sign + plates + Personalize.
 *
 * Mirrors the prototype's `app.js buildShell()` exactly: the sign shortens in a narrow window,
 * plates are 86×22 (30×26 icon-only with a tooltip in a narrow window), and a hanging-bar
 * decoration fills the empty middle area (`--bs-art-rail`). The Personalize panel opens from here.
 *
 * Screens that are not built are not shown in the menu and their addresses redirect to the
 * library (`App.tsx` reads the same `NAV` flag). There is no "Coming soon" card;
 * when a screen becomes real, `available: true` is enough.
 *
 * Notes and highlights are ONE screen (Highlights are not a separate item);
 * Settings is a "Personalize" button at the bottom (quick panel + "All settings" -> full screen).
 *
 * Information architecture (9 -> 4+1): the permanent items are Library · Room (Workshop + Statistics tabs) · Notebook (Notes
 * and highlights + Bookmarks + Notebook pages tabs) · Settings (bottom button); the contextual "Reading" appears only if a book
 * has been opened. Collections left the menu; in the library "Shelves" is a picker. Every view of a tabbed screen marks the main item active in the menu.
 * There is no "Sound" plate in the sidebar (ambient sound is in Room > Workshop and in the reader ⋯ menu).
 */

import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';

import { t, type Language, type MessageKey } from '../i18n';
import { readStored } from '../styles/theme';
import type { AppTheme, ReadingThemePreference } from '../styles/theme';
import '../styles/sidebar-fade.css';
import { ThemedIcon, type IconName } from './icons';
import {
  artPx,
  decorArtHeight,
  lampArtHeight,
  signArtHeight,
  useDecorFit,
  useLayoutTier,
} from './layout';
import { Personalize } from './Personalize';
import { useSlotTargets } from './slots';
import { LAST_BOOK_STORAGE, type Navigate, type ViewName } from './types';

export interface NavItem {
  readonly key: string;
  readonly view: ViewName;
  readonly icon: IconName;
  readonly labelKey: MessageKey;
  /**
   * Does the screen really work? An item that is `false` is not drawn in the menu and its address
   * redirects to the library. It becomes `true` when the screen is built.
   */
  readonly available: boolean;
  /** `footer`: not in the main list but on the button at the bottom of the menu (Settings). Default `main`. */
  readonly placement?: 'main' | 'footer';
  /** Tabs of the same item: in these views the item is also marked active and their addresses are not redirected to the library. */
  readonly also?: ReadonlyArray<ViewName>;
  /** Contextual item: drawn only if a book has been opened (the last opened book is recorded) ("Back to reading"). */
  readonly contextual?: boolean;
}

/**
 * SINGLE source of menu order and visibility: the sidebar and route redirection
 * (`App.tsx`) read this array. Screens that are not built are `false`.
 */
export const NAV: ReadonlyArray<NavItem> = [
  { key: 'library', view: 'library', icon: 'library', labelKey: 'nav.library', available: true },
  {
    key: 'room',
    view: 'workshop',
    icon: 'workshop',
    labelKey: 'nav.room',
    available: true,
    also: ['stats'],
  },
  {
    key: 'notebook',
    view: 'notes',
    icon: 'notebook',
    labelKey: 'nav.notebook',
    available: true,
    also: ['bookmarks', 'notebook'],
  },
  {
    key: 'reading',
    view: 'reader',
    icon: 'reading',
    labelKey: 'nav.reading',
    available: true,
    contextual: true,
  },
  {
    key: 'settings',
    view: 'settings',
    icon: 'settings',
    labelKey: 'nav.customize',
    available: true,
    placement: 'footer',
  },
];

/** Is the last opened book recorded (for the contextual "Reading" item)? */
function hasOpenBook(): boolean {
  const bookId = readStored(LAST_BOOK_STORAGE);
  return bookId !== null && bookId !== '';
}

/**
 * Items to draw in the menu list: only working screens; excluding the bottom button; the contextual item only if a book
 * has been opened (`openBook`, default: whether the last opened book is recorded).
 */
export function availableNavItems(
  items: ReadonlyArray<NavItem> = NAV,
  openBook: boolean = hasOpenBook(),
): ReadonlyArray<NavItem> {
  return items.filter(
    (item) =>
      item.available && item.placement !== 'footer' && (item.contextual !== true || openBook),
  );
}

/** Does the view belong to this item (the item's own view or tab)? */
export function navItemOwns(item: NavItem, view: ViewName): boolean {
  return item.view === view || (item.also?.includes(view) ?? false);
}

/**
 * Does the view address go to a working screen? The address of a screen not shown in the menu
 * also redirects to the library (`App.tsx` `readRoute`). Every tab of a tabbed screen works.
 */
export function isViewAvailable(view: ViewName): boolean {
  return NAV.some((item) => item.available && navItemOwns(item, view));
}

export interface SidebarProps {
  view: ViewName;
  navigate: Navigate;
  theme: AppTheme;
  language: Language;
  reading: ReadingThemePreference;
  onTheme: (theme: AppTheme) => void;
  onLanguage: (language: Language) => void;
  onReading: (reading: ReadingThemePreference) => void;
}

/** In which direction can the list scroll? `top`: hidden item above, `bottom`: below, `both`: both, `none`: no overflow. */
export function fadeEdges(
  nav: Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight'>,
  overflowing: boolean,
): 'none' | 'top' | 'bottom' | 'both' {
  if (!overflowing) return 'none';
  const above = nav.scrollTop > 1;
  const below = nav.scrollTop + nav.clientHeight < nav.scrollHeight - 1;
  if (above && below) return 'both';
  if (above) return 'top';
  return below ? 'bottom' : 'none';
}

/**
 * Matrix `unreachable-overflow` + `rect-overlap`: when the menu overflows a scrollbar
 * is VISIBLE (thin, no arrow buttons) and a soft fade is drawn at the edges
 * (`nav[data-fade]`: scrollable directions); an item that overflows the scroll area is marked "clipped"
 * and is not painted. The criterion is the CENTER: the matrix samples five points (center + 15% inner
 * corners); an item whose center stays in the visible area may have its lower corner points behind `.bs-sep`
 * (it no longer takes hits, see shell.css) but stays visible —
 * smoke step 59 still sees these items (win1200). An item whose center is outside
 * is not drawn as a half plate (opacity is on the `li`; the anchor opacity stays 1).
 */
function measureNavOverflow(sidebar: HTMLElement, nav: HTMLUListElement): void {
  const overflowing = nav.scrollHeight > nav.clientHeight + 4;
  sidebar.dataset.navOverflow = overflowing ? 'on' : 'off';
  nav.dataset.fade = fadeEdges(nav, overflowing);
  const navRect = nav.getBoundingClientRect();
  for (const child of Array.from(nav.children)) {
    if (!(child instanceof HTMLElement) || child.tagName !== 'LI') continue;
    const link = child.querySelector<HTMLElement>(':scope > a.bs-nav');
    if (link === null) continue;
    const rect = link.getBoundingClientRect();
    const center = rect.top + rect.height / 2;
    const clipped = overflowing && (center < navRect.top || center > navRect.bottom);
    if (clipped) child.dataset.clipped = 'true';
    else delete child.dataset.clipped;
  }
}

/** Overflow + clipping measurement: on size (RO), content (MutationObserver) and scroll changes. */
function useNavOverflow(
  sidebarRef: RefObject<HTMLElement | null>,
  navRef: RefObject<HTMLUListElement | null>,
): void {
  useEffect(() => {
    const sidebar = sidebarRef.current;
    const nav = navRef.current;
    if (sidebar === null || nav === null) return;
    const decide = (): void => measureNavOverflow(sidebar, nav);
    decide();
    const onScroll = (): void => decide();
    nav.addEventListener('scroll', onScroll, { passive: true });
    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', decide);
    } else {
      resizeObserver = new ResizeObserver(decide);
      resizeObserver.observe(nav);
    }
    // The harness `sidebar-all-8` clones add `li` elements directly to the DOM, and if the list already
    // overflows RO may not see a height change: content changes are also measured.
    const mutations = typeof MutationObserver === 'undefined' ? null : new MutationObserver(decide);
    mutations?.observe(nav, { childList: true });
    return () => {
      nav.removeEventListener('scroll', onScroll);
      resizeObserver?.disconnect();
      mutations?.disconnect();
      if (resizeObserver === null) window.removeEventListener('resize', decide);
    };
  }, [sidebarRef, navRef]);
}

function hrefFor(view: ViewName, params?: Readonly<Record<string, string | null>>): string {
  const query = new URLSearchParams(window.location.search);
  query.set('view', view);
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value === null) query.delete(key);
    else query.set(key, value);
  }
  return `?${query.toString()}`;
}

/**
 * Target parameter of the "Reading" plate: the last opened book if there is one. Otherwise `undefined`:
 * the reader shows its own empty state.
 */
function lastBookParams(view: ViewName): Readonly<Record<string, string>> | undefined {
  if (view !== 'reader') return undefined;
  const bookId = readStored(LAST_BOOK_STORAGE);
  return bookId === null || bookId === '' ? undefined : { book: bookId };
}

export function Sidebar({
  view,
  navigate,
  theme,
  language,
  reading,
  onTheme,
  onLanguage,
  onReading,
}: SidebarProps): ReactNode {
  const { setSidebar } = useSlotTargets();
  const [panelAnchor, setPanelAnchor] = useState<HTMLElement | null>(null);
  const persRef = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const navRef = useRef<HTMLUListElement>(null);
  // The lamp rail is visible only if the MEASURED height fits it;
  // the decision is in `useDecorFit` (sidebar + the list's real content).
  const { layout, height } = useLayoutTier();
  // On an overflowing list: a visible scrollbar + a marker for items outside the visible area.
  useNavOverflow(sidebarRef, navRef);
  useDecorFit(
    sidebarRef,
    navRef,
    decorArtHeight(height, layout) * artPx(),
    lampArtHeight(height) * artPx(),
    // In a short window the decoration fades first, then the sign; the list stays fully visible without dropping into the scrollbar.
    signArtHeight(height, layout, theme.startsWith('smithy')) * artPx(),
  );

  const openPanel = (): void => {
    setPanelAnchor(persRef.current);
  };

  return (
    <nav ref={sidebarRef} className="bs-side bs-frame bs-stitcher" aria-label={t('nav.label')}>
      <div className="bs-sign" role="img" aria-label={t('brand.name')}>
        <svg className="bs-spark" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <use href="#bs-i-spark" />
        </svg>
        <span className="bs-word" aria-hidden="true">
          {t('brand.name')}
        </span>
      </div>

      <ul ref={navRef} className="bs-navlist">
        {availableNavItems().map((item) => {
          const { key, view: target, icon, labelKey } = item;
          const label = t(labelKey);
          const active = navItemOwns(item, view);
          return (
            <li key={key}>
              <a
                className="bs-nav"
                href={hrefFor(target, lastBookParams(target))}
                data-nav={key}
                aria-label={label}
                data-tooltip={label}
                aria-current={active ? 'page' : undefined}
                onClick={(event) => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  // Read at click time: the book may have been opened in the meantime.
                  const params = lastBookParams(target);
                  if (params === undefined) navigate(target);
                  else navigate(target, params);
                }}
              >
                <ThemedIcon name={icon} />
                <span className="bs-lb">{label}</span>
                <span className="bs-tip" aria-hidden="true">
                  {label}
                </span>
              </a>
            </li>
          );
        })}
      </ul>

      <div className="bs-sideslot" ref={setSidebar} />

      <div className="bs-decor" aria-hidden="true" />
      <div className="bs-sep" aria-hidden="true" />

      <button
        ref={persRef}
        type="button"
        className="bs-nav bs-pers"
        aria-haspopup="dialog"
        aria-expanded={panelAnchor !== null ? 'true' : 'false'}
        aria-current={view === 'settings' ? 'page' : undefined}
        aria-label={t('nav.customize')}
        data-tooltip={t('nav.customize')}
        onClick={openPanel}
      >
        <ThemedIcon name="settings" />
        <span className="bs-lb">{t('nav.customize')}</span>
        <span className="bs-tip" aria-hidden="true">
          {t('nav.customize')}
        </span>
      </button>

      {panelAnchor === null ? null : (
        <Personalize
          anchor={panelAnchor}
          theme={theme}
          language={language}
          reading={reading}
          onTheme={onTheme}
          onLanguage={onLanguage}
          onReading={onReading}
          onAllSettings={() => {
            setPanelAnchor(null);
            navigate('settings');
          }}
          onClose={() => setPanelAnchor(null)}
        />
      )}
    </nav>
  );
}
