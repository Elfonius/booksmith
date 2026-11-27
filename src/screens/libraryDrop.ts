/**
 * Drag-and-drop helpers. In production the drop is captured **in Rust**;
 * this module carries only the old test/helper surface and `dropPathsOf` for the overlay.
 * `addDroppedPaths` now consumes the Rust picker's token, not the raw path reaching the renderer.
 */

import { isIpcError, type BookSummary, type Ipc } from '../ipc';

/** At most this many files processed in a single drop; more count as `too-many-paths` (no silent truncation). */
export const MAX_DROP_PATHS = 200;

export interface DropOutcome {
  /** Books that entered the library (or were already there). */
  added: BookSummary[];
  /** Number of files not added because of an unsupported type (extension/format). */
  unsupported: number;
  /** Error codes of files that could not be added for another reason (repeated). */
  failed: string[];
}

/** Extracts paths from a Tauri drag-and-drop payload; a malformed payload gives an empty array. */
export function dropPathsOf(payload: unknown): string[] {
  if (typeof payload !== 'object' || payload === null) return [];
  const paths = (payload as { paths?: unknown }).paths;
  if (!Array.isArray(paths)) return [];
  return paths.filter((path): path is string => typeof path === 'string' && path !== '');
}

const UNSUPPORTED_CODES: ReadonlySet<string> = new Set([
  'unsupported-extension',
  'unsupported-format',
]);

/** Adds the paths in order; no error is thrown outward, all are counted in the result. */
export async function addDroppedPaths(ipc: Ipc, paths: readonly string[]): Promise<DropOutcome> {
  const outcome: DropOutcome = { added: [], unsupported: 0, failed: [] };
  const accepted = paths.slice(0, MAX_DROP_PATHS);
  for (let index = 0; index < paths.length - accepted.length; index += 1) {
    outcome.failed.push('too-many-paths');
  }
  for (const picked of accepted) {
    try {
      const book = await ipc.call('open_picked_path', { grant: picked });
      if (book !== null) outcome.added.push(book);
    } catch (error: unknown) {
      const code = isIpcError(error) ? error.code : 'unknown';
      if (UNSUPPORTED_CODES.has(code)) outcome.unsupported += 1;
      else outcome.failed.push(code);
    }
  }
  return outcome;
}
