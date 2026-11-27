/**
 * Folder-add controller: listens for the "Add folder" request (menu, welcome, Settings > Data, command palette),
 * opens the folder picker, shows `FolderDialog` and at launch makes the "N new books found — add"
 * suggestion.
 *
 * There is no silent import: the launch check (`roots_check_new`) only counts; books enter only if the user
 * presses "Add" in the suggestion and confirms the summary. The check is done once per session (no daemon).
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

import { t } from '../../i18n';
import type { Ipc, RootsJobStatus } from '../../ipc';
import { useToast } from '../../shell/ui';
import {
  ADD_FOLDER_EVENT,
  ADD_FOLDER_PARAM,
  notifyRootsChanged,
  setNewFound,
  type AddFolderDetail,
} from './events';
import { FolderDialog } from './FolderDialog';
import type { FolderSource } from './useRootsJob';

/** Delay (ms) of the launch check: first paint and the book list come first. */
export const STARTUP_CHECK_DELAY_MS = 1200;
/** Lifetime (ms) of the "New books found" notification: an action notification, long enough to read. */
const FOUND_TOAST_MS = 15_000;

let startupChecked = false;

/** For tests: resets the once-per-session rule. */
export function resetStartupCheckForTest(): void {
  startupChecked = false;
}

export interface FolderAddControllerProps {
  ipc: Ipc;
  /** Books were added: the caller refreshes the library. */
  onImported?: () => void;
  /** Do the launch check (Library `true`; Settings `false`: the list is already visible there). */
  startupCheck?: boolean;
}

export function FolderAddController({
  ipc,
  onImported,
  startupCheck = false,
}: FolderAddControllerProps): ReactNode {
  const toast = useToast();
  const [source, setSource] = useState<FolderSource | null>(null);
  const sourceRef = useRef<FolderSource | null>(null);
  sourceRef.current = source;
  const onImportedRef = useRef(onImported);
  onImportedRef.current = onImported;

  const start = useCallback(
    async (rootId?: string): Promise<void> => {
      if (sourceRef.current !== null) return;
      if (rootId !== undefined) {
        setSource({ kind: 'root', rootId });
        return;
      }
      let picked: string | null;
      try {
        picked = await ipc.pickFolder({ title: t('roots.picker.title') });
      } catch {
        toast(t('roots.picker.failed'));
        return;
      }
      if (picked === null) {
        toast(t('roots.picker.cancelled'));
        return;
      }
      setSource({ kind: 'path', path: picked });
    },
    [ipc, toast],
  );
  const startRef = useRef(start);
  startRef.current = start;

  // Request: event (while Library/Settings is open) and `?addFolder=1` (welcome, when coming from another screen).
  useEffect(() => {
    const onRequest = (event: Event): void => {
      const detail = (event as CustomEvent<AddFolderDetail | undefined>).detail;
      void startRef.current(detail?.rootId);
    };
    window.addEventListener(ADD_FOLDER_EVENT, onRequest);
    const params = new URLSearchParams(window.location.search);
    if (params.get(ADD_FOLDER_PARAM) === '1') {
      params.delete(ADD_FOLDER_PARAM);
      try {
        history.replaceState(null, '', `?${params.toString()}`);
      } catch {
        // Restricted environment: the marker is consumed in memory.
      }
      void startRef.current();
    }
    return () => window.removeEventListener(ADD_FOLDER_EVENT, onRequest);
  }, []);

  // Launch check: only counts, adds nothing.
  useEffect(() => {
    if (!startupCheck || startupChecked) return undefined;
    let active = true;
    const timer = setTimeout(() => {
      if (!active || startupChecked) return;
      startupChecked = true;
      void (async () => {
        try {
          const found = await ipc.call('roots_check_new');
          setNewFound(found);
          const biggest = [...found].sort((a, b) => b.count - a.count)[0];
          // If the screen closed the notification is not shown; the suggestion stays in memory for the Settings list.
          if (biggest === undefined || !active) return;
          toast(t('roots.found', { count: biggest.count, folder: biggest.name }), {
            label: t('roots.found.add'),
            onAction: () => void startRef.current(biggest.root_id),
            ttlMs: FOUND_TOAST_MS,
          });
        } catch {
          // If the check fails it is skipped silently: it does not block first use, the suggestion is only a convenience.
        }
      })();
    }, STARTUP_CHECK_DELAY_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [ipc, startupCheck, toast]);

  const finished = useCallback((status: RootsJobStatus): void => {
    if (status.added > 0 || status.root_id !== null) notifyRootsChanged();
    if (status.added > 0) onImportedRef.current?.();
    // The pending suggestion of the added folder is now invalid: re-check on the next launch.
    setNewFound([]);
  }, []);

  if (source === null) return null;
  return (
    <FolderDialog
      ipc={ipc}
      source={source}
      onClose={() => setSource(null)}
      onFinished={finished}
      notify={toast}
    />
  );
}
