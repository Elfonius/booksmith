/**
 * Shell slots.
 *
 * The prototype view contract (`ctx.topbar`, `ctx.aside`, `ctx.sidebar`) becomes
 * portal slots in React: screens produce the top bar, the right column and the sidebar
 * extra from their own state, and the shell draws the layout. So when a screen
 * redraws the slots stay on the same DOM node (focus and scroll
 * state are not lost).
 *
 * `data-aside="on"` is written only when content arrives in the right column; the shell CSS
 * opens the third column by this attribute (prototype `setAside`).
 */

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface SlotTargets {
  topbar: HTMLElement | null;
  aside: HTMLElement | null;
  sidebar: HTMLElement | null;
  setTopbar: (node: HTMLElement | null) => void;
  setAside: (node: HTMLElement | null) => void;
  setSidebar: (node: HTMLElement | null) => void;
}

const SlotContext = createContext<SlotTargets>({
  topbar: null,
  aside: null,
  sidebar: null,
  setTopbar: () => undefined,
  setAside: () => undefined,
  setSidebar: () => undefined,
});

export function SlotProvider({ children }: { children: ReactNode }) {
  const [targets, setTargets] = useState<
    Omit<SlotTargets, 'setTopbar' | 'setAside' | 'setSidebar'>
  >({
    topbar: null,
    aside: null,
    sidebar: null,
  });
  const [api] = useState<Pick<SlotTargets, 'setTopbar' | 'setAside' | 'setSidebar'>>(() => ({
    setTopbar: (node) =>
      setTargets((current) => (current.topbar === node ? current : { ...current, topbar: node })),
    setAside: (node) =>
      setTargets((current) => (current.aside === node ? current : { ...current, aside: node })),
    setSidebar: (node) =>
      setTargets((current) => (current.sidebar === node ? current : { ...current, sidebar: node })),
  }));
  return <SlotContext.Provider value={{ ...targets, ...api }}>{children}</SlotContext.Provider>;
}

export function useSlotTargets(): Pick<SlotTargets, 'setTopbar' | 'setAside' | 'setSidebar'> {
  const { setTopbar, setAside, setSidebar } = useContext(SlotContext);
  return { setTopbar, setAside, setSidebar };
}

/** Content for the top bar (the screen's own toolbar). */
export function TopBarSlot({ children }: { children: ReactNode }) {
  const { topbar } = useContext(SlotContext);
  return topbar === null ? null : createPortal(children, topbar);
}

/** Content for the right column (library diorama); its presence turns on `data-aside`. */
export function AsideSlot({ children }: { children: ReactNode }) {
  const { aside } = useContext(SlotContext);
  const active = children !== null && children !== undefined && aside !== null;
  useEffect(() => {
    const root = document.documentElement;
    if (active) root.dataset.aside = 'on';
    else if (root.dataset.aside !== undefined) root.dataset.aside = 'off';
    return () => {
      root.dataset.aside = 'off';
    };
  }, [active]);
  return aside === null ? null : createPortal(children, aside);
}

/** Sidebar extra (the "Shelves" list in Minimal). */
export function SidebarSlot({ children }: { children: ReactNode }) {
  const { sidebar } = useContext(SlotContext);
  return sidebar === null ? null : createPortal(children, sidebar);
}
