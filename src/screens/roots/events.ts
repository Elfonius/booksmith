/**
 * A small cross-screen contract for adding a folder: the Library menu, Settings > Data,
 * welcome and command palette communicate without importing each other. Persistent state is in `library_roots`
 * (Rust); here there is only the signal and an in-memory copy of the "new books found" suggestion.
 */

import type { RootNewFound } from '../../ipc';

/** `FolderAddController` starts the add-folder/rescan flow (rescan if `detail.rootId` exists). */
export const ADD_FOLDER_EVENT = 'bs:add-folder';

/** "Add folder on open" marker in the Library URL (welcome, when coming from another screen). */
export const ADD_FOLDER_PARAM = 'addFolder';

/** The folder list or books changed (import, removal): the Settings list and Library refresh. */
export const ROOTS_CHANGED_EVENT = 'bs:roots-changed';

export interface AddFolderDetail {
  /** Rescan a registered folder; otherwise the folder picker opens. */
  rootId?: string;
}

/** Starts the add-folder flow. */
export function requestAddFolder(rootId?: string): void {
  window.dispatchEvent(
    new CustomEvent<AddFolderDetail>(ADD_FOLDER_EVENT, {
      detail: rootId === undefined ? {} : { rootId },
    }),
  );
}

/** Request to add a folder to the library (by event if Library is open, otherwise with `?addFolder=1`). */
export function requestAddFolderFrom(
  view: string,
  navigate: (view: 'library', params?: Readonly<Record<string, string | null>>) => void,
): void {
  if (view === 'library') {
    requestAddFolder();
    return;
  }
  navigate('library', { [ADD_FOLDER_PARAM]: '1' });
}

/** Reports that the folder list/books changed. */
export function notifyRootsChanged(): void {
  window.dispatchEvent(new Event(ROOTS_CHANGED_EVENT));
}

/* ---------------------------------------------------------------- "new books found" suggestion */
type Listener = () => void;
let newFound: readonly RootNewFound[] = [];
const listeners = new Set<Listener>();

/** New books found in the last check (nothing was imported; only a suggestion). */
export function getNewFound(): readonly RootNewFound[] {
  return newFound;
}

export function setNewFound(next: readonly RootNewFound[]): void {
  newFound = next;
  listeners.forEach((listener) => listener());
}

export function subscribeNewFound(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
