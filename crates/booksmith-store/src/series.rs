//! Book series: grouping derived from library rows plus the user's manual correction.
//!
//! A series is **not stored**; it is computed from `books` rows on every call (`booksmith_core::series`). Only the
//! manual correction persists: the name `books.series`, the volume `books.volume` (both were also in "Edit details") and
//! the "remove from series" flag `books.series_off`. All are written in a single transaction and the book file
//! is never touched. Books removed from the library (`status = 'removed'`) and books that arrived through "Open together"
//! (`origin = 'opened'`) do not enter series; same scope as the library list.

use booksmith_core::ipc::SeriesGroup;
use booksmith_core::series::{
    SeriesBook, clean_series_name, group_series, parse_volume_number, series_key,
};
use rusqlite::{Connection, params};

use crate::StoreError;

/// The user's choice for one book.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SeriesChoice {
    /// Clear the manual choice: inference from the file name/title comes back.
    Auto,
    /// "Remove from series": the book joins no stack.
    Off,
    /// Manual name (+ optional volume number, text).
    Named {
        name: String,
        volume: Option<String>,
    },
}

/// All books in the library for series inference (with progress and last opened).
pub fn series_books(conn: &Connection) -> Result<Vec<SeriesBook>, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT b.id, b.title, b.file_name, b.format, b.series, b.volume, b.series_off,
                b.last_opened_at, p.percent
         FROM books b
         LEFT JOIN reading_progress p ON p.book_id = b.id
         WHERE b.origin = 'library' AND b.status <> 'removed'
         ORDER BY b.id",
    )?;
    let rows = stmt
        .query_map([], |row| {
            let percent: Option<f64> = row.get(8)?;
            Ok(SeriesBook {
                book_id: row.get(0)?,
                title: row.get(1)?,
                file_name: row.get(2)?,
                format: row.get(3)?,
                series: row.get(4)?,
                volume: row.get(5)?,
                opted_out: row.get::<_, i64>(6)? != 0,
                last_opened_at: row.get(7)?,
                // A bogus ratio is not invented: if not finite the progress is ignored; excess is clamped.
                progress: percent
                    .filter(|value| value.is_finite())
                    .map(|value| value.clamp(0.0, 1.0)),
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// The library's series: groups with at least two members, in natural order by name.
pub fn series_groups(conn: &Connection) -> Result<Vec<SeriesGroup>, StoreError> {
    Ok(group_series(&series_books(conn)?))
}

/// Validates the volume text and normalizes it for `books.volume` (`03` -> `3`, `3.50` -> `3.5`).
fn canonical_volume(raw: &str) -> Result<Option<String>, StoreError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let value = parse_volume_number(trimmed)
        .ok_or_else(|| StoreError::Conflict("the volume number is not valid".to_owned()))?;
    // `f64` Display writes an integer without decimals as `3` and a fraction as `3.5`.
    Ok(Some(format!("{value}")))
}

/// Writes a book's series choice (single transaction). `NotFound` if the book is missing; an invalid name/volume is `Conflict`
/// (`invalid-argument` in IPC). `now` is for `updated_at`.
pub fn set_book_series(
    conn: &mut Connection,
    book_id: &str,
    choice: &SeriesChoice,
    now: &str,
) -> Result<(), StoreError> {
    // Input validation BEFORE writing: a bad call touches no row.
    let (series, volume, off): (Option<String>, Option<String>, i64) = match choice {
        SeriesChoice::Auto => (None, None, 0),
        SeriesChoice::Off => (None, None, 1),
        SeriesChoice::Named { name, volume } => {
            let name = clean_series_name(name)
                .ok_or_else(|| StoreError::Conflict("the series name is empty".to_owned()))?;
            let volume = match volume {
                Some(raw) => canonical_volume(raw)?,
                None => None,
            };
            (Some(name), volume, 0)
        }
    };
    let tx = conn.transaction()?;
    let changed = tx.execute(
        "UPDATE books SET series = ?2, volume = ?3, series_off = ?4, updated_at = ?5
         WHERE id = ?1 AND status <> 'removed'",
        params![book_id, series, volume, off, now],
    )?;
    if changed == 0 {
        return Err(StoreError::NotFound(format!("book {book_id}")));
    }
    tx.commit()?;
    Ok(())
}

/// Writes the same manual name to all volumes of a stack (by key) and clears "remove from series"; does not touch
/// volume numbers (the marker in the file name stays). Returns how many books changed; `NotFound` if no stack has the
/// key. All in one transaction: no half-done rename.
pub fn rename_series(
    conn: &mut Connection,
    key: &str,
    new_name: &str,
    now: &str,
) -> Result<usize, StoreError> {
    let name = clean_series_name(new_name)
        .ok_or_else(|| StoreError::Conflict("the series name is empty".to_owned()))?;
    let tx = conn.transaction()?;
    let groups = group_series(&series_books(&tx)?);
    let group = groups
        .iter()
        .find(|group| group.key == key)
        .ok_or_else(|| StoreError::NotFound(format!("series {key}")))?;
    let mut changed = 0;
    for member in &group.members {
        changed += tx.execute(
            "UPDATE books SET series = ?2, series_off = 0, updated_at = ?3 WHERE id = ?1",
            params![member.book_id, name, now],
        )?;
    }
    tx.commit()?;
    // The same key must stay consistent with the new name too: the written name groups under this key (if the new name is
    // another series' name, the two merge; this is the intended behavior).
    debug_assert!(!series_key(&name).is_empty());
    Ok(changed)
}

#[cfg(test)]
mod tests {
    use super::*;

    const T: &str = "2026-11-18T10:00:00Z";

    fn test_db() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().expect("temp dir");
        let mut conn = crate::open(&dir.path().join("booksmith.db")).expect("open");
        crate::migrate(&mut conn, Some(&dir.path().join("backups"))).expect("migrate");
        (dir, conn)
    }

    fn add(conn: &Connection, id: &str, file: &str, format: &str, origin: &str) {
        conn.execute(
            "INSERT INTO books (
                id, file_path, path_key, file_name, format, file_size, quick_hash,
                title, sort_title, origin, added_at, updated_at, status
             ) VALUES (?1, ?2, ?2, ?3, ?4, 1024, 'q:0000', ?5, ?5, ?6, ?7, ?7, 'ok')",
            params![
                id,
                format!("c:/{file}"),
                file,
                format,
                file.rsplit_once('.').map_or(file, |(stem, _)| stem),
                origin,
                T
            ],
        )
        .expect("insert");
    }

    fn progress(conn: &Connection, id: &str, percent: f64, opened: &str) {
        conn.execute(
            "INSERT INTO reading_progress (
                book_id, locator_json, anchored_hash, percent, page_label, updated_at
             ) VALUES (?1, '{\"v\":1,\"type\":\"comic\",\"page\":1}', 'q:0000', ?2, '1', ?3)",
            params![id, percent, opened],
        )
        .expect("progress");
        conn.execute(
            "UPDATE books SET last_opened_at = ?2 WHERE id = ?1",
            params![id, opened],
        )
        .expect("opened");
    }

    fn seed(conn: &Connection) {
        for (id, file) in [
            ("b1", "Berserk Vol. 1.cbz"),
            ("b2", "Berserk Vol. 2.cbz"),
            ("b10", "Berserk Vol. 10.cbz"),
        ] {
            add(conn, id, file, "cbz", "library");
        }
        add(conn, "x1", "Berserk Vol. 3.cbz", "cbz", "opened");
        add(conn, "solo", "Tek Kitap.cbz", "cbz", "library");
    }

    #[test]
    fn groups_come_from_the_library_rows_only() {
        let (_dir, conn) = test_db();
        seed(&conn);
        let groups = series_groups(&conn).expect("groups");
        assert_eq!(groups.len(), 1);
        let ids: Vec<&str> = groups[0]
            .members
            .iter()
            .map(|m| m.book_id.as_str())
            .collect();
        assert_eq!(
            ids,
            vec!["b1", "b2", "b10"],
            "doğal sıra; 'opened' kitap girmez"
        );

        conn.execute("UPDATE books SET status = 'removed' WHERE id = 'b10'", [])
            .expect("remove");
        let ids: Vec<String> = series_groups(&conn).expect("groups")[0]
            .members
            .iter()
            .map(|m| m.book_id.clone())
            .collect();
        assert_eq!(ids, vec!["b1", "b2"], "kaldırılan cilt kendiliğinden düşer");
    }

    #[test]
    fn progress_drives_finished_count_and_the_next_volume() {
        let (_dir, conn) = test_db();
        seed(&conn);
        progress(&conn, "b1", 1.0, "2026-11-10T10:00:00Z");
        progress(&conn, "b2", 1.0, "2026-11-12T10:00:00Z");
        let group = &series_groups(&conn).expect("groups")[0];
        assert_eq!(group.finished, 2);
        assert_eq!(group.next_book_id.as_deref(), Some("b10"));
        assert_eq!(group.last_read_at.as_deref(), Some("2026-11-12T10:00:00Z"));
    }

    #[test]
    fn opting_out_and_auto_are_persistent_and_reversible() {
        let (_dir, mut conn) = test_db();
        seed(&conn);
        set_book_series(&mut conn, "b2", &SeriesChoice::Off, T).expect("opt out");
        let ids: Vec<String> = series_groups(&conn).expect("groups")[0]
            .members
            .iter()
            .map(|m| m.book_id.clone())
            .collect();
        assert_eq!(ids, vec!["b1", "b10"]);
        let off: i64 = conn
            .query_row("SELECT series_off FROM books WHERE id = 'b2'", [], |r| {
                r.get(0)
            })
            .expect("flag");
        assert_eq!(off, 1);

        set_book_series(&mut conn, "b2", &SeriesChoice::Auto, T).expect("auto");
        assert_eq!(series_groups(&conn).expect("groups")[0].members.len(), 3);
    }

    #[test]
    fn a_manual_name_moves_a_book_into_another_series_with_its_volume() {
        let (_dir, mut conn) = test_db();
        seed(&conn);
        add(&conn, "m1", "Karışık Dosya.cbz", "cbz", "library");
        add(&conn, "m2", "Başka Dosya.cbz", "cbz", "library");
        for (id, volume) in [("m1", "07"), ("m2", "8.0")] {
            set_book_series(
                &mut conn,
                id,
                &SeriesChoice::Named {
                    name: "  Kızıl   Haritacı ".to_owned(),
                    volume: Some(volume.to_owned()),
                },
                T,
            )
            .expect("manual");
        }
        let groups = series_groups(&conn).expect("groups");
        let manual = groups
            .iter()
            .find(|group| group.key == "kizil haritaci")
            .expect("manual group");
        assert!(manual.manual);
        assert_eq!(manual.name, "Kızıl Haritacı");
        assert_eq!(
            manual.members.iter().map(|m| m.volume).collect::<Vec<_>>(),
            vec![Some(7.0), Some(8.0)]
        );
        let stored: Option<String> = conn
            .query_row("SELECT volume FROM books WHERE id = 'm2'", [], |r| r.get(0))
            .expect("volume");
        assert_eq!(stored.as_deref(), Some("8"), "cilt tek biçimde saklanır");
    }

    #[test]
    fn invalid_input_writes_nothing_and_missing_books_are_not_found() {
        let (_dir, mut conn) = test_db();
        seed(&conn);
        for bad in [
            SeriesChoice::Named {
                name: "   ".to_owned(),
                volume: None,
            },
            SeriesChoice::Named {
                name: "Ad".to_owned(),
                volume: Some("abc".to_owned()),
            },
        ] {
            assert!(matches!(
                set_book_series(&mut conn, "b1", &bad, T),
                Err(StoreError::Conflict(_))
            ));
        }
        let series: Option<String> = conn
            .query_row("SELECT series FROM books WHERE id = 'b1'", [], |r| r.get(0))
            .expect("series");
        assert_eq!(series, None);
        assert!(matches!(
            set_book_series(&mut conn, "nope", &SeriesChoice::Off, T),
            Err(StoreError::NotFound(_))
        ));
    }

    #[test]
    fn rename_applies_to_every_volume_atomically_and_keeps_volumes() {
        let (_dir, mut conn) = test_db();
        seed(&conn);
        let changed = rename_series(&mut conn, "berserk", "Kara Kılıçlı", T).expect("rename");
        assert_eq!(changed, 3);
        let groups = series_groups(&conn).expect("groups");
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].key, "kara kilicli");
        assert_eq!(groups[0].name, "Kara Kılıçlı");
        assert_eq!(
            groups[0]
                .members
                .iter()
                .map(|m| m.volume)
                .collect::<Vec<_>>(),
            vec![Some(1.0), Some(2.0), Some(10.0)],
            "cilt numaraları dosya adından sürer"
        );
        assert!(matches!(
            rename_series(&mut conn, "yok", "Ad", T),
            Err(StoreError::NotFound(_))
        ));
        assert!(matches!(
            rename_series(&mut conn, "kara kilicli", "  ", T),
            Err(StoreError::Conflict(_))
        ));
    }

    #[test]
    fn one_thousand_books_group_quickly() {
        // Grouping measurement for 1000 books: the threshold is kept very loose; the real time is measured separately.
        let (_dir, conn) = test_db();
        let tx = conn.unchecked_transaction().expect("tx");
        for series in 0..100 {
            for vol in 1..=10 {
                add(
                    &tx,
                    &format!("s{series:03}v{vol:02}"),
                    &format!("Seri {series} Vol. {vol}.cbz"),
                    "cbz",
                    "library",
                );
            }
        }
        tx.commit().expect("commit");
        let started = std::time::Instant::now();
        let groups = series_groups(&conn).expect("groups");
        let elapsed = started.elapsed();
        assert_eq!(groups.len(), 100);
        assert!(
            elapsed.as_millis() < 2000,
            "1000 kitap gruplaması {elapsed:?}"
        );
        eprintln!("series_groups(1000 books) = {elapsed:?}");
    }
}
