/**
 * Notebook: Notes and highlights, Bookmarks and Notebook pages as a single tabbed screen. The three screen components were moved
 * into the tabs as they are (`Notes.tsx`, `Bookmarks.tsx`, `Notebook.tsx`); here there is only the tab strip and which
 * screen to draw.
 */

import type { ReactNode } from 'react';

import type { Ipc } from '../../ipc';
import { HubTabs } from '../../shell/HubTabs';
import { NOTEBOOK_HUB } from '../../shell/hubs';
import type { Navigate, ViewName } from '../../shell/types';
import { Bookmarks } from '../Bookmarks';
import { Notebook } from '../Notebook';
import { Notes } from '../Notes';

export function NotebookHub({
  view,
  ipc,
  navigate,
  mock,
}: {
  /** `notes`, `bookmarks` or `notebook`. */
  view: ViewName;
  ipc: Ipc;
  navigate: Navigate;
  mock: boolean;
}): ReactNode {
  let screen: ReactNode;
  if (view === 'bookmarks') screen = <Bookmarks ipc={ipc} mock={mock} navigate={navigate} />;
  else if (view === 'notebook') screen = <Notebook ipc={ipc} mock={mock} navigate={navigate} />;
  else screen = <Notes ipc={ipc} mock={mock} navigate={navigate} />;
  return (
    <>
      <HubTabs hub={NOTEBOOK_HUB} view={view} navigate={navigate} />
      {screen}
    </>
  );
}
