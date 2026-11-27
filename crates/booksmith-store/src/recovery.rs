//! Startup-failure classification, setting a corrupt database aside and
//! restoring from backup.
//!
//! This module is **pure file logic**: the dialog, language and restart
//! decision belong to the caller (`src-tauri`). Invariant: no path deletes
//! user data. "Setting aside" is a rename (`booksmith.db` →
//! `booksmith.db.corrupt-<time>`; the `-wal`/`-shm` side files move
//! with a matching name, otherwise the old WAL would be applied to the restored database
//! and corrupt it).

use std::fmt;
use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags};

use crate::StoreError;
use crate::store::{
    LATEST_SCHEMA_VERSION, is_corruption_error, list_backups, local_stamp, schema_version,
};

/// Why startup failed; determines which options are offered to the
/// user.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpenFailureKind {
    /// The file is corrupt: setting it aside and restoring from backup is suggested.
    Corrupt,
    /// The file carries a schema newer than this version: inform only, do not touch.
    TooNew,
    /// The main file is missing but `-wal`/`-shm` exist: if a new database were created SQLite
    /// would delete the orphan `-wal` (committed records). Nothing is done.
    OrphanWal,
    /// The files are in use by another process (`SQLITE_BUSY`/`LOCKED`,
    /// Windows sharing violation): another running BookSmith, a sync or
    /// backup tool. Nothing changed; closing it and retrying is enough.
    Locked,
    /// The file or folder is not writable (permission denied, read-only file,
    /// side file that cannot be opened).
    Permission,
    /// Disk full (`SQLITE_FULL`, `ERROR_DISK_FULL`).
    DiskFull,
    /// The schema upgrade (migration) or the backup verification before it failed.
    /// The upgrade is in a single transaction: the database stayed as it was.
    Upgrade,
    /// Everything else (unexpected SQLite/I/O error). Technical
    /// detail is shown to the user; it does not say "disk/permission".
    Io,
}

/// Win32 error codes: access denied, sharing violation, lock violation, disk full.
const ERROR_ACCESS_DENIED: i32 = 5;
const ERROR_SHARING_VIOLATION: i32 = 32;
const ERROR_LOCK_VIOLATION: i32 = 33;
const ERROR_DISK_FULL: i32 = 112;

fn classify_io(err: &std::io::Error) -> OpenFailureKind {
    use std::io::ErrorKind;
    match err.raw_os_error() {
        Some(ERROR_ACCESS_DENIED) => return OpenFailureKind::Permission,
        Some(ERROR_SHARING_VIOLATION | ERROR_LOCK_VIOLATION) => return OpenFailureKind::Locked,
        Some(ERROR_DISK_FULL) => return OpenFailureKind::DiskFull,
        _ => {}
    }
    match err.kind() {
        ErrorKind::PermissionDenied | ErrorKind::ReadOnlyFilesystem => OpenFailureKind::Permission,
        ErrorKind::StorageFull => OpenFailureKind::DiskFull,
        _ => OpenFailureKind::Io,
    }
}

fn classify_sqlite(err: &rusqlite::Error) -> OpenFailureKind {
    use rusqlite::ErrorCode;
    match err {
        rusqlite::Error::SqliteFailure(inner, _) => match inner.code {
            ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked => OpenFailureKind::Locked,
            ErrorCode::ReadOnly | ErrorCode::PermissionDenied | ErrorCode::CannotOpen => {
                OpenFailureKind::Permission
            }
            ErrorCode::DiskFull => OpenFailureKind::DiskFull,
            _ => OpenFailureKind::Io,
        },
        _ => OpenFailureKind::Io,
    }
}

/// Startup failure: class, the database path involved and developer/log detail.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenFailure {
    pub kind: OpenFailureKind,
    pub path: PathBuf,
    /// English technical detail; does not replace the user message.
    pub detail: String,
}

impl OpenFailure {
    /// Classifies a [`StoreError`]: corruption → `Corrupt`; lock, permission and disk
    /// full are separate classes (correct guidance for the user); upgrade failure
    /// → `Upgrade`; everything else `Io`. Only genuine permission/disk errors
    /// get that message (an earlier bug: every error said "disk/permission").
    /// A newer schema version is not a separate kind in `StoreError`; the caller
    /// reports it explicitly with [`OpenFailure::too_new`].
    pub fn from_store_error(err: &StoreError, path: &Path) -> Self {
        let kind = match err {
            StoreError::Corrupt(_) => OpenFailureKind::Corrupt,
            StoreError::Sqlite(inner) if is_corruption_error(inner) => OpenFailureKind::Corrupt,
            StoreError::Sqlite(inner) => classify_sqlite(inner),
            StoreError::Io(inner) => classify_io(inner),
            StoreError::Migration(_) | StoreError::BackupVerification(_) => {
                OpenFailureKind::Upgrade
            }
            _ => OpenFailureKind::Io,
        };
        Self {
            kind,
            path: path.to_path_buf(),
            detail: err.to_string(),
        }
    }

    /// Like [`from_store_error`](Self::from_store_error), but for an error that
    /// occurs while opening the connection: there is no migration at this stage; `Migration`-kind
    /// errors such as "could not switch to WAL" count as `Io`, not `Upgrade` (the detail is
    /// shown to the user).
    pub fn from_open_error(err: &StoreError, path: &Path) -> Self {
        let mut failure = Self::from_store_error(err, path);
        if failure.kind == OpenFailureKind::Upgrade {
            failure.kind = OpenFailureKind::Io;
        }
        failure
    }

    /// Like [`from_store_error`](Self::from_store_error), but for an error that
    /// occurs during migration: lock/permission/disk classes are preserved, everything else
    /// (constraint violation, backup could not be written, SQL error) counts as `Upgrade`.
    pub fn from_upgrade_error(err: &StoreError, path: &Path) -> Self {
        let mut failure = Self::from_store_error(err, path);
        if failure.kind == OpenFailureKind::Io {
            failure.kind = OpenFailureKind::Upgrade;
        }
        failure
    }

    /// The file carries a newer schema version than supported.
    pub fn too_new(path: &Path, found: u32) -> Self {
        Self {
            kind: OpenFailureKind::TooNew,
            path: path.to_path_buf(),
            detail: format!(
                "database schema version {found} is newer than supported version {LATEST_SCHEMA_VERSION}"
            ),
        }
    }

    /// File system error (e.g. the data directory could not be created).
    pub fn io(path: &Path, err: &std::io::Error) -> Self {
        Self {
            kind: classify_io(err),
            path: path.to_path_buf(),
            detail: err.to_string(),
        }
    }
}

/// File name only: the full path does not enter logs and error details
/// (personal path leakage).
pub fn file_name_of(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// Log line: class + file name only + detail. Contains no path.
impl fmt::Display for OpenFailure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "could not open {} ({:?}): {}",
            file_name_of(&self.path),
            self.kind,
            self.detail
        )
    }
}

impl std::error::Error for OpenFailure {}

/// Side file (`-wal`, `-shm`) path: appends to the end of the file name.
fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

fn io_error(kind: std::io::ErrorKind, message: String) -> StoreError {
    StoreError::Io(std::io::Error::new(kind, message))
}

/// If the main file (`db_path`) is missing but a `-wal`/`-shm` side file exists, startup
/// is refused. If a new database were opened in such a directory SQLite would **delete** the `-wal`
/// that does not match the new empty main file; the committed records inside it
/// would be silently lost. Orphan side files are never touched.
pub fn orphan_sidecar(db_path: &Path) -> Option<OpenFailure> {
    if db_path.exists() {
        return None;
    }
    ["-wal", "-shm"].into_iter().find_map(|suffix| {
        let sidecar = with_suffix(db_path, suffix);
        sidecar.exists().then(|| OpenFailure {
            kind: OpenFailureKind::OrphanWal,
            path: db_path.to_path_buf(),
            detail: format!(
                "{} exists without {}; refusing to create a new database",
                file_name_of(&sidecar),
                file_name_of(db_path)
            ),
        })
    })
}

/// Deletes the `<db>.restore-tmp` copy left over from an interrupted recovery. Only
/// this exact name (`booksmith.db.restore-tmp`) and only if it is a file; does not touch the live
/// database or other files. Logs if it cannot be deleted.
pub fn discard_stale_restore_tmp(db_path: &Path) {
    let tmp = with_suffix(db_path, ".restore-tmp");
    if tmp != db_path
        && tmp.is_file()
        && let Err(err) = std::fs::remove_file(&tmp)
    {
        eprintln!(
            "booksmith: could not remove stale {}: {err}",
            file_name_of(&tmp)
        );
    }
}

/// Recovery/set-aside error: the original error + files still **left aside**
/// under the `.corrupt-` name (that could not be rolled back). If `stranded` is empty nothing has changed.
/// The caller uses it to tell the user which file is where.
#[derive(Debug)]
pub struct RecoveryError {
    pub error: StoreError,
    /// Current paths of the files that were set aside and could not be moved back.
    pub stranded: Vec<PathBuf>,
}

impl RecoveryError {
    fn unchanged(error: StoreError) -> Self {
        Self {
            error,
            stranded: Vec::new(),
        }
    }
}

impl From<StoreError> for RecoveryError {
    fn from(error: StoreError) -> Self {
        Self::unchanged(error)
    }
}

impl From<std::io::Error> for RecoveryError {
    fn from(error: std::io::Error) -> Self {
        Self::unchanged(error.into())
    }
}

/// Log text: the error + how many files were left aside (no path).
impl fmt::Display for RecoveryError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.error)?;
        if !self.stranded.is_empty() {
            write!(f, " ({} file(s) remain aside)", self.stranded.len())?;
        }
        Ok(())
    }
}

impl std::error::Error for RecoveryError {}

type RenameFn<'a> = &'a mut dyn FnMut(&Path, &Path) -> std::io::Result<()>;

/// Set-aside record: reversible moves (`(source, target)`, in the order
/// applied).
pub(crate) struct Quarantine {
    /// New path of the main file.
    pub(crate) target: PathBuf,
    moves: Vec<(PathBuf, PathBuf)>,
}

/// Applies the moves in order; if one fails it tries to roll back what was done.
/// The main file is moved last, so at this stage it is still in place.
fn apply_moves(moves: &[(PathBuf, PathBuf)], rename: RenameFn<'_>) -> Result<(), RecoveryError> {
    for (index, (from, to)) in moves.iter().enumerate() {
        if let Err(err) = rename(from, to) {
            let name = file_name_of(from);
            return Err(match undo_moves(&moves[..index], rename, false) {
                Ok(()) => RecoveryError::unchanged(io_error(
                    err.kind(),
                    format!("could not move {name} aside ({err}); nothing was changed"),
                )),
                Err((undo_err, stranded)) => RecoveryError {
                    error: io_error(
                        err.kind(),
                        format!(
                            "could not move {name} aside ({err}) and could not fully undo the \
                             earlier moves ({undo_err})"
                        ),
                    ),
                    stranded,
                },
            });
        }
    }
    Ok(())
}

/// Rolls the moves back in reverse order (main file first). Returns: the first error +
/// the files still left aside.
///
/// `abort_on_first_failure`: on the first failure it **does not roll back the rest**; all stay
/// aside together. Used in the placement stage: if the main file could not
/// return, the side files (`-wal`) must not be left alone under the live name;
/// a live `-wal` without a main file would be deleted by SQLite when an empty
/// file is created on the next startup.
fn undo_moves(
    moves: &[(PathBuf, PathBuf)],
    rename: RenameFn<'_>,
    abort_on_first_failure: bool,
) -> Result<(), (std::io::Error, Vec<PathBuf>)> {
    let mut first_error = None;
    let mut stranded = Vec::new();
    let mut aborted = false;
    for (from, to) in moves.iter().rev() {
        if aborted {
            stranded.push(to.clone());
            continue;
        }
        if let Err(err) = rename(to, from) {
            first_error.get_or_insert(err);
            stranded.push(to.clone());
            aborted = abort_on_first_failure;
        }
    }
    first_error.map_or(Ok(()), |err| Err((err, stranded)))
}

/// Set-aside plan and its execution (`rename` is faked in tests).
///
/// The order is **reversible**: `-wal` and `-shm` first, the main file **last**
/// is moved. While the main file is in place the `-wal` stays attached to it; in the opposite order, with the main file
/// gone, the remaining `-wal` would be deleted by SQLite when an empty file is created on the next
/// startup (committed records would be lost).
pub(crate) fn quarantine_with(
    db_path: &Path,
    stamp: &str,
    rename: RenameFn<'_>,
) -> Result<Quarantine, RecoveryError> {
    if !db_path.is_file() {
        return Err(RecoveryError::unchanged(io_error(
            std::io::ErrorKind::NotFound,
            format!("{} does not exist", file_name_of(db_path)),
        )));
    }
    let target = with_suffix(db_path, &format!(".corrupt-{stamp}"));
    let mut moves = Vec::new();
    for suffix in ["-wal", "-shm"] {
        let from = with_suffix(db_path, suffix);
        if from.exists() {
            moves.push((from, with_suffix(&target, suffix)));
        }
    }
    moves.push((db_path.to_path_buf(), target.clone()));
    for (_, to) in &moves {
        if to.exists() {
            return Err(RecoveryError::unchanged(io_error(
                std::io::ErrorKind::AlreadyExists,
                format!("{} already exists", file_name_of(to)),
            )));
        }
    }
    apply_moves(&moves, rename)?;
    Ok(Quarantine { target, moves })
}

/// Sets the corrupt database aside as `booksmith.db.corrupt-<stamp>`
/// (rename; **no deletion**) and returns the new path. The `-wal`/`-shm`
/// side files move as `<new name>-wal` / `<new name>-shm`. If the target name
/// is taken or a move fails, the moves done are rolled back and an error
/// is returned: either all are moved or none.
pub fn quarantine_database(db_path: &Path, stamp: &str) -> Result<PathBuf, StoreError> {
    quarantine_with(db_path, stamp, &mut |from, to| std::fs::rename(from, to))
        .map(|quarantine| quarantine.target)
        .map_err(|failure| failure.error)
}

/// Can the backup be restored: opened read-only, `quick_check` clean and
/// schema version within 1..=the supported range.
fn backup_is_usable(path: &Path) -> bool {
    let Ok(conn) = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY) else {
        return false;
    };
    let healthy = conn
        .prepare("PRAGMA quick_check")
        .and_then(|mut stmt| {
            let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
            rows.collect::<Result<Vec<_>, _>>()
        })
        .is_ok_and(|rows| rows.iter().all(|row| row == "ok"));
    healthy && schema_version(&conn).is_ok_and(|v| (1..=LATEST_SCHEMA_VERSION).contains(&v))
}

/// Prepared restore: the verified copy is in `tmp`, waiting to be put in place.
struct PreparedRestore {
    tmp: PathBuf,
    backup: PathBuf,
}

/// Deletes our own `.restore-tmp` file (if any); best effort.
fn discard_tmp(tmp: &Path) {
    let _ = std::fs::remove_file(tmp);
}

/// Copies the newest usable backup to `.restore-tmp` **without touching `db_path`**
/// and verifies the copy (`quick_check` + version). On error or when there is no
/// backup the live files do not change. If the copy cannot be verified the next
/// (older) backup is tried.
fn prepare_restore(
    db_path: &Path,
    backups_dir: &Path,
) -> Result<Option<PreparedRestore>, StoreError> {
    let tmp = with_suffix(db_path, ".restore-tmp");
    // Our own leftover from an earlier crash; if it cannot be deleted (e.g. a directory) it is an error.
    if tmp.exists() {
        std::fs::remove_file(&tmp)?;
    }
    for backup in list_backups(backups_dir)?.into_iter().rev() {
        if !backup_is_usable(&backup) {
            eprintln!(
                "booksmith: skipping unusable backup {}",
                file_name_of(&backup)
            );
            continue;
        }
        if let Err(err) = std::fs::copy(&backup, &tmp) {
            discard_tmp(&tmp);
            return Err(err.into());
        }
        if backup_is_usable(&tmp) {
            return Ok(Some(PreparedRestore { tmp, backup }));
        }
        discard_tmp(&tmp);
        eprintln!(
            "booksmith: copy of backup {} failed verification",
            file_name_of(&backup)
        );
    }
    Ok(None)
}

/// Restores the newest **usable** backup to `db_path` and
/// returns the path of the backup used; `Ok(None)` if there is no usable backup.
/// The copy is first written to `.restore-tmp` and verified, then renamed into place.
///
/// Precondition: `db_path` and its side files do not exist (call [`quarantine_database`] first);
/// if they do, nothing is overwritten and an error is returned.
pub fn restore_latest_backup(
    db_path: &Path,
    backups_dir: &Path,
) -> Result<Option<PathBuf>, StoreError> {
    for path in [
        db_path.to_path_buf(),
        with_suffix(db_path, "-wal"),
        with_suffix(db_path, "-shm"),
    ] {
        if path.exists() {
            return Err(io_error(
                std::io::ErrorKind::AlreadyExists,
                format!(
                    "{} exists; quarantine it before restoring",
                    file_name_of(&path)
                ),
            ));
        }
    }
    let Some(prepared) = prepare_restore(db_path, backups_dir)? else {
        return Ok(None);
    };
    if let Err(err) = std::fs::rename(&prepared.tmp, db_path) {
        discard_tmp(&prepared.tmp);
        return Err(err.into());
    }
    Ok(Some(prepared.backup))
}

/// Set aside + restore from backup (called after user confirmation). The order
/// is **reversible**:
/// 1. the backup is copied to `.restore-tmp` and verified (without touching the live file);
/// 2. the corrupt file (+ side files) is set aside (main file last);
/// 3. the verified copy is renamed into place. If this step fails the set-aside is rolled
///    back; if the main file cannot return the side files are not rolled back either, all stay
///    aside together (gives the paths in [`RecoveryError::stranded`]).
///
/// In every error case the live database stays in place as it was ("nothing
/// changed") or (double failure) everything sits aside under the `.corrupt-` name;
/// no orphan `-wal` under the live name and no silent empty library is created. Returns `(file
/// set aside, backup restored)`; if there is no usable backup the second
/// value is `None` and `db_path` is empty (the caller creates a new library).
pub fn quarantine_and_restore(
    db_path: &Path,
    backups_dir: &Path,
) -> Result<(PathBuf, Option<PathBuf>), RecoveryError> {
    quarantine_and_restore_with(db_path, backups_dir, &mut |from, to| {
        std::fs::rename(from, to)
    })
}

pub(crate) fn quarantine_and_restore_with(
    db_path: &Path,
    backups_dir: &Path,
    rename: RenameFn<'_>,
) -> Result<(PathBuf, Option<PathBuf>), RecoveryError> {
    let prepared = prepare_restore(db_path, backups_dir)?;
    let discard = |prepared: &Option<PreparedRestore>| {
        if let Some(prepared) = prepared {
            discard_tmp(&prepared.tmp);
        }
    };
    let stamp = match local_stamp() {
        Ok(stamp) => stamp,
        Err(err) => {
            discard(&prepared);
            return Err(err.into());
        }
    };
    let quarantine = match quarantine_with(db_path, &stamp, rename) {
        Ok(quarantine) => quarantine,
        Err(err) => {
            discard(&prepared);
            return Err(err);
        }
    };
    if let Some(prepared) = &prepared
        && let Err(err) = rename(&prepared.tmp, db_path)
    {
        discard_tmp(&prepared.tmp);
        return Err(match undo_moves(&quarantine.moves, rename, true) {
            Ok(()) => RecoveryError::unchanged(io_error(
                err.kind(),
                format!("could not put the restored copy in place ({err}); nothing was changed"),
            )),
            Err((undo_err, stranded)) => RecoveryError {
                error: io_error(
                    err.kind(),
                    format!(
                        "could not put the restored copy in place ({err}) and could not undo \
                         the quarantine ({undo_err}); the files stay together under their \
                         .corrupt- names"
                    ),
                ),
                stranded,
            },
        });
    }
    Ok((quarantine.target, prepared.map(|p| p.backup)))
}

#[cfg(test)]
mod classification_tests {
    use super::*;
    use rusqlite::ffi;

    fn sqlite(code: i32) -> StoreError {
        StoreError::Sqlite(rusqlite::Error::SqliteFailure(
            ffi::Error::new(code),
            Some("synthetic".to_owned()),
        ))
    }

    fn kind(err: &StoreError) -> OpenFailureKind {
        OpenFailure::from_store_error(err, Path::new("booksmith.db")).kind
    }

    #[test]
    fn lock_permission_and_disk_errors_get_their_own_class() {
        assert_eq!(kind(&sqlite(ffi::SQLITE_BUSY)), OpenFailureKind::Locked);
        assert_eq!(kind(&sqlite(ffi::SQLITE_LOCKED)), OpenFailureKind::Locked);
        assert_eq!(
            kind(&sqlite(ffi::SQLITE_READONLY)),
            OpenFailureKind::Permission
        );
        assert_eq!(kind(&sqlite(ffi::SQLITE_PERM)), OpenFailureKind::Permission);
        assert_eq!(
            kind(&sqlite(ffi::SQLITE_CANTOPEN)),
            OpenFailureKind::Permission
        );
        assert_eq!(kind(&sqlite(ffi::SQLITE_FULL)), OpenFailureKind::DiskFull);
        assert_eq!(kind(&sqlite(ffi::SQLITE_CORRUPT)), OpenFailureKind::Corrupt);
        assert_eq!(kind(&sqlite(ffi::SQLITE_CONSTRAINT)), OpenFailureKind::Io);

        let os = |code| StoreError::Io(std::io::Error::from_raw_os_error(code));
        assert_eq!(
            kind(&os(5)),
            OpenFailureKind::Permission,
            "ERROR_ACCESS_DENIED"
        );
        assert_eq!(
            kind(&os(32)),
            OpenFailureKind::Locked,
            "ERROR_SHARING_VIOLATION"
        );
        assert_eq!(
            kind(&os(33)),
            OpenFailureKind::Locked,
            "ERROR_LOCK_VIOLATION"
        );
        assert_eq!(kind(&os(112)), OpenFailureKind::DiskFull, "ERROR_DISK_FULL");
        let other = StoreError::Io(std::io::Error::other("something else"));
        assert_eq!(kind(&other), OpenFailureKind::Io);
    }

    #[test]
    fn a_failed_upgrade_is_not_reported_as_a_disk_or_permission_problem() {
        let path = Path::new("booksmith.db");
        for err in [
            StoreError::Migration("foreign key violation in table x".to_owned()),
            StoreError::BackupVerification("backup: books has 1 rows".to_owned()),
            sqlite(ffi::SQLITE_CONSTRAINT),
            StoreError::Io(std::io::Error::other("backup already exists")),
        ] {
            let failure = OpenFailure::from_upgrade_error(&err, path);
            assert_eq!(failure.kind, OpenFailureKind::Upgrade, "{err}");
        }
        // A real disk/lock error stays in its own class during migration too.
        assert_eq!(
            OpenFailure::from_upgrade_error(&sqlite(ffi::SQLITE_FULL), path).kind,
            OpenFailureKind::DiskFull
        );
        assert_eq!(
            OpenFailure::from_upgrade_error(&sqlite(ffi::SQLITE_BUSY), path).kind,
            OpenFailureKind::Locked
        );
        // While opening the connection (could not switch to WAL, etc.) the Migration kind counts as `Io`.
        let wal = StoreError::Migration("journal_mode is delete, expected wal".to_owned());
        assert_eq!(
            OpenFailure::from_open_error(&wal, path).kind,
            OpenFailureKind::Io
        );
    }

    // App runs on Windows only: `set_readonly(false)` reopens the file (the Unix
    // "world-writable" warning does not apply here).
    #[allow(clippy::permissions_set_readonly_false)]
    #[test]
    fn a_read_only_main_file_is_reported_as_a_permission_problem_not_a_corrupt_one() {
        let dir = tempfile::tempdir().expect("temp dir");
        let db = dir.path().join("booksmith.db");
        drop(crate::store::open(&db).expect("create"));
        let mut perms = std::fs::metadata(&db).expect("metadata").permissions();
        perms.set_readonly(true);
        std::fs::set_permissions(&db, perms.clone()).expect("read-only");
        let outcome = crate::store::open(&db);
        perms.set_readonly(false);
        std::fs::set_permissions(&db, perms).expect("restore");
        let err = outcome.expect_err("a read-only library must not open as the writer");
        let failure = OpenFailure::from_open_error(&err, &db);
        assert_eq!(failure.kind, OpenFailureKind::Permission, "{failure}");
    }
}
