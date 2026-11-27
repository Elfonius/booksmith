//! Export: canonical JSON v2 (v1 is importable), a Markdown derivative and import
//! validation.
//!
//! This module is pure: no files, SQL or UI. The JSON schema is the single
//! source of truth; `ExportDoc` field names match the documented export schema
//! one to one and the TS types are generated from this file with `#[ts(export)]` (ADR-011).
//!
//! ## JSON schema
//!
//! - `books`: `id, content_hash, quick_hash, file_name, file_size, format,
//!   title, author, series, volume`. `quick_hash` does not appear in the schema's
//!   example but is carried per the field-mapping rule (it is not on the
//!   list of deliberate omissions); the Markdown backlink uses it to build the
//!   `q:<quick_hash>` id when `content_hash` is absent.
//!   Machine-specific `file_path`, `path_key`, `file_id`, `file_mtime`,
//!   `cover_path`, `cover_kind` are **deliberately left out**.
//! - `progress`: `book_id, locator, anchored_hash, percent, page_label,
//!   updated_at, next_note, next_note_at`. `locator` **is an object**; not
//!   JSON text inside JSON. `next_note`/`next_note_at` arrive in v2
//!   ("note for later": a single line the user wrote themselves,
//!   the data belongs to the user); they are absent from a v1 file and rejected in v1.
//!   The `resume_snippet` sentence taken from the book is not exported.
//! - `annotations`: `id, book_id, kind, locator, anchored_hash, quote, note,
//!   color, style, tags, anchor_state, created_at, updated_at, deleted_at`.
//!   `deleted_at` is a tombstone: a deleted note cannot be restored.
//! - `shelves`, `book_shelves`, ... tables are not present yet; the schema is
//!   open to adding them in a future version (an unknown version is rejected).
//!
//! ## Import is untrusted input
//!
//! [`from_json`] enforces limits on size (<= 200 MB), nesting depth (<= 32), array length
//! (<= 1,000,000) and note/quote text (<= 100 KB); it rejects fields not in the
//! schema (`deny_unknown_fields`) and validates every `locator` against the
//! locator schema. The single-transaction rule lives on the store side
//! (`booksmith_store::import`).
//!
//! ## Markdown safety
//!
//! When note and quote text is written, raw HTML is escaped (`&`, `<`, `>`), Markdown
//! link/image syntax (`[`, `]`, `(`, `)`, `!`) is turned into plain text,
//! the `javascript:` scheme is neutralized, and control and bidi characters
//! (U+0000-U+001F, U+007F-U+009F, U+202A-U+202E, U+2066-U+2069 and invisible
//! format characters) are dropped. The only Markdown link the app generates
//! is the `booksmith://open?...` backlink at the end of each note.
//!
//! ## Markdown grouping
//!
//! Notes are grouped by section; if the locator has no `section` field, a
//! `Sayfa N` heading is used, in page order. `section` is an optional hint
//! added to the locator envelope (the EPUB section name); it is not invented when absent.

use std::fmt::Write as _;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

/// Name of the canonical JSON schema.
pub const EXPORT_SCHEMA: &str = "booksmith.export";

/// Schema version this crate produces (v2: `progress.next_note`).
pub const EXPORT_VERSION: u32 = 2;

/// Oldest schema version accepted on import (v1 files are readable).
pub const MIN_EXPORT_VERSION: u32 = 1;

/// Import file size limit.
pub const MAX_EXPORT_BYTES: usize = 200 * 1024 * 1024;

/// Nesting depth limit.
pub const MAX_NESTING_DEPTH: usize = 32;

/// Per-array item limit.
pub const MAX_ARRAY_ITEMS: usize = 1_000_000;

/// Note/quote text limit.
pub const MAX_TEXT_BYTES: usize = 100 * 1024;

const ALLOWED_KINDS: [&str; 4] = ["highlight", "region", "bookmark", "page_note"];
const ALLOWED_ANCHOR_STATES: [&str; 3] = ["ok", "repaired", "orphaned"];

/// Export and import errors. Messages carry no personal path; they state the field
/// name and the rule.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ExportError {
    /// Input exceeds the 200 MB limit.
    #[error("the export document is larger than 200 MB")]
    TooLarge,
    /// Input is nested deeper than allowed.
    #[error("the export document nests deeper than {MAX_NESTING_DEPTH} levels")]
    TooDeep,
    /// JSON could not be parsed or carries a field not in the schema.
    #[error("the export document is not valid JSON: {0}")]
    InvalidJson(String),
    /// The `schema` field is not `booksmith.export`.
    #[error("unsupported export schema: {0}")]
    UnsupportedSchema(String),
    /// Unknown (newer or corrupt) schema version.
    #[error("unsupported export version: {0}")]
    UnsupportedVersion(u32),
    /// Field validation failed (empty id, out-of-range ratio, long text, ...).
    #[error("invalid export field: {0}")]
    InvalidField(String),
    /// The locator does not match the locator schema.
    #[error("invalid locator: {0}")]
    InvalidLocator(String),
    /// Markdown needs a single book; the requested id is not in the document.
    #[error("book {0} is not in the export document")]
    BookNotFound(String),
}

/// The canonical export document. Field order is the key order
/// in the JSON; serde writes fields in declaration order (deterministic output).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct ExportDoc {
    pub schema: String,
    pub version: u32,
    pub exported_at: String,
    pub app_version: String,
    #[serde(default)]
    pub books: Vec<ExportBook>,
    #[serde(default)]
    pub progress: Vec<ExportProgress>,
    #[serde(default)]
    pub annotations: Vec<ExportAnnotation>,
}

/// `books` entry: the non-machine-specific columns of the books table.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, Default)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct ExportBook {
    pub id: String,
    /// Full content hash; `None` if not yet computed.
    pub content_hash: Option<String>,
    /// Quick hash: for the Markdown id and import matching.
    pub quick_hash: String,
    pub file_name: String,
    /// Bytes. A number in JSON; JS `number` represents it exactly up to 2^53.
    #[ts(type = "number")]
    pub file_size: i64,
    pub format: String,
    pub title: String,
    pub author: Option<String>,
    pub series: Option<String>,
    pub volume: Option<String>,
}

/// `progress` entry: a `reading_progress` row, with the locator as an **object**.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, Default)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct ExportProgress {
    pub book_id: String,
    /// The locator envelope; not JSON text inside JSON.
    #[ts(type = "Record<string, unknown>")]
    pub locator: Value,
    pub anchored_hash: String,
    /// Progress ratio between 0..1.
    pub percent: f64,
    pub page_label: Option<String>,
    pub updated_at: String,
    /// "Note for later" (v2): the single line the user left; `None` if absent.
    #[serde(default)]
    pub next_note: Option<String>,
    /// When `next_note` was left (RFC 3339); must be set if `next_note` exists.
    #[serde(default)]
    pub next_note_at: Option<String>,
}

/// `annotations` entry: an `annotations` row + tags + tombstone.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, Default)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct ExportAnnotation {
    pub id: String,
    pub book_id: String,
    /// `highlight`, `region`, `bookmark`, `page_note`.
    pub kind: String,
    #[ts(type = "Record<string, unknown>")]
    pub locator: Value,
    pub anchored_hash: String,
    pub quote: Option<String>,
    pub note: Option<String>,
    pub color: Option<String>,
    pub style: Option<String>,
    /// Tags (empty for now; `annotation_tags` comes later).
    pub tags: Vec<String>,
    /// `ok`, `repaired`, `orphaned`.
    pub anchor_state: String,
    pub created_at: String,
    pub updated_at: String,
    /// Tombstone: if set, the note is deleted.
    pub deleted_at: Option<String>,
}

/// Import report. `books_added` is currently 0: a book row needs
/// a file path and the export carries none (privacy); unmatched books and the
/// records tied to them are skipped and counted. The file-picking flow comes later.
/// `tombstones` is the number of deleted notes imported; no record is
/// silently dropped.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, Default)]
#[serde(deny_unknown_fields)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct ImportReport {
    pub books_added: u32,
    pub books_skipped: u32,
    pub annotations_added: u32,
    pub annotations_skipped: u32,
    pub tombstones: u32,
    pub progress_updated: u32,
    pub progress_skipped: u32,
}

/// Canonical JSON text: fixed key order, readable indentation, trailing newline.
///
/// Gives deterministic output: the same document is always the same string.
/// The side producing an [`ExportDoc`] keeps `percent` finite (the store and
/// validation guarantee it), so serialization does not fail.
pub fn to_json(doc: &ExportDoc) -> String {
    let mut json = serde_json::to_string_pretty(doc).expect("export documents always serialize");
    json.push('\n');
    json
}

/// Validates and parses JSON text (the import rules).
///
/// Limits are applied **before** parsing: input over 200 MB or deeper than
/// 32 levels is never parsed. Fields not in the schema are rejected with
/// `deny_unknown_fields`; the version and schema name are validated separately.
pub fn from_json(input: &str) -> Result<ExportDoc, ExportError> {
    if input.len() > MAX_EXPORT_BYTES {
        return Err(ExportError::TooLarge);
    }
    if json_depth(input) > MAX_NESTING_DEPTH {
        return Err(ExportError::TooDeep);
    }
    let doc: ExportDoc =
        serde_json::from_str(input).map_err(|error| ExportError::InvalidJson(error.to_string()))?;
    validate_doc(&doc)?;
    Ok(doc)
}

/// Markdown notebook for a single book (Obsidian/Logseq compatible).
///
/// YAML front matter (`title`, `author`, `format`, `exported_at`, `tags`) + highlights
/// grouped by section (or by page if absent). At the end of each note is the single link
/// the app generates: `booksmith://open?book=<id>&loc=<encoded>`.
/// Deleted notes (tombstones) are not written to Markdown.
pub fn to_markdown(doc: &ExportDoc, book_id: &str) -> Result<String, ExportError> {
    let book = doc
        .books
        .iter()
        .find(|book| book.id == book_id)
        .ok_or_else(|| ExportError::BookNotFound(book_id.to_owned()))?;
    let identity = book_identity(book);

    let mut notes: Vec<&ExportAnnotation> = doc
        .annotations
        .iter()
        .filter(|annotation| annotation.book_id == book_id && annotation.deleted_at.is_none())
        .collect();
    notes.sort_by(|left, right| {
        locator_page(&left.locator)
            .cmp(&locator_page(&right.locator))
            .then_with(|| left.created_at.cmp(&right.created_at))
            .then_with(|| left.id.cmp(&right.id))
    });

    let tags = collect_tags(&notes);
    let mut out = String::new();
    out.push_str("---\n");
    let _ = writeln!(out, "title: {}", yaml_string(&book.title));
    let _ = writeln!(
        out,
        "author: {}",
        yaml_string(book.author.as_deref().unwrap_or(""))
    );
    let _ = writeln!(out, "format: {}", yaml_string(&book.format));
    let _ = writeln!(out, "exported_at: {}", yaml_string(&doc.exported_at));
    if tags.is_empty() {
        out.push_str("tags: []\n");
    } else {
        out.push_str("tags:\n");
        for tag in &tags {
            let _ = writeln!(out, "  - {}", yaml_string(tag));
        }
    }
    out.push_str("---\n\n");

    for group in group_notes(&notes) {
        let _ = writeln!(out, "### {}", group.heading);
        out.push('\n');
        for annotation in group.notes {
            push_annotation(&mut out, annotation, &identity);
        }
    }
    Ok(out)
}

// ------------------------------------------------------------------ JSON validation

fn validate_doc(doc: &ExportDoc) -> Result<(), ExportError> {
    if doc.schema != EXPORT_SCHEMA {
        return Err(ExportError::UnsupportedSchema(doc.schema.clone()));
    }
    if !(MIN_EXPORT_VERSION..=EXPORT_VERSION).contains(&doc.version) {
        return Err(ExportError::UnsupportedVersion(doc.version));
    }
    require_text("exported_at", &doc.exported_at, 128)?;
    require_text("app_version", &doc.app_version, 128)?;
    if doc.books.len() > MAX_ARRAY_ITEMS
        || doc.progress.len() > MAX_ARRAY_ITEMS
        || doc.annotations.len() > MAX_ARRAY_ITEMS
    {
        return Err(ExportError::InvalidField(format!(
            "an array is larger than {MAX_ARRAY_ITEMS} items"
        )));
    }

    for book in &doc.books {
        require_text("books.id", &book.id, 256)?;
        require_text("books.quick_hash", &book.quick_hash, 256)?;
        require_text("books.file_name", &book.file_name, 1024)?;
        require_text("books.format", &book.format, 32)?;
        require_text("books.title", &book.title, MAX_TEXT_BYTES)?;
        if book.file_size < 0 {
            return Err(ExportError::InvalidField(
                "books.file_size must not be negative".to_owned(),
            ));
        }
        for (field, value) in [
            ("books.content_hash", book.content_hash.as_deref()),
            ("books.author", book.author.as_deref()),
            ("books.series", book.series.as_deref()),
            ("books.volume", book.volume.as_deref()),
        ] {
            check_optional_text(field, value)?;
        }
    }

    for progress in &doc.progress {
        require_text("progress.book_id", &progress.book_id, 256)?;
        require_text("progress.anchored_hash", &progress.anchored_hash, 256)?;
        require_text("progress.updated_at", &progress.updated_at, 128)?;
        check_optional_text("progress.page_label", progress.page_label.as_deref())?;
        check_optional_text("progress.next_note", progress.next_note.as_deref())?;
        check_optional_text("progress.next_note_at", progress.next_note_at.as_deref())?;
        if doc.version < 2 && (progress.next_note.is_some() || progress.next_note_at.is_some()) {
            return Err(ExportError::InvalidField(
                "progress.next_note needs export version 2".to_owned(),
            ));
        }
        if progress.next_note.is_some() && progress.next_note_at.is_none() {
            return Err(ExportError::InvalidField(
                "progress.next_note_at is required with next_note".to_owned(),
            ));
        }
        if !progress.percent.is_finite() || !(0.0..=1.0).contains(&progress.percent) {
            return Err(ExportError::InvalidField(
                "progress.percent must be within 0..1".to_owned(),
            ));
        }
        validate_locator(&progress.locator)?;
    }

    for annotation in &doc.annotations {
        require_text("annotations.id", &annotation.id, 256)?;
        require_text("annotations.book_id", &annotation.book_id, 256)?;
        require_text("annotations.anchored_hash", &annotation.anchored_hash, 256)?;
        require_text("annotations.created_at", &annotation.created_at, 128)?;
        require_text("annotations.updated_at", &annotation.updated_at, 128)?;
        if !ALLOWED_KINDS.contains(&annotation.kind.as_str()) {
            return Err(ExportError::InvalidField(format!(
                "annotations.kind {:?} is not supported",
                annotation.kind
            )));
        }
        if !ALLOWED_ANCHOR_STATES.contains(&annotation.anchor_state.as_str()) {
            return Err(ExportError::InvalidField(format!(
                "annotations.anchor_state {:?} is not supported",
                annotation.anchor_state
            )));
        }
        for (field, value) in [
            ("annotations.quote", annotation.quote.as_deref()),
            ("annotations.note", annotation.note.as_deref()),
            ("annotations.color", annotation.color.as_deref()),
            ("annotations.style", annotation.style.as_deref()),
            ("annotations.deleted_at", annotation.deleted_at.as_deref()),
        ] {
            check_optional_text(field, value)?;
        }
        if annotation.tags.len() > MAX_ARRAY_ITEMS {
            return Err(ExportError::InvalidField(
                "annotations.tags is too long".to_owned(),
            ));
        }
        for tag in &annotation.tags {
            require_text("annotations.tags[]", tag, MAX_TEXT_BYTES)?;
        }
        validate_locator(&annotation.locator)?;
        // Region note: `kind` and the `region` rectangle are validated together.
        crate::locator::validate_region_locator(&annotation.kind, &annotation.locator)
            .map_err(|message| ExportError::InvalidLocator(message.to_owned()))?;
    }
    Ok(())
}

fn require_text(field: &str, value: &str, max: usize) -> Result<(), ExportError> {
    if value.is_empty() {
        return Err(ExportError::InvalidField(format!("{field} is empty")));
    }
    if value.len() > max {
        return Err(ExportError::InvalidField(format!(
            "{field} is larger than {max} bytes"
        )));
    }
    Ok(())
}

fn check_optional_text(field: &str, value: Option<&str>) -> Result<(), ExportError> {
    match value {
        None => Ok(()),
        Some(text) if text.is_empty() && field.ends_with("deleted_at") => {
            Err(ExportError::InvalidField(format!("{field} is empty")))
        }
        Some(text) if text.len() > MAX_TEXT_BYTES => Err(ExportError::InvalidField(format!(
            "{field} is larger than {MAX_TEXT_BYTES} bytes"
        ))),
        Some(_) => Ok(()),
    }
}

/// Deepest nesting level of the JSON text (strings are not counted).
fn json_depth(input: &str) -> usize {
    let mut depth = 0usize;
    let mut deepest = 0usize;
    let mut in_string = false;
    let mut escaped = false;
    for ch in input.chars() {
        if in_string {
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            continue;
        }
        match ch {
            '"' => in_string = true,
            '{' | '[' => {
                depth += 1;
                deepest = deepest.max(depth);
            }
            '}' | ']' => depth = depth.saturating_sub(1),
            _ => {}
        }
    }
    deepest
}

// ------------------------------------------------------------------ Locator

const PDF_LOCATOR_KEYS: [&str; 12] = [
    "v",
    "type",
    "page",
    "ratio",
    "page_label",
    "page_size",
    "rotation",
    "segments",
    "region",
    "quote",
    "prefix",
    "suffix",
];
const EPUB_LOCATOR_KEYS: [&str; 7] = ["v", "type", "spine", "start", "end", "quote", "ratio"];
const COMIC_LOCATOR_KEYS: [&str; 9] = [
    "v",
    "type",
    "page",
    "ratio",
    "page_entry",
    "page_size",
    "region",
    "quote",
    "bookmark",
];
/// Plain text/Markdown locator: an in-page character range (`start`/`end`,
/// TS UTF-16 offsets) and optional `quote`/`ratio`. `page` is required.
const TEXT_LOCATOR_KEYS: [&str; 7] = ["v", "type", "page", "start", "end", "quote", "ratio"];
const SECTION_KEY: &str = "section";
const RECT_KEYS: [&str; 4] = ["x", "y", "w", "h"];
const TEXT_KEYS: [&str; 3] = ["quote", "prefix", "suffix"];

/// Validates the locator envelope against the locator schema.
///
/// `section` is an optional hint (Markdown grouping); other unknown
/// fields are rejected (`import_rejects_unknown_locator_fields`).
fn validate_locator(locator: &Value) -> Result<(), ExportError> {
    let object = locator
        .as_object()
        .ok_or_else(|| ExportError::InvalidLocator("locator must be an object".to_owned()))?;
    if object.get("v").and_then(Value::as_i64) != Some(1) {
        return Err(ExportError::InvalidLocator(
            "locator version must be 1".to_owned(),
        ));
    }
    let kind = object
        .get("type")
        .and_then(Value::as_str)
        .ok_or_else(|| ExportError::InvalidLocator("locator type is required".to_owned()))?;
    let allowed: &[&str] = match kind {
        "pdf" => &PDF_LOCATOR_KEYS,
        "epub" => &EPUB_LOCATOR_KEYS,
        "comic" => &COMIC_LOCATOR_KEYS,
        "text" => &TEXT_LOCATOR_KEYS,
        other => {
            return Err(ExportError::InvalidLocator(format!(
                "locator type {other:?} is not supported"
            )));
        }
    };
    for key in object.keys() {
        if key != SECTION_KEY && !allowed.contains(&key.as_str()) {
            return Err(ExportError::InvalidLocator(format!(
                "locator field {key:?} is not supported"
            )));
        }
    }
    if let Some(section) = object.get(SECTION_KEY) {
        let section = section.as_str().ok_or_else(|| {
            ExportError::InvalidLocator("locator section must be text".to_owned())
        })?;
        if section.len() > MAX_TEXT_BYTES {
            return Err(ExportError::InvalidLocator(
                "locator section is too long".to_owned(),
            ));
        }
    }
    for key in TEXT_KEYS {
        if let Some(value) = object.get(key) {
            match value {
                Value::Null => {}
                Value::String(text) if text.len() <= MAX_TEXT_BYTES => {}
                _ => {
                    return Err(ExportError::InvalidLocator(format!(
                        "locator {key} must be text or null"
                    )));
                }
            }
        }
    }

    // `ratio`: in-page position in continuous mode (0..1); only for fixed-page types.
    if let Some(ratio) = object.get("ratio")
        && !ratio
            .as_f64()
            .is_some_and(|value| value.is_finite() && (0.0..=1.0).contains(&value))
    {
        return Err(ExportError::InvalidLocator(
            "locator ratio must be within 0..1".to_owned(),
        ));
    }

    match kind {
        "pdf" => {
            validate_page(object)?;
            validate_page_size(object)?;
            if let Some(rotation) = object.get("rotation")
                && !rotation.as_f64().is_some_and(f64::is_finite)
            {
                return Err(ExportError::InvalidLocator(
                    "locator rotation must be a number".to_owned(),
                ));
            }
            if let Some(page_label) = object.get("page_label")
                && !page_label.is_null()
                && page_label.as_str().is_none()
            {
                return Err(ExportError::InvalidLocator(
                    "locator page_label must be text".to_owned(),
                ));
            }
            if let Some(segments) = object.get("segments") {
                validate_segments(segments)?;
            }
            if let Some(region) = object.get("region") {
                validate_rect(region)?;
            }
        }
        "epub" => {
            // Section = spine order; start/end is a character range in the cleaned
            // section text (first inclusive, last exclusive). Progress/bookmark/page note carry 0..0.
            let spine = object.get("spine").and_then(Value::as_i64).ok_or_else(|| {
                ExportError::InvalidLocator("epub locator spine is required".to_owned())
            })?;
            if spine < 1 {
                return Err(ExportError::InvalidLocator(
                    "epub locator spine must be at least 1".to_owned(),
                ));
            }
            let start = object.get("start").and_then(Value::as_i64).ok_or_else(|| {
                ExportError::InvalidLocator("epub locator start is required".to_owned())
            })?;
            let end = object.get("end").and_then(Value::as_i64).ok_or_else(|| {
                ExportError::InvalidLocator("epub locator end is required".to_owned())
            })?;
            if start < 0 || end < start {
                return Err(ExportError::InvalidLocator(
                    "epub locator range must satisfy 0 <= start <= end".to_owned(),
                ));
            }
        }
        "comic" => {
            validate_page(object)?;
            if let Some(entry) = object.get("page_entry")
                && entry.as_str().is_none()
            {
                return Err(ExportError::InvalidLocator(
                    "comic locator page_entry must be text".to_owned(),
                ));
            }
            validate_page_size(object)?;
            if let Some(region) = object.get("region") {
                validate_rect(region)?;
            }
            if let Some(bookmark) = object.get("bookmark")
                && bookmark.as_bool().is_none()
            {
                return Err(ExportError::InvalidLocator(
                    "comic locator bookmark must be a boolean".to_owned(),
                ));
            }
            if let Some(quote) = object.get("quote")
                && !quote.is_null()
            {
                return Err(ExportError::InvalidLocator(
                    "comic locator quote must be null".to_owned(),
                ));
            }
        }
        "text" => {
            validate_page(object)?;
            // Progress/bookmark/page note carry only a page; if there is a selection
            // `start`/`end` come together and 0 <= start <= end must hold.
            if object.contains_key("start") || object.contains_key("end") {
                let start = object.get("start").and_then(Value::as_i64).ok_or_else(|| {
                    ExportError::InvalidLocator("text locator start must be an integer".to_owned())
                })?;
                let end = object.get("end").and_then(Value::as_i64).ok_or_else(|| {
                    ExportError::InvalidLocator("text locator end must be an integer".to_owned())
                })?;
                if start < 0 || end < start {
                    return Err(ExportError::InvalidLocator(
                        "text locator range must satisfy 0 <= start <= end".to_owned(),
                    ));
                }
            }
        }
        _ => unreachable!("kind was matched above"),
    }
    Ok(())
}

fn validate_page(object: &serde_json::Map<String, Value>) -> Result<(), ExportError> {
    let page = object
        .get("page")
        .and_then(Value::as_i64)
        .ok_or_else(|| ExportError::InvalidLocator("locator page must be an integer".to_owned()))?;
    if page < 1 {
        return Err(ExportError::InvalidLocator(
            "locator page must be at least 1".to_owned(),
        ));
    }
    Ok(())
}

fn validate_page_size(object: &serde_json::Map<String, Value>) -> Result<(), ExportError> {
    let Some(size) = object.get("page_size") else {
        return Ok(());
    };
    let size = size.as_object().ok_or_else(|| {
        ExportError::InvalidLocator("locator page_size must be an object".to_owned())
    })?;
    for key in size.keys() {
        if key != "w" && key != "h" {
            return Err(ExportError::InvalidLocator(format!(
                "page_size field {key:?} is not supported"
            )));
        }
    }
    for key in ["w", "h"] {
        let dimension = size.get(key).and_then(Value::as_f64);
        if !dimension.is_some_and(|value| value.is_finite() && value > 0.0) {
            return Err(ExportError::InvalidLocator(
                "page_size must contain positive numbers".to_owned(),
            ));
        }
    }
    Ok(())
}

fn validate_segments(segments: &Value) -> Result<(), ExportError> {
    let segments = segments.as_array().ok_or_else(|| {
        ExportError::InvalidLocator("locator segments must be an array".to_owned())
    })?;
    if segments.len() > MAX_ARRAY_ITEMS {
        return Err(ExportError::InvalidLocator(
            "locator segments is too long".to_owned(),
        ));
    }
    for segment in segments {
        let segment = segment.as_object().ok_or_else(|| {
            ExportError::InvalidLocator("each segment must be an object".to_owned())
        })?;
        for key in segment.keys() {
            if key != "page" && key != "rects" {
                return Err(ExportError::InvalidLocator(format!(
                    "segment field {key:?} is not supported"
                )));
            }
        }
        let page = segment.get("page").and_then(Value::as_i64);
        if page.is_none_or(|page| page < 1) {
            return Err(ExportError::InvalidLocator(
                "segment page must be at least 1".to_owned(),
            ));
        }
        let rects = segment
            .get("rects")
            .and_then(Value::as_array)
            .ok_or_else(|| {
                ExportError::InvalidLocator("segment rects must be an array".to_owned())
            })?;
        for rect in rects {
            validate_rect(rect)?;
        }
    }
    Ok(())
}

fn validate_rect(rect: &Value) -> Result<(), ExportError> {
    let rect = rect
        .as_object()
        .ok_or_else(|| ExportError::InvalidLocator("region must be an object".to_owned()))?;
    if rect.len() != RECT_KEYS.len() {
        return Err(ExportError::InvalidLocator(
            "region must carry exactly x, y, w and h".to_owned(),
        ));
    }
    for key in RECT_KEYS {
        let value = rect.get(key).and_then(Value::as_f64);
        if !value.is_some_and(|value| value.is_finite() && (0.0..=1.0).contains(&value)) {
            return Err(ExportError::InvalidLocator(
                "region values must be within 0..1".to_owned(),
            ));
        }
    }
    Ok(())
}

// ------------------------------------------------------------------ Markdown

struct MarkdownGroup<'a> {
    key: String,
    heading: String,
    notes: Vec<&'a ExportAnnotation>,
}

fn group_notes<'a>(notes: &[&'a ExportAnnotation]) -> Vec<MarkdownGroup<'a>> {
    let mut groups: Vec<MarkdownGroup<'a>> = Vec::new();
    for note in notes {
        let (key, heading) = group_key(&note.locator);
        match groups.iter_mut().find(|group| group.key == key) {
            Some(group) => group.notes.push(note),
            None => groups.push(MarkdownGroup {
                key,
                heading,
                notes: vec![note],
            }),
        }
    }
    groups
}

fn group_key(locator: &Value) -> (String, String) {
    if let Some(section) = locator
        .get(SECTION_KEY)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|section| !section.is_empty())
    {
        return (format!("section:{section}"), sanitize_heading(section));
    }
    if let Some(spine) = locator.get("spine").and_then(Value::as_i64) {
        return (format!("spine:{spine}"), format!("Bölüm {spine}"));
    }
    match locator.get("page").and_then(Value::as_i64) {
        Some(page) => (format!("page:{page}"), format!("Sayfa {page}")),
        None => ("page:unknown".to_owned(), "Sayfa ?".to_owned()),
    }
}

fn locator_page(locator: &Value) -> i64 {
    locator
        .get("page")
        .and_then(Value::as_i64)
        .or_else(|| locator.get("spine").and_then(Value::as_i64))
        .unwrap_or(i64::MAX)
}

fn push_annotation(out: &mut String, annotation: &ExportAnnotation, identity: &str) {
    if let Some(quote) = annotation
        .quote
        .as_deref()
        .filter(|quote| !quote.is_empty())
    {
        push_blockquote(out, &sanitize_markdown_text(quote));
        out.push('\n');
    } else if annotation.kind == "region" {
        let page = locator_page(&annotation.locator);
        if page == i64::MAX {
            out.push_str("> [Bölge]\n\n");
        } else {
            let _ = writeln!(out, "> [Bölge, s. {page}]");
            out.push('\n');
        }
    }
    if let Some(note) = annotation.note.as_deref().filter(|note| !note.is_empty()) {
        out.push_str(&sanitize_markdown_text(note));
        out.push('\n');
        out.push('\n');
    }
    let _ = writeln!(out, "{}", backlink(identity, &annotation.locator));
    out.push('\n');
}

fn push_blockquote(out: &mut String, text: &str) {
    for line in text.split('\n') {
        out.push_str("> ");
        out.push_str(line);
        out.push('\n');
    }
}

fn backlink(identity: &str, locator: &Value) -> String {
    let locator_json = serde_json::to_string(locator).unwrap_or_else(|_| "{}".to_owned());
    format!(
        "[BookSmith](booksmith://open?book={}&loc={})",
        percent_encode(identity),
        percent_encode(&locator_json)
    )
}

fn book_identity(book: &ExportBook) -> String {
    match book.content_hash.as_deref().filter(|hash| !hash.is_empty()) {
        Some(hash) => hash.to_owned(),
        None => format!("q:{}", book.quick_hash),
    }
}

fn collect_tags(notes: &[&ExportAnnotation]) -> Vec<String> {
    let mut tags: Vec<String> = Vec::new();
    for note in notes {
        for tag in &note.tags {
            if !tags.iter().any(|existing| existing == tag) {
                tags.push(tag.clone());
            }
        }
    }
    tags.sort();
    tags
}

/// Makes note/quote text writable as Markdown.
fn sanitize_markdown_text(input: &str) -> String {
    let mut escaped = String::with_capacity(input.len());
    for ch in input.chars() {
        if is_removed_char(ch) {
            continue;
        }
        match ch {
            '&' => escaped.push_str("&amp;"),
            '<' => escaped.push_str("&lt;"),
            '>' => escaped.push_str("&gt;"),
            '[' => escaped.push_str("\\["),
            ']' => escaped.push_str("\\]"),
            '(' => escaped.push_str("\\("),
            ')' => escaped.push_str("\\)"),
            '!' => escaped.push_str("\\!"),
            other => escaped.push(other),
        }
    }
    neutralize_javascript_scheme(&escaped)
}

fn sanitize_heading(input: &str) -> String {
    sanitize_markdown_text(input).replace('\n', " ")
}

/// Control, invisible format and direction-changing (bidi) characters.
fn is_removed_char(ch: char) -> bool {
    matches!(
        ch,
        '\u{0000}'..='\u{0008}'
            | '\u{000B}'..='\u{000C}'
            | '\u{000D}'
            | '\u{000E}'..='\u{001F}'
            | '\u{007F}'..='\u{009F}'
            | '\u{200B}'..='\u{200F}'
            | '\u{202A}'..='\u{202E}'
            | '\u{2066}'..='\u{2069}'
            | '\u{FEFF}'
    )
}

/// Neutralizes the `javascript:` scheme: the colon is written as an HTML entity,
/// the visible text is preserved (`javascript&#58;`).
fn neutralize_javascript_scheme(input: &str) -> String {
    const SCHEME: &str = "javascript:";
    let lowered = input.to_ascii_lowercase();
    if !lowered.contains(SCHEME) {
        return input.to_owned();
    }
    let mut out = String::with_capacity(input.len() + 8);
    let mut index = 0;
    while index < input.len() {
        if lowered[index..].starts_with(SCHEME) {
            out.push_str(&input[index..index + SCHEME.len() - 1]);
            out.push_str("&#58;");
            index += SCHEME.len();
        } else {
            let ch = input[index..]
                .chars()
                .next()
                .expect("index is always on a character boundary");
            out.push(ch);
            index += ch.len_utf8();
        }
    }
    out
}

/// YAML front matter value: double-quoted, escaped, single line.
fn yaml_string(value: &str) -> String {
    let mut out = String::with_capacity(value.len() + 2);
    out.push('"');
    for ch in value.chars() {
        if is_removed_char(ch) {
            continue;
        }
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' | '\r' | '\t' => out.push(' '),
            other => out.push(other),
        }
    }
    out.push('"');
    out
}

/// URL percent-encoding (every byte outside RFC 3986 unreserved becomes `%XX`).
fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                out.push(char::from(byte));
            }
            _ => {
                let _ = write!(out, "%{byte:02X}");
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Instant;
    use ts_rs::Config;

    const STAMP: &str = "2026-10-29T12:00:00Z";

    fn highlight_locator(page: i64) -> Value {
        serde_json::json!({
            "v": 1,
            "type": "pdf",
            "page": page,
            "page_size": { "w": 612, "h": 792 },
            "rotation": 0,
            "segments": [
                { "page": page, "rects": [{ "x": 0.1, "y": 0.2, "w": 0.3, "h": 0.02 }] }
            ],
            "quote": "Işık",
            "prefix": "",
            "suffix": ""
        })
    }

    fn region_locator(page: i64) -> Value {
        serde_json::json!({
            "v": 1,
            "type": "pdf",
            "page": page,
            "page_size": { "w": 612, "h": 792 },
            "rotation": 0,
            "region": { "x": 0.1, "y": 0.2, "w": 0.45, "h": 0.3 },
            "quote": null
        })
    }

    fn sample_doc(book_count: usize, annotation_count: usize) -> ExportDoc {
        assert!(book_count > 0, "at least one book is required");
        let books: Vec<ExportBook> = (0..book_count)
            .map(|index| ExportBook {
                id: format!("b-{index:03}"),
                content_hash: (index % 2 == 0).then(|| format!("hash-{index:03}")),
                quick_hash: format!("q-{index:03}"),
                file_name: format!("kitap-{index:03}.pdf"),
                file_size: 1_000 + index as i64,
                format: "pdf".to_owned(),
                title: format!("Kitap {index}"),
                author: (index % 3 != 0).then(|| format!("Yazar {index}")),
                series: (index % 5 == 0).then(|| format!("Seri {index}")),
                volume: (index % 5 == 0).then(|| format!("{}", index / 5 + 1)),
            })
            .collect();
        let progress: Vec<ExportProgress> = books
            .iter()
            .map(|book| ExportProgress {
                book_id: book.id.clone(),
                locator: highlight_locator(1),
                anchored_hash: book.quick_hash.clone(),
                percent: 0.5,
                page_label: Some("1".to_owned()),
                updated_at: STAMP.to_owned(),
                next_note: None,
                next_note_at: None,
            })
            .collect();
        let annotations: Vec<ExportAnnotation> = (0..annotation_count)
            .map(|index| {
                let book = &books[index % book_count];
                let region = index % 10 == 9;
                let deleted = index % 20 == 19;
                ExportAnnotation {
                    id: format!("a-{index:04}"),
                    book_id: book.id.clone(),
                    kind: if region { "region" } else { "highlight" }.to_owned(),
                    locator: if region {
                        region_locator((index % 50) as i64 + 1)
                    } else {
                        highlight_locator((index % 50) as i64 + 1)
                    },
                    anchored_hash: book.quick_hash.clone(),
                    quote: if region {
                        None
                    } else {
                        Some(format!("Işık {index} alıntısı"))
                    },
                    note: (index % 4 == 0).then(|| format!("Not {index}")),
                    color: Some("yellow".to_owned()),
                    style: Some("marker".to_owned()),
                    tags: Vec::new(),
                    anchor_state: if index % 7 == 0 { "repaired" } else { "ok" }.to_owned(),
                    created_at: format!("2026-10-29T12:{:02}:00Z", index % 60),
                    updated_at: STAMP.to_owned(),
                    deleted_at: deleted.then(|| STAMP.to_owned()),
                }
            })
            .collect();
        ExportDoc {
            schema: EXPORT_SCHEMA.to_owned(),
            version: EXPORT_VERSION,
            exported_at: STAMP.to_owned(),
            app_version: "0.1.0".to_owned(),
            books,
            progress,
            annotations,
        }
    }

    fn export_bindings() {
        let config = Config::from_env();
        ExportDoc::export_all(&config).expect("ExportDoc.ts export failed");
        ExportBook::export_all(&config).expect("ExportBook.ts export failed");
        ExportProgress::export_all(&config).expect("ExportProgress.ts export failed");
        ExportAnnotation::export_all(&config).expect("ExportAnnotation.ts export failed");
        ImportReport::export_all(&config).expect("ImportReport.ts export failed");
    }

    // -------------------------------------------------------------- JSON round-trip

    #[test]
    fn json_round_trip_of_one_hundred_books_and_one_thousand_notes() {
        let doc = sample_doc(100, 1_000);
        assert_eq!(doc.books.len(), 100);
        assert_eq!(doc.annotations.len(), 1_000);
        assert!(
            doc.annotations
                .iter()
                .any(|annotation| annotation.kind == "region"),
            "region notes must be part of the round-trip"
        );
        assert!(
            doc.annotations
                .iter()
                .any(|annotation| annotation.deleted_at.is_some()),
            "tombstones must be part of the round-trip"
        );

        let start = Instant::now();
        let json = to_json(&doc);
        let export_elapsed = start.elapsed();
        let start = Instant::now();
        let back = from_json(&json).expect("export document must parse");
        let import_elapsed = start.elapsed();

        assert_eq!(back, doc, "every field must come back unchanged");
        eprintln!(
            "100 books + 1000 annotations: to_json {} ms, {} bytes; from_json {} ms",
            export_elapsed.as_millis(),
            json.len(),
            import_elapsed.as_millis()
        );
    }

    #[test]
    fn markdown_export_of_one_thousand_notes_stays_fast() {
        let doc = sample_doc(1, 1_000);
        let start = Instant::now();
        let markdown = to_markdown(&doc, "b-000").expect("markdown");
        let elapsed = start.elapsed();
        let live = doc
            .annotations
            .iter()
            .filter(|annotation| annotation.deleted_at.is_none())
            .count();
        eprintln!(
            "markdown 1000 annotations: {} ms, {} bytes, {} notes",
            elapsed.as_millis(),
            markdown.len(),
            live
        );
        assert_eq!(markdown.matches("[BookSmith](").count(), live);
        assert!(
            elapsed < std::time::Duration::from_secs(1),
            "markdown took {elapsed:?}, budget 1 s"
        );
    }

    #[test]
    fn json_output_is_deterministic() {
        let doc = sample_doc(3, 30);
        assert_eq!(to_json(&doc), to_json(&doc));
        assert!(
            to_json(&doc).ends_with("}\n"),
            "pretty JSON ends in a newline"
        );
        assert_eq!(
            to_markdown(&doc, "b-000").expect("md"),
            to_markdown(&doc, "b-000").expect("md")
        );
    }

    #[test]
    fn rotated_pdf_locator_round_trips_unchanged() {
        // On a /Rotate 90/180/270 page the boxes are stored in unrotated space,
        // `page_size` is the unrotated size, `rotation` is for diagnostics; export/import
        // does not touch them.
        for rotation in [90, 180, 270] {
            let mut doc = sample_doc(1, 1);
            let mut locator = highlight_locator(4);
            locator["rotation"] = serde_json::json!(rotation);
            locator["segments"][0]["rects"] = serde_json::json!([
                { "x": 0.1, "y": 0.2, "w": 0.6, "h": 0.02 },
                { "x": 0.1, "y": 0.23, "w": 0.35, "h": 0.02 }
            ]);
            doc.annotations[0].locator = locator.clone();

            let back = from_json(&to_json(&doc)).expect("rotated locator must import");
            assert_eq!(back, doc, "rotation {rotation}: document must be unchanged");
            assert_eq!(back.annotations[0].locator, locator);
            assert_eq!(back.annotations[0].locator["rotation"], rotation);
            assert_eq!(back.annotations[0].locator["page_size"]["w"], 612);
            assert_eq!(back.annotations[0].locator["page_size"]["h"], 792);
        }
    }

    #[test]
    fn epub_spine_locators_round_trip_and_bad_ranges_are_rejected() {
        let mut doc = sample_doc(1, 2);
        doc.progress[0].locator = serde_json::json!({
            "v": 1, "type": "epub", "spine": 3, "start": 0, "end": 0, "ratio": 0.4
        });
        doc.annotations[0].locator = serde_json::json!({
            "v": 1, "type": "epub", "spine": 2, "start": 12, "end": 17, "quote": "Işık"
        });
        let back = from_json(&to_json(&doc)).expect("epub locators must import");
        assert_eq!(back.progress[0].locator["spine"], 3);
        assert_eq!(back.progress[0].locator["ratio"], 0.4);
        assert_eq!(back.annotations[0].locator["start"], 12);
        assert_eq!(back.annotations[0].locator["quote"], "Işık");

        for bad in [
            serde_json::json!({"v":1,"type":"epub","spine":0,"start":0,"end":0}),
            serde_json::json!({"v":1,"type":"epub","spine":1,"start":5,"end":3}),
            serde_json::json!({"v":1,"type":"epub","spine":1}),
            serde_json::json!({"v":1,"type":"epub","spine":1,"start":0,"end":0,"cfi":"x"}),
            serde_json::json!({"v":1,"type":"epub","page":1}),
        ] {
            doc.progress[0].locator = bad.clone();
            assert!(from_json(&to_json(&doc)).is_err(), "must reject {bad}");
        }
    }

    #[test]
    fn comic_progress_and_page_locators_round_trip_with_ratio() {
        // CBZ (fixed page): progress `{page, ratio}`, bookmark/page note `{page}`.
        let mut doc = sample_doc(1, 2);
        doc.books[0].format = "cbz".to_owned();
        doc.progress[0].locator = serde_json::json!({
            "v": 1, "type": "comic", "page": 7, "ratio": 0.42
        });
        doc.annotations[0].kind = "bookmark".to_owned();
        doc.annotations[0].quote = None;
        doc.annotations[0].locator = serde_json::json!({ "v": 1, "type": "comic", "page": 3 });
        doc.annotations[1].kind = "page_note".to_owned();
        doc.annotations[1].quote = None;
        doc.annotations[1].locator = serde_json::json!({ "v": 1, "type": "comic", "page": 5 });

        let back = from_json(&to_json(&doc)).expect("comic locators must import");
        assert_eq!(back, doc);
        assert_eq!(back.progress[0].locator["ratio"], 0.42);
    }

    fn comic_region_note(rect: Value) -> ExportAnnotation {
        ExportAnnotation {
            id: "a-region".to_owned(),
            book_id: "b-000".to_owned(),
            kind: "region".to_owned(),
            locator: serde_json::json!({
                "v": 1, "type": "comic", "page": 12,
                "page_size": { "w": 1600, "h": 2400 },
                "page_entry": "012.jpg",
                "region": rect
            }),
            anchored_hash: "q-000".to_owned(),
            quote: None,
            note: Some("Panel notu".to_owned()),
            color: Some("green".to_owned()),
            style: Some("marker".to_owned()),
            tags: Vec::new(),
            anchor_state: "ok".to_owned(),
            created_at: STAMP.to_owned(),
            updated_at: STAMP.to_owned(),
            deleted_at: None,
        }
    }

    #[test]
    fn comic_and_pdf_region_notes_round_trip() {
        // No separate schema change for region notes; the existing `region` field is returned as is.
        let mut doc = sample_doc(1, 0);
        doc.books[0].format = "cbz".to_owned();
        doc.annotations.push(comic_region_note(
            serde_json::json!({ "x": 0.05, "y": 0.4, "w": 0.9, "h": 0.28 }),
        ));
        let mut pdf_note = comic_region_note(serde_json::json!({}));
        pdf_note.id = "a-pdf-region".to_owned();
        pdf_note.locator = region_locator(7);
        doc.annotations.push(pdf_note);
        assert_eq!(doc.version, EXPORT_VERSION);

        let json = to_json(&doc);
        let back = from_json(&json).expect("region notes must import");
        assert_eq!(back, doc);
        assert_eq!(back.annotations[0].locator["region"]["w"], 0.9);
        assert_eq!(back.annotations[0].locator["page_entry"], "012.jpg");
        assert!(back.annotations[0].quote.is_none());
        let md = to_markdown(&doc, "b-000").expect("markdown");
        assert!(md.contains("> [Bölge, s. 12]"), "{md}");
        assert!(md.contains("Panel notu"));
    }

    #[test]
    fn region_notes_without_a_valid_rect_and_other_kinds_with_one_are_rejected() {
        for rect in [
            serde_json::json!({ "x": 0.1, "y": 0.1, "w": 0.0, "h": 0.2 }),
            serde_json::json!({ "x": 0.8, "y": 0.1, "w": 0.4, "h": 0.2 }),
            serde_json::json!({ "x": 0.1, "y": 0.1, "w": 0.2 }),
        ] {
            let mut doc = sample_doc(1, 0);
            doc.annotations.push(comic_region_note(rect.clone()));
            assert!(from_json(&to_json(&doc)).is_err(), "must reject {rect}");
        }
        // `kind='region'` is not written without a rectangle.
        let mut doc = sample_doc(1, 0);
        let mut note = comic_region_note(serde_json::json!({}));
        note.locator = serde_json::json!({ "v": 1, "type": "comic", "page": 4 });
        doc.annotations.push(note);
        assert!(from_json(&to_json(&doc)).is_err());
        // A `highlight` cannot carry a region rectangle.
        let mut doc = sample_doc(1, 0);
        let mut note =
            comic_region_note(serde_json::json!({ "x": 0.1, "y": 0.1, "w": 0.2, "h": 0.2 }));
        note.kind = "highlight".to_owned();
        doc.annotations.push(note);
        assert!(from_json(&to_json(&doc)).is_err());
    }

    #[test]
    fn pdf_progress_ratio_round_trips_and_bad_ratio_is_rejected() {
        let mut doc = sample_doc(1, 1);
        doc.progress[0].locator = serde_json::json!({
            "v": 1, "type": "pdf", "page": 2, "ratio": 0.5
        });
        assert_eq!(from_json(&to_json(&doc)).expect("pdf ratio"), doc);

        for bad in [
            serde_json::json!(1.5),
            serde_json::json!(-0.1),
            serde_json::json!("0.5"),
        ] {
            let mut doc = sample_doc(1, 1);
            doc.progress[0].locator =
                serde_json::json!({ "v": 1, "type": "comic", "page": 2, "ratio": bad.clone() });
            assert!(
                from_json(&to_json(&doc)).is_err(),
                "ratio {bad} must be rejected"
            );
        }
    }

    #[test]
    fn text_selection_locator_round_trips_and_bad_ranges_are_rejected() {
        // TXT/MD: in-page character range + quote; progress only page/ratio.
        let mut doc = sample_doc(1, 2);
        doc.books[0].format = "txt".to_owned();
        doc.progress[0].locator = serde_json::json!({
            "v": 1, "type": "text", "page": 2, "ratio": 0.25
        });
        doc.annotations[0].kind = "highlight".to_owned();
        doc.annotations[0].quote = Some("Işık".to_owned());
        doc.annotations[0].locator = serde_json::json!({
            "v": 1, "type": "text", "page": 3, "start": 12, "end": 17,
            "quote": "Işık", "ratio": 0.4
        });
        let back = from_json(&to_json(&doc)).expect("text locators must import");
        assert_eq!(back, doc);
        assert_eq!(back.annotations[0].locator["start"], 12);
        assert_eq!(back.annotations[0].locator["end"], 17);

        for bad in [
            serde_json::json!({ "v": 1, "type": "text", "page": 1, "end": 3 }),
            serde_json::json!({ "v": 1, "type": "text", "page": 1, "start": 4, "end": 3 }),
            serde_json::json!({ "v": 1, "type": "text", "page": 1, "start": -1, "end": 3 }),
            serde_json::json!({ "v": 1, "type": "text", "page": 1, "start": 1.5, "end": 3 }),
            serde_json::json!({ "v": 1, "type": "text", "page": 1, "start": 0, "end": 3, "segments": [] }),
        ] {
            let mut doc = sample_doc(1, 1);
            doc.annotations[0].locator = bad.clone();
            assert!(
                from_json(&to_json(&doc)).is_err(),
                "locator {bad} must be rejected"
            );
        }
    }

    #[test]
    fn locator_is_an_object_in_json_not_a_json_string() {
        let doc = sample_doc(1, 2);
        let json = to_json(&doc);
        let value: Value = serde_json::from_str(&json).expect("json");
        let locator = value["annotations"][0]["locator"]
            .as_object()
            .expect("locator must be an object");
        assert_eq!(locator["type"], "pdf");
        assert!(value["annotations"][0].get("locator_json").is_none());
    }

    #[test]
    fn unknown_version_and_schema_are_rejected() {
        let mut doc = sample_doc(1, 1);
        doc.version = EXPORT_VERSION + 1;
        match from_json(&to_json(&doc)) {
            Err(ExportError::UnsupportedVersion(version)) => {
                assert_eq!(version, EXPORT_VERSION + 1);
            }
            other => panic!("expected UnsupportedVersion, got {other:?}"),
        }
        let mut doc = sample_doc(1, 1);
        doc.version = 0;
        assert!(matches!(
            from_json(&to_json(&doc)),
            Err(ExportError::UnsupportedVersion(0))
        ));

        let mut doc = sample_doc(1, 1);
        doc.schema = "booksmith.export.v2".to_owned();
        match from_json(&to_json(&doc)) {
            Err(ExportError::UnsupportedSchema(schema)) => {
                assert_eq!(schema, "booksmith.export.v2");
            }
            other => panic!("expected UnsupportedSchema, got {other:?}"),
        }
    }

    #[test]
    fn next_note_round_trips_in_v2_and_v1_files_still_import() {
        let mut doc = sample_doc(1, 0);
        assert_eq!(doc.version, 2);
        doc.progress[0].next_note = Some("Bölüm 3'ten devam".to_owned());
        doc.progress[0].next_note_at = Some(STAMP.to_owned());
        let back = from_json(&to_json(&doc)).expect("v2 with next_note imports");
        assert_eq!(back, doc);
        assert_eq!(
            back.progress[0].next_note.as_deref(),
            Some("Bölüm 3'ten devam")
        );

        // A v1 file (fields absent) is readable and the fields come out empty.
        let v1 = r#"{
            "schema": "booksmith.export",
            "version": 1,
            "exported_at": "2026-10-29T12:00:00Z",
            "app_version": "0.1.0",
            "books": [],
            "progress": [{
                "book_id": "b-000",
                "locator": { "v": 1, "type": "pdf", "page": 3 },
                "anchored_hash": "q-000",
                "percent": 0.5,
                "page_label": "3",
                "updated_at": "2026-10-29T12:00:00Z"
            }],
            "annotations": []
        }"#;
        let old = from_json(v1).expect("v1 files keep importing");
        assert_eq!(old.version, 1);
        assert_eq!(
            (&old.progress[0].next_note, &old.progress[0].next_note_at),
            (&None, &None)
        );

        // Carrying a v2 field under a v1 header is invalid; so is an undated note.
        let mut forged = doc.clone();
        forged.version = 1;
        assert!(matches!(
            from_json(&to_json(&forged)),
            Err(ExportError::InvalidField(_))
        ));
        let mut undated = doc;
        undated.progress[0].next_note_at = None;
        assert!(matches!(
            from_json(&to_json(&undated)),
            Err(ExportError::InvalidField(_))
        ));
    }

    #[test]
    fn unknown_fields_are_rejected() {
        let json = r#"{
            "schema": "booksmith.export",
            "version": 1,
            "exported_at": "2026-10-29T12:00:00Z",
            "app_version": "0.1.0",
            "books": [],
            "progress": [],
            "annotations": [],
            "evil": true
        }"#;
        assert!(matches!(from_json(json), Err(ExportError::InvalidJson(_))));

        let mut doc = sample_doc(1, 1);
        doc.annotations[0].locator = serde_json::json!({
            "v": 1, "type": "pdf", "page": 4, "evil": true
        });
        match from_json(&to_json(&doc)) {
            Err(ExportError::InvalidLocator(message)) => {
                assert!(message.contains("evil"), "unexpected message: {message}");
            }
            other => panic!("expected InvalidLocator, got {other:?}"),
        }
    }

    #[test]
    fn deep_nesting_is_rejected_before_parsing() {
        let deep = format!(
            "{}{}",
            "[".repeat(MAX_NESTING_DEPTH + 8),
            "]".repeat(MAX_NESTING_DEPTH + 8)
        );
        assert!(matches!(from_json(&deep), Err(ExportError::TooDeep)));
    }

    #[test]
    fn broken_values_are_rejected() {
        let mut doc = sample_doc(1, 1);
        doc.progress[0].percent = 1.5;
        assert!(matches!(
            from_json(&to_json(&doc)),
            Err(ExportError::InvalidField(_))
        ));

        let mut doc = sample_doc(1, 1);
        doc.annotations[0].kind = "scribble".to_owned();
        assert!(matches!(
            from_json(&to_json(&doc)),
            Err(ExportError::InvalidField(_))
        ));

        let mut doc = sample_doc(1, 1);
        doc.annotations[0].anchor_state = "maybe".to_owned();
        assert!(matches!(
            from_json(&to_json(&doc)),
            Err(ExportError::InvalidField(_))
        ));

        let mut doc = sample_doc(1, 1);
        doc.books[0].id.clear();
        assert!(matches!(
            from_json(&to_json(&doc)),
            Err(ExportError::InvalidField(_))
        ));
    }

    // -------------------------------------------------------------- Export contract

    /// A document carrying one library book and one `opened` book.
    ///
    /// `ExportDoc` carries no origin (`origin`) or file path field;
    /// so the distinction shows only in the book id and the two books are built
    /// like ordinary entries.
    fn origin_doc() -> ExportDoc {
        let mut doc = sample_doc(1, 1);
        doc.books.push(ExportBook {
            id: "opened-001".to_owned(),
            content_hash: None,
            quick_hash: "q-opened-001".to_owned(),
            file_name: "fatura-2026.pdf".to_owned(),
            file_size: 2_048,
            format: "pdf".to_owned(),
            title: "Fatura".to_owned(),
            author: None,
            series: None,
            volume: None,
        });
        doc.progress.push(ExportProgress {
            book_id: "opened-001".to_owned(),
            locator: highlight_locator(2),
            anchored_hash: "q-opened-001".to_owned(),
            percent: 0.25,
            page_label: Some("2".to_owned()),
            updated_at: STAMP.to_owned(),
            next_note: None,
            next_note_at: None,
        });
        doc.annotations.push(ExportAnnotation {
            id: "a-opened".to_owned(),
            book_id: "opened-001".to_owned(),
            kind: "highlight".to_owned(),
            locator: highlight_locator(2),
            anchored_hash: "q-opened-001".to_owned(),
            quote: Some("Alıntı".to_owned()),
            note: Some("Not".to_owned()),
            color: Some("yellow".to_owned()),
            style: Some("marker".to_owned()),
            tags: vec!["etiket".to_owned()],
            anchor_state: "ok".to_owned(),
            created_at: STAMP.to_owned(),
            updated_at: STAMP.to_owned(),
            deleted_at: None,
        });
        doc
    }

    /// Finds a Windows drive absolute path of the form `X:\` or `X:/`.
    fn contains_drive_path(text: &str) -> bool {
        text.as_bytes().windows(3).any(|window| {
            window[0].is_ascii_alphabetic()
                && window[1] == b':'
                && matches!(window[2], b'\\' | b'/')
        })
    }

    fn key_set(value: &Value) -> std::collections::BTreeSet<String> {
        value
            .as_object()
            .expect("export objects are JSON objects")
            .keys()
            .cloned()
            .collect()
    }

    #[test]
    fn export_has_no_absolute_paths() {
        let doc = origin_doc();
        assert_eq!(doc.books.len(), 2, "one library book and one opened book");
        assert_eq!(doc.annotations.len(), 2);

        let json = to_json(&doc);
        assert!(!contains_drive_path(&json), "drive path in JSON: {json}");
        assert!(!json.contains('\\'), "backslash in JSON: {json}");
        assert!(!json.contains('/'), "slash in JSON: {json}");
        assert!(
            !json.contains("%APPDATA%"),
            "environment path in JSON: {json}"
        );

        for book_id in ["b-000", "opened-001"] {
            let markdown = to_markdown(&doc, book_id).expect("markdown");
            // The only link the app generates is the `booksmith://` backlink;
            // the scheme is not a path, so it is stripped before
            // the path scan.
            let body = markdown.replace("booksmith://", "booksmith-");
            assert!(
                !body.contains('/'),
                "path separator in markdown: {markdown}"
            );
            assert!(!body.contains('\\'), "backslash in markdown: {markdown}");
            assert!(
                !contains_drive_path(&body),
                "drive path in markdown: {markdown}"
            );
            assert!(
                !markdown.contains("%APPDATA%"),
                "environment path in markdown: {markdown}"
            );
            assert!(
                !markdown.contains("file_path"),
                "file_path in markdown: {markdown}"
            );
        }
    }

    #[test]
    fn export_excludes_machine_fields() {
        let doc = origin_doc();
        let value: Value = serde_json::from_str(&to_json(&doc)).expect("json");

        assert_eq!(
            key_set(&value),
            [
                "annotations",
                "app_version",
                "books",
                "exported_at",
                "progress",
                "schema",
                "version"
            ]
            .into_iter()
            .map(str::to_owned)
            .collect::<std::collections::BTreeSet<String>>()
        );
        assert_eq!(
            key_set(&value["books"][0]),
            [
                "author",
                "content_hash",
                "file_name",
                "file_size",
                "format",
                "id",
                "quick_hash",
                "series",
                "title",
                "volume"
            ]
            .into_iter()
            .map(str::to_owned)
            .collect::<std::collections::BTreeSet<String>>()
        );
        assert_eq!(
            key_set(&value["progress"][0]),
            [
                "anchored_hash",
                "book_id",
                "locator",
                "next_note",
                "next_note_at",
                "page_label",
                "percent",
                "updated_at"
            ]
            .into_iter()
            .map(str::to_owned)
            .collect::<std::collections::BTreeSet<String>>()
        );
        assert_eq!(
            key_set(&value["annotations"][0]),
            [
                "anchor_state",
                "anchored_hash",
                "book_id",
                "color",
                "created_at",
                "deleted_at",
                "id",
                "kind",
                "locator",
                "note",
                "quote",
                "style",
                "tags",
                "updated_at"
            ]
            .into_iter()
            .map(str::to_owned)
            .collect::<std::collections::BTreeSet<String>>()
        );

        // Machine-specific fields are not carried at any level.
        // `quick_hash` and `content_hash` are part of the schema; their absence
        // is not checked, they appear explicitly in the key sets above.
        for field in [
            "path_key",
            "file_path",
            "file_id",
            "file_mtime",
            "cover_path",
            "cover_kind",
            "metadata_json",
            "metadata",
        ] {
            assert!(value.get(field).is_none(), "{field} at document level");
            for object in [
                &value["books"][0],
                &value["progress"][0],
                &value["annotations"][0],
            ] {
                assert!(object.get(field).is_none(), "{field} in export object");
            }
        }
    }

    #[test]
    fn oversize_input_is_rejected_before_parsing() {
        let input = " ".repeat(MAX_EXPORT_BYTES + 1);
        assert!(matches!(from_json(&input), Err(ExportError::TooLarge)));
    }

    #[test]
    fn array_item_limit_is_inclusive_and_one_more_is_rejected() {
        let mut doc = sample_doc(1, 1);

        doc.annotations[0].tags = vec!["t".to_owned(); MAX_ARRAY_ITEMS];
        validate_doc(&doc).expect("an array at the item limit is accepted");

        doc.annotations[0].tags = vec!["t".to_owned(); MAX_ARRAY_ITEMS + 1];
        match validate_doc(&doc) {
            Err(ExportError::InvalidField(message)) => {
                // `tags` goes through its own check: "annotations.tags is too long".
                assert!(
                    message.contains("too long"),
                    "unexpected message: {message}"
                );
            }
            other => panic!("expected InvalidField, got {other:?}"),
        }
    }

    #[test]
    fn progress_percent_and_page_label_survive_round_trip() {
        let mut doc = sample_doc(1, 0);

        doc.progress[0].percent = 0.0;
        doc.progress[0].page_label = None;
        let back = from_json(&to_json(&doc)).expect("round trip");
        assert_eq!(back.progress[0].percent, 0.0);
        assert_eq!(back.progress[0].page_label, None);

        doc.progress[0].percent = 1.0;
        doc.progress[0].page_label = Some("iv".to_owned());
        let back = from_json(&to_json(&doc)).expect("round trip");
        assert_eq!(back.progress[0].percent, 1.0);
        assert_eq!(back.progress[0].page_label.as_deref(), Some("iv"));
    }

    // -------------------------------------------------------------- Markdown

    fn markdown_doc() -> ExportDoc {
        let mut doc = sample_doc(1, 0);
        doc.books[0].content_hash = Some("hash-000".to_owned());
        doc.books[0].author = Some("Yazar".to_owned());
        for (index, (page, kind)) in [
            (3, "highlight"),
            (3, "highlight"),
            (7, "highlight"),
            (12, "region"),
        ]
        .into_iter()
        .enumerate()
        {
            doc.annotations.push(ExportAnnotation {
                id: format!("m-{index}"),
                book_id: "b-000".to_owned(),
                kind: kind.to_owned(),
                locator: if kind == "region" {
                    region_locator(page)
                } else {
                    highlight_locator(page)
                },
                anchored_hash: "q-000".to_owned(),
                quote: (kind != "region").then(|| format!("Alıntı {index}")),
                note: (index == 0).then(|| "İlk not".to_owned()),
                color: Some("yellow".to_owned()),
                style: Some("marker".to_owned()),
                tags: Vec::new(),
                anchor_state: "ok".to_owned(),
                created_at: format!("2026-10-29T12:0{index}:00Z"),
                updated_at: STAMP.to_owned(),
                deleted_at: None,
            });
        }
        doc
    }

    #[test]
    fn markdown_groups_by_page_and_writes_the_backlink() {
        let md = to_markdown(&markdown_doc(), "b-000").expect("markdown");

        assert!(md.starts_with("---\ntitle: \"Kitap 0\"\nauthor: \"Yazar\"\nformat: \"pdf\"\n"));
        assert!(md.contains("exported_at: \"2026-10-29T12:00:00Z\""));
        assert!(md.contains("tags: []"));
        assert_eq!(
            md.matches("### Sayfa 3").count(),
            1,
            "page 3 groups together"
        );
        assert!(md.contains("### Sayfa 7"));
        assert!(md.contains("### Sayfa 12"));
        assert!(md.contains("> [Bölge, s. 12]"));
        assert!(md.contains("> Alıntı 0"));
        assert!(md.contains("İlk not"));

        // Backlink: the content hash is the id, the locator is a URL-encoded object.
        assert!(md.contains("[BookSmith](booksmith://open?book=hash-000&loc="));
        assert!(
            md.contains("%7B%22page%22%3A3"),
            "locator must be percent-encoded: {md}"
        );
        // The only link the app generates is the backlink.
        assert_eq!(md.matches("](").count(), 4, "one link per note");
    }

    #[test]
    fn markdown_uses_quick_hash_when_content_hash_is_missing() {
        let mut doc = markdown_doc();
        doc.books[0].content_hash = None;
        let md = to_markdown(&doc, "b-000").expect("markdown");
        assert!(
            md.contains("book=q%3Aq-000&loc="),
            "fallback identity: {md}"
        );
    }

    #[test]
    fn markdown_groups_by_section_when_the_locator_carries_one() {
        let mut doc = markdown_doc();
        for (index, note) in doc.annotations.iter_mut().enumerate() {
            let mut locator = note.locator.clone();
            locator["section"] = Value::String(format!("Bölüm {}", index % 2 + 1));
            note.locator = locator;
        }
        let md = to_markdown(&doc, "b-000").expect("markdown");
        assert!(md.contains("### Bölüm 1"));
        assert!(md.contains("### Bölüm 2"));
        assert!(
            !md.contains("### Sayfa"),
            "section groups replace page groups"
        );
    }

    #[test]
    fn markdown_omits_tombstones() {
        let mut doc = markdown_doc();
        doc.annotations[0].deleted_at = Some(STAMP.to_owned());
        let md = to_markdown(&doc, "b-000").expect("markdown");
        assert!(
            !md.contains("Alıntı 0"),
            "deleted note must not be exported"
        );
        assert!(md.contains("Alıntı 1"));
    }

    #[test]
    fn markdown_requires_a_book_in_the_document() {
        let doc = markdown_doc();
        match to_markdown(&doc, "ghost") {
            Err(ExportError::BookNotFound(id)) => assert_eq!(id, "ghost"),
            other => panic!("expected BookNotFound, got {other:?}"),
        }
    }

    #[test]
    fn markdown_neutralizes_hostile_text() {
        let mut doc = markdown_doc();
        doc.annotations.push(ExportAnnotation {
            id: "hostile".to_owned(),
            book_id: "b-000".to_owned(),
            kind: "highlight".to_owned(),
            locator: highlight_locator(20),
            anchored_hash: "q-000".to_owned(),
            quote: Some("<script>alert(1)</script> [x](javascript:alert(1))".to_owned()),
            note: Some(
                "kötü \u{202E}evil\u{202C}\u{0007} javascript:alert(2) ![img](x)".to_owned(),
            ),
            color: Some("yellow".to_owned()),
            style: Some("marker".to_owned()),
            tags: Vec::new(),
            anchor_state: "ok".to_owned(),
            created_at: "2026-10-29T13:00:00Z".to_owned(),
            updated_at: STAMP.to_owned(),
            deleted_at: None,
        });
        let md = to_markdown(&doc, "b-000").expect("markdown");

        assert!(!md.contains("<script"), "raw HTML must be escaped");
        assert!(
            !md.to_ascii_lowercase().contains("javascript:"),
            "scheme must be neutralized"
        );
        assert!(!md.contains('\u{202E}'), "bidi override must be removed");
        assert!(!md.contains('\u{202C}'), "bidi pop must be removed");
        assert!(
            !md.contains('\u{0007}'),
            "control character must be removed"
        );
        assert!(md.contains("&lt;script&gt;alert\\(1\\)&lt;/script&gt;"));
        assert!(md.contains("\\[x\\]\\(javascript&#58;alert\\(1\\)\\)"));
        assert!(md.contains("\\!\\[img\\]\\(x\\)"));
        // No Markdown link syntax remains in note and quote lines:
        // only the app-generated backlinks contain `](`.
        let hostile_lines: Vec<&str> = md
            .lines()
            .filter(|line| line.contains("script") || line.contains("evil") || line.contains("img"))
            .collect();
        assert_eq!(
            hostile_lines.len(),
            2,
            "unexpected lines: {hostile_lines:?}"
        );
        for line in hostile_lines {
            assert!(!line.contains("]("), "link syntax survived: {line}");
        }
    }

    #[test]
    fn front_matter_quotes_yaml_metacharacters() {
        let mut doc = markdown_doc();
        doc.books[0].title = "Ad: \"tırnak\"\nson".to_owned();
        let md = to_markdown(&doc, "b-000").expect("markdown");
        assert!(md.contains("title: \"Ad: \\\"tırnak\\\" son\""));
        assert_eq!(md.matches("---").count(), 2, "only the front matter fences");
    }

    #[test]
    fn ts_bindings_are_written_to_the_frontend() {
        export_bindings();
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src/ipc/generated");
        for file in [
            "ExportDoc.ts",
            "ExportBook.ts",
            "ExportProgress.ts",
            "ExportAnnotation.ts",
            "ImportReport.ts",
        ] {
            let path = dir.join(file);
            let content = std::fs::read_to_string(&path)
                .unwrap_or_else(|e| panic!("exported TS type missing: {} ({e})", path.display()));
            assert!(
                content.contains("export type"),
                "{} does not look like a ts-rs export",
                path.display()
            );
            assert!(
                !content.contains(": any") && !content.contains(" as any"),
                "{} must not contain any",
                path.display()
            );
        }
    }
}
