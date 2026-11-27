// @vitest-environment jsdom
// Tiered, labeled reader toolbar. Without wiring to Reader's full screen it tests
// only the bar's own contract:
//   >1100 labeled · <=1100 unlabeled · <=780 Full screen in More ·
//   <=560 Highlight and Note in More. Panel stays in the bar at every tier.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useRef, type ReactElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { t } from '../../i18n';
import { ReaderToolbar } from './Toolbar';

afterEach(() => {
  cleanup();
});

function Harness({
  lookOpen = false,
  onLook = vi.fn(),
}: {
  lookOpen?: boolean;
  onLook?: (button: HTMLButtonElement) => void;
} = {}): ReactElement {
  const barRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLButtonElement>(null);
  const noteRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLButtonElement>(null);
  return (
    <div className="bs-rd-bar" role="toolbar" aria-label={t('rd.bar.label')} ref={barRef}>
      <div className="bs-rd-grp bs-rd-g-r">
        <ReaderToolbar
          barRef={barRef}
          searchOpen={false}
          fullscreen={false}
          lookOpen={lookOpen}
          panelOpen={false}
          ambienceOn={false}
          focusOn={false}
          highlightHintVisible={false}
          searchButtonRef={searchRef}
          noteButtonRef={noteRef}
          panelButtonRef={panelRef}
          onToggleSearch={vi.fn()}
          onHighlight={vi.fn()}
          onNote={vi.fn()}
          onTogglePanel={vi.fn()}
          onLook={onLook}
          onToggleFullscreen={vi.fn()}
          onAmb={vi.fn()}
          onFocus={vi.fn()}
          onHelp={vi.fn()}
        />
      </div>
    </div>
  );
}

function bar(): HTMLElement {
  return screen.getByRole('toolbar', { name: t('rd.bar.label') });
}

function acts(): string[] {
  return Array.from(bar().querySelectorAll('[data-act]')).map(
    (node) => node.getAttribute('data-act') ?? '',
  );
}

async function setBarWidth(widthCss: number): Promise<void> {
  Object.defineProperty(bar(), 'clientWidth', {
    configurable: true,
    get: () => widthCss,
  });
  await act(async () => {
    window.dispatchEvent(new Event('resize'));
  });
}

describe('ReaderToolbar (ADR-042)', () => {
  it('wide_toolbar_labels_primary_buttons_and_keeps_more_icon_only', () => {
    render(<Harness />);
    const labels = Array.from(bar().querySelectorAll<HTMLElement>('[data-act] .bs-rd-tb-l')).map(
      (node) => node.textContent,
    );
    expect(labels).toEqual([
      t('rd.search'),
      t('rd.highlight'),
      t('rd.note'),
      t('rd.panel'),
      t('rd.look'),
      t('rd.full'),
    ]);
    expect(within(bar()).getByRole('button', { name: t('rd.more') }).textContent).toBe('');
  });

  // Every control whose label is hidden has a visible hint attribute (the icon-only-has-title rule).
  it('every_toolbar_button_carries_a_tooltip_attribute_for_the_icon_only_tiers', () => {
    render(<Harness />);
    const buttons = Array.from(bar().querySelectorAll<HTMLElement>('button[data-act]'));
    expect(buttons.length).toBeGreaterThanOrEqual(6);
    for (const button of buttons) {
      expect((button.getAttribute('data-tooltip') ?? '').trim(), button.dataset.act).not.toBe('');
    }
  });

  it('medium_toolbar_hides_labels_and_keeps_accessible_names', async () => {
    render(<Harness />);
    await setBarWidth(1000);

    expect(bar().querySelectorAll('[data-act] .bs-rd-tb-l')).toHaveLength(0);
    for (const name of [
      t('rd.search'),
      t('rd.highlight'),
      t('rd.note'),
      t('rd.panel'),
      t('rd.look'),
      t('rd.full'),
    ]) {
      expect(within(bar()).getByRole('button', { name }).getAttribute('aria-label')).toBe(name);
    }
    expect(acts()).toEqual(['search', 'highlight', 'note', 'panel', 'look', 'full', 'more']);
  });

  it('narrow_toolbar_moves_fullscreen_into_more', async () => {
    render(<Harness />);
    await setBarWidth(700);

    expect(acts()).toEqual(['search', 'highlight', 'note', 'panel', 'look', 'more']);
    fireEvent.click(within(bar()).getByRole('button', { name: t('rd.more') }));
    expect(await screen.findByRole('menuitem', { name: t('rd.full') })).toBeTruthy();
  });

  it('tiny_toolbar_moves_highlight_note_and_fullscreen_into_more', async () => {
    render(<Harness />);
    await setBarWidth(500);

    expect(acts()).toEqual(['search', 'panel', 'look', 'more']);
    fireEvent.click(within(bar()).getByRole('button', { name: t('rd.more') }));
    for (const name of [
      t('rd.highlight'),
      t('rd.note'),
      t('rd.full'),
      t('rd.amb'),
      t('rd.focus'),
    ]) {
      expect(await screen.findByRole('menuitem', { name })).toBeTruthy();
    }
    expect(await screen.findByRole('menuitem', { name: new RegExp(t('rd.help')) })).toBeTruthy();
  });

  it('no_two_toolbar_buttons_share_a_glyph', () => {
    render(<Harness />);
    const glyphs = Array.from(
      bar().querySelectorAll<HTMLElement>('[data-act] .bs-ic[data-ic]'),
    ).map((node) => node.getAttribute('data-ic') ?? '');
    expect(glyphs).toHaveLength(7);
    expect(new Set(glyphs).size).toBe(glyphs.length);
    expect(glyphs).toContain('marker');
    expect(glyphs).toContain('pagenote');
    expect(glyphs).toContain('panel');
    expect(glyphs).toContain('aa');
    expect(glyphs).not.toContain('moon');
  });

  it('view_button_links_to_the_view_popover_and_reports_the_anchor', () => {
    const onLook = vi.fn();
    render(<Harness lookOpen onLook={onLook} />);
    const view = within(bar()).getByRole('button', { name: t('rd.look') });
    expect(view.getAttribute('aria-expanded')).toBe('true');
    expect(view.getAttribute('aria-controls')).toBe('bs-rd-viewpop');
    fireEvent.click(view);
    expect(onLook).toHaveBeenCalledWith(view);
  });

  it('every_toolbar_button_uses_the_sprite_family_names_and_no_pixel_glyph', () => {
    // Bar icons are the same 16×16 multicolor family as the sidebar (CSS sprite);
    // in the DOM there is only the name (`data-ic`) and the Minimal line SVG, the 12×12 `.bs-pix` glyph is gone.
    render(<Harness />);
    const expected: Record<string, string> = {
      search: 'search',
      highlight: 'marker',
      note: 'pagenote',
      panel: 'panel',
      look: 'aa',
      full: 'fullscreen',
      more: 'more',
    };
    for (const [act, name] of Object.entries(expected)) {
      const button = bar().querySelector<HTMLElement>(`[data-act="${act}"]`);
      expect(button?.querySelector('.bs-pix'), act).toBeNull();
      expect(button?.querySelector('.bs-ic')?.getAttribute('data-ic'), act).toBe(name);
    }
  });

  it('toolbar_has_no_reading_theme_or_zoom_buttons', () => {
    render(<Harness />);
    expect(bar().querySelector('[data-act="rt"]')).toBeNull();
    expect(bar().querySelector('[data-act="zin"]')).toBeNull();
    expect(bar().querySelector('[data-act="zout"]')).toBeNull();
    // the Panel button is in the bar and visible at every tier.
    expect(bar().querySelector('[data-act="panel"]')).not.toBeNull();
    // There is no −/+ button: only text labels and icons.
    for (const button of Array.from(bar().querySelectorAll('button'))) {
      expect(button.textContent?.trim()).not.toBe('-');
      expect(button.textContent?.trim()).not.toBe('+');
    }
  });

  it('toolbar_buttons_have_aria_state_and_tab_order_matches_visual_order', () => {
    render(<Harness />);
    const buttons = Array.from(bar().querySelectorAll<HTMLButtonElement>('[data-act]'));
    expect(buttons.map((button) => button.getAttribute('data-act'))).toEqual([
      'search',
      'highlight',
      'note',
      'panel',
      'look',
      'full',
      'more',
    ]);
    for (const button of buttons) expect(button.getAttribute('aria-label')).toBeTruthy();
    expect(
      within(bar())
        .getByRole('button', { name: t('rd.note') })
        .getAttribute('aria-haspopup'),
    ).toBe('dialog');
    expect(
      within(bar())
        .getByRole('button', { name: t('rd.panel') })
        .getAttribute('aria-controls'),
    ).toBe('bs-rd-panel');
    expect(
      within(bar())
        .getByRole('button', { name: t('rd.look') })
        .getAttribute('aria-haspopup'),
    ).toBe('dialog');
    expect(
      within(bar())
        .getByRole('button', { name: t('rd.more') })
        .getAttribute('aria-haspopup'),
    ).toBe('menu');
  });

  it('more_menu_items_call_real_handlers', async () => {
    const onAmb = vi.fn();
    const onFocus = vi.fn();
    const onHelp = vi.fn();
    function StatefulHarness(): ReactElement {
      const barRef = useRef<HTMLDivElement>(null);
      const searchRef = useRef<HTMLButtonElement>(null);
      const noteRef = useRef<HTMLButtonElement>(null);
      const panelRef = useRef<HTMLButtonElement>(null);
      return (
        <div className="bs-rd-bar" role="toolbar" aria-label={t('rd.bar.label')} ref={barRef}>
          <div className="bs-rd-grp bs-rd-g-r">
            <ReaderToolbar
              barRef={barRef}
              searchOpen={false}
              fullscreen={false}
              lookOpen={false}
              panelOpen={false}
              ambienceOn={false}
              focusOn={false}
              highlightHintVisible={false}
              searchButtonRef={searchRef}
              noteButtonRef={noteRef}
              panelButtonRef={panelRef}
              onToggleSearch={vi.fn()}
              onHighlight={vi.fn()}
              onNote={vi.fn()}
              onTogglePanel={vi.fn()}
              onLook={vi.fn()}
              onToggleFullscreen={vi.fn()}
              onAmb={onAmb}
              onFocus={onFocus}
              onHelp={onHelp}
            />
          </div>
        </div>
      );
    }
    render(<StatefulHarness />);
    const more = within(bar()).getByRole('button', { name: t('rd.more') });
    fireEvent.click(more);
    fireEvent.click(await screen.findByRole('menuitem', { name: t('rd.amb') }));
    expect(onAmb).toHaveBeenCalledWith(more);

    fireEvent.click(more);
    fireEvent.click(await screen.findByRole('menuitem', { name: t('rd.focus') }));
    expect(onFocus).toHaveBeenCalledWith(more);

    fireEvent.click(more);
    fireEvent.click(await screen.findByRole('menuitem', { name: new RegExp(t('rd.help')) }));
    expect(onHelp).toHaveBeenCalledWith(more);
  });
  it('region_note_row_appears_in_more_only_for_region_formats_and_calls_the_handler', async () => {
    const onRegion = vi.fn();
    function RegionHarness({ supported }: { supported: boolean }): ReactElement {
      const barRef = useRef<HTMLDivElement>(null);
      const searchRef = useRef<HTMLButtonElement>(null);
      const noteRef = useRef<HTMLButtonElement>(null);
      const panelRef = useRef<HTMLButtonElement>(null);
      return (
        <div className="bs-rd-bar" role="toolbar" aria-label={t('rd.bar.label')} ref={barRef}>
          <div className="bs-rd-grp bs-rd-g-r">
            <ReaderToolbar
              barRef={barRef}
              searchOpen={false}
              fullscreen={false}
              lookOpen={false}
              panelOpen={false}
              ambienceOn={false}
              focusOn={false}
              highlightHintVisible={false}
              regionSupported={supported}
              onRegion={onRegion}
              searchButtonRef={searchRef}
              noteButtonRef={noteRef}
              panelButtonRef={panelRef}
              onToggleSearch={vi.fn()}
              onHighlight={vi.fn()}
              onNote={vi.fn()}
              onTogglePanel={vi.fn()}
              onLook={vi.fn()}
              onToggleFullscreen={vi.fn()}
              onAmb={vi.fn()}
              onFocus={vi.fn()}
              onHelp={vi.fn()}
            />
          </div>
        </div>
      );
    }
    const { rerender } = render(<RegionHarness supported={false} />);
    const more = within(bar()).getByRole('button', { name: t('rd.more') });
    fireEvent.click(more);
    await screen.findByRole('menuitem', { name: t('rd.amb') });
    expect(screen.queryByRole('menuitem', { name: new RegExp(t('region.menu')) })).toBeNull();
    fireEvent.click(more);

    rerender(<RegionHarness supported />);
    fireEvent.click(within(bar()).getByRole('button', { name: t('rd.more') }));
    fireEvent.click(await screen.findByRole('menuitem', { name: new RegExp(t('region.menu')) }));
    expect(onRegion).toHaveBeenCalledTimes(1);
  });

  it('leave_note_row_uses_the_codex_leave_note_icon_in_smithy', async () => {
    const onLeave = vi.fn();
    function LeaveHarness(): ReactElement {
      const barRef = useRef<HTMLDivElement>(null);
      const searchRef = useRef<HTMLButtonElement>(null);
      const noteRef = useRef<HTMLButtonElement>(null);
      const panelRef = useRef<HTMLButtonElement>(null);
      return (
        <div className="bs-rd-bar" role="toolbar" aria-label={t('rd.bar.label')} ref={barRef}>
          <div className="bs-rd-grp bs-rd-g-r">
            <ReaderToolbar
              barRef={barRef}
              searchOpen={false}
              fullscreen={false}
              lookOpen={false}
              panelOpen={false}
              ambienceOn={false}
              focusOn={false}
              highlightHintVisible={false}
              searchButtonRef={searchRef}
              noteButtonRef={noteRef}
              panelButtonRef={panelRef}
              onToggleSearch={vi.fn()}
              onHighlight={vi.fn()}
              onNote={vi.fn()}
              onTogglePanel={vi.fn()}
              onLook={vi.fn()}
              onToggleFullscreen={vi.fn()}
              onAmb={vi.fn()}
              onFocus={vi.fn()}
              onHelp={vi.fn()}
              onLeaveNote={onLeave}
            />
          </div>
        </div>
      );
    }
    render(<LeaveHarness />);
    fireEvent.click(within(bar()).getByRole('button', { name: t('rd.more') }));
    const row = await screen.findByRole('menuitem', { name: t('resume.leave') });
    expect(row.getAttribute('data-id')).toBe('leave');
    fireEvent.click(row);
    expect(onLeave).toHaveBeenCalledTimes(1);

    const css = readFileSync(join(process.cwd(), 'src', 'styles', 'reader.css'), 'utf8');
    expect(css).toMatch(
      /#bs-rd-more-menu \.bs-menu-i\[data-id='leave'\]::before\s*{[^}]*--bs-art-icon-leave-note/,
    );
    const art = readFileSync(join(process.cwd(), 'src', 'styles', 'reader-art.css'), 'utf8');
    expect(art).toContain('--bs-art-icon-leave-note:url(/art/day/icon-leave-note.png)');
    expect(art).toContain('--bs-art-icon-leave-note:url(/art/night/icon-leave-note.png)');
  });
});
