//! Workshop (world layer) state: the day's greeting, the returning
//! quote and the "Forged" shelf.
//!
//! The business rules (greeting, quote selection, calendar) are pure in `booksmith_core::workshop`; here there is only
//! the gathering of facts via SQL and `settings` persistence. There is no new table. The
//! title ladder and item unlocks were removed; the old
//! `workshop.rank_peak`, `workshop.unlocked`, `workshop.seen` keys are NOT READ and NOT WRITTEN
//! (there is no data-deleting migration; old rows stay harmless). Remaining settings: `workshop.greeted_on`
//! (the day's greeting) and `workshop.enabled` (the user switch, ON if absent; while off nothing is
//! read and nothing is written).
//!
//! Writes go only to `settings` and in a SINGLE transaction; the user's note is not touched.

use booksmith_core::ipc::{ForgedBook, WorkshopQuote, WorkshopRequest, WorkshopState};
use booksmith_core::workshop::{
    QUOTE_MIN_AGE_DAYS, date_minus_days, days_between, greeting_for, is_valid_local_date,
    pick_quote_index, quote_span, valid_hour,
};
use rusqlite::{Connection, OptionalExtension, params};

use crate::StoreError;
use crate::settings::{setting_get, setting_set};

/// User switch (Settings > Appearance > Workshop life). ON if absent.
pub const KEY_ENABLED: &str = "workshop.enabled";
/// Last LOCAL day the greeting was given (`YYYY-MM-DD`).
pub const KEY_GREETED_ON: &str = "workshop.greeted_on";

/// At most this many books return on the "Forged" shelf (most recently finished first).
pub const FORGED_LIMIT: u32 = 60;

/// Library book = `origin='library'` and not removed (the same filter as `book_totals`).
const LIVE_BOOK: &str = "b.origin = 'library' AND b.status <> 'removed'";

/// SQLite `date(x, ?)` modifier: the client's UTC offset in minutes. The value is ALWAYS
/// bound as a parameter; the offset is never added to the SQL text.
fn offset_modifier(utc_offset_minutes: i32) -> String {
    format!("{utc_offset_minutes:+} minutes")
}

/// `workshop.enabled`: ON if absent or corrupt.
pub fn workshop_enabled(conn: &Connection) -> Result<bool, StoreError> {
    Ok(setting_get(conn, KEY_ENABLED)?
        .and_then(|row| serde_json::from_str::<bool>(&row.value_json).ok())
        .unwrap_or(true))
}

/// A quote candidate (the user's text is carried UNCHANGED).
struct QuoteRow {
    annotation_id: String,
    book_id: String,
    book_title: String,
    book_author: Option<String>,
    quote: String,
    note: Option<String>,
    locator_json: String,
    /// The LOCAL day the quote was created (`YYYY-MM-DD`), using the client's UTC offset.
    local_day: String,
}

/// Items written at least [`QUOTE_MIN_AGE_DAYS`] days ago, not deleted, with the quote text non-empty;
/// in `id` order (so the order is stable within the same set). The age is also
/// computed against the same LOCAL day as the reading days: `date(a.created_at, ?2)`.
fn quote_candidates(
    conn: &Connection,
    newest_day: &str,
    utc_offset_minutes: i32,
) -> Result<Vec<QuoteRow>, StoreError> {
    let mut stmt = conn.prepare(&format!(
        "SELECT a.id, a.book_id, b.title, b.author, a.quote, a.note, a.locator_json,
                date(a.created_at, ?2) AS local_day
           FROM annotations a JOIN books b ON b.id = a.book_id
          WHERE {LIVE_BOOK} AND a.deleted_at IS NULL
            AND a.kind IN ('highlight', 'page_note')
            AND a.quote IS NOT NULL AND trim(a.quote) <> ''
            AND date(a.created_at, ?2) <= ?1
          ORDER BY a.id"
    ))?;
    let rows = stmt
        .query_map(
            params![newest_day, offset_modifier(utc_offset_minutes)],
            |row| {
                Ok(QuoteRow {
                    annotation_id: row.get(0)?,
                    book_id: row.get(1)?,
                    book_title: row.get(2)?,
                    book_author: row.get(3)?,
                    quote: row.get(4)?,
                    note: row.get(5)?,
                    locator_json: row.get(6)?,
                    local_day: row.get(7)?,
                })
            },
        )?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

fn page_of(locator_json: &str) -> Option<u32> {
    let value: serde_json::Value = serde_json::from_str(locator_json).ok()?;
    let page = value.get("page")?.as_u64()?;
    u32::try_from(page).ok().filter(|page| *page >= 1)
}

fn todays_quote(
    conn: &Connection,
    local_date: &str,
    utc_offset_minutes: i32,
) -> Result<Option<WorkshopQuote>, StoreError> {
    let Some(newest_day) = date_minus_days(local_date, QUOTE_MIN_AGE_DAYS) else {
        return Ok(None);
    };
    let mut rows = quote_candidates(conn, &newest_day, utc_offset_minutes)?;
    let Some(index) = pick_quote_index(local_date, rows.len()) else {
        return Ok(None);
    };
    let row = rows.swap_remove(index);
    let age = days_between(&row.local_day, local_date).unwrap_or(0);
    let note = row.note.filter(|note| !note.trim().is_empty());
    Ok(Some(WorkshopQuote {
        page: page_of(&row.locator_json),
        span: quote_span(age).to_owned(),
        annotation_id: row.annotation_id,
        book_id: row.book_id,
        book_title: row.book_title,
        book_author: row.book_author,
        quote: row.quote,
        note,
    }))
}

fn forged_books(conn: &Connection) -> Result<Vec<ForgedBook>, StoreError> {
    let mut stmt = conn.prepare(&format!(
        "SELECT b.id, b.title, b.author, b.format
           FROM reading_progress p JOIN books b ON b.id = p.book_id
          WHERE {LIVE_BOOK} AND p.percent >= 1
          ORDER BY p.updated_at DESC, b.id
          LIMIT {FORGED_LIMIT}"
    ))?;
    let rows = stmt
        .query_map([], |row| {
            Ok(ForgedBook {
                id: row.get(0)?,
                title: row.get(1)?,
                author: row.get(2)?,
                format: row.get(3)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

fn disabled_state(first_open_today: bool) -> WorkshopState {
    WorkshopState {
        enabled: false,
        greeting: "welcome".to_owned(),
        first_open_today,
        quote: None,
        forged: Vec::new(),
    }
}

/// Computes the workshop state. While off (`workshop.enabled=false`) nothing is read and nothing
/// is written. While on: `workshop.greeted_on` is written with the explicit `mark_greeted` flag. All in a single
/// transaction. The returned "first open of the day" info is computed from the state BEFORE THE WRITE: the
/// "welcome" greeting appears once while the client draws the screen and is gone on the next call.
pub fn workshop_state(
    conn: &mut Connection,
    request: &WorkshopRequest,
    now: &str,
) -> Result<WorkshopState, StoreError> {
    if !is_valid_local_date(&request.local_date) || !valid_hour(request.hour) {
        return Err(StoreError::Conflict(
            "local date or hour is not valid".to_owned(),
        ));
    }
    let hour = u8::try_from(request.hour).unwrap_or(0);
    let tx = conn.transaction()?;

    let greeted_on: Option<String> = setting_get(&tx, KEY_GREETED_ON)?
        .and_then(|row| serde_json::from_str::<String>(&row.value_json).ok());
    let first_open_today = greeted_on.as_deref() != Some(request.local_date.as_str());

    if !workshop_enabled(&tx)? {
        tx.commit()?;
        return Ok(disabled_state(first_open_today));
    }

    if request.mark_greeted && first_open_today {
        let json = serde_json::to_string(&request.local_date)
            .map_err(|e| StoreError::Conflict(e.to_string()))?;
        setting_set(&tx, KEY_GREETED_ON, &json, now)?;
    }

    let state = WorkshopState {
        enabled: true,
        greeting: greeting_for(hour, first_open_today).id().to_owned(),
        first_open_today,
        quote: todays_quote(&tx, &request.local_date, request.utc_offset_minutes)?,
        forged: forged_books(&tx)?,
    };
    tx.commit()?;
    Ok(state)
}

/// Whether a known setting key exists (for tests and diagnostics).
pub fn has_setting(conn: &Connection, key: &str) -> Result<bool, StoreError> {
    Ok(conn
        .query_row(
            "SELECT 1 FROM settings WHERE key = ?1",
            params![key],
            |_| Ok(()),
        )
        .optional()?
        .is_some())
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: &str = "2026-11-12T10:00:00Z";

    fn test_db() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().expect("temp dir");
        let mut conn = crate::open(&dir.path().join("booksmith.db")).expect("open");
        crate::migrate(&mut conn, None).expect("migrate");
        (dir, conn)
    }

    fn seed_book(conn: &Connection, id: &str) {
        conn.execute(
            "INSERT INTO books (
                id, file_path, path_key, file_name, format, file_size, quick_hash,
                title, sort_title, author, added_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, 'pdf', 1024, ?5, ?6, ?7, 'Ada Writer', ?8, ?8)",
            params![
                id,
                format!("C:/books/{id}.pdf"),
                format!("c:/books/{id}.pdf"),
                format!("{id}.pdf"),
                format!("quick-{id}"),
                format!("Book {id}"),
                format!("book {id}"),
                "2026-01-01T10:00:00Z",
            ],
        )
        .expect("seed book");
    }

    fn finish_book(conn: &Connection, id: &str) {
        conn.execute(
            "INSERT OR REPLACE INTO reading_progress
               (book_id, locator_json, anchored_hash, percent, updated_at)
             VALUES (?1, '{\"v\":1,\"type\":\"pdf\",\"page\":9}', 'h', 1.0, ?2)",
            params![id, NOW],
        )
        .expect("progress");
    }

    fn annotate(
        conn: &Connection,
        id: &str,
        book: &str,
        kind: &str,
        quote: Option<&str>,
        created: &str,
    ) {
        conn.execute(
            "INSERT INTO annotations
               (id, book_id, kind, locator_json, anchored_hash, quote, note, color, created_at, updated_at)
             VALUES (?1, ?2, ?3, '{\"v\":1,\"type\":\"pdf\",\"page\":12}', 'h', ?4, NULL, 'yellow', ?5, ?5)",
            params![id, book, kind, quote, created],
        )
        .expect("annotation");
    }

    fn request(date: &str, hour: i64) -> WorkshopRequest {
        request_at(date, hour, 0)
    }

    fn request_at(date: &str, hour: i64, utc_offset_minutes: i32) -> WorkshopRequest {
        WorkshopRequest {
            local_date: date.to_owned(),
            hour,
            utc_offset_minutes,
            mark_greeted: false,
        }
    }

    #[test]
    fn an_empty_workshop_has_no_quote_or_forged_books_and_greets_welcome() {
        let (_dir, mut conn) = test_db();
        let state = workshop_state(&mut conn, &request("2026-11-12", 20), NOW).expect("state");
        assert!(state.enabled);
        assert!(state.quote.is_none());
        assert!(state.forged.is_empty());
        assert_eq!(state.greeting, "welcome");
        assert!(state.first_open_today);
    }

    #[test]
    fn bad_dates_and_hours_are_refused_and_nothing_is_written() {
        let (_dir, mut conn) = test_db();
        for (date, hour) in [
            ("2026-13-40", 3),
            ("tomorrow", 3),
            ("2026-11-12", 24),
            ("2026-11-12", -1),
        ] {
            let result = workshop_state(&mut conn, &request(date, hour), NOW);
            assert!(
                matches!(result, Err(StoreError::Conflict(_))),
                "{date} {hour}"
            );
        }
        assert!(!has_setting(&conn, KEY_GREETED_ON).expect("check"));
    }

    #[test]
    fn the_greeting_is_welcome_once_a_day_then_follows_the_hour() {
        let (_dir, mut conn) = test_db();
        let mut greet = request("2026-11-12", 19);
        greet.mark_greeted = true;
        let first = workshop_state(&mut conn, &greet, NOW).expect("first");
        assert_eq!(first.greeting, "welcome");
        assert!(first.first_open_today);

        let second = workshop_state(&mut conn, &request("2026-11-12", 19), NOW).expect("second");
        assert_eq!(second.greeting, "evening");
        assert!(!second.first_open_today);

        let next_day = workshop_state(&mut conn, &request("2026-11-13", 7), NOW).expect("next day");
        assert_eq!(next_day.greeting, "welcome", "yeni gün yeniden hoş geldin");
        assert!(next_day.first_open_today);
    }

    #[test]
    fn a_read_only_call_does_not_mark_the_day_as_greeted() {
        let (_dir, mut conn) = test_db();
        workshop_state(&mut conn, &request("2026-11-12", 19), NOW).expect("read");
        assert!(!has_setting(&conn, KEY_GREETED_ON).expect("check"));
        let again = workshop_state(&mut conn, &request("2026-11-12", 19), NOW).expect("again");
        assert!(
            again.first_open_today,
            "salt okuma günü tüketmez (plaket kapatılana dek durur)"
        );
    }

    #[test]
    fn the_quote_never_comes_from_the_last_seven_days_and_is_stable_within_a_day() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        // 6 days ago and today: not a candidate.
        annotate(
            &conn,
            "a-recent",
            "b1",
            "highlight",
            Some("Too fresh"),
            "2026-11-06T09:00:00Z",
        );
        annotate(
            &conn,
            "a-today",
            "b1",
            "highlight",
            Some("Today"),
            "2026-11-12T08:00:00Z",
        );
        assert!(
            workshop_state(&mut conn, &request("2026-11-12", 9), NOW)
                .expect("state")
                .quote
                .is_none(),
            "yedi günden yeni alıntı çıkmaz"
        );
        // Exactly 7 days ago becomes a candidate.
        annotate(
            &conn,
            "a-week",
            "b1",
            "highlight",
            Some("A week old"),
            "2026-11-05T09:00:00Z",
        );
        let quote = workshop_state(&mut conn, &request("2026-11-12", 9), NOW)
            .expect("state")
            .quote
            .expect("quote");
        assert_eq!(quote.annotation_id, "a-week");
        assert_eq!(quote.quote, "A week old");
        assert_eq!(quote.page, Some(12));
        assert_eq!(quote.span, "week");
        assert_eq!(quote.book_title, "Book b1");

        // With many candidates, stable within a day, may change between days.
        for n in 0..12 {
            annotate(
                &conn,
                &format!("a-old-{n:02}"),
                "b1",
                "highlight",
                Some(&format!("Old line {n}")),
                "2026-09-01T09:00:00Z",
            );
        }
        let pick = |conn: &mut Connection, date: &str, hour: i64| {
            workshop_state(conn, &request(date, hour), NOW)
                .expect("state")
                .quote
                .expect("quote")
                .annotation_id
        };
        let morning = pick(&mut conn, "2026-11-12", 7);
        assert_eq!(
            morning,
            pick(&mut conn, "2026-11-12", 23),
            "aynı gün aynı alıntı"
        );
        let across: std::collections::BTreeSet<String> = (13..=28)
            .map(|day| pick(&mut conn, &format!("2026-11-{day}"), 12))
            .collect();
        assert!(across.len() > 1, "farklı günler farklı alıntılar seçer");
    }

    #[test]
    fn deleted_empty_bookmark_and_removed_book_annotations_are_never_quoted() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        seed_book(&conn, "b2");
        annotate(
            &conn,
            "a-del",
            "b1",
            "highlight",
            Some("Deleted"),
            "2026-08-01T09:00:00Z",
        );
        conn.execute(
            "UPDATE annotations SET deleted_at = ?1 WHERE id = 'a-del'",
            params![NOW],
        )
        .expect("soft delete");
        annotate(
            &conn,
            "a-empty",
            "b1",
            "highlight",
            Some("   "),
            "2026-08-01T09:00:00Z",
        );
        annotate(
            &conn,
            "a-null",
            "b1",
            "highlight",
            None,
            "2026-08-01T09:00:00Z",
        );
        annotate(
            &conn,
            "a-mark",
            "b1",
            "bookmark",
            Some("Bookmark text"),
            "2026-08-01T09:00:00Z",
        );
        annotate(
            &conn,
            "a-gone",
            "b2",
            "highlight",
            Some("Removed book"),
            "2026-08-01T09:00:00Z",
        );
        conn.execute("UPDATE books SET status = 'removed' WHERE id = 'b2'", [])
            .expect("remove");
        let state = workshop_state(&mut conn, &request("2026-11-12", 9), NOW).expect("state");
        assert!(state.quote.is_none());
    }

    #[test]
    fn the_users_note_is_returned_untouched_and_blank_notes_are_dropped() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        annotate(
            &conn,
            "a1",
            "b1",
            "highlight",
            Some("Quoted"),
            "2026-08-01T09:00:00Z",
        );
        conn.execute(
            "UPDATE annotations SET note = '  Benim notum, boşluklarıyla.  ' WHERE id = 'a1'",
            [],
        )
        .expect("note");
        let quote = workshop_state(&mut conn, &request("2026-11-12", 9), NOW)
            .expect("state")
            .quote
            .expect("quote");
        assert_eq!(
            quote.note.as_deref(),
            Some("  Benim notum, boşluklarıyla.  ")
        );
        assert_eq!(quote.span, "months");
        let stored: String = conn
            .query_row("SELECT note FROM annotations WHERE id = 'a1'", [], |r| {
                r.get(0)
            })
            .expect("row");
        assert_eq!(
            stored, "  Benim notum, boşluklarıyla.  ",
            "veritabanındaki not değişmedi"
        );
    }

    #[test]
    fn disabled_workshop_returns_an_empty_state_and_writes_nothing() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        finish_book(&conn, "b1");
        annotate(
            &conn,
            "a1",
            "b1",
            "highlight",
            Some("Old"),
            "2026-08-01T09:00:00Z",
        );
        setting_set(&conn, KEY_ENABLED, "false", NOW).expect("disable");
        let mut ask = request("2026-11-12", 9);
        ask.mark_greeted = true;
        let state = workshop_state(&mut conn, &ask, NOW).expect("state");
        assert!(!state.enabled);
        assert!(state.quote.is_none() && state.forged.is_empty());
        assert!(
            !has_setting(&conn, KEY_GREETED_ON).expect("check"),
            "{KEY_GREETED_ON} yazılmamalı"
        );
        // When turned on, everything comes back (nothing was lost).
        setting_set(&conn, KEY_ENABLED, "true", NOW).expect("enable");
        let back = workshop_state(&mut conn, &request("2026-11-12", 9), NOW).expect("back");
        assert!(back.enabled);
        assert!(back.quote.is_some());
        assert_eq!(back.forged.len(), 1);
    }

    #[test]
    fn quote_age_uses_local_days_at_the_seven_day_boundary() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        // Local 2026-11-12 23:00 (UTC+03:00): 6 days 23 hours ago = local 2026-11-06 00:00.
        // The UTC day is still 2026-11-05; a UTC rule would have counted this as 7 days.
        annotate(
            &conn,
            "a-too-fresh",
            "b1",
            "highlight",
            Some("Six days and twenty-three hours"),
            "2026-11-05T21:00:00Z",
        );
        let fresh =
            workshop_state(&mut conn, &request_at("2026-11-12", 23, 180), NOW).expect("state");
        assert!(
            fresh.quote.is_none(),
            "6 gün 23 saat önceki not yerel güne göre çıkmaz"
        );
        // Exactly 7 local days ago: local 2026-11-05 01:00.
        annotate(
            &conn,
            "a-exact-week",
            "b1",
            "highlight",
            Some("Exactly seven local days"),
            "2026-11-04T22:00:00Z",
        );
        let quote = workshop_state(&mut conn, &request_at("2026-11-12", 23, 180), NOW)
            .expect("state")
            .quote
            .expect("quote");
        assert_eq!(quote.annotation_id, "a-exact-week");
        assert_eq!(quote.span, "week");
    }

    #[test]
    fn the_forged_shelf_lists_finished_books_newest_first() {
        let (_dir, mut conn) = test_db();
        for id in ["b1", "b2", "b3"] {
            seed_book(&conn, id);
        }
        finish_book(&conn, "b1");
        finish_book(&conn, "b2");
        conn.execute(
            "UPDATE reading_progress SET updated_at = '2026-11-01T00:00:00Z' WHERE book_id = 'b1'",
            [],
        )
        .expect("older");
        conn.execute(
            "INSERT INTO reading_progress (book_id, locator_json, anchored_hash, percent, updated_at)
             VALUES ('b3', '{\"v\":1,\"type\":\"pdf\",\"page\":2}', 'h', 0.4, ?1)",
            params![NOW],
        )
        .expect("partial");
        let state = workshop_state(&mut conn, &request("2026-11-12", 9), NOW).expect("state");
        let ids: Vec<&str> = state.forged.iter().map(|book| book.id.as_str()).collect();
        assert_eq!(
            ids,
            vec!["b2", "b1"],
            "yarım kitap rafta yok; en yeni bitirilen önce"
        );
    }

    #[test]
    fn old_rank_and_item_settings_are_ignored_and_left_untouched() {
        // the title/item settings are no longer read or written; no data deletion, the rows stay.
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        finish_book(&conn, "b1");
        let old = [
            ("workshop.rank_peak", "3"),
            ("workshop.unlocked", "[\"candle\",\"anvil\"]"),
            ("workshop.seen", "[\"candle\"]"),
        ];
        for (key, value) in old {
            setting_set(&conn, key, value, NOW).expect("old key");
        }
        let mut ask = request("2026-11-12", 9);
        ask.mark_greeted = true;
        let state = workshop_state(&mut conn, &ask, NOW).expect("state");
        assert_eq!(
            state.forged.len(),
            1,
            "Dövüldü rafı eski anahtarlardan bağımsız"
        );
        for (key, value) in old {
            let row = setting_get(&conn, key).expect("get").expect("row kept");
            assert_eq!(row.value_json, value, "{key} değişmedi");
            assert_eq!(row.updated_at, NOW, "{key} yeniden yazılmadı");
        }
    }
}
