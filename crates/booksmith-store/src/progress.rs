//! Writing/reading `reading_progress` and `books.last_opened_at`.
//!
//! The progress write is a single transaction: the book existence check,
//! the `last_opened_at` refresh and the `reading_progress` upsert are committed together
//! or none is written (no half writes). An unknown
//! book returns [`StoreError::NotFound`]; the `reading_progress.book_id` foreign
//! key is the second safeguard.
//!
//! Producing the clock and the locator is not this crate's job: `locator_json`,
//! `anchored_hash`, `percent`, `page_label` and `updated_at` come from the caller
//! (`src-tauri` validates, `booksmith-import::utc_now_rfc3339` stamps).

use booksmith_core::ipc::{ProgressSummary, ResumeContext, ResumeNote};
use rusqlite::{Connection, OptionalExtension, Row, params};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::StoreError;

/// Clock-skew tolerance: an import dated further ahead than this counts as "future".
const FUTURE_SKEW_SECONDS: i64 = 5 * 60;

/// The row to be written to `reading_progress` (upsert input).
#[derive(Debug, Clone, PartialEq)]
pub struct NewProgress {
    pub book_id: String,
    pub locator_json: String,
    pub anchored_hash: String,
    pub percent: f64,
    pub page_label: Option<String>,
    pub updated_at: String,
}

/// Read model of a `reading_progress` row.
#[derive(Debug, Clone, PartialEq)]
pub struct StoredProgress {
    pub book_id: String,
    pub locator_json: String,
    pub anchored_hash: String,
    pub percent: f64,
    pub page_label: Option<String>,
    pub updated_at: String,
    /// `reading_progress.furthest_ord`: the furthest-read 0-based position;
    /// `None` if never written.
    pub furthest_ord: Option<u32>,
}

/// Column list read; matches `row_to_progress` exactly in order.
const PROGRESS_COLUMNS: &str =
    "book_id, locator_json, anchored_hash, percent, page_label, updated_at";

/// `furthest_ord` arrived with the v4 migration; reading still works on the old schema.
const PROGRESS_COLUMNS_WITH_FURTHEST: &str =
    "book_id, locator_json, anchored_hash, percent, page_label, updated_at, furthest_ord";

/// Does the progress row read have a `furthest_ord` column? (Not in v3 and earlier.)
fn has_furthest_ord(conn: &Connection) -> Result<bool, StoreError> {
    Ok(conn.query_row(
        "SELECT EXISTS(
            SELECT 1 FROM pragma_table_info('reading_progress') WHERE name = 'furthest_ord'
         )",
        [],
        |row| row.get(0),
    )?)
}

impl From<&StoredProgress> for ProgressSummary {
    fn from(progress: &StoredProgress) -> Self {
        Self {
            book_id: progress.book_id.clone(),
            locator_json: progress.locator_json.clone(),
            anchored_hash: progress.anchored_hash.clone(),
            percent: progress.percent,
            page_label: progress.page_label.clone(),
            updated_at: progress.updated_at.clone(),
            furthest_ord: progress.furthest_ord,
        }
    }
}

/// Writes the progress (overwriting if present) and refreshes `books.last_opened_at`.
///
/// Single transaction: for an unknown book `UPDATE books` affects 0 rows, an error
/// is returned and the transaction fails — neither progress nor `last_opened_at` is written.
pub fn upsert_progress(conn: &mut Connection, progress: &NewProgress) -> Result<(), StoreError> {
    let tx = conn.transaction()?;
    let opened = tx.execute(
        "UPDATE books SET last_opened_at = ?2 WHERE id = ?1",
        params![progress.book_id, progress.updated_at],
    )?;
    if opened == 0 {
        return Err(StoreError::NotFound(format!("book {}", progress.book_id)));
    }
    tx.execute(
        "INSERT INTO reading_progress (
            book_id, locator_json, anchored_hash, percent, page_label, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(book_id) DO UPDATE SET
            -- Dönüş (ADR-056): konum değişince kaldığın cümle bayatlar ve aynı
            -- transaction'da silinir (SET ifadeleri eski satırı okur).
            resume_snippet = CASE
                WHEN reading_progress.locator_json = excluded.locator_json
                THEN reading_progress.resume_snippet
                ELSE NULL
            END,
            locator_json = excluded.locator_json,
            anchored_hash = excluded.anchored_hash,
            percent = excluded.percent,
            page_label = excluded.page_label,
            updated_at = excluded.updated_at",
        params![
            progress.book_id,
            progress.locator_json,
            progress.anchored_hash,
            progress.percent,
            progress.page_label,
            progress.updated_at,
        ],
    )?;
    tx.commit()?;
    Ok(())
}

/// The book's saved progress; `None` if none.
pub fn get_progress(
    conn: &Connection,
    book_id: &str,
) -> Result<Option<StoredProgress>, StoreError> {
    let with_furthest = has_furthest_ord(conn)?;
    let columns = if with_furthest {
        PROGRESS_COLUMNS_WITH_FURTHEST
    } else {
        PROGRESS_COLUMNS
    };
    let sql = format!("SELECT {columns} FROM reading_progress WHERE book_id = ?1");
    Ok(conn
        .query_row(&sql, params![book_id], |row| {
            row_to_progress(row, with_furthest)
        })
        .optional()?)
}

/// All progress rows for export, ordered by `book_id`.
pub fn all_progress(conn: &Connection) -> Result<Vec<StoredProgress>, StoreError> {
    let with_furthest = has_furthest_ord(conn)?;
    let columns = if with_furthest {
        PROGRESS_COLUMNS_WITH_FURTHEST
    } else {
        PROGRESS_COLUMNS
    };
    let sql = format!("SELECT {columns} FROM reading_progress ORDER BY book_id");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt
        .query_map([], |row| row_to_progress(row, with_furthest))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// Import: writes the progress and **does not touch `last_opened_at`** (an import
/// does not change the user's "recently opened" order).
///
/// Inserted if the row is missing; if present it is overwritten only when the exported `updated_at` is
/// **actually newer** than the local one. The stamps
/// are RFC 3339; they are converted to a real instant instead of lexicographic order (time zone and
/// leap year included). If the imported stamp is more than 5 minutes ahead of now it
/// counts as clock skew and a future date does not overwrite local progress. Returns
/// `true` if written, `false` if skipped because the local record is newer (or equal).
pub(crate) fn import_progress(conn: &Connection, row: &StoredProgress) -> Result<bool, StoreError> {
    let existing: Option<String> = conn
        .query_row(
            "SELECT updated_at FROM reading_progress WHERE book_id = ?1",
            params![row.book_id],
            |result| result.get(0),
        )
        .optional()?;
    match existing {
        None => {
            conn.execute(
                "INSERT INTO reading_progress (
                    book_id, locator_json, anchored_hash, percent, page_label, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    row.book_id,
                    row.locator_json,
                    row.anchored_hash,
                    row.percent,
                    row.page_label,
                    row.updated_at,
                ],
            )?;
            Ok(true)
        }
        Some(local) if imported_progress_is_newer(&local, &row.updated_at) => {
            conn.execute(
                "UPDATE reading_progress SET
                    locator_json = ?2,
                    anchored_hash = ?3,
                    percent = ?4,
                    page_label = ?5,
                    updated_at = ?6,
                    resume_snippet = NULL
                 WHERE book_id = ?1",
                params![
                    row.book_id,
                    row.locator_json,
                    row.anchored_hash,
                    row.percent,
                    row.page_label,
                    row.updated_at,
                ],
            )?;
            Ok(true)
        }
        Some(_) => Ok(false),
    }
}

/// The "newer wins" decision: the two RFC 3339 stamps are converted to a real instant; an import
/// dated in the future (with 5 min tolerance) never wins. For stamps that cannot be parsed
/// the old lexicographic-order fallback is kept.
fn imported_progress_is_newer(local: &str, imported: &str) -> bool {
    let now = now_epoch_seconds();
    match (
        parse_rfc3339_seconds(local),
        parse_rfc3339_seconds(imported),
    ) {
        (Some(local), Some(imported)) => {
            if imported > now.saturating_add(FUTURE_SKEW_SECONDS) {
                return false;
            }
            imported > local
        }
        // If the local stamp cannot be parsed a valid import (if not in the future) is accepted.
        (None, Some(imported)) => imported <= now.saturating_add(FUTURE_SKEW_SECONDS),
        (Some(_), None) => false,
        (None, None) => imported > local,
    }
}

fn now_epoch_seconds() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs() as i64)
        .unwrap_or(0)
}

/// RFC 3339 (`YYYY-MM-DDTHH:MM:SS[.fraction](Z|±HH:MM)`) → UNIX seconds.
/// The parser is small and exists only for this crate's ordering needs; no new
/// crate is added (`time`/`chrono` are not in the workspace).
fn parse_rfc3339_seconds(value: &str) -> Option<i64> {
    let bytes = value.as_bytes();
    if bytes.len() < 20 {
        return None;
    }
    let year = digits(bytes, 0, 4)?;
    if bytes.get(4) != Some(&b'-') {
        return None;
    }
    let month = digits(bytes, 5, 2)?;
    if bytes.get(7) != Some(&b'-') {
        return None;
    }
    let day = digits(bytes, 8, 2)?;
    if !matches!(bytes.get(10), Some(&b'T') | Some(&b't')) {
        return None;
    }
    let hour = digits(bytes, 11, 2)?;
    if bytes.get(13) != Some(&b':') {
        return None;
    }
    let minute = digits(bytes, 14, 2)?;
    if bytes.get(16) != Some(&b':') {
        return None;
    }
    let second = digits(bytes, 17, 2)?;
    if !(1..=12).contains(&month)
        || !(1..=days_in_month(year, month)).contains(&day)
        || !(0..=23).contains(&hour)
        || !(0..=59).contains(&minute)
        || !(0..=60).contains(&second)
    {
        return None;
    }

    let mut index = 19;
    if bytes.get(index) == Some(&b'.') {
        index += 1;
        let start = index;
        while bytes.get(index).is_some_and(u8::is_ascii_digit) {
            index += 1;
        }
        if index == start {
            return None;
        }
    }

    let offset = match bytes.get(index) {
        Some(&b'Z') | Some(&b'z') => {
            if index + 1 != bytes.len() {
                return None;
            }
            0
        }
        Some(&sign @ (b'+' | b'-')) => {
            if index + 6 != bytes.len() || bytes.get(index + 3) != Some(&b':') {
                return None;
            }
            let offset_hour = digits(bytes, index + 1, 2)?;
            let offset_minute = digits(bytes, index + 4, 2)?;
            if offset_hour > 23 || offset_minute > 59 {
                return None;
            }
            let magnitude = offset_hour * 3600 + offset_minute * 60;
            if sign == b'-' { -magnitude } else { magnitude }
        }
        _ => return None,
    };

    let days = days_from_civil(year, month, day);
    Some(days * 86_400 + hour * 3600 + minute * 60 + second - offset)
}

fn digits(bytes: &[u8], start: usize, length: usize) -> Option<i64> {
    let end = start.checked_add(length)?;
    let slice = bytes.get(start..end)?;
    let mut value = 0_i64;
    for byte in slice {
        if !byte.is_ascii_digit() {
            return None;
        }
        value = value * 10 + i64::from(byte - b'0');
    }
    Some(value)
}

fn days_in_month(year: i64, month: i64) -> i64 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if is_leap_year(year) => 29,
        2 => 28,
        _ => 0,
    }
}

fn is_leap_year(year: i64) -> bool {
    (year % 4 == 0 && year % 100 != 0) || year % 400 == 0
}

/// Converts a civil date to a day count since 1970-01-01 (Howard Hinnant's algorithm).
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = year - i64::from(month <= 2);
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let year_of_era = year - era * 400;
    let day_of_year = (153 * (month + if month > 2 { -3 } else { 9 }) + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

// ---------------------------------------------------------------- Return

/// Upper bound of the left-off sentence (characters).
pub const RESUME_SNIPPET_MAX_CHARS: usize = 160;
/// Upper bound of the "note for later" (characters).
pub const NEXT_NOTE_MAX_CHARS: usize = 200;
/// Upper bound of the last note shown on the card (characters).
pub const LAST_NOTE_MAX_CHARS: usize = 140;

/// Invisible formatting characters (bidi controls, zero-width, BOM): dropped so that
/// they cannot flip the text direction on the card and mislead.
fn is_invisible_format(c: char) -> bool {
    matches!(
        c,
        '\u{200B}'..='\u{200F}'
            | '\u{202A}'..='\u{202E}'
            | '\u{2060}'..='\u{2064}'
            | '\u{2066}'..='\u{2069}'
            | '\u{FEFF}'
    )
}

/// Cleans single-line text shown to the user: control and invisible
/// characters are dropped, every whitespace run collapses to a single space, the ends are trimmed
/// and if `max_chars` is exceeded it is cut at a character boundary with `…` (total ≤ `max_chars`).
/// Input that reduces to nothing becomes `None`.
pub fn clean_line(raw: &str, max_chars: usize) -> Option<String> {
    let spaced: String = raw
        .chars()
        .filter(|c| !is_invisible_format(*c))
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let collapsed = spaced.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() || max_chars == 0 {
        return None;
    }
    if collapsed.chars().count() <= max_chars {
        return Some(collapsed);
    }
    let mut cut: String = collapsed
        .chars()
        .take(max_chars.saturating_sub(1))
        .collect();
    while cut.ends_with(' ') {
        cut.pop();
    }
    cut.push('…');
    Some(cut)
}

/// Writes the left-off sentence (`None`/empty = deletes). If there is no row (progress not yet
/// saved) it writes nothing and returns `false`; a single `UPDATE`.
pub fn save_resume_snippet(
    conn: &Connection,
    book_id: &str,
    snippet: Option<&str>,
) -> Result<bool, StoreError> {
    let cleaned = snippet.and_then(|text| clean_line(text, RESUME_SNIPPET_MAX_CHARS));
    let changed = conn.execute(
        "UPDATE reading_progress SET resume_snippet = ?2 WHERE book_id = ?1",
        params![book_id, cleaned],
    )?;
    Ok(changed > 0)
}

/// "Leave a note for later": one line per book (≤ 200). `None`/empty deletes the note.
/// [`StoreError::NotFound`] if there is no progress row (the reader writes progress on open).
pub fn set_next_note(
    conn: &Connection,
    book_id: &str,
    text: Option<&str>,
    now: &str,
) -> Result<(), StoreError> {
    let cleaned = text.and_then(|value| clean_line(value, NEXT_NOTE_MAX_CHARS));
    let at = cleaned.as_ref().map(|_| now);
    let changed = conn.execute(
        "UPDATE reading_progress SET next_note = ?2, next_note_at = ?3 WHERE book_id = ?1",
        params![book_id, cleaned, at],
    )?;
    if changed == 0 {
        return Err(StoreError::NotFound(format!("progress {book_id}")));
    }
    Ok(())
}

/// "Note for later" records for export: `book_id` → (note, time left).
/// Only non-empty ones come. The `resume_snippet` taken from the book is not included.
pub fn all_next_notes(
    conn: &Connection,
) -> Result<std::collections::HashMap<String, (String, String)>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT book_id, next_note, next_note_at FROM reading_progress
         WHERE next_note IS NOT NULL AND next_note_at IS NOT NULL",
    )?;
    let rows = stmt
        .query_map([], |row| Ok((row.get(0)?, (row.get(1)?, row.get(2)?))))?
        .collect::<Result<std::collections::HashMap<String, (String, String)>, _>>()?;
    Ok(rows)
}

/// Import: "note for later". The note is the user's data and is not lost: if there is no
/// local note the imported one is written; if both exist the one with the **newer**
/// left-at time stays (local on a tie). Empty/long text follows the `clean_line` rules.
/// If there is no progress row (`import_progress` runs first) nothing is written.
/// `true` if written.
pub(crate) fn import_next_note(
    conn: &Connection,
    book_id: &str,
    text: &str,
    at: &str,
) -> Result<bool, StoreError> {
    let Some(cleaned) = clean_line(text, NEXT_NOTE_MAX_CHARS) else {
        return Ok(false);
    };
    let local: Option<(Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT next_note, next_note_at FROM reading_progress WHERE book_id = ?1",
            params![book_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let Some((local_note, local_at)) = local else {
        return Ok(false);
    };
    let take = match (local_note, local_at) {
        (None, _) => true,
        (Some(_), None) => true,
        (Some(_), Some(local_at)) => imported_progress_is_newer(&local_at, at),
    };
    if !take {
        return Ok(false);
    }
    conn.execute(
        "UPDATE reading_progress SET next_note = ?2, next_note_at = ?3 WHERE book_id = ?1",
        params![book_id, cleaned, at],
    )?;
    Ok(true)
}

/// Return context: left-off sentence, last note, note for later, last reading. Read-only.
pub fn resume_context(conn: &Connection, book_id: &str) -> Result<ResumeContext, StoreError> {
    type ProgressParts = (Option<String>, Option<String>, Option<String>, String);
    let progress: Option<ProgressParts> = conn
        .query_row(
            "SELECT resume_snippet, next_note, next_note_at, updated_at
             FROM reading_progress WHERE book_id = ?1",
            params![book_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()?;
    let (snippet, next_note, next_note_at, last_read_at) = match progress {
        Some((snippet, next_note, next_at, updated)) => {
            (snippet, next_note, next_at, Some(updated))
        }
        None => (None, None, None, None),
    };
    let last_note: Option<(String, Option<i64>)> = conn
        .query_row(
            "SELECT note, json_extract(locator_json, '$.page') FROM annotations
             WHERE book_id = ?1 AND deleted_at IS NULL
               AND kind IN ('highlight', 'region', 'page_note')
               AND note IS NOT NULL AND TRIM(note) <> ''
             ORDER BY updated_at DESC, id DESC LIMIT 1",
            params![book_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()?;
    let last_note = last_note.and_then(|(note, page)| {
        clean_line(&note, LAST_NOTE_MAX_CHARS).map(|text| ResumeNote {
            text,
            page: page.and_then(|value| u32::try_from(value).ok()),
        })
    });
    Ok(ResumeContext {
        book_id: book_id.to_owned(),
        snippet,
        last_note,
        next_note,
        next_note_at,
        last_read_at,
    })
}

/// Does the book have a left-off sentence to delete? (Used by `books::remove`.)
pub(crate) fn resume_snippet_present(conn: &Connection, book_id: &str) -> Result<bool, StoreError> {
    Ok(conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM reading_progress
                       WHERE book_id = ?1 AND resume_snippet IS NOT NULL)",
        params![book_id],
        |row| row.get(0),
    )?)
}

/// `secure_delete` to zero deleted pages (best effort; same pattern as `forget`).
pub(crate) fn enable_secure_delete(conn: &Connection) {
    let _ = conn.pragma_update(None, "secure_delete", true);
}

/// File-level trace removal after the sentence is deleted: WAL checkpoint and VACUUM
/// (best effort; if inside an open transaction VACUUM is silently skipped).
pub(crate) fn scrub_after_forget(conn: &Connection) {
    let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
    let _ = conn.execute_batch("VACUUM;");
}

fn row_to_progress(row: &Row<'_>, with_furthest: bool) -> rusqlite::Result<StoredProgress> {
    Ok(StoredProgress {
        book_id: row.get(0)?,
        locator_json: row.get(1)?,
        anchored_hash: row.get(2)?,
        percent: row.get(3)?,
        page_label: row.get(4)?,
        updated_at: row.get(5)?,
        furthest_ord: if with_furthest {
            row.get::<_, Option<i64>>(6)?
                .and_then(|ord| u32::try_from(ord).ok())
        } else {
            None
        },
    })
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

    fn seed_book(conn: &Connection, id: &str) {
        conn.execute(
            "INSERT INTO books (
                id, file_path, path_key, file_name, format, file_size, quick_hash,
                title, sort_title, added_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, 'pdf', 1024, ?5, ?6, ?7, ?8, ?8)",
            params![
                id,
                format!("C:/books/{id}.pdf"),
                format!("c:/books/{id}.pdf"),
                format!("{id}.pdf"),
                format!("quick-{id}"),
                format!("Book {id}"),
                format!("book {id}"),
                "2026-10-29T10:00:00Z",
            ],
        )
        .expect("seed book");
    }

    fn progress(book_id: &str, page: u32, percent: f64, stamp: &str) -> NewProgress {
        NewProgress {
            book_id: book_id.to_owned(),
            locator_json: format!(r#"{{"v":1,"type":"pdf","page":{page}}}"#),
            anchored_hash: format!("quick-{book_id}"),
            percent,
            page_label: Some(format!("{page}")),
            updated_at: stamp.to_owned(),
        }
    }

    fn stored(book_id: &str, page: u32, percent: f64, stamp: &str) -> StoredProgress {
        let input = progress(book_id, page, percent, stamp);
        StoredProgress {
            book_id: input.book_id,
            locator_json: input.locator_json,
            anchored_hash: input.anchored_hash,
            percent: input.percent,
            page_label: input.page_label,
            updated_at: input.updated_at,
            furthest_ord: None,
        }
    }

    fn last_opened(conn: &Connection, id: &str) -> Option<String> {
        // NULL (never opened) and no row are both `None`.
        conn.query_row(
            "SELECT last_opened_at FROM books WHERE id = ?1",
            [id],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()
        .expect("last_opened_at")
        .flatten()
    }

    #[test]
    fn write_then_read_round_trip_and_touch_last_opened() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");

        upsert_progress(&mut conn, &progress("b1", 7, 0.7, "2026-10-29T12:00:00Z"))
            .expect("upsert");

        let stored = get_progress(&conn, "b1").expect("get").expect("row exists");
        assert_eq!(stored.book_id, "b1");
        assert_eq!(stored.locator_json, r#"{"v":1,"type":"pdf","page":7}"#);
        assert_eq!(stored.anchored_hash, "quick-b1");
        assert_eq!(stored.percent, 0.7);
        assert_eq!(stored.page_label.as_deref(), Some("7"));
        assert_eq!(stored.updated_at, "2026-10-29T12:00:00Z");
        assert_eq!(
            last_opened(&conn, "b1").as_deref(),
            Some("2026-10-29T12:00:00Z")
        );

        let summary = ProgressSummary::from(&stored);
        assert_eq!(summary.book_id, "b1");
        assert_eq!(summary.percent, 0.7);
        assert_eq!(summary.page_label.as_deref(), Some("7"));
        assert_eq!(summary.furthest_ord, None, "hiç yazılmamışsa None");
    }

    #[test]
    fn progress_summary_reads_the_persisted_furthest_ord() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        upsert_progress(&mut conn, &progress("b1", 3, 0.3, "2026-10-29T12:00:00Z"))
            .expect("upsert");

        crate::memory::update_furthest_read(&conn, "b1", r#"{"v":1,"type":"pdf","page":9}"#, 8)
            .expect("furthest");
        let summary = ProgressSummary::from(&get_progress(&conn, "b1").expect("get").expect("row"));
        assert_eq!(summary.furthest_ord, Some(8));

        // Jumping back does not lower the persistent bound; `progress_get` still returns 8.
        upsert_progress(&mut conn, &progress("b1", 2, 0.2, "2026-10-29T13:00:00Z")).expect("back");
        let summary = ProgressSummary::from(&get_progress(&conn, "b1").expect("get").expect("row"));
        assert_eq!(summary.furthest_ord, Some(8));
    }

    #[test]
    fn overwrite_updates_the_single_row() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        upsert_progress(&mut conn, &progress("b1", 3, 0.3, "2026-10-29T12:00:00Z")).expect("first");
        upsert_progress(&mut conn, &progress("b1", 9, 0.9, "2026-10-29T13:00:00Z"))
            .expect("second");

        let rows: u32 = conn
            .query_row("SELECT COUNT(*) FROM reading_progress", [], |row| {
                row.get(0)
            })
            .expect("count");
        assert_eq!(rows, 1, "upsert must not duplicate");

        let stored = get_progress(&conn, "b1").expect("get").expect("row exists");
        assert_eq!(stored.locator_json, r#"{"v":1,"type":"pdf","page":9}"#);
        assert_eq!(stored.percent, 0.9);
        assert_eq!(stored.updated_at, "2026-10-29T13:00:00Z");
        assert_eq!(
            last_opened(&conn, "b1").as_deref(),
            Some("2026-10-29T13:00:00Z")
        );
    }

    #[test]
    fn unknown_book_is_rejected_and_writes_nothing() {
        let (_dir, mut conn) = test_db();
        match upsert_progress(
            &mut conn,
            &progress("ghost", 1, 0.1, "2026-10-29T12:00:00Z"),
        ) {
            Err(StoreError::NotFound(message)) => {
                assert!(message.contains("ghost"), "unexpected message: {message}");
            }
            other => panic!("expected NotFound, got {other:?}"),
        }
        let rows: u32 = conn
            .query_row("SELECT COUNT(*) FROM reading_progress", [], |row| {
                row.get(0)
            })
            .expect("count");
        assert_eq!(rows, 0, "failed write must leave no progress row");
        assert_eq!(last_opened(&conn, "ghost"), None);
        assert!(get_progress(&conn, "ghost").expect("get").is_none());
    }

    /// Schema v2 DELIBERATELY changed this test. The previous name was
    /// `deleting_the_book_cascades_the_progress_row` and it required that when a book
    /// was deleted its progress row silently went away too. v2 removed
    /// `ON DELETE CASCADE`: a book is never
    /// deleted, "remove" is `status='removed'`; still, if a bug or manual
    /// SQL tries to delete a book, progress (and notes) must not silently vanish and
    /// the foreign key must **reject** the delete. So the expected behavior is now
    /// an FK violation error, the row staying in place, and the progress remaining readable.
    #[test]
    fn deleting_a_book_with_children_is_refused() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        upsert_progress(&mut conn, &progress("b1", 2, 0.2, "2026-10-29T12:00:00Z"))
            .expect("upsert");

        let refused = conn.execute("DELETE FROM books WHERE id = 'b1'", []);

        match refused {
            Err(rusqlite::Error::SqliteFailure(error, _)) => {
                assert_eq!(error.code, rusqlite::ErrorCode::ConstraintViolation);
            }
            other => panic!("expected a foreign key violation, got {other:?}"),
        }
        let stored = get_progress(&conn, "b1")
            .expect("get")
            .expect("progress must survive the refused delete");
        assert_eq!(stored.percent, 0.2);
        let books: u32 = conn
            .query_row("SELECT COUNT(*) FROM books WHERE id = 'b1'", [], |row| {
                row.get(0)
            })
            .expect("count");
        assert_eq!(books, 1, "the book row stays");
    }

    #[test]
    fn opening_from_grid_updates_last_opened() {
        // When the reader draws the first page `progress_save` is called; this write
        // pulls the book's `last_opened_at` stamp to the save time, even if no page
        // was turned.
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        assert_eq!(
            last_opened(&conn, "b1"),
            None,
            "a new book was never opened"
        );

        upsert_progress(&mut conn, &progress("b1", 1, 0.0, "2026-11-03T09:00:00Z"))
            .expect("first open");
        assert_eq!(
            last_opened(&conn, "b1").as_deref(),
            Some("2026-11-03T09:00:00Z")
        );

        upsert_progress(&mut conn, &progress("b1", 1, 0.0, "2026-11-03T10:00:00Z"))
            .expect("second open");
        assert_eq!(
            last_opened(&conn, "b1").as_deref(),
            Some("2026-11-03T10:00:00Z"),
            "every save moves last_opened_at forward"
        );
    }

    // "Newer wins" is a real time comparison, not a raw string comparison;
    // an import dated more than 5 minutes ahead counts as clock skew and does not touch local.
    #[test]
    fn future_dated_import_does_not_override_local_progress() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        upsert_progress(&mut conn, &progress("b1", 3, 0.3, "2000-01-01T00:00:00Z"))
            .expect("local progress");

        let imported = stored("b1", 9, 0.9, "9999-12-31T23:59:59Z");
        assert!(!import_progress(&conn, &imported).expect("import"));

        let kept = get_progress(&conn, "b1").expect("get").expect("row");
        assert_eq!(kept.locator_json, r#"{"v":1,"type":"pdf","page":3}"#);
        assert_eq!(kept.updated_at, "2000-01-01T00:00:00Z");

        // A valid (in the past) newer record overwrites.
        let newer = stored("b1", 9, 0.9, "2000-01-02T00:00:00Z");
        assert!(import_progress(&conn, &newer).expect("import"));
        let updated = get_progress(&conn, "b1").expect("get").expect("row");
        assert_eq!(updated.locator_json, r#"{"v":1,"type":"pdf","page":9}"#);
        assert_eq!(updated.updated_at, "2000-01-02T00:00:00Z");
    }

    #[test]
    fn equal_timestamp_keeps_local_progress() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        upsert_progress(&mut conn, &progress("b1", 3, 0.3, "2000-01-01T00:00:00Z"))
            .expect("local progress");

        let equal = stored("b1", 9, 0.9, "2000-01-01T00:00:00Z");
        assert!(!import_progress(&conn, &equal).expect("import"));

        let kept = get_progress(&conn, "b1").expect("get").expect("row");
        assert_eq!(kept.locator_json, r#"{"v":1,"type":"pdf","page":3}"#);
        assert_eq!(kept.percent, 0.3);
    }

    #[test]
    fn rfc3339_timestamps_are_parsed_chronologically() {
        // A case where lexicographic order and chronological order diverge: time zone
        // difference and month boundary. The parser must convert these to a real instant.
        assert!(
            parse_rfc3339_seconds("2026-01-02T00:00:00Z").expect("parse")
                > parse_rfc3339_seconds("2026-01-01T23:59:59Z").expect("parse")
        );
        assert_eq!(
            parse_rfc3339_seconds("2026-01-01T03:00:00+03:00"),
            parse_rfc3339_seconds("2026-01-01T00:00:00Z")
        );
        assert!(parse_rfc3339_seconds("2024-02-29T00:00:00Z").is_some());
        assert!(parse_rfc3339_seconds("2026-13-01T00:00:00Z").is_none());
        assert!(parse_rfc3339_seconds("not a stamp").is_none());
    }

    // ------------------------------------------------------------ Return

    const CANARY: &str = "KANARYA-7f3a-donus-cumlesi";

    fn snippet_of(conn: &Connection, id: &str) -> Option<String> {
        resume_context(conn, id).expect("context").snippet
    }

    fn note_annotation(
        id: &str,
        book: &str,
        kind: &str,
        note: Option<&str>,
        stamp: &str,
    ) -> crate::NewAnnotation {
        crate::NewAnnotation {
            id: id.to_owned(),
            book_id: book.to_owned(),
            kind: kind.to_owned(),
            locator_json: r#"{"v":1,"type":"pdf","page":198}"#.to_owned(),
            anchored_hash: format!("quick-{book}"),
            quote: Some("alıntı".to_owned()),
            note: note.map(str::to_owned),
            color: None,
            style: Some("marker".to_owned()),
            created_at: stamp.to_owned(),
            updated_at: stamp.to_owned(),
        }
    }

    #[test]
    fn clean_line_collapses_whitespace_strips_invisibles_and_caps_on_char_boundaries() {
        assert_eq!(
            clean_line(
                "  Işık \n\t söndüğünde\u{200B}  Marlow\u{202E} geldi. ",
                160
            )
            .as_deref(),
            Some("Işık söndüğünde Marlow geldi.")
        );
        assert_eq!(clean_line("   \n\t ", 160), None);
        assert_eq!(clean_line("\u{200B}\u{FEFF}", 160), None);
        let long = "ğ".repeat(400);
        let cut = clean_line(&long, RESUME_SNIPPET_MAX_CHARS).expect("cut");
        assert_eq!(cut.chars().count(), RESUME_SNIPPET_MAX_CHARS);
        assert!(cut.ends_with('…'));
        // Not cut if exactly at the limit.
        let exact = "a".repeat(RESUME_SNIPPET_MAX_CHARS);
        assert_eq!(clean_line(&exact, RESUME_SNIPPET_MAX_CHARS), Some(exact));
    }

    #[test]
    fn snippet_round_trips_and_is_capped_at_160_chars() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        // The write is silently skipped when there is no progress row.
        assert!(!save_resume_snippet(&conn, "b1", Some("erken")).expect("early"));
        upsert_progress(&mut conn, &progress("b1", 7, 0.7, "2026-11-12T20:00:00Z")).expect("save");

        assert!(save_resume_snippet(&conn, "b1", Some(&"x ".repeat(300))).expect("save snippet"));
        let stored = snippet_of(&conn, "b1").expect("snippet");
        assert_eq!(stored.chars().count(), RESUME_SNIPPET_MAX_CHARS);

        assert!(save_resume_snippet(&conn, "b1", Some("  Işık   söndü. ")).expect("save"));
        assert_eq!(snippet_of(&conn, "b1").as_deref(), Some("Işık söndü."));
        assert!(save_resume_snippet(&conn, "b1", Some("   ")).expect("blank clears"));
        assert_eq!(snippet_of(&conn, "b1"), None);
    }

    #[test]
    fn a_moved_position_drops_the_stale_snippet_but_a_resave_keeps_it() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        upsert_progress(&mut conn, &progress("b1", 7, 0.7, "2026-11-12T20:00:00Z")).expect("save");
        save_resume_snippet(&conn, "b1", Some("Yedinci sayfanın cümlesi.")).expect("snippet");

        // Open record: same position, the stamp advances; the sentence stays.
        upsert_progress(&mut conn, &progress("b1", 7, 0.7, "2026-11-12T21:00:00Z"))
            .expect("resave");
        assert_eq!(
            snippet_of(&conn, "b1").as_deref(),
            Some("Yedinci sayfanın cümlesi.")
        );
        // Position changed: the stale sentence does not stay on the card.
        upsert_progress(&mut conn, &progress("b1", 8, 0.8, "2026-11-12T21:05:00Z")).expect("move");
        assert_eq!(snippet_of(&conn, "b1"), None);
    }

    #[test]
    fn import_that_overwrites_progress_drops_the_local_snippet() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        upsert_progress(&mut conn, &progress("b1", 3, 0.3, "2000-01-01T00:00:00Z")).expect("save");
        save_resume_snippet(&conn, "b1", Some("Yerel cümle")).expect("snippet");
        let newer = stored("b1", 9, 0.9, "2000-01-02T00:00:00Z");
        assert!(import_progress(&conn, &newer).expect("import"));
        assert_eq!(snippet_of(&conn, "b1"), None);
    }

    #[test]
    fn next_note_set_replace_and_clear() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        // With no row the note record gives an explicit error (no silent loss).
        assert!(matches!(
            set_next_note(&conn, "b1", Some("erken"), "2026-11-12T20:00:00Z"),
            Err(StoreError::NotFound(_))
        ));
        upsert_progress(&mut conn, &progress("b1", 7, 0.7, "2026-11-12T20:00:00Z")).expect("save");

        set_next_note(
            &conn,
            "b1",
            Some("  Mektubun sonunu\n yarın oku "),
            "2026-11-12T20:05:00Z",
        )
        .expect("set");
        let context = resume_context(&conn, "b1").expect("context");
        assert_eq!(
            context.next_note.as_deref(),
            Some("Mektubun sonunu yarın oku")
        );
        assert_eq!(
            context.next_note_at.as_deref(),
            Some("2026-11-12T20:05:00Z")
        );

        set_next_note(&conn, "b1", Some("Yeni not"), "2026-11-13T08:00:00Z").expect("replace");
        let replaced = resume_context(&conn, "b1").expect("context");
        assert_eq!(replaced.next_note.as_deref(), Some("Yeni not"));
        assert_eq!(
            replaced.next_note_at.as_deref(),
            Some("2026-11-13T08:00:00Z")
        );

        // The note for later stays while the position advances (only the user deletes it).
        upsert_progress(&mut conn, &progress("b1", 9, 0.9, "2026-11-13T09:00:00Z")).expect("move");
        assert_eq!(
            resume_context(&conn, "b1")
                .expect("context")
                .next_note
                .as_deref(),
            Some("Yeni not")
        );

        set_next_note(&conn, "b1", Some("   "), "2026-11-13T10:00:00Z").expect("clear");
        let cleared = resume_context(&conn, "b1").expect("context");
        assert_eq!((cleared.next_note, cleared.next_note_at), (None, None));

        let long = "n".repeat(500);
        set_next_note(&conn, "b1", Some(&long), "2026-11-13T11:00:00Z").expect("long");
        let capped = resume_context(&conn, "b1")
            .expect("context")
            .next_note
            .expect("note");
        assert_eq!(capped.chars().count(), NEXT_NOTE_MAX_CHARS);
    }

    #[test]
    fn last_note_is_the_newest_live_note_with_text() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        upsert_progress(&mut conn, &progress("b1", 7, 0.7, "2026-11-12T20:00:00Z")).expect("save");
        assert!(
            resume_context(&conn, "b1")
                .expect("empty")
                .last_note
                .is_none()
        );

        crate::insert_annotation(
            &mut conn,
            &note_annotation(
                "a1",
                "b1",
                "highlight",
                Some("Eski not"),
                "2026-11-10T10:00:00Z",
            ),
        )
        .expect("a1");
        // A highlight without a note and a bookmark without text do not count as the "last note".
        crate::insert_annotation(
            &mut conn,
            &note_annotation("a2", "b1", "highlight", None, "2026-11-11T10:00:00Z"),
        )
        .expect("a2");
        crate::insert_annotation(
            &mut conn,
            &note_annotation(
                "a3",
                "b1",
                "bookmark",
                Some("yer imi etiketi"),
                "2026-11-12T10:00:00Z",
            ),
        )
        .expect("a3");
        let first = resume_context(&conn, "b1")
            .expect("context")
            .last_note
            .expect("note");
        assert_eq!(first.text, "Eski not");
        assert_eq!(first.page, Some(198));

        crate::insert_annotation(
            &mut conn,
            &note_annotation(
                "a4",
                "b1",
                "highlight",
                Some("Mektubu neden saklıyor?"),
                "2026-11-12T11:00:00Z",
            ),
        )
        .expect("a4");
        assert_eq!(
            resume_context(&conn, "b1")
                .expect("context")
                .last_note
                .expect("note")
                .text,
            "Mektubu neden saklıyor?"
        );

        // When the note is deleted the card row drops in the same session; the previous note shows.
        crate::soft_delete_annotation(&mut conn, "a4", "2026-11-12T12:00:00Z").expect("delete");
        assert_eq!(
            resume_context(&conn, "b1")
                .expect("context")
                .last_note
                .expect("note")
                .text,
            "Eski not"
        );
        crate::soft_delete_annotation(&mut conn, "a1", "2026-11-12T12:01:00Z").expect("delete");
        assert!(
            resume_context(&conn, "b1")
                .expect("context")
                .last_note
                .is_none()
        );
    }

    #[test]
    fn last_note_text_is_capped_for_the_card() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        let long = "uzun ".repeat(100);
        crate::insert_annotation(
            &mut conn,
            &note_annotation("a1", "b1", "page_note", Some(&long), "2026-11-12T10:00:00Z"),
        )
        .expect("a1");
        let note = resume_context(&conn, "b1")
            .expect("context")
            .last_note
            .expect("note");
        assert_eq!(note.text.chars().count(), LAST_NOTE_MAX_CHARS);
        assert!(note.text.ends_with('…'));
    }

    #[test]
    fn removing_a_book_erases_the_snippet_from_the_database_file_and_wal() {
        let (dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        upsert_progress(&mut conn, &progress("b1", 7, 0.7, "2026-11-12T20:00:00Z")).expect("save");
        set_next_note(
            &conn,
            "b1",
            Some("Kullanıcının kendi notu"),
            "2026-11-12T20:01:00Z",
        )
        .expect("next note");
        save_resume_snippet(&conn, "b1", Some(CANARY)).expect("snippet");
        assert_eq!(snippet_of(&conn, "b1").as_deref(), Some(CANARY));

        crate::books::remove(&conn, "b1").expect("remove");

        // Progress and the user's note remain (notes are preserved); only the sentence goes.
        let context = resume_context(&conn, "b1").expect("context");
        assert_eq!(context.snippet, None);
        assert_eq!(
            context.next_note.as_deref(),
            Some("Kullanıcının kendi notu")
        );
        assert!(get_progress(&conn, "b1").expect("get").is_some());
        for name in ["booksmith.db", "booksmith.db-wal", "booksmith.db-shm"] {
            let path = dir.path().join(name);
            if path.is_file() {
                assert!(
                    !crate::forget::raw_bytes_contain(&path, CANARY).expect("read"),
                    "snippet canary remained in {name}"
                );
            }
        }
        // The restored book comes back without a sentence; the reader rewrites it on the next save.
        crate::books::restore(&conn, "b1").expect("restore");
        assert_eq!(snippet_of(&conn, "b1"), None);
    }

    #[test]
    fn removing_a_book_without_a_snippet_is_unchanged() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        upsert_progress(&mut conn, &progress("b1", 7, 0.7, "2026-11-12T20:00:00Z")).expect("save");
        let outcome = crate::books::remove(&conn, "b1").expect("remove");
        assert!(!outcome.already_removed);
        assert!(get_progress(&conn, "b1").expect("get").is_some());
        assert!(matches!(
            crate::books::remove(&conn, "ghost"),
            Err(StoreError::NotFound(_))
        ));
    }
}
