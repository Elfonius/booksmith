//! Queries for the `books` table: insertion, lookup by id/path and the
//! "recently opened" ordering.
//!
//! Values are always written through bound parameters; SQL is built only from
//! compile-time constants, user input never enters SQL text. Clock and id
//! generation are not this crate's job: `id`, `added_at` and `updated_at`
//! come from the caller (`booksmith-import`); the store only writes and reads.
//!
//! `Book` is the read model carrying the columns in scope so far; the remaining
//! columns (cover, metadata, `file_id`, ...) are added in their own slices.

use booksmith_core::fold::fold;
use booksmith_core::ipc::{BookDetail, BookSummary};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde_json::{Map, Value};

use crate::StoreError;
use crate::progress::{StoredProgress, get_progress};

/// Read model of a `books` row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Book {
    pub id: String,
    /// For display, as is.
    pub file_path: String,
    /// Path normalized for identity.
    pub path_key: String,
    pub file_name: String,
    pub format: String,
    pub file_size: i64,
    pub content_hash: Option<String>,
    pub quick_hash: String,
    pub title: String,
    pub author: Option<String>,
    pub series: Option<String>,
    pub volume: Option<String>,
    pub sort_title: String,
    pub added_at: String,
    pub updated_at: String,
    pub last_opened_at: Option<String>,
    pub status: String,
    pub origin: String,
    /// `metadata_json.page_count` (does not touch the schema v3 `books` table); `None` if unknown.
    pub page_count: Option<u32>,
}

/// A new book row: with the id and timestamps produced by the caller.
///
/// `status='ok'`, `content_hash=NULL`, `cover_kind='none'`,
/// `metadata_json='{}'` and `last_opened_at=NULL` are database defaults.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewBook {
    pub id: String,
    pub file_path: String,
    pub path_key: String,
    pub file_name: String,
    pub format: String,
    pub file_size: i64,
    pub quick_hash: String,
    pub title: String,
    pub author: Option<String>,
    pub sort_title: String,
    pub origin: String,
    pub added_at: String,
    pub updated_at: String,
}

impl NewBook {
    /// The same row as the values the INSERT wrote (no re-read needed).
    fn to_book(&self) -> Book {
        Book {
            id: self.id.clone(),
            file_path: self.file_path.clone(),
            path_key: self.path_key.clone(),
            file_name: self.file_name.clone(),
            format: self.format.clone(),
            file_size: self.file_size,
            content_hash: None,
            quick_hash: self.quick_hash.clone(),
            title: self.title.clone(),
            author: self.author.clone(),
            series: None,
            volume: None,
            sort_title: self.sort_title.clone(),
            added_at: self.added_at.clone(),
            updated_at: self.updated_at.clone(),
            last_opened_at: None,
            status: "ok".to_owned(),
            origin: self.origin.clone(),
            page_count: None,
        }
    }
}

/// The column list that is read; matches `row_to_book` one to one in order.
const BOOK_COLUMNS: &str = concat!(
    "id, file_path, path_key, file_name, format, file_size, ",
    "content_hash, quick_hash, title, author, series, volume, sort_title, ",
    "added_at, updated_at, last_opened_at, status, origin, metadata_json"
);

/// Writes a single book. A `path_key` UNIQUE violation is returned as `StoreError::Sqlite`
/// (the same file cannot be added twice).
pub fn insert_book(conn: &Connection, book: &NewBook) -> Result<Book, StoreError> {
    conn.execute(
        "INSERT INTO books (
            id, file_path, path_key, file_name, format, file_size, quick_hash,
            title, author, sort_title, origin, added_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
        params![
            book.id,
            book.file_path,
            book.path_key,
            book.file_name,
            book.format,
            book.file_size,
            book.quick_hash,
            book.title,
            book.author,
            book.sort_title,
            book.origin,
            book.added_at,
            book.updated_at,
        ],
    )?;
    Ok(book.to_book())
}

/// A single book by id; `None` if absent.
pub fn book_by_id(conn: &Connection, id: &str) -> Result<Option<Book>, StoreError> {
    let sql = format!("SELECT {BOOK_COLUMNS} FROM books WHERE id = ?1");
    Ok(conn.query_row(&sql, params![id], row_to_book).optional()?)
}

/// A single book by normalized path (`path_key`); `None` if absent. The
/// only query for dedupe.
pub fn book_by_path_key(conn: &Connection, key: &str) -> Result<Option<Book>, StoreError> {
    let sql = format!("SELECT {BOOK_COLUMNS} FROM books WHERE path_key = ?1");
    Ok(conn.query_row(&sql, params![key], row_to_book).optional()?)
}

/// "Recently opened" (removed books, `status='removed'`, are excluded):
/// first `last_opened_at` (newest), never-opened last
/// (`NULLS LAST`), ties broken by `added_at` (newest), then id (stable order).
pub fn recent_books(conn: &Connection, limit: u32) -> Result<Vec<Book>, StoreError> {
    // `(last_opened_at IS NULL)` pushes NULLs to the end; it gives the same result without
    // depending on the `NULLS LAST` syntax (SQLite >= 3.30).
    let sql = format!(
        "SELECT {BOOK_COLUMNS} FROM books
         WHERE status <> 'removed'
         ORDER BY (last_opened_at IS NULL), last_opened_at DESC, added_at DESC, id
         LIMIT ?1"
    );
    let mut stmt = conn.prepare(&sql)?;
    let books = stmt
        .query_map(params![limit], row_to_book)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(books)
}

/// A page for the library grid: only `origin='library'` and non-removed
/// (`status <> 'removed'`) books,
/// `last_opened_at DESC NULLS LAST, added_at DESC, id`. The returned `u32` is the total
/// number of library books, independent of paging (the client knows when to stop).
///
/// `origin='opened'` books (a bill/statement opened via "Open with")
/// do not appear here; only [`recent_books`] ("Recently opened") lists them too.
pub fn library_page(
    conn: &Connection,
    offset: u32,
    limit: u32,
) -> Result<(Vec<Book>, u32), StoreError> {
    // Count and list in a single read transaction: the same snapshot.
    let tx = conn.unchecked_transaction()?;
    let total: u32 = tx.query_row(
        "SELECT COUNT(*) FROM books WHERE origin = 'library' AND status <> 'removed'",
        [],
        |row| row.get(0),
    )?;
    let sql = format!(
        "SELECT {BOOK_COLUMNS} FROM books
         WHERE origin = 'library' AND status <> 'removed'
         ORDER BY (last_opened_at IS NULL), last_opened_at DESC, added_at DESC, id
         LIMIT ?1 OFFSET ?2"
    );
    let mut stmt = tx.prepare(&sql)?;
    let books = stmt
        .query_map(params![limit, offset], row_to_book)?
        .collect::<Result<Vec<_>, _>>()?;
    drop(stmt);
    tx.commit()?;
    Ok((books, total))
}

/// **Opening** a book: `last_opened_at = now`; additionally,
/// if `upgrade_to_library`, `origin` goes `opened` -> `library` and `updated_at`
/// is refreshed. `library` never drops back to `opened` (this function does not
/// write in that direction). Returns the current row; `None` if the id is absent.
pub fn mark_book_opened(
    conn: &Connection,
    id: &str,
    now: &str,
    upgrade_to_library: bool,
) -> Result<Option<Book>, StoreError> {
    conn.execute(
        "UPDATE books SET
             last_opened_at = ?2,
             updated_at = CASE WHEN ?3 = 1 AND origin = 'opened' THEN ?2 ELSE updated_at END,
             origin = CASE WHEN ?3 = 1 THEN 'library' ELSE origin END
         WHERE id = ?1",
        params![id, now, upgrade_to_library],
    )?;
    book_by_id(conn, id)
}

/// Origin upgrade without an open (e.g. bulk add): `opened` -> `library`,
/// `updated_at = now`; `last_opened_at` is unchanged. Rows already `library` are untouched.
pub fn upgrade_book_to_library(
    conn: &Connection,
    id: &str,
    now: &str,
) -> Result<Option<Book>, StoreError> {
    conn.execute(
        "UPDATE books SET origin = 'library', updated_at = ?2
         WHERE id = ?1 AND origin = 'opened'",
        params![id, now],
    )?;
    book_by_id(conn, id)
}

/// All books for export, in a stable order by id.
///
/// The caller decides which books go into the document (by default
/// `origin='library'` plus `opened` books that have notes); this query
/// is just a read-only list. **Removed (`removed`) books are returned too**:
/// removal does not change the export.
pub fn all_books(conn: &Connection) -> Result<Vec<Book>, StoreError> {
    let sql = format!("SELECT {BOOK_COLUMNS} FROM books ORDER BY id");
    let mut stmt = conn.prepare(&sql)?;
    let books = stmt
        .query_map([], row_to_book)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(books)
}

/// The first book matching the full content hash (import matching).
/// More than one match means a corrupt library; the first by `id` order is chosen.
/// Removed (`removed`) rows do not count in the *duplicate record* decision.
pub fn book_by_content_hash(conn: &Connection, hash: &str) -> Result<Option<Book>, StoreError> {
    let sql = format!(
        "SELECT {BOOK_COLUMNS} FROM books
         WHERE content_hash = ?1 AND status <> 'removed'
         ORDER BY id LIMIT 1"
    );
    Ok(conn
        .query_row(&sql, params![hash], row_to_book)
        .optional()?)
}

/// The first book matching `quick_hash` + `file_size`; import matching for
/// books whose `content_hash` has not yet been computed.
/// Removed (`removed`) rows do not count.
pub fn book_by_quick_hash_and_size(
    conn: &Connection,
    quick_hash: &str,
    file_size: i64,
) -> Result<Option<Book>, StoreError> {
    let sql = format!(
        "SELECT {BOOK_COLUMNS} FROM books
         WHERE quick_hash = ?1 AND file_size = ?2 AND status <> 'removed'
         ORDER BY id LIMIT 1"
    );
    Ok(conn
        .query_row(&sql, params![quick_hash, file_size], row_to_book)
        .optional()?)
}

/// **All** non-removed books matching `quick_hash` + `file_size` (in id order).
/// For folder-scan classification: whether the same content is a copy or a moved
/// lost book is decided by the caller using file existence and the full hash.
pub fn books_by_quick_hash_and_size(
    conn: &Connection,
    quick_hash: &str,
    file_size: i64,
) -> Result<Vec<Book>, StoreError> {
    let sql = format!(
        "SELECT {BOOK_COLUMNS} FROM books
         WHERE quick_hash = ?1 AND file_size = ?2 AND status <> 'removed'
         ORDER BY id"
    );
    let mut stmt = conn.prepare(&sql)?;
    let books = stmt
        .query_map(params![quick_hash, file_size], row_to_book)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(books)
}

/// List of `(id, file_path)` for non-removed `origin='library'` books: a light read
/// for "is this path registered" and the lost-book scan (carries no cover/metadata).
pub fn library_book_paths(conn: &Connection) -> Result<Vec<(String, String)>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT id, file_path FROM books
         WHERE origin = 'library' AND status <> 'removed'
         ORDER BY id",
    )?;
    let rows = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// Writes the full content hash. Writes only if empty: an existing hash is not
/// overwritten (identity does not change). The row's `updated_at` is untouched (user data did not change).
pub fn set_content_hash(conn: &Connection, id: &str, hash: &str) -> Result<bool, StoreError> {
    let changed = conn.execute(
        "UPDATE books SET content_hash = ?2 WHERE id = ?1 AND content_hash IS NULL",
        params![id, hash],
    )?;
    Ok(changed > 0)
}

/// New location info ([`relink_book`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RelinkTarget {
    pub file_path: String,
    pub path_key: String,
    pub file_name: String,
    pub file_size: i64,
    pub quick_hash: String,
}

/// Links the book to its new file location: only `file_path`, `path_key`,
/// `file_name`, `file_size`, `quick_hash`, `updated_at` and a stale `missing`/`changed` status
/// change. **Book id, notes, progress, shelves, title and author stay as they are**
/// (all are tied to `books.id`). A single `UPDATE` (atomic).
///
/// If the new `path_key` belongs to another book, [`StoreError::Conflict`] is returned and nothing
/// is written (two records never merge silently). A removed (`removed`) book is not relinked.
pub fn relink_book(
    conn: &Connection,
    id: &str,
    target: &RelinkTarget,
    now: &str,
) -> Result<(), StoreError> {
    let owner: Option<String> = conn
        .query_row(
            "SELECT id FROM books WHERE path_key = ?1",
            params![target.path_key],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(owner) = owner
        && owner != id
    {
        return Err(StoreError::Conflict(
            "the file is already in the library as another book".to_owned(),
        ));
    }
    let changed = conn.execute(
        "UPDATE books SET
             file_path = ?2, path_key = ?3, file_name = ?4, file_size = ?5, quick_hash = ?6,
             status = CASE WHEN status IN ('missing', 'changed') THEN 'ok' ELSE status END,
             updated_at = ?7
         WHERE id = ?1 AND status <> 'removed'",
        params![
            id,
            target.file_path,
            target.path_key,
            target.file_name,
            target.file_size,
            target.quick_hash,
            now
        ],
    )?;
    if changed == 0 {
        return Err(StoreError::NotFound("book".to_owned()));
    }
    Ok(())
}

/// The result of [`remove`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoveOutcome {
    /// State before removal (`books.removed_from_status`); `restore` returns to it.
    pub removed_from_status: String,
    /// The book was already removed (second call); nothing was written.
    pub already_removed: bool,
}

/// Soft-removes the book: `status='removed'` and the previous
/// status goes to `removed_from_status`. The book row, progress, notes and FTS rows are
/// **not deleted**; the file is untouched (the store does no file access).
///
/// A single `UPDATE` statement: SQLite SET expressions read the old row, so the status
/// and previous status are written together, atomically. A second call is idempotent and
/// does not overwrite the previous status; a nonexistent id gives [`StoreError::NotFound`].
pub fn remove(conn: &Connection, id: &str) -> Result<RemoveOutcome, StoreError> {
    // Resume: the resume sentence is deleted along with the book. `secure_delete`
    // is enabled before the write; trace wiping (checkpoint + VACUUM) runs after the transaction.
    let had_snippet = crate::progress::resume_snippet_present(conn, id)?;
    if had_snippet {
        crate::progress::enable_secure_delete(conn);
    }
    let tx = conn.unchecked_transaction()?;
    let changed = tx.execute(
        "UPDATE books SET removed_from_status = status, status = 'removed'
         WHERE id = ?1 AND status <> 'removed'",
        params![id],
    )?;
    let row: Option<(String, Option<String>)> = tx
        .query_row(
            "SELECT status, removed_from_status FROM books WHERE id = ?1",
            params![id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let Some((_, previous)) = row else {
        return Err(StoreError::NotFound("book".to_owned()));
    };
    if had_snippet {
        tx.execute(
            "UPDATE reading_progress SET resume_snippet = NULL WHERE book_id = ?1",
            params![id],
        )?;
    }
    tx.commit()?;
    if had_snippet {
        crate::progress::scrub_after_forget(conn);
    }
    Ok(RemoveOutcome {
        removed_from_status: previous.unwrap_or_else(|| "ok".to_owned()),
        already_removed: changed == 0,
    })
}

/// Returns a removed book to its previous state (`removed_from_status`, `ok` if
/// NULL). A silent no-op on a non-removed book; a nonexistent id gives
/// [`StoreError::NotFound`]. A single `UPDATE` (atomic).
pub fn restore(conn: &Connection, id: &str) -> Result<(), StoreError> {
    let changed = conn.execute(
        "UPDATE books SET
             status = CASE
                 WHEN removed_from_status IS NULL OR removed_from_status = 'removed' THEN 'ok'
                 ELSE removed_from_status
             END,
             removed_from_status = NULL
         WHERE id = ?1 AND status = 'removed'",
        params![id],
    )?;
    if changed == 0 {
        let exists: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM books WHERE id = ?1)",
            params![id],
            |row| row.get(0),
        )?;
        if !exists {
            return Err(StoreError::NotFound("book".to_owned()));
        }
    }
    Ok(())
}

/// Like [`book_by_content_hash`], but removed (`removed`) rows match too
/// (a visible row comes first). For importing an export document:
/// notes attach to a removed book in the same way as an id match; the row
/// stays `removed` (notes are kept and exported).
pub fn book_by_content_hash_including_removed(
    conn: &Connection,
    hash: &str,
) -> Result<Option<Book>, StoreError> {
    let sql = format!(
        "SELECT {BOOK_COLUMNS} FROM books
         WHERE content_hash = ?1
         ORDER BY (status = 'removed'), id LIMIT 1"
    );
    Ok(conn
        .query_row(&sql, params![hash], row_to_book)
        .optional()?)
}

/// Like [`book_by_quick_hash_and_size`], but removed rows match too
/// (a visible row comes first); see [`book_by_content_hash_including_removed`].
pub fn book_by_quick_hash_and_size_including_removed(
    conn: &Connection,
    quick_hash: &str,
    file_size: i64,
) -> Result<Option<Book>, StoreError> {
    let sql = format!(
        "SELECT {BOOK_COLUMNS} FROM books
         WHERE quick_hash = ?1 AND file_size = ?2
         ORDER BY (status = 'removed'), id LIMIT 1"
    );
    Ok(conn
        .query_row(&sql, params![quick_hash, file_size], row_to_book)
        .optional()?)
}

/// Revives a removed book whose file was just found/opened: only the
/// presence-related stale status (`missing`, empty or `ok`) becomes `ok`; integrity
/// statuses (`corrupt`, `unsupported`, `changed`) are not cleared by evidence of presence and
/// are kept. This is how it differs from [`restore`] (which always writes the previous status).
/// A no-op on a non-removed row; a single `UPDATE`.
pub fn revive_present(conn: &Connection, id: &str) -> Result<(), StoreError> {
    conn.execute(
        "UPDATE books SET
             status = CASE
                 WHEN removed_from_status IN ('corrupt', 'unsupported', 'changed')
                     THEN removed_from_status
                 ELSE 'ok'
             END,
             removed_from_status = NULL
         WHERE id = ?1 AND status = 'removed'",
        params![id],
    )?;
    Ok(())
}

fn row_to_book(row: &Row<'_>) -> rusqlite::Result<Book> {
    Ok(Book {
        id: row.get(0)?,
        file_path: row.get(1)?,
        path_key: row.get(2)?,
        file_name: row.get(3)?,
        format: row.get(4)?,
        file_size: row.get(5)?,
        content_hash: row.get(6)?,
        quick_hash: row.get(7)?,
        title: row.get(8)?,
        author: row.get(9)?,
        series: row.get(10)?,
        volume: row.get(11)?,
        sort_title: row.get(12)?,
        added_at: row.get(13)?,
        updated_at: row.get(14)?,
        last_opened_at: row.get(15)?,
        status: row.get(16)?,
        origin: row.get(17)?,
        page_count: page_count_of(&row.get::<_, String>(18)?),
    })
}

/// `page_count` inside `metadata_json` (positive integer); corrupt/missing JSON gives `None`.
fn page_count_of(metadata_json: &str) -> Option<u32> {
    let value: Value = serde_json::from_str(metadata_json).ok()?;
    let count = value.get("page_count")?.as_u64()?;
    u32::try_from(count).ok().filter(|count| *count >= 1)
}

/// Conversion for the single-book command (`book_get`). Path fields
/// (`file_path`, `path_key`) are deliberately not carried.
impl From<&Book> for BookDetail {
    fn from(book: &Book) -> Self {
        Self {
            id: book.id.clone(),
            title: book.title.clone(),
            format: book.format.clone(),
            file_size: u64::try_from(book.file_size).unwrap_or(0),
            quick_hash: book.quick_hash.clone(),
            author: book.author.clone(),
        }
    }
}

/// Conversion for the list/command payload (`BookSummary`). Progress and file
/// status are unknown (`None`/`false`); use [`BookRow::to_summary`] for those.
impl From<&Book> for BookSummary {
    fn from(book: &Book) -> Self {
        Self {
            id: book.id.clone(),
            title: book.title.clone(),
            format: book.format.clone(),
            file_size: u64::try_from(book.file_size).unwrap_or(0),
            quick_hash: book.quick_hash.clone(),
            last_opened_at: book.last_opened_at.clone(),
            added_at: book.added_at.clone(),
            author: book.author.clone(),
            page_count: book.page_count,
            current_page: None,
            progress: None,
            missing: false,
        }
    }
}

/// Book row + its saved progress (for the library card). File presence
/// is not the store's job (no file access): the caller supplies `missing`.
#[derive(Debug, Clone, PartialEq)]
pub struct BookRow {
    pub book: Book,
    pub progress: Option<StoredProgress>,
}

impl BookRow {
    /// Card payload: the progress ratio is clamped to 0..1 (`None` if not finite), the page
    /// is `locator_json.page` (1-based).
    pub fn to_summary(&self, missing: bool) -> BookSummary {
        let mut summary = BookSummary::from(&self.book);
        if let Some(progress) = &self.progress {
            summary.progress = progress
                .percent
                .is_finite()
                .then(|| progress.percent.clamp(0.0, 1.0));
            summary.current_page = locator_page(&progress.locator_json);
        }
        summary.missing = missing;
        summary
    }
}

/// `locator_json.page` (positive integer); otherwise `None`.
fn locator_page(locator_json: &str) -> Option<u32> {
    let value: Value = serde_json::from_str(locator_json).ok()?;
    let page = value.get("page")?.as_u64()?;
    u32::try_from(page).ok().filter(|page| *page >= 1)
}

/// Attaches each book's saved progress (one indexed query per book).
pub fn with_progress(conn: &Connection, books: Vec<Book>) -> Result<Vec<BookRow>, StoreError> {
    books
        .into_iter()
        .map(|book| {
            let progress = get_progress(conn, &book.id)?;
            Ok(BookRow { book, progress })
        })
        .collect()
}

/// [`library_page`] + progress: for library cards.
pub fn library_rows(
    conn: &Connection,
    offset: u32,
    limit: u32,
) -> Result<(Vec<BookRow>, u32), StoreError> {
    let (books, total) = library_page(conn, offset, limit)?;
    Ok((with_progress(conn, books)?, total))
}

/// [`recent_books`] + progress.
pub fn recent_rows(conn: &Connection, limit: u32) -> Result<Vec<BookRow>, StoreError> {
    with_progress(conn, recent_books(conn, limit)?)
}

/// A single book + progress; `None` if the id is absent.
pub fn book_row_by_id(conn: &Connection, id: &str) -> Result<Option<BookRow>, StoreError> {
    match book_by_id(conn, id)? {
        None => Ok(None),
        Some(book) => {
            let progress = get_progress(conn, &book.id)?;
            Ok(Some(BookRow { book, progress }))
        }
    }
}

/// Maximum title length (Unicode characters).
pub const MAX_TITLE_CHARS: usize = 300;
/// Maximum author length (Unicode characters).
pub const MAX_AUTHOR_CHARS: usize = 200;
/// Largest accepted page count; anything above is treated as corrupt metadata.
pub const MAX_PAGE_COUNT: u32 = 1_000_000;

/// `book_update_metadata` input (raw values; sanitizing is done here).
/// A `None` field is left unchanged.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct MetadataUpdate {
    /// A title that is empty or only control characters falls back to the file name (without extension).
    pub title: Option<String>,
    /// An empty author sets `NULL`.
    pub author: Option<String>,
    pub page_count: Option<u32>,
}

/// Text cleanup: every control character (including line breaks and tabs) and
/// Unicode whitespace run becomes a single space, the ends are trimmed, at most `max_chars`
/// characters remain (cut at a character boundary, never half a character).
pub fn clean_metadata_text(raw: &str, max_chars: usize) -> String {
    let mut out = String::new();
    let mut pending_space = false;
    for ch in raw.chars() {
        if ch.is_control() || ch.is_whitespace() {
            pending_space = !out.is_empty();
            continue;
        }
        if pending_space {
            out.push(' ');
            pending_space = false;
        }
        out.push(ch);
    }
    out.chars()
        .take(max_chars)
        .collect::<String>()
        .trim_end()
        .to_owned()
}

/// Title from the file name: the last extension is dropped; if the result is empty, the file name itself.
fn title_from_file_name(file_name: &str) -> String {
    let stem = file_name
        .rsplit_once('.')
        .map_or(file_name, |(stem, _)| stem);
    let cleaned = clean_metadata_text(stem, MAX_TITLE_CHARS);
    if cleaned.is_empty() {
        clean_metadata_text(file_name, MAX_TITLE_CHARS)
    } else {
        cleaned
    }
}

/// Sort key: `fold(title)` + U+0000 + original title (same format as `register::sort_title`;
/// case/accent independent, the original title breaks ties).
fn sort_title_of(title: &str) -> String {
    format!("{}\u{0}{title}", fold(title))
}

/// Persists the book's title/author/page count: the raw values the frontend
/// read from PDF.js are **validated** here (length limit, control-character
/// cleanup, empty title -> file name), `fold` sort keys are produced
/// and everything is written in a single transaction. If `metadata_json.source == "manual"`
/// (a user edit), the title and author are not overwritten; only the page
/// count is written. If no value changed the row is untouched (`updated_at`
/// stays the same), so it is safe to call on every open.
///
/// Errors: an unknown id gives [`StoreError::NotFound`]; a `page_count` of 0 or
/// above [`MAX_PAGE_COUNT`] gives [`StoreError::Conflict`].
pub fn update_book_metadata(
    conn: &mut Connection,
    id: &str,
    update: &MetadataUpdate,
    now: &str,
) -> Result<Book, StoreError> {
    if let Some(count) = update.page_count
        && !(1..=MAX_PAGE_COUNT).contains(&count)
    {
        return Err(StoreError::Conflict(format!(
            "page_count must be within 1..={MAX_PAGE_COUNT}"
        )));
    }
    let tx = conn.transaction()?;
    let sql = format!("SELECT {BOOK_COLUMNS} FROM books WHERE id = ?1");
    let current = tx
        .query_row(&sql, params![id], row_to_book)
        .optional()?
        .ok_or_else(|| StoreError::NotFound(format!("book {id}")))?;
    let raw_json: String = tx.query_row(
        "SELECT metadata_json FROM books WHERE id = ?1",
        params![id],
        |row| row.get(0),
    )?;
    let mut metadata: Map<String, Value> = match serde_json::from_str(&raw_json) {
        Ok(Value::Object(map)) => map,
        _ => Map::new(),
    };
    let manual = metadata.get("source").and_then(Value::as_str) == Some("manual");

    let mut title = current.title.clone();
    let mut author = current.author.clone();
    if !manual {
        if let Some(raw) = &update.title {
            let cleaned = clean_metadata_text(raw, MAX_TITLE_CHARS);
            title = if cleaned.is_empty() {
                title_from_file_name(&current.file_name)
            } else {
                cleaned
            };
        }
        if let Some(raw) = &update.author {
            let cleaned = clean_metadata_text(raw, MAX_AUTHOR_CHARS);
            author = (!cleaned.is_empty()).then_some(cleaned);
        }
    }
    let page_count = update.page_count.or(current.page_count);

    if title == current.title && author == current.author && page_count == current.page_count {
        tx.commit()?;
        return Ok(current);
    }

    if let Some(count) = page_count {
        metadata.insert("page_count".to_owned(), Value::from(count));
    }
    metadata
        .entry("source".to_owned())
        .or_insert_with(|| Value::from("auto"));
    let metadata_json = serde_json::to_string(&Value::Object(metadata))
        .map_err(|error| StoreError::Export(error.to_string()))?;
    tx.execute(
        "UPDATE books SET
             title = ?2, author = ?3, sort_title = ?4, sort_author = ?5,
             metadata_json = ?6, updated_at = ?7
         WHERE id = ?1",
        params![
            id,
            title,
            author,
            sort_title_of(&title),
            author.as_deref().map(fold),
            metadata_json,
            now,
        ],
    )?;
    let updated = tx.query_row(&sql, params![id], row_to_book)?;
    tx.commit()?;
    Ok(updated)
}

/// Maximum series length (Unicode characters).
pub const MAX_SERIES_CHARS: usize = 200;

/// Editable book info: title, author, series and the original values
/// from the file. The book file is never touched; only BookSmith's DB.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BookDetails {
    pub id: String,
    pub title: String,
    pub author: Option<String>,
    pub series: Option<String>,
    pub file_name: String,
    /// There is a user edit (`metadata_json.source == "manual"`).
    pub edited: bool,
    /// Values before the edit (from the file); if there is no edit, they are the current values.
    pub original_title: String,
    pub original_author: Option<String>,
    pub original_series: Option<String>,
}

/// `book_details_set` input: raw texts (sanitizing is done here).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DetailsUpdate {
    /// A title that is empty or only control characters falls back to the file name (without extension).
    pub title: String,
    /// An empty author sets `NULL`.
    pub author: Option<String>,
    /// An empty series sets `NULL`.
    pub series: Option<String>,
}

fn metadata_map(raw_json: &str) -> Map<String, Value> {
    match serde_json::from_str(raw_json) {
        Ok(Value::Object(map)) => map,
        _ => Map::new(),
    }
}

fn is_manual(metadata: &Map<String, Value>) -> bool {
    metadata.get("source").and_then(Value::as_str) == Some("manual")
}

fn opt_text(value: Option<&Value>) -> Option<String> {
    value.and_then(Value::as_str).map(str::to_owned)
}

fn details_of(book: &Book, metadata: &Map<String, Value>) -> BookDetails {
    let edited = is_manual(metadata);
    let original = metadata.get("original").and_then(Value::as_object);
    let (original_title, original_author, original_series) = match original.filter(|_| edited) {
        Some(map) => (
            opt_text(map.get("title")).unwrap_or_else(|| book.title.clone()),
            opt_text(map.get("author")),
            opt_text(map.get("series")),
        ),
        None => (book.title.clone(), book.author.clone(), book.series.clone()),
    };
    BookDetails {
        id: book.id.clone(),
        title: book.title.clone(),
        author: book.author.clone(),
        series: book.series.clone(),
        file_name: book.file_name.clone(),
        edited,
        original_title,
        original_author,
        original_series,
    }
}

fn load_details(
    tx: &rusqlite::Transaction<'_>,
    id: &str,
) -> Result<(Book, Map<String, Value>), StoreError> {
    let sql = format!("SELECT {BOOK_COLUMNS} FROM books WHERE id = ?1");
    let book = tx
        .query_row(&sql, params![id], row_to_book)
        .optional()?
        .ok_or_else(|| StoreError::NotFound(format!("book {id}")))?;
    let raw: String = tx.query_row(
        "SELECT metadata_json FROM books WHERE id = ?1",
        params![id],
        |row| row.get(0),
    )?;
    Ok((book, metadata_map(&raw)))
}

/// The edit dialog's current + original values; an unknown id gives `NotFound`.
pub fn book_details_get(conn: &mut Connection, id: &str) -> Result<BookDetails, StoreError> {
    let tx = conn.transaction()?;
    let (book, metadata) = load_details(&tx, id)?;
    tx.commit()?;
    Ok(details_of(&book, &metadata))
}

/// Writes the user's title/author/series edits **to the DB only** (the book
/// file is unchanged). Single transaction: sanitized values, the `fold` sort
/// keys (`sort_title`, `sort_author`) and `metadata_json` are written together;
/// `source` becomes `manual` (later automatic metadata reads do not overwrite
/// the title/author, [`update_book_metadata`]) and on the first edit the values from the file
/// are saved under `metadata_json.original` ([`reset_book_details`] returns to these).
/// An empty title falls back to the file name. If no value changed the row is untouched.
pub fn update_book_details(
    conn: &mut Connection,
    id: &str,
    update: &DetailsUpdate,
    now: &str,
) -> Result<BookDetails, StoreError> {
    let tx = conn.transaction()?;
    let (book, mut metadata) = load_details(&tx, id)?;
    let cleaned_title = clean_metadata_text(&update.title, MAX_TITLE_CHARS);
    let title = if cleaned_title.is_empty() {
        title_from_file_name(&book.file_name)
    } else {
        cleaned_title
    };
    let clean_opt = |raw: &Option<String>, max: usize| {
        raw.as_deref()
            .map(|value| clean_metadata_text(value, max))
            .filter(|value| !value.is_empty())
    };
    let author = clean_opt(&update.author, MAX_AUTHOR_CHARS);
    let series = clean_opt(&update.series, MAX_SERIES_CHARS);
    if title == book.title && author == book.author && series == book.series {
        tx.commit()?;
        return Ok(details_of(&book, &metadata));
    }

    let keeps_original =
        is_manual(&metadata) && metadata.get("original").is_some_and(Value::is_object);
    if !keeps_original {
        let mut original = Map::new();
        original.insert("title".to_owned(), Value::from(book.title.clone()));
        original.insert(
            "author".to_owned(),
            book.author.clone().map_or(Value::Null, Value::from),
        );
        original.insert(
            "series".to_owned(),
            book.series.clone().map_or(Value::Null, Value::from),
        );
        metadata.insert("original".to_owned(), Value::Object(original));
    }
    metadata.insert("source".to_owned(), Value::from("manual"));
    write_details(
        &tx,
        id,
        &title,
        author.as_deref(),
        series.as_deref(),
        &metadata,
        now,
    )?;
    let (book, metadata) = load_details(&tx, id)?;
    tx.commit()?;
    Ok(details_of(&book, &metadata))
}

/// "Revert to file info": writes back the saved original title/author/series, deletes the `original`
/// record and sets `source` to `auto` (automatic metadata reading processes it
/// again). On a never-edited book the row is untouched. Single transaction.
pub fn reset_book_details(
    conn: &mut Connection,
    id: &str,
    now: &str,
) -> Result<BookDetails, StoreError> {
    let tx = conn.transaction()?;
    let (book, mut metadata) = load_details(&tx, id)?;
    if !is_manual(&metadata) {
        tx.commit()?;
        return Ok(details_of(&book, &metadata));
    }
    let original = metadata.get("original").and_then(Value::as_object).cloned();
    let (title, author, series) = match &original {
        Some(map) => (
            opt_text(map.get("title"))
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| title_from_file_name(&book.file_name)),
            opt_text(map.get("author")),
            opt_text(map.get("series")),
        ),
        // Old manually-marked record without a saved original: title from the file name, author/series empty.
        None => (title_from_file_name(&book.file_name), None, None),
    };
    metadata.remove("original");
    metadata.insert("source".to_owned(), Value::from("auto"));
    write_details(
        &tx,
        id,
        &title,
        author.as_deref(),
        series.as_deref(),
        &metadata,
        now,
    )?;
    let (book, metadata) = load_details(&tx, id)?;
    tx.commit()?;
    Ok(details_of(&book, &metadata))
}

fn write_details(
    tx: &rusqlite::Transaction<'_>,
    id: &str,
    title: &str,
    author: Option<&str>,
    series: Option<&str>,
    metadata: &Map<String, Value>,
    now: &str,
) -> Result<(), StoreError> {
    let metadata_json = serde_json::to_string(&Value::Object(metadata.clone()))
        .map_err(|error| StoreError::Export(error.to_string()))?;
    tx.execute(
        "UPDATE books SET
             title = ?2, author = ?3, series = ?4, sort_title = ?5, sort_author = ?6,
             metadata_json = ?7, updated_at = ?8
         WHERE id = ?1",
        params![
            id,
            title,
            author,
            series,
            sort_title_of(title),
            author.map(fold),
            metadata_json,
            now,
        ],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_db() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("booksmith.db");
        let mut conn = crate::open(&path).expect("open");
        crate::migrate(&mut conn, None).expect("migrate");
        (dir, conn)
    }

    fn new_book(id: &str, path_key: &str, added_at: &str) -> NewBook {
        NewBook {
            id: id.to_owned(),
            file_path: format!("C:\\books\\{id}.pdf"),
            path_key: path_key.to_owned(),
            file_name: format!("{id}.pdf"),
            format: "pdf".to_owned(),
            file_size: 4096,
            quick_hash: "q:0000".to_owned(),
            title: id.to_owned(),
            author: None,
            sort_title: id.to_ascii_uppercase(),
            origin: "opened".to_owned(),
            added_at: added_at.to_owned(),
            updated_at: added_at.to_owned(),
        }
    }

    fn insert(conn: &Connection, id: &str, added_at: &str) -> Book {
        let key = format!("C:\\BOOKS\\{}.PDF", id.to_ascii_uppercase());
        insert_book(conn, &new_book(id, &key, added_at)).expect("insert book")
    }

    #[test]
    fn insert_and_read_round_trip() {
        let (_dir, conn) = test_db();
        let inserted = insert(&conn, "b1", "2026-10-29T10:00:00Z");

        let read = book_by_id(&conn, "b1")
            .expect("book_by_id")
            .expect("book exists");
        assert_eq!(read, inserted);
        assert_eq!(read.status, "ok");
        assert_eq!(read.origin, "opened");
        assert_eq!(read.content_hash, None);
        assert_eq!(read.last_opened_at, None);
        assert_eq!(read.file_size, 4096);
    }

    #[test]
    fn book_by_id_and_path_key_return_none_for_unknown_values() {
        let (_dir, conn) = test_db();
        insert(&conn, "b1", "2026-10-29T10:00:00Z");

        assert!(book_by_id(&conn, "nope").expect("query").is_none());
        assert!(
            book_by_path_key(&conn, "C:\\BOOKS\\NOPE.PDF")
                .expect("query")
                .is_none()
        );
        let found = book_by_path_key(&conn, "C:\\BOOKS\\B1.PDF")
            .expect("query")
            .expect("book exists");
        assert_eq!(found.id, "b1");
    }

    #[test]
    fn duplicate_path_key_is_rejected() {
        let (_dir, conn) = test_db();
        insert(&conn, "b1", "2026-10-29T10:00:00Z");

        let duplicate = new_book("b2", "C:\\BOOKS\\B1.PDF", "2026-10-29T11:00:00Z");
        let error = insert_book(&conn, &duplicate).expect_err("duplicate path_key");
        assert!(matches!(error, StoreError::Sqlite(_)));

        let count: u32 = conn
            .query_row("SELECT COUNT(*) FROM books", [], |row| row.get(0))
            .expect("count");
        assert_eq!(count, 1);
    }

    #[test]
    fn unknown_format_is_rejected_by_the_check_constraint() {
        let (_dir, conn) = test_db();
        let mut book = new_book("b1", "C:\\BOOKS\\B1.PDF", "2026-10-29T10:00:00Z");
        book.format = "docx".to_owned();

        assert!(matches!(
            insert_book(&conn, &book),
            Err(StoreError::Sqlite(_))
        ));
    }

    #[test]
    fn recent_books_orders_opened_first_then_newest_added() {
        let (_dir, conn) = test_db();
        insert(&conn, "b1", "2026-10-01T10:00:00Z"); // never opened, old
        insert(&conn, "b2", "2026-10-02T10:00:00Z"); // opened, newest
        insert(&conn, "b3", "2026-10-03T10:00:00Z"); // opened, older
        insert(&conn, "b4", "2026-10-05T10:00:00Z"); // never opened, new
        conn.execute(
            "UPDATE books SET last_opened_at = '2026-10-10T10:00:00Z' WHERE id = 'b3'",
            [],
        )
        .expect("update b3");
        conn.execute(
            "UPDATE books SET last_opened_at = '2026-10-11T10:00:00Z' WHERE id = 'b2'",
            [],
        )
        .expect("update b2");

        let ids = |limit: u32| -> Vec<String> {
            recent_books(&conn, limit)
                .expect("recent")
                .into_iter()
                .map(|book| book.id)
                .collect()
        };
        assert_eq!(ids(10), ["b2", "b3", "b4", "b1"]);
        assert_eq!(ids(2), ["b2", "b3"]);
        assert_eq!(ids(0), Vec::<String>::new());
    }

    #[test]
    fn recent_books_ties_break_on_added_at_then_id() {
        let (_dir, conn) = test_db();
        insert(&conn, "b2", "2026-10-02T10:00:00Z");
        insert(&conn, "b1", "2026-10-02T10:00:00Z");

        let ids: Vec<String> = recent_books(&conn, 10)
            .expect("recent")
            .into_iter()
            .map(|book| book.id)
            .collect();
        assert_eq!(ids, ["b1", "b2"]);
    }

    fn insert_with_origin(conn: &Connection, id: &str, origin: &str, added_at: &str) -> Book {
        let key = format!("C:\\BOOKS\\{}.PDF", id.to_ascii_uppercase());
        let mut book = new_book(id, &key, added_at);
        book.origin = origin.to_owned();
        insert_book(conn, &book).expect("insert book")
    }

    fn page_ids(conn: &Connection, offset: u32, limit: u32) -> (Vec<String>, u32) {
        let (books, total) = library_page(conn, offset, limit).expect("library page");
        (books.into_iter().map(|book| book.id).collect(), total)
    }

    #[test]
    fn library_lists_beyond_twenty() {
        let (_dir, conn) = test_db();
        for index in 0..25 {
            insert_with_origin(
                &conn,
                &format!("b{index:02}"),
                "library",
                &format!("2026-10-01T10:00:{index:02}Z"),
            );
        }

        let (first, total) = page_ids(&conn, 0, 20);
        assert_eq!(total, 25);
        assert_eq!(first.len(), 20);
        let (second, total) = page_ids(&conn, 20, 20);
        assert_eq!(total, 25, "toplam sayfadan bağımsız");
        assert_eq!(second.len(), 5);
        // Pages do not overlap and together they are 25 distinct books.
        let mut all = [first, second].concat();
        all.sort();
        all.dedup();
        assert_eq!(all.len(), 25);
        // Out of range: an empty page, the total is still 25.
        assert_eq!(page_ids(&conn, 25, 20), (Vec::new(), 25));
    }

    #[test]
    fn opened_books_are_not_in_library_page() {
        let (_dir, conn) = test_db();
        insert_with_origin(&conn, "lib1", "library", "2026-10-01T10:00:00Z");
        insert_with_origin(&conn, "opn1", "opened", "2026-10-02T10:00:00Z");
        insert_with_origin(&conn, "lib2", "library", "2026-10-03T10:00:00Z");

        let (ids, total) = page_ids(&conn, 0, 50);
        assert_eq!(total, 2);
        assert_eq!(ids, ["lib2", "lib1"], "yalnız library; added_at DESC");
        // "Recently opened" sees all of them.
        assert_eq!(recent_books(&conn, 50).expect("recent").len(), 3);
    }

    #[test]
    fn library_page_orders_opened_first_nulls_last() {
        let (_dir, conn) = test_db();
        insert_with_origin(&conn, "b1", "library", "2026-10-01T10:00:00Z");
        insert_with_origin(&conn, "b2", "library", "2026-10-02T10:00:00Z");
        insert_with_origin(&conn, "b3", "library", "2026-10-03T10:00:00Z");
        mark_book_opened(&conn, "b1", "2026-10-10T10:00:00Z", false).expect("b1");

        let (ids, _) = page_ids(&conn, 0, 10);
        assert_eq!(ids, ["b1", "b3", "b2"]);
    }

    #[test]
    fn mark_book_opened_upgrades_but_never_downgrades() {
        let (_dir, conn) = test_db();
        insert_with_origin(&conn, "o1", "opened", "2026-10-01T10:00:00Z");
        insert_with_origin(&conn, "l1", "library", "2026-10-01T10:00:00Z");

        let kept = mark_book_opened(&conn, "o1", "2026-10-05T10:00:00Z", false)
            .expect("touch")
            .expect("exists");
        assert_eq!(kept.origin, "opened");
        assert_eq!(kept.last_opened_at.as_deref(), Some("2026-10-05T10:00:00Z"));
        assert_eq!(kept.updated_at, "2026-10-01T10:00:00Z");

        let upgraded = mark_book_opened(&conn, "o1", "2026-10-06T10:00:00Z", true)
            .expect("upgrade")
            .expect("exists");
        assert_eq!(upgraded.origin, "library");
        assert_eq!(upgraded.updated_at, "2026-10-06T10:00:00Z");

        let stays = mark_book_opened(&conn, "l1", "2026-10-07T10:00:00Z", false)
            .expect("touch")
            .expect("exists");
        assert_eq!(stays.origin, "library", "library asla opened'a düşmez");

        assert!(
            mark_book_opened(&conn, "yok", "2026-10-07T10:00:00Z", true)
                .expect("unknown id")
                .is_none()
        );
    }

    #[test]
    fn sort_title_with_a_nul_separator_round_trips() {
        // `booksmith-import::sort_title` separates "ASCII uppercase + original
        // title" with U+0000; SQLite TEXT must store this intact.
        let (_dir, conn) = test_db();
        let mut book = new_book("b1", "C:\\BOOKS\\B1.PDF", "2026-10-29T10:00:00Z");
        book.sort_title = "KITAP\u{0}kitap".to_owned();
        insert_book(&conn, &book).expect("insert");

        let read = book_by_id(&conn, "b1").expect("read").expect("book exists");
        assert_eq!(read.sort_title, "KITAP\u{0}kitap");
    }

    #[test]
    fn book_summary_carries_id_title_format_and_size() {
        let (_dir, conn) = test_db();
        let book = insert(&conn, "b1", "2026-10-29T10:00:00Z");

        let summary = BookSummary::from(&book);
        assert_eq!(summary.id, "b1");
        assert_eq!(summary.title, "b1");
        assert_eq!(summary.format, "pdf");
        assert_eq!(summary.file_size, 4096);
        assert_eq!(summary.quick_hash, "q:0000");
        assert_eq!(summary.added_at, "2026-10-29T10:00:00Z");
        assert_eq!(summary.last_opened_at, None);
    }

    #[test]
    fn upgrade_book_to_library_keeps_last_opened_at() {
        let (_dir, conn) = test_db();
        insert_with_origin(&conn, "o1", "opened", "2026-10-01T10:00:00Z");
        let upgraded = upgrade_book_to_library(&conn, "o1", "2026-10-06T10:00:00Z")
            .expect("upgrade")
            .expect("exists");
        assert_eq!(upgraded.origin, "library");
        assert_eq!(upgraded.updated_at, "2026-10-06T10:00:00Z");
        assert_eq!(upgraded.last_opened_at, None, "açılma damgası değişmez");

        // The second call does not touch the library row.
        let again = upgrade_book_to_library(&conn, "o1", "2026-10-09T10:00:00Z")
            .expect("again")
            .expect("exists");
        assert_eq!(again.updated_at, "2026-10-06T10:00:00Z");
    }

    // ------------------------------------------------------------ soft removal

    fn put_note(conn: &mut Connection, book_id: &str, index: usize) {
        crate::annotations::insert_annotation(
            conn,
            &crate::annotations::NewAnnotation {
                id: format!("{book_id}-a{index:02}"),
                book_id: book_id.to_owned(),
                kind: "highlight".to_owned(),
                locator_json: r#"{"v":1,"type":"pdf","page":1}"#.to_owned(),
                anchored_hash: "q:0000".to_owned(),
                quote: Some(format!("Işık {index}")),
                note: Some(format!("Not {index}")),
                color: Some("yellow".to_owned()),
                style: None,
                created_at: format!("2026-11-05T10:00:{index:02}Z"),
                updated_at: format!("2026-11-05T10:00:{index:02}Z"),
            },
        )
        .expect("insert note");
    }

    fn put_progress(conn: &mut Connection, book_id: &str) {
        crate::progress::upsert_progress(
            conn,
            &crate::progress::NewProgress {
                book_id: book_id.to_owned(),
                locator_json: r#"{"v":1,"type":"pdf","page":7}"#.to_owned(),
                anchored_hash: "q:0000".to_owned(),
                percent: 0.7,
                page_label: Some("7".to_owned()),
                updated_at: "2026-11-05T11:00:00Z".to_owned(),
            },
        )
        .expect("upsert progress");
    }

    fn status_of(conn: &Connection, id: &str) -> (String, Option<String>) {
        conn.query_row(
            "SELECT status, removed_from_status FROM books WHERE id = ?1",
            params![id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .expect("status row")
    }

    #[test]
    fn remove_keeps_notes_and_progress() {
        let (_dir, mut conn) = test_db();
        insert_with_origin(&conn, "b1", "library", "2026-10-01T10:00:00Z");
        for index in 0..40 {
            put_note(&mut conn, "b1", index);
        }
        put_progress(&mut conn, "b1");

        let outcome = remove(&conn, "b1").expect("remove");
        assert_eq!(outcome.removed_from_status, "ok");
        assert!(!outcome.already_removed);
        assert_eq!(
            status_of(&conn, "b1"),
            ("removed".to_owned(), Some("ok".to_owned()))
        );

        assert_eq!(
            crate::annotations::list_annotations(&conn, "b1")
                .expect("list")
                .len(),
            40,
            "tüm notlar kalır"
        );
        assert_eq!(
            crate::annotations::search_annotations(&conn, "isik")
                .expect("search")
                .len(),
            40,
            "FTS satırları kalır"
        );
        let progress = crate::progress::get_progress(&conn, "b1")
            .expect("progress")
            .expect("row stays");
        assert_eq!(progress.percent, 0.7);
        let rows: u32 = conn
            .query_row("SELECT COUNT(*) FROM books WHERE id = 'b1'", [], |row| {
                row.get(0)
            })
            .expect("count");
        assert_eq!(rows, 1, "kitap satırı silinmez");
    }

    #[test]
    fn removed_book_hidden_from_library_page_recent_and_search() {
        let (_dir, conn) = test_db();
        insert_with_origin(&conn, "b1", "library", "2026-10-01T10:00:00Z");
        insert_with_origin(&conn, "b2", "library", "2026-10-02T10:00:00Z");
        insert_with_origin(&conn, "b3", "opened", "2026-10-03T10:00:00Z");
        mark_book_opened(&conn, "b2", "2026-10-10T10:00:00Z", false).expect("b2");
        remove(&conn, "b2").expect("remove library book");
        remove(&conn, "b3").expect("remove opened book");

        let (ids, total) = page_ids(&conn, 0, 50);
        assert_eq!(ids, ["b1"]);
        assert_eq!(total, 1, "toplam da kaldırılmışı saymaz");
        let recent: Vec<String> = recent_books(&conn, 50)
            .expect("recent")
            .into_iter()
            .map(|book| book.id)
            .collect();
        assert_eq!(recent, ["b1"]);

        // Book search runs over the library page (client side); also,
        // a hash match does not count a removed book as a duplicate record.
        conn.execute(
            "UPDATE books SET content_hash = 'h-gone', quick_hash = 'q:gone', file_size = 99 WHERE id = 'b2'",
            [],
        )
        .expect("hashes");
        assert!(
            book_by_content_hash(&conn, "h-gone")
                .expect("hash")
                .is_none()
        );
        assert!(
            book_by_quick_hash_and_size(&conn, "q:gone", 99)
                .expect("quick")
                .is_none()
        );
        // All rows (including removed) are read for export.
        assert_eq!(all_books(&conn).expect("all").len(), 3);
    }

    #[test]
    fn remove_is_idempotent() {
        let (_dir, conn) = test_db();
        insert(&conn, "b1", "2026-10-01T10:00:00Z");
        conn.execute("UPDATE books SET status = 'missing' WHERE id = 'b1'", [])
            .expect("missing");

        let first = remove(&conn, "b1").expect("first");
        assert_eq!(first.removed_from_status, "missing");
        assert!(!first.already_removed);
        let second = remove(&conn, "b1").expect("second");
        assert_eq!(
            second.removed_from_status, "missing",
            "önceki durum ezilmez"
        );
        assert!(second.already_removed);
        assert_eq!(
            status_of(&conn, "b1"),
            ("removed".to_owned(), Some("missing".to_owned()))
        );
    }

    #[test]
    fn remove_unknown_id_is_not_found() {
        let (_dir, conn) = test_db();
        assert!(matches!(
            remove(&conn, "ghost"),
            Err(StoreError::NotFound(_))
        ));
        assert!(matches!(
            restore(&conn, "ghost"),
            Err(StoreError::NotFound(_))
        ));
    }

    #[test]
    fn restore_returns_previous_status_and_defaults_to_ok() {
        let (_dir, conn) = test_db();
        insert(&conn, "b1", "2026-10-01T10:00:00Z");
        insert(&conn, "b2", "2026-10-02T10:00:00Z");
        conn.execute("UPDATE books SET status = 'missing' WHERE id = 'b1'", [])
            .expect("missing");
        remove(&conn, "b1").expect("remove b1");
        remove(&conn, "b2").expect("remove b2");
        // On an old row removed_from_status may be empty: returns to 'ok'.
        conn.execute(
            "UPDATE books SET removed_from_status = NULL WHERE id = 'b2'",
            [],
        )
        .expect("null");

        restore(&conn, "b1").expect("restore b1");
        restore(&conn, "b2").expect("restore b2");
        assert_eq!(status_of(&conn, "b1"), ("missing".to_owned(), None));
        assert_eq!(status_of(&conn, "b2"), ("ok".to_owned(), None));
        // Restoring a non-removed book is a silent no-op.
        restore(&conn, "b2").expect("restore again");
        assert_eq!(status_of(&conn, "b2"), ("ok".to_owned(), None));
    }

    const NOW: &str = "2026-11-10T12:00:00Z";

    fn update(conn: &mut Connection, id: &str, update: &MetadataUpdate) -> Book {
        update_book_metadata(conn, id, update, NOW).expect("update metadata")
    }

    #[test]
    fn metadata_update_writes_title_author_pages_and_fold_sort_keys() {
        let (_dir, mut conn) = test_db();
        insert(&conn, "b1", "2026-11-01T10:00:00Z");

        let book = update(
            &mut conn,
            "b1",
            &MetadataUpdate {
                title: Some("  \u{130}stanbul\n\u{0}Notlar  ".to_owned()),
                author: Some("\u{13a}\tYazar\u{7}  Ad".to_owned()),
                page_count: Some(214),
            },
        );
        assert_eq!(book.title, "\u{130}stanbul Notlar");
        assert_eq!(book.author.as_deref(), Some("\u{13a} Yazar Ad"));
        assert_eq!(book.page_count, Some(214));
        assert_eq!(book.updated_at, NOW);

        let (sort_title, sort_author, metadata): (String, Option<String>, String) = conn
            .query_row(
                "SELECT sort_title, sort_author, metadata_json FROM books WHERE id = 'b1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .expect("row");
        assert_eq!(sort_title, "istanbul notlar\u{0}\u{130}stanbul Notlar");
        assert_eq!(
            sort_author.as_deref(),
            Some(fold("\u{13a} Yazar Ad").as_str())
        );
        let metadata: Value = serde_json::from_str(&metadata).expect("json");
        assert_eq!(metadata["page_count"], 214);
        assert_eq!(metadata["source"], "auto");

        // The re-read row carries the same page count too.
        let read = book_by_id(&conn, "b1").expect("read").expect("row");
        assert_eq!(read.page_count, Some(214));
    }

    #[test]
    fn empty_title_falls_back_to_the_file_name_and_empty_author_clears() {
        let (_dir, mut conn) = test_db();
        insert(&conn, "b1", "2026-11-01T10:00:00Z");
        update(
            &mut conn,
            "b1",
            &MetadataUpdate {
                title: Some("Ger\u{e7}ek Ba\u{15f}l\u{131}k".to_owned()),
                author: Some("Yazar".to_owned()),
                page_count: None,
            },
        );

        // Only whitespace/control characters: the title falls back to the file name (without extension).
        let book = update(
            &mut conn,
            "b1",
            &MetadataUpdate {
                title: Some(" \t\u{0}\n ".to_owned()),
                author: Some("   ".to_owned()),
                page_count: None,
            },
        );
        assert_eq!(book.title, "b1");
        assert_eq!(book.author, None);
        let sort_author: Option<String> = conn
            .query_row("SELECT sort_author FROM books WHERE id = 'b1'", [], |row| {
                row.get(0)
            })
            .expect("sort_author");
        assert_eq!(sort_author, None);
    }

    #[test]
    fn metadata_text_is_truncated_on_a_character_boundary() {
        let (_dir, mut conn) = test_db();
        insert(&conn, "b1", "2026-11-01T10:00:00Z");
        let long = "\u{15f}".repeat(MAX_TITLE_CHARS + 50);
        let book = update(
            &mut conn,
            "b1",
            &MetadataUpdate {
                title: Some(long),
                author: Some("\u{131}".repeat(MAX_AUTHOR_CHARS + 1)),
                page_count: None,
            },
        );
        assert_eq!(book.title.chars().count(), MAX_TITLE_CHARS);
        assert_eq!(
            book.author.expect("author").chars().count(),
            MAX_AUTHOR_CHARS
        );
    }

    #[test]
    fn unchanged_metadata_does_not_touch_the_row_and_none_fields_are_kept() {
        let (_dir, mut conn) = test_db();
        insert(&conn, "b1", "2026-11-01T10:00:00Z");
        let first = update(
            &mut conn,
            "b1",
            &MetadataUpdate {
                title: Some("Kitap".to_owned()),
                author: Some("Yazar".to_owned()),
                page_count: Some(10),
            },
        );
        let again = update_book_metadata(
            &mut conn,
            "b1",
            &MetadataUpdate {
                title: Some("Kitap".to_owned()),
                author: Some("Yazar".to_owned()),
                page_count: Some(10),
            },
            "2027-01-01T00:00:00Z",
        )
        .expect("again");
        assert_eq!(again, first, "no change: updated_at stays");

        // Page count only: title and author are preserved.
        let pages = update(
            &mut conn,
            "b1",
            &MetadataUpdate {
                page_count: Some(11),
                ..MetadataUpdate::default()
            },
        );
        assert_eq!(pages.title, "Kitap");
        assert_eq!(pages.author.as_deref(), Some("Yazar"));
        assert_eq!(pages.page_count, Some(11));
    }

    #[test]
    fn manual_source_protects_title_and_author_but_not_page_count() {
        let (_dir, mut conn) = test_db();
        insert(&conn, "b1", "2026-11-01T10:00:00Z");
        conn.execute(
            "UPDATE books SET title = 'Elle', metadata_json = '{\"source\":\"manual\"}' WHERE id = 'b1'",
            [],
        )
        .expect("manual");
        let book = update(
            &mut conn,
            "b1",
            &MetadataUpdate {
                title: Some("Otomatik".to_owned()),
                author: Some("Otomatik Yazar".to_owned()),
                page_count: Some(99),
            },
        );
        assert_eq!(book.title, "Elle");
        assert_eq!(book.author, None);
        assert_eq!(book.page_count, Some(99));
    }

    #[test]
    fn metadata_update_rejects_bad_page_counts_and_unknown_books() {
        let (_dir, mut conn) = test_db();
        insert(&conn, "b1", "2026-11-01T10:00:00Z");
        for bad in [0, MAX_PAGE_COUNT + 1] {
            assert!(matches!(
                update_book_metadata(
                    &mut conn,
                    "b1",
                    &MetadataUpdate {
                        page_count: Some(bad),
                        ..MetadataUpdate::default()
                    },
                    NOW
                ),
                Err(StoreError::Conflict(_))
            ));
        }
        assert!(matches!(
            update_book_metadata(&mut conn, "ghost", &MetadataUpdate::default(), NOW),
            Err(StoreError::NotFound(_))
        ));
        assert_eq!(
            book_by_id(&conn, "b1")
                .expect("read")
                .expect("row")
                .page_count,
            None,
            "rejected writes leave the row untouched"
        );
    }

    #[test]
    fn broken_metadata_json_is_replaced_not_fatal() {
        let (_dir, mut conn) = test_db();
        insert(&conn, "b1", "2026-11-01T10:00:00Z");
        conn.execute(
            "UPDATE books SET metadata_json = 'not json' WHERE id = 'b1'",
            [],
        )
        .expect("break");
        assert_eq!(
            book_by_id(&conn, "b1")
                .expect("read")
                .expect("row")
                .page_count,
            None
        );
        let book = update(
            &mut conn,
            "b1",
            &MetadataUpdate {
                page_count: Some(5),
                ..MetadataUpdate::default()
            },
        );
        assert_eq!(book.page_count, Some(5));
    }

    fn details(
        conn: &mut Connection,
        id: &str,
        title: &str,
        author: &str,
        series: &str,
    ) -> BookDetails {
        let opt = |value: &str| (!value.is_empty()).then(|| value.to_owned());
        update_book_details(
            conn,
            id,
            &DetailsUpdate {
                title: title.to_owned(),
                author: opt(author),
                series: opt(series),
            },
            NOW,
        )
        .expect("update details")
    }

    #[test]
    fn details_edit_writes_clean_fold_keys_and_keeps_the_original() {
        let (_dir, mut conn) = test_db();
        insert(&conn, "b1", "2026-11-01T10:00:00Z");
        update(
            &mut conn,
            "b1",
            &MetadataUpdate {
                title: Some("Dosya Başlığı".to_owned()),
                author: Some("Dosya Yazarı".to_owned()),
                page_count: Some(12),
            },
        );

        let edited = details(
            &mut conn,
            "b1",
            "  İstanbul \n Hatıraları ",
            "Orhan  Pamuk",
            "Seri 1",
        );
        assert_eq!(edited.title, "İstanbul Hatıraları");
        assert_eq!(edited.author.as_deref(), Some("Orhan Pamuk"));
        assert_eq!(edited.series.as_deref(), Some("Seri 1"));
        assert!(edited.edited);
        assert_eq!(edited.original_title, "Dosya Başlığı");
        assert_eq!(edited.original_author.as_deref(), Some("Dosya Yazarı"));
        assert_eq!(edited.original_series, None);

        // Turkish fold: sort keys derive from folded text (İ -> i, ı -> i).
        let (sort_title, sort_author, series): (String, Option<String>, Option<String>) = conn
            .query_row(
                "SELECT sort_title, sort_author, series FROM books WHERE id = 'b1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .expect("keys");
        assert_eq!(sort_title, sort_title_of("İstanbul Hatıraları"));
        assert!(sort_title.starts_with(&fold("İstanbul Hatıraları")));
        assert_eq!(sort_author, Some(fold("Orhan Pamuk")));
        assert_eq!(series.as_deref(), Some("Seri 1"));

        // A second edit preserves the original record (the file value from the first edit).
        let again = details(&mut conn, "b1", "Başka Ad", "", "");
        assert_eq!(again.original_title, "Dosya Başlığı");
        assert_eq!(again.original_author.as_deref(), Some("Dosya Yazarı"));
        assert_eq!(again.author, None);
        assert_eq!(again.series, None);

        // The page count stays in metadata; automatic reading does not overwrite the edit.
        let after_auto = update(
            &mut conn,
            "b1",
            &MetadataUpdate {
                title: Some("Otomatik".to_owned()),
                author: Some("Otomatik Yazar".to_owned()),
                page_count: Some(14),
            },
        );
        assert_eq!(after_auto.title, "Başka Ad");
        assert_eq!(after_auto.author, None);
        assert_eq!(after_auto.page_count, Some(14));
    }

    #[test]
    fn details_reset_returns_the_original_and_unlocks_auto_metadata() {
        let (_dir, mut conn) = test_db();
        insert(&conn, "b1", "2026-11-01T10:00:00Z");
        update(
            &mut conn,
            "b1",
            &MetadataUpdate {
                title: Some("Özgün".to_owned()),
                author: Some("Özgün Yazar".to_owned()),
                page_count: None,
            },
        );
        details(&mut conn, "b1", "Elle", "Elle Yazar", "Elle Seri");

        let reset = reset_book_details(&mut conn, "b1", NOW).expect("reset");
        assert_eq!(reset.title, "Özgün");
        assert_eq!(reset.author.as_deref(), Some("Özgün Yazar"));
        assert_eq!(reset.series, None);
        assert!(!reset.edited);
        let (sort_title, sort_author, metadata): (String, Option<String>, String) = conn
            .query_row(
                "SELECT sort_title, sort_author, metadata_json FROM books WHERE id = 'b1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .expect("row");
        assert_eq!(sort_title, sort_title_of("Özgün"));
        assert_eq!(sort_author, Some(fold("Özgün Yazar")));
        assert!(!metadata.contains("original"));
        assert!(metadata.contains("\"auto\""));

        // On a reset book, automatic reading processes it again.
        let auto = update(
            &mut conn,
            "b1",
            &MetadataUpdate {
                title: Some("Dosyadan Yeni".to_owned()),
                ..MetadataUpdate::default()
            },
        );
        assert_eq!(auto.title, "Dosyadan Yeni");

        // On a never-edited book, reset does not touch the row.
        let before = book_by_id(&conn, "b1").expect("read").expect("row");
        let untouched =
            reset_book_details(&mut conn, "b1", "2030-01-01T00:00:00Z").expect("reset again");
        assert!(!untouched.edited);
        let after = book_by_id(&conn, "b1").expect("read").expect("row");
        assert_eq!(after.updated_at, before.updated_at);
    }

    #[test]
    fn details_edit_empty_title_falls_back_to_file_name_and_no_change_is_a_no_op() {
        let (_dir, mut conn) = test_db();
        insert(&conn, "b1", "2026-11-01T10:00:00Z");
        let blank = details(&mut conn, "b1", " \t\n ", "", "");
        assert_eq!(blank.title, "b1", "dosya adı b1.pdf, uzantısız");

        let before = book_by_id(&conn, "b1").expect("read").expect("row");
        let same = update_book_details(
            &mut conn,
            "b1",
            &DetailsUpdate {
                title: "b1".to_owned(),
                author: None,
                series: None,
            },
            "2031-01-01T00:00:00Z",
        )
        .expect("same");
        assert_eq!(same.title, "b1");
        let after = book_by_id(&conn, "b1").expect("read").expect("row");
        assert_eq!(
            after.updated_at, before.updated_at,
            "no write when unchanged"
        );

        assert!(matches!(
            update_book_details(
                &mut conn,
                "ghost",
                &DetailsUpdate {
                    title: "x".to_owned(),
                    author: None,
                    series: None
                },
                NOW
            ),
            Err(StoreError::NotFound(_))
        ));
        assert!(matches!(
            reset_book_details(&mut conn, "ghost", NOW),
            Err(StoreError::NotFound(_))
        ));
        assert!(matches!(
            book_details_get(&mut conn, "ghost"),
            Err(StoreError::NotFound(_))
        ));
    }

    #[test]
    fn details_edit_is_one_transaction_a_failed_write_changes_nothing() {
        let (_dir, mut conn) = test_db();
        insert(&conn, "b1", "2026-11-01T10:00:00Z");
        conn.execute_batch(
            "CREATE TRIGGER fail_books_update BEFORE UPDATE ON books
             BEGIN SELECT RAISE(ABORT, 'forced failure'); END;",
        )
        .expect("trigger");
        let result = update_book_details(
            &mut conn,
            "b1",
            &DetailsUpdate {
                title: "Yeni".to_owned(),
                author: Some("Yazar".to_owned()),
                series: Some("Seri".to_owned()),
            },
            NOW,
        );
        assert!(result.is_err());
        let (title, author, series, metadata): (String, Option<String>, Option<String>, String) =
            conn.query_row(
                "SELECT title, author, series, metadata_json FROM books WHERE id = 'b1'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .expect("row");
        assert_eq!(title, "b1");
        assert_eq!((author, series), (None, None));
        assert_eq!(metadata, "{}", "no half-written manual flag");
    }

    #[test]
    fn library_rows_carry_progress_percent_and_page() {
        let (_dir, mut conn) = test_db();
        insert_with_origin(&conn, "b1", "library", "2026-11-01T10:00:00Z");
        insert_with_origin(&conn, "b2", "library", "2026-11-01T10:00:01Z");
        crate::progress::upsert_progress(
            &mut conn,
            &crate::progress::NewProgress {
                book_id: "b1".to_owned(),
                locator_json: r#"{"v":1,"type":"pdf","page":7}"#.to_owned(),
                anchored_hash: "q:0000".to_owned(),
                percent: 0.35,
                page_label: None,
                updated_at: "2026-11-02T10:00:00Z".to_owned(),
            },
        )
        .expect("progress");

        let (rows, total) = library_rows(&conn, 0, 10).expect("rows");
        assert_eq!(total, 2);
        let by_id = |id: &str| rows.iter().find(|row| row.book.id == id).expect(id);
        let read = by_id("b1").to_summary(false);
        assert_eq!(read.progress, Some(0.35));
        assert_eq!(read.current_page, Some(7));
        assert!(!read.missing);
        let unread = by_id("b2").to_summary(true);
        assert_eq!(unread.progress, None);
        assert_eq!(unread.current_page, None);
        assert!(unread.missing);

        // Corrupt progress values are not invented: no infinite ratio, anything above 1 is clamped.
        let mut weird = by_id("b1").clone();
        if let Some(progress) = weird.progress.as_mut() {
            progress.percent = f64::NAN;
            progress.locator_json = "{}".to_owned();
        }
        let weird = weird.to_summary(false);
        assert_eq!(weird.progress, None);
        assert_eq!(weird.current_page, None);
        let mut over = by_id("b1").clone();
        if let Some(progress) = over.progress.as_mut() {
            progress.percent = 1.7;
        }
        assert_eq!(over.to_summary(false).progress, Some(1.0));
    }

    fn target(key: &str, name: &str) -> RelinkTarget {
        RelinkTarget {
            file_path: format!("D:\\yeni\\{name}"),
            path_key: key.to_owned(),
            file_name: name.to_owned(),
            file_size: 4096,
            quick_hash: "q:0000".to_owned(),
        }
    }

    #[test]
    fn relink_moves_the_book_to_a_new_path_and_keeps_notes_progress_and_identity() {
        let (_dir, mut conn) = test_db();
        insert(&conn, "b1", "2026-11-01T10:00:00Z");
        put_note(&mut conn, "b1", 1);
        put_progress(&mut conn, "b1");

        relink_book(
            &conn,
            "b1",
            &target("d:\\yeni\\ikinci.pdf", "ikinci.pdf"),
            "2026-11-18T10:00:00Z",
        )
        .expect("relink");

        let book = book_by_id(&conn, "b1").expect("read").expect("book");
        assert_eq!(book.id, "b1", "identity is unchanged");
        assert_eq!(book.file_path, "D:\\yeni\\ikinci.pdf");
        assert_eq!(book.path_key, "d:\\yeni\\ikinci.pdf");
        assert_eq!(book.file_name, "ikinci.pdf");
        assert_eq!(book.title, "b1", "title stays as the user left it");
        assert_eq!(book.updated_at, "2026-11-18T10:00:00Z");
        assert!(
            book_by_path_key(&conn, "C:\\BOOKS\\B1.PDF")
                .expect("old")
                .is_none()
        );
        let notes: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM annotations WHERE book_id = 'b1'",
                [],
                |row| row.get(0),
            )
            .expect("notes");
        let progress: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM reading_progress WHERE book_id = 'b1'",
                [],
                |row| row.get(0),
            )
            .expect("progress");
        assert_eq!(
            (notes, progress),
            (1, 1),
            "notes and progress stay on the same book"
        );
    }

    #[test]
    fn relink_never_merges_two_books() {
        let (_dir, conn) = test_db();
        insert(&conn, "b1", "2026-11-01T10:00:00Z");
        insert(&conn, "b2", "2026-11-02T10:00:00Z");
        let taken = book_by_id(&conn, "b2").expect("read").expect("b2").path_key;

        match relink_book(
            &conn,
            "b1",
            &target(&taken, "b2.pdf"),
            "2026-11-18T10:00:00Z",
        ) {
            Err(StoreError::Conflict(_)) => {}
            other => panic!("expected a conflict, got {other:?}"),
        }
        let unchanged = book_by_id(&conn, "b1").expect("read").expect("b1");
        assert_eq!(
            unchanged.file_path, "C:\\books\\b1.pdf",
            "nothing was written"
        );
    }

    #[test]
    fn relink_refuses_unknown_and_removed_books() {
        let (_dir, conn) = test_db();
        insert(&conn, "b1", "2026-11-01T10:00:00Z");
        remove(&conn, "b1").expect("remove");
        for id in ["b1", "yok"] {
            match relink_book(
                &conn,
                id,
                &target("d:\\x.pdf", "x.pdf"),
                "2026-11-18T10:00:00Z",
            ) {
                Err(StoreError::NotFound(_)) => {}
                other => panic!("{id}: expected NotFound, got {other:?}"),
            }
        }
    }

    #[test]
    fn content_hash_is_written_once_and_never_overwritten() {
        let (_dir, conn) = test_db();
        insert(&conn, "b1", "2026-11-01T10:00:00Z");
        assert!(set_content_hash(&conn, "b1", "c:first").expect("first"));
        assert!(!set_content_hash(&conn, "b1", "c:second").expect("second"));
        let book = book_by_id(&conn, "b1").expect("read").expect("book");
        assert_eq!(book.content_hash.as_deref(), Some("c:first"));
    }

    #[test]
    fn quick_hash_lookup_returns_every_visible_match_and_skips_removed() {
        let (_dir, conn) = test_db();
        for (id, key) in [("a", "c:\\a.pdf"), ("b", "c:\\b.pdf"), ("c", "c:\\c.pdf")] {
            insert_book(&conn, &new_book(id, key, "2026-11-01T10:00:00Z")).expect("insert");
        }
        remove(&conn, "c").expect("remove");
        let found = books_by_quick_hash_and_size(&conn, "q:0000", 4096).expect("lookup");
        let ids: Vec<&str> = found.iter().map(|book| book.id.as_str()).collect();
        assert_eq!(ids, ["a", "b"]);
    }
}
