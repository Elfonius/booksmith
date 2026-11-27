//! Notebook: derived pages, journal, "Similar marks" and an optional Markdown mirror.
//!
//! Pages are **not stored**; `booksmith-store::{digest, echo}` produce them with a query on every call (the single source
//! of truth is `annotations`). No network, no model.
//!
//! ## Markdown mirror
//!
//! Off by default in Settings (the `notebook.mirror` setting). When on, all marks are written as one `.md` per book
//! under `%APPDATA%\BookSmith\Defter\` (no new export permission needed: it is the data directory).
//! The content is the same as the export Markdown (`booksmith_core::export::to_markdown`); only bookmarks
//! are dropped and the for-later note is added to the front matter. Writing:
//!
//! - in the background and **debounced**: a thread looks at the fingerprint every 2 s; it writes if the change is the same
//!   across two consecutive looks (~2-4 s), so the file is not rewritten while notes are typed in succession;
//! - **atomic** per file (temp file in the same directory + `fsync` + `rename`); nothing is touched if the content is the same;
//! - **errors are not silent:** the state and a short error (free of personal paths) go to the settings row via `notebook_mirror_status`;
//!   after an error it retries every 30 s;
//! - the mirror writes only **active** notes: the text of a deleted note disappears from the file on the next write; the file
//!   of a book with no marks left is removed. Only files carrying this app's stamp (`source: booksmith-defter`)
//!   are written/removed; files the user put in the same folder are not touched;
//! - **files are not deleted when it is turned off** (they are the user's copy); the UI says so.

use std::collections::{BTreeMap, BTreeSet};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use booksmith_core::export::{
    EXPORT_SCHEMA, EXPORT_VERSION, ExportAnnotation, ExportBook, ExportDoc, to_markdown,
};
use booksmith_core::fold::fold;
use booksmith_core::ipc::{
    IpcError, NotebookBookPage, NotebookBookRow, NotebookEcho, NotebookJournalDay,
    NotebookMirrorStatus,
};
use booksmith_store::StoreError;
use booksmith_store::annotations::list_annotations;
use booksmith_store::books::book_by_id;
use booksmith_store::digest;
use booksmith_store::echo::{self, EchoSource};
use booksmith_store::settings::{setting_get, setting_set};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;

use crate::library::{AppState, lock_db, make_ipc_error, valid_book_id, with_db};

/// Key of the setting that turns the mirror on/off (JSON `true`/`false`; off if absent).
pub const MIRROR_SETTING: &str = "notebook.mirror";
/// Folder name of the mirror under the data directory.
pub const MIRROR_DIR: &str = "Defter";
/// Folder name shown in the UI (no full path).
const MIRROR_DISPLAY: &str = "BookSmith/Defter";
/// Front matter line showing the file belongs to this app.
const MIRROR_MARKER: &str = "source: booksmith-defter";
const TMP_PREFIX: &str = ".bs-tmp-";
const MAX_SLUG_CHARS: usize = 40;
const TICK: Duration = Duration::from_secs(2);
const RETRY_AFTER_ERROR: Duration = Duration::from_secs(30);
/// Upper bound (characters) on the text being written for "Similar marks".
const MAX_ECHO_TEXT_CHARS: usize = 4000;
/// Id length limit (the same class as `valid_book_id`; the note id has the same shape).
const MAX_ID_BYTES: usize = 128;

fn invalid(message: &str) -> IpcError {
    make_ipc_error("invalid-argument", message)
}

fn internal() -> IpcError {
    make_ipc_error("internal", "The library is unavailable.")
}

fn map_store(error: StoreError) -> IpcError {
    match error {
        StoreError::NotFound(_) => make_ipc_error("not-found", "The item is not available."),
        StoreError::Conflict(_) => invalid("The request is not valid."),
        _ => internal(),
    }
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_ID_BYTES
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

// ---------------------------------------------------------------- derived pages

/// Pure core of `notebook_book_pages`.
pub fn notebook_book_pages_in(conn: &Connection) -> Result<Vec<NotebookBookRow>, IpcError> {
    digest::book_pages(conn).map_err(map_store)
}

/// Pure core of `notebook_book_page`: an unknown/removed book gives `not-found`.
pub fn notebook_book_page_in(
    conn: &Connection,
    book_id: &str,
) -> Result<NotebookBookPage, IpcError> {
    if !valid_book_id(book_id) {
        return Err(invalid("The book id is not valid."));
    }
    digest::book_page(conn, book_id).map_err(map_store)
}

/// Pure core of `notebook_journal`: UTC offset in minutes for the local day (+-14 hours), day count 1..=400.
pub fn notebook_journal_in(
    conn: &Connection,
    utc_offset_minutes: i32,
    days: u32,
) -> Result<Vec<NotebookJournalDay>, IpcError> {
    if !(-840..=840).contains(&utc_offset_minutes) {
        return Err(invalid("The UTC offset is not valid."));
    }
    digest::journal(conn, utc_offset_minutes, days).map_err(map_store)
}

/// Pure core of `notebook_echoes`. If `annotation_id` is given, from the saved mark; otherwise with `book_id` + `text`
/// (a note being written). Below the threshold an empty list is returned; this is not an error.
pub fn notebook_echoes_in(
    conn: &Connection,
    annotation_id: Option<&str>,
    book_id: Option<&str>,
    text: Option<&str>,
) -> Result<Vec<NotebookEcho>, IpcError> {
    match (annotation_id, book_id, text) {
        (Some(id), _, _) => {
            if !valid_id(id) {
                return Err(invalid("The annotation id is not valid."));
            }
            echo::annotation_echoes(conn, &EchoSource::Annotation(id)).map_err(map_store)
        }
        (None, Some(book_id), Some(text)) => {
            if !valid_book_id(book_id) {
                return Err(invalid("The book id is not valid."));
            }
            if text.chars().count() > MAX_ECHO_TEXT_CHARS {
                return Err(invalid("The text is too long."));
            }
            echo::annotation_echoes(conn, &EchoSource::Text { book_id, text }).map_err(map_store)
        }
        _ => Err(invalid(
            "An annotation id or a book id with text is required.",
        )),
    }
}

/// Pure core of `notebook_echo_dismiss`: the "unrelated" mark (a personal preference).
pub fn notebook_echo_dismiss_in(
    conn: &Connection,
    source_id: Option<&str>,
    target_id: &str,
) -> Result<(), IpcError> {
    if !valid_id(target_id) || source_id.is_some_and(|id| !valid_id(id)) {
        return Err(invalid("The annotation id is not valid."));
    }
    echo::dismiss(
        conn,
        source_id,
        target_id,
        &booksmith_import::utc_now_rfc3339(),
    )
    .map_err(map_store)
}

// ---------------------------------------------------------------- Markdown mirror

/// The single file to write.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MirrorFile {
    pub name: String,
    pub content: String,
}

/// In-memory state of the mirror (the setting is in the DB; here only the working state).
#[derive(Clone, Default)]
pub struct MirrorState {
    inner: Arc<Mutex<MirrorInner>>,
}

/// Cheap fingerprint for a single book (to produce only the changed books).
#[derive(Debug, Clone, PartialEq, Eq)]
struct BookFingerprint {
    title: String,
    fingerprint: String,
}

/// Last book record successfully written to disk.
#[derive(Debug, Clone, PartialEq, Eq)]
struct CachedBook {
    fingerprint: String,
    file_name: String,
}

#[derive(Default)]
struct MirrorInner {
    phase: Phase,
    last_ok_at: Option<String>,
    last_error: Option<String>,
    /// Last overall fingerprint successfully written (fast exit if there is no change).
    written_fp: Option<String>,
    /// Cache of the last successfully written per-book fingerprint and file name.
    written_books: BTreeMap<String, CachedBook>,
    /// Fingerprint seen at the last look (not yet written): debounce.
    pending_fp: Option<String>,
    retry_after: Option<Instant>,
    /// The setting was just turned on: write without waiting for the debounce.
    force: bool,
    /// Number of books produced in the last round and the apply report (test/measurement).
    last_rendered: u32,
    last_report: MirrorReport,
}

#[derive(Default, Clone, Copy, PartialEq, Eq)]
enum Phase {
    #[default]
    Idle,
    Writing,
    Error,
}

impl MirrorState {
    fn lock(&self) -> std::sync::MutexGuard<'_, MirrorInner> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Summary of the last write round, `(books_produced, disk_report)` (for tests and measurement).
    #[cfg(test)]
    pub(crate) fn last_run_stats(&self) -> (u32, MirrorReport) {
        let inner = self.lock();
        (inner.last_rendered, inner.last_report)
    }

    fn status(&self, enabled: bool, files: u32) -> NotebookMirrorStatus {
        let inner = self.lock();
        let state = if !enabled {
            "off"
        } else {
            match inner.phase {
                Phase::Idle => "idle",
                Phase::Writing => "writing",
                Phase::Error => "error",
            }
        };
        NotebookMirrorStatus {
            enabled,
            state: state.to_owned(),
            folder: MIRROR_DISPLAY.to_owned(),
            files,
            last_ok_at: inner.last_ok_at.clone(),
            last_error: if enabled {
                inner.last_error.clone()
            } else {
                None
            },
        }
    }
}

/// The mirror's folder: `Defter` next to the database (inside the data directory; nothing is written elsewhere).
pub fn mirror_dir(conn: &Connection) -> Result<PathBuf, IpcError> {
    let path = conn.path().ok_or_else(internal)?;
    let parent = Path::new(path).parent().ok_or_else(internal)?;
    Ok(parent.join(MIRROR_DIR))
}

/// Is the mirror on? Off if the setting is absent or not `true`.
pub fn mirror_enabled(conn: &Connection) -> bool {
    setting_get(conn, MIRROR_SETTING)
        .ok()
        .flatten()
        .is_some_and(|setting| setting.value_json.trim() == "true")
}

/// Cheap fingerprint that catches changes: active mark count and the latest update/deletion stamps,
/// the for-later notes, book updates and the removed-book count.
pub fn mirror_fingerprint(conn: &Connection) -> Result<String, IpcError> {
    let marks: (i64, String, String) = conn
        .query_row(
            "SELECT COUNT(*) FILTER (WHERE deleted_at IS NULL),
                    COALESCE(MAX(updated_at), ''), COALESCE(MAX(deleted_at), '')
               FROM annotations",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(|_| internal())?;
    let next: (i64, String) = conn
        .query_row(
            "SELECT COUNT(*) FILTER (WHERE next_note IS NOT NULL AND next_note <> ''),
                    COALESCE(MAX(next_note_at), '')
               FROM reading_progress",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|_| internal())?;
    let books: (i64, String, i64) = conn
        .query_row(
            "SELECT COUNT(*), COALESCE(MAX(updated_at), ''),
                    COUNT(*) FILTER (WHERE status = 'removed')
               FROM books",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(|_| internal())?;
    Ok(format!("{marks:?}|{next:?}|{books:?}"))
}

/// File name: from the book title with `fold()` + ASCII reduction + truncation + the last 8 characters of the id.
/// Safe on Windows: only `a-z0-9-`, a fixed `.md` extension, cannot be a reserved name (the id suffix exists).
pub fn mirror_file_name(title: &str, book_id: &str) -> String {
    let folded = fold(title);
    let mut slug = String::new();
    let mut last_dash = true;
    for ch in folded.chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch);
            last_dash = false;
        } else if !last_dash {
            slug.push('-');
            last_dash = true;
        }
    }
    let mut slug: String = slug
        .trim_matches('-')
        .chars()
        .take(MAX_SLUG_CHARS)
        .collect();
    slug = slug.trim_end_matches('-').to_owned();
    if slug.is_empty() {
        slug = "kitap".to_owned();
    }
    let tail: Vec<char> = book_id
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .collect();
    let id: String = tail[tail.len().saturating_sub(8)..].iter().collect();
    format!("{slug}-{}.md", id.to_ascii_lowercase())
}

/// YAML double-quoted value: a JSON string is a valid YAML 1.2 double-quoted scalar (control characters
/// are escaped; there is no line break).
fn yaml_quoted(text: &str) -> String {
    serde_json::to_string(text).unwrap_or_else(|_| "\"\"".to_owned())
}

/// Produces the fingerprint in a single query for every book that will enter the mirror (only active library books;
/// those with at least one active non-bookmark mark or a for-later note).
fn book_fingerprints(conn: &Connection) -> Result<BTreeMap<String, BookFingerprint>, IpcError> {
    let mut stmt = conn
        .prepare(
            "SELECT b.id,
                    b.title,
                    COALESCE(b.author, ''),
                    b.format,
                    b.quick_hash,
                    COALESCE(b.content_hash, ''),
                    b.updated_at,
                    COALESCE(a.cnt, 0),
                    COALESCE(a.max_upd, ''),
                    COALESCE(a.max_id, ''),
                    COALESCE(a.bytes, 0),
                    COALESCE(p.next_note, ''),
                    COALESCE(p.next_note_at, '')
               FROM books b
               LEFT JOIN (
                   SELECT book_id,
                          COUNT(*) AS cnt,
                          MAX(updated_at) AS max_upd,
                          MAX(id) AS max_id,
                          SUM(
                              LENGTH(COALESCE(quote, ''))
                              + LENGTH(COALESCE(note, ''))
                              + LENGTH(locator_json)
                              + LENGTH(kind)
                              + LENGTH(COALESCE(color, ''))
                              + LENGTH(COALESCE(style, ''))
                          ) AS bytes
                     FROM annotations
                    WHERE deleted_at IS NULL AND kind <> 'bookmark'
                    GROUP BY book_id
               ) a ON a.book_id = b.id
               LEFT JOIN reading_progress p ON p.book_id = b.id
              WHERE b.origin = 'library' AND b.status <> 'removed'
                AND (COALESCE(a.cnt, 0) > 0 OR (p.next_note IS NOT NULL AND p.next_note <> ''))
              ORDER BY b.id",
        )
        .map_err(|_| internal())?;
    let rows = stmt
        .query_map([], |row| {
            let id: String = row.get(0)?;
            let title: String = row.get(1)?;
            let author: String = row.get(2)?;
            let format: String = row.get(3)?;
            let quick_hash: String = row.get(4)?;
            let content_hash: String = row.get(5)?;
            let book_updated: String = row.get(6)?;
            let cnt: i64 = row.get(7)?;
            let max_upd: String = row.get(8)?;
            let max_id: String = row.get(9)?;
            let bytes: i64 = row.get(10)?;
            let next_note: String = row.get(11)?;
            let next_note_at: String = row.get(12)?;
            let fingerprint = format!(
                "{title}\x1f{author}\x1f{format}\x1f{quick_hash}\x1f{content_hash}\x1f{book_updated}\x1f{cnt}\x1f{max_upd}\x1f{max_id}\x1f{bytes}\x1f{next_note}\x1f{next_note_at}"
            );
            Ok((id, BookFingerprint { title, fingerprint }))
        })
        .map_err(|_| internal())?;
    let mut out = BTreeMap::new();
    for row in rows {
        let (id, fp) = row.map_err(|_| internal())?;
        out.insert(id, fp);
    }
    Ok(out)
}

/// Computes a stable, collision-free `.md` file name for each book.
fn assign_file_names(entries: &BTreeMap<String, BookFingerprint>) -> BTreeMap<String, String> {
    let mut names = BTreeMap::new();
    let mut used: BTreeSet<String> = BTreeSet::new();
    for (book_id, entry) in entries {
        let mut name = mirror_file_name(&entry.title, book_id);
        // Very unlikely: the same name (8-character id suffix); on collision, disambiguate with the full id.
        if !used.insert(name.clone()) {
            let alnum: String = book_id
                .chars()
                .filter(char::is_ascii_alphanumeric)
                .collect();
            name = format!(
                "{}-{}.md",
                name.trim_end_matches(".md"),
                alnum.to_ascii_lowercase()
            );
            used.insert(name.clone());
        }
        names.insert(book_id.clone(), name);
    }
    names
}

/// Produces the Markdown file of a single book (reads only that book's rows; no I/O).
fn render_book_mirror(
    conn: &Connection,
    book_id: &str,
    name: String,
) -> Result<Option<MirrorFile>, IpcError> {
    let Some(book) = book_by_id(conn, book_id).map_err(map_store)? else {
        return Ok(None);
    };
    let mut annotations = list_annotations(conn, book_id).map_err(map_store)?;
    annotations.retain(|note| note.kind != "bookmark" && note.deleted_at.is_none());

    let progress_note: Option<(Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT next_note, next_note_at FROM reading_progress WHERE book_id = ?1",
            params![book_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|_| internal())?;
    let (next_note, next_note_at) = match progress_note {
        Some((note, at)) => (note.filter(|text| !text.trim().is_empty()), at),
        None => (None, None),
    };

    // A stamp so the same bytes come out as long as the content is unchanged: this book's latest mark/for-later note time.
    let stamp = annotations
        .iter()
        .map(|note| note.updated_at.as_str())
        .max()
        .or(next_note_at.as_deref())
        .unwrap_or("")
        .to_owned();

    let mut export_annotations = Vec::with_capacity(annotations.len());
    for row in annotations {
        let locator: Value = serde_json::from_str(&row.locator_json).map_err(|_| internal())?;
        if !locator.is_object() {
            return Err(internal());
        }
        export_annotations.push(ExportAnnotation {
            id: row.id,
            book_id: row.book_id,
            kind: row.kind,
            locator,
            anchored_hash: row.anchored_hash,
            quote: row.quote,
            note: row.note,
            color: row.color,
            style: row.style,
            tags: Vec::new(),
            anchor_state: row.anchor_state,
            created_at: row.created_at,
            updated_at: row.updated_at,
            deleted_at: row.deleted_at,
        });
    }

    let doc = ExportDoc {
        schema: EXPORT_SCHEMA.to_owned(),
        version: EXPORT_VERSION,
        exported_at: stamp,
        app_version: env!("CARGO_PKG_VERSION").to_owned(),
        books: vec![ExportBook {
            id: book.id,
            content_hash: book.content_hash,
            quick_hash: book.quick_hash,
            file_name: book.file_name,
            file_size: book.file_size,
            format: book.format,
            title: book.title,
            author: book.author,
            series: book.series,
            volume: book.volume,
        }],
        progress: Vec::new(),
        annotations: export_annotations,
    };

    let Ok(markdown) = to_markdown(&doc, book_id) else {
        return Ok(None);
    };
    let mut extra = String::from(MIRROR_MARKER);
    extra.push('\n');
    if let Some(note) = next_note {
        extra.push_str(&format!("next_note: {}\n", yaml_quoted(&note)));
    }
    // The closing `---` is the first line of the front matter with a blank line (YAML values carry no line break).
    let content = markdown.replacen("---\n\n", &format!("{extra}---\n\n"), 1);
    Ok(Some(MirrorFile { name, content }))
}

/// Produces all book files (reads only the DB; no I/O). Bookmarks and deleted notes are left out; a book with no marks and
/// no for-later note has no file. The order is stable.
pub fn mirror_render_in(conn: &Connection) -> Result<Vec<MirrorFile>, IpcError> {
    let entries = book_fingerprints(conn)?;
    if entries.is_empty() {
        return Ok(Vec::new());
    }
    let names = assign_file_names(&entries);
    let mut files: Vec<MirrorFile> = Vec::with_capacity(entries.len());
    for (book_id, name) in names {
        if let Some(file) = render_book_mirror(conn, &book_id, name)? {
            files.push(file);
        }
    }
    files.sort_by(|left, right| left.name.cmp(&right.name));
    Ok(files)
}

fn is_ours(path: &Path) -> bool {
    let Ok(mut file) = std::fs::File::open(path) else {
        return false;
    };
    let mut head = [0_u8; 2048];
    let read = std::io::Read::read(&mut file, &mut head).unwrap_or(0);
    String::from_utf8_lossy(&head[..read])
        .lines()
        .any(|line| line.trim_end() == MIRROR_MARKER)
}

fn write_atomic(dir: &Path, name: &str, content: &str) -> std::io::Result<()> {
    let target = dir.join(name);
    // To avoid writing to a pre-planted symlink/hardlink: a random name +
    // `create_new`. An existing path (including a link) is not opened; on collision a new name is tried.
    let mut attempt = 0;
    let (tmp, mut file) = loop {
        let candidate = dir.join(format!(
            "{TMP_PREFIX}{name}.{}.tmp",
            Uuid::new_v4().simple()
        ));
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(file) => break (candidate, file),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists && attempt < 3 => {
                attempt += 1;
            }
            Err(error) => return Err(error),
        }
    };
    let result = (|| {
        file.write_all(content.as_bytes())?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&tmp, &target)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result
}

/// Result: how many files were written/removed and how many app files are in the folder.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct MirrorReport {
    pub written: u32,
    pub removed: u32,
    pub files: u32,
}

/// Applies the files to the folder: writes a new/changed file atomically, removes the file of a book that is gone
/// (carrying the app stamp). A file with the same content is not touched. The folder is created if missing.
pub fn mirror_apply(dir: &Path, files: &[MirrorFile]) -> std::io::Result<MirrorReport> {
    let wanted: BTreeSet<String> = files.iter().map(|file| file.name.clone()).collect();
    mirror_apply_incremental(dir, files, &wanted)
}

/// Incremental apply: only the changed/new files in the `dirty` list are read and written atomically;
/// neither reads nor writes are done on the files of unchanged books. App-stamped
/// files outside `wanted` are removed.
fn mirror_apply_incremental(
    dir: &Path,
    dirty: &[MirrorFile],
    wanted: &BTreeSet<String>,
) -> std::io::Result<MirrorReport> {
    std::fs::create_dir_all(dir)?;
    // Half-finished temp files (crash leftovers) are cleaned up.
    let mut existing: BTreeMap<String, PathBuf> = BTreeMap::new();
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with(TMP_PREFIX) {
            let _ = std::fs::remove_file(entry.path());
        } else if name.ends_with(".md") {
            existing.insert(name, entry.path());
        }
    }
    let mut report = MirrorReport::default();
    for file in dirty {
        let same = existing.get(&file.name).is_some_and(|path| {
            std::fs::read_to_string(path).is_ok_and(|text| text == file.content)
        });
        if same {
            continue;
        }
        // If the user's own file has the same name (no stamp), it is not overwritten.
        if let Some(path) = existing.get(&file.name)
            && !is_ours(path)
        {
            return Err(std::io::Error::other(
                "a file with the same name is not ours",
            ));
        }
        write_atomic(dir, &file.name, &file.content)?;
        report.written += 1;
    }
    for (name, path) in &existing {
        if !wanted.contains(name.as_str()) && is_ours(path) {
            std::fs::remove_file(path)?;
            report.removed += 1;
        }
    }
    report.files = u32::try_from(wanted.len()).unwrap_or(u32::MAX);
    Ok(report)
}

/// Number of app files in the folder (for the status line); 0 if the folder does not exist.
pub fn mirror_file_count(dir: &Path) -> u32 {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    let count = entries
        .filter_map(Result::ok)
        .filter(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            name.ends_with(".md") && !name.starts_with(TMP_PREFIX) && is_ours(&entry.path())
        })
        .count();
    u32::try_from(count).unwrap_or(u32::MAX)
}

/// A single round of the worker thread (testable): if the setting is on and the fingerprint stayed unchanged
/// across two consecutive rounds, it produces and writes only the changed books. Returns: whether a write was attempted this round.
pub fn mirror_tick(db: &Mutex<Connection>, state: &MirrorState, now: Instant) -> bool {
    // 1) Short lock: the setting, the overall fingerprint, the per-book fingerprint diff and only the changed books.
    let (dir, fingerprint, dirty_files, wanted_names, next_cache) = {
        let conn = lock_db(db);
        if !mirror_enabled(&conn) {
            let mut inner = state.lock();
            inner.pending_fp = None;
            inner.written_fp = None;
            inner.written_books.clear();
            inner.force = false;
            return false;
        }
        let Ok(fingerprint) = mirror_fingerprint(&conn) else {
            return false;
        };
        let prev_books = {
            let mut inner = state.lock();
            if inner.written_fp.as_deref() == Some(fingerprint.as_str()) {
                inner.pending_fp = None;
                return false;
            }
            if inner.retry_after.is_some_and(|at| now < at) {
                return false;
            }
            // A retry after an error (time elapsed) does not wait for the debounce.
            let retrying = inner.retry_after.is_some();
            if !inner.force
                && !retrying
                && inner.pending_fp.as_deref() != Some(fingerprint.as_str())
            {
                inner.pending_fp = Some(fingerprint);
                return false;
            }
            inner.phase = Phase::Writing;
            inner.written_books.clone()
        };
        let prepared = (|| -> Result<_, IpcError> {
            let dir = mirror_dir(&conn)?;
            let current = book_fingerprints(&conn)?;
            let names = assign_file_names(&current);
            let mut dirty = Vec::new();
            let mut wanted = BTreeSet::new();
            let mut next_cache = BTreeMap::new();
            for (book_id, entry) in current {
                let Some(file_name) = names.get(&book_id).cloned() else {
                    continue;
                };
                wanted.insert(file_name.clone());
                let cached = CachedBook {
                    fingerprint: entry.fingerprint,
                    file_name: file_name.clone(),
                };
                let unchanged = prev_books.get(&book_id) == Some(&cached);
                if !unchanged && let Some(file) = render_book_mirror(&conn, &book_id, file_name)? {
                    dirty.push(file);
                }
                next_cache.insert(book_id, cached);
            }
            Ok((dir, dirty, wanted, next_cache))
        })();
        match prepared {
            Ok((dir, dirty, wanted, next_cache)) => (dir, fingerprint, dirty, wanted, next_cache),
            Err(_) => {
                let mut inner = state.lock();
                inner.phase = Phase::Error;
                inner.last_error = Some("The Notebook files could not be prepared.".to_owned());
                inner.retry_after = Some(now + RETRY_AFTER_ERROR);
                return true;
            }
        }
    };
    let rendered_count = u32::try_from(dirty_files.len()).unwrap_or(u32::MAX);
    // 2) Lock-free: file I/O (only changed files are written; removed ones are deleted).
    let outcome = mirror_apply_incremental(&dir, &dirty_files, &wanted_names);
    let mut inner = state.lock();
    inner.force = false;
    inner.pending_fp = None;
    match outcome {
        Ok(report) => {
            inner.phase = Phase::Idle;
            inner.last_error = None;
            inner.last_ok_at = Some(booksmith_import::utc_now_rfc3339());
            inner.written_fp = Some(fingerprint);
            inner.written_books = next_cache;
            inner.retry_after = None;
            inner.last_rendered = rendered_count;
            inner.last_report = report;
        }
        Err(_) => {
            inner.phase = Phase::Error;
            inner.last_error = Some("The Notebook folder could not be written.".to_owned());
            inner.retry_after = Some(now + RETRY_AFTER_ERROR);
        }
    }
    true
}

/// Starts the background worker (once at app startup). When the window closes it dies with the process;
/// since an interrupted write is atomic, the file is not corrupted.
pub fn spawn_mirror_worker(app: AppHandle) {
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(TICK);
            let (Some(app_state), Some(mirror)) =
                (app.try_state::<AppState>(), app.try_state::<MirrorState>())
            else {
                continue;
            };
            let db: Arc<Mutex<Connection>> = Arc::clone(&app_state.db);
            mirror_tick(&db, &mirror, Instant::now());
        }
    });
}

/// Pure core of `notebook_mirror_status`.
pub fn mirror_status_in(
    conn: &Connection,
    state: &MirrorState,
) -> Result<NotebookMirrorStatus, IpcError> {
    let enabled = mirror_enabled(conn);
    let files = mirror_dir(conn)
        .map(|dir| mirror_file_count(&dir))
        .unwrap_or(0);
    Ok(state.status(enabled, files))
}

/// Pure core of `notebook_mirror_set`: writes the setting; if turned on, triggers a write without waiting for the debounce.
/// If turned off, the files are not touched (the `files` count stays in the state; the UI tells the user).
pub fn mirror_set_in(
    conn: &Connection,
    state: &MirrorState,
    enabled: bool,
) -> Result<NotebookMirrorStatus, IpcError> {
    setting_set(
        conn,
        MIRROR_SETTING,
        if enabled { "true" } else { "false" },
        &booksmith_import::utc_now_rfc3339(),
    )
    .map_err(map_store)?;
    {
        let mut inner = state.lock();
        inner.written_fp = None;
        inner.written_books.clear();
        inner.pending_fp = None;
        inner.retry_after = None;
        inner.force = enabled;
        if !enabled {
            inner.phase = Phase::Idle;
            inner.last_error = None;
        }
    }
    mirror_status_in(conn, state)
}

// ---------------------------------------------------------------- commands

/// Notebook book pages list (derived).
#[tauri::command]
pub async fn notebook_book_pages(
    state: State<'_, AppState>,
) -> Result<Vec<NotebookBookRow>, IpcError> {
    with_db(Arc::clone(&state.db), |conn| notebook_book_pages_in(conn)).await
}

/// The derived page of a book.
#[tauri::command]
pub async fn notebook_book_page(
    state: State<'_, AppState>,
    book_id: String,
) -> Result<NotebookBookPage, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        notebook_book_page_in(conn, &book_id)
    })
    .await
}

/// Reading journal (only days with reading/marks).
#[tauri::command]
pub async fn notebook_journal(
    state: State<'_, AppState>,
    utc_offset_minutes: i32,
    days: u32,
) -> Result<Vec<NotebookJournalDay>, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        notebook_journal_in(conn, utc_offset_minutes, days)
    })
    .await
}

/// Similar marks (at most 3; empty below the threshold).
#[tauri::command]
pub async fn notebook_echoes(
    state: State<'_, AppState>,
    annotation_id: Option<String>,
    book_id: Option<String>,
    text: Option<String>,
) -> Result<Vec<NotebookEcho>, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        notebook_echoes_in(
            conn,
            annotation_id.as_deref(),
            book_id.as_deref(),
            text.as_deref(),
        )
    })
    .await
}

/// Marks a similar mark as "unrelated" (a personal preference).
#[tauri::command]
pub async fn notebook_echo_dismiss(
    state: State<'_, AppState>,
    source_id: Option<String>,
    target_id: String,
) -> Result<(), IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        notebook_echo_dismiss_in(conn, source_id.as_deref(), &target_id)
    })
    .await
}

/// State of the Markdown mirror.
#[tauri::command]
pub async fn notebook_mirror_status(
    state: State<'_, AppState>,
    mirror: State<'_, MirrorState>,
) -> Result<NotebookMirrorStatus, IpcError> {
    let mirror = mirror.inner().clone();
    with_db(Arc::clone(&state.db), move |conn| {
        mirror_status_in(conn, &mirror)
    })
    .await
}

/// Turns the Markdown mirror on/off.
#[tauri::command]
pub async fn notebook_mirror_set(
    state: State<'_, AppState>,
    mirror: State<'_, MirrorState>,
    enabled: bool,
) -> Result<NotebookMirrorStatus, IpcError> {
    let mirror = mirror.inner().clone();
    with_db(Arc::clone(&state.db), move |conn| {
        mirror_set_in(conn, &mirror, enabled)
    })
    .await
}

#[cfg(test)]
#[path = "notebook_tests.rs"]
mod tests;
