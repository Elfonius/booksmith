// @vitest-environment jsdom
// Side panel contract — tabs, empty states and click-to-go.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { useState, type ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { t } from '../../i18n';
import {
  ReaderPanel,
  THUMB_LIVE_LIMIT,
  type ReaderPanelProps,
  type ReaderPanelTab,
  type ReaderThumbnailSource,
} from './ReaderPanel';

const readerCss = readFileSync(resolve(process.cwd(), 'src/styles/reader.css'), 'utf8');

afterEach(() => {
  cleanup();
});

const BASE: ReaderPanelProps = {
  open: true,
  tab: 'toc',
  onTab: vi.fn(),
  onClose: vi.fn(),
  outline: [],
  bookmarks: [],
  notes: [],
  currentPage: 1,
  pageCount: 0,
  thumbnails: null,
  bookmarkedHere: false,
  onGoToPage: vi.fn(),
  onToggleBookmark: vi.fn(),
  onRemoveBookmark: vi.fn(),
};

function renderPanel(over: Partial<ReaderPanelProps> = {}): void {
  render(<ReaderPanel {...BASE} {...over} />);
}

function panel(): HTMLElement {
  return screen.getByRole('dialog', { name: t('rd.panel.label') });
}

function StatefulPanel(): ReactElement {
  const [tab, setTab] = useState<ReaderPanelTab>('toc');
  return (
    <ReaderPanel
      {...BASE}
      tab={tab}
      onTab={setTab}
      outline={[{ title: 'Chapter one', page: 4, depth: 0, children: [] }]}
    />
  );
}

/** Fake engine: counts concurrent draws, rejects on abort. */
function fakeThumbnailSource(pageCount: number): {
  thumbnails: ReaderThumbnailSource;
  maxLive: () => number;
} {
  let live = 0;
  let max = 0;
  const thumbnails: ReaderThumbnailSource = {
    pageCount,
    renderThumbnail(_pageNumber, canvas, { signal }) {
      live += 1;
      max = Math.max(max, live);
      canvas.width = 30;
      canvas.height = 42;
      return new Promise<void>((resolve, reject) => {
        const finish = (): void => {
          signal.removeEventListener('abort', onAbort);
          live -= 1;
        };
        const onAbort = (): void => {
          finish();
          reject(new Error('aborted'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        setTimeout(() => {
          if (signal.aborted) return;
          finish();
          resolve();
        }, 0);
      });
    },
  };
  return { thumbnails, maxLive: () => max };
}

describe('ReaderPanel (ADR-042)', () => {
  it('renders a tablist with four icon tabs and a tabpanel', () => {
    renderPanel();
    const tabs = within(panel()).getAllByRole('tab');
    expect(tabs.map((tab) => tab.getAttribute('data-tab'))).toEqual([
      'toc',
      'bm',
      'thumbs',
      'notes',
    ]);
    expect(tabs.map((tab) => tab.getAttribute('aria-selected'))).toEqual([
      'true',
      'false',
      'false',
      'false',
    ]);
    expect(tabs[0]?.getAttribute('aria-controls')).toBe('bs-rd-panel-body');
    expect(within(panel()).getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(
      'bs-rd-tab-toc',
    );
  });

  it('shows the guide empty state when the outline is empty', () => {
    renderPanel();
    expect(within(panel()).getByText(t('rd.toc.empty'))).toBeTruthy();
  });

  it('clicking an outline item calls onGoToPage', () => {
    const onGoToPage = vi.fn();
    renderPanel({
      outline: [
        {
          title: 'Part',
          page: 1,
          depth: 0,
          children: [{ title: 'Chapter', page: 6, depth: 1, children: [] }],
        },
      ],
      onGoToPage,
    });
    fireEvent.click(within(panel()).getByRole('button', { name: /Chapter/ }));
    expect(onGoToPage).toHaveBeenCalledWith(6);
  });

  it('bookmarks tab lists pages, goes to page, removes and keeps an empty state', () => {
    const onGoToPage = vi.fn();
    const onRemoveBookmark = vi.fn();
    const onToggleBookmark = vi.fn();
    const { rerender } = render(
      <ReaderPanel
        {...BASE}
        tab="bm"
        bookmarks={[{ id: 'bm1', page: 3, label: 'Settlement', created_at: '2026-11-10' }]}
        onGoToPage={onGoToPage}
        onRemoveBookmark={onRemoveBookmark}
        onToggleBookmark={onToggleBookmark}
      />,
    );
    // Row: page label ONCE + note/label if any; remove is a separate target.
    expect(within(panel()).getAllByText(t('rd.page.n', { page: 3 }))).toHaveLength(1);
    const row = within(panel()).getByRole('button', { name: /Settlement/ });
    expect(row.textContent).toContain(t('rd.page.n', { page: 3 }));
    const remove = within(panel()).getByRole('button', { name: t('rd.bm.del') });
    expect(remove.textContent?.trim()).toBe('');
    expect(remove.getAttribute('title')).toBe(t('rd.bm.del'));

    fireEvent.click(row);
    expect(onGoToPage).toHaveBeenCalledWith(3);
    onGoToPage.mockClear();
    fireEvent.click(remove);
    expect(onRemoveBookmark).toHaveBeenCalledWith('bm1');
    expect(onGoToPage).not.toHaveBeenCalled();
    fireEvent.click(within(panel()).getByRole('button', { name: t('rd.bm.add') }));
    expect(onToggleBookmark).toHaveBeenCalledTimes(1);

    rerender(<ReaderPanel {...BASE} tab="bm" />);
    expect(within(panel()).getByText(t('rd.bm.empty'))).toBeTruthy();
    expect(within(panel()).getByText(t('rd.bm.empty.how'))).toBeTruthy();
  });

  it('bookmarks_tab_has_one_current_page_action_above_a_divider_and_the_full_list', () => {
    const onToggleBookmark = vi.fn();
    const { rerender } = render(
      <ReaderPanel
        {...BASE}
        tab="bm"
        currentPage={1}
        bookmarkedHere
        bookmarks={[{ id: 'bm1', page: 1, label: null, created_at: '2026-11-10' }]}
        onToggleBookmark={onToggleBookmark}
      />,
    );

    // On top, a SINGLE action only for the current page: "Remove bookmark".
    const action = within(panel()).getByRole('button', { name: t('rd.bm.remove') });
    expect(within(panel()).queryByRole('button', { name: t('rd.bm.add') })).toBeNull();
    const divider = panel().querySelector<HTMLElement>('.bs-rd-pnl-sep');
    const heading = within(panel()).getByText(t('rd.bm.h'));
    const list = panel().querySelector<HTMLElement>('.bs-rd-pnl-list');
    if (divider === null || list === null) throw new Error('The bookmark layout is incomplete.');

    // Layout: action → separator → "Bookmarks in this book" heading → full list.
    const follows = (first: Node, second: Node): boolean =>
      (first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(follows(action, divider)).toBe(true);
    expect(follows(divider, heading)).toBe(true);
    expect(follows(heading, list)).toBe(true);

    // The current page's bookmark appears ONCE in the list and is marked with aria-current.
    const rows = list.querySelectorAll<HTMLElement>('.bs-rd-pnl-item');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.getAttribute('aria-current')).toBe('true');
    expect(rows[0]?.textContent).toContain(t('rd.page.n', { page: 1 }));
    expect(within(panel()).getAllByText(t('rd.page.n', { page: 1 }))).toHaveLength(1);
    fireEvent.click(action);
    expect(onToggleBookmark).toHaveBeenCalledTimes(1);

    // Even with no bookmark there is a single action on top: "Bookmark this page".
    rerender(
      <ReaderPanel {...BASE} tab="bm" currentPage={1} bookmarks={[]} bookmarkedHere={false} />,
    );
    expect(within(panel()).getAllByRole('button', { name: t('rd.bm.add') })).toHaveLength(1);
    expect(within(panel()).queryByRole('button', { name: t('rd.bm.remove') })).toBeNull();
    expect(within(panel()).getByText(t('rd.bm.empty'))).toBeTruthy();
  });

  it('bookmark row shows the page label once when the bookmark has no note', () => {
    renderPanel({
      tab: 'bm',
      bookmarks: [{ id: 'bm1', page: 1, label: null, created_at: '2026-11-10' }],
    });
    expect(within(panel()).getAllByText(t('rd.page.n', { page: 1 }))).toHaveLength(1);
    // A row with no label has no second "Page 1"; the remove button is icon-only.
    expect(within(panel()).queryAllByText(t('rd.page.n', { page: 1 }))).toHaveLength(1);
    const remove = within(panel()).getByRole('button', { name: t('rd.bm.del') });
    expect(remove.textContent?.trim()).toBe('');
    // Row and remove target are separate columns: the icon does not overlap the text.
    expect(readerCss).toMatch(
      /\.bs-rd-pnl-row\s*\{[^}]*display:\s*flex;[^}]*align-items:\s*center;[^}]*gap:\s*calc\(var\(--bs-px\) \* 2\)/s,
    );
    expect(readerCss).toMatch(
      /\.bs-rd-pnl-row \.bs-rd-pnl-item\s*\{[^}]*flex:\s*1 1 auto;[^}]*min-width:\s*0/s,
    );
    expect(readerCss).toMatch(/\.bs-rd-pnl-del\s*\{[^}]*flex:\s*none/s);
    // The icon box is as big as the glyph box: 10 art boxes overflowed and overlapped the label.
    expect(readerCss).toMatch(
      /\.bs-rd-pnl-add \.bs-ic\s*\{[^}]*width:\s*calc\(var\(--bs-px\) \* 16\)/s,
    );
  });

  it('shows the Apprentice tab only when available and renders its content', () => {
    const { rerender } = render(
      <ReaderPanel
        {...BASE}
        tab="apprentice"
        apprenticeAvailable
        apprentice={<p data-testid="apprentice-content" />}
      />,
    );
    const tabs = within(panel()).getAllByRole('tab');
    expect(tabs.map((tab) => tab.getAttribute('data-tab'))).toEqual([
      'toc',
      'bm',
      'thumbs',
      'notes',
      'apprentice',
    ]);
    expect(within(panel()).getByRole('tab', { name: t('cirak.tab') })).toBeTruthy();
    expect(within(panel()).getByTestId('apprentice-content')).toBeTruthy();

    rerender(<ReaderPanel {...BASE} />);
    expect(within(panel()).queryByRole('tab', { name: t('cirak.tab') })).toBeNull();
    expect(within(panel()).getAllByRole('tab')).toHaveLength(4);
  });

  it('notes tab shows quote/note with page and keeps an empty state', () => {
    const onGoToPage = vi.fn();
    const { rerender } = render(
      <ReaderPanel
        {...BASE}
        tab="notes"
        notes={[
          {
            id: 'h1',
            page: 5,
            kind: 'highlight',
            quote: 'The quiet forge',
            note: 'A reminder',
            color: 'yellow',
            created_at: '2026-11-10',
          },
        ]}
        onGoToPage={onGoToPage}
      />,
    );
    expect(within(panel()).getByText('The quiet forge')).toBeTruthy();
    expect(within(panel()).getByText('A reminder')).toBeTruthy();
    fireEvent.click(within(panel()).getByRole('button', { name: /The quiet forge/ }));
    expect(onGoToPage).toHaveBeenCalledWith(5);

    rerender(<ReaderPanel {...BASE} tab="notes" />);
    expect(within(panel()).getByText(t('rd.notes.empty'))).toBeTruthy();
  });

  it('notes tab rows carry the highlight colour chip with its meaning label (W3.1)', () => {
    const row = (id: string, kind: string, color: string | null) => ({
      id,
      page: 2,
      kind,
      quote: `quote ${id}`,
      note: null,
      color,
      created_at: '2026-11-12',
    });
    renderPanel({
      tab: 'notes',
      notes: [
        row('a', 'highlight', 'green'),
        row('b', 'highlight', 'purple'),
        row('c', 'highlight', null),
        row('d', 'highlight', 'not-a-colour'),
        row('e', 'page_note', null),
      ],
    });
    const chips = Array.from(panel().querySelectorAll<HTMLElement>('.bs-rd-hl-drop'));
    // Only highlight rows carry a chip; an unknown/empty color falls back to the default yellow.
    expect(chips.map((chip) => chip.dataset.c)).toEqual(['green', 'purple', 'yellow', 'yellow']);
    // Color alone does not carry meaning: every chip writes the meaning label.
    expect(chips.map((chip) => chip.getAttribute('aria-label'))).toEqual([
      t('lib.hl.green'),
      t('lib.hl.purple'),
      t('lib.hl.yellow'),
      t('lib.hl.yellow'),
    ]);
  });

  it('arrow keys move between tabs and escape closes the panel', () => {
    const onTab = vi.fn();
    const onClose = vi.fn();
    renderPanel({ onTab, onClose });
    const tabs = within(panel()).getAllByRole('tab');
    fireEvent.keyDown(tabs[0] as HTMLElement, { key: 'ArrowRight' });
    expect(onTab).toHaveBeenCalledWith('bm');
    fireEvent.keyDown(panel(), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('switches the tabpanel content on selection', () => {
    render(<StatefulPanel />);
    const tabs = within(panel()).getAllByRole('tab');
    fireEvent.click(tabs[3] as HTMLElement);
    expect((tabs[3] as HTMLElement).getAttribute('aria-selected')).toBe('true');
    expect(within(panel()).getByText(t('rd.notes.empty'))).toBeTruthy();
  });

  it('thumbnails_tab_marks_the_current_page_and_goes_on_click', async () => {
    const onGoToPage = vi.fn();
    const source = fakeThumbnailSource(500);
    renderPanel({
      tab: 'thumbs',
      pageCount: 500,
      currentPage: 250,
      thumbnails: source.thumbnails,
      onGoToPage,
    });

    const scroll = panel().querySelector<HTMLElement>('.bs-rd-thumbscroll');
    if (scroll === null) throw new Error('The thumbnail scroller is missing.');
    await waitFor(() => expect(scroll.scrollTop).toBeGreaterThan(0));

    const current = await within(panel()).findByRole('button', {
      name: t('rd.page.n', { page: 250 }),
    });
    expect(current.getAttribute('aria-current')).toBe('true');
    fireEvent.click(current);
    expect(onGoToPage).toHaveBeenCalledWith(250);
  });

  it('thumbnails_tab_keeps_live_canvases_at_the_limit_for_500_pages', async () => {
    const source = fakeThumbnailSource(500);
    renderPanel({
      tab: 'thumbs',
      pageCount: 500,
      currentPage: 250,
      thumbnails: source.thumbnails,
    });

    await waitFor(() =>
      expect(panel().querySelectorAll('canvas[data-bs-thumb-canvas]').length).toBeGreaterThan(0),
    );
    expect(panel().querySelectorAll('canvas[data-bs-thumb-canvas]').length).toBeLessThanOrEqual(
      THUMB_LIVE_LIMIT,
    );
    expect(source.maxLive()).toBeLessThanOrEqual(THUMB_LIVE_LIMIT);
  });

  it('thumbnails_tab_arrow_keys_move_between_pages', async () => {
    const source = fakeThumbnailSource(80);
    renderPanel({
      tab: 'thumbs',
      pageCount: 80,
      currentPage: 40,
      thumbnails: source.thumbnails,
    });
    const current = await within(panel()).findByRole('button', {
      name: t('rd.page.n', { page: 40 }),
    });
    current.focus();
    fireEvent.keyDown(current, { key: 'ArrowDown' });
    await waitFor(() =>
      expect(document.activeElement?.getAttribute('data-bs-thumb-page')).toBe('41'),
    );
  });

  it('thumbnails_tab_shows_a_guide_when_no_source_is_open', () => {
    renderPanel({ tab: 'thumbs' });
    expect(within(panel()).getByText(t('rd.thumbs.empty'))).toBeTruthy();
  });

  it('renders nothing inside a hidden host when closed', () => {
    renderPanel({ open: false });
    expect(screen.queryByRole('dialog', { name: t('rd.panel.label') })).toBeNull();
    expect(document.getElementById('bs-rd-panel')?.hasAttribute('hidden')).toBe(true);
  });

  /**
   * Contract: jsdom does not measure layout; that the panel is a SEPARATE grid column
   * (not an overlay/absolute) is verified from the CSS and DOM structure.
   * The scene stays in the remaining `minmax(0, 1fr)` column, and the column goes away when the panel closes.
   */
  it('panel is an in-flow grid column in every layout, never an overlay', () => {
    const openRule = /\.bs-rd\[data-panel-open='1'\]\s*\{([^}]*)\}/.exec(readerCss);
    expect(openRule).not.toBeNull();
    const openBody = openRule?.[1] ?? '';
    expect(openBody).toMatch(
      /grid-template-columns:\s*var\(--bs-rd-strip-w\)\s+minmax\(0,\s*1fr\)\s+var\(--bs-rd-panel-w\)/,
    );
    expect(openBody).toMatch(/grid-template-areas:\s*'strip stage panel'/);

    // The narrow/inch tier also keeps the panel as a column; there is no old overlay rule.
    const compactRule =
      /html\[data-layout='compact'\] \.bs-rd\[data-panel-open='1'\]\s*\{([^}]*)\}/.exec(readerCss);
    expect(compactRule).not.toBeNull();
    const compactBody = compactRule?.[1] ?? '';
    expect(compactBody).toMatch(/--bs-rd-panel-w:\s*calc\(var\(--bs-px\) \* \d+\)/);
    expect(compactBody).not.toMatch(/grid-template-columns/);
    expect(readerCss).not.toMatch(/\.bs-rd-panelhost[^{]*\{[^}]*position:\s*absolute/s);

    const hostRule = /\.bs-rd-panelhost\s*\{([^}]*)\}/.exec(readerCss);
    expect(hostRule?.[1]).toMatch(/grid-area:\s*panel/);
    expect(hostRule?.[1]).toMatch(/display:\s*flex/);
  });
  /**
   * Tab icons are the same 16×16 multicolor family as the sidebar (only the name in the DOM),
   * the body sits inside the Smithy parchment frame (`bs-rd-pframe`), and empty states carry an 80×80
   * sprite with guiding text (the sprite is hidden via CSS in Minimal).
   */
  it('tabs use the sprite family names and the body sits in the parchment frame', () => {
    renderPanel({ apprenticeAvailable: true, apprentice: <p>x</p> });
    const names = Array.from(panel().querySelectorAll<HTMLElement>('[role="tab"] .bs-ic')).map(
      (icon) => icon.getAttribute('data-ic'),
    );
    expect(names).toEqual(['toc', 'markline', 'thumbs', 'quill', 'spark']);
    expect(panel().querySelector('.bs-pix')).toBeNull();
    const frame = panel().querySelector('.bs-rd-pframe');
    expect(frame?.querySelector('[role="tabpanel"]')).not.toBeNull();
  });

  it('empty states show an 80x80 sprite above the guidance text on every tab', () => {
    const expected: Array<[ReaderPanelTab, string]> = [
      ['toc', 'collections'],
      ['bm', 'bookmarks'],
      ['thumbs', 'collections'],
      ['notes', 'notes'],
    ];
    for (const [tab, sprite] of expected) {
      renderPanel({ tab });
      const block = panel().querySelector('.bs-rd-pnl-emptyblk');
      expect(block, tab).not.toBeNull();
      const image = block?.querySelector('img.bs-empty-sprite');
      expect(image?.getAttribute('src'), tab).toBe(`/art/common/empty/empty-${sprite}.png`);
      expect(image?.getAttribute('aria-hidden'), tab).toBe('true');
      expect(block?.querySelector('.bs-rd-pnl-empty'), tab).not.toBeNull();
      cleanup();
    }
  });

  it('smithy rules: plaque tabs, 16-art-pixel icons, 5-tab panel stays wide, Sade keeps its widths', () => {
    // Tab and close icon are 16 art pixels (whole multiple; no 12/10 downscale).
    expect(readerCss).toMatch(/\.bs-rd-tab \.bs-ic\s*\{[^}]*width:\s*calc\(var\(--bs-px\) \* 16\)/);
    expect(readerCss).toMatch(
      /\.bs-rd-pclose \.bs-ic\s*\{[^}]*width:\s*calc\(var\(--bs-px\) \* 16\)/,
    );
    // With five tabs the Smithy panel is 150; scope is Smithy + `data-panel-wide` only.
    expect(readerCss).toMatch(
      /html\[data-style='smithy'\] \.bs-rd\[data-panel-open='1'\]\[data-panel-wide='1'\]\s*\{\s*--bs-rd-panel-w:\s*calc\(var\(--bs-px\) \* 150\)/,
    );
    // Minimal tiers are unchanged (130 / 140).
    expect(readerCss).toMatch(
      /html\[data-layout='mid'\] \.bs-rd\[data-panel-open='1'\]\s*\{\s*--bs-rd-panel-w:\s*calc\(var\(--bs-px\) \* 130\)/,
    );
    // The selected tab/row uses the `btn` plate, hover `label-hover`.
    expect(readerCss).toMatch(
      /\.bs-rd-tab\[aria-selected='true'\][^{]*\{[^}]*--bs-9:\s*var\(--bs-art-btn\)/,
    );
    expect(readerCss).toMatch(
      /\.bs-rd-pnl-item:hover\s*\{[^}]*--bs-9:\s*var\(--bs-art-label-hover\)/,
    );
  });
});
