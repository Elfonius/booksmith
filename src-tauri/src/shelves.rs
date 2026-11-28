//! Shelf commands (`shelves` + `book_shelves`): create, rename,
//! delete, list; add/remove a book to/from a shelf; a book's shelves; the books
//! on a shelf.
//!
//! These are thin wrappers: the business rules (name collision via Turkish `fold()`, preserving a removed
//! book's membership, ordering) live in `booksmith-store::shelves`; here
//! only the id format and name cleanup are validated and errors are mapped to IPC codes:
//! `invalid-argument` (id/name invalid), `not-found`, `conflict` (name collision),
//! `internal`. Each command is `async` and runs under the DB lock on Tauri's blocking
//! pool; file existence of the books on a shelf is
//! queried after the lock is released.

use std::sync::Arc;

use booksmith_core::ipc::{BookSummary, IpcError, ShelfSummary};
use booksmith_store::books::{BookRow, book_by_id, clean_metadata_text, with_progress};
use booksmith_store::shelves::{self as store, NewShelf, Shelf};
use rusqlite::Connection;
use tauri::State;
use uuid::Uuid;

use crate::library::{
    AppState, file_present, make_ipc_error, run_blocking, summaries_from_rows,
    v3_store_error_to_ipc, valid_book_id, with_db,
};

/// Maximum length of a shelf name (Unicode characters).
pub const MAX_SHELF_NAME_CHARS: usize = 80;

fn invalid(message: &str) -> IpcError {
    make_ipc_error("invalid-argument", message)
}

fn shelf_error(error: booksmith_store::StoreError) -> IpcError {
    v3_store_error_to_ipc(error, "shelf")
}

fn require_id(id: &str, what: &str) -> Result<(), IpcError> {
    if valid_book_id(id) {
        Ok(())
    } else {
        Err(invalid(&format!("The {what} id is not valid.")))
    }
}

/// Name cleanup: control characters/consecutive spaces become a single space, the ends are trimmed,
/// at most [`MAX_SHELF_NAME_CHARS`] characters; an empty name is rejected.
fn clean_shelf_name(raw: &str) -> Result<String, IpcError> {
    let name = clean_metadata_text(raw, MAX_SHELF_NAME_CHARS);
    if name.is_empty() {
        Err(invalid("The shelf name must not be empty."))
    } else {
        Ok(name)
    }
}

fn to_summary(shelf: &Shelf) -> ShelfSummary {
    ShelfSummary {
        id: shelf.id.clone(),
        name: shelf.name.clone(),
        kind: shelf.kind.clone(),
        sort_order: shelf.sort_order,
        created_at: shelf.created_at.clone(),
        book_count: u32::try_from(shelf.book_count).unwrap_or(0),
    }
}

/// The pure core of `shelf_list`.
pub fn shelf_list_in(conn: &Connection) -> Result<Vec<ShelfSummary>, IpcError> {
    Ok(store::shelf_list(conn)
        .map_err(shelf_error)?
        .iter()
        .map(to_summary)
        .collect())
}

/// The pure core of `shelf_create`: the new shelf goes to the end of the list (`sort_order = max + 1`).
pub fn shelf_create_in(conn: &Connection, name: &str) -> Result<ShelfSummary, IpcError> {
    let name = clean_shelf_name(name)?;
    let next_order = store::shelf_list(conn)
        .map_err(shelf_error)?
        .iter()
        .map(|shelf| shelf.sort_order)
        .max()
        .map_or(0, |max| max.max(-1).saturating_add(1));
    let shelf = store::shelf_create(
        conn,
        &NewShelf {
            id: Uuid::now_v7().to_string(),
            name,
            sort_order: next_order,
            created_at: booksmith_import::utc_now_rfc3339(),
        },
    )
    .map_err(shelf_error)?;
    Ok(to_summary(&shelf))
}

/// The pure core of `shelf_rename`.
pub fn shelf_rename_in(
    conn: &Connection,
    shelf_id: &str,
    name: &str,
) -> Result<ShelfSummary, IpcError> {
    require_id(shelf_id, "shelf")?;
    let name = clean_shelf_name(name)?;
    let shelf = store::shelf_rename(conn, shelf_id, &name).map_err(shelf_error)?;
    // `book_count` is re-read: the rename return carries the count.
    Ok(to_summary(&shelf))
}

/// The pure core of `shelf_delete`: books are not touched, only the memberships go.
pub fn shelf_delete_in(conn: &Connection, shelf_id: &str) -> Result<(), IpcError> {
    require_id(shelf_id, "shelf")?;
    store::shelf_delete(conn, shelf_id).map_err(shelf_error)
}

/// The pure core of `shelf_add_book` (idempotent).
pub fn shelf_add_book_in(conn: &Connection, shelf_id: &str, book_id: &str) -> Result<(), IpcError> {
    require_id(shelf_id, "shelf")?;
    require_id(book_id, "book")?;
    store::shelf_add_book(
        conn,
        shelf_id,
        book_id,
        &booksmith_import::utc_now_rfc3339(),
    )
    .map_err(shelf_error)
}

/// The pure core of `shelf_remove_book`; `not-found` if there is no membership.
pub fn shelf_remove_book_in(
    conn: &Connection,
    shelf_id: &str,
    book_id: &str,
) -> Result<(), IpcError> {
    require_id(shelf_id, "shelf")?;
    require_id(book_id, "book")?;
    store::shelf_remove_book(conn, shelf_id, book_id).map_err(shelf_error)
}

/// The pure core of `shelves_for_book`.
pub fn shelves_for_book_in(
    conn: &Connection,
    book_id: &str,
) -> Result<Vec<ShelfSummary>, IpcError> {
    require_id(book_id, "book")?;
    Ok(store::shelves_for_book(conn, book_id)
        .map_err(shelf_error)?
        .iter()
        .map(to_summary)
        .collect())
}

/// The DB stage of `shelf_books`: the non-removed books on the shelf (in the order added)
/// and their progress. File existence is not queried (see [`shelf_books_in`]).
pub fn shelf_book_rows_in(conn: &Connection, shelf_id: &str) -> Result<Vec<BookRow>, IpcError> {
    require_id(shelf_id, "shelf")?;
    let mut books = Vec::new();
    for member in store::books_in_shelf(conn, shelf_id).map_err(shelf_error)? {
        if let Some(book) = book_by_id(conn, &member.book_id).map_err(shelf_error)? {
            books.push(book);
        }
    }
    with_progress(conn, books).map_err(shelf_error)
}

/// The single-piece pure core of `shelf_books` (tests): file existence from the real disk.
pub fn shelf_books_in(conn: &Connection, shelf_id: &str) -> Result<Vec<BookSummary>, IpcError> {
    let rows = shelf_book_rows_in(conn, shelf_id)?;
    Ok(summaries_from_rows(&rows, &file_present))
}

// ------------------------------------------------------------------ Tauri commands

/// All shelves (with book counts), ordered by `sort_order` then Turkish-folded name.
#[tauri::command]
pub async fn shelf_list(state: State<'_, AppState>) -> Result<Vec<ShelfSummary>, IpcError> {
    with_db(Arc::clone(&state.db), |conn| shelf_list_in(conn)).await
}

/// A new manual shelf; `conflict` if the name collides under `fold()`.
#[tauri::command]
pub async fn shelf_create(
    state: State<'_, AppState>,
    name: String,
) -> Result<ShelfSummary, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        shelf_create_in(conn, &name)
    })
    .await
}

/// Renames the shelf.
#[tauri::command]
pub async fn shelf_rename(
    state: State<'_, AppState>,
    shelf_id: String,
    name: String,
) -> Result<ShelfSummary, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        shelf_rename_in(conn, &shelf_id, &name)
    })
    .await
}

/// Deletes the shelf; the books remain.
#[tauri::command]
pub async fn shelf_delete(state: State<'_, AppState>, shelf_id: String) -> Result<(), IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        shelf_delete_in(conn, &shelf_id)
    })
    .await
}

/// Adds the book to the shelf (silently succeeds if already a member).
#[tauri::command]
pub async fn shelf_add_book(
    state: State<'_, AppState>,
    shelf_id: String,
    book_id: String,
) -> Result<(), IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        shelf_add_book_in(conn, &shelf_id, &book_id)
    })
    .await
}

/// Removes the book from the shelf.
#[tauri::command]
pub async fn shelf_remove_book(
    state: State<'_, AppState>,
    shelf_id: String,
    book_id: String,
) -> Result<(), IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        shelf_remove_book_in(conn, &shelf_id, &book_id)
    })
    .await
}

/// The shelves the book is a member of.
#[tauri::command]
pub async fn shelves_for_book(
    state: State<'_, AppState>,
    book_id: String,
) -> Result<Vec<ShelfSummary>, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        shelves_for_book_in(conn, &book_id)
    })
    .await
}

/// Books on the shelf (with the card payload: progress, `missing`).
#[tauri::command]
pub async fn shelf_books(
    state: State<'_, AppState>,
    shelf_id: String,
) -> Result<Vec<BookSummary>, IpcError> {
    let rows = with_db(Arc::clone(&state.db), move |conn| {
        shelf_book_rows_in(conn, &shelf_id)
    })
    .await?;
    run_blocking(move || Ok(summaries_from_rows(&rows, &file_present))).await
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
    fn create_list_rename_delete_round_trip_with_turkish_names() {
        let fixture = fixture();
        let conn = &fixture.conn;

        let first = shelf_create_in(conn, "  \u{130}stanbul\n  Notlar ").expect("create");
        assert_eq!(first.name, "\u{130}stanbul Notlar", "temizlenmiş ad");
        assert_eq!(first.kind, "manual");
        assert_eq!(first.book_count, 0);
        let second = shelf_create_in(conn, "Okunacaklar").expect("create second");
        assert!(
            second.sort_order > first.sort_order,
            "yeni raf sona eklenir"
        );
        assert_ne!(first.id, second.id);

        // İ / ı folding: the same name a second time (different spelling) collides.
        assert_eq!(code(shelf_create_in(conn, "ISTANBUL NOTLAR")), "conflict");
        assert_eq!(code(shelf_create_in(conn, "  ")), "invalid-argument");
        assert_eq!(code(shelf_create_in(conn, "\u{0}\t")), "invalid-argument");

        let listed: Vec<ShelfSummary> = shelf_list_in(conn)
            .expect("list")
            .into_iter()
            .filter(|s| s.kind == "manual")
            .collect();
        assert_eq!(
            listed.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
            vec![first.id.as_str(), second.id.as_str()]
        );

        let renamed = shelf_rename_in(conn, &second.id, "Sonra").expect("rename");
        assert_eq!(renamed.name, "Sonra");
        assert_eq!(
            code(shelf_rename_in(conn, &second.id, "istanbul notlar")),
            "conflict"
        );
        assert_eq!(code(shelf_rename_in(conn, "yok", "X")), "not-found");
        assert_eq!(
            code(shelf_rename_in(conn, "BAD ID", "X")),
            "invalid-argument"
        );

        shelf_delete_in(conn, &second.id).expect("delete");
        assert_eq!(
            shelf_list_in(conn)
                .expect("list")
                .into_iter()
                .filter(|s| s.kind == "manual")
                .count(),
            1
        );
        assert_eq!(code(shelf_delete_in(conn, &second.id)), "not-found");
    }

    #[test]
    fn overlong_names_are_truncated_not_rejected() {
        let fixture = fixture();
        let shelf = shelf_create_in(&fixture.conn, &"\u{15f}".repeat(MAX_SHELF_NAME_CHARS + 20))
            .expect("create");
        assert_eq!(shelf.name.chars().count(), MAX_SHELF_NAME_CHARS);
    }

    #[test]
    fn add_remove_and_list_books_on_a_shelf() {
        let fixture = fixture();
        let conn = &fixture.conn;
        seed_book(conn, "b1");
        seed_book(conn, "b2");
        let shelf = shelf_create_in(conn, "Favoriler").expect("create");

        shelf_add_book_in(conn, &shelf.id, "b1").expect("add b1");
        shelf_add_book_in(conn, &shelf.id, "b1").expect("add again is idempotent");
        shelf_add_book_in(conn, &shelf.id, "b2").expect("add b2");
        assert_eq!(
            code(shelf_add_book_in(conn, &shelf.id, "ghost")),
            "not-found"
        );
        assert_eq!(code(shelf_add_book_in(conn, "ghost", "b1")), "not-found");

        let books = shelf_books_in(conn, &shelf.id).expect("books");
        assert_eq!(books.len(), 2);
        assert!(books.iter().all(|book| book.missing), "dosyalar diskte yok");
        assert_eq!(
            shelf_list_in(conn)
                .expect("list")
                .into_iter()
                .find(|s| s.id == shelf.id)
                .expect("shelf")
                .book_count,
            2,
            "kitap sayısı üyelikleri sayar"
        );

        let of_book: Vec<ShelfSummary> = shelves_for_book_in(conn, "b1")
            .expect("shelves for book")
            .into_iter()
            .filter(|s| s.kind == "manual")
            .collect();
        assert_eq!(of_book.len(), 1);
        assert_eq!(of_book[0].id, shelf.id);

        shelf_remove_book_in(conn, &shelf.id, "b1").expect("remove");
        assert_eq!(
            code(shelf_remove_book_in(conn, &shelf.id, "b1")),
            "not-found",
            "üyelik yoksa not-found"
        );
        assert_eq!(shelf_books_in(conn, &shelf.id).expect("books").len(), 1);

        // When the shelf is deleted the book remains.
        shelf_delete_in(conn, &shelf.id).expect("delete shelf");
        assert!(book_by_id(conn, "b1").expect("read").is_some());
        assert_eq!(code(shelf_books_in(conn, &shelf.id)), "not-found");
    }

    #[test]
    fn removed_books_leave_the_shelf_view_but_membership_survives_restore() {
        let fixture = fixture();
        let conn = &fixture.conn;
        seed_book(conn, "b1");
        let shelf = shelf_create_in(conn, "Raf").expect("create");
        shelf_add_book_in(conn, &shelf.id, "b1").expect("add");

        booksmith_store::books::remove(conn, "b1").expect("soft remove");
        assert!(shelf_books_in(conn, &shelf.id).expect("books").is_empty());
        assert_eq!(
            shelf_list_in(conn)
                .expect("list")
                .into_iter()
                .find(|s| s.id == shelf.id)
                .expect("shelf")
                .book_count,
            0
        );

        booksmith_store::books::restore(conn, "b1").expect("restore");
        assert_eq!(shelf_books_in(conn, &shelf.id).expect("books").len(), 1);
    }

    #[test]
    fn built_in_comics_and_articles_shelves_accept_manual_add_and_reject_rename_delete() {
        let fixture = fixture();
        let conn = &fixture.conn;
        seed_book(conn, "b1");

        shelf_add_book_in(conn, store::SYSTEM_SHELF_COMICS, "b1").expect("add to comics");
        shelf_add_book_in(conn, store::SYSTEM_SHELF_ARTICLES, "b1").expect("add to articles");

        let comics = shelf_books_in(conn, store::SYSTEM_SHELF_COMICS).expect("comics books");
        assert_eq!(comics.len(), 1);
        assert_eq!(comics[0].id, "b1");

        let articles = shelf_books_in(conn, store::SYSTEM_SHELF_ARTICLES).expect("articles books");
        assert_eq!(articles.len(), 1);
        assert_eq!(articles[0].id, "b1");

        assert_eq!(
            code(shelf_rename_in(conn, store::SYSTEM_SHELF_COMICS, "X")),
            "conflict"
        );
        assert_eq!(
            code(shelf_delete_in(conn, store::SYSTEM_SHELF_ARTICLES)),
            "conflict"
        );
    }

    #[test]
    fn format_matched_remove_and_reserved_built_in_names_return_conflict() {
        let fixture = fixture();
        let conn = &fixture.conn;
        seed_book(conn, "b1");

        // A PDF matched into sys-books by format cannot be removed.
        assert_eq!(
            code(shelf_remove_book_in(conn, store::SYSTEM_SHELF_BOOKS, "b1")),
            "conflict"
        );

        // Manually added membership can be removed.
        shelf_add_book_in(conn, store::SYSTEM_SHELF_COMICS, "b1").expect("add to comics");
        shelf_remove_book_in(conn, store::SYSTEM_SHELF_COMICS, "b1").expect("remove manual");

        // Built-in shelf names (EN+TR) collide when creating a manual shelf.
        for name in [
            "Books",
            "Comics",
            "Articles",
            "Kitap",
            "Çizgiroman",
            "Makale",
        ] {
            assert_eq!(
                code(shelf_create_in(conn, name)),
                "conflict",
                "{name} must return conflict"
            );
        }
    }
}
