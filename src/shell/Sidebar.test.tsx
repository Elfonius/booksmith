// @vitest-environment jsdom

import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setLanguage, t } from '../i18n';
import { NAV, Sidebar, availableNavItems, fadeEdges, isViewAvailable } from './Sidebar';
import type { Navigate, ViewName } from './types';

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  window.localStorage.clear();
});

function renderSidebar(navigate: Navigate, view: ViewName = 'library') {
  return render(
    <Sidebar
      view={view}
      navigate={navigate}
      theme="smithy-day"
      language="en"
      reading="auto"
      onTheme={vi.fn()}
      onLanguage={vi.fn()}
      onReading={vi.fn()}
    />,
  );
}

describe('Sidebar bağlamsal "Okuma" levhası (ADR-058)', () => {
  it('reading_opens_the_last_book', () => {
    window.localStorage.setItem('bs.lastBook', 'b1');
    const navigate: Navigate = vi.fn();
    const { container } = renderSidebar(navigate);

    const link = container.querySelector<HTMLElement>('[data-nav="reading"]');
    expect(link).not.toBeNull();
    fireEvent.click(link as HTMLElement);

    expect(navigate).toHaveBeenCalledWith('reader', { book: 'b1' });
  });

  it('reading_is_hidden_until_a_book_has_been_opened', () => {
    const { container } = renderSidebar(vi.fn());
    expect(container.querySelector('[data-nav="reading"]')).toBeNull();
  });
});

describe('Sidebar — kompakt düzen ipucu (bug #47)', () => {
  it('every_icon_only_nav_control_carries_a_tooltip_matching_its_label', () => {
    const { container } = renderSidebar(vi.fn());
    const controls = Array.from(container.querySelectorAll<HTMLElement>('a.bs-nav, button.bs-nav'));
    expect(controls.length).toBeGreaterThan(2);
    for (const el of controls) {
      expect(el.getAttribute('data-tooltip')).toBe(el.getAttribute('aria-label'));
    }
  });
});

describe('Sidebar — Oda ve Defter etiketleri tek satır (ADR-058)', () => {
  afterEach(() => {
    setLanguage('en');
  });

  it('room_and_notebook_labels_are_short_in_both_languages_while_screen_titles_are_full', () => {
    const en = renderSidebar(vi.fn());
    expect(en.container.querySelector('[data-nav="room"] .bs-lb')?.textContent).toBe('Room');
    expect(en.container.querySelector('[data-nav="notebook"] .bs-lb')?.textContent).toBe(
      'Notebook',
    );
    expect(t('notes.title')).toBe('Notes & highlights');
    en.unmount();

    setLanguage('tr');
    const tr = renderSidebar(vi.fn());
    expect(tr.container.querySelector('[data-nav="room"] .bs-lb')?.textContent).toBe('Oda');
    expect(tr.container.querySelector('[data-nav="notebook"] .bs-lb')?.textContent).toBe('Defter');
    expect(t('notes.title')).toBe('Notlar ve vurgular');
  });
});

/**
 * Screens not yet built do not appear in the sidebar; there is no "coming soon"
 * card. When a screen becomes real the `available` flag in its `NAV` entry
 * becomes `true` and the item comes back automatically.
 */
describe('Sidebar — yalnız çalışan ekranlar (US4)', () => {
  it('sidebar_shows_library_room_notebook_and_no_collections_item', () => {
    const { container } = renderSidebar(vi.fn());

    const rendered = Array.from(container.querySelectorAll('.bs-navlist [data-nav]')).map((node) =>
      node.getAttribute('data-nav'),
    );
    // Library · Room · Notebook; Settings in the bottom button; Collections is "Shelves" in the library; Reading only while a book is open.
    expect(rendered).toEqual(['library', 'room', 'notebook']);
    expect(container.querySelector('[data-nav="collections"]')).toBeNull();
    for (const gone of ['workshop', 'notes', 'bookmarks', 'stats', 'highlights']) {
      expect(container.querySelector(`[data-nav="${gone}"]`)).toBeNull();
    }
    // There is no "Sound" plate in the sidebar: ambient sound is in Room > Workshop and the reader ⋯ menu.
    expect(container.querySelector('.bs-ws-nav, [role="switch"]')).toBeNull();
  });

  it('reading_joins_the_list_after_notebook_once_a_book_was_opened', () => {
    window.localStorage.setItem('bs.lastBook', 'b1');
    const { container } = renderSidebar(vi.fn());
    const rendered = Array.from(container.querySelectorAll('.bs-navlist [data-nav]')).map((node) =>
      node.getAttribute('data-nav'),
    );
    expect(rendered).toEqual(['library', 'room', 'notebook', 'reading']);
  });

  it('every_tab_of_a_hub_marks_the_hub_item_current_and_nothing_else', () => {
    for (const [view, current] of [
      ['workshop', 'room'],
      ['stats', 'room'],
      ['notes', 'notebook'],
      ['bookmarks', 'notebook'],
      ['notebook', 'notebook'],
      ['library', 'library'],
    ] as const) {
      const { container, unmount } = renderSidebar(vi.fn(), view);
      const marked = Array.from(
        container.querySelectorAll('.bs-navlist [aria-current="page"]'),
      ).map((node) => node.getAttribute('data-nav'));
      expect(marked, view).toEqual([current]);
      unmount();
    }
  });

  it('hub_items_open_the_first_tab_and_every_old_view_address_stays_routable', () => {
    const navigate: Navigate = vi.fn();
    const { container } = renderSidebar(navigate);
    fireEvent.click(container.querySelector('[data-nav="room"]') as HTMLElement);
    expect(navigate).toHaveBeenLastCalledWith('workshop');
    fireEvent.click(container.querySelector('[data-nav="notebook"]') as HTMLElement);
    expect(navigate).toHaveBeenLastCalledWith('notes');
    for (const view of [
      'library',
      'workshop',
      'stats',
      'notes',
      'bookmarks',
      'notebook',
      'reader',
      'settings',
    ] as const) {
      expect(isViewAvailable(view), view).toBe(true);
    }
  });

  it('available_flag_true_item_reappears', () => {
    // No book open: no contextual Reading (Settings is in the bottom button).
    expect(availableNavItems(NAV, false).map((item) => item.view)).toEqual([
      'library',
      'workshop',
      'notes',
    ]);
    expect(availableNavItems(NAV, true).map((item) => item.view)).toEqual([
      'library',
      'workshop',
      'notes',
      'reader',
    ]);

    // An item with the flag `false` is not drawn; when `true` it returns through the same decision path.
    const hidden = NAV.map((item) =>
      item.view === 'notes' ? { ...item, available: false } : item,
    );
    expect(availableNavItems(hidden, false).map((item) => item.view)).not.toContain('notes');
    const restored = hidden.map((item) =>
      item.view === 'notes' ? { ...item, available: true } : item,
    );
    expect(availableNavItems(restored, false).map((item) => item.view)).toContain('notes');
  });

  it('settings_is_a_routable_footer_item_not_a_list_item', () => {
    // Settings is open as a route; not in the main list but in the Personalize button at the bottom.
    expect(isViewAvailable('settings')).toBe(true);
    const { container } = renderSidebar(vi.fn(), 'settings');
    expect(container.querySelector('.bs-navlist [data-nav="settings"]')).toBeNull();
    const button = container.querySelector('.bs-pers');
    expect(button?.getAttribute('aria-current')).toBe('page');
  });

  it('customize_button_is_not_current_outside_settings', () => {
    const { container } = renderSidebar(vi.fn(), 'library');
    expect(container.querySelector('.bs-pers')?.hasAttribute('aria-current')).toBe(false);
  });

  it('personalize_panel_links_to_the_full_settings_screen', () => {
    const navigate: Navigate = vi.fn();
    const { container } = renderSidebar(navigate);
    fireEvent.click(container.querySelector('.bs-pers') as HTMLElement);
    const link = document.querySelector<HTMLElement>('[data-bs-all-settings]');
    expect(link).not.toBeNull();
    fireEvent.click(link as HTMLElement);
    expect(navigate).toHaveBeenCalledWith('settings');
    // The panel closes.
    expect(document.querySelector('[data-bs-look-panel]')).toBeNull();
  });

  it('no_dev_wording_in_rendered_sidebar', () => {
    const { container } = renderSidebar(vi.fn());
    const texts = collectVisibleTexts(container);
    expect(texts.length).toBeGreaterThan(0);

    const phrases = [...DEV_WORDING.en, ...DEV_WORDING.tr].map(compact);
    const hits: string[] = [];
    for (const text of texts) {
      const normalized = compact(text);
      for (const phrase of phrases) {
        if (phrase !== '' && normalized.includes(phrase)) hits.push(`${phrase} ← ${text}`);
      }
    }
    expect(hits).toEqual([]);
  });
});

/** Visible text nodes + visible attributes (same scope as the smoke collector). */
function collectVisibleTexts(root: HTMLElement): string[] {
  const texts: string[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const text = (node.nodeValue ?? '').trim();
    if (text !== '') texts.push(text);
  }
  for (const el of root.querySelectorAll('[aria-label], [title], [placeholder], [alt]')) {
    for (const attr of ['aria-label', 'title', 'placeholder', 'alt']) {
      const value = el.getAttribute(attr);
      if (value !== null && value.trim() !== '') texts.push(value);
    }
  }
  return texts;
}

/**
 * The development wording dictionary is read from ONE source (`scripts/smoke/dev-wording.json`,
 * the same dictionary as the smoke step); the test carries no copy of its own. Since `@types/node` is not
 * added to the product source, the `process.getBuiltinModule` path is used (see
 * `src/readers/pdf/text-layer.test.ts`).
 */
interface FsLike {
  readFileSync(path: string, encoding: 'utf8'): string;
}
interface UrlLike {
  fileURLToPath(url: string): string;
}
interface PathLike {
  dirname(path: string): string;
  join(...parts: string[]): string;
}
const nodeProcess = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } })
  .process;
const fs = nodeProcess?.getBuiltinModule?.('node:fs') as FsLike | undefined;
const nodeUrl = nodeProcess?.getBuiltinModule?.('node:url') as UrlLike | undefined;
const nodePath = nodeProcess?.getBuiltinModule?.('node:path') as PathLike | undefined;
if (fs === undefined || nodeUrl === undefined || nodePath === undefined) {
  throw new Error('Node yerleşik modülleri okunamadı (Node >= 22.3 gerekir)');
}
const DEV_WORDING = JSON.parse(
  fs.readFileSync(
    nodePath.join(
      nodePath.dirname(nodeUrl.fileURLToPath(import.meta.url)),
      '..',
      '..',
      'scripts',
      'smoke',
      'dev-wording.json',
    ),
    'utf8',
  ),
) as { en: string[]; tr: string[] };

/** Same normalization as the smoke rule: NFKD, marks removed, lowercase, whitespace dropped. */
function compact(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[\p{M}\p{Cf}]/gu, '')
    .toLocaleLowerCase('en')
    .replaceAll('ı', 'i')
    .replace(/\s+/g, '');
}

/**
 * The lamp rail decision depends on the MEASURED height. In jsdom box sizes
 * do not exist; a fake `ResizeObserver` call and fake boxes exercise the real decision
 * path (`useDecorFit` → `decorFits` → `sidebar[data-decor]`). The CSS rule is
 * also read from the file: the list never shrinks below its content.
 */
class FakeResizeObserver implements ResizeObserver {
  static instances: FakeResizeObserver[] = [];

  readonly targets: Element[] = [];

  constructor(private readonly callback: ResizeObserverCallback) {
    FakeResizeObserver.instances.push(this);
  }

  observe(target: Element): void {
    if (!this.targets.includes(target)) this.targets.push(target);
  }

  unobserve(target: Element): void {
    const index = this.targets.indexOf(target);
    if (index >= 0) this.targets.splice(index, 1);
  }

  disconnect(): void {
    this.targets.length = 0;
  }

  fire(): void {
    this.callback([], this);
  }
}

function boxOf(height: number): DOMRect {
  return {
    x: 0,
    y: 0,
    width: 100,
    height,
    top: 0,
    left: 0,
    right: 100,
    bottom: height,
    toJSON: () => ({}),
  } as DOMRect;
}

/** Positioned box: measured rectangles of the menu list and item anchors. */
function boxAt(x: number, y: number, width: number, height: number): DOMRect {
  return {
    x,
    y,
    width,
    height,
    top: y,
    left: x,
    right: x + width,
    bottom: y + height,
    toJSON: () => ({}),
  } as DOMRect;
}

/** Measured box + scroll heights of the menu list (no layout in jsdom). */
function setNavBox(nav: HTMLElement, top: number, height: number, scrollHeight: number): void {
  nav.getBoundingClientRect = () => boxAt(0, top, 100, height);
  Object.defineProperty(nav, 'clientHeight', { configurable: true, value: height });
  Object.defineProperty(nav, 'scrollHeight', { configurable: true, value: scrollHeight });
}

/** The RO that does the overflow measurement (watches only the list, NOT the sidebar). */
function navOverflowObserver(sidebar: HTMLElement): FakeResizeObserver {
  const observer = FakeResizeObserver.instances.find((entry) => !entry.targets.includes(sidebar));
  if (observer === undefined) throw new Error('taşma gözlemcisi kurulmadı');
  return observer;
}

function sidebarParts(container: HTMLElement): { sidebar: HTMLElement; nav: HTMLElement } {
  const sidebar = container.querySelector<HTMLElement>('.bs-side');
  const nav = container.querySelector<HTMLElement>('.bs-navlist');
  if (sidebar === null || nav === null) throw new Error('sidebar parts missing');
  return { sidebar, nav };
}

/** Supplies measured heights via a fake box/scrollHeight (no layout in jsdom). */
function setMeasured(
  sidebar: HTMLElement,
  nav: HTMLElement,
  sidebarH: number,
  navContentH: number,
): void {
  sidebar.getBoundingClientRect = () => boxOf(sidebarH);
  nav.getBoundingClientRect = () => boxOf(navContentH);
  Object.defineProperty(nav, 'scrollHeight', { configurable: true, value: navContentH });
}

/**
 * Gives jsdom the mid720 fixed chrome (art pixels × 2): sign 136, separator 4+22,
 * Personalize 44+4, list top margin 12, lamp bottom margin 12 → total 234 CSS px.
 * So 8 items (394) + lamp (100) + chrome (234) = 728 > 704 (352 art px).
 */
function setMid720Chrome(container: HTMLElement): void {
  const sign = container.querySelector<HTMLElement>('.bs-sign');
  const sep = container.querySelector<HTMLElement>('.bs-sep');
  const pers = container.querySelector<HTMLElement>('.bs-pers');
  const decor = container.querySelector<HTMLElement>('.bs-decor');
  const nav = container.querySelector<HTMLElement>('.bs-navlist');
  if (sign === null || sep === null || pers === null || decor === null || nav === null) {
    throw new Error('sidebar chrome missing');
  }
  sign.getBoundingClientRect = () => boxOf(136);
  sep.getBoundingClientRect = () => boxOf(4);
  pers.getBoundingClientRect = () => boxOf(44);
  sep.style.marginTop = '12px';
  sep.style.marginBottom = '10px';
  pers.style.marginBottom = '4px';
  decor.style.marginBottom = '12px';
  nav.style.marginTop = '12px';
}

function latestObserver(): FakeResizeObserver {
  const observer = FakeResizeObserver.instances.at(-1);
  if (observer === undefined) throw new Error('ResizeObserver kurulmadı');
  return observer;
}

/** `src/styles/sidebar-fade.css`: the gradient mask cannot be in `shell.css` (no icon mask). */
function readFadeCss(): string {
  if (fs === undefined || nodePath === undefined)
    throw new Error('Node yerleşik modülleri okunamadı');
  return fs.readFileSync(nodePath.join(process.cwd(), 'src', 'styles', 'sidebar-fade.css'), 'utf8');
}

/** `src/styles/shell.css` rule text (the token/style contract is tested from the file). */
function readShellCss(): string {
  if (fs === undefined || nodeUrl === undefined || nodePath === undefined) {
    throw new Error('Node yerleşik modülleri okunamadı (Node >= 22.3 gerekir)');
  }
  return fs.readFileSync(
    nodePath.join(
      nodePath.dirname(nodeUrl.fileURLToPath(import.meta.url)),
      '..',
      'styles',
      'shell.css',
    ),
    'utf8',
  );
}

function cssRule(source: string, selector: string): string {
  const start = source.indexOf(`${selector} {`);
  expect(start).toBeGreaterThanOrEqual(0);
  const end = source.indexOf('}', start);
  return source.slice(start, end + 1);
}

describe('Sidebar — lamba rayı ölçülen yükseklikten (US2, U7, S8)', () => {
  beforeEach(() => {
    // mid720: art pixel 2, tier mid/mid → lamp 50 art pixels (100 CSS px).
    vi.stubGlobal('innerWidth', 1280);
    vi.stubGlobal('innerHeight', 720);
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    FakeResizeObserver.instances = [];
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('decor_hidden_attribute_set_when_not_fitting', () => {
    const { container } = renderSidebar(vi.fn());
    const { sidebar, nav } = sidebarParts(container);
    // 300 (content) + 100 (lamp) = 400 > 352 → lamp hidden.
    setMeasured(sidebar, nav, 352, 300);
    const observer = latestObserver();
    expect(observer.targets).toContain(sidebar);
    expect(observer.targets).toContain(nav);
    observer.fire();
    expect(sidebar.dataset.decor).toBe('off');
  });

  it('observer_callback_recomputes_decor_fit', () => {
    const { container } = renderSidebar(vi.fn());
    const { sidebar, nav } = sidebarParts(container);

    setMeasured(sidebar, nav, 500, 300); // 300 + 100 = 400 ≤ 500
    latestObserver().fire();
    expect(sidebar.dataset.decor).toBe('on');

    setMeasured(sidebar, nav, 500, 450); // 450 + 100 = 550 > 500
    latestObserver().fire();
    expect(sidebar.dataset.decor).toBe('off');

    setMeasured(sidebar, nav, 600, 450); // 550 ≤ 600
    latestObserver().fire();
    expect(sidebar.dataset.decor).toBe('on');
  });

  it('eight_cloned_items_fit_without_decor_overlap', () => {
    const { container } = renderSidebar(vi.fn());
    const { sidebar, nav } = sidebarParts(container);
    const template = nav.firstElementChild;
    if (template === null) throw new Error('nav item missing');
    // Harness cloning (not a product hook): 8 items stand for the future full menu.
    while (nav.children.length < 8) nav.appendChild(template.cloneNode(true));
    // mid720: 8 items = 197 art px (394 CSS px); the list is as large as its own content.
    setMid720Chrome(container);
    setMeasured(sidebar, nav, 352 * 2, 197 * 2);
    latestObserver().fire();
    expect(nav.children.length).toBe(8);
    // List first: the item is not hidden, the rail is hidden; only a single lantern fits the remaining space (data-decor=lamp).
    expect(sidebar.dataset.decor).toBe('lamp');
    // In a sidebar so short that even the lantern does not fit there is no decor (invisible/zero height).
    setMeasured(sidebar, nav, 330 * 2, 197 * 2);
    latestObserver().fire();
    expect(sidebar.dataset.decor).toBe('off');
  });

  it('frame_padding_is_subtracted_from_sidebar_height', () => {
    const { container } = renderSidebar(vi.fn());
    const { sidebar, nav } = sidebarParts(container);
    const template = nav.firstElementChild;
    if (template === null) throw new Error('nav item missing');
    while (nav.children.length < 8) nav.appendChild(template.cloneNode(true));
    // Smithy `.bs-frame`/`.bs-side` vertical padding is 7+7 art px; px=2 → 28 CSS px.
    sidebar.style.paddingTop = '14px';
    sidebar.style.paddingBottom = '14px';
    setMid720Chrome(container);
    // mid768 + 8 items: clientHeight 376 art px (752 CSS), content box 724 CSS;
    // list 394 + rail 100 + chrome 234 = 728 > 724 → rail OFF (the old formula did not count padding, so it said 728 ≤ 752
    // and opened the rail); a single lantern (64) 692 ≤ 724 fits → `lamp`.
    setMeasured(sidebar, nav, 752, 394);
    latestObserver().fire();
    expect(nav.children.length).toBe(8);
    expect(sidebar.dataset.decor).toBe('lamp');
  });

  it('navlist_scrolls_in_place_when_content_does_not_fit', () => {
    const css = readShellCss();
    const rule = cssRule(css, '.bs-navlist');
    // When the list fits it asks for as much room as its content, but at very short heights
    // it scrolls INSIDE ITSELF (html does not overflow; items are keyboard
    // reachable). Measurement continues unchanged via `scrollHeight`: decor is hidden
    // first, the list content does not disappear.
    expect(rule).toContain('flex: 0 1 auto');
    expect(rule).not.toContain('flex: 0 0 auto');
    expect(rule).toContain('min-height: 0');
    expect(rule).toContain('overflow-y: auto');
    // Lamp visibility depends on the measurement decision (data-decor), not only the height tier.
    expect(css).toContain("[data-decor='on'] .bs-decor");
    // When the rail does not fit a single lantern + round light is drawn; it overrides the compact/short hiding only in the `lamp` state.
    const lamp = cssRule(css, "html .bs-side[data-decor='lamp'] .bs-decor");
    expect(lamp).toContain('display: block !important');
    expect(lamp).toContain('var(--bs-art-lantern)');
    expect(lamp).toContain('var(--bs-art-glow-s)');
    expect(css).not.toContain("[data-height='tall']:not([data-layout='compact']) .bs-decor");
  });
});

/**
 * (matrix `unreachable-overflow` + `rect-overlap`): in an overflowing menu a VISIBLE
 * scrollbar; an item outside the visible area is not drawn as a half plate and
 * `.bs-sep` is not counted over any visible menu item.
 *
 * The measurement rule reads the `scrollbar-width` + `::-webkit-scrollbar` state; so
 * the contract is tested from the file (real WebView2 measurement is done separately).
 */
describe('Sidebar — taşma: görünür kaydırma çubuğu ve kırpılan öğe (U7)', () => {
  beforeEach(() => {
    vi.stubGlobal('innerWidth', 1280);
    vi.stubGlobal('innerHeight', 720);
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    FakeResizeObserver.instances = [];
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('nav_overflow_attribute_toggles_with_measured_overflow', () => {
    const { container } = renderSidebar(vi.fn());
    const { sidebar, nav } = sidebarParts(container);

    setNavBox(nav, 100, 240, 500);
    navOverflowObserver(sidebar).fire();
    expect(sidebar.dataset.navOverflow).toBe('on');

    setNavBox(nav, 100, 240, 240);
    navOverflowObserver(sidebar).fire();
    expect(sidebar.dataset.navOverflow).toBe('off');
  });

  it('nav_scrollbar_visible_only_when_overflowing', () => {
    const css = readShellCss();

    // Non-overflowing everyday menu: the bar is hidden (current behavior is preserved).
    const base = cssRule(css, '.bs-navlist');
    expect(base).toContain('scrollbar-width: none');
    expect(cssRule(css, '.bs-navlist::-webkit-scrollbar')).toContain('display: none');

    // Overflow: a really visible bar — both signals of the measurement rule are on.
    const on = cssRule(css, ".bs-side[data-nav-overflow='on'] .bs-navlist");
    expect(on).toContain('scrollbar-width: auto');
    expect(on).toContain('scrollbar-gutter: stable');
    const bar = cssRule(css, ".bs-side[data-nav-overflow='on'] .bs-navlist::-webkit-scrollbar");
    expect(bar).toContain('display: block');
    // Color, width and corner come from a single root pattern; navlist does not copy them.
    expect(cssRule(css, '*::-webkit-scrollbar')).toContain('width: var(--bs-scrollbar-w)');
    expect(cssRule(css, '*::-webkit-scrollbar-track')).toContain('var(--bs-color-scrollbar-track)');
    expect(cssRule(css, '*::-webkit-scrollbar-thumb')).toContain(
      'background: var(--bs-color-scrollbar-thumb)',
    );
    expect(css).not.toMatch(/html\[data-style='minimal'\] \.bs-navlist::-webkit-scrollbar-thumb/);
  });

  it('separator_never_covers_nav_items', () => {
    const { container } = renderSidebar(vi.fn());
    const { sidebar, nav } = sidebarParts(container);
    const links = Array.from(nav.querySelectorAll<HTMLElement>(':scope > li > a.bs-nav'));
    expect(links.length).toBeGreaterThanOrEqual(2);
    const first = links[0];
    const second = links[1];
    if (first === undefined || second === undefined) throw new Error('nav links missing');
    const firstItem = first.parentElement;
    const secondItem = second.parentElement;
    if (firstItem === null || secondItem === null) throw new Error('nav items missing');

    setNavBox(nav, 100, 200, 260); // list between 100..300, content overflows
    first.getBoundingClientRect = () => boxAt(0, 120, 80, 60); // center 150 → visible
    second.getBoundingClientRect = () => boxAt(0, 280, 80, 60); // center 310 → clipped
    navOverflowObserver(sidebar).fire();

    expect(sidebar.dataset.navOverflow).toBe('on');
    expect(firstItem.getAttribute('data-clipped')).toBeNull();
    expect(secondItem.getAttribute('data-clipped')).toBe('true');

    // Contract: a clipped item is neither painted nor clickable; the separator takes no hits (the line is in ::before).
    const css = readShellCss();
    const clippedRule = cssRule(
      css,
      ".bs-side[data-nav-overflow='on'] .bs-navlist > li[data-clipped='true']",
    );
    expect(clippedRule).toContain('opacity: 0');
    expect(clippedRule).toContain('pointer-events: none');
    const sep = cssRule(css, '.bs-sep');
    expect(sep).toContain('pointer-events: none');
    expect(sep).not.toContain('background');
    expect(cssRule(css, '.bs-sep::before')).toContain('background: linear-gradient');
  });
});

/**
 * On a short window the sidebar degrades gracefully. Order: decor fades (`useDecorFit`), the sign shrinks,
 * item spacing tightens, then the list scrolls with a thin bar and fades at the edge; the label font does not shrink.
 */
describe('Sidebar — kısa pencerede zarif iniş (A4)', () => {
  beforeEach(() => {
    vi.stubGlobal('innerWidth', 1280);
    vi.stubGlobal('innerHeight', 720);
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    FakeResizeObserver.instances = [];
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    setLanguage('en');
  });

  it('every_nav_label_fits_the_plaque_in_both_languages_without_a_shrunk_variant', () => {
    // 3 list items + contextual Reading (if a book is open): even the most crowded menu fits the plate.
    window.localStorage.setItem('bs.lastBook', 'b1');
    for (const language of ['en', 'tr'] as const) {
      setLanguage(language);
      const { container, unmount } = renderSidebar(vi.fn());
      const labels = Array.from(container.querySelectorAll('.bs-navlist .bs-lb')).map(
        (node) => node.textContent ?? '',
      );
      expect(labels.length).toBe(4);
      for (const label of labels)
        expect(label.length, `${language}:${label}`).toBeLessThanOrEqual(12);
      expect(container.querySelector('[data-long]')).toBeNull();
      unmount();
    }
    expect(readShellCss()).not.toContain('data-long');
  });

  it('fade_edges_follow_the_scroll_position', () => {
    const box = (scrollTop: number): Parameters<typeof fadeEdges>[0] => ({
      scrollTop,
      clientHeight: 200,
      scrollHeight: 400,
    });
    expect(fadeEdges(box(0), true)).toBe('bottom');
    expect(fadeEdges(box(100), true)).toBe('both');
    expect(fadeEdges(box(200), true)).toBe('top');
    expect(fadeEdges(box(0), false)).toBe('none');
  });

  it('nav_gets_a_fade_attribute_from_the_measured_scroll_state', () => {
    const { container } = renderSidebar(vi.fn());
    const { sidebar, nav } = sidebarParts(container);
    setNavBox(nav, 100, 240, 500);
    navOverflowObserver(sidebar).fire();
    expect(nav.dataset.fade).toBe('bottom');
    nav.scrollTop = 130;
    fireEvent.scroll(nav);
    expect(nav.dataset.fade).toBe('both');
    setNavBox(nav, 100, 240, 240);
    navOverflowObserver(sidebar).fire();
    expect(nav.dataset.fade).toBe('none');
  });

  it('css_uses_a_thin_trackless_scrollbar_with_soft_edge_fades_and_no_arrow_buttons', () => {
    const css = readShellCss();
    const bar = cssRule(css, ".bs-side[data-nav-overflow='on'] .bs-navlist::-webkit-scrollbar");
    expect(bar).toContain('display: block');
    expect(bar).toContain('width: calc(var(--bs-px) * 3)');
    // The root `scrollbar-color` switches Chromium to the standard (arrowed) bar; `auto` is required for the custom thin bar.
    expect(cssRule(css, ".bs-side[data-nav-overflow='on'] .bs-navlist")).toContain(
      'scrollbar-color: auto',
    );
    const track = cssRule(
      css,
      ".bs-side[data-nav-overflow='on'] .bs-navlist::-webkit-scrollbar-track",
    );
    expect(track).toContain('background: transparent');
    expect(css).not.toContain('.bs-navlist::-webkit-scrollbar-button');
    for (const edge of ['bottom', 'top', 'both']) {
      const rule = cssRule(readFadeCss(), `.bs-navlist[data-fade='${edge}']`);
      expect(rule, edge).toContain('mask-image: linear-gradient');
      expect(rule, edge).toContain('transparent');
      expect(rule, edge).not.toMatch(/#[0-9a-fA-F]{3,6}\b|\d+px/);
    }
  });

  it('short_height_squeezes_item_spacing_but_keeps_the_plaque_height', () => {
    const css = readShellCss();
    const squeeze = cssRule(
      css,
      "html[data-height='short'] .bs-navlist,\nhtml[data-height='mid'][data-layout='compact'] .bs-navlist",
    );
    expect(squeeze).toContain('gap: 0');
    expect(squeeze).toContain('margin-top: calc(var(--bs-px) * 3)');
    // The plate sprite is not squeezed (art-squash): the height rule changes only the compact size.
    expect(css).not.toContain("html[data-height='short'] .bs-nav {");
    // Order: decor fades by height tier and measurement, the sign shrinks.
    expect(css).toContain("html[data-height='short'] .bs-decor");
    expect(css).toContain("html[data-height='short']:not([data-layout='compact']) .bs-sign");
  });
});

describe('Sidebar — kısa pencerede tabela ölçümle söner (A4)', () => {
  beforeEach(() => {
    // mid720: art pixel 2, tier mid/mid → wide sign 68 art px (136 CSS px).
    vi.stubGlobal('innerWidth', 1280);
    vi.stubGlobal('innerHeight', 720);
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    FakeResizeObserver.instances = [];
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sign_stays_when_the_list_and_chrome_fit_and_drops_when_they_do_not', () => {
    const { container } = renderSidebar(vi.fn());
    const { sidebar, nav } = sidebarParts(container);
    const template = nav.firstElementChild;
    if (template === null) throw new Error('nav item missing');
    while (nav.children.length < 8) nav.appendChild(template.cloneNode(true));
    setMid720Chrome(container);

    // 8 items 394 + sign 136 + chrome 98 (excluding the sign) = 628 ≤ 704: the sign stays.
    setMeasured(sidebar, nav, 352 * 2, 197 * 2);
    latestObserver().fire();
    expect(sidebar.dataset.sign).toBe('on');

    // When the sidebar drops to 600, 628 > 600: the sign fades and the decision comes from measurement (not the item count).
    setMeasured(sidebar, nav, 600, 197 * 2);
    latestObserver().fire();
    expect(sidebar.dataset.sign).toBe('off');
  });

  it('css_hides_the_sign_only_in_smithy_and_after_the_decor', () => {
    const css = readShellCss();
    const rule = cssRule(css, "html[data-style='smithy'] .bs-side[data-sign='off'] .bs-sign");
    expect(rule).toContain('display: none');
  });
});
