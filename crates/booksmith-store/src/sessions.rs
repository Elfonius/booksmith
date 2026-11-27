//! Reading sessions (the `reading_sessions` table).
//!
//! The original task naming used `active_seconds`, `start_page`, `end_page`, but
//! the schema gives `duration_seconds`, `pages_read` and
//! `end_locator_json` in this table. The schema columns are used:
//! `active_seconds` -> `duration_seconds`, `end_page` -> `end_locator_json`
//! (page info is carried in the locator JSON). There is no separate `start_page` column
//! in the schema; `session_start` writes only `started_at`.
//!
//! Session lifecycle: `session_start` closes an open (`ended_at IS NULL`) session
//! (the last heartbeat values are kept: at most 60 s lost)
//! and opens a new one. `session_heartbeat` updates the duration/pages but
//! does **not fill** `ended_at`; so the "open session" notion is not broken.
//! `session_finish` writes the close. All writes are in a single transaction.

use rusqlite::{Connection, OptionalExtension, Row, params};

use crate::StoreError;

/// The session to open. `id` and `started_at` come from the caller (the existing store pattern).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewSession {
    pub id: String,
    pub book_id: String,
    pub started_at: String,
}

/// A session row as read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReadingSession {
    pub id: String,
    pub book_id: String,
    pub started_at: String,
    pub ended_at: Option<String>,
    pub duration_seconds: i64,
    pub pages_read: i64,
    pub end_locator_json: Option<String>,
}

/// `sessions_summary` day row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DailyReading {
    pub day: String,
    pub total_seconds: i64,
    pub total_pages: i64,
    pub sessions: i64,
}

/// `book_totals` book row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BookTotal {
    pub book_id: String,
    pub total_seconds: i64,
    pub total_pages: i64,
    pub sessions: i64,
    pub last_started_at: String,
}

const SESSION_COLUMNS: &str = "id, book_id, started_at, ended_at, duration_seconds, pages_read, \
     end_locator_json";

/// Opens a new session. Open session(s) are closed at the `started_at` instant; their durations
/// stay at the last heartbeat value.
pub fn session_start(
    conn: &mut Connection,
    session: &NewSession,
) -> Result<ReadingSession, StoreError> {
    let tx = conn.transaction()?;
    let exists: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM books WHERE id = ?1)",
        params![session.book_id],
        |row| row.get(0),
    )?;
    if !exists {
        return Err(StoreError::NotFound(format!("book {}", session.book_id)));
    }
    tx.execute(
        "UPDATE reading_sessions SET ended_at = ?1 WHERE ended_at IS NULL",
        params![session.started_at],
    )?;
    tx.execute(
        "INSERT INTO reading_sessions (
            id, book_id, started_at, ended_at, duration_seconds, pages_read, end_locator_json
         ) VALUES (?1, ?2, ?3, NULL, 0, 0, NULL)",
        params![session.id, session.book_id, session.started_at],
    )?;
    let stored = session_by_id(&tx, &session.id)?
        .ok_or_else(|| StoreError::NotFound(format!("session {}", session.id)))?;
    tx.commit()?;
    Ok(stored)
}

/// Refreshes the open session's duration and page count. `duration_seconds`
/// (`active_seconds` in the original task naming) and `pages_read` increase monotonically; a late
/// smaller heartbeat value does not roll the data back.
///
/// If `end_locator_json` is given it is written, if `None` the previous value is kept.
pub fn session_heartbeat(
    conn: &Connection,
    session_id: &str,
    duration_seconds: i64,
    pages_read: i64,
    end_locator_json: Option<&str>,
) -> Result<(), StoreError> {
    validate_counts(duration_seconds, pages_read)?;
    let changed = conn.execute(
        "UPDATE reading_sessions SET
             duration_seconds = MAX(duration_seconds, ?2),
             pages_read = MAX(pages_read, ?3),
             end_locator_json = COALESCE(?4, end_locator_json)
         WHERE id = ?1 AND ended_at IS NULL",
        params![session_id, duration_seconds, pages_read, end_locator_json],
    )?;
    if changed == 0 {
        return Err(StoreError::NotFound(format!("open session {session_id}")));
    }
    Ok(())
}

/// Closes the session; the closing values are written at once. A repeated call
/// does not roll the values back (duration/pages are protected with `MAX`).
pub fn session_finish(
    conn: &Connection,
    session_id: &str,
    ended_at: &str,
    duration_seconds: i64,
    pages_read: i64,
    end_locator_json: Option<&str>,
) -> Result<(), StoreError> {
    validate_counts(duration_seconds, pages_read)?;
    let changed = conn.execute(
        "UPDATE reading_sessions SET
             ended_at = ?2,
             duration_seconds = MAX(duration_seconds, ?3),
             pages_read = MAX(pages_read, ?4),
             end_locator_json = COALESCE(?5, end_locator_json)
         WHERE id = ?1",
        params![
            session_id,
            ended_at,
            duration_seconds,
            pages_read,
            end_locator_json
        ],
    )?;
    if changed == 0 {
        return Err(StoreError::NotFound(format!("session {session_id}")));
    }
    Ok(())
}

/// SQLite `date(x, ?)` modifier: the client's UTC offset in minutes. The value is ALWAYS
/// bound as a parameter; the offset is never added to the SQL text (same rule as the Workshop).
fn offset_modifier(utc_offset_minutes: i32) -> String {
    format!("{utc_offset_minutes:+} minutes")
}

/// Total duration and pages per day in the `from_day`-`to_day` range (inclusive, `YYYY-MM-DD`).
/// The day is the reader's LOCAL day: the client's UTC offset is added to the `started_at`
/// UTC stamp (`date(x, ?3)`), so reading near midnight lands on the right
/// day in the heat map, reading journal and month/week totals.
/// `opened` and removed books do not enter the statistics
/// view (their data is not deleted); the last heartbeat
/// values of open sessions are summed.
pub fn sessions_summary(
    conn: &Connection,
    from_day: &str,
    to_day: &str,
    utc_offset_minutes: i32,
) -> Result<Vec<DailyReading>, StoreError> {
    if !is_day(from_day) || !is_day(to_day) {
        return Err(StoreError::Conflict(
            "day range must be YYYY-MM-DD".to_owned(),
        ));
    }
    if !(-840..=840).contains(&utc_offset_minutes) {
        return Err(StoreError::Conflict(
            "utc offset must be within ±14 hours".to_owned(),
        ));
    }
    if from_day > to_day {
        return Ok(Vec::new());
    }
    let mut stmt = conn.prepare(
        "SELECT date(s.started_at, ?3) AS day,
                COALESCE(SUM(s.duration_seconds), 0),
                COALESCE(SUM(s.pages_read), 0),
                COUNT(*)
           FROM reading_sessions s
           JOIN books b ON b.id = s.book_id
          WHERE b.status <> 'removed' AND b.origin = 'library'
            AND date(s.started_at, ?3) BETWEEN ?1 AND ?2
          GROUP BY date(s.started_at, ?3)
          ORDER BY day",
    )?;
    let rows = stmt
        .query_map(
            params![from_day, to_day, offset_modifier(utc_offset_minutes)],
            |row| {
                Ok(DailyReading {
                    day: row.get(0)?,
                    total_seconds: row.get(1)?,
                    total_pages: row.get(2)?,
                    sessions: row.get(3)?,
                })
            },
        )?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// Total duration per book. Statistics screens do not show `opened` and
/// removed books; their data is not deleted, they only
/// drop out of this view. Descending by duration, `book_id` on ties.
pub fn book_totals(conn: &Connection) -> Result<Vec<BookTotal>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT s.book_id,
                COALESCE(SUM(s.duration_seconds), 0),
                COALESCE(SUM(s.pages_read), 0),
                COUNT(*),
                MAX(s.started_at)
           FROM reading_sessions s
           JOIN books b ON b.id = s.book_id
          WHERE b.status <> 'removed' AND b.origin = 'library'
          GROUP BY s.book_id
          ORDER BY SUM(s.duration_seconds) DESC, s.book_id",
    )?;
    let rows = stmt
        .query_map([], |row| {
            Ok(BookTotal {
                book_id: row.get(0)?,
                total_seconds: row.get(1)?,
                total_pages: row.get(2)?,
                sessions: row.get(3)?,
                last_started_at: row.get(4)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

fn validate_counts(duration_seconds: i64, pages_read: i64) -> Result<(), StoreError> {
    if duration_seconds < 0 || pages_read < 0 {
        return Err(StoreError::Conflict(
            "duration and pages must not be negative".to_owned(),
        ));
    }
    Ok(())
}

/// `YYYY-MM-DD` format (calendar correctness is left to SQLite `date()`).
fn is_day(day: &str) -> bool {
    let bytes = day.as_bytes();
    bytes.len() == 10
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes
            .iter()
            .enumerate()
            .all(|(index, byte)| index == 4 || index == 7 || byte.is_ascii_digit())
}

fn session_by_id(conn: &Connection, id: &str) -> Result<Option<ReadingSession>, StoreError> {
    let sql = format!("SELECT {SESSION_COLUMNS} FROM reading_sessions WHERE id = ?1");
    Ok(conn
        .query_row(&sql, params![id], row_to_session)
        .optional()?)
}

fn row_to_session(row: &Row<'_>) -> rusqlite::Result<ReadingSession> {
    Ok(ReadingSession {
        id: row.get(0)?,
        book_id: row.get(1)?,
        started_at: row.get(2)?,
        ended_at: row.get(3)?,
        duration_seconds: row.get(4)?,
        pages_read: row.get(5)?,
        end_locator_json: row.get(6)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const T: &str = "2026-11-10T10:00:00Z";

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
                T,
            ],
        )
        .expect("seed book");
    }

    fn new_session(id: &str, book: &str, started_at: &str) -> NewSession {
        NewSession {
            id: id.to_owned(),
            book_id: book.to_owned(),
            started_at: started_at.to_owned(),
        }
    }

    #[test]
    fn start_heartbeat_finish_round_trip() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");

        let opened = session_start(&mut conn, &new_session("s1", "b1", "2026-11-10T10:00:00Z"))
            .expect("start");
        assert_eq!(opened.ended_at, None);
        assert_eq!(opened.duration_seconds, 0);
        assert_eq!(opened.pages_read, 0);

        session_heartbeat(&conn, "s1", 60, 2, Some(r#"{"v":1,"type":"pdf","page":2}"#))
            .expect("heartbeat");
        session_heartbeat(&conn, "s1", 120, 3, None).expect("second heartbeat");
        // A late/old heartbeat does not roll the duration back.
        session_heartbeat(&conn, "s1", 90, 1, None).expect("stale heartbeat");

        session_finish(
            &conn,
            "s1",
            "2026-11-10T10:05:00Z",
            180,
            4,
            Some(r#"{"v":1,"type":"pdf","page":5}"#),
        )
        .expect("finish");

        let stored = session_by_id(&conn, "s1").expect("read").expect("row");
        assert_eq!(stored.ended_at.as_deref(), Some("2026-11-10T10:05:00Z"));
        assert_eq!(stored.duration_seconds, 180);
        assert_eq!(stored.pages_read, 4);
        assert_eq!(
            stored.end_locator_json.as_deref(),
            Some(r#"{"v":1,"type":"pdf","page":5}"#)
        );
    }

    #[test]
    fn start_closes_the_previous_open_session() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        seed_book(&conn, "b2");
        session_start(&mut conn, &new_session("s1", "b1", "2026-11-10T10:00:00Z"))
            .expect("start s1");
        session_heartbeat(&conn, "s1", 60, 1, None).expect("heartbeat");

        session_start(&mut conn, &new_session("s2", "b2", "2026-11-10T11:00:00Z"))
            .expect("start s2");

        let first = session_by_id(&conn, "s1").expect("read").expect("row");
        assert_eq!(first.ended_at.as_deref(), Some("2026-11-10T11:00:00Z"));
        assert_eq!(first.duration_seconds, 60, "last heartbeat is kept");
        let open: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM reading_sessions WHERE ended_at IS NULL",
                [],
                |row| row.get(0),
            )
            .expect("open count");
        assert_eq!(open, 1);
    }

    #[test]
    fn heartbeat_and_finish_reject_unknown_or_closed_sessions() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        assert!(matches!(
            session_start(&mut conn, &new_session("s1", "ghost", T)),
            Err(StoreError::NotFound(_))
        ));

        session_start(&mut conn, &new_session("s1", "b1", T)).expect("start");
        session_finish(&conn, "s1", T, 10, 1, None).expect("finish");
        assert!(matches!(
            session_heartbeat(&conn, "s1", 20, 2, None),
            Err(StoreError::NotFound(_))
        ));
        assert!(matches!(
            session_heartbeat(&conn, "ghost", 20, 2, None),
            Err(StoreError::NotFound(_))
        ));
        assert!(matches!(
            session_finish(&conn, "ghost", T, 20, 2, None),
            Err(StoreError::NotFound(_))
        ));
        assert!(matches!(
            session_heartbeat(&conn, "s1", -1, 0, None),
            Err(StoreError::Conflict(_))
        ));
    }

    #[test]
    fn summary_groups_by_day_and_filters_the_range() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        for (id, started, duration, pages) in [
            ("s1", "2026-11-08T09:00:00Z", 60, 2),
            ("s2", "2026-11-09T09:00:00Z", 120, 3),
            ("s3", "2026-11-09T18:00:00Z", 30, 1),
            ("s4", "2026-11-11T09:00:00Z", 999, 9),
        ] {
            session_start(&mut conn, &new_session(id, "b1", started)).expect("start");
            session_heartbeat(&conn, id, duration, pages, None).expect("heartbeat");
        }
        // The session of an `opened` book is recorded but does not enter the statistics summary.
        seed_book(&conn, "b2");
        conn.execute("UPDATE books SET origin = 'opened' WHERE id = 'b2'", [])
            .expect("mark opened");
        session_start(&mut conn, &new_session("s5", "b2", "2026-11-09T12:00:00Z"))
            .expect("start opened");
        session_heartbeat(&conn, "s5", 999, 9, None).expect("heartbeat opened");

        let rows = sessions_summary(&conn, "2026-11-09", "2026-11-10", 0).expect("summary");
        assert_eq!(rows.len(), 1);
        assert_eq!(
            rows[0],
            DailyReading {
                day: "2026-11-09".to_owned(),
                total_seconds: 150,
                total_pages: 4,
                sessions: 2,
            }
        );
        assert!(
            sessions_summary(&conn, "2026-11-10", "2026-11-09", 0)
                .expect("reversed range")
                .is_empty()
        );
        assert!(matches!(
            sessions_summary(&conn, "09.11.2026", "2026-11-10", 0),
            Err(StoreError::Conflict(_))
        ));
    }

    #[test]
    fn a_late_utc_reading_counts_for_the_next_local_day_with_the_client_offset() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        session_start(&mut conn, &new_session("s1", "b1", "2026-11-10T23:30:00Z")).expect("start");
        session_heartbeat(&conn, "s1", 120, 3, None).expect("heartbeat");

        let rows = sessions_summary(&conn, "2026-11-11", "2026-11-11", 180).expect("summary");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].day, "2026-11-11");
        assert_eq!(rows[0].total_seconds, 120);
        assert!(
            sessions_summary(&conn, "2026-11-10", "2026-11-10", 180)
                .expect("previous local day")
                .is_empty(),
            "UTC 23:30 +180 dk ile ertesi yerel güne düşer"
        );
    }

    #[test]
    fn zero_offset_keeps_the_previous_utc_reading_day() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        session_start(&mut conn, &new_session("s1", "b1", "2026-11-10T23:30:00Z")).expect("start");
        session_heartbeat(&conn, "s1", 120, 3, None).expect("heartbeat");

        let rows = sessions_summary(&conn, "2026-11-10", "2026-11-10", 0).expect("summary");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].day, "2026-11-10", "ofset 0'da eski UTC günü");
        assert!(
            sessions_summary(&conn, "2026-11-11", "2026-11-11", 0)
                .expect("next day")
                .is_empty()
        );
    }

    #[test]
    fn a_month_boundary_reading_lands_in_the_local_month() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        // UTC 2026-10-31 23:30 is local 2026-11-01 02:30 at UTC+03:00.
        session_start(&mut conn, &new_session("s1", "b1", "2026-10-31T23:30:00Z")).expect("start");
        session_heartbeat(&conn, "s1", 300, 5, None).expect("heartbeat");

        let november = sessions_summary(&conn, "2026-11-01", "2026-11-30", 180).expect("november");
        assert_eq!(november.len(), 1);
        assert_eq!(november[0].day, "2026-11-01");
        assert_eq!(november[0].total_seconds, 300);
        assert!(
            sessions_summary(&conn, "2026-10-01", "2026-10-31", 180)
                .expect("october")
                .is_empty(),
            "ay sınırı (31→1) yerel aya göre doğru"
        );
    }

    #[test]
    fn stats_summary_and_notebook_journal_share_the_exact_local_day_boundary() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        // UTC+3 (+180 min):
        // - 2026-11-10T20:30:00Z = local 2026-11-10 23:30 -> 2026-11-10
        // - 2026-11-10T21:30:00Z = local 2026-11-11 00:30 -> 2026-11-11
        session_start(&mut conn, &new_session("s1", "b1", "2026-11-10T20:30:00Z")).expect("s1");
        session_heartbeat(&conn, "s1", 600, 5, None).expect("hb1");
        session_start(&mut conn, &new_session("s2", "b1", "2026-11-10T21:30:00Z")).expect("s2");
        session_heartbeat(&conn, "s2", 900, 8, None).expect("hb2");

        let stats = sessions_summary(&conn, "2026-11-09", "2026-11-12", 180).expect("stats");
        let journal = crate::digest::journal(&conn, 180, 30).expect("journal");

        let stats_days: Vec<&str> = stats.iter().map(|r| r.day.as_str()).collect();
        let mut journal_days: Vec<&str> = journal.iter().map(|d| d.day.as_str()).collect();
        journal_days.reverse();
        assert_eq!(stats_days, vec!["2026-11-10", "2026-11-11"]);
        assert_eq!(
            stats_days, journal_days,
            "İstatistik ve Defter günlüğü gece yarısı okumalarında aynı yerel güne düşer"
        );
        assert_eq!(stats[0].total_seconds, 600);
        assert_eq!(stats[1].total_seconds, 900);
        assert!(matches!(
            sessions_summary(&conn, "2026-11-09", "2026-11-12", 5000),
            Err(StoreError::Conflict(_))
        ));
    }

    #[test]
    fn sessions_survive_soft_remove_and_restore_and_cascade_on_hard_delete() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        session_start(&mut conn, &new_session("s1", "b1", T)).expect("start");
        session_heartbeat(&conn, "s1", 60, 2, None).expect("heartbeat");

        crate::books::remove(&conn, "b1").expect("soft remove");
        let sessions: i64 = conn
            .query_row("SELECT COUNT(*) FROM reading_sessions", [], |row| {
                row.get(0)
            })
            .expect("count after remove");
        assert_eq!(sessions, 1, "soft remove never deletes reading sessions");

        crate::books::restore(&conn, "b1").expect("restore");
        assert_eq!(
            sessions_summary(&conn, "2026-11-10", "2026-11-10", 0)
                .expect("summary")
                .len(),
            1,
            "the session is visible again after restore"
        );

        conn.execute("DELETE FROM books WHERE id = 'b1'", [])
            .expect("hard delete a book without v2 children");
        let sessions: i64 = conn
            .query_row("SELECT COUNT(*) FROM reading_sessions", [], |row| {
                row.get(0)
            })
            .expect("count after hard delete");
        assert_eq!(sessions, 0, "reading_sessions cascades on hard delete");
    }

    #[test]
    fn book_totals_sums_per_book_and_hides_removed_and_opened_books() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        seed_book(&conn, "b2");
        seed_book(&conn, "b3");
        conn.execute("UPDATE books SET origin = 'opened' WHERE id = 'b3'", [])
            .expect("mark opened");

        for (id, book, started, duration, pages) in [
            ("s1", "b1", "2026-11-09T09:00:00Z", 60, 2),
            ("s2", "b1", "2026-11-10T09:00:00Z", 90, 3),
            ("s3", "b2", "2026-11-10T09:00:00Z", 300, 4),
            ("s4", "b3", "2026-11-10T09:00:00Z", 999, 9),
        ] {
            session_start(&mut conn, &new_session(id, book, started)).expect("start");
            session_heartbeat(&conn, id, duration, pages, None).expect("heartbeat");
        }

        let totals = book_totals(&conn).expect("totals");
        assert_eq!(
            totals
                .iter()
                .map(|t| (t.book_id.as_str(), t.total_seconds, t.sessions))
                .collect::<Vec<_>>(),
            [("b2", 300, 1), ("b1", 150, 2)],
            "opened book b3 is excluded from statistics"
        );
        assert_eq!(totals[1].total_pages, 5);
        assert_eq!(totals[1].last_started_at, "2026-11-10T09:00:00Z");
    }
}
