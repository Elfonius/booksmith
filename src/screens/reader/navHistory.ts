/**
 * Reader navigation history: `Alt+←` / `Alt+→`.
 *
 * Only JUMPS are recorded: Contents, bookmark/note, search hit, page
 * box and the command palette. Page turning (arrow, Space, wheel) is not recorded; otherwise
 * every page would be a history entry. A pure data structure: no DOM, network or storage.
 *
 * It works like browser history: when you jump the place you came from goes onto the "back" stack and
 * the "forward" stack is emptied; `back(current)` puts the current position on the "forward" stack and
 * returns to the previous position. Consecutive jumps of the same kind (moving from hit to hit
 * in search) merge into a single entry: the user returns only to where they first started.
 */

/** Jump kind; used only in the coalesce decision. */
export type NavJumpKind = 'panel' | 'search' | 'goto';

/** Stack cap: old entries drop; memory does not grow without bound. */
export const NAV_HISTORY_LIMIT = 50;

export interface NavHistory {
  /** Jumped from position `from` to position `to`. If it is the same position or it merges no entry is added. */
  jump(from: number, to: number, kind: NavJumpKind): void;
  /** The previous position; `null` if none. `current` goes onto the "forward" stack. */
  back(current: number): number | null;
  /** The next position that was undone; `null` if none. `current` goes onto the "back" stack. */
  forward(current: number): number | null;
  /** Cleared when the book changes. */
  clear(): void;
  /** Diagnostic/test: stack sizes. */
  size(): { back: number; forward: number };
}

export function createNavHistory(limit: number = NAV_HISTORY_LIMIT): NavHistory {
  let backStack: number[] = [];
  let forwardStack: number[] = [];
  /** Kind of the last recorded jump and the position it arrived at: the coalescing criterion. */
  let last: { kind: NavJumpKind; to: number } | null = null;

  const push = (stack: number[], value: number): void => {
    stack.push(value);
    if (stack.length > limit) stack.shift();
  };

  return {
    jump(from, to, kind) {
      if (from === to) return;
      // A second jump of the same kind made without the user leaving the place the jump arrived at
      // (e.g. the next hit in search): the starting point is kept.
      if (last !== null && last.kind === kind && last.to === from && backStack.length > 0) {
        last = { kind, to };
        forwardStack = [];
        return;
      }
      push(backStack, from);
      forwardStack = [];
      last = { kind, to };
    },
    back(current) {
      const target = backStack.pop();
      if (target === undefined) return null;
      push(forwardStack, current);
      last = null;
      return target;
    },
    forward(current) {
      const target = forwardStack.pop();
      if (target === undefined) return null;
      push(backStack, current);
      last = null;
      return target;
    },
    clear() {
      backStack = [];
      forwardStack = [];
      last = null;
    },
    size() {
      return { back: backStack.length, forward: forwardStack.length };
    },
  };
}
