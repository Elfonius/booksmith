//! Library folder and relink commands ("portable room").
//!
//! **Adding a folder is two-step and never silent:** `roots_scan_start` scans and classifies the folder on a background
//! thread (new / already in the library / duplicate / moved / corrupt /
//! unsupported); nothing is written. If the user sees the summary and confirms, `roots_scan_import` records the new
//! files and adds the folder to `library_roots`. The job is cancellable (`roots_job_cancel`) and
//! progress is polled with `roots_job_status` (no missed-event problem). Only one job runs at a time.
//!
//! Security: the folder path is validated before any I/O (≤ 4 KB; UNC/network, device and stream-name rejection: the same
//! classifier as "Open with", [`crate::paths::classify`]); it must be an absolute, existing folder.
//! Book files are only read; never copied, moved or deleted. Full paths do not enter logs or error
//! messages.
//!
//! Removing a root deletes only the `library_roots` row; books, notes and progress remain.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use booksmith_core::ipc::IpcError;
use booksmith_core::portable::{
    LibraryRootInfo, RelinkSuggestion, RootNewFound, RootsJobStatus, ScanSample, ScanSummary,
};
use booksmith_import::{
    Classified, ImportError, RelinkError, ScanLimits, WalkResult, classify, commit_relink,
    count_unknown_files, find_relink_candidates, import_files, path_key, prepare_relink,
    utc_now_rfc3339, walk_folder,
};
use booksmith_store::books::book_by_id;
use booksmith_store::roots::{
    LibraryRoot, add_root, count_books_under, list_roots, remove_root, root_by_id, touch_root_scan,
};
use rusqlite::Connection;
use tauri::State;
use uuid::Uuid;

use crate::grants::{GrantKind, Grants};
use crate::library::{AppState, lock_db, make_ipc_error, run_blocking, valid_book_id, with_db};
use crate::paths::{
    DriveProbe, Fs, MAX_CLI_PATH_BYTES, PathGate, PathKind, RealDriveProbe, RealFs, gate_path_with,
    long_path,
};

/// Upper bound on the number of books for which relink suggestions can be requested at once.
const MAX_RELINK_BOOKS: usize = 200;

fn ipc_error(code: &str, message: &str) -> IpcError {
    make_ipc_error(code, message)
}

fn internal_error() -> IpcError {
    ipc_error("internal", "The library is unavailable.")
}

/// Validates the folder path before any I/O and resolves it to an existing folder.
///
/// Order: size (≤ 4 KB) → UNC/network → device → absoluteness → stream name → **drive type**
/// (`DRIVE_REMOTE` → `network-path`, no I/O at all) → is a folder (I/O last).
pub fn validate_folder_path(raw: &str) -> Result<PathBuf, IpcError> {
    validate_folder_path_with(raw, &RealFs, &RealDriveProbe)
}

/// Testable form: fake drive type + spy `Fs`.
pub fn validate_folder_path_with(
    raw: &str,
    fs: &dyn Fs,
    probe: &dyn DriveProbe,
) -> Result<PathBuf, IpcError> {
    if raw.len() > MAX_CLI_PATH_BYTES {
        return Err(ipc_error("too-long", "The path is too long."));
    }
    match gate_path_with(raw, PathKind::Folder, probe) {
        PathGate::Ready(checked) => {
            if !fs.is_dir(&checked) {
                return Err(ipc_error("not-a-folder", "The path is not a folder."));
            }
            Ok(checked)
        }
        PathGate::Network(_) => Err(ipc_error(
            "network-path",
            "Network paths are not supported yet.",
        )),
        PathGate::Rejected("device-path") => {
            Err(ipc_error("device-path", "Device paths are not allowed."))
        }
        PathGate::Rejected("alternate-stream") => Err(ipc_error(
            "alternate-stream",
            "Alternate data streams are not allowed.",
        )),
        PathGate::Rejected("not-absolute") => {
            Err(ipc_error("not-absolute", "The path must be absolute."))
        }
        PathGate::Rejected(reason) => Err(ipc_error(reason, "The path is not valid.")),
    }
}

/// I/O-free gate for a path coming from the DB (a saved root): `is_dir` only if it is a local folder.
fn stored_root_is_reachable(raw: &str) -> bool {
    match gate_path_with(raw, PathKind::Folder, &RealDriveProbe) {
        PathGate::Ready(path) => long_path(&path).is_dir(),
        PathGate::Network(_) | PathGate::Rejected(_) => false,
    }
}

fn folder_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}

/// UI row from a saved folder row (with accessibility and book count).
fn root_info(conn: &Connection, root: &LibraryRoot) -> Result<LibraryRootInfo, IpcError> {
    let path = PathBuf::from(&root.path);
    Ok(LibraryRootInfo {
        id: root.id.clone(),
        path: root.path.clone(),
        name: folder_name(&path),
        added_at: root.added_at.clone(),
        last_scan_at: root.last_scan_at.clone(),
        book_count: count_books_under(conn, &root.path_key).map_err(|_| internal_error())?,
        reachable: false,
    })
}

// ---------------------------------------------------------------------------
// Scan job
// ---------------------------------------------------------------------------

/// Shared state of the job: the background thread writes, the commands read.
struct JobShared {
    status: RootsJobStatus,
    /// New files to import once the summary is ready.
    new_files: Vec<PathBuf>,
    root_path: PathBuf,
    /// Id of the saved folder being rescanned (`None` for a new folder).
    existing_root: Option<String>,
}

struct Job {
    shared: Arc<Mutex<JobShared>>,
    cancel: Arc<AtomicBool>,
}

/// The single active job. Shared via `app.manage`.
#[derive(Default)]
pub struct RootsState {
    job: Mutex<Option<Job>>,
}

fn update(shared: &Mutex<JobShared>, change: impl FnOnce(&mut JobShared)) {
    change(&mut shared.lock().unwrap_or_else(PoisonError::into_inner));
}

fn snapshot(shared: &Mutex<JobShared>) -> RootsJobStatus {
    shared
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .status
        .clone()
}

fn summary_of(folder: &str, walked: &WalkResult, classified: &Classified) -> ScanSummary {
    let samples = |list: &[booksmith_import::Sample]| -> Vec<ScanSample> {
        list.iter()
            .map(|sample| ScanSample {
                file_name: sample.file_name.clone(),
                detail: sample.detail.clone(),
            })
            .collect()
    };
    ScanSummary {
        folder_name: folder.to_owned(),
        examined: walked.examined,
        found: walked.files.len() as u32,
        new: classified.new.len() as u32,
        known: classified.known,
        duplicates: classified.duplicates,
        moved: classified.moved,
        corrupt: classified.corrupt,
        unsupported: walked.unsupported,
        skipped_links: walked.skipped_links,
        skipped_hidden: walked.skipped_hidden,
        truncated: walked.truncated,
        duplicate_samples: samples(&classified.duplicate_samples),
        moved_samples: samples(&classified.moved_samples),
        corrupt_samples: samples(&classified.corrupt_samples),
    }
}

fn fail(shared: &Mutex<JobShared>, code: &str) {
    update(shared, |job| {
        job.status.phase = "failed".to_owned();
        job.status.error_code = Some(code.to_owned());
    });
}

fn error_code_of(error: &ImportError) -> &'static str {
    match error {
        ImportError::NotAFile => "not-a-folder",
        ImportError::Io(_) => "io-error",
        _ => "internal",
    }
}

/// Scan + classification stage (the body of the background thread). `read` is a separate read-only
/// connection: the writer lock is not held, the UI does not freeze.
fn run_scan_job(shared: &Mutex<JobShared>, cancel: &AtomicBool, read: &Connection) {
    let root = shared
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .root_path
        .clone();
    let folder = folder_name(&root);
    let walked = match walk_folder(&root, ScanLimits::default(), cancel, &mut |examined, _| {
        update(shared, |job| {
            job.status.processed = examined;
            job.status.total = None;
        });
    }) {
        Ok(walked) => walked,
        Err(error) => return fail(shared, error_code_of(&error)),
    };
    if walked.cancelled || cancel.load(Ordering::Relaxed) {
        return update(shared, |job| job.status.phase = "cancelled".to_owned());
    }
    let total = walked.files.len() as u32;
    update(shared, |job| {
        job.status.processed = 0;
        job.status.total = Some(total);
    });
    let classified = match classify(read, &walked.files, cancel, &mut |done, total| {
        update(shared, |job| {
            job.status.processed = done;
            job.status.total = Some(total);
        });
    }) {
        Ok(classified) => classified,
        Err(error) => return fail(shared, error_code_of(&error)),
    };
    if classified.cancelled || cancel.load(Ordering::Relaxed) {
        return update(shared, |job| job.status.phase = "cancelled".to_owned());
    }
    let summary = summary_of(&folder, &walked, &classified);
    update(shared, |job| {
        job.new_files = classified.new.into_iter().map(|file| file.path).collect();
        job.status.summary = Some(summary);
        job.status.processed = total;
        job.status.total = Some(total);
        job.status.phase = "ready".to_owned();
    });
}

/// Import stage: records the folder (kept even if cancelled; the remaining files are suggested on the next open
/// with "N new books found"), adds the new files, writes the scan time.
fn run_import_job(shared: &Mutex<JobShared>, cancel: &AtomicBool, db: &Mutex<Connection>) {
    let (files, root_path, existing) = {
        let job = shared.lock().unwrap_or_else(PoisonError::into_inner);
        (
            job.new_files.clone(),
            job.root_path.clone(),
            job.existing_root.clone(),
        )
    };
    let now = utc_now_rfc3339();
    let root_text = root_path.to_string_lossy().into_owned();
    let root_id = {
        let conn = db.lock().unwrap_or_else(PoisonError::into_inner);
        match existing {
            Some(id) => Ok(id),
            None => add_root(
                &conn,
                &Uuid::now_v7().to_string(),
                &root_text,
                &path_key(&root_text),
                &now,
            )
            .map(|root| root.id),
        }
    };
    let Ok(root_id) = root_id else {
        return fail(shared, "internal");
    };
    update(shared, |job| job.status.root_id = Some(root_id.clone()));
    let outcome = import_files(db, &files, &now, cancel, &mut |done, total| {
        update(shared, |job| {
            job.status.processed = done;
            job.status.total = Some(total);
        });
    });
    {
        let conn = db.lock().unwrap_or_else(PoisonError::into_inner);
        let _ = touch_root_scan(&conn, &root_id, &utc_now_rfc3339());
    }
    update(shared, |job| {
        job.status.added = outcome.added;
        job.status.failed = outcome.failed;
        job.status.phase = if outcome.cancelled {
            "cancelled".to_owned()
        } else {
            "done".to_owned()
        };
    });
}

/// Runs the background job panic-safe: a failed job becomes "failed", the process lives.
fn spawn_guarded(shared: Arc<Mutex<JobShared>>, body: impl FnOnce() + Send + 'static) {
    std::thread::spawn(move || {
        if std::panic::catch_unwind(std::panic::AssertUnwindSafe(body)).is_err() {
            fail(&shared, "internal");
        }
    });
}

fn db_path_of(conn: &Connection) -> Result<PathBuf, IpcError> {
    conn.path().map(PathBuf::from).ok_or_else(internal_error)
}

/// Consumes the folder token; the production (`OpenFolder`) and test-hook
/// (`TestFolder`) kinds are tried in a single call. A wrong kind does not burn the token.
fn consume_folder_grant(grants: &Grants, token: &str) -> Result<PathBuf, IpcError> {
    grants
        .consume_any(token, &[GrantKind::OpenFolder, GrantKind::TestFolder])
        .ok_or_else(|| {
            ipc_error(
                "invalid-argument",
                "Choose the folder with the folder picker.",
            )
        })
}

/// Starts the folder scan (writes nothing by itself). `grant`: the one-time token of the Rust folder
/// picker; `root_id`: rescan a saved folder.
/// One of them must be given. A raw folder path is not accepted from the renderer.
#[tauri::command]
pub async fn roots_scan_start(
    state: State<'_, AppState>,
    roots: State<'_, RootsState>,
    grants: State<'_, Grants>,
    grant: Option<String>,
    root_id: Option<String>,
) -> Result<RootsJobStatus, IpcError> {
    let picked = match grant {
        Some(token) => Some(consume_folder_grant(&grants, &token)?),
        None => None,
    };
    let db = Arc::clone(&state.db);
    let (root_path, existing, db_path) = {
        let db = Arc::clone(&db);
        run_blocking(move || {
            let conn = lock_db(&db);
            let db_path = db_path_of(&conn)?;
            match (picked, root_id) {
                (Some(path), None) => Ok((path, None, db_path)),
                (None, Some(id)) => {
                    let root = root_by_id(&conn, &id)
                        .map_err(|_| internal_error())?
                        .ok_or_else(|| ipc_error("not-found", "The folder is not available."))?;
                    let path = validate_folder_path(&root.path).map_err(|error| {
                        if error.code == "not-a-folder" {
                            ipc_error("root-unreachable", "The folder cannot be reached.")
                        } else {
                            error
                        }
                    })?;
                    Ok((path, Some(id), db_path))
                }
                (Some(_), Some(_)) => Err(ipc_error(
                    "invalid-argument",
                    "Give a folder or a saved folder.",
                )),
                (None, None) => Err(ipc_error(
                    "invalid-argument",
                    "Give a folder or a saved folder.",
                )),
            }
        })
        .await?
    };
    start_scan(&roots, root_path, existing, &db_path)
}

/// The pure core of `roots_scan_start` (tests): sets up the job and starts it in the background.
fn start_scan(
    roots: &RootsState,
    root_path: PathBuf,
    existing_root: Option<String>,
    db_path: &Path,
) -> Result<RootsJobStatus, IpcError> {
    let mut slot = roots.job.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(active) = slot.as_ref() {
        let phase = snapshot(&active.shared).phase;
        if phase == "scanning" || phase == "importing" {
            return Err(ipc_error("busy", "Another folder is being scanned."));
        }
    }
    let id = Uuid::now_v7().to_string();
    let shared = Arc::new(Mutex::new(JobShared {
        status: RootsJobStatus {
            job_id: id,
            phase: "scanning".to_owned(),
            processed: 0,
            total: None,
            summary: None,
            added: 0,
            failed: 0,
            error_code: None,
            root_id: existing_root.clone(),
        },
        new_files: Vec::new(),
        root_path,
        existing_root,
    }));
    let cancel = Arc::new(AtomicBool::new(false));
    let status = snapshot(&shared);
    *slot = Some(Job {
        shared: Arc::clone(&shared),
        cancel: Arc::clone(&cancel),
    });
    let db_path = db_path.to_path_buf();
    let worker_shared = Arc::clone(&shared);
    spawn_guarded(shared, move || {
        match booksmith_store::open_trusted(&db_path) {
            Ok(read) => run_scan_job(&worker_shared, &cancel, &read),
            Err(_) => fail(&worker_shared, "internal"),
        };
    });
    Ok(status)
}

fn find_job(
    roots: &RootsState,
    job_id: &str,
) -> Result<(Arc<Mutex<JobShared>>, Arc<AtomicBool>), IpcError> {
    let slot = roots.job.lock().unwrap_or_else(PoisonError::into_inner);
    match slot.as_ref() {
        Some(job) if snapshot(&job.shared).job_id == job_id => {
            Ok((Arc::clone(&job.shared), Arc::clone(&job.cancel)))
        }
        _ => Err(ipc_error("not-found", "The scan is not available.")),
    }
}

/// Current state of the job (progress, summary, result). The front end polls.
#[tauri::command]
pub fn roots_job_status(
    roots: State<'_, RootsState>,
    job_id: String,
) -> Result<RootsJobStatus, IpcError> {
    let (shared, _) = find_job(&roots, &job_id)?;
    Ok(snapshot(&shared))
}

/// Imports the new files of a scan whose summary was approved and records the folder.
#[tauri::command]
pub async fn roots_scan_import(
    state: State<'_, AppState>,
    roots: State<'_, RootsState>,
    job_id: String,
) -> Result<RootsJobStatus, IpcError> {
    let (shared, cancel) = find_job(&roots, &job_id)?;
    start_import(&shared, &cancel, Arc::clone(&state.db))
}

fn start_import(
    shared: &Arc<Mutex<JobShared>>,
    cancel: &Arc<AtomicBool>,
    db: Arc<Mutex<Connection>>,
) -> Result<RootsJobStatus, IpcError> {
    {
        let mut job = shared.lock().unwrap_or_else(PoisonError::into_inner);
        if job.status.phase != "ready" {
            return Err(ipc_error(
                "invalid-argument",
                "There is nothing to add yet.",
            ));
        }
        job.status.phase = "importing".to_owned();
        job.status.processed = 0;
        job.status.total = Some(job.new_files.len() as u32);
    }
    let status = snapshot(shared);
    let worker_shared = Arc::clone(shared);
    let worker_cancel = Arc::clone(cancel);
    spawn_guarded(Arc::clone(shared), move || {
        run_import_job(&worker_shared, &worker_cancel, &db);
    });
    Ok(status)
}

/// Cancels the job: the scan stops; the import leaves what was added up to that point. If a job waiting on its summary
/// (`ready`) is cancelled nothing is added and the folder is not recorded.
#[tauri::command]
pub fn roots_job_cancel(
    roots: State<'_, RootsState>,
    job_id: String,
) -> Result<RootsJobStatus, IpcError> {
    let (shared, cancel) = find_job(&roots, &job_id)?;
    cancel.store(true, Ordering::Relaxed);
    update(&shared, |job| {
        if job.status.phase == "ready" {
            job.status.phase = "cancelled".to_owned();
            job.new_files.clear();
        }
    });
    Ok(snapshot(&shared))
}

/// Saved library folders.
#[tauri::command]
pub async fn roots_list(state: State<'_, AppState>) -> Result<Vec<LibraryRootInfo>, IpcError> {
    let rows = with_db(Arc::clone(&state.db), roots_list_in).await?;
    // Accessibility is I/O: queried outside the DB lock.
    run_blocking(move || {
        Ok(rows
            .into_iter()
            .map(|mut info| {
                info.reachable = stored_root_is_reachable(&info.path);
                info
            })
            .collect())
    })
    .await
}

fn roots_list_in(conn: &mut Connection) -> Result<Vec<LibraryRootInfo>, IpcError> {
    let roots = list_roots(conn).map_err(|_| internal_error())?;
    roots.iter().map(|root| root_info(conn, root)).collect()
}

/// Stops watching the folder. Books, notes and progress remain as they are; files are not touched.
#[tauri::command]
pub async fn roots_remove(state: State<'_, AppState>, root_id: String) -> Result<(), IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        let removed = remove_root(conn, &root_id).map_err(|_| internal_error())?;
        if removed {
            Ok(())
        } else {
            Err(ipc_error("not-found", "The folder is not available."))
        }
    })
    .await
}

/// Are there new books (path unknown in the library) in the saved folders: on startup and on "rescan".
/// **Nothing is imported**: the count is only a suggestion ("N new books found — add"). An inaccessible
/// folder is skipped.
#[tauri::command]
pub async fn roots_check_new(state: State<'_, AppState>) -> Result<Vec<RootNewFound>, IpcError> {
    let db = Arc::clone(&state.db);
    run_blocking(move || roots_check_new_in(&db)).await
}

fn roots_check_new_in(db: &Mutex<Connection>) -> Result<Vec<RootNewFound>, IpcError> {
    let (roots, db_path) = {
        let conn = lock_db(db);
        (
            list_roots(&conn).map_err(|_| internal_error())?,
            db_path_of(&conn)?,
        )
    };
    if roots.is_empty() {
        return Ok(Vec::new());
    }
    let read = booksmith_store::open_trusted(&db_path).map_err(|_| internal_error())?;
    let never = AtomicBool::new(false);
    let mut found = Vec::new();
    for root in roots {
        if !stored_root_is_reachable(&root.path) {
            continue;
        }
        let path = PathBuf::from(&root.path);
        let Ok(count) = count_unknown_files(&read, &path, ScanLimits::default(), &never) else {
            continue;
        };
        {
            let conn = lock_db(db);
            let _ = touch_root_scan(&conn, &root.id, &utc_now_rfc3339());
        }
        if count > 0 {
            found.push(RootNewFound {
                root_id: root.id,
                name: folder_name(&path),
                count,
            });
        }
    }
    Ok(found)
}

// ---------------------------------------------------------------------------
// Relinking
// ---------------------------------------------------------------------------

/// For missing books, looks in the library folders for a file with **the same content** (suggestion; no automatic
/// linking). Ids that are not missing or are unknown are silently skipped.
#[tauri::command]
pub async fn library_relink_candidates(
    state: State<'_, AppState>,
    book_ids: Vec<String>,
) -> Result<Vec<RelinkSuggestion>, IpcError> {
    let db = Arc::clone(&state.db);
    run_blocking(move || relink_candidates_in(&db, &book_ids)).await
}

fn relink_candidates_in(
    db: &Mutex<Connection>,
    book_ids: &[String],
) -> Result<Vec<RelinkSuggestion>, IpcError> {
    if book_ids.len() > MAX_RELINK_BOOKS || !book_ids.iter().all(|id| valid_book_id(id)) {
        return Err(ipc_error("invalid-argument", "The book ids are not valid."));
    }
    let (roots, db_path) = {
        let conn = lock_db(db);
        (
            list_roots(&conn).map_err(|_| internal_error())?,
            db_path_of(&conn)?,
        )
    };
    if roots.is_empty() {
        return Ok(Vec::new());
    }
    let read = booksmith_store::open_trusted(&db_path).map_err(|_| internal_error())?;
    let paths: Vec<PathBuf> = roots
        .iter()
        .filter(|root| stored_root_is_reachable(&root.path))
        .map(|root| PathBuf::from(&root.path))
        .collect();
    let never = AtomicBool::new(false);
    let found = find_relink_candidates(&read, &paths, book_ids, ScanLimits::default(), &never)
        .map_err(|_| internal_error())?;
    Ok(found
        .into_iter()
        .map(|candidate| RelinkSuggestion {
            book_id: candidate.book_id,
            file_name: folder_name(&candidate.path),
            path: candidate.path.to_string_lossy().into_owned(),
        })
        .collect())
}

fn relink_error_to_ipc(error: RelinkError) -> IpcError {
    match error {
        RelinkError::NotFound => ipc_error("not-found", "The book is not in the library."),
        RelinkError::NotMissing => ipc_error(
            "relink-not-missing",
            "This book's file is still where it was saved.",
        ),
        RelinkError::Unreadable => ipc_error("io-error", "The file could not be read."),
        RelinkError::Mismatch => ipc_error(
            "relink-mismatch",
            "That file has different content from this book.",
        ),
        RelinkError::Taken => ipc_error(
            "relink-taken",
            "That file is already in the library as another book.",
        ),
        RelinkError::Store(_) => internal_error(),
    }
}

/// A relink approved by the user (from a suggestion or the picker). The file is **re-verified**
/// (format, size, quick and full hash); if the content is not the same it is not linked. The book id, notes and
/// progress stay the same; the two records do not merge. A large file's full hash is computed outside the DB lock.
#[tauri::command]
pub async fn library_relink_apply(
    state: State<'_, AppState>,
    book_id: String,
    path: String,
) -> Result<(), IpcError> {
    let db = Arc::clone(&state.db);
    run_blocking(move || relink_apply_in(&db, &book_id, &path)).await
}

fn relink_apply_in(db: &Mutex<Connection>, book_id: &str, raw_path: &str) -> Result<(), IpcError> {
    if !valid_book_id(book_id) {
        return Err(ipc_error("invalid-argument", "The book id is not valid."));
    }
    // Book file gate: UNC/device/stream rejection + supported extension (same as "Open with").
    let path = crate::library::validate_open_path(raw_path)?;
    let book = {
        let conn = lock_db(db);
        book_by_id(&conn, book_id)
            .map_err(|_| internal_error())?
            .filter(|book| book.status != "removed")
            .ok_or_else(|| ipc_error("not-found", "The book is not in the library."))?
    };
    let never = AtomicBool::new(false);
    let prepared = prepare_relink(&book, &path, &never).map_err(relink_error_to_ipc)?;
    let conn = lock_db(db);
    commit_relink(&conn, &prepared, &utc_now_rfc3339()).map_err(relink_error_to_ipc)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use booksmith_import::{Origin, register_file};
    use std::time::{Duration, Instant};

    fn fixture() -> (tempfile::TempDir, Arc<Mutex<Connection>>, PathBuf) {
        let dir = tempfile::tempdir().expect("temp dir");
        let db_path = dir.path().join("booksmith.db");
        let mut conn = booksmith_store::open(&db_path).expect("open");
        booksmith_store::migrate(&mut conn, None).expect("migrate");
        (dir, Arc::new(Mutex::new(conn)), db_path)
    }

    fn pdf_bytes(seed: u8, size: usize) -> Vec<u8> {
        let mut data = b"%PDF-1.4\n".to_vec();
        data.extend((0..size).map(|index| (index as u8).wrapping_mul(seed).wrapping_add(seed)));
        data
    }

    fn write(path: &Path, bytes: &[u8]) {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).expect("mkdir");
        }
        std::fs::write(path, bytes).expect("write");
    }

    fn wait_for(roots: &RootsState, phases: &[&str]) -> RootsJobStatus {
        let started = Instant::now();
        loop {
            let status = {
                let slot = roots.job.lock().unwrap();
                snapshot(&slot.as_ref().expect("a job").shared)
            };
            if phases.contains(&status.phase.as_str()) {
                return status;
            }
            assert!(
                started.elapsed() < Duration::from_secs(60),
                "the job never reached {phases:?}: {}",
                status.phase
            );
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    fn job_handles(roots: &RootsState) -> (Arc<Mutex<JobShared>>, Arc<AtomicBool>) {
        let slot = roots.job.lock().unwrap();
        let job = slot.as_ref().expect("a job");
        (Arc::clone(&job.shared), Arc::clone(&job.cancel))
    }

    fn book_count(db: &Mutex<Connection>) -> i64 {
        db.lock()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM books", [], |row| row.get(0))
            .expect("count")
    }

    /// Synthetic folder: 5 new, 1 duplicate, 2 corrupt, 3 unsupported.
    fn synthetic_library(dir: &Path) -> PathBuf {
        let lib = dir.join("Kitaplarim");
        for (index, name) in ["a.pdf", "b.pdf", "c.pdf", "alt/d.pdf", "alt/e.pdf"]
            .iter()
            .enumerate()
        {
            write(
                &lib.join(name),
                &pdf_bytes(3 + index as u8, 4000 + index * 100),
            );
        }
        write(&lib.join("a-kopya.pdf"), &pdf_bytes(3, 4000));
        write(&lib.join("bos.pdf"), b"");
        write(&lib.join("bozuk.epub"), b"epub degil");
        for name in ["muzik.mp3", "foto.jpg", "not.doc"] {
            write(&lib.join(name), b"x");
        }
        lib
    }

    #[test]
    fn folder_paths_are_checked_before_any_io() {
        let dir = tempfile::tempdir().expect("temp dir");
        #[cfg_attr(not(windows), allow(unused_mut))]
        let mut cases = vec![
            (r"\\sunucu\paylasim\kitaplar", "network-path"),
            (r"\\?\UNC\sunucu\paylasim", "network-path"),
            ("//sunucu/paylasim/kitaplar", "network-path"),
            ("kitaplar", "not-absolute"),
            (r"C:kitaplar", "not-absolute"),
        ];
        // Device and NTFS stream forms give these codes only on Windows (on POSIX `\\.\…` counts as a network
        // path, `\??\…` and `C:\…` as relative).
        #[cfg(windows)]
        cases.extend([
            (r"\\.\PhysicalDrive0", "device-path"),
            (r"\??\C:\kitaplar", "device-path"),
            (r"C:\kitaplar:akis", "alternate-stream"),
        ]);
        for (raw, code) in cases {
            assert_eq!(
                validate_folder_path(raw).expect_err(raw).code,
                code,
                "{raw}"
            );
        }
        let too_long = format!("C:\\{}", "a".repeat(MAX_CLI_PATH_BYTES));
        assert_eq!(
            validate_folder_path(&too_long).expect_err("too long").code,
            "too-long"
        );
        // A nonexistent path and a plain file are not folders.
        let file = dir.path().join("a.pdf");
        write(&file, b"x");
        for path in [dir.path().join("yok"), file] {
            assert_eq!(
                validate_folder_path(&path.to_string_lossy())
                    .expect_err("not a folder")
                    .code,
                "not-a-folder"
            );
        }
        assert!(validate_folder_path(&dir.path().to_string_lossy()).is_ok());
    }

    #[test]
    fn folder_scan_grant_accepts_the_test_hook_without_burning_it() {
        let grants = Grants::with_test_root(None);
        let path = PathBuf::from(r"C:\books\Kitaplarim");
        let token = grants
            .issue(GrantKind::TestFolder, path.clone())
            .expect("grant");
        // A wrong-kind (book) token must not be burned.
        assert!(grants.consume(&token, GrantKind::OpenBook).is_none());
        assert_eq!(
            consume_folder_grant(&grants, &token).expect("TestFolder accepted"),
            path
        );
        // Single use.
        assert!(consume_folder_grant(&grants, &token).is_err());

        // The production kind is consumed with the same multi-kind call too.
        let open = PathBuf::from(r"C:\books\Baska");
        let token = grants
            .issue(GrantKind::OpenFolder, open.clone())
            .expect("grant");
        assert_eq!(
            consume_folder_grant(&grants, &token).expect("OpenFolder accepted"),
            open
        );
    }

    #[test]
    fn scan_then_confirm_imports_only_new_books_and_remembers_the_root() {
        let (dir, db, db_path) = fixture();
        let lib = synthetic_library(dir.path());
        let roots = RootsState::default();

        let started = start_scan(&roots, lib.clone(), None, &db_path).expect("start");
        assert_eq!(started.phase, "scanning");
        let ready = wait_for(&roots, &["ready", "failed"]);
        assert_eq!(ready.phase, "ready", "{:?}", ready.error_code);
        let summary = ready.summary.expect("summary");
        assert_eq!(summary.folder_name, "Kitaplarim");
        assert_eq!(
            (
                summary.found,
                summary.new,
                summary.known,
                summary.duplicates,
                summary.moved,
                summary.corrupt,
                summary.unsupported
            ),
            (8, 5, 0, 1, 0, 2, 3)
        );
        assert_eq!(
            summary.found,
            summary.new + summary.known + summary.duplicates + summary.moved + summary.corrupt
        );
        assert_eq!(book_count(&db), 0, "the scan wrote nothing");
        assert!(
            db.lock()
                .unwrap()
                .query_row("SELECT COUNT(*) FROM library_roots", [], |row| row
                    .get::<_, i64>(0))
                .unwrap()
                == 0,
            "the folder is not remembered before the user confirms"
        );

        let (shared, cancel) = job_handles(&roots);
        let importing = start_import(&shared, &cancel, Arc::clone(&db)).expect("import");
        assert_eq!(importing.phase, "importing");
        let done = wait_for(&roots, &["done", "cancelled", "failed"]);
        assert_eq!(
            (done.phase.as_str(), done.added, done.failed),
            ("done", 5, 0)
        );
        assert_eq!(book_count(&db), 5);

        let listed = roots_list_in(&mut db.lock().unwrap()).expect("list");
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].book_count, 5);
        assert_eq!(listed[0].name, "Kitaplarim");
        assert!(listed[0].last_scan_at.is_some());
        assert_eq!(done.root_id.as_deref(), Some(listed[0].id.as_str()));

        // Rescan the same folder: everything is already in the library, nothing new.
        let again = start_scan(&roots, lib, Some(listed[0].id.clone()), &db_path).expect("rescan");
        assert_eq!(again.root_id.as_deref(), Some(listed[0].id.as_str()));
        let ready = wait_for(&roots, &["ready", "failed"]);
        let summary = ready.summary.expect("summary");
        assert_eq!((summary.new, summary.known, summary.duplicates), (0, 5, 1));
    }

    #[test]
    fn a_second_scan_is_refused_while_one_is_running_and_cancel_keeps_the_library_clean() {
        let (dir, db, db_path) = fixture();
        let lib = synthetic_library(dir.path());
        let roots = RootsState::default();
        start_scan(&roots, lib.clone(), None, &db_path).expect("start");
        // Second start: either still `scanning` (busy) or already `ready`; either it gives no error
        // or it gives `busy`, never two jobs at once.
        if let Err(error) = start_scan(&roots, lib, None, &db_path) {
            assert_eq!(error.code, "busy");
        }
        let (shared, cancel) = job_handles(&roots);
        wait_for(&roots, &["ready", "failed", "cancelled"]);
        cancel.store(true, Ordering::Relaxed);
        update(&shared, |job| {
            if job.status.phase == "ready" {
                job.status.phase = "cancelled".to_owned();
                job.new_files.clear();
            }
        });
        assert_eq!(snapshot(&shared).phase, "cancelled");
        assert!(
            start_import(&shared, &cancel, Arc::clone(&db)).is_err(),
            "nothing to add after cancel"
        );
        assert_eq!(book_count(&db), 0);
    }

    #[test]
    fn importing_before_the_summary_is_ready_is_refused() {
        let (dir, db, db_path) = fixture();
        let lib = synthetic_library(dir.path());
        let roots = RootsState::default();
        start_scan(&roots, lib, None, &db_path).expect("start");
        let ready = wait_for(&roots, &["ready"]);
        let (shared, cancel) = job_handles(&roots);
        start_import(&shared, &cancel, Arc::clone(&db)).expect("first import");
        // A second confirmation is not accepted while running or after it finishes.
        assert!(start_import(&shared, &cancel, Arc::clone(&db)).is_err());
        wait_for(&roots, &["done"]);
        assert_eq!(ready.summary.map(|s| s.new), Some(5));
    }

    #[test]
    fn an_unreadable_root_fails_with_a_code_and_never_panics() {
        let (dir, _db, db_path) = fixture();
        let roots = RootsState::default();
        start_scan(&roots, dir.path().join("silindi"), None, &db_path).expect("start");
        let failed = wait_for(&roots, &["failed"]);
        assert!(matches!(
            failed.error_code.as_deref(),
            Some("io-error" | "not-a-folder")
        ));
    }

    #[test]
    fn removing_a_root_keeps_its_books_and_the_rescan_still_knows_them() {
        let (dir, db, db_path) = fixture();
        let lib = synthetic_library(dir.path());
        let roots = RootsState::default();
        start_scan(&roots, lib, None, &db_path).expect("start");
        wait_for(&roots, &["ready"]);
        let (shared, cancel) = job_handles(&roots);
        start_import(&shared, &cancel, Arc::clone(&db)).expect("import");
        wait_for(&roots, &["done"]);
        let id = roots_list_in(&mut db.lock().unwrap()).expect("list")[0]
            .id
            .clone();

        assert!(remove_root(&db.lock().unwrap(), &id).expect("remove"));

        assert_eq!(book_count(&db), 5, "books stay");
        assert!(
            roots_list_in(&mut db.lock().unwrap())
                .expect("list")
                .is_empty()
        );
    }

    #[test]
    fn new_files_are_suggested_not_imported_when_a_known_folder_grows() {
        let (dir, db, db_path) = fixture();
        let lib = synthetic_library(dir.path());
        let roots = RootsState::default();
        start_scan(&roots, lib.clone(), None, &db_path).expect("start");
        wait_for(&roots, &["ready"]);
        let (shared, cancel) = job_handles(&roots);
        start_import(&shared, &cancel, Arc::clone(&db)).expect("import");
        wait_for(&roots, &["done"]);
        assert!(
            roots_check_new_in(&db).expect("check").is_empty(),
            "nothing new yet"
        );

        write(&lib.join("yeni1.pdf"), &pdf_bytes(21, 3000));
        write(&lib.join("alt/yeni2.epub"), b"PK\x03\x04 sahte ama imzali");
        let found = roots_check_new_in(&db).expect("check");

        assert_eq!(found.len(), 1);
        assert_eq!((found[0].name.as_str(), found[0].count), ("Kitaplarim", 2));
        assert_eq!(book_count(&db), 5, "the suggestion imported nothing");
    }

    #[test]
    fn relink_suggestion_and_apply_keep_the_same_record_with_its_notes() {
        let (dir, db, _db_path) = fixture();
        let lib = dir.path().join("Raf");
        let old = lib.join("eski/kitap.pdf");
        write(&old, &pdf_bytes(9, 4000));
        let book = {
            let mut conn = db.lock().unwrap();
            let book = register_file(
                &mut conn,
                &old.to_string_lossy(),
                Origin::Library,
                "2026-11-18T10:00:00Z",
                false,
            )
            .expect("register");
            booksmith_store::annotations::insert_annotation(
                &mut conn,
                &booksmith_store::annotations::NewAnnotation {
                    id: "n1".to_owned(),
                    book_id: book.id.clone(),
                    kind: "highlight".to_owned(),
                    locator_json: r#"{"v":1,"type":"pdf","page":2}"#.to_owned(),
                    anchored_hash: "q:1".to_owned(),
                    quote: Some("Işık".to_owned()),
                    note: Some("not".to_owned()),
                    color: None,
                    style: None,
                    created_at: "2026-11-18T10:00:00Z".to_owned(),
                    updated_at: "2026-11-18T10:00:00Z".to_owned(),
                },
            )
            .expect("note");
            add_root(
                &conn,
                "r1",
                &lib.to_string_lossy(),
                &path_key(&lib.to_string_lossy()),
                "2026-11-18T10:00:00Z",
            )
            .expect("root");
            book
        };
        let new = lib.join("tasindi/alt/baska-ad.pdf");
        write(&new, &pdf_bytes(9, 4000));
        std::fs::remove_file(&old).expect("moved away");

        let suggestions = relink_candidates_in(&db, std::slice::from_ref(&book.id)).expect("find");
        assert_eq!(suggestions.len(), 1);
        assert_eq!(suggestions[0].file_name, "baska-ad.pdf");

        // A suggestion alone changes nothing: until confirmation the record stays at the old path.
        let before = book_by_id(&db.lock().unwrap(), &book.id).unwrap().unwrap();
        assert_eq!(before.file_name, "kitap.pdf");

        relink_apply_in(&db, &book.id, &suggestions[0].path).expect("apply");

        let after = book_by_id(&db.lock().unwrap(), &book.id).unwrap().unwrap();
        assert_eq!(after.id, book.id);
        assert_eq!(after.file_name, "baska-ad.pdf");
        let notes: i64 = db
            .lock()
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM annotations WHERE book_id = ?1",
                [&book.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(notes, 1);
        // Once linked it is no longer missing: no suggestion; a second link is rejected.
        assert!(
            relink_candidates_in(&db, std::slice::from_ref(&book.id))
                .unwrap()
                .is_empty()
        );
        assert_eq!(
            relink_apply_in(&db, &book.id, &suggestions[0].path)
                .expect_err("not missing")
                .code,
            "relink-not-missing"
        );
    }

    #[test]
    fn relink_apply_refuses_other_content_bad_paths_and_bad_ids() {
        let (dir, db, _db_path) = fixture();
        let old = dir.path().join("kitap.pdf");
        write(&old, &pdf_bytes(9, 4000));
        let book = register_file(
            &mut db.lock().unwrap(),
            &old.to_string_lossy(),
            Origin::Library,
            "2026-11-18T10:00:00Z",
            false,
        )
        .expect("register");
        std::fs::remove_file(&old).expect("gone");
        let other = dir.path().join("baska.pdf");
        write(&other, &pdf_bytes(5, 4000));

        let code = |result: Result<(), IpcError>| result.expect_err("refused").code;
        assert_eq!(
            code(relink_apply_in(&db, &book.id, &other.to_string_lossy())),
            "relink-mismatch"
        );
        assert_eq!(
            code(relink_apply_in(&db, &book.id, r"\\sunucu\pay\kitap.pdf")),
            "network-path"
        );
        assert_eq!(
            code(relink_apply_in(&db, &book.id, "goreli.pdf")),
            "not-absolute"
        );
        #[cfg(windows)]
        let exe = r"C:\kitap.exe";
        #[cfg(not(windows))]
        let exe = "/kitap.exe";
        assert_eq!(
            code(relink_apply_in(&db, &book.id, exe)),
            "unsupported-extension"
        );
        assert_eq!(
            code(relink_apply_in(&db, "../x", &other.to_string_lossy())),
            "invalid-argument"
        );
        assert_eq!(
            code(relink_apply_in(&db, "yok", &other.to_string_lossy())),
            "not-found"
        );
        let unchanged = book_by_id(&db.lock().unwrap(), &book.id).unwrap().unwrap();
        assert_eq!(unchanged.file_name, "kitap.pdf", "nothing was relinked");
    }

    #[test]
    fn the_folder_scan_extensions_match_the_single_file_gate() {
        assert_eq!(
            booksmith_import::BOOK_EXTENSIONS,
            crate::paths::SUPPORTED_EXT,
            "tek doğruluk: klasör taraması ve dosya kapısı aynı yedi uzantıyı açar"
        );
    }
}
