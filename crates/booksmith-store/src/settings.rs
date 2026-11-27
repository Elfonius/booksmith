//! Application settings (the `settings` table).
//!
//! The column is named `value_json`, which says by its name that the value is
//! JSON. Writes validate that the value is valid JSON, so a corrupt value
//! cannot enter the settings store.

use rusqlite::{Connection, OptionalExtension, Row, params};
use serde_json::Value;

use crate::StoreError;

/// A `settings` row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Setting {
    pub key: String,
    pub value_json: String,
    pub updated_at: String,
}

/// Reads a setting; `None` if missing.
pub fn setting_get(conn: &Connection, key: &str) -> Result<Option<Setting>, StoreError> {
    Ok(conn
        .query_row(
            "SELECT key, value_json, updated_at FROM settings WHERE key = ?1",
            params![key],
            row_to_setting,
        )
        .optional()?)
}

/// Writes a setting (overwriting if present). `value_json` must be valid JSON; otherwise
/// returns [`StoreError::Conflict`] and nothing is written.
pub fn setting_set(
    conn: &Connection,
    key: &str,
    value_json: &str,
    updated_at: &str,
) -> Result<Setting, StoreError> {
    if key.trim().is_empty() {
        return Err(StoreError::Conflict(
            "setting key must not be empty".to_owned(),
        ));
    }
    serde_json::from_str::<Value>(value_json)
        .map_err(|err| StoreError::Conflict(format!("setting value is not valid JSON: {err}")))?;
    conn.execute(
        "INSERT INTO settings (key, value_json, updated_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET
             value_json = excluded.value_json,
             updated_at = excluded.updated_at",
        params![key, value_json, updated_at],
    )?;
    Ok(Setting {
        key: key.to_owned(),
        value_json: value_json.to_owned(),
        updated_at: updated_at.to_owned(),
    })
}

/// Deletes a setting; [`StoreError::NotFound`] if missing.
pub fn setting_delete(conn: &Connection, key: &str) -> Result<(), StoreError> {
    let changed = conn.execute("DELETE FROM settings WHERE key = ?1", params![key])?;
    if changed == 0 {
        return Err(StoreError::NotFound(format!("setting {key}")));
    }
    Ok(())
}

/// All settings in key order (for the menu/Settings screen and export).
pub fn setting_list(conn: &Connection) -> Result<Vec<Setting>, StoreError> {
    let mut stmt = conn.prepare("SELECT key, value_json, updated_at FROM settings ORDER BY key")?;
    let rows = stmt
        .query_map([], row_to_setting)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

fn row_to_setting(row: &Row<'_>) -> rusqlite::Result<Setting> {
    Ok(Setting {
        key: row.get(0)?,
        value_json: row.get(1)?,
        updated_at: row.get(2)?,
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

    #[test]
    fn set_get_overwrite_delete_round_trip() {
        let (_dir, conn) = test_db();
        assert_eq!(setting_get(&conn, "ui.locale").expect("get"), None);

        let written = setting_set(&conn, "ui.locale", r#""tr""#, T).expect("set");
        assert_eq!(written.value_json, r#""tr""#);
        assert_eq!(
            setting_get(&conn, "ui.locale").expect("get").expect("row"),
            written
        );

        let overwritten =
            setting_set(&conn, "ui.locale", r#""en""#, "2026-11-10T11:00:00Z").expect("overwrite");
        assert_eq!(overwritten.value_json, r#""en""#);
        assert_eq!(
            setting_get(&conn, "ui.locale")
                .expect("get")
                .expect("row")
                .updated_at,
            "2026-11-10T11:00:00Z"
        );

        setting_delete(&conn, "ui.locale").expect("delete");
        assert_eq!(setting_get(&conn, "ui.locale").expect("get"), None);
        assert!(matches!(
            setting_delete(&conn, "ui.locale"),
            Err(StoreError::NotFound(_))
        ));
    }

    #[test]
    fn list_is_ordered_and_invalid_json_is_rejected() {
        let (_dir, conn) = test_db();
        setting_set(&conn, "z.last", r#"{"a":1}"#, T).expect("set z");
        setting_set(&conn, "a.first", "true", T).expect("set a");
        setting_set(&conn, "m.middle", "3.5", T).expect("set m");

        let keys: Vec<String> = setting_list(&conn)
            .expect("list")
            .into_iter()
            .map(|s| s.key)
            .collect();
        assert_eq!(keys, ["a.first", "m.middle", "z.last"]);

        for bad in ["", "{", "not json"] {
            assert!(
                matches!(
                    setting_set(&conn, "broken", bad, T),
                    Err(StoreError::Conflict(_))
                ),
                "{bad:?} must be rejected"
            );
        }
        assert_eq!(setting_get(&conn, "broken").expect("get"), None);
        assert!(matches!(
            setting_set(&conn, "  ", "1", T),
            Err(StoreError::Conflict(_))
        ));
    }
}
