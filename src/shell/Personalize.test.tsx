// @vitest-environment jsdom
/**
 * Dropdown panels and menus must not lose focus when the parent re-renders.
 * Callers pass `onClose` as an inline arrow function; every render produces a new identity.
 * If the effect depends on it focus jumps to the first item on every selection.
 */

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';

import '../test/render'; // jsdom fakes + cleanup after every test
import { t, type Language } from '../i18n';
import type { AppTheme, ReadingThemePreference } from '../styles/theme';
import { Personalize } from './Personalize';
import { Menu, type MenuGroup } from './ui';

/** Like a real caller: every selection re-renders the parent, onClose is inline. */
function Host({ anchor }: { anchor: HTMLElement }) {
  const [theme, setTheme] = useState<AppTheme>('smithy-day');
  const [language, setLanguage] = useState<Language>('en');
  const [reading, setReading] = useState<ReadingThemePreference>('auto');
  const [open, setOpen] = useState(true);
  return open ? (
    <Personalize
      anchor={anchor}
      theme={theme}
      language={language}
      reading={reading}
      onTheme={setTheme}
      onLanguage={setLanguage}
      onReading={setReading}
      onClose={() => setOpen(false)}
    />
  ) : null;
}

function makeAnchor(): HTMLElement {
  const anchor = document.createElement('button');
  document.body.appendChild(anchor);
  return anchor;
}

describe('aÃ§Ä±lÄ±r panellerde odak kararlÄ±lÄ±ÄŸÄ±', () => {
  it('personalize_keeps_focus_after_choice', () => {
    const anchor = makeAnchor();
    render(<Host anchor={anchor} />);

    const group = document.querySelector<HTMLElement>(
      '[role="radiogroup"] [data-value="en"]',
    )?.parentElement;
    expect(group).not.toBeNull();
    const [en, tr] = Array.from(group?.querySelectorAll<HTMLButtonElement>('.bs-opt') ?? []);
    expect(en?.dataset.value).toBe('en');
    expect(tr?.dataset.value).toBe('tr');

    // At open focus is on the first option (only on mount).
    expect(document.activeElement).toBe(document.querySelector('.bs-opt'));

    en?.focus();
    fireEvent.keyDown(en as HTMLElement, { key: 'ArrowRight' });

    // The selection was applied, the parent re-rendered; focus stays on the newly selected one.
    expect(tr?.getAttribute('aria-checked')).toBe('true');
    expect(document.activeElement).toBe(tr);
    expect(document.activeElement).not.toBe(document.querySelector('.bs-opt'));
  });

  it('menu_keeps_focus_after_parent_rerender', async () => {
    const anchor = makeAnchor();
    const groups: MenuGroup[] = [
      {
        items: [
          { id: 'a', label: 'A' },
          { id: 'b', label: 'B' },
          { id: 'c', label: 'C' },
        ],
      },
    ];
    let rerender: () => void = () => undefined;
    function MenuHost() {
      const [n, setN] = useState(0);
      rerender = () => setN((v) => v + 1);
      return (
        <div data-n={n}>
          <Menu
            anchor={anchor}
            groups={groups}
            label="m"
            onPick={() => undefined}
            onClose={() => undefined}
          />
        </div>
      );
    }
    render(<MenuHost />);
    const items = Array.from(document.querySelectorAll<HTMLButtonElement>('.bs-menu-i'));
    // The first focus is given in the post-position frame (rAF); .focus() on a hidden element is
    // swallowed. Wait for the frame, then test that focus is kept throughout the text.
    await waitFor(() => {
      expect(document.activeElement).toBe(items[0]);
    });

    fireEvent.keyDown(items[0] as HTMLElement, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[1]);

    // Parent re-render: onClose gets a new identity; focus must stay on the second item.
    act(() => {
      rerender();
    });
    expect(document.activeElement).toBe(items[1]);
  });

  it('menu_marks_card_while_open', () => {
    const card = document.createElement('div');
    card.className = 'bs-bk';
    const more = document.createElement('button');
    card.appendChild(more);
    document.body.appendChild(card);

    const view = render(
      <Menu
        anchor={more}
        groups={[{ items: [{ id: 'a', label: 'A' }] }]}
        label="m"
        onPick={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(card.getAttribute('data-menu')).toBe('1');
    view.unmount();
    expect(card.hasAttribute('data-menu')).toBe(false);
  });
});
/**
 * the page layout, mouse wheel and quiet reading rows were moved to the View
 * window. Personalize carries only general settings such as app theme, language and reading
 * theme; reader-specific rows are not here.
 */
describe('Kişiselleştir · okuyucuya özel satırlar (ADR-042)', () => {
  it('moved_reader_rows_are_not_in_the_app_panel', () => {
    render(<Host anchor={makeAnchor()} />);
    expect(screen.queryByRole('radiogroup', { name: t('personalize.viewMode.title') })).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: t('personalize.wheel.title') })).toBeNull();
    expect(screen.queryByRole('switch', { name: t('personalize.quiet.title') })).toBeNull();
  });
});
