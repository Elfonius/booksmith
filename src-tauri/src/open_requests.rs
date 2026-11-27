//! Command-line and single-instance requests: "Open with" and the `BookSmith.exe
//! book.pdf` pipeline.
//!
//! Rules:
//! - Every incoming path is **untrusted input**: `paths::validate_cli_paths`
//!   first does string-only checks (count, <= 4 KB, UNC, device, absoluteness,
//!   the seven supported extensions: pdf epub cbz cbr txt md docx); the file-existence
//!   check (I/O) comes last. A directory or non-file path is rejected with `missing-file`.
//! - No I/O is done for a UNC/network path; the reason is shown to the user
//!   (`network-path`). A confirmation dialog is out of scope here.
//! - A second instance **does not open a new window**: path validation is done
//!   in the running instance after the second-instance check; the result enters the queue and an
//!   `open-book` signal is emitted to the UI (validation must not run early).
//! - Multiple files: the first is opened (`opened`, `last_opened_at` is written); all are
//!   recorded as `origin='opened'` and enter only "Recently opened",
//!   they do not appear in the library grid (`library_books`); no separate
//!   navigation event is produced for the rest.
//!
//! This module works only with local file names; there is no network request.

use std::sync::{Mutex, PoisonError};

use booksmith_core::ipc::{EVENT_OPEN_BOOK, OpenFileEvent};
use rusqlite::Connection;
use tauri::{AppHandle, Emitter, Manager};

use booksmith_import::Origin;

use crate::library::{AppState, lock_db, open_path_in, prewarm_file};
use crate::paths::{CliVerdict, Fs, RealFs, validate_cli_paths};

/// Second-instance arguments that arrive before `setup` opens the DB. Since Tauri plugin
/// setup runs before the user `setup`, this race is real;
/// the arguments are not silently swallowed, they are drained once `setup` builds the state.
static EARLY_ARGS: Mutex<Vec<Vec<String>>> = Mutex::new(Vec::new());

/// Extracts the file arguments from the second instance's `argv`: `argv[0]`
/// is the executable path and is dropped (a pure function; single-instance payload parsing).
///
/// An empty argument is kept: validation rejects it as `not-absolute` and the user
/// sees a clear message instead of silence.
pub fn parse_second_instance_argv(argv: &[String]) -> Vec<String> {
    argv.iter().skip(1).cloned().collect()
}

/// Arguments of the first launch (without the executable name) and the number of
/// non-UTF-8 arguments. A non-UTF-8 path is **not converted to lossy text** (the wrong file
/// could be opened); the count goes back to the caller and the user sees a clear rejection message.
pub fn startup_args() -> (Vec<String>, usize) {
    let mut args = Vec::new();
    let mut invalid = 0;
    for arg in std::env::args_os().skip(1) {
        match arg.into_string() {
            Ok(value) => args.push(value),
            Err(_) => invalid += 1,
        }
    }
    (args, invalid)
}

/// Adds an explicit rejection event to the queue for a non-UTF-8 launch argument.
pub fn report_invalid_encoding(app: &AppHandle, count: usize) {
    if count == 0 {
        return;
    }
    if let Some(state) = app.try_state::<AppState>() {
        state.push_pending(vec![OpenFileEvent::rejected("invalid-encoding")]);
    }
}

/// Validates the arguments, records the ones that can be opened, and turns them into UI events.
/// `fs` is injectable: tests prove with a spy implementation that no I/O is done
/// on UNC/device paths.
pub fn accept_cli_paths_with(
    conn: &mut Connection,
    args: &[String],
    fs: &dyn Fs,
) -> Vec<OpenFileEvent> {
    let mut opened = false;
    accept_cli_paths_inner(conn, args, fs, &mut opened)
}

/// Core that shares the `opened` state across groups: even if the first `argv` at launch
/// and the early-arriving second-instance arguments are processed together, **one**
/// file is opened and the rest are recorded only as `origin='opened'` (not visible
/// in the grid).
fn accept_cli_paths_inner(
    conn: &mut Connection,
    args: &[String],
    fs: &dyn Fs,
    opened: &mut bool,
) -> Vec<OpenFileEvent> {
    let mut events = Vec::new();
    for verdict in validate_cli_paths(args, fs) {
        apply_verdict(conn, verdict, opened, &mut events);
    }
    events
}

/// Applies a single decision: records the accepted path, turns the rest into an event.
fn apply_verdict(
    conn: &mut Connection,
    verdict: CliVerdict,
    opened: &mut bool,
    events: &mut Vec<OpenFileEvent>,
) {
    match verdict {
        // Only the first file that will actually be opened gets `last_opened_at`; the rest are
        // recorded only as `origin='opened'` (no stamp, not visible in the grid).
        CliVerdict::Ok { path } => match open_path_in(conn, &path, Origin::Opened, !*opened) {
            Ok(summary) => {
                if !*opened {
                    *opened = true;
                    events.push(OpenFileEvent::opened(summary));
                }
                // Later files were recorded with the `opened` origin; no navigation event.
            }
            Err(error) => events.push(OpenFileEvent::rejected(&error.code)),
        },
        CliVerdict::Rejected { reason, .. } => {
            events.push(OpenFileEvent::rejected(&reason));
        }
        // No I/O on a network path; there is no confirmation here, an explicit rejection.
        CliVerdict::NeedsNetworkConfirm { .. } => {
            events.push(OpenFileEvent::rejected("network-path"));
        }
    }
}

/// The form of [`accept_cli_paths_inner`] **with I/O outside the lock**:
/// path validation (`fs.is_file`) and the first read of the file (`prewarm_file`)
/// are done without holding the DB lock; the lock is taken briefly only for recording
/// each file. So a slow network/OneDrive file does not stall
/// commands like `progress_save`.
fn accept_batches_unlocked(
    db: &Mutex<Connection>,
    batches: &[Vec<String>],
    fs: &dyn Fs,
) -> Vec<OpenFileEvent> {
    let mut events = Vec::new();
    let mut opened = false;
    for args in batches {
        for verdict in validate_cli_paths(args, fs) {
            if let CliVerdict::Ok { path } = &verdict {
                prewarm_file(path);
            }
            let mut conn = lock_db(db);
            apply_verdict(&mut conn, verdict, &mut opened, &mut events);
        }
    }
    events
}

/// Brings the main window to the front: restores it if minimized, shows it, focuses it.
/// An error is logged (carries no path); no panic.
pub fn focus_main_window(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if window.is_minimized().unwrap_or(false)
        && let Err(error) = window.unminimize()
    {
        crate::diagnostics::error(&format!("window unminimize failed: {error}"));
        crate::diagnostics::stderr(&format!("booksmith: unminimize failed: {error}"));
    }
    if let Err(error) = window.show() {
        crate::diagnostics::error(&format!("window show failed: {error}"));
        crate::diagnostics::stderr(&format!("booksmith: show failed: {error}"));
    }
    if let Err(error) = window.set_focus() {
        crate::diagnostics::error(&format!("window set_focus failed: {error}"));
        crate::diagnostics::stderr(&format!("booksmith: set_focus failed: {error}"));
    }
}

/// Second instance: appends to the running instance's queue and signals the UI. No window
/// is opened, `run()` is not called again; the running window comes to the front.
/// If `setup` has not built the state yet, the arguments go into the [`EARLY_ARGS`]
/// queue. File I/O runs in the blocking pool, not in this callback:
/// the plugin callback does not stall the main thread.
pub fn notify_second_instance(app: &AppHandle, argv: &[String]) {
    focus_main_window(app);
    let args = parse_second_instance_argv(argv);
    if args.is_empty() {
        return;
    }
    if app.try_state::<AppState>().is_none() {
        EARLY_ARGS
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(args);
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if accept_args_into_state(&app, std::slice::from_ref(&args)) {
            // No payload: the source of truth is the queue, the event is only a "drain" signal.
            let _ = app.emit(EVENT_OPEN_BOOK, ());
        }
    });
}

/// Processes the launch arguments (the first `argv` + the second-instance
/// arguments that arrived while the DB was opening) **in a single order**; so the "first file is opened"
/// rule holds across groups too.
pub fn accept_startup_args(app: &AppHandle, batches: &[Vec<String>]) {
    let _ = accept_args_into_state(app, batches);
}

/// Appends the arguments coming from the single-instance pipe server to the early queue:
/// they are not lost if `setup` has not built the state yet.
pub fn queue_early_args(args: Vec<String>) {
    if args.is_empty() {
        return;
    }
    EARLY_ARGS
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .push(args);
}

/// Drains the early argument queue; it must be called **after** the state is built.
pub fn take_early_args() -> Vec<Vec<String>> {
    std::mem::take(&mut *EARLY_ARGS.lock().unwrap_or_else(PoisonError::into_inner))
}

/// Records the given argument groups in the DB and appends them to the pending event queue.
/// Returns `false` if there is no state (the caller puts them in the early queue).
fn accept_args_into_state(app: &AppHandle, batches: &[Vec<String>]) -> bool {
    let Some(state) = app.try_state::<AppState>() else {
        return false;
    };
    let events = accept_batches_unlocked(&state.db, batches, &RealFs);
    state.push_pending(events);
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::path::{Path, PathBuf};

    struct SpyFs {
        calls: RefCell<Vec<String>>,
        exists: bool,
    }

    impl Fs for SpyFs {
        fn is_file(&self, path: &Path) -> bool {
            self.calls
                .borrow_mut()
                .push(path.to_string_lossy().into_owned());
            self.exists
        }
        fn is_dir(&self, path: &Path) -> bool {
            self.is_file(path)
        }
    }

    fn spy(exists: bool) -> SpyFs {
        SpyFs {
            calls: RefCell::new(vec![]),
            exists,
        }
    }

    fn test_db() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("booksmith.db");
        let mut conn = booksmith_store::open(&path).expect("open");
        booksmith_store::migrate(&mut conn, None).expect("migrate");
        (dir, conn)
    }

    fn write_file(dir: &Path, name: &str) -> PathBuf {
        let path = dir.join(name);
        std::fs::write(&path, b"synthetic book bytes").expect("write book");
        path
    }

    fn write_pdf(dir: &Path, name: &str) -> PathBuf {
        let path = dir.join(name);
        std::fs::write(&path, b"%PDF-1.4\nsynthetic").expect("write pdf");
        path
    }

    fn args_of(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| (*value).to_owned()).collect()
    }

    fn book_count(conn: &Connection) -> u32 {
        conn.query_row("SELECT COUNT(*) FROM books", [], |row| row.get(0))
            .expect("count books")
    }

    #[test]
    fn second_instance_argv_drops_the_executable() {
        let argv = args_of(&[
            r"C:\Program Files\BookSmith\BookSmith.exe",
            r"C:\kitaplar\kitap.pdf",
            r"C:\kitaplar\ikinci.pdf",
        ]);
        assert_eq!(
            parse_second_instance_argv(&argv),
            args_of(&[r"C:\kitaplar\kitap.pdf", r"C:\kitaplar\ikinci.pdf"])
        );
        assert!(parse_second_instance_argv(&args_of(&["exe"])).is_empty());
    }

    // Device names and `C:\...` absoluteness are Windows-specific (on POSIX `C:\a\...` counts as relative).
    #[cfg(windows)]
    #[test]
    fn cli_rejections_never_reach_io_and_carry_a_reason() {
        let (_dir, mut conn) = test_db();
        let fs = spy(true);
        let args = args_of(&[
            r"\\sunucu\paylasim\kitap.pdf",
            // A path where the second-instance payload exceeds the upper bound (<= 4 KB).
            &format!(r"C:\{}.pdf", "a".repeat(5000)),
            r"C:\a\CON.pdf",
            r"C:\a\kurulum.exe",
            r"goreli\kitap.pdf",
        ]);
        let events = accept_cli_paths_with(&mut conn, &args, &fs);
        let codes: Vec<&str> = events
            .iter()
            .map(|event| event.code.as_deref().unwrap_or(""))
            .collect();
        assert_eq!(
            codes,
            [
                "network-path",
                "too-long",
                "device-path",
                "unsupported-extension",
                "not-absolute"
            ]
        );
        assert!(events.iter().all(|event| event.book.is_none()));
        assert!(
            fs.calls.borrow().is_empty(),
            "reddedilen yolda G/Ç yapıldı: {:?}",
            fs.calls.borrow()
        );
        assert_eq!(book_count(&conn), 0);
    }

    #[test]
    fn the_first_valid_file_opens_and_the_rest_are_only_registered() {
        let (dir, mut conn) = test_db();
        let first = write_pdf(dir.path(), "bir.pdf");
        let second = write_pdf(dir.path(), "iki.pdf");
        let args = args_of(&[&first.to_string_lossy(), &second.to_string_lossy()]);

        let events = accept_cli_paths_with(&mut conn, &args, &spy(true));
        assert_eq!(events.len(), 1, "tek gezinme olayı");
        assert_eq!(events[0].status, booksmith_core::ipc::STATUS_OPENED);
        let opened = events[0].book.as_ref().expect("opened book");
        assert_eq!(opened.title, "bir");
        assert_eq!(book_count(&conn), 2, "ikinci dosya kayıtlı (origin=opened)");

        // Only the first file actually opened gets the "last opened" stamp.
        let stamp = |title: &str| -> Option<String> {
            conn.query_row(
                "SELECT last_opened_at FROM books WHERE title = ?1",
                [title],
                |row| row.get(0),
            )
            .expect("row")
        };
        assert!(stamp("bir").is_some(), "açılan dosya damgalı");
        assert!(stamp("iki").is_none(), "yalnız kaydedilen dosya damgasız");
    }

    #[test]
    fn startup_batches_open_only_the_first_valid_file() {
        let (dir, mut conn) = test_db();
        let first = write_pdf(dir.path(), "ilk.pdf");
        let second = write_pdf(dir.path(), "ikinci.pdf");
        let batches = vec![
            vec![first.to_string_lossy().into_owned()],
            vec![second.to_string_lossy().into_owned()],
        ];
        let mut opened = false;
        let mut events = Vec::new();
        for args in &batches {
            events.extend(accept_cli_paths_inner(
                &mut conn,
                args,
                &spy(true),
                &mut opened,
            ));
        }
        assert_eq!(events.len(), 1, "tek gezinme olayı (ilk dosya)");
        assert_eq!(events[0].book.as_ref().expect("opened book").title, "ilk");
        assert_eq!(book_count(&conn), 2, "ikinci dosya kayıtlı (origin=opened)");
    }

    #[test]
    fn a_missing_file_is_an_explicit_rejection() {
        let (dir, mut conn) = test_db();
        let fs = spy(false);
        let missing = dir.path().join("yok.pdf").to_string_lossy().into_owned();
        let events = accept_cli_paths_with(&mut conn, &args_of(&[&missing]), &fs);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].code.as_deref(), Some("missing-file"));
        assert_eq!(book_count(&conn), 0);
    }

    #[test]
    fn a_directory_is_rejected_without_registering_it() {
        let (dir, mut conn) = test_db();
        let folder = dir.path().join("klasor.pdf");
        std::fs::create_dir(&folder).expect("create directory");
        let events =
            accept_cli_paths_with(&mut conn, &args_of(&[&folder.to_string_lossy()]), &RealFs);
        assert_eq!(events.len(), 1);
        // `is_file` rules a directory out as "not a file"; the I/O gate reports this as `missing-file`.
        // Both codes reject the directory without recording it.
        assert!(
            matches!(
                events[0].code.as_deref(),
                Some("missing-file") | Some("not-a-file")
            ),
            "{:?}",
            events[0].code
        );
        assert_eq!(book_count(&conn), 0);
    }

    /// "Open with" accepts the seven supported extensions; the extension is case
    /// insensitive (`gate_path` + `detect_format` follow the same rule).
    #[test]
    fn every_supported_extension_is_accepted_case_insensitively() {
        let (dir, mut conn) = test_db();
        let cases = [
            ("kitap.pdf", "pdf"),
            ("kitap.epub", "epub"),
            ("kitap.cbz", "cbz"),
            ("kitap.cbr", "cbr"),
            ("kitap.txt", "text"),
            ("kitap.md", "text"),
            ("kitap.docx", "text"),
            ("BUYUK.PDF", "pdf"),
            ("BUYUK.EPUB", "epub"),
            ("BUYUK.CBZ", "cbz"),
            ("BUYUK.CBR", "cbr"),
            ("BUYUK.TXT", "text"),
            ("BUYUK.MD", "text"),
            ("BUYUK.DOCX", "text"),
        ];
        for (name, format) in cases {
            let path = write_file(dir.path(), name);
            let events =
                accept_cli_paths_with(&mut conn, &args_of(&[&path.to_string_lossy()]), &RealFs);
            assert_eq!(events.len(), 1, "{name}");
            assert_eq!(
                events[0].status,
                booksmith_core::ipc::STATUS_OPENED,
                "{name}"
            );
            let book = events[0].book.as_ref().expect("opened book");
            assert_eq!(book.format, format, "{name}");
        }
        assert_eq!(book_count(&conn), cases.len() as u32);
    }

    /// A second request for the same file does not open a new row; the same book id is returned.
    #[test]
    fn reopening_the_same_file_returns_the_same_book_id() {
        let (dir, mut conn) = test_db();
        let pdf = write_file(dir.path(), "ayni.pdf");
        let args = args_of(&[&pdf.to_string_lossy()]);
        let first = accept_cli_paths_with(&mut conn, &args, &RealFs);
        let second = accept_cli_paths_with(&mut conn, &args, &RealFs);
        let first = first[0].book.as_ref().expect("first opened book");
        let second = second[0].book.as_ref().expect("second opened book");
        assert_eq!(first.id, second.id);
        assert_eq!(book_count(&conn), 1);
    }

    /// Validation I/O (`is_file`) runs **without holding** the DB lock.
    struct LockProbeFs<'a> {
        db: &'a Mutex<Connection>,
        free: RefCell<Vec<bool>>,
    }

    impl Fs for LockProbeFs<'_> {
        fn is_file(&self, _path: &Path) -> bool {
            self.free.borrow_mut().push(self.db.try_lock().is_ok());
            true
        }
        fn is_dir(&self, path: &Path) -> bool {
            self.is_file(path)
        }
    }

    #[test]
    fn validation_io_runs_without_the_db_lock() {
        let (dir, conn) = test_db();
        let db = Mutex::new(conn);
        let first = write_pdf(dir.path(), "bir.pdf");
        let second = write_pdf(dir.path(), "iki.pdf");
        let fs = LockProbeFs {
            db: &db,
            free: RefCell::new(Vec::new()),
        };
        let batches = vec![
            vec![first.to_string_lossy().into_owned()],
            vec![second.to_string_lossy().into_owned()],
        ];
        let events = accept_batches_unlocked(&db, &batches, &fs);
        assert_eq!(events.len(), 1, "tek gezinme olayı (ilk dosya)");
        let probes = fs.free.borrow();
        assert_eq!(probes.len(), 2, "her dosya için bir var-olma denetimi");
        assert!(
            probes.iter().all(|free| *free),
            "G/Ç sırasında kilit tutuldu"
        );
        assert_eq!(book_count(&lock_db(&db)), 2);
    }

    #[test]
    fn unlocked_batches_recover_from_a_poisoned_lock() {
        let (dir, conn) = test_db();
        let db = std::sync::Arc::new(Mutex::new(conn));
        let poisoner = std::sync::Arc::clone(&db);
        let _ = std::thread::spawn(move || {
            let _guard = poisoner.lock().expect("lock");
            panic!("simulated command panic");
        })
        .join();
        assert!(db.is_poisoned());
        let pdf = write_pdf(dir.path(), "zehir.pdf");
        let batches = vec![vec![pdf.to_string_lossy().into_owned()]];
        let events = accept_batches_unlocked(&db, &batches, &spy(true));
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].status, booksmith_core::ipc::STATUS_OPENED);
    }
}
