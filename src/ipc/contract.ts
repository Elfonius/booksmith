import type { AnnotationHit } from './generated/AnnotationHit';
import type { AnnotationInput } from './generated/AnnotationInput';
import type { AnnotationSummary } from './generated/AnnotationSummary';
import type { AppInfo } from './generated/AppInfo';
import type { BackupSummary } from './generated/BackupSummary';
import type { BookDetail } from './generated/BookDetail';
import type { BookEditDetails } from './generated/BookEditDetails';
import type { BookPreferencesInput } from './generated/BookPreferencesInput';
import type { BookPreferencesSummary } from './generated/BookPreferencesSummary';
import type { BookRemoveResult } from './generated/BookRemoveResult';
import type { BookSummary } from './generated/BookSummary';
import type { BookTotalSummary } from './generated/BookTotalSummary';
import type { ComicInfo } from './generated/ComicInfo';
import type { CompletionRequest } from './generated/CompletionRequest';
import type { CompletionResult } from './generated/CompletionResult';
import type { MemoryContext } from './generated/MemoryContext';
import type { ConnectionTestResult } from './generated/ConnectionTestResult';
import type { DailyReadingSummary } from './generated/DailyReadingSummary';
import type { DroppedImport } from './generated/DroppedImport';
import type { EpubChapter } from './generated/EpubChapter';
import type { EpubInfo } from './generated/EpubInfo';
import type { ImportReport } from './generated/ImportReport';
import type { KeyStatus } from './generated/KeyStatus';
import type { LibraryPage } from './generated/LibraryPage';
import type { LibraryRootInfo } from './generated/LibraryRootInfo';
import type { MemBackupPurgeResult } from './generated/MemBackupPurgeResult';
import type { MemBackupTrace } from './generated/MemBackupTrace';
import type { MemForgetReceipt } from './generated/MemForgetReceipt';
import type { MemLineEditInput } from './generated/MemLineEditInput';
import type { MemLineInput } from './generated/MemLineInput';
import type { MemLineSummary } from './generated/MemLineSummary';
import type { MemLinkSummary } from './generated/MemLinkSummary';
import type { MemPageDetail } from './generated/MemPageDetail';
import type { MemPageInput } from './generated/MemPageInput';
import type { MemPageSummary } from './generated/MemPageSummary';
import type { MemReconcileReport } from './generated/MemReconcileReport';
import type { MemSearchHit } from './generated/MemSearchHit';
import type { MemSuggestionInput } from './generated/MemSuggestionInput';
import type { MemSuggestionSummary } from './generated/MemSuggestionSummary';
import type { NotebookBookPage } from './generated/NotebookBookPage';
import type { NotebookBookRow } from './generated/NotebookBookRow';
import type { NotebookEcho } from './generated/NotebookEcho';
import type { NotebookJournalDay } from './generated/NotebookJournalDay';
import type { NotebookMirrorStatus } from './generated/NotebookMirrorStatus';
import type { OpenFileEvent } from './generated/OpenFileEvent';
import type { ProgressSummary } from './generated/ProgressSummary';
import type { ProviderEntry } from './generated/ProviderEntry';
import type { ProviderModelList } from './generated/ProviderModelList';
import type { ProviderProfile } from './generated/ProviderProfile';
import type { ReadingSessionSummary } from './generated/ReadingSessionSummary';
import type { RelinkSuggestion } from './generated/RelinkSuggestion';
import type { RestorePreview } from './generated/RestorePreview';
import type { RestoreResult } from './generated/RestoreResult';
import type { RootNewFound } from './generated/RootNewFound';
import type { RootsJobStatus } from './generated/RootsJobStatus';
import type { ResumeContext } from './generated/ResumeContext';
import type { SeriesGroup } from './generated/SeriesGroup';
import type { SettingSummary } from './generated/SettingSummary';
import type { ShelfSummary } from './generated/ShelfSummary';
import type { TextInfo } from './generated/TextInfo';
import type { TextPage } from './generated/TextPage';
import type { WorkshopRequest } from './generated/WorkshopRequest';
import type { WorkshopState } from './generated/WorkshopState';

/**
 * IPC event names. Same strings as `EVENT_APP_READY` on the Rust side;
 * `contract.test.ts` catches the two sides drifting apart.
 */
export const EVENTS = {
  appReady: 'app:ready',
  /**
   * **Signal** emitted when the command line / a second instance drops a file
   * (`open-book`). Carries no payload; the id of the opened book is in the typed
   * `OpenFileEvent` queue and the UI drains it with `take_pending_events`.
   */
  openBook: 'open-book',
  /**
   * Signal Rust emits when the main window is closing: the frontend writes the
   * pending progress and reports back with the `close_ready` command. No payload.
   */
  flushBeforeClose: 'bs://flush-before-close',
  /**
   * OS drag-and-drop events (Tauri 2 / WebView2). The payload is `{ paths: string[] }`
   * but **the paths are no longer processed**: dropped files are captured in Rust and
   * the result is reported via `booksmith://drop-imported`. Enter/leave
   * are only for the overlay state.
   */
  dragEnter: 'tauri://drag-enter',
  dragLeave: 'tauri://drag-leave',
  dragDrop: 'tauri://drag-drop',
  /**
   * Rust finished handling a drag-and-drop; the payload is `DroppedImport`
   * (`added` book summaries + `failed`/`unsupported` counts). Carries no raw path.
   */
  dropImported: 'booksmith://drop-imported',
} as const;

export type EventName = (typeof EVENTS)[keyof typeof EVENTS];

/** Typed event payloads; `dropImported` carries only the result, not raw paths. */
export interface EventPayloads {
  'booksmith://drop-imported': DroppedImport;
}

/**
 * Command name -> argument/return type table. Matched by hand with the Rust commands
 * (ADR-011 negative 1: ts-rs does not generate command names).
 *
 * Note: Tauri 2 expects command arguments in **camelCase** by default
 * (`book_id` -> `bookId`); the fields of body types such as `AnnotationInput`
 * stay **snake_case** by serde default (ts-rs output verbatim).
 */
export interface CallMap {
  app_info: { args: void; result: AppInfo };
  /**
   * Pickers on the Rust side: the renderer gets a single-use token, not a raw
   * path. `null` = cancelled. The `Ipc.pick*` methods call these.
   */
  pick_book: {
    args: { title?: string | null; filterName?: string | null };
    result: string | null;
  };
  pick_folder: { args: { title?: string | null }; result: string | null };
  pick_import_file: {
    args: { title?: string | null; filterName?: string | null };
    result: string | null;
  };
  pick_export_file: {
    args: {
      format: string;
      title?: string | null;
      filterName?: string | null;
      defaultName?: string | null;
    };
    result: string | null;
  };
  /** Works only when `BOOKSMITH_TEST_ROOT` is set (smoke harness). */
  test_register_book: { args: { path: string }; result: string };
  /** Works only when `BOOKSMITH_TEST_ROOT` is set (smoke harness). */
  test_register_folder: { args: { path: string }; result: string };
  /**
   * OS drag-and-drop simulation (test only): every path must be under the test
   * root, then the real `drop_import` handler runs. In production
   * `BOOKSMITH_TEST_ROOT` is absent and the command always rejects.
   */
  test_simulate_drop: { args: { paths: string[] }; result: DroppedImport };
  /**
   * Saves the file to the library using the single-use token from the Rust picker
   * (the "Open with" path). Raw paths are not accepted.
   */
  open_path: { args: { grant: string }; result: BookSummary };
  /** Details of a single book; the reader calls this with `?view=reader&book=<id>`. */
  book_get: { args: { id: string }; result: BookDetail };
  /**
   * Open info for a CBZ/CBR book: page count and `ComicInfo.xml` metadata (title,
   * author, right-to-left). Whether the archive is ZIP or RAR is detected from the byte signature.
   * Page images come from the `bsasset` protocol (`/book/<id>/page/<n>`), not a command.
   * A non-comic book gives `unsupported-format`; a corrupt, over-limit or page-less
   * archive gives `invalid-archive` / `unsupported-archive` / `archive-limit` /
   * `no-pages`; an encrypted RAR `encrypted-archive`, a multi-volume RAR `multivolume-archive`;
   * a missing file `missing-file`.
   */
  comic_info: { args: { bookId: string }; result: ComicInfo };
  /**
   * EPUB open info: spine item count, dc:title/dc:creator/dc:language,
   * table of contents and the safe images in the manifest. Chapter XHTML comes
   * one by one via `epub_chapter`; the whole book is not sent to the frontend. DRM
   * gives `encrypted-epub`, a book with no chapters `no-chapters`, a corrupt archive `invalid-archive`.
   */
  epub_info: { args: { bookId: string }; result: EpubInfo };
  /** Raw XHTML of the 1-based spine item of an EPUB; out of range gives `not-found`. */
  epub_chapter: { args: { bookId: string; spine: number }; result: EpubChapter };
  /**
   * Open info for a TXT/MD/DOCX book: deterministic page (slice) count, Markdown
   * title and table of contents (DOCX is converted to Markdown in Rust; `docx` is only a label).
   * Page text comes one by one via `text_page`; the whole file is not sent to the frontend. A
   * non-text book gives `unsupported-format`; an over-limit file `text-too-large`, an empty one
   * `empty-text`, an undecodable encoding `text-encoding`, a corrupt DOCX `invalid-document`,
   * a password-protected DOCX `encrypted-document`, a missing file `missing-file`.
   */
  text_info: { args: { bookId: string }; result: TextInfo };
  /** A single 1-based page of a text book; out of range gives `not-found`. */
  text_page: { args: { bookId: string; page: number }; result: TextPage };
  /**
   * Consumes the single-use token obtained from the Rust file picker. A missing/expired
   * token gives `invalid-argument`; a raw path is never accepted.
   */
  open_picked_path: { args: { grant: string }; result: BookSummary };
  /** Command-line / second-instance queue; drains once. */
  take_pending_events: { args: void; result: OpenFileEvent[] };
  /** The "recently opened" list (most recently opened first); independent of origin, at most 20. */
  recent_books: { args: void; result: BookSummary[] };
  /**
   * Library grid: only user-added books (`origin='library'`), paged in
   * `last_opened_at DESC NULLS LAST, added_at DESC` order. `total` is independent
   * of paging; a single call returns at most 500 items.
   */
  library_books: { args: { offset: number; limit: number }; result: LibraryPage };
  /**
   * Removes a book from the library: a soft removal. The file, notes and progress
   * stay; export is unchanged. A second call is idempotent; an unknown id gives
   * `not-found`. Undone with `book_restore`.
   */
  book_remove: { args: { bookId: string }; result: BookRemoveResult };
  /** Returns a removed book to its previous state (Undo); Rust `()` -> JSON `null`. */
  book_restore: { args: { bookId: string }; result: null };
  /**
   * Writes a new highlight/note and returns the resulting row. A second live
   * `page_note` on the same book-page gives `conflict` (one per page; the UI opens the existing one).
   */
  annotation_create: { args: { input: AnnotationInput }; result: AnnotationSummary };
  /** A book's non-deleted notes, in creation order. */
  annotation_list: { args: { bookId: string }; result: AnnotationSummary[] };
  /**
   * All non-deleted notes of library books (`origin='library'`, not removed):
   * highlights, notes, bookmarks; ordered by book id then creation (the Notes and
   * Bookmarks screens). Notes of a removed book are not returned.
   */
  annotation_list_all: { args: void; result: AnnotationSummary[] };
  /**
   * Undoes a soft delete (the "Undo" toast); returns the current row. A non-deleted or
   * unknown id gives `not-found`; `conflict` if another live page note took the page note's place.
   */
  annotation_restore: { args: { id: string }; result: AnnotationSummary };
  /** Soft delete (30-day undo window); Rust returns `()` -> JSON `null`. */
  annotation_delete: { args: { id: string }; result: null };
  /**
   * Changes only the note text of a note: anchor, color, locator and
   * `anchored_hash` stay the same; `null` clears the note. An unknown/deleted id
   * gives `not-found`, text over `MAX_TEXT_BYTES` (100 KiB) gives `invalid-argument`.
   * Color/style fields were later added to this command (backward-compatible extension).
   */
  annotation_update: { args: { id: string; note: string | null }; result: AnnotationSummary };
  /** Saves progress (overwriting if present) and refreshes `last_opened_at`. */
  progress_save: {
    args: {
      bookId: string;
      locatorJson: string;
      anchoredHash: string;
      percent: number;
      pageLabel: string | null;
    };
    result: null;
  };
  /** A book's saved progress; `null` if none. */
  progress_get: { args: { bookId: string }; result: ProgressSummary | null };
  /**
   * Return context: the sentence you left off at, the last note, the "for later" note and the last read.
   * Read-only; when there is nothing, the fields come back `null` (not an error). An invalid id
   * gives `invalid-argument`.
   */
  resume_context: { args: { bookId: string }; result: ResumeContext };
  /**
   * Writes the reader's resume sentence (empty/`null` deletes). The text is sanitized in Rust
   * and capped at 160 characters; returns `false` if there is no progress row yet (not an error).
   * Local only; not part of export.
   */
  resume_snippet_save: { args: { bookId: string; snippet: string | null }; result: boolean };
  /**
   * "Leave a note for later": one row per book (<= 200); empty text deletes. Without a
   * progress row gives `not-found`. Returns the current context.
   */
  resume_next_note_set: { args: { bookId: string; text: string | null }; result: ResumeContext };
  /**
   * The derived book pages list of the Notebook: every library book that has a highlight, note, region
   * note or "for later" note; most recent mark first. Not stored; derived from notes on every call.
   */
  notebook_book_pages: { args: void; result: NotebookBookRow[] };
  /**
   * A book's derived page: marks in book order grouped by chapter/page (bookmarks excluded)
   * + the later note. An unknown or removed book gives `not-found`.
   */
  notebook_book_page: { args: { bookId: string }; result: NotebookBookPage };
  /**
   * Reading journal: only days with reading or marks, newest -> oldest (at most `days`, 1..=400);
   * the day is the reader's LOCAL day (same offset rule as `sessions_summary`). There is no goal/streak/percent field.
   */
  notebook_journal: {
    args: { utcOffsetMinutes: number; days: number };
    result: NotebookJournalDay[];
  };
  /**
   * "Similar marks": up to 3 similar marks in other books; local FTS5 + `fold()`.
   * If `annotationId` is given, from the saved mark; otherwise from `bookId` + `text` (a note being written, <= 4000
   * characters). An empty list below the threshold (not an error); an unknown mark gives `not-found`.
   */
  notebook_echoes: {
    args: { annotationId: string | null; bookId: string | null; text: string | null };
    result: NotebookEcho[];
  };
  /** Marks a similar mark as "unrelated" (personal preference; without `sourceId` the target is hidden from every source). */
  notebook_echo_dismiss: { args: { sourceId: string | null; targetId: string }; result: null };
  /** State of the Markdown mirror (off by default; with the error and last write time). */
  notebook_mirror_status: { args: void; result: NotebookMirrorStatus };
  /**
   * Turns the Markdown mirror on/off. While on, marks are written in the background as one `.md` per book into
   * the `Notebook` folder in the data directory; turning it off does NOT delete the files (`files` stays in the state).
   */
  notebook_mirror_set: { args: { enabled: boolean }; result: NotebookMirrorStatus };
  /**
   * Exports notes: `json` is the canonical document of the whole library,
   * `markdown` is one book's notebook (then `bookId` is required).
   */
  export_annotations: {
    args: { format: 'json' | 'markdown'; bookId: string | null };
    result: string;
  };
  /** Imports a JSON export; returns the added/skipped counts. */
  import_annotations: { args: { json: string }; result: ImportReport };
  /**
   * Atomically writes notes to a file the user chose with the save dialog:
   * no `bookId` means the whole library (JSON); Markdown requires one book. The target must be absolute,
   * its extension must match the format (`.json`/`.md`) and it must be outside the app data
   * directories. The file is written under a temporary name in the same directory and moved with `rename`.
   */
  export_annotations_to_file: {
    args: { bookId: string | null; format: 'json' | 'markdown'; grant: string };
    result: null;
  };
  /** Imports a JSON file using the token from the Rust open dialog (<= 16 MiB). */
  import_annotations_from_file: { args: { grant: string }; result: ImportReport };
  /**
   * Lists the automatic backups (daily and pre-migration); **read-only**, no
   * restore. Rows carry no full path: only name, size, date and kind.
   */
  backups_list: { args: void; result: BackupSummary[] };
  /**
   * Summary for the restore-from-backup confirmation dialog: book/note counts of the backup
   * and of the current library side by side. Read-only. If the name matches no listed backup
   * gives `backup-not-found`, if it has a newer schema `backup-too-new`, if it cannot be opened `backup-invalid`.
   */
  backup_restore_preview: { args: { name: string }; result: RestorePreview };
  /**
   * Restores from a backup: first a safety backup of the current state (`prerestore`), then the verified
   * copy, and a migration if the schema is older; on failure the old state is kept (`restore-failed`,
   * `restore-safety-failed`). On success the frontend reloads itself; no restart needed.
   */
  backup_restore: { args: { name: string }; result: RestoreResult };
  /** Registered library folders: name, path, last scan, book count, accessibility. */
  roots_list: { args: void; result: LibraryRootInfo[] };
  /** Stops watching a folder; books, notes and progress stay, files are not touched. */
  roots_remove: { args: { rootId: string }; result: null };
  /**
   * Whether the registered folders hold new books (unknown path, intact, not a duplicate). **Nothing is
   * imported**; the count is for the "N new books found - add" suggestion.
   */
  roots_check_new: { args: void; result: RootNewFound[] };
  /**
   * Starts a folder scan in the background; nothing is written. `grant`: the single-use token of
   * the Rust folder picker, `rootId`: rescan a registered folder (one of the two
   * is given). Raw folder paths are not accepted. UNC/device/stream/mapped drive gives
   * `network-path`/`device-path`/`alternate-stream`, a non-folder `not-a-folder`.
   */
  roots_scan_start: {
    args: { grant: string | null; rootId: string | null };
    result: RootsJobStatus;
  };
  /** Imports the new files of a ready (`ready`) scan and registers the folder. */
  roots_scan_import: { args: { jobId: string }; result: RootsJobStatus };
  /** Current state of the job (progress, summary, result); the frontend polls. */
  roots_job_status: { args: { jobId: string }; result: RootsJobStatus };
  /** Cancels the job; whatever an import already added stays. */
  roots_job_cancel: { args: { jobId: string }; result: RootsJobStatus };
  /**
   * For missing books, looks in the library folders for a file with **the same content** (a suggestion; no
   * automatic linking). At most one suggestion per book; ids that are not missing are skipped.
   */
  library_relink_candidates: { args: { bookIds: string[] }; result: RelinkSuggestion[] };
  /**
   * User-confirmed relink: the file is verified again; `relink-mismatch` if the content is not the same,
   * `relink-taken` if the file is another book's record, `relink-not-missing`
   * if the book is not missing. Book id, notes and progress stay the same.
   */
  library_relink_apply: { args: { bookId: string; path: string }; result: null };
  /**
   * Full-text search of notes/highlights: the query is folded with Rust `fold()` (`İ`/`ı`),
   * terms are searched as prefixes with AND, FTS5 syntax is not interpreted. At most 200 results,
   * ordered by `bm25`; a query over 512 bytes gives `invalid-argument`. An empty query gives an empty list.
   */
  search_annotations: { args: { query: string }; result: AnnotationHit[] };
  /**
   * Rust validates and writes the raw title/author/page count read from PDF.js:
   * control characters are stripped, the title is capped at 300 and the author at 200 characters,
   * an empty title falls back to the file name, an empty author is deleted; a `null` field is unchanged; a page count
   * outside 1..1 000 000 gives `invalid-argument`. If nothing changed the row is not touched.
   * Returns the current card payload. An unknown id gives `not-found`.
   */
  book_update_metadata: {
    args: {
      bookId: string;
      title: string | null;
      author: string | null;
      pageCount: number | null;
    };
    result: BookSummary;
  };
  /**
   * Book info edit dialog: current title/author/series + the original values in the file.
   * An unknown id gives `not-found`; a malformed id gives `invalid-argument`.
   */
  book_details_get: { args: { bookId: string }; result: BookEditDetails };
  /**
   * Writes title/author/series edits ONLY to the BookSmith database (the book file is unchanged):
   * sanitization (control characters, 300/200/200 characters), an empty title falls back to the file name, an empty author/series is
   * deleted; `fold` sort keys and keeping the original values happen in a single transaction.
   * Afterwards automatic metadata reading does not overwrite these fields. Raw text > 64 KiB gives `invalid-argument`.
   */
  book_details_set: {
    args: { bookId: string; title: string; author: string | null; series: string | null };
    result: BookEditDetails;
  };
  /** "Revert to file info": writes the original title/author/series back; unchanged if there was no edit. */
  book_details_reset: { args: { bookId: string }; result: BookEditDetails };
  /** All shelves (with book counts), ordered by `sort_order` then Turkish-folded name. */
  shelf_list: { args: void; result: ShelfSummary[] };
  /** A new manual shelf (name at most 80 characters); the same name under `fold()` gives `conflict`, an empty name `invalid-argument`. */
  shelf_create: { args: { name: string }; result: ShelfSummary };
  /** Renames a shelf; a clash gives `conflict`, an unknown shelf `not-found`. */
  shelf_rename: { args: { shelfId: string; name: string }; result: ShelfSummary };
  /** Deletes a shelf (books stay); Rust `()` -> JSON `null`. */
  shelf_delete: { args: { shelfId: string }; result: null };
  /** Adds a book to a shelf (silently succeeds if already a member); an unknown shelf/book gives `not-found`. */
  shelf_add_book: { args: { shelfId: string; bookId: string }; result: null };
  /** Removes a book from a shelf; no membership gives `not-found`. */
  shelf_remove_book: { args: { shelfId: string; bookId: string }; result: null };
  /** The shelves a book belongs to. */
  shelves_for_book: { args: { bookId: string }; result: ShelfSummary[] };
  /** The non-removed books on a shelf (in the order added), with the library card payload. */
  shelf_books: { args: { shelfId: string }; result: BookSummary[] };
  /**
   * The library's series: groups of at least two books derived from the file name/title (or a hand-written
   * name); volumes in natural order, `next_book_id` is the "next volume". Nothing is stored.
   */
  series_list: { args: undefined; result: SeriesGroup[] };
  /**
   * A book's series choice: `auto` (remove the manual choice), `off` ("leave series"), `name` (name required, volume
   * optional). Returns the current series list. An invalid id/mode/name/volume gives `invalid-argument`, an unknown
   * book `not-found`.
   */
  book_series_set: {
    args: {
      bookId: string;
      mode: 'auto' | 'off' | 'name';
      name?: string | null;
      volume?: string | null;
    };
    result: SeriesGroup[];
  };
  /** Writes the same name to every volume of the stack ("fix series name"); returns the current list. An unknown key gives `not-found`. */
  series_rename: { args: { key: string; name: string }; result: SeriesGroup[] };
  /** A new reading session; an open session is closed first. An unknown book gives `not-found`. */
  session_start: { args: { bookId: string }; result: ReadingSessionSummary };
  /**
   * Refreshes the open session's duration/page count (about every 60 s); values only
   * increase. A closed/unknown session gives `not-found`; a negative duration or one over 7 days gives
   * `invalid-argument`; a corrupt locator `invalid-locator`.
   */
  session_heartbeat: {
    args: {
      sessionId: string;
      durationSeconds: number;
      pagesRead: number;
      endLocatorJson: string | null;
    };
    result: null;
  };
  /** Closes the session (also called when draining before close); same validation. */
  session_finish: {
    args: {
      sessionId: string;
      durationSeconds: number;
      pagesRead: number;
      endLocatorJson: string | null;
    };
    result: null;
  };
  /**
   * Per-day duration/pages from `fromDay` to `toDay` (inclusive, `YYYY-MM-DD`); `opened` and removed books
   * excluded. `utcOffsetMinutes` is the client's UTC offset (`-new Date().getTimezoneOffset()`); day and
   * month/week totals are computed by this local day (same rule as the Workshop).
   */
  sessions_summary: {
    args: { fromDay: string; toDay: string; utcOffsetMinutes: number };
    result: DailyReadingSummary[];
  };
  /** Total reading time per book (descending by duration). */
  book_totals: { args: void; result: BookTotalSummary[] };
  /**
   * Workshop (world layer): title, unlocked items, the returning quote, the "Forged" shelf and
   * the daily greeting in one payload. The client provides the LOCAL date (`YYYY-MM-DD`) and hour (0..=23); invalid input gives
   * `invalid-argument`. The rules are in Rust (none in React). Writes go only to `settings`: the forward-only title
   * peak and unlocked set, and explicit `mark_*` marks. With `workshop.enabled=false` an empty state and
   * zero writes.
   */
  workshop_state: { args: { request: WorkshopRequest }; result: WorkshopState };
  /** Reads a setting; `null` if absent. Key `[A-Za-z0-9._:-]`, at most 128 bytes. */
  setting_get: { args: { key: string }; result: SettingSummary | null };
  /** Writes a setting (overwriting if present); `valueJson` is valid JSON text, at most 64 KiB. */
  setting_set: { args: { key: string; valueJson: string }; result: SettingSummary };
  /** Deletes a setting; `not-found` if absent. */
  setting_delete: { args: { key: string }; result: null };
  /** All settings, in key order. */
  setting_list: { args: void; result: SettingSummary[] };
  /** A book's preferences; `null` if there is no record (defaults are the caller's). */
  book_prefs_get: { args: { bookId: string }; result: BookPreferencesSummary | null };
  /**
   * Partially writes book preferences: a non-null field is written, a `null` field is unchanged, the
   * field names in `clear` are set to `NULL`. An invalid value/unknown field gives `invalid-argument`.
   */
  book_prefs_set: {
    args: { bookId: string; input: BookPreferencesInput };
    result: BookPreferencesSummary;
  };
  /** The Apprentice's notebook: page list filtered by kind (`kind` null = all). */
  mem_page_list: { args: { kind: string | null }; result: MemPageSummary[] };
  /** A single page: body, lines, citations, backlinks/outlinks. */
  mem_page_get: { args: { id: string }; result: MemPageDetail };
  /**
   * A new user page. The page is created at once with an empty body; lines are
   * added with `mem_line_add`. The title, kind and optional subtype are
   * validated in Rust; the file mirror is written atomically.
   */
  mem_page_create: { args: { input: MemPageInput }; result: MemPageDetail };
  /** Adds a user line (locked); citations are validated. */
  mem_line_add: { args: { input: MemLineInput }; result: MemLineSummary };
  /**
   * Edits a user line. Editing an Apprentice line turns it into a user
   * line and locks it; if `citations` is null the citations are kept.
   */
  mem_line_edit: { args: { input: MemLineEditInput }; result: MemLineSummary };
  /** Deletes a user line. */
  mem_line_delete: { args: { pageId: string; lineId: string }; result: null };
  /** `fold()`-based memory search; FTS syntax is not interpreted. */
  mem_search: { args: { query: string }; result: MemSearchHit[] };
  /** Live pages that link to the page with `[[...]]`. */
  mem_backlinks: { args: { pageId: string }; result: MemLinkSummary[] };
  /** Pending suggestions (only `pending`). */
  mem_suggestion_list: { args: void; result: MemSuggestionSummary[] };
  /**
   * Accepts a suggestion: the line write + status are a single transaction; the file
   * mirror is written afterwards. There is no automatic accept path.
   */
  mem_suggestion_accept: { args: { suggestionId: string }; result: MemPageDetail };
  /** Rejects a suggestion; the same operation summary is suppressed for 30 days. */
  mem_suggestion_reject: { args: { suggestionId: string }; result: null };
  /**
   * Accept with edits: if `editedOpsJson` is given those operations are applied and
   * the written lines become `user`; `null` accepts the original operations.
   */
  mem_suggestion_accept_edited: {
    args: { suggestionId: string; editedOpsJson: string | null };
    result: MemPageDetail;
  };
  /**
   * **Internal use/test only**: writes to the suggestion queue, does not touch pages.
   * The AI layer will call it later; accepting is a user action.
   */
  mem_suggestion_create: {
    args: { input: MemSuggestionInput };
    result: MemSuggestionSummary;
  };
  /**
   * Irreversible "Forget now". `pageId` is required; if `lineId` is set only that
   * line, otherwise the whole page is forgotten. The mirror is zeroed and deleted,
   * the `_log` name becomes `[forgotten]`; backups are scanned.
   */
  mem_forget: {
    args: { pageId: string; lineId: string | null };
    result: MemForgetReceipt;
  };
  /** Scans the traces left in backups **read-only** (name + date + line). */
  mem_forget_backup_scan: {
    args: { pageId: string; token: string | null };
    result: MemBackupTrace[];
  };
  /** If chosen, cleans the copy of backups that still hold traces; the original backup is replaced atomically. */
  mem_forget_backup_purge: {
    args: { pageId: string; token: string | null };
    result: MemBackupPurgeResult;
  };
  /** File mirror <-> DB reconciliation; reports all six states. */
  mem_reconcile: { args: void; result: MemReconcileReport };
  /** Folder name display; the full user path is not leaked. */
  mem_export_folder_path: { args: void; result: string };
  /**
   * Apprentice provider profiles (non-key settings) + key state + locality class.
   * The key is in no response; `key` is only present/absent and the masked last four digits.
   */
  ai_provider_list: { args: void; result: ProviderEntry[] };
  /**
   * Turns the Apprentice on/off. `apprentice.enabled` is written only by this command;
   * the generic `setting_set` rejects this key with `forbidden`.
   */
  ai_enabled_set: { args: { enabled: boolean }; result: boolean };
  /**
   * Adds/updates a profile (at most 8). Format and URL policy are validated in Rust: HTTPS; HTTP
   * only on loopback/private network; no user info/query. Errors are `invalid-argument` or
   * `ai-policy-blocked`.
   */
  ai_provider_save: { args: { profile: ProviderProfile }; result: ProviderEntry };
  /** Deletes the profile and its key in the Credential Manager; `ai-no-provider` if absent. */
  ai_provider_delete: { args: { providerId: string }; result: null };
  /**
   * Writes the API key to the Credential Manager (`BookSmith/ai/<profile-id>`); the response is only the masked
   * state. The key never goes to SQLite, logs or export. `ai-no-provider` if the profile is missing,
   * `ai-key-store` if the Credential Manager is unreachable.
   */
  ai_key_set: { args: { providerId: string; key: string }; result: KeyStatus };
  /** Deletes the stored key (silently succeeds if absent); returns the new state. */
  ai_key_clear: { args: { providerId: string }; result: KeyStatus };
  /** Key present/absent and the masked last four digits. */
  ai_key_status: { args: { providerId: string }; result: KeyStatus };
  /**
   * "Test": probes model + key + endpoint with a short request. Called only when the user presses it;
   * with `apprentice.enabled` off it returns `ai-disabled` **without going to the network**. Errors
   * are classed (`ai-auth`, `ai-network`, `ai-timeout`, ...) and carry no raw body.
   */
  ai_test_connection: { args: { providerId: string }; result: ConnectionTestResult };
  /**
   * "Fetch models": with `refresh=true`, **only** a single `GET {base}/models` to the provider
   * (family equivalent); with `refresh=false` reads the last fetched list from cache, no network.
   * With the Apprentice off, `refresh=true` returns `ai-disabled`; no client is built. Errors are `IpcError`
   * (`detail`: HTTP status + the provider's shortened, key-free text).
   */
  ai_models_list: {
    args: { providerId: string; refresh: boolean };
    result: ProviderModelList;
  };
  /**
   * Answer generation (chat mode). `ai-disabled` when off. If context and memory chunks
   * exceed their books' `furthest_read` or there is no progress record,
   * `ai-spoiler-bound` (nothing goes to the provider). The answer comes back labeled as `segments`
   * (text / memory / comment / general knowledge / question); text and memory claims are checked against the source,
   * a sentence that cannot be verified is not deleted but marked `verified: false`
   * (`unverified_sentences`). `not_found` is correct only if a textual question went unanswered; if
   * there are sections the chat continues.
   */
  ai_complete: { args: { request: CompletionRequest }; result: CompletionResult };
  /**
   * Chat memory: the Notebook lines most relevant to the question, this book's highlights/notes and
   * short chunks matching from other books. Local selection (`fold()`), no network; budget: 6 Notebook
   * lines + 6 highlights/notes + 4 other-book chunks, each <= 600 characters. Each chunk obeys its
   * own book's `furthest_read` limit. `ai-disabled` when off.
   */
  ai_memory_context: { args: { bookId: string; question: string }; result: MemoryContext };
  /** Cancels the in-flight request (`requestId`); an unknown id is ignored. */
  ai_cancel: { args: { requestId: string }; result: null };
  /**
   * Pre-close draining is done: Rust actually closes the pending window.
   * Ignored if called outside a wait.
   */
  close_ready: { args: void; result: null };
  /** Marks the comic reader as open or cleanly closed (used for the safe-mode offer). */
  diag_reader_session: { args: { active: boolean }; result: null };
  /** Returns `true` once if the previous session ended while the reader was open. */
  diag_safe_mode_hint: { args: void; result: boolean };
  /** Writes front-end measurement lines to the local log (bounded; no paths or titles). */
  diag_log: { args: { lines: string[] }; result: null };
  /** Copyable diagnostic text: client section + version/OS/WebView2 + the last log lines. */
  diag_report: { args: { client: string }; result: string };
}
