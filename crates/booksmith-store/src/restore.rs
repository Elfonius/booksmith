//! Restore from backup: "Restore from this backup" in the backup list under Settings > Data.
//!
//! [`crate::recovery`] is recovery from a corrupt startup (the file is set aside, the app is not running yet).
//! This module is a user-confirmed restore **of the running app**: the contents of the live connection
//! are replaced with the contents of the backup file via SQLite's online backup API. There is no file
//! renaming, no side-file (`-wal`/`-shm`) problem, and no restart is needed; the app
//! only reloads the frontend.
//!
//! The sequence is **reversible** and on failure the old state is preserved:
//! 1. The backup name must match the strict name pattern of one of the three classes (`daily`, `premigrate`,
//!    `prerestore`) in the backup directory; no path is accepted (no path traversal/`..`).
//! 2. The backup is opened **read-only** and validated: `PRAGMA integrity_check` = `ok`, `user_version` between 1 and
//!    the supported version (a backup with a newer schema is rejected, one with an older schema goes through
//!    migration in step 4), the `books` table is readable. **Nothing is written** at this stage.
//! 3. A **safety backup** of the current database is taken (`booksmith-prerestore-<stamp>.db`, the same
//!    `VACUUM INTO` path) and verified; if it cannot be verified the restore NEVER starts.
//! 4. The backup contents are copied into the live connection in a single write transaction (if it fails SQLite
//!    rolls back); then migration (with its own pre-backup if the schema is old) and the integrity check
//!    run. If either fails, the safety backup is written back the same way and an error is returned.
//!
//! Book files are untouched; the backup carries only the database. No full path goes into logs and
//! error messages (only the backup file name).

use std::fmt;
use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::backup::Backup;
use rusqlite::{Connection, OpenFlags};

use crate::StoreError;
use crate::store::{
    BackupFile, LATEST_SCHEMA_VERSION, list_backup_files, local_stamp, migrate, schema_version,
    verify_backup, write_backup,
};

/// How many safety backups are kept: each restore leaves one, the newest three remain
/// (the undo path). It does not prune the other classes, nor they it.
pub const PRERESTORE_BACKUPS_KEPT: usize = 3;

const PRERESTORE_PREFIX: &str = "booksmith-prerestore-";
const BACKUP_SUFFIX: &str = ".db";
/// Backup file size upper bound: 512 MiB (disk-filling/DoS).
pub const MAX_BACKUP_BYTES: u64 = 512 * 1024 * 1024;

/// Safety backup name (`booksmith-prerestore-YYYYMMDD-HHMMSS.db`). It does NOT match the daily
/// class pattern: the daily list, pruning and startup recovery do not see these files.
fn prerestore_name(stamp: &str) -> String {
    format!("{PRERESTORE_PREFIX}{stamp}{BACKUP_SUFFIX}")
}

/// If the name matches a safety backup, its stamp (`YYYYMMDD-HHMMSS`).
pub(crate) fn prerestore_stamp(name: &str) -> Option<&str> {
    let stamp = name
        .strip_prefix(PRERESTORE_PREFIX)?
        .strip_suffix(BACKUP_SUFFIX)?;
    let bytes = stamp.as_bytes();
    let well_formed = bytes.len() == 15
        && bytes.iter().enumerate().all(|(index, byte)| {
            if index == 8 {
                *byte == b'-'
            } else {
                byte.is_ascii_digit()
            }
        });
    well_formed.then_some(stamp)
}

/// Restore error; in every case the live database is in its state from before the write (or was
/// rolled back from the safety backup).
#[derive(Debug)]
pub enum RestoreError {
    /// The backup name does not match a valid backup in the list, or the file is missing.
    NotFound,
    /// The backup carries a schema newer than this version (`found` > supported); left untouched.
    TooNew { found: u32 },
    /// The backup cannot be opened, fails the integrity check, lacks the expected tables, or
    /// contains unexpected schema objects such as views/triggers.
    Invalid(String),
    /// The backup file exceeds the size upper bound.
    TooLarge { size: u64 },
    /// The safety backup could not be taken or verified; the restore did not start.
    SafetyBackup(StoreError),
    /// Copy/migration/check failed; the old state was written back from the safety backup
    /// (`rolled_back`) or could not be (`false`; details in the log).
    Failed {
        error: StoreError,
        rolled_back: bool,
    },
}

impl fmt::Display for RestoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotFound => write!(f, "backup not found"),
            Self::TooNew { found } => write!(
                f,
                "backup schema version {found} is newer than supported version {LATEST_SCHEMA_VERSION}"
            ),
            Self::Invalid(why) => write!(f, "backup cannot be restored: {why}"),
            Self::TooLarge { size } => write!(
                f,
                "backup is {size} bytes, larger than the {MAX_BACKUP_BYTES} byte limit"
            ),
            Self::SafetyBackup(error) => write!(f, "could not save a safety backup first: {error}"),
            Self::Failed { error, rolled_back } => {
                write!(f, "restore failed ({error}); rolled back: {rolled_back}")
            }
        }
    }
}

impl std::error::Error for RestoreError {}

/// Preview of a backup (confirmation dialog): the schema version and the counts the user will see.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BackupInspection {
    pub name: String,
    pub schema_version: u32,
    /// Number of (visible) books in the library: `origin='library'`, not removed.
    pub books: u32,
    /// Number of non-deleted notes/highlights.
    pub annotations: u32,
    /// If the backup has an old schema it goes through migration after the restore.
    pub needs_migration: bool,
}

/// Name -> backup file. Only the strict name patterns `list_backup_files` recognizes; a directory separator,
/// `..` or a foreign name gives `NotFound`.
fn resolve(backups_dir: &Path, name: &str) -> Result<PathBuf, RestoreError> {
    if name.contains(['/', '\\']) || name.contains("..") {
        return Err(RestoreError::NotFound);
    }
    let listed: Vec<BackupFile> =
        list_backup_files(backups_dir).map_err(|error| RestoreError::Failed {
            error,
            rolled_back: true,
        })?;
    if !listed.iter().any(|file| file.name == name) {
        return Err(RestoreError::NotFound);
    }
    let path = backups_dir.join(name);
    if !path.is_file() {
        return Err(RestoreError::NotFound);
    }
    Ok(path)
}

/// Opens the backup read-only, validates it and returns the preview counts. Nothing is written.
fn inspect_path(path: &Path, name: &str) -> Result<(Connection, BackupInspection), RestoreError> {
    let invalid = |why: String| RestoreError::Invalid(format!("{name}: {why}"));
    // The size is checked before the file is opened with SQLite.
    let size = std::fs::metadata(path)
        .map_err(|error| invalid(format!("cannot be read ({error})")))?
        .len();
    if size > MAX_BACKUP_BYTES {
        return Err(RestoreError::TooLarge { size });
    }
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|error| invalid(format!("cannot be opened ({error})")))?;
    // Unexpected schema objects (views/triggers) cannot be in a backup: they carry code
    // that would run after the restore.
    let unexpected: u32 = conn
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type IN ('view','trigger')",
            [],
            |row| row.get(0),
        )
        .map_err(|error| invalid(format!("sqlite_master unreadable ({error})")))?;
    if unexpected > 0 {
        return Err(invalid(format!("{unexpected} unexpected schema objects")));
    }
    let integrity: String = conn
        .query_row("PRAGMA integrity_check", [], |row| row.get(0))
        .map_err(|error| invalid(format!("integrity_check failed ({error})")))?;
    if integrity != "ok" {
        return Err(invalid("integrity_check is not ok".to_owned()));
    }
    let version =
        schema_version(&conn).map_err(|error| invalid(format!("no user_version ({error})")))?;
    if version > LATEST_SCHEMA_VERSION {
        return Err(RestoreError::TooNew { found: version });
    }
    if version == 0 {
        return Err(invalid("the file is not a BookSmith library".to_owned()));
    }
    let books: u32 = conn
        .query_row(
            "SELECT COUNT(*) FROM books WHERE origin = 'library' AND status <> 'removed'",
            [],
            |row| row.get(0),
        )
        .map_err(|error| invalid(format!("books unreadable ({error})")))?;
    let annotations: u32 = conn
        .query_row(
            "SELECT COUNT(*) FROM annotations WHERE deleted_at IS NULL",
            [],
            |row| row.get(0),
        )
        .map_err(|error| invalid(format!("annotations unreadable ({error})")))?;
    Ok((
        conn,
        BackupInspection {
            name: name.to_owned(),
            schema_version: version,
            books,
            annotations,
            needs_migration: version < LATEST_SCHEMA_VERSION,
        },
    ))
}

/// Preview of the backup for the confirmation dialog; read-only.
pub fn inspect_backup(backups_dir: &Path, name: &str) -> Result<BackupInspection, RestoreError> {
    let path = resolve(backups_dir, name)?;
    inspect_path(&path, name).map(|(_, inspection)| inspection)
}

/// Copies the contents of the `source` file into the live `dest` connection in a single write transaction.
/// If the copy fails SQLite rolls the target back. There must be no open transaction on the target.
fn copy_into(source: &Path, dest: &mut Connection) -> Result<(), StoreError> {
    let src = Connection::open_with_flags(source, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let backup = Backup::new(&src, dest)?;
    // Large steps (16 MiB); stays open until the target's write transaction ends (atomic). On a busy lock (e.g. a `bsasset` read) it retries after a short interval.
    backup.run_to_completion(4096, Duration::from_millis(20), None)?;
    Ok(())
}

/// After the copy, re-verifies the live connection's pragmas: the backup file may lack WAL.
fn reassert_pragmas(conn: &Connection) -> Result<(), StoreError> {
    conn.pragma_update(None, "journal_mode", "WAL")?;
    let mode: String = conn.query_row("PRAGMA journal_mode", [], |row| row.get(0))?;
    if !mode.eq_ignore_ascii_case("wal") {
        return Err(StoreError::Migration(format!(
            "journal_mode is {mode}, expected wal"
        )));
    }
    conn.pragma_update(None, "foreign_keys", true)?;
    conn.pragma_update(None, "synchronous", "FULL")?;
    Ok(())
}

/// Restore result (a summary for the user).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RestoreOutcome {
    /// Name of the restored backup.
    pub restored_from: String,
    /// Name of the safety backup taken before the restore (the undo path).
    pub safety_backup: String,
    /// The backup had an old schema and went through migration.
    pub migrated: bool,
    pub schema_version: u32,
    pub books: u32,
    pub annotations: u32,
}

type Migrator = fn(&mut Connection, Option<&Path>) -> Result<u32, StoreError>;

/// Path validator: a `books.file_path` row for which it returns `false` is not deleted, it drops to the `missing`
/// state and that path is never touched.
pub type PathValidator<'a> = &'a dyn Fn(&str) -> bool;

/// Restores the chosen backup into the live database (the sequence in the module doc).
/// Without path validation: validation is at the caller's gate.
pub fn restore_from_backup(
    conn: &mut Connection,
    backups_dir: &Path,
    name: &str,
) -> Result<RestoreOutcome, RestoreError> {
    restore_from_backup_checked(conn, backups_dir, name, &|_| true)
}

/// Restore + path validation (the shell passes `paths::gate_path`).
pub fn restore_from_backup_checked(
    conn: &mut Connection,
    backups_dir: &Path,
    name: &str,
    validate_path: PathValidator<'_>,
) -> Result<RestoreOutcome, RestoreError> {
    restore_with(conn, backups_dir, name, migrate, validate_path)
}

fn restore_with(
    conn: &mut Connection,
    backups_dir: &Path,
    name: &str,
    migrator: Migrator,
    validate_path: PathValidator<'_>,
) -> Result<RestoreOutcome, RestoreError> {
    let path = resolve(backups_dir, name)?;
    // 2. Validation (read-only). The source connection closes before the copy.
    let (inspect_conn, inspection) = inspect_path(&path, name)?;
    drop(inspect_conn);

    // 3. Safety backup: the current state.
    let current_version = schema_version(conn).map_err(RestoreError::SafetyBackup)?;
    let stamp = local_stamp().map_err(RestoreError::SafetyBackup)?;
    let safety_name = prerestore_name(&stamp);
    let safety_path =
        write_backup(conn, backups_dir, &safety_name).map_err(RestoreError::SafetyBackup)?;
    if let Err(error) = verify_backup(conn, &safety_path, current_version) {
        let _ = std::fs::remove_file(&safety_path);
        return Err(RestoreError::SafetyBackup(error));
    }

    // 4. Copy, migrate, check. If it fails, write the safety backup back.
    let applied = (|| -> Result<u32, StoreError> {
        copy_into(&path, conn)?;
        reassert_pragmas(conn)?;
        // Unsafe paths stay in the DB but drop to `missing`; no I/O is done.
        quarantine_unsafe_book_paths(conn, validate_path)?;
        migrator(conn, Some(backups_dir))?;
        let after: String = conn.query_row("PRAGMA integrity_check", [], |row| row.get(0))?;
        if after != "ok" {
            return Err(StoreError::Corrupt(
                "integrity_check after the restore is not ok".to_owned(),
            ));
        }
        schema_version(conn)
    })();
    let version = match applied {
        Ok(version) => version,
        Err(error) => {
            let rolled_back = copy_into(&safety_path, conn)
                .and_then(|()| reassert_pragmas(conn))
                .is_ok();
            if !rolled_back {
                eprintln!(
                    "booksmith: restore failed and the safety backup could not be written back"
                );
            }
            return Err(RestoreError::Failed { error, rolled_back });
        }
    };

    if let Err(error) = prune_prerestore_backups(backups_dir, PRERESTORE_BACKUPS_KEPT) {
        eprintln!("booksmith: could not prune safety backups: {error}");
    }
    let books: u32 = conn
        .query_row(
            "SELECT COUNT(*) FROM books WHERE origin = 'library' AND status <> 'removed'",
            [],
            |row| row.get(0),
        )
        .unwrap_or(inspection.books);
    let annotations: u32 = conn
        .query_row(
            "SELECT COUNT(*) FROM annotations WHERE deleted_at IS NULL",
            [],
            |row| row.get(0),
        )
        .unwrap_or(inspection.annotations);
    Ok(RestoreOutcome {
        restored_from: name.to_owned(),
        safety_backup: safety_name,
        migrated: inspection.needs_migration,
        schema_version: version,
        books,
        annotations,
    })
}

/// Drops book paths that fail the validator to the `missing` state; does not delete the row,
/// does not touch the file. Removed (`removed`) books are left as they are.
fn quarantine_unsafe_book_paths(
    conn: &Connection,
    validate: &dyn Fn(&str) -> bool,
) -> Result<u32, StoreError> {
    let rows: Vec<(String, String)> = {
        let mut stmt = conn.prepare("SELECT id, file_path FROM books WHERE status <> 'removed'")?;
        stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<Result<_, _>>()?
    };
    let mut changed = 0;
    for (id, path) in rows {
        if !validate(&path) {
            conn.execute(
                "UPDATE books SET status = 'missing' WHERE id = ?1 AND status <> 'removed'",
                [&id],
            )?;
            changed += 1;
        }
    }
    Ok(changed)
}

/// For the preview: the paths of the (non-removed) books in the backup. No I/O is done.
pub fn backup_book_paths(backups_dir: &Path, name: &str) -> Result<Vec<String>, RestoreError> {
    let path = resolve(backups_dir, name)?;
    let (conn, _) = inspect_path(&path, name)?;
    let mut stmt = conn
        .prepare("SELECT file_path FROM books WHERE status <> 'removed' ORDER BY id")
        .map_err(|error| RestoreError::Invalid(format!("{name}: books unreadable ({error})")))?;
    let paths = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|error| RestoreError::Invalid(format!("{name}: books unreadable ({error})")))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| RestoreError::Invalid(format!("{name}: books unreadable ({error})")))?;
    Ok(paths)
}

/// The newest `keep` safety backups remain; older ones and their own `.tmp` leftovers are deleted. Does not touch
/// other classes or foreign files.
pub fn prune_prerestore_backups(dir: &Path, keep: usize) -> Result<(), StoreError> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.into()),
    };
    let mut own: Vec<(String, PathBuf)> = Vec::new();
    for entry in entries {
        let entry = entry?;
        let file_name = entry.file_name();
        let Some(file_name) = file_name.to_str() else {
            continue;
        };
        if let Some(stamp) = prerestore_stamp(file_name)
            && entry.file_type()?.is_file()
        {
            own.push((stamp.to_owned(), entry.path()));
        } else if file_name
            .strip_suffix(".tmp")
            .is_some_and(|base| prerestore_stamp(base).is_some())
            && let Err(error) = std::fs::remove_file(entry.path())
        {
            eprintln!("booksmith: could not remove stale {file_name}: {error}");
        }
    }
    own.sort();
    let excess = own.len().saturating_sub(keep.max(1));
    for (_, old) in &own[..excess] {
        if let Err(error) = std::fs::remove_file(old) {
            eprintln!(
                "booksmith: could not remove old safety backup {}: {error}",
                crate::recovery::file_name_of(old)
            );
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{open, store};

    const T: &str = "2026-11-18T10:00:00Z";

    fn live_db(dir: &Path) -> Connection {
        let mut conn = open(&dir.join("booksmith.db")).expect("open");
        migrate(&mut conn, None).expect("migrate");
        conn
    }

    fn put_book(conn: &Connection, id: &str, title: &str) {
        conn.execute(
            "INSERT INTO books (
                id, file_path, path_key, file_name, format, file_size, quick_hash,
                title, sort_title, added_at, updated_at, origin
             ) VALUES (?1, ?2, ?2, 'k.pdf', 'pdf', 10, 'q:1', ?3, ?3, ?4, ?4, 'library')",
            rusqlite::params![id, format!("c:\\{id}.pdf"), title, T],
        )
        .expect("book");
    }

    fn put_note(conn: &mut Connection, book: &str, id: &str, text: &str) {
        crate::annotations::insert_annotation(
            conn,
            &crate::annotations::NewAnnotation {
                id: id.to_owned(),
                book_id: book.to_owned(),
                kind: "highlight".to_owned(),
                locator_json: r#"{"v":1,"type":"pdf","page":1}"#.to_owned(),
                anchored_hash: "q:1".to_owned(),
                quote: Some("Işık".to_owned()),
                note: Some(text.to_owned()),
                color: None,
                style: None,
                created_at: T.to_owned(),
                updated_at: T.to_owned(),
            },
        )
        .expect("note");
    }

    fn put_progress(conn: &mut Connection, book: &str, percent: f64) {
        crate::progress::upsert_progress(
            conn,
            &crate::progress::NewProgress {
                book_id: book.to_owned(),
                locator_json: r#"{"v":1,"type":"pdf","page":7}"#.to_owned(),
                anchored_hash: "q:1".to_owned(),
                percent,
                page_label: Some("7".to_owned()),
                updated_at: T.to_owned(),
            },
        )
        .expect("progress");
    }

    /// Writes a daily-named backup from the live database.
    fn make_daily(conn: &Connection, dir: &Path, stamp: &str) -> String {
        let name = format!("booksmith-{stamp}.db");
        write_backup(conn, dir, &name).expect("backup");
        name
    }

    fn dump(conn: &Connection) -> Vec<String> {
        let mut out = Vec::new();
        for sql in [
            "SELECT id || '|' || title FROM books ORDER BY id",
            "SELECT id || '|' || IFNULL(note, '') FROM annotations ORDER BY id",
            "SELECT book_id || '|' || percent FROM reading_progress ORDER BY book_id",
        ] {
            let mut stmt = conn.prepare(sql).expect("prepare");
            let rows = stmt
                .query_map([], |row| row.get::<_, String>(0))
                .expect("rows")
                .collect::<Result<Vec<_>, _>>()
                .expect("collect");
            out.extend(rows);
        }
        out
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut found: Vec<String> = std::fs::read_dir(dir)
            .expect("dir")
            .filter_map(Result::ok)
            .filter_map(|entry| entry.file_name().into_string().ok())
            .collect();
        found.sort();
        found
    }

    #[test]
    fn prerestore_names_are_a_separate_strict_class() {
        assert_eq!(
            prerestore_stamp("booksmith-prerestore-20261118-101500.db"),
            Some("20261118-101500")
        );
        for bad in [
            "booksmith-prerestore-20261118-101500.db.tmp",
            "booksmith-prerestore-2026.db",
            "booksmith-20261118-101500.db",
            "booksmith-premigrate-v5-20261118-101500.db",
            "x-prerestore-20261118-101500.db",
        ] {
            assert_eq!(prerestore_stamp(bad), None, "{bad}");
        }
        assert!(store::backup_stamp("booksmith-prerestore-20261118-101500.db").is_none());
    }

    #[test]
    fn round_trip_backup_then_damage_then_restore_gives_the_same_notes_and_progress() {
        let dir = tempfile::tempdir().expect("temp dir");
        let backups = dir.path().join("backups");
        let mut conn = live_db(dir.path());
        put_book(&conn, "b1", "Birinci");
        put_book(&conn, "b2", "İkinci");
        put_note(&mut conn, "b1", "n1", "ilk not");
        put_note(&mut conn, "b2", "n2", "ikinci not");
        put_progress(&mut conn, "b1", 0.25);
        let before = dump(&conn);
        let backup = make_daily(&conn, &backups, "20261101-090000");

        // Corrupt the data: delete a note, rename the book, overwrite progress, add a new book.
        conn.execute("DELETE FROM annotations", []).expect("damage");
        conn.execute("UPDATE books SET title = 'bozuk'", [])
            .expect("damage");
        conn.execute("UPDATE reading_progress SET percent = 0.9", [])
            .expect("damage");
        put_book(&conn, "b3", "Sonradan");
        assert_ne!(dump(&conn), before);
        let damaged = dump(&conn);

        let outcome = restore_from_backup(&mut conn, &backups, &backup).expect("restore");

        assert_eq!(dump(&conn), before, "same notes, same progress, same books");
        assert_eq!(outcome.restored_from, backup);
        assert!(!outcome.migrated);
        assert_eq!((outcome.books, outcome.annotations), (2, 2));
        assert_eq!(outcome.schema_version, LATEST_SCHEMA_VERSION);

        // The safety backup carries the corrupt (pre-restore) state: the undo path.
        assert!(prerestore_stamp(&outcome.safety_backup).is_some());
        let safety = Connection::open_with_flags(
            backups.join(&outcome.safety_backup),
            OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .expect("open safety backup");
        assert_eq!(dump(&safety), damaged);

        // The live connection still follows the rules and is writable.
        let mode: String = conn
            .query_row("PRAGMA journal_mode", [], |row| row.get(0))
            .expect("journal_mode");
        assert_eq!(mode.to_ascii_lowercase(), "wal");
        let fk: i64 = conn
            .query_row("PRAGMA foreign_keys", [], |row| row.get(0))
            .expect("foreign_keys");
        assert_eq!(fk, 1);
        put_book(&conn, "b9", "Yeni");
        let check: String = conn
            .query_row("PRAGMA integrity_check", [], |row| row.get(0))
            .expect("integrity");
        assert_eq!(check, "ok");
    }

    #[test]
    fn restoring_the_safety_backup_undoes_a_restore() {
        let dir = tempfile::tempdir().expect("temp dir");
        let backups = dir.path().join("backups");
        let mut conn = live_db(dir.path());
        put_book(&conn, "b1", "Eski");
        let old = make_daily(&conn, &backups, "20261101-090000");
        conn.execute("UPDATE books SET title = 'Yeni hâl'", [])
            .expect("edit");
        let current = dump(&conn);

        let first = restore_from_backup(&mut conn, &backups, &old).expect("restore");
        assert_ne!(dump(&conn), current);

        // A second safety backup name in the same second can collide; make the timestamp different.
        std::thread::sleep(Duration::from_millis(1100));
        restore_from_backup(&mut conn, &backups, &first.safety_backup).expect("undo");
        assert_eq!(dump(&conn), current, "the previous state is back");
    }

    #[test]
    fn an_older_schema_backup_is_migrated_after_the_restore() {
        let dir = tempfile::tempdir().expect("temp dir");
        let backups = dir.path().join("backups");
        let mut conn = live_db(dir.path());
        put_book(&conn, "b1", "Eski şema");
        // v5 view: v6 only adds `library_roots`, v7 only `books.series_off`.
        conn.execute("DROP TABLE library_roots", [])
            .expect("drop v6 table");
        conn.execute("ALTER TABLE books DROP COLUMN series_off", [])
            .expect("drop v7 column");
        conn.pragma_update(None, "user_version", 5).expect("v5");
        let backup = make_daily(&conn, &backups, "20261101-090000");
        // Let the live database return to the current schema and the data change.
        conn.execute(
            "CREATE TABLE library_roots (
               id TEXT PRIMARY KEY, path TEXT NOT NULL, path_key TEXT NOT NULL UNIQUE,
               added_at TEXT NOT NULL, last_scan_at TEXT)",
            [],
        )
        .expect("v6 table");
        conn.execute(
            "ALTER TABLE books ADD COLUMN series_off INTEGER NOT NULL DEFAULT 0
               CHECK (series_off IN (0, 1))",
            [],
        )
        .expect("v7 column");
        conn.pragma_update(None, "user_version", 7).expect("v7");
        conn.execute("UPDATE books SET title = 'sonra'", [])
            .expect("edit");

        let inspection = inspect_backup(&backups, &backup).expect("inspect");
        assert_eq!(inspection.schema_version, 5);
        assert!(inspection.needs_migration);

        let outcome = restore_from_backup(&mut conn, &backups, &backup).expect("restore");

        assert!(outcome.migrated);
        assert_eq!(outcome.schema_version, 7);
        assert_eq!(schema_version(&conn).expect("version"), 7);
        let title: String = conn
            .query_row("SELECT title FROM books WHERE id = 'b1'", [], |row| {
                row.get(0)
            })
            .expect("title");
        assert_eq!(title, "Eski şema");
        let roots: i64 = conn
            .query_row("SELECT COUNT(*) FROM library_roots", [], |row| row.get(0))
            .expect("the v6 table exists again");
        assert_eq!(roots, 0);
        // Migration took its own pre-backup (the v5 state).
        assert!(
            names(&backups)
                .iter()
                .any(|name| name.starts_with("booksmith-premigrate-v5-")),
            "{:?}",
            names(&backups)
        );
    }

    #[test]
    fn a_newer_schema_backup_is_refused_and_nothing_changes() {
        let dir = tempfile::tempdir().expect("temp dir");
        let backups = dir.path().join("backups");
        let mut conn = live_db(dir.path());
        put_book(&conn, "b1", "Şimdiki");
        let name = make_daily(&conn, &backups, "20261101-090000");
        {
            let backup = Connection::open(backups.join(&name)).expect("open backup");
            backup
                .pragma_update(None, "user_version", 999)
                .expect("bump");
        }
        let before = dump(&conn);
        let files = names(&backups);

        match restore_from_backup(&mut conn, &backups, &name) {
            Err(RestoreError::TooNew { found: 999 }) => {}
            other => panic!("expected TooNew, got {other:?}"),
        }
        assert!(matches!(
            inspect_backup(&backups, &name),
            Err(RestoreError::TooNew { .. })
        ));
        assert_eq!(dump(&conn), before);
        assert_eq!(
            names(&backups),
            files,
            "no safety backup for a refused restore"
        );
    }

    #[test]
    fn a_damaged_or_foreign_file_is_refused_before_anything_is_written() {
        let dir = tempfile::tempdir().expect("temp dir");
        let backups = dir.path().join("backups");
        std::fs::create_dir_all(&backups).expect("dir");
        let mut conn = live_db(dir.path());
        put_book(&conn, "b1", "Şimdiki");
        let before = dump(&conn);
        let garbage = "booksmith-20261101-090000.db";
        std::fs::write(backups.join(garbage), vec![0xAB; 4096]).expect("garbage");
        let files = names(&backups);

        match restore_from_backup(&mut conn, &backups, garbage) {
            Err(RestoreError::Invalid(why)) => {
                assert!(
                    !why.contains(dir.path().to_string_lossy().as_ref()),
                    "{why}"
                )
            }
            other => panic!("expected Invalid, got {other:?}"),
        }
        assert_eq!(dump(&conn), before);
        assert_eq!(names(&backups), files, "nothing was added");
    }

    #[test]
    fn only_listed_backup_names_resolve_and_paths_are_rejected() {
        let dir = tempfile::tempdir().expect("temp dir");
        let backups = dir.path().join("backups");
        let mut conn = live_db(dir.path());
        put_book(&conn, "b1", "Şimdiki");
        let name = make_daily(&conn, &backups, "20261101-090000");
        std::fs::write(backups.join("notlar.db"), b"x").expect("foreign");
        std::fs::write(dir.path().join("booksmith-20261102-090000.db"), b"x").expect("outside");
        let outside = "..\\booksmith-20261102-090000.db";
        let absolute = backups.join(&name).to_string_lossy().into_owned();

        for bad in [
            "notlar.db",
            "yok.db",
            outside,
            absolute.as_str(),
            "../booksmith-20261102-090000.db",
            "booksmith-20261101-090000.db.tmp",
            "",
        ] {
            assert!(
                matches!(
                    restore_from_backup(&mut conn, &backups, bad),
                    Err(RestoreError::NotFound)
                ),
                "{bad:?}"
            );
        }
        assert!(restore_from_backup(&mut conn, &backups, &name).is_ok());
    }

    fn failing_migrator(_: &mut Connection, _: Option<&Path>) -> Result<u32, StoreError> {
        Err(StoreError::Migration("simulated failure".to_owned()))
    }

    #[test]
    fn a_failure_after_the_copy_puts_the_previous_state_back() {
        let dir = tempfile::tempdir().expect("temp dir");
        let backups = dir.path().join("backups");
        let mut conn = live_db(dir.path());
        put_book(&conn, "b1", "Yedekteki");
        let name = make_daily(&conn, &backups, "20261101-090000");
        conn.execute("UPDATE books SET title = 'Şimdiki'", [])
            .expect("edit");
        put_book(&conn, "b2", "Sonradan");
        let before = dump(&conn);

        match restore_with(&mut conn, &backups, &name, failing_migrator, &|_| true) {
            Err(RestoreError::Failed {
                rolled_back: true, ..
            }) => {}
            other => panic!("expected a rolled back failure, got {other:?}"),
        }
        assert_eq!(dump(&conn), before, "the live database is as it was");
        let mode: String = conn
            .query_row("PRAGMA journal_mode", [], |row| row.get(0))
            .expect("journal_mode");
        assert_eq!(mode.to_ascii_lowercase(), "wal");
    }

    #[test]
    fn restore_quarantines_unsafe_book_paths_without_touching_them() {
        use booksmith_core::pathguard::{PathGate, PathKind, gate_path};

        let dir = tempfile::tempdir().expect("temp dir");
        let backups = dir.path().join("backups");
        let mut conn = live_db(dir.path());
        put_book(&conn, "b1", "Yerel");
        put_book(&conn, "b2", "Ağ");
        let name = make_daily(&conn, &backups, "20261101-090000");
        {
            let backup = Connection::open(backups.join(&name)).expect("open backup");
            backup
                .execute(
                    "UPDATE books SET file_path = '\\\\server\\share\\x.pdf' WHERE id = 'b1'",
                    [],
                )
                .expect("unc path");
            backup
                .execute(
                    "UPDATE books SET file_path = 'C:\\a\\x.pdf:secret' WHERE id = 'b2'",
                    [],
                )
                .expect("ads path");
        }
        let checked = |path: &str| matches!(gate_path(path, PathKind::Book), PathGate::Ready(_));
        let outcome =
            restore_from_backup_checked(&mut conn, &backups, &name, &checked).expect("restore");
        assert_eq!(outcome.books, 2, "rows are not deleted");
        for id in ["b1", "b2"] {
            let (status, path): (String, String) = conn
                .query_row(
                    "SELECT status, file_path FROM books WHERE id = ?1",
                    [id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .expect("row");
            assert_eq!(status, "missing", "{id} must be quarantined");
            assert!(
                path.contains("server") || path.contains(":secret"),
                "the unsafe path is preserved, not rewritten: {path}"
            );
        }
        // A local path passes the validator and stays `ok`.
        put_book(&conn, "b3", "Yerel");
        let before = conn
            .query_row("SELECT status FROM books WHERE id = 'b3'", [], |row| {
                row.get::<_, String>(0)
            })
            .expect("b3");
        assert_eq!(before, "ok");
    }

    #[test]
    fn restore_rejects_oversized_backups_before_opening_them() {
        let dir = tempfile::tempdir().expect("temp dir");
        let backups = dir.path().join("backups");
        let mut conn = live_db(dir.path());
        put_book(&conn, "b1", "Şimdiki");
        let name = make_daily(&conn, &backups, "20261101-090000");
        let file = std::fs::OpenOptions::new()
            .write(true)
            .open(backups.join(&name))
            .expect("open backup");
        file.set_len(MAX_BACKUP_BYTES + 1).expect("grow");
        drop(file);
        let before = dump(&conn);

        assert!(matches!(
            inspect_backup(&backups, &name),
            Err(RestoreError::TooLarge { .. })
        ));
        assert!(matches!(
            restore_from_backup(&mut conn, &backups, &name),
            Err(RestoreError::TooLarge { .. })
        ));
        assert_eq!(dump(&conn), before);
    }

    #[test]
    fn restore_rejects_a_backup_with_views_or_triggers() {
        let dir = tempfile::tempdir().expect("temp dir");
        let backups = dir.path().join("backups");
        let mut conn = live_db(dir.path());
        put_book(&conn, "b1", "Şimdiki");
        let name = make_daily(&conn, &backups, "20261101-090000");
        {
            let backup = Connection::open(backups.join(&name)).expect("open backup");
            backup
                .execute("CREATE VIEW evil AS SELECT 1 AS x", [])
                .expect("view");
        }
        let before = dump(&conn);
        assert!(matches!(
            inspect_backup(&backups, &name),
            Err(RestoreError::Invalid(_))
        ));
        assert!(matches!(
            restore_from_backup(&mut conn, &backups, &name),
            Err(RestoreError::Invalid(_))
        ));
        assert_eq!(dump(&conn), before);
    }

    #[test]
    fn preview_lists_foreign_book_paths_without_io() {
        use booksmith_core::pathguard::{PathGate, PathKind, gate_path};
        let dir = tempfile::tempdir().expect("temp dir");
        let backups = dir.path().join("backups");
        let conn = live_db(dir.path());
        put_book(&conn, "b1", "Yerel");
        put_book(&conn, "b2", "Ağ");
        let name = make_daily(&conn, &backups, "20261101-090000");
        {
            let backup = Connection::open(backups.join(&name)).expect("open backup");
            backup
                .execute(
                    "UPDATE books SET file_path = '\\\\server\\share\\x.pdf' WHERE id = 'b2'",
                    [],
                )
                .expect("unc");
            // `put_book`'s `c:\...` path is not absolute on POSIX; let the local book carry
            // an absolute path valid on every platform (only UNC should be "foreign").
            backup
                .execute(
                    "UPDATE books SET file_path = ?1 WHERE id = 'b1'",
                    [dir.path().join("yerel.pdf").to_string_lossy().into_owned()],
                )
                .expect("local");
        }
        let paths = backup_book_paths(&backups, &name).expect("paths");
        assert_eq!(paths.len(), 2);
        let foreign: Vec<&String> = paths
            .iter()
            .filter(|path| !matches!(gate_path(path, PathKind::Book), PathGate::Ready(_)))
            .collect();
        assert_eq!(foreign.len(), 1);
        assert!(foreign[0].starts_with(r"\\server"));
    }

    #[test]
    fn safety_backups_are_pruned_to_the_newest_three_and_other_classes_are_untouched() {
        let dir = tempfile::tempdir().expect("temp dir");
        for stamp in [
            "20261101-090000",
            "20261102-090000",
            "20261103-090000",
            "20261104-090000",
            "20261105-090000",
        ] {
            std::fs::write(dir.path().join(prerestore_name(stamp)), b"x").expect("safety");
        }
        std::fs::write(dir.path().join("booksmith-20261101-090000.db"), b"x").expect("daily");
        std::fs::write(
            dir.path()
                .join("booksmith-premigrate-v5-20261101-090000.db"),
            b"x",
        )
        .expect("premigrate");
        std::fs::write(
            dir.path()
                .join("booksmith-prerestore-20261101-090000.db.tmp"),
            b"x",
        )
        .expect("stale tmp");
        std::fs::write(dir.path().join("elle-konan.txt"), b"x").expect("foreign");

        prune_prerestore_backups(dir.path(), PRERESTORE_BACKUPS_KEPT).expect("prune");

        assert_eq!(
            names(dir.path()),
            [
                "booksmith-20261101-090000.db",
                "booksmith-premigrate-v5-20261101-090000.db",
                "booksmith-prerestore-20261103-090000.db",
                "booksmith-prerestore-20261104-090000.db",
                "booksmith-prerestore-20261105-090000.db",
                "elle-konan.txt",
            ]
        );
        prune_prerestore_backups(&dir.path().join("yok"), 3).expect("missing dir is not an error");
    }

    #[test]
    fn the_backup_list_names_safety_backups_as_their_own_kind() {
        let dir = tempfile::tempdir().expect("temp dir");
        std::fs::write(dir.path().join(prerestore_name("20261101-090000")), b"x").expect("safety");
        std::fs::write(dir.path().join("booksmith-20261102-090000.db"), b"x").expect("daily");
        let listed = list_backup_files(dir.path()).expect("list");
        let kinds: Vec<(&str, &str)> = listed
            .iter()
            .map(|file| (file.name.as_str(), file.kind.as_str()))
            .collect();
        assert_eq!(
            kinds,
            [
                ("booksmith-20261102-090000.db", "daily"),
                ("booksmith-prerestore-20261101-090000.db", "prerestore"),
            ]
        );
    }
}
