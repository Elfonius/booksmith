//! `booksmith-store`: SQLite schema, migration, queries, FTS5, backup.
//!
//! Format rendering and UI are not this crate's responsibility; there is
//! no file access in this crate (library files are read-only, the store writes only
//! its own database).
//!
//! Modules:
//! - [`store`]: connection opening (the standard pragmas, `PRAGMA quick_check`
//!   health check), forward-only migration based on `PRAGMA user_version` and
//!   a `VACUUM INTO` backup before upgrades. The table-rebuild step
//!   turns `foreign_keys` off outside the transaction and turns it back on on every path;
//!   migration backups are a SEPARATE class from startup backups
//!   ([`MIGRATION_BACKUPS_KEPT`], `booksmith-premigrate-v<N>-<stamp>.db`).
//! - [`recovery`]: startup-failure classification (`OpenFailure`), setting aside a corrupt
//!   database and falling back to the newest healthy backup.
//! - [`restore`]: user-confirmed restore from backup in the running app: validation,
//!   safety backup, online copy, migration and rollback on failure.
//! - [`roots`]: library folders (`library_roots`).
//! - [`series`]: book series: grouping derived from library rows and manual correction.
//! - [`annotations`]: annotation write/delete/undo; `annotations_fts` is always
//!   filled with text folded by `booksmith_core::fold()` and search
//!   also goes through the same `fold()`. Soft delete removes the FTS row in the same
//!   transaction.
//! - [`progress`]: `reading_progress` upsert and read; `books.last_opened_at` is refreshed
//!   in a single transaction.
//! - [`import`]: merging an export document in a single transaction:
//!   the same `id` is skipped, tombstones are kept, records tied to an unmatched book
//!   are reported.
//! - [`shelves`]: shelves and book-shelf memberships; name clashes and
//!   ordering use `booksmith_core::fold()`.
//! - [`memory`]: Apprentice notebook pages, lines, citations, `[[wikilink]]`
//!   links, FTS, file-mirror metadata and forward-only
//!   `furthest_read`.
//! - [`proposals`]: the suggestion queue, accept/reject/accept-with-edits and two producers
//!   that use no AI. There is no automatic-accept path.
//! - [`forget`]: irreversible "Forget", backup scanning and optional backup
//!   cleanup; a canary-trace test helper.
//! - [`sessions`]: reading sessions; closing an open session, heartbeat, daily
//!   summary and per-book totals.
//! - [`settings`]: application settings with JSON values.
//! - [`prefs`]: per-book reading preferences, partial update.
//! - [`workshop`]: Workshop (world layer) state: title, item shelf, returning quote, "Forged"
//!   shelf; rules are in `booksmith_core::workshop`, persistence only in `settings`.
//! - [`digest`]: derived Notebook pages (book page, daily); not stored, produced by query.
//! - [`echo`]: "Similar marks"; local FTS5 + `fold()`, at most 3 lines, no AI/network.
//! - [`error`]: the single error type [`StoreError`] ([`StoreError::Corrupt`] for a corrupt
//!   database, [`StoreError::NotFound`] for an unknown row).
//!
//! The single source of the folding rule is `booksmith_core::fold`; this crate does not write its own
//! lowercase/accent rule.

pub mod annotations;
pub mod books;
pub mod digest;
pub mod echo;
pub mod error;
pub mod forget;
pub mod import;
pub mod memory;
pub mod prefs;
pub mod progress;
pub mod proposals;
pub mod recall;
pub mod recovery;
pub mod restore;
pub mod roots;
pub mod series;
pub mod sessions;
pub mod settings;
pub mod shelves;
pub mod store;
pub mod workshop;

pub use annotations::{
    Hit, NewAnnotation, StoredAnnotation, all_annotations, get_annotation, insert_annotation,
    list_annotations, live_library_annotations, restore_annotation, search_annotations,
    soft_delete_annotation,
};
pub use books::{
    BookRow, MetadataUpdate, all_books, book_by_content_hash, book_by_quick_hash_and_size,
    library_rows, recent_rows, update_book_metadata, with_progress,
};
pub use error::StoreError;
pub use import::import_export_doc;
pub use prefs::{BookPreferences, BookPreferencesPatch, book_prefs_get, book_prefs_set};
pub use progress::{
    LAST_NOTE_MAX_CHARS, NEXT_NOTE_MAX_CHARS, NewProgress, RESUME_SNIPPET_MAX_CHARS,
    StoredProgress, all_progress, clean_line, get_progress, resume_context, save_resume_snippet,
    set_next_note, upsert_progress,
};
pub use recovery::{
    OpenFailure, OpenFailureKind, RecoveryError, discard_stale_restore_tmp, file_name_of,
    orphan_sidecar, quarantine_and_restore, quarantine_database, restore_latest_backup,
};
pub use sessions::{
    BookTotal, DailyReading, NewSession, ReadingSession, book_totals, session_finish,
    session_heartbeat, session_start, sessions_summary,
};
pub use settings::{Setting, setting_delete, setting_get, setting_list, setting_set};
pub use shelves::{
    NewShelf, Shelf, ShelfBook, books_in_shelf, shelf_add_book, shelf_create, shelf_delete,
    shelf_list, shelf_remove_book, shelf_rename, shelves_for_book,
};
pub use store::{
    BackupFile, LATEST_SCHEMA_VERSION, MIGRATION_BACKUPS_KEPT, backup_on_start, backup_time_label,
    list_backup_files, local_stamp, migrate, open, open_trusted, peek_schema_version,
    quick_check_runs_on_this_thread, schema_version,
};
