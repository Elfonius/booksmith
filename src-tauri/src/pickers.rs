//! Native file pickers on the Rust side and a test hook.
//!
//! The renderer receives only a **token**; the chosen raw path stays in Rust. Dialogs
//! are opened via `tauri-plugin-dialog`'s Rust API, off the main thread. When the selection
//! is cancelled `None` is returned; nothing is written.
//!
//! `test_register_book`/`test_register_folder` mint tokens only for paths under
//! `BOOKSMITH_TEST_ROOT`, read at process start (smoke harness).
//! The variable does not exist in production; the commands return `invalid-argument`.

use std::path::{Path, PathBuf};

use booksmith_core::ipc::IpcError;
use booksmith_core::pathguard::{PathGate, PathKind, gate_path};
use tauri::State;
use tauri_plugin_dialog::DialogExt;

use crate::grants::{GrantKind, Grants};
use crate::paths::SUPPORTED_EXT;

fn invalid(message: &str) -> IpcError {
    IpcError {
        code: "invalid-argument".to_owned(),
        message: message.to_owned(),
        detail: None,
    }
}

fn clean_label(value: Option<String>, fallback: &str) -> String {
    value
        .map(|text| text.trim().to_owned())
        .filter(|text| !text.is_empty() && text.chars().count() <= 120)
        .unwrap_or_else(|| fallback.to_owned())
}

/// Validates the chosen path according to the calling command's token kind.
fn checked_pick(
    path: PathBuf,
    kind: PathKind,
    grant: GrantKind,
    grants: &Grants,
) -> Result<Option<String>, IpcError> {
    let text = path.to_string_lossy();
    let checked = match gate_path(&text, kind) {
        PathGate::Ready(checked) => checked,
        PathGate::Network(_) => {
            return Err(IpcError {
                code: "network-path".to_owned(),
                message: "Network paths are not supported yet.".to_owned(),
                detail: None,
            });
        }
        PathGate::Rejected(reason) => return Err(invalid(reason)),
    };
    // The path the user chose must exist (the save target does not exist yet; there the caller validates).
    if matches!(kind, PathKind::Book | PathKind::AnyFile | PathKind::Folder)
        && !match kind {
            PathKind::Folder => checked.is_dir(),
            _ => checked.is_file(),
        }
    {
        return Err(invalid("missing-file"));
    }
    grants
        .issue(grant, checked)
        .map(Some)
        .ok_or_else(|| invalid("too-many-requests"))
}

/// "Add book": supported formats only; the path stays in Rust.
#[tauri::command]
pub async fn pick_book(
    app: tauri::AppHandle,
    grants: State<'_, Grants>,
    title: Option<String>,
    filter_name: Option<String>,
) -> Result<Option<String>, IpcError> {
    let title = clean_label(title, "Add a book");
    let filter = clean_label(filter_name, "Books");
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title(title)
            .add_filter(filter, SUPPORTED_EXT)
            .blocking_pick_file()
    })
    .await
    .map_err(|_| invalid("dialog-failed"))?;
    match picked {
        None => Ok(None),
        Some(file) => {
            let path = file.into_path().map_err(|_| invalid("invalid-path"))?;
            checked_pick(path, PathKind::Book, GrantKind::OpenBook, &grants)
        }
    }
}

/// "Add folder": local folders only.
#[tauri::command]
pub async fn pick_folder(
    app: tauri::AppHandle,
    grants: State<'_, Grants>,
    title: Option<String>,
) -> Result<Option<String>, IpcError> {
    let title = clean_label(title, "Choose a folder");
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog().file().set_title(title).blocking_pick_folder()
    })
    .await
    .map_err(|_| invalid("dialog-failed"))?;
    match picked {
        None => Ok(None),
        Some(file) => {
            let path = file.into_path().map_err(|_| invalid("invalid-path"))?;
            checked_pick(path, PathKind::Folder, GrantKind::OpenFolder, &grants)
        }
    }
}

/// JSON import source.
#[tauri::command]
pub async fn pick_import_file(
    app: tauri::AppHandle,
    grants: State<'_, Grants>,
    title: Option<String>,
    filter_name: Option<String>,
) -> Result<Option<String>, IpcError> {
    let title = clean_label(title, "Import notes");
    let filter = clean_label(filter_name, "JSON");
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title(title)
            .add_filter(filter, &["json"])
            .blocking_pick_file()
    })
    .await
    .map_err(|_| invalid("dialog-failed"))?;
    match picked {
        None => Ok(None),
        Some(file) => {
            let path = file.into_path().map_err(|_| invalid("invalid-path"))?;
            checked_pick(path, PathKind::AnyFile, GrantKind::ImportFile, &grants)
        }
    }
}

/// Export target: a save dialog; the extension comes from the format, the renderer does not impose it.
#[tauri::command]
pub async fn pick_export_file(
    app: tauri::AppHandle,
    grants: State<'_, Grants>,
    format: String,
    title: Option<String>,
    filter_name: Option<String>,
    default_name: Option<String>,
) -> Result<Option<String>, IpcError> {
    let extension = match format.as_str() {
        "json" => "json",
        "markdown" => "md",
        _ => return Err(invalid("unsupported-format")),
    };
    let title = clean_label(title, "Export notes");
    let filter = clean_label(filter_name, "Notes");
    let default_name = clean_label(
        default_name,
        if extension == "json" {
            "booksmith-notes.json"
        } else {
            "booksmith-notes.md"
        },
    );
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title(title)
            .set_file_name(default_name)
            .add_filter(filter, &[extension])
            .blocking_save_file()
    })
    .await
    .map_err(|_| invalid("dialog-failed"))?;
    match picked {
        None => Ok(None),
        Some(file) => {
            let path = file.into_path().map_err(|_| invalid("invalid-path"))?;
            checked_save_pick(path, extension, &grants)
        }
    }
}

fn checked_save_pick(
    path: PathBuf,
    extension: &str,
    grants: &Grants,
) -> Result<Option<String>, IpcError> {
    let text = path.to_string_lossy();
    // The save target does not exist yet: the gate decides only on format/drive.
    let checked = match gate_path(&text, PathKind::AnyFile) {
        PathGate::Ready(checked) => checked,
        PathGate::Network(_) => {
            return Err(IpcError {
                code: "network-path".to_owned(),
                message: "Network paths are not supported yet.".to_owned(),
                detail: None,
            });
        }
        PathGate::Rejected(reason) => return Err(invalid(reason)),
    };
    let actual = checked
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default();
    if !actual.eq_ignore_ascii_case(extension) {
        return Err(invalid("wrong-extension"));
    }
    if checked.parent().is_none_or(|parent| !parent.is_dir()) {
        return Err(invalid("missing-folder"));
    }
    grants
        .issue(GrantKind::SaveExport, checked)
        .map(Some)
        .ok_or_else(|| invalid("too-many-requests"))
}

/// Test hook (only when `BOOKSMITH_TEST_ROOT` is set): book path token.
#[tauri::command]
pub fn test_register_book(grants: State<'_, Grants>, path: String) -> Result<String, IpcError> {
    // The variable does not exist in production: reject without touching the path, not even `is_file`.
    if grants.test_root().is_none() {
        return Err(invalid("test-root-required"));
    }
    let checked = gate_path(&path, PathKind::Book)
        .into_ready()
        .ok_or_else(|| invalid("test-root-required"))?;
    if !checked.is_file() {
        return Err(invalid("missing-file"));
    }
    grants
        .issue_test(GrantKind::TestBook, &checked.to_string_lossy())
        .ok_or_else(|| invalid("test-root-required"))
}

/// Test hook (only when `BOOKSMITH_TEST_ROOT` is set): folder path token.
#[tauri::command]
pub fn test_register_folder(grants: State<'_, Grants>, path: String) -> Result<String, IpcError> {
    if grants.test_root().is_none() {
        return Err(invalid("test-root-required"));
    }
    let checked = gate_path(&path, PathKind::Folder)
        .into_ready()
        .ok_or_else(|| invalid("test-root-required"))?;
    if !Path::new(&checked).is_dir() {
        return Err(invalid("not-a-folder"));
    }
    grants
        .issue_test(GrantKind::TestFolder, &checked.to_string_lossy())
        .ok_or_else(|| invalid("test-root-required"))
}

trait IntoReady {
    fn into_ready(self) -> Option<PathBuf>;
}

impl IntoReady for PathGate {
    fn into_ready(self) -> Option<PathBuf> {
        match self {
            PathGate::Ready(path) => Some(path),
            PathGate::Network(_) | PathGate::Rejected(_) => None,
        }
    }
}
