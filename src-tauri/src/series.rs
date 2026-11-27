//! Series commands: `series_list`, `book_series_set`, `series_rename`.
//!
//! They are thin wrappers: inference, grouping, volume order and the "next volume" decision are in `booksmith_core::series`,
//! the query and persistent manual correction are in `booksmith_store::series`. Here only the id/length/mode is validated
//! and errors are mapped to IPC codes: `invalid-argument`, `not-found`, `internal`. The two writing commands return the current series
//! list (the client refreshes the stacks in a single round trip). The book file is never touched.

use std::sync::Arc;

use booksmith_core::ipc::{IpcError, SeriesGroup};
use booksmith_core::series::{clean_series_name, parse_volume_number};
use booksmith_import::utc_now_rfc3339;
use booksmith_store::StoreError;
use booksmith_store::series::{
    SeriesChoice, rename_series as store_rename, series_groups, set_book_series,
};
use rusqlite::Connection;
use tauri::State;

use crate::library::{AppState, make_ipc_error, valid_book_id, with_db};

/// Raw byte upper bounds (before cleanup) for a manually written series name / stack key / volume text.
const MAX_NAME_BYTES: usize = 1024;
const MAX_KEY_BYTES: usize = 1024;
const MAX_VOLUME_BYTES: usize = 32;

fn invalid(message: &str) -> IpcError {
    make_ipc_error("invalid-argument", message)
}

fn internal_error() -> IpcError {
    make_ipc_error("internal", "The library is unavailable.")
}

fn series_error(error: StoreError) -> IpcError {
    match error {
        StoreError::NotFound(_) => make_ipc_error("not-found", "The series is not available."),
        StoreError::Conflict(_) => invalid("The series name or volume is not valid."),
        _ => internal_error(),
    }
}

/// The pure core of `series_list`: series with at least two books, in natural order by name.
pub fn series_list_in(conn: &Connection) -> Result<Vec<SeriesGroup>, IpcError> {
    series_groups(conn).map_err(series_error)
}

/// The pure core of `book_series_set`. `mode`: `auto` (remove the manual choice), `off` ("leave the series"),
/// `name` (name required, volume optional). Returns the current list.
pub fn book_series_set_in(
    conn: &mut Connection,
    book_id: &str,
    mode: &str,
    name: Option<&str>,
    volume: Option<&str>,
) -> Result<Vec<SeriesGroup>, IpcError> {
    if !valid_book_id(book_id) {
        return Err(invalid("The book id is not valid."));
    }
    let choice = match mode {
        "auto" => SeriesChoice::Auto,
        "off" => SeriesChoice::Off,
        "name" => {
            let raw = name.ok_or_else(|| invalid("The series name is required."))?;
            if raw.len() > MAX_NAME_BYTES {
                return Err(invalid("The series name is too long."));
            }
            if clean_series_name(raw).is_none() {
                return Err(invalid("The series name must not be empty."));
            }
            if let Some(raw_volume) = volume {
                if raw_volume.len() > MAX_VOLUME_BYTES {
                    return Err(invalid("The volume number is too long."));
                }
                if !raw_volume.trim().is_empty() && parse_volume_number(raw_volume).is_none() {
                    return Err(invalid("The volume number is not valid."));
                }
            }
            SeriesChoice::Named {
                name: raw.to_owned(),
                volume: volume.map(str::to_owned),
            }
        }
        _ => return Err(invalid("The series mode is not valid.")),
    };
    set_book_series(conn, book_id, &choice, &utc_now_rfc3339()).map_err(series_error)?;
    series_list_in(conn)
}

/// The pure core of `series_rename`: the same manual name for all volumes of the stack. Returns the current list.
pub fn series_rename_in(
    conn: &mut Connection,
    key: &str,
    name: &str,
) -> Result<Vec<SeriesGroup>, IpcError> {
    if key.is_empty() || key.len() > MAX_KEY_BYTES {
        return Err(invalid("The series key is not valid."));
    }
    if name.len() > MAX_NAME_BYTES {
        return Err(invalid("The series name is too long."));
    }
    if clean_series_name(name).is_none() {
        return Err(invalid("The series name must not be empty."));
    }
    store_rename(conn, key, name, &utc_now_rfc3339()).map_err(series_error)?;
    series_list_in(conn)
}

/// The library's series (derived; nothing is stored).
#[tauri::command]
pub async fn series_list(state: State<'_, AppState>) -> Result<Vec<SeriesGroup>, IpcError> {
    with_db(Arc::clone(&state.db), |conn| series_list_in(conn)).await
}

/// A book's series choice: `auto` | `off` | `name` (+ name, optional volume). Returns the current series list.
#[tauri::command]
pub async fn book_series_set(
    state: State<'_, AppState>,
    book_id: String,
    mode: String,
    name: Option<String>,
    volume: Option<String>,
) -> Result<Vec<SeriesGroup>, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        book_series_set_in(conn, &book_id, &mode, name.as_deref(), volume.as_deref())
    })
    .await
}

/// Writes the same name to all volumes of the stack ("fix series name"). Returns the current series list.
#[tauri::command]
pub async fn series_rename(
    state: State<'_, AppState>,
    key: String,
    name: String,
) -> Result<Vec<SeriesGroup>, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        series_rename_in(conn, &key, &name)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture {
        _dir: tempfile::TempDir,
        conn: Connection,
    }

    fn fixture() -> Fixture {
        let dir = tempfile::tempdir().expect("temp dir");
        let mut conn = booksmith_store::open(&dir.path().join("booksmith.db")).expect("open");
        booksmith_store::migrate(&mut conn, Some(&dir.path().join("backups"))).expect("migrate");
        for (id, file) in [
            ("b1", "Berserk Cilt 1.cbz"),
            ("b2", "Berserk Cilt 2.cbz"),
            ("b3", "Berserk Cilt 3.cbz"),
            ("solo", "Yalnız Kitap.cbz"),
        ] {
            conn.execute(
                "INSERT INTO books (
                    id, file_path, path_key, file_name, format, file_size, quick_hash,
                    title, sort_title, origin, added_at, updated_at, status
                 ) VALUES (?1, ?2, ?2, ?3, 'cbz', 1024, 'q:0000', ?4, ?4, 'library',
                           '2026-11-18T10:00:00Z', '2026-11-18T10:00:00Z', 'ok')",
                rusqlite::params![
                    id,
                    format!("c:/{file}"),
                    file,
                    file.trim_end_matches(".cbz")
                ],
            )
            .expect("seed");
        }
        Fixture { _dir: dir, conn }
    }

    fn code<T: std::fmt::Debug>(result: Result<T, IpcError>) -> String {
        result.expect_err("expected an error").code
    }

    #[test]
    fn series_list_groups_three_turkish_named_volumes_end_to_end() {
        let fixture = fixture();
        let groups = series_list_in(&fixture.conn).expect("list");
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].name, "Berserk");
        assert_eq!(groups[0].members.len(), 3);
        assert_eq!(groups[0].members[2].volume, Some(3.0));
    }

    #[test]
    fn set_off_then_auto_updates_the_returned_list() {
        let mut fixture = fixture();
        let after_off =
            book_series_set_in(&mut fixture.conn, "b2", "off", None, None).expect("off");
        assert_eq!(after_off[0].members.len(), 2);
        let after_auto =
            book_series_set_in(&mut fixture.conn, "b2", "auto", None, None).expect("auto");
        assert_eq!(after_auto[0].members.len(), 3);
    }

    #[test]
    fn set_name_moves_the_book_and_validates_every_input() {
        let mut fixture = fixture();
        let conn = &mut fixture.conn;
        book_series_set_in(conn, "solo", "name", Some(" Berserk "), Some("4")).expect("join");
        let groups = series_list_in(conn).expect("list");
        assert_eq!(groups[0].members.len(), 4);
        assert_eq!(groups[0].members[3].volume, Some(4.0));

        assert_eq!(
            code(book_series_set_in(conn, "BAD ID", "off", None, None)),
            "invalid-argument"
        );
        assert_eq!(
            code(book_series_set_in(conn, "b1", "zzz", None, None)),
            "invalid-argument"
        );
        assert_eq!(
            code(book_series_set_in(conn, "b1", "name", None, None)),
            "invalid-argument"
        );
        assert_eq!(
            code(book_series_set_in(conn, "b1", "name", Some("  "), None)),
            "invalid-argument"
        );
        assert_eq!(
            code(book_series_set_in(
                conn,
                "b1",
                "name",
                Some("A"),
                Some("abc")
            )),
            "invalid-argument"
        );
        assert_eq!(
            code(book_series_set_in(
                conn,
                "b1",
                "name",
                Some(&"x".repeat(2000)),
                None
            )),
            "invalid-argument"
        );
        assert_eq!(
            code(book_series_set_in(conn, "yok", "off", None, None)),
            "not-found"
        );
    }

    #[test]
    fn rename_validates_and_returns_the_fresh_list() {
        let mut fixture = fixture();
        let conn = &mut fixture.conn;
        let groups = series_rename_in(conn, "berserk", "Kara Kılıçlı").expect("rename");
        assert_eq!(groups[0].name, "Kara Kılıçlı");
        assert_eq!(groups[0].key, "kara kilicli");
        assert_eq!(code(series_rename_in(conn, "", "Ad")), "invalid-argument");
        assert_eq!(
            code(series_rename_in(conn, "kara kilicli", " ")),
            "invalid-argument"
        );
        assert_eq!(code(series_rename_in(conn, "yok yok", "Ad")), "not-found");
    }
}
