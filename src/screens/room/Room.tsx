/**
 * Room: Workshop and Stats as a single tabbed screen. The two screen components were moved into the tabs as they are
 * (`Workshop.tsx`, `Stats.tsx`); here there is only the tab strip and which screen to draw.
 */

import type { ReactNode } from 'react';

import type { Ipc } from '../../ipc';
import { HubTabs } from '../../shell/HubTabs';
import { ROOM_HUB } from '../../shell/hubs';
import type { Navigate, ViewName } from '../../shell/types';
import { Stats } from '../Stats';
import { Workshop } from '../Workshop';

export function Room({
  view,
  ipc,
  navigate,
  mock,
}: {
  /** `workshop` or `stats`. */
  view: ViewName;
  ipc: Ipc;
  navigate: Navigate;
  mock: boolean;
}): ReactNode {
  return (
    <>
      <HubTabs hub={ROOM_HUB} view={view} navigate={navigate} />
      {view === 'stats' ? (
        <Stats ipc={ipc} navigate={navigate} />
      ) : (
        <Workshop ipc={ipc} navigate={navigate} mock={mock} />
      )}
    </>
  );
}
