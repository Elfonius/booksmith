/**
 * The last book the "Reading" plaque remembers. The only writer is Reader:
 * it is written when a book opens successfully (grid, "Add book", CLI/Open with — all land in the same
 * reader); Sidebar reads it.
 */

import { LAST_BOOK_STORAGE } from '../shell/types';
import { readStored, writeStored } from '../styles/theme';

export function rememberLastBook(bookId: string): void {
  writeStored(LAST_BOOK_STORAGE, bookId);
}

/**
 * If the book removed from the library is the one the "Reading" plaque remembers,
 * clears the marker. It does not touch another book's marker: the user does not lose the last-read
 * book unless it is removed. Passes silently if storage is disabled.
 */
export function forgetLastBook(bookId: string): void {
  if (readStored(LAST_BOOK_STORAGE) !== bookId) return;
  try {
    window.localStorage.removeItem(LAST_BOOK_STORAGE);
  } catch {
    // Storage is disabled; the marker cannot be read anyway.
  }
}
