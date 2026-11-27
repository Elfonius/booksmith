//! Library folders (`library_roots`): the list of book folders the user
//! pointed to with "Add folder".
//!
//! This table stores only **which folders are watched**. Book files are untouched
//! (the store does no file access). Removing a folder only deletes the row: books, notes and
//! progress stay as they are; the folder is simply no longer "watched". Book-folder membership is
//! derived by path prefix ([`count_books_under`]); no column is added to the `books` table.
//!
//! `path_key` is for identity (the same normalized spelling as `books.path_key`, UNIQUE: the same
//! folder is not added twice); `path` is for display to the user.

use rusqlite::{Connection, OptionalExtension, Row, params};

use crate::StoreError;

/// A `library_roots` row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LibraryRoot {
    pub id: String,
    /// For display, as is.
    pub path: String,
    /// Path normalized for identity.
    pub path_key: String,
    pub added_at: String,
    /// Last scan/check (RFC 3339 UTC); `None` if never scanned.
    pub last_scan_at: Option<String>,
}

const ROOT_COLUMNS: &str = "id, path, path_key, added_at, last_scan_at";

fn row_to_root(row: &Row<'_>) -> rusqlite::Result<LibraryRoot> {
    Ok(LibraryRoot {
        id: row.get(0)?,
        path: row.get(1)?,
        path_key: row.get(2)?,
        added_at: row.get(3)?,
        last_scan_at: row.get(4)?,
    })
}

/// Adds the folder. If the same `path_key` is already registered the existing row is returned (idempotent; no second row
/// and no error): confirming "Add folder" twice is harmless.
pub fn add_root(
    conn: &Connection,
    id: &str,
    path: &str,
    path_key: &str,
    now: &str,
) -> Result<LibraryRoot, StoreError> {
    conn.execute(
        "INSERT INTO library_roots (id, path, path_key, added_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(path_key) DO NOTHING",
        params![id, path, path_key, now],
    )?;
    let sql = format!("SELECT {ROOT_COLUMNS} FROM library_roots WHERE path_key = ?1");
    Ok(conn.query_row(&sql, params![path_key], row_to_root)?)
}

/// A single folder by id; `None` if absent.
pub fn root_by_id(conn: &Connection, id: &str) -> Result<Option<LibraryRoot>, StoreError> {
    let sql = format!("SELECT {ROOT_COLUMNS} FROM library_roots WHERE id = ?1");
    Ok(conn.query_row(&sql, params![id], row_to_root).optional()?)
}

/// All folders, in order of addition (oldest first), ties by id.
pub fn list_roots(conn: &Connection) -> Result<Vec<LibraryRoot>, StoreError> {
    let sql = format!("SELECT {ROOT_COLUMNS} FROM library_roots ORDER BY added_at, id");
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt
        .query_map([], row_to_root)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// Stops watching the folder: **only deletes the row**. Does not touch books, notes or progress.
/// `true` if the row existed.
pub fn remove_root(conn: &Connection, id: &str) -> Result<bool, StoreError> {
    let changed = conn.execute("DELETE FROM library_roots WHERE id = ?1", params![id])?;
    Ok(changed > 0)
}

/// Writes the last scan time. `NotFound` if the folder does not exist.
pub fn touch_root_scan(conn: &Connection, id: &str, now: &str) -> Result<(), StoreError> {
    let changed = conn.execute(
        "UPDATE library_roots SET last_scan_at = ?2 WHERE id = ?1",
        params![id, now],
    )?;
    if changed == 0 {
        return Err(StoreError::NotFound("library root".to_owned()));
    }
    Ok(())
}

/// Number of (non-removed, `origin='library'`) books under the folder. Membership is found by `path_key`
/// prefix: every book starting with `root_key` + `\`. The prefix comparison is done
/// with `substr` (`LIKE` wildcard characters `%`/`_` can appear in path names).
pub fn count_books_under(conn: &Connection, root_key: &str) -> Result<u32, StoreError> {
    // Windows keys use `\`; macOS/Linux keys are absolute POSIX paths using `/`.
    let sep = if root_key.starts_with('/') { '/' } else { '\\' };
    let prefix = format!("{}{sep}", root_key.trim_end_matches(sep));
    Ok(conn.query_row(
        "SELECT COUNT(*) FROM books
         WHERE origin = 'library' AND status <> 'removed'
           AND substr(path_key, 1, length(?1)) = ?1",
        params![prefix],
        |row| row.get(0),
    )?)
}

#[cfg(test)]
mod tests {
    use super::*;

    const T: &str = "2026-11-18T10:00:00Z";

    fn test_db() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().expect("temp dir");
        let mut conn = crate::open(&dir.path().join("booksmith.db")).expect("open");
        crate::migrate(&mut conn, None).expect("migrate");
        (dir, conn)
    }

    fn put_book(conn: &Connection, id: &str, path_key: &str, origin: &str) {
        conn.execute(
            "INSERT INTO books (
                id, file_path, path_key, file_name, format, file_size, quick_hash,
                title, sort_title, added_at, updated_at, origin
             ) VALUES (?1, ?2, ?3, 'k.pdf', 'pdf', 10, 'q:1', 'K', 'K', ?4, ?4, ?5)",
            params![id, path_key, path_key, T, origin],
        )
        .expect("book");
    }

    #[test]
    fn add_list_and_remove_round_trip() {
        let (_dir, conn) = test_db();
        let first = add_root(&conn, "r1", "D:\\Kitaplar", "d:\\kitaplar", T).expect("add");
        assert_eq!(first.path, "D:\\Kitaplar");
        assert_eq!(first.last_scan_at, None);
        add_root(
            &conn,
            "r2",
            "E:\\Roman",
            "e:\\roman",
            "2026-11-18T11:00:00Z",
        )
        .expect("add 2");

        let listed = list_roots(&conn).expect("list");
        let ids: Vec<&str> = listed.iter().map(|root| root.id.as_str()).collect();
        assert_eq!(ids, ["r1", "r2"]);

        assert!(remove_root(&conn, "r1").expect("remove"));
        assert!(!remove_root(&conn, "r1").expect("second remove is a no-op"));
        assert_eq!(list_roots(&conn).expect("list").len(), 1);
    }

    #[test]
    fn adding_the_same_folder_twice_is_idempotent() {
        let (_dir, conn) = test_db();
        let first = add_root(&conn, "r1", "D:\\Kitaplar", "d:\\kitaplar", T).expect("add");
        let again = add_root(
            &conn,
            "r9",
            "d:/KITAPLAR",
            "d:\\kitaplar",
            "2026-12-01T00:00:00Z",
        )
        .expect("add again");
        assert_eq!(
            again.id, first.id,
            "no second row, the first one is returned"
        );
        assert_eq!(again.added_at, T);
        assert_eq!(list_roots(&conn).expect("list").len(), 1);
    }

    #[test]
    fn removing_a_root_keeps_books_notes_and_progress() {
        let (_dir, mut conn) = test_db();
        add_root(&conn, "r1", "D:\\Kitaplar", "d:\\kitaplar", T).expect("add");
        put_book(&conn, "b1", "d:\\kitaplar\\a.pdf", "library");
        crate::annotations::insert_annotation(
            &mut conn,
            &crate::annotations::NewAnnotation {
                id: "n1".to_owned(),
                book_id: "b1".to_owned(),
                kind: "highlight".to_owned(),
                locator_json: r#"{"v":1,"type":"pdf","page":1}"#.to_owned(),
                anchored_hash: "q:1".to_owned(),
                quote: Some("Işık".to_owned()),
                note: Some("not".to_owned()),
                color: None,
                style: None,
                created_at: T.to_owned(),
                updated_at: T.to_owned(),
            },
        )
        .expect("note");

        assert!(remove_root(&conn, "r1").expect("remove"));

        let books: i64 = conn
            .query_row("SELECT COUNT(*) FROM books", [], |row| row.get(0))
            .expect("books");
        let notes: i64 = conn
            .query_row("SELECT COUNT(*) FROM annotations", [], |row| row.get(0))
            .expect("notes");
        assert_eq!((books, notes), (1, 1), "only the root row is gone");
    }

    #[test]
    fn touch_scan_writes_the_time_and_refuses_unknown_roots() {
        let (_dir, conn) = test_db();
        add_root(&conn, "r1", "D:\\Kitaplar", "d:\\kitaplar", T).expect("add");
        touch_root_scan(&conn, "r1", "2026-11-19T08:00:00Z").expect("touch");
        let root = root_by_id(&conn, "r1").expect("read").expect("root");
        assert_eq!(root.last_scan_at.as_deref(), Some("2026-11-19T08:00:00Z"));
        match touch_root_scan(&conn, "yok", T) {
            Err(StoreError::NotFound(_)) => {}
            other => panic!("expected NotFound, got {other:?}"),
        }
    }

    #[test]
    fn book_count_uses_a_path_prefix_with_a_separator_and_ignores_wildcards() {
        let (_dir, conn) = test_db();
        put_book(&conn, "a", "d:\\kitaplar\\a.pdf", "library");
        put_book(&conn, "b", "d:\\kitaplar\\alt\\b.pdf", "library");
        put_book(&conn, "c", "d:\\kitaplar2\\c.pdf", "library");
        put_book(&conn, "d", "d:\\kitaplar\\d.pdf", "opened");
        put_book(&conn, "e", "d:\\k%\\e.pdf", "library");
        conn.execute("UPDATE books SET status = 'removed' WHERE id = 'b'", [])
            .expect("remove b");

        assert_eq!(count_books_under(&conn, "d:\\kitaplar").expect("count"), 1);
        assert_eq!(
            count_books_under(&conn, "d:\\kitaplar\\").expect("trailing"),
            1
        );
        assert_eq!(
            count_books_under(&conn, "d:\\k%").expect("wildcard is literal"),
            1
        );
        assert_eq!(
            count_books_under(&conn, "d:\\k").expect("prefix needs a separator"),
            0
        );
    }

    #[test]
    fn posix_root_keys_count_books_under_a_slash_prefix() {
        let (_dir, conn) = test_db();
        put_book(&conn, "a", "/users/x/kitaplar/a.pdf", "library");
        put_book(&conn, "b", "/users/x/kitaplar2/b.pdf", "library");
        assert_eq!(
            count_books_under(&conn, "/users/x/kitaplar").expect("count"),
            1
        );
        assert_eq!(
            count_books_under(&conn, "/users/x/kitaplar/").expect("trailing"),
            1
        );
    }
}
