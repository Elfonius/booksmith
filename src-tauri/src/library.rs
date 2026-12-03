//! Library commands: `open_path`, `recent_books`, `library_books` and
//! `book_update_metadata`.
//!
//! A "file path coming from the command line" is untrusted input; the same
//! validation applies to paths coming from inside the app:
//! 1. UNC/network paths are rejected **without any I/O** (a confirmation flow comes later).
//! 2. Device/NT/verbatim device paths are rejected.
//! 3. The path must be absolute and the extension must be in the `books.format` list;
//!    the file-exists check (I/O) happens last, in `register_file`.
//!
//! `open_path` does not write SQL itself: it validates, calls
//! `booksmith-import::register_file` and returns a `BookSummary` (the Tauri shell
//! holds no domain rules or SQL; the validation here is a security boundary, not a business rule).
//!
//! Error bodies are `IpcError { code, message }`; `message` carries no personal
//! path (logging rule).

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use booksmith_core::ipc::{
    BookDetail, BookEditDetails, BookRemoveResult, BookSummary, IpcError, LibraryPage,
    OpenFileEvent, ResumeContext,
};
use booksmith_import::{ImportError, Origin, register_file, utc_now_rfc3339};
use booksmith_store::StoreError;
use booksmith_store::books::{
    Book, BookDetails, BookRow, DetailsUpdate, MetadataUpdate, book_by_id,
    book_details_get as store_details_get, library_rows, recent_rows, remove,
    reset_book_details as store_reset_details, restore,
    update_book_details as store_update_details, update_book_metadata,
};
use booksmith_store::progress::{
    get_progress, resume_context as store_resume_context, save_resume_snippet, set_next_note,
};
use rusqlite::Connection;
use tauri::State;

use crate::grants::{GrantKind, Grants};
use crate::paths::{PathGate, PathKind, gate_path};

/// Consumes the token; open commands do not accept raw paths.
/// The production (`OpenBook`) and test-hook (`TestBook`) kinds are tried in one call;
/// an attempt with the wrong kind does not burn the token.
fn consume_open_grant(grants: &Grants, token: &str) -> Result<PathBuf, IpcError> {
    grants
        .consume_any(token, &[GrantKind::OpenBook, GrantKind::TestBook])
        .ok_or_else(|| {
            ipc_error(
                "invalid-argument",
                "The file must be chosen with the file picker.",
            )
        })
}

/// Default length of the "recently opened" list (the library
/// view paginates).
pub const RECENT_BOOKS_LIMIT: u32 = 20;

/// `library_books` returns at most this many books per call (even if the client
/// passes a larger `limit`; keeps the IPC payload bounded). The client advances `offset`
/// by the returned `items.len()` and stops once it reaches `total`.
pub const LIBRARY_PAGE_MAX: u32 = 500;

/// App data directories: `%APPDATA%\BookSmith` (or `BookSmith-Store` in the packaged build).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DataPaths {
    pub root: PathBuf,
    pub db: PathBuf,
    pub backups: PathBuf,
}

/// Builds the data directories from the `%APPDATA%` value; performs no I/O.
pub fn data_paths(app_data: &OsStr) -> DataPaths {
    let root = PathBuf::from(app_data).join(crate::app_dir::dir_name());
    DataPaths {
        db: root.join("booksmith.db"),
        backups: root.join("backups"),
        root,
    }
}

/// The single writer connection shared by commands (single writer
/// thread). The protocol's read connection is separate (`asset::StoreBookBytes`).
///
/// `db` is an `Arc`: commands that do I/O move the connection into a
/// `spawn_blocking` job. The lock is **always** taken via [`lock_db`].
pub struct AppState {
    pub db: Arc<Mutex<Connection>>,
    /// Command-line/second-instance requests; the UI drains them with `take_pending_events`.
    /// Because an event can be missed on first launch, the **queue**, not the event
    /// itself, is the source of truth (single-instance forwarding).
    pub pending_events: Mutex<Vec<OpenFileEvent>>,
}

impl AppState {
    pub fn new(conn: Connection) -> Self {
        Self {
            db: Arc::new(Mutex::new(conn)),
            pending_events: Mutex::new(Vec::new()),
        }
    }

    /// Adds a request to the queue (a poisoned lock is recovered; no request is lost).
    pub fn push_pending(&self, events: Vec<OpenFileEvent>) {
        if events.is_empty() {
            return;
        }
        self.pending_events
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .extend(events);
    }

    /// Drains the queue; the UI calls it after every event (idempotent).
    pub fn take_pending(&self) -> Vec<OpenFileEvent> {
        std::mem::take(
            &mut *self
                .pending_events
                .lock()
                .unwrap_or_else(PoisonError::into_inner),
        )
    }
}

/// Takes the writer connection's lock; **recovers from poisoning**.
/// If a command panics while holding the lock, the `Mutex` is poisoned; the connection
/// itself is consistent (an open `rusqlite` transaction is rolled back on unwind), so we
/// continue via `into_inner` and clear the poison. Otherwise every following
/// command would return `internal`. All commands take the lock only from here.
pub fn lock_db(db: &Mutex<Connection>) -> MutexGuard<'_, Connection> {
    match db.lock() {
        Ok(guard) => guard,
        Err(poisoned) => {
            let guard = poisoned.into_inner();
            db.clear_poison();
            guard
        }
    }
}

/// Runs I/O work on Tauri's blocking pool: in Tauri 2 synchronous
/// commands run on the main thread, and a network drive/OneDrive "online-only"
/// file would freeze the UI. If the job panics the command
/// returns `internal`; the process lives on.
pub async fn run_blocking<T, F>(job: F) -> Result<T, IpcError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, IpcError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(job)
        .await
        .map_err(|_| internal_error())?
}

/// [`run_blocking`] + lock: runs the job on the blocking pool, under the DB lock.
pub async fn with_db<T, F>(db: Arc<Mutex<Connection>>, job: F) -> Result<T, IpcError>
where
    T: Send + 'static,
    F: FnOnce(&mut Connection) -> Result<T, IpcError> + Send + 'static,
{
    run_blocking(move || job(&mut lock_db(&db))).await
}

fn ipc_error(code: &str, message: &str) -> IpcError {
    IpcError {
        code: code.to_owned(),
        message: message.to_owned(),
        detail: None,
    }
}

fn internal_error() -> IpcError {
    ipc_error("internal", "The library is unavailable.")
}

/// Short user-facing message for a rejection code (carries no personal path).
fn rejection_message(reason: &str) -> &'static str {
    match reason {
        "too-long" => "The path is too long.",
        "device-path" => "Device paths are not allowed.",
        "not-absolute" => "The path must be absolute.",
        "alternate-stream" => "Alternate data streams are not allowed.",
        _ => "The file format is not supported.",
    }
}

/// Validates the path to open before any I/O. The **same** gate as the CLI ([`gate_path`]):
/// UNC/device, absoluteness, stream name, 4 KB and supported extension.
/// The returned path is the **normalized** path and is the one that gets registered (validated =
/// used). The file-exists check (I/O) happens after this function.
pub fn validate_open_path(path: &str) -> Result<PathBuf, IpcError> {
    match gate_path(path, PathKind::Book) {
        PathGate::Ready(checked) => Ok(checked),
        // A UNC confirmation flow comes later; for now it is explicitly rejected, with no I/O.
        PathGate::Network(_) => Err(ipc_error(
            "network-path",
            "Network paths are not supported yet.",
        )),
        PathGate::Rejected(reason) => Err(ipc_error(reason, rejection_message(reason))),
    }
}

/// Registers the validated path (or picks up the existing row). Only called with the
/// output of [`validate_open_path`]: the registered path is the validated path.
fn register_checked(
    conn: &mut Connection,
    checked: &Path,
    origin: Origin,
    opened: bool,
) -> Result<BookSummary, IpcError> {
    let text = checked.to_string_lossy();
    let book = register_file(conn, &text, origin, &utc_now_rfc3339(), opened)
        .map_err(import_error_to_ipc)?;
    // The file was just read (registration succeeded): `missing` is always `false`.
    summary_with_progress(conn, book, false)
}

/// Attaches the book's saved progress and builds the card payload.
fn summary_with_progress(
    conn: &Connection,
    book: Book,
    missing: bool,
) -> Result<BookSummary, IpcError> {
    let progress = get_progress(conn, &book.id).map_err(|_| internal_error())?;
    Ok(BookRow { book, progress }.to_summary(missing))
}

/// Whether the book's file exists on disk (the registered display path; read-only `stat`).
///
/// **Gate first**: if a path from the DB (including a malicious backup) is UNC,
/// a device, an ADS or a mapped network drive, not even `stat` is run; the book is shown
/// as "file missing" and that path is never touched.
pub fn file_present(path: &str) -> bool {
    match gate_path(path, PathKind::Book) {
        PathGate::Ready(checked) => checked.is_file(),
        PathGate::Network(_) | PathGate::Rejected(_) => false,
    }
}

/// Turns rows into card payloads; each book's file presence is queried via
/// `present`. Performs I/O: must be called **outside** the DB lock.
pub fn summaries_from_rows(rows: &[BookRow], present: &dyn Fn(&str) -> bool) -> Vec<BookSummary> {
    rows.iter()
        .map(|row| row.to_summary(!present(&row.book.file_path)))
        .collect()
}

/// The pure core of `open_path`: validate, register (or pick up the existing row), return
/// the summary. Needs no Tauri runtime; called directly in tests. `origin`:
/// the picker is `Library`, "Open with"/command line is `Opened`. `opened`:
/// is the registration a real open (`last_opened_at = now`)? The picker, `open_path` and
/// the command line's opened file pass `true`; the command line's remaining files
/// only enter the library (`false`).
pub fn open_path_in(
    conn: &mut Connection,
    path: &str,
    origin: Origin,
    opened: bool,
) -> Result<BookSummary, IpcError> {
    let checked = validate_open_path(path)?;
    register_checked(conn, &checked, origin, opened)
}

/// Warms the validated path **outside** the DB lock (a network drive or OneDrive
/// "online-only" file is hydrated by this read; the later locked `register_file`
/// read comes from cache). Errors are ignored; a real error is returned with an explicit code at registration.
fn prewarm_checked(checked: &Path) {
    let _ = booksmith_import::quick_hash(checked);
}

/// Warms a raw path; only a path that validates is warmed (no I/O on the rejection path).
pub fn prewarm_file(path: &str) {
    if let Ok(checked) = validate_open_path(path) {
        prewarm_checked(&checked);
    }
}

/// The variant of `open_path_in` that does its I/O outside the lock: validates, warms the
/// validated path without the lock, takes the lock only for registration.
pub fn open_path_unlocked(
    db: &Mutex<Connection>,
    path: &str,
    origin: Origin,
    opened: bool,
) -> Result<BookSummary, IpcError> {
    let checked = validate_open_path(path)?;
    prewarm_checked(&checked);
    register_checked(&mut lock_db(db), &checked, origin, opened)
}

/// Maximum byte length of a book id (`books.id` is a 36-byte UUIDv7 string).
pub const MAX_BOOK_ID_BYTES: usize = 64;

/// The same rule as the `bsasset` protocol's id format (`protocol::parse_book_id`):
/// `[a-z0-9][a-z0-9-]{0,63}`. If an id from the UI does not match, the DB is never
/// touched; user input never enters query text.
pub fn valid_book_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    let Some((first, rest)) = bytes.split_first() else {
        return false;
    };
    bytes.len() <= MAX_BOOK_ID_BYTES
        && (first.is_ascii_lowercase() || first.is_ascii_digit())
        && rest
            .iter()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || *byte == b'-')
}

/// The pure core of `book_get`: validates the id, reads the book from the DB.
pub fn book_get_in(conn: &Connection, id: &str) -> Result<BookDetail, IpcError> {
    if !valid_book_id(id) {
        return Err(ipc_error("invalid-argument", "The book id is not valid."));
    }
    book_by_id(conn, id)
        .map_err(|_| internal_error())?
        .map(|book| BookDetail::from(&book))
        .ok_or_else(|| ipc_error("not-found", "The book is not in the library."))
}

/// The pure core of `book_remove`: soft removal. The id format
/// is validated; the file, notes and progress are untouched. A second call is
/// idempotent (`already_removed`); a nonexistent id gives `not-found`.
pub fn book_remove_in(conn: &Connection, id: &str) -> Result<BookRemoveResult, IpcError> {
    if !valid_book_id(id) {
        return Err(ipc_error("invalid-argument", "The book id is not valid."));
    }
    let outcome = remove(conn, id).map_err(store_error_to_ipc)?;
    Ok(BookRemoveResult {
        book_id: id.to_owned(),
        removed_from_status: outcome.removed_from_status,
        already_removed: outcome.already_removed,
    })
}

/// The pure core of `book_restore`: returns a removed book to its previous state.
pub fn book_restore_in(conn: &Connection, id: &str) -> Result<(), IpcError> {
    if !valid_book_id(id) {
        return Err(ipc_error("invalid-argument", "The book id is not valid."));
    }
    restore(conn, id).map_err(store_error_to_ipc)
}

/// The pure core of `resume_context`: the resume sentence, last note,
/// note-for-later and last read. Read-only; the id format is validated.
pub fn resume_context_in(conn: &Connection, book_id: &str) -> Result<ResumeContext, IpcError> {
    if !valid_book_id(book_id) {
        return Err(ipc_error("invalid-argument", "The book id is not valid."));
    }
    store_resume_context(conn, book_id).map_err(|_| internal_error())
}

/// The pure core of `resume_snippet_save`: the resume sentence written by the reader
/// (empty/`None` deletes it). The text is sanitized in Rust and limited to 160 characters.
/// If there is no progress row yet it silently returns `false` (the reader retries on the next save).
pub fn resume_snippet_save_in(
    conn: &Connection,
    book_id: &str,
    snippet: Option<&str>,
) -> Result<bool, IpcError> {
    if !valid_book_id(book_id) {
        return Err(ipc_error("invalid-argument", "The book id is not valid."));
    }
    save_resume_snippet(conn, book_id, snippet).map_err(|_| internal_error())
}

/// The pure core of `resume_next_note_set`: "Leave a note for later" (single line, <= 200;
/// empty/`None` deletes it). The returned context reflects the current state.
pub fn resume_next_note_set_in(
    conn: &Connection,
    book_id: &str,
    text: Option<&str>,
) -> Result<ResumeContext, IpcError> {
    if !valid_book_id(book_id) {
        return Err(ipc_error("invalid-argument", "The book id is not valid."));
    }
    set_next_note(conn, book_id, text, &utc_now_rfc3339()).map_err(store_error_to_ipc)?;
    store_resume_context(conn, book_id).map_err(|_| internal_error())
}

fn store_error_to_ipc(error: StoreError) -> IpcError {
    match error {
        StoreError::NotFound(_) => ipc_error("not-found", "The book is not in the library."),
        _ => internal_error(),
    }
}

/// Shared error mapping for the v3 command modules (`shelves`, `sessions`, `settings`):
/// `not-found`, `conflict` (an invariant violation such as a name clash), otherwise `internal`.
/// Messages carry no personal data or paths.
pub(crate) fn v3_store_error_to_ipc(error: StoreError, what: &str) -> IpcError {
    match error {
        StoreError::NotFound(_) => ipc_error("not-found", &format!("The {what} is not available.")),
        StoreError::Conflict(_) => ipc_error("conflict", &format!("The {what} was refused.")),
        _ => internal_error(),
    }
}

/// IPC error constructor used by other modules.
pub(crate) fn make_ipc_error(code: &str, message: &str) -> IpcError {
    ipc_error(code, message)
}

/// The pure core of `open_picked_path`: if the file picker is cancelled it
/// returns `None` and no I/O/DB work is done; the chosen path goes through the
/// same validation as `open_path_in` (UNC/device first, I/O last).
pub fn handle_picked_path_in(
    conn: &mut Connection,
    picked: Option<&str>,
) -> Result<Option<BookSummary>, IpcError> {
    match picked {
        None => Ok(None),
        Some(path) => open_path_in(conn, path, Origin::Library, true).map(Some),
    }
}

/// `library_books` page size: clamped to [`LIBRARY_PAGE_MAX`]. `0` is not clamped
/// and yields an empty page (only `total`); the client must not treat that as "done".
pub fn clamp_page_limit(limit: u32) -> u32 {
    limit.min(LIBRARY_PAGE_MAX)
}

/// The DB stage of `library_books`: only `origin='library'` books and their progress;
/// `limit` is clamped by [`clamp_page_limit`]. File presence is **not** queried at this stage
/// (so the DB lock is not held across I/O); see [`library_page_from_rows`].
pub fn library_rows_in(
    conn: &Connection,
    offset: u32,
    limit: u32,
) -> Result<(Vec<BookRow>, u32), IpcError> {
    library_rows(conn, offset, clamp_page_limit(limit)).map_err(|_| internal_error())
}

/// The I/O stage of `library_books`: queries file presence and builds the page.
pub fn library_page_from_rows(
    rows: &[BookRow],
    total: u32,
    present: &dyn Fn(&str) -> bool,
) -> LibraryPage {
    LibraryPage {
        items: summaries_from_rows(rows, present),
        total,
    }
}

/// The single-piece pure core of `library_books` (tests): both stages back to back,
/// with file presence from the real disk.
pub fn library_books_in(
    conn: &Connection,
    offset: u32,
    limit: u32,
) -> Result<LibraryPage, IpcError> {
    let (rows, total) = library_rows_in(conn, offset, limit)?;
    Ok(library_page_from_rows(&rows, total, &file_present))
}

/// The DB stage of `recent_books` (see [`library_rows_in`]).
pub fn recent_rows_in(conn: &Connection, limit: u32) -> Result<Vec<BookRow>, IpcError> {
    recent_rows(conn, limit).map_err(|_| internal_error())
}

/// The single-piece pure core of `recent_books`.
pub fn recent_books_in(conn: &Connection, limit: u32) -> Result<Vec<BookSummary>, IpcError> {
    let rows = recent_rows_in(conn, limit)?;
    Ok(summaries_from_rows(&rows, &file_present))
}

/// Maximum byte length of `book_update_metadata` raw text input: anything
/// longer is rejected (sanitizing/truncation applies to input below this limit).
pub const MAX_RAW_METADATA_BYTES: usize = 64 * 1024;

/// The pure core of `book_update_metadata`: validates and writes the raw
/// title/author/page count the frontend read from PDF.js; returns the current card payload.
///
/// Validation (length limit, control-character cleanup, empty title -> file
/// name, page count 1..=1 000 000) and the `fold` sort keys live in the store
/// (`booksmith_store::books::update_book_metadata`); this layer checks the id format and
/// the raw size and maps errors to IPC codes. If no value changed
/// the row is untouched; it is safe to call on every open.
pub fn book_update_metadata_in(
    conn: &mut Connection,
    id: &str,
    title: Option<String>,
    author: Option<String>,
    page_count: Option<u32>,
) -> Result<BookSummary, IpcError> {
    if !valid_book_id(id) {
        return Err(ipc_error("invalid-argument", "The book id is not valid."));
    }
    for raw in [title.as_deref(), author.as_deref()].into_iter().flatten() {
        if raw.len() > MAX_RAW_METADATA_BYTES {
            return Err(ipc_error(
                "invalid-argument",
                "The metadata text is too long.",
            ));
        }
    }
    let update = MetadataUpdate {
        title,
        author,
        page_count,
    };
    let book =
        update_book_metadata(conn, id, &update, &utc_now_rfc3339()).map_err(
            |error| match error {
                StoreError::NotFound(_) => {
                    ipc_error("not-found", "The book is not in the library.")
                }
                StoreError::Conflict(_) => {
                    ipc_error("invalid-argument", "The page count is not valid.")
                }
                _ => internal_error(),
            },
        )?;
    let missing = !file_present(&book.file_path);
    summary_with_progress(conn, book, missing)
}

fn edit_details_of(details: BookDetails) -> BookEditDetails {
    BookEditDetails {
        id: details.id,
        title: details.title,
        author: details.author,
        series: details.series,
        file_name: details.file_name,
        edited: details.edited,
        original_title: details.original_title,
        original_author: details.original_author,
        original_series: details.original_series,
    }
}

fn details_error(error: StoreError) -> IpcError {
    match error {
        StoreError::NotFound(_) => ipc_error("not-found", "The book is not in the library."),
        _ => internal_error(),
    }
}

fn require_book_id(id: &str) -> Result<(), IpcError> {
    if valid_book_id(id) {
        Ok(())
    } else {
        Err(ipc_error("invalid-argument", "The book id is not valid."))
    }
}

/// The pure core of `book_details_get`: the edit dialog's current + original values.
pub fn book_details_get_in(conn: &mut Connection, id: &str) -> Result<BookEditDetails, IpcError> {
    require_book_id(id)?;
    store_details_get(conn, id)
        .map(edit_details_of)
        .map_err(details_error)
}

/// The pure core of `book_details_set`: title/author/series are written to the database ONLY
/// (the book file is untouched); sanitizing, empty title -> file name, `fold`
/// sort keys and keeping the original values are done in the store (single transaction).
pub fn book_details_set_in(
    conn: &mut Connection,
    id: &str,
    title: String,
    author: Option<String>,
    series: Option<String>,
) -> Result<BookEditDetails, IpcError> {
    require_book_id(id)?;
    for raw in [Some(&title), author.as_ref(), series.as_ref()]
        .into_iter()
        .flatten()
    {
        if raw.len() > MAX_RAW_METADATA_BYTES {
            return Err(ipc_error(
                "invalid-argument",
                "The metadata text is too long.",
            ));
        }
    }
    let update = DetailsUpdate {
        title,
        author,
        series,
    };
    store_update_details(conn, id, &update, &utc_now_rfc3339())
        .map(edit_details_of)
        .map_err(details_error)
}

/// The pure core of `book_details_reset`: returns to the information in the file (the original).
pub fn book_details_reset_in(conn: &mut Connection, id: &str) -> Result<BookEditDetails, IpcError> {
    require_book_id(id)?;
    store_reset_details(conn, id, &utc_now_rfc3339())
        .map(edit_details_of)
        .map_err(details_error)
}

/// Maps a `booksmith-import` error to an IPC code. `message` contains no path.
fn import_error_to_ipc(error: ImportError) -> IpcError {
    match error {
        ImportError::Io(io) if io.kind() == std::io::ErrorKind::NotFound => {
            ipc_error("missing-file", "The file does not exist or cannot be read.")
        }
        ImportError::Io(_) => ipc_error("io-error", "The file could not be read."),
        ImportError::NotAFile => ipc_error("not-a-file", "The path is not a regular file."),
        ImportError::UnsupportedFormat(_) => {
            ipc_error("unsupported-format", "The file format is not supported.")
        }
        ImportError::Store(_) => internal_error(),
    }
}

/// Registers the file in the library and returns its summary (the "Open with" pipeline).
/// Async: file I/O does not run on the main thread.
#[tauri::command]
pub async fn open_path(
    state: State<'_, AppState>,
    grants: State<'_, Grants>,
    grant: String,
) -> Result<BookSummary, IpcError> {
    let path = consume_open_grant(&grants, &grant)?;
    let db = Arc::clone(&state.db);
    run_blocking(move || open_path_unlocked(&db, &path.to_string_lossy(), Origin::Opened, true))
        .await
}

/// The "recently opened" list (most recently opened first, never-opened last).
#[tauri::command]
pub async fn recent_books(state: State<'_, AppState>) -> Result<Vec<BookSummary>, IpcError> {
    let rows = with_db(Arc::clone(&state.db), |conn| {
        recent_rows_in(conn, RECENT_BOOKS_LIMIT)
    })
    .await?;
    run_blocking(move || Ok(summaries_from_rows(&rows, &file_present))).await
}

/// The library grid: only books the user added (`library`),
/// page by page. `recent_books` remains for "recently opened". Each book's file
/// presence is queried after the DB lock is released (`missing`).
#[tauri::command]
pub async fn library_books(
    state: State<'_, AppState>,
    offset: u32,
    limit: u32,
) -> Result<LibraryPage, IpcError> {
    let (rows, total) = with_db(Arc::clone(&state.db), move |conn| {
        library_rows_in(conn, offset, limit)
    })
    .await?;
    run_blocking(move || Ok(library_page_from_rows(&rows, total, &file_present))).await
}

/// Validates and persists the raw title/author/page count read from PDF.js;
/// returns the current card payload. If no value changed the row is untouched.
#[tauri::command]
pub async fn book_update_metadata(
    state: State<'_, AppState>,
    book_id: String,
    title: Option<String>,
    author: Option<String>,
    page_count: Option<u32>,
) -> Result<BookSummary, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        book_update_metadata_in(conn, &book_id, title, author, page_count)
    })
    .await
}

/// Values for the book-info edit dialog: current + the original in the file.
#[tauri::command]
pub async fn book_details_get(
    state: State<'_, AppState>,
    book_id: String,
) -> Result<BookEditDetails, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        book_details_get_in(conn, &book_id)
    })
    .await
}

/// Writes the user's title/author/series edits to the database only.
#[tauri::command]
pub async fn book_details_set(
    state: State<'_, AppState>,
    book_id: String,
    title: String,
    author: Option<String>,
    series: Option<String>,
) -> Result<BookEditDetails, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        book_details_set_in(conn, &book_id, title, author, series)
    })
    .await
}

/// "Revert to file info": undoes the edit and writes the original title/author/series.
#[tauri::command]
pub async fn book_details_reset(
    state: State<'_, AppState>,
    book_id: String,
) -> Result<BookEditDetails, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        book_details_reset_in(conn, &book_id)
    })
    .await
}

/// Details of a single book: the reader calls this with `?view=reader&book=<id>`
/// and opens the PDF via `bsassetUrl(id)`.
#[tauri::command]
pub async fn book_get(state: State<'_, AppState>, id: String) -> Result<BookDetail, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| book_get_in(conn, &id)).await
}

/// Removes the book from the library: soft removal; the file,
/// notes and progress remain. `book_restore` undoes it using the `book_id` in the result.
#[tauri::command]
pub async fn book_remove(
    state: State<'_, AppState>,
    book_id: String,
) -> Result<BookRemoveResult, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        book_remove_in(conn, &book_id)
    })
    .await
}

/// Returns a removed book to its previous state ([Undo]).
#[tauri::command]
pub async fn book_restore(state: State<'_, AppState>, book_id: String) -> Result<(), IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        book_restore_in(conn, &book_id)
    })
    .await
}

/// Resume context: read by the library card and the reader slip.
#[tauri::command]
pub async fn resume_context(
    state: State<'_, AppState>,
    book_id: String,
) -> Result<ResumeContext, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        resume_context_in(conn, &book_id)
    })
    .await
}

/// Writes the reader's resume sentence (local only; not included in export).
#[tauri::command]
pub async fn resume_snippet_save(
    state: State<'_, AppState>,
    book_id: String,
    snippet: Option<String>,
) -> Result<bool, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        resume_snippet_save_in(conn, &book_id, snippet.as_deref())
    })
    .await
}

/// "Leave a note for later": one line per book; empty text deletes the note.
#[tauri::command]
pub async fn resume_next_note_set(
    state: State<'_, AppState>,
    book_id: String,
    text: Option<String>,
) -> Result<ResumeContext, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        resume_next_note_set_in(conn, &book_id, text.as_deref())
    })
    .await
}

/// Result of the file picker: only the single-use token issued by the Rust picker.
/// Raw paths are not accepted; if the token is missing/expired it returns
/// `invalid-argument` and no I/O/DB work is done.
#[tauri::command]
pub async fn open_picked_path(
    state: State<'_, AppState>,
    grants: State<'_, Grants>,
    grant: String,
) -> Result<Option<BookSummary>, IpcError> {
    let path = consume_open_grant(&grants, &grant)?;
    let db = Arc::clone(&state.db);
    run_blocking(move || {
        open_path_unlocked(&db, &path.to_string_lossy(), Origin::Library, true).map(Some)
    })
    .await
}

/// Drains the command-line/second-instance queue. Empty array = no pending
/// requests. The event (`open-book`) is only a signal; this is the source of truth.
#[tauri::command]
pub fn take_pending_events(state: State<'_, AppState>) -> Vec<OpenFileEvent> {
    state.take_pending()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    struct Fixture {
        dir: tempfile::TempDir,
        conn: Connection,
    }

    fn fixture() -> Fixture {
        let dir = tempfile::tempdir().expect("temp dir");
        let db_path = dir.path().join("booksmith.db");
        let mut conn = booksmith_store::open(&db_path).expect("open store");
        booksmith_store::migrate(&mut conn, None).expect("migrate");
        Fixture { dir, conn }
    }

    #[test]
    fn renderer_cannot_open_a_path_it_was_not_granted() {
        let grants = Grants::with_test_root(None);
        // Missing/random token: no raw path, error; no I/O at all.
        assert!(consume_open_grant(&grants, "deadbeef").is_err());
        let token = grants
            .issue(GrantKind::OpenBook, PathBuf::from(r"C:\books\a.pdf"))
            .expect("grant");
        assert_eq!(
            consume_open_grant(&grants, &token).expect("granted"),
            PathBuf::from(r"C:\books\a.pdf")
        );
        // Single use: the same token cannot open a second time.
        assert!(consume_open_grant(&grants, &token).is_err());
    }

    #[test]
    fn test_book_grants_open_through_the_test_hook() {
        let grants = Grants::with_test_root(None);
        let path = PathBuf::from(r"C:\books\test.pdf");
        let token = grants
            .issue(GrantKind::TestBook, path.clone())
            .expect("grant");
        // Wrong kind first: the token must not be burned.
        assert!(grants.consume(&token, GrantKind::OpenBook).is_none());
        assert_eq!(
            consume_open_grant(&grants, &token).expect("TestBook accepted"),
            path
        );
        // Single use: the test-hook token cannot open a second time.
        assert!(consume_open_grant(&grants, &token).is_err());
    }

    fn write_pdf(dir: &Path, name: &str, size: usize) -> PathBuf {
        let path = dir.join(name);
        let mut data = b"%PDF-1.4\n".to_vec();
        data.extend((0..size).map(|index| (index % 251) as u8));
        std::fs::write(&path, &data).expect("write pdf");
        path
    }

    fn fixture_with_same_book(pdf: &Path) -> Fixture {
        let mut other = fixture();
        open_path_in(
            &mut other.conn,
            &pdf.to_string_lossy(),
            Origin::Library,
            true,
        )
        .expect("add to the clean library");
        other
    }

    fn book_id_of(conn: &Connection) -> String {
        conn.query_row("SELECT id FROM books LIMIT 1", [], |row| row.get(0))
            .expect("the only book")
    }

    fn book_count(conn: &Connection) -> u32 {
        conn.query_row("SELECT COUNT(*) FROM books", [], |row| row.get(0))
            .expect("count books")
    }

    fn code<T: std::fmt::Debug>(result: Result<T, IpcError>) -> String {
        result.expect_err("expected an error").code
    }

    #[test]
    fn unc_and_device_paths_are_rejected_before_any_io() {
        let mut fixture = fixture();
        // File missing; the rejection comes before I/O (otherwise it would return missing-file).
        let unc = [
            r"\\sunucu\paylasim\kitap.pdf",
            r"\\?\UNC\sunucu\paylasim\kitap.pdf",
            "//sunucu/paylasim/kitap.pdf",
            r"\\sunucu@SSL\DavWWWRoot\kitap.pdf",
        ];
        for path in unc {
            assert_eq!(
                code(open_path_in(&mut fixture.conn, path, Origin::Opened, true)),
                "network-path",
                "{path}"
            );
        }
        // Device paths yield `device-path` only on Windows (on POSIX it is a relative or network path).
        #[cfg(windows)]
        let device = [
            r"\\?\GLOBALROOT\Device\Mup\sunucu\kitap.pdf",
            r"\\.\PhysicalDrive0",
            r"\??\C:\kitap.pdf",
            r"C:\a\CON.pdf",
        ];
        #[cfg(not(windows))]
        let device: [&str; 0] = [];
        for path in device {
            assert_eq!(
                code(open_path_in(&mut fixture.conn, path, Origin::Opened, true)),
                "device-path",
                "{path}"
            );
        }
        assert_eq!(book_count(&fixture.conn), 0, "hiçbir satır yazılmadı");
    }

    #[test]
    fn relative_and_unsupported_paths_are_rejected() {
        let mut fixture = fixture();
        assert_eq!(
            code(open_path_in(
                &mut fixture.conn,
                "kitap.pdf",
                Origin::Opened,
                true
            )),
            "not-absolute"
        );
        assert_eq!(
            code(open_path_in(
                &mut fixture.conn,
                r"C:goreli\kitap.pdf",
                Origin::Opened,
                true
            )),
            "not-absolute"
        );

        let docx = fixture.dir.path().join("notlar.mobi");
        std::fs::write(&docx, b"not a book").expect("write docx");
        assert_eq!(
            code(open_path_in(
                &mut fixture.conn,
                &docx.to_string_lossy(),
                Origin::Opened,
                true
            )),
            "unsupported-extension"
        );
        assert_eq!(book_count(&fixture.conn), 0);
    }

    #[test]
    fn open_path_accepts_txt_md_gate_and_rejects_png_and_ads() {
        // TXT/MD are now supported: a file absent from disk passes the gate, I/O
        // gives `missing-file`. PNG is still rejected at the string stage (never reaches I/O).
        let mut fixture = fixture();
        let dir = fixture.dir.path().to_string_lossy().into_owned();
        for name in ["notlar.txt", "readme.md"] {
            let path = format!(r"{dir}\{name}");
            assert_eq!(
                code(open_path_in(&mut fixture.conn, &path, Origin::Opened, true)),
                "missing-file",
                "{name}"
            );
        }
        let png = format!(r"{dir}\resim.png");
        assert_eq!(
            code(open_path_in(&mut fixture.conn, &png, Origin::Opened, true)),
            "unsupported-extension"
        );
        // ADS (Windows only): `x.pdf` really exists; the stream name ends in `.pdf` but must be rejected.
        #[cfg(windows)]
        {
            write_pdf(fixture.dir.path(), "x.pdf", 100);
            for ads in [
                format!(r"{dir}\x.pdf:evil.pdf"),
                format!(r"{dir}\x.txt:evil.pdf"),
                format!(r"\\?\{dir}\x.pdf:evil.pdf"),
            ] {
                assert_eq!(
                    code(open_path_in(&mut fixture.conn, &ads, Origin::Opened, true)),
                    "alternate-stream",
                    "{ads}"
                );
            }
        }
        assert_eq!(book_count(&fixture.conn), 0, "hiçbir satır yazılmadı");
    }

    #[test]
    fn open_path_registers_the_checked_path() {
        // Validated = registered: a forward-slash path comes through the gate
        // normalized; `books.file_path` must also carry the normalized form.
        let mut fixture = fixture();
        let pdf = write_pdf(fixture.dir.path(), "a.pdf", 100);
        let checked = pdf.to_string_lossy().into_owned();
        let slash = checked.replace('\\', "/");
        open_path_in(&mut fixture.conn, &slash, Origin::Opened, true).expect("slash open");
        let stored: String = fixture
            .conn
            .query_row("SELECT file_path FROM books", [], |row| row.get(0))
            .expect("file_path");
        assert_eq!(stored, checked);
    }

    #[test]
    fn open_path_rejects_overlong_paths_before_io() {
        // 4097 bytes: one over the `MAX_CLI_PATH_BYTES` (4 KB) limit; file missing.
        let mut fixture = fixture();
        let long = format!(
            r"C:\{}.pdf",
            "a".repeat(crate::paths::MAX_CLI_PATH_BYTES - 6)
        );
        assert_eq!(
            code(open_path_in(&mut fixture.conn, &long, Origin::Opened, true)),
            "too-long"
        );
        assert_eq!(book_count(&fixture.conn), 0);
    }

    #[test]
    fn missing_file_and_directory_are_rejected() {
        let mut fixture = fixture();
        let missing = fixture.dir.path().join("yok.pdf");
        assert_eq!(
            code(open_path_in(
                &mut fixture.conn,
                &missing.to_string_lossy(),
                Origin::Opened,
                true
            )),
            "missing-file"
        );

        let folder = fixture.dir.path().join("klasor.pdf");
        std::fs::create_dir(&folder).expect("create dir");
        assert_eq!(
            code(open_path_in(
                &mut fixture.conn,
                &folder.to_string_lossy(),
                Origin::Opened,
                true
            )),
            "not-a-file"
        );
        assert_eq!(book_count(&fixture.conn), 0);
    }

    #[test]
    fn open_path_registers_once_and_returns_a_summary() {
        let mut fixture = fixture();
        let pdf = write_pdf(fixture.dir.path(), "kitap.pdf", 3000);
        let display = pdf.to_string_lossy().into_owned();

        let first =
            open_path_in(&mut fixture.conn, &display, Origin::Opened, true).expect("open path");
        assert_eq!(first.title, "kitap");
        assert_eq!(first.format, "pdf");
        assert_eq!(
            first.file_size,
            std::fs::metadata(&pdf).expect("metadata").len()
        );
        assert_eq!(first.id.len(), 36, "UUIDv7 metin biçimi");
        assert_eq!(book_count(&fixture.conn), 1);

        // Same file spelled differently: single row, same id.
        // Case-insensitivity only on Windows and macOS (on Linux it is a different file).
        let slash = display.replace('\\', "/");
        #[cfg(any(windows, target_os = "macos"))]
        {
            let upper = display.to_ascii_uppercase();
            assert_eq!(
                open_path_in(&mut fixture.conn, &upper, Origin::Opened, true)
                    .expect("upper")
                    .id,
                first.id
            );
        }
        assert_eq!(
            open_path_in(&mut fixture.conn, &slash, Origin::Opened, true)
                .expect("slash")
                .id,
            first.id
        );
        assert_eq!(book_count(&fixture.conn), 1);
    }

    #[test]
    fn recent_books_returns_opened_first_then_newest() {
        let mut fixture = fixture();
        let a = write_pdf(fixture.dir.path(), "a.pdf", 100);
        let b = write_pdf(fixture.dir.path(), "b.pdf", 100);
        let first = open_path_in(
            &mut fixture.conn,
            &a.to_string_lossy(),
            Origin::Opened,
            true,
        )
        .expect("a");
        let second = open_path_in(
            &mut fixture.conn,
            &b.to_string_lossy(),
            Origin::Opened,
            true,
        )
        .expect("b");
        // Open paths now write a timestamp; set up the "never opened" state.
        fixture
            .conn
            .execute("UPDATE books SET last_opened_at = NULL", [])
            .expect("clear");
        fixture
            .conn
            .execute(
                "UPDATE books SET last_opened_at = '2026-10-29T12:00:00Z' WHERE id = ?1",
                [&first.id],
            )
            .expect("mark opened");

        let recent = recent_books_in(&fixture.conn, RECENT_BOOKS_LIMIT).expect("recent");
        let ids: Vec<&str> = recent.iter().map(|book| book.id.as_str()).collect();
        assert_eq!(ids, [first.id.as_str(), second.id.as_str()]);

        assert!(recent_books_in(&fixture.conn, 0).expect("zero").is_empty());
        assert_eq!(recent_books_in(&fixture.conn, 1).expect("one").len(), 1);
    }

    #[test]
    fn picked_books_land_in_the_library_page_and_cli_books_do_not() {
        let mut fixture = fixture();
        let picked = write_pdf(fixture.dir.path(), "secilen.pdf", 100);
        let cli = write_pdf(fixture.dir.path(), "fatura.pdf", 100);

        handle_picked_path_in(&mut fixture.conn, Some(&picked.to_string_lossy()))
            .expect("picked")
            .expect("summary");
        open_path_in(
            &mut fixture.conn,
            &cli.to_string_lossy(),
            Origin::Opened,
            true,
        )
        .expect("cli");

        let page = library_books_in(&fixture.conn, 0, 50).expect("page");
        assert_eq!(page.total, 1, "yalnız seçiciyle eklenen kitap");
        assert_eq!(page.items.len(), 1);
        assert_eq!(page.items[0].title, "secilen");
        // "Recently opened" shows both.
        assert_eq!(
            recent_books_in(&fixture.conn, RECENT_BOOKS_LIMIT)
                .expect("recent")
                .len(),
            2
        );

        // A book opened via the CLI is promoted to the library when added through the picker.
        handle_picked_path_in(&mut fixture.conn, Some(&cli.to_string_lossy()))
            .expect("picked cli")
            .expect("summary");
        assert_eq!(
            library_books_in(&fixture.conn, 0, 50).expect("page").total,
            2
        );
    }

    #[test]
    fn clamp_page_limit_caps_at_the_page_max() {
        // The TS side (`LIBRARY_PAGE_MAX`, `src/ipc/index.ts`) carries this value;
        // if it changes, `src/ipc/contract.test.ts` goes red.
        assert_eq!(LIBRARY_PAGE_MAX, 500);
        assert_eq!(clamp_page_limit(10_000), 500);
        assert_eq!(clamp_page_limit(u32::MAX), 500);
        assert_eq!(clamp_page_limit(500), 500);
        assert_eq!(clamp_page_limit(499), 499);
        assert_eq!(clamp_page_limit(0), 0, "0 boş sayfa demektir");
    }

    #[test]
    fn library_books_returns_at_most_page_max_items() {
        let fixture = fixture();
        // 501 rows: via direct SQL instead of writing real PDFs (fast).
        for index in 0..=LIBRARY_PAGE_MAX {
            fixture
                .conn
                .execute(
                    "INSERT INTO books (id, file_path, path_key, file_name, format, file_size,
                         quick_hash, title, sort_title, origin, added_at, updated_at)
                     VALUES (?1, ?1, ?1, ?1, 'pdf', 1, 'q:x', ?1, ?1, 'library', ?2, ?2)",
                    rusqlite::params![
                        format!("b{index:04}"),
                        format!("2026-10-01T10:00:00.{index:04}Z")
                    ],
                )
                .expect("insert");
        }
        let page = library_books_in(&fixture.conn, 0, u32::MAX).expect("page");
        assert_eq!(page.total, LIBRARY_PAGE_MAX + 1);
        assert_eq!(page.items.len(), LIBRARY_PAGE_MAX as usize, "kırpıldı");
        let rest = library_books_in(&fixture.conn, LIBRARY_PAGE_MAX, u32::MAX).expect("rest");
        assert_eq!(rest.items.len(), 1);
        // The summary carries the opened and added timestamps.
        assert!(!page.items[0].added_at.is_empty());
    }

    #[test]
    fn library_books_pages_past_twenty_and_clamps_the_limit() {
        let mut fixture = fixture();
        for index in 0..25 {
            let pdf = write_pdf(fixture.dir.path(), &format!("k{index:02}.pdf"), 10 + index);
            handle_picked_path_in(&mut fixture.conn, Some(&pdf.to_string_lossy()))
                .expect("picked")
                .expect("summary");
        }
        let first = library_books_in(&fixture.conn, 0, 20).expect("first");
        let second = library_books_in(&fixture.conn, 20, 20).expect("second");
        assert_eq!((first.total, first.items.len()), (25, 20));
        assert_eq!((second.total, second.items.len()), (25, 5));

        let huge = library_books_in(&fixture.conn, 0, u32::MAX).expect("huge");
        assert_eq!(huge.items.len(), 25);
        assert!(
            library_books_in(&fixture.conn, 0, 0)
                .expect("zero")
                .items
                .is_empty()
        );
    }

    fn last_opened(conn: &Connection, id: &str) -> Option<String> {
        conn.query_row(
            "SELECT last_opened_at FROM books WHERE id = ?1",
            [id],
            |row| row.get(0),
        )
        .expect("last_opened_at")
    }

    #[test]
    fn every_open_path_stamps_last_opened_at_on_new_and_existing_books() {
        let mut fixture = fixture();
        let a = write_pdf(fixture.dir.path(), "a.pdf", 50);
        let b = write_pdf(fixture.dir.path(), "b.pdf", 60);

        // open_path ("Open with"): the new record already counts as opened.
        let via_open = open_path_in(
            &mut fixture.conn,
            &a.to_string_lossy(),
            Origin::Opened,
            true,
        )
        .expect("open_path");
        assert!(last_opened(&fixture.conn, &via_open.id).is_some());

        // open_picked_path (Add book -> reader): the new record counts as opened.
        let via_pick = handle_picked_path_in(&mut fixture.conn, Some(&b.to_string_lossy()))
            .expect("picked")
            .expect("summary");
        assert!(last_opened(&fixture.conn, &via_pick.id).is_some());

        // Reopening an existing book refreshes the timestamp.
        fixture
            .conn
            .execute(
                "UPDATE books SET last_opened_at = '2020-01-01T00:00:00Z'",
                [],
            )
            .expect("age");
        open_path_in(
            &mut fixture.conn,
            &a.to_string_lossy(),
            Origin::Opened,
            true,
        )
        .expect("reopen");
        let fresh = last_opened(&fixture.conn, &via_open.id).expect("stamped");
        assert!(fresh.as_str() > "2020-01-01T00:00:00Z");
    }

    #[test]
    fn book_get_returns_the_detail_and_rejects_unknown_or_malformed_ids() {
        let mut fixture = fixture();
        let pdf = write_pdf(fixture.dir.path(), "ayrinti.pdf", 1234);
        let summary = open_path_in(
            &mut fixture.conn,
            &pdf.to_string_lossy(),
            Origin::Opened,
            true,
        )
        .expect("open");

        let detail = book_get_in(&fixture.conn, &summary.id).expect("detail");
        assert_eq!(detail.id, summary.id);
        assert_eq!(detail.title, summary.title);
        assert_eq!(detail.format, "pdf");
        assert_eq!(detail.file_size, summary.file_size);
        assert_eq!(detail.quick_hash, summary.quick_hash);
        assert_eq!(detail.author, None);

        assert_eq!(
            code(book_get_in(
                &fixture.conn,
                "00000000-0000-7000-8000-000000000000"
            )),
            "not-found"
        );
        // Format check without hitting the DB: empty, uppercase, path character, too long.
        let long = "a".repeat(MAX_BOOK_ID_BYTES + 1);
        for bad in ["", "A-UPPER", "../x", "a b", "kitap.pdf", long.as_str()] {
            assert_eq!(
                code(book_get_in(&fixture.conn, bad)),
                "invalid-argument",
                "{bad}"
            );
        }
        assert!(valid_book_id("01930000-0000-7000-8000-000000000000"));
        assert!(valid_book_id("0"));
    }

    #[test]
    fn picked_path_cancel_does_nothing_and_a_choice_uses_the_open_path_gate() {
        let mut fixture = fixture();
        assert_eq!(
            handle_picked_path_in(&mut fixture.conn, None).expect("cancel"),
            None
        );
        assert_eq!(book_count(&fixture.conn), 0, "iptalde yazım yok");

        let pdf = write_pdf(fixture.dir.path(), "secim.pdf", 512);
        let picked = handle_picked_path_in(&mut fixture.conn, Some(&pdf.to_string_lossy()))
            .expect("picked")
            .expect("a summary");
        assert_eq!(picked.title, "secim");
        assert_eq!(book_count(&fixture.conn), 1);

        // Picking the same file twice leaves a single row.
        let again = handle_picked_path_in(&mut fixture.conn, Some(&pdf.to_string_lossy()))
            .expect("again")
            .expect("summary");
        assert_eq!(again.id, picked.id);
        assert_eq!(book_count(&fixture.conn), 1);

        // An unsupported type arriving despite the picker filter gives an explicit error.
        let exe = fixture.dir.path().join("kurulum.exe");
        std::fs::write(&exe, b"MZ").expect("write exe");
        assert_eq!(
            code(handle_picked_path_in(
                &mut fixture.conn,
                Some(&exe.to_string_lossy())
            )),
            "unsupported-extension"
        );
        assert_eq!(book_count(&fixture.conn), 1);
    }

    #[test]
    fn pending_events_are_drained_once() {
        let mut fixture = fixture();
        let pdf = write_pdf(fixture.dir.path(), "kuyruk.pdf", 64);
        let summary = open_path_in(
            &mut fixture.conn,
            &pdf.to_string_lossy(),
            Origin::Opened,
            true,
        )
        .expect("open");
        let state = AppState::new(fixture.conn);
        state.push_pending(vec![OpenFileEvent::opened(summary.clone())]);
        let first = state.take_pending();
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].status, booksmith_core::ipc::STATUS_OPENED);
        assert!(state.take_pending().is_empty(), "kuyruk bir kez boşalır");

        state.push_pending(vec![OpenFileEvent::rejected("network-path")]);
        let second = state.take_pending();
        assert_eq!(second.len(), 1);
        assert_eq!(second[0].code.as_deref(), Some("network-path"));
    }

    #[test]
    fn poisoned_mutex_recovers() {
        let mut fixture = fixture();
        let pdf = write_pdf(fixture.dir.path(), "zehir.pdf", 64);
        open_path_in(
            &mut fixture.conn,
            &pdf.to_string_lossy(),
            Origin::Library,
            true,
        )
        .expect("seed");
        let state = AppState::new(fixture.conn);

        // A command that panics while holding the lock: the Mutex is poisoned.
        let db = Arc::clone(&state.db);
        let joined = std::thread::spawn(move || {
            let _guard = db.lock().expect("lock");
            panic!("simulated command panic");
        })
        .join();
        assert!(joined.is_err());
        assert!(state.db.is_poisoned(), "önkoşul: kilit zehirli");

        // Later commands do not return `internal`; data is read and the poison is cleared.
        let books = recent_books_in(&lock_db(&state.db), RECENT_BOOKS_LIMIT)
            .expect("komut zehirlenmeden kurtarıldı");
        assert_eq!(books.len(), 1);
        assert!(!state.db.is_poisoned(), "zehir temizlendi");

        // The pending event queue is recovered in the same way.
        let pending = Arc::new(state);
        let poisoner = Arc::clone(&pending);
        let _ = std::thread::spawn(move || {
            let _guard = poisoner.pending_events.lock().expect("lock");
            panic!("simulated panic");
        })
        .join();
        pending.push_pending(vec![OpenFileEvent::rejected("network-path")]);
        assert_eq!(pending.take_pending().len(), 1);
    }

    #[test]
    fn open_path_unlocked_validates_before_touching_the_lock() {
        let fixture = fixture();
        let db = Mutex::new(fixture.conn);
        // While the lock is held elsewhere, a UNC path is rejected without needing the lock at all.
        let _held = db.lock().expect("lock");
        let unc = r"\\sunucu\paylasim\kitap.pdf";
        let result = open_path_unlocked(&db, unc, Origin::Opened, true);
        assert_eq!(code(result), "network-path");
    }

    #[cfg(windows)]
    #[test]
    fn data_paths_follow_the_spec_layout() {
        let paths = data_paths(OsStr::new(r"C:\appdata"));
        assert_eq!(paths.root, PathBuf::from(r"C:\appdata\BookSmith"));
        assert_eq!(
            paths.db,
            PathBuf::from(r"C:\appdata\BookSmith\booksmith.db")
        );
        assert_eq!(
            paths.backups,
            PathBuf::from(r"C:\appdata\BookSmith\backups")
        );
    }

    // ------------------------------------------------------------ soft removal

    use crate::reader::{
        annotation_create_in, annotation_list_in, export_doc_in, progress_get_in, progress_save_in,
    };
    use booksmith_core::ipc::AnnotationInput;

    const NOTE_LOCATOR: &str = r#"{"v":1,"type":"pdf","page":3,"page_label":"1","page_size":{"w":612,"h":792},"rotation":0,"segments":[{"page":3,"rects":[{"x":0.1,"y":0.2,"w":0.3,"h":0.02}]}],"quote":"Işık","prefix":"","suffix":""}"#;

    fn add_note(conn: &mut Connection, book_id: &str, hash: &str, text: &str) {
        annotation_create_in(
            conn,
            AnnotationInput {
                book_id: book_id.to_owned(),
                kind: "highlight".to_owned(),
                color: Some("yellow".to_owned()),
                quote: Some(text.to_owned()),
                note: Some(format!("not {text}")),
                locator_json: NOTE_LOCATOR.to_owned(),
                anchored_hash: hash.to_owned(),
            },
        )
        .expect("note");
    }

    fn save_progress(conn: &mut Connection, book_id: &str, hash: &str) {
        progress_save_in(
            conn,
            book_id,
            r#"{"v":1,"type":"pdf","page":7}"#,
            hash,
            0.7,
            Some("7".to_owned()),
        )
        .expect("progress");
    }

    fn status_row(conn: &Connection, id: &str) -> (String, Option<String>) {
        conn.query_row(
            "SELECT status, removed_from_status FROM books WHERE id = ?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .expect("status row")
    }

    #[test]
    fn remove_then_restore_keeps_progress_notes_and_file_and_expired_undo_leaves_it_removed() {
        // "Remove + Undo": soft removal; Undo returns progress and
        // notes as they were; if the Undo window expires unpressed the book stays removed,
        // but notes/progress remain and come back when the same file is re-added.
        let mut fixture = fixture();
        let pdf = write_pdf(fixture.dir.path(), "kitap.pdf", 1500);
        let bytes_before = std::fs::read(&pdf).expect("bytes");
        let book = open_path_in(
            &mut fixture.conn,
            &pdf.to_string_lossy(),
            Origin::Library,
            true,
        )
        .expect("add");
        add_note(&mut fixture.conn, &book.id, &book.quick_hash, "kutsal");
        save_progress(&mut fixture.conn, &book.id, &book.quick_hash);

        let page = library_books_in(&fixture.conn, 0, 50).expect("page");
        assert_eq!(page.items[0].progress, Some(0.7));
        assert_eq!(page.items[0].current_page, Some(7));

        // Remove: drops out of the library and "recently opened" (no Continue candidate remains).
        book_remove_in(&fixture.conn, &book.id).expect("remove");
        assert_eq!(
            library_books_in(&fixture.conn, 0, 50).expect("page").total,
            0
        );
        assert!(
            recent_books_in(&fixture.conn, 20)
                .expect("recent")
                .is_empty()
        );
        let export = export_doc_in(&fixture.conn, Some(&book.id)).expect("export");
        assert_eq!(export.annotations.len(), 1, "not kaybolmaz");
        assert_eq!(export.progress.len(), 1, "ilerleme kaybolmaz");

        // Undo (before the window expires): progress, page and notes return unchanged.
        book_restore_in(&fixture.conn, &book.id).expect("restore");
        let back = library_books_in(&fixture.conn, 0, 50).expect("page");
        assert_eq!(back.total, 1);
        assert_eq!(back.items[0].progress, Some(0.7));
        assert_eq!(back.items[0].current_page, Some(7));
        assert_eq!(
            export_doc_in(&fixture.conn, Some(&book.id))
                .expect("export")
                .annotations
                .len(),
            1
        );

        // The window expired, Undo not pressed: stays removed; re-adding (picker/drop)
        // brings the same book back with its progress and does not open a new book.
        book_remove_in(&fixture.conn, &book.id).expect("remove again");
        assert_eq!(status_row(&fixture.conn, &book.id).0, "removed");
        let revived = open_path_in(
            &mut fixture.conn,
            &pdf.to_string_lossy(),
            Origin::Library,
            false,
        )
        .expect("re-add");
        assert_eq!(revived.id, book.id);
        assert_eq!(revived.progress, Some(0.7));
        assert_eq!(book_count(&fixture.conn), 1);

        assert_eq!(
            std::fs::read(&pdf).expect("bytes"),
            bytes_before,
            "dosya değişmedi"
        );
    }

    #[test]
    fn dropped_paths_use_the_picker_gate_and_never_touch_files() {
        // Drag-and-drop goes through the same gate as `open_picked_path`: an unsupported
        // type, folder, UNC, device, stream name and relative path are rejected; a valid file is
        // added with library origin; the source file is untouched; a double drop is a single row.
        let mut fixture = fixture();
        let dir = fixture.dir.path().to_string_lossy().into_owned();
        let pdf = write_pdf(fixture.dir.path(), "kitap.pdf", 600);
        let bytes_before = std::fs::read(&pdf).expect("bytes");
        let photo = fixture.dir.path().join("foto.png");
        std::fs::write(&photo, b"png").expect("png");
        let folder = fixture.dir.path().join("Kitaplarim");
        std::fs::create_dir(&folder).expect("folder");
        let folder_pdf = fixture.dir.path().join("klasor.pdf");
        std::fs::create_dir(&folder_pdf).expect("folder named .pdf");

        let mut drop = |path: &str| handle_picked_path_in(&mut fixture.conn, Some(path));
        assert_eq!(
            code(drop(&photo.to_string_lossy())),
            "unsupported-extension",
            "görsel"
        );
        assert_eq!(
            code(drop(&folder.to_string_lossy())),
            "unsupported-extension",
            "klasör (taraması kapsam dışı)"
        );
        assert_eq!(
            code(drop(&folder_pdf.to_string_lossy())),
            "not-a-file",
            "klasör .pdf adı taşısa da dosya değil"
        );
        assert_eq!(code(drop(r"\\sunucu\paylasim\kitap.pdf")), "network-path");
        #[cfg(windows)]
        {
            assert_eq!(code(drop(r"\\.\PhysicalDrive0")), "device-path");
            assert_eq!(
                code(drop(&format!(r"{dir}\kitap.pdf:evil.pdf"))),
                "alternate-stream"
            );
        }
        assert_eq!(code(drop("kitap.pdf")), "not-absolute");
        assert_eq!(
            drop(&format!(r"{dir}\yok.epub")).expect_err("yok").code,
            "missing-file"
        );

        let added = drop(&pdf.to_string_lossy())
            .expect("geçerli dosya")
            .expect("özet");
        let again = drop(&pdf.to_string_lossy())
            .expect("ikinci bırakma")
            .expect("özet");
        assert_eq!(added.id, again.id, "çift bırakma tek satır");
        assert_eq!(book_count(&fixture.conn), 1, "reddedilenler satır yazmadı");
        let origin: String = fixture
            .conn
            .query_row("SELECT origin FROM books", [], |row| row.get(0))
            .expect("origin");
        assert_eq!(origin, "library");
        assert_eq!(std::fs::read(&pdf).expect("bytes"), bytes_before);
    }

    #[test]
    fn restore_command_restores_previous_status() {
        let mut fixture = fixture();
        let pdf = write_pdf(fixture.dir.path(), "kitap.pdf", 400);
        let book = open_path_in(
            &mut fixture.conn,
            &pdf.to_string_lossy(),
            Origin::Library,
            false,
        )
        .expect("add");
        fixture
            .conn
            .execute(
                "UPDATE books SET status = 'missing' WHERE id = ?1",
                [&book.id],
            )
            .expect("missing");

        let removed = book_remove_in(&fixture.conn, &book.id).expect("remove");
        assert_eq!(removed.book_id, book.id);
        assert_eq!(removed.removed_from_status, "missing");
        assert!(!removed.already_removed);
        assert_eq!(
            status_row(&fixture.conn, &book.id),
            ("removed".to_owned(), Some("missing".to_owned()))
        );

        book_restore_in(&fixture.conn, &book.id).expect("restore");
        assert_eq!(
            status_row(&fixture.conn, &book.id),
            ("missing".to_owned(), None)
        );
        let page = library_books_in(&fixture.conn, 0, 50).expect("page");
        assert_eq!(page.total, 1, "geri alınan kitap kütüphanede");
    }

    #[test]
    fn remove_and_restore_validate_ids_and_report_unknown() {
        let fixture = fixture();
        assert_eq!(code(book_remove_in(&fixture.conn, "")), "invalid-argument");
        assert_eq!(
            code(book_remove_in(&fixture.conn, "C:\\x")),
            "invalid-argument"
        );
        assert_eq!(
            code(book_restore_in(&fixture.conn, "../x")),
            "invalid-argument"
        );
        assert_eq!(code(book_remove_in(&fixture.conn, "ghost")), "not-found");
        assert_eq!(code(book_restore_in(&fixture.conn, "ghost")), "not-found");
    }

    fn dir_listing(dir: &Path) -> Vec<String> {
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

    #[test]
    fn remove_does_not_touch_file() {
        let mut fixture = fixture();
        let pdf = write_pdf(fixture.dir.path(), "kitap.pdf", 2000);
        let book = open_path_in(
            &mut fixture.conn,
            &pdf.to_string_lossy(),
            Origin::Library,
            true,
        )
        .expect("add");
        // Read-only file: a write/delete attempt would have errored during removal.
        let original = std::fs::metadata(&pdf).expect("meta").permissions();
        let mut permissions = original.clone();
        permissions.set_readonly(true);
        std::fs::set_permissions(&pdf, permissions).expect("readonly");
        let before_bytes = std::fs::read(&pdf).expect("read");
        let before_meta = std::fs::metadata(&pdf).expect("meta");
        let before_dir = dir_listing(fixture.dir.path());

        book_remove_in(&fixture.conn, &book.id).expect("remove");
        book_restore_in(&fixture.conn, &book.id).expect("restore");
        book_remove_in(&fixture.conn, &book.id).expect("remove again");

        assert!(pdf.is_file(), "dosya yerinde");
        assert_eq!(std::fs::read(&pdf).expect("read"), before_bytes, "bayt");
        let after_meta = std::fs::metadata(&pdf).expect("meta");
        assert_eq!(after_meta.len(), before_meta.len());
        assert_eq!(
            after_meta.modified().expect("mtime"),
            before_meta.modified().expect("mtime"),
            "değişiklik zamanı"
        );
        assert!(after_meta.permissions().readonly(), "özellikler");
        assert_eq!(
            dir_listing(fixture.dir.path()),
            before_dir,
            "klasörde yeni/silinen dosya yok"
        );
        // Clear read-only so the temp folder can be cleaned up.
        std::fs::set_permissions(&pdf, original).expect("restore permissions");
    }

    #[test]
    fn remove_and_restore_work_without_the_file() {
        // Removal never looks at the file system: it works even when the file is missing.
        let mut fixture = fixture();
        let pdf = write_pdf(fixture.dir.path(), "kitap.pdf", 500);
        let book = open_path_in(
            &mut fixture.conn,
            &pdf.to_string_lossy(),
            Origin::Library,
            true,
        )
        .expect("add");
        std::fs::remove_file(&pdf).expect("delete file");

        book_remove_in(&fixture.conn, &book.id).expect("remove without file");
        book_restore_in(&fixture.conn, &book.id).expect("restore without file");
        assert_eq!(status_row(&fixture.conn, &book.id), ("ok".to_owned(), None));
    }

    #[test]
    fn open_path_of_removed_missing_book_revives_as_ok_but_restore_keeps_missing() {
        let mut fixture = fixture();
        let pdf = write_pdf(fixture.dir.path(), "kitap.pdf", 600);
        let display = pdf.to_string_lossy().into_owned();
        let book = open_path_in(&mut fixture.conn, &display, Origin::Library, true).expect("add");
        fixture
            .conn
            .execute(
                "UPDATE books SET status = 'missing' WHERE id = ?1",
                [&book.id],
            )
            .expect("missing");

        // File found/opened: a stale 'missing' does not come back.
        book_remove_in(&fixture.conn, &book.id).expect("remove");
        open_path_in(&mut fixture.conn, &display, Origin::Opened, true).expect("open");
        assert_eq!(status_row(&fixture.conn, &book.id), ("ok".to_owned(), None));

        // Undo without a file check writes the previous state.
        fixture
            .conn
            .execute(
                "UPDATE books SET status = 'missing' WHERE id = ?1",
                [&book.id],
            )
            .expect("missing");
        book_remove_in(&fixture.conn, &book.id).expect("remove");
        book_restore_in(&fixture.conn, &book.id).expect("restore");
        assert_eq!(
            status_row(&fixture.conn, &book.id),
            ("missing".to_owned(), None)
        );
    }

    #[test]
    fn export_unchanged_by_remove() {
        let mut fixture = fixture();
        let a = write_pdf(fixture.dir.path(), "a.pdf", 300);
        let b = write_pdf(fixture.dir.path(), "b.pdf", 700);
        let book_a = open_path_in(
            &mut fixture.conn,
            &a.to_string_lossy(),
            Origin::Library,
            true,
        )
        .expect("a");
        let book_b = open_path_in(
            &mut fixture.conn,
            &b.to_string_lossy(),
            Origin::Library,
            true,
        )
        .expect("b");
        for index in 0..5 {
            add_note(
                &mut fixture.conn,
                &book_a.id,
                &book_a.quick_hash,
                &format!("A{index}"),
            );
            add_note(
                &mut fixture.conn,
                &book_b.id,
                &book_b.quick_hash,
                &format!("B{index}"),
            );
        }
        save_progress(&mut fixture.conn, &book_a.id, &book_a.quick_hash);
        save_progress(&mut fixture.conn, &book_b.id, &book_b.quick_hash);

        let golden = |conn: &Connection| {
            let mut value =
                serde_json::to_value(export_doc_in(conn, None).expect("export")).expect("json");
            value.as_object_mut().expect("object").remove("exported_at");
            value
        };
        let before = golden(&fixture.conn);
        assert_eq!(before["books"].as_array().expect("books").len(), 2);

        book_remove_in(&fixture.conn, &book_b.id).expect("remove b");
        let after = golden(&fixture.conn);
        assert_eq!(after, before, "dışa aktarma kaldırmadan etkilenmez");
        let single = export_doc_in(&fixture.conn, Some(&book_b.id)).expect("single export");
        assert_eq!(
            single.annotations.len(),
            5,
            "kaldırılmış kitabın notları durur"
        );
        assert_eq!(single.progress.len(), 1);

        book_restore_in(&fixture.conn, &book_b.id).expect("restore");
        assert_eq!(golden(&fixture.conn), before);
    }

    #[test]
    fn open_path_of_removed_book_revives() {
        let mut fixture = fixture();
        let pdf = write_pdf(fixture.dir.path(), "kitap.pdf", 900);
        let display = pdf.to_string_lossy().into_owned();
        let book = open_path_in(&mut fixture.conn, &display, Origin::Library, true).expect("add");
        add_note(&mut fixture.conn, &book.id, &book.quick_hash, "kalır");
        save_progress(&mut fixture.conn, &book.id, &book.quick_hash);
        book_remove_in(&fixture.conn, &book.id).expect("remove");
        assert_eq!(
            library_books_in(&fixture.conn, 0, 50).expect("page").total,
            0
        );
        assert!(
            recent_books_in(&fixture.conn, 20)
                .expect("recent")
                .is_empty()
        );

        // "Open with" / command-line path: the removed book's file is opened.
        let again = open_path_in(&mut fixture.conn, &display, Origin::Opened, true).expect("open");
        assert_eq!(again.id, book.id, "yeni kimlik yok");
        assert_eq!(book_count(&fixture.conn), 1);
        assert_eq!(status_row(&fixture.conn, &book.id), ("ok".to_owned(), None));
        assert_eq!(
            library_books_in(&fixture.conn, 0, 50).expect("page").total,
            1
        );
        assert_eq!(recent_books_in(&fixture.conn, 20).expect("recent").len(), 1);
        assert_eq!(
            annotation_list_in(&fixture.conn, &book.id)
                .expect("notes")
                .len(),
            1
        );
        assert!(
            progress_get_in(&fixture.conn, &book.id)
                .expect("progress")
                .is_some()
        );
    }

    #[test]
    fn same_content_other_path_after_remove_registers_new_book_and_leaves_removed_notes_untouched()
    {
        let mut fixture = fixture();
        let first = write_pdf(fixture.dir.path(), "eski.pdf", 1200);
        let old = open_path_in(
            &mut fixture.conn,
            &first.to_string_lossy(),
            Origin::Library,
            true,
        )
        .expect("old");
        for index in 0..3 {
            add_note(
                &mut fixture.conn,
                &old.id,
                &old.quick_hash,
                &format!("N{index}"),
            );
        }
        save_progress(&mut fixture.conn, &old.id, &old.quick_hash);
        book_remove_in(&fixture.conn, &old.id).expect("remove");

        // Same content, different path (move/rename): a new, visible book.
        let moved = fixture.dir.path().join("yeni-ad.pdf");
        std::fs::copy(&first, &moved).expect("copy");
        let fresh = open_path_in(
            &mut fixture.conn,
            &moved.to_string_lossy(),
            Origin::Library,
            true,
        )
        .expect("new");
        assert_ne!(fresh.id, old.id, "yeni kimlik");
        assert_eq!(fresh.quick_hash, old.quick_hash, "aynı içerik");
        assert_eq!(book_count(&fixture.conn), 2);
        assert_eq!(status_row(&fixture.conn, &old.id).0, "removed");
        assert_eq!(status_row(&fixture.conn, &fresh.id).0, "ok");

        let page = library_books_in(&fixture.conn, 0, 50).expect("page");
        let ids: Vec<&str> = page.items.iter().map(|book| book.id.as_str()).collect();
        assert_eq!(ids, [fresh.id.as_str()]);

        // Notes are not silently moved: they stay on the removed row, the new book is empty.
        assert_eq!(
            annotation_list_in(&fixture.conn, &old.id)
                .expect("old notes")
                .len(),
            3
        );
        assert!(
            annotation_list_in(&fixture.conn, &fresh.id)
                .expect("new notes")
                .is_empty()
        );
        assert!(
            progress_get_in(&fixture.conn, &old.id)
                .expect("old progress")
                .is_some()
        );
        assert!(
            progress_get_in(&fixture.conn, &fresh.id)
                .expect("new progress")
                .is_none()
        );
        // In export, the removed row's notes remain.
        let doc = export_doc_in(&fixture.conn, None).expect("export");
        assert_eq!(doc.annotations.len(), 3);
        assert!(doc.annotations.iter().all(|note| note.book_id == old.id));
    }

    // ---------------------------------------------------------- metadata updates

    fn add_to_library(fixture: &mut Fixture, name: &str) -> (BookSummary, PathBuf) {
        let path = write_pdf(fixture.dir.path(), name, 600);
        let summary = open_path_in(
            &mut fixture.conn,
            &path.to_string_lossy(),
            Origin::Library,
            false,
        )
        .expect("add to library");
        (summary, path)
    }

    #[test]
    fn library_cards_carry_author_pages_progress_and_page() {
        let mut fixture = fixture();
        let (added, _path) = add_to_library(&mut fixture, "kitap.pdf");
        assert_eq!(added.author, None);
        assert_eq!(added.page_count, None);
        assert_eq!(added.progress, None);
        assert!(!added.missing);

        let updated = book_update_metadata_in(
            &mut fixture.conn,
            &added.id,
            Some("  Ger\u{e7}ek\n Ba\u{15f}l\u{131}k ".to_owned()),
            Some("Yazar\u{0} Ad\u{131}".to_owned()),
            Some(321),
        )
        .expect("update metadata");
        assert_eq!(updated.title, "Ger\u{e7}ek Ba\u{15f}l\u{131}k");
        assert_eq!(updated.author.as_deref(), Some("Yazar Ad\u{131}"));
        assert_eq!(updated.page_count, Some(321));

        save_progress(&mut fixture.conn, &added.id, &added.quick_hash);

        let page = library_books_in(&fixture.conn, 0, 10).expect("page");
        assert_eq!(page.total, 1);
        let card = &page.items[0];
        assert_eq!(card.author.as_deref(), Some("Yazar Ad\u{131}"));
        assert_eq!(card.page_count, Some(321));
        assert_eq!(card.current_page, Some(7));
        assert_eq!(card.progress, Some(0.7));
        assert!(!card.missing);

        // `open_path` and recently opened carry the same card payload too.
        let recent = recent_books_in(&fixture.conn, 10).expect("recent");
        assert_eq!(recent[0].progress, Some(0.7));
        assert_eq!(recent[0].author.as_deref(), Some("Yazar Ad\u{131}"));
    }

    #[test]
    fn missing_follows_the_file_and_keeps_progress_and_notes() {
        let mut fixture = fixture();
        let (added, path) = add_to_library(&mut fixture, "kayip.pdf");
        save_progress(&mut fixture.conn, &added.id, &added.quick_hash);
        add_note(
            &mut fixture.conn,
            &added.id,
            &added.quick_hash,
            "\u{131}\u{15f}\u{131}k",
        );

        std::fs::remove_file(&path).expect("remove file");
        let gone = library_books_in(&fixture.conn, 0, 10).expect("page");
        assert!(gone.items[0].missing, "dosya yok: missing");
        assert_eq!(gone.items[0].progress, Some(0.7), "ilerleme korunur");
        assert!(recent_books_in(&fixture.conn, 10).expect("recent")[0].missing);
        assert_eq!(
            annotation_list_in(&fixture.conn, &added.id)
                .expect("notes")
                .len(),
            1,
            "notlar korunur"
        );
        // No status is written: the row stays `ok`.
        assert_eq!(status_row(&fixture.conn, &added.id).0, "ok");

        // A placeholder folder is not a file either.
        std::fs::create_dir(&path).expect("dir in place of the file");
        assert!(library_books_in(&fixture.conn, 0, 10).expect("page").items[0].missing);
        std::fs::remove_dir(&path).expect("remove dir");

        // When the file comes back the card fixes itself.
        std::fs::write(&path, b"%PDF-1.4\nback").expect("restore file");
        let back = library_books_in(&fixture.conn, 0, 10).expect("page");
        assert!(!back.items[0].missing);
        assert_eq!(back.items[0].progress, Some(0.7));
    }

    #[test]
    fn metadata_update_validates_ids_sizes_and_page_counts() {
        let mut fixture = fixture();
        let (added, _path) = add_to_library(&mut fixture, "dogrula.pdf");
        assert_eq!(
            code(book_update_metadata_in(
                &mut fixture.conn,
                "BAD ID",
                None,
                None,
                None
            )),
            "invalid-argument"
        );
        assert_eq!(
            code(book_update_metadata_in(
                &mut fixture.conn,
                "ghost",
                None,
                None,
                None
            )),
            "not-found"
        );
        for pages in [0, 1_000_001] {
            assert_eq!(
                code(book_update_metadata_in(
                    &mut fixture.conn,
                    &added.id,
                    None,
                    None,
                    Some(pages)
                )),
                "invalid-argument",
                "{pages}"
            );
        }
        assert_eq!(
            code(book_update_metadata_in(
                &mut fixture.conn,
                &added.id,
                Some("x".repeat(MAX_RAW_METADATA_BYTES + 1)),
                None,
                None
            )),
            "invalid-argument"
        );
        // An empty title returns to the file name; providing nothing changes nothing.
        let same =
            book_update_metadata_in(&mut fixture.conn, &added.id, None, None, None).expect("no-op");
        assert_eq!(same.title, "dogrula");
        let blank = book_update_metadata_in(
            &mut fixture.conn,
            &added.id,
            Some(" \t ".to_owned()),
            None,
            None,
        )
        .expect("blank title");
        assert_eq!(blank.title, "dogrula");
    }

    /// Edits are written to the DB only: the book file's bytes and modification
    /// time stay the same, the library card carries the new title, and reset returns to the original.
    #[test]
    fn details_edit_and_reset_never_touch_the_book_file() {
        let mut fixture = fixture();
        let (added, path) = add_to_library(&mut fixture, "ozgun-ad.pdf");
        let bytes_before = std::fs::read(&path).expect("read file");
        let mtime_before = std::fs::metadata(&path)
            .and_then(|meta| meta.modified())
            .expect("mtime");
        book_update_metadata_in(
            &mut fixture.conn,
            &added.id,
            Some("Dosyadaki Ad".to_owned()),
            Some("Dosya Yazarı".to_owned()),
            Some(9),
        )
        .expect("auto metadata");

        let before = book_details_get_in(&mut fixture.conn, &added.id).expect("get");
        assert!(!before.edited);
        assert_eq!(before.title, "Dosyadaki Ad");

        let edited = book_details_set_in(
            &mut fixture.conn,
            &added.id,
            "  İstanbul  Anıları ".to_owned(),
            Some("Elle Yazar".to_owned()),
            Some("Seri A".to_owned()),
        )
        .expect("set");
        assert_eq!(edited.title, "İstanbul Anıları");
        assert!(edited.edited);
        assert_eq!(edited.original_title, "Dosyadaki Ad");
        assert_eq!(edited.series.as_deref(), Some("Seri A"));

        // The library card carries the new title/author; the page count (metadata) is preserved.
        let page = library_books_in(&fixture.conn, 0, 10).expect("page");
        assert_eq!(page.items[0].title, "İstanbul Anıları");
        assert_eq!(page.items[0].author.as_deref(), Some("Elle Yazar"));
        assert_eq!(page.items[0].page_count, Some(9));
        // Automatic metadata reading does not overwrite a manual edit.
        let kept = book_update_metadata_in(
            &mut fixture.conn,
            &added.id,
            Some("PDF.js Başlığı".to_owned()),
            None,
            None,
        )
        .expect("auto again");
        assert_eq!(kept.title, "İstanbul Anıları");

        let reset = book_details_reset_in(&mut fixture.conn, &added.id).expect("reset");
        assert_eq!(reset.title, "Dosyadaki Ad");
        assert_eq!(reset.author.as_deref(), Some("Dosya Yazarı"));
        assert!(!reset.edited);

        assert_eq!(std::fs::read(&path).expect("read file"), bytes_before);
        assert_eq!(
            std::fs::metadata(&path)
                .and_then(|meta| meta.modified())
                .expect("mtime"),
            mtime_before
        );
    }

    #[test]
    fn details_commands_validate_ids_sizes_and_unknown_books() {
        let mut fixture = fixture();
        let (added, _path) = add_to_library(&mut fixture, "dogrula.pdf");
        assert_eq!(
            code(book_details_get_in(&mut fixture.conn, "../kotu")),
            "invalid-argument"
        );
        assert_eq!(
            code(book_details_get_in(&mut fixture.conn, "bilinmeyen-kimlik")),
            "not-found"
        );
        assert_eq!(
            code(book_details_reset_in(
                &mut fixture.conn,
                "bilinmeyen-kimlik"
            )),
            "not-found"
        );
        let huge = "x".repeat(MAX_RAW_METADATA_BYTES + 1);
        for (title, author, series) in [
            (huge.clone(), None, None),
            ("ok".to_owned(), Some(huge.clone()), None),
            ("ok".to_owned(), None, Some(huge.clone())),
        ] {
            assert_eq!(
                code(book_details_set_in(
                    &mut fixture.conn,
                    &added.id,
                    title,
                    author,
                    series
                )),
                "invalid-argument"
            );
        }
        // A long but in-limit input is truncated to the character limit.
        let long = book_details_set_in(
            &mut fixture.conn,
            &added.id,
            "b".repeat(1000),
            Some("a".repeat(1000)),
            Some("s".repeat(1000)),
        )
        .expect("long");
        assert_eq!(long.title.chars().count(), 300);
        assert_eq!(long.author.expect("author").chars().count(), 200);
        assert_eq!(long.series.expect("series").chars().count(), 200);
        // An empty title returns to the file name.
        let blank = book_details_set_in(&mut fixture.conn, &added.id, "  ".to_owned(), None, None)
            .expect("blank");
        assert_eq!(blank.title, "dogrula");
    }

    // ------------------------------------------------------------ Resume

    const SNIPPET_CANARY: &str = "KANARYA-9c1e-dönüş-cümlesi";

    #[test]
    fn resume_context_carries_snippet_last_note_and_next_note_end_to_end() {
        let mut fixture = fixture();
        let pdf = write_pdf(fixture.dir.path(), "donus.pdf", 1200);
        let book = open_path_in(
            &mut fixture.conn,
            &pdf.to_string_lossy(),
            Origin::Library,
            true,
        )
        .expect("add");

        // With nothing present the context is empty and gives no error (no empty card).
        let empty = resume_context_in(&fixture.conn, &book.id).expect("empty context");
        assert_eq!(
            (
                empty.snippet,
                empty.last_note,
                empty.next_note,
                empty.last_read_at
            ),
            (None, None, None, None)
        );
        // With no progress, the note-for-later gives an explicit error; the sentence is silently skipped.
        assert_eq!(
            code(resume_next_note_set_in(
                &fixture.conn,
                &book.id,
                Some("erken")
            )),
            "not-found"
        );
        assert!(!resume_snippet_save_in(&fixture.conn, &book.id, Some("erken")).expect("skipped"));

        save_progress(&mut fixture.conn, &book.id, &book.quick_hash);
        add_note(&mut fixture.conn, &book.id, &book.quick_hash, "kutsal");
        assert!(
            resume_snippet_save_in(
                &fixture.conn,
                &book.id,
                Some("  Işık   söndüğünde\nMarlow ")
            )
            .expect("snippet")
        );
        let context = resume_next_note_set_in(&fixture.conn, &book.id, Some("Mektubun sonunu oku"))
            .expect("next note");
        assert_eq!(context.snippet.as_deref(), Some("Işık söndüğünde Marlow"));
        assert_eq!(context.next_note.as_deref(), Some("Mektubun sonunu oku"));
        assert!(context.next_note_at.is_some());
        let note = context.last_note.expect("last note");
        assert_eq!(note.text, "not kutsal");
        assert!(context.last_read_at.is_some());

        // Empty text deletes the note for later.
        let cleared = resume_next_note_set_in(&fixture.conn, &book.id, Some("  ")).expect("clear");
        assert_eq!((cleared.next_note, cleared.next_note_at), (None, None));
    }

    #[test]
    fn resume_commands_reject_invalid_book_ids() {
        let fixture = fixture();
        for bad in ["", "C:\\x", "../etc", "Ünlü"] {
            assert_eq!(
                code(resume_context_in(&fixture.conn, bad)),
                "invalid-argument",
                "{bad}"
            );
            assert_eq!(
                code(resume_snippet_save_in(&fixture.conn, bad, Some("x"))),
                "invalid-argument",
                "{bad}"
            );
            assert_eq!(
                code(resume_next_note_set_in(&fixture.conn, bad, Some("x"))),
                "invalid-argument",
                "{bad}"
            );
        }
    }

    #[test]
    fn next_note_travels_in_the_export_the_snippet_never_does_and_the_note_round_trips() {
        let mut fixture = fixture();
        let pdf = write_pdf(fixture.dir.path(), "gizli.pdf", 1200);
        let book = open_path_in(
            &mut fixture.conn,
            &pdf.to_string_lossy(),
            Origin::Library,
            true,
        )
        .expect("add");
        save_progress(&mut fixture.conn, &book.id, &book.quick_hash);
        resume_snippet_save_in(&fixture.conn, &book.id, Some(SNIPPET_CANARY)).expect("snippet");
        resume_next_note_set_in(&fixture.conn, &book.id, Some("SONRAYA-NOT-7d2b")).expect("next");

        // Export schema v2: the note for later (the user's data) is included, the source sentence is not.
        let export = export_doc_in(&fixture.conn, None).expect("export");
        assert_eq!(export.version, 2);
        assert_eq!(export.progress.len(), 1);
        assert_eq!(
            export.progress[0].next_note.as_deref(),
            Some("SONRAYA-NOT-7d2b")
        );
        assert!(export.progress[0].next_note_at.is_some());
        let json = booksmith_core::export::to_json(&export);
        assert!(
            !json.contains(SNIPPET_CANARY),
            "snippet leaked into the export"
        );

        // Export v2 -> import into a clean library (same file, no progress) -> the note comes back.
        let mut target = fixture_with_same_book(&pdf);
        let target_book = book_id_of(&target.conn);
        crate::reader::import_annotations_in(&mut target.conn, &json).expect("import v2");
        let restored = resume_context_in(&target.conn, &target_book).expect("context");
        assert_eq!(restored.next_note.as_deref(), Some("SONRAYA-NOT-7d2b"));
        assert_eq!(restored.snippet, None, "the snippet never travels");

        // When the book is removed the sentence goes; the user's own note and progress remain.
        book_remove_in(&fixture.conn, &book.id).expect("remove");
        let after = resume_context_in(&fixture.conn, &book.id).expect("context");
        assert_eq!(after.snippet, None);
        assert_eq!(after.next_note.as_deref(), Some("SONRAYA-NOT-7d2b"));
        assert_eq!(
            export_doc_in(&fixture.conn, Some(&book.id))
                .expect("export")
                .progress
                .len(),
            1
        );
    }
}
