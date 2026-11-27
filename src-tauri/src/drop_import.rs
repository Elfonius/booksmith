//! Drag-and-drop import: paths are taken from the **Rust-side**
//! `WebviewEvent::DragDrop` event, not from the renderer.
//!
//! Every dropped path goes through the same security gate ([`gate_path`], `PathKind::Book`);
//! no file operation is done for a path that does not pass. The result is reported to the renderer
//! only via the `booksmith://drop-imported` event (book summaries + counts);
//! the raw path is not sent to the renderer.
//!
//! [`test_simulate_drop`] exists so the smoke harness can imitate an OS drop:
//! it works only when `BOOKSMITH_TEST_ROOT` is set, validates every path with the same root rule
//! and calls the **real** import path ([`import_and_emit`]).

use std::path::PathBuf;
use std::sync::Mutex;

use booksmith_core::ipc::{BookSummary, DroppedImport, EVENT_DROP_IMPORTED, IpcError};
use booksmith_import::Origin;
use rusqlite::Connection;
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewEvent};

use crate::grants::Grants;
use crate::library::{AppState, open_path_unlocked};
use crate::paths::{MAX_CLI_PATHS, PathGate, PathKind, gate_path};

fn invalid(message: &str) -> IpcError {
    IpcError {
        code: "invalid-argument".to_owned(),
        message: message.to_owned(),
        detail: None,
    }
}

/// Attaches the Rust event listener to the window. Tauri's own event is also propagated;
/// the renderer no longer **handles** it (the raw path is used only here).
pub fn register(window: &tauri::WebviewWindow, app: &AppHandle) {
    let app = app.clone();
    window.on_webview_event(move |event| {
        if let WebviewEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
            let paths: Vec<PathBuf> = paths.clone();
            let app = app.clone();
            std::thread::spawn(move || {
                import_and_emit(&app, paths);
            });
        }
    });
}

/// Testable core: passes the paths through the gate and adds the books.
pub fn import_paths<R: Runtime>(app: &AppHandle<R>, paths: Vec<PathBuf>) -> DroppedImport {
    let Some(state) = app.try_state::<AppState>() else {
        return DroppedImport {
            added: Vec::<BookSummary>::new(),
            failed: paths.len() as u32,
            unsupported: 0,
        };
    };
    import_paths_with_db(&state.db, paths)
}

/// The database core of [`import_paths`]: the real drop and the test hook use the same
/// gate ([`gate_path`]) and the same opener.
fn import_paths_with_db(db: &Mutex<Connection>, paths: Vec<PathBuf>) -> DroppedImport {
    let mut result = DroppedImport {
        added: Vec::<BookSummary>::new(),
        failed: 0,
        unsupported: 0,
    };
    for path in paths.into_iter().take(MAX_CLI_PATHS) {
        let text = path.to_string_lossy();
        match gate_path(&text, PathKind::Book) {
            PathGate::Ready(_) => match open_path_unlocked(db, &text, Origin::Library, true) {
                Ok(book) => result.added.push(book),
                Err(_) => result.failed += 1,
            },
            PathGate::Rejected("unsupported-extension") => result.unsupported += 1,
            PathGate::Network(_) | PathGate::Rejected(_) => result.failed += 1,
        }
    }
    result
}

/// Import → emit order in one place: the real drop and the test hook use the same
/// core (no code duplication).
fn import_then_publish<F, P>(paths: Vec<PathBuf>, import: F, publish: P) -> DroppedImport
where
    F: FnOnce(Vec<PathBuf>) -> DroppedImport,
    P: FnOnce(&DroppedImport),
{
    let result = import(paths);
    publish(&result);
    result
}

/// The single entry of the real drop path: imports and emits the result to the renderer.
/// The smoke test hook calls the same function (no code duplication).
fn import_and_emit<R: Runtime>(app: &AppHandle<R>, paths: Vec<PathBuf>) -> DroppedImport {
    import_then_publish(
        paths,
        |paths| import_paths(app, paths),
        |result| {
            let _ = app.emit(EVENT_DROP_IMPORTED, result.clone());
        },
    )
}

/// Test hook: validates every path against the test root (`test-root-required` if there is no root
/// or the path is outside the root).
fn checked_test_paths(grants: &Grants, paths: &[String]) -> Result<Vec<PathBuf>, IpcError> {
    if grants.test_root().is_none() {
        return Err(invalid("test-root-required"));
    }
    let mut checked = Vec::with_capacity(paths.len());
    for path in paths {
        let Some(path) = grants.checked_test_path(path) else {
            return Err(invalid("test-root-required"));
        };
        checked.push(path);
    }
    Ok(checked)
}

/// Common core: root validation + real import + event emission.
fn simulate_drop<R: Runtime>(
    app: &AppHandle<R>,
    grants: &Grants,
    paths: Vec<String>,
) -> Result<DroppedImport, IpcError> {
    let checked = checked_test_paths(grants, &paths)?;
    Ok(import_and_emit(app, checked))
}

/// Imitates an OS drop for the smoke harness.
///
/// Security: if `BOOKSMITH_TEST_ROOT` is absent no path is processed; if set every path
/// must be under the root by the `grants::is_under` rule. A production path accepting
/// a raw path from the renderer is **not opened**: in production this command always returns
/// `test-root-required`.
#[tauri::command]
pub async fn test_simulate_drop(
    app: AppHandle,
    paths: Vec<String>,
) -> Result<DroppedImport, IpcError> {
    crate::library::run_blocking(move || {
        let grants = app.state::<Grants>();
        simulate_drop(&app, &grants, paths)
    })
    .await
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use super::*;

    fn write_pdf(dir: &std::path::Path, name: &str) -> PathBuf {
        let path = dir.join(name);
        let mut data = b"%PDF-1.4\n".to_vec();
        data.extend((0..256).map(|index| (index % 251) as u8));
        std::fs::write(&path, &data).expect("write pdf");
        path
    }

    fn test_db(dir: &std::path::Path) -> Arc<Mutex<Connection>> {
        let db_path = dir.join("booksmith.db");
        let mut conn = booksmith_store::open(&db_path).expect("open store");
        booksmith_store::migrate(&mut conn, None).expect("migrate");
        Arc::new(Mutex::new(conn))
    }

    #[test]
    fn unsupported_and_unsafe_paths_are_counted_without_io() {
        // Path classification works without I/O even without app state.
        use booksmith_core::pathguard::{PathGate, PathKind, gate_path};
        assert_eq!(
            gate_path(r"\\sunucu\paylasim\kitap.pdf", PathKind::Book),
            PathGate::Network("sunucu".to_owned())
        );
        #[cfg(windows)]
        assert_eq!(
            gate_path(r"C:\a\kitap.exe", PathKind::Book),
            PathGate::Rejected("unsupported-extension")
        );
        #[cfg(not(windows))]
        assert_eq!(
            gate_path("/a/kitap.exe", PathKind::Book),
            PathGate::Rejected("unsupported-extension")
        );
    }

    #[test]
    fn test_drop_requires_a_root_and_rejects_paths_outside_it() {
        let dir = tempfile::tempdir().expect("temp dir");
        let root = dir.path().join("root");
        std::fs::create_dir_all(&root).expect("root");
        let inside = root.join("kitap.pdf");
        let outside = dir.path().join("gizli.pdf");

        // No root: the hook is off.
        let closed = Grants::with_test_root(None);
        let error = checked_test_paths(&closed, &[inside.to_string_lossy().into_owned()])
            .expect_err("root");
        assert_eq!(error.code, "invalid-argument");
        assert!(error.message.contains("test-root-required"));

        // Outside the root and a `..` escape: rejected.
        let store = Grants::with_test_root(Some(root.clone()));
        for escaped in [
            outside.to_string_lossy().into_owned(),
            format!("{}\\..\\..\\gizli.pdf", root.to_string_lossy()),
        ] {
            let error = checked_test_paths(&store, &[escaped]).expect_err("outside");
            assert!(error.message.contains("test-root-required"));
        }

        let checked =
            checked_test_paths(&store, &[inside.to_string_lossy().into_owned()]).expect("inside");
        assert_eq!(checked, vec![inside]);
    }

    #[test]
    fn an_inside_path_is_imported_and_the_result_is_published() {
        let dir = tempfile::tempdir().expect("temp dir");
        let root = dir.path().join("root");
        std::fs::create_dir_all(&root).expect("root");
        let pdf = write_pdf(&root, "kitap.pdf");
        let db = test_db(dir.path());
        let store = Grants::with_test_root(Some(root));
        let checked =
            checked_test_paths(&store, &[pdf.to_string_lossy().into_owned()]).expect("inside");

        let published = Arc::new(Mutex::new(Vec::<DroppedImport>::new()));
        let sink = Arc::clone(&published);
        // Core of the test hook: validated path → real import → emit.
        let result = import_then_publish(
            checked,
            |paths| import_paths_with_db(&db, paths),
            |result| sink.lock().expect("publish lock").push(result.clone()),
        );

        assert_eq!(result.added.len(), 1, "kök içi dosya içe aktarılır");
        assert_eq!(result.failed, 0);
        assert_eq!(result.unsupported, 0);
        let events = published.lock().expect("publish lock");
        assert_eq!(events.len(), 1, "sonuç bir kez yayılır");
        assert_eq!(events[0].added.len(), 1);
        assert_eq!(events[0].added[0].id, result.added[0].id);
    }
}
