// @vitest-environment jsdom
/**
 * Focus and keyboard contract of the dropdown menu.
 *
 * The red signatures (`57.focus-not-in-menu`, `57.esc-noop`,
 * `57.toggle-noop`) are turned from red to green here at the DOM contract level:
 * AFTER the position is given, focus enters the menu; ArrowUp/Down + Home/End navigate;
 * Esc closes and returns focus to the trigger; Tab closes and returns focus;
 * an outside pointerdown does not steal focus. jsdom does not compute visibility, so the first focus
 * is tested with `requestAnimationFrame` under a fake clock. The real `visibility` evidence
 * is in the real exe run.
 */

import { act, fireEvent, render, screen } from '@testing-library/react';
import { useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import '../test/render'; // jsdom fakes + cleanup after every test
import { Menu, ToastProvider, useToast, type MenuGroup } from './ui';

// The embedded-text scan (`src/styles/embedded-text.test.ts`) scans test sources
// too: visible JSX text is given as an expression, not as a plain text node.
const FILTERS_LABEL = 'Filters';
const OUTSIDE_LABEL = 'Outside';
const SEARCH_LABEL = 'Search';

const GROUPS: MenuGroup[] = [
  {
    id: 'fmt',
    label: 'Format',
    items: [
      { id: 'all', label: 'All formats', checked: true },
      { id: 'pdf', label: 'PDF' },
      { id: 'epub', label: 'EPUB' },
    ],
  },
];

function MenuHost({
  onPick,
  onPage,
}: {
  onPick?: (id: string, groupId: string | undefined) => void;
  /** The "page" behind (e.g. a book-card link): click-through test. */
  onPage?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <div>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open ? 'true' : 'false'}
        onClick={() => setOpen((value) => !value)}
      >
        {FILTERS_LABEL}
      </button>
      <button type="button" onClick={onPage}>
        {OUTSIDE_LABEL}
      </button>
      <input type="text" aria-label={SEARCH_LABEL} />
      {open ? (
        <Menu
          anchor={triggerRef.current}
          groups={GROUPS}
          label={FILTERS_LABEL}
          onPick={onPick ?? (() => undefined)}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </div>
  );
}

function trigger(): HTMLButtonElement {
  return screen.getByRole('button', { name: FILTERS_LABEL });
}

function menuItems(): HTMLButtonElement[] {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('.bs-menu-i'));
}

/** Opens the menu with a real click and passes the post-position focus frame. */
function openMenu(): { button: HTMLButtonElement; rows: HTMLButtonElement[] } {
  fireEvent.click(trigger());
  flushFrame();
  return { button: trigger(), rows: menuItems() };
}

/** Advances one frame under the fake clock (the post-position focus rAF). */
function flushFrame(): void {
  act(() => {
    vi.advanceTimersByTime(16);
  });
}

describe('Menu — US1 odak ve klavye', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('menu_focus_moves_into_menu_after_position', () => {
    render(<MenuHost />);
    fireEvent.click(trigger());

    const menu = screen.getByRole('menu');
    // Position is given in the layout effect: visibility opens without waiting a frame.
    expect((menu as HTMLElement).style.visibility).toBe('visible');
    // But focus arrives on the next frame (.focus() on a hidden element is swallowed).
    expect(document.activeElement).not.toBe(menuItems()[0]);

    flushFrame();
    const [first, second] = menuItems();
    expect(document.activeElement).toBe(first);
    // Roving tabindex: only the active row is in the Tab order.
    expect(first?.tabIndex).toBe(0);
    expect(second?.tabIndex).toBe(-1);
  });

  it('menu_arrow_home_end_navigate', () => {
    render(<MenuHost />);
    const { rows } = openMenu();
    expect(document.activeElement).toBe(rows[0]);

    fireEvent.keyDown(rows[0] as HTMLElement, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(rows[1]);
    fireEvent.keyDown(rows[1] as HTMLElement, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(rows[2]);
    fireEvent.keyDown(rows[2] as HTMLElement, { key: 'ArrowDown' });
    expect(document.activeElement, 'ArrowDown başa sarmalar').toBe(rows[0]);

    fireEvent.keyDown(rows[0] as HTMLElement, { key: 'ArrowUp' });
    expect(document.activeElement, 'ArrowUp sona sarmalar').toBe(rows[2]);

    fireEvent.keyDown(rows[2] as HTMLElement, { key: 'Home' });
    expect(document.activeElement).toBe(rows[0]);
    fireEvent.keyDown(rows[0] as HTMLElement, { key: 'End' });
    expect(document.activeElement).toBe(rows[2]);
  });

  it('menu_escape_closes_and_returns_focus_to_trigger', () => {
    render(<MenuHost />);
    const { button, rows } = openMenu();
    expect(button.getAttribute('aria-expanded')).toBe('true');

    fireEvent.keyDown(rows[1] as HTMLElement, { key: 'Escape' });

    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });

  it('menu_tab_closes_and_returns_focus', () => {
    render(<MenuHost />);
    const { button, rows } = openMenu();

    fireEvent.keyDown(rows[0] as HTMLElement, { key: 'Tab' });

    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('menu_outside_pointerdown_closes_without_focus_steal', () => {
    render(<MenuHost />);
    const { button } = openMenu();

    fireEvent.pointerDown(screen.getByRole('button', { name: OUTSIDE_LABEL }));

    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement, 'dış tıklama odağı tetikleyiciye çekmez').not.toBe(button);
  });

  it('menu_enter_and_space_activate_item', () => {
    const onPick = vi.fn();
    render(<MenuHost onPick={onPick} />);

    const first = openMenu();
    fireEvent.keyDown(first.rows[1] as HTMLElement, { key: 'Enter' });
    expect(onPick).toHaveBeenCalledWith('pdf', 'fmt');
    // No double activation: our own `.click()` + native button activation.
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();

    const second = openMenu();
    fireEvent.keyDown(second.rows[0] as HTMLElement, { key: 'ArrowDown' });
    fireEvent.keyDown(second.rows[1] as HTMLElement, { key: ' ' });
    expect(onPick).toHaveBeenNthCalledWith(2, 'pdf', 'fmt');
    expect(onPick).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  // Review: no escape path that leaves focus stuck in the menu. If a shortcut (e.g. "/")
  // moves focus out, the menu closes and focus is NOT stolen back.
  it('menu_focusout_by_shortcut_closes_without_focus_steal', () => {
    render(<MenuHost />);
    const { button } = openMenu();
    const search = screen.getByLabelText(SEARCH_LABEL);

    act(() => {
      search.focus(); // what the shortcut does: moves focus to the search field
    });

    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(search);
    expect(document.activeElement).not.toBe(button);
  });

  // Review: when an unfocusable surface such as a group heading is clicked the browser
  // leaves focus on body; the menu must not stay open (Esc/Tab must not die).
  it('menu_group_header_focusout_closes_without_focus_steal', () => {
    render(<MenuHost />);
    const { button, rows } = openMenu();
    const header = screen.getByText('Format');

    // In-box marker: an outside pointerdown does not close; closing is done by focusout.
    fireEvent.pointerDown(header);
    expect(screen.queryByRole('menu')).not.toBeNull();
    fireEvent.focusOut(rows[0] as HTMLElement, { relatedTarget: null });

    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).not.toBe(button);
  });

  // If pressing the surface triggers the default mousedown on an unfocusable target, the menu
  // unmounts before mouseup and the click falls to the page behind (a book card could open). The mousedown
  // default is prevented: the menu lives until mouseup, the click stays in the menu.
  it('menu_surface_press_does_not_click_through_to_the_page_behind', () => {
    const onPage = vi.fn();
    render(<MenuHost onPage={onPage} />);
    const { rows } = openMenu();
    const header = screen.getByText('Format');
    const page = screen.getByRole('button', { name: OUTSIDE_LABEL });

    const notPrevented = fireEvent.mouseDown(header);
    if (notPrevented) {
      // Unprevented default: the browser leaves focus on body (jsdom does not move focus on
      // mousedown; the browser behavior is modeled here).
      fireEvent.focusOut(rows[0] as HTMLElement, { relatedTarget: null });
    }
    // jsdom does no hit-testing: if the menu is standing the click goes to the menu surface (the heading),
    // if it fell before mouseup it goes to the page link at the same point.
    const alive = screen.queryByRole('menu') !== null;
    const clickTarget = alive ? header : page;
    fireEvent.mouseUp(clickTarget);
    fireEvent.click(clickTarget);

    expect(onPage, 'arkadaki bağlantı etkinleşmemeli').not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(notPrevented, 'yüzey mousedown varsayılanı engellenmeli').toBe(false);
  });

  // Review: it must not close while focus moves to another row inside the menu.
  it('menu_focusout_inside_menu_keeps_it_open', () => {
    render(<MenuHost />);
    const { rows } = openMenu();

    fireEvent.focusOut(rows[0] as HTMLElement, { relatedTarget: rows[1] ?? null });

    expect(screen.queryByRole('menu')).not.toBeNull();
  });

  it('menu_exposes_the_dom_contract_selectors', () => {
    render(<MenuHost />);
    const button = trigger();
    expect(button.getAttribute('aria-haspopup')).toBe('menu');
    expect(button.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(button);
    flushFrame();

    expect(button.getAttribute('aria-expanded')).toBe('true');
    const menu = document.querySelector('[role="menu"]');
    expect(menu).not.toBeNull();
    expect(menu?.getAttribute('aria-label')).toBe(FILTERS_LABEL);
    const rows = Array.from(
      menu?.querySelectorAll('[role="menuitem"], [role="menuitemradio"]') ?? [],
    );
    expect(rows).toHaveLength(3);
    expect(rows[0]?.getAttribute('aria-checked')).toBe('true');
    expect(rows[1]?.getAttribute('aria-checked')).toBe('false');
  });

  it('menu_item_click_calls_on_pick_and_returns_focus_to_trigger', () => {
    const onPick = vi.fn();
    render(<MenuHost onPick={onPick} />);
    const { button, rows } = openMenu();

    fireEvent.click(rows[1] as HTMLElement);
    expect(onPick).toHaveBeenCalledWith('pdf', 'fmt');
    expect(screen.queryByRole('menu')).toBeNull();

    flushFrame();
    expect(document.activeElement).toBe(button);
  });
});

/* ---------------------------------------------------------------- toast with action */

const PLAIN_TEXT = 'Book added.';
const ACTION_TEXT = 'Book removed.';
const UNDO_LABEL = 'Undo';
const PLAIN_TOAST_BUTTON = 'Plain toast';
const ACTION_TOAST_BUTTON = 'Action toast';

function ToastHost({ onAction }: { onAction: () => void }) {
  const toast = useToast();
  return (
    <div>
      <button type="button" onClick={() => toast(PLAIN_TEXT)}>
        {PLAIN_TOAST_BUTTON}
      </button>
      <button type="button" onClick={() => toast(ACTION_TEXT, { label: UNDO_LABEL, onAction })}>
        {ACTION_TOAST_BUTTON}
      </button>
    </div>
  );
}

function renderToasts() {
  const onAction = vi.fn();
  render(
    <ToastProvider>
      <ToastHost onAction={onAction} />
    </ToastProvider>,
  );
  return { onAction };
}

function showToast(buttonName: string): void {
  fireEvent.click(screen.getByRole('button', { name: buttonName }));
}

describe('Toast — US7 eylemli bildirim', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('toast_with_action_renders_button', () => {
    renderToasts();
    showToast(ACTION_TOAST_BUTTON);

    const status = screen.getByRole('status');
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(screen.getByText(ACTION_TEXT)).not.toBeNull();
    const action = screen.getByRole('button', { name: UNDO_LABEL });
    expect(action.tagName).toBe('BUTTON');
    expect(action.getAttribute('type')).toBe('button');
  });

  it('action_click_invokes_and_dismisses', () => {
    const { onAction } = renderToasts();
    showToast(ACTION_TOAST_BUTTON);

    fireEvent.click(screen.getByRole('button', { name: UNDO_LABEL }));

    expect(onAction).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(ACTION_TEXT)).toBeNull();
    expect(screen.queryByRole('button', { name: UNDO_LABEL })).toBeNull();
  });

  it('a_toast_dismissed_under_the_pointer_does_not_freeze_the_next_toast', () => {
    // Caught in the real exe: on clicking [Undo] the toast closes under the cursor and `mouseleave` never arrives;
    // a stale "hovered" state paused the counter of later notifications forever.
    renderToasts();
    showToast(ACTION_TOAST_BUTTON);
    fireEvent.mouseEnter(screen.getByRole('status'));
    fireEvent.click(screen.getByRole('button', { name: UNDO_LABEL }));
    expect(screen.queryByText(ACTION_TEXT)).toBeNull();

    showToast(ACTION_TOAST_BUTTON);
    act(() => {
      vi.advanceTimersByTime(8100);
    });
    expect(screen.queryByText(ACTION_TEXT)).toBeNull();
  });

  it('toast_with_action_persists_8s_and_pauses_on_hover', () => {
    renderToasts();
    showToast(ACTION_TOAST_BUTTON);
    const status = screen.getByRole('status');

    // 8 s threshold: still visible after 7.9 s.
    act(() => {
      vi.advanceTimersByTime(7900);
    });
    expect(screen.queryByText(ACTION_TEXT)).not.toBeNull();

    // While the mouse is over it the counter stops: the toast does not close even after 30 s.
    fireEvent.mouseEnter(status);
    act(() => {
      vi.advanceTimersByTime(30000);
    });
    expect(screen.queryByText(ACTION_TEXT)).not.toBeNull();

    // On leaving it continues with the remaining 100 ms.
    fireEvent.mouseLeave(status);
    act(() => {
      vi.advanceTimersByTime(99);
    });
    expect(screen.queryByText(ACTION_TEXT)).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByText(ACTION_TEXT)).toBeNull();

    // Focus also stops the counter: no time elapses while the button is focused.
    showToast(ACTION_TOAST_BUTTON);
    const action = screen.getByRole('button', { name: UNDO_LABEL });
    act(() => {
      action.focus();
    });
    act(() => {
      vi.advanceTimersByTime(30000);
    });
    expect(screen.queryByText(ACTION_TEXT)).not.toBeNull();
    act(() => {
      action.blur();
    });
    act(() => {
      vi.advanceTimersByTime(8000);
    });
    expect(screen.queryByText(ACTION_TEXT)).toBeNull();
  });

  it('plain_toast_unchanged', () => {
    renderToasts();
    showToast(PLAIN_TOAST_BUTTON);

    expect(screen.getByText(PLAIN_TEXT)).not.toBeNull();
    expect(screen.queryByRole('button', { name: UNDO_LABEL })).toBeNull();

    // The current value is kept: 3200 ms.
    act(() => {
      vi.advanceTimersByTime(3199);
    });
    expect(screen.queryByText(PLAIN_TEXT)).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByText(PLAIN_TEXT)).toBeNull();
  });
});
