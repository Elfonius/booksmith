/**
 * Mock of the "portable room" commands: adding a folder, relinking and restoring
 * from a backup. It is the IN-MEMORY counterpart of the Rust twins (`import_roots.rs`, `data_files.rs`); only
 * for the browser preview (`?mock=1`) and tests. The real rule is in Rust.
 *
 * The scan job advances with deterministic "time" (no real thread): the first poll is `scanning`
 * (skeleton), later ones `ready`; for import the first poll is `importing`, later ones `done`. Tests
 * see every stage by poll count.
 */

import type { BackupSummary } from './generated/BackupSummary';
import type { IpcError } from './generated/IpcError';
import type { LibraryRootInfo } from './generated/LibraryRootInfo';
import type { RelinkSuggestion } from './generated/RelinkSuggestion';
import type { RestorePreview } from './generated/RestorePreview';
import type { RestoreResult } from './generated/RestoreResult';
import type { RootNewFound } from './generated/RootNewFound';
import type { RootsJobStatus } from './generated/RootsJobStatus';
import type { ScanSummary } from './generated/ScanSummary';

export interface PortableMockSeed {
  /** `roots_list` initial folders. */
  roots?: LibraryRootInfo[];
  /** `roots_scan_start` summary; a small sample summary if none. */
  folderScanSummary?: ScanSummary;
  /** `roots_check_new` result (new books suggested at launch). */
  newFound?: RootNewFound[];
  /** `library_relink_candidates` suggestions (filtered by book id). */
  relinkSuggestions?: RelinkSuggestion[];
  /** `backup_restore_preview` results (by backup name). */
  restorePreviews?: Record<string, RestorePreview>;
  /** `backups_list` list (name and type set up the preview default). */
  backups?: BackupSummary[];
}

/** Twin of the Rust error code. */
const failure = (code: string, message: string): IpcError => ({ code, message });

export const DEFAULT_SCAN_SUMMARY: ScanSummary = {
  folder_name: 'Kitaplarim',
  examined: 13,
  found: 10,
  new: 8,
  known: 0,
  duplicates: 1,
  moved: 0,
  corrupt: 1,
  unsupported: 3,
  skipped_links: 0,
  skipped_hidden: 0,
  truncated: false,
  duplicate_samples: [{ file_name: 'Roman (kopya).pdf', detail: 'Roman' }],
  moved_samples: [],
  corrupt_samples: [{ file_name: 'bozuk.epub', detail: 'bad-signature' }],
};

/** Mock-specific test visibility: the last restore and the linked books. */
export interface PortableMockProbe {
  restored: string[];
  relinked: { bookId: string; path: string }[];
  removedRoots: string[];
}

export interface PortableHandlers {
  roots_list: () => LibraryRootInfo[];
  roots_remove: (args: { rootId: string }) => null;
  roots_check_new: () => RootNewFound[];
  roots_scan_start: (args: { grant: string | null; rootId: string | null }) => RootsJobStatus;
  roots_scan_import: (args: { jobId: string }) => RootsJobStatus;
  roots_job_status: (args: { jobId: string }) => RootsJobStatus;
  roots_job_cancel: (args: { jobId: string }) => RootsJobStatus;
  library_relink_candidates: (args: { bookIds: string[] }) => RelinkSuggestion[];
  library_relink_apply: (args: { bookId: string; path: string }) => null;
  backup_restore_preview: (args: { name: string }) => RestorePreview;
  backup_restore: (args: { name: string }) => RestoreResult;
}

interface MockJob {
  status: RootsJobStatus;
  polls: number;
  importing: boolean;
  path: string | null;
}

const ABSOLUTE_PATH_RE = /^(?:[A-Za-z]:[\\/]|\\\\)/;

export function createPortableMock(seed: PortableMockSeed): {
  handlers: PortableHandlers;
  probe: PortableMockProbe;
} {
  const roots: LibraryRootInfo[] = (seed.roots ?? []).map((root) => ({ ...root }));
  const jobs = new Map<string, MockJob>();
  let jobCounter = 0;
  let rootCounter = roots.length;
  const probe: PortableMockProbe = { restored: [], relinked: [], removedRoots: [] };

  const summary = (): ScanSummary =>
    structuredClone(seed.folderScanSummary ?? DEFAULT_SCAN_SUMMARY);

  const job = (jobId: string): MockJob => {
    const found = jobs.get(jobId);
    if (found === undefined) throw failure('not-found', 'The scan is not available.');
    return found;
  };

  /** One step per poll: `scanning` → `ready`, `importing` → `done`. */
  const advance = (entry: MockJob): RootsJobStatus => {
    entry.polls += 1;
    const phase = entry.status.phase;
    if (phase === 'scanning' && entry.polls >= 2) {
      const found = summary();
      entry.status = {
        ...entry.status,
        phase: 'ready',
        processed: found.found,
        total: found.found,
        summary: found,
      };
    } else if (phase === 'importing' && entry.polls >= 2) {
      const added = entry.status.summary?.new ?? 0;
      entry.status = { ...entry.status, phase: 'done', processed: added, total: added, added };
    }
    return structuredClone(entry.status);
  };

  const handlers: PortableHandlers = {
    roots_list: () => roots.map((root) => ({ ...root })),
    roots_remove: (args) => {
      const index = roots.findIndex((root) => root.id === args.rootId);
      if (index < 0) throw failure('not-found', 'The folder is not available.');
      roots.splice(index, 1);
      probe.removedRoots.push(args.rootId);
      return null;
    },
    roots_check_new: () => (seed.newFound ?? []).map((found) => ({ ...found })),
    roots_scan_start: (args) => {
      if (args.grant === null && args.rootId === null) {
        throw failure('invalid-argument', 'Give a folder or a saved folder.');
      }
      if (args.grant !== null) {
        // Mock: the token is opaque; if tests give a path-like token the same
        // format checks apply (real authority is in Rust).
        if (/^\\\\/.test(args.grant)) {
          throw failure('network-path', 'Network paths are not supported yet.');
        }
        if (!ABSOLUTE_PATH_RE.test(args.grant) && !args.grant.startsWith('mock-grant-')) {
          throw failure('not-absolute', 'The path must be absolute.');
        }
      }
      jobCounter += 1;
      const rootId = args.rootId;
      const status: RootsJobStatus = {
        job_id: `mock-job-${jobCounter}`,
        phase: 'scanning',
        processed: 3,
        total: null,
        summary: null,
        added: 0,
        failed: 0,
        error_code: null,
        root_id: rootId,
      };
      jobs.set(status.job_id, { status, polls: 0, importing: false, path: args.grant });
      return structuredClone(status);
    },
    roots_scan_import: (args) => {
      const entry = job(args.jobId);
      if (entry.status.phase !== 'ready') {
        throw failure('invalid-argument', 'There is nothing to add yet.');
      }
      entry.polls = 0;
      entry.importing = true;
      let rootId = entry.status.root_id;
      if (rootId === null) {
        rootCounter += 1;
        rootId = `mock-root-${rootCounter}`;
        const name = entry.status.summary?.folder_name ?? 'Klasor';
        roots.push({
          id: rootId,
          path: entry.path ?? `C:\\${name}`,
          name,
          added_at: '2026-11-18T10:00:00Z',
          last_scan_at: '2026-11-18T10:00:00Z',
          book_count: entry.status.summary?.new ?? 0,
          reachable: true,
        });
      }
      entry.status = {
        ...entry.status,
        phase: 'importing',
        processed: 0,
        total: entry.status.summary?.new ?? 0,
        root_id: rootId,
      };
      return structuredClone(entry.status);
    },
    roots_job_status: (args) => advance(job(args.jobId)),
    roots_job_cancel: (args) => {
      const entry = job(args.jobId);
      const phase = entry.status.phase;
      if (phase === 'scanning' || phase === 'ready' || phase === 'importing') {
        entry.status = { ...entry.status, phase: 'cancelled' };
      }
      return structuredClone(entry.status);
    },
    library_relink_candidates: (args) =>
      (seed.relinkSuggestions ?? [])
        .filter((suggestion) => args.bookIds.includes(suggestion.book_id))
        .map((suggestion) => ({ ...suggestion })),
    library_relink_apply: (args) => {
      const known = (seed.relinkSuggestions ?? []).find(
        (suggestion) => suggestion.book_id === args.bookId && suggestion.path === args.path,
      );
      // A path outside the suggestions: content cannot be verified (twin of Rust's hash comparison).
      if (known === undefined) {
        throw failure('relink-mismatch', 'That file has different content from this book.');
      }
      probe.relinked.push({ bookId: args.bookId, path: args.path });
      return null;
    },
    backup_restore_preview: (args) => {
      const preview = seed.restorePreviews?.[args.name];
      if (preview !== undefined) return { ...preview };
      const listed = (seed.backups ?? []).find((backup) => backup.name === args.name);
      if (listed === undefined) throw failure('backup-not-found', 'That backup is not available.');
      return {
        name: listed.name,
        created_at: listed.created_at,
        kind: listed.kind,
        schema_version: 6,
        books: 12,
        annotations: 87,
        current_books: 14,
        current_annotations: 91,
        needs_migration: false,
        foreign_paths: [],
      };
    },
    backup_restore: (args) => {
      const preview = handlers.backup_restore_preview(args);
      probe.restored.push(args.name);
      return {
        restored_from: args.name,
        safety_backup: 'booksmith-prerestore-20261118-101500.db',
        migrated: preview.needs_migration,
        schema_version: 6,
        books: preview.books,
        annotations: preview.annotations,
      };
    },
  };
  return { handlers, probe };
}
