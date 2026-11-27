//! Derived Notebook pages: the book page and the journal.
//!
//! **Nothing is stored.** Pages are produced on every call by query from the `annotations`, `reading_progress` and
//! `reading_sessions` tables; the single source of truth is the notes themselves.
//! When a note is deleted (soft delete) or a book is removed, the page updates itself on the next read.
//! Bookmarks (`kind = 'bookmark'`) do not enter Notebook pages; they have their own tab.
//!
//! The scope is the same as the Notes screen: `origin = 'library'` and non-removed books
//! (the [`crate::annotations::live_library_annotations`] rule).
//!
//! Grouping is consistent with the export Markdown (`booksmith_core::export`): if the locator has a `section`
//! hint, that is the heading; otherwise the section order (`spine`) for EPUB, the page for other formats. The real
//! section title is not known without the engine; it is not invented.

use std::collections::BTreeMap;

use booksmith_core::ipc::{
    NotebookBookPage, NotebookBookRow, NotebookGroup, NotebookJournalDay, NotebookJournalEntry,
    NotebookMark,
};
use rusqlite::{Connection, params};
use serde_json::Value;

use crate::StoreError;

/// The most days the day list accepts (keeps the IPC payload bounded).
pub const JOURNAL_MAX_DAYS: u32 = 400;

/// Reads a mark's page/section order and in-book position from the locator.
struct Placement {
    /// Book order: the section (`spine`) in EPUB, the page in others; `i64::MAX` if there is no position.
    order: i64,
    /// The `section` hint (the real title, if present).
    section: Option<String>,
    /// Is it an EPUB section order (is there a `spine`)?
    spine: bool,
    page: Option<u32>,
    /// A fine position for book order within the same group (EPUB `start`); 0 if absent.
    within: i64,
}

impl Placement {
    /// Group key; ordering is this tuple's `Ord` (book order, then title).
    fn key(&self) -> (i64, Option<String>) {
        (self.order, self.section.clone())
    }
}

fn placement(locator_json: &str) -> Placement {
    let value: Value = serde_json::from_str(locator_json).unwrap_or(Value::Null);
    let spine = value.get("spine").and_then(Value::as_i64);
    let page = value.get("page").and_then(Value::as_i64);
    Placement {
        order: spine.or(page).unwrap_or(i64::MAX),
        section: value
            .get("section")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|section| !section.is_empty())
            .map(str::to_owned),
        spine: spine.is_some(),
        page: page.and_then(|page| u32::try_from(page).ok()),
        within: value.get("start").and_then(Value::as_i64).unwrap_or(0),
    }
}

/// Library books that have non-deleted, non-bookmark marks + those that have a note for later,
/// newest to oldest by latest mark (ties by title, stable).
pub fn book_pages(conn: &Connection) -> Result<Vec<NotebookBookRow>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT b.id, b.title, b.author, b.format,
                (SELECT COUNT(*) FROM annotations a
                  WHERE a.book_id = b.id AND a.deleted_at IS NULL AND a.kind <> 'bookmark'),
                (SELECT MAX(a.updated_at) FROM annotations a
                  WHERE a.book_id = b.id AND a.deleted_at IS NULL AND a.kind <> 'bookmark'),
                COALESCE((SELECT p.next_note IS NOT NULL AND p.next_note <> ''
                            FROM reading_progress p WHERE p.book_id = b.id), 0)
           FROM books b
          WHERE b.origin = 'library' AND b.status <> 'removed'",
    )?;
    let mut rows = stmt
        .query_map([], |row| {
            Ok(NotebookBookRow {
                book_id: row.get(0)?,
                title: row.get(1)?,
                author: row.get(2)?,
                format: row.get(3)?,
                marks: row.get::<_, u32>(4)?,
                last_mark_at: row.get(5)?,
                has_next_note: row.get::<_, i64>(6)? != 0,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    rows.retain(|row| row.marks > 0 || row.has_next_note);
    rows.sort_by(|left, right| {
        right
            .last_mark_at
            .cmp(&left.last_mark_at)
            .then_with(|| left.title.cmp(&right.title))
            .then_with(|| left.book_id.cmp(&right.book_id))
    });
    Ok(rows)
}

/// A book's derived page: marks in book order (section/page groups), the note for later.
/// An unknown or removed book gives `NotFound`. A book with no marks/notes returns with empty groups
/// (not an error; the UI shows the empty state).
pub fn book_page(conn: &Connection, book_id: &str) -> Result<NotebookBookPage, StoreError> {
    let head: Option<(String, Option<String>, String)> = conn
        .query_row(
            "SELECT title, author, format FROM books
              WHERE id = ?1 AND origin = 'library' AND status <> 'removed'",
            params![book_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map(Some)
        .or_else(|error| match error {
            rusqlite::Error::QueryReturnedNoRows => Ok(None),
            other => Err(other),
        })?;
    let (title, author, format) =
        head.ok_or_else(|| StoreError::NotFound(format!("book {book_id}")))?;

    let mut stmt = conn.prepare(
        "SELECT id, kind, color, quote, note, locator_json, created_at
           FROM annotations
          WHERE book_id = ?1 AND deleted_at IS NULL AND kind <> 'bookmark'
          ORDER BY created_at, id",
    )?;
    let mut placed = stmt
        .query_map(params![book_id], |row| {
            let locator_json: String = row.get(5)?;
            let at = placement(&locator_json);
            Ok((
                at,
                NotebookMark {
                    id: row.get(0)?,
                    kind: row.get(1)?,
                    color: row.get(2)?,
                    quote: row.get(3)?,
                    note: row.get(4)?,
                    page: None,
                    locator_json,
                    created_at: row.get(6)?,
                },
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    // Stable ordering: marks at the same position keep creation order (the query already gives that).
    placed.sort_by(|(left, _), (right, _)| {
        left.key()
            .cmp(&right.key())
            .then_with(|| left.within.cmp(&right.within))
    });

    let mut groups: Vec<((i64, Option<String>), NotebookGroup)> = Vec::new();
    for (at, mut mark) in placed {
        mark.page = at.page;
        let key = at.key();
        match groups.last_mut() {
            Some((last, group)) if *last == key => group.marks.push(mark),
            _ => {
                let (heading_kind, heading, number) = if let Some(text) = &at.section {
                    ("section", Some(text.clone()), None)
                } else if at.order == i64::MAX {
                    ("unplaced", None, None)
                } else if at.spine {
                    ("chapter", None, u32::try_from(at.order).ok())
                } else {
                    ("page", None, u32::try_from(at.order).ok())
                };
                groups.push((
                    key,
                    NotebookGroup {
                        heading_kind: heading_kind.to_owned(),
                        heading,
                        number,
                        marks: vec![mark],
                    },
                ));
            }
        }
    }

    let next: Option<(Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT next_note, next_note_at FROM reading_progress WHERE book_id = ?1",
            params![book_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map(Some)
        .or_else(|error| match error {
            rusqlite::Error::QueryReturnedNoRows => Ok(None),
            other => Err(other),
        })?;
    let (next_note, next_note_at) = match next {
        Some((Some(note), at)) if !note.is_empty() => (Some(note), at),
        _ => (None, None),
    };

    Ok(NotebookBookPage {
        book_id: book_id.to_owned(),
        title,
        author,
        format,
        groups: groups.into_iter().map(|(_, group)| group).collect(),
        next_note,
        next_note_at,
    })
}

/// Reading journal: only days with reading or marks, newest to oldest, at most `max_days` days.
///
/// The day is the reader's LOCAL day (same rule as `sessions_summary`: `utc_offset_minutes` is added
/// to the UTC stamp). A book row exists for that day if it was read >= 1 minute or a mark was placed; there is no goal, percent,
/// streak or comparison field. Books outside the library and removed books are excluded.
pub fn journal(
    conn: &Connection,
    utc_offset_minutes: i32,
    max_days: u32,
) -> Result<Vec<NotebookJournalDay>, StoreError> {
    if !(-840..=840).contains(&utc_offset_minutes) {
        return Err(StoreError::Conflict(
            "utc offset must be within ±14 hours".to_owned(),
        ));
    }
    let max_days = max_days.clamp(1, JOURNAL_MAX_DAYS);
    let modifier = format!("{utc_offset_minutes:+} minutes");

    // (day, book) -> accumulation; BTreeMap gives day order.
    #[derive(Default)]
    struct Acc {
        seconds: i64,
        last_page: Option<(String, u32)>,
        marks: u32,
    }
    let mut days: BTreeMap<String, BTreeMap<String, Acc>> = BTreeMap::new();
    let mut titles: BTreeMap<String, String> = BTreeMap::new();

    let mut sessions = conn.prepare(
        "SELECT date(s.started_at, ?1), s.book_id, b.title, s.duration_seconds, s.started_at,
                json_extract(s.end_locator_json, '$.page')
           FROM reading_sessions s JOIN books b ON b.id = s.book_id
          WHERE b.origin = 'library' AND b.status <> 'removed'",
    )?;
    let session_rows = sessions.query_map(params![modifier], |row| {
        Ok((
            row.get::<_, Option<String>>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, i64>(3)?,
            row.get::<_, String>(4)?,
            row.get::<_, Option<i64>>(5)?,
        ))
    })?;
    for row in session_rows {
        let (day, book_id, title, seconds, started_at, page) = row?;
        let Some(day) = day else { continue };
        titles.insert(book_id.clone(), title);
        let acc = days.entry(day).or_default().entry(book_id).or_default();
        acc.seconds += seconds.max(0);
        if let Some(page) = page
            .and_then(|page| u32::try_from(page).ok())
            .filter(|p| *p > 0)
        {
            // The page of the latest-starting session wins.
            if acc
                .last_page
                .as_ref()
                .is_none_or(|(stamp, _)| started_at >= *stamp)
            {
                acc.last_page = Some((started_at, page));
            }
        }
    }

    let mut marks = conn.prepare(
        "SELECT date(a.created_at, ?1), a.book_id, b.title, COUNT(*)
           FROM annotations a JOIN books b ON b.id = a.book_id
          WHERE a.deleted_at IS NULL AND a.kind <> 'bookmark'
            AND b.origin = 'library' AND b.status <> 'removed'
          GROUP BY date(a.created_at, ?1), a.book_id",
    )?;
    let mark_rows = marks.query_map(params![modifier], |row| {
        Ok((
            row.get::<_, Option<String>>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, u32>(3)?,
        ))
    })?;
    for row in mark_rows {
        let (day, book_id, title, count) = row?;
        let Some(day) = day else { continue };
        titles.insert(book_id.clone(), title);
        days.entry(day)
            .or_default()
            .entry(book_id)
            .or_default()
            .marks += count;
    }

    let mut out: Vec<NotebookJournalDay> = Vec::new();
    for (day, books) in days.into_iter().rev() {
        let mut entries: Vec<NotebookJournalEntry> = books
            .into_iter()
            .filter_map(|(book_id, acc)| {
                let minutes = u32::try_from((acc.seconds + 30) / 60).unwrap_or(u32::MAX);
                if minutes == 0 && acc.marks == 0 {
                    return None;
                }
                Some(NotebookJournalEntry {
                    title: titles.get(&book_id).cloned().unwrap_or_default(),
                    book_id,
                    minutes,
                    last_page: acc.last_page.map(|(_, page)| page),
                    marks: acc.marks,
                })
            })
            .collect();
        if entries.is_empty() {
            continue;
        }
        // Most-read within the day first; ties by title, stable.
        entries.sort_by(|left, right| {
            right
                .minutes
                .cmp(&left.minutes)
                .then_with(|| left.title.cmp(&right.title))
                .then_with(|| left.book_id.cmp(&right.book_id))
        });
        out.push(NotebookJournalDay { day, entries });
        if out.len() >= max_days as usize {
            break;
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::annotations::{NewAnnotation, insert_annotation, soft_delete_annotation};

    fn db() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().expect("temp dir");
        let mut conn = crate::open(&dir.path().join("booksmith.db")).expect("open");
        crate::migrate(&mut conn, None).expect("migrate");
        (dir, conn)
    }

    fn book(conn: &Connection, id: &str, title: &str, format: &str, origin: &str) {
        conn.execute(
            "INSERT INTO books (id, file_path, path_key, file_name, format, file_size, quick_hash,
                                title, sort_title, added_at, updated_at, origin)
             VALUES (?1, ?2, ?2, ?2, ?3, 1, ?1, ?4, ?4, '2026-11-01T10:00:00Z', '2026-11-01T10:00:00Z', ?5)",
            params![id, format!("{id}.{format}"), format, title, origin],
        )
        .expect("book");
    }

    #[allow(clippy::too_many_arguments)]
    fn mark(
        conn: &mut Connection,
        id: &str,
        book_id: &str,
        kind: &str,
        locator: &str,
        quote: Option<&str>,
        note: Option<&str>,
        at: &str,
    ) {
        insert_annotation(
            conn,
            &NewAnnotation {
                id: id.to_owned(),
                book_id: book_id.to_owned(),
                kind: kind.to_owned(),
                locator_json: locator.to_owned(),
                anchored_hash: "h".to_owned(),
                quote: quote.map(str::to_owned),
                note: note.map(str::to_owned),
                color: Some("yellow".to_owned()),
                style: None,
                created_at: at.to_owned(),
                updated_at: at.to_owned(),
            },
        )
        .expect("annotation");
    }

    fn session(conn: &Connection, id: &str, book_id: &str, started: &str, seconds: i64, page: i64) {
        conn.execute(
            "INSERT INTO reading_sessions (id, book_id, started_at, ended_at, duration_seconds,
                                           pages_read, end_locator_json)
             VALUES (?1, ?2, ?3, ?3, ?4, 3, ?5)",
            params![
                id,
                book_id,
                started,
                seconds,
                format!("{{\"v\":1,\"type\":\"pdf\",\"page\":{page}}}")
            ],
        )
        .expect("session");
    }

    #[test]
    fn two_books_five_marks_make_two_pages_in_book_order_and_follow_deletes() {
        let (_dir, mut conn) = db();
        book(&conn, "b1", "Kızıl Haritacı", "pdf", "library");
        book(&conn, "b2", "Moby Dick", "epub", "library");
        mark(
            &mut conn,
            "a1",
            "b1",
            "highlight",
            r#"{"v":1,"type":"pdf","page":40}"#,
            Some("Işık söndü."),
            None,
            "2026-11-10T10:00:00Z",
        );
        mark(
            &mut conn,
            "a2",
            "b1",
            "highlight",
            r#"{"v":1,"type":"pdf","page":4}"#,
            Some("İlk sayfa."),
            Some("not"),
            "2026-11-11T10:00:00Z",
        );
        mark(
            &mut conn,
            "a3",
            "b1",
            "region",
            r#"{"v":1,"type":"pdf","page":4,"region":{"x":0.1,"y":0.1,"w":0.2,"h":0.2}}"#,
            None,
            Some("harita"),
            "2026-11-12T10:00:00Z",
        );
        mark(
            &mut conn,
            "a4",
            "b2",
            "highlight",
            r#"{"v":1,"type":"epub","spine":3,"start":10,"end":20,"quote":"x"}"#,
            Some("Call me."),
            None,
            "2026-11-13T10:00:00Z",
        );
        mark(
            &mut conn,
            "a5",
            "b2",
            "highlight",
            r#"{"v":1,"type":"epub","spine":1,"start":5,"end":9,"quote":"y"}"#,
            Some("Whale."),
            None,
            "2026-11-13T11:00:00Z",
        );
        mark(
            &mut conn,
            "bm",
            "b1",
            "bookmark",
            r#"{"v":1,"type":"pdf","page":9}"#,
            None,
            None,
            "2026-11-13T12:00:00Z",
        );

        let list = book_pages(&conn).expect("list");
        assert_eq!(
            list.iter()
                .map(|row| (row.book_id.as_str(), row.marks))
                .collect::<Vec<_>>(),
            vec![("b2", 2), ("b1", 3)],
            "yer imi sayılmaz; en son işaret önce"
        );

        let page = book_page(&conn, "b1").expect("page");
        let layout: Vec<(String, Option<u32>, Vec<&str>)> = page
            .groups
            .iter()
            .map(|g| {
                (
                    g.heading_kind.clone(),
                    g.number,
                    g.marks.iter().map(|m| m.id.as_str()).collect(),
                )
            })
            .collect();
        assert_eq!(
            layout,
            vec![
                ("page".to_owned(), Some(4), vec!["a2", "a3"]),
                ("page".to_owned(), Some(40), vec!["a1"]),
            ],
            "kitap sırasıyla; aynı sayfa tek grup"
        );
        let epub = book_page(&conn, "b2").expect("epub page");
        assert_eq!(
            epub.groups
                .iter()
                .map(|g| (g.heading_kind.as_str(), g.number))
                .collect::<Vec<_>>(),
            vec![("chapter", Some(1)), ("chapter", Some(3))]
        );

        // On delete the page updates itself; when the last mark is gone the book drops off the list.
        soft_delete_annotation(&mut conn, "a1", "2026-11-14T10:00:00Z").expect("delete");
        assert_eq!(book_page(&conn, "b1").expect("page").groups.len(), 1);
        soft_delete_annotation(&mut conn, "a4", "2026-11-14T10:00:00Z").expect("delete");
        soft_delete_annotation(&mut conn, "a5", "2026-11-14T10:00:00Z").expect("delete");
        let list = book_pages(&conn).expect("list");
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].book_id, "b1");
    }

    #[test]
    fn section_hint_becomes_the_heading_and_removed_or_opened_books_are_excluded() {
        let (_dir, mut conn) = db();
        book(&conn, "b1", "Kitap", "text", "library");
        book(&conn, "b2", "Gelip geçen", "pdf", "opened");
        book(&conn, "b3", "Kaldırılmış", "pdf", "library");
        mark(
            &mut conn,
            "a1",
            "b1",
            "highlight",
            r#"{"v":1,"type":"text","page":2,"section":"Giriş"}"#,
            Some("x"),
            None,
            "2026-11-10T10:00:00Z",
        );
        mark(
            &mut conn,
            "a2",
            "b2",
            "highlight",
            r#"{"v":1,"type":"pdf","page":2}"#,
            Some("y"),
            None,
            "2026-11-10T10:00:00Z",
        );
        mark(
            &mut conn,
            "a3",
            "b3",
            "highlight",
            r#"{"v":1,"type":"pdf","page":2}"#,
            Some("z"),
            None,
            "2026-11-10T10:00:00Z",
        );
        conn.execute("UPDATE books SET status = 'removed' WHERE id = 'b3'", [])
            .expect("remove");

        let list = book_pages(&conn).expect("list");
        assert_eq!(
            list.iter().map(|r| r.book_id.as_str()).collect::<Vec<_>>(),
            vec!["b1"]
        );
        let page = book_page(&conn, "b1").expect("page");
        assert_eq!(page.groups[0].heading_kind, "section");
        assert_eq!(page.groups[0].heading.as_deref(), Some("Giriş"));
        assert!(matches!(
            book_page(&conn, "b2"),
            Err(StoreError::NotFound(_))
        ));
        assert!(matches!(
            book_page(&conn, "b3"),
            Err(StoreError::NotFound(_))
        ));
        assert!(matches!(
            book_page(&conn, "yok"),
            Err(StoreError::NotFound(_))
        ));
    }

    #[test]
    fn next_note_alone_creates_a_page_and_is_part_of_it() {
        let (_dir, conn) = db();
        book(&conn, "b1", "Kitap", "pdf", "library");
        conn.execute(
            "INSERT INTO reading_progress (book_id, locator_json, anchored_hash, percent, updated_at,
                                           next_note, next_note_at)
             VALUES ('b1', '{\"v\":1,\"type\":\"pdf\",\"page\":1}', 'h', 0.1, '2026-11-10T10:00:00Z',
                     'Bölüm 3''ten devam', '2026-11-10T10:05:00Z')",
            [],
        )
        .expect("progress");
        let list = book_pages(&conn).expect("list");
        assert_eq!(list.len(), 1);
        assert!(list[0].has_next_note);
        assert_eq!(list[0].marks, 0);
        let page = book_page(&conn, "b1").expect("page");
        assert!(page.groups.is_empty());
        assert_eq!(page.next_note.as_deref(), Some("Bölüm 3'ten devam"));
    }

    #[test]
    fn journal_lists_only_days_with_reading_or_marks_in_local_time_without_empty_days() {
        let (_dir, mut conn) = db();
        book(&conn, "b1", "Kızıl Haritacı", "pdf", "library");
        book(&conn, "b2", "Moby Dick", "pdf", "library");
        // 14 Nov 22:30 UTC = 15 Nov 01:30 (+180): the local day is 15 Nov.
        session(&conn, "s1", "b1", "2026-11-14T22:30:00Z", 38 * 60, 12);
        session(&conn, "s2", "b1", "2026-11-15T09:00:00Z", 10, 13); // 10 s: no minutes, no mark either
        session(&conn, "s3", "b2", "2026-11-12T08:00:00Z", 600, 5);
        mark(
            &mut conn,
            "a1",
            "b1",
            "highlight",
            r#"{"v":1,"type":"pdf","page":4}"#,
            Some("x"),
            None,
            "2026-11-14T22:40:00Z",
        );
        mark(
            &mut conn,
            "a2",
            "b1",
            "highlight",
            r#"{"v":1,"type":"pdf","page":5}"#,
            Some("y"),
            None,
            "2026-11-14T22:50:00Z",
        );
        mark(
            &mut conn,
            "bm",
            "b1",
            "bookmark",
            r#"{"v":1,"type":"pdf","page":5}"#,
            None,
            None,
            "2026-11-14T22:55:00Z",
        );
        mark(
            &mut conn,
            "a3",
            "b2",
            "highlight",
            r#"{"v":1,"type":"pdf","page":2}"#,
            Some("z"),
            None,
            "2026-11-20T08:00:00Z",
        );

        let days = journal(&conn, 180, 30).expect("journal");
        assert_eq!(
            days.iter().map(|d| d.day.as_str()).collect::<Vec<_>>(),
            vec!["2026-11-20", "2026-11-15", "2026-11-12"],
            "yalnız okuma/işaret olan günler; yeni → eski"
        );
        let nov15 = &days[1];
        assert_eq!(nov15.entries.len(), 1);
        let entry = &nov15.entries[0];
        assert_eq!(
            (entry.minutes, entry.marks, entry.last_page),
            (38, 2, Some(13)),
            "yer imi sayılmaz; son oturumun sayfası"
        );
        // A day with only a mark (no session) exists too: 0 minutes is not shown.
        assert_eq!(
            (days[0].entries[0].minutes, days[0].entries[0].marks),
            (0, 1)
        );
        // A removed book drops out of the journal; boundary values are validated.
        conn.execute("UPDATE books SET status = 'removed' WHERE id = 'b2'", [])
            .expect("remove");
        assert_eq!(journal(&conn, 180, 30).expect("journal").len(), 1);
        assert!(journal(&conn, 99_999, 30).is_err());
        assert_eq!(journal(&conn, 0, 0).expect("clamped").len(), 1);
    }
}
