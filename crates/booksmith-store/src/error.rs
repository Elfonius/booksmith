//! `booksmith-store` hata tipi.

/// The single error type of store operations.
#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    /// SQLite's own error: constraint violation, lock, SQL error.
    #[error("SQLite error: {0}")]
    Sqlite(#[from] rusqlite::Error),

    /// The schema version or one of the migration invariants did not hold.
    ///
    /// Examples: an unknown (newer) schema version, a foreign
    /// key violation after migration, a file that cannot switch to WAL, an upgrade without a backup directory.
    /// The message is aimed at developers and logs, not at the user.
    #[error("migration error: {0}")]
    Migration(String),

    /// The pre-migration backup could not be verified (corrupt/missing copy, version or row
    /// count mismatch). The migration did NOT start at all; the database was left as it was and
    /// the unverifiable copy was deleted. The message carries no path.
    #[error("migration backup failed verification: {0}")]
    BackupVerification(String),

    /// The startup health check (`PRAGMA quick_check`) reported the database as
    /// corrupt; restoring from a backup is suggested to the user.
    #[error("database is corrupt; restoring from a backup should be offered: {0}")]
    Corrupt(String),

    /// The requested row does not exist or the command's precondition does not hold (e.g. trying to restore a
    /// note that was not deleted). Returned to the user as "not found".
    #[error("not found: {0}")]
    NotFound(String),

    /// The write conflicts with an invariant (e.g. a second live
    /// page note for the same book-page). Nothing is written; maps to the `conflict` code in IPC.
    #[error("conflict: {0}")]
    Conflict(String),

    /// I/O error in file operations such as backup/export.
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),

    /// A field in the export document could not be turned into a row (e.g. the locator
    /// object cannot be serialized). The import transaction rolls back.
    #[error("export error: {0}")]
    Export(String),
}
