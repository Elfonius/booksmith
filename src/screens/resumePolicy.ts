/**
 * Whether the first page shown at open is saved as progress.
 * The first page is saved so that a book closed without turning a page gets its
 * `last_opened_at` stamp written; but if the real progress COULD NOT BE READ
 * (`progress_get` error, an unparseable record or one exceeding the page count)
 * the first render must not overwrite that record with page 1 ("progress is never lost"). A pure module;
 * it knows nothing about React or IPC.
 */

import { pageFromLocatorJson } from '../readers/locator';

/** `progress_get` result: read (a record or null) or errored. */
export type ProgressReadResult =
  { ok: true; progress: { locator_json: string } | null } | { ok: false };

/**
 * The first-page save is done only if progress was read successfully and (there is no record or
 * the record is valid and within the page range).
 */
export function shouldRecordFirstPage(result: ProgressReadResult, pageCount: number): boolean {
  if (!result.ok) return false;
  if (result.progress === null) return true;
  const saved = pageFromLocatorJson(result.progress.locator_json);
  return saved !== null && saved <= pageCount;
}

/**
 * Filter for `recordShown`: if `recordFirst` is off the first shown page
 * (`firstPage`) is not saved; as soon as the user turns a page normal saving
 * continues. If the first shown page is a different page the user has already turned it, so it is saved.
 */
export function createFirstShownFilter(options: {
  firstPage: number;
  recordFirst: boolean;
  record: (page: number) => void;
}): (page: number) => void {
  let first = true;
  return (page) => {
    const isFirstRender = first;
    first = false;
    if (isFirstRender && !options.recordFirst && page === options.firstPage) return;
    options.record(page);
  };
}
