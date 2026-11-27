//! Reading session commands: start,
//! heartbeat, finish; daily summary and per-book totals.
//!
//! They are thin wrappers: the session lifecycle (closing an open session, duration and
//! page only increasing, `opened`/removed books staying out of statistics)
//! lives in `booksmith-store::sessions`. Id/extreme-value validation
//! is done here, and the id (UUIDv7) and clock are produced. Error codes:
//! `invalid-argument`, `invalid-locator`, `not-found`, `internal`.
//!
//! Close safety: the frontend calls `session_finish` in the pre-close flush
//! (`bs://flush-before-close`); even if the call never arrives, the last heartbeat values
//! remain (at most one heartbeat interval is lost).

use std::sync::Arc;

use booksmith_core::ipc::{BookTotalSummary, DailyReadingSummary, IpcError, ReadingSessionSummary};
use booksmith_store::StoreError;
use booksmith_store::sessions::{
    self as store, NewSession, ReadingSession, session_finish as finish_session,
    session_heartbeat as heartbeat_session, session_start as start_session,
};
use rusqlite::Connection;
use tauri::State;
use uuid::Uuid;

use crate::library::{AppState, make_ipc_error, valid_book_id, with_db};
use crate::reader::validate_locator_json;

/// The longest duration accepted for a session: 7 days (seconds). Rejects absurd values
/// (e.g. `i64::MAX`); a real session is far below this.
pub const MAX_SESSION_SECONDS: i64 = 7 * 24 * 3600;

/// The most pages accepted in a session (the same order of magnitude as the PDF upper bound).
pub const MAX_SESSION_PAGES: i64 = 1_000_000;

fn invalid(message: &str) -> IpcError {
    make_ipc_error("invalid-argument", message)
}

fn session_error(error: StoreError) -> IpcError {
    match error {
        StoreError::NotFound(_) => make_ipc_error("not-found", "The session is not available."),
        StoreError::Conflict(_) => invalid("The session values are not valid."),
        _ => make_ipc_error("internal", "The library is unavailable."),
    }
}

fn to_summary(session: &ReadingSession) -> ReadingSessionSummary {
    ReadingSessionSummary {
        id: session.id.clone(),
        book_id: session.book_id.clone(),
        started_at: session.started_at.clone(),
        ended_at: session.ended_at.clone(),
        duration_seconds: session.duration_seconds,
        pages_read: session.pages_read,
    }
}

fn require_id(id: &str, what: &str) -> Result<(), IpcError> {
    if valid_book_id(id) {
        Ok(())
    } else {
        Err(invalid(&format!("The {what} id is not valid.")))
    }
}

/// Shared validation of heartbeat/finish values (negative and absurd upper bound,
/// the locator if present).
fn validate_counts(
    duration_seconds: i64,
    pages_read: i64,
    end_locator_json: Option<&str>,
) -> Result<(), IpcError> {
    if !(0..=MAX_SESSION_SECONDS).contains(&duration_seconds) {
        return Err(invalid("The session duration is not valid."));
    }
    if !(0..=MAX_SESSION_PAGES).contains(&pages_read) {
        return Err(invalid("The pages read are not valid."));
    }
    if let Some(json) = end_locator_json {
        validate_locator_json(json)?;
    }
    Ok(())
}

/// The pure core of `session_start`: open session(s) are closed, a new one is opened.
pub fn session_start_in(
    conn: &mut Connection,
    book_id: &str,
) -> Result<ReadingSessionSummary, IpcError> {
    require_id(book_id, "book")?;
    let session = start_session(
        conn,
        &NewSession {
            id: Uuid::now_v7().to_string(),
            book_id: book_id.to_owned(),
            started_at: booksmith_import::utc_now_rfc3339(),
        },
    )
    .map_err(|error| match error {
        StoreError::NotFound(_) => make_ipc_error("not-found", "The book is not in the library."),
        other => session_error(other),
    })?;
    Ok(to_summary(&session))
}

/// The pure core of `session_heartbeat`: duration and page only increase.
pub fn session_heartbeat_in(
    conn: &Connection,
    session_id: &str,
    duration_seconds: i64,
    pages_read: i64,
    end_locator_json: Option<&str>,
) -> Result<(), IpcError> {
    require_id(session_id, "session")?;
    validate_counts(duration_seconds, pages_read, end_locator_json)?;
    heartbeat_session(
        conn,
        session_id,
        duration_seconds,
        pages_read,
        end_locator_json,
    )
    .map_err(session_error)
}

/// The pure core of `session_finish`: the close stamp is now; a repeated call does not roll values back.
pub fn session_finish_in(
    conn: &Connection,
    session_id: &str,
    duration_seconds: i64,
    pages_read: i64,
    end_locator_json: Option<&str>,
) -> Result<(), IpcError> {
    require_id(session_id, "session")?;
    validate_counts(duration_seconds, pages_read, end_locator_json)?;
    finish_session(
        conn,
        session_id,
        &booksmith_import::utc_now_rfc3339(),
        duration_seconds,
        pages_read,
        end_locator_json,
    )
    .map_err(session_error)
}

/// The pure core of `sessions_summary`: `from_day`-`to_day` (inclusive, `YYYY-MM-DD`) and
/// the client's UTC offset in minutes (`local = UTC + offset`).
pub fn sessions_summary_in(
    conn: &Connection,
    from_day: &str,
    to_day: &str,
    utc_offset_minutes: i32,
) -> Result<Vec<DailyReadingSummary>, IpcError> {
    let rows = store::sessions_summary(conn, from_day, to_day, utc_offset_minutes)
        .map_err(session_error)?;
    Ok(rows
        .into_iter()
        .map(|row| DailyReadingSummary {
            day: row.day,
            total_seconds: row.total_seconds,
            total_pages: row.total_pages,
            sessions: row.sessions,
        })
        .collect())
}

/// The pure core of `book_totals`.
pub fn book_totals_in(conn: &Connection) -> Result<Vec<BookTotalSummary>, IpcError> {
    let rows = store::book_totals(conn).map_err(session_error)?;
    Ok(rows
        .into_iter()
        .map(|row| BookTotalSummary {
            book_id: row.book_id,
            total_seconds: row.total_seconds,
            total_pages: row.total_pages,
            sessions: row.sessions,
            last_started_at: row.last_started_at,
        })
        .collect())
}

// ------------------------------------------------------------------ Tauri commands

/// Opens a new reading session (an open session, if any, is closed first).
#[tauri::command]
pub async fn session_start(
    state: State<'_, AppState>,
    book_id: String,
) -> Result<ReadingSessionSummary, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        session_start_in(conn, &book_id)
    })
    .await
}

/// Refreshes the open session's duration/page count (about once every 60 s).
#[tauri::command]
pub async fn session_heartbeat(
    state: State<'_, AppState>,
    session_id: String,
    duration_seconds: i64,
    pages_read: i64,
    end_locator_json: Option<String>,
) -> Result<(), IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        session_heartbeat_in(
            conn,
            &session_id,
            duration_seconds,
            pages_read,
            end_locator_json.as_deref(),
        )
    })
    .await
}

/// Closes the session (also called in the pre-close flush).
#[tauri::command]
pub async fn session_finish(
    state: State<'_, AppState>,
    session_id: String,
    duration_seconds: i64,
    pages_read: i64,
    end_locator_json: Option<String>,
) -> Result<(), IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        session_finish_in(
            conn,
            &session_id,
            duration_seconds,
            pages_read,
            end_locator_json.as_deref(),
        )
    })
    .await
}

/// Total duration and pages per day (excluding `opened` and removed books).
#[tauri::command]
pub async fn sessions_summary(
    state: State<'_, AppState>,
    from_day: String,
    to_day: String,
    utc_offset_minutes: i32,
) -> Result<Vec<DailyReadingSummary>, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        sessions_summary_in(conn, &from_day, &to_day, utc_offset_minutes)
    })
    .await
}

/// Total duration per book (descending by duration).
#[tauri::command]
pub async fn book_totals(state: State<'_, AppState>) -> Result<Vec<BookTotalSummary>, IpcError> {
    with_db(Arc::clone(&state.db), |conn| book_totals_in(conn)).await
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
        let mut conn = booksmith_store::open(&dir.path().join("booksmith.db")).expect("open");
        booksmith_store::migrate(&mut conn, None).expect("migrate");
        Fixture { _dir: dir, conn }
    }

    fn seed_book(conn: &Connection, id: &str, origin: &str) {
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
                origin: origin.to_owned(),
                added_at: "2026-11-10T09:00:00Z".to_owned(),
                updated_at: "2026-11-10T09:00:00Z".to_owned(),
            },
        )
        .expect("seed book");
    }

    fn code<T: std::fmt::Debug>(result: Result<T, IpcError>) -> String {
        result.expect_err("expected an error").code
    }

    const LOCATOR: &str = r#"{"v":1,"type":"pdf","page":12}"#;

    #[test]
    fn start_heartbeat_finish_and_summary_round_trip() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1", "library");

        let session = session_start_in(&mut fixture.conn, "b1").expect("start");
        assert_eq!(session.book_id, "b1");
        assert_eq!(session.ended_at, None);
        assert_eq!(session.duration_seconds, 0);

        session_heartbeat_in(&fixture.conn, &session.id, 60, 2, Some(LOCATOR)).expect("beat");
        // A late small heartbeat does not roll data back (monotonic).
        session_heartbeat_in(&fixture.conn, &session.id, 30, 1, None).expect("late beat");
        session_finish_in(&fixture.conn, &session.id, 125, 5, Some(LOCATOR)).expect("finish");
        // A repeated call does not lower the value.
        session_finish_in(&fixture.conn, &session.id, 10, 0, None).expect("finish again");

        let today = &session.started_at[..10];
        let days = sessions_summary_in(&fixture.conn, today, today, 0).expect("summary");
        assert_eq!(days.len(), 1);
        assert_eq!(days[0].day, today);
        assert_eq!(days[0].total_seconds, 125);
        assert_eq!(days[0].total_pages, 5);
        assert_eq!(days[0].sessions, 1);

        let totals = book_totals_in(&fixture.conn).expect("totals");
        assert_eq!(totals.len(), 1);
        assert_eq!(totals[0].book_id, "b1");
        assert_eq!(totals[0].total_seconds, 125);

        // A heartbeat can no longer be written to a finished session.
        assert_eq!(
            code(session_heartbeat_in(
                &fixture.conn,
                &session.id,
                200,
                6,
                None
            )),
            "not-found"
        );
    }

    #[test]
    fn a_new_session_closes_the_previous_one_and_unknown_books_are_refused() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1", "library");
        let first = session_start_in(&mut fixture.conn, "b1").expect("first");
        session_heartbeat_in(&fixture.conn, &first.id, 40, 1, None).expect("beat");
        let second = session_start_in(&mut fixture.conn, "b1").expect("second");
        assert_ne!(first.id, second.id);
        assert_eq!(
            code(session_heartbeat_in(&fixture.conn, &first.id, 50, 1, None)),
            "not-found",
            "önceki oturum kapandı"
        );
        session_heartbeat_in(&fixture.conn, &second.id, 10, 0, None).expect("second beat");

        assert_eq!(
            code(session_start_in(&mut fixture.conn, "ghost")),
            "not-found"
        );
        assert_eq!(
            code(session_start_in(&mut fixture.conn, "BAD ID")),
            "invalid-argument"
        );
    }

    #[test]
    fn counts_ids_and_locators_are_validated_before_any_write() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1", "library");
        let session = session_start_in(&mut fixture.conn, "b1").expect("start");

        for (duration, pages) in [
            (-1, 0),
            (0, -1),
            (MAX_SESSION_SECONDS + 1, 0),
            (0, MAX_SESSION_PAGES + 1),
        ] {
            assert_eq!(
                code(session_heartbeat_in(
                    &fixture.conn,
                    &session.id,
                    duration,
                    pages,
                    None
                )),
                "invalid-argument",
                "{duration}/{pages}"
            );
        }
        assert_eq!(
            code(session_heartbeat_in(
                &fixture.conn,
                &session.id,
                1,
                1,
                Some(r#"{"v":1,"type":"pdf","page":0}"#)
            )),
            "invalid-locator"
        );
        assert_eq!(
            code(session_finish_in(&fixture.conn, "BAD ID", 1, 1, None)),
            "invalid-argument"
        );
        assert_eq!(
            code(session_finish_in(&fixture.conn, "ghost", 1, 1, None)),
            "not-found"
        );
        // No rejected call changed the duration.
        let totals = book_totals_in(&fixture.conn).expect("totals");
        assert_eq!(totals[0].total_seconds, 0);
    }

    #[test]
    fn summary_rejects_bad_days_and_hides_opened_books() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1", "library");
        seed_book(&fixture.conn, "b2", "opened");
        for id in ["b1", "b2"] {
            let session = session_start_in(&mut fixture.conn, id).expect("start");
            session_finish_in(&fixture.conn, &session.id, 60, 1, None).expect("finish");
        }
        let today_start = session_start_in(&mut fixture.conn, "b1").expect("start");
        let today = today_start.started_at[..10].to_owned();

        let days = sessions_summary_in(&fixture.conn, &today, &today, 0).expect("summary");
        assert_eq!(days[0].sessions, 2, "yalnız library kitabının iki oturumu");
        let totals = book_totals_in(&fixture.conn).expect("totals");
        assert_eq!(totals.len(), 1);
        assert_eq!(totals[0].book_id, "b1");

        assert_eq!(
            code(sessions_summary_in(
                &fixture.conn,
                "2026-1-1",
                "2026-12-31",
                0
            )),
            "invalid-argument"
        );
        assert!(
            sessions_summary_in(&fixture.conn, "2026-12-31", "2026-01-01", 0)
                .expect("inverted range")
                .is_empty()
        );
    }
}
