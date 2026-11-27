/**
 * Shared popup surfaces: menu, dialog, tooltip, toast.
 *
 * The React counterpart of the prototype's `BS.ui` contract. Same behavior: Esc and outside
 * click close, focus returns to the opener; arrows/Home/End navigate the menu and it starts
 * on the selected item; `<dialog>` uses the native focus trap.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';

import { useLanguage, useStyleKind } from '../screens/workshop/hooks';
import { useLatest } from './useLatest';

function layer(): HTMLElement {
  return document.getElementById('bs-layer') ?? document.body;
}

/* ---------------------------------------------------------------- positioned surface */

export type PopoverPlacement = 'below' | 'side';

/** Pointer (or other point) position: a context menu opens at the clicked spot, not at the trigger. */
export interface PopoverPoint {
  x: number;
  y: number;
}

interface AnchoredPopoverOptions {
  anchor: HTMLElement | null;
  /** `below`: under the trigger; `side`: to its right (to the left if it overflows). */
  placement?: PopoverPlacement;
  /** If given, the position is computed from this point (flipped at the screen edge: to the left if it overflows right, upward if it overflows the bottom). */
  point?: PopoverPoint | null;
  /**
   * Called once in the frame after the position becomes visible. Focus is given
   * here: `.focus()` on a `visibility: hidden` element is silently swallowed, and visibility
   * applies only once the layout effect's state update is painted.
   */
  onPlaced?: (box: HTMLDivElement) => void;
}

export interface AnchoredPopover {
  boxRef: RefObject<HTMLDivElement | null>;
  style: CSSProperties;
}

const POPOVER_GAP = 4;

/** Clamps the box into the visible area (at least a `POPOVER_GAP` gap). */
function clampToViewport(left: number, top: number, box: DOMRect): CSSProperties {
  const maxLeft = Math.max(POPOVER_GAP, window.innerWidth - POPOVER_GAP - box.width);
  const maxTop = Math.max(POPOVER_GAP, window.innerHeight - POPOVER_GAP - box.height);
  return {
    left: `${Math.min(Math.max(POPOVER_GAP, left), maxLeft)}px`,
    top: `${Math.min(Math.max(POPOVER_GAP, top), maxTop)}px`,
  };
}

/** Point position: if it overflows the right/bottom edge it flips to the other side of the pointer, then is clamped. */
export function placeAtPoint(point: PopoverPoint, box: DOMRect): CSSProperties {
  let left = point.x;
  let top = point.y;
  if (left + box.width > window.innerWidth - POPOVER_GAP) left = point.x - box.width;
  if (top + box.height > window.innerHeight - POPOVER_GAP) top = point.y - box.height;
  return clampToViewport(left, top, box);
}

function placePopover(rect: DOMRect, box: DOMRect, placement: PopoverPlacement): CSSProperties {
  const gap = POPOVER_GAP;
  let left: number;
  let top: number;
  if (placement === 'side') {
    left = rect.right + gap;
    top = rect.top;
    if (left + box.width > window.innerWidth - gap)
      left = Math.max(gap, rect.left - gap - box.width);
    if (top + box.height > window.innerHeight - gap)
      top = Math.max(gap, window.innerHeight - gap - box.height);
  } else {
    left = rect.left;
    top = rect.bottom + gap;
    if (left + box.width > window.innerWidth - gap)
      left = Math.max(gap, window.innerWidth - gap - box.width);
    if (top + box.height > window.innerHeight - gap)
      top = Math.max(gap, rect.top - gap - box.height);
  }
  return { left: `${Math.max(gap, left)}px`, top: `${Math.max(gap, top)}px` };
}

/**
 * Shared behavior of an anchored popup surface: measure, fit to the viewport, make
 * visible and leave the first focus to the frame after positioning. The menu
 * and `ThemedSelect` use the same hook; the personalization panel also moves to this contract.
 */
export function useAnchoredPopover({
  anchor,
  placement = 'below',
  point = null,
  onPlaced,
}: AnchoredPopoverOptions): AnchoredPopover {
  const boxRef = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<CSSProperties>({ left: 0, top: 0, visibility: 'hidden' });
  const onPlacedRef = useLatest(onPlaced);
  const pointX = point?.x;
  const pointY = point?.y;

  useLayoutEffect(() => {
    const box = boxRef.current;
    if (box === null || anchor === null) return;
    const bounds = box.getBoundingClientRect();
    const placed =
      pointX !== undefined && pointY !== undefined
        ? placeAtPoint({ x: pointX, y: pointY }, bounds)
        : placePopover(anchor.getBoundingClientRect(), bounds, placement);
    setStyle({ ...placed, visibility: 'visible' });
    const frame = requestAnimationFrame(() => {
      const node = boxRef.current;
      if (node !== null) onPlacedRef.current?.(node);
    });
    return () => cancelAnimationFrame(frame);
  }, [anchor, placement, pointX, pointY, onPlacedRef]);

  return { boxRef, style };
}

/**
 * Right-click pointer point: callers that open a context menu pass only the trigger (`anchor`); if the last
 * mouse right-click is fresh (500 ms) when the menu opens, the surface opens at that point. Keyboard (Shift+F10, Menu key) and
 * touch have `button !== 2`, so they keep positioning against the trigger.
 */
interface ContextClick extends PopoverPoint {
  at: number;
}
let lastContextClick: ContextClick | null = null;
if (typeof document !== 'undefined') {
  document.addEventListener(
    'contextmenu',
    (event) => {
      lastContextClick =
        event.button === 2 ? { x: event.clientX, y: event.clientY, at: performance.now() } : null;
    },
    true,
  );
}

function recentContextPoint(): PopoverPoint | null {
  if (lastContextClick === null || performance.now() - lastContextClick.at > 500) return null;
  return { x: lastContextClick.x, y: lastContextClick.y };
}

/* ---------------------------------------------------------------- menu */
/** Menu row icons (12x12 multi-color sprites; `menu-icons.mjs`). Not drawn in Minimal. */
export type MenuIconName = 'open' | 'shelf' | 'queue' | 'folder' | 'bin' | 'info';

export interface MenuItem {
  id: string;
  label: string;
  checked?: boolean;
  hint?: string;
  /** If not given it is derived from the row id (`DEFAULT_MENU_ICON`); with no match the row has no icon. */
  icon?: MenuIconName;
}

export interface MenuGroup {
  id?: string;
  label?: string;
  items: MenuItem[];
  /** `false`: action group (`menuitem`, no checkbox, icon slot); if not given, an option group. */
  radio?: boolean;
}

interface MenuProps {
  anchor: HTMLElement | null;
  groups: MenuGroup[];
  label: string;
  onPick: (id: string, groupId: string | undefined) => void;
  onClose: () => void;
  /** Opening point (e.g. the pointer); if not given the last mouse right-click, otherwise the trigger. */
  point?: PopoverPoint | null;
}

/** Icons of known action ids (icons appear automatically as callers provide ids). */
const DEFAULT_MENU_ICON: Readonly<Record<string, MenuIconName>> = {
  open: 'open',
  shelf: 'shelf',
  queue: 'queue',
  unqueue: 'queue',
  reveal: 'folder',
  relink: 'folder',
  remove: 'bin',
  delete: 'bin',
  forget: 'bin',
  help: 'info',
  details: 'info',
};

/** Hard-to-undo actions: a stitch separator is placed above them (their icon is an ash bin, not an alarm). */
const DESTRUCTIVE_MENU_IDS: ReadonlySet<string> = new Set(['remove', 'delete', 'forget']);

function menuIconOf(item: MenuItem, group: MenuGroup): MenuIconName | undefined {
  if (item.icon !== undefined) return item.icon;
  if (group.id === 'add') return 'shelf';
  return DEFAULT_MENU_ICON[item.id];
}

function menuItemsOf(box: HTMLElement | null): HTMLButtonElement[] {
  return box === null ? [] : Array.from(box.querySelectorAll<HTMLButtonElement>('.bs-menu-i'));
}

/** Row to focus on open: the first checked (selected) item, otherwise the first row. */
function initialItemIndex(groups: MenuGroup[]): number {
  let flat = 0;
  for (const group of groups) {
    for (const item of group.items) {
      if (item.checked === true) return flat;
      flat += 1;
    }
  }
  return 0;
}

export function Menu({ anchor, groups, label, onPick, onClose, point }: MenuProps) {
  // An inline onClose gets a new identity on every render; if the effect depends on it
  // focus jumps to the start whenever the parent re-renders.
  const onCloseRef = useLatest(onClose);
  const smithy = useStyleKind() === 'smithy';
  const language = useLanguage();
  // The opening point is pinned once: later renders do not move the menu.
  const [openPoint] = useState<PopoverPoint | null>(() => point ?? recentContextPoint());
  const initial = useRef(initialItemIndex(groups));
  const total = groups.reduce((sum, group) => sum + group.items.length, 0);
  // WAI-ARIA menu pattern: roving tabindex (a single row in tab order, arrows move it).
  const [active, setActive] = useState(() => initialItemIndex(groups));
  const activeIndex = total === 0 ? -1 : Math.min(active, total - 1);

  const focusInitial = useCallback((box: HTMLDivElement): void => {
    const items = menuItemsOf(box);
    const index = Math.min(initial.current, items.length - 1);
    items[index]?.focus();
  }, []);
  const { boxRef, style } = useAnchoredPopover({
    anchor,
    point: openPoint,
    onPlaced: focusInitial,
  });

  /** Esc/Tab: close and give focus to the opening control (focus is not lost when the menu closes). */
  const closeToTrigger = useCallback((): void => {
    if (anchor?.isConnected === true) anchor.focus();
    onCloseRef.current();
  }, [anchor, onCloseRef]);

  useEffect(() => {
    if (anchor === null) return;
    const previousHasPopup = anchor.getAttribute('aria-haspopup');
    anchor.setAttribute('aria-expanded', 'true');
    anchor.setAttribute('aria-haspopup', 'menu');
    // Card context menu: even if the card loses :focus-within the "…" button stays
    // visible (prototype `data-menu` flag).
    const host = anchor.closest<HTMLElement>('.bs-bk') ?? null;
    host?.setAttribute('data-menu', '1');
    const onDown = (event: Event): void => {
      const target = event.target as Node | null;
      if (target !== null && !boxRef.current?.contains(target) && !anchor.contains(target)) {
        // An outside click closes but does not steal focus: the user clicked elsewhere.
        onCloseRef.current();
      }
    };
    // pointerdown: mouse, touch and pen in a single event; the menu closes without
    // changing the click's target.
    document.addEventListener('pointerdown', onDown, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      anchor.setAttribute('aria-expanded', 'false');
      if (previousHasPopup === null) anchor.removeAttribute('aria-haspopup');
      else anchor.setAttribute('aria-haspopup', previousHasPopup);
      host?.removeAttribute('data-menu');
    };
  }, [anchor, boxRef, onCloseRef]);

  /**
   * On a press on the box surface (non-row: group heading, frame gap) the mousedown
   * default is prevented. If it were not, the browser would leave focus on body, the
   * `onBlur` below would unmount the menu BEFORE mouseup, and the click could be
   * hit-tested to the page behind (e.g. a book card link) and activate it.
   * With the default prevented focus stays in the menu, the menu lives until mouseup,
   * and `onSurfaceClick` handles closing.
   */
  const onSurfaceDown = (event: React.MouseEvent<HTMLDivElement>): void => {
    const item = (event.target as HTMLElement | null)?.closest('.bs-menu-i') ?? null;
    if (item !== null) return;
    event.preventDefault();
  };

  /** A click outside the rows (heading/gap) closes the menu; focus is not stolen back. */
  const onSurfaceClick = (event: React.MouseEvent<HTMLDivElement>): void => {
    const item = (event.target as HTMLElement | null)?.closest('.bs-menu-i') ?? null;
    if (item !== null) return;
    onCloseRef.current();
  };

  /**
   * If focus escapes the menu, close it. Clicking an unfocusable surface such as a group
   * heading leaves focus on body by browser behavior; if the menu stayed open keydown would
   * no longer reach it and Esc/Tab would die. Closing does NOT pull focus back:
   * the user has moved elsewhere (by shortcut or click).
   */
  const onBlur = (event: React.FocusEvent<HTMLDivElement>): void => {
    const next = event.relatedTarget as Node | null;
    if (
      next !== null &&
      (boxRef.current?.contains(next) === true || anchor?.contains(next) === true)
    ) {
      return;
    }
    onCloseRef.current();
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const items = menuItemsOf(boxRef.current);
    if (items.length === 0) return;
    // Find the right row for events coming from inline `<span>`s too: first the event's
    // target, then (if the target is the menu container) the real focus in the document.
    const target = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>('.bs-menu-i');
    const index = items.indexOf(target ?? (document.activeElement as HTMLButtonElement));
    const move = (next: number): void => {
      items[Math.max(0, Math.min(items.length - 1, next))]?.focus();
    };
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeToTrigger();
    } else if (event.key === 'Tab') {
      // The menu lives in a portal; natural tab order does not return to product content. Close and
      // give focus to the opening control, do not leave it on a dead node.
      event.preventDefault();
      closeToTrigger();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      move(index < 0 ? 0 : (index + 1) % items.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      move(index < 0 ? items.length - 1 : (index - 1 + items.length) % items.length);
    } else if (event.key === 'Home') {
      event.preventDefault();
      move(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      move(items.length - 1);
    } else if (event.key === 'Enter' || event.key === ' ') {
      // A native button produces click from the keyboard; still activate explicitly: jsdom
      // and some WebView versions do not derive click from keydown. preventDefault
      // blocks the native second activation (Space keyup).
      event.preventDefault();
      items[index]?.click();
    }
  };

  // If at least one row in an action group has an icon, all action rows reserve an icon slot (aligned column).
  const anyIcon = groups.some(
    (group) =>
      group.radio === false && group.items.some((item) => menuIconOf(item, group) !== undefined),
  );

  let flat = 0;
  return createPortal(
    <div
      ref={boxRef}
      className="bs-pop bs-panel bs-menu-pop"
      role="menu"
      aria-label={label}
      style={style}
      onKeyDown={onKeyDown}
      onBlur={onBlur}
      onMouseDown={onSurfaceDown}
      onClick={onSurfaceClick}
    >
      <div className="bs-menu bs-stitcher">
        {groups.map((group, groupIndex) => {
          const action = group.radio === false;
          return (
            <div key={group.id ?? `g${groupIndex}`} role="presentation">
              {groupIndex === 0 ? null : <div className="bs-menu-sep" role="separator" />}
              {group.label === undefined ? null : (
                <div className="bs-menu-h" role="presentation">
                  {smithy ? group.label.toLocaleUpperCase(language) : group.label}
                </div>
              )}
              {group.items.map((item, itemIndex) => {
                const index = flat;
                flat += 1;
                const icon = action ? menuIconOf(item, group) : undefined;
                const marked = !action || item.checked !== undefined;
                return (
                  <div key={item.id} role="presentation">
                    {action && itemIndex > 0 && DESTRUCTIVE_MENU_IDS.has(item.id) ? (
                      <div className="bs-menu-sep" role="separator" />
                    ) : null}
                    <button
                      type="button"
                      role={action ? 'menuitem' : 'menuitemradio'}
                      aria-checked={
                        action && item.checked === undefined
                          ? undefined
                          : item.checked === true
                            ? 'true'
                            : 'false'
                      }
                      className="bs-menu-i"
                      data-id={item.id}
                      tabIndex={index === activeIndex ? 0 : -1}
                      onFocus={() => setActive(index)}
                      onClick={() => {
                        onPick(item.id, group.id);
                        onClose();
                        // After a selection focus returns to the link; if a dialog opened
                        // focus stays there (prototype `returnTo` behavior).
                        requestAnimationFrame(() => {
                          if (
                            anchor?.isConnected === true &&
                            document.querySelector('dialog[open]') === null
                          ) {
                            anchor.focus();
                          }
                        });
                      }}
                    >
                      {marked ? (
                        <span className="bs-menu-mark" aria-hidden="true" />
                      ) : anyIcon ? (
                        <span className="bs-menu-ic" data-icon={icon} aria-hidden="true" />
                      ) : null}
                      <span className="bs-menu-l">{item.label}</span>
                      {item.hint === undefined ? null : (
                        <span className="bs-menu-hint">{item.hint}</span>
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>,
    layer(),
  );
}

/* ---------------------------------------------------------------- dialog */
export interface DialogAction {
  label: string;
  primary?: boolean;
  onClick?: () => void;
  /** Disabled button (e.g. Save on an empty title); clicking does nothing. */
  disabled?: boolean;
  /** The dialog does not close after the click (the caller closes it when validation/writing finishes). */
  keepOpen?: boolean;
  /** Extra appearance class for the button (e.g. `bs-se-danger` on a destructive action). */
  className?: string;
  /** Give initial focus to this button (a safe option such as Cancel in a destructive confirmation). */
  autoFocus?: boolean;
}

interface DialogProps {
  title: string;
  body: ReactNode;
  actions: DialogAction[];
  onClose: () => void;
  /** Extra appearance class (e.g. the width of the reader shortcut help). */
  className?: string;
}

export function Dialog({ title, body, actions, onClose, className }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const autoFocusRef = useRef<HTMLButtonElement>(null);
  const hasAutoFocus = actions.some((action) => action.autoFocus === true);
  /** jsdom/old WebView: without `showModal` it looks the same via the `open` attribute. */
  const closeDialog = (): void => {
    const node = ref.current;
    if (node === null) return;
    if (typeof node.close === 'function') node.close();
    else {
      node.removeAttribute('open');
      onClose();
    }
  };
  useEffect(() => {
    const node = ref.current;
    if (node === null || node.open) return;
    if (typeof node.showModal === 'function') node.showModal();
    else node.setAttribute('open', '');
    // Removal also removes the modal layer; calling close() here could fire the close event a
    // second time and put onClose in a loop.
    return undefined;
  }, []);
  // If the open form has its own focus RAF, run after it: the safe option keeps the initial focus.
  useEffect(() => {
    if (!hasAutoFocus) return undefined;
    const frame = requestAnimationFrame(() => autoFocusRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [hasAutoFocus]);
  return createPortal(
    <dialog
      ref={ref}
      className={`bs-dialog bs-panel${className === undefined ? '' : ` ${className}`}`}
      aria-label={title}
      onClose={onClose}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          closeDialog();
        }
      }}
      onCancel={(event) => {
        event.preventDefault();
        closeDialog();
      }}
    >
      {/* Smithy: body parchment (day) / leather (night) inside the stitch ring, frame outside; only a wrapper in Minimal. */}
      <div className="bs-dlg-in bs-stitcher">
        <h2 className="bs-dialog-h">{title}</h2>
        <div className="bs-dialog-b">{body}</div>
        <div className="bs-dialog-a">
          {actions.map((action) => (
            <button
              key={action.label}
              ref={action.autoFocus === true ? autoFocusRef : undefined}
              type="button"
              className={`bs-btn ${action.primary === true ? 'bs-btn-primary' : 'bs-btn-plate'}${action.className === undefined ? '' : ` ${action.className}`}`}
              disabled={action.disabled === true}
              autoFocus={action.autoFocus === true}
              onClick={() => {
                action.onClick?.();
                if (action.keepOpen !== true) onClose();
              }}
            >
              {action.label}
            </button>
          ))}
        </div>
      </div>
    </dialog>,
    layer(),
  );
}

/* ---------------------------------------------------------------- tooltip */
export interface TipState {
  anchor: HTMLElement;
  content: ReactNode;
}

export function TooltipView({ tip }: { tip: TipState | null }) {
  const ref = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<CSSProperties>({ left: 0, top: 0, visibility: 'hidden' });
  useLayoutEffect(() => {
    const box = ref.current;
    if (box === null || tip === null) return;
    const rect = tip.anchor.getBoundingClientRect();
    const bounds = box.getBoundingClientRect();
    const gap = 6;
    let left = rect.left + rect.width / 2 - bounds.width / 2;
    let top = rect.bottom + gap;
    if (top + bounds.height > window.innerHeight - gap)
      top = Math.max(gap, rect.top - gap - bounds.height);
    left = Math.min(Math.max(gap, left), window.innerWidth - gap - bounds.width);
    setStyle({ left: `${left}px`, top: `${top}px`, visibility: 'visible' });
  }, [tip]);
  if (tip === null) return null;
  return createPortal(
    <div ref={ref} className="bs-tooltip" role="tooltip" style={style}>
      {tip.content}
    </div>,
    layer(),
  );
}

/** Delayed tooltip: shown once the pointer rests for 450 ms (prototype `tipLater`). */
export function useTooltip(): {
  tip: TipState | null;
  show: (anchor: HTMLElement, content: ReactNode) => void;
  hide: () => void;
} {
  const [tip, setTip] = useState<TipState | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hide = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    setTip(null);
  }, []);
  const show = useCallback((anchor: HTMLElement, content: ReactNode) => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => setTip({ anchor, content }), 450);
  }, []);
  useEffect(() => hide, [hide]);
  return { tip, show, hide };
}

/* ---------------------------------------------------------------- toast */
/**
 * The action button's label comes from the caller; the shared "Undo" label
 * is the dictionary key `toast.undo` (used by the removal flow).
 */
export interface ToastAction {
  label: string;
  onAction(): void;
  /** Custom duration; if not given a toast with an action stays 8 s. */
  ttlMs?: number;
}

interface ToastView {
  text: string;
  action?: ToastAction;
}

interface ToastApi {
  toast: (text: string, action?: ToastAction) => void;
}

/** Default lifetime of a toast with an action. */
const ACTION_TOAST_MS = 8000;

const ToastContext = createContext<ToastApi>({ toast: () => undefined });

export function useToast(): (text: string, action?: ToastAction) => void {
  return useContext(ToastContext).toast;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const smithy = useStyleKind() === 'smithy';
  const [view, setView] = useState<ToastView | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Timer state: remaining time, last run instant, entries that pause it. */
  const remaining = useRef(0);
  const startedAt = useRef(0);
  const hovering = useRef(false);
  const focused = useRef(false);

  const dismiss = useCallback((): void => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    remaining.current = 0;
    // If a toast closes under the pointer/focus, `mouseleave`/`blur` never arrives; the stale "hovered" state
    // would pause the timer of later toasts forever (after clicking [Undo] no toast ever closed).
    hovering.current = false;
    focused.current = false;
    setView(null);
  }, []);

  /** Starts the timer with the remaining time; if pointer/focus pauses it, it stays on hold. */
  const arm = useCallback((): void => {
    if (timer.current !== null || hovering.current || focused.current) return;
    startedAt.current = Date.now();
    timer.current = setTimeout(dismiss, remaining.current);
  }, [dismiss]);

  /** Stops the timer and subtracts elapsed time from the remainder. */
  const pause = useCallback((): void => {
    if (timer.current === null) return;
    clearTimeout(timer.current);
    timer.current = null;
    remaining.current = Math.max(0, remaining.current - (Date.now() - startedAt.current));
  }, []);

  const toast = useCallback(
    (text: string, action?: ToastAction): void => {
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
      // If focus is on the old toast's action button (the DOM node is
      // reused) the timer stays paused; otherwise it is released.
      const active = typeof document === 'undefined' ? null : document.activeElement;
      focused.current =
        action !== undefined &&
        box.current !== null &&
        active !== null &&
        box.current.contains(active);
      setView({ text, action });
      if (action === undefined) {
        // A toast without an action keeps the existing 3200 ms (behavior unchanged).
        remaining.current = 3200;
        if (!hovering.current && !focused.current) {
          startedAt.current = Date.now();
          timer.current = setTimeout(dismiss, 3200);
        }
      } else {
        remaining.current = action.ttlMs ?? ACTION_TOAST_MS;
        arm();
      }
    },
    [arm, dismiss],
  );

  const api = useMemo(() => ({ toast }), [toast]);

  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );

  const onMouseEnter = (): void => {
    hovering.current = true;
    pause();
  };
  const onMouseLeave = (): void => {
    hovering.current = false;
    arm();
  };
  const onFocus = (): void => {
    focused.current = true;
    pause();
  };
  const onBlur = (event: React.FocusEvent<HTMLDivElement>): void => {
    const next = event.relatedTarget as Node | null;
    if (next !== null && event.currentTarget.contains(next)) return;
    focused.current = false;
    arm();
  };

  return (
    <ToastContext.Provider value={api}>
      {children}
      {view === null
        ? null
        : createPortal(
            <div
              ref={box}
              className="bs-toast bs-plate"
              role="status"
              aria-live="polite"
              onMouseEnter={onMouseEnter}
              onMouseLeave={onMouseLeave}
              onFocus={onFocus}
              onBlur={onBlur}
            >
              <span className="bs-toast-t">{view.text}</span>
              {view.action === undefined ? null : (
                <button
                  type="button"
                  className={`bs-btn bs-toast-act ${smithy ? 'bs-btn-primary' : 'bs-btn-quiet'}`}
                  data-bs-toast-action=""
                  onClick={() => {
                    const { action } = view;
                    // Close first: the action may show its own toast.
                    dismiss();
                    action?.onAction();
                  }}
                >
                  {view.action.label}
                </button>
              )}
            </div>,
            layer(),
          )}
    </ToastContext.Provider>
  );
}
