//! Rust side of the typed IPC contract: payload types and event names.
//!
//! ADR-011: types are generated from a single source. This file is the only
//! source of the TS types (`src/ipc/generated/*.ts`); the TS side writes no types by hand.
//! ts-rs 12.0.1 resolves the path like this: `export_dir` (default `./bindings`) +
//! `export_to`, normalized against the `cargo test` process working directory (package root,
//! `crates/booksmith-core`). `../../../` therefore climbs to the repo
//! root: `crates/booksmith-core/bindings/../../../src/ipc/generated/`.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// App identity: the return value of the `app_info` command and the payload of the `app:ready` event.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct AppInfo {
    pub name: String,
    pub version: String,
    pub platform: String,
}

/// Book summary returned by the library commands (`open_path`, `recent_books`, `library_books`).
/// Carries no file path: path identity stays on the Rust side;
/// the UI sees only the id, the listing fields, and
/// `quick_hash`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct BookSummary {
    pub id: String,
    pub title: String,
    /// `books.format` CHECK value: `pdf`, `epub`, `cbz`, ...
    pub format: String,
    /// File size in bytes. A number in JSON; JS `number` represents integers
    /// exactly up to 2^53 (enough for a single book file).
    #[ts(type = "number")]
    pub file_size: u64,
    /// `books.quick_hash`: this value is the `anchored_hash` of a new note/progress;
    /// if the file changes, anchor repair is triggered.
    /// It carries no path, so it is safe to hand to the UI.
    pub quick_hash: String,
    /// `books.last_opened_at` (RFC 3339 UTC), or `None` if never opened.
    /// The library "recently opened" ordering uses this.
    pub last_opened_at: Option<String>,
    /// `books.added_at` (RFC 3339 UTC); the secondary sort key on ties.
    pub added_at: String,
    /// `books.author`: from the PDF metadata (`book_update_metadata`) or
    /// from the user; `None` if unknown (the card draws no author line).
    pub author: Option<String>,
    /// `books.page_count`: filled on first open (or via `book_update_metadata`);
    /// pages for PDF/CBZ, chapter count for EPUB; `None` if unknown.
    pub page_count: Option<u32>,
    /// Page of the saved progress (`reading_progress.locator_json.page`,
    /// 1-based); `None` if there is no progress.
    pub current_page: Option<u32>,
    /// Saved progress ratio, 0..1 (`reading_progress.percent`); `None` if absent.
    pub progress: Option<f64>,
    /// The file is missing from disk at listing time. Computed, not written: it becomes
    /// `false` on its own when the file returns; progress and notes are never touched.
    pub missing: bool,
}

/// Details of a single book for the reader (`book_get`). Carries all the
/// identity/listing fields of `BookSummary`; `author` is filled in
/// the library slice and may be `None` for now. Carries no file path.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct BookDetail {
    pub id: String,
    pub title: String,
    pub format: String,
    #[ts(type = "number")]
    pub file_size: u64,
    /// The `anchored_hash` of a new note/progress.
    pub quick_hash: String,
    pub author: Option<String>,
}

/// Payload of the book info edit dialog (`book_details_get/set/reset`):
/// title, author and series live ONLY in the BookSmith database; the book file
/// is never modified. `original_*` are the values before the user edit (coming from the file)
/// (same as the current values if there is no edit); "Revert to file info" returns to them.
/// Carries no file path; `file_name` is just the name (the fallback for an empty title).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct BookEditDetails {
    pub id: String,
    pub title: String,
    pub author: Option<String>,
    pub series: Option<String>,
    pub file_name: String,
    /// The user has an edit.
    pub edited: bool,
    pub original_title: String,
    pub original_author: Option<String>,
    pub original_series: Option<String>,
}

/// Comic (CBZ) open info (`comic_info`): page count and `ComicInfo.xml`
/// metadata. Page images arrive one by one via the `bsasset` protocol
/// (`/book/<id>/page/<n>`); no file path or internal archive names are carried.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct ComicInfo {
    /// Sorted page count (>= 1).
    pub page_count: u32,
    /// `ComicInfo.xml` title (Series/Number/Title combined); `None` if absent.
    pub title: Option<String>,
    /// `ComicInfo.xml` author; `None` if absent.
    pub author: Option<String>,
    /// `true` if `Manga=YesAndRightToLeft` (the default direction when the book has no preference).
    pub right_to_left: bool,
}

/// Plain text/Markdown/DOCX open info (`text_info`): page (slice) count,
/// Markdown headings and table of contents. Page text arrives **one at a time** via
/// `text_page`; the whole file is never sent to the front end. No file path is carried.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct TextInfo {
    /// Page count after deterministic pagination (>= 1).
    pub page_count: u32,
    /// The first H1 of the Markdown; `None` if absent (the command falls back to the file name).
    pub title: Option<String>,
    /// Is the file Markdown? Rendering and the table of contents depend on it (DOCX is also converted to Markdown).
    pub markdown: bool,
    /// Is the source a DOCX document? Label only (`books.format = 'text'` does not distinguish TXT, MD and
    /// DOCX).
    pub docx: bool,
    /// Default font name of the DOCX document; applied as a local system font (no
    /// download). `None` for TXT/MD or when no name is found.
    pub font: Option<String>,
    /// Markdown headings (empty for TXT); the panel's table-of-contents tree is built from this.
    pub outline: Vec<TextHeading>,
}

/// Markdown ATX heading (1..=6 `#`); `page` is 1-based.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct TextHeading {
    /// Number of `#` (1..=6).
    pub level: u8,
    /// Heading text (formatting marks stripped).
    pub title: String,
    /// 1-based physical page.
    pub page: u32,
}

/// EPUB open info (`epub_info`): chapter (spine) count, metadata, table of contents,
/// and the safe images, fonts and CSS files in the manifest. Chapter XHTML arrives **one at a time** via `epub_chapter`;
/// the whole book is never sent to the front end. No file path is carried.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct EpubInfo {
    /// Number of readable spine items (>= 1).
    pub chapter_count: u32,
    pub title: Option<String>,
    pub author: Option<String>,
    pub language: Option<String>,
    /// Chapters in spine order; `byte_size` is the progress weight.
    pub chapters: Vec<EpubChapterSummary>,
    pub outline: Vec<EpubHeading>,
    /// Only entries registered in the manifest with a safe image media type.
    pub images: Vec<EpubImage>,
    /// Font files in the manifest (ttf/otf/woff/woff2). Obfuscated fonts are excluded.
    pub fonts: Vec<EpubAsset>,
    /// CSS files in the manifest; the text arrives via `bsasset`, and TS passes it through an allowlist.
    pub styles: Vec<EpubAsset>,
}

/// Opening row of an EPUB chapter; the HTML comes in a separate command.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct EpubChapterSummary {
    /// 1-based spine order.
    pub spine: u32,
    /// Archive path normalized against the OPF.
    pub href: String,
    /// Unpacked size in bytes (progress weight).
    #[ts(type = "number")]
    pub byte_size: u64,
}

/// EPUB table-of-contents entry (nav or NCX); target spine + fragment id.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct EpubHeading {
    /// 1..=6.
    pub level: u8,
    pub title: String,
    /// 1-based spine order.
    pub spine: u32,
    /// Optional anchor id (the TS sanitizer rewrites it into a safe namespace).
    pub fragment: Option<String>,
}

/// Manifest image served via `bsasset`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct EpubImage {
    /// Stable manifest id used in the protocol.
    pub asset_id: String,
    /// Normalized archive path (for TS in-book src resolution).
    pub href: String,
    pub media_type: String,
}

/// Manifest font or CSS file served via `bsasset`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct EpubAsset {
    /// Stable manifest id used in the protocol.
    pub asset_id: String,
    /// Normalized archive path (for TS in-book `url()` and `<link href>` resolution).
    pub href: String,
    pub media_type: String,
}

/// Raw XHTML of a single EPUB chapter (`epub_chapter`). It is untrusted input;
/// sanitization happens in TS with `DOMParser` + an allowlist.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct EpubChapter {
    pub spine: u32,
    pub href: String,
    pub html: String,
}

/// A single text page (`text_page`): 1-based page number and normalized text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct TextPage {
    /// 1-based page (slice).
    pub page: u32,
    /// Normalized text of the page (raw HTML is not interpreted).
    pub text: String,
}

/// One page of the library grid (`library_books`): only
/// `origin='library'` books. `total` is the total book count
/// independent of paging; the client stops loading once the `items` sum reaches `total`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct LibraryPage {
    pub items: Vec<BookSummary>,
    pub total: u32,
}

/// Result of the `book_remove` command: soft removal.
/// The book row, notes and progress are not deleted; for [Undo] the UI calls
/// `book_restore` with just the `book_id`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct BookRemoveResult {
    pub book_id: String,
    /// State before removal (`books.status`: `ok`, `missing`, ...); undo returns to this.
    pub removed_from_status: String,
    /// The book had already been removed (idempotent second call); nothing was written.
    pub already_removed: bool,
}

/// Result of an "Open with"/command-line request carried to the UI.
///
/// `status` is always populated: `book` is set if `opened`, `code`
/// is set if `rejected`. Flat fields were chosen over a tagged enum: the ts-rs output stays in a single
/// shape and both sides discriminate with a single `status` check.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct OpenFileEvent {
    /// `opened` or `rejected` (see the `STATUS_*` constants).
    pub status: String,
    pub book: Option<BookSummary>,
    /// Rejection reason (`network-path`, `device-path`, ...) or `None`.
    pub code: Option<String>,
}

/// `OpenFileEvent.status` value: the book was opened.
pub const STATUS_OPENED: &str = "opened";
/// `OpenFileEvent.status` value: the request was rejected; `code` carries the reason.
pub const STATUS_REJECTED: &str = "rejected";

/// Result of a drag-and-drop captured on the Rust side (`booksmith://drop-imported`).
///
/// Paths do not come from the renderer: the OS event is captured in Rust, passed through the same gate,
/// and the books are added directly to the library. The renderer sees only the result.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct DroppedImport {
    pub added: Vec<BookSummary>,
    /// Number of files that failed the security gate or could not be read.
    pub failed: u32,
    /// Number of files in an unsupported format.
    pub unsupported: u32,
}

impl OpenFileEvent {
    pub fn opened(book: BookSummary) -> Self {
        Self {
            status: STATUS_OPENED.to_owned(),
            book: Some(book),
            code: None,
        }
    }

    pub fn rejected(code: &str) -> Self {
        Self {
            status: STATUS_REJECTED.to_owned(),
            book: None,
            code: Some(code.to_owned()),
        }
    }
}

/// A single row of the note list. Written with `AnnotationInput`,
/// read with `annotation_list`. `locator_json` is the locator envelope (carried as
/// text; validation is on the Rust side).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct AnnotationSummary {
    pub id: String,
    pub book_id: String,
    /// `annotations.kind` CHECK value: `highlight`, `region`, `bookmark`,
    /// `page_note`.
    pub kind: String,
    /// Semantic token name (`yellow`, ...), not hex.
    pub color: Option<String>,
    /// Selected text; `None` for a region note.
    pub quote: Option<String>,
    /// User note; `None` for a highlight without a note.
    pub note: Option<String>,
    /// Locator JSON (`v`, `type`, `page`, ...).
    pub locator_json: String,
    /// `books.quick_hash` at creation time.
    pub anchored_hash: String,
    pub created_at: String,
}

/// Input of the `annotation_create` command. `id`, `created_at`,
/// `updated_at` and `anchor_state` do not come from the caller: Rust generates them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct AnnotationInput {
    pub book_id: String,
    pub kind: String,
    pub color: Option<String>,
    pub quote: Option<String>,
    pub note: Option<String>,
    pub locator_json: String,
    pub anchored_hash: String,
}

/// Saved progress of the book (`progress_get`), the `reading_progress` table.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct ProgressSummary {
    pub book_id: String,
    pub locator_json: String,
    pub anchored_hash: String,
    /// Progress ratio between 0 and 1.
    pub percent: f64,
    /// PDF page label (`getPageLabels()`), `None` if absent.
    pub page_label: Option<String>,
    pub updated_at: String,
    /// Furthest-read 0-based position (`reading_progress.furthest_ord`):
    /// the Apprentice spoiler boundary, and it only moves forward. `None` if never written.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub furthest_ord: Option<u32>,
}

/// Last note of the resume card (`resume_context`): the text is <= 140 characters.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct ResumeNote {
    /// Text of the note (whitespace collapsed to single spaces, <= 140 characters).
    pub text: String,
    /// Page/chapter the note is on (`locator_json.page`); `None` if absent.
    pub page: Option<u32>,
}

/// Resume context (`resume_context`): the library card and the reader slip read
/// this. All of it is local; the where-you-left-off sentence and the note-for-later are not part of the export.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct ResumeContext {
    pub book_id: String,
    /// The sentence where you left off (<= 160 characters); `None` on a page without a text layer, in a comic,
    /// and after the position changes until a new sentence is written.
    pub snippet: Option<String>,
    /// The most recently updated undeleted note with text (highlight, region or page note).
    pub last_note: Option<ResumeNote>,
    /// The single line left via "Leave a note for later" (<= 200 characters).
    pub next_note: Option<String>,
    /// The moment `next_note` was left (RFC 3339).
    pub next_note_at: Option<String>,
    /// Last progress record (`reading_progress.updated_at`); `None` if never read.
    pub last_read_at: Option<String>,
}

/// A member of a series (`series_list`): book id and the extracted/hand-written volume number.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct SeriesMember {
    pub book_id: String,
    /// Volume number (`12`, `3.5`); `None` if unknown (unnumbered volumes go last, in natural order by title).
    pub volume: Option<f64>,
}

/// A series with at least two books (`series_list`). A derived view: extracted from the file name/title
/// or uses the name the user wrote by hand; nothing is stored (only the manual correction is stored).
/// `members` are in volume order; the library stack and the series view draw this order as is.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct SeriesGroup {
    /// Folded grouping key (address parameter and `series_rename` input).
    pub key: String,
    /// Display name.
    pub name: String,
    /// Whether the name was hand-written on at least one member (a user correction exists).
    pub manual: bool,
    pub members: Vec<SeriesMember>,
    /// Number of finished (progress = 1) volumes: "read / total" on the card.
    pub finished: u32,
    /// "Next volume": if the most recently read volume in the group is finished, the first unfinished volume after it.
    /// `None` if there is a half-read volume or none was read (the Resume card shows "Continue").
    pub next_book_id: Option<String>,
    /// Last open of the most recently read volume (RFC 3339); `None` if none was read.
    pub last_read_at: Option<String>,
    /// Most recently read volume (cursor): the card says "Volume 12 finished, next Volume 13"; `None` if none was read.
    pub last_read_book_id: Option<String>,
}

/// Row in the Notebook's book pages list (`notebook_book_pages`): one row for every book that has
/// a note, highlight or region note. A derived view; nothing is stored.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct NotebookBookRow {
    pub book_id: String,
    pub title: String,
    pub author: Option<String>,
    pub format: String,
    /// Number of live marks that are not bookmarks (highlight + page note + region note).
    pub marks: u32,
    /// Whether the book has a "for later" note.
    pub has_next_note: bool,
    /// Time of the latest mark (creation or update); `None` only for a book that has just a for-later note.
    pub last_mark_at: Option<String>,
}

/// A single mark on the book page (`notebook_book_page`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct NotebookMark {
    pub id: String,
    /// `highlight`, `page_note` or `region`.
    pub kind: String,
    pub color: Option<String>,
    pub quote: Option<String>,
    pub note: Option<String>,
    /// `page` in the locator (in EPUB it is not the chapter order, `None`); use `locator_json` to go to the reader.
    pub page: Option<u32>,
    pub locator_json: String,
    pub created_at: String,
}

/// Chapter or page group on the book page. A real chapter title exists only if the locator carries a `section`
/// hint; otherwise it is not invented: EPUB `chapter` (order), others `page` (page number).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct NotebookGroup {
    /// `section` (title text), `chapter` (EPUB chapter order), `page` (page number) or `unplaced`.
    pub heading_kind: String,
    pub heading: Option<String>,
    pub number: Option<u32>,
    pub marks: Vec<NotebookMark>,
}

/// A derived page of a book (`notebook_book_page`): groups in book order + the for-later note.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct NotebookBookPage {
    pub book_id: String,
    pub title: String,
    pub author: Option<String>,
    pub format: String,
    pub groups: Vec<NotebookGroup>,
    pub next_note: Option<String>,
    pub next_note_at: Option<String>,
}

/// A book row on the journal page (`notebook_journal`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct NotebookJournalEntry {
    pub book_id: String,
    pub title: String,
    /// Minutes read in this book that day (rounded); 0 if under 1 (not shown on screen).
    pub minutes: u32,
    /// End page of that day's last session; `None` if there is no text layer/page.
    pub last_page: Option<u32>,
    /// Number of marks made on this book that day (excluding bookmarks).
    pub marks: u32,
}

/// A day on the journal page: only days with reading/marks exist.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct NotebookJournalDay {
    /// The reader's LOCAL day, `YYYY-MM-DD`.
    pub day: String,
    pub entries: Vec<NotebookJournalEntry>,
}

/// "Similar marks" row (`notebook_echoes`): a similar mark in another book.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct NotebookEcho {
    pub annotation_id: String,
    pub book_id: String,
    pub book_title: String,
    pub kind: String,
    pub page: Option<u32>,
    /// ~80-character excerpt (quote, or the note if there is none).
    pub snippet: String,
    pub locator_json: String,
}

/// State of the Markdown mirror (`notebook_mirror_*`). The path is for display only (`BookSmith/Defter`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct NotebookMirrorStatus {
    pub enabled: bool,
    /// `idle` (up to date), `writing`, `error` or `off`.
    pub state: String,
    /// Display-only folder (`BookSmith/Defter`); the full path never goes to the UI.
    pub folder: String,
    /// How many `.md` files are in the folder now (files are not deleted when it is turned off; the user is told).
    pub files: u32,
    pub last_ok_at: Option<String>,
    /// Last error (short and free of personal paths); not silent.
    pub last_error: Option<String>,
}

/// Shelf (`shelf_*` commands, the `shelves` table). `book_count` counts
/// books that are not removed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct ShelfSummary {
    pub id: String,
    pub name: String,
    /// `manual`, `smart` or `system`.
    pub kind: String,
    #[ts(type = "number")]
    pub sort_order: i64,
    pub created_at: String,
    pub book_count: u32,
}

/// Reading session row (the return of `session_start`, the `reading_sessions` table).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct ReadingSessionSummary {
    pub id: String,
    pub book_id: String,
    pub started_at: String,
    pub ended_at: Option<String>,
    #[ts(type = "number")]
    pub duration_seconds: i64,
    #[ts(type = "number")]
    pub pages_read: i64,
}

/// `sessions_summary` day row (`day`: `YYYY-MM-DD`, UTC).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct DailyReadingSummary {
    pub day: String,
    #[ts(type = "number")]
    pub total_seconds: i64,
    #[ts(type = "number")]
    pub total_pages: i64,
    #[ts(type = "number")]
    pub sessions: i64,
}

/// `book_totals` book row: total reading time per book.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct BookTotalSummary {
    pub book_id: String,
    #[ts(type = "number")]
    pub total_seconds: i64,
    #[ts(type = "number")]
    pub total_pages: i64,
    #[ts(type = "number")]
    pub sessions: i64,
    pub last_started_at: String,
}

/// App setting (`setting_*` commands, the `settings` table): the value is JSON text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct SettingSummary {
    pub key: String,
    pub value_json: String,
    pub updated_at: String,
}

/// `workshop_state` request. Rust has no time zone library: the client supplies the LOCAL
/// date (`YYYY-MM-DD`), hour (0..=23) and UTC offset in minutes. Reading is a pure query;
/// writing happens only to `settings` and only with an explicit flag (`mark_greeted`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct WorkshopRequest {
    pub local_date: String,
    #[ts(type = "number")]
    pub hour: i64,
    /// Client UTC offset in minutes (`local = UTC + offset`; UTC+03:00 = 180). The SQL day computation
    /// applies this offset with the `date(x, ?)` modifier; no time zone library is added.
    #[ts(type = "number")]
    pub utc_offset_minutes: i32,
    /// Count the greeting as given for this day (`workshop.greeted_on` = `local_date`).
    pub mark_greeted: bool,
}

/// Returning quote: an undeleted highlight/note from 7+ days ago. The user's text comes back as is.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct WorkshopQuote {
    pub annotation_id: String,
    pub book_id: String,
    pub book_title: String,
    pub book_author: Option<String>,
    pub quote: String,
    pub note: Option<String>,
    /// Page (1-based) for opening the reader; `None` if absent from the locator.
    pub page: Option<u32>,
    /// `week`, `month`, `months`, `year`: the time bucket of the sentence (no number is shown).
    pub span: String,
}

/// Finished book on the "Forged" shelf (the cover is chosen on the client from the id).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct ForgedBook {
    pub id: String,
    pub title: String,
    pub author: Option<String>,
    pub format: String,
}

/// Single state payload of the workshop screen and the day's plaque (`workshop_state`). There are no title and
/// item fields (the user is always "Master"). When `enabled=false` (Settings > Appearance > Workshop life off) the other fields are empty.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct WorkshopState {
    pub enabled: bool,
    /// `welcome` (first open of the day), `morning`, `afternoon`, `evening`, `night`.
    pub greeting: String,
    /// No greeting given yet today (the day's plaque is shown).
    pub first_open_today: bool,
    pub quote: Option<WorkshopQuote>,
    pub forged: Vec<ForgedBook>,
}

/// Per-book preferences (`book_prefs_*`, the `book_preferences` table).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct BookPreferencesSummary {
    pub book_id: String,
    pub reading_theme_id: Option<String>,
    pub font_scale: Option<f64>,
    pub line_height: Option<f64>,
    pub margins_json: Option<String>,
    pub reading_mode: Option<String>,
    /// Reader view mode (`single`, `continuous`, `spread`).
    pub view_mode: Option<String>,
    /// Zoom factor (1.0 = 100%).
    pub zoom: Option<f64>,
    /// Fit mode (`width`, `page`, `actual`, ...).
    pub fit: Option<String>,
    pub updated_at: String,
}

/// Input of `book_prefs_set`: a partial update. A set field is written, a `None` field
/// is left unchanged; to set a field to `NULL`, put its name in the `clear` list
/// (`reading_theme_id`, `font_scale`, `line_height`, `margins_json`,
/// `reading_mode`, `view_mode`, `zoom`, `fit`). If the same field is both set
/// and in `clear`, `invalid-argument` is returned.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize, TS)]
#[serde(default)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct BookPreferencesInput {
    pub reading_theme_id: Option<String>,
    pub font_scale: Option<f64>,
    pub line_height: Option<f64>,
    pub margins_json: Option<String>,
    pub reading_mode: Option<String>,
    pub view_mode: Option<String>,
    pub zoom: Option<f64>,
    pub fit: Option<String>,
    pub clear: Vec<String>,
}

/// Note/highlight search result (`search_annotations`): only the original (unfolded)
/// texts are returned; `rank` is the FTS5 `bm25()` value (smaller = better).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct AnnotationHit {
    pub id: String,
    pub book_id: String,
    pub kind: String,
    pub quote: Option<String>,
    pub note: Option<String>,
    pub rank: f64,
}

/// A row of the automatic backup list (`backups_list`): carries **only the file name**.
/// The full path is never given to the UI; `kind` is `daily`
/// (startup backup) or `premigrate` (pre-migration backup).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct BackupSummary {
    /// File name in the backup directory (`booksmith-….db` / `booksmith-premigrate-….db`).
    pub name: String,
    /// File size in bytes.
    #[ts(type = "number")]
    pub size_bytes: u64,
    /// Local timestamp in the backup name, `YYYY-MM-DDTHH:MM:SS` (no time zone).
    pub created_at: String,
    /// `daily` or `premigrate`.
    pub kind: String,
}

/// Apprentice notebook page summary (`mem_page_list`). Carries no body.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct MemPageSummary {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub slug: String,
    #[ts(type = "number")]
    pub rev: i64,
    pub updated_at: String,
    pub book_id: Option<String>,
    pub sync_state: String,
}

/// Citation summary of a line (`mem_page_get`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct MemCitationSummary {
    pub key: String,
    /// `book`, `annotation`, `stat`, `user`.
    pub source_kind: String,
    pub source_id: Option<String>,
    pub locator_json: Option<String>,
    pub quote: Option<String>,
    pub quote_hash: Option<String>,
    #[ts(type = "number | null")]
    pub reveals_ord: Option<i64>,
    pub verified: bool,
}

/// A line; `author` is `user`/`apprentice`/`stat`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct MemLineSummary {
    pub line_id: String,
    #[ts(type = "number")]
    pub ord: i64,
    pub author: String,
    pub user_edited: bool,
    pub text: String,
    pub citations: Vec<MemCitationSummary>,
}

/// Link target (backlink / outgoing link).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct MemLinkSummary {
    pub id: String,
    pub title: String,
}

/// Page detail (`mem_page_get`): body, lines, citations, links.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct MemPageDetail {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub slug: String,
    pub subkind: Option<String>,
    pub aliases: Vec<String>,
    pub book_ids: Vec<String>,
    pub body_md: String,
    #[ts(type = "number")]
    pub rev: i64,
    pub created_at: String,
    pub updated_at: String,
    pub rel_path: Option<String>,
    pub sync_state: String,
    pub lines: Vec<MemLineSummary>,
    pub backlinks: Vec<MemLinkSummary>,
    pub outgoing: Vec<MemLinkSummary>,
}

/// `mem_page_create` input.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct MemPageInput {
    pub kind: String,
    pub title: String,
    pub subkind: Option<String>,
    pub book_id: Option<String>,
    pub aliases: Vec<String>,
}

/// Citation input; the `source_kind` field selects the source.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct MemCitationInput {
    pub source_kind: String,
    pub book_id: Option<String>,
    pub annotation_id: Option<String>,
    pub locator_json: Option<String>,
    pub quote: Option<String>,
    pub quote_hash: Option<String>,
    pub anchored_hash: Option<String>,
    #[ts(type = "number | null")]
    pub reveals_ord: Option<i64>,
}

/// `mem_line_add` input.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct MemLineInput {
    pub page_id: String,
    pub text: String,
    pub citations: Vec<MemCitationInput>,
}

/// `mem_line_edit` input.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct MemLineEditInput {
    pub page_id: String,
    pub line_id: String,
    pub text: String,
    /// `null` leaves the citations unchanged.
    pub citations: Option<Vec<MemCitationInput>>,
}

/// Search result (`mem_search`): page + the matching line (if any).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct MemSearchHit {
    pub page_id: String,
    pub title: String,
    pub kind: String,
    pub line_id: Option<String>,
    pub line_text: Option<String>,
    pub rank: f64,
}

/// Suggestion queue row (`mem_suggestion_list`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct MemSuggestionSummary {
    pub id: String,
    pub kind: String,
    pub page_id: Option<String>,
    #[ts(type = "number | null")]
    pub base_rev: Option<i64>,
    pub ops_json: String,
    pub diff_md: Option<String>,
    pub status: String,
    pub produced_by_json: String,
    pub created_at: String,
    pub decided_at: Option<String>,
}

/// `mem_suggestion_create` input (internal use and tests only; the future
/// AI layer will call it). **Does not accept.**
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct MemSuggestionInput {
    pub kind: String,
    pub page_id: Option<String>,
    #[ts(type = "number | null")]
    pub base_rev: Option<i64>,
    pub ops_json: String,
    pub diff_md: Option<String>,
    pub manifest_json: String,
    pub produced_by_json: String,
}

/// Forget receipt; carries no content.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct MemForgetReceipt {
    pub page_id: String,
    pub title: String,
    #[ts(type = "number")]
    pub lines: u32,
    #[ts(type = "number")]
    pub citations: u32,
    #[ts(type = "number")]
    pub revisions: u32,
    #[ts(type = "number")]
    pub proposals: u32,
    pub file_removed: bool,
    #[ts(type = "number")]
    pub backups_remaining: u32,
}

/// Trace left in a backup (`mem_forget_backup_scan`); only the name, date and line
/// count are returned, no full path.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct MemBackupTrace {
    pub name: String,
    pub created_at: String,
    #[ts(type = "number")]
    pub rows: u32,
}

/// Result of backup cleanup (`mem_forget_backup_purge`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct MemBackupPurgeResult {
    #[ts(type = "number")]
    pub purged: u32,
    pub failed: Vec<String>,
}

/// Reconciliation counter (`mem_reconcile`); detail rows carry relative paths.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct MemReconcileReport {
    #[ts(type = "number")]
    pub scanned: u32,
    #[ts(type = "number")]
    pub imported: u32,
    #[ts(type = "number")]
    pub rewritten: u32,
    #[ts(type = "number")]
    pub conflicts: u32,
    #[ts(type = "number")]
    pub invalid: u32,
    #[ts(type = "number")]
    pub missing: u32,
    #[ts(type = "number")]
    pub unknown_imported: u32,
    pub entries: Vec<MemReconcileEntry>,
}

/// Single-page result of reconciliation (six states).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct MemReconcileEntry {
    pub rel_path: String,
    pub state: String,
}

/// IPC error body. The same shape on the TS side (`IpcError`); `code` is a stable
/// classification, `message` is for humans. `detail` is filled only on diagnostic paths
/// (e.g. "Try the connection", model list): HTTP status + the provider's shortened,
/// key-free error text. Carries no secrets, book text or URLs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, thiserror::Error)]
#[error("{code}: {message}")]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct IpcError {
    pub code: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub detail: Option<String>,
}

/// Name of the "app ready" event emitted after the window is built.
/// The same string as `EVENTS.appReady` on the TS side; `contract.test.ts`
/// reads this file and catches the two drifting apart.
pub const EVENT_APP_READY: &str = "app:ready";

/// "Drain the queue" signal emitted when a second instance or the command line drops a new file
/// (`open-book`). Carries no payload (`null`); the id of the opened
/// book is in the typed `OpenFileEvent` queue and the client takes it with
/// `take_pending_events`. This way an event missed on first launch when there was no window
/// is also read from the queue (single-instance forwarding).
pub const EVENT_OPEN_BOOK: &str = "open-book";

/// Emitted when a drag-and-drop captured on the Rust side completes; the payload is
/// [`DroppedImport`]. The renderer does not get the raw path from this event.
pub const EVENT_DROP_IMPORTED: &str = "booksmith://drop-imported";

/// Emitted while the main window is closing: the front end writes pending progress and
/// reports via the `close_ready` command; the window closes only then (or after 1500 ms).
/// Carries no payload.
pub const EVENT_FLUSH_BEFORE_CLOSE: &str = "bs://flush-before-close";

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::ProviderModelList;
    use ts_rs::Config;

    /// Runs the ts-rs export itself: the file exists whatever the test order.
    fn export_bindings() {
        let config = Config::from_env();
        AppInfo::export_all(&config).expect("AppInfo.ts export failed");
        BookSummary::export_all(&config).expect("BookSummary.ts export failed");
        BookDetail::export_all(&config).expect("BookDetail.ts export failed");
        ComicInfo::export_all(&config).expect("ComicInfo.ts export failed");
        TextInfo::export_all(&config).expect("TextInfo.ts export failed");
        TextHeading::export_all(&config).expect("TextHeading.ts export failed");
        TextPage::export_all(&config).expect("TextPage.ts export failed");
        EpubInfo::export_all(&config).expect("EpubInfo.ts export failed");
        EpubChapterSummary::export_all(&config).expect("EpubChapterSummary.ts export failed");
        EpubHeading::export_all(&config).expect("EpubHeading.ts export failed");
        EpubImage::export_all(&config).expect("EpubImage.ts export failed");
        EpubChapter::export_all(&config).expect("EpubChapter.ts export failed");
        OpenFileEvent::export_all(&config).expect("OpenFileEvent.ts export failed");
        DroppedImport::export_all(&config).expect("DroppedImport.ts export failed");
        AnnotationSummary::export_all(&config).expect("AnnotationSummary.ts export failed");
        AnnotationInput::export_all(&config).expect("AnnotationInput.ts export failed");
        ProgressSummary::export_all(&config).expect("ProgressSummary.ts export failed");
        ResumeNote::export_all(&config).expect("ResumeNote.ts export failed");
        ResumeContext::export_all(&config).expect("ResumeContext.ts export failed");
        NotebookBookRow::export_all(&config).expect("NotebookBookRow.ts export failed");
        NotebookMark::export_all(&config).expect("NotebookMark.ts export failed");
        NotebookGroup::export_all(&config).expect("NotebookGroup.ts export failed");
        NotebookBookPage::export_all(&config).expect("NotebookBookPage.ts export failed");
        NotebookJournalEntry::export_all(&config).expect("NotebookJournalEntry.ts export failed");
        NotebookJournalDay::export_all(&config).expect("NotebookJournalDay.ts export failed");
        NotebookEcho::export_all(&config).expect("NotebookEcho.ts export failed");
        NotebookMirrorStatus::export_all(&config).expect("NotebookMirrorStatus.ts export failed");
        IpcError::export_all(&config).expect("IpcError.ts export failed");
        ShelfSummary::export_all(&config).expect("ShelfSummary.ts export failed");
        ReadingSessionSummary::export_all(&config).expect("ReadingSessionSummary.ts export failed");
        DailyReadingSummary::export_all(&config).expect("DailyReadingSummary.ts export failed");
        BookTotalSummary::export_all(&config).expect("BookTotalSummary.ts export failed");
        SettingSummary::export_all(&config).expect("SettingSummary.ts export failed");
        BookPreferencesSummary::export_all(&config)
            .expect("BookPreferencesSummary.ts export failed");
        BookPreferencesInput::export_all(&config).expect("BookPreferencesInput.ts export failed");
        AnnotationHit::export_all(&config).expect("AnnotationHit.ts export failed");
        BackupSummary::export_all(&config).expect("BackupSummary.ts export failed");
        MemPageSummary::export_all(&config).expect("MemPageSummary.ts export failed");
        MemCitationSummary::export_all(&config).expect("MemCitationSummary.ts export failed");
        MemLineSummary::export_all(&config).expect("MemLineSummary.ts export failed");
        MemLinkSummary::export_all(&config).expect("MemLinkSummary.ts export failed");
        MemPageDetail::export_all(&config).expect("MemPageDetail.ts export failed");
        MemPageInput::export_all(&config).expect("MemPageInput.ts export failed");
        MemCitationInput::export_all(&config).expect("MemCitationInput.ts export failed");
        MemLineInput::export_all(&config).expect("MemLineInput.ts export failed");
        MemLineEditInput::export_all(&config).expect("MemLineEditInput.ts export failed");
        MemSearchHit::export_all(&config).expect("MemSearchHit.ts export failed");
        MemSuggestionSummary::export_all(&config).expect("MemSuggestionSummary.ts export failed");
        MemSuggestionInput::export_all(&config).expect("MemSuggestionInput.ts export failed");
        MemForgetReceipt::export_all(&config).expect("MemForgetReceipt.ts export failed");
        MemBackupTrace::export_all(&config).expect("MemBackupTrace.ts export failed");
        MemBackupPurgeResult::export_all(&config).expect("MemBackupPurgeResult.ts export failed");
        MemReconcileReport::export_all(&config).expect("MemReconcileReport.ts export failed");
        MemReconcileEntry::export_all(&config).expect("MemReconcileEntry.ts export failed");
        ProviderModelList::export_all(&config).expect("ProviderModelList.ts export failed");
    }

    fn generated_dir() -> std::path::PathBuf {
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../src/ipc/generated")
    }

    #[test]
    fn event_app_ready_name_is_stable() {
        assert_eq!(EVENT_APP_READY, "app:ready");
    }

    #[test]
    fn event_open_book_name_is_stable() {
        assert_eq!(EVENT_OPEN_BOOK, "open-book");
    }

    #[test]
    fn event_flush_before_close_name_is_stable() {
        assert_eq!(EVENT_FLUSH_BEFORE_CLOSE, "bs://flush-before-close");
    }

    #[test]
    fn book_detail_serde_round_trip() {
        let detail = BookDetail {
            id: "b1".to_owned(),
            title: "Kitap".to_owned(),
            format: "pdf".to_owned(),
            file_size: 4096,
            quick_hash: "q:00ff".to_owned(),
            author: None,
        };
        let json = serde_json::to_string(&detail).expect("BookDetail serializes");
        assert_eq!(
            json,
            r#"{"id":"b1","title":"Kitap","format":"pdf","file_size":4096,"quick_hash":"q:00ff","author":null}"#
        );
        let back: BookDetail = serde_json::from_str(&json).expect("BookDetail deserializes");
        assert_eq!(back, detail);
    }

    #[test]
    fn open_file_event_carries_exactly_one_of_book_or_code() {
        let book = BookSummary {
            id: "b1".to_owned(),
            title: "Kitap".to_owned(),
            format: "pdf".to_owned(),
            file_size: 1,
            quick_hash: "q".to_owned(),
            last_opened_at: None,
            added_at: "2026-11-03T09:00:00Z".to_owned(),
            author: None,
            page_count: None,
            current_page: None,
            progress: None,
            missing: false,
        };
        let opened = OpenFileEvent::opened(book.clone());
        assert_eq!(opened.status, STATUS_OPENED);
        assert_eq!(opened.book.as_ref(), Some(&book));
        assert_eq!(opened.code, None);

        let rejected = OpenFileEvent::rejected("network-path");
        assert_eq!(rejected.status, STATUS_REJECTED);
        assert_eq!(rejected.book, None);
        assert_eq!(rejected.code.as_deref(), Some("network-path"));

        let json = serde_json::to_string(&rejected).expect("OpenFileEvent serializes");
        let back: OpenFileEvent = serde_json::from_str(&json).expect("OpenFileEvent deserializes");
        assert_eq!(back, rejected);
    }

    #[test]
    fn app_info_serde_round_trip() {
        let info = AppInfo {
            name: "BookSmith".to_owned(),
            version: "0.1.0".to_owned(),
            platform: "windows".to_owned(),
        };
        let json = serde_json::to_string(&info).expect("AppInfo serializes");
        assert_eq!(
            json,
            r#"{"name":"BookSmith","version":"0.1.0","platform":"windows"}"#
        );
        let back: AppInfo = serde_json::from_str(&json).expect("AppInfo deserializes");
        assert_eq!(back, info);
    }

    #[test]
    fn book_summary_serde_round_trip() {
        let summary = BookSummary {
            id: "01930000-0000-7000-8000-000000000000".to_owned(),
            title: "Kitap".to_owned(),
            format: "pdf".to_owned(),
            file_size: 4096,
            quick_hash: "q:00ff".to_owned(),
            last_opened_at: Some("2026-11-03T10:00:00Z".to_owned()),
            added_at: "2026-11-03T09:00:00Z".to_owned(),
            author: Some("Yazar".to_owned()),
            page_count: Some(200),
            current_page: Some(50),
            progress: Some(0.25),
            missing: false,
        };
        let json = serde_json::to_string(&summary).expect("BookSummary serializes");
        assert_eq!(
            json,
            r#"{"id":"01930000-0000-7000-8000-000000000000","title":"Kitap","format":"pdf","file_size":4096,"quick_hash":"q:00ff","last_opened_at":"2026-11-03T10:00:00Z","added_at":"2026-11-03T09:00:00Z","author":"Yazar","page_count":200,"current_page":50,"progress":0.25,"missing":false}"#
        );
        let back: BookSummary = serde_json::from_str(&json).expect("BookSummary deserializes");
        assert_eq!(back, summary);
    }

    #[test]
    fn annotation_summary_serde_round_trip() {
        let summary = AnnotationSummary {
            id: "a1".to_owned(),
            book_id: "b1".to_owned(),
            kind: "highlight".to_owned(),
            color: Some("yellow".to_owned()),
            quote: Some("Işık".to_owned()),
            note: None,
            locator_json: r#"{"v":1,"type":"pdf","page":3}"#.to_owned(),
            anchored_hash: "q:00ff".to_owned(),
            created_at: "2026-10-29T12:00:00Z".to_owned(),
        };
        let json = serde_json::to_string(&summary).expect("AnnotationSummary serializes");
        assert_eq!(
            json,
            r#"{"id":"a1","book_id":"b1","kind":"highlight","color":"yellow","quote":"Işık","note":null,"locator_json":"{\"v\":1,\"type\":\"pdf\",\"page\":3}","anchored_hash":"q:00ff","created_at":"2026-10-29T12:00:00Z"}"#
        );
        let back: AnnotationSummary =
            serde_json::from_str(&json).expect("AnnotationSummary deserializes");
        assert_eq!(back, summary);
    }

    #[test]
    fn annotation_input_serde_round_trip() {
        let input = AnnotationInput {
            book_id: "b1".to_owned(),
            kind: "highlight".to_owned(),
            color: None,
            quote: None,
            note: Some("Not".to_owned()),
            locator_json: "{}".to_owned(),
            anchored_hash: "q:00ff".to_owned(),
        };
        let json = serde_json::to_string(&input).expect("AnnotationInput serializes");
        let back: AnnotationInput =
            serde_json::from_str(&json).expect("AnnotationInput deserializes");
        assert_eq!(back, input);
    }

    #[test]
    fn progress_summary_serde_round_trip() {
        let summary = ProgressSummary {
            book_id: "b1".to_owned(),
            locator_json: r#"{"v":1,"type":"pdf","page":7}"#.to_owned(),
            anchored_hash: "q:00ff".to_owned(),
            percent: 0.7,
            page_label: Some("7".to_owned()),
            updated_at: "2026-10-29T12:00:00Z".to_owned(),
            furthest_ord: Some(9),
        };
        let json = serde_json::to_string(&summary).expect("ProgressSummary serializes");
        assert!(json.contains(r#""percent":0.7"#), "unexpected json: {json}");
        assert!(
            json.contains(r#""furthest_ord":9"#),
            "unexpected json: {json}"
        );
        let back: ProgressSummary =
            serde_json::from_str(&json).expect("ProgressSummary deserializes");
        assert_eq!(back, summary);
    }

    #[test]
    fn resume_context_serde_round_trip() {
        let context = ResumeContext {
            book_id: "b1".to_owned(),
            snippet: Some("Işık söndüğünde Marlow mektubu açmadı.".to_owned()),
            last_note: Some(ResumeNote {
                text: "Mektubu neden saklıyor?".to_owned(),
                page: Some(198),
            }),
            next_note: None,
            next_note_at: None,
            last_read_at: Some("2026-11-12T20:00:00Z".to_owned()),
        };
        let json = serde_json::to_string(&context).expect("ResumeContext serializes");
        assert!(
            json.contains(r#""next_note":null"#),
            "unexpected json: {json}"
        );
        let back: ResumeContext = serde_json::from_str(&json).expect("ResumeContext deserializes");
        assert_eq!(back, context);
    }

    #[test]
    fn ipc_error_serde_round_trip() {
        let error = IpcError {
            code: "unknown".to_owned(),
            message: "boom".to_owned(),
            detail: None,
        };
        let json = serde_json::to_string(&error).expect("IpcError serializes");
        assert_eq!(json, r#"{"code":"unknown","message":"boom"}"#);
        let back: IpcError = serde_json::from_str(&json).expect("IpcError deserializes");
        assert_eq!(back, error);
    }

    #[test]
    fn ipc_error_detail_is_optional_and_round_trips() {
        let error = IpcError {
            code: "ai-bad-request".to_owned(),
            message: "The provider rejected the request.".to_owned(),
            detail: Some("HTTP 404: model not found".to_owned()),
        };
        let json = serde_json::to_string(&error).expect("IpcError serializes");
        assert!(json.contains(r#""detail":"HTTP 404: model not found""#));
        let back: IpcError = serde_json::from_str(&json).expect("IpcError deserializes");
        assert_eq!(back, error);
    }

    #[test]
    fn ipc_error_display_is_code_and_message() {
        let error = IpcError {
            code: "unknown".to_owned(),
            message: "boom".to_owned(),
            detail: None,
        };
        assert_eq!(error.to_string(), "unknown: boom");
        let as_std_error: &dyn std::error::Error = &error;
        assert_eq!(as_std_error.to_string(), "unknown: boom");
    }

    #[test]
    fn ts_bindings_are_written_to_the_frontend() {
        export_bindings();
        let dir = generated_dir();
        for file in [
            "AppInfo.ts",
            "BookSummary.ts",
            "BookDetail.ts",
            "OpenFileEvent.ts",
            "DroppedImport.ts",
            "AnnotationSummary.ts",
            "AnnotationInput.ts",
            "ProgressSummary.ts",
            "ResumeNote.ts",
            "ResumeContext.ts",
            "IpcError.ts",
            "ShelfSummary.ts",
            "ReadingSessionSummary.ts",
            "DailyReadingSummary.ts",
            "BookTotalSummary.ts",
            "SettingSummary.ts",
            "BookPreferencesSummary.ts",
            "BookPreferencesInput.ts",
            "AnnotationHit.ts",
            "EpubInfo.ts",
            "EpubChapterSummary.ts",
            "EpubHeading.ts",
            "EpubImage.ts",
            "EpubChapter.ts",
            "MemPageSummary.ts",
            "MemCitationSummary.ts",
            "MemLineSummary.ts",
            "MemLinkSummary.ts",
            "MemPageDetail.ts",
            "MemPageInput.ts",
            "MemCitationInput.ts",
            "MemLineInput.ts",
            "MemLineEditInput.ts",
            "MemSearchHit.ts",
            "MemSuggestionSummary.ts",
            "MemSuggestionInput.ts",
            "MemForgetReceipt.ts",
            "MemBackupTrace.ts",
            "MemBackupPurgeResult.ts",
            "MemReconcileReport.ts",
            "MemReconcileEntry.ts",
        ] {
            let path = dir.join(file);
            let content = std::fs::read_to_string(&path)
                .unwrap_or_else(|e| panic!("exported TS type missing: {} ({e})", path.display()));
            assert!(
                content.contains("export type"),
                "{} does not look like a ts-rs export",
                path.display()
            );
        }
    }
}
