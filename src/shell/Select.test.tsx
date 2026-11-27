// @vitest-environment jsdom
/**
 * `ThemedSelect` — the DOM and keyboard contract of the listbox dropdown selector.
 * The red tests were written to match the card names exactly:
 * open with Enter + focus on the selected option, arrow keys, Home/End, select
 * with Enter, close with Esc without change, `fold()`-based type-ahead search,
 * listbox/option roles and the selected marker, a disabled trigger.
 *
 * jsdom does not compute visibility: the first focus arrives in the post-position frame per
 * the `useAnchoredPopover` contract; so `requestAnimationFrame` is advanced
 * with a fake clock (same pattern as `ui.test.tsx`). The real visual distinction
 * (selected/hover/focus tokens) is verified from the `shell.css` rules.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { act, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import '../test/render'; // jsdom fakes + cleanup after every test
import { ThemedSelect, type SelectOption } from './Select';

// The embedded-text scan also scans test sources: visible JSX text is given as an expression,
// not as a plain text node (same rule as ui.test.tsx).
const ZOOM_LABEL = 'Zoom';
const CITY_LABEL = 'City';

type ZoomValue = 'width' | 'page' | '100' | '125';

const ZOOM_OPTIONS: readonly SelectOption<ZoomValue>[] = [
  { value: 'width', label: 'Fit width' },
  { value: 'page', label: 'Fit page', description: 'Whole page' },
  { value: '100', label: '100%' },
  { value: '125', label: '125%' },
];

const CITY_OPTIONS: readonly SelectOption<'ankara' | 'istanbul' | 'izmir'>[] = [
  { value: 'ankara', label: 'Ankara' },
  { value: 'istanbul', label: 'İstanbul' },
  { value: 'izmir', label: 'İzmir' },
];

function Host<V extends string>({
  label,
  options,
  initial,
  onChange,
}: {
  label: string;
  options: readonly SelectOption<V>[];
  initial: V;
  onChange?: (value: V) => void;
}) {
  const [value, setValue] = useState<V>(initial);
  return (
    <ThemedSelect
      id="demo-select"
      label={label}
      value={value}
      options={options}
      onChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
    />
  );
}

function trigger(label: string = ZOOM_LABEL): HTMLButtonElement {
  return screen.getByRole('button', { name: label });
}

function optionElements(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
}

/** Advances one frame under the fake clock (the post-position focus rAF). */
function flushFrame(): void {
  act(() => {
    vi.advanceTimersByTime(16);
  });
}

/** Opens with Enter and passes the post-position focus frame. */
function openWithEnter(label: string = ZOOM_LABEL): void {
  fireEvent.keyDown(trigger(label), { key: 'Enter' });
  flushFrame();
}

describe('ThemedSelect — US6', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('opens_with_enter_and_focuses_selected_option', () => {
    render(<Host label={ZOOM_LABEL} options={ZOOM_OPTIONS} initial="page" />);
    const button = trigger();
    expect(button.getAttribute('aria-haspopup')).toBe('listbox');
    expect(button.getAttribute('aria-expanded')).toBe('false');

    fireEvent.keyDown(button, { key: 'Enter' });
    const list = screen.getByRole('listbox');
    expect(list).not.toBeNull();
    // Focus arrives in the post-position frame (.focus() on a hidden element is swallowed).
    expect(document.activeElement).not.toBe(optionElements()[1]);

    flushFrame();
    const selected = optionElements().find(
      (option) => option.getAttribute('aria-selected') === 'true',
    );
    expect(selected).toBeDefined();
    expect(selected?.textContent).toContain('Fit page');
    expect(document.activeElement).toBe(selected);
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    expect(trigger().getAttribute('aria-controls')).toBe(list.id);
  });

  it('arrow_keys_move_active_option', () => {
    render(<Host label={ZOOM_LABEL} options={ZOOM_OPTIONS} initial="page" />);
    openWithEnter();

    const rows = optionElements();
    expect(document.activeElement).toBe(rows[1]);

    fireEvent.keyDown(rows[1] as HTMLElement, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(rows[2]);
    fireEvent.keyDown(rows[2] as HTMLElement, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(rows[3]);
    fireEvent.keyDown(rows[3] as HTMLElement, { key: 'ArrowDown' });
    expect(document.activeElement, 'ArrowDown başa sarmalar').toBe(rows[0]);

    fireEvent.keyDown(rows[0] as HTMLElement, { key: 'ArrowUp' });
    expect(document.activeElement, 'ArrowUp sona sarmalar').toBe(rows[3]);

    // Roving tabindex: only the active option is in the Tab order.
    const tabbable = optionElements().filter((option) => option.tabIndex === 0);
    expect(tabbable).toHaveLength(1);
    expect(tabbable[0]).toBe(document.activeElement);
  });

  it('home_end', () => {
    render(<Host label={ZOOM_LABEL} options={ZOOM_OPTIONS} initial="page" />);
    openWithEnter();

    const rows = optionElements();
    fireEvent.keyDown(rows[1] as HTMLElement, { key: 'End' });
    expect(document.activeElement).toBe(rows[3]);
    fireEvent.keyDown(rows[3] as HTMLElement, { key: 'Home' });
    expect(document.activeElement).toBe(rows[0]);
  });

  it('enter_selects_and_closes_returning_focus', () => {
    const onChange = vi.fn();
    render(<Host label={ZOOM_LABEL} options={ZOOM_OPTIONS} initial="page" onChange={onChange} />);
    openWithEnter();

    fireEvent.keyDown(optionElements()[1] as HTMLElement, { key: 'ArrowDown' });
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Enter' });

    expect(onChange).toHaveBeenCalledWith('100');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger());

    // Space also selects (same path as Enter).
    fireEvent.keyDown(trigger(), { key: ' ' });
    flushFrame();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: ' ' });
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });

  it('escape_closes_without_change', () => {
    const onChange = vi.fn();
    render(<Host label={ZOOM_LABEL} options={ZOOM_OPTIONS} initial="page" onChange={onChange} />);
    openWithEnter();

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' });

    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger());
  });

  it('typeahead_uses_fold', () => {
    render(<Host label={CITY_LABEL} options={CITY_OPTIONS} initial="ankara" />);
    openWithEnter(CITY_LABEL);

    // `fold('istanbul') === fold('İstanbul')`: ASCII spelling finds the Turkish option.
    for (const key of ['i', 's', 't', 'a', 'n', 'b', 'u', 'l']) {
      fireEvent.keyDown(document.activeElement as HTMLElement, { key });
    }

    expect(document.activeElement?.textContent).toContain('İstanbul');
    expect(screen.queryByRole('listbox')).not.toBeNull();
  });

  it('aria_listbox_roles_and_selected', () => {
    render(<Host label={ZOOM_LABEL} options={ZOOM_OPTIONS} initial="page" />);
    openWithEnter();

    const list = screen.getByRole('listbox');
    expect(list.getAttribute('aria-label')).toBe(ZOOM_LABEL);
    const rows = screen.getAllByRole('option');
    expect(rows).toHaveLength(ZOOM_OPTIONS.length);
    expect(rows.filter((row) => row.getAttribute('aria-selected') === 'true')).toHaveLength(1);
    expect(rows[1]?.getAttribute('aria-selected')).toBe('true');
    expect(rows[0]?.getAttribute('aria-selected')).toBe('false');
    // The selected item carries a visual marker: the check icon.
    expect(rows[1]?.querySelector('.bs-select-check .bs-svg')).not.toBeNull();
  });

  it('disabled_does_not_open', () => {
    render(
      <ThemedSelect
        id="demo-select"
        label={ZOOM_LABEL}
        value="page"
        options={ZOOM_OPTIONS}
        onChange={() => undefined}
        disabled
      />,
    );
    const button = trigger();
    expect(button.disabled).toBe(true);
    expect(button.getAttribute('aria-expanded')).toBe('false');

    fireEvent.keyDown(button, { key: 'Enter' });
    fireEvent.click(button);
    flushFrame();

    expect(screen.queryByRole('listbox')).toBeNull();
    expect(button.getAttribute('aria-expanded')).toBe('false');
  });

  it('selected_option_has_distinct_style_token', () => {
    const css = readFileSync(resolve('src', 'styles', 'shell.css'), 'utf8');
    const rule = (selector: string): string => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
    };
    const selected = rule(".bs-select-o[aria-selected='true']");
    const hover = rule('.bs-select-o:hover');
    const focus = rule('.bs-select-o:focus-visible');

    expect(selected, 'seçili arka planı state-selected tokeni').toContain(
      '--bs-color-state-selected',
    );
    // `row-hover`: in Minimal Dark `state-hover` was 1/255 away from the dropdown surface (matrix `selected-distinct`); same value in other themes.
    expect(hover, 'hover arka planı row-hover tokeni').toContain('--bs-color-row-hover');
    expect(focus, 'odak halkası focus-ring tokeni').toContain('--bs-focus-ring');
    expect(selected).not.toBe(hover);
  });
});
