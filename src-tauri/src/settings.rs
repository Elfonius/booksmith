//! Settings and book-preference commands: `setting_get/set/delete/list`,
//! `book_prefs_get/set`.
//!
//! They are thin wrappers: that a value is valid JSON, positive finite multipliers and the
//! partial-update merge live in `booksmith-store::{settings,prefs}`. Here
//! key/size limits and token format are validated (untrusted input);
//! errors map to the codes `invalid-argument`, `not-found`, `internal`.
//! Setting values carry no secrets (API keys etc. are in the Credential Manager).

use std::sync::Arc;

use booksmith_core::ipc::{BookPreferencesInput, BookPreferencesSummary, IpcError, SettingSummary};
use booksmith_store::StoreError;
use booksmith_store::prefs::{
    BookPreferences, BookPreferencesPatch, book_prefs_get as get_prefs,
    book_prefs_set as set_prefs, is_token,
};
use booksmith_store::settings::{
    Setting, setting_delete as delete_setting, setting_get as get_setting,
    setting_list as list_settings, setting_set as set_setting,
};
use rusqlite::Connection;
use tauri::State;

use crate::library::{AppState, make_ipc_error, valid_book_id, with_db};

/// Maximum byte length of a setting key.
pub const MAX_SETTING_KEY_BYTES: usize = 128;
/// Maximum byte length of a setting value (JSON text).
pub const MAX_SETTING_VALUE_BYTES: usize = 64 * 1024;
/// Maximum byte length of `margins_json`.
pub const MAX_MARGINS_BYTES: usize = 4 * 1024;

/// Field names accepted in `book_prefs_set`'s `clear` list.
pub const PREF_FIELDS: [&str; 8] = [
    "reading_theme_id",
    "font_scale",
    "line_height",
    "margins_json",
    "reading_mode",
    "view_mode",
    "zoom",
    "fit",
];

fn invalid(message: &str) -> IpcError {
    make_ipc_error("invalid-argument", message)
}

fn internal() -> IpcError {
    make_ipc_error("internal", "The library is unavailable.")
}

fn setting_error(error: StoreError) -> IpcError {
    match error {
        StoreError::NotFound(_) => make_ipc_error("not-found", "The setting is not available."),
        StoreError::Conflict(_) => invalid("The setting value is not valid."),
        _ => internal(),
    }
}

fn prefs_error(error: StoreError) -> IpcError {
    match error {
        StoreError::NotFound(_) => make_ipc_error("not-found", "The book is not in the library."),
        StoreError::Conflict(_) => invalid("The book preferences are not valid."),
        _ => internal(),
    }
}

fn setting_summary(setting: Setting) -> SettingSummary {
    SettingSummary {
        key: setting.key,
        value_json: setting.value_json,
        updated_at: setting.updated_at,
    }
}

/// Setting key: `[A-Za-z0-9._:-]`, 1..=[`MAX_SETTING_KEY_BYTES`] bytes
/// (like `reader.zoom.default`, `ui.language`).
fn validate_key(key: &str) -> Result<(), IpcError> {
    let valid = !key.is_empty()
        && key.len() <= MAX_SETTING_KEY_BYTES
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'-'));
    if valid {
        Ok(())
    } else {
        Err(invalid("The setting key is not valid."))
    }
}

/// Key for the reading-surface (TXT/MD/EPUB) typography setting: a single JSON
/// object; because the five fields are written together there is no half setting. The `reader.typography.`
/// prefix has no other key.
pub const TYPOGRAPHY_KEY: &str = "reader.typography.layout";
const TYPOGRAPHY_PREFIX: &str = "reader.typography.";

/// `(field, allowed values)`: the client can write only the values in this table; CSS sizes
/// derive from design tokens (`--bs-*`), Rust validates only the names.
const TYPOGRAPHY_FIELDS: [(&str, &[&str]); 5] = [
    ("preset", &["comfortable", "balanced", "compact", "custom"]),
    ("lineSpacing", &["tight", "normal", "relaxed"]),
    ("measure", &["narrow", "medium", "wide"]),
    ("font", &["book", "serif", "sans"]),
    ("margin", &["narrow", "medium", "wide"]),
];

/// Validates `reader.typography.*` values: exactly five fields, all allowed names, no extra fields.
fn validate_typography(key: &str, value_json: &str) -> Result<(), IpcError> {
    if !key.starts_with(TYPOGRAPHY_PREFIX) {
        return Ok(());
    }
    let bad = || invalid("The reading layout setting is not valid.");
    if key != TYPOGRAPHY_KEY {
        return Err(bad());
    }
    let value: serde_json::Value = serde_json::from_str(value_json).map_err(|_| bad())?;
    let object = value.as_object().ok_or_else(bad)?;
    if object.len() != TYPOGRAPHY_FIELDS.len() {
        return Err(bad());
    }
    for (field, allowed) in TYPOGRAPHY_FIELDS {
        let name = object
            .get(field)
            .and_then(serde_json::Value::as_str)
            .ok_or_else(bad)?;
        if !allowed.contains(&name) {
            return Err(bad());
        }
    }
    Ok(())
}

/// The pure core of `setting_get`; `None` if absent.
pub fn setting_get_in(conn: &Connection, key: &str) -> Result<Option<SettingSummary>, IpcError> {
    validate_key(key)?;
    Ok(get_setting(conn, key)
        .map_err(setting_error)?
        .map(setting_summary))
}

/// Apprentice settings are written only through their own validated commands:
/// `apprentice.enabled` -> `ai_enabled_set`, providers -> `ai_provider_save`.
/// The general `setting_set` cannot write these keys; the renderer cannot turn the key on and change the endpoint.
fn privileged_setting(key: &str) -> bool {
    use booksmith_core::ai::{SETTING_ENABLED, SETTING_MODEL_CACHE, SETTING_PROVIDERS};
    key == SETTING_ENABLED
        || key == SETTING_PROVIDERS
        || key == SETTING_MODEL_CACHE
        || key.starts_with("apprentice.")
}

/// The pure core of `setting_set`: the value must be valid JSON and within the size limit.
pub fn setting_set_in(
    conn: &Connection,
    key: &str,
    value_json: &str,
) -> Result<SettingSummary, IpcError> {
    validate_key(key)?;
    if privileged_setting(key) {
        return Err(make_ipc_error(
            "forbidden",
            "This setting can only be changed from its own settings screen.",
        ));
    }
    if value_json.len() > MAX_SETTING_VALUE_BYTES {
        return Err(invalid("The setting value is too long."));
    }
    validate_typography(key, value_json)?;
    set_setting(conn, key, value_json, &booksmith_import::utc_now_rfc3339())
        .map(setting_summary)
        .map_err(setting_error)
}

/// The pure core of `setting_delete`; `not-found` if absent.
pub fn setting_delete_in(conn: &Connection, key: &str) -> Result<(), IpcError> {
    validate_key(key)?;
    if privileged_setting(key) {
        return Err(make_ipc_error(
            "forbidden",
            "This setting can only be changed from its own settings screen.",
        ));
    }
    delete_setting(conn, key).map_err(setting_error)
}

/// The pure core of `setting_list`: in key order.
pub fn setting_list_in(conn: &Connection) -> Result<Vec<SettingSummary>, IpcError> {
    Ok(list_settings(conn)
        .map_err(setting_error)?
        .into_iter()
        .map(setting_summary)
        .collect())
}

fn prefs_summary(prefs: BookPreferences) -> BookPreferencesSummary {
    BookPreferencesSummary {
        book_id: prefs.book_id,
        reading_theme_id: prefs.reading_theme_id,
        font_scale: prefs.font_scale,
        line_height: prefs.line_height,
        margins_json: prefs.margins_json,
        reading_mode: prefs.reading_mode,
        view_mode: prefs.view_mode,
        zoom: prefs.zoom,
        fit: prefs.fit,
        updated_at: prefs.updated_at,
    }
}

fn require_book_id(id: &str) -> Result<(), IpcError> {
    if valid_book_id(id) {
        Ok(())
    } else {
        Err(invalid("The book id is not valid."))
    }
}

/// Partial-update decision for a single field: `Some(None)` if in `clear`, `Some(Some(value))` if set,
/// an error if both, `None` (unchanged) if neither.
fn field<T>(value: Option<T>, name: &str, clear: &[String]) -> Result<Option<Option<T>>, IpcError> {
    let cleared = clear.iter().any(|cleared| cleared == name);
    match (value, cleared) {
        (Some(_), true) => Err(invalid("A field cannot be both set and cleared.")),
        (Some(value), false) => Ok(Some(Some(value))),
        (None, true) => Ok(Some(None)),
        (None, false) => Ok(None),
    }
}

/// `BookPreferencesInput` -> store patch; token/size validation is here.
fn patch_from_input(input: BookPreferencesInput) -> Result<BookPreferencesPatch, IpcError> {
    if input
        .clear
        .iter()
        .any(|name| !PREF_FIELDS.contains(&name.as_str()))
    {
        return Err(invalid("An unknown preference field cannot be cleared."));
    }
    for token in [&input.reading_theme_id, &input.reading_mode]
        .into_iter()
        .flatten()
    {
        if !is_token(token) {
            return Err(invalid("The preference value is not valid."));
        }
    }
    if input
        .margins_json
        .as_ref()
        .is_some_and(|json| json.len() > MAX_MARGINS_BYTES)
    {
        return Err(invalid("The margins value is too long."));
    }
    let clear = input.clear;
    Ok(BookPreferencesPatch {
        reading_theme_id: field(input.reading_theme_id, "reading_theme_id", &clear)?,
        font_scale: field(input.font_scale, "font_scale", &clear)?,
        line_height: field(input.line_height, "line_height", &clear)?,
        margins_json: field(input.margins_json, "margins_json", &clear)?,
        reading_mode: field(input.reading_mode, "reading_mode", &clear)?,
        view_mode: field(input.view_mode, "view_mode", &clear)?,
        zoom: field(input.zoom, "zoom", &clear)?,
        fit: field(input.fit, "fit", &clear)?,
    })
}

/// The pure core of `book_prefs_get`; `None` if there is no row (defaults are the caller's).
pub fn book_prefs_get_in(
    conn: &Connection,
    book_id: &str,
) -> Result<Option<BookPreferencesSummary>, IpcError> {
    require_book_id(book_id)?;
    Ok(get_prefs(conn, book_id)
        .map_err(prefs_error)?
        .map(prefs_summary))
}

/// The pure core of `book_prefs_set`: partial update, returns the current row.
pub fn book_prefs_set_in(
    conn: &mut Connection,
    book_id: &str,
    input: BookPreferencesInput,
) -> Result<BookPreferencesSummary, IpcError> {
    require_book_id(book_id)?;
    let patch = patch_from_input(input)?;
    set_prefs(conn, book_id, &patch, &booksmith_import::utc_now_rfc3339())
        .map(prefs_summary)
        .map_err(prefs_error)
}

// ------------------------------------------------------------------ Tauri commands

/// Reads a setting; `null` if absent.
#[tauri::command]
pub async fn setting_get(
    state: State<'_, AppState>,
    key: String,
) -> Result<Option<SettingSummary>, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        setting_get_in(conn, &key)
    })
    .await
}

/// Writes a setting (overwriting if present); the value must be valid JSON text.
#[tauri::command]
pub async fn setting_set(
    state: State<'_, AppState>,
    key: String,
    value_json: String,
) -> Result<SettingSummary, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        setting_set_in(conn, &key, &value_json)
    })
    .await
}

/// Deletes a setting; `not-found` if absent.
#[tauri::command]
pub async fn setting_delete(state: State<'_, AppState>, key: String) -> Result<(), IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        setting_delete_in(conn, &key)
    })
    .await
}

/// All settings, in key order.
#[tauri::command]
pub async fn setting_list(state: State<'_, AppState>) -> Result<Vec<SettingSummary>, IpcError> {
    with_db(Arc::clone(&state.db), |conn| setting_list_in(conn)).await
}

/// The book's preferences; `null` if there is no record.
#[tauri::command]
pub async fn book_prefs_get(
    state: State<'_, AppState>,
    book_id: String,
) -> Result<Option<BookPreferencesSummary>, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        book_prefs_get_in(conn, &book_id)
    })
    .await
}

/// Writes book preferences partially (a set field is written, a field in `clear` is cleared).
#[tauri::command]
pub async fn book_prefs_set(
    state: State<'_, AppState>,
    book_id: String,
    input: BookPreferencesInput,
) -> Result<BookPreferencesSummary, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        book_prefs_set_in(conn, &book_id, input)
    })
    .await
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

    #[test]
    fn typography_setting_round_trips_and_rejects_everything_else() {
        let fixture = fixture();
        let good = r#"{"preset":"custom","lineSpacing":"relaxed","measure":"wide","font":"sans","margin":"narrow"}"#;
        let saved = setting_set_in(&fixture.conn, TYPOGRAPHY_KEY, good).expect("set");
        assert_eq!(saved.value_json, good);
        let read = setting_get_in(&fixture.conn, TYPOGRAPHY_KEY)
            .expect("get")
            .expect("row");
        assert_eq!(read.value_json, good);
        // The new value overwrites the old (when the preset changes, all five fields together).
        let balanced = r#"{"preset":"balanced","lineSpacing":"normal","measure":"medium","font":"serif","margin":"medium"}"#;
        setting_set_in(&fixture.conn, TYPOGRAPHY_KEY, balanced).expect("overwrite");
        assert_eq!(
            setting_get_in(&fixture.conn, TYPOGRAPHY_KEY)
                .expect("get")
                .expect("row")
                .value_json,
            balanced
        );
        for bad in [
            "3",
            "[]",
            r#"{}"#,
            r#"{"preset":"balanced"}"#,
            r#"{"preset":"huge","lineSpacing":"normal","measure":"medium","font":"serif","margin":"medium"}"#,
            r#"{"preset":"balanced","lineSpacing":"normal","measure":"medium","font":"comic","margin":"medium"}"#,
            r#"{"preset":"balanced","lineSpacing":1.6,"measure":"medium","font":"serif","margin":"medium"}"#,
            r#"{"preset":"balanced","lineSpacing":"normal","measure":"medium","font":"serif","margin":"medium","css":"x"}"#,
        ] {
            assert_eq!(
                setting_set_in(&fixture.conn, TYPOGRAPHY_KEY, bad)
                    .expect_err(bad)
                    .code,
                "invalid-argument",
                "{bad}"
            );
        }
        // The prefix has no other key; the valid value that was written stays intact.
        assert_eq!(
            setting_set_in(&fixture.conn, "reader.typography.extra", "1")
                .expect_err("extra")
                .code,
            "invalid-argument"
        );
        assert_eq!(
            setting_get_in(&fixture.conn, TYPOGRAPHY_KEY)
                .expect("get")
                .expect("row")
                .value_json,
            balanced
        );
        // Keys outside the prefix are free as before.
        setting_set_in(&fixture.conn, "reader.zoom.default", "1.5").expect("other key");
    }

    fn seed_book(conn: &Connection, id: &str) {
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
                origin: "library".to_owned(),
                added_at: "2026-11-10T09:00:00Z".to_owned(),
                updated_at: "2026-11-10T09:00:00Z".to_owned(),
            },
        )
        .expect("seed book");
    }

    fn code<T: std::fmt::Debug>(result: Result<T, IpcError>) -> String {
        result.expect_err("expected an error").code
    }

    #[test]
    fn settings_round_trip_and_list_is_sorted() {
        let fixture = fixture();
        let conn = &fixture.conn;
        assert_eq!(setting_get_in(conn, "ui.language").expect("get"), None);

        let saved = setting_set_in(conn, "ui.language", r#""tr""#).expect("set");
        assert_eq!(saved.value_json, r#""tr""#);
        setting_set_in(conn, "reader.zoom", "1.25").expect("set zoom");
        let replaced = setting_set_in(conn, "ui.language", r#""en""#).expect("replace");
        assert_eq!(
            setting_get_in(conn, "ui.language").expect("get"),
            Some(replaced)
        );

        let keys: Vec<String> = setting_list_in(conn)
            .expect("list")
            .into_iter()
            .map(|setting| setting.key)
            .collect();
        assert_eq!(keys, vec!["reader.zoom", "ui.language"]);

        setting_delete_in(conn, "reader.zoom").expect("delete");
        assert_eq!(code(setting_delete_in(conn, "reader.zoom")), "not-found");
        assert_eq!(setting_list_in(conn).expect("list").len(), 1);
    }

    #[test]
    fn setting_keys_values_and_sizes_are_validated() {
        let fixture = fixture();
        let conn = &fixture.conn;
        for key in ["", "has space", "slash/key", "t\u{fc}rk\u{e7}e"] {
            assert_eq!(
                code(setting_get_in(conn, key)),
                "invalid-argument",
                "{key:?}"
            );
            assert_eq!(code(setting_set_in(conn, key, "1")), "invalid-argument");
        }
        assert_eq!(
            code(setting_set_in(
                conn,
                &"k".repeat(MAX_SETTING_KEY_BYTES + 1),
                "1"
            )),
            "invalid-argument"
        );
        assert_eq!(
            code(setting_set_in(conn, "k", "{not json")),
            "invalid-argument"
        );
        let huge = format!("\"{}\"", "x".repeat(MAX_SETTING_VALUE_BYTES));
        assert_eq!(code(setting_set_in(conn, "k", &huge)), "invalid-argument");
        assert!(
            setting_list_in(conn).expect("list").is_empty(),
            "no partial writes"
        );
    }

    #[test]
    fn book_prefs_patch_set_clear_and_reject() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1");
        assert_eq!(book_prefs_get_in(&fixture.conn, "b1").expect("get"), None);

        let first = book_prefs_set_in(
            &mut fixture.conn,
            "b1",
            BookPreferencesInput {
                view_mode: Some("continuous".to_owned()),
                zoom: Some(1.5),
                fit: Some("width".to_owned()),
                reading_theme_id: Some("smithy-day".to_owned()),
                ..BookPreferencesInput::default()
            },
        )
        .expect("first set");
        assert_eq!(first.view_mode.as_deref(), Some("continuous"));
        assert_eq!(first.zoom, Some(1.5));
        assert_eq!(first.fit.as_deref(), Some("width"));

        // Partial: only zoom; fit is cleared with `clear`; view_mode is preserved.
        let second = book_prefs_set_in(
            &mut fixture.conn,
            "b1",
            BookPreferencesInput {
                zoom: Some(2.0),
                clear: vec!["fit".to_owned()],
                ..BookPreferencesInput::default()
            },
        )
        .expect("second set");
        assert_eq!(second.zoom, Some(2.0));
        assert_eq!(second.fit, None);
        assert_eq!(second.view_mode.as_deref(), Some("continuous"));
        assert_eq!(second.reading_theme_id.as_deref(), Some("smithy-day"));
        assert_eq!(
            book_prefs_get_in(&fixture.conn, "b1").expect("get"),
            Some(second)
        );
    }

    #[test]
    fn book_prefs_reject_bad_input_without_writing() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1");
        let cases: Vec<(&str, BookPreferencesInput)> = vec![
            (
                "set and clear",
                BookPreferencesInput {
                    zoom: Some(1.0),
                    clear: vec!["zoom".to_owned()],
                    ..BookPreferencesInput::default()
                },
            ),
            (
                "unknown clear field",
                BookPreferencesInput {
                    clear: vec!["book_id".to_owned()],
                    ..BookPreferencesInput::default()
                },
            ),
            (
                "zero zoom",
                BookPreferencesInput {
                    zoom: Some(0.0),
                    ..BookPreferencesInput::default()
                },
            ),
            (
                "bad view mode",
                BookPreferencesInput {
                    view_mode: Some("Two Pages".to_owned()),
                    ..BookPreferencesInput::default()
                },
            ),
            (
                "bad theme token",
                BookPreferencesInput {
                    reading_theme_id: Some("../x".to_owned()),
                    ..BookPreferencesInput::default()
                },
            ),
            (
                "broken margins",
                BookPreferencesInput {
                    margins_json: Some("{".to_owned()),
                    ..BookPreferencesInput::default()
                },
            ),
            (
                "huge margins",
                BookPreferencesInput {
                    margins_json: Some(format!("\"{}\"", "m".repeat(MAX_MARGINS_BYTES))),
                    ..BookPreferencesInput::default()
                },
            ),
        ];
        for (label, input) in cases {
            assert_eq!(
                code(book_prefs_set_in(&mut fixture.conn, "b1", input)),
                "invalid-argument",
                "{label}"
            );
        }
        assert_eq!(
            code(book_prefs_set_in(
                &mut fixture.conn,
                "ghost",
                BookPreferencesInput::default()
            )),
            "not-found"
        );
        assert_eq!(
            code(book_prefs_set_in(
                &mut fixture.conn,
                "BAD ID",
                BookPreferencesInput::default()
            )),
            "invalid-argument"
        );
        assert_eq!(
            code(book_prefs_get_in(&fixture.conn, "BAD ID")),
            "invalid-argument"
        );
        assert_eq!(
            book_prefs_get_in(&fixture.conn, "b1").expect("get"),
            None,
            "rejected writes leave no row"
        );
    }
}
