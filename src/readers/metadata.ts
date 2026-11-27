/**
 * Format-independent metadata write: converts the raw title/author/page count the engine read into
 * the `book_update_metadata` argument. Validation and persistence are in Rust
 * (`library::book_update_metadata_in`); only a shape conversion is here.
 */
import type { ReaderMetadata } from './engine';

/** Arguments of the `book_update_metadata` command (`CallMap`; camelCase). */
export interface BookMetadataArgs {
  bookId: string;
  title: string | null;
  author: string | null;
  pageCount: number | null;
}

/**
 * Converts `readMetadata()` output into the `book_update_metadata` argument:
 * `ipc.call('book_update_metadata', metadataArgs(bookId, meta))`. A `null` field
 * means "unchanged" in Rust (if title and author are unknown the existing value stays).
 */
export function metadataArgs(bookId: string, metadata: ReaderMetadata): BookMetadataArgs {
  return {
    bookId,
    title: metadata.title,
    author: metadata.author,
    pageCount: metadata.pageCount,
  };
}
