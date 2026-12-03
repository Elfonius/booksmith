//! BookSmith Tauri shell: single window, IPC commands (the `generate_handler!` list
//! is the single source of truth; 80 commands): opening books/library (`library`), notes/progress/search
//! (`reader`), comics (`comic`), text (`text`), file export/import and backup list (`data_files`), shelves
//! (`shelves`), reading sessions (`sessions`), settings and book preferences
//! (`settings`), the Apprentice notebook and file mirror (`memory`), the close bridge
//! (`close_guard`), the Apprentice provider layer and key (`ai`), the `app:ready` / `open-book` events and the `bsasset` custom protocol.
//!
//! "Open with" and the command-line pipeline: `tauri-plugin-single-instance`
//! is registered as the first plugin (the second process exits without opening a window); path
//! validation is done in the running instance (`open_requests`). `tauri-plugin-dialog`
//! is only for the file picker; its permission is limited to `dialog:allow-open`.
//!
//! Responsibilities: Tauri commands, events, custom protocol, security.
//! Payload types are defined in `booksmith-core::ipc` (ADR-011: single source).
//! Protocol rules live in the `protocol` module as pure functions.
//! The database is opened at app startup from `%APPDATA%\BookSmith\booksmith.db` (or
//! `%APPDATA%\BookSmith-Store\booksmith.db` when the Microsoft Store MSIX copy runs); see
//! [`app_dir`] for the package check. It is run through migrations, and `bsasset`
//! resolves bytes from this DB (`asset::StoreBookBytes`).

use std::borrow::Cow;
#[cfg(windows)]
use std::path::PathBuf;
use std::sync::Arc;

use booksmith_core::ipc::{AppInfo, EVENT_APP_READY, IpcError};
use booksmith_store::OpenFailure;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

pub mod ai;
pub mod app_dir;
pub mod asset;
pub mod close_guard;
pub mod comic;
pub mod data_files;
pub mod diag;
pub mod diagnostics;
pub mod drop_import;
pub mod epub;
pub mod grants;
pub mod import_roots;
pub mod library;
pub mod memory;
pub mod notebook;
pub mod open_requests;
pub mod paths;
pub mod pickers;
pub mod protocol;
pub mod reader;
pub mod recovery;
pub mod series;
pub mod sessions;
pub mod settings;
pub mod shelves;
pub mod single_instance;
pub mod text;
pub mod workshop;

/// The command and the event carry the same value; it is produced in one place.
fn current_app_info() -> AppInfo {
    AppInfo {
        name: "BookSmith".to_owned(),
        version: env!("CARGO_PKG_VERSION").to_owned(),
        platform: std::env::consts::OS.to_owned(),
    }
}

/// Pure function: needs no Tauri runtime, called directly in tests.
#[tauri::command]
fn app_info() -> Result<AppInfo, IpcError> {
    Ok(current_app_info())
}

/// Converts the protocol response to the shape Tauri expects. The header names are valid ones
/// we produce ourselves; still, no `expect`: on failure a bodiless 500 is returned.
fn into_tauri_response(
    parts: protocol::ResponseParts,
) -> tauri::http::Response<Cow<'static, [u8]>> {
    let mut builder = tauri::http::Response::builder().status(parts.status);
    for (name, value) in &parts.headers {
        builder = builder.header(name.as_str(), value.as_str());
    }
    match builder.body(Cow::Owned(parts.body)) {
        Ok(response) => response,
        Err(_) => internal_error_response(),
    }
}

fn internal_error_response() -> tauri::http::Response<Cow<'static, [u8]>> {
    let mut response = tauri::http::Response::new(Cow::Owned(Vec::new()));
    *response.status_mut() = tauri::http::StatusCode::INTERNAL_SERVER_ERROR;
    response
}

/// Number of daily backups kept at startup (the last 10).
const BACKUPS_KEPT: usize = 10;

/// Opens the database, applies the migration and takes the daily backup.
/// Called once at startup; an error comes back explicitly as a classified
/// [`OpenFailure`] (no silent swallowing, no panic).
///
/// Order: (0) an orphan `-wal`/`-shm` (no main file) is rejected, a leftover `.restore-tmp`
/// is deleted; (1) a newer schema version is rejected **without touching the file**
/// (`open` may write a pragma); (2) `open` checks integrity
/// (`quick_check` only here, once per process; the `bsasset` connection
/// skips it with `open_trusted`); (3) migration (with its own pre-migration backup);
/// (4) daily backup. The backup is taken **after the migration**: so two backups in the same
/// second do not collide on name and a file with a newer version is never backed up. A backup
/// failure does not block startup; it is written to the log.
fn open_library(
    data: &library::DataPaths,
) -> Result<(rusqlite::Connection, asset::StoreBookBytes), OpenFailure> {
    std::fs::create_dir_all(&data.root).map_err(|error| OpenFailure::io(&data.db, &error))?;
    // Leftover copy of a half-finished recovery (only this exact name; the live DB is not touched).
    booksmith_store::discard_stale_restore_tmp(&data.db);
    // An orphan -wal with no main file: SQLite would delete the -wal if a new DB were created.
    if let Some(orphan) = booksmith_store::orphan_sidecar(&data.db) {
        return Err(orphan);
    }
    if let Some(found) = booksmith_store::peek_schema_version(&data.db)
        && found > booksmith_store::LATEST_SCHEMA_VERSION
    {
        return Err(OpenFailure::too_new(&data.db, found));
    }
    let classify_open =
        |error: booksmith_store::StoreError| OpenFailure::from_open_error(&error, &data.db);
    let classify_upgrade =
        |error: booksmith_store::StoreError| OpenFailure::from_upgrade_error(&error, &data.db);
    let mut conn = booksmith_store::open(&data.db).map_err(classify_open)?;
    booksmith_store::migrate(&mut conn, Some(&data.backups)).map_err(classify_upgrade)?;
    if let Err(error) = booksmith_store::backup_on_start(&conn, &data.backups, BACKUPS_KEPT) {
        diagnostics::error(&format!("startup backup failed: {error}"));
        diagnostics::stderr(&format!("booksmith: startup backup failed: {error}"));
    }
    let bytes = asset::StoreBookBytes::open(&data.db).map_err(classify_open)?;
    Ok((conn, bytes))
}

/// wry's default WebView2 flags (`additional_browser_args` REPLACES them;
/// wry 0.57.1 `webview2/mod.rs`): prepended so they are not lost.
const WRY_DEFAULT_BROWSER_ARGS: &str = diag::WRY_DEFAULT_BROWSER_ARGS;

/// Test hook: CDP flags. `None` if the gate (`BOOKSMITH_TEST_ROOT`) is off or the port
/// is not a valid number in the range 1024..=65535. The address is always 127.0.0.1.
#[cfg_attr(not(windows), allow(dead_code))]
fn test_cdp_browser_args(gate_active: bool, port: Option<&str>) -> Option<String> {
    if !gate_active {
        return None;
    }
    let port: u16 = port?.trim().parse().ok().filter(|p| *p >= 1024)?;
    Some(format!(
        "{WRY_DEFAULT_BROWSER_ARGS} --remote-debugging-port={port} --remote-debugging-address=127.0.0.1 --enable-logging --v=1"
    ))
}

/// Completes startup once the database is ready: records state, processes the launch
/// arguments, builds the window and emits the `app:ready` event. Called from `setup`
/// on a normal launch; after a corrupt database is recovered, it is called from the recovery
/// thread (`recovery::handle_open_failure`).
pub(crate) fn finish_setup(
    app: &AppHandle,
    conn: rusqlite::Connection,
    bytes: asset::StoreBookBytes,
) -> Result<(), Box<dyn std::error::Error>> {
    app.manage(protocol::AssetBooks::new(Arc::new(bytes)));
    // Hardware acceleration setting: WebView2 flags are read while the window is built.
    #[cfg_attr(not(windows), allow(unused_variables))]
    let hardware_acceleration = diag::hardware_acceleration_enabled(&conn);
    app.manage(library::AppState::new(conn));
    // Notebook Markdown mirror: while the setting is off the thread writes nothing.
    notebook::spawn_mirror_worker(app.clone());
    // On first launch `argv[1]` and the second-instance arguments that arrived
    // while the DB was opening go through the same validation/recording path, in a single order;
    // the result enters the queue, and `take_pending_events` drains it once the UI connects
    // (an event cannot be emitted while there is no window). Order: first single instance,
    // then validation; here there is no second instance already.
    single_instance::install_app(app);
    let (argv, invalid) = open_requests::startup_args();
    let mut batches = vec![argv];
    batches.extend(open_requests::take_early_args());
    open_requests::accept_startup_args(app, &batches);
    open_requests::report_invalid_encoding(app, invalid);

    #[allow(unused_mut)]
    let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
        .title("BookSmith")
        .inner_size(1200.0, 800.0)
        .visible(true);
    #[cfg(windows)]
    {
        let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") else {
            return Err(
                "LOCALAPPDATA is not set; cannot resolve the WebView2 data directory".into(),
            );
        };
        // Keep WebView2 data under the app's own local data folder.
        let data_directory = PathBuf::from(local_app_data)
            .join(app_dir::dir_name())
            .join("webview2");
        std::fs::create_dir_all(&data_directory)?;
        builder = builder.data_directory(data_directory);
        // Test hook: only when the `BOOKSMITH_TEST_ROOT` gate is open and a valid
        // `BOOKSMITH_TEST_CDP_PORT` is present, CDP opens on 127.0.0.1 only (smoke harness).
        let gate_active = app.state::<grants::Grants>().test_root().is_some();
        let cdp_port = std::env::var("BOOKSMITH_TEST_CDP_PORT").ok();
        let cdp_args = test_cdp_browser_args(gate_active, cdp_port.as_deref());
        if let Some(args) = diag::browser_args(hardware_acceleration, cdp_args.as_deref()) {
            builder = builder.additional_browser_args(&args);
        }
    }
    let window = builder
        // WebView2's native page zoom is off.
        // The app owns zoom itself; this way the integer fit of `devicePixelRatio`
        // and `--bs-px` is not broken.
        .zoom_hotkeys_enabled(false)
        .build()?;
    // Drag-and-drop paths are captured from the Rust event; the renderer does not handle raw paths.
    drop_import::register(&window, app);
    // The "ready" event after the window is built.
    app.emit(EVENT_APP_READY, current_app_info())?;
    Ok(())
}

pub fn run() {
    // The local error log and panic hook are set up first: later startup errors are written too.
    diagnostics::init();
    // Did the previous session end while the comic reader was open? (safe-mode suggestion)
    diag::init_session();
    // Authenticated single instance. The second instance exits without opening a window/DB.
    if single_instance::claim() == single_instance::Instance::Secondary {
        single_instance::forward_and_exit();
    }
    tauri::Builder::default()
        // Before the window closes, the front end flushes progress (`close_guard`).
        .manage(close_guard::CloseGuardState::default())
        // path tokens; the test root is read only at process start.
        .manage(grants::Grants::from_env())
        .manage(ai::AiState::production())
        .manage(notebook::MirrorState::default())
        .manage(text::TextCache::default())
        .manage(epub::EpubCache::default())
        .manage(import_roots::RootsState::default())
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                // Clean shutdown: clear the reader session marker.
                diag::set_reader_session(false);
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                close_guard::handle_close_requested(window, api);
            }
        })
        // File picker only; the command permission is in capabilities/default.json.
        .plugin(tauri_plugin_dialog::init())
        .register_asynchronous_uri_scheme_protocol("bsasset", |ctx, request, responder| {
            // The source is held via `app.manage`; the real `BookBytes` implementation is wired in here.
            let Some(state) = ctx.app_handle().try_state::<protocol::AssetBooks>() else {
                responder.respond(internal_error_response());
                return;
            };
            let books = state.books.clone();
            let header = |name: &str| {
                request
                    .headers()
                    .get(name)
                    .and_then(|value| value.to_str().ok())
                    .map(str::to_owned)
            };
            let method = request.method().as_str().to_owned();
            let raw_path = request
                .uri()
                .path_and_query()
                .map(|path| path.as_str().to_owned())
                .unwrap_or_default();
            let origin = header("origin");
            let range = header("range");
            // Byte reads must not hold the UI thread.
            std::thread::spawn(move || {
                let parts = protocol::respond(
                    protocol::RequestParts {
                        method: &method,
                        raw_path: &raw_path,
                        origin: origin.as_deref(),
                        range: range.as_deref(),
                    },
                    books.as_ref(),
                );
                responder.respond(into_tauri_response(parts));
            });
        })
        .setup(|app| {
            // Library database: %APPDATA%\BookSmith, or BookSmith-Store in the packaged build.
            // It is opened before the window
            // is built and put in state: the first `bsasset` request
            // (while the webview loads) finds the DB ready.
            #[cfg(windows)]
            let data = {
                let Some(app_data) = std::env::var_os("APPDATA") else {
                    // No panic: message box + clean shutdown.
                    recovery::spawn_fatal(app.handle(), recovery::environment_message("APPDATA"));
                    return Ok(());
                };
                library::data_paths(&app_data)
            };
            #[cfg(not(windows))]
            let data = {
                let app_data = match app.path().app_data_dir() {
                    Ok(dir) => dir,
                    Err(error) => {
                        diagnostics::error(&format!("app_data_dir failed: {error}"));
                        recovery::spawn_fatal(
                            app.handle(),
                            recovery::startup_failed_message(&error.to_string()),
                        );
                        return Ok(());
                    }
                };
                library::data_paths(app_data.as_os_str())
            };
            match open_library(&data) {
                Ok((conn, bytes)) => {
                    if let Err(error) = finish_setup(app.handle(), conn, bytes) {
                        // E.g. no `LOCALAPPDATA`, or the window could not be built.
                        diagnostics::error(&format!("startup failed: {error}"));
                        recovery::spawn_fatal(
                            app.handle(),
                            recovery::startup_failed_message(&error.to_string()),
                        );
                    }
                }
                Err(failure) => {
                    // No panic. The message box cannot be
                    // awaited on the main thread; once `setup` returns the event loop shows it.
                    // There is no window; the process lives until the user decides;
                    // the result either continues startup inside `recovery` or
                    // shuts the app down cleanly.
                    let handle = app.handle().clone();
                    std::thread::spawn(move || {
                        recovery::handle_open_failure(&handle, &data, failure);
                    });
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            library::open_path,
            library::book_get,
            library::open_picked_path,
            pickers::pick_book,
            pickers::pick_folder,
            pickers::pick_import_file,
            pickers::pick_export_file,
            pickers::test_register_book,
            pickers::test_register_folder,
            drop_import::test_simulate_drop,
            library::take_pending_events,
            library::recent_books,
            library::library_books,
            library::book_remove,
            library::book_restore,
            library::resume_context,
            library::resume_snippet_save,
            library::resume_next_note_set,
            notebook::notebook_book_pages,
            notebook::notebook_book_page,
            notebook::notebook_journal,
            notebook::notebook_echoes,
            notebook::notebook_echo_dismiss,
            notebook::notebook_mirror_status,
            notebook::notebook_mirror_set,
            reader::annotation_create,
            reader::annotation_list,
            reader::annotation_list_all,
            reader::annotation_restore,
            reader::annotation_delete,
            reader::annotation_update,
            reader::progress_save,
            reader::progress_get,
            reader::export_annotations,
            reader::import_annotations,
            data_files::export_annotations_to_file,
            data_files::import_annotations_from_file,
            data_files::backups_list,
            data_files::backup_restore_preview,
            data_files::backup_restore,
            import_roots::roots_list,
            import_roots::roots_remove,
            import_roots::roots_check_new,
            import_roots::roots_scan_start,
            import_roots::roots_scan_import,
            import_roots::roots_job_status,
            import_roots::roots_job_cancel,
            import_roots::library_relink_candidates,
            import_roots::library_relink_apply,
            reader::search_annotations,
            library::book_update_metadata,
            library::book_details_get,
            library::book_details_set,
            library::book_details_reset,
            comic::comic_info,
            epub::epub_info,
            epub::epub_chapter,
            text::text_info,
            text::text_page,
            shelves::shelf_list,
            shelves::shelf_create,
            shelves::shelf_rename,
            shelves::shelf_delete,
            shelves::shelf_add_book,
            shelves::shelf_remove_book,
            shelves::shelves_for_book,
            shelves::shelf_books,
            series::series_list,
            series::book_series_set,
            series::series_rename,
            sessions::session_start,
            sessions::session_heartbeat,
            sessions::session_finish,
            sessions::sessions_summary,
            sessions::book_totals,
            workshop::workshop_state,
            settings::setting_get,
            settings::setting_set,
            settings::setting_delete,
            settings::setting_list,
            settings::book_prefs_get,
            settings::book_prefs_set,
            memory::mem_page_list,
            memory::mem_page_get,
            memory::mem_page_create,
            memory::mem_line_add,
            memory::mem_line_edit,
            memory::mem_line_delete,
            memory::mem_search,
            memory::mem_backlinks,
            memory::mem_suggestion_list,
            memory::mem_suggestion_accept,
            memory::mem_suggestion_reject,
            memory::mem_suggestion_accept_edited,
            memory::mem_suggestion_create,
            memory::mem_forget,
            memory::mem_forget_backup_scan,
            memory::mem_forget_backup_purge,
            memory::mem_reconcile,
            memory::mem_export_folder_path,
            ai::ai_enabled_set,
            ai::ai_provider_list,
            ai::ai_provider_save,
            ai::ai_provider_delete,
            ai::ai_key_set,
            ai::ai_key_clear,
            ai::ai_key_status,
            ai::ai_test_connection,
            ai::ai_models_list,
            ai::ai_complete,
            ai::ai_cancel,
            ai::ai_memory_context,
            close_guard::close_ready,
            diag::diag_reader_session,
            diag::diag_safe_mode_hint,
            diag::diag_log,
            diag::diag_report
        ])
        .run(tauri::generate_context!())
        // If Tauri itself cannot start (e.g. no WebView2) there is no window and no
        // message box plugin to show; the panic stays. Library/environment errors
        // are handled above with the message box.
        .expect("error while running BookSmith");
}

#[cfg(test)]
mod tests {
    #[test]
    fn test_cdp_args_need_the_gate_and_a_valid_port() {
        let args = test_cdp_browser_args(true, Some("53425")).expect("valid");
        assert!(args.starts_with(WRY_DEFAULT_BROWSER_ARGS));
        assert!(args.contains("--remote-debugging-port=53425"));
        assert!(args.contains("--remote-debugging-address=127.0.0.1"));
        assert!(!args.contains("  "), "single spaces only");
        assert_eq!(test_cdp_browser_args(false, Some("53425")), None);
        assert_eq!(test_cdp_browser_args(true, None), None);
        assert_eq!(test_cdp_browser_args(true, Some("1023")), None);
        assert_eq!(test_cdp_browser_args(true, Some("65536")), None);
        assert_eq!(test_cdp_browser_args(true, Some("abc")), None);
        assert_eq!(test_cdp_browser_args(true, Some("80 --evil")), None);
        assert!(test_cdp_browser_args(true, Some("1024")).is_some());
        assert!(test_cdp_browser_args(true, Some("65535")).is_some());
    }

    use super::*;

    #[test]
    fn app_info_reports_name_version_and_platform() {
        let info = app_info().expect("app_info is infallible");
        assert_eq!(info.name, "BookSmith");
        assert_eq!(info.version, env!("CARGO_PKG_VERSION"));
        assert_eq!(info.platform, std::env::consts::OS);
    }

    #[test]
    fn app_info_matches_the_ready_event_payload() {
        assert_eq!(
            app_info().expect("app_info is infallible"),
            current_app_info()
        );
    }

    #[test]
    fn open_library_creates_and_migrates_the_database() {
        // Synthetic directory: no personal path.
        let dir = tempfile::tempdir().expect("temp dir");
        let data = library::DataPaths {
            root: dir.path().join("BookSmith"),
            db: dir.path().join("BookSmith").join("booksmith.db"),
            backups: dir.path().join("BookSmith").join("backups"),
        };

        let (conn, bytes) = open_library(&data).expect("open library");
        let version: u32 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .expect("user_version");
        assert_eq!(version, booksmith_store::LATEST_SCHEMA_VERSION);
        assert!(data.db.is_file(), "veritabanı oluşturuldu");
        assert_eq!(bytes.db_path(), data.db);
    }

    fn synthetic_paths(dir: &std::path::Path) -> library::DataPaths {
        library::DataPaths {
            root: dir.join("BookSmith"),
            db: dir.join("BookSmith").join("booksmith.db"),
            backups: dir.join("BookSmith").join("backups"),
        }
    }

    #[test]
    fn open_library_takes_the_daily_backup() {
        let dir = tempfile::tempdir().expect("temp dir");
        let data = synthetic_paths(dir.path());
        drop(open_library(&data).expect("first open"));
        drop(open_library(&data).expect("second open the same day"));

        let backups: Vec<_> = std::fs::read_dir(&data.backups)
            .expect("backups dir")
            .map(|entry| entry.expect("entry").file_name())
            .collect();
        assert_eq!(backups.len(), 1, "one backup per day: {backups:?}");
    }

    /// Synthetic library: with the writer connection open (no checkpoint) the main file is only
    /// the header, all data is in the `-wal`; the file set is copied like a crashed process.
    fn crashed_library(src: &std::path::Path, dst: &library::DataPaths, user_version: Option<u32>) {
        let source = src.join("booksmith.db");
        let mut conn = booksmith_store::open(&source).expect("open source");
        conn.pragma_update(None, "wal_autocheckpoint", 0)
            .expect("no checkpoint");
        booksmith_store::migrate(&mut conn, None).expect("fresh migrate");
        conn.execute(
            "INSERT INTO books (
                id, file_path, path_key, file_name, format, file_size, quick_hash,
                title, sort_title, added_at, updated_at, status
             ) VALUES ('b1', 'C:\\bs\\b1.pdf', 'c:\\bs\\b1.pdf', 'b1.pdf', 'pdf', 1024,
                       'quick-b1', 'Kitap', 'kitap', '2026-11-19T10:00:00Z',
                       '2026-11-19T10:00:00Z', 'ok')",
            [],
        )
        .expect("book");
        if let Some(version) = user_version {
            conn.pragma_update(None, "user_version", version)
                .expect("pretend older schema");
        }
        std::fs::create_dir_all(&dst.root).expect("dst root");
        for suffix in ["", "-wal", "-shm"] {
            let name = format!("booksmith.db{suffix}");
            std::fs::copy(src.join(&name), dst.root.join(&name)).expect("copy file set");
        }
        drop(conn);
    }

    #[test]
    fn open_library_opens_a_library_whose_data_is_only_in_the_wal() {
        let src = tempfile::tempdir().expect("src");
        let dir = tempfile::tempdir().expect("temp dir");
        let data = synthetic_paths(dir.path());
        crashed_library(src.path(), &data, None);
        assert!(
            std::fs::metadata(data.root.join("booksmith.db-wal"))
                .expect("wal")
                .len()
                > std::fs::metadata(&data.db).expect("main").len()
        );

        let (conn, _bytes) = open_library(&data).expect("a WAL-only library opens");
        let books: i64 = conn
            .query_row("SELECT COUNT(*) FROM books", [], |row| row.get(0))
            .expect("books");
        assert_eq!(books, 1, "the WAL-only row survives");
    }

    #[test]
    fn a_failed_upgrade_is_reported_as_an_upgrade_failure_and_changes_nothing() {
        // Old schema (v6) + a file in place of the backup folder: the backup cannot be written, the upgrade
        // never starts. The user is told an "upgrade" error, not a "disk/permission" error.
        let src = tempfile::tempdir().expect("src");
        let dir = tempfile::tempdir().expect("temp dir");
        let data = synthetic_paths(dir.path());
        crashed_library(src.path(), &data, Some(6));
        std::fs::write(&data.backups, b"not a folder").expect("block the backups folder");

        let failure = match open_library(&data) {
            Err(failure) => failure,
            Ok(_) => panic!("the upgrade cannot back up first, so it must not run"),
        };
        assert_eq!(failure.kind, booksmith_store::OpenFailureKind::Upgrade);
        let text = recovery::message_for(&failure);
        assert!(text.contains("could not upgrade") && text.contains("yükseltemedi"));
        assert!(!text.to_lowercase().contains("disk space"));

        assert_eq!(
            booksmith_store::peek_schema_version(&data.db),
            Some(6),
            "the library is exactly as it was"
        );
        let conn = booksmith_store::open(&data.db).expect("still opens");
        let books: i64 = conn
            .query_row("SELECT COUNT(*) FROM books", [], |row| row.get(0))
            .expect("books");
        assert_eq!(books, 1);
    }

    #[test]
    fn startup_runs_quick_check_once_for_both_connections() {
        let dir = tempfile::tempdir().expect("temp dir");
        let data = synthetic_paths(dir.path());
        drop(open_library(&data).expect("create the database"));

        // `open_library` opens: the writer connection (checks) + the bsasset read
        // connection (skips). Same thread: the counter counts only this call.
        let before = booksmith_store::quick_check_runs_on_this_thread();
        let opened = open_library(&data).expect("second open");
        assert_eq!(
            booksmith_store::quick_check_runs_on_this_thread() - before,
            1,
            "two connections, one quick_check"
        );
        drop(opened);
    }

    #[test]
    fn corrupt_db_reports_recoverable_error() {
        use std::io::{Seek, SeekFrom, Write};
        let dir = tempfile::tempdir().expect("temp dir");
        let data = synthetic_paths(dir.path());
        drop(open_library(&data).expect("first open"));
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .open(&data.db)
            .expect("open for corruption");
        file.seek(SeekFrom::Start(100)).expect("seek");
        file.write_all(&[0xFF]).expect("corrupt");
        file.sync_all().expect("sync");
        drop(file);

        // No panic: a classified, recoverable error is returned.
        match open_library(&data) {
            Err(failure) => {
                assert_eq!(failure.kind, booksmith_store::OpenFailureKind::Corrupt);
                assert_eq!(failure.path, data.db);
            }
            Ok(_) => panic!("a corrupt database must not open"),
        }
    }

    /// When the main file is missing but a `-wal` exists, a new database is NOT created (SQLite
    /// would delete the orphan `-wal` on an empty main file).
    #[test]
    fn orphan_wal_without_a_main_file_is_refused_and_left_untouched() {
        let dir = tempfile::tempdir().expect("temp dir");
        let data = synthetic_paths(dir.path());
        std::fs::create_dir_all(&data.root).expect("root");
        let wal = data.root.join("booksmith.db-wal");
        std::fs::write(&wal, b"committed records live here").expect("wal");

        let outcome = open_library(&data);

        assert!(outcome.is_err(), "must not start with an orphan -wal");
        assert_eq!(
            std::fs::read(&wal).expect("wal must still exist"),
            b"committed records live here"
        );
        assert!(!data.db.exists(), "no new database may be created");
    }
    #[test]
    fn too_new_db_is_reported_and_never_modified() {
        let dir = tempfile::tempdir().expect("temp dir");
        let data = synthetic_paths(dir.path());
        {
            let (conn, _bytes) = open_library(&data).expect("first open");
            conn.pragma_update(None, "user_version", 999)
                .expect("bump version");
            conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);")
                .expect("checkpoint");
        }
        std::fs::remove_dir_all(&data.backups).expect("start without backups");
        let before = std::fs::read(&data.db).expect("read before");

        match open_library(&data) {
            Err(failure) => assert_eq!(failure.kind, booksmith_store::OpenFailureKind::TooNew),
            Ok(_) => panic!("a too-new database must not open"),
        }
        assert_eq!(std::fs::read(&data.db).expect("read after"), before);
        assert!(!data.backups.exists(), "no backup of a too-new database");
    }

    /// Compile-time check: every command that does I/O returns a `Future`,
    /// i.e. is an `async fn`; Tauri runs these on the async
    /// runtime, not on the main thread. If it were a sync `fn` the return would be a `Result` and
    /// the `F: Future` bound would not compile. Only `app_info` and
    /// `take_pending_events`, which read purely from memory, deliberately stay sync (see the test below).
    fn is_async1<A, F: std::future::Future>(_command: fn(A) -> F) {}
    fn is_async2<A, B, F: std::future::Future>(_command: fn(A, B) -> F) {}
    fn is_async3<A, B, C, F: std::future::Future>(_command: fn(A, B, C) -> F) {}
    fn is_async5<A, B, C, D, E, F: std::future::Future>(_command: fn(A, B, C, D, E) -> F) {}
    fn is_async4<A, B, C, D, F: std::future::Future>(_command: fn(A, B, C, D) -> F) {}
    fn is_async6<A, B, C, D, E, G, F: std::future::Future>(_command: fn(A, B, C, D, E, G) -> F) {}

    #[test]
    fn commands_are_async() {
        is_async3(library::open_path);
        is_async3(library::open_picked_path);
        is_async5(import_roots::roots_scan_start);
        is_async3(library::library_books);
        is_async2(library::book_get);
        is_async2(library::book_remove);
        is_async2(library::book_restore);
        is_async2(library::resume_context);
        is_async3(library::resume_snippet_save);
        is_async3(library::resume_next_note_set);
        is_async1(notebook::notebook_book_pages);
        is_async2(notebook::notebook_book_page);
        is_async3(notebook::notebook_journal);
        is_async4(notebook::notebook_echoes);
        is_async3(notebook::notebook_echo_dismiss);
        is_async2(notebook::notebook_mirror_status);
        is_async3(notebook::notebook_mirror_set);
        is_async1(library::recent_books);
        is_async2(reader::annotation_create);
        is_async2(reader::annotation_list);
        is_async1(reader::annotation_list_all);
        is_async2(reader::annotation_restore);
        is_async2(reader::annotation_delete);
        is_async3(reader::annotation_update);
        is_async6(reader::progress_save);
        is_async2(reader::progress_get);
        is_async3(reader::export_annotations);
        is_async2(reader::import_annotations);
        is_async2(ai::ai_enabled_set);
        is_async5(data_files::export_annotations_to_file);
        is_async3(data_files::import_annotations_from_file);
        is_async1(data_files::backups_list);
        is_async2(close_guard::close_ready);
        is_async3(text::text_info);
        is_async4(text::text_page);
    }

    #[test]
    fn only_memory_only_commands_stay_synchronous() {
        // Reads from memory, no I/O: `app_info` is a constant value, `take_pending_events`
        // only drains the in-memory queue.
        let info: Result<AppInfo, IpcError> = app_info();
        assert!(info.is_ok());
        let _: fn(tauri::State<'_, library::AppState>) -> Vec<booksmith_core::ipc::OpenFileEvent> =
            library::take_pending_events;
    }
}
