//! Reader persistence commands: note create/list/delete and
//! progress save/read, plus export
//! (JSON/Markdown) and import-from-JSON commands.
//!
//! Responsibility boundary: SQL lives in the store crate, rendering
//! in the WebView. This module is **the single validation boundary**: the
//! `locator_json` coming from the UI is untrusted input (validation is in Rust),
//! it is parsed and checked for `v: 1`, `type: 'pdf' | 'comic'`, `page >= 1` (and, if present, `segments`
//! rectangles staying within 0..1); an invalid one rejects the command.
//!
//! Id and clock generation are not the store's job (see `booksmith-store`):
//! `id` is a UUIDv7 (same format as `booksmith-import`), timestamps come from
//! `booksmith_import::utc_now_rfc3339()`.
//!
//! Error codes are stable: `invalid-locator`, `invalid-argument`,
//! `not-found`, `conflict`, `internal`; messages carry no personal paths.

use std::collections::HashSet;
use std::sync::Arc;

use booksmith_core::export::{
    EXPORT_SCHEMA, EXPORT_VERSION, ExportAnnotation, ExportBook, ExportDoc, ExportProgress,
    ImportReport, MAX_TEXT_BYTES, from_json, to_json, to_markdown,
};
use booksmith_core::ipc::{
    AnnotationHit, AnnotationInput, AnnotationSummary, IpcError, ProgressSummary,
};
use booksmith_core::locator::furthest_ord_from_locator;
use booksmith_store::annotations::{
    NewAnnotation, all_annotations, get_annotation, insert_annotation, list_annotations,
    live_library_annotations, restore_annotation,
    search_annotations as search_annotations_in_store, soft_delete_annotation,
    update_annotation_note,
};
use booksmith_store::books::{Book, all_books, book_by_id};
use booksmith_store::import::import_export_doc;
use booksmith_store::memory::update_furthest_read;
use booksmith_store::progress::{
    NewProgress, all_next_notes, all_progress, get_progress, upsert_progress,
};
use rusqlite::Connection;
use serde_json::Value;
use tauri::State;
use uuid::Uuid;

use crate::library::{AppState, with_db};

/// `annotations.kind` CHECK list.
const ALLOWED_KINDS: [&str; 4] = ["highlight", "region", "bookmark", "page_note"];

/// `annotations.style` is always `marker` for now.
const DEFAULT_STYLE: &str = "marker";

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

fn invalid_locator(message: &str) -> IpcError {
    ipc_error("invalid-locator", message)
}

fn invalid_argument(message: &str) -> IpcError {
    ipc_error("invalid-argument", message)
}

fn not_found(message: &str) -> IpcError {
    ipc_error("not-found", message)
}

/// Validates the locator envelope coming from the UI.
///
/// Minimum contract is `v: 1`, `type: 'pdf'`, integer `page >= 1`; if present,
/// `page_size` must be positive and finite and the `segments` rectangles must stay in the
/// 0..1 range (the reader's locator is produced by these rules). The progress
/// locator carries only `{v, type, page}` and passes these rules.
pub fn validate_locator_json(json: &str) -> Result<(), IpcError> {
    let value: Value = serde_json::from_str(json)
        .map_err(|_| invalid_locator("The locator is not valid JSON."))?;
    let object = value
        .as_object()
        .ok_or_else(|| invalid_locator("The locator must be a JSON object."))?;
    if object.get("v").and_then(Value::as_i64) != Some(1) {
        return Err(invalid_locator("The locator version must be 1."));
    }
    // Fixed-page engines: `pdf` and `comic` (CBZ); the text engine
    // (TXT/MD) carries an in-page character range; EPUB carries chapter (spine) + text
    // range. A new type is added to this list and to the `booksmith_core::export` key
    // table together.
    let locator_type = object.get("type").and_then(Value::as_str);
    if !matches!(locator_type, Some("pdf" | "comic" | "text" | "epub")) {
        return Err(invalid_locator("The locator type is not supported."));
    }
    if let Some(ratio) = object.get("ratio")
        && !ratio
            .as_f64()
            .is_some_and(|value| value.is_finite() && (0.0..=1.0).contains(&value))
    {
        return Err(invalid_locator("ratio must be within 0..1."));
    }
    if locator_type == Some("epub") {
        // EPUB: {v,type,spine,start,end,quote?,ratio?}; `section` is an optional hint
        // in export. An unknown field is rejected (the schema narrows).
        const EPUB_KEYS: [&str; 8] = [
            "v", "type", "spine", "start", "end", "quote", "ratio", "section",
        ];
        if object.keys().any(|key| !EPUB_KEYS.contains(&key.as_str())) {
            return Err(invalid_locator(
                "The EPUB locator has an unsupported field.",
            ));
        }
        let spine = object
            .get("spine")
            .and_then(Value::as_i64)
            .ok_or_else(|| invalid_locator("The EPUB locator spine must be an integer."))?;
        if spine < 1 {
            return Err(invalid_locator(
                "The EPUB locator spine must be at least 1.",
            ));
        }
        let start = object
            .get("start")
            .and_then(Value::as_i64)
            .ok_or_else(|| invalid_locator("The EPUB locator start must be an integer."))?;
        let end = object
            .get("end")
            .and_then(Value::as_i64)
            .ok_or_else(|| invalid_locator("The EPUB locator end must be an integer."))?;
        if start < 0 || end < start {
            return Err(invalid_locator(
                "The EPUB locator range must satisfy 0 <= start <= end.",
            ));
        }
        if object
            .get("quote")
            .is_some_and(|quote| !quote.is_null() && quote.as_str().is_none())
        {
            return Err(invalid_locator("The EPUB locator quote must be text."));
        }
        if object
            .get("section")
            .is_some_and(|section| !section.is_null() && section.as_str().is_none())
        {
            return Err(invalid_locator("The EPUB locator section must be text."));
        }
        return Ok(());
    }
    if locator_type == Some("comic")
        && (object.contains_key("segments") || object.contains_key("quote"))
    {
        // A comic has no text selection (no highlight offered); the locator is the page only.
        return Err(invalid_locator(
            "A comic locator must not carry a text selection.",
        ));
    }
    if locator_type == Some("text") {
        // Text highlight: in-page [start, end) character range (UTF-16).
        // `segments` is PDF/comic geometry; it is not accepted for the text type.
        // Progress/bookmark/page note carry only `{page}`; no range if there is no selection.
        if object.contains_key("segments") {
            return Err(invalid_locator(
                "A text locator must not carry page geometry.",
            ));
        }
        if object.contains_key("start") || object.contains_key("end") {
            let start = object
                .get("start")
                .and_then(Value::as_i64)
                .ok_or_else(|| invalid_locator("The text locator start must be an integer."))?;
            let end = object
                .get("end")
                .and_then(Value::as_i64)
                .ok_or_else(|| invalid_locator("The text locator end must be an integer."))?;
            if start < 0 || end < start {
                return Err(invalid_locator(
                    "The text locator range must satisfy 0 <= start <= end.",
                ));
            }
        }
    }
    let page = object
        .get("page")
        .and_then(Value::as_i64)
        .ok_or_else(|| invalid_locator("The locator page must be an integer."))?;
    if page < 1 {
        return Err(invalid_locator("The locator page must be at least 1."));
    }
    if let Some(size) = object.get("page_size") {
        let size = size
            .as_object()
            .ok_or_else(|| invalid_locator("page_size must be an object."))?;
        for key in ["w", "h"] {
            let dimension = size.get(key).and_then(Value::as_f64);
            if !dimension.is_some_and(|value| value.is_finite() && value > 0.0) {
                return Err(invalid_locator("page_size must contain positive numbers."));
            }
        }
    }
    if let Some(segments) = object.get("segments") {
        let segments = segments
            .as_array()
            .ok_or_else(|| invalid_locator("segments must be an array."))?;
        for segment in segments {
            let segment = segment
                .as_object()
                .ok_or_else(|| invalid_locator("Each segment must be an object."))?;
            if segment
                .get("page")
                .and_then(Value::as_i64)
                .is_none_or(|value| value < 1)
            {
                return Err(invalid_locator("Each segment page must be at least 1."));
            }
            let rects = segment
                .get("rects")
                .and_then(Value::as_array)
                .ok_or_else(|| invalid_locator("Each segment must carry a rects array."))?;
            for rect in rects {
                let rect = rect
                    .as_object()
                    .ok_or_else(|| invalid_locator("Each rect must be an object."))?;
                for key in ["x", "y", "w", "h"] {
                    let value = rect.get(key).and_then(Value::as_f64);
                    if !value.is_some_and(|value| value.is_finite() && (0.0..=1.0).contains(&value))
                    {
                        return Err(invalid_locator("Rect values must be within 0..1."));
                    }
                }
            }
        }
    }
    Ok(())
}

/// Keys allowed in a page note locator: only the page
/// id and page size. Selection fields such as `segments`, `quote`, `prefix`, `suffix`, `rects`
/// do not belong to a page note. The mock uses the same list
/// (`PAGE_NOTE_LOCATOR_KEYS`, `src/ipc/index.ts`).
const PAGE_NOTE_LOCATOR_KEYS: [&str; 6] =
    ["v", "type", "page", "page_label", "page_size", "rotation"];
/// EPUB page (chapter) note: no selection field; chapter and a zero range suffice.
const EPUB_PAGE_NOTE_LOCATOR_KEYS: [&str; 5] = ["v", "type", "spine", "start", "end"];

/// The locator of a page note is **the page only**: any field outside the allowed
/// key list yields `invalid-locator` (kind/locator mismatch). The general shape
/// is already validated by `validate_locator_json`; this is an additional rule specific to this kind.
fn validate_page_only_locator(json: &str) -> Result<(), IpcError> {
    let value: Value = serde_json::from_str(json)
        .map_err(|_| invalid_locator("The locator is not valid JSON."))?;
    let object = value
        .as_object()
        .ok_or_else(|| invalid_locator("The locator must be a JSON object."))?;
    let allowed: &[&str] = if object.get("type").and_then(Value::as_str) == Some("epub") {
        &EPUB_PAGE_NOTE_LOCATOR_KEYS
    } else {
        &PAGE_NOTE_LOCATOR_KEYS
    };
    if object.keys().any(|key| !allowed.contains(&key.as_str())) {
        return Err(invalid_locator(
            "A page note locator must not carry a text selection.",
        ));
    }
    Ok(())
}

/// Region note rule: `kind='region'` is written with a valid `region` rectangle
/// (`pdf`/`comic`), other kinds without a `region` field. The rule
/// lives in `booksmith_core::locator::validate_region_locator`; import calls the same one.
fn validate_region_kind(kind: &str, json: &str) -> Result<(), IpcError> {
    let value: Value = serde_json::from_str(json)
        .map_err(|_| invalid_locator("The locator is not valid JSON."))?;
    booksmith_core::locator::validate_region_locator(kind, &value).map_err(invalid_locator)
}

/// Note text rule (a single definition for create and update): text consisting
/// only of whitespace (Unicode `White_Space`, `str::trim`; U+FEFF is not included)
/// means "no note" and becomes `None`; then the `MAX_TEXT_BYTES` (bytes) limit
/// is applied. The whitespace check comes before the length check.
fn normalize_note(note: Option<String>) -> Result<Option<String>, IpcError> {
    let note = note.filter(|text| !text.trim().is_empty());
    if note
        .as_ref()
        .is_some_and(|text| text.len() > MAX_TEXT_BYTES)
    {
        return Err(invalid_argument("The note is too long."));
    }
    Ok(note)
}

fn validate_hash(hash: &str) -> Result<(), IpcError> {
    if hash.is_empty() || hash.len() > 128 {
        return Err(invalid_argument("The anchored hash is not usable."));
    }
    Ok(())
}

/// Pure core of `annotation_create`: validate, write, read the row back.
pub fn annotation_create_in(
    conn: &mut Connection,
    input: AnnotationInput,
) -> Result<AnnotationSummary, IpcError> {
    if !ALLOWED_KINDS.contains(&input.kind.as_str()) {
        return Err(invalid_argument("The annotation kind is not supported."));
    }
    validate_locator_json(&input.locator_json)?;
    if input.kind == "page_note" {
        validate_page_only_locator(&input.locator_json)?;
    }
    validate_region_kind(&input.kind, &input.locator_json)?;
    validate_hash(&input.anchored_hash)?;
    let note = normalize_note(input.note)?;
    let book = book_by_id(conn, &input.book_id)
        .map_err(|_| internal_error())?
        .ok_or_else(|| not_found("The book is not in the library."))?;
    let now = booksmith_import::utc_now_rfc3339();
    let new = NewAnnotation {
        id: Uuid::now_v7().to_string(),
        book_id: book.id,
        kind: input.kind,
        locator_json: input.locator_json,
        anchored_hash: input.anchored_hash,
        quote: input.quote,
        note,
        color: input.color,
        style: Some(DEFAULT_STYLE.to_owned()),
        created_at: now.clone(),
        updated_at: now,
    };
    match insert_annotation(conn, &new) {
        Ok(()) => {}
        // One page note per page: the UI opens the existing one.
        Err(booksmith_store::StoreError::Conflict(_)) => {
            return Err(ipc_error(
                "conflict",
                "A page note already exists for this page.",
            ));
        }
        Err(_) => return Err(internal_error()),
    }
    // The returned row is always read from the database: what was written and what is shown cannot diverge.
    let stored = get_annotation(conn, &new.id)
        .map_err(|_| internal_error())?
        .ok_or_else(internal_error)?;
    Ok(AnnotationSummary::from(&stored))
}

/// Pure core of `annotation_list` (undeleted notes, in creation order).
pub fn annotation_list_in(
    conn: &Connection,
    book_id: &str,
) -> Result<Vec<AnnotationSummary>, IpcError> {
    let rows = list_annotations(conn, book_id).map_err(|_| internal_error())?;
    Ok(rows.iter().map(AnnotationSummary::from).collect())
}

/// Pure core of `annotation_list_all`: all undeleted
/// notes of the library books (book id, creation order). Notes of removed books
/// are not returned.
pub fn annotation_list_all_in(conn: &Connection) -> Result<Vec<AnnotationSummary>, IpcError> {
    let rows = live_library_annotations(conn).map_err(|_| internal_error())?;
    Ok(rows.iter().map(AnnotationSummary::from).collect())
}

/// Pure core of `annotation_restore` ("Undo"): reverts the soft delete
/// and returns the current row. An undeleted/unknown id gives `not-found`; if another
/// live page note holds its place, `conflict`.
pub fn annotation_restore_in(
    conn: &mut Connection,
    id: &str,
) -> Result<AnnotationSummary, IpcError> {
    let now = booksmith_import::utc_now_rfc3339();
    match restore_annotation(conn, id, &now) {
        Ok(()) => {}
        Err(booksmith_store::StoreError::NotFound(_)) => {
            return Err(not_found("The annotation is not available."));
        }
        Err(booksmith_store::StoreError::Conflict(_)) => {
            return Err(ipc_error(
                "conflict",
                "A page note already exists for this page.",
            ));
        }
        Err(_) => return Err(internal_error()),
    }
    let stored = get_annotation(conn, id)
        .map_err(|_| internal_error())?
        .ok_or_else(internal_error)?;
    Ok(AnnotationSummary::from(&stored))
}

/// Pure core of `annotation_delete`: soft delete + removal of the FTS row.
pub fn annotation_delete_in(conn: &mut Connection, id: &str) -> Result<(), IpcError> {
    let now = booksmith_import::utc_now_rfc3339();
    match soft_delete_annotation(conn, id, &now) {
        Ok(()) => Ok(()),
        Err(booksmith_store::StoreError::NotFound(_)) => {
            Err(not_found("The annotation is not available."))
        }
        Err(_) => Err(internal_error()),
    }
}

/// Pure core of `annotation_update`: **only the note text**
/// changes; anchor, color, locator and `anchored_hash` stay the same, `updated_at`
/// is refreshed, and the FTS row is rewritten in the same transaction.
///
/// The note text is limited by `MAX_TEXT_BYTES` (the export validation limit, bytes):
/// a longer note is not written because it could not be read back from an export.
/// Text consisting only of whitespace means "no note" and `None` is stored.
pub fn annotation_update_in(
    conn: &mut Connection,
    id: &str,
    note: Option<String>,
) -> Result<AnnotationSummary, IpcError> {
    let note = normalize_note(note)?;
    let now = booksmith_import::utc_now_rfc3339();
    match update_annotation_note(conn, id, note.as_deref(), &now) {
        Ok(stored) => Ok(AnnotationSummary::from(&stored)),
        Err(booksmith_store::StoreError::NotFound(_)) => {
            Err(not_found("The annotation is not available."))
        }
        Err(_) => Err(internal_error()),
    }
}

/// Pure core of `progress_save`: validate locator/percent, write the progress, and
/// advance `furthest_ord` forward only.
///
/// the Apprentice spoiler boundary is fed from `reading_progress.furthest_ord`.
/// The ord axis is produced in a single place independent of format
/// ([`furthest_ord_from_locator`]); if the locator is valid but its axis cannot be resolved,
/// the progress is still written, only the boundary does not advance. `update_furthest_read` changes
/// nothing on a backward jump, so furthest never decreases.
pub fn progress_save_in(
    conn: &mut Connection,
    book_id: &str,
    locator_json: &str,
    anchored_hash: &str,
    percent: f64,
    page_label: Option<String>,
) -> Result<(), IpcError> {
    if book_id.is_empty() {
        return Err(invalid_argument("The book id is required."));
    }
    validate_locator_json(locator_json)?;
    validate_hash(anchored_hash)?;
    if !percent.is_finite() || !(0.0..=1.0).contains(&percent) {
        return Err(invalid_argument(
            "The progress percent must be within 0..1.",
        ));
    }
    let progress = NewProgress {
        book_id: book_id.to_owned(),
        locator_json: locator_json.to_owned(),
        anchored_hash: anchored_hash.to_owned(),
        percent,
        page_label,
        updated_at: booksmith_import::utc_now_rfc3339(),
    };
    match upsert_progress(conn, &progress) {
        Ok(()) => {}
        Err(booksmith_store::StoreError::NotFound(_)) => {
            return Err(not_found("The book is not in the library."));
        }
        Err(_) => return Err(internal_error()),
    }
    if let Some(ord) = furthest_ord_from_locator(locator_json) {
        match update_furthest_read(conn, book_id, locator_json, ord) {
            Ok(_) => {}
            Err(booksmith_store::StoreError::NotFound(_)) => {
                return Err(not_found("The book is not in the library."));
            }
            Err(_) => return Err(internal_error()),
        }
    }
    Ok(())
}

/// Pure core of `progress_get`; `None` if there is no record.
pub fn progress_get_in(
    conn: &Connection,
    book_id: &str,
) -> Result<Option<ProgressSummary>, IpcError> {
    let row = get_progress(conn, book_id).map_err(|_| internal_error())?;
    Ok(row.as_ref().map(ProgressSummary::from))
}

// ------------------------------------------------------------------ Export/import

/// Builds the export document from the database.
///
/// Without `book_id` the **default export** set is built: `origin='library'`
/// books and `opened` books that have at least one **undeleted** note.
/// An `opened` book with only tombstones (deleted notes) is not selected: since the schema requires
/// `title`/`file_name` on the book row, an identity-only row
/// cannot be written, and the title/file name is not leaked for privacy. A file
/// opened once with no notes never enters the export (privacy).
/// With `book_id` only that book is carried (Markdown wants a single book); in this
/// case the origin filter is not applied: the user asked for it explicitly.
///
/// Order is deterministic: books by id, progress and notes by the stable order
/// of the store queries.
pub fn export_doc_in(conn: &Connection, book_id: Option<&str>) -> Result<ExportDoc, IpcError> {
    let books = all_books(conn).map_err(|_| internal_error())?;
    let annotations = all_annotations(conn, true).map_err(|_| internal_error())?;
    let progress = all_progress(conn).map_err(|_| internal_error())?;
    let mut next_notes = all_next_notes(conn).map_err(|_| internal_error())?;

    let selected: Vec<Book> = match book_id {
        Some(id) => {
            let book = books
                .into_iter()
                .find(|book| book.id == id)
                .ok_or_else(|| not_found("The book is not in the library."))?;
            vec![book]
        }
        None => {
            let annotated: HashSet<&str> = annotations
                .iter()
                .filter(|row| row.deleted_at.is_none())
                .map(|row| row.book_id.as_str())
                .collect();
            books
                .into_iter()
                .filter(|book| book.origin == "library" || annotated.contains(book.id.as_str()))
                .collect()
        }
    };
    let included: HashSet<String> = selected.iter().map(|book| book.id.clone()).collect();

    let export_progress = progress
        .into_iter()
        .filter(|row| included.contains(&row.book_id))
        .map(|row| {
            if !row.percent.is_finite() {
                return Err(internal_error());
            }
            // "Note for later" is exported (export v2); the `resume_snippet`
            // sentence taken from the book is not.
            let (next_note, next_note_at) = match next_notes.remove(&row.book_id) {
                Some((note, at)) => (Some(note), Some(at)),
                None => (None, None),
            };
            Ok(ExportProgress {
                book_id: row.book_id,
                locator: export_locator(&row.locator_json)?,
                anchored_hash: row.anchored_hash,
                percent: row.percent,
                page_label: row.page_label,
                updated_at: row.updated_at,
                next_note,
                next_note_at,
            })
        })
        .collect::<Result<Vec<_>, IpcError>>()?;

    let export_annotations = annotations
        .into_iter()
        .filter(|row| included.contains(&row.book_id))
        .map(|row| {
            Ok(ExportAnnotation {
                id: row.id,
                book_id: row.book_id,
                kind: row.kind,
                locator: export_locator(&row.locator_json)?,
                anchored_hash: row.anchored_hash,
                quote: row.quote,
                note: row.note,
                color: row.color,
                style: row.style,
                // Tags come later; for now every note is untagged.
                tags: Vec::new(),
                anchor_state: row.anchor_state,
                created_at: row.created_at,
                updated_at: row.updated_at,
                deleted_at: row.deleted_at,
            })
        })
        .collect::<Result<Vec<_>, IpcError>>()?;

    let export_books = selected
        .into_iter()
        .map(|book| ExportBook {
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
        })
        .collect();

    Ok(ExportDoc {
        schema: EXPORT_SCHEMA.to_owned(),
        version: EXPORT_VERSION,
        exported_at: booksmith_import::utc_now_rfc3339(),
        app_version: env!("CARGO_PKG_VERSION").to_owned(),
        books: export_books,
        progress: export_progress,
        annotations: export_annotations,
    })
}

/// Converts the `locator_json` text in the store into the **object** the export wants
/// (no JSON text inside JSON). A corrupt row returns an internal error.
fn export_locator(locator_json: &str) -> Result<Value, IpcError> {
    let value: Value = serde_json::from_str(locator_json).map_err(|_| internal_error())?;
    if value.is_object() {
        Ok(value)
    } else {
        Err(internal_error())
    }
}

/// Pure core of `export_annotations`.
///
/// `format = "json"`: the whole library, canonical document.
/// `format = "markdown"`: a single book; `book_id` is required.
pub fn export_annotations_in(
    conn: &Connection,
    format: &str,
    book_id: Option<&str>,
) -> Result<String, IpcError> {
    match format {
        "json" => {
            let doc = export_doc_in(conn, None)?;
            Ok(to_json(&doc))
        }
        "markdown" => {
            let id =
                book_id.ok_or_else(|| invalid_argument("Markdown export requires a book id."))?;
            let doc = export_doc_in(conn, Some(id))?;
            to_markdown(&doc, id).map_err(|_| internal_error())
        }
        _ => Err(invalid_argument("The export format is not supported.")),
    }
}

/// Longest query accepted by note/highlight search (bytes); above it `invalid-argument`.
pub const MAX_SEARCH_QUERY_BYTES: usize = 512;

/// Most results returned by a single search (the IPC payload stays bounded; first N by `rank`).
pub const MAX_SEARCH_HITS: usize = 200;

/// Pure core of `search_annotations`: folds the query with `fold()` (store),
/// searches as a prefix without raising FTS5 syntax errors; at most [`MAX_SEARCH_HITS`]
/// results, in `bm25` order. An empty/punctuation-only query returns an empty list. Deleted
/// notes do not appear; notes of removed books do (notes are not deleted with the book),
/// and the front end filters by `book_id`.
pub fn search_annotations_in(
    conn: &Connection,
    query: &str,
) -> Result<Vec<AnnotationHit>, IpcError> {
    if query.len() > MAX_SEARCH_QUERY_BYTES {
        return Err(invalid_argument("The search query is too long."));
    }
    let hits = search_annotations_in_store(conn, query).map_err(|_| internal_error())?;
    Ok(hits
        .into_iter()
        .take(MAX_SEARCH_HITS)
        .map(|hit| AnnotationHit {
            id: hit.id,
            book_id: hit.book_id,
            kind: hit.kind,
            quote: hit.quote,
            note: hit.note,
            rank: hit.rank,
        })
        .collect())
}

/// Pure core of `import_annotations`: validate, merge in a single transaction.
///
/// Validation is in `booksmith_core::export::from_json` (schema, version, size,
/// depth, locator, `deny_unknown_fields`); an error
/// returns with the `invalid-import` code and nothing is written.
pub fn import_annotations_in(conn: &mut Connection, json: &str) -> Result<ImportReport, IpcError> {
    let doc = from_json(json).map_err(|error| ipc_error("invalid-import", &error.to_string()))?;
    import_export_doc(conn, &doc).map_err(|_| internal_error())
}

// ------------------------------------------------------------------ Tauri commands

/// Writes a new note (highlight/note); returns the resulting row.
///
/// All commands in this module are `async`: DB/I/O runs in Tauri's blocking
/// pool under `library::lock_db`, leaving the main thread free.
#[tauri::command]
pub async fn annotation_create(
    state: State<'_, AppState>,
    input: AnnotationInput,
) -> Result<AnnotationSummary, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        annotation_create_in(conn, input)
    })
    .await
}

/// Undeleted notes of the book, in creation order.
#[tauri::command]
pub async fn annotation_list(
    state: State<'_, AppState>,
    book_id: String,
) -> Result<Vec<AnnotationSummary>, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        annotation_list_in(conn, &book_id)
    })
    .await
}

/// All undeleted notes of the library books (Notes and Bookmarks screens).
#[tauri::command]
pub async fn annotation_list_all(
    state: State<'_, AppState>,
) -> Result<Vec<AnnotationSummary>, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        annotation_list_all_in(conn)
    })
    .await
}

/// Reverts a soft delete ("Undo"); returns the current row.
#[tauri::command]
pub async fn annotation_restore(
    state: State<'_, AppState>,
    id: String,
) -> Result<AnnotationSummary, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        annotation_restore_in(conn, &id)
    })
    .await
}

/// Soft-deletes the note (30-day undo window).
#[tauri::command]
pub async fn annotation_delete(state: State<'_, AppState>, id: String) -> Result<(), IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        annotation_delete_in(conn, &id)
    })
    .await
}

/// Changes only the note text of the note; returns the current row.
#[tauri::command]
pub async fn annotation_update(
    state: State<'_, AppState>,
    id: String,
    note: Option<String>,
) -> Result<AnnotationSummary, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        annotation_update_in(conn, &id, note)
    })
    .await
}

/// Saves progress (overwriting if present) and refreshes `books.last_opened_at`.
#[tauri::command]
pub async fn progress_save(
    state: State<'_, AppState>,
    book_id: String,
    locator_json: String,
    anchored_hash: String,
    percent: f64,
    page_label: Option<String>,
) -> Result<(), IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        progress_save_in(
            conn,
            &book_id,
            &locator_json,
            &anchored_hash,
            percent,
            page_label,
        )
    })
    .await
}

/// Saved progress of the book; `None` if absent.
#[tauri::command]
pub async fn progress_get(
    state: State<'_, AppState>,
    book_id: String,
) -> Result<Option<ProgressSummary>, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        progress_get_in(conn, &book_id)
    })
    .await
}

/// Full-text search of notes and highlights with Turkish folding (`İ`/`ı`).
#[tauri::command]
pub async fn search_annotations(
    state: State<'_, AppState>,
    query: String,
) -> Result<Vec<AnnotationHit>, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        search_annotations_in(conn, &query)
    })
    .await
}

/// Exports notes: `json` the whole library, `markdown` a single book.
#[tauri::command]
pub async fn export_annotations(
    state: State<'_, AppState>,
    format: String,
    book_id: Option<String>,
) -> Result<String, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        export_annotations_in(conn, &format, book_id.as_deref())
    })
    .await
}

/// Imports a JSON export and returns the report.
#[tauri::command]
pub async fn import_annotations(
    state: State<'_, AppState>,
    json: String,
) -> Result<ImportReport, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        import_annotations_in(conn, &json)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use booksmith_store::books::{NewBook, insert_book};

    struct Fixture {
        _dir: tempfile::TempDir,
        conn: Connection,
    }

    fn fixture() -> Fixture {
        let dir = tempfile::tempdir().expect("temp dir");
        let db_path = dir.path().join("booksmith.db");
        let mut conn = booksmith_store::open(&db_path).expect("open store");
        booksmith_store::migrate(&mut conn, None).expect("migrate");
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
                origin: "opened".to_owned(),
                added_at: "2026-10-29T10:00:00Z".to_owned(),
                updated_at: "2026-10-29T10:00:00Z".to_owned(),
            },
        )
        .expect("seed book");
    }

    const LOCATOR: &str = r#"{"v":1,"type":"pdf","page":3,"page_label":"1","page_size":{"w":612,"h":792},"rotation":0,"segments":[{"page":3,"rects":[{"x":0.1,"y":0.2,"w":0.3,"h":0.02}]}],"quote":"Işık","prefix":"","suffix":""}"#;

    fn input(book_id: &str) -> AnnotationInput {
        AnnotationInput {
            book_id: book_id.to_owned(),
            kind: "highlight".to_owned(),
            color: Some("yellow".to_owned()),
            quote: Some("Işık".to_owned()),
            note: None,
            locator_json: LOCATOR.to_owned(),
            anchored_hash: format!("q:{book_id}"),
        }
    }

    fn seed_book_with(
        conn: &Connection,
        id: &str,
        origin: &str,
        quick_hash: &str,
        content_hash: Option<&str>,
    ) {
        insert_book(
            conn,
            &NewBook {
                id: id.to_owned(),
                file_path: format!("C:\\books\\{id}.pdf"),
                path_key: format!("c:\\books\\{id}.pdf"),
                file_name: format!("{id}.pdf"),
                format: "pdf".to_owned(),
                file_size: 4096,
                quick_hash: quick_hash.to_owned(),
                title: format!("Book {id}"),
                author: None,
                sort_title: format!("BOOK {id}"),
                origin: origin.to_owned(),
                added_at: "2026-10-29T10:00:00Z".to_owned(),
                updated_at: "2026-10-29T10:00:00Z".to_owned(),
            },
        )
        .expect("seed book");
        if let Some(hash) = content_hash {
            conn.execute(
                "UPDATE books SET content_hash = ?2 WHERE id = ?1",
                rusqlite::params![id, hash],
            )
            .expect("set content hash");
        }
    }

    #[test]
    fn locator_validation_accepts_real_shapes_and_rejects_broken_ones() {
        validate_locator_json(LOCATOR).expect("S6 locator");
        validate_locator_json(r#"{"v":1,"type":"pdf","page":7}"#).expect("progress locator");

        for bad in [
            "not json",
            "[]",
            r#"{"v":2,"type":"pdf","page":1}"#,
            r#"{"v":1,"type":"epub","page":1}"#,
            r#"{"v":1,"type":"pdf","page":0}"#,
            r#"{"v":1,"type":"pdf","page":"3"}"#,
            r#"{"v":1,"type":"pdf"}"#,
            r#"{"v":1,"type":"pdf","page":1,"page_size":{"w":0,"h":10}}"#,
            r#"{"v":1,"type":"pdf","page":1,"segments":[{"page":1,"rects":[{"x":1.2,"y":0,"w":0.1,"h":0.1}]}]}"#,
            r#"{"v":1,"type":"pdf","page":1,"segments":[{"page":0,"rects":[]}]}"#,
            r#"{"v":1,"type":"pdf","page":1,"segments":{}}"#,
        ] {
            match validate_locator_json(bad) {
                Err(error) => assert_eq!(error.code, "invalid-locator", "input {bad}"),
                Ok(()) => panic!("locator must be rejected: {bad}"),
            }
        }
    }

    #[test]
    fn comic_locators_are_page_only_and_ratio_is_bounded() {
        for good in [
            r#"{"v":1,"type":"comic","page":3}"#,
            r#"{"v":1,"type":"comic","page":3,"ratio":0.25}"#,
            r#"{"v":1,"type":"pdf","page":3,"ratio":1}"#,
        ] {
            validate_locator_json(good).unwrap_or_else(|error| panic!("{good}: {error:?}"));
        }
        for bad in [
            r#"{"v":1,"type":"comic","page":0}"#,
            r#"{"v":1,"type":"comic","page":2,"ratio":1.5}"#,
            r#"{"v":1,"type":"comic","page":2,"ratio":"0.5"}"#,
            r#"{"v":1,"type":"pdf","page":2,"ratio":-0.1}"#,
            // A comic has no text selection.
            r#"{"v":1,"type":"comic","page":1,"quote":"x"}"#,
            r#"{"v":1,"type":"comic","page":1,"segments":[]}"#,
        ] {
            match validate_locator_json(bad) {
                Err(error) => assert_eq!(error.code, "invalid-locator", "input {bad}"),
                Ok(()) => panic!("locator must be rejected: {bad}"),
            }
        }
    }

    #[test]
    fn epub_locators_use_spine_ranges_and_reject_page_or_text_geometry() {
        for good in [
            r#"{"v":1,"type":"epub","spine":2,"start":0,"end":0}"#,
            r#"{"v":1,"type":"epub","spine":2,"start":12,"end":17,"quote":"Işık"}"#,
            r#"{"v":1,"type":"epub","spine":4,"start":0,"end":0,"ratio":0.5}"#,
            r#"{"v":1,"type":"epub","spine":1,"start":0,"end":0,"section":"Bölüm"}"#,
        ] {
            validate_locator_json(good).unwrap_or_else(|error| panic!("{good}: {error:?}"));
        }
        for bad in [
            r#"{"v":1,"type":"epub","page":1}"#,
            r#"{"v":1,"type":"epub","spine":0,"start":0,"end":0}"#,
            r#"{"v":1,"type":"epub","spine":1,"start":5,"end":3}"#,
            r#"{"v":1,"type":"epub","spine":1}"#,
            r#"{"v":1,"type":"epub","spine":1,"start":0,"end":0,"segments":[]}"#,
            r#"{"v":1,"type":"epub","spine":1,"start":0,"end":0,"ratio":1.5}"#,
            r#"{"v":1,"type":"epub","spine":1,"start":0,"end":0,"cfi":"x"}"#,
        ] {
            match validate_locator_json(bad) {
                Err(error) => assert_eq!(error.code, "invalid-locator", "input {bad}"),
                Ok(()) => panic!("locator must be rejected: {bad}"),
            }
        }
    }

    #[test]
    fn epub_page_notes_use_a_zero_range_without_selection_fields() {
        validate_page_only_locator(r#"{"v":1,"type":"epub","spine":3,"start":0,"end":0}"#)
            .expect("epub page note");
        for bad in [
            r#"{"v":1,"type":"epub","spine":3,"start":0,"end":0,"quote":"x"}"#,
            r#"{"v":1,"type":"epub","spine":3,"start":0,"end":0,"segments":[]}"#,
            r#"{"v":1,"type":"epub","page":3,"start":0,"end":0}"#,
        ] {
            assert_eq!(
                validate_page_only_locator(bad).unwrap_err().code,
                "invalid-locator",
                "{bad}"
            );
        }
    }

    #[test]
    fn text_locators_carry_a_bounded_page_range() {
        for good in [
            r#"{"v":1,"type":"text","page":2,"start":0,"end":5,"quote":"Işık"}"#,
            r#"{"v":1,"type":"text","page":2,"start":3,"end":3}"#,
            r#"{"v":1,"type":"text","page":2,"start":0,"end":5,"ratio":0.5}"#,
            r#"{"v":1,"type":"text","page":7}"#,
        ] {
            validate_locator_json(good).unwrap_or_else(|error| panic!("{good}: {error:?}"));
        }
        for bad in [
            r#"{"v":1,"type":"text","page":2,"start":0}"#,
            r#"{"v":1,"type":"text","page":2,"end":5}"#,
            r#"{"v":1,"type":"text","page":2,"start":5,"end":3}"#,
            r#"{"v":1,"type":"text","page":2,"start":-1,"end":3}"#,
            r#"{"v":1,"type":"text","page":2,"start":1.5,"end":3}"#,
            r#"{"v":1,"type":"text","page":2,"start":0,"end":3,"segments":[]}"#,
        ] {
            match validate_locator_json(bad) {
                Err(error) => assert_eq!(error.code, "invalid-locator", "input {bad}"),
                Ok(()) => panic!("locator must be rejected: {bad}"),
            }
        }
    }

    #[test]
    fn comic_bookmarks_and_page_notes_are_accepted_for_a_cbz_book() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "comic-book");
        let comic_input = |kind: &str, locator: &str, note: Option<&str>| AnnotationInput {
            book_id: "comic-book".to_owned(),
            kind: kind.to_owned(),
            color: None,
            quote: None,
            note: note.map(str::to_owned),
            locator_json: locator.to_owned(),
            anchored_hash: "q:comic-book".to_owned(),
        };
        for (kind, locator, note) in [
            ("bookmark", r#"{"v":1,"type":"comic","page":4}"#, None),
            (
                "page_note",
                r#"{"v":1,"type":"comic","page":5}"#,
                Some("güzel kare"),
            ),
        ] {
            let created = annotation_create_in(&mut fixture.conn, comic_input(kind, locator, note))
                .unwrap_or_else(|error| panic!("{kind}: {error:?}"));
            assert_eq!(created.kind, kind);
        }
        // A page note is the page only: a locator carrying extra fields is rejected.
        let error = annotation_create_in(
            &mut fixture.conn,
            comic_input(
                "page_note",
                r#"{"v":1,"type":"comic","page":6,"bogus":1}"#,
                Some("x"),
            ),
        )
        .unwrap_err();
        assert_eq!(error.code, "invalid-locator");
    }

    #[test]
    fn annotation_create_list_and_delete_round_trip() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1");

        let created = annotation_create_in(&mut fixture.conn, input("b1")).expect("create");
        assert_eq!(created.id.len(), 36, "UUIDv7 metin biçimi");
        assert_eq!(created.book_id, "b1");
        assert_eq!(created.kind, "highlight");
        assert_eq!(created.color.as_deref(), Some("yellow"));
        assert_eq!(created.quote.as_deref(), Some("Işık"));
        assert_eq!(created.note, None);
        assert_eq!(created.locator_json, LOCATOR);
        assert_eq!(created.anchored_hash, "q:b1");
        assert_eq!(created.created_at.len(), 20);
        assert!(created.created_at.ends_with('Z'));

        let listed = annotation_list_in(&fixture.conn, "b1").expect("list");
        assert_eq!(listed, vec![created.clone()]);
        assert!(
            annotation_list_in(&fixture.conn, "nope")
                .expect("list")
                .is_empty(),
            "unknown book has no annotations"
        );

        annotation_delete_in(&mut fixture.conn, &created.id).expect("delete");
        assert!(
            annotation_list_in(&fixture.conn, "b1")
                .expect("list")
                .is_empty()
        );
        let again =
            annotation_delete_in(&mut fixture.conn, &created.id).expect_err("second delete");
        assert_eq!(again.code, "not-found");

        // The FTS row was deleted too: a raw count verifies it.
        let fts_rows: u32 = fixture
            .conn
            .query_row(
                "SELECT COUNT(*) FROM annotations_fts WHERE id = ?1",
                [&created.id],
                |row| row.get(0),
            )
            .expect("fts count");
        assert_eq!(fts_rows, 0);
    }

    #[test]
    fn annotation_list_all_covers_library_books_and_skips_removed_or_opened() {
        let mut fixture = fixture();
        seed_book_with(&fixture.conn, "lib-b", "library", "q:lib-b", None);
        seed_book_with(&fixture.conn, "lib-a", "library", "q:lib-a", None);
        seed_book_with(&fixture.conn, "opened", "opened", "q:opened", None);
        for book in ["lib-b", "lib-a", "opened"] {
            annotation_create_in(&mut fixture.conn, input(book)).expect("create");
        }
        let all = annotation_list_all_in(&fixture.conn).expect("list all");
        let books: Vec<&str> = all.iter().map(|row| row.book_id.as_str()).collect();
        assert_eq!(
            books,
            ["lib-a", "lib-b"],
            "sorted by book, opened book skipped"
        );

        // A removed book's note is not returned; it reappears when the book comes back.
        booksmith_store::books::remove(&fixture.conn, "lib-a").expect("remove book");
        let after = annotation_list_all_in(&fixture.conn).expect("list all");
        assert_eq!(after.len(), 1);
        assert_eq!(after[0].book_id, "lib-b");

        // A deleted note is not returned.
        annotation_delete_in(&mut fixture.conn, &after[0].id).expect("delete");
        assert!(
            annotation_list_all_in(&fixture.conn)
                .expect("list")
                .is_empty()
        );
    }

    #[test]
    fn annotation_restore_returns_the_row_and_reports_errors() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1");
        let created = annotation_create_in(&mut fixture.conn, input("b1")).expect("create");
        annotation_delete_in(&mut fixture.conn, &created.id).expect("delete");

        let restored = annotation_restore_in(&mut fixture.conn, &created.id).expect("restore");
        assert_eq!(restored, created);
        assert_eq!(
            annotation_list_in(&fixture.conn, "b1").expect("list"),
            vec![created.clone()]
        );
        // Undeleted or unknown id: not-found.
        assert_eq!(
            annotation_restore_in(&mut fixture.conn, &created.id)
                .expect_err("not deleted")
                .code,
            "not-found"
        );
        assert_eq!(
            annotation_restore_in(&mut fixture.conn, "nope")
                .expect_err("unknown")
                .code,
            "not-found"
        );

        // One live page note per page: undo yields conflict while the slot is taken.
        let mut page_note = input("b1");
        page_note.kind = "page_note".to_owned();
        page_note.quote = None;
        page_note.note = Some("n".to_owned());
        page_note.locator_json = r#"{"v":1,"type":"pdf","page":5}"#.to_owned();
        let first = annotation_create_in(&mut fixture.conn, page_note.clone()).expect("first");
        annotation_delete_in(&mut fixture.conn, &first.id).expect("delete first");
        annotation_create_in(&mut fixture.conn, page_note).expect("second");
        assert_eq!(
            annotation_restore_in(&mut fixture.conn, &first.id)
                .expect_err("slot taken")
                .code,
            "conflict"
        );
    }

    #[test]
    fn annotation_create_rejects_unknown_books_and_bad_input() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1");

        let unknown = annotation_create_in(&mut fixture.conn, input("ghost")).expect_err("no book");
        assert_eq!(unknown.code, "not-found");

        let mut bad_kind = input("b1");
        bad_kind.kind = "scribble".to_owned();
        assert_eq!(
            annotation_create_in(&mut fixture.conn, bad_kind)
                .expect_err("bad kind")
                .code,
            "invalid-argument"
        );

        let mut bad_locator = input("b1");
        bad_locator.locator_json = "{}".to_owned();
        assert_eq!(
            annotation_create_in(&mut fixture.conn, bad_locator)
                .expect_err("bad locator")
                .code,
            "invalid-locator"
        );

        assert!(
            annotation_list_in(&fixture.conn, "b1")
                .expect("list")
                .is_empty(),
            "rejected inputs must not write"
        );
    }

    // ------------------------------------------------------------ Region note

    const COMIC_REGION: &str = r#"{"v":1,"type":"comic","page":12,"page_size":{"w":1600,"h":2400},"region":{"x":0.05,"y":0.4,"w":0.9,"h":0.28}}"#;
    const PDF_REGION: &str = r#"{"v":1,"type":"pdf","page":3,"page_size":{"w":612,"h":792},"rotation":0,"region":{"x":0.1,"y":0.22,"w":0.45,"h":0.3}}"#;

    fn region_input(book_id: &str, locator_json: &str, note: Option<&str>) -> AnnotationInput {
        AnnotationInput {
            book_id: book_id.to_owned(),
            kind: "region".to_owned(),
            color: Some("green".to_owned()),
            quote: None,
            note: note.map(str::to_owned),
            locator_json: locator_json.to_owned(),
            anchored_hash: format!("q:{book_id}"),
        }
    }

    #[test]
    fn region_notes_are_stored_for_comic_and_pdf_pages_and_listed_back() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1");

        let comic = annotation_create_in(
            &mut fixture.conn,
            region_input("b1", COMIC_REGION, Some("Panel notu")),
        )
        .expect("comic region");
        assert_eq!(comic.kind, "region");
        assert_eq!(comic.quote, None);
        assert_eq!(comic.locator_json, COMIC_REGION);
        // A mark-only region (no note) is also valid: a colored frame like a highlight.
        let pdf = annotation_create_in(&mut fixture.conn, region_input("b1", PDF_REGION, None))
            .expect("pdf region without a note");
        assert_eq!(pdf.note, None);

        let listed = annotation_list_in(&fixture.conn, "b1").expect("list");
        assert_eq!(listed.len(), 2);
        assert!(listed.iter().all(|row| row.kind == "region"));
        // A region note shows up on the `furthest_ord` axis with its page (not progress, only ord).
        assert_eq!(furthest_ord_from_locator(COMIC_REGION), Some(11));
    }

    #[test]
    fn region_kind_and_region_rect_must_go_together() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1");

        for bad in [
            // region without a rectangle
            r#"{"v":1,"type":"comic","page":4}"#,
            // rectangle overflowing the page, zero-sized, or non-numeric
            r#"{"v":1,"type":"comic","page":4,"region":{"x":0.8,"y":0.1,"w":0.4,"h":0.2}}"#,
            r#"{"v":1,"type":"comic","page":4,"region":{"x":0.1,"y":0.1,"w":0.0,"h":0.2}}"#,
            r#"{"v":1,"type":"pdf","page":4,"region":{"x":"a","y":0.1,"w":0.2,"h":0.2}}"#,
            // region carrying a text selection
            r#"{"v":1,"type":"pdf","page":4,"quote":"x","region":{"x":0.1,"y":0.1,"w":0.2,"h":0.2}}"#,
            // text/EPUB locator
            r#"{"v":1,"type":"text","page":4,"region":{"x":0.1,"y":0.1,"w":0.2,"h":0.2}}"#,
        ] {
            let error = annotation_create_in(&mut fixture.conn, region_input("b1", bad, None))
                .expect_err(bad);
            assert_eq!(error.code, "invalid-locator", "{bad}");
        }
        // Another kind cannot carry `region`.
        for kind in ["highlight", "bookmark", "page_note"] {
            let mut other = region_input("b1", PDF_REGION, None);
            other.kind = kind.to_owned();
            let error = annotation_create_in(&mut fixture.conn, other).expect_err(kind);
            assert_eq!(error.code, "invalid-locator", "{kind}");
        }
        assert!(
            annotation_list_in(&fixture.conn, "b1")
                .expect("list")
                .is_empty(),
            "rejected inputs must not write"
        );
    }

    #[test]
    fn region_notes_survive_export_import_and_appear_in_markdown() {
        let mut source = fixture();
        seed_book_with(&source.conn, "b1", "library", "q:b1", Some("hash-b1"));
        annotation_create_in(
            &mut source.conn,
            region_input("b1", COMIC_REGION, Some("Panel notu")),
        )
        .expect("comic region");
        annotation_create_in(&mut source.conn, region_input("b1", PDF_REGION, None))
            .expect("pdf region");
        let json = export_annotations_in(&source.conn, "json", None).expect("json");
        let doc = from_json(&json).expect("parse");
        assert_eq!(
            doc.version, EXPORT_VERSION,
            "bölge notu şema sürümünü kendi başına artırmaz; sürüm v2'dir (ADR-056)"
        );
        assert_eq!(doc.annotations.len(), 2);

        let markdown =
            export_annotations_in(&source.conn, "markdown", Some("b1")).expect("markdown");
        assert!(markdown.contains("> [Bölge, s. 12]"), "{markdown}");
        assert!(markdown.contains("> [Bölge, s. 3]"), "{markdown}");
        assert!(markdown.contains("Panel notu"));

        // Clean install: the same notes come back with the same rectangle; a second import adds nothing.
        let mut target = fixture();
        seed_book_with(&target.conn, "b1", "library", "q:b1", Some("hash-b1"));
        let report = import_annotations_in(&mut target.conn, &json).expect("import");
        assert_eq!(report.annotations_added, 2);
        let mut restored = annotation_list_in(&target.conn, "b1").expect("list");
        restored.sort_by(|a, b| a.locator_json.cmp(&b.locator_json));
        let mut originals = annotation_list_in(&source.conn, "b1").expect("list");
        originals.sort_by(|a, b| a.locator_json.cmp(&b.locator_json));
        let key = |row: &AnnotationSummary| {
            (
                row.kind.clone(),
                serde_json::from_str::<Value>(&row.locator_json).expect("locator"),
                row.note.clone(),
                row.color.clone(),
            )
        };
        assert_eq!(
            restored.iter().map(key).collect::<Vec<_>>(),
            originals.iter().map(key).collect::<Vec<_>>()
        );
        let again = import_annotations_in(&mut target.conn, &json).expect("second import");
        assert_eq!(again.annotations_added, 0);
    }

    #[test]
    fn import_rejects_a_region_note_without_a_rect_and_writes_nothing() {
        let mut source = fixture();
        seed_book_with(&source.conn, "b1", "library", "q:b1", Some("hash-b1"));
        annotation_create_in(&mut source.conn, region_input("b1", COMIC_REGION, None))
            .expect("region");
        let json = export_annotations_in(&source.conn, "json", None).expect("json");
        let mut value: Value = serde_json::from_str(&json).expect("export json");
        value["annotations"][0]["locator"]
            .as_object_mut()
            .expect("locator object")
            .remove("region");
        let broken = value.to_string();
        let mut target = fixture();
        seed_book_with(&target.conn, "b1", "library", "q:b1", Some("hash-b1"));
        let error = import_annotations_in(&mut target.conn, &broken).expect_err("rejected");
        assert_eq!(error.code, "invalid-import");
        assert!(
            annotation_list_in(&target.conn, "b1")
                .expect("list")
                .is_empty()
        );
    }

    // ------------------------------------------------------------ Page note and note update

    /// Page-only locator: no `segments`.
    const PAGE_ONLY_LOCATOR: &str = r#"{"v":1,"type":"pdf","page":5,"page_label":"3"}"#;

    fn page_note_input(book_id: &str, locator_json: &str) -> AnnotationInput {
        AnnotationInput {
            book_id: book_id.to_owned(),
            kind: "page_note".to_owned(),
            color: None,
            quote: None,
            note: Some("sayfa notu".to_owned()),
            locator_json: locator_json.to_owned(),
            anchored_hash: format!("q:{book_id}"),
        }
    }

    #[test]
    fn page_note_accepts_page_only_locator() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1");

        let created =
            annotation_create_in(&mut fixture.conn, page_note_input("b1", PAGE_ONLY_LOCATOR))
                .expect("page note");
        assert_eq!(created.kind, "page_note");
        assert_eq!(created.quote, None);
        assert_eq!(created.note.as_deref(), Some("sayfa notu"));
        assert_eq!(created.locator_json, PAGE_ONLY_LOCATOR);

        // The same page note appears in the list, can be updated and deleted.
        let listed = annotation_list_in(&fixture.conn, "b1").expect("list");
        assert_eq!(listed, vec![created.clone()]);
        let updated = annotation_update_in(&mut fixture.conn, &created.id, Some("yeni".to_owned()))
            .expect("update");
        assert_eq!(updated.kind, "page_note");
        assert_eq!(updated.note.as_deref(), Some("yeni"));
        annotation_delete_in(&mut fixture.conn, &created.id).expect("delete");
        assert!(
            annotation_list_in(&fixture.conn, "b1")
                .expect("list")
                .is_empty()
        );
    }

    #[test]
    fn page_note_rejects_selection_locator_mismatch() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1");

        // `LOCATOR` carries the rectangles (`segments`) of a text selection: invalid for
        // a page note.
        let error = annotation_create_in(&mut fixture.conn, page_note_input("b1", LOCATOR))
            .expect_err("selection locator on a page note");
        assert_eq!(error.code, "invalid-locator");
        // An empty `segments` array is also a selection carrier; it is not page-only.
        let empty_segments = r#"{"v":1,"type":"pdf","page":5,"segments":[]}"#;
        let error = annotation_create_in(&mut fixture.conn, page_note_input("b1", empty_segments))
            .expect_err("segments key on a page note");
        assert_eq!(error.code, "invalid-locator");
        assert!(
            annotation_list_in(&fixture.conn, "b1")
                .expect("list")
                .is_empty(),
            "rejected page notes must not write"
        );

        // The same selection locator is still accepted for a highlight (the rule depends on the kind).
        annotation_create_in(&mut fixture.conn, input("b1")).expect("highlight keeps segments");
    }

    #[test]
    fn second_page_note_for_same_page_is_a_conflict() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1");
        let first =
            annotation_create_in(&mut fixture.conn, page_note_input("b1", PAGE_ONLY_LOCATOR))
                .expect("first page note");

        let error =
            annotation_create_in(&mut fixture.conn, page_note_input("b1", PAGE_ONLY_LOCATOR))
                .expect_err("second page note on the same page");
        assert_eq!(error.code, "conflict");
        assert_eq!(
            annotation_list_in(&fixture.conn, "b1").expect("list").len(),
            1
        );

        // Free on another page; a deleted one (tombstone) does not count.
        annotation_create_in(
            &mut fixture.conn,
            page_note_input("b1", r#"{"v":1,"type":"pdf","page":6}"#),
        )
        .expect("other page");
        annotation_delete_in(&mut fixture.conn, &first.id).expect("delete");
        annotation_create_in(&mut fixture.conn, page_note_input("b1", PAGE_ONLY_LOCATOR))
            .expect("after the tombstone");
    }

    #[test]
    fn page_note_locator_allows_only_page_keys() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1");
        for extra in [
            r#""quote":"Işık""#,
            r#""prefix":"a""#,
            r#""suffix":"b""#,
            r#""rects":[]"#,
            r#""segments":[]"#,
            r#""anything":1"#,
        ] {
            let locator = format!(r#"{{"v":1,"type":"pdf","page":5,{extra}}}"#);
            let error = annotation_create_in(&mut fixture.conn, page_note_input("b1", &locator))
                .expect_err("selection field on a page note");
            assert_eq!(error.code, "invalid-locator", "locator {locator}");
        }
        // All allowed keys are accepted.
        annotation_create_in(
            &mut fixture.conn,
            page_note_input(
                "b1",
                r#"{"v":1,"type":"pdf","page":5,"page_label":"3","page_size":{"w":612,"h":792},"rotation":0}"#,
            ),
        )
        .expect("all allowed keys");
    }

    #[test]
    fn create_and_update_treat_blank_and_long_notes_the_same() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1");

        // Whitespace only: None in both.
        let mut blank = input("b1");
        blank.note = Some("  \t\n ".to_owned());
        let created = annotation_create_in(&mut fixture.conn, blank).expect("blank on create");
        assert_eq!(created.note, None);

        // Upper bound: the same rule in both (bytes, including multibyte characters).
        let mut long = input("b1");
        long.note = Some("ü".repeat(MAX_TEXT_BYTES / 2 + 1));
        assert_eq!(
            annotation_create_in(&mut fixture.conn, long)
                .expect_err("long on create")
                .code,
            "invalid-argument"
        );
        let mut exact = input("b1");
        exact.note = Some("ü".repeat(MAX_TEXT_BYTES / 2));
        annotation_create_in(&mut fixture.conn, exact).expect("exactly at the limit");

        // Whitespace-only text over the limit is "no note": None in both, not an error.
        let spaces = " ".repeat(MAX_TEXT_BYTES + 1);
        let mut blank_long = input("b1");
        blank_long.note = Some(spaces.clone());
        assert_eq!(
            annotation_create_in(&mut fixture.conn, blank_long)
                .expect("long blank on create")
                .note,
            None
        );
        let updated = annotation_update_in(&mut fixture.conn, &created.id, Some(spaces))
            .expect("long blank on update");
        assert_eq!(updated.note, None);

        // U+FEFF is not Unicode White_Space: it is not trimmed in Rust and stays as a note
        // (the mock uses the same definition).
        let bom = "\u{feff}".to_owned();
        let kept =
            annotation_update_in(&mut fixture.conn, &created.id, Some(bom.clone())).expect("bom");
        assert_eq!(kept.note, Some(bom));
    }

    #[test]
    fn update_note_too_long_is_rejected() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1");
        let created =
            annotation_create_in(&mut fixture.conn, page_note_input("b1", PAGE_ONLY_LOCATOR))
                .expect("page note");

        // The upper bound equals the export validation (`MAX_TEXT_BYTES`, bytes).
        let at_limit = "a".repeat(MAX_TEXT_BYTES);
        let ok = annotation_update_in(&mut fixture.conn, &created.id, Some(at_limit.clone()))
            .expect("exactly at the limit");
        assert_eq!(ok.note.as_deref(), Some(at_limit.as_str()));

        let too_long = "a".repeat(MAX_TEXT_BYTES + 1);
        let error = annotation_update_in(&mut fixture.conn, &created.id, Some(too_long))
            .expect_err("over the limit");
        assert_eq!(error.code, "invalid-argument");
        let still = annotation_list_in(&fixture.conn, "b1").expect("list");
        assert_eq!(
            still[0].note.as_deref(),
            Some(at_limit.as_str()),
            "rejected update must not write"
        );
    }

    #[test]
    fn update_unknown_id_and_blank_note_behaviour() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1");
        let error = annotation_update_in(&mut fixture.conn, "ghost", Some("x".to_owned()))
            .expect_err("unknown id");
        assert_eq!(error.code, "not-found");

        // A note consisting only of whitespace means "no note": stored as None.
        let created = annotation_create_in(&mut fixture.conn, input("b1")).expect("highlight");
        let with_note =
            annotation_update_in(&mut fixture.conn, &created.id, Some("kalıcı".to_owned()))
                .expect("set");
        assert_eq!(with_note.note.as_deref(), Some("kalıcı"));
        let blank = annotation_update_in(&mut fixture.conn, &created.id, Some("  \n ".to_owned()))
            .expect("blank");
        assert_eq!(blank.note, None);
    }

    #[test]
    fn update_changes_only_the_note_through_the_ipc_core() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1");
        let created = annotation_create_in(&mut fixture.conn, input("b1")).expect("highlight");

        let updated = annotation_update_in(&mut fixture.conn, &created.id, Some("not".to_owned()))
            .expect("update");
        assert_eq!(
            updated,
            AnnotationSummary {
                note: Some("not".to_owned()),
                ..created
            },
            "çapa, renk, locator, anchored_hash, alıntı ve created_at aynı kalır"
        );
    }

    #[test]
    fn export_includes_updated_note() {
        let mut source = fixture();
        seed_book_with(&source.conn, "b1", "library", "q:b1", Some("hash-b1"));
        let created =
            annotation_create_in(&mut source.conn, page_note_input("b1", PAGE_ONLY_LOCATOR))
                .expect("page note");
        annotation_update_in(
            &mut source.conn,
            &created.id,
            Some("Zümrüt güncel not".to_owned()),
        )
        .expect("update");

        let json = export_annotations_in(&source.conn, "json", None).expect("json");
        let doc = from_json(&json).expect("the export must parse with the same schema");
        assert_eq!(doc.annotations.len(), 1);
        assert_eq!(
            doc.annotations[0].note.as_deref(),
            Some("Zümrüt güncel not")
        );
        assert_eq!(doc.annotations[0].kind, "page_note");

        let markdown =
            export_annotations_in(&source.conn, "markdown", Some("b1")).expect("markdown");
        assert!(
            markdown.contains("Zümrüt güncel not"),
            "markdown: {markdown}"
        );

        // Round-trip: the note imported into a new library has the current text.
        let mut target = fixture();
        seed_book_with(&target.conn, "b1", "library", "q:b1", Some("hash-b1"));
        import_annotations_in(&mut target.conn, &json).expect("import");
        let listed = annotation_list_in(&target.conn, "b1").expect("list");
        assert_eq!(listed[0].note.as_deref(), Some("Zümrüt güncel not"));
    }

    #[test]
    fn progress_save_and_get_round_trip_and_overwrite() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1");

        progress_save_in(
            &mut fixture.conn,
            "b1",
            r#"{"v":1,"type":"pdf","page":3}"#,
            "q:b1",
            0.3,
            Some("1".to_owned()),
        )
        .expect("first save");
        let stored = progress_get_in(&fixture.conn, "b1")
            .expect("get")
            .expect("row exists");
        assert_eq!(stored.locator_json, r#"{"v":1,"type":"pdf","page":3}"#);
        assert_eq!(stored.percent, 0.3);
        assert_eq!(stored.page_label.as_deref(), Some("1"));
        assert_eq!(stored.anchored_hash, "q:b1");

        progress_save_in(
            &mut fixture.conn,
            "b1",
            r#"{"v":1,"type":"pdf","page":7}"#,
            "q:b1",
            0.7,
            None,
        )
        .expect("second save");
        let stored = progress_get_in(&fixture.conn, "b1")
            .expect("get")
            .expect("row exists");
        assert_eq!(stored.locator_json, r#"{"v":1,"type":"pdf","page":7}"#);
        assert_eq!(stored.percent, 0.7);
        assert_eq!(stored.page_label, None);
    }

    #[test]
    fn progress_save_rejects_unknown_books_and_invalid_values() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1");

        let unknown = progress_save_in(
            &mut fixture.conn,
            "ghost",
            r#"{"v":1,"type":"pdf","page":1}"#,
            "q:ghost",
            0.1,
            None,
        )
        .expect_err("no book");
        assert_eq!(unknown.code, "not-found");

        let bad_locator = progress_save_in(&mut fixture.conn, "b1", "{}", "q:b1", 0.1, None)
            .expect_err("locator");
        assert_eq!(bad_locator.code, "invalid-locator");

        let bad_percent = progress_save_in(
            &mut fixture.conn,
            "b1",
            r#"{"v":1,"type":"pdf","page":1}"#,
            "q:b1",
            1.5,
            None,
        )
        .expect_err("percent");
        assert_eq!(bad_percent.code, "invalid-argument");

        let bad_hash = progress_save_in(
            &mut fixture.conn,
            "b1",
            r#"{"v":1,"type":"pdf","page":1}"#,
            "",
            0.1,
            None,
        )
        .expect_err("hash");
        assert_eq!(bad_hash.code, "invalid-argument");
        assert!(progress_get_in(&fixture.conn, "b1").expect("get").is_none());
        assert!(
            progress_get_in(&fixture.conn, "ghost")
                .expect("get")
                .is_none()
        );
    }

    #[test]
    fn progress_save_feeds_furthest_read_and_bounds_ai_context() {
        use booksmith_core::ai::{AiErrorCode, ContextChunk, check_context_bound};
        use booksmith_store::memory::get_furthest_read;

        let mut fixture = fixture();
        seed_book(&fixture.conn, "pdf-book");
        seed_book(&fixture.conn, "epub-book");

        // PDF: page 10 -> 0-based ord 9; progress and furthest are fed together.
        progress_save_in(
            &mut fixture.conn,
            "pdf-book",
            r#"{"v":1,"type":"pdf","page":10}"#,
            "q:pdf-book",
            0.2,
            None,
        )
        .expect("pdf save");
        assert_eq!(
            get_furthest_read(&fixture.conn, "pdf-book").expect("get"),
            Some((r#"{"v":1,"type":"pdf","page":10}"#.to_owned(), 9))
        );

        // A backward jump (page 10 -> 3) does not lower furthest.
        progress_save_in(
            &mut fixture.conn,
            "pdf-book",
            r#"{"v":1,"type":"pdf","page":3}"#,
            "q:pdf-book",
            0.1,
            None,
        )
        .expect("pdf back");
        assert_eq!(
            get_furthest_read(&fixture.conn, "pdf-book").expect("get"),
            Some((r#"{"v":1,"type":"pdf","page":10}"#.to_owned(), 9)),
            "geri atlama furthest_ord'u düşürmez"
        );
        assert_eq!(
            progress_get_in(&fixture.conn, "pdf-book")
                .expect("get progress")
                .expect("row")
                .locator_json,
            r#"{"v":1,"type":"pdf","page":3}"#,
            "okuma konumu geri gelir, sınır değişmez"
        );

        // EPUB: spine 5 -> 0-based ord 4.
        progress_save_in(
            &mut fixture.conn,
            "epub-book",
            r#"{"v":1,"type":"epub","spine":5,"start":0,"end":0}"#,
            "q:epub-book",
            0.4,
            None,
        )
        .expect("epub save");
        assert_eq!(
            get_furthest_read(&fixture.conn, "epub-book").expect("get"),
            Some((
                r#"{"v":1,"type":"epub","spine":5,"start":0,"end":0}"#.to_owned(),
                4
            ))
        );

        // check_context_bound is fed from the same axis: ord <= furthest is accepted,
        // ord > furthest rejects the whole request.
        let furthest = |book: &str| {
            get_furthest_read(&fixture.conn, book)
                .expect("get")
                .map(|(_, ord)| ord)
        };
        let chunk = |book: &str, ord: i64| ContextChunk {
            book_id: book.to_owned(),
            ord,
            locator: "p. 1".to_owned(),
            text: "Synthetic sentence.".to_owned(),
        };
        assert_eq!(
            check_context_bound(&[chunk("pdf-book", 9), chunk("epub-book", 4)], furthest),
            Ok(())
        );
        assert_eq!(
            check_context_bound(&[chunk("pdf-book", 10)], furthest),
            Err(AiErrorCode::SpoilerBound)
        );
        assert_eq!(
            check_context_bound(&[chunk("epub-book", 5)], furthest),
            Err(AiErrorCode::SpoilerBound)
        );
    }

    // ------------------------------------------------------------ Export/import

    #[test]
    fn export_scope_is_library_books_and_annotated_opened_books() {
        let mut fixture = fixture();
        seed_book_with(&fixture.conn, "lib-1", "library", "q:lib", None);
        seed_book_with(&fixture.conn, "opened-1", "opened", "q:open1", None);
        seed_book_with(&fixture.conn, "opened-2", "opened", "q:open2", None);
        annotation_create_in(
            &mut fixture.conn,
            AnnotationInput {
                book_id: "opened-1".to_owned(),
                kind: "highlight".to_owned(),
                color: Some("yellow".to_owned()),
                quote: Some("Işık".to_owned()),
                note: None,
                locator_json: LOCATOR.to_owned(),
                anchored_hash: "q:open1".to_owned(),
            },
        )
        .expect("annotation");

        let doc = export_doc_in(&fixture.conn, None).expect("export");
        let ids: Vec<&str> = doc.books.iter().map(|book| book.id.as_str()).collect();
        assert_eq!(
            ids,
            ["lib-1", "opened-1"],
            "sorted by id, opened-2 excluded"
        );
        assert_eq!(doc.annotations.len(), 1);
        assert_eq!(doc.annotations[0].book_id, "opened-1");
        assert_eq!(doc.schema, EXPORT_SCHEMA);
        assert_eq!(doc.version, EXPORT_VERSION);
        assert_eq!(doc.app_version, env!("CARGO_PKG_VERSION"));

        let single = export_doc_in(&fixture.conn, Some("opened-2")).expect("single");
        assert_eq!(
            single.books.len(),
            1,
            "explicit book ignores the origin filter"
        );
        assert_eq!(single.books[0].id, "opened-2");
        assert!(matches!(
            export_doc_in(&fixture.conn, Some("ghost")).expect_err("unknown"),
            IpcError { ref code, .. } if code == "not-found"
        ));
    }

    // A book that is `opened` with only tombstones must not enter the default export
    // with its title/file name. Since the schema requires the `ExportBook.title`/`file_name`
    // fields, an identity-only book row cannot be written;
    // so the book (and its tombstone) is left out of the default document.
    #[test]
    fn export_scope_ignores_tombstone_only_opened_books() {
        let mut fixture = fixture();
        seed_book_with(&fixture.conn, "opened-dead", "opened", "q:dead", None);
        seed_book_with(&fixture.conn, "opened-live", "opened", "q:live", None);
        seed_book_with(&fixture.conn, "lib-tomb", "library", "q:lib", None);

        let dead =
            annotation_create_in(&mut fixture.conn, input("opened-dead")).expect("dead note");
        annotation_delete_in(&mut fixture.conn, &dead.id).expect("tombstone");
        annotation_create_in(&mut fixture.conn, input("opened-live")).expect("live note");
        let lib = annotation_create_in(&mut fixture.conn, input("lib-tomb")).expect("library note");
        annotation_delete_in(&mut fixture.conn, &lib.id).expect("library tombstone");

        let doc = export_doc_in(&fixture.conn, None).expect("export");
        let ids: Vec<&str> = doc.books.iter().map(|book| book.id.as_str()).collect();
        assert_eq!(
            ids,
            ["lib-tomb", "opened-live"],
            "tombstone-only opened book stays out; library book stays in"
        );
        assert!(
            !doc.books.iter().any(|book| book.id == "opened-dead"),
            "tombstone-only book title/file name must not leak"
        );
        assert!(
            !doc.annotations
                .iter()
                .any(|annotation| annotation.book_id == "opened-dead"),
            "its tombstone has no book row to attach to in the export"
        );
        assert!(
            doc.annotations
                .iter()
                .any(|annotation| annotation.book_id == "lib-tomb"
                    && annotation.deleted_at.is_some()),
            "library tombstones still round-trip"
        );
    }

    #[test]
    fn export_json_and_markdown_paths_and_their_guards() {
        let mut fixture = fixture();
        seed_book_with(&fixture.conn, "b1", "library", "q:b1", Some("hash-b1"));
        annotation_create_in(&mut fixture.conn, input("b1")).expect("annotation");

        let json = export_annotations_in(&fixture.conn, "json", None).expect("json");
        let doc = from_json(&json).expect("the export must parse with the same schema");
        assert_eq!(doc.books.len(), 1);
        assert_eq!(doc.annotations.len(), 1);
        assert_eq!(doc.annotations[0].locator["page"], 3);

        let markdown =
            export_annotations_in(&fixture.conn, "markdown", Some("b1")).expect("markdown");
        assert!(markdown.contains("title: \"Book b1\""));
        assert!(markdown.contains("### Sayfa 3"));
        assert!(markdown.contains("[BookSmith](booksmith://open?book=hash-b1&loc="));
        assert!(markdown.contains("Işık"));

        for (format, book) in [("markdown", None), ("csv", None), ("csv", Some("b1"))] {
            let error = export_annotations_in(&fixture.conn, format, book).expect_err("guard");
            assert_eq!(error.code, "invalid-argument", "format {format}");
        }
        let unknown = export_annotations_in(&fixture.conn, "markdown", Some("ghost"))
            .expect_err("unknown book");
        assert_eq!(unknown.code, "not-found");
    }

    #[test]
    fn export_carries_tombstones_and_markdown_omits_them() {
        let mut fixture = fixture();
        seed_book_with(&fixture.conn, "b1", "library", "q:b1", None);
        let created = annotation_create_in(&mut fixture.conn, input("b1")).expect("annotation");
        annotation_delete_in(&mut fixture.conn, &created.id).expect("delete");

        let json = export_annotations_in(&fixture.conn, "json", None).expect("json");
        let doc = from_json(&json).expect("parse");
        assert_eq!(doc.annotations.len(), 1, "tombstone is exported");
        assert!(
            doc.annotations[0].deleted_at.is_some(),
            "deleted_at must be carried"
        );

        let markdown =
            export_annotations_in(&fixture.conn, "markdown", Some("b1")).expect("markdown");
        assert!(
            !markdown.contains("Işık"),
            "tombstone stays out of Markdown"
        );
    }

    #[test]
    fn import_annotations_restores_into_a_fresh_library_and_is_idempotent() {
        let mut source = fixture();
        seed_book_with(&source.conn, "b1", "library", "q:b1", Some("hash-b1"));
        annotation_create_in(&mut source.conn, input("b1")).expect("annotation");
        progress_save_in(
            &mut source.conn,
            "b1",
            r#"{"v":1,"type":"pdf","page":5}"#,
            "q:b1",
            0.5,
            Some("5".to_owned()),
        )
        .expect("progress");
        let json = export_annotations_in(&source.conn, "json", None).expect("json");

        let mut target = fixture();
        seed_book_with(&target.conn, "b1", "library", "q:b1", Some("hash-b1"));
        let first = import_annotations_in(&mut target.conn, &json).expect("import");
        assert_eq!(first.annotations_added, 1);
        assert_eq!(first.progress_updated, 1);
        assert_eq!(
            annotation_list_in(&target.conn, "b1").expect("list").len(),
            1
        );
        assert_eq!(
            progress_get_in(&target.conn, "b1")
                .expect("progress")
                .expect("row")
                .percent,
            0.5
        );

        let second = import_annotations_in(&mut target.conn, &json).expect("second import");
        assert_eq!(second.annotations_added, 0, "idempotent");
        assert_eq!(second.annotations_skipped, 1);
        assert_eq!(second.progress_updated, 0);
    }

    #[test]
    fn import_rejects_malformed_documents_without_writing() {
        let mut fixture = fixture();
        seed_book_with(&fixture.conn, "b1", "library", "q:b1", None);

        for broken in [
            "not json",
            r#"{"schema":"booksmith.export","version":9}"#,
            r#"{"schema":"other","version":1}"#,
        ] {
            let error = import_annotations_in(&mut fixture.conn, broken).expect_err("rejected");
            assert_eq!(error.code, "invalid-import", "input {broken}");
        }
        assert!(
            annotation_list_in(&fixture.conn, "b1")
                .expect("list")
                .is_empty(),
            "rejected imports must not write"
        );
    }

    #[test]
    fn search_annotations_folds_turkish_case_and_caps_input() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1");
        for (quote, note) in [
            ("\u{130}stanbul'da bir \u{131}\u{15f}\u{131}k", None),
            ("ISPARTA g\u{fc}lleri", Some("Not: Isparta".to_owned())),
            ("alakas\u{131}z", None),
        ] {
            let mut item = input("b1");
            item.quote = Some(quote.to_owned());
            item.note = note;
            annotation_create_in(&mut fixture.conn, item).expect("create");
        }

        // \u{130}/I/\u{131}: all fold to the same term.
        for query in ["istanbul", "\u{130}STANBUL", "ISTANBUL", "  \u{130}stan "] {
            let hits = search_annotations_in(&fixture.conn, query).expect(query);
            assert_eq!(hits.len(), 1, "{query}");
            assert_eq!(hits[0].book_id, "b1");
            assert_eq!(
                hits[0].quote.as_deref(),
                Some("\u{130}stanbul'da bir \u{131}\u{15f}\u{131}k"),
                "özgün (katlanmamış) metin döner"
            );
        }
        assert_eq!(
            search_annotations_in(&fixture.conn, "isparta")
                .expect("isparta")
                .len(),
            1,
            "quote ve note ayrı satırda değil, tek notta"
        );
        assert_eq!(
            search_annotations_in(&fixture.conn, "\u{131}\u{15f}\u{131}")
                .expect("isi")
                .len(),
            1,
            "\u{131}\u{15f}\u{131}k \u{2192} \u{131}\u{15f}\u{131}"
        );

        // Plain text, not FTS5 syntax: disruptive input does not raise errors.
        for hostile in ["\"", "c++", "-", "OR", "a AND (", "*"] {
            assert!(
                search_annotations_in(&fixture.conn, hostile).is_ok(),
                "{hostile}"
            );
        }
        assert!(
            search_annotations_in(&fixture.conn, "   ")
                .expect("blank")
                .is_empty()
        );
        assert_eq!(
            search_annotations_in(&fixture.conn, &"a".repeat(MAX_SEARCH_QUERY_BYTES + 1))
                .expect_err("too long")
                .code,
            "invalid-argument"
        );
    }
}
