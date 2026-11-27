// @vitest-environment jsdom
// Shortcut help dialog. The content is generated from the `readerKeys.ts` table;
// here an exact match with the table and closing with Esc are tested.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { t, setLanguage } from '../../i18n';
import { READER_SHORTCUT_GROUPS } from '../readerKeys';
import { readSingleKeys } from './singleKeys';
import { ShortcutHelp } from './ShortcutHelp';

const readerCss = readFileSync(resolve(process.cwd(), 'src/styles/reader.css'), 'utf8');

afterEach(() => {
  cleanup();
  window.localStorage.removeItem('bs.reader.singleKeys');
});

describe('ShortcutHelp (ADR-042)', () => {
  it('renders every group and row from the reader shortcut table', () => {
    render(<ShortcutHelp open onClose={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: t('rd.help') });
    for (const group of READER_SHORTCUT_GROUPS) {
      expect(within(dialog).getByRole('heading', { name: t(group.labelKey) })).toBeTruthy();
      for (const row of group.rows) {
        expect(within(dialog).getAllByText(t(row.labelKey)).length).toBeGreaterThan(0);
      }
    }
    // B and ? exist in the real table; the dialog carries no hand-copied list.
    expect(within(dialog).getByText(t('rd.k.bm'))).toBeTruthy();
    expect(within(dialog).getByText(t('rd.k.help'))).toBeTruthy();
  });

  it('splits the key string into one kbd chip per part', () => {
    render(<ShortcutHelp open onClose={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: t('rd.help') });
    const row = within(dialog).getByText(t('rd.k.page')).closest('.bs-rd-keyrow');
    const expectedParts = t('rd.k.page.v').split(' · ');
    expect(row?.querySelectorAll('kbd')).toHaveLength(expectedParts.length);
    expect(Array.from(row?.querySelectorAll('kbd') ?? []).map((chip) => chip.textContent)).toEqual(
      expectedParts,
    );
    // The ↑/↓ row carries two separate icon chips; scrolling does not turn pages.
    const scrollRow = within(dialog)
      .getByText(t('personalize.wheel.scroll'))
      .closest('.bs-rd-keyrow');
    expect(
      Array.from(scrollRow?.querySelectorAll('kbd') ?? []).map((chip) => chip.textContent),
    ).toEqual([t('pal.key.up'), t('pal.key.down')]);
  });

  it('escape closes through the dialog and reports onClose', () => {
    const onClose = vi.fn();
    render(<ShortcutHelp open onClose={onClose} />);
    const dialog = screen.getByRole('dialog', { name: t('rd.help') });
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('exposes role dialog, aria-modal and a title linked by aria-labelledby', () => {
    render(<ShortcutHelp open onClose={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: t('rd.help') });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    const labelledBy = dialog.getAttribute('aria-labelledby');
    expect(labelledBy).not.toBeNull();
    expect(document.getElementById(labelledBy ?? '')?.textContent).toBe(t('rd.help'));
  });

  it('wraps the content in the stitched body (P-A) and upper-cases section headings only in Smithy', () => {
    render(<ShortcutHelp open onClose={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: t('rd.help') });
    expect(dialog.querySelector('.bs-dlg-in.bs-stitcher')).not.toBeNull();
    const first = READER_SHORTCUT_GROUPS[0];
    if (first === undefined) throw new Error('The shortcut table is empty.');
    // Minimal (default, no data-style): the heading stays as written.
    expect(within(dialog).getByRole('heading', { name: t(first.labelKey) })).toBeTruthy();
    cleanup();

    document.documentElement.dataset.style = 'smithy';
    try {
      render(<ShortcutHelp open onClose={vi.fn()} />);
      const smithy = screen.getByRole('dialog', { name: t('rd.help') });
      // Uppercasing is done with `toLocaleUpperCase(lang)` (no CSS text-transform).
      expect(
        within(smithy).getByRole('heading', { name: t(first.labelKey).toLocaleUpperCase('en') }),
      ).toBeTruthy();
    } finally {
      delete document.documentElement.dataset.style;
    }
  });

  it('does not render when closed', () => {
    render(<ShortcutHelp open={false} onClose={vi.fn()} />);
    expect(screen.queryByRole('dialog', { name: t('rd.help') })).toBeNull();
  });

  it('keeps key chips inside the frame and collapses to one column when narrow', () => {
    render(<ShortcutHelp open onClose={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: t('rd.help') });
    // Every row is in the DOM up to its last chip: clipping is prevented in CSS.
    expect(dialog.querySelectorAll('.bs-rd-keyrow').length).toBe(
      READER_SHORTCUT_GROUPS.reduce((sum, group) => sum + group.rows.length, 0),
    );
    expect(dialog.querySelector('.bs-rd-keygroups')).not.toBeNull();

    // Row is flex: the label shrinks, chips wrap; the column does not overflow with min-content.
    expect(readerCss).toMatch(/\.bs-rd-kg\s*\{[^}]*min-width:\s*0/s);
    expect(readerCss).toMatch(
      /\.bs-rd-keyrow\s*\{[^}]*display:\s*flex;[^}]*justify-content:\s*space-between/s,
    );
    expect(readerCss).toMatch(/\.bs-rd-keys dd\s*\{[^}]*flex:\s*0 1 auto;[^}]*flex-wrap:\s*wrap/s);
    expect(readerCss).toMatch(/\.bs-rd-keys dd\s*\{[^}]*min-width:\s*0/s);
    expect(readerCss).toMatch(
      /\.bs-rd-keys kbd\s*\{[^}]*max-width:\s*100%;[^}]*white-space:\s*normal/s,
    );
    // Body padding + scroll gutter: stays between the frame and the content.
    expect(readerCss).toMatch(/\.bs-rd-helpdlg \.bs-dialog-b\s*\{[^}]*scrollbar-gutter:\s*stable/s);
    expect(readerCss).toMatch(
      /\.bs-rd-helpdlg \.bs-dialog-b\s*\{[^}]*padding-inline:\s*calc\(var\(--bs-px\) \* 1\)/s,
    );
    // At narrow width two columns drop to one column (container and viewport fallback).
    expect(readerCss).toMatch(
      /@container \(max-width: 34rem\)\s*\{[\s\S]{0,160}?\.bs-rd-keygroups\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/,
    );
    expect(readerCss).toMatch(
      /@media \(max-width: 35rem\)\s*\{[\s\S]{0,160}?\.bs-rd-keygroups\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/,
    );
  });

  it('keeps the same structure with long Turkish labels', () => {
    setLanguage('tr');
    try {
      render(<ShortcutHelp open onClose={vi.fn()} />);
      const dialog = screen.getByRole('dialog', { name: t('rd.help') });
      expect(within(dialog).getByText(t('rd.k.zoom'))).toBeTruthy();
      expect(dialog.querySelectorAll('.bs-rd-keyrow').length).toBe(
        READER_SHORTCUT_GROUPS.reduce((sum, group) => sum + group.rows.length, 0),
      );
      expect(dialog.querySelectorAll('kbd').length).toBeGreaterThan(0);
    } finally {
      setLanguage('en');
    }
  });

  it('lists the new R4 shortcuts straight from the table (history, full screen, panel, 1-5, N)', () => {
    render(<ShortcutHelp open onClose={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: t('rd.help') });
    for (const key of ['rd.k.hist', 'rd.k.full', 'rd.k.toc', 'rd.k.hl', 'rd.k.notesel'] as const) {
      expect(within(dialog).getByText(t(key))).toBeTruthy();
    }
    const history = within(dialog).getByText(t('rd.k.hist')).closest('.bs-rd-keyrow');
    expect(
      Array.from(history?.querySelectorAll('kbd') ?? []).map((chip) => chip.textContent),
    ).toEqual(t('rd.k.hist.v').split(' · '));
  });

  it('hides the selection shortcuts for engines without text (nothing listed that cannot work)', () => {
    render(<ShortcutHelp open onClose={vi.fn()} textSupported={false} />);
    const dialog = screen.getByRole('dialog', { name: t('rd.help') });
    expect(within(dialog).queryByText(t('rd.k.hl'))).toBeNull();
    expect(within(dialog).queryByText(t('rd.k.notesel'))).toBeNull();
    expect(within(dialog).getByText(t('rd.k.hist'))).toBeTruthy();
  });

  it('marks single-key rows so they can be told apart from Ctrl/Alt/function-key rows', () => {
    render(<ShortcutHelp open onClose={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: t('rd.help') });
    expect(
      within(dialog).getByText(t('rd.k.toc')).closest('.bs-rd-keyrow')?.getAttribute('data-single'),
    ).toBe('1');
    expect(
      within(dialog)
        .getByText(t('rd.k.full'))
        .closest('.bs-rd-keyrow')
        ?.hasAttribute('data-single'),
    ).toBe(false);
  });

  it('has a single-key shortcuts switch (WCAG 2.1.4) that writes the preference', () => {
    expect(readSingleKeys()).toBe(true);
    render(<ShortcutHelp open onClose={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: t('rd.help') });
    const toggle = within(dialog).getByRole('switch', { name: t('rd.k.single') });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(toggle.getAttribute('aria-describedby')).toBe('bs-rd-single-d');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(readSingleKeys()).toBe(false);
    expect(window.localStorage.getItem('bs.reader.singleKeys')).toBe('off');
    fireEvent.click(toggle);
    expect(readSingleKeys()).toBe(true);
  });

  it('opens with the switch reflecting a stored "off" preference', () => {
    window.localStorage.setItem('bs.reader.singleKeys', 'off');
    render(<ShortcutHelp open onClose={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: t('rd.help') });
    expect(
      within(dialog)
        .getByRole('switch', { name: t('rd.k.single') })
        .getAttribute('aria-checked'),
    ).toBe('false');
  });

  it('formats Ctrl as ⌘ on macOS', () => {
    const spy = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
    try {
      render(<ShortcutHelp open onClose={vi.fn()} />);
      const dialog = screen.getByRole('dialog', { name: t('rd.help') });
      const fitw = within(dialog).getByText(t('rd.k.fitw')).closest('.bs-rd-keyrow');
      expect(
        Array.from(fitw?.querySelectorAll('kbd') ?? []).map((chip) => chip.textContent),
      ).toEqual(['⌘ + 9']);
      expect(dialog.querySelector('#bs-rd-single-d')?.textContent).toContain('⌘');
    } finally {
      spy.mockRestore();
    }
  });
});
