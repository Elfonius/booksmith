/**
 * Small window events between screens: onboarding, command palette, Settings and Library
 * communicate without importing each other. Events carry no payload; persistent state is in `settings`.
 */

/** Library starts the "Add book" flow (file picker -> `open_picked_path`). */
export const ADD_BOOK_EVENT = 'bs:add-book';

/** The welcome tour is shown again (Settings > About, command palette). */
export const SHOW_ONBOARDING_EVENT = 'bs:show-onboarding';

/** "Add a book on open" marker in the Library URL (when coming from another screen). */
export const ADD_BOOK_PARAM = 'add';

/** Sends an "Add book" request to Library (by event if Library is already open, otherwise with `?add=1`). */
export function requestAddBook(
  view: string,
  navigate: (view: 'library', params?: Readonly<Record<string, string | null>>) => void,
): void {
  if (view === 'library') {
    window.dispatchEvent(new Event(ADD_BOOK_EVENT));
    return;
  }
  navigate('library', { [ADD_BOOK_PARAM]: '1' });
}

/** Shows the welcome tour again. */
export function requestOnboarding(): void {
  window.dispatchEvent(new Event(SHOW_ONBOARDING_EVENT));
}
