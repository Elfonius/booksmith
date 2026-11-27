//! Connection setup (schema pragmas), startup health check and forward-only
//! migration.
//!
//! The schema version lives in `PRAGMA user_version`. Each migration step is
//! applied in a single transaction: if a step fails nothing is kept and the
//! version does not advance. When upgrading from a non-zero version a backup is
//! taken first with `VACUUM INTO`; 0 → 1 on a fresh database skips the backup
//! (there is no user data to back up, it would produce an empty file).
//!
//! Table-rebuild steps ([`Migration::Rebuild`]) require `PRAGMA
//! foreign_keys=OFF`; that pragma has no effect inside an open transaction, so
//! it is turned off **outside** the transaction only for that step kind and is
//! restored to `ON` on every exit, error paths included (otherwise child rows
//! could be silently deleted by `DROP TABLE`).
//!
//! Backup classes: the *startup backup* (`booksmith-YYYYMMDD-HHMMSS.db`,
//! one per day, last 10) and the *pre-migration backup*
//! (`booksmith-premigrate-v<N>-YYYYMMDD-HHMMSS.db`, last
//! [`MIGRATION_BACKUPS_KEPT`]). The two classes never prune each other, and
//! restoring from backup (`recovery`) considers only startup backups.
//!
//! Schema v3: shelves, reading sessions, settings and book preferences;
//! column names follow the schema design exactly (differing names in the task
//! list are mapped in the docs of [`shelves`], [`crate::sessions`],
//! [`crate::settings`] and [`crate::prefs`]).
//!
//! The daily startup backup ([`backup_on_start`]) uses the same `VACUUM INTO`
//! path (copying the file while WAL is on would be inconsistent). The backup
//! is first written under a `.tmp` name and then renamed; a half-written
//! backup never carries a real backup name. The logic for setting a corrupt
//! database aside and restoring from backup lives in [`crate::recovery`].

use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{Connection, ErrorCode, OpenFlags};

use crate::StoreError;

/// The highest schema version this crate supports.
pub const LATEST_SCHEMA_VERSION: u32 = 7;

/// How many pre-migration backups are kept: the way back from a schema-changing
/// migration; independent of the 10-slot cycle of startup backups.
pub const MIGRATION_BACKUPS_KEPT: usize = 3;

/// A migration step. `Sql` runs in a single transaction via `execute_batch`;
/// `Rebuild` rebuilds tables: `foreign_keys` is turned off outside the transaction,
/// the function runs inside the transaction, and the version is stamped if `foreign_key_check` is clean.
#[derive(Clone, Copy)]
enum Migration {
    Sql(&'static str),
    Rebuild(RebuildFn),
}

/// Table-rebuild function: called inside a transaction with `foreign_keys=OFF`.
type RebuildFn = fn(&Connection) -> Result<(), StoreError>;

/// Opens the database, checks its health and applies the schema pragmas.
///
/// Does not create the path or its directory: the caller prepares the target
/// directory (in the app, `%APPDATA%\BookSmith`). Returns [`StoreError::Corrupt`]
/// if `quick_check` fails. If WAL cannot be enabled an explicit error is returned
/// — silently running in `delete` journal mode would break the data rules.
pub fn open(path: &Path) -> Result<Connection, StoreError> {
    open_inner(path, true)
}

/// Like [`open`], but does **not** run `PRAGMA quick_check`.
///
/// `quick_check` scales with database size. The app opens two connections at
/// startup (writer + `bsasset` reader); integrity is checked **once** per
/// process, on the first connection ([`open`]), and later connections rely on it.
/// Call only when a successful [`open`] for the same file just happened in the
/// same process.
pub fn open_trusted(path: &Path) -> Result<Connection, StoreError> {
    open_inner(path, false)
}

thread_local! {
    /// Number of `quick_check` runs on this thread (to test the "once per
    /// process" rule by counting). The counter is thread-local:
    /// it is not process-wide proof, just a count for the connection sequence on
    /// the same thread;
    /// parallel tests do not disturb each other.
    static QUICK_CHECK_RUNS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// Number of `PRAGMA quick_check` runs on this thread so far.
pub fn quick_check_runs_on_this_thread() -> usize {
    QUICK_CHECK_RUNS.with(std::cell::Cell::get)
}

/// Runs the health check over a **read-only** connection: a failed open must
/// not modify a damaged file or its `-wal` (a write connection merges and
/// deletes the WAL on close; the file set aside would no longer be the
/// "original"). The write connection is opened only after the file is found sound.
/// If the file does not exist yet there is nothing to check.
fn check_read_only(path: &Path) -> Result<(), StoreError> {
    if !path.is_file() {
        return Ok(());
    }
    QUICK_CHECK_RUNS.with(|runs| runs.set(runs.get() + 1));
    let conn = match Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY) {
        Ok(conn) => conn,
        Err(err) if is_corruption_error(&err) => return Err(StoreError::Corrupt(err.to_string())),
        Err(err) => return Err(StoreError::Sqlite(err)),
    };
    quick_check(&conn)
}

fn open_inner(path: &Path, run_quick_check: bool) -> Result<Connection, StoreError> {
    // Defense: if the main file is missing but an orphan -wal exists, do not create a new DB (SQLite would
    // delete the -wal). `open_library` does the same check first so it can tell the user.
    if let Some(orphan) = crate::recovery::orphan_sidecar(path) {
        return Err(StoreError::Io(std::io::Error::other(orphan.detail)));
    }
    if run_quick_check {
        check_read_only(path)?;
    }
    let conn = Connection::open(path)?;

    // Without write permission SQLite silently opens the file read-only even if `READ_WRITE` is requested
    // (reads work, the first write fails with "unable to open"/"readonly").
    // For the writer connection we say so by name up front (earlier bug:
    // in an unwritable folder the first symptom surfaced at the migration backup).
    if run_quick_check && conn.is_readonly("main")? {
        return Err(StoreError::Io(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "the library database is read-only for this account",
        )));
    }

    conn.pragma_update(None, "journal_mode", "WAL")?;
    let journal_mode: String = conn.query_row("PRAGMA journal_mode", [], |row| row.get(0))?;
    if !journal_mode.eq_ignore_ascii_case("wal") {
        return Err(StoreError::Migration(format!(
            "journal_mode is {journal_mode}, expected wal"
        )));
    }
    conn.pragma_update(None, "foreign_keys", true)?;
    conn.pragma_update(None, "synchronous", "FULL")?;
    conn.busy_timeout(Duration::from_millis(5000))?;
    Ok(conn)
}

/// Applies the missing migration steps in order and returns the new schema version.
///
/// Idempotent: on an up-to-date database it writes nothing and takes no backup.
/// On an unknown (newer) version it returns an explicit error; it does not
/// guess at the schema. When upgrading from a version > 0 `backups_dir` is
/// required (a pre-migration backup is mandatory); the directory is created
/// if missing. `PRAGMA foreign_key_check` runs after every step.
pub fn migrate(conn: &mut Connection, backups_dir: Option<&Path>) -> Result<u32, StoreError> {
    migrate_with(conn, backups_dir, MIGRATIONS)
}

/// Core that applies migration steps (with fake steps in tests).
/// The step count determines the supported version; production passes [`MIGRATIONS`].
fn migrate_with(
    conn: &mut Connection,
    backups_dir: Option<&Path>,
    steps: &[Migration],
) -> Result<u32, StoreError> {
    migrate_checked(conn, backups_dir, steps, verify_backup)
}

/// Backup verifier: (source connection, backup file, source version). In production
/// [`verify_backup`]; tests can pass a failing fake.
type BackupVerifier = fn(&Connection, &Path, u32) -> Result<(), StoreError>;

/// [`migrate_with`] plus backup-verifier injection.
fn migrate_checked(
    conn: &mut Connection,
    backups_dir: Option<&Path>,
    steps: &[Migration],
    verifier: BackupVerifier,
) -> Result<u32, StoreError> {
    let latest = steps.len() as u32;
    let mut version = user_version(conn)?;

    if version > latest {
        return Err(StoreError::Migration(format!(
            "database schema version {version} is newer than supported version {latest}"
        )));
    }
    if version == latest {
        return Ok(version);
    }
    if version > 0 {
        // Automatic pre-migration backup. Skipped for 0 → 1.
        let Some(dir) = backups_dir else {
            return Err(StoreError::Migration(format!(
                "a backup directory is required before migrating from schema version {version}"
            )));
        };
        ensure_migration_backup(conn, dir, version, verifier)?;
    }

    while version < latest {
        let next = version + 1;
        let Some(step) = steps.get(version as usize) else {
            return Err(StoreError::Migration(format!(
                "no migration registered for schema version {next}"
            )));
        };
        match *step {
            Migration::Sql(sql) => {
                // Step + foreign key check + version stamp in a single transaction:
                // a violation or failing step leaves no change behind.
                let tx = conn.transaction()?;
                tx.execute_batch(sql)?;
                ensure_no_foreign_key_violations(&tx)?;
                tx.pragma_update(None, "user_version", next)?;
                tx.commit()?;
            }
            Migration::Rebuild(rebuild) => apply_rebuild(conn, rebuild, next)?,
        }
        version = next;
    }

    // Prune only once all steps have succeeded: a failed migration does not touch
    // old backups. A prune error does not roll the migration back (the backup was already written).
    if let Some(dir) = backups_dir
        && let Err(err) = prune_migration_backups(dir, MIGRATION_BACKUPS_KEPT)
    {
        eprintln!("booksmith: could not prune migration backups: {err}");
    }
    Ok(version)
}

/// Table-rebuild step (SQLite's "12-step" method).
///
/// `PRAGMA foreign_keys` has no effect inside an open transaction, so it is
/// turned off **before** the transaction (read back and verified) and restored
/// to `ON` on every exit path, including errors, violations and panics. The
/// function and the version stamp share one transaction: if it fails, the v(N-1) database stays as it was.
fn apply_rebuild(conn: &mut Connection, rebuild: RebuildFn, next: u32) -> Result<(), StoreError> {
    let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        conn.pragma_update(None, "foreign_keys", false)?;
        let state: i64 = conn.query_row("PRAGMA foreign_keys", [], |row| row.get(0))?;
        if state != 0 {
            return Err(StoreError::Migration(
                "could not turn foreign_keys off for a table rebuild (inside a transaction?)"
                    .to_owned(),
            ));
        }
        let tx = conn.transaction()?;
        rebuild(&tx)?;
        ensure_no_foreign_key_violations(&tx)?;
        tx.pragma_update(None, "user_version", next)?;
        tx.commit()?;
        Ok(())
    }));
    // Re-enable on every path (panics included); connection first, then the result.
    let restored = conn.pragma_update(None, "foreign_keys", true);
    match outcome {
        Err(panic) => std::panic::resume_unwind(panic),
        Ok(Err(err)) => Err(err),
        Ok(Ok(())) => restored.map_err(StoreError::from),
    }
}

/// `PRAGMA quick_check`: a result other than `ok` means a corrupt database.
fn quick_check(conn: &Connection) -> Result<(), StoreError> {
    let run = || -> Result<Vec<String>, rusqlite::Error> {
        let mut stmt = conn.prepare("PRAGMA quick_check")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        rows.collect()
    };
    match run() {
        Ok(results) => {
            let problems: Vec<String> = results.into_iter().filter(|row| row != "ok").collect();
            if problems.is_empty() {
                Ok(())
            } else {
                Err(StoreError::Corrupt(problems.join("; ")))
            }
        }
        Err(err) if is_corruption_error(&err) => Err(StoreError::Corrupt(err.to_string())),
        Err(err) => Err(StoreError::Sqlite(err)),
    }
}

pub(crate) fn is_corruption_error(err: &rusqlite::Error) -> bool {
    matches!(
        err,
        rusqlite::Error::SqliteFailure(inner, _)
            if inner.code == ErrorCode::DatabaseCorrupt || inner.code == ErrorCode::NotADatabase
    )
}

fn user_version(conn: &Connection) -> Result<u32, StoreError> {
    Ok(conn.query_row("PRAGMA user_version", [], |row| row.get(0))?)
}

/// Schema version of an open connection (`PRAGMA user_version`).
pub fn schema_version(conn: &Connection) -> Result<u32, StoreError> {
    user_version(conn)
}

/// Reads the file's schema version over a **read-only** connection; applies no
/// pragma and does not touch the file bytes (a database with a newer version
/// must not be modified; [`open`] may write `journal_mode`). Returns `None` if
/// the file is missing or unreadable: the decision is the caller's (a corrupt
/// file is reported by [`open`]).
pub fn peek_schema_version(path: &Path) -> Option<u32> {
    if !path.is_file() {
        return None;
    }
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
    user_version(&conn).ok()
}

/// Local-time `YYYYMMDD-HHMMSS` stamp (for backup and quarantine names).
pub fn local_stamp() -> Result<String, StoreError> {
    let conn = Connection::open_in_memory()?;
    Ok(conn.query_row(
        "SELECT strftime('%Y%m%d-%H%M%S', 'now', 'localtime')",
        [],
        |row| row.get(0),
    )?)
}

/// Backup file name: `booksmith-YYYYMMDD-HHMMSS.db`. The stamp sorts
/// lexicographically in time order; code that finds and prunes backups
/// does not touch files that do not match this pattern.
const BACKUP_PREFIX: &str = "booksmith-";
const BACKUP_SUFFIX: &str = ".db";
const BACKUP_TMP_SUFFIX: &str = ".tmp";

/// Pre-migration backup name: `booksmith-premigrate-v<N>-YYYYMMDD-HHMMSS.db`
/// (`N` = schema version the backup was taken at). The structure after the `booksmith-` prefix
/// does NOT match the [`backup_stamp`] pattern: the startup-backup list, its pruning
/// and restore-from-backup do not see these files (a separate class).
const MIGRATION_BACKUP_PREFIX: &str = "booksmith-premigrate-v";

fn migration_backup_name(from_version: u32, stamp: &str) -> String {
    format!("{MIGRATION_BACKUP_PREFIX}{from_version}-{stamp}{BACKUP_SUFFIX}")
}

/// `YYYYMMDD-HHMMSS` format.
fn is_stamp(stamp: &str) -> bool {
    let bytes = stamp.as_bytes();
    bytes.len() == 15
        && bytes.iter().enumerate().all(|(index, byte)| {
            if index == 8 {
                *byte == b'-'
            } else {
                byte.is_ascii_digit()
            }
        })
}

/// Returns the `YYYYMMDD-HHMMSS` stamp if the name matches (the `.db` extension is required).
pub(crate) fn backup_stamp(name: &str) -> Option<&str> {
    let stamp = name
        .strip_prefix(BACKUP_PREFIX)?
        .strip_suffix(BACKUP_SUFFIX)?;
    is_stamp(stamp).then_some(stamp)
}

/// (`N`, stamp) from a migration backup name; `None` if it does not match the pattern.
fn migration_backup_parts(name: &str) -> Option<(u32, &str)> {
    let rest = name
        .strip_prefix(MIGRATION_BACKUP_PREFIX)?
        .strip_suffix(BACKUP_SUFFIX)?;
    let (from, stamp) = rest.split_once('-')?;
    if from.is_empty() || !from.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    is_stamp(stamp).then_some((from.parse().ok()?, stamp))
}

/// Human-readable local time (`YYYY-MM-DD HH:MM:SS`) from a backup file name;
/// `None` if the name does not match the pattern. For telling the user "which backup".
pub fn backup_time_label(path: &Path) -> Option<String> {
    let name = path.file_name()?.to_str()?;
    let stamp = backup_stamp(name)?;
    Some(format!(
        "{}-{}-{} {}:{}:{}",
        &stamp[0..4],
        &stamp[4..6],
        &stamp[6..8],
        &stamp[9..11],
        &stamp[11..13],
        &stamp[13..15]
    ))
}

/// Returns the validly named backups in `dir` **oldest to newest**.
/// Empty list if the directory does not exist.
pub(crate) fn list_backups(dir: &Path) -> Result<Vec<PathBuf>, StoreError> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(err) => return Err(err.into()),
    };
    let mut backups = Vec::new();
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if backup_stamp(name).is_some() && entry.file_type()?.is_file() {
            backups.push(entry.path());
        }
    }
    backups.sort();
    Ok(backups)
}

/// Startup backup: [`write_backup`] under the `booksmith-YYYYMMDD-HHMMSS.db` name.
fn backup_database(conn: &Connection, backups_dir: &Path) -> Result<PathBuf, StoreError> {
    let stamp = local_stamp()?;
    write_backup(
        conn,
        backups_dir,
        &format!("{BACKUP_PREFIX}{stamp}{BACKUP_SUFFIX}"),
    )
}

/// Takes the backup with `VACUUM INTO` under the given name; returns the path. Writes to a
/// `.tmp` file first, then renames: a half-finished write never looks like a real
/// backup.
pub(crate) fn write_backup(
    conn: &Connection,
    backups_dir: &Path,
    name: &str,
) -> Result<PathBuf, StoreError> {
    std::fs::create_dir_all(backups_dir)?;
    let path = backups_dir.join(name);
    // An existing backup is not overwritten: a collision is an explicit error (the migration stops).
    if path.exists() {
        return Err(StoreError::Io(std::io::Error::new(
            std::io::ErrorKind::AlreadyExists,
            format!("backup {name} already exists"),
        )));
    }
    let tmp = backups_dir.join(format!("{name}{BACKUP_TMP_SUFFIX}"));
    // Our own `.tmp` file left over from an earlier crash; `VACUUM INTO` does not write to an
    // existing file.
    match std::fs::remove_file(&tmp) {
        Ok(()) => {}
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) => return Err(err.into()),
    }
    let tmp_str = tmp.to_string_lossy().into_owned();
    if let Err(err) = conn.execute("VACUUM INTO ?1", [tmp_str.as_str()]) {
        let _ = std::fs::remove_file(&tmp);
        return Err(err.into());
    }
    std::fs::rename(&tmp, &path)?;
    Ok(path)
}

/// Verifies the backup (together with the source database); on failure returns
/// [`StoreError::BackupVerification`] (no path in the message): the file is opened read-only,
/// `PRAGMA integrity_check` = `ok`, `user_version` = `from_version`, and the
/// `books`/`reading_progress`/`annotations` row counts must equal the source's.
pub(crate) fn verify_backup(
    source: &Connection,
    backup: &Path,
    from_version: u32,
) -> Result<(), StoreError> {
    let fail = |why: String| {
        StoreError::BackupVerification(format!("{}: {why}", crate::recovery::file_name_of(backup)))
    };
    let copy = Connection::open_with_flags(backup, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|err| fail(format!("cannot be opened ({err})")))?;
    let integrity: String = copy
        .query_row("PRAGMA integrity_check", [], |row| row.get(0))
        .map_err(|err| fail(format!("integrity_check failed ({err})")))?;
    if integrity != "ok" {
        return Err(fail("integrity_check is not ok".to_owned()));
    }
    let found = user_version(&copy).map_err(|err| fail(format!("no user_version ({err})")))?;
    if found != from_version {
        return Err(fail(format!(
            "schema version is {found}, expected {from_version}"
        )));
    }
    for table in ["books", "reading_progress", "annotations"] {
        let sql = format!("SELECT COUNT(*) FROM {table}");
        let want: i64 = source.query_row(&sql, [], |row| row.get(0))?;
        let got: i64 = copy
            .query_row(&sql, [], |row| row.get(0))
            .map_err(|err| fail(format!("{table} unreadable ({err})")))?;
        if want != got {
            return Err(fail(format!("{table} has {got} rows, source has {want}")));
        }
    }
    Ok(())
}

/// Logical content digest: schema text + `books`/`reading_progress`/`annotations`
/// rows in primary-key order (VACUUM may change rowid; key order
/// is stable). For comparing two databases within the same process; not stored.
fn logical_digest(conn: &Connection) -> Result<u64, StoreError> {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    user_version(conn)?.hash(&mut hasher);
    for sql in [
        "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name",
        "SELECT * FROM books ORDER BY id",
        "SELECT * FROM reading_progress ORDER BY book_id",
        "SELECT * FROM annotations ORDER BY id",
    ] {
        let mut stmt = conn.prepare(sql)?;
        let columns = stmt.column_count();
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            for index in 0..columns {
                format!("{:?}", row.get::<_, rusqlite::types::Value>(index)?).hash(&mut hasher);
            }
        }
    }
    Ok(hasher.finish())
}

/// Secures the pre-migration backup. If the newest backup of the same source version
/// verifies AND its content equals the source, it is reused (a migration that fails on
/// every startup must not accumulate full copies); otherwise a new backup is written,
/// verified, and if verification fails it is deleted and an error returned before the migration starts AT ALL.
fn ensure_migration_backup(
    conn: &Connection,
    dir: &Path,
    from_version: u32,
    verifier: BackupVerifier,
) -> Result<PathBuf, StoreError> {
    let newest_same_version = list_migration_backups(dir)?.into_iter().rev().find(|path| {
        path.file_name()
            .and_then(|name| name.to_str())
            .and_then(migration_backup_parts)
            .is_some_and(|(from, _)| from == from_version)
    });
    if let Some(candidate) = newest_same_version
        && verifier(conn, &candidate, from_version).is_ok()
        && let Ok(copy) = Connection::open_with_flags(&candidate, OpenFlags::SQLITE_OPEN_READ_ONLY)
        && let (Ok(have), Ok(want)) = (logical_digest(&copy), logical_digest(conn))
        && have == want
    {
        return Ok(candidate);
    }
    let stamp = local_stamp()?;
    let path = write_backup(conn, dir, &migration_backup_name(from_version, &stamp))?;
    if let Err(err) = verifier(conn, &path, from_version) {
        let _ = std::fs::remove_file(&path);
        return Err(err);
    }
    Ok(path)
}

/// Startup backup: takes **at most one** backup per day,
/// then keeps only the newest `keep` backups matching its own name pattern.
///
/// If a backup already exists for today (local time) it is skipped and `Ok(None)` is returned; if a new backup
/// was taken its path is returned. Skipped if the schema version is 0 (no data
/// to back up). Pruning runs even when no backup is taken. The caller logs the error and
/// keeps opening the app: a backup failure does not block startup.
pub fn backup_on_start(
    conn: &Connection,
    dir: &Path,
    keep: usize,
) -> Result<Option<PathBuf>, StoreError> {
    if user_version(conn)? == 0 {
        return Ok(None);
    }
    std::fs::create_dir_all(dir)?;
    let today: String =
        conn.query_row("SELECT strftime('%Y%m%d', 'now', 'localtime')", [], |row| {
            row.get(0)
        })?;
    let day_prefix = format!("{BACKUP_PREFIX}{today}-");
    let has_today = list_backups(dir)?.iter().any(|path| {
        path.file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.starts_with(&day_prefix))
    });
    let created = if has_today {
        None
    } else {
        Some(backup_database(conn, dir)?)
    };
    prune_backups(dir, keep.max(1))?;
    Ok(created)
}

/// Keeps the newest `keep` backups; deletes older ones and our own `.tmp`
/// files left over from crashes. Does not touch files that do not match the name pattern.
fn prune_backups(dir: &Path, keep: usize) -> Result<(), StoreError> {
    let backups = list_backups(dir)?;
    let excess = backups.len().saturating_sub(keep);
    for old in &backups[..excess] {
        // A single backup failing to delete does not block startup or the other deletions;
        // the next startup retries.
        if let Err(err) = std::fs::remove_file(old) {
            eprintln!(
                "booksmith: could not remove old backup {}: {err}",
                crate::recovery::file_name_of(old)
            );
        }
    }
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let is_own_tmp = name
            .strip_suffix(BACKUP_TMP_SUFFIX)
            .is_some_and(|base| backup_stamp(base).is_some());
        if is_own_tmp && let Err(err) = std::fs::remove_file(entry.path()) {
            eprintln!("booksmith: could not remove stale {name}: {err}");
        }
    }
    Ok(())
}

/// Returns the migration backups in `dir` **oldest to newest** (stamp, version).
fn list_migration_backups(dir: &Path) -> Result<Vec<PathBuf>, StoreError> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(err) => return Err(err.into()),
    };
    let mut found = Vec::new();
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if let Some((from, stamp)) = migration_backup_parts(name)
            && entry.file_type()?.is_file()
        {
            found.push((stamp.to_owned(), from, entry.path()));
        }
    }
    found.sort();
    Ok(found.into_iter().map(|(_, _, path)| path).collect())
}

/// A single row of the backup list. **Carries no path**: the UI gets only the file name,
/// size, local date derived from the name stamp, and the class.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BackupFile {
    pub name: String,
    pub size_bytes: u64,
    /// `YYYY-MM-DDTHH:MM:SS` (local, no time zone suffix).
    pub created_at: String,
    /// `daily`, `premigrate` or `prerestore` (safety backup taken before a restore).
    pub kind: String,
}

/// Converts the stamp (`YYYYMMDD-HHMMSS`) to a readable ISO-like format.
fn stamp_to_iso(stamp: &str) -> String {
    format!(
        "{}-{}-{}T{}:{}:{}",
        &stamp[0..4],
        &stamp[4..6],
        &stamp[6..8],
        &stamp[9..11],
        &stamp[11..13],
        &stamp[13..15]
    )
}

/// Returns the automatic backups in `dir` (**daily**, **pre-migration** and **pre-restore**) from newest
/// to oldest; there is no path field. Empty list if the directory does not exist. Only regular
/// files matching the strict name pattern of the three classes are counted; `.tmp` and foreign files
/// are left out of the list.
pub fn list_backup_files(dir: &Path) -> Result<Vec<BackupFile>, StoreError> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(err) => return Err(err.into()),
    };
    let mut files = Vec::new();
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let (kind, stamp) = if let Some(stamp) = backup_stamp(name) {
            ("daily", stamp)
        } else if let Some((_, stamp)) = migration_backup_parts(name) {
            ("premigrate", stamp)
        } else if let Some(stamp) = crate::restore::prerestore_stamp(name) {
            ("prerestore", stamp)
        } else {
            continue;
        };
        let metadata = match entry.metadata() {
            Ok(metadata) => metadata,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
            Err(err) => return Err(err.into()),
        };
        if !metadata.is_file() {
            continue;
        }
        files.push(BackupFile {
            name: name.to_owned(),
            size_bytes: metadata.len(),
            created_at: stamp_to_iso(stamp),
            kind: kind.to_owned(),
        });
    }
    // Newest first; for equal stamps, name in lexicographic order (deterministic).
    files.sort_by(|left, right| {
        right
            .created_at
            .cmp(&left.created_at)
            .then_with(|| left.name.cmp(&right.name))
    });
    Ok(files)
}

/// Migration backups: the newest `keep` backups **and** the newest backup of every source version
/// are kept (the v1 backup, the way back to the Phase A exe, is not pruned by the
/// backups of later migrations); the rest and our own `.tmp` files left over from crashes
/// are deleted. If the directory does not exist there is nothing to do (not an error). Does not touch startup
/// backups or foreign files.
fn prune_migration_backups(dir: &Path, keep: usize) -> Result<(), StoreError> {
    let backups = list_migration_backups(dir)?;
    let mut protected: std::collections::HashSet<&PathBuf> = backups
        .iter()
        .skip(backups.len().saturating_sub(keep.max(1)))
        .collect();
    // `backups` is sorted oldest to newest: a later entry of the same version overrides the earlier one.
    let mut newest_per_version: std::collections::HashMap<u32, &PathBuf> =
        std::collections::HashMap::new();
    for path in &backups {
        let from = path
            .file_name()
            .and_then(|name| name.to_str())
            .and_then(migration_backup_parts)
            .map(|(from, _)| from);
        if let Some(from) = from {
            newest_per_version.insert(from, path);
        }
    }
    protected.extend(newest_per_version.values().copied());
    for old in backups.iter().filter(|path| !protected.contains(path)) {
        if let Err(err) = std::fs::remove_file(old) {
            eprintln!(
                "booksmith: could not remove old migration backup {}: {err}",
                crate::recovery::file_name_of(old)
            );
        }
    }
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(err.into()),
    };
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let is_own_tmp = name
            .strip_suffix(BACKUP_TMP_SUFFIX)
            .is_some_and(|base| migration_backup_parts(base).is_some());
        if is_own_tmp && let Err(err) = std::fs::remove_file(entry.path()) {
            eprintln!("booksmith: could not remove stale {name}: {err}");
        }
    }
    Ok(())
}

/// Post-migration violation scan (foreign_keys=ON alone is not enough).
fn ensure_no_foreign_key_violations(conn: &Connection) -> Result<(), StoreError> {
    let mut stmt = conn.prepare("PRAGMA foreign_key_check")?;
    let mut rows = stmt.query([])?;
    if let Some(row) = rows.next()? {
        let table: String = row.get(0)?;
        return Err(StoreError::Migration(format!(
            "foreign key violation in table {table} after migration"
        )));
    }
    Ok(())
}

/// Migration steps to apply; index 0 = 0 → 1, index 1 = 1 → 2,
/// ... index 6 = 6 → 7.
const MIGRATIONS: &[Migration] = &[
    Migration::Sql(MIGRATION_1),
    Migration::Rebuild(migration_2_rebuild),
    Migration::Sql(MIGRATION_3),
    Migration::Sql(MIGRATION_4),
    Migration::Sql(MIGRATION_5),
    Migration::Sql(MIGRATION_6),
    Migration::Sql(MIGRATION_7),
];

/// Schema v1 (column lists exactly as designed; only the tables in scope).
///
/// `annotations_fts` is a standalone (non-external-content) FTS5 table:
/// because the `books`/`annotations` key is TEXT, the implicit `rowid` may
/// change on VACUUM; joins are done by `id` and only folded text
/// is kept in the index. `tags_f` is defined now per the design DDL and written
/// empty: columns cannot be added to an FTS5 table later (the table must be rebuilt),
/// so the designed shape is followed now; it is filled once tags
/// (`annotation_tags`) arrive.
const MIGRATION_1: &str = "
CREATE TABLE books (
  id TEXT PRIMARY KEY,
  file_path TEXT NOT NULL,
  path_key TEXT NOT NULL,
  file_name TEXT NOT NULL,
  format TEXT NOT NULL CHECK (format IN ('pdf','epub','cbz','cbr','cbt','cb7','image','text')),
  file_size INTEGER NOT NULL,
  content_hash TEXT,
  quick_hash TEXT NOT NULL,
  title TEXT NOT NULL,
  author TEXT,
  series TEXT,
  volume TEXT,
  language TEXT,
  publisher TEXT,
  published_at TEXT,
  description TEXT,
  cover_path TEXT,
  cover_kind TEXT NOT NULL DEFAULT 'none' CHECK (cover_kind IN ('none','embedded','rendered','generated','user')),
  metadata_json TEXT NOT NULL DEFAULT '{}',
  sort_title TEXT NOT NULL,
  sort_author TEXT,
  added_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_opened_at TEXT,
  file_mtime INTEGER,
  file_id TEXT,
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','missing','corrupt','unsupported')),
  origin TEXT NOT NULL DEFAULT 'library' CHECK (origin IN ('library','opened')),
  status_detail TEXT
);
CREATE UNIQUE INDEX idx_books_path_key ON books(path_key);
CREATE INDEX idx_books_hash ON books(content_hash);
CREATE INDEX idx_books_quick_hash ON books(quick_hash);
CREATE INDEX idx_books_sort_title ON books(sort_title);
CREATE INDEX idx_books_sort_author ON books(sort_author);
CREATE INDEX idx_books_last_opened ON books(last_opened_at DESC);

CREATE TABLE reading_progress (
  book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  locator_json TEXT NOT NULL,
  anchored_hash TEXT NOT NULL,
  percent REAL NOT NULL DEFAULT 0,
  page_label TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE annotations (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('highlight','region','bookmark','page_note')),
  locator_json TEXT NOT NULL,
  anchored_hash TEXT NOT NULL,
  quote TEXT,
  note TEXT,
  color TEXT,
  style TEXT,
  anchor_state TEXT NOT NULL DEFAULT 'ok' CHECK (anchor_state IN ('ok','repaired','orphaned')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX idx_annotations_book ON annotations(book_id, created_at) WHERE deleted_at IS NULL;
CREATE INDEX idx_annotations_updated ON annotations(updated_at);
CREATE INDEX idx_annotations_state ON annotations(anchor_state) WHERE anchor_state <> 'ok';
CREATE INDEX idx_annotations_deleted ON annotations(deleted_at) WHERE deleted_at IS NOT NULL;

CREATE VIRTUAL TABLE annotations_fts USING fts5(
  id UNINDEXED,
  book_id UNINDEXED,
  quote_f,
  note_f,
  tags_f,
  tokenize='unicode61 remove_diacritics 0'
);
";

/// v1 → v2: `books.status` CHECK gains `removed` and
/// `changed`, new nullable `books.removed_from_status`, and `ON DELETE CASCADE`
/// is removed from the book keys of `reading_progress` and `annotations`.
///
/// SQLite cannot alter a `CHECK`/foreign key in place: each affected table
/// is built as `*_v2`, rows are copied by column name (`ORDER BY rowid`:
/// order is preserved), the old one is dropped, `*_v2` is renamed to the real name, and all
/// indexes are **re-created** (dropping the table takes its indexes with it).
/// `annotations_fts` carries no foreign key; it is left alone. The caller
/// (`apply_rebuild`) opened the transaction with `foreign_keys=OFF`: if it were on,
/// `DROP TABLE books` would silently delete the children.
const MIGRATION_2_REBUILD: &str = "
CREATE TABLE books_v2 (
  id TEXT PRIMARY KEY,
  file_path TEXT NOT NULL,
  path_key TEXT NOT NULL,
  file_name TEXT NOT NULL,
  format TEXT NOT NULL CHECK (format IN ('pdf','epub','cbz','cbr','cbt','cb7','image','text')),
  file_size INTEGER NOT NULL,
  content_hash TEXT,
  quick_hash TEXT NOT NULL,
  title TEXT NOT NULL,
  author TEXT,
  series TEXT,
  volume TEXT,
  language TEXT,
  publisher TEXT,
  published_at TEXT,
  description TEXT,
  cover_path TEXT,
  cover_kind TEXT NOT NULL DEFAULT 'none' CHECK (cover_kind IN ('none','embedded','rendered','generated','user')),
  metadata_json TEXT NOT NULL DEFAULT '{}',
  sort_title TEXT NOT NULL,
  sort_author TEXT,
  added_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_opened_at TEXT,
  file_mtime INTEGER,
  file_id TEXT,
  status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','missing','corrupt','unsupported','removed','changed')),
  removed_from_status TEXT,
  origin TEXT NOT NULL DEFAULT 'library' CHECK (origin IN ('library','opened')),
  status_detail TEXT
);
INSERT INTO books_v2 (
  id, file_path, path_key, file_name, format, file_size, content_hash, quick_hash,
  title, author, series, volume, language, publisher, published_at, description,
  cover_path, cover_kind, metadata_json, sort_title, sort_author, added_at,
  updated_at, last_opened_at, file_mtime, file_id, status, origin, status_detail
) SELECT
  id, file_path, path_key, file_name, format, file_size, content_hash, quick_hash,
  title, author, series, volume, language, publisher, published_at, description,
  cover_path, cover_kind, metadata_json, sort_title, sort_author, added_at,
  updated_at, last_opened_at, file_mtime, file_id, status, origin, status_detail
FROM books ORDER BY rowid;

CREATE TABLE reading_progress_v2 (
  book_id TEXT PRIMARY KEY REFERENCES books(id),
  locator_json TEXT NOT NULL,
  anchored_hash TEXT NOT NULL,
  percent REAL NOT NULL DEFAULT 0,
  page_label TEXT,
  updated_at TEXT NOT NULL
);
INSERT INTO reading_progress_v2 (
  book_id, locator_json, anchored_hash, percent, page_label, updated_at
) SELECT
  book_id, locator_json, anchored_hash, percent, page_label, updated_at
FROM reading_progress ORDER BY rowid;

CREATE TABLE annotations_v2 (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(id),
  kind TEXT NOT NULL CHECK (kind IN ('highlight','region','bookmark','page_note')),
  locator_json TEXT NOT NULL,
  anchored_hash TEXT NOT NULL,
  quote TEXT,
  note TEXT,
  color TEXT,
  style TEXT,
  anchor_state TEXT NOT NULL DEFAULT 'ok' CHECK (anchor_state IN ('ok','repaired','orphaned')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
INSERT INTO annotations_v2 (
  id, book_id, kind, locator_json, anchored_hash, quote, note, color, style,
  anchor_state, created_at, updated_at, deleted_at
) SELECT
  id, book_id, kind, locator_json, anchored_hash, quote, note, color, style,
  anchor_state, created_at, updated_at, deleted_at
FROM annotations ORDER BY rowid;

DROP TABLE annotations;
DROP TABLE reading_progress;
DROP TABLE books;
ALTER TABLE books_v2 RENAME TO books;
ALTER TABLE reading_progress_v2 RENAME TO reading_progress;
ALTER TABLE annotations_v2 RENAME TO annotations;

CREATE UNIQUE INDEX idx_books_path_key ON books(path_key);
CREATE INDEX idx_books_hash ON books(content_hash);
CREATE INDEX idx_books_quick_hash ON books(quick_hash);
CREATE INDEX idx_books_sort_title ON books(sort_title);
CREATE INDEX idx_books_sort_author ON books(sort_author);
CREATE INDEX idx_books_last_opened ON books(last_opened_at DESC);
CREATE INDEX idx_annotations_book ON annotations(book_id, created_at) WHERE deleted_at IS NULL;
CREATE INDEX idx_annotations_updated ON annotations(updated_at);
CREATE INDEX idx_annotations_state ON annotations(anchor_state) WHERE anchor_state <> 'ok';
CREATE INDEX idx_annotations_deleted ON annotations(deleted_at) WHERE deleted_at IS NOT NULL;
";

fn migration_2_rebuild(conn: &Connection) -> Result<(), StoreError> {
    conn.execute_batch(MIGRATION_2_REBUILD)?;
    Ok(())
}

/// v2 → v3: shelf/menu screens and per-book preferences.
///
/// Column names are taken from the schema design. The names `active_seconds`,
/// `start_page`/`end_page`, `value` and `page_theme` from the task list are not in the design;
/// their counterparts are documented in the [`crate::sessions`], [`crate::settings`] and [`crate::prefs`]
/// modules. Three columns outside the design were added to `book_preferences` for the reader
/// (`view_mode`, `zoom`, `fit`; command layer, before v3
/// shipped): per-book view mode, zoom and fit. The existing `books`, `reading_progress`, `annotations` and
/// `annotations_fts` tables are left alone.
///
/// `book_shelves`, `reading_sessions` and `book_preferences` are cleaned up by
/// CASCADE when a book is deleted. "Remove" in the app is a soft delete
/// (`status='removed'`), so shelf membership and preferences are kept on removal.
const MIGRATION_3: &str = "
CREATE TABLE shelves (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('manual','smart','system')),
  rule_json TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE book_shelves (
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  shelf_id TEXT NOT NULL REFERENCES shelves(id) ON DELETE CASCADE,
  added_at TEXT NOT NULL,
  PRIMARY KEY (book_id, shelf_id)
);
CREATE INDEX idx_book_shelves_shelf ON book_shelves(shelf_id);

CREATE TABLE reading_sessions (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  duration_seconds INTEGER NOT NULL DEFAULT 0,
  pages_read INTEGER NOT NULL DEFAULT 0,
  end_locator_json TEXT
);
CREATE INDEX idx_sessions_book ON reading_sessions(book_id, started_at);
CREATE INDEX idx_sessions_started ON reading_sessions(started_at);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE book_preferences (
  book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  reading_theme_id TEXT,
  font_scale REAL,
  line_height REAL,
  margins_json TEXT,
  reading_mode TEXT,
  view_mode TEXT,
  zoom REAL,
  fit TEXT,
  updated_at TEXT NOT NULL
);
";

/// Schema v4: the Apprentice ledger (`mem_*`), provider profiles/chat
/// (`ai_*`) and `reading_progress.furthest_*`. Existing v3 tables
/// and rows are preserved; the new tables follow the designed
/// column names. The file-mirror state `mem_pages.sync_state` is one of six
/// values; FTS is filled with `fold()` on every write.
const MIGRATION_4: &str = "
CREATE TABLE ai_profiles (
  id TEXT PRIMARY KEY, name TEXT NOT NULL,
  family TEXT NOT NULL CHECK (family IN ('openai_compat','anthropic','gemini','ollama')),
  base_url TEXT NOT NULL, model TEXT NOT NULL, embed_model TEXT,
  locality TEXT NOT NULL CHECK (locality IN ('local','lan','cloud')),
  timeout_s INTEGER NOT NULL DEFAULT 30,
  price_in REAL, price_out REAL,
  capabilities_json TEXT NOT NULL DEFAULT '{}', probed_at TEXT,
  secret_target TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT
);

CREATE TABLE ai_conversations (
  id TEXT PRIMARY KEY, book_id TEXT REFERENCES books(id) ON DELETE CASCADE,
  title TEXT, profile_id TEXT REFERENCES ai_profiles(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
CREATE TABLE ai_messages (
  id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content_md TEXT, citations_json TEXT, sent_text TEXT, produced_by_json TEXT,
  usage_in INTEGER, usage_out INTEGER, status TEXT, created_at TEXT NOT NULL);
CREATE INDEX idx_ai_messages_conversation ON ai_messages(conversation_id, created_at);
CREATE TABLE ai_request_log (
  id TEXT PRIMARY KEY, ts TEXT NOT NULL, profile_id TEXT, host TEXT NOT NULL, purpose TEXT NOT NULL,
  bytes_out INTEGER, tokens_in INTEGER, tokens_out INTEGER, status TEXT, error_class TEXT, payload_hash TEXT);
CREATE INDEX idx_ai_request_log_ts ON ai_request_log(ts);

CREATE TABLE mem_pages (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('book','concept','thread','journal','profile')),
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  body_md TEXT NOT NULL,
  abstract TEXT,
  book_id TEXT REFERENCES books(id) ON DELETE SET NULL,
  rev INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  subkind TEXT,
  rel_path TEXT UNIQUE,
  file_hash TEXT,
  file_mtime_ns INTEGER,
  sync_state TEXT NOT NULL DEFAULT 'in_sync'
    CHECK (sync_state IN ('in_sync','db_ahead','file_ahead','conflict','invalid','file_missing'))
);
CREATE INDEX idx_mem_pages_kind ON mem_pages(kind, updated_at DESC);
CREATE INDEX idx_mem_pages_book ON mem_pages(book_id);

CREATE TABLE mem_lines (
  page_id TEXT NOT NULL REFERENCES mem_pages(id) ON DELETE CASCADE,
  line_id TEXT NOT NULL,
  ord INTEGER NOT NULL,
  author TEXT NOT NULL CHECK (author IN ('user','apprentice','stat')),
  user_edited INTEGER NOT NULL DEFAULT 0,
  text_hash TEXT NOT NULL,
  PRIMARY KEY (page_id, line_id));
CREATE INDEX idx_mem_lines_page_ord ON mem_lines(page_id, ord);

CREATE TABLE mem_revisions (
  id TEXT PRIMARY KEY,
  page_id TEXT NOT NULL REFERENCES mem_pages(id) ON DELETE CASCADE,
  rev INTEGER NOT NULL,
  body_md TEXT NOT NULL,
  author TEXT NOT NULL CHECK (author IN ('user','apprentice','system')),
  proposal_id TEXT,
  produced_by_json TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(page_id, rev));

CREATE TABLE mem_citations (
  id TEXT PRIMARY KEY,
  page_id TEXT NOT NULL REFERENCES mem_pages(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('book','annotation','stat','user')),
  book_id TEXT REFERENCES books(id) ON DELETE SET NULL,
  annotation_id TEXT,
  locator_json TEXT, quote TEXT, quote_hash TEXT, anchored_hash TEXT,
  reveals_ord INTEGER,
  verified INTEGER NOT NULL DEFAULT 0,
  UNIQUE(page_id, key));
CREATE INDEX idx_mem_citations_page ON mem_citations(page_id);

CREATE TABLE mem_links (
  src_page TEXT NOT NULL,
  dst_page TEXT NOT NULL,
  kind TEXT NOT NULL,
  PRIMARY KEY (src_page, dst_page, kind));
CREATE INDEX idx_mem_links_dst ON mem_links(dst_page, src_page);

CREATE TABLE mem_proposals (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  page_id TEXT,
  base_rev INTEGER,
  ops_json TEXT NOT NULL,
  diff_md TEXT,
  manifest_json TEXT NOT NULL,
  produced_by_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','accepted','rejected','expired','stale')),
  created_at TEXT NOT NULL,
  decided_at TEXT);
CREATE INDEX idx_mem_proposals_status ON mem_proposals(status, created_at);

CREATE TABLE mem_suppress (
  key_hash TEXT PRIMARY KEY,
  reason TEXT CHECK (reason IN ('rejected','forgotten')),
  until TEXT);

CREATE VIRTUAL TABLE mem_pages_fts USING fts5(
  id UNINDEXED,
  title_f,
  body_f,
  tokenize='unicode61 remove_diacritics 0'
);

ALTER TABLE reading_progress ADD COLUMN furthest_locator_json TEXT;
ALTER TABLE reading_progress ADD COLUMN furthest_ord INTEGER;
";

/// Schema v5 (Return): three nullable columns on `reading_progress`. No new table;
/// `ADD COLUMN` keeps rows as they are (all three are NULL on old rows).
///
/// - `resume_snippet`: the sentence you left off at (≤ 160 characters; the limit is enforced in Rust), local
///   only, not part of the export, `upsert_progress` NULLs it when the position changes,
///   deleted when the book is removed (`books::remove`).
/// - `next_note` / `next_note_at`: the single line the user left for "later" (≤ 200).
const MIGRATION_5: &str = "
ALTER TABLE reading_progress ADD COLUMN resume_snippet TEXT;
ALTER TABLE reading_progress ADD COLUMN next_note TEXT;
ALTER TABLE reading_progress ADD COLUMN next_note_at TEXT;
";

/// Schema v6 (portable room): book folders added by the user. Only a new table;
/// existing rows are untouched. `path` is as-is for display, `path_key` is for identity
/// (the same normalized spelling as `books.path_key`; UNIQUE: the same folder cannot be added twice).
/// Removing a folder deletes only this row; books, notes and progress remain. Book-folder
/// membership is derived from the path prefix (`roots::count_books_under`); no column is added to `books`.
const MIGRATION_6: &str = "
CREATE TABLE library_roots (
  id TEXT PRIMARY KEY,
  path TEXT NOT NULL,
  path_key TEXT NOT NULL UNIQUE,
  added_at TEXT NOT NULL,
  last_scan_at TEXT
);
";

/// Schema v7 (series inference): `books.series_off`: the user said "remove from series" (1) or did not (0).
/// The series itself is never stored, it is derived from file name/title (`booksmith_core::series`); the only thing persisted
/// is the user's manual correction: name `books.series`, volume `books.volume` (both already existed) and this flag.
/// `ADD COLUMN` keeps rows as they are (all 0 = automatic).
const MIGRATION_7: &str = "
ALTER TABLE books ADD COLUMN series_off INTEGER NOT NULL DEFAULT 0 CHECK (series_off IN (0, 1));
";

#[cfg(test)]
/// Feeds test databases in the v1/v2/v3 schema: `upsert_progress` knows the v5 schema
/// (resume_snippet) and does not work on the old schema; so raw inserts are used.
fn seed_old_progress(
    conn: &Connection,
    book: &str,
    locator_json: &str,
    percent: f64,
    label: &str,
    stamp: &str,
) {
    conn.execute(
        "INSERT INTO reading_progress (
            book_id, locator_json, anchored_hash, percent, page_label, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        rusqlite::params![
            book,
            locator_json,
            format!("quick-{book}"),
            percent,
            label,
            stamp
        ],
    )
    .expect("seed progress");
    conn.execute(
        "UPDATE books SET last_opened_at = ?2 WHERE id = ?1",
        rusqlite::params![book, stamp],
    )
    .expect("seed last_opened_at");
}

/// v3 → v4 migration tests; backup and single transaction share a common harness.
#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Seek, SeekFrom, Write};

    fn temp_db() -> (tempfile::TempDir, std::path::PathBuf) {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("booksmith.db");
        (dir, path)
    }

    fn migrated() -> (tempfile::TempDir, Connection) {
        let (dir, path) = temp_db();
        let mut conn = open(&path).expect("open");
        assert_eq!(migrate(&mut conn, None).expect("migrate"), 7);
        (dir, conn)
    }

    /// A connection migrated only up to v1 (for the v1 → v2 paths).
    fn migrated_to_v1() -> (tempfile::TempDir, Connection) {
        let (dir, path) = temp_db();
        let mut conn = open(&path).expect("open");
        assert_eq!(
            migrate_with(&mut conn, None, &[Migration::Sql(MIGRATION_1)]).expect("migrate v1"),
            1
        );
        (dir, conn)
    }

    fn version(conn: &Connection) -> u32 {
        user_version(conn).expect("user_version")
    }

    fn columns(conn: &Connection, table: &str) -> Vec<String> {
        let mut stmt = conn
            .prepare(&format!("PRAGMA table_info({table})"))
            .expect("prepare table_info");
        stmt.query_map([], |row| row.get::<_, String>(1))
            .expect("query table_info")
            .collect::<Result<Vec<_>, _>>()
            .expect("collect columns")
    }

    #[test]
    fn open_applies_the_pragmas_from_the_spec() {
        let (_dir, path) = temp_db();
        let conn = open(&path).expect("open");

        let journal_mode: String = conn
            .query_row("PRAGMA journal_mode", [], |row| row.get(0))
            .expect("journal_mode");
        let foreign_keys: i64 = conn
            .query_row("PRAGMA foreign_keys", [], |row| row.get(0))
            .expect("foreign_keys");
        let synchronous: i64 = conn
            .query_row("PRAGMA synchronous", [], |row| row.get(0))
            .expect("synchronous");
        let busy_timeout: i64 = conn
            .query_row("PRAGMA busy_timeout", [], |row| row.get(0))
            .expect("busy_timeout");

        assert_eq!(journal_mode, "wal");
        assert_eq!(foreign_keys, 1);
        assert_eq!(synchronous, 2, "synchronous=FULL");
        assert_eq!(busy_timeout, 5000);
    }

    #[test]
    fn open_does_not_create_missing_directories() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("missing").join("booksmith.db");
        assert!(open(&path).is_err(), "open must not create parent dirs");
        assert!(!path.parent().expect("parent").exists());
    }

    #[test]
    fn open_rejects_a_corrupted_database() {
        let (_dir, path) = temp_db();
        {
            let mut conn = open(&path).expect("open");
            migrate(&mut conn, None).expect("migrate");
            conn.execute(
                "INSERT INTO books (
                    id, file_path, path_key, file_name, format, file_size, quick_hash,
                    title, sort_title, added_at, updated_at
                 ) VALUES ('b1', 'C:/books/b1.pdf', 'c:/books/b1.pdf', 'b1.pdf', 'pdf',
                           1024, 'quick-b1', 'Book', 'book', '2026-10-29T10:00:00Z',
                           '2026-10-29T10:00:00Z')",
                [],
            )
            .expect("insert book");
            conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
                .expect("checkpoint");
        }
        // Corrupt the sqlite_schema b-tree page header (page 1, offset 100).
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .expect("open file for corruption");
        file.seek(SeekFrom::Start(100)).expect("seek");
        file.write_all(&[0xFF]).expect("corrupt schema page");
        file.sync_all().expect("sync");
        drop(file);

        match open(&path) {
            Err(err @ StoreError::Corrupt(_)) => {
                let message = err.to_string();
                assert!(message.contains("corrupt"), "unexpected message: {message}");
            }
            other => panic!("expected Corrupt error, got {other:?}"),
        }
    }

    #[test]
    fn migrate_creates_schema_v3() {
        let (_dir, conn) = migrated();

        assert_eq!(version(&conn), 7);
        for table in [
            "books",
            "reading_progress",
            "annotations",
            "annotations_fts",
            "shelves",
            "book_shelves",
            "reading_sessions",
            "settings",
            "book_preferences",
            "mem_pages",
            "mem_lines",
            "mem_revisions",
            "mem_citations",
            "mem_links",
            "mem_proposals",
            "mem_suppress",
            "mem_pages_fts",
            "ai_profiles",
            "ai_conversations",
            "ai_messages",
            "ai_request_log",
        ] {
            let count: u32 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE name = ?1",
                    [table],
                    |row| row.get(0),
                )
                .expect("sqlite_master count");
            assert_eq!(count, 1, "table {table} missing");
        }
        let leftover: u32 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE name = 'schema_version'",
                [],
                |row| row.get(0),
            )
            .expect("sqlite_master count");
        assert_eq!(leftover, 0, "schema_version table must not exist");
    }

    #[test]
    fn migrate_columns_match_the_spec() {
        let (_dir, conn) = migrated();

        assert_eq!(
            columns(&conn, "books"),
            vec![
                "id",
                "file_path",
                "path_key",
                "file_name",
                "format",
                "file_size",
                "content_hash",
                "quick_hash",
                "title",
                "author",
                "series",
                "volume",
                "language",
                "publisher",
                "published_at",
                "description",
                "cover_path",
                "cover_kind",
                "metadata_json",
                "sort_title",
                "sort_author",
                "added_at",
                "updated_at",
                "last_opened_at",
                "file_mtime",
                "file_id",
                "status",
                "removed_from_status",
                "origin",
                "status_detail",
                "series_off",
            ]
        );
        assert_eq!(
            columns(&conn, "reading_progress"),
            vec![
                "book_id",
                "locator_json",
                "anchored_hash",
                "percent",
                "page_label",
                "updated_at",
                "furthest_locator_json",
                "furthest_ord",
                "resume_snippet",
                "next_note",
                "next_note_at",
            ]
        );
        assert_eq!(
            columns(&conn, "annotations"),
            vec![
                "id",
                "book_id",
                "kind",
                "locator_json",
                "anchored_hash",
                "quote",
                "note",
                "color",
                "style",
                "anchor_state",
                "created_at",
                "updated_at",
                "deleted_at",
            ]
        );
        assert_eq!(
            &columns(&conn, "annotations_fts")[..5],
            ["id", "book_id", "quote_f", "note_f", "tags_f"]
        );
        assert_eq!(
            columns(&conn, "shelves"),
            vec![
                "id",
                "name",
                "kind",
                "rule_json",
                "sort_order",
                "created_at",
            ]
        );
        assert_eq!(
            columns(&conn, "book_shelves"),
            vec!["book_id", "shelf_id", "added_at"]
        );
        assert_eq!(
            columns(&conn, "reading_sessions"),
            vec![
                "id",
                "book_id",
                "started_at",
                "ended_at",
                "duration_seconds",
                "pages_read",
                "end_locator_json",
            ]
        );
        assert_eq!(
            columns(&conn, "settings"),
            vec!["key", "value_json", "updated_at"]
        );
        assert_eq!(
            columns(&conn, "book_preferences"),
            vec![
                "book_id",
                "reading_theme_id",
                "font_scale",
                "line_height",
                "margins_json",
                "reading_mode",
                "view_mode",
                "zoom",
                "fit",
                "updated_at",
            ]
        );
    }

    #[test]
    fn migrate_is_idempotent() {
        let (_dir, mut conn) = migrated();
        assert_eq!(migrate(&mut conn, None).expect("second migrate"), 7);
        assert_eq!(version(&conn), 7);
    }

    #[test]
    fn migrate_rejects_an_unknown_newer_version() {
        let (_dir, mut conn) = migrated();
        conn.pragma_update(None, "user_version", 999)
            .expect("bump version");

        match migrate(&mut conn, None) {
            Err(StoreError::Migration(message)) => {
                assert!(
                    message.contains("999"),
                    "message should name the version: {message}"
                );
            }
            other => panic!("expected Migration error, got {other:?}"),
        }
    }

    #[test]
    fn failed_migration_step_leaves_no_partial_schema() {
        let (_dir, path) = temp_db();
        let mut conn = open(&path).expect("open");
        // Conflicting table: migration 1's first CREATE TABLE fails.
        conn.execute("CREATE TABLE books (id TEXT PRIMARY KEY)", [])
            .expect("conflicting table");

        assert!(
            matches!(migrate(&mut conn, None), Err(StoreError::Sqlite(_))),
            "conflicting table must fail the step"
        );
        assert_eq!(version(&conn), 0, "failed step must not bump the version");
        let annotations: u32 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE name = 'annotations'",
                [],
                |row| row.get(0),
            )
            .expect("sqlite_master count");
        assert_eq!(annotations, 0, "failed step must roll back");
    }

    #[test]
    fn fresh_database_migration_skips_the_backup() {
        let (dir, path) = temp_db();
        let mut conn = open(&path).expect("open");
        let backups = dir.path().join("backups");

        assert_eq!(
            migrate(&mut conn, Some(&backups)).expect("migrate"),
            7,
            "0 to latest must not require or create a backup"
        );
        assert!(!backups.exists(), "fresh migration must not write a backup");
    }

    #[test]
    fn upgrading_an_existing_database_backs_up_first() {
        let (dir, mut conn) = migrated_to_v1();
        let backups = dir.path().join("backups");
        // Fake 1 → 2 step for the test only; not added to the production list.
        let fake_step = Migration::Sql("ALTER TABLE books ADD COLUMN probe TEXT;");

        assert_eq!(
            migrate_with(
                &mut conn,
                Some(&backups),
                &[Migration::Sql(MIGRATION_1), fake_step]
            )
            .expect("upgrade"),
            2
        );
        assert_eq!(version(&conn), 2);
        assert!(columns(&conn, "books").contains(&"probe".to_owned()));

        let backups: Vec<std::path::PathBuf> = std::fs::read_dir(&backups)
            .expect("backups dir")
            .map(|entry| entry.expect("dir entry").path())
            .collect();
        assert_eq!(backups.len(), 1, "exactly one backup expected");
        let name = backups[0]
            .file_name()
            .expect("file name")
            .to_string_lossy()
            .into_owned();
        assert!(
            name.starts_with("booksmith-") && name.ends_with(".db"),
            "unexpected backup name: {name}"
        );

        // The backup carries the PRE-migration version and does not contain the new column.
        let backup = Connection::open(&backups[0]).expect("open backup");
        assert_eq!(version(&backup), 1);
        assert!(!columns(&backup, "books").contains(&"probe".to_owned()));
    }

    #[test]
    fn upgrading_without_a_backup_directory_is_refused() {
        let (_dir, mut conn) = migrated_to_v1();
        let fake_step = Migration::Sql("ALTER TABLE books ADD COLUMN probe TEXT;");

        match migrate_with(&mut conn, None, &[Migration::Sql(MIGRATION_1), fake_step]) {
            Err(StoreError::Migration(message)) => {
                assert!(message.contains("backup"), "unexpected message: {message}");
            }
            other => panic!("expected Migration error, got {other:?}"),
        }
        assert_eq!(
            version(&conn),
            1,
            "refused upgrade must not change the schema"
        );
        assert!(!columns(&conn, "books").contains(&"probe".to_owned()));
    }

    #[test]
    fn foreign_keys_are_enforced_after_migration() {
        let (_dir, conn) = migrated();
        let orphan = conn.execute(
            "INSERT INTO annotations (id, book_id, kind, locator_json, anchored_hash, created_at, updated_at)
             VALUES ('a1', 'no-such-book', 'highlight', '{}', 'h', 't', 't')",
            [],
        );
        assert!(orphan.is_err(), "unknown book_id must be rejected");
    }

    #[test]
    fn migrate_detects_foreign_key_violations() {
        let (dir, mut conn) = migrated_to_v1();
        conn.pragma_update(None, "foreign_keys", false)
            .expect("disable foreign keys");
        conn.execute(
            "INSERT INTO annotations (id, book_id, kind, locator_json, anchored_hash, created_at, updated_at)
             VALUES ('orphan', 'no-such-book', 'highlight', '{}', 'h', 't', 't')",
            [],
        )
        .expect("insert orphan while enforcement is off");

        let backups = dir.path().join("backups");
        let fake_step = Migration::Sql("SELECT 1;");
        match migrate_with(
            &mut conn,
            Some(&backups),
            &[Migration::Sql(MIGRATION_1), fake_step],
        ) {
            Err(StoreError::Migration(message)) => {
                assert!(
                    message.contains("foreign key"),
                    "unexpected message: {message}"
                );
            }
            other => panic!("expected Migration error, got {other:?}"),
        }
        assert_eq!(
            version(&conn),
            1,
            "a violating step must roll back and not bump the version"
        );
    }
}

#[cfg(test)]
mod v2_migration_tests {
    //! v1 -> v2 table rebuild. Data rule: notes and progress are never lost in any
    //! migration; a failed migration leaves the v1 database exactly
    //! as it was.
    use super::*;
    use crate::annotations::{
        NewAnnotation, all_annotations, insert_annotation, search_annotations,
        soft_delete_annotation,
    };
    use crate::progress::all_progress;
    use rusqlite::types::Value;

    const T: &str = "2026-10-29T10:00:00Z";

    fn version(conn: &Connection) -> u32 {
        user_version(conn).expect("user_version")
    }

    fn columns(conn: &Connection, table: &str) -> Vec<String> {
        let mut stmt = conn
            .prepare(&format!("PRAGMA table_info({table})"))
            .expect("prepare table_info");
        stmt.query_map([], |row| row.get::<_, String>(1))
            .expect("query table_info")
            .collect::<Result<Vec<_>, _>>()
            .expect("collect columns")
    }

    /// An open database moved only to the v1 schema (not v2).
    fn v1_db() -> (tempfile::TempDir, PathBuf, Connection) {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("booksmith.db");
        let mut conn = open(&path).expect("open");
        migrate_with(&mut conn, None, &[Migration::Sql(MIGRATION_1)]).expect("migrate to v1");
        assert_eq!(version(&conn), 1);
        (dir, path, conn)
    }

    fn insert_book(conn: &Connection, id: &str, status: &str) {
        conn.execute(
            "INSERT INTO books (
                id, file_path, path_key, file_name, format, file_size, quick_hash,
                title, sort_title, added_at, updated_at, status
             ) VALUES (?1, ?2, ?3, ?4, 'pdf', 1024, ?5, 'Kitap', 'kitap', ?6, ?6, ?7)",
            rusqlite::params![
                id,
                format!("C:\\bs-fixture\\{id}.pdf"),
                format!("C:\\BS-FIXTURE\\{}.PDF", id.to_ascii_uppercase()),
                format!("{id}.pdf"),
                format!("quick-{id}"),
                T,
                status,
            ],
        )
        .expect("insert book");
    }

    /// 3 books, 40 notes (one soft-deleted, one orphan), 2 progress rows, FTS populated.
    fn seed_v1(conn: &mut Connection) {
        insert_book(conn, "b1", "ok");
        insert_book(conn, "b2", "missing");
        insert_book(conn, "b3", "corrupt");
        for n in 0..40 {
            let book = if n < 30 { "b1" } else { "b2" };
            insert_annotation(
                conn,
                &NewAnnotation {
                    id: format!("a{n:02}"),
                    book_id: book.to_owned(),
                    kind: "highlight".to_owned(),
                    locator_json: format!(r#"{{"v":1,"page":{}}}"#, n + 1),
                    anchored_hash: format!("quick-{book}"),
                    quote: Some(format!("Işık yayıldı {n}")),
                    note: Some(format!("Kâğıt notu {n}")),
                    color: Some("yellow".to_owned()),
                    style: Some("marker".to_owned()),
                    created_at: T.to_owned(),
                    updated_at: T.to_owned(),
                },
            )
            .expect("insert annotation");
        }
        soft_delete_annotation(conn, "a05", "2026-10-30T10:00:00Z").expect("tombstone");
        conn.execute(
            "UPDATE annotations SET anchor_state = 'orphaned' WHERE id = 'a07'",
            [],
        )
        .expect("orphan one");
        for (book, page) in [("b1", 12), ("b2", 3)] {
            seed_old_progress(
                conn,
                book,
                &format!(r#"{{"v":1,"type":"pdf","page":{page}}}"#),
                0.25,
                &page.to_string(),
                "2026-10-30T11:00:00Z",
            );
        }
    }

    /// Dumps all rows of a query with their column values (Debug).
    fn dump(conn: &Connection, sql: &str) -> Vec<Vec<String>> {
        let mut stmt = conn.prepare(sql).expect("prepare dump");
        let columns = stmt.column_count();
        stmt.query_map([], |row| {
            (0..columns)
                .map(|i| row.get::<_, Value>(i).map(|value| format!("{value:?}")))
                .collect::<Result<Vec<_>, _>>()
        })
        .expect("query dump")
        .collect::<Result<Vec<_>, _>>()
        .expect("collect dump")
    }

    const BOOKS_V1_COLUMNS: &str = "id, file_path, path_key, file_name, format, file_size, content_hash, \
        quick_hash, title, author, series, volume, language, publisher, published_at, description, \
        cover_path, cover_kind, metadata_json, sort_title, sort_author, added_at, updated_at, \
        last_opened_at, file_mtime, file_id, status, origin, status_detail";

    struct Snapshot {
        books: Vec<Vec<String>>,
        annotations: Vec<Vec<String>>,
        progress: Vec<Vec<String>>,
        fts: Vec<Vec<String>>,
    }

    fn snapshot(conn: &Connection) -> Snapshot {
        Snapshot {
            books: dump(
                conn,
                &format!("SELECT {BOOKS_V1_COLUMNS} FROM books ORDER BY id"),
            ),
            annotations: dump(conn, "SELECT * FROM annotations ORDER BY id"),
            progress: dump(
                conn,
                "SELECT book_id, locator_json, anchored_hash, percent, page_label, updated_at
                 FROM reading_progress ORDER BY book_id",
            ),
            fts: dump(
                conn,
                "SELECT id, book_id, quote_f, note_f, tags_f FROM annotations_fts ORDER BY id",
            ),
        }
    }

    fn assert_same(before: &Snapshot, after: &Snapshot) {
        assert_eq!(before.books, after.books, "books rows changed");
        assert_eq!(before.annotations, after.annotations, "annotations changed");
        assert_eq!(before.progress, after.progress, "progress changed");
        assert_eq!(before.fts, after.fts, "FTS rows changed");
    }

    fn count(conn: &Connection, table: &str) -> u32 {
        conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
            row.get(0)
        })
        .expect("count")
    }

    fn foreign_keys(conn: &Connection) -> i64 {
        conn.query_row("PRAGMA foreign_keys", [], |row| row.get(0))
            .expect("foreign_keys")
    }

    /// `PRAGMA foreign_key_list(table)` -> (referenced table, on_delete).
    fn fk_on_delete(conn: &Connection, table: &str) -> Vec<(String, String)> {
        let mut stmt = conn
            .prepare(&format!("PRAGMA foreign_key_list({table})"))
            .expect("prepare");
        stmt.query_map([], |row| Ok((row.get(2)?, row.get(6)?)))
            .expect("query")
            .collect::<Result<Vec<_>, _>>()
            .expect("collect")
    }

    /// `PRAGMA index_list` -> ordered (name, unique, partial).
    fn indexes(conn: &Connection, table: &str) -> Vec<(String, i64, i64)> {
        let mut stmt = conn
            .prepare(&format!("PRAGMA index_list({table})"))
            .expect("prepare");
        let mut rows: Vec<(String, i64, i64)> = stmt
            .query_map([], |row| Ok((row.get(1)?, row.get(2)?, row.get(4)?)))
            .expect("query")
            .collect::<Result<Vec<_>, _>>()
            .expect("collect");
        rows.sort();
        rows
    }

    /// Ordered (name, `sqlite_master.sql`) list: index definitions must not change.
    fn index_sql(conn: &Connection) -> Vec<(String, String)> {
        let mut stmt = conn
            .prepare(
                "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL ORDER BY name",
            )
            .expect("prepare");
        stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .expect("query")
            .collect::<Result<Vec<_>, _>>()
            .expect("collect")
    }

    fn file_names(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .map(|entries| {
                entries
                    .map(|entry| {
                        entry
                            .expect("entry")
                            .file_name()
                            .to_string_lossy()
                            .into_owned()
                    })
                    .collect()
            })
            .unwrap_or_default();
        names.sort();
        names
    }

    fn migration_backups(dir: &Path) -> Vec<String> {
        file_names(dir)
            .into_iter()
            .filter(|name| name.starts_with("booksmith-premigrate-v") && name.ends_with(".db"))
            .collect()
    }

    #[test]
    fn latest_schema_version_matches_migrations_len() {
        assert_eq!(LATEST_SCHEMA_VERSION as usize, MIGRATIONS.len());
        assert_eq!(
            LATEST_SCHEMA_VERSION, 7,
            "Seri çıkarımı (ADR-062) introduces schema v7"
        );
    }

    #[test]
    fn fk_safe_rebuild_keeps_children() {
        let (dir, _path, mut conn) = v1_db();
        seed_v1(&mut conn);
        let before = snapshot(&conn);
        assert_eq!(before.annotations.len(), 40);
        assert_eq!(before.progress.len(), 2);
        assert_eq!(before.fts.len(), 39, "the tombstone has no FTS row");

        let backups = dir.path().join("backups");
        assert_eq!(migrate(&mut conn, Some(&backups)).expect("migrate"), 7);

        assert_eq!(version(&conn), 7);
        assert_same(&before, &snapshot(&conn));
        assert_eq!(count(&conn, "annotations"), 40, "all 40 notes survive");
        assert_eq!(
            all_annotations(&conn, true).expect("all").len(),
            40,
            "tombstone is kept too"
        );
        assert_eq!(all_progress(&conn).expect("progress").len(), 2);
        // The FTS table was not rebuilt but search still works.
        let hits = search_annotations(&conn, "Işık").expect("search");
        assert_eq!(hits.len(), 39);
        assert_eq!(
            foreign_keys(&conn),
            1,
            "foreign_keys must be back ON after the rebuild"
        );
        let violations: u32 = conn
            .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get(0)
            })
            .expect("fk check");
        assert_eq!(violations, 0);
        let removed: Option<String> = conn
            .query_row(
                "SELECT removed_from_status FROM books WHERE id = 'b1'",
                [],
                |row| row.get(0),
            )
            .expect("new column");
        assert_eq!(removed, None, "removed_from_status starts NULL");
    }

    #[test]
    fn v2_status_check_accepts_removed_and_changed_and_nothing_else() {
        let (dir, _path, mut conn) = v1_db();
        insert_book(&conn, "b1", "ok");
        migrate(&mut conn, Some(&dir.path().join("backups"))).expect("migrate");

        for status in [
            "ok",
            "missing",
            "corrupt",
            "unsupported",
            "removed",
            "changed",
        ] {
            conn.execute("UPDATE books SET status = ?1 WHERE id = 'b1'", [status])
                .unwrap_or_else(|err| panic!("status {status} must be accepted: {err}"));
        }
        assert!(
            conn.execute("UPDATE books SET status = 'bogus' WHERE id = 'b1'", [])
                .is_err(),
            "unknown status must still be rejected"
        );
    }

    #[test]
    fn v2_children_no_longer_cascade() {
        let (dir, _path, mut conn) = v1_db();
        assert_eq!(
            fk_on_delete(&conn, "annotations"),
            vec![("books".to_owned(), "CASCADE".to_owned())],
            "precondition: v1 cascades"
        );
        migrate(&mut conn, Some(&dir.path().join("backups"))).expect("migrate");
        for table in ["annotations", "reading_progress"] {
            assert_eq!(
                fk_on_delete(&conn, table),
                vec![("books".to_owned(), "NO ACTION".to_owned())],
                "{table} must restrict, not cascade"
            );
        }
    }

    #[test]
    fn deleting_a_book_with_children_is_refused() {
        let (dir, _path, mut conn) = v1_db();
        seed_v1(&mut conn);
        migrate(&mut conn, Some(&dir.path().join("backups"))).expect("migrate");

        // b1 and b2 each have both a note and progress; both must be rejected.
        assert!(
            conn.execute("DELETE FROM books WHERE id = 'b1'", [])
                .is_err()
        );
        assert!(
            conn.execute("DELETE FROM books WHERE id = 'b2'", [])
                .is_err()
        );
        assert_eq!(count(&conn, "books"), 3);
        assert_eq!(count(&conn, "annotations"), 40);
        assert_eq!(count(&conn, "reading_progress"), 2);
        // A book with no children can be deleted (the constraint only protects children).
        conn.execute("DELETE FROM books WHERE id = 'b3'", [])
            .expect("a book without children can be deleted");
    }

    #[test]
    fn rebuild_recreates_all_indexes() {
        let (dir, _path, mut conn) = v1_db();
        let books_before = indexes(&conn, "books");
        let annotations_before = indexes(&conn, "annotations");
        let progress_before = indexes(&conn, "reading_progress");
        let sql_before = index_sql(&conn);
        for name in [
            "idx_books_path_key",
            "idx_books_hash",
            "idx_books_quick_hash",
            "idx_books_sort_title",
            "idx_books_sort_author",
            "idx_books_last_opened",
        ] {
            assert!(
                books_before.iter().any(|(n, _, _)| n == name),
                "precondition: {name}"
            );
        }
        assert_eq!(
            annotations_before
                .iter()
                .filter(|(_, _, p)| *p == 1)
                .count(),
            3,
            "precondition: three partial annotation indexes"
        );

        migrate(&mut conn, Some(&dir.path().join("backups"))).expect("migrate");

        assert_eq!(indexes(&conn, "books"), books_before, "books indexes");
        assert_eq!(
            indexes(&conn, "annotations"),
            annotations_before,
            "annotations indexes (partial ones included)"
        );
        assert_eq!(
            indexes(&conn, "reading_progress"),
            progress_before,
            "reading_progress indexes"
        );
        // v3 adds new indexes; this test's promise is that the v2 rebuild restores the OLD
        // index definitions exactly.
        let sql_after: std::collections::HashMap<String, String> =
            index_sql(&conn).into_iter().collect();
        for (name, sql) in &sql_before {
            assert_eq!(
                sql_after.get(name),
                Some(sql),
                "index definition changed: {name}"
            );
        }
        let unique_path_key = indexes(&conn, "books")
            .into_iter()
            .find(|(name, _, _)| name == "idx_books_path_key")
            .expect("path_key index");
        assert_eq!(unique_path_key.1, 1, "path_key index must stay UNIQUE");
    }

    #[test]
    fn v1_db_migrates_to_latest_with_backup() {
        let (dir, _path, mut conn) = v1_db();
        seed_v1(&mut conn);
        let backups = dir.path().join("backups");

        assert_eq!(migrate(&mut conn, Some(&backups)).expect("migrate"), 7);

        let names = migration_backups(&backups);
        assert_eq!(names.len(), 1, "exactly one migration backup: {names:?}");
        assert!(
            names[0].starts_with("booksmith-premigrate-v1-"),
            "the name records the version it was taken at: {}",
            names[0]
        );
        let backup = Connection::open(backups.join(&names[0])).expect("open backup");
        assert_eq!(version(&backup), 1, "backup is the pre-migration schema");
        assert_eq!(count(&backup, "annotations"), 40);
        assert_eq!(count(&backup, "reading_progress"), 2);
        assert!(!columns(&backup, "books").contains(&"removed_from_status".to_owned()));
    }

    #[test]
    fn v2_columns_match_the_spec() {
        let (dir, _path, mut conn) = v1_db();
        assert_eq!(
            migrate_with(
                &mut conn,
                Some(&dir.path().join("backups")),
                &[
                    Migration::Sql(MIGRATION_1),
                    Migration::Rebuild(migration_2_rebuild),
                ],
            )
            .expect("migrate to v2"),
            2
        );
        let books = columns(&conn, "books");
        let status = books.iter().position(|c| c == "status").expect("status");
        assert_eq!(books[status + 1], "removed_from_status");
        assert_eq!(books.len(), 30);
        assert_eq!(
            columns(&conn, "reading_progress"),
            vec![
                "book_id",
                "locator_json",
                "anchored_hash",
                "percent",
                "page_label",
                "updated_at"
            ]
        );
        assert_eq!(columns(&conn, "annotations").len(), 13);
    }

    // ---- Failure paths: the v1 database stays intact and usable ----

    thread_local! {
        /// What the rebuild function saw (foreign_keys, whether inside a transaction).
        static PROBE: std::cell::Cell<Option<(i64, bool)>> = const { std::cell::Cell::new(None) };
    }

    fn probing_rebuild(conn: &Connection) -> Result<(), StoreError> {
        let state: i64 = conn.query_row("PRAGMA foreign_keys", [], |row| row.get(0))?;
        PROBE.with(|probe| probe.set(Some((state, !conn.is_autocommit()))));
        Ok(())
    }

    /// Does destructive work (drops `books`) and then fails: if the transaction does not
    /// roll back, child rows and books are gone.
    fn destructive_then_failing_rebuild(conn: &Connection) -> Result<(), StoreError> {
        conn.execute_batch("DROP TABLE annotations; DROP TABLE books;")?;
        Err(StoreError::Migration("injected rebuild failure".to_owned()))
    }

    /// Leaves an orphan row during the rebuild (while FKs are off): the final check
    /// must catch it.
    fn orphan_leaving_rebuild(conn: &Connection) -> Result<(), StoreError> {
        conn.execute(
            "INSERT INTO annotations (id, book_id, kind, locator_json, anchored_hash, created_at, updated_at)
             VALUES ('orphan', 'no-such-book', 'highlight', '{}', 'h', 't', 't')",
            [],
        )?;
        Ok(())
    }

    fn panicking_rebuild(_conn: &Connection) -> Result<(), StoreError> {
        panic!("injected rebuild panic");
    }

    fn v1_then(rebuild: RebuildFn) -> [Migration; 2] {
        [Migration::Sql(MIGRATION_1), Migration::Rebuild(rebuild)]
    }

    /// The v1 database was not damaged and is writable: version 1, same rows, CASCADE
    /// still v1's, a new note can be written, `foreign_keys` is on.
    fn assert_v1_untouched_and_usable(conn: &mut Connection, before: &Snapshot) {
        assert_eq!(version(conn), 1, "failed rebuild must not bump the version");
        assert_eq!(foreign_keys(conn), 1, "foreign_keys must be restored to ON");
        assert_same(before, &snapshot(conn));
        assert_eq!(
            fk_on_delete(conn, "annotations"),
            vec![("books".to_owned(), "CASCADE".to_owned())],
            "schema is still v1"
        );
        assert!(!columns(conn, "books").contains(&"removed_from_status".to_owned()));
        insert_annotation(
            conn,
            &NewAnnotation {
                id: "after-failure".to_owned(),
                book_id: "b1".to_owned(),
                kind: "highlight".to_owned(),
                locator_json: "{}".to_owned(),
                anchored_hash: "quick-b1".to_owned(),
                quote: Some("hâlâ yazılabilir".to_owned()),
                note: None,
                color: None,
                style: None,
                created_at: T.to_owned(),
                updated_at: T.to_owned(),
            },
        )
        .expect("the v1 database must stay writable");
        assert_eq!(count(conn, "annotations"), 41);
    }

    #[test]
    fn fk_pragma_restored_on_failure() {
        // Three failure paths: the function fails, the final foreign_key_check fails, and the migration is not
        // rejected without a backup directory (not needed here). In all of them the pragma returns ON.
        let cases: [(&str, RebuildFn); 2] = [
            ("rebuild error", destructive_then_failing_rebuild),
            ("foreign_key_check violation", orphan_leaving_rebuild),
        ];
        for (label, rebuild) in cases {
            let (dir, _path, mut conn) = v1_db();
            seed_v1(&mut conn);
            let before = snapshot(&conn);
            let backups = dir.path().join("backups");

            let result = migrate_with(&mut conn, Some(&backups), &v1_then(rebuild));

            assert!(result.is_err(), "{label}: must fail");
            if label == "foreign_key_check violation" {
                match result {
                    Err(StoreError::Migration(message)) => {
                        assert!(message.contains("foreign key"), "{label}: {message}");
                    }
                    other => panic!("{label}: expected Migration error, got {other:?}"),
                }
            }
            assert_v1_untouched_and_usable(&mut conn, &before);
            assert_eq!(
                migration_backups(&backups).len(),
                1,
                "{label}: the pre-migration backup stays"
            );
        }
    }

    #[test]
    fn fk_pragma_restored_when_the_rebuild_panics() {
        let (dir, _path, mut conn) = v1_db();
        seed_v1(&mut conn);
        let before = snapshot(&conn);
        let backups = dir.path().join("backups");

        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            migrate_with(&mut conn, Some(&backups), &v1_then(panicking_rebuild))
        }));

        assert!(outcome.is_err(), "the panic must propagate, not be hidden");
        assert_v1_untouched_and_usable(&mut conn, &before);
    }

    #[test]
    fn fk_pragma_is_on_again_even_if_it_was_off_before_the_migration() {
        let (dir, _path, mut conn) = v1_db();
        conn.pragma_update(None, "foreign_keys", false)
            .expect("off");

        migrate(&mut conn, Some(&dir.path().join("backups"))).expect("migrate");

        assert_eq!(foreign_keys(&conn), 1);
    }

    #[test]
    fn rebuild_runs_with_foreign_keys_off_inside_a_transaction() {
        let (dir, _path, mut conn) = v1_db();
        PROBE.with(|probe| probe.set(None));

        migrate_with(
            &mut conn,
            Some(&dir.path().join("backups")),
            &v1_then(probing_rebuild),
        )
        .expect("migrate");

        // The pragma was turned off OUTSIDE the transaction (it would have had no effect inside) and
        // the function still ran inside a transaction.
        assert_eq!(
            PROBE.with(std::cell::Cell::get),
            Some((0, true)),
            "(foreign_keys during rebuild, inside a transaction)"
        );
        assert_eq!(foreign_keys(&conn), 1);
        assert_eq!(version(&conn), 2);
    }

    #[test]
    fn failed_real_v2_rebuild_leaves_the_v1_database_untouched_and_usable() {
        let (dir, _path, mut conn) = v1_db();
        seed_v1(&mut conn);
        let before = snapshot(&conn);
        // A real error injection: the rebuild's temporary table name is taken.
        // The production `migrate` path is exercised; the error occurs midway (before data is copied).
        conn.execute("CREATE TABLE annotations_v2 (x TEXT)", [])
            .expect("conflicting table");

        assert!(
            migrate(&mut conn, Some(&dir.path().join("backups"))).is_err(),
            "the conflicting table must fail the real v1 to v2 rebuild"
        );

        conn.execute("DROP TABLE annotations_v2", [])
            .expect("remove the injected table");
        assert_v1_untouched_and_usable(&mut conn, &before);
        // Once the problem is fixed the same database migrates cleanly to the latest schema.
        // (A different backup directory: a backup name from the same second is deliberately not overwritten.)
        assert_eq!(
            migrate(&mut conn, Some(&dir.path().join("retry-backups"))).expect("retry"),
            7
        );
        assert_eq!(count(&conn, "annotations"), 41);
    }

    #[test]
    fn migration_backups_survive_a_failed_migration_unpruned() {
        let (dir, _path, mut conn) = v1_db();
        let backups = dir.path().join("backups");
        std::fs::create_dir_all(&backups).expect("backups dir");
        for day in 1..=5 {
            std::fs::write(
                backups.join(format!("booksmith-premigrate-v1-202001{day:02}-120000.db")),
                b"old",
            )
            .expect("old migration backup");
        }

        assert!(
            migrate_with(
                &mut conn,
                Some(&backups),
                &v1_then(destructive_then_failing_rebuild)
            )
            .is_err()
        );

        // 5 old + 1 new: a failed migration prunes no backups.
        assert_eq!(migration_backups(&backups).len(), 6);
    }

    #[test]
    fn migration_backup_name_parsing_is_strict() {
        assert_eq!(
            migration_backup_parts("booksmith-premigrate-v1-20261105-101530.db"),
            Some((1, "20261105-101530"))
        );
        for bad in [
            "booksmith-premigrate-v-20261105-101530.db",
            "booksmith-premigrate-vx-20261105-101530.db",
            "booksmith-premigrate-v1-20261105-10153.db",
            "booksmith-premigrate-v1-20261105-101530.db.tmp",
            "booksmith-20261105-101530.db",
            "premigrate-v1-20261105-101530.db",
        ] {
            assert_eq!(migration_backup_parts(bad), None, "{bad}");
        }
        // The startup-backup pattern never recognizes a migration backup (and vice versa).
        assert_eq!(
            backup_stamp("booksmith-premigrate-v1-20261105-101530.db"),
            None
        );
        assert_eq!(migration_backup_parts("booksmith-20261105-101530.db"), None);
    }

    // ---- Fix round 1: written red first ----

    /// If the backup directory does not exist at all (first install), pruning is NOT an error.
    #[test]
    fn pruning_a_missing_backup_directory_is_not_an_error() {
        let dir = tempfile::tempdir().expect("temp dir");
        prune_migration_backups(&dir.path().join("never-created"), MIGRATION_BACKUPS_KEPT)
            .expect("a missing directory has nothing to prune");
    }

    /// The newest 3 + the newest backup of every source version are kept. The v1 backup (the way back to the
    /// Phase A exe) is not pruned by the backups of later migrations.
    #[test]
    fn pruning_always_keeps_the_newest_backup_of_each_source_version() {
        let dir = tempfile::tempdir().expect("temp dir");
        let names = [
            "booksmith-premigrate-v1-20260101-120000.db",
            "booksmith-premigrate-v1-20250101-120000.db", // v1's old copy: goes
            "booksmith-premigrate-v2-20260201-120000.db",
            "booksmith-premigrate-v3-20260301-120000.db",
            "booksmith-premigrate-v4-20260401-120000.db",
            "booksmith-premigrate-v5-20260501-120000.db",
            "booksmith-premigrate-v5-20260502-120000.db",
        ];
        for name in names {
            std::fs::write(dir.path().join(name), b"x").expect("write");
        }

        prune_migration_backups(dir.path(), 3).expect("prune");

        let kept = file_names(dir.path());
        assert_eq!(
            kept,
            [
                "booksmith-premigrate-v1-20260101-120000.db", // newest of its version
                "booksmith-premigrate-v2-20260201-120000.db", // newest of its version
                "booksmith-premigrate-v3-20260301-120000.db", // newest of its version
                "booksmith-premigrate-v4-20260401-120000.db", // newest 3 (overall)
                "booksmith-premigrate-v5-20260501-120000.db",
                "booksmith-premigrate-v5-20260502-120000.db",
            ],
            "newest 3 overall plus the newest of every source version"
        );
    }

    // ---- Fix round 1: written red first ----

    fn always_failing_verifier(
        _source: &Connection,
        _backup: &Path,
        _from_version: u32,
    ) -> Result<(), StoreError> {
        Err(StoreError::BackupVerification("injected".to_owned()))
    }

    /// If the backup cannot be verified the migration does not start; v1 stays as it was, no half-written backup remains.
    #[test]
    fn an_unverifiable_backup_aborts_the_migration_and_leaves_v1_intact() {
        let (dir, _path, mut conn) = v1_db();
        seed_v1(&mut conn);
        let before = snapshot(&conn);
        let backups = dir.path().join("backups");

        let result = migrate_checked(
            &mut conn,
            Some(&backups),
            MIGRATIONS,
            always_failing_verifier,
        );

        assert!(
            matches!(result, Err(StoreError::BackupVerification(_))),
            "got {result:?}"
        );
        assert_v1_untouched_and_usable(&mut conn, &before);
        assert!(
            migration_backups(&backups).is_empty(),
            "the unverified copy must be removed: {:?}",
            file_names(&backups)
        );
    }

    #[test]
    fn verify_backup_rejects_truncated_garbage_and_mismatching_copies() {
        let (dir, _path, mut conn) = v1_db();
        seed_v1(&mut conn);
        let backups = dir.path().join("backups");
        let good = write_backup(
            &conn,
            &backups,
            "booksmith-premigrate-v1-20260101-120000.db",
        )
        .expect("backup");
        verify_backup(&conn, &good, 1).expect("a faithful copy verifies");

        assert!(
            matches!(
                verify_backup(&conn, &good, 2),
                Err(StoreError::BackupVerification(_))
            ),
            "wrong source version"
        );

        let bytes = std::fs::read(&good).expect("read");
        let truncated = backups.join("truncated.db");
        std::fs::write(&truncated, &bytes[..bytes.len() / 2]).expect("write");
        let empty = backups.join("empty.db");
        std::fs::write(&empty, b"").expect("write");
        let garbage = backups.join("garbage.db");
        std::fs::write(&garbage, vec![0x41u8; 8192]).expect("write");
        for (label, path) in [
            ("truncated", &truncated),
            ("empty", &empty),
            ("garbage", &garbage),
        ] {
            assert!(
                matches!(
                    verify_backup(&conn, path, 1),
                    Err(StoreError::BackupVerification(_))
                ),
                "{label} copy must not verify"
            );
        }

        // The source changed afterwards: row counts no longer match.
        insert_book(&conn, "b9", "ok");
        assert!(
            matches!(
                verify_backup(&conn, &good, 1),
                Err(StoreError::BackupVerification(_))
            ),
            "row counts differ from the source"
        );
    }

    /// A migration that fails on every startup does not accumulate full copies of the same database.
    #[test]
    fn failing_migration_attempts_do_not_pile_up_identical_backups() {
        let (dir, _path, mut conn) = v1_db();
        seed_v1(&mut conn);
        let backups = dir.path().join("backups");

        for attempt in 1..=3 {
            let result = migrate_with(
                &mut conn,
                Some(&backups),
                &v1_then(destructive_then_failing_rebuild),
            );
            match result {
                Err(StoreError::Migration(message)) => {
                    assert!(message.contains("injected"), "attempt {attempt}: {message}");
                }
                other => panic!("attempt {attempt}: expected the injected failure, got {other:?}"),
            }
        }
        assert_eq!(
            migration_backups(&backups).len(),
            1,
            "one verified backup serves every attempt on the same database: {:?}",
            file_names(&backups)
        );

        // Once the problem is fixed the real migration reuses the same backup and writes no second copy.
        assert_eq!(migrate(&mut conn, Some(&backups)).expect("migrate"), 7);
        assert_eq!(migration_backups(&backups).len(), 1);
        let name = &migration_backups(&backups)[0];
        let snapshot_db = Connection::open(backups.join(name)).expect("open backup");
        assert_eq!(version(&snapshot_db), 1);
        assert_eq!(count(&snapshot_db, "annotations"), 40);
    }

    #[test]
    fn a_changed_source_database_gets_its_own_backup() {
        let (dir, _path, mut conn) = v1_db();
        seed_v1(&mut conn);
        let backups = dir.path().join("backups");
        let attempt = |conn: &mut Connection| {
            migrate_with(
                conn,
                Some(&backups),
                &v1_then(destructive_then_failing_rebuild),
            )
            .expect_err("injected failure")
        };

        attempt(&mut conn);
        assert_eq!(migration_backups(&backups).len(), 1);
        // The user added a note in the meantime: the old backup no longer represents this database.
        insert_book(&conn, "b9", "ok");
        // Backup names have one-second resolution; a second name in the same second would collide.
        std::thread::sleep(std::time::Duration::from_millis(1100));
        attempt(&mut conn);

        assert_eq!(
            migration_backups(&backups).len(),
            2,
            "a changed database must not be served by a stale backup: {:?}",
            file_names(&backups)
        );
    }

    #[test]
    fn migration_backups_are_not_pruned_by_the_daily_backup() {
        let (dir, _path, mut conn) = v1_db();
        seed_v1(&mut conn);
        let backups = dir.path().join("backups");
        migrate(&mut conn, Some(&backups)).expect("migrate");
        assert_eq!(migration_backups(&backups).len(), 1);
        for day in 1..=12 {
            std::fs::write(
                backups.join(format!("booksmith-202001{day:02}-120000.db")),
                b"old",
            )
            .expect("old daily backup");
        }

        backup_on_start(&conn, &backups, 10).expect("daily backup");

        assert_eq!(
            migration_backups(&backups).len(),
            1,
            "the daily prune must never take the migration backup: {:?}",
            file_names(&backups)
        );
        let dailies = list_backups(&backups).expect("list daily");
        assert_eq!(dailies.len(), 10, "daily class still keeps ten");
        assert!(
            dailies.iter().all(|path| !path
                .file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.contains("premigrate"))),
            "migration backups are not listed as daily backups (restore must not mix classes)"
        );
    }

    #[test]
    fn migration_backups_keep_the_newest_three_and_nothing_else_is_touched() {
        let (dir, _path, mut conn) = v1_db();
        let backups = dir.path().join("backups");
        std::fs::create_dir_all(&backups).expect("backups dir");
        for day in 1..=5 {
            std::fs::write(
                backups.join(format!("booksmith-premigrate-v1-202001{day:02}-120000.db")),
                b"old",
            )
            .expect("old migration backup");
        }
        std::fs::write(
            backups.join("booksmith-premigrate-v1-20200101-120000.db.tmp"),
            b"half",
        )
        .expect("stale tmp");
        std::fs::write(backups.join("booksmith-20200101-120000.db"), b"daily").expect("daily");
        std::fs::write(backups.join("notes.db"), b"foreign").expect("foreign");

        migrate(&mut conn, Some(&backups)).expect("migrate");

        let kept = migration_backups(&backups);
        assert_eq!(kept.len(), 3, "newest three kept: {kept:?}");
        assert!(
            kept.contains(&"booksmith-premigrate-v1-20200105-120000.db".to_owned())
                && kept.contains(&"booksmith-premigrate-v1-20200104-120000.db".to_owned()),
            "the two newest old ones stay beside the fresh backup: {kept:?}"
        );
        let names = file_names(&backups);
        assert!(names.contains(&"booksmith-20200101-120000.db".to_owned()));
        assert!(names.contains(&"notes.db".to_owned()));
        assert!(
            !names.iter().any(|n| n.ends_with(".tmp")),
            "own stale tmp removed: {names:?}"
        );
    }
}

#[cfg(test)]
mod v3_migration_tests {
    //! v2 -> v3 migration preserves old data and leaves the pre-migration
    //! backup (v2). There is no separate v2 fixture file in the repo; v2 is built from the first two steps of the production
    //! migration chain (MIGRATION_1 + v2 rebuild)
    //! — the same pattern as the v1 fixture test.
    use super::*;
    use crate::annotations::{NewAnnotation, insert_annotation, list_annotations};
    use crate::prefs::{BookPreferencesPatch, book_prefs_get, book_prefs_set};
    use crate::progress::get_progress;
    use crate::sessions::{NewSession, session_heartbeat, session_start};
    use crate::settings::{setting_get, setting_set};
    use crate::shelves::{NewShelf, books_in_shelf, shelf_add_book, shelf_create};
    use rusqlite::types::Value;

    const T: &str = "2026-11-10T10:00:00Z";

    fn v2_db() -> (tempfile::TempDir, PathBuf, Connection) {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("booksmith.db");
        let mut conn = open(&path).expect("open");
        migrate_with(
            &mut conn,
            None,
            &[
                Migration::Sql(MIGRATION_1),
                Migration::Rebuild(migration_2_rebuild),
            ],
        )
        .expect("migrate to v2");
        assert_eq!(user_version(&conn).expect("version"), 2);
        (dir, path, conn)
    }

    fn insert_book(conn: &Connection, id: &str, status: &str, removed_from: Option<&str>) {
        conn.execute(
            "INSERT INTO books (
                id, file_path, path_key, file_name, format, file_size, quick_hash,
                title, sort_title, added_at, updated_at, status, removed_from_status
             ) VALUES (?1, ?2, ?3, ?4, 'pdf', 1024, ?5, ?6, ?7, ?8, ?8, ?9, ?10)",
            rusqlite::params![
                id,
                format!("C:\\bs-fixture\\{id}.pdf"),
                format!("C:\\BS-FIXTURE\\{}.PDF", id.to_ascii_uppercase()),
                format!("{id}.pdf"),
                format!("quick-{id}"),
                format!("Kitap {id}"),
                format!("kitap {id}"),
                T,
                status,
                removed_from,
            ],
        )
        .expect("insert book");
    }

    fn seed_v2(conn: &mut Connection) {
        insert_book(conn, "b1", "removed", Some("ok"));
        insert_book(conn, "b2", "ok", None);
        insert_annotation(
            conn,
            &NewAnnotation {
                id: "a1".to_owned(),
                book_id: "b1".to_owned(),
                kind: "highlight".to_owned(),
                locator_json: r#"{"v":1,"type":"pdf","page":3}"#.to_owned(),
                anchored_hash: "quick-b1".to_owned(),
                quote: Some("Işık yayıldı".to_owned()),
                note: Some("Kâğıt notu".to_owned()),
                color: some_string("yellow"),
                style: some_string("marker"),
                created_at: T.to_owned(),
                updated_at: T.to_owned(),
            },
        )
        .expect("insert annotation");
        seed_old_progress(
            conn,
            "b2",
            r#"{"v":1,"type":"pdf","page":9}"#,
            0.5,
            "9",
            "2026-11-10T11:00:00Z",
        );
    }

    fn some_string(value: &str) -> Option<String> {
        Some(value.to_owned())
    }

    fn dump(conn: &Connection, sql: &str) -> Vec<Vec<String>> {
        let mut stmt = conn.prepare(sql).expect("prepare dump");
        let columns = stmt.column_count();
        stmt.query_map([], |row| {
            (0..columns)
                .map(|index| row.get::<_, Value>(index).map(|value| format!("{value:?}")))
                .collect::<Result<Vec<_>, _>>()
        })
        .expect("query dump")
        .collect::<Result<Vec<_>, _>>()
        .expect("collect dump")
    }

    const OLD_BOOK_COLUMNS: &str = "id, file_path, path_key, file_name, format, file_size, \
        content_hash, quick_hash, title, author, series, volume, language, publisher, \
        published_at, description, cover_path, cover_kind, metadata_json, sort_title, \
        sort_author, added_at, updated_at, last_opened_at, file_mtime, file_id, status, \
        removed_from_status, origin, status_detail";

    #[test]
    fn v2_to_v3_keeps_every_old_row_and_writes_a_v2_backup() {
        let (dir, _path, mut conn) = v2_db();
        seed_v2(&mut conn);

        let books_before = dump(
            &conn,
            &format!("SELECT {OLD_BOOK_COLUMNS} FROM books ORDER BY id"),
        );
        let annotations_before = dump(&conn, "SELECT * FROM annotations ORDER BY id");
        let progress_before = dump(&conn, "SELECT * FROM reading_progress ORDER BY book_id");
        let fts_before = dump(
            &conn,
            "SELECT id, book_id, quote_f, note_f, tags_f FROM annotations_fts ORDER BY id",
        );
        let schema_before: Vec<(String, String)> = {
            let mut stmt = conn
                .prepare(
                    "SELECT name, sql FROM sqlite_master
                      WHERE name IN ('books','reading_progress','annotations','annotations_fts')
                      ORDER BY name",
                )
                .expect("prepare schema snapshot");
            stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                .expect("query schema")
                .collect::<Result<Vec<_>, _>>()
                .expect("collect schema")
        };
        let backups = dir.path().join("backups");

        assert_eq!(
            migrate_with(
                &mut conn,
                Some(&backups),
                &[
                    Migration::Sql(MIGRATION_1),
                    Migration::Rebuild(migration_2_rebuild),
                    Migration::Sql(MIGRATION_3),
                ],
            )
            .expect("migrate to v3"),
            3
        );
        assert_eq!(user_version(&conn).expect("version"), 3);

        assert_eq!(
            books_before,
            dump(
                &conn,
                &format!("SELECT {OLD_BOOK_COLUMNS} FROM books ORDER BY id")
            ),
            "books rows changed during v2 -> v3"
        );
        assert_eq!(
            annotations_before,
            dump(&conn, "SELECT * FROM annotations ORDER BY id")
        );
        assert_eq!(
            progress_before,
            dump(&conn, "SELECT * FROM reading_progress ORDER BY book_id")
        );
        assert_eq!(
            fts_before,
            dump(
                &conn,
                "SELECT id, book_id, quote_f, note_f, tags_f FROM annotations_fts ORDER BY id"
            )
        );
        let schema_after: Vec<(String, String)> = {
            let mut stmt = conn
                .prepare(
                    "SELECT name, sql FROM sqlite_master
                      WHERE name IN ('books','reading_progress','annotations','annotations_fts')
                      ORDER BY name",
                )
                .expect("prepare schema snapshot");
            stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                .expect("query schema")
                .collect::<Result<Vec<_>, _>>()
                .expect("collect schema")
        };
        assert_eq!(schema_before, schema_after, "old DDL changed");

        // New tables start empty; shelf/session/setting/preference writes work.
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM book_preferences", [], |row| {
                row.get::<_, i64>(0)
            })
            .expect("count"),
            0
        );
        shelf_create(
            &conn,
            &NewShelf {
                id: "s1".to_owned(),
                name: "İstanbul".to_owned(),
                sort_order: 0,
                created_at: T.to_owned(),
            },
        )
        .expect("shelf");
        shelf_add_book(&conn, "s1", "b2", T).expect("add b2");
        assert_eq!(books_in_shelf(&conn, "s1").expect("books").len(), 1);
        session_start(
            &mut conn,
            &NewSession {
                id: "sess1".to_owned(),
                book_id: "b2".to_owned(),
                started_at: T.to_owned(),
            },
        )
        .expect("session");
        session_heartbeat(&conn, "sess1", 90, 4, None).expect("heartbeat");
        setting_set(&conn, "ui.locale", r#""tr""#, T).expect("setting");
        assert!(setting_get(&conn, "ui.locale").expect("get").is_some());
        book_prefs_set(
            &mut conn,
            "b2",
            &BookPreferencesPatch {
                reading_mode: Some(Some("paginated".to_owned())),
                ..BookPreferencesPatch::default()
            },
            T,
        )
        .expect("prefs");
        assert!(book_prefs_get(&conn, "b2").expect("get").is_some());

        let names: Vec<String> = std::fs::read_dir(&backups)
            .expect("backups dir")
            .map(|entry| {
                entry
                    .expect("entry")
                    .file_name()
                    .to_string_lossy()
                    .into_owned()
            })
            .collect();
        assert_eq!(names.len(), 1, "exactly one migration backup: {names:?}");
        assert!(
            names[0].starts_with("booksmith-premigrate-v2-"),
            "backup records the pre-migration version: {}",
            names[0]
        );
        let backup = Connection::open(backups.join(&names[0])).expect("open backup");
        assert_eq!(user_version(&backup).expect("backup version"), 2);
        let backup_books: Vec<(String, String)> = {
            let mut stmt = backup
                .prepare("SELECT id, status FROM books ORDER BY id")
                .expect("prepare backup books");
            stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                .expect("query backup books")
                .collect::<Result<Vec<_>, _>>()
                .expect("collect backup books")
        };
        assert_eq!(
            backup_books,
            [
                ("b1".to_owned(), "removed".to_owned()),
                ("b2".to_owned(), "ok".to_owned()),
            ]
        );
        assert_eq!(
            list_annotations(&conn, "b1").expect("annotations").len(),
            1,
            "notes stay readable after the migration"
        );
        assert!(get_progress(&conn, "b2").expect("progress").is_some());
    }

    #[test]
    fn v2_to_v3_without_a_backup_directory_is_refused() {
        let (_dir, _path, mut conn) = v2_db();
        seed_v2(&mut conn);

        match migrate(&mut conn, None) {
            Err(StoreError::Migration(message)) => {
                assert!(message.contains("backup"), "unexpected message: {message}");
            }
            other => panic!("expected Migration error, got {other:?}"),
        }
        assert_eq!(user_version(&conn).expect("version"), 2);
        let tables: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                  WHERE name IN ('shelves','reading_sessions','settings','book_preferences')",
                [],
                |row| row.get(0),
            )
            .expect("count tables");
        assert_eq!(tables, 0, "a refused migration creates nothing");
    }

    #[test]
    fn v3_schema_has_the_required_foreign_keys_and_indexes() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("booksmith.db");
        let mut conn = open(&path).expect("open");
        assert_eq!(
            migrate_with(
                &mut conn,
                None,
                &[
                    Migration::Sql(MIGRATION_1),
                    Migration::Rebuild(migration_2_rebuild),
                    Migration::Sql(MIGRATION_3),
                ],
            )
            .expect("migrate to v3"),
            3
        );

        let fk = |table: &str| -> Vec<(String, String)> {
            let mut stmt = conn
                .prepare(&format!("PRAGMA foreign_key_list({table})"))
                .expect("prepare fk");
            stmt.query_map([], |row| Ok((row.get(2)?, row.get(6)?)))
                .expect("query fk")
                .collect::<Result<Vec<_>, _>>()
                .expect("collect fk")
        };
        for table in ["book_shelves", "reading_sessions", "book_preferences"] {
            let on_delete = fk(table)
                .into_iter()
                .find(|(parent, _)| parent == "books")
                .map(|(_, action)| action);
            assert_eq!(on_delete.as_deref(), Some("CASCADE"), "{table}");
        }
        let indexes: Vec<String> = {
            let mut stmt = conn
                .prepare(
                    "SELECT name FROM sqlite_master
                      WHERE type = 'index'
                        AND name IN ('idx_sessions_book','idx_book_shelves_shelf')
                      ORDER BY name",
                )
                .expect("prepare indexes");
            stmt.query_map([], |row| row.get(0))
                .expect("query indexes")
                .collect::<Result<Vec<_>, _>>()
                .expect("collect indexes")
        };
        assert_eq!(
            indexes,
            [
                "idx_book_shelves_shelf".to_owned(),
                "idx_sessions_book".to_owned()
            ]
        );
    }
}

#[cfg(test)]
mod v4_migration_tests {
    //! v3 → v4 preserves old rows, leaves the pre-migration v3 backup
    //! and sets up the new `mem_*`/`ai_*`/`furthest_*` schema in a single transaction.
    use super::*;

    const T: &str = "2026-11-11T10:00:00Z";

    fn v3_db() -> (tempfile::TempDir, PathBuf, Connection) {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("booksmith.db");
        let mut conn = open(&path).expect("open");
        migrate_with(
            &mut conn,
            None,
            &[
                Migration::Sql(MIGRATION_1),
                Migration::Rebuild(migration_2_rebuild),
                Migration::Sql(MIGRATION_3),
            ],
        )
        .expect("migrate to v3");
        assert_eq!(user_version(&conn).expect("version"), 3);
        conn.execute(
            "INSERT INTO books (
                id, file_path, path_key, file_name, format, file_size, quick_hash,
                title, sort_title, added_at, updated_at, status
             ) VALUES ('b1', 'C:\\kitap.pdf', 'c:\\kitap.pdf', 'kitap.pdf', 'pdf',
                       1024, 'quick-b1', 'Kitap', 'kitap', ?1, ?1, 'ok')",
            [T],
        )
        .expect("book");
        conn.execute(
            "INSERT INTO reading_progress (
                book_id, locator_json, anchored_hash, percent, page_label, updated_at
             ) VALUES ('b1', '{\"v\":1,\"type\":\"pdf\",\"page\":3}', 'quick-b1', 0.25, '3', ?1)",
            [T],
        )
        .expect("progress");
        (dir, path, conn)
    }

    #[test]
    fn v3_to_v4_preserves_every_old_row_and_writes_a_v3_backup() {
        let (dir, _path, mut conn) = v3_db();
        let backups = dir.path().join("backups");
        assert_eq!(
            migrate(&mut conn, Some(&backups)).expect("migrate to v4"),
            7
        );
        assert_eq!(user_version(&conn).expect("version"), 7);
        let title: String = conn
            .query_row("SELECT title FROM books WHERE id = 'b1'", [], |row| {
                row.get(0)
            })
            .expect("book survives");
        assert_eq!(title, "Kitap");
        let (percent, furthest): (f64, Option<i64>) = conn
            .query_row(
                "SELECT percent, furthest_ord FROM reading_progress WHERE book_id = 'b1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("progress survives");
        assert_eq!(percent, 0.25);
        assert_eq!(furthest, None);
        for table in [
            "mem_pages",
            "mem_lines",
            "mem_revisions",
            "mem_citations",
            "mem_links",
            "mem_proposals",
            "mem_suppress",
            "mem_pages_fts",
            "ai_profiles",
            "ai_conversations",
            "ai_messages",
            "ai_request_log",
        ] {
            let exists: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE name = ?1",
                    [table],
                    |row| row.get(0),
                )
                .expect("sqlite_master");
            assert_eq!(exists, 1, "{table}");
        }
        let names: Vec<String> = std::fs::read_dir(&backups)
            .expect("backups")
            .filter_map(Result::ok)
            .filter_map(|entry| entry.file_name().into_string().ok())
            .filter(|name| name.starts_with("booksmith-premigrate-v3-"))
            .collect();
        assert_eq!(names.len(), 1, "one pre-migration backup");
        let backup = Connection::open(backups.join(&names[0])).expect("backup");
        assert_eq!(schema_version(&backup).expect("backup version"), 3);
        let backup_books: i64 = backup
            .query_row("SELECT COUNT(*) FROM books WHERE id = 'b1'", [], |row| {
                row.get(0)
            })
            .expect("backup book");
        assert_eq!(backup_books, 1);
        let mem_in_backup: i64 = backup
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE name = 'mem_pages'",
                [],
                |row| row.get(0),
            )
            .expect("backup table");
        assert_eq!(mem_in_backup, 0);
    }

    #[test]
    fn empty_database_goes_straight_to_v4_without_a_backup() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("bos.db");
        let mut conn = open(&path).expect("open");
        assert_eq!(migrate(&mut conn, None).expect("migrate"), 7);
        assert_eq!(user_version(&conn).expect("version"), 7);
        let fts_exists: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE name = 'mem_pages_fts'",
                [],
                |row| row.get(0),
            )
            .expect("fts");
        assert_eq!(fts_exists, 1);
    }
}

#[cfg(test)]
mod v5_migration_tests {
    //! Return: v4 → v5 preserves old rows, leaves the pre-migration v4 backup
    //! and adds the three nullable columns in a single transaction.
    use super::*;

    const T: &str = "2026-11-17T10:00:00Z";

    fn v4_db() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("booksmith.db");
        let mut conn = open(&path).expect("open");
        migrate_with(
            &mut conn,
            None,
            &[
                Migration::Sql(MIGRATION_1),
                Migration::Rebuild(migration_2_rebuild),
                Migration::Sql(MIGRATION_3),
                Migration::Sql(MIGRATION_4),
            ],
        )
        .expect("migrate to v4");
        assert_eq!(user_version(&conn).expect("version"), 4);
        conn.execute(
            "INSERT INTO books (
                id, file_path, path_key, file_name, format, file_size, quick_hash,
                title, sort_title, added_at, updated_at, status
             ) VALUES ('b1', 'C:\\kitap.pdf', 'c:\\kitap.pdf', 'kitap.pdf', 'pdf',
                       1024, 'quick-b1', 'Kitap', 'kitap', ?1, ?1, 'ok')",
            [T],
        )
        .expect("book");
        conn.execute(
            "INSERT INTO reading_progress (
                book_id, locator_json, anchored_hash, percent, page_label, updated_at,
                furthest_locator_json, furthest_ord
             ) VALUES ('b1', '{\"v\":1,\"type\":\"pdf\",\"page\":3}', 'quick-b1', 0.25, '3', ?1,
                       '{\"v\":1,\"type\":\"pdf\",\"page\":5}', 5)",
            [T],
        )
        .expect("progress");
        (dir, conn)
    }

    fn has_column(conn: &Connection, column: &str) -> bool {
        let mut stmt = conn
            .prepare("SELECT name FROM pragma_table_info('reading_progress')")
            .expect("table_info");
        let names: Vec<String> = stmt
            .query_map([], |row| row.get(0))
            .expect("rows")
            .filter_map(Result::ok)
            .collect();
        names.iter().any(|name| name == column)
    }

    #[test]
    fn v4_to_v5_preserves_rows_adds_nullable_columns_and_writes_a_v4_backup() {
        let (dir, mut conn) = v4_db();
        let backups = dir.path().join("backups");
        assert_eq!(
            migrate(&mut conn, Some(&backups)).expect("migrate to latest"),
            7
        );
        assert_eq!(user_version(&conn).expect("version"), 7);

        let (percent, furthest, snippet, next_note, next_at): (
            f64,
            Option<i64>,
            Option<String>,
            Option<String>,
            Option<String>,
        ) = conn
            .query_row(
                "SELECT percent, furthest_ord, resume_snippet, next_note, next_note_at
                 FROM reading_progress WHERE book_id = 'b1'",
                [],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                    ))
                },
            )
            .expect("progress survives");
        assert_eq!(percent, 0.25);
        assert_eq!(furthest, Some(5), "v4 furthest_ord survives");
        assert_eq!((snippet, next_note, next_at), (None, None, None));

        let names: Vec<String> = std::fs::read_dir(&backups)
            .expect("backups")
            .filter_map(Result::ok)
            .filter_map(|entry| entry.file_name().into_string().ok())
            .filter(|name| name.starts_with("booksmith-premigrate-v4-"))
            .collect();
        assert_eq!(
            names.len(),
            1,
            "one pre-migration backup of the v4 database"
        );
        let backup = Connection::open(backups.join(&names[0])).expect("backup");
        assert_eq!(schema_version(&backup).expect("backup version"), 4);
        assert!(
            !has_column(&backup, "resume_snippet"),
            "the backup is the untouched v4 database"
        );
        let backup_rows: i64 = backup
            .query_row("SELECT COUNT(*) FROM reading_progress", [], |row| {
                row.get(0)
            })
            .expect("backup progress");
        assert_eq!(backup_rows, 1);
    }

    #[test]
    fn v4_to_v5_needs_a_backup_directory() {
        let (_dir, mut conn) = v4_db();
        match migrate(&mut conn, None) {
            Err(StoreError::Migration(message)) => {
                assert!(message.contains("backup directory"), "{message}");
            }
            other => panic!("expected a Migration error, got {other:?}"),
        }
        assert_eq!(
            user_version(&conn).expect("version"),
            4,
            "nothing was applied"
        );
        assert!(!has_column(&conn, "resume_snippet"));
    }

    #[test]
    fn empty_database_goes_straight_to_v5_with_the_columns() {
        let dir = tempfile::tempdir().expect("temp dir");
        let mut conn = open(&dir.path().join("bos.db")).expect("open");
        assert_eq!(migrate(&mut conn, None).expect("migrate"), 7);
        for column in ["resume_snippet", "next_note", "next_note_at"] {
            assert!(has_column(&conn, column), "{column}");
        }
    }
}

#[cfg(test)]
mod v6_migration_tests {
    //! Portable room: v5 → v6 adds only the `library_roots` table, preserves old rows
    //! and leaves the pre-migration v5 backup.
    use super::*;

    const T: &str = "2026-11-18T10:00:00Z";

    fn v5_db() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().expect("temp dir");
        let mut conn = open(&dir.path().join("booksmith.db")).expect("open");
        migrate_with(
            &mut conn,
            None,
            &[
                Migration::Sql(MIGRATION_1),
                Migration::Rebuild(migration_2_rebuild),
                Migration::Sql(MIGRATION_3),
                Migration::Sql(MIGRATION_4),
                Migration::Sql(MIGRATION_5),
            ],
        )
        .expect("migrate to v5");
        assert_eq!(user_version(&conn).expect("version"), 5);
        conn.execute(
            "INSERT INTO books (
                id, file_path, path_key, file_name, format, file_size, quick_hash,
                title, sort_title, added_at, updated_at, status
             ) VALUES ('b1', 'c:/kitap.pdf', 'c:/kitap.pdf', 'kitap.pdf', 'pdf',
                       1024, 'quick-b1', 'Kitap', 'kitap', ?1, ?1, 'ok')",
            [T],
        )
        .expect("book");
        conn.execute(
            "INSERT INTO annotations (
                id, book_id, kind, locator_json, anchored_hash, quote, note, created_at, updated_at
             ) VALUES ('n1', 'b1', 'highlight', '{\"v\":1,\"type\":\"pdf\",\"page\":2}',
                       'quick-b1', 'Işık', 'not', ?1, ?1)",
            [T],
        )
        .expect("note");
        conn.execute(
            "INSERT INTO reading_progress (
                book_id, locator_json, anchored_hash, percent, page_label, updated_at,
                furthest_locator_json, furthest_ord, resume_snippet, next_note, next_note_at
             ) VALUES ('b1', '{\"v\":1,\"type\":\"pdf\",\"page\":3}', 'quick-b1', 0.5, '3', ?1,
                       '{\"v\":1,\"type\":\"pdf\",\"page\":5}', 5, 'cümle', 'sonra', ?1)",
            [T],
        )
        .expect("progress");
        (dir, conn)
    }

    fn table_exists(conn: &Connection, name: &str) -> bool {
        conn.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
            [name],
            |row| row.get::<_, i64>(0),
        )
        .expect("sqlite_master")
            == 1
    }

    #[test]
    fn v5_to_v6_adds_library_roots_keeps_every_row_and_writes_a_v5_backup() {
        let (dir, mut conn) = v5_db();
        assert!(!table_exists(&conn, "library_roots"));
        let backups = dir.path().join("backups");

        assert_eq!(
            migrate(&mut conn, Some(&backups)).expect("migrate to v6"),
            7
        );
        assert_eq!(user_version(&conn).expect("version"), 7);
        assert!(table_exists(&conn, "library_roots"));
        assert_eq!(
            columns_of(&conn, "library_roots"),
            ["id", "path", "path_key", "added_at", "last_scan_at"]
        );

        let note: String = conn
            .query_row("SELECT note FROM annotations WHERE id = 'n1'", [], |row| {
                row.get(0)
            })
            .expect("note survives");
        let (percent, snippet, next_note): (f64, Option<String>, Option<String>) = conn
            .query_row(
                "SELECT percent, resume_snippet, next_note FROM reading_progress WHERE book_id = 'b1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .expect("progress survives");
        assert_eq!(note, "not");
        assert_eq!(percent, 0.5);
        assert_eq!(
            (snippet.as_deref(), next_note.as_deref()),
            (Some("cümle"), Some("sonra"))
        );

        let names: Vec<String> = std::fs::read_dir(&backups)
            .expect("backups")
            .filter_map(Result::ok)
            .filter_map(|entry| entry.file_name().into_string().ok())
            .filter(|name| name.starts_with("booksmith-premigrate-v5-"))
            .collect();
        assert_eq!(
            names.len(),
            1,
            "one pre-migration backup of the v5 database"
        );
        let backup = Connection::open(backups.join(&names[0])).expect("backup");
        assert_eq!(schema_version(&backup).expect("backup version"), 5);
        assert!(
            !table_exists(&backup, "library_roots"),
            "the backup is the untouched v5 database"
        );
    }

    #[test]
    fn v5_to_v6_needs_a_backup_directory_and_changes_nothing_without_it() {
        let (_dir, mut conn) = v5_db();
        match migrate(&mut conn, None) {
            Err(StoreError::Migration(message)) => assert!(message.contains("backup directory")),
            other => panic!("expected a Migration error, got {other:?}"),
        }
        assert_eq!(user_version(&conn).expect("version"), 5);
        assert!(!table_exists(&conn, "library_roots"));
    }

    #[test]
    fn library_roots_path_key_is_unique() {
        let dir = tempfile::tempdir().expect("temp dir");
        let mut conn = open(&dir.path().join("bos.db")).expect("open");
        assert_eq!(migrate(&mut conn, None).expect("migrate"), 7);
        let insert = |id: &str, key: &str| {
            conn.execute(
                "INSERT INTO library_roots (id, path, path_key, added_at) VALUES (?1, ?2, ?2, ?3)",
                rusqlite::params![id, key, T],
            )
        };
        insert("r1", "d:/kitaplar").expect("first");
        insert("r2", "d:/kitaplar").expect_err("the same folder twice is refused");
    }

    fn columns_of(conn: &Connection, table: &str) -> Vec<String> {
        let mut stmt = conn
            .prepare(&format!("PRAGMA table_info({table})"))
            .expect("table_info");
        stmt.query_map([], |row| row.get::<_, String>(1))
            .expect("rows")
            .collect::<Result<Vec<_>, _>>()
            .expect("collect")
    }
}

#[cfg(test)]
mod resilience_tests {
    //! Startup backup, corrupt/newer-version database, restore from backup.
    use super::*;
    use crate::recovery::{
        OpenFailure, OpenFailureKind, file_name_of, quarantine_and_restore, quarantine_database,
        restore_latest_backup,
    };
    use std::io::{Seek, SeekFrom, Write};

    const INSERT_BOOK: &str = "INSERT INTO books (
            id, file_path, path_key, file_name, format, file_size, quick_hash,
            title, sort_title, added_at, updated_at
         ) VALUES ('b1', 'C:/books/b1.pdf', 'c:/books/b1.pdf', 'b1.pdf', 'pdf',
                   1024, 'quick-b1', 'Book', 'book', '2026-10-29T10:00:00Z',
                   '2026-10-29T10:00:00Z')";

    /// A migrated database with one book; connection closed, WAL flushed.
    fn seeded_db(dir: &Path) -> PathBuf {
        let path = dir.join("booksmith.db");
        let mut conn = open(&path).expect("open");
        migrate(&mut conn, None).expect("migrate");
        conn.execute(INSERT_BOOK, []).expect("insert book");
        conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
            .expect("checkpoint");
        path
    }

    fn overwrite_byte(path: &Path, offset: u64) {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .open(path)
            .expect("open file for corruption");
        file.seek(SeekFrom::Start(offset)).expect("seek");
        file.write_all(&[0xFF]).expect("corrupt");
        file.sync_all().expect("sync");
    }

    fn book_count(conn: &Connection) -> u32 {
        conn.query_row("SELECT COUNT(*) FROM books", [], |row| row.get(0))
            .expect("count books")
    }

    fn file_names(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .expect("read dir")
            .map(|entry| {
                entry
                    .expect("entry")
                    .file_name()
                    .to_string_lossy()
                    .into_owned()
            })
            .collect();
        names.sort();
        names
    }

    fn suffixed(path: &Path, suffix: &str) -> PathBuf {
        let mut name = path.as_os_str().to_owned();
        name.push(suffix);
        PathBuf::from(name)
    }

    #[test]
    fn backup_names_are_matched_strictly() {
        assert_eq!(
            backup_stamp("booksmith-20261103-101530.db"),
            Some("20261103-101530")
        );
        for bad in [
            "booksmith-20261103-101530.db.tmp",
            "booksmith-20261103-10153.db",
            "booksmith-2026110X-101530.db",
            "booksmith-20261103_101530.db",
            "booksmith.db",
            "notes.db",
            "booksmith-latest.db",
        ] {
            assert_eq!(backup_stamp(bad), None, "{bad}");
        }
    }

    #[test]
    fn startup_backup_once_per_day_keeps_ten() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = seeded_db(dir.path());
        let conn = open(&path).expect("open");
        let backups = dir.path().join("backups");
        std::fs::create_dir_all(&backups).expect("backups dir");
        // 12 old days + files that do not match the pattern (these must not be touched).
        for day in 1..=12 {
            std::fs::write(
                backups.join(format!("booksmith-202001{day:02}-120000.db")),
                b"old",
            )
            .expect("old backup");
        }
        std::fs::write(backups.join("notes.db"), b"keep me").expect("foreign file");
        std::fs::write(backups.join("booksmith-latest.db"), b"keep me").expect("foreign file");

        let first = backup_on_start(&conn, &backups, 10)
            .expect("backup")
            .expect("first start of the day creates a backup");
        assert!(first.is_file());
        let snapshot = Connection::open(&first).expect("open backup");
        assert_eq!(book_count(&snapshot), 1, "backup carries the data");
        assert_eq!(schema_version(&snapshot).expect("version"), 7);

        // Second startup on the same day: no new backup.
        assert_eq!(backup_on_start(&conn, &backups, 10).expect("second"), None);

        let names = file_names(&backups);
        let kept = names
            .iter()
            .filter(|name| backup_stamp(name).is_some())
            .count();
        assert_eq!(kept, 10, "newest ten kept: {names:?}");
        assert!(
            !names.contains(&"booksmith-20200101-120000.db".to_owned()),
            "oldest pruned"
        );
        assert!(
            names.contains(&"booksmith-20200112-120000.db".to_owned()),
            "newer old backup kept"
        );
        let first_name = first.file_name().unwrap().to_string_lossy().into_owned();
        assert!(names.contains(&first_name));
        assert!(names.contains(&"notes.db".to_owned()), "foreign file kept");
        assert!(names.contains(&"booksmith-latest.db".to_owned()));
        assert!(
            !names.iter().any(|name| name.ends_with(".tmp")),
            "no temp file left: {names:?}"
        );
    }

    #[test]
    fn backup_on_start_skips_an_unmigrated_database() {
        let dir = tempfile::tempdir().expect("temp dir");
        let conn = open(&dir.path().join("booksmith.db")).expect("open");
        let backups = dir.path().join("backups");
        assert_eq!(backup_on_start(&conn, &backups, 10).expect("skip"), None);
        assert!(!backups.exists());
    }

    #[test]
    fn backup_on_start_removes_only_its_own_stale_tmp_files() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = seeded_db(dir.path());
        let conn = open(&path).expect("open");
        let backups = dir.path().join("backups");
        std::fs::create_dir_all(&backups).expect("backups dir");
        std::fs::write(backups.join("booksmith-20200101-120000.db.tmp"), b"half").expect("tmp");
        std::fs::write(backups.join("other.tmp"), b"mine").expect("foreign tmp");

        backup_on_start(&conn, &backups, 10).expect("backup");
        let names = file_names(&backups);
        assert!(!names.contains(&"booksmith-20200101-120000.db.tmp".to_owned()));
        assert!(names.contains(&"other.tmp".to_owned()));
    }

    #[test]
    fn corrupt_db_reports_recoverable_error() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = seeded_db(dir.path());
        overwrite_byte(&path, 100);

        let err = open(&path).expect_err("corrupt database must not open");
        let failure = OpenFailure::from_store_error(&err, &path);
        assert_eq!(failure.kind, OpenFailureKind::Corrupt);
        assert_eq!(failure.path, path);
        assert!(!failure.detail.is_empty());
    }

    #[test]
    fn a_non_database_file_is_reported_as_corrupt() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("booksmith.db");
        std::fs::write(&path, vec![0x41u8; 8192]).expect("garbage file");

        let err = open(&path).expect_err("garbage must not open");
        assert_eq!(
            OpenFailure::from_store_error(&err, &path).kind,
            OpenFailureKind::Corrupt
        );
    }

    #[test]
    fn quick_check_runs_once_for_the_startup_connection_pair() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = seeded_db(dir.path());

        // Honesty note: the counter is thread-local; this test shows that a single check runs on a
        // connection pair opened on the same thread. The "once per process" claim is structural:
        // in production `open` is called only from `open_library`, and the `bsasset` connection uses
        // `open_trusted`. If the file does not exist yet there is nothing to check, so the counter does not increase.
        // The app's two connections: writer `open`, reader `open_trusted`.
        let before = quick_check_runs_on_this_thread();
        let _writer = open(&path).expect("first connection");
        let _reader = open_trusted(&path).expect("second connection");
        let _reader2 = open_trusted(&path).expect("third connection");
        assert_eq!(
            quick_check_runs_on_this_thread() - before,
            1,
            "quick_check must run only on the first, checked connection"
        );
    }

    #[test]
    fn open_trusted_does_not_look_at_the_data_pages() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = seeded_db(dir.path());
        // Corrupt the root page of the `books` table (page 2): the schema page is intact,
        // the startup pragmas do not read this page; only quick_check sees it.
        overwrite_byte(&path, 4096);

        assert!(
            matches!(open(&path), Err(StoreError::Corrupt(_))),
            "the first (checked) connection must see the damage"
        );
        assert!(
            open_trusted(&path).is_ok(),
            "later connections skip quick_check"
        );
    }

    #[test]
    fn too_new_db_is_never_modified() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = seeded_db(dir.path());
        {
            let conn = open(&path).expect("open");
            conn.pragma_update(None, "user_version", 999)
                .expect("bump version");
            conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
                .expect("checkpoint");
        }
        let before = std::fs::read(&path).expect("read before");

        assert_eq!(peek_schema_version(&path), Some(999));
        // Store-level regression gate: even if it were opened and migrated by accident
        // it is rejected and the file does not change. (The app does not call `open` for TooNew;
        // the production path is src-tauri `too_new_db_is_reported_and_never_modified`.)
        let mut conn = open(&path).expect("open");
        assert!(matches!(
            migrate(&mut conn, Some(&dir.path().join("backups"))),
            Err(StoreError::Migration(_))
        ));
        drop(conn);

        assert_eq!(std::fs::read(&path).expect("read after"), before);
        assert!(
            !dir.path().join("backups").exists(),
            "a too-new database must not be backed up or touched"
        );
    }

    #[test]
    fn peek_schema_version_is_none_for_missing_and_garbage_files() {
        let dir = tempfile::tempdir().expect("temp dir");
        assert_eq!(peek_schema_version(&dir.path().join("missing.db")), None);
        let garbage = dir.path().join("garbage.db");
        std::fs::write(&garbage, vec![0x41u8; 8192]).expect("garbage");
        assert_eq!(peek_schema_version(&garbage), None);
    }

    #[test]
    fn restore_from_latest_backup_after_quarantine() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = seeded_db(dir.path());
        let backups = dir.path().join("backups");
        {
            let conn = open(&path).expect("open");
            backup_on_start(&conn, &backups, 10)
                .expect("backup")
                .expect("created");
        }
        overwrite_byte(&path, 100);
        assert!(matches!(open(&path), Err(StoreError::Corrupt(_))));
        let corrupted_bytes = std::fs::read(&path).expect("read corrupted");
        // A failed open cleans up its own -wal file; leave the residue
        // afterwards: it must be set aside, not leak into the restored database.
        std::fs::write(suffixed(&path, "-wal"), b"stale wal").expect("stale wal");

        let (quarantined, restored) =
            quarantine_and_restore(&path, &backups).expect("quarantine and restore");
        let restored = restored.expect("a backup was restored");

        // The corrupt file was not deleted, its name changed, its bytes are the same.
        let name = quarantined
            .file_name()
            .unwrap()
            .to_string_lossy()
            .into_owned();
        assert!(name.starts_with("booksmith.db.corrupt-"), "{name}");
        assert_eq!(
            std::fs::read(&quarantined).expect("read quarantined"),
            corrupted_bytes
        );
        assert_eq!(
            std::fs::read(suffixed(&quarantined, "-wal")).expect("wal moved"),
            b"stale wal"
        );
        assert!(!suffixed(&path, "-wal").exists());

        // The newest backup came back and the data is in place.
        assert!(restored.starts_with(&backups));
        let mut conn = open(&path).expect("restored database opens and passes quick_check");
        migrate(&mut conn, Some(&backups)).expect("restored database is current");
        assert_eq!(book_count(&conn), 1);
    }

    #[test]
    fn restore_skips_an_unusable_newest_backup() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = seeded_db(dir.path());
        let backups = dir.path().join("backups");
        let good = {
            let conn = open(&path).expect("open");
            backup_on_start(&conn, &backups, 10)
                .expect("backup")
                .expect("created")
        };
        // A newer but corrupt "backup".
        std::fs::write(
            backups.join("booksmith-20991231-235959.db"),
            vec![0x41u8; 8192],
        )
        .expect("bad backup");
        std::fs::remove_file(&path).expect("remove live db for the test");

        let used = restore_latest_backup(&path, &backups)
            .expect("restore")
            .expect("a usable backup exists");
        assert_eq!(used, good);
        assert_eq!(book_count(&open(&path).expect("open")), 1);
    }

    #[test]
    fn restore_without_any_backup_leaves_the_slot_empty() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = seeded_db(dir.path());
        overwrite_byte(&path, 100);

        let (quarantined, restored) =
            quarantine_and_restore(&path, &dir.path().join("backups")).expect("quarantine");
        assert_eq!(restored, None);
        assert!(quarantined.is_file());
        assert!(!path.exists(), "caller starts with a fresh library");
    }

    // ---- Fix round 1: written red first ----

    fn quarantined_names(dir: &Path) -> Vec<String> {
        file_names(dir)
            .into_iter()
            .filter(|name| name.contains(".corrupt-"))
            .collect()
    }

    /// If the -wal cannot be moved the main file must stay in place (otherwise the next
    /// open creates an empty file and deletes the orphan -wal).
    #[cfg(windows)]
    #[test]
    fn quarantine_failure_leaves_main_and_wal_in_place() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempfile::tempdir().expect("temp dir");
        let path = seeded_db(dir.path());
        let wal = suffixed(&path, "-wal");
        std::fs::write(&wal, b"wal bytes").expect("wal");
        let main_before = std::fs::read(&path).expect("read main");
        // Another process (AV/indexer) is holding the share by keeping it open.
        let locked = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(&wal)
            .expect("lock wal");

        let result = quarantine_database(&path, "20261103-101530");
        drop(locked);

        assert!(result.is_err(), "a locked -wal must fail the quarantine");
        assert_eq!(
            std::fs::read(&path).expect("main file must still be in place"),
            main_before
        );
        assert_eq!(std::fs::read(&wal).expect("wal in place"), b"wal bytes");
        assert!(quarantined_names(dir.path()).is_empty(), "nothing moved");
    }

    /// A failed open must not modify the damaged file or the -wal.
    #[test]
    fn failed_open_does_not_modify_a_damaged_database_or_its_wal() {
        let dir = tempfile::tempdir().expect("temp dir");
        let src = dir.path().join("src");
        let dst = dir.path().join("dst");
        std::fs::create_dir_all(&src).expect("src");
        std::fs::create_dir_all(&dst).expect("dst");
        let src_db = src.join("booksmith.db");
        let root_page: i64;
        {
            let mut conn = open(&src_db).expect("open");
            migrate(&mut conn, None).expect("migrate");
            conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
                .expect("checkpoint");
            // These books exist only in the -wal (no checkpoint).
            for n in 0..20 {
                conn.execute(
                    &INSERT_BOOK
                        .replace("'b1'", &format!("'w{n}'"))
                        .replace("c:/books/b1.pdf", &format!("c:/books/w{n}.pdf")),
                    [],
                )
                .expect("insert");
            }
            root_page = conn
                .query_row(
                    "SELECT rootpage FROM sqlite_master WHERE name = 'reading_progress'",
                    [],
                    |row| row.get(0),
                )
                .expect("root page");
            // Hot copy from a running connection: main file + the real -wal.
            std::fs::copy(&src_db, dst.join("booksmith.db")).expect("copy main");
            std::fs::copy(suffixed(&src_db, "-wal"), dst.join("booksmith.db-wal"))
                .expect("copy wal");
        }
        let path = dst.join("booksmith.db");
        let wal = suffixed(&path, "-wal");
        // Corrupt the root page of a table that was never written to the WAL.
        overwrite_byte(&path, (root_page as u64 - 1) * 4096);
        let main_before = std::fs::read(&path).expect("main before");
        let wal_before = std::fs::read(&wal).expect("wal before");
        assert!(wal_before.len() > 32, "the copied -wal carries frames");

        let err = open(&path).expect_err("damaged database must not open");
        assert!(matches!(err, StoreError::Corrupt(_)), "got {err:?}");

        assert_eq!(std::fs::read(&path).expect("main after"), main_before);
        assert_eq!(std::fs::read(&wal).expect("wal after"), wal_before);
    }

    /// If the copy stage fails the damaged file stays in place; an empty
    /// library is not silently created.
    #[test]
    fn restore_copy_failure_leaves_the_damaged_database_untouched() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = seeded_db(dir.path());
        let backups = dir.path().join("backups");
        {
            let conn = open(&path).expect("open");
            backup_on_start(&conn, &backups, 10)
                .expect("backup")
                .expect("created");
        }
        overwrite_byte(&path, 100);
        let damaged = std::fs::read(&path).expect("damaged bytes");
        // The copy target is a directory: the copy (and cleanup) fails.
        std::fs::create_dir(suffixed(&path, ".restore-tmp")).expect("blocking dir");

        let result = quarantine_and_restore(&path, &backups);

        assert!(result.is_err(), "copy failure must be an explicit error");
        assert_eq!(
            std::fs::read(&path).expect("damaged file must still be in place"),
            damaged
        );
        assert!(quarantined_names(dir.path()).is_empty(), "nothing moved");
    }

    // ---- Fix round 1: rollback and path leakage ----

    /// A fake that fails on call number `fail_on` (1-based) and really
    /// renames on the others.
    fn failing_rename(fail_on: usize) -> impl FnMut(&Path, &Path) -> std::io::Result<()> {
        let mut calls = 0;
        move |from, to| {
            calls += 1;
            if calls == fail_on {
                return Err(std::io::Error::other("injected rename failure"));
            }
            std::fs::rename(from, to)
        }
    }

    fn db_with_sidecars(dir: &Path) -> (PathBuf, Vec<(PathBuf, Vec<u8>)>) {
        let path = seeded_db(dir);
        std::fs::write(suffixed(&path, "-wal"), b"wal bytes").expect("wal");
        std::fs::write(suffixed(&path, "-shm"), b"shm bytes").expect("shm");
        let files = [
            path.clone(),
            suffixed(&path, "-wal"),
            suffixed(&path, "-shm"),
        ]
        .into_iter()
        .map(|file| {
            let bytes = std::fs::read(&file).expect("read");
            (file, bytes)
        })
        .collect();
        (path, files)
    }

    #[test]
    fn quarantine_moves_sidecars_first_and_main_last() {
        let dir = tempfile::tempdir().expect("temp dir");
        let (path, _) = db_with_sidecars(dir.path());
        let mut order = Vec::new();
        let mut recorder = |from: &Path, to: &Path| {
            order.push(file_name_of(from));
            std::fs::rename(from, to)
        };
        crate::recovery::quarantine_with(&path, "20261103-101530", &mut recorder)
            .expect("quarantine");
        assert_eq!(
            order,
            ["booksmith.db-wal", "booksmith.db-shm", "booksmith.db"]
        );
    }

    #[test]
    fn quarantine_rolls_back_whichever_step_fails() {
        // 1: -wal, 2: -shm, 3: main file.
        for fail_on in 1..=3 {
            let dir = tempfile::tempdir().expect("temp dir");
            let (path, files) = db_with_sidecars(dir.path());

            let result = crate::recovery::quarantine_with(
                &path,
                "20261103-101530",
                &mut failing_rename(fail_on),
            );

            assert!(result.is_err(), "step {fail_on} must fail the quarantine");
            for (file, bytes) in &files {
                assert_eq!(
                    &std::fs::read(file).unwrap_or_else(|_| {
                        panic!(
                            "step {fail_on}: {} must be back in place",
                            file_name_of(file)
                        )
                    }),
                    bytes
                );
            }
            assert!(
                quarantined_names(dir.path()).is_empty(),
                "step {fail_on}: nothing may stay moved: {:?}",
                file_names(dir.path())
            );
        }
    }

    #[test]
    fn restore_put_in_place_failure_undoes_the_quarantine() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = seeded_db(dir.path());
        let backups = dir.path().join("backups");
        {
            let conn = open(&path).expect("open");
            backup_on_start(&conn, &backups, 10)
                .expect("backup")
                .expect("created");
        }
        overwrite_byte(&path, 100);
        let damaged = std::fs::read(&path).expect("damaged");

        // Calls: 1 = main file set aside (no side files), 2 = copy put in place.
        let result =
            crate::recovery::quarantine_and_restore_with(&path, &backups, &mut failing_rename(2));

        assert!(result.is_err());
        assert_eq!(std::fs::read(&path).expect("back in place"), damaged);
        assert!(quarantined_names(dir.path()).is_empty());
        assert!(
            !suffixed(&path, ".restore-tmp").exists(),
            "own temp copy cleaned up"
        );
    }

    #[test]
    fn failure_messages_and_logs_never_carry_a_directory_path() {
        let dir = tempfile::tempdir().expect("temp dir");
        let secret = dir.path().join("SECRET_USER_DIR");
        std::fs::create_dir_all(&secret).expect("secret dir");
        let path = seeded_db(&secret);
        overwrite_byte(&path, 100);

        let err = open(&path).expect_err("corrupt");
        let failure = OpenFailure::from_store_error(&err, &path);
        let too_new = OpenFailure::too_new(&path, 999);
        let io = OpenFailure::io(&path, &std::io::Error::other("boom"));
        // Conflicting target and missing file errors must not carry a path either.
        let first = quarantine_database(&path, "20261103-101530").expect("quarantine");
        std::fs::write(&path, b"new").expect("new file");
        let clash = quarantine_database(&path, "20261103-101530").expect_err("clash");
        let missing = quarantine_database(&secret.join("nope.db"), "x").expect_err("missing");
        let live = restore_latest_backup(&path, &secret).expect_err("live file");

        for text in [
            failure.to_string(),
            failure.detail.clone(),
            too_new.to_string(),
            io.to_string(),
            clash.to_string(),
            missing.to_string(),
            live.to_string(),
        ] {
            assert!(!text.contains("SECRET_USER_DIR"), "path leaked: {text}");
        }
        assert!(first.is_file());
    }

    // ---- Fix round 2: written red first ----

    /// A fake that fails on the given (1-based) calls.
    fn failing_renames(
        fail_on: &'static [usize],
    ) -> impl FnMut(&Path, &Path) -> std::io::Result<()> {
        let mut calls = 0;
        move |from, to| {
            calls += 1;
            if fail_on.contains(&calls) {
                return Err(std::io::Error::other("injected rename failure"));
            }
            std::fs::rename(from, to)
        }
    }

    /// If placement AND the main file's rollback both fail, side files must not come back
    /// under the live name (empty slot + orphan -wal = SQLite deletes the WAL
    /// on the next open).
    #[test]
    fn double_failure_never_leaves_an_orphan_wal_under_the_live_name() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = seeded_db(dir.path());
        let backups = dir.path().join("backups");
        {
            let conn = open(&path).expect("open");
            backup_on_start(&conn, &backups, 10)
                .expect("backup")
                .expect("created");
        }
        overwrite_byte(&path, 100);
        std::fs::write(suffixed(&path, "-wal"), b"wal bytes").expect("wal");
        std::fs::write(suffixed(&path, "-shm"), b"shm bytes").expect("shm");

        // 1: -wal, 2: -shm, 3: main file set aside; 4: copy put in place (fails);
        // 5: main file rollback (fails).
        let result = crate::recovery::quarantine_and_restore_with(
            &path,
            &backups,
            &mut failing_renames(&[4, 5]),
        );

        assert!(result.is_err());
        assert!(
            !suffixed(&path, "-wal").exists() && !suffixed(&path, "-shm").exists(),
            "no sidecar may be left under the live name: {:?}",
            file_names(dir.path())
        );
        // Nothing was deleted: all three are set aside under the .corrupt- name.
        let kept = quarantined_names(dir.path());
        assert_eq!(kept.len(), 3, "main + wal + shm kept together: {kept:?}");
    }

    #[test]
    fn double_failure_reports_every_stranded_file() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = seeded_db(dir.path());
        let backups = dir.path().join("backups");
        {
            let conn = open(&path).expect("open");
            backup_on_start(&conn, &backups, 10)
                .expect("backup")
                .expect("created");
        }
        overwrite_byte(&path, 100);
        std::fs::write(suffixed(&path, "-wal"), b"wal bytes").expect("wal");
        std::fs::write(suffixed(&path, "-shm"), b"shm bytes").expect("shm");

        let failure = crate::recovery::quarantine_and_restore_with(
            &path,
            &backups,
            &mut failing_renames(&[4, 5]),
        )
        .expect_err("double failure");

        assert_eq!(failure.stranded.len(), 3, "main, -wal and -shm");
        let mut names: Vec<String> = failure.stranded.iter().map(|p| file_name_of(p)).collect();
        names.sort();
        assert!(
            names.iter().all(|name| name.contains(".corrupt-")),
            "{names:?}"
        );
        for stranded in &failure.stranded {
            assert!(stranded.is_file(), "stranded files exist on disk");
            assert_eq!(stranded.parent(), path.parent(), "next to the original");
        }
        // The log text carries no path.
        assert!(
            !failure
                .to_string()
                .contains(dir.path().to_string_lossy().as_ref())
        );
        // If only placement fails (rollback works) nothing is left set aside.
        assert_eq!(failure.stranded.len(), quarantined_names(dir.path()).len());
    }

    #[test]
    fn orphan_sidecar_is_flagged_only_without_a_main_file() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("booksmith.db");
        assert!(
            crate::recovery::orphan_sidecar(&path).is_none(),
            "nothing there"
        );

        std::fs::write(suffixed(&path, "-wal"), b"x").expect("wal");
        let orphan = crate::recovery::orphan_sidecar(&path).expect("orphan -wal");
        assert_eq!(orphan.kind, OpenFailureKind::OrphanWal);
        assert!(
            !orphan
                .detail
                .contains(dir.path().to_string_lossy().as_ref())
        );

        // If the main file exists the -wal is normal.
        std::fs::write(&path, b"").expect("main");
        assert!(crate::recovery::orphan_sidecar(&path).is_none());
    }

    #[test]
    fn open_refuses_to_start_over_an_orphan_wal() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("booksmith.db");
        std::fs::write(suffixed(&path, "-wal"), b"committed").expect("wal");

        assert!(open(&path).is_err());
        assert_eq!(
            std::fs::read(suffixed(&path, "-wal")).expect("wal kept"),
            b"committed"
        );
        assert!(!path.exists());
    }

    #[test]
    fn stale_restore_tmp_is_discarded_but_nothing_else() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = seeded_db(dir.path());
        let main_before = std::fs::read(&path).expect("main");
        std::fs::write(suffixed(&path, ".restore-tmp"), b"half a copy").expect("tmp");
        std::fs::write(dir.path().join("booksmith.db.restore-tmp.keep"), b"other").expect("other");
        std::fs::create_dir(dir.path().join("notes")).expect("dir");

        crate::recovery::discard_stale_restore_tmp(&path);

        assert!(!suffixed(&path, ".restore-tmp").exists());
        assert_eq!(
            std::fs::read(&path).expect("live db untouched"),
            main_before
        );
        assert!(dir.path().join("booksmith.db.restore-tmp.keep").exists());
        assert!(dir.path().join("notes").is_dir());
    }
    #[test]
    fn restore_and_quarantine_never_overwrite() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = seeded_db(dir.path());
        let backups = dir.path().join("backups");
        // With the live file in place the restore is rejected.
        assert!(restore_latest_backup(&path, &backups).is_err());
        // A second set-aside with the same stamp does not overwrite the first.
        let first = quarantine_database(&path, "20261103-101530").expect("quarantine");
        std::fs::write(&path, b"new").expect("new file");
        assert!(quarantine_database(&path, "20261103-101530").is_err());
        assert!(first.is_file());
        assert_eq!(std::fs::read(&path).expect("untouched"), b"new");
    }
}

#[cfg(test)]
mod v7_migration_tests {
    //! Series inference: v6 → v7 adds only the `books.series_off` column, preserves old rows and
    //! leaves the pre-migration v6 backup.
    use super::*;

    const T: &str = "2026-11-18T10:00:00Z";

    fn v6_db() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().expect("temp dir");
        let mut conn = open(&dir.path().join("booksmith.db")).expect("open");
        migrate_with(
            &mut conn,
            None,
            &[
                Migration::Sql(MIGRATION_1),
                Migration::Rebuild(migration_2_rebuild),
                Migration::Sql(MIGRATION_3),
                Migration::Sql(MIGRATION_4),
                Migration::Sql(MIGRATION_5),
                Migration::Sql(MIGRATION_6),
            ],
        )
        .expect("migrate to v6");
        assert_eq!(user_version(&conn).expect("version"), 6);
        conn.execute(
            "INSERT INTO books (
                id, file_path, path_key, file_name, format, file_size, quick_hash,
                title, series, volume, sort_title, added_at, updated_at, status
             ) VALUES ('b1', 'c:/seri-1.cbz', 'c:/seri-1.cbz', 'seri-1.cbz', 'cbz',
                       1024, 'quick-b1', 'Seri 1', 'Elle Seri', '4', 'seri 1', ?1, ?1, 'ok')",
            [T],
        )
        .expect("book");
        (dir, conn)
    }

    fn has_series_off(conn: &Connection) -> bool {
        let mut stmt = conn.prepare("PRAGMA table_info(books)").expect("pragma");
        stmt.query_map([], |row| row.get::<_, String>(1))
            .expect("rows")
            .filter_map(Result::ok)
            .any(|name| name == "series_off")
    }

    #[test]
    fn v6_to_v7_adds_series_off_keeps_every_row_and_writes_a_v6_backup() {
        let (dir, mut conn) = v6_db();
        assert!(!has_series_off(&conn));
        let backups = dir.path().join("backups");
        assert_eq!(migrate(&mut conn, Some(&backups)).expect("migrate"), 7);
        assert_eq!(user_version(&conn).expect("version"), 7);
        assert!(has_series_off(&conn));
        let (title, series, volume, off): (String, Option<String>, Option<String>, i64) = conn
            .query_row(
                "SELECT title, series, volume, series_off FROM books WHERE id = 'b1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .expect("row survives");
        assert_eq!(title, "Seri 1");
        assert_eq!(
            series.as_deref(),
            Some("Elle Seri"),
            "elle yazılan ad korunur"
        );
        assert_eq!(volume.as_deref(), Some("4"));
        assert_eq!(off, 0, "eski satırlar otomatiktir");

        let names: Vec<String> = std::fs::read_dir(&backups)
            .expect("backups")
            .filter_map(Result::ok)
            .filter_map(|entry| entry.file_name().into_string().ok())
            .filter(|name| name.starts_with("booksmith-premigrate-v6-"))
            .collect();
        assert_eq!(
            names.len(),
            1,
            "one pre-migration backup of the v6 database"
        );
        let backup = Connection::open(backups.join(&names[0])).expect("backup");
        assert_eq!(schema_version(&backup).expect("backup version"), 6);
        assert!(
            !has_series_off(&backup),
            "the backup is the untouched v6 database"
        );
    }

    #[test]
    fn v6_to_v7_needs_a_backup_directory_and_changes_nothing_without_it() {
        let (_dir, mut conn) = v6_db();
        match migrate(&mut conn, None) {
            Err(StoreError::Migration(message)) => assert!(message.contains("backup directory")),
            other => panic!("expected a Migration error, got {other:?}"),
        }
        assert_eq!(user_version(&conn).expect("version"), 6);
        assert!(!has_series_off(&conn));
    }

    #[test]
    fn series_off_only_accepts_zero_or_one() {
        let (dir, mut conn) = v6_db();
        migrate(&mut conn, Some(&dir.path().join("backups"))).expect("migrate");
        conn.execute("UPDATE books SET series_off = 1 WHERE id = 'b1'", [])
            .expect("opt out");
        conn.execute("UPDATE books SET series_off = 2 WHERE id = 'b1'", [])
            .expect_err("only 0 or 1");
    }
}

/// Old schema + **uncheckpointed WAL** (an earlier bug): an old build
/// terminates without closing before the next startup; the main file is only a header
/// (user_version 0, no tables), all data is in the `-wal`. Every old version must
/// migrate from this state to v7 without data loss. The data is synthetic.
#[cfg(test)]
mod uncheckpointed_wal_tests {
    use super::*;
    use crate::annotations::{NewAnnotation, insert_annotation};

    const T: &str = "2026-11-19T10:00:00Z";

    /// The first `version` steps of `MIGRATIONS` applied, WAL on a live connection.
    fn old_db_with_live_wal(dir: &Path, version: u32) -> Connection {
        let mut conn = open(&dir.join("booksmith.db")).expect("open");
        // No close/automatic checkpoint: the data stays only in the WAL.
        conn.pragma_update(None, "wal_autocheckpoint", 0)
            .expect("disable autocheckpoint");
        migrate_with(&mut conn, None, &MIGRATIONS[..version as usize]).expect("old schema");
        assert_eq!(user_version(&conn).expect("version"), version);
        if version >= 1 {
            seed_rows(&mut conn);
        }
        conn
    }

    /// 3 books, 2 notes (FTS included), 2 progress rows: with columns valid in each version.
    fn seed_rows(conn: &mut Connection) {
        for id in ["b1", "b2", "b3"] {
            conn.execute(
                "INSERT INTO books (
                    id, file_path, path_key, file_name, format, file_size, quick_hash,
                    title, sort_title, added_at, updated_at, status
                 ) VALUES (?1, ?2, ?3, ?4, 'pdf', 1024, ?5, 'Kitap', 'kitap', ?6, ?6, 'ok')",
                rusqlite::params![
                    id,
                    format!("C:\\bs-fixture\\{id}.pdf"),
                    format!("c:\\bs-fixture\\{id}.pdf"),
                    format!("{id}.pdf"),
                    format!("quick-{id}"),
                    T,
                ],
            )
            .expect("book");
        }
        for (id, book) in [("a1", "b1"), ("a2", "b2")] {
            insert_annotation(
                conn,
                &NewAnnotation {
                    id: id.to_owned(),
                    book_id: book.to_owned(),
                    kind: "highlight".to_owned(),
                    locator_json: r#"{"v":1,"type":"pdf","page":3}"#.to_owned(),
                    anchored_hash: format!("quick-{book}"),
                    quote: Some("Işık yayıldı".to_owned()),
                    note: Some("Kâğıt notu".to_owned()),
                    color: Some("yellow".to_owned()),
                    style: Some("marker".to_owned()),
                    created_at: T.to_owned(),
                    updated_at: T.to_owned(),
                },
            )
            .expect("annotation");
        }
        for (book, page) in [("b1", 12), ("b2", 3)] {
            seed_old_progress(
                conn,
                book,
                &format!(r#"{{"v":1,"type":"pdf","page":{page}}}"#),
                0.25,
                &page.to_string(),
                T,
            );
        }
    }

    fn count(conn: &Connection, table: &str) -> i64 {
        conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
            row.get(0)
        })
        .expect("count")
    }

    /// The file set left by a crashed process: main file + `-wal` (+ old `-shm`).
    /// Copied while the source connection is open, i.e. the uncheckpointed state of the WAL.
    fn crash_copy(src: &Path, dst: &Path, with_shm: bool) {
        let suffixes: &[&str] = if with_shm {
            &["", "-wal", "-shm"]
        } else {
            &["", "-wal"]
        };
        for suffix in suffixes {
            let name = format!("booksmith.db{suffix}");
            std::fs::copy(src.join(&name), dst.join(&name)).expect("copy crashed file set");
        }
    }

    fn assert_migrates_after_crash(version: u32, with_shm: bool) {
        let src = tempfile::tempdir().expect("src dir");
        let live = old_db_with_live_wal(src.path(), version);
        let dst = tempfile::tempdir().expect("dst dir");
        crash_copy(src.path(), dst.path(), with_shm);
        drop(live);

        let db = dst.path().join("booksmith.db");
        let backups = dst.path().join("backups");
        if version >= 1 {
            let wal = std::fs::metadata(dst.path().join("booksmith.db-wal"))
                .expect("wal exists")
                .len();
            let main = std::fs::metadata(&db).expect("main exists").len();
            assert!(
                wal > main,
                "v{version}: the data must live in the WAL (wal {wal}, main {main})"
            );
        }
        // The app's startup order (`open_library`): peek, open, migrate.
        assert_eq!(
            peek_schema_version(&db),
            Some(version),
            "v{version}: peek reads the version through the WAL"
        );
        let mut conn = open(&db).expect("open the crashed database");
        assert_eq!(migrate(&mut conn, Some(&backups)).expect("migrate"), 7);
        assert_eq!(user_version(&conn).expect("version"), LATEST_SCHEMA_VERSION);
        let integrity: String = conn
            .query_row("PRAGMA integrity_check", [], |row| row.get(0))
            .expect("integrity");
        assert_eq!(integrity, "ok", "v{version}");
        let violations: i64 = conn
            .query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |row| {
                row.get(0)
            })
            .expect("fk check");
        assert_eq!(violations, 0, "v{version}");

        if version >= 1 {
            assert_eq!(count(&conn, "books"), 3, "v{version}");
            assert_eq!(count(&conn, "annotations"), 2, "v{version}");
            assert_eq!(count(&conn, "reading_progress"), 2, "v{version}");
            assert_eq!(count(&conn, "annotations_fts"), 2, "v{version}: FTS rows");
            let migration_backups: Vec<String> = std::fs::read_dir(&backups)
                .expect("backups dir")
                .filter_map(Result::ok)
                .filter_map(|entry| entry.file_name().into_string().ok())
                .filter(|name| name.starts_with(&format!("booksmith-premigrate-v{version}-")))
                .collect();
            assert_eq!(migration_backups.len(), 1, "v{version}: one safety copy");
            let copy = Connection::open_with_flags(
                backups.join(&migration_backups[0]),
                OpenFlags::SQLITE_OPEN_READ_ONLY,
            )
            .expect("backup opens");
            assert_eq!(user_version(&copy).expect("backup version"), version);
            assert_eq!(
                count(&copy, "books"),
                3,
                "the backup includes WAL-only rows"
            );
            assert_eq!(count(&copy, "annotations"), 2);
        } else {
            assert_eq!(count(&conn, "books"), 0, "fresh library");
            assert!(!backups.exists(), "v0: nothing to back up");
        }
        // A real write also works after the migration.
        conn.execute(
            "INSERT INTO settings (key, value_json, updated_at) VALUES ('k', '1', ?1)",
            [T],
        )
        .expect("write after migration");
    }

    #[test]
    fn every_old_schema_with_an_uncheckpointed_wal_migrates_to_the_latest() {
        for version in 0..LATEST_SCHEMA_VERSION {
            assert_migrates_after_crash(version, false);
        }
    }

    #[test]
    fn every_old_schema_with_an_uncheckpointed_wal_and_a_stale_shm_migrates_to_the_latest() {
        for version in 0..LATEST_SCHEMA_VERSION {
            assert_migrates_after_crash(version, true);
        }
    }

    #[test]
    fn a_failed_upgrade_keeps_the_wal_only_data_intact() {
        // If the upgrade fails (here: a fake backup verifier that always fails) the old
        // data is read from the WAL as it was and migrates again on the next startup.
        let src = tempfile::tempdir().expect("src dir");
        let live = old_db_with_live_wal(src.path(), 2);
        let dst = tempfile::tempdir().expect("dst dir");
        crash_copy(src.path(), dst.path(), true);
        drop(live);
        let db = dst.path().join("booksmith.db");
        let backups = dst.path().join("backups");
        let mut conn = open(&db).expect("open");
        let refused = migrate_checked(&mut conn, Some(&backups), MIGRATIONS, |_, _, _| {
            Err(StoreError::BackupVerification("injected".to_owned()))
        });
        assert!(matches!(refused, Err(StoreError::BackupVerification(_))));
        assert_eq!(user_version(&conn).expect("still v2"), 2);
        assert_eq!(count(&conn, "books"), 3);
        drop(conn);
        let mut again = open(&db).expect("reopen");
        assert_eq!(migrate(&mut again, Some(&backups)).expect("retry"), 7);
        assert_eq!(count(&again, "books"), 3);
        assert_eq!(count(&again, "annotations"), 2);
    }
}
