/**
 * Shell slots.
 *
 * The prototype view contract (`ctx.topbar`, `ctx.sidebar`) becomes
 * portal slots in React: screens produce the top bar and the sidebar
 * extra from their own state, and the shell draws the layout. So when a screen
 * redraws the slots stay on the same DOM node (focus and scroll
 * state are not lost).
 */

import { createContext, useContext, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface SlotTargets {
  topbar: HTMLElement | null;
  sidebar: HTMLElement | null;
  setTopbar: (node: HTMLElement | null) => void;
  setSidebar: (node: HTMLElement | null) => void;
}

const SlotContext = createContext<SlotTargets>({
  topbar: null,
  sidebar: null,
  setTopbar: () => undefined,
  setSidebar: () => undefined,
});

export function SlotProvider({ children }: { children: ReactNode }) {
  const [targets, setTargets] = useState<Omit<SlotTargets, 'setTopbar' | 'setSidebar'>>({
    topbar: null,
    sidebar: null,
  });
  const [api] = useState<Pick<SlotTargets, 'setTopbar' | 'setSidebar'>>(() => ({
    setTopbar: (node) =>
      setTargets((current) => (current.topbar === node ? current : { ...current, topbar: node })),
    setSidebar: (node) =>
      setTargets((current) => (current.sidebar === node ? current : { ...current, sidebar: node })),
  }));
  return <SlotContext.Provider value={{ ...targets, ...api }}>{children}</SlotContext.Provider>;
}

export function useSlotTargets(): Pick<SlotTargets, 'setTopbar' | 'setSidebar'> {
  const { setTopbar, setSidebar } = useContext(SlotContext);
  return { setTopbar, setSidebar };
}

/** Content for the top bar (the screen's own toolbar). */
export function TopBarSlot({ children }: { children: ReactNode }) {
  const { topbar } = useContext(SlotContext);
  return topbar === null ? null : createPortal(children, topbar);
}

/** Sidebar extra (the "Shelves" list in Minimal). */
export function SidebarSlot({ children }: { children: ReactNode }) {
  const { sidebar } = useContext(SlotContext);
  return sidebar === null ? null : createPortal(children, sidebar);
}
