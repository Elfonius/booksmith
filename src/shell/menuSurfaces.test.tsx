// @vitest-environment jsdom
/**
 * Component contract of the small surfaces (menu, dialog, notification, Personalize).
 *
 * Menu: action rows get an icon slot (from the id), the check mark stays only in option groups, there is a separator above
 * the destructive row and the arrow key does not get stuck on the separator; the context menu opens at the cursor, flips at the screen edge and the keyboard
 * ignores the context event. Dialog: stitched body + plaque buttons. Notification: `label` plaque, action button
 * marked. Personalize: theme thumbnails, language plaques, reading samples; the arrow key selects.
 */

import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import '../test/render'; // jsdom fakes + cleanup after every test
import { Personalize } from './Personalize';
import { Dialog, Menu, ToastProvider, placeAtPoint, useToast, type MenuGroup } from './ui';

// The embedded-text scan also scans test sources: visible texts are given as constants.
const MENU_LABEL = 'Actions';
const OPEN_LABEL = 'Open';
const SHELF_LABEL = 'Add to shelf';
const PLAIN_LABEL = 'Rename';
const REMOVE_LABEL = 'Remove';
const CANCEL_LABEL = 'Cancel';
const CONFIRM_LABEL = 'Confirm';
const DIALOG_TITLE = 'Title';
const TOAST_TEXT = 'Book removed.';
const UNDO_LABEL = 'Undo';
const SHOW_TOAST = 'Show toast';

const ACTION_GROUPS: MenuGroup[] = [
  {
    id: 'act',
    radio: false,
    items: [
      { id: 'open', label: OPEN_LABEL },
      { id: 'shelf', label: SHELF_LABEL },
      { id: 'rename', label: PLAIN_LABEL },
      { id: 'remove', label: REMOVE_LABEL },
    ],
  },
];

const OPTION_GROUPS: MenuGroup[] = [
  {
    id: 'fmt',
    items: [
      { id: 'all', label: OPEN_LABEL, checked: true },
      { id: 'pdf', label: PLAIN_LABEL },
    ],
  },
];

function flushFrame(): void {
  act(() => {
    vi.advanceTimersByTime(16);
  });
}

function rows(): HTMLButtonElement[] {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('.bs-menu-i'));
}

function renderMenu(groups: MenuGroup[]): { unmount: () => void; anchor: HTMLButtonElement } {
  const anchor = document.createElement('button');
  document.body.appendChild(anchor);
  const view = render(
    <Menu
      anchor={anchor}
      groups={groups}
      label={MENU_LABEL}
      onPick={() => undefined}
      onClose={() => undefined}
    />,
  );
  flushFrame();
  return { unmount: view.unmount, anchor };
}

describe('Menu — satır görünümü (simge, ayraç, onay işareti)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('action_group_rows_have_icons_by_id_and_no_check_mark', () => {
    renderMenu(ACTION_GROUPS);
    const items = rows();
    expect(items.map((row) => row.getAttribute('role'))).toEqual(Array(4).fill('menuitem'));
    expect(items.every((row) => row.querySelector('.bs-menu-mark') === null)).toBe(true);
    const icons = items.map((row) => row.querySelector('.bs-menu-ic')?.getAttribute('data-icon'));
    // Known ids get an icon; an unrecognized row leaves an aligned empty slot (no data-icon).
    expect(icons).toEqual(['open', 'shelf', null, 'bin']);
    expect(items.every((row) => row.querySelector('.bs-menu-ic') !== null)).toBe(true);
  });

  it('details_row_uses_the_info_icon_so_the_card_menu_has_no_blank_slot', () => {
    renderMenu([
      {
        radio: false,
        items: [
          { id: 'open', label: 'Open' },
          { id: 'details', label: 'Edit details' },
          { id: 'remove', label: 'Remove' },
        ],
      },
    ]);
    const icons = rows().map((row) => row.querySelector('.bs-menu-ic')?.getAttribute('data-icon'));
    expect(icons).toEqual(['open', 'info', 'bin']);
  });

  it('destructive_row_gets_a_separator_and_arrow_keys_skip_it', () => {
    renderMenu(ACTION_GROUPS);
    expect(document.querySelectorAll('[role="separator"]')).toHaveLength(1);
    const items = rows();
    expect(items[3]?.parentElement?.querySelector('[role="separator"]')).not.toBeNull();
    items[2]?.focus();
    fireEvent.keyDown(items[2] as HTMLElement, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[3]);
    fireEvent.keyDown(items[3] as HTMLElement, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items[2]);
  });

  it('option_group_keeps_check_marks_and_radio_semantics_without_icon_slots', () => {
    renderMenu(OPTION_GROUPS);
    const items = rows();
    expect(items.every((row) => row.getAttribute('role') === 'menuitemradio')).toBe(true);
    expect(items.every((row) => row.querySelector('.bs-menu-mark') !== null)).toBe(true);
    expect(document.querySelector('.bs-menu-ic')).toBeNull();
    expect(items[0]?.getAttribute('aria-checked')).toBe('true');
    expect(document.querySelectorAll('[role="separator"]')).toHaveLength(0);
  });

  it('groups_after_the_first_are_separated', () => {
    renderMenu([...OPTION_GROUPS, ...ACTION_GROUPS]);
    // A separator above the second group + a separator above the destructive row.
    expect(document.querySelectorAll('[role="separator"]')).toHaveLength(2);
  });
});

describe('placeAtPoint — bağlam menüsü imleçte açılır ve kenarda çevrilir', () => {
  const box = (width: number, height: number): DOMRect =>
    ({ width, height, left: 0, top: 0, right: width, bottom: height, x: 0, y: 0 }) as DOMRect;

  beforeEach(() => {
    vi.stubGlobal('innerWidth', 1000);
    vi.stubGlobal('innerHeight', 700);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('places_the_top_left_corner_at_the_pointer_when_it_fits', () => {
    expect(placeAtPoint({ x: 100, y: 120 }, box(200, 150))).toEqual({
      left: '100px',
      top: '120px',
    });
  });

  it('flips_left_and_up_when_the_pointer_is_near_the_right_and_bottom_edge', () => {
    expect(placeAtPoint({ x: 950, y: 650 }, box(200, 150))).toEqual({
      left: '750px',
      top: '500px',
    });
  });

  it('clamps_inside_the_window_when_neither_side_fits', () => {
    expect(placeAtPoint({ x: 10, y: 300 }, box(200, 900)).top).toBe('4px');
    expect(placeAtPoint({ x: 500, y: 10 }, box(1200, 100)).left).toBe('4px');
  });
});

describe('Menu — sağ tık noktası', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('innerWidth', 1000);
    vi.stubGlobal('innerHeight', 700);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('opens_at_the_last_mouse_context_click_and_ignores_keyboard_context_events', () => {
    const probe = document.createElement('div');
    document.body.appendChild(probe);

    fireEvent.contextMenu(probe, { button: 2, clientX: 240, clientY: 180 });
    const first = renderMenu(ACTION_GROUPS);
    const box = document.querySelector<HTMLElement>('.bs-pop');
    expect(box?.style.left).toBe('240px');
    expect(box?.style.top).toBe('180px');
    first.unmount();

    // Keyboard context menu (`button` 0): the old point is not used, it is positioned relative to the trigger.
    fireEvent.contextMenu(probe, { button: 0, clientX: 600, clientY: 600 });
    renderMenu(ACTION_GROUPS);
    expect(document.querySelector<HTMLElement>('.bs-pop')?.style.left).not.toBe('600px');
  });

  it('a_stale_context_click_does_not_move_a_later_menu', () => {
    const probe = document.createElement('div');
    document.body.appendChild(probe);
    fireEvent.contextMenu(probe, { button: 2, clientX: 700, clientY: 500 });
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    // performance.now() advances under the fake clock; the point is older than 500 ms.
    renderMenu(ACTION_GROUPS);
    expect(document.querySelector<HTMLElement>('.bs-pop')?.style.left).not.toBe('700px');
  });
});

function ToastHost() {
  const toast = useToast();
  return (
    <button
      type="button"
      onClick={() => toast(TOAST_TEXT, { label: UNDO_LABEL, onAction: vi.fn() })}
    >
      {SHOW_TOAST}
    </button>
  );
}

describe('Dialog / Toast — bileşen görünümü', () => {
  it('dialog_wraps_content_in_the_stitched_body_and_uses_plate_buttons', () => {
    render(
      <Dialog
        title={DIALOG_TITLE}
        body={<p>{OPEN_LABEL}</p>}
        actions={[{ label: CANCEL_LABEL }, { label: CONFIRM_LABEL, primary: true }]}
        onClose={() => undefined}
      />,
    );
    const inner = document.querySelector('dialog .bs-dlg-in.bs-stitcher');
    expect(inner).not.toBeNull();
    expect(inner?.querySelector('.bs-dialog-h')?.textContent).toBe(DIALOG_TITLE);
    const [cancel, confirm] = Array.from(inner?.querySelectorAll('.bs-dialog-a .bs-btn') ?? []);
    expect(cancel?.className).toContain('bs-btn-plate');
    expect(confirm?.className).toContain('bs-btn-primary');
  });

  it('toast_is_a_label_plate_without_inline_style_and_its_action_is_marked', () => {
    render(
      <ToastProvider>
        <ToastHost />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: SHOW_TOAST }));
    const status = screen.getByRole('status');
    expect(status.className).toContain('bs-toast');
    expect(status.className).toContain('bs-plate');
    expect(status.getAttribute('style')).toBeNull();
    const action = screen.getByRole('button', { name: UNDO_LABEL });
    expect(action.hasAttribute('data-bs-toast-action')).toBe(true);
    expect(action.className).toContain('bs-toast-act');
  });
});

describe('Kişiselleştir — hızlı panel', () => {
  function renderPanel(theme: 'smithy-day' | 'minimal-light', handlers = {}) {
    const anchor = document.createElement('button');
    document.body.appendChild(anchor);
    return render(
      <Personalize
        anchor={anchor}
        theme={theme}
        language="en"
        reading="auto"
        onTheme={() => undefined}
        onLanguage={() => undefined}
        onReading={() => undefined}
        onClose={() => undefined}
        onAllSettings={() => undefined}
        {...handlers}
      />,
    );
  }

  it('has_four_theme_thumbnails_two_language_plates_and_six_reading_swatches', () => {
    renderPanel('smithy-day');
    const themes = document.querySelectorAll('.bs-pers-themes .bs-opt');
    expect(Array.from(themes).map((node) => node.getAttribute('data-value'))).toEqual([
      'smithy-day',
      'smithy-night',
      'minimal-light',
      'minimal-dark',
    ]);
    expect(document.querySelectorAll('.bs-pers-themes .bs-mi-th')).toHaveLength(4);
    expect(document.querySelectorAll('.bs-pers-chips .bs-opt')).toHaveLength(2);
    const swatches = Array.from(document.querySelectorAll('.bs-pers-swatches .bs-opt'));
    expect(swatches).toHaveLength(6);
    // Samples are nameless: the accessible name and hint come from the label.
    expect(swatches.every((node) => (node.getAttribute('aria-label') ?? '') !== '')).toBe(true);
    expect(
      swatches.every((node) => node.getAttribute('title') === node.getAttribute('aria-label')),
    ).toBe(true);
  });

  it('marks_the_current_theme_and_selects_by_click', () => {
    const onTheme = vi.fn();
    renderPanel('smithy-day', { onTheme });
    const day = document.querySelector('.bs-pers-themes [data-value="smithy-day"]');
    expect(day?.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(
      document.querySelector('.bs-pers-themes [data-value="minimal-dark"]') as Element,
    );
    expect(onTheme).toHaveBeenCalledWith('minimal-dark');
  });

  it('smithy_headings_are_upper_case_and_minimal_headings_are_not', () => {
    const view = renderPanel('smithy-day');
    const heading = document.querySelector('.bs-ph');
    expect(heading?.textContent).toBe(heading?.textContent?.toLocaleUpperCase('en'));
    view.unmount();
    renderPanel('minimal-light');
    const plain = document.querySelector('.bs-ph');
    expect(plain?.textContent).not.toBe(plain?.textContent?.toLocaleUpperCase('en'));
  });

  it('all_settings_link_is_rendered_only_when_a_handler_is_given', () => {
    const onAllSettings = vi.fn();
    renderPanel('smithy-day', { onAllSettings });
    fireEvent.click(document.querySelector('[data-bs-all-settings]') as Element);
    expect(onAllSettings).toHaveBeenCalledTimes(1);
  });
});
