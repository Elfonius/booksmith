//! Per-book preferences (`book_preferences`).
//!
//! The schema gives `reading_theme_id`, `font_scale`, `line_height`, `margins_json`,
//! `reading_mode` (`reading_theme_id` instead of `page_theme`); the `view_mode`, `zoom` and
//! `fit` columns were added for the reader (before v3 was published,
//! `MIGRATION_3`). A partial update is done with [`BookPreferencesPatch`]:
//!
//! - `None` = the field is unchanged,
//! - `Some(None)` = the field is set to `NULL`,
//! - `Some(Some(v))` = the field is set to `v`.
//!
//! If there is no row it is created with `book_id` + `updated_at`; other fields stay
//! nullable. If `margins_json` is given it must be valid JSON.

use rusqlite::{Connection, OptionalExtension, Row, params};
use serde_json::Value;

use crate::StoreError;

/// A `book_preferences` row.
#[derive(Debug, Clone, PartialEq)]
pub struct BookPreferences {
    pub book_id: String,
    pub reading_theme_id: Option<String>,
    pub font_scale: Option<f64>,
    pub line_height: Option<f64>,
    pub margins_json: Option<String>,
    pub reading_mode: Option<String>,
    /// Reader view mode (`single`, `continuous`, `spread`, ...): a short token.
    pub view_mode: Option<String>,
    /// Zoom multiplier (1.0 = 100%): positive, finite.
    pub zoom: Option<f64>,
    /// Fit mode (`width`, `page`, `actual`, ...): a short token.
    pub fit: Option<String>,
    pub updated_at: String,
}

/// Partial update; `Default` changes no field.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct BookPreferencesPatch {
    pub reading_theme_id: Option<Option<String>>,
    pub font_scale: Option<Option<f64>>,
    pub line_height: Option<Option<f64>>,
    pub margins_json: Option<Option<String>>,
    pub reading_mode: Option<Option<String>>,
    pub view_mode: Option<Option<String>>,
    pub zoom: Option<Option<f64>>,
    pub fit: Option<Option<String>>,
}

const PREF_COLUMNS: &str = "book_id, reading_theme_id, font_scale, line_height, margins_json, \
     reading_mode, view_mode, zoom, fit, updated_at";

/// Maximum length (bytes) of the `view_mode` and `fit` tokens.
pub const MAX_TOKEN_BYTES: usize = 32;

/// Upper zoom limit: rejects only absurd values (`1e300`).
pub const MAX_ZOOM: f64 = 64.0;

/// The book's preferences; `None` if there is no row (defaults are the caller's).
pub fn book_prefs_get(
    conn: &Connection,
    book_id: &str,
) -> Result<Option<BookPreferences>, StoreError> {
    let sql = format!("SELECT {PREF_COLUMNS} FROM book_preferences WHERE book_id = ?1");
    Ok(conn
        .query_row(&sql, params![book_id], row_to_prefs)
        .optional()?)
}

/// Writes preferences partially. A single transaction: the book-existence check,
/// the read, the merge and the upsert are committed together.
pub fn book_prefs_set(
    conn: &mut Connection,
    book_id: &str,
    patch: &BookPreferencesPatch,
    updated_at: &str,
) -> Result<BookPreferences, StoreError> {
    validate_patch(patch)?;
    let tx = conn.transaction()?;
    let exists: bool = tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM books WHERE id = ?1)",
        params![book_id],
        |row| row.get(0),
    )?;
    if !exists {
        return Err(StoreError::NotFound(format!("book {book_id}")));
    }
    let current = {
        let sql = format!("SELECT {PREF_COLUMNS} FROM book_preferences WHERE book_id = ?1");
        tx.query_row(&sql, params![book_id], row_to_prefs)
            .optional()?
    };
    let merged = BookPreferencesPatch::merge(book_id, current, patch, updated_at);
    tx.execute(
        "INSERT INTO book_preferences (
            book_id, reading_theme_id, font_scale, line_height, margins_json,
            reading_mode, view_mode, zoom, fit, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
         ON CONFLICT(book_id) DO UPDATE SET
            reading_theme_id = excluded.reading_theme_id,
            font_scale = excluded.font_scale,
            line_height = excluded.line_height,
            margins_json = excluded.margins_json,
            reading_mode = excluded.reading_mode,
            view_mode = excluded.view_mode,
            zoom = excluded.zoom,
            fit = excluded.fit,
            updated_at = excluded.updated_at",
        params![
            merged.book_id,
            merged.reading_theme_id,
            merged.font_scale,
            merged.line_height,
            merged.margins_json,
            merged.reading_mode,
            merged.view_mode,
            merged.zoom,
            merged.fit,
            merged.updated_at,
        ],
    )?;
    tx.commit()?;
    Ok(merged)
}

impl BookPreferencesPatch {
    fn merge(
        book_id: &str,
        current: Option<BookPreferences>,
        patch: &BookPreferencesPatch,
        updated_at: &str,
    ) -> BookPreferences {
        let current = current.unwrap_or(BookPreferences {
            book_id: book_id.to_owned(),
            reading_theme_id: None,
            font_scale: None,
            line_height: None,
            margins_json: None,
            reading_mode: None,
            view_mode: None,
            zoom: None,
            fit: None,
            updated_at: updated_at.to_owned(),
        });
        BookPreferences {
            book_id: current.book_id,
            reading_theme_id: merge_field(current.reading_theme_id, &patch.reading_theme_id),
            font_scale: merge_field(current.font_scale, &patch.font_scale),
            line_height: merge_field(current.line_height, &patch.line_height),
            margins_json: merge_field(current.margins_json, &patch.margins_json),
            reading_mode: merge_field(current.reading_mode, &patch.reading_mode),
            view_mode: merge_field(current.view_mode, &patch.view_mode),
            zoom: merge_field(current.zoom, &patch.zoom),
            fit: merge_field(current.fit, &patch.fit),
            updated_at: updated_at.to_owned(),
        }
    }
}

fn merge_field<T: Clone>(current: Option<T>, patch: &Option<Option<T>>) -> Option<T> {
    match patch {
        None => current,
        Some(value) => value.clone(),
    }
}

fn validate_patch(patch: &BookPreferencesPatch) -> Result<(), StoreError> {
    for (name, value) in [
        ("font_scale", patch.font_scale.as_ref()),
        ("line_height", patch.line_height.as_ref()),
        ("zoom", patch.zoom.as_ref()),
    ] {
        if let Some(Some(value)) = value
            && (!value.is_finite() || *value <= 0.0)
        {
            return Err(StoreError::Conflict(format!(
                "{name} must be a positive finite number"
            )));
        }
    }
    if let Some(Some(zoom)) = patch.zoom
        && zoom > MAX_ZOOM
    {
        return Err(StoreError::Conflict(format!(
            "zoom must not exceed {MAX_ZOOM}"
        )));
    }
    for (name, value) in [
        ("view_mode", patch.view_mode.as_ref()),
        ("fit", patch.fit.as_ref()),
    ] {
        if let Some(Some(token)) = value
            && !is_token(token)
        {
            return Err(StoreError::Conflict(format!(
                "{name} must be 1-{MAX_TOKEN_BYTES} bytes of [a-z0-9_-]"
            )));
        }
    }
    if let Some(Some(json)) = &patch.margins_json {
        serde_json::from_str::<Value>(json).map_err(|err| {
            StoreError::Conflict(format!("margins_json is not valid JSON: {err}"))
        })?;
    }
    Ok(())
}

/// Short token: `[a-z0-9_-]`, 1..=[`MAX_TOKEN_BYTES`] bytes (no control characters
/// or spaces; safe to carry as a setting value).
pub fn is_token(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= MAX_TOKEN_BYTES
        && value
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
}

fn row_to_prefs(row: &Row<'_>) -> rusqlite::Result<BookPreferences> {
    Ok(BookPreferences {
        book_id: row.get(0)?,
        reading_theme_id: row.get(1)?,
        font_scale: row.get(2)?,
        line_height: row.get(3)?,
        margins_json: row.get(4)?,
        reading_mode: row.get(5)?,
        view_mode: row.get(6)?,
        zoom: row.get(7)?,
        fit: row.get(8)?,
        updated_at: row.get(9)?,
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

    #[test]
    fn partial_updates_and_nulls_round_trip() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        assert_eq!(book_prefs_get(&conn, "b1").expect("get"), None);

        let first = book_prefs_set(
            &mut conn,
            "b1",
            &BookPreferencesPatch {
                reading_theme_id: Some(Some("smithy-day".to_owned())),
                font_scale: Some(Some(1.25)),
                ..BookPreferencesPatch::default()
            },
            T,
        )
        .expect("first set");
        assert_eq!(first.reading_theme_id.as_deref(), Some("smithy-day"));
        assert_eq!(first.font_scale, Some(1.25));
        assert_eq!(first.line_height, None);
        assert_eq!(first.reading_mode, None);

        // Partial: only line_height and reading_mode change, the others are preserved.
        let second = book_prefs_set(
            &mut conn,
            "b1",
            &BookPreferencesPatch {
                line_height: Some(Some(1.6)),
                reading_mode: Some(Some("paginated".to_owned())),
                ..BookPreferencesPatch::default()
            },
            "2026-11-10T11:00:00Z",
        )
        .expect("second set");
        assert_eq!(second.reading_theme_id.as_deref(), Some("smithy-day"));
        assert_eq!(second.font_scale, Some(1.25));
        assert_eq!(second.line_height, Some(1.6));
        assert_eq!(second.reading_mode.as_deref(), Some("paginated"));
        assert_eq!(second.updated_at, "2026-11-10T11:00:00Z");

        // Some(None): clear the field.
        let cleared = book_prefs_set(
            &mut conn,
            "b1",
            &BookPreferencesPatch {
                font_scale: Some(None),
                margins_json: Some(Some(r#"{"top":1}"#.to_owned())),
                ..BookPreferencesPatch::default()
            },
            "2026-11-10T12:00:00Z",
        )
        .expect("clear");
        assert_eq!(cleared.font_scale, None);
        assert_eq!(cleared.margins_json.as_deref(), Some(r#"{"top":1}"#));
        assert_eq!(cleared.reading_theme_id.as_deref(), Some("smithy-day"));
        assert_eq!(
            book_prefs_get(&conn, "b1").expect("get"),
            Some(cleared),
            "the stored row matches the returned value"
        );
    }

    #[test]
    fn view_mode_zoom_and_fit_round_trip_and_clear() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        let set = book_prefs_set(
            &mut conn,
            "b1",
            &BookPreferencesPatch {
                view_mode: Some(Some("continuous".to_owned())),
                zoom: Some(Some(1.5)),
                fit: Some(Some("width".to_owned())),
                ..BookPreferencesPatch::default()
            },
            T,
        )
        .expect("set reader prefs");
        assert_eq!(set.view_mode.as_deref(), Some("continuous"));
        assert_eq!(set.zoom, Some(1.5));
        assert_eq!(set.fit.as_deref(), Some("width"));
        assert_eq!(book_prefs_get(&conn, "b1").expect("get"), Some(set));

        // Partial: only zoom changes; fit is cleared; view_mode is preserved.
        let next = book_prefs_set(
            &mut conn,
            "b1",
            &BookPreferencesPatch {
                zoom: Some(Some(2.0)),
                fit: Some(None),
                ..BookPreferencesPatch::default()
            },
            "2026-11-10T11:00:00Z",
        )
        .expect("update reader prefs");
        assert_eq!(next.view_mode.as_deref(), Some("continuous"));
        assert_eq!(next.zoom, Some(2.0));
        assert_eq!(next.fit, None);
    }

    #[test]
    fn unknown_book_and_invalid_values_are_rejected_without_rows() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");

        assert!(matches!(
            book_prefs_set(&mut conn, "ghost", &BookPreferencesPatch::default(), T),
            Err(StoreError::NotFound(_))
        ));
        for (label, patch) in [
            (
                "zero zoom",
                BookPreferencesPatch {
                    font_scale: Some(Some(0.0)),
                    ..BookPreferencesPatch::default()
                },
            ),
            (
                "negative line height",
                BookPreferencesPatch {
                    line_height: Some(Some(-1.0)),
                    ..BookPreferencesPatch::default()
                },
            ),
            (
                "non-finite zoom",
                BookPreferencesPatch {
                    font_scale: Some(Some(f64::INFINITY)),
                    ..BookPreferencesPatch::default()
                },
            ),
            (
                "huge zoom",
                BookPreferencesPatch {
                    zoom: Some(Some(1e300)),
                    ..BookPreferencesPatch::default()
                },
            ),
            (
                "zero zoom value",
                BookPreferencesPatch {
                    zoom: Some(Some(0.0)),
                    ..BookPreferencesPatch::default()
                },
            ),
            (
                "view mode with a space",
                BookPreferencesPatch {
                    view_mode: Some(Some("two pages".to_owned())),
                    ..BookPreferencesPatch::default()
                },
            ),
            (
                "empty fit",
                BookPreferencesPatch {
                    fit: Some(Some(String::new())),
                    ..BookPreferencesPatch::default()
                },
            ),
            (
                "broken margins",
                BookPreferencesPatch {
                    margins_json: Some(Some("{".to_owned())),
                    ..BookPreferencesPatch::default()
                },
            ),
        ] {
            assert!(
                matches!(
                    book_prefs_set(&mut conn, "b1", &patch, T),
                    Err(StoreError::Conflict(_))
                ),
                "{label} must be rejected"
            );
        }
        assert_eq!(
            book_prefs_get(&conn, "b1").expect("get"),
            None,
            "failed writes leave no row"
        );
    }

    #[test]
    fn preferences_survive_soft_remove_and_restore_and_cascade_on_hard_delete() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        book_prefs_set(
            &mut conn,
            "b1",
            &BookPreferencesPatch {
                reading_mode: Some(Some("scroll".to_owned())),
                ..BookPreferencesPatch::default()
            },
            T,
        )
        .expect("set");

        crate::books::remove(&conn, "b1").expect("soft remove");
        assert_eq!(
            book_prefs_get(&conn, "b1").expect("get"),
            Some(BookPreferences {
                book_id: "b1".to_owned(),
                reading_theme_id: None,
                font_scale: None,
                line_height: None,
                margins_json: None,
                reading_mode: Some("scroll".to_owned()),
                view_mode: None,
                zoom: None,
                fit: None,
                updated_at: T.to_owned(),
            }),
            "soft remove never deletes preferences"
        );
        crate::books::restore(&conn, "b1").expect("restore");
        assert!(book_prefs_get(&conn, "b1").expect("get").is_some());

        conn.execute("DELETE FROM books WHERE id = 'b1'", [])
            .expect("hard delete a book without v2 children");
        assert_eq!(
            book_prefs_get(&conn, "b1").expect("get"),
            None,
            "book_preferences cascades on hard delete"
        );
    }
}
