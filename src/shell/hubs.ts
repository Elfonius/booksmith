/**
 * Tabbed screens (information architecture 9 -> 4+1): a single item in the sidebar, tabs inside.
 *
 * - **Room**: Workshop · Stats.
 * - **Notebook**: Notes and highlights · Bookmarks · Notebook pages.
 *
 * Each tab is its own view address (`?view=workshop|stats|notes|bookmarks|notebook`): old addresses do not break,
 * the back button works between tabs. This table is the SINGLE source for the sidebar (active item), the tab strip and the command palette.
 */

import type { MessageKey } from '../i18n';
import type { ViewName } from './types';

export type HubKey = 'room' | 'notebook';

export interface HubTab {
  readonly view: ViewName;
  readonly label: MessageKey;
}

export interface Hub {
  readonly key: HubKey;
  /** Menu and palette name. */
  readonly title: MessageKey;
  /** `aria-label` of the tab strip. */
  readonly tabsLabel: MessageKey;
  readonly tabs: ReadonlyArray<HubTab>;
}

export const ROOM_HUB: Hub = {
  key: 'room',
  title: 'nav.room',
  tabsLabel: 'room.tabs.label',
  tabs: [
    { view: 'workshop', label: 'nav.workshop' },
    { view: 'stats', label: 'nav.stats' },
  ],
};

export const NOTEBOOK_HUB: Hub = {
  key: 'notebook',
  title: 'nav.notebook',
  tabsLabel: 'notebook.hub.label',
  tabs: [
    { view: 'notes', label: 'notebook.hub.notes' },
    { view: 'bookmarks', label: 'nav.bookmarks' },
    { view: 'notebook', label: 'notebook.hub.pages' },
  ],
};

export const HUBS: ReadonlyArray<Hub> = [ROOM_HUB, NOTEBOOK_HUB];

/** The tabbed screen the view belongs to; `null` if none. */
export function hubOf(view: ViewName): Hub | null {
  return HUBS.find((hub) => hub.tabs.some((tab) => tab.view === view)) ?? null;
}
