//! IPC payload types for the "portable room": library folders, the folder scan job, the relink
//! suggestion and restore from backup.
//!
//! Same rule as `ipc.rs` (ADR-011): TS types are generated from this file under `src/ipc/generated/`,
//! the frontend writes no types by hand. It lives in a separate file because `ipc.rs` is modified by many tasks;
//! the contract is the same (serde snake_case fields, `#[ts(export)]`).
//!
//! Privacy: payload types go to the user's **own screen** (folder path and file name, in a form the user
//! will recognize). They never go to logs, error messages or the network.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// A single row of the "Library folders" list (`roots_list`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct LibraryRootInfo {
    pub id: String,
    /// The full path shown to the user (only on their own screen).
    pub path: String,
    /// The folder's name (the last component of the path).
    pub name: String,
    pub added_at: String,
    /// Last scan (RFC 3339 UTC); `None` if never scanned.
    pub last_scan_at: Option<String>,
    /// Number of library books under this folder.
    pub book_count: u32,
    /// Whether the folder is currently reachable (a deleted/removed drive is `false`).
    pub reachable: bool,
}

/// Number of new books found at startup/by a manual "rescan" (`roots_check_new`). Nothing
/// is imported: the number is only a suggestion.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct RootNewFound {
    pub root_id: String,
    pub name: String,
    pub count: u32,
}

/// A single file shown in the summary dialog: file name only (no full path).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct ScanSample {
    pub file_name: String,
    /// For corrupt, the reason code (`empty`, `unreadable`, `bad-signature`); for duplicate, the name/title of its
    /// counterpart in the library or folder; for moved, the title of the lost book.
    pub detail: String,
}

/// Summary of the folder scan. `found = new + known + duplicates + moved + corrupt` (the scanned
/// supported files); `unsupported` is separate.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct ScanSummary {
    pub folder_name: String,
    /// Total files examined (supported + unsupported).
    pub examined: u32,
    /// Number of files found in a supported format.
    pub found: u32,
    pub new: u32,
    /// Already in the library (same path).
    pub known: u32,
    /// The same content is already in the library (or appears twice in the folder).
    pub duplicates: u32,
    /// The same content may be the new location of a lost book in the library; no new record is opened.
    pub moved: u32,
    pub corrupt: u32,
    pub unsupported: u32,
    /// Number of symbolic links not followed.
    pub skipped_links: u32,
    /// Skipped because they are hidden/system.
    pub skipped_hidden: u32,
    /// The depth or file-count limit was exceeded: the list may be incomplete.
    pub truncated: bool,
    pub duplicate_samples: Vec<ScanSample>,
    pub moved_samples: Vec<ScanSample>,
    pub corrupt_samples: Vec<ScanSample>,
}

/// Live status of the folder scan/import job (`roots_job_status`, polled by the frontend).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct RootsJobStatus {
    pub job_id: String,
    /// `scanning` (summary being prepared), `ready` (summary ready, awaiting confirmation), `importing`,
    /// `done`, `cancelled`, `failed`.
    pub phase: String,
    /// Number of files processed (by stage).
    pub processed: u32,
    /// Total; `None` if unknown (the first stage of `scanning`).
    pub total: Option<u32>,
    /// Filled in at `ready` and after.
    pub summary: Option<ScanSummary>,
    /// Number of books imported.
    pub added: u32,
    /// Number of files that could not be added (unreadable, etc.).
    pub failed: u32,
    /// Reason code for `failed` (`not-a-folder`, `io-error`, ...).
    pub error_code: Option<String>,
    /// Id of the folder saved when the import is confirmed.
    pub root_id: Option<String>,
}

/// A relink suggestion found for a lost book (`library_relink_candidates`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct RelinkSuggestion {
    pub book_id: String,
    /// Name of the found file (shown in the fingerprint as "Found: <name>").
    pub file_name: String,
    /// Path of the found file; sent back when `library_relink_apply` is confirmed and
    /// re-validated there (it is not linked if the content differs).
    pub path: String,
}

/// Summary for the restore-from-backup confirmation dialog (`backup_restore_preview`): the counts for the backup and the current
/// state side by side.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct RestorePreview {
    pub name: String,
    /// Local stamp from the backup name, `YYYY-MM-DDTHH:MM:SS`.
    pub created_at: String,
    /// `daily`, `premigrate` or `prerestore`.
    pub kind: String,
    pub schema_version: u32,
    /// Library book and non-deleted note counts in the backup.
    pub books: u32,
    pub annotations: u32,
    /// Current library book and non-deleted note counts.
    pub current_books: u32,
    pub current_annotations: u32,
    /// The backup has an old schema: it is upgraded after the restore.
    pub needs_migration: bool,
    /// Unsafe (UNC/device/ADS/mapped drive) book paths in the backup; at most 20.
    /// These books are not deleted; after the restore they drop to the "file missing" state.
    #[serde(default)]
    pub foreign_paths: Vec<String>,
}

/// Restore result (`backup_restore`). On success the frontend reloads itself.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct RestoreResult {
    pub restored_from: String,
    /// Name of the safety backup taken before the restore (the undo path).
    pub safety_backup: String,
    pub migrated: bool,
    pub schema_version: u32,
    pub books: u32,
    pub annotations: u32,
}

#[cfg(test)]
mod binding_tests {
    use super::*;
    use ts_rs::Config;

    /// Portable-room payload types are generated from a single source; including `foreign_paths`.
    #[test]
    fn ts_bindings_are_written_to_the_frontend() {
        let config = Config::from_env();
        LibraryRootInfo::export_all(&config).expect("LibraryRootInfo.ts");
        RootNewFound::export_all(&config).expect("RootNewFound.ts");
        ScanSample::export_all(&config).expect("ScanSample.ts");
        ScanSummary::export_all(&config).expect("ScanSummary.ts");
        RootsJobStatus::export_all(&config).expect("RootsJobStatus.ts");
        RelinkSuggestion::export_all(&config).expect("RelinkSuggestion.ts");
        RestorePreview::export_all(&config).expect("RestorePreview.ts");
        RestoreResult::export_all(&config).expect("RestoreResult.ts");
    }
}
