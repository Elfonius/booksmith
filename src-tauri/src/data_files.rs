//! Note/highlight file export/import and the automatic backup list.
//!
//! Export is **atomic**: the content is written to a temp file in the same
//! directory, `fsync`ed, and moved to the target name with a single `rename`. The temp
//! file is deleted on every error path; a partial file never gets the real name. The target path
//! comes from the user's save dialog: it must be absolute, its extension must match
//! the format, the target directory must exist, and it cannot be inside the app data
//! directories. Nothing is written anywhere else.
//!
//! Import is an untrusted file: the 16 MiB upper bound is applied before
//! parsing; real validation is in `booksmith_core::export::from_json` and the store's
//! single-transaction merge.
//!
//! The backup list is **read-only**. No path is leaked: each returned row has
//! only the file name, size, a date derived from the name stamp, and the kind.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use booksmith_core::export::ImportReport;
use booksmith_core::ipc::{BackupSummary, IpcError};
use booksmith_core::portable::{RestorePreview, RestoreResult};
use booksmith_store::restore::{
    RestoreError, backup_book_paths, inspect_backup, restore_from_backup_checked,
};
use rusqlite::Connection;
use tauri::State;
use uuid::Uuid;

use crate::grants::{GrantKind, Grants};
use crate::library::{AppState, lock_db, with_db};
use crate::paths::{PathGate, PathKind, gate_path};
use crate::reader::{export_annotations_in, import_annotations_in};

/// Upper bound on an import file (bytes): 16 MiB (untrusted input).
pub const MAX_IMPORT_BYTES: u64 = 16 * 1024 * 1024;

/// Prefix of the temp export file: it stays in the same directory, the target name
/// never shows. Tests use this prefix to verify no file is left over.
const EXPORT_TMP_PREFIX: &str = ".booksmith-export-";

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

fn invalid_argument(message: impl Into<String>) -> IpcError {
    ipc_error("invalid-argument", &message.into())
}

fn invalid_import(message: impl Into<String>) -> IpcError {
    ipc_error("invalid-import", &message.into())
}

/// Required extension of the format (`json` -> `json`, `markdown` -> `md`).
fn expected_extension(format: &str) -> Result<&'static str, IpcError> {
    match format {
        "json" => Ok("json"),
        "markdown" => Ok("md"),
        _ => Err(invalid_argument("The export format is not supported.")),
    }
}

/// Validates the target path and returns its normalized form.
///
/// Order: format -> absoluteness -> extension -> target directory -> app data directory.
/// The app data directory comparison is done with **canonical** paths: `..`
/// components and short names cannot hide the target. An existing target file is also
/// canonicalized (a symlink could resolve into the data directory).
pub fn validate_export_target(
    target_path: &str,
    format: &str,
    app_data_dirs: &[PathBuf],
) -> Result<PathBuf, IpcError> {
    let extension = expected_extension(format)?;
    let target = Path::new(target_path);
    if !target.is_absolute() {
        return Err(ipc_error(
            "not-absolute",
            "The export target must be an absolute path.",
        ));
    }
    let Some(file_name) = target.file_name() else {
        return Err(invalid_argument("The export target needs a file name."));
    };
    let actual_extension = target
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default();
    if !actual_extension.eq_ignore_ascii_case(extension) {
        return Err(invalid_argument(format!(
            "The export target must end with .{extension}."
        )));
    }
    let parent = target
        .parent()
        .ok_or_else(|| invalid_argument("The export target needs an existing folder."))?;
    if !parent.is_dir() {
        return Err(invalid_argument("The export target folder does not exist."));
    }
    let canonical_parent = std::fs::canonicalize(parent)
        .map_err(|_| invalid_argument("The export target folder is not accessible."))?;
    let canonical_target = canonical_parent.join(file_name);
    if target.is_dir() {
        return Err(invalid_argument(
            "The export target is a folder, not a file.",
        ));
    }
    if target.is_file()
        && let Ok(existing) = std::fs::canonicalize(target)
        && is_inside(&existing, app_data_dirs)
    {
        return Err(ipc_error(
            "invalid-argument",
            "Notes cannot be exported inside the application data folder.",
        ));
    }
    if is_inside(&canonical_target, app_data_dirs) {
        return Err(ipc_error(
            "invalid-argument",
            "Notes cannot be exported inside the application data folder.",
        ));
    }
    Ok(canonical_target)
}

/// Is the canonical target under one of the canonical data directories?
fn is_inside(target: &Path, roots: &[PathBuf]) -> bool {
    roots.iter().any(|root| {
        std::fs::canonicalize(root)
            .map(|canonical| target.starts_with(canonical))
            .unwrap_or(false)
    })
}

/// Writes the content to a temp file in the same directory and moves it to the target with `rename`.
///
/// On an error path the temp file is deleted; the target file never
/// appears with partial content. The decision to overwrite an existing target is the user's save
/// dialog; no extra question is asked here.
fn write_atomic(target: &Path, bytes: &[u8]) -> Result<(), IpcError> {
    let parent = target
        .parent()
        .ok_or_else(|| invalid_argument("The export target needs an existing folder."))?;
    let tmp = parent.join(format!("{EXPORT_TMP_PREFIX}{}.tmp", Uuid::now_v7()));
    let outcome = (|| -> std::io::Result<()> {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&tmp, target)
    })();
    if outcome.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    outcome.map_err(|_| ipc_error("io-error", "The export file could not be written."))
}

/// Pure core of `export_annotations_to_file`.
///
/// The content comes from the existing `export_annotations_in` output: `json` is the canonical
/// document of the whole library, `markdown` is the notebook of a single book (so
/// `book_id` is required).
pub fn export_annotations_to_file_in(
    conn: &Connection,
    format: &str,
    book_id: Option<&str>,
    target_path: &str,
    app_data_dirs: &[PathBuf],
) -> Result<(), IpcError> {
    let target = validate_export_target(target_path, format, app_data_dirs)?;
    let content = export_annotations_in(conn, format, book_id)?;
    write_atomic(&target, content.as_bytes())
}

/// Pure core of `import_annotations_from_file`.
///
/// The size limit is checked before the file is read and after it is read (the file
/// may grow). A non-UTF-8 file gives `invalid-import`; nothing is
/// written. The real schema/locator validation is in `import_annotations_in`.
pub fn import_annotations_from_file_in(
    conn: &mut Connection,
    source_path: &str,
) -> Result<ImportReport, IpcError> {
    let source = Path::new(source_path);
    if !source.is_absolute() {
        return Err(ipc_error(
            "not-absolute",
            "The import source must be an absolute path.",
        ));
    }
    let metadata = std::fs::metadata(source).map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound => {
            ipc_error("missing-file", "The import file does not exist.")
        }
        _ => ipc_error("io-error", "The import file could not be read."),
    })?;
    if !metadata.is_file() {
        return Err(ipc_error("not-a-file", "The import source is not a file."));
    }
    if metadata.len() > MAX_IMPORT_BYTES {
        return Err(invalid_import("The import file is larger than 16 MiB."));
    }
    let bytes = std::fs::read(source)
        .map_err(|_| ipc_error("io-error", "The import file could not be read."))?;
    if bytes.len() as u64 > MAX_IMPORT_BYTES {
        return Err(invalid_import("The import file is larger than 16 MiB."));
    }
    let json = String::from_utf8(bytes)
        .map_err(|_| invalid_import("The import file is not valid UTF-8."))?;
    import_annotations_in(conn, &json)
}

/// Pure core of `backups_list`: read-only, leaks no path.
pub fn backups_list_in(backups_dir: &Path) -> Result<Vec<BackupSummary>, IpcError> {
    let files = booksmith_store::list_backup_files(backups_dir).map_err(|_| internal_error())?;
    Ok(files
        .into_iter()
        .map(|file| BackupSummary {
            name: file.name,
            size_bytes: file.size_bytes,
            created_at: file.created_at,
            kind: file.kind,
        })
        .collect())
}

/// App data roots: `%APPDATA%\BookSmith`, `%LOCALAPPDATA%\BookSmith`
/// (`BookSmith-Store` in the packaged build) and the open database's directory.
/// The canonical comparison is done at call time.
fn app_data_roots(state: &State<'_, AppState>) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    for variable in ["APPDATA", "LOCALAPPDATA"] {
        if let Some(value) = std::env::var_os(variable) {
            roots.push(PathBuf::from(value).join(crate::app_dir::dir_name()));
        }
    }
    let conn = lock_db(&state.db);
    if let Some(path) = conn.path()
        && let Some(parent) = Path::new(path).parent()
    {
        roots.push(parent.to_path_buf());
    }
    drop(conn);
    roots
}

/// The `backups` directory next to the database.
fn backups_dir(state: &State<'_, AppState>) -> Result<PathBuf, IpcError> {
    let conn = lock_db(&state.db);
    let path = conn.path().ok_or_else(internal_error)?;
    let parent = Path::new(path)
        .parent()
        .ok_or_else(internal_error)?
        .to_path_buf();
    drop(conn);
    Ok(parent.join("backups"))
}

/// Token-based export core: the target path comes only from the Rust save dialog.
/// A raw `target_path` is not accepted from the renderer.
pub fn export_annotations_from_grant_in(
    conn: &Connection,
    grants: &Grants,
    grant: &str,
    format: &str,
    book_id: Option<&str>,
    app_data_dirs: &[PathBuf],
) -> Result<(), IpcError> {
    let target = grants
        .consume(grant, GrantKind::SaveExport)
        .ok_or_else(|| invalid_argument("Choose the export file with the save dialog."))?;
    export_annotations_to_file_in(
        conn,
        format,
        book_id,
        &target.to_string_lossy(),
        app_data_dirs,
    )
}

/// Writes the notes atomically to the file the user chose in the save dialog.
#[tauri::command]
pub async fn export_annotations_to_file(
    state: State<'_, AppState>,
    grants: State<'_, Grants>,
    book_id: Option<String>,
    format: String,
    grant: String,
) -> Result<(), IpcError> {
    // Consume the token before the DB work: the path comes only from the Rust picker.
    let target = grants
        .consume(&grant, GrantKind::SaveExport)
        .ok_or_else(|| invalid_argument("Choose the export file with the save dialog."))?;
    let roots = app_data_roots(&state);
    with_db(Arc::clone(&state.db), move |conn| {
        export_annotations_to_file_in(
            conn,
            &format,
            book_id.as_deref(),
            &target.to_string_lossy(),
            &roots,
        )
    })
    .await
}

/// Token-based import core: the source comes only from the Rust open dialog.
pub fn import_annotations_from_grant_in(
    conn: &mut Connection,
    grants: &Grants,
    grant: &str,
) -> Result<ImportReport, IpcError> {
    let source = grants
        .consume(grant, GrantKind::ImportFile)
        .ok_or_else(|| invalid_argument("Choose the import file with the open dialog."))?;
    import_annotations_from_file_in(conn, &source.to_string_lossy())
}

/// Imports the chosen JSON file and returns the report.
#[tauri::command]
pub async fn import_annotations_from_file(
    state: State<'_, AppState>,
    grants: State<'_, Grants>,
    grant: String,
) -> Result<ImportReport, IpcError> {
    let source = grants
        .consume(&grant, GrantKind::ImportFile)
        .ok_or_else(|| invalid_argument("Choose the import file with the open dialog."))?;
    with_db(Arc::clone(&state.db), move |conn| {
        import_annotations_from_file_in(conn, &source.to_string_lossy())
    })
    .await
}

/// Lists the automatic backups (daily and pre-migration); does not restore.
#[tauri::command]
pub async fn backups_list(state: State<'_, AppState>) -> Result<Vec<BackupSummary>, IpcError> {
    let dir = backups_dir(&state)?;
    tauri::async_runtime::spawn_blocking(move || backups_list_in(&dir))
        .await
        .map_err(|_| internal_error())?
}

/// Converts a restore-from-backup error to an IPC code. The message carries no path.
fn restore_error_to_ipc(error: RestoreError) -> IpcError {
    match error {
        RestoreError::NotFound => ipc_error("backup-not-found", "That backup is not available."),
        RestoreError::TooNew { .. } => ipc_error(
            "backup-too-new",
            "That backup was made by a newer BookSmith.",
        ),
        RestoreError::Invalid(_) => ipc_error("backup-invalid", "That backup cannot be restored."),
        RestoreError::TooLarge { .. } => {
            ipc_error("backup-too-large", "That backup is larger than the limit.")
        }
        RestoreError::SafetyBackup(_) => ipc_error(
            "restore-safety-failed",
            "A safety backup could not be saved, so nothing was changed.",
        ),
        RestoreError::Failed { .. } => ipc_error(
            "restore-failed",
            "The restore failed. Your library was put back as it was.",
        ),
    }
}

/// Summary for the restore confirmation dialog: counts of the backup and the current library. Read-only.
pub fn backup_restore_preview_in(
    conn: &Connection,
    backups_dir: &Path,
    name: &str,
) -> Result<RestorePreview, IpcError> {
    let inspection = inspect_backup(backups_dir, name).map_err(restore_error_to_ipc)?;
    let listed = booksmith_store::list_backup_files(backups_dir).map_err(|_| internal_error())?;
    let file = listed
        .into_iter()
        .find(|file| file.name == name)
        .ok_or_else(|| ipc_error("backup-not-found", "That backup is not available."))?;
    let count = |sql: &str| -> Result<u32, IpcError> {
        conn.query_row(sql, [], |row| row.get(0))
            .map_err(|_| internal_error())
    };
    // External paths: every book path in the backup goes through the same gate; no I/O.
    let foreign_paths: Vec<String> = backup_book_paths(backups_dir, name)
        .map_err(restore_error_to_ipc)?
        .into_iter()
        .filter(|path| !matches!(gate_path(path, PathKind::Book), PathGate::Ready(_)))
        .take(20)
        .collect();
    Ok(RestorePreview {
        name: inspection.name,
        created_at: file.created_at,
        kind: file.kind,
        schema_version: inspection.schema_version,
        books: inspection.books,
        annotations: inspection.annotations,
        current_books: count(
            "SELECT COUNT(*) FROM books WHERE origin = 'library' AND status <> 'removed'",
        )?,
        current_annotations: count("SELECT COUNT(*) FROM annotations WHERE deleted_at IS NULL")?,
        needs_migration: inspection.needs_migration,
        foreign_paths,
    })
}

/// Restores the chosen backup into the live database: a safety backup first, then a verified copy,
/// a migration if needed; the old state is preserved on every failure (see `booksmith_store::restore`).
pub fn backup_restore_in(
    conn: &mut Connection,
    backups_dir: &Path,
    name: &str,
) -> Result<RestoreResult, IpcError> {
    // Every `books.file_path` in the backup goes through the same gate (without doing I/O).
    let outcome = restore_from_backup_checked(conn, backups_dir, name, &|path| {
        matches!(gate_path(path, PathKind::Book), PathGate::Ready(_))
    })
    .map_err(|error| {
        // Only the backup name and error class go to the log: no path.
        crate::diagnostics::error(&format!("restore failed: {error}"));
        restore_error_to_ipc(error)
    })?;
    Ok(RestoreResult {
        restored_from: outcome.restored_from,
        safety_backup: outcome.safety_backup,
        migrated: outcome.migrated,
        schema_version: outcome.schema_version,
        books: outcome.books,
        annotations: outcome.annotations,
    })
}

/// Summary for the "Restore from this backup" confirmation dialog.
#[tauri::command]
pub async fn backup_restore_preview(
    state: State<'_, AppState>,
    name: String,
) -> Result<RestorePreview, IpcError> {
    let dir = backups_dir(&state)?;
    with_db(Arc::clone(&state.db), move |conn| {
        backup_restore_preview_in(conn, &dir, &name)
    })
    .await
}

/// Restores from a backup. The front end reloads itself on success; no restart is needed.
#[tauri::command]
pub async fn backup_restore(
    state: State<'_, AppState>,
    name: String,
) -> Result<RestoreResult, IpcError> {
    let dir = backups_dir(&state)?;
    with_db(Arc::clone(&state.db), move |conn| {
        backup_restore_in(conn, &dir, &name)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use booksmith_core::export::from_json;
    use booksmith_core::ipc::AnnotationInput;
    use booksmith_store::books::{NewBook, insert_book};
    use booksmith_store::migrate;
    use tempfile::TempDir;

    struct Fixture {
        _dir: TempDir,
        conn: Connection,
    }

    fn fixture() -> Fixture {
        let dir = tempfile::tempdir().expect("temp dir");
        let db_path = dir.path().join("booksmith.db");
        let mut conn = booksmith_store::open(&db_path).expect("open store");
        migrate(&mut conn, None).expect("migrate");
        Fixture { _dir: dir, conn }
    }

    fn seed_book(conn: &Connection, id: &str) {
        insert_book(
            conn,
            &NewBook {
                id: id.to_owned(),
                file_path: format!("C:\\books\\{id}.pdf"),
                path_key: format!("c:\\books\\{id}.pdf"),
                file_name: format!("{id}.pdf"),
                format: "pdf".to_owned(),
                file_size: 4096,
                quick_hash: format!("q:{id}"),
                title: format!("Book {id}"),
                author: None,
                sort_title: format!("BOOK {id}"),
                origin: "library".to_owned(),
                added_at: "2026-10-29T10:00:00Z".to_owned(),
                updated_at: "2026-10-29T10:00:00Z".to_owned(),
            },
        )
        .expect("seed book");
    }

    const LOCATOR: &str = r#"{"v":1,"type":"pdf","page":3,"page_size":{"w":612,"h":792},"rotation":0,"segments":[{"page":3,"rects":[{"x":0.1,"y":0.2,"w":0.3,"h":0.02}]}],"quote":"Işık","prefix":"","suffix":""}"#;

    fn input(book_id: &str) -> AnnotationInput {
        AnnotationInput {
            book_id: book_id.to_owned(),
            kind: "highlight".to_owned(),
            color: Some("yellow".to_owned()),
            quote: Some("Işık".to_owned()),
            note: Some("İlk not".to_owned()),
            locator_json: LOCATOR.to_owned(),
            anchored_hash: format!("q:{book_id}"),
        }
    }

    fn target_path(dir: &Path, name: &str) -> String {
        dir.join(name).to_string_lossy().into_owned()
    }

    #[test]
    fn export_writes_json_atomically_and_leaves_no_temp() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1");
        crate::reader::annotation_create_in(&mut fixture.conn, input("b1")).expect("annotation");
        let target = target_path(fixture._dir.path(), "notes.json");

        export_annotations_to_file_in(&fixture.conn, "json", None, &target, &[]).expect("export");

        let written = std::fs::read_to_string(&target).expect("written file");
        let doc = from_json(&written).expect("the file must be a valid export");
        assert_eq!(doc.books.len(), 1);
        assert_eq!(doc.annotations.len(), 1);
        assert_eq!(doc.annotations[0].note.as_deref(), Some("İlk not"));
        assert!(
            !fixture
                ._dir
                .path()
                .read_dir()
                .expect("dir")
                .any(|entry| entry
                    .expect("entry")
                    .file_name()
                    .to_string_lossy()
                    .starts_with(EXPORT_TMP_PREFIX)),
            "no temp file may remain"
        );
    }

    #[test]
    fn export_requires_a_save_dialog_grant() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1");
        crate::reader::annotation_create_in(&mut fixture.conn, input("b1")).expect("annotation");
        let grants = Grants::with_test_root(None);

        // No token: rejected, nothing is written.
        let error = export_annotations_from_grant_in(
            &fixture.conn,
            &grants,
            "not-a-grant",
            "json",
            None,
            &[],
        )
        .expect_err("no grant");
        assert_eq!(error.code, "invalid-argument");

        // A token produced by the Rust save dialog: the atomic write works.
        let target = fixture._dir.path().join("granted.json");
        let token = grants
            .issue(GrantKind::SaveExport, target.clone())
            .expect("grant");
        export_annotations_from_grant_in(&fixture.conn, &grants, &token, "json", None, &[])
            .expect("export");
        assert!(target.is_file());
        // Single use: the same token does not write a second time.
        assert_eq!(
            export_annotations_from_grant_in(&fixture.conn, &grants, &token, "json", None, &[])
                .expect_err("replay")
                .code,
            "invalid-argument"
        );
    }

    #[test]
    fn export_rejects_broken_targets_before_writing() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1");
        crate::reader::annotation_create_in(&mut fixture.conn, input("b1")).expect("annotation");
        let root = fixture._dir.path().to_path_buf();
        let nested = root.join("data");
        std::fs::create_dir_all(&nested).expect("nested dir");

        // The extension does not match the format.
        let error = export_annotations_to_file_in(
            &fixture.conn,
            "json",
            None,
            &target_path(&root, "notes.md"),
            &[],
        )
        .expect_err("wrong extension");
        assert_eq!(error.code, "invalid-argument");

        // A relative path.
        let error = export_annotations_to_file_in(&fixture.conn, "json", None, "notes.json", &[])
            .expect_err("relative path");
        assert_eq!(error.code, "not-absolute");

        // The target directory does not exist.
        let missing = root.join("missing").join("notes.json");
        let error = export_annotations_to_file_in(
            &fixture.conn,
            "json",
            None,
            &missing.to_string_lossy(),
            &[],
        )
        .expect_err("missing folder");
        assert_eq!(error.code, "invalid-argument");

        // Inside the app data directory is forbidden.
        let inside = nested.join("notes.json");
        let error = export_annotations_to_file_in(
            &fixture.conn,
            "json",
            None,
            &inside.to_string_lossy(),
            std::slice::from_ref(&nested),
        )
        .expect_err("app data path");
        assert_eq!(error.code, "invalid-argument");
        assert!(!inside.exists(), "rejected target must not be written");

        // A valid target still works (outside the data directory).
        let ok = root.join("notes.json");
        export_annotations_to_file_in(
            &fixture.conn,
            "json",
            None,
            &ok.to_string_lossy(),
            &[nested],
        )
        .expect("outside the data root");
        assert!(ok.is_file());
    }

    #[test]
    fn failed_rename_cleans_up_the_temp_file() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1");
        crate::reader::annotation_create_in(&mut fixture.conn, input("b1")).expect("annotation");
        // A NUL in the file name cannot be written: the temp file is created, the rename fails.
        let target = format!("{}\\bad\0name.json", fixture._dir.path().to_string_lossy());

        let error = export_annotations_to_file_in(&fixture.conn, "json", None, &target, &[])
            .expect_err("rename must fail");

        assert_eq!(error.code, "io-error");
        assert!(
            !fixture
                ._dir
                .path()
                .read_dir()
                .expect("dir")
                .any(|entry| entry
                    .expect("entry")
                    .file_name()
                    .to_string_lossy()
                    .starts_with(EXPORT_TMP_PREFIX)),
            "the failed export must remove its temp file"
        );
    }

    #[test]
    fn json_export_import_round_trip_keeps_the_records() {
        let mut source = fixture();
        seed_book(&source.conn, "b1");
        let created =
            crate::reader::annotation_create_in(&mut source.conn, input("b1")).expect("annotation");
        crate::reader::progress_save_in(
            &mut source.conn,
            "b1",
            r#"{"v":1,"type":"pdf","page":5}"#,
            "q:b1",
            0.5,
            Some("5".to_owned()),
        )
        .expect("progress");
        let target = target_path(source._dir.path(), "notes.json");
        export_annotations_to_file_in(&source.conn, "json", None, &target, &[]).expect("export");

        let mut destination = fixture();
        seed_book(&destination.conn, "b1");
        let report =
            import_annotations_from_file_in(&mut destination.conn, &target).expect("import");
        assert_eq!(report.annotations_added, 1);
        assert_eq!(report.progress_updated, 1);

        let imported = crate::reader::annotation_list_in(&destination.conn, "b1").expect("list");
        assert_eq!(imported.len(), 1);
        assert_eq!(imported[0].id, created.id);
        assert_eq!(imported[0].note.as_deref(), Some("İlk not"));
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&imported[0].locator_json).expect("locator"),
            serde_json::from_str::<serde_json::Value>(LOCATOR).expect("expected locator")
        );
        let progress = crate::reader::progress_get_in(&destination.conn, "b1")
            .expect("progress")
            .expect("row");
        assert_eq!(progress.percent, 0.5);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&progress.locator_json).expect("locator"),
            serde_json::json!({"v": 1, "type": "pdf", "page": 5})
        );
    }

    #[test]
    fn import_rejects_oversized_and_broken_files_without_writing() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1");
        let oversized = fixture._dir.path().join("large.json");
        let file = std::fs::File::create(&oversized).expect("create");
        file.set_len(MAX_IMPORT_BYTES + 1).expect("set len");
        drop(file);

        let error =
            import_annotations_from_file_in(&mut fixture.conn, &oversized.to_string_lossy())
                .expect_err("too large");
        assert_eq!(error.code, "invalid-import");

        let broken = fixture._dir.path().join("broken.json");
        std::fs::write(&broken, b"not json").expect("write");
        let error = import_annotations_from_file_in(&mut fixture.conn, &broken.to_string_lossy())
            .expect_err("broken");
        assert_eq!(error.code, "invalid-import");
        assert!(
            crate::reader::annotation_list_in(&fixture.conn, "b1")
                .expect("list")
                .is_empty(),
            "rejected imports must not write"
        );
    }

    #[test]
    fn markdown_export_requires_a_book_and_writes_the_note() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1");
        crate::reader::annotation_create_in(&mut fixture.conn, input("b1")).expect("annotation");
        let target = target_path(fixture._dir.path(), "notes.md");

        let error = export_annotations_to_file_in(&fixture.conn, "markdown", None, &target, &[])
            .expect_err("markdown needs a book");
        assert_eq!(error.code, "invalid-argument");
        assert!(!Path::new(&target).exists());

        export_annotations_to_file_in(&fixture.conn, "markdown", Some("b1"), &target, &[])
            .expect("markdown");
        let markdown = std::fs::read_to_string(&target).expect("read");
        assert!(markdown.contains("İlk not"));
        assert!(markdown.contains("Işık"));
    }

    #[test]
    fn backups_list_returns_metadata_without_paths() {
        let dir = tempfile::tempdir().expect("temp dir");
        std::fs::write(
            dir.path().join("booksmith-20261105-101530.db"),
            b"daily-backup",
        )
        .expect("daily");
        std::fs::write(
            dir.path()
                .join("booksmith-premigrate-v2-20261106-091500.db"),
            b"migration-backup",
        )
        .expect("premigrate");
        std::fs::write(dir.path().join("notes.db"), b"foreign").expect("foreign");
        std::fs::write(dir.path().join("booksmith-20261107-101530.db.tmp"), b"half").expect("temp");

        let list = backups_list_in(dir.path()).expect("list");
        assert_eq!(list.len(), 2, "only daily and premigrate backups: {list:?}");
        assert_eq!(list[0].name, "booksmith-premigrate-v2-20261106-091500.db");
        assert_eq!(list[0].kind, "premigrate");
        assert_eq!(list[0].size_bytes, b"migration-backup".len() as u64);
        assert_eq!(list[0].created_at, "2026-11-06T09:15:00");
        assert_eq!(list[1].name, "booksmith-20261105-101530.db");
        assert_eq!(list[1].kind, "daily");
        assert_eq!(list[1].created_at, "2026-11-05T10:15:30");

        let json = serde_json::to_string(&list).expect("json");
        assert!(
            !json.contains(dir.path().to_string_lossy().as_ref()),
            "the backups list must not leak a full path: {json}"
        );
        assert!(!json.contains("\\\\"), "no path separators: {json}");
    }

    #[test]
    fn backups_list_of_a_missing_directory_is_empty() {
        let dir = tempfile::tempdir().expect("temp dir");
        let missing = dir.path().join("never-created");
        assert!(backups_list_in(&missing).expect("list").is_empty());
    }

    fn counts(conn: &Connection) -> (i64, i64, i64) {
        let one = |sql: &str| -> i64 { conn.query_row(sql, [], |row| row.get(0)).expect("count") };
        (
            one("SELECT COUNT(*) FROM books"),
            one("SELECT COUNT(*) FROM annotations WHERE deleted_at IS NULL"),
            one("SELECT COUNT(*) FROM reading_progress"),
        )
    }

    #[test]
    fn restore_round_trip_gives_back_the_same_notes_and_progress_with_a_safety_backup() {
        let mut fixture = fixture();
        let backups = fixture._dir.path().join("backups");
        seed_book(&fixture.conn, "b1");
        crate::reader::annotation_create_in(&mut fixture.conn, input("b1")).expect("annotation");
        crate::reader::progress_save_in(
            &mut fixture.conn,
            "b1",
            r#"{"v":1,"type":"pdf","page":3}"#,
            "q:b1",
            0.4,
            Some("3".to_owned()),
        )
        .expect("progress");
        let before = counts(&fixture.conn);
        assert_eq!(before.1, 1);
        let backup = booksmith_store::backup_on_start(&fixture.conn, &backups, 10)
            .expect("backup")
            .expect("a new daily backup");
        let name = backup
            .file_name()
            .and_then(|name| name.to_str())
            .expect("name")
            .to_owned();

        // Corrupt the data.
        fixture
            .conn
            .execute("DELETE FROM annotations", [])
            .expect("damage notes");
        fixture
            .conn
            .execute("DELETE FROM reading_progress", [])
            .expect("damage progress");
        assert_ne!(counts(&fixture.conn), before);

        let preview = backup_restore_preview_in(&fixture.conn, &backups, &name).expect("preview");
        assert_eq!((preview.books, preview.annotations), (1, 1));
        assert_eq!(
            preview.current_annotations, 0,
            "the dialog shows both states"
        );
        assert_eq!(preview.kind, "daily");
        assert!(!preview.needs_migration);
        assert_eq!(counts(&fixture.conn).1, 0, "a preview changes nothing");

        let result = backup_restore_in(&mut fixture.conn, &backups, &name).expect("restore");

        assert_eq!(counts(&fixture.conn), before, "same notes, same progress");
        assert_eq!(result.restored_from, name);
        assert!(result.safety_backup.starts_with("booksmith-prerestore-"));
        let listed = backups_list_in(&backups).expect("list");
        assert!(
            listed
                .iter()
                .any(|file| file.name == result.safety_backup && file.kind == "prerestore"),
            "the safety backup is listed so the restore can be undone: {listed:?}"
        );
        let json = serde_json::to_string(&result).expect("json");
        assert!(
            !json.contains(fixture._dir.path().to_string_lossy().as_ref()),
            "no path in the result: {json}"
        );
    }

    #[test]
    fn restore_errors_map_to_stable_codes_and_change_nothing() {
        let mut fixture = fixture();
        let backups = fixture._dir.path().join("backups");
        seed_book(&fixture.conn, "b1");
        let backup = booksmith_store::backup_on_start(&fixture.conn, &backups, 10)
            .expect("backup")
            .expect("created");
        let name = backup
            .file_name()
            .and_then(|name| name.to_str())
            .expect("name")
            .to_owned();
        let before = counts(&fixture.conn);

        for bad in ["yok.db", "..\\x.db", "booksmith-20200101-000000.db"] {
            let error = backup_restore_in(&mut fixture.conn, &backups, bad).expect_err(bad);
            assert_eq!(error.code, "backup-not-found", "{bad}");
        }
        std::fs::write(
            backups.join("booksmith-20200101-000000.db"),
            vec![0xCD; 4096],
        )
        .expect("garbage");
        assert_eq!(
            backup_restore_in(&mut fixture.conn, &backups, "booksmith-20200101-000000.db")
                .expect_err("garbage")
                .code,
            "backup-invalid"
        );
        {
            let newer = Connection::open(&backup).expect("open backup");
            newer
                .pragma_update(None, "user_version", 999)
                .expect("bump");
        }
        assert_eq!(
            backup_restore_in(&mut fixture.conn, &backups, &name)
                .expect_err("newer")
                .code,
            "backup-too-new"
        );
        assert_eq!(counts(&fixture.conn), before);
    }
}
