/**
 * `ThemedSelect`: the product's single selector component.
 *
 * A native `<select>` is forbidden (ESLint `no-restricted-syntax`): the OS menu cannot carry the theme and
 * keyboard contract together. This component applies the WAI-ARIA listbox
 * pattern:
 *
 * - The trigger is `button[aria-haspopup=listbox][aria-expanded]`; the list in a portal is
 *   `role=listbox`, rows are `role=option` + `aria-selected`.
 * - Position and first focus are in the `useAnchoredPopover` hook: focus arrives on the frame
 *   after the surface becomes visible; if it overflows the viewport the list flips up.
 * - ArrowUp/Down + Home/End navigate, Enter/Space select, Esc/Tab close by giving
 *   focus back to the trigger; an outside pointerdown does not steal focus.
 * - Type-ahead search is folded with `fold()`: `istanbul` → `İstanbul`;
 *   the buffer resets after 600 ms.
 *
 * The selected row is visually distinct from hover: `state-selected` ground + check
 * icon (`shell.css`, a measurable token distinction).
 */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';

import { fold } from '../readers/pdf/fold';
import { Icon } from './icons';
import { useAnchoredPopover } from './ui';
import { useLatest } from './useLatest';

export interface SelectOption<V extends string> {
  value: V;
  label: string;
  description?: string;
}

export interface ThemedSelectProps<V extends string> {
  id: string;
  label: string;
  value: V;
  options: readonly SelectOption<V>[];
  onChange(value: V): void;
  disabled?: boolean;
}

/** Type-ahead search buffer window (ms). */
const TYPEAHEAD_MS = 600;

function layer(): HTMLElement {
  return document.getElementById('bs-layer') ?? document.body;
}

function optionElementsOf(box: HTMLElement | null): HTMLElement[] {
  return box === null ? [] : Array.from(box.querySelectorAll<HTMLElement>('.bs-select-o'));
}

interface ListSurfaceProps {
  id: string;
  label: string;
  anchor: HTMLElement | null;
  onPlaced: (box: HTMLDivElement) => void;
  /** Outside pointerdown: close, do not steal focus. */
  onOutside: () => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
  onBlur: (event: ReactFocusEvent<HTMLDivElement>) => void;
  onMouseDown: (event: ReactMouseEvent<HTMLDivElement>) => void;
  onClick: (event: ReactMouseEvent<HTMLDivElement>) => void;
  children: ReactNode;
}

/**
 * The list surface is rebound on every open. `useAnchoredPopover` does not reposition
 * unless the connection point changes; so the surface is a separate component and is unmounted
 * on close. So on the second open the position and the selected-row focus are refreshed too.
 */
function ListSurface({
  id,
  label,
  anchor,
  onPlaced,
  onOutside,
  onKeyDown,
  onBlur,
  onMouseDown,
  onClick,
  children,
}: ListSurfaceProps) {
  const { boxRef, style } = useAnchoredPopover({ anchor, placement: 'below', onPlaced });

  useEffect(() => {
    const onDown = (event: Event): void => {
      const target = event.target as Node | null;
      if (target !== null && !boxRef.current?.contains(target) && !anchor?.contains(target)) {
        onOutside();
      }
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [anchor, boxRef, onOutside]);

  return createPortal(
    <div
      ref={boxRef}
      id={id}
      className="bs-pop bs-panel bs-select-list"
      role="listbox"
      aria-label={label}
      style={style}
      onKeyDown={onKeyDown}
      onBlur={onBlur}
      onMouseDown={onMouseDown}
      onClick={onClick}
    >
      {/* Smithy: inner body parchment/leather + stitch ring (the same language as menus; `menus.css`); a plain wrapper in Minimal. */}
      <div className="bs-select-in bs-stitcher">{children}</div>
    </div>,
    layer(),
  );
}

export function ThemedSelect<V extends string>({
  id,
  label,
  value,
  options,
  onChange,
  disabled = false,
}: ThemedSelectProps<V>): ReactNode {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const selectedIndex = options.findIndex((option) => option.value === value);
  const [active, setActive] = useState(Math.max(0, selectedIndex));
  const activeRef = useLatest(active);
  const listId = `${id}-listbox`;
  const current = options.find((option) => option.value === value);

  // On the frame after the position becomes visible, focus the selected (active) row.
  const focusActive = useCallback(
    (box: HTMLDivElement): void => {
      const rows = optionElementsOf(box);
      rows[Math.min(activeRef.current, rows.length - 1)]?.focus();
    },
    [activeRef],
  );

  const close = useCallback((restoreFocus: boolean): void => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  const openList = useCallback((): void => {
    if (disabled) return;
    setActive(selectedIndex < 0 ? 0 : selectedIndex);
    setOpen(true);
  }, [disabled, selectedIndex]);

  const choose = useCallback(
    (index: number): void => {
      const option = options[index];
      if (option === undefined) return;
      onChange(option.value);
      close(true);
    },
    [close, onChange, options],
  );

  // The type-ahead buffer resets after 600 ms; cleared when the list closes.
  const typeahead = useRef('');
  const typeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (open) return;
    typeahead.current = '';
    if (typeTimer.current !== null) {
      clearTimeout(typeTimer.current);
      typeTimer.current = null;
    }
  }, [open]);
  useEffect(
    () => () => {
      if (typeTimer.current !== null) clearTimeout(typeTimer.current);
    },
    [],
  );

  const onTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>): void => {
    if (disabled || open) return;
    if (
      event.key === 'Enter' ||
      event.key === ' ' ||
      event.key === 'ArrowDown' ||
      event.key === 'ArrowUp'
    ) {
      // A native button produces a click on Enter/Space; prevent a second open.
      event.preventDefault();
      openList();
    }
  };

  const onListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const rows = optionElementsOf(event.currentTarget);
    if (rows.length === 0) return;
    const focused = rows.indexOf(document.activeElement as HTMLElement);
    const index = focused < 0 ? Math.min(activeRef.current, rows.length - 1) : focused;
    const move = (next: number): void => {
      const clamped = Math.max(0, Math.min(rows.length - 1, next));
      setActive(clamped);
      rows[clamped]?.focus();
    };

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (event.key === 'Tab') {
      // The list lives in a portal; the natural Tab order does not return to product content.
      event.preventDefault();
      close(true);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      move((index + 1) % rows.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      move((index - 1 + rows.length) % rows.length);
    } else if (event.key === 'Home') {
      event.preventDefault();
      move(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      move(rows.length - 1);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      choose(index);
    } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      // `fold()` is the single source: ASCII spelling finds the Turkish letter.
      event.preventDefault();
      typeahead.current += event.key;
      if (typeTimer.current !== null) clearTimeout(typeTimer.current);
      typeTimer.current = setTimeout(() => {
        typeahead.current = '';
      }, TYPEAHEAD_MS);
      const query = fold(typeahead.current);
      const match = options.findIndex((option) => fold(option.label).startsWith(query));
      if (match >= 0) move(match);
    }
  };

  const onListBlur = (event: ReactFocusEvent<HTMLDivElement>): void => {
    const next = event.relatedTarget as Node | null;
    if (
      next !== null &&
      (event.currentTarget.contains(next) || triggerRef.current?.contains(next) === true)
    ) {
      return;
    }
    // If focus escaped outside close; do not pull focus back (the user moved elsewhere).
    setOpen(false);
  };

  const onSurfaceDown = (event: ReactMouseEvent<HTMLDivElement>): void => {
    const row = (event.target as HTMLElement | null)?.closest('.bs-select-o') ?? null;
    if (row !== null) return;
    event.preventDefault();
  };

  const onSurfaceClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    const row = (event.target as HTMLElement | null)?.closest('.bs-select-o') ?? null;
    if (row === null) setOpen(false);
  };

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        className="bs-select-t"
        aria-haspopup="listbox"
        aria-expanded={open ? 'true' : 'false'}
        aria-controls={open ? listId : undefined}
        aria-label={label}
        disabled={disabled}
        onClick={() => {
          if (open) setOpen(false);
          else openList();
        }}
        onKeyDown={onTriggerKeyDown}
      >
        <span className="bs-select-v">{current?.label ?? value}</span>
        <Icon name="chevron" className="bs-select-c" />
      </button>
      {open ? (
        <ListSurface
          id={listId}
          label={label}
          anchor={triggerRef.current}
          onPlaced={focusActive}
          onOutside={() => setOpen(false)}
          onKeyDown={onListKeyDown}
          onBlur={onListBlur}
          onMouseDown={onSurfaceDown}
          onClick={onSurfaceClick}
        >
          {options.map((option, index) => (
            <div
              key={option.value}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === selectedIndex}
              className="bs-select-o"
              tabIndex={index === Math.min(active, options.length - 1) ? 0 : -1}
              data-value={option.value}
              onFocus={() => setActive(index)}
              onClick={() => choose(index)}
            >
              <span className="bs-select-check" aria-hidden="true">
                <Icon name="check" />
              </span>
              <span className="bs-select-b">
                <span className="bs-select-l">{option.label}</span>
                {option.description === undefined ? null : (
                  <span className="bs-select-d">{option.description}</span>
                )}
              </span>
            </div>
          ))}
        </ListSurface>
      ) : null}
    </>
  );
}
