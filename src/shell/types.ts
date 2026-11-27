/** Shell view names and the routing signature. */

export const VIEW_NAMES = [
  'library',
  'workshop',
  'reader',
  'notes',
  'notebook',
  'bookmarks',
  'stats',
  'settings',
] as const;

export type ViewName = (typeof VIEW_NAMES)[number];

export function isViewName(value: string | null): value is ViewName {
  return value !== null && (VIEW_NAMES as readonly string[]).includes(value);
}

/**
 * Id of the last opened book (localStorage). Library writes; the "Reading" plaque
 * in the sidebar reads it: if there is a book that book opens directly.
 */
export const LAST_BOOK_STORAGE = 'bs.lastBook';

/** Prototype `BS.go`: view + query parameters; a `null` parameter deletes. */
export type Navigate = (view: ViewName, params?: Readonly<Record<string, string | null>>) => void;
