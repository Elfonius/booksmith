//! Shelves: `shelves` + `book_shelves`.
//!
//! The `shelves` table has no `name_fold` column; Turkish folding
//! (`booksmith_core::fold`) for ordering and name clashes is applied in this module on the Rust
//! side. Adding a column would split the migration from the schema.
//!
//! Books are never hard-deleted: "remove" is a soft delete that writes
//! `books.status='removed'`, so shelf membership and book preferences are kept.
//! A hard `DELETE` clears only the `book_shelves` rows, via CASCADE.

use booksmith_core::fold::fold;
use rusqlite::{Connection, OptionalExtension, Row, params};

use crate::StoreError;

/// A new shelf entry. `id`, `created_at` and `sort_order` come from the caller
/// (the existing store pattern: id and clock generation are the caller's job).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewShelf {
    pub id: String,
    pub name: String,
    pub sort_order: i64,
    pub created_at: String,
}

/// A shelf as read; `book_count` counts non-removed books.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Shelf {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub rule_json: Option<String>,
    pub sort_order: i64,
    pub created_at: String,
    pub book_count: i64,
}

/// A `books_in_shelf` row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShelfBook {
    pub book_id: String,
    pub added_at: String,
}

const SHELF_COLUMNS: &str = "s.id, s.name, s.kind, s.rule_json, s.sort_order, s.created_at";

/// Built-in system shelf IDs (`shelves.kind = 'system'`).
/// Membership is the union of format-matched library books and manually added `book_shelves` rows.
pub const SYSTEM_SHELF_BOOKS: &str = "sys-books";
pub const SYSTEM_SHELF_COMICS: &str = "sys-comics";
pub const SYSTEM_SHELF_ARTICLES: &str = "sys-articles";

const SYSTEM_SHELF_CREATED_AT: &str = "1970-01-01T00:00:00Z";

const SYSTEM_SHELVES: &[(&str, &str, i64)] = &[
    (SYSTEM_SHELF_BOOKS, "Books", -30),
    (SYSTEM_SHELF_COMICS, "Comics", -20),
    (SYSTEM_SHELF_ARTICLES, "Articles", -10),
];

/// Built-in system shelf UI names in EN and TR (`src/i18n/{en,tr}.ts` `lib.kind.*`).
/// Creating or renaming a manual shelf to a name that collides with these after `fold()`
/// returns `StoreError::Conflict`; pre-existing manual shelves are preserved.
const RESERVED_SYSTEM_SHELF_NAMES: &[&str] = &[
    "Books",
    "Comics",
    "Articles",
    "Kitap",
    "Çizgiroman",
    "Makale",
];

const SHELF_BOOK_COUNT_SQL: &str = "(SELECT COUNT(*) FROM books b
   WHERE b.status <> 'removed'
     AND (
       EXISTS (SELECT 1 FROM book_shelves bs WHERE bs.shelf_id = s.id AND bs.book_id = b.id)
       OR (s.id = 'sys-books' AND b.origin = 'library' AND b.format IN ('pdf', 'epub'))
       OR (s.id = 'sys-comics' AND b.origin = 'library' AND b.format IN ('cbz', 'cbr'))
       OR (s.id = 'sys-articles' AND b.origin = 'library' AND b.format = 'text')
     )) AS book_count";

fn is_system_shelf_id(shelf_id: &str) -> bool {
    matches!(
        shelf_id,
        SYSTEM_SHELF_BOOKS | SYSTEM_SHELF_COMICS | SYSTEM_SHELF_ARTICLES
    )
}

/// Ensures the built-in system shelves exist in the `shelves` table (idempotent).
/// After the first call it only performs a single `COUNT(*)` read without taking a write lock.
pub fn ensure_system_shelves(conn: &Connection) -> Result<(), StoreError> {
    let existing: i64 = conn.query_row(
        "SELECT COUNT(*) FROM shelves WHERE id IN (?1, ?2, ?3)",
        params![
            SYSTEM_SHELF_BOOKS,
            SYSTEM_SHELF_COMICS,
            SYSTEM_SHELF_ARTICLES
        ],
        |row| row.get(0),
    )?;
    if existing == SYSTEM_SHELVES.len() as i64 {
        return Ok(());
    }
    for (id, name, sort_order) in SYSTEM_SHELVES {
        conn.execute(
            "INSERT OR IGNORE INTO shelves (id, name, kind, rule_json, sort_order, created_at)
             VALUES (?1, ?2, 'system', NULL, ?3, ?4)",
            params![id, name, sort_order, SYSTEM_SHELF_CREATED_AT],
        )?;
    }
    Ok(())
}

/// Returns shelves (with book counts) ordered by `sort_order`, then Turkish-folded name,
/// then original name.
pub fn shelf_list(conn: &Connection) -> Result<Vec<Shelf>, StoreError> {
    ensure_system_shelves(conn)?;
    let sql = format!("SELECT {SHELF_COLUMNS}, {SHELF_BOOK_COUNT_SQL} FROM shelves s");
    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt
        .query_map([], row_to_shelf)?
        .collect::<Result<Vec<_>, _>>()?;
    sort_shelves(&mut rows);
    Ok(rows)
}

/// Creates a shelf. The name cannot be empty; a second name equal under `fold()`
/// returns [`StoreError::Conflict`] (`İstanbul` / `ISTANBUL` / `istanbul`).
pub fn shelf_create(conn: &Connection, shelf: &NewShelf) -> Result<Shelf, StoreError> {
    ensure_system_shelves(conn)?;
    validate_name(&shelf.name)?;
    ensure_name_is_free(conn, &shelf.name, None)?;
    conn.execute(
        "INSERT INTO shelves (id, name, kind, rule_json, sort_order, created_at)
         VALUES (?1, ?2, 'manual', NULL, ?3, ?4)",
        params![shelf.id, shelf.name, shelf.sort_order, shelf.created_at],
    )?;
    shelf_by_id(conn, &shelf.id)?.ok_or_else(|| StoreError::NotFound(format!("shelf {}", shelf.id)))
}

/// Renames a shelf; name clashes are checked with `fold()`.
/// Built-in (`kind = 'system'`) shelves cannot be renamed.
pub fn shelf_rename(conn: &Connection, id: &str, name: &str) -> Result<Shelf, StoreError> {
    ensure_system_shelves(conn)?;
    require_mutable_shelf(conn, id)?;
    validate_name(name)?;
    ensure_name_is_free(conn, name, Some(id))?;
    let changed = conn.execute(
        "UPDATE shelves SET name = ?2 WHERE id = ?1",
        params![id, name],
    )?;
    if changed == 0 {
        return Err(StoreError::NotFound(format!("shelf {id}")));
    }
    shelf_by_id(conn, id)?.ok_or_else(|| StoreError::NotFound(format!("shelf {id}")))
}

/// Deletes a shelf; the `book_shelves` rows go via CASCADE (book rows
/// are untouched). Built-in (`kind = 'system'`) shelves cannot be deleted.
pub fn shelf_delete(conn: &Connection, id: &str) -> Result<(), StoreError> {
    ensure_system_shelves(conn)?;
    require_mutable_shelf(conn, id)?;
    let changed = conn.execute("DELETE FROM shelves WHERE id = ?1", params![id])?;
    if changed == 0 {
        return Err(StoreError::NotFound(format!("shelf {id}")));
    }
    Ok(())
}

/// Adds a book to a shelf. The same membership is not written twice (idempotent).
pub fn shelf_add_book(
    conn: &Connection,
    shelf_id: &str,
    book_id: &str,
    added_at: &str,
) -> Result<(), StoreError> {
    ensure_system_shelves(conn)?;
    require_shelf(conn, shelf_id)?;
    require_book(conn, book_id)?;
    conn.execute(
        "INSERT INTO book_shelves (book_id, shelf_id, added_at)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(book_id, shelf_id) DO NOTHING",
        params![book_id, shelf_id, added_at],
    )?;
    Ok(())
}

/// Removes a book from a shelf; returns [`StoreError::Conflict`] if the book belongs to
/// a built-in system shelf by format, or [`StoreError::NotFound`] if there is no manual membership.
pub fn shelf_remove_book(
    conn: &Connection,
    shelf_id: &str,
    book_id: &str,
) -> Result<(), StoreError> {
    if book_matches_system_shelf(conn, shelf_id, book_id)? {
        return Err(StoreError::Conflict(format!(
            "book {book_id} belongs to system shelf {shelf_id} by format and cannot be removed"
        )));
    }
    let changed = conn.execute(
        "DELETE FROM book_shelves WHERE shelf_id = ?1 AND book_id = ?2",
        params![shelf_id, book_id],
    )?;
    if changed == 0 {
        return Err(StoreError::NotFound(format!(
            "book {book_id} is not in shelf {shelf_id}"
        )));
    }
    Ok(())
}

fn book_matches_system_shelf(
    conn: &Connection,
    shelf_id: &str,
    book_id: &str,
) -> Result<bool, StoreError> {
    if !is_system_shelf_id(shelf_id) {
        return Ok(false);
    }
    let matched: bool = conn.query_row(
        "SELECT EXISTS(
            SELECT 1 FROM books b
             WHERE b.id = ?1
               AND b.origin = 'library'
               AND (
                 (?2 = 'sys-books' AND b.format IN ('pdf', 'epub'))
                 OR (?2 = 'sys-comics' AND b.format IN ('cbz', 'cbr'))
                 OR (?2 = 'sys-articles' AND b.format = 'text')
               )
        )",
        params![book_id, shelf_id],
        |row| row.get(0),
    )?;
    Ok(matched)
}

/// The shelves a book is a member of (with the same ordering rule).
/// Built-in shelves combine format matches with manually added memberships.
pub fn shelves_for_book(conn: &Connection, book_id: &str) -> Result<Vec<Shelf>, StoreError> {
    ensure_system_shelves(conn)?;
    require_book(conn, book_id)?;
    let sql = format!(
        "SELECT {SHELF_COLUMNS}, {SHELF_BOOK_COUNT_SQL}
           FROM shelves s
           JOIN books b ON b.id = ?1
          WHERE EXISTS (SELECT 1 FROM book_shelves bs WHERE bs.shelf_id = s.id AND bs.book_id = ?1)
             OR (s.id = 'sys-books' AND b.origin = 'library' AND b.format IN ('pdf', 'epub'))
             OR (s.id = 'sys-comics' AND b.origin = 'library' AND b.format IN ('cbz', 'cbr'))
             OR (s.id = 'sys-articles' AND b.origin = 'library' AND b.format = 'text')"
    );
    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt
        .query_map(params![book_id], row_to_shelf)?
        .collect::<Result<Vec<_>, _>>()?;
    sort_shelves(&mut rows);
    Ok(rows)
}

/// Non-removed books on the shelf, in order of addition. A removed book's
/// membership is not deleted; it just does not appear in this list (it comes back on undo).
/// Built-in shelves return the union of format-matched books and manual memberships.
pub fn books_in_shelf(conn: &Connection, shelf_id: &str) -> Result<Vec<ShelfBook>, StoreError> {
    ensure_system_shelves(conn)?;
    require_shelf(conn, shelf_id)?;
    let sql = if is_system_shelf_id(shelf_id) {
        "SELECT b.id, COALESCE(bs.added_at, b.added_at) AS added_at
           FROM books b
           LEFT JOIN book_shelves bs ON bs.book_id = b.id AND bs.shelf_id = ?1
          WHERE b.status <> 'removed'
            AND (
              bs.book_id IS NOT NULL
              OR (?1 = 'sys-books' AND b.origin = 'library' AND b.format IN ('pdf', 'epub'))
              OR (?1 = 'sys-comics' AND b.origin = 'library' AND b.format IN ('cbz', 'cbr'))
              OR (?1 = 'sys-articles' AND b.origin = 'library' AND b.format = 'text')
            )
          ORDER BY COALESCE(bs.added_at, b.added_at), b.id"
    } else {
        "SELECT bs.book_id, bs.added_at
           FROM book_shelves bs
           JOIN books b ON b.id = bs.book_id
          WHERE bs.shelf_id = ?1 AND b.status <> 'removed'
          ORDER BY bs.added_at, bs.book_id"
    };
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt
        .query_map(params![shelf_id], |row| {
            Ok(ShelfBook {
                book_id: row.get(0)?,
                added_at: row.get(1)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

fn validate_name(name: &str) -> Result<(), StoreError> {
    if name.trim().is_empty() {
        return Err(StoreError::Conflict(
            "shelf name must not be empty".to_owned(),
        ));
    }
    Ok(())
}

/// A clash if another shelf has the same `fold()`; `except` excludes the shelf itself
/// when renaming.
fn ensure_name_is_free(
    conn: &Connection,
    name: &str,
    except: Option<&str>,
) -> Result<(), StoreError> {
    let wanted = fold(name);
    for reserved in RESERVED_SYSTEM_SHELF_NAMES {
        if fold(reserved) == wanted {
            return Err(StoreError::Conflict(format!(
                "shelf name {name:?} collides with built-in shelf {reserved:?} after fold()"
            )));
        }
    }
    let mut stmt = conn.prepare("SELECT id, name FROM shelves")?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    for (id, existing) in rows {
        if except == Some(id.as_str()) {
            continue;
        }
        if fold(&existing) == wanted {
            return Err(StoreError::Conflict(format!(
                "shelf name {name:?} collides with {existing:?} after fold()"
            )));
        }
    }
    Ok(())
}

fn require_mutable_shelf(conn: &Connection, shelf_id: &str) -> Result<(), StoreError> {
    let kind: Option<String> = conn
        .query_row(
            "SELECT kind FROM shelves WHERE id = ?1",
            params![shelf_id],
            |row| row.get(0),
        )
        .optional()?;
    match kind.as_deref() {
        None => Err(StoreError::NotFound(format!("shelf {shelf_id}"))),
        Some("system") => Err(StoreError::Conflict(format!(
            "system shelf {shelf_id} cannot be modified"
        ))),
        Some(_) => Ok(()),
    }
}

fn require_shelf(conn: &Connection, shelf_id: &str) -> Result<(), StoreError> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM shelves WHERE id = ?1)",
        params![shelf_id],
        |row| row.get(0),
    )?;
    if exists {
        Ok(())
    } else {
        Err(StoreError::NotFound(format!("shelf {shelf_id}")))
    }
}

fn require_book(conn: &Connection, book_id: &str) -> Result<(), StoreError> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM books WHERE id = ?1)",
        params![book_id],
        |row| row.get(0),
    )?;
    if exists {
        Ok(())
    } else {
        Err(StoreError::NotFound(format!("book {book_id}")))
    }
}

fn shelf_by_id(conn: &Connection, id: &str) -> Result<Option<Shelf>, StoreError> {
    let sql = format!(
        "SELECT {SHELF_COLUMNS}, {SHELF_BOOK_COUNT_SQL}
           FROM shelves s
          WHERE s.id = ?1"
    );
    Ok(conn.query_row(&sql, params![id], row_to_shelf).optional()?)
}

fn row_to_shelf(row: &Row<'_>) -> rusqlite::Result<Shelf> {
    Ok(Shelf {
        id: row.get(0)?,
        name: row.get(1)?,
        kind: row.get(2)?,
        rule_json: row.get(3)?,
        sort_order: row.get(4)?,
        created_at: row.get(5)?,
        book_count: row.get(6)?,
    })
}

/// `sort_order`, `fold(name)`, original name. `fold` drops Turkish letter information in search;
/// it is used here for ordering too, because there is no `name_fold` column
/// (small shelf lists; not a heavy query).
fn sort_shelves(rows: &mut [Shelf]) {
    rows.sort_by(|a, b| {
        a.sort_order
            .cmp(&b.sort_order)
            .then_with(|| fold(&a.name).cmp(&fold(&b.name)))
            .then_with(|| a.name.cmp(&b.name))
    });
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

    fn new_shelf(id: &str, name: &str, order: i64) -> NewShelf {
        NewShelf {
            id: id.to_owned(),
            name: name.to_owned(),
            sort_order: order,
            created_at: T.to_owned(),
        }
    }

    #[test]
    fn create_list_rename_and_delete_round_trip() {
        let (_dir, conn) = test_db();
        seed_book(&conn, "b1");
        seed_book(&conn, "b2");

        shelf_create(&conn, &new_shelf("s1", "Okunacaklar", 1)).expect("create s1");
        shelf_create(&conn, &new_shelf("s2", "Klasikler", 0)).expect("create s2");
        shelf_add_book(&conn, "s1", "b1", T).expect("add b1");
        shelf_add_book(&conn, "s1", "b2", T).expect("add b2");

        let shelves: Vec<Shelf> = shelf_list(&conn)
            .expect("list")
            .into_iter()
            .filter(|s| s.kind == "manual")
            .collect();
        assert_eq!(
            shelves.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
            ["s2", "s1"],
            "sort_order first"
        );
        assert_eq!(shelves[1].book_count, 2);
        assert_eq!(shelves[1].kind, "manual");
        assert_eq!(shelves[1].rule_json, None);

        let renamed = shelf_rename(&conn, "s1", "Okundu").expect("rename");
        assert_eq!(renamed.name, "Okundu");
        assert_eq!(renamed.book_count, 2);

        shelf_remove_book(&conn, "s1", "b1").expect("remove book");
        let books = books_in_shelf(&conn, "s1").expect("books");
        assert_eq!(books.len(), 1);
        assert_eq!(books[0].book_id, "b2");

        shelf_delete(&conn, "s2").expect("delete");
        let shelves: Vec<Shelf> = shelf_list(&conn)
            .expect("list after delete")
            .into_iter()
            .filter(|s| s.kind == "manual")
            .collect();
        assert_eq!(shelves.len(), 1);
        assert_eq!(shelves[0].id, "s1");
    }

    #[test]
    fn turkish_fold_sorts_and_rejects_collisions() {
        let (_dir, conn) = test_db();
        shelf_create(&conn, &new_shelf("s1", "İstanbul", 0)).expect("create İstanbul");
        // Renaming oneself with different letter case is not a clash.
        assert_eq!(
            shelf_rename(&conn, "s1", "ISTANBUL")
                .expect("case-only rename")
                .name,
            "ISTANBUL"
        );
        shelf_rename(&conn, "s1", "İstanbul").expect("rename back");
        // Same fold: dotted İ, ASCII I and lowercase ı fall to the same key.
        for name in ["ISTANBUL", "istanbul"] {
            match shelf_create(&conn, &new_shelf("sx", name, 0)) {
                Err(StoreError::Conflict(message)) => {
                    assert!(
                        message.contains("collides"),
                        "unexpected message: {message}"
                    );
                }
                other => panic!("{name} must collide, got {other:?}"),
            }
        }

        // Ordering: fold("Çiçek") = "cicek", fold("İstanbul") = "istanbul",
        // fold("Sabah") = "sabah", fold("Şeker") = "seker".
        shelf_create(&conn, &new_shelf("s2", "Şeker", 0)).expect("create Şeker");
        shelf_create(&conn, &new_shelf("s3", "Sabah", 0)).expect("create Sabah");
        shelf_create(&conn, &new_shelf("s4", "Çiçek", 0)).expect("create Çiçek");
        let names: Vec<String> = shelf_list(&conn)
            .expect("list")
            .into_iter()
            .filter(|s| s.kind == "manual")
            .map(|s| s.name)
            .collect();
        assert_eq!(
            names,
            ["Çiçek", "İstanbul", "Sabah", "Şeker"],
            "fold order across Turkish letters"
        );
    }

    #[test]
    fn empty_and_duplicate_names_are_rejected_without_writing() {
        let (_dir, conn) = test_db();
        assert!(matches!(
            shelf_create(&conn, &new_shelf("s1", "   ", 0)),
            Err(StoreError::Conflict(_))
        ));
        shelf_create(&conn, &new_shelf("s2", "Raf", 0)).expect("create");
        assert!(matches!(
            shelf_create(&conn, &new_shelf("s3", "raf", 0)),
            Err(StoreError::Conflict(_))
        ));
        assert_eq!(
            shelf_list(&conn)
                .expect("list")
                .into_iter()
                .filter(|s| s.kind == "manual")
                .count(),
            1
        );
    }

    #[test]
    fn memberships_are_idempotent_and_errors_are_explicit() {
        let (_dir, conn) = test_db();
        seed_book(&conn, "b1");
        shelf_create(&conn, &new_shelf("s1", "Raf", 0)).expect("create");

        shelf_add_book(&conn, "s1", "b1", T).expect("first add");
        shelf_add_book(&conn, "s1", "b1", T).expect("second add is a no-op");
        let books = books_in_shelf(&conn, "s1").expect("books");
        assert_eq!(books.len(), 1);

        assert!(matches!(
            shelf_add_book(&conn, "s1", "ghost", T),
            Err(StoreError::NotFound(_))
        ));
        assert!(matches!(
            shelf_add_book(&conn, "ghost", "b1", T),
            Err(StoreError::NotFound(_))
        ));
        shelf_remove_book(&conn, "s1", "b1").expect("remove membership");
        assert!(matches!(
            shelf_remove_book(&conn, "s1", "b1"),
            Err(StoreError::NotFound(_))
        ));
        assert!(matches!(
            shelves_for_book(&conn, "ghost"),
            Err(StoreError::NotFound(_))
        ));
        assert!(matches!(
            books_in_shelf(&conn, "ghost"),
            Err(StoreError::NotFound(_))
        ));
        assert!(matches!(
            shelf_rename(&conn, "ghost", "Yeni"),
            Err(StoreError::NotFound(_))
        ));
        assert!(matches!(
            shelf_delete(&conn, "ghost"),
            Err(StoreError::NotFound(_))
        ));
    }

    #[test]
    fn shelf_membership_survives_soft_remove_and_restore_and_cascades_on_hard_delete() {
        let (_dir, conn) = test_db();
        seed_book(&conn, "b1");
        seed_book(&conn, "b2");
        shelf_create(&conn, &new_shelf("s1", "Raf", 0)).expect("create");
        shelf_add_book(&conn, "s1", "b1", T).expect("add b1");
        shelf_add_book(&conn, "s1", "b2", T).expect("add b2");

        crate::books::remove(&conn, "b1").expect("soft remove");
        assert_eq!(
            books_in_shelf(&conn, "s1").expect("books").len(),
            1,
            "a removed book is hidden from the shelf listing"
        );
        assert_eq!(
            shelf_list(&conn)
                .expect("list")
                .into_iter()
                .find(|s| s.id == "s1")
                .expect("s1")
                .book_count,
            1,
            "counts visible books only"
        );
        // The membership row remains: on undo the shelf membership comes back.
        let memberships: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM book_shelves WHERE shelf_id = 's1'",
                [],
                |row| row.get(0),
            )
            .expect("count memberships");
        assert_eq!(memberships, 2);

        crate::books::restore(&conn, "b1").expect("restore");
        assert_eq!(books_in_shelf(&conn, "s1").expect("books").len(), 2);
        assert_eq!(
            shelf_list(&conn)
                .expect("list")
                .into_iter()
                .find(|s| s.id == "s1")
                .expect("s1")
                .book_count,
            2
        );

        // b2 has no progress/notes; a hard delete takes away only the membership via CASCADE.
        conn.execute("DELETE FROM books WHERE id = 'b2'", [])
            .expect("hard delete a book without v2 children");
        assert_eq!(books_in_shelf(&conn, "s1").expect("books").len(), 1);
        let memberships: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM book_shelves WHERE book_id = 'b2'",
                [],
                |row| row.get(0),
            )
            .expect("count b2 memberships");
        assert_eq!(memberships, 0, "book_shelves cascades on hard delete");
    }

    #[test]
    fn shelves_for_book_lists_memberships_with_counts() {
        let (_dir, conn) = test_db();
        seed_book(&conn, "b1");
        shelf_create(&conn, &new_shelf("s1", "A", 0)).expect("create s1");
        shelf_create(&conn, &new_shelf("s2", "B", 1)).expect("create s2");
        shelf_add_book(&conn, "s1", "b1", T).expect("add s1");
        shelf_add_book(&conn, "s2", "b1", T).expect("add s2");

        let shelves: Vec<Shelf> = shelves_for_book(&conn, "b1")
            .expect("shelves")
            .into_iter()
            .filter(|s| s.kind == "manual")
            .collect();
        assert_eq!(
            shelves.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
            ["s1", "s2"]
        );
        assert!(shelves.iter().all(|s| s.book_count == 1));
    }

    #[test]
    fn deleting_a_shelf_cascades_memberships_but_keeps_books() {
        let (_dir, conn) = test_db();
        seed_book(&conn, "b1");
        shelf_create(&conn, &new_shelf("s1", "Raf", 0)).expect("create");
        shelf_add_book(&conn, "s1", "b1", T).expect("add");
        shelf_delete(&conn, "s1").expect("delete shelf");

        let books: i64 = conn
            .query_row("SELECT COUNT(*) FROM books", [], |row| row.get(0))
            .expect("count books");
        let memberships: i64 = conn
            .query_row("SELECT COUNT(*) FROM book_shelves", [], |row| row.get(0))
            .expect("count memberships");
        assert_eq!(books, 1, "shelf deletion never touches books");
        assert_eq!(memberships, 0, "book_shelves cascades");
    }

    fn seed_book_with_format(conn: &Connection, id: &str, format: &str) {
        conn.execute(
            "INSERT INTO books (
                id, file_path, path_key, file_name, format, file_size, quick_hash,
                title, sort_title, added_at, updated_at
             ) VALUES (?1, ?2, ?3, ?4, ?5, 1024, ?6, ?7, ?8, ?9, ?9)",
            params![
                id,
                format!("C:/books/{id}.{format}"),
                format!("c:/books/{id}.{format}"),
                format!("{id}.{format}"),
                format,
                format!("quick-{id}"),
                format!("Book {id}"),
                format!("book {id}"),
                T,
            ],
        )
        .expect("seed book with format");
    }

    #[test]
    fn system_shelves_combine_format_matches_and_manual_memberships() {
        let (_dir, conn) = test_db();
        seed_book_with_format(&conn, "b-pdf", "pdf");
        seed_book_with_format(&conn, "b-cbz", "cbz");
        seed_book_with_format(&conn, "b-txt", "text");

        let list = shelf_list(&conn).expect("list");
        let system_ids: Vec<&str> = list
            .iter()
            .filter(|s| s.kind == "system")
            .map(|s| s.id.as_str())
            .collect();
        assert_eq!(
            system_ids,
            ["sys-books", "sys-comics", "sys-articles"],
            "built-in system shelves exist in canonical order"
        );

        // Automatic format matching: CBZ in Comics, text in Articles.
        assert_eq!(
            books_in_shelf(&conn, "sys-comics")
                .expect("comics")
                .iter()
                .map(|b| b.book_id.as_str())
                .collect::<Vec<_>>(),
            ["b-cbz"]
        );
        assert_eq!(
            books_in_shelf(&conn, "sys-articles")
                .expect("articles")
                .iter()
                .map(|b| b.book_id.as_str())
                .collect::<Vec<_>>(),
            ["b-txt"]
        );

        // Manual addition: a PDF book can be added to Comics and Articles persistently.
        shelf_add_book(&conn, "sys-comics", "b-pdf", T).expect("add pdf to comics");
        shelf_add_book(&conn, "sys-articles", "b-pdf", T).expect("add pdf to articles");

        let comics_ids: Vec<String> = books_in_shelf(&conn, "sys-comics")
            .expect("comics after add")
            .into_iter()
            .map(|b| b.book_id)
            .collect();
        assert!(comics_ids.contains(&"b-cbz".to_owned()));
        assert!(comics_ids.contains(&"b-pdf".to_owned()));
        assert_eq!(comics_ids.len(), 2);

        let articles_ids: Vec<String> = books_in_shelf(&conn, "sys-articles")
            .expect("articles after add")
            .into_iter()
            .map(|b| b.book_id)
            .collect();
        assert!(articles_ids.contains(&"b-txt".to_owned()));
        assert!(articles_ids.contains(&"b-pdf".to_owned()));
        assert_eq!(articles_ids.len(), 2);

        let pdf_shelves: Vec<String> = shelves_for_book(&conn, "b-pdf")
            .expect("shelves for pdf")
            .into_iter()
            .map(|s| s.id)
            .collect();
        assert_eq!(pdf_shelves, ["sys-books", "sys-comics", "sys-articles"]);

        // Built-in shelves cannot be renamed or deleted.
        assert!(matches!(
            shelf_rename(&conn, "sys-comics", "Yeni"),
            Err(StoreError::Conflict(_))
        ));
        assert!(matches!(
            shelf_delete(&conn, "sys-articles"),
            Err(StoreError::Conflict(_))
        ));
    }

    #[test]
    fn removing_format_matched_book_from_system_shelf_returns_conflict_while_manual_succeeds() {
        let (_dir, conn) = test_db();
        seed_book_with_format(&conn, "b-pdf", "pdf");
        seed_book_with_format(&conn, "b-cbz", "cbz");
        seed_book_with_format(&conn, "b-txt", "text");

        // Format-matched books on built-in shelves cannot be removed (Conflict).
        for (shelf_id, book_id) in [
            (SYSTEM_SHELF_BOOKS, "b-pdf"),
            (SYSTEM_SHELF_COMICS, "b-cbz"),
            (SYSTEM_SHELF_ARTICLES, "b-txt"),
        ] {
            match shelf_remove_book(&conn, shelf_id, book_id) {
                Err(StoreError::Conflict(msg)) => {
                    assert!(msg.contains("format"), "unexpected message: {msg}");
                }
                other => panic!("{book_id} in {shelf_id} must return Conflict, got {other:?}"),
            }
        }

        // Even if a format-matched book was also added manually, it cannot be removed.
        shelf_add_book(&conn, SYSTEM_SHELF_BOOKS, "b-pdf", T).expect("add manual row");
        assert!(matches!(
            shelf_remove_book(&conn, SYSTEM_SHELF_BOOKS, "b-pdf"),
            Err(StoreError::Conflict(_))
        ));

        // Manually added (non-matching format) membership removes normally; second attempt returns NotFound.
        shelf_add_book(&conn, SYSTEM_SHELF_COMICS, "b-pdf", T).expect("add pdf to comics");
        shelf_remove_book(&conn, SYSTEM_SHELF_COMICS, "b-pdf").expect("remove manual membership");
        assert!(
            !books_in_shelf(&conn, SYSTEM_SHELF_COMICS)
                .expect("comics")
                .iter()
                .any(|b| b.book_id == "b-pdf")
        );
        assert!(matches!(
            shelf_remove_book(&conn, SYSTEM_SHELF_COMICS, "b-pdf"),
            Err(StoreError::NotFound(_))
        ));
    }

    #[test]
    fn creating_or_renaming_manual_shelf_with_built_in_name_en_or_tr_returns_conflict() {
        let (_dir, conn) = test_db();
        for reserved in [
            "Books",
            "books",
            "BOOKS",
            "Comics",
            "Articles",
            "Kitap",
            "KİTAP",
            "kitap",
            "Çizgiroman",
            "CIZGIROMAN",
            "Makale",
            "MAKALE",
        ] {
            assert!(
                matches!(
                    shelf_create(&conn, &new_shelf("sx", reserved, 0)),
                    Err(StoreError::Conflict(_))
                ),
                "{reserved:?} must collide with built-in shelf name"
            );
        }

        shelf_create(&conn, &new_shelf("s-ok", "Favoriler", 0)).expect("create normal shelf");
        assert!(matches!(
            shelf_rename(&conn, "s-ok", "Çizgiroman"),
            Err(StoreError::Conflict(_))
        ));
        assert!(matches!(
            shelf_rename(&conn, "s-ok", "Books"),
            Err(StoreError::Conflict(_))
        ));
    }

    #[test]
    fn preexisting_manual_shelf_with_built_in_name_is_preserved_without_data_loss() {
        let (_dir, conn) = test_db();
        seed_book_with_format(&conn, "b-pdf", "pdf");
        // Manual shelves that existed before system shelves were seeded.
        conn.execute(
            "INSERT INTO shelves (id, name, kind, rule_json, sort_order, created_at)
             VALUES ('legacy-1', 'Kitap', 'manual', NULL, 0, ?1),
                    ('legacy-2', 'Books', 'manual', NULL, 1, ?1)",
            params![T],
        )
        .expect("insert legacy manual shelves");
        conn.execute(
            "INSERT INTO book_shelves (book_id, shelf_id, added_at) VALUES ('b-pdf', 'legacy-1', ?1)",
            params![T],
        )
        .expect("insert legacy membership");

        let list = shelf_list(&conn).expect("list");
        assert!(
            list.iter()
                .any(|s| s.id == SYSTEM_SHELF_BOOKS && s.kind == "system")
        );
        assert!(
            list.iter()
                .any(|s| s.id == "legacy-1" && s.kind == "manual" && s.book_count == 1)
        );
        assert!(
            list.iter()
                .any(|s| s.id == "legacy-2" && s.kind == "manual")
        );
        assert_eq!(
            books_in_shelf(&conn, "legacy-1")
                .expect("legacy books")
                .iter()
                .map(|b| b.book_id.as_str())
                .collect::<Vec<_>>(),
            ["b-pdf"]
        );
    }
}
