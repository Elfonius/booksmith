/**
 * Top bar slot.
 *
 * In the prototype the view fills the top bar (`ctx.topbar`): in the library title +
 * search + view + Add book, in the reader back + book + page + actions.
 * The shell only draws the place and size; the content arrives from the screen via a portal.
 */

import type { ReactNode } from 'react';

export interface TopBarProps {
  onRef: (node: HTMLElement | null) => void;
  className?: string;
  children?: ReactNode;
}

export function TopBar({ onRef, className, children }: TopBarProps) {
  return (
    <header
      ref={onRef}
      className={className === undefined ? 'bs-topbar' : `bs-topbar ${className}`}
    >
      {children}
    </header>
  );
}
