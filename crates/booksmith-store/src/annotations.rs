//! Annotation writes and folded search.
//!
//! One rule: the text entering `annotations_fts` and the query passing through search go through the same
//! `booksmith_core::fold()` function. So a search for "isik" finds
//! quotes containing "ışık" and "IŞIK"; this closes the Turkish `I`/`ı` trap that a
//! `toLowerCase()` comparison misses.
//!
//! `annotations_fts` is a standalone (not external content) FTS5 table;
//! it is joined to `annotations` by `id`, and the displayed text is always read from the base
//! table. `tags_f` exists per the DDL and is written empty until tags
//! (`annotation_tags`, out of scope for this task) arrive; since a column cannot be added to an FTS5
//! table later, the shape already matches the schema.
//!
//! Rule: **every** command that writes to `annotations` also writes/deletes the `annotations_fts` row
//! in the same transaction. Soft delete writes the `deleted_at`
//! stamp **and** deletes the FTS row; undo re-inserts the row.
//! So a note with `deleted_at` set never shows up in search (the read path also filters
//! with `deleted_at IS NULL`; two independent safeguards).

use booksmith_core::fold::fold;
use booksmith_core::ipc::AnnotationSummary;
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};

use crate::StoreError;

/// A new note to write to `annotations`. The FTS row is written in the same transaction,
/// with the folded `quote`/`note` text.
///
/// `anchor_state` is always `ok` on a new note; the repair state is updated by a separate command
/// when anchor repair arrives.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NewAnnotation {
    pub id: String,
    pub book_id: String,
    pub kind: String,
    pub locator_json: String,
    pub anchored_hash: String,
    pub quote: Option<String>,
    pub note: Option<String>,
    pub color: Option<String>,
    pub style: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

/// Search result: the note's id, book, kind, original texts and FTS5 rank.
///
/// `rank` is the `bm25()` value (smaller/more negative = better); results come back in ascending
/// order of this value.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Hit {
    pub id: String,
    pub book_id: String,
    pub kind: String,
    pub quote: Option<String>,
    pub note: Option<String>,
    pub rank: f64,
}

/// Read model of an `annotations` row. `AnnotationSummary` carries only the fields
/// the UI sees; this model also knows the deletion/repair state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredAnnotation {
    pub id: String,
    pub book_id: String,
    pub kind: String,
    pub locator_json: String,
    pub anchored_hash: String,
    pub quote: Option<String>,
    pub note: Option<String>,
    pub color: Option<String>,
    pub style: Option<String>,
    pub anchor_state: String,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
}

/// Column list read; matches `row_to_annotation` order exactly.
const ANNOTATION_COLUMNS: &str = concat!(
    "id, book_id, kind, locator_json, anchored_hash, quote, note, color, style, ",
    "anchor_state, created_at, updated_at, deleted_at"
);

impl From<&StoredAnnotation> for AnnotationSummary {
    fn from(annotation: &StoredAnnotation) -> Self {
        Self {
            id: annotation.id.clone(),
            book_id: annotation.book_id.clone(),
            kind: annotation.kind.clone(),
            color: annotation.color.clone(),
            quote: annotation.quote.clone(),
            note: annotation.note.clone(),
            locator_json: annotation.locator_json.clone(),
            anchored_hash: annotation.anchored_hash.clone(),
            created_at: annotation.created_at.clone(),
        }
    }
}

/// Is there a live (undeleted) page note on the same book page, other than `except_id`?
/// The page is `locator_json.page` (at most one per page).
fn live_page_note_exists(
    tx: &Connection,
    book_id: &str,
    locator_json: &str,
    except_id: &str,
) -> Result<bool, StoreError> {
    let exists: bool = tx.query_row(
        "SELECT EXISTS(
            SELECT 1 FROM annotations
            WHERE book_id = ?1 AND kind = 'page_note' AND deleted_at IS NULL
              AND id <> ?3
              AND json_extract(locator_json, '$.page') = json_extract(?2, '$.page')
         )",
        params![book_id, locator_json, except_id],
        |row| row.get(0),
    )?;
    Ok(exists)
}

/// Writes a single note and its FTS row in one transaction (no partial writes).
///
/// For a page note (`kind = 'page_note'`), if a live page note already exists on the same
/// book page, `StoreError::Conflict` is returned and nothing is written (at most
/// one per page). Deleted (tombstone) page notes do not count.
pub fn insert_annotation(
    conn: &mut Connection,
    annotation: &NewAnnotation,
) -> Result<(), StoreError> {
    let tx = conn.transaction()?;
    if annotation.kind == "page_note"
        && live_page_note_exists(
            &tx,
            &annotation.book_id,
            &annotation.locator_json,
            &annotation.id,
        )?
    {
        return Err(StoreError::Conflict(format!(
            "page note exists for book {} page",
            annotation.book_id
        )));
    }
    insert_annotation_in_tx(&tx, annotation)?;
    tx.commit()?;
    Ok(())
}

/// Undeleted notes of the book, in creation order (the `idx_annotations_book` index:
/// `book_id, created_at`; `id` gives a stable order on ties).
pub fn list_annotations(
    conn: &Connection,
    book_id: &str,
) -> Result<Vec<StoredAnnotation>, StoreError> {
    let sql = format!(
        "SELECT {ANNOTATION_COLUMNS} FROM annotations
         WHERE book_id = ?1 AND deleted_at IS NULL
         ORDER BY created_at, id"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt
        .query_map(params![book_id], row_to_annotation)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// All notes for export.
///
/// `include_deleted` also carries tombstones (the default export
/// writes deleted ones with `deleted_at` set). The order is stable:
/// `book_id, created_at, id`; the same document is always produced in the same order.
pub fn all_annotations(
    conn: &Connection,
    include_deleted: bool,
) -> Result<Vec<StoredAnnotation>, StoreError> {
    let sql = if include_deleted {
        format!(
            "SELECT {ANNOTATION_COLUMNS} FROM annotations
             ORDER BY book_id, created_at, id"
        )
    } else {
        format!(
            "SELECT {ANNOTATION_COLUMNS} FROM annotations
             WHERE deleted_at IS NULL
             ORDER BY book_id, created_at, id"
        )
    };
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt
        .query_map([], row_to_annotation)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// Undeleted notes of the books in the library (`origin='library'`, not removed),
/// ordered by book id then creation (the Notes/Bookmarks screens).
/// Notes of a removed book and of a book that arrived only via "Open with" are not returned;
/// rows do not vanish, they reappear when the book returns (`book_restore`).
pub fn live_library_annotations(conn: &Connection) -> Result<Vec<StoredAnnotation>, StoreError> {
    let columns = ANNOTATION_COLUMNS
        .split(", ")
        .map(|column| format!("a.{column}"))
        .collect::<Vec<_>>()
        .join(", ");
    let sql = format!(
        "SELECT {columns} FROM annotations a
         JOIN books b ON b.id = a.book_id
         WHERE a.deleted_at IS NULL AND b.origin = 'library' AND b.status <> 'removed'
         ORDER BY a.book_id, a.created_at, a.id"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt
        .query_map([], row_to_annotation)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// A note to import: `anchor_state` and the tombstone come from the caller
/// (an exact copy of the exported row).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportedAnnotation {
    pub id: String,
    pub book_id: String,
    pub kind: String,
    pub locator_json: String,
    pub anchored_hash: String,
    pub quote: Option<String>,
    pub note: Option<String>,
    pub color: Option<String>,
    pub style: Option<String>,
    pub anchor_state: String,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
}

/// Writes an import row inside a transaction.
///
/// A tombstone (`deleted_at` set) **writes no FTS row**: a deleted note does not
/// appear in search. FTS writes go through `fold()`; the rule
/// comes from a single source here too.
pub(crate) fn insert_imported_annotation(
    tx: &Connection,
    row: &ImportedAnnotation,
) -> Result<(), StoreError> {
    tx.execute(
        "INSERT INTO annotations (
            id, book_id, kind, locator_json, anchored_hash, quote, note, color, style,
            anchor_state, created_at, updated_at, deleted_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
        params![
            row.id,
            row.book_id,
            row.kind,
            row.locator_json,
            row.anchored_hash,
            row.quote,
            row.note,
            row.color,
            row.style,
            row.anchor_state,
            row.created_at,
            row.updated_at,
            row.deleted_at,
        ],
    )?;
    if row.deleted_at.is_none() {
        tx.execute(
            "INSERT INTO annotations_fts (id, book_id, quote_f, note_f, tags_f)
             VALUES (?1, ?2, ?3, ?4, '')",
            params![
                row.id,
                row.book_id,
                folded_or_empty(&row.quote),
                folded_or_empty(&row.note),
            ],
        )?;
    }
    Ok(())
}

/// A single note by id (returned even if deleted; for undo and audit).
pub fn get_annotation(conn: &Connection, id: &str) -> Result<Option<StoredAnnotation>, StoreError> {
    let sql = format!("SELECT {ANNOTATION_COLUMNS} FROM annotations WHERE id = ?1");
    Ok(conn
        .query_row(&sql, params![id], row_to_annotation)
        .optional()?)
}

/// Soft-deletes the note: writes `deleted_at` + `updated_at` and deletes the `annotations_fts`
/// row **in the same transaction**.
///
/// An already-deleted or unknown id returns `StoreError::NotFound`;
/// there is no half-finished delete.
pub fn soft_delete_annotation(
    conn: &mut Connection,
    id: &str,
    now: &str,
) -> Result<(), StoreError> {
    let tx = conn.transaction()?;
    let updated = tx.execute(
        "UPDATE annotations SET deleted_at = ?2, updated_at = ?2
         WHERE id = ?1 AND deleted_at IS NULL",
        params![id, now],
    )?;
    if updated == 0 {
        return Err(StoreError::NotFound(format!("annotation {id}")));
    }
    tx.execute("DELETE FROM annotations_fts WHERE id = ?1", params![id])?;
    tx.commit()?;
    Ok(())
}

/// Reverts a soft delete (30-day window; the permanent-delete rule
/// is a separate cleanup job). `deleted_at` is cleared, `updated_at` refreshed,
/// and the FTS row is re-inserted with the folded text, all in one transaction.
pub fn restore_annotation(conn: &mut Connection, id: &str, now: &str) -> Result<(), StoreError> {
    let tx = conn.transaction()?;
    let tomb: Option<(String, String, String)> = tx
        .query_row(
            "SELECT book_id, kind, locator_json FROM annotations
             WHERE id = ?1 AND deleted_at IS NOT NULL",
            params![id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()?;
    let Some((tomb_book, tomb_kind, tomb_locator)) = tomb else {
        return Err(StoreError::NotFound(format!("deleted annotation {id}")));
    };
    // One live page note per page; undo is rejected if the slot is taken.
    if tomb_kind == "page_note" && live_page_note_exists(&tx, &tomb_book, &tomb_locator, id)? {
        return Err(StoreError::Conflict(format!(
            "another page note is live for annotation {id}"
        )));
    }
    let updated = tx.execute(
        "UPDATE annotations SET deleted_at = NULL, updated_at = ?2
         WHERE id = ?1 AND deleted_at IS NOT NULL",
        params![id, now],
    )?;
    if updated == 0 {
        return Err(StoreError::NotFound(format!("deleted annotation {id}")));
    }
    let (book_id, quote, note): (String, Option<String>, Option<String>) = tx.query_row(
        "SELECT book_id, quote, note FROM annotations WHERE id = ?1",
        params![id],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )?;
    // Re-insert defense: if a row is left over from a half-finished undo, delete it first.
    tx.execute("DELETE FROM annotations_fts WHERE id = ?1", params![id])?;
    tx.execute(
        "INSERT INTO annotations_fts (id, book_id, quote_f, note_f, tags_f)
         VALUES (?1, ?2, ?3, ?4, '')",
        params![id, book_id, folded_or_empty(&quote), folded_or_empty(&note),],
    )?;
    tx.commit()?;
    Ok(())
}

/// Changes only the **note text** of the note and returns the current row
/// read back from the database.
///
/// If `note` is `None` the note is cleared. The anchor (`anchored_hash`, `anchor_state`),
/// color, style, quote, locator and `created_at` do not change; `updated_at` becomes
/// `now`. The `annotations_fts` row is rewritten **in the same transaction** with the folded
/// (`fold()`) new text: there is no partial update.
///
/// A deleted (tombstone) or unknown id returns `StoreError::NotFound`;
/// the tombstone does not change and does not leak back into the FTS.
pub fn update_annotation_note(
    conn: &mut Connection,
    id: &str,
    note: Option<&str>,
    now: &str,
) -> Result<StoredAnnotation, StoreError> {
    let tx = conn.transaction()?;
    let updated = tx.execute(
        "UPDATE annotations SET note = ?2, updated_at = ?3
         WHERE id = ?1 AND deleted_at IS NULL",
        params![id, note, now],
    )?;
    if updated == 0 {
        return Err(StoreError::NotFound(format!("annotation {id}")));
    }
    let (book_id, quote): (String, Option<String>) = tx.query_row(
        "SELECT book_id, quote FROM annotations WHERE id = ?1",
        params![id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    tx.execute("DELETE FROM annotations_fts WHERE id = ?1", params![id])?;
    tx.execute(
        "INSERT INTO annotations_fts (id, book_id, quote_f, note_f, tags_f)
         VALUES (?1, ?2, ?3, ?4, '')",
        params![
            id,
            book_id,
            folded_or_empty(&quote),
            note.map(fold).unwrap_or_default(),
        ],
    )?;
    let sql = format!("SELECT {ANNOTATION_COLUMNS} FROM annotations WHERE id = ?1");
    let row = tx.query_row(&sql, params![id], row_to_annotation)?;
    tx.commit()?;
    Ok(row)
}

fn row_to_annotation(row: &Row<'_>) -> rusqlite::Result<StoredAnnotation> {
    Ok(StoredAnnotation {
        id: row.get(0)?,
        book_id: row.get(1)?,
        kind: row.get(2)?,
        locator_json: row.get(3)?,
        anchored_hash: row.get(4)?,
        quote: row.get(5)?,
        note: row.get(6)?,
        color: row.get(7)?,
        style: row.get(8)?,
        anchor_state: row.get(9)?,
        created_at: row.get(10)?,
        updated_at: row.get(11)?,
        deleted_at: row.get(12)?,
    })
}

/// Folds the query with `fold()` and searches with FTS5 `MATCH`.
///
/// User input is not interpreted as FTS5 syntax: each term is quoted
/// and searched as a prefix (`"term"*`), so input like `c++`, `"`, `-`, `OR`
/// does not raise errors. An empty query or one with only punctuation
/// returns an empty result.
pub fn search_annotations(conn: &Connection, query: &str) -> Result<Vec<Hit>, StoreError> {
    let Some(expression) = fts_expression(query) else {
        return Ok(Vec::new());
    };
    let mut stmt = conn.prepare(
        "SELECT a.id, a.book_id, a.kind, a.quote, a.note, bm25(annotations_fts) AS rank
         FROM annotations_fts
         JOIN annotations AS a ON a.id = annotations_fts.id
         WHERE annotations_fts MATCH ?1 AND a.deleted_at IS NULL
         ORDER BY rank, a.id",
    )?;
    let hits = stmt
        .query_map(params![expression], |row| {
            Ok(Hit {
                id: row.get(0)?,
                book_id: row.get(1)?,
                kind: row.get(2)?,
                quote: row.get(3)?,
                note: row.get(4)?,
                rank: row.get(5)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(hits)
}

/// Writes a single note inside a transaction (for bulk writes and tests).
fn insert_annotation_in_tx(tx: &Connection, annotation: &NewAnnotation) -> Result<(), StoreError> {
    tx.execute(
        "INSERT INTO annotations (
            id, book_id, kind, locator_json, anchored_hash, quote, note, color, style,
            anchor_state, created_at, updated_at, deleted_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'ok', ?10, ?11, NULL)",
        params![
            annotation.id,
            annotation.book_id,
            annotation.kind,
            annotation.locator_json,
            annotation.anchored_hash,
            annotation.quote,
            annotation.note,
            annotation.color,
            annotation.style,
            annotation.created_at,
            annotation.updated_at,
        ],
    )?;
    tx.execute(
        "INSERT INTO annotations_fts (id, book_id, quote_f, note_f, tags_f)
         VALUES (?1, ?2, ?3, ?4, '')",
        params![
            annotation.id,
            annotation.book_id,
            folded_or_empty(&annotation.quote),
            folded_or_empty(&annotation.note),
        ],
    )?;
    Ok(())
}

fn folded_or_empty(text: &Option<String>) -> String {
    text.as_deref().map(fold).unwrap_or_default()
}

/// Builds an FTS5 expression from a folded query; `None` if there is no term to search.
///
/// The query goes through `fold()` and is split on whitespace; each term is quoted
/// against FTS5 syntax (an inner `"` is doubled) and prefix-searched:
/// `"term"*`. Whitespace between terms is AND in FTS5. So input like `c++`, `"`, `-`,
/// `OR` raises no syntax error and is not interpreted as an operator.
fn fts_expression(query: &str) -> Option<String> {
    let folded = fold(query);
    let terms: Vec<String> = folded
        .split(' ')
        .filter(|term| !term.is_empty())
        .map(|term| format!("\"{}\"*", term.replace('"', "\"\"")))
        .collect();
    if terms.is_empty() {
        None
    } else {
        Some(terms.join(" "))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    /// Turkish texts targeted by the fold rule; 20 notes, 3 books.
    const QUOTES: [&str; 20] = [
        "Işık her sabah pencereye düşüyordu.",
        "IŞIK ve gölge birbirini kovaladı.",
        "İstanbul'da yağmur başladı.",
        "ışığın rengi akşamüstü değişti.",
        "Kâğıt üzerine not aldım.",
        "Çiçekler bahçede açtı.",
        "Öğüt dinlemek istemedi.",
        "Sabah serinliği pencereden girdi.",
        "Şehir uyanırken sokaklar boştu.",
        "Ağaçların gölgesi uzundu.",
        "Üzüm bağları sonbahara hazırdı.",
        "Bir kitap açtım, sayfa kokusu vardı.",
        "Deniz bugün durgundu.",
        "Rüzgâr pencerede ıslık çaldı.",
        "Yolculuk uzun sürdü.",
        "Not defterim masanın üstünde.",
        "Kahve soğudu, zaman geçti.",
        "Kedi pencerede uyukluyordu.",
        "Mektup hâlâ cevapsızdı.",
        "Akşam yemeği hazırdı.",
    ];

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
                "2026-10-29T10:00:00Z",
            ],
        )
        .expect("seed book");
    }

    fn annotation(id: &str, book_id: &str, quote: &str, note: Option<&str>) -> NewAnnotation {
        NewAnnotation {
            id: id.to_owned(),
            book_id: book_id.to_owned(),
            kind: "highlight".to_owned(),
            locator_json: r#"{"v":1,"page":1}"#.to_owned(),
            anchored_hash: "quick".to_owned(),
            quote: Some(quote.to_owned()),
            note: note.map(str::to_owned),
            color: Some("yellow".to_owned()),
            style: Some("marker".to_owned()),
            created_at: "2026-10-29T10:00:00Z".to_owned(),
            updated_at: "2026-10-29T10:00:00Z".to_owned(),
        }
    }

    /// 3 books + 20 notes; returns: (dir, conn).
    fn seeded() -> (tempfile::TempDir, Connection) {
        let (dir, mut conn) = test_db();
        for book in ["b1", "b2", "b3"] {
            seed_book(&conn, book);
        }
        for (index, quote) in QUOTES.iter().enumerate() {
            let id = format!("a-{index:02}");
            let book_id = format!("b{}", index % 3 + 1);
            let note = if index == 3 {
                Some("Zümrüt üzerine yazıldı.")
            } else {
                None
            };
            let row = annotation(&id, &book_id, quote, note);
            insert_annotation(&mut conn, &row).expect("insert annotation");
        }
        (dir, conn)
    }

    fn hit_ids(hits: &[Hit]) -> Vec<String> {
        let mut ids: Vec<String> = hits.iter().map(|hit| hit.id.clone()).collect();
        ids.sort();
        ids
    }

    #[test]
    fn isik_finds_dotted_and_dotless_capital_forms() {
        let (_dir, conn) = seeded();

        for query in ["isik", "IŞIK", "ışık", "Işık", "İSİK"] {
            let hits = search_annotations(&conn, query).expect("search");
            assert_eq!(hit_ids(&hits), vec!["a-00", "a-01"], "query {query:?}");
        }
    }

    #[test]
    fn istanbul_search_is_case_insensitive() {
        let (_dir, conn) = seeded();

        for query in ["istanbul", "İSTANBUL", "İstanbul"] {
            let hits = search_annotations(&conn, query).expect("search");
            assert_eq!(hit_ids(&hits), vec!["a-02"], "query {query:?}");
        }
    }

    #[test]
    fn search_covers_notes_and_folded_forms() {
        let (_dir, conn) = seeded();

        // The note text sits folded in note_f: "Zümrüt" appears only in a-03's note.
        let hits = search_annotations(&conn, "ZÜMRÜT").expect("search");
        assert_eq!(hit_ids(&hits), vec!["a-03"]);

        // The quote text is in quote_f: "Kâğıt" appears only in a-04's quote.
        let hits = search_annotations(&conn, "KÂĞIT").expect("search");
        assert_eq!(hit_ids(&hits), vec!["a-04"]);

        // "ışığın" -> "isigin"; the "isik" prefix does not catch this word.
        let hits = search_annotations(&conn, "ışığın").expect("search");
        assert_eq!(hit_ids(&hits), vec!["a-03"]);
    }

    #[test]
    fn folded_edges_inside_stored_text_are_searchable() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");

        // Decomposed `I` + U+0307: fold_char applies NFC to each source character, `I` -> `i`,
        // the mark is dropped -> "isik". The same text is also found with the `İ` spelling.
        let decomposed = annotation("a-1", "b1", "I\u{307}şık yandı", None);
        // NEL (U+0085) is covered by Rust `is_whitespace`; the quote splits into two words.
        let nel = annotation("a-2", "b1", "ışık\u{85}şeker", None);
        // A note with only a note text also enters the FTS (quote NULL).
        let mut note_only = annotation("a-3", "b1", "yer tutucu", Some("Kâğıt üzerine not"));
        note_only.quote = None;

        insert_annotation(&mut conn, &decomposed).expect("insert decomposed");
        insert_annotation(&mut conn, &nel).expect("insert nel");
        insert_annotation(&mut conn, &note_only).expect("insert note only");

        assert_eq!(
            hit_ids(&search_annotations(&conn, "ışık").expect("search")),
            ["a-1", "a-2"]
        );
        assert_eq!(
            hit_ids(&search_annotations(&conn, "ışık\u{85}şeker").expect("search")),
            ["a-2"]
        );
        assert_eq!(
            hit_ids(&search_annotations(&conn, "kagit").expect("search")),
            ["a-3"]
        );
    }

    #[test]
    fn prefix_terms_match_longer_words() {
        let (_dir, conn) = seeded();

        // "ışı" -> "isi"; prefix search finds "ışık" (a-00, a-01) and "ışığın" (a-03).
        let hits = search_annotations(&conn, "ışı").expect("search");
        assert_eq!(hit_ids(&hits), vec!["a-00", "a-01", "a-03"]);

        // The "istan" prefix finds "İstanbul" and does not find "ışık".
        let hits = search_annotations(&conn, "İSTAN").expect("search");
        assert_eq!(hit_ids(&hits), vec!["a-02"]);
    }

    #[test]
    fn multiple_terms_are_anded_and_fts_syntax_is_never_interpreted() {
        let (_dir, conn) = seeded();

        // Two terms are ANDed: only a-01, which contains both, remains.
        let hits = search_annotations(&conn, "IŞIK gölge").expect("search");
        assert_eq!(hit_ids(&hits), vec!["a-01"]);

        // User input is not FTS5 syntax: each term is quoted,
        // an inner `"` is doubled; quote, plus, hyphen, OR raise no error.
        for query in ["c++", "\"", "\"ışık", "-", "-ışık", "OR", "isik OR", "*"] {
            search_annotations(&conn, query).expect("hostile query must not error");
        }
    }

    #[test]
    fn blank_and_punctuation_queries_return_no_hits() {
        let (_dir, conn) = seeded();

        for query in ["", "   ", "!!!", "\"", "-", "OR"] {
            let hits = search_annotations(&conn, query).expect("search");
            assert!(hits.is_empty(), "query {query:?} should not match");
        }
    }

    #[test]
    fn soft_deleted_annotations_are_excluded_from_search() {
        let (_dir, conn) = seeded();
        conn.execute(
            "UPDATE annotations SET deleted_at = '2026-10-30T00:00:00Z' WHERE id = 'a-00'",
            [],
        )
        .expect("soft delete");

        let hits = search_annotations(&conn, "isik").expect("search");
        assert_eq!(hit_ids(&hits), vec!["a-01"]);
    }

    #[test]
    fn hit_serde_round_trip() {
        let hit = Hit {
            id: "a-1".to_owned(),
            book_id: "b1".to_owned(),
            kind: "highlight".to_owned(),
            quote: Some("Işık".to_owned()),
            note: None,
            rank: -1.5,
        };
        let json = serde_json::to_string(&hit).expect("serialize");
        let back: Hit = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(back, hit);
    }

    // ---------------------------------------------------------------- persistence

    fn row_count(conn: &Connection, sql: &str) -> u32 {
        conn.query_row(sql, [], |row| row.get(0))
            .expect("row count")
    }

    #[test]
    fn insert_then_list_returns_undeleted_rows_in_creation_order() {
        let (_dir, conn) = seeded();
        // b3 notes: a-02, a-05, a-08, a-11, a-14, a-17 (index % 3 == 2).
        // a-05 is back-dated; order is `created_at` first, `id` on ties.
        conn.execute(
            "UPDATE annotations SET created_at = '2026-10-28T09:00:00Z' WHERE id = 'a-05'",
            [],
        )
        .expect("backdate");

        let listed = list_annotations(&conn, "b3").expect("list");
        let ids: Vec<&str> = listed.iter().map(|row| row.id.as_str()).collect();
        assert_eq!(ids, ["a-05", "a-02", "a-08", "a-11", "a-14", "a-17"]);
        assert_eq!(listed.len(), 6);

        let one = get_annotation(&conn, "a-02").expect("get").expect("exists");
        assert_eq!(one.book_id, "b3");
        assert_eq!(one.kind, "highlight");
        assert_eq!(one.quote.as_deref(), Some(QUOTES[2]));
        assert_eq!(one.color.as_deref(), Some("yellow"));
        assert_eq!(one.anchor_state, "ok");
        assert_eq!(one.deleted_at, None);

        let summary = AnnotationSummary::from(&one);
        assert_eq!(summary.id, "a-02");
        assert_eq!(summary.locator_json, r#"{"v":1,"page":1}"#);
        assert_eq!(summary.anchored_hash, "quick");
        assert_eq!(summary.note, None);
        assert!(get_annotation(&conn, "nope").expect("get").is_none());
    }

    #[test]
    fn soft_delete_hides_the_row_from_list_and_from_fts() {
        let (_dir, mut conn) = seeded();
        assert_eq!(
            hit_ids(&search_annotations(&conn, "isik").expect("search")),
            ["a-00", "a-01"]
        );

        soft_delete_annotation(&mut conn, "a-00", "2026-10-30T00:00:00Z").expect("soft delete");

        let ids: Vec<String> = list_annotations(&conn, "b1")
            .expect("list")
            .into_iter()
            .map(|row| row.id)
            .collect();
        assert!(
            !ids.contains(&"a-00".to_owned()),
            "deleted row must not list"
        );

        // The FTS row was really deleted: search comes back empty even without the safety belt.
        assert_eq!(
            hit_ids(&search_annotations(&conn, "isik").expect("search")),
            ["a-01"]
        );
        assert_eq!(
            row_count(
                &conn,
                "SELECT COUNT(*) FROM annotations_fts WHERE id = 'a-00'"
            ),
            0
        );

        let tomb = get_annotation(&conn, "a-00")
            .expect("get")
            .expect("row stays");
        assert_eq!(tomb.deleted_at.as_deref(), Some("2026-10-30T00:00:00Z"));
        assert_eq!(tomb.updated_at, "2026-10-30T00:00:00Z");
    }

    #[test]
    fn restore_brings_the_row_back_with_its_fts_entry() {
        let (_dir, mut conn) = seeded();
        soft_delete_annotation(&mut conn, "a-01", "2026-10-30T00:00:00Z").expect("delete");
        assert!(
            search_annotations(&conn, "isik")
                .expect("search")
                .iter()
                .all(|hit| hit.id != "a-01")
        );

        restore_annotation(&mut conn, "a-01", "2026-10-31T00:00:00Z").expect("restore");

        let restored = get_annotation(&conn, "a-01").expect("get").expect("exists");
        assert_eq!(restored.deleted_at, None);
        assert_eq!(restored.updated_at, "2026-10-31T00:00:00Z");
        assert_eq!(
            row_count(
                &conn,
                "SELECT COUNT(*) FROM annotations_fts WHERE id = 'a-01'"
            ),
            1
        );
        assert_eq!(
            hit_ids(&search_annotations(&conn, "isik").expect("search")),
            ["a-00", "a-01"]
        );

        // Undoing an undeleted note is an error (no tombstone).
        assert!(matches!(
            restore_annotation(&mut conn, "a-01", "2026-10-31T00:00:00Z"),
            Err(StoreError::NotFound(_))
        ));
    }

    #[test]
    fn insert_is_atomic_duplicate_id_leaves_one_row_in_both_tables() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        let row = annotation("a-1", "b1", "Işık", None);
        insert_annotation(&mut conn, &row).expect("first insert");

        let duplicate = insert_annotation(&mut conn, &row);
        assert!(
            matches!(duplicate, Err(StoreError::Sqlite(_))),
            "duplicate primary key must fail: {duplicate:?}"
        );
        assert_eq!(row_count(&conn, "SELECT COUNT(*) FROM annotations"), 1);
        assert_eq!(row_count(&conn, "SELECT COUNT(*) FROM annotations_fts"), 1);
        assert_eq!(
            hit_ids(&search_annotations(&conn, "isik").expect("search")),
            ["a-1"]
        );
    }

    #[test]
    fn deleting_an_unknown_or_already_deleted_annotation_is_not_found() {
        let (_dir, mut conn) = seeded();
        assert!(matches!(
            soft_delete_annotation(&mut conn, "nope", "2026-10-30T00:00:00Z"),
            Err(StoreError::NotFound(_))
        ));
        soft_delete_annotation(&mut conn, "a-00", "2026-10-30T00:00:00Z").expect("first delete");
        assert!(matches!(
            soft_delete_annotation(&mut conn, "a-00", "2026-10-30T00:00:00Z"),
            Err(StoreError::NotFound(_))
        ));
    }

    // ---------------------------------------------------------------- note text update

    /// A back-dated note with every field set: what the update
    /// changes (and what it does not) is compared field by field.
    fn seeded_with_rich_row() -> (tempfile::TempDir, Connection) {
        let (dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        let mut row = annotation("u-1", "b1", "Işık geldi", Some("ilk not"));
        row.locator_json = r#"{"v":1,"type":"pdf","page":4,"segments":[]}"#.to_owned();
        row.anchored_hash = "hash-at-write".to_owned();
        row.color = Some("green".to_owned());
        row.style = Some("marker".to_owned());
        insert_annotation(&mut conn, &row).expect("insert");
        (dir, conn)
    }

    #[test]
    fn update_note_changes_only_note_and_updated_at() {
        let (_dir, mut conn) = seeded_with_rich_row();
        let before = get_annotation(&conn, "u-1").expect("get").expect("row");

        let returned = update_annotation_note(
            &mut conn,
            "u-1",
            Some("düzeltilmiş not"),
            "2026-11-05T12:00:00Z",
        )
        .expect("update");
        let after = get_annotation(&conn, "u-1").expect("get").expect("row");

        assert_eq!(returned, after, "dönen satır veritabanından okunur");
        assert_eq!(after.note.as_deref(), Some("düzeltilmiş not"));
        assert_eq!(after.updated_at, "2026-11-05T12:00:00Z");
        let expected = StoredAnnotation {
            note: after.note.clone(),
            updated_at: after.updated_at.clone(),
            ..before
        };
        assert_eq!(
            after, expected,
            "not ve updated_at dışında hiçbir alan değişmez"
        );
    }

    #[test]
    fn update_keeps_anchor_color_and_locator() {
        let (_dir, mut conn) = seeded_with_rich_row();
        update_annotation_note(&mut conn, "u-1", None, "2026-11-05T12:00:00Z").expect("clear");
        let after = get_annotation(&conn, "u-1").expect("get").expect("row");
        assert_eq!(after.note, None, "None notu temizler");
        assert_eq!(after.anchored_hash, "hash-at-write");
        assert_eq!(after.anchor_state, "ok");
        assert_eq!(after.color.as_deref(), Some("green"));
        assert_eq!(after.style.as_deref(), Some("marker"));
        assert_eq!(after.quote.as_deref(), Some("Işık geldi"));
        assert_eq!(
            after.locator_json,
            r#"{"v":1,"type":"pdf","page":4,"segments":[]}"#
        );
        assert_eq!(after.created_at, "2026-10-29T10:00:00Z");
        assert_eq!(after.deleted_at, None);
    }

    #[test]
    fn update_reindexes_fts_note_text() {
        let (_dir, mut conn) = seeded_with_rich_row();
        assert!(
            search_annotations(&conn, "zumrut")
                .expect("search")
                .is_empty()
        );

        update_annotation_note(
            &mut conn,
            "u-1",
            Some("Zümrüt rengi, IŞIK"),
            "2026-11-05T12:00:00Z",
        )
        .expect("update");

        // Turkish folding: "zumrut" and "isik" find the new note text.
        assert_eq!(
            hit_ids(&search_annotations(&conn, "zumrut").expect("search")),
            ["u-1"]
        );
        assert_eq!(
            hit_ids(&search_annotations(&conn, "isik").expect("search")),
            ["u-1"]
        );
        // The old note text is no longer found; the quote stays searchable; a single FTS row.
        assert!(
            search_annotations(&conn, "ilk").expect("search").is_empty(),
            "stale note text must leave the index"
        );
        assert_eq!(
            row_count(
                &conn,
                "SELECT COUNT(*) FROM annotations_fts WHERE id = 'u-1'"
            ),
            1
        );
        let hit = &search_annotations(&conn, "zumrut").expect("search")[0];
        assert_eq!(hit.note.as_deref(), Some("Zümrüt rengi, IŞIK"));
    }

    #[test]
    fn update_unknown_id_is_not_found() {
        let (_dir, mut conn) = seeded_with_rich_row();
        assert!(matches!(
            update_annotation_note(&mut conn, "nope", Some("x"), "2026-11-05T12:00:00Z"),
            Err(StoreError::NotFound(_))
        ));
        // A deleted (tombstone) row cannot be updated either; it does not leak back into the FTS.
        soft_delete_annotation(&mut conn, "u-1", "2026-11-05T11:00:00Z").expect("delete");
        assert!(matches!(
            update_annotation_note(&mut conn, "u-1", Some("x"), "2026-11-05T12:00:00Z"),
            Err(StoreError::NotFound(_))
        ));
        assert_eq!(
            row_count(
                &conn,
                "SELECT COUNT(*) FROM annotations_fts WHERE id = 'u-1'"
            ),
            0
        );
        let tomb = get_annotation(&conn, "u-1").expect("get").expect("row");
        assert_eq!(tomb.note.as_deref(), Some("ilk not"), "mezar taşı değişmez");
    }

    // ------------------------------------------------ one page note per page

    fn page_note(id: &str, book_id: &str, page: u32) -> NewAnnotation {
        let mut row = annotation(id, book_id, "", Some("sayfa notu"));
        row.kind = "page_note".to_owned();
        row.quote = None;
        row.color = None;
        row.locator_json = format!(r#"{{"v":1,"type":"pdf","page":{page}}}"#);
        row
    }

    #[test]
    fn second_live_page_note_for_same_book_and_page_is_a_conflict() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        seed_book(&conn, "b2");
        insert_annotation(&mut conn, &page_note("p-1", "b1", 3)).expect("first");

        assert!(matches!(
            insert_annotation(&mut conn, &page_note("p-2", "b1", 3)),
            Err(StoreError::Conflict(_))
        ));
        assert_eq!(row_count(&conn, "SELECT COUNT(*) FROM annotations"), 1);
        assert_eq!(row_count(&conn, "SELECT COUNT(*) FROM annotations_fts"), 1);

        // Another page, another book and a highlight on the same page do not conflict.
        insert_annotation(&mut conn, &page_note("p-3", "b1", 4)).expect("other page");
        insert_annotation(&mut conn, &page_note("p-4", "b2", 3)).expect("other book");
        let mut highlight = annotation("h-1", "b1", "Işık", None);
        highlight.locator_json = r#"{"v":1,"type":"pdf","page":3}"#.to_owned();
        insert_annotation(&mut conn, &highlight).expect("highlight on the same page");
    }

    #[test]
    fn deleted_page_note_does_not_count_for_the_one_per_page_rule() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        insert_annotation(&mut conn, &page_note("p-1", "b1", 3)).expect("first");
        soft_delete_annotation(&mut conn, "p-1", "2026-11-05T10:00:00Z").expect("delete");

        insert_annotation(&mut conn, &page_note("p-2", "b1", 3)).expect("after tombstone");
        assert_eq!(
            row_count(
                &conn,
                "SELECT COUNT(*) FROM annotations WHERE deleted_at IS NULL"
            ),
            1
        );
    }

    #[test]
    fn restoring_a_page_note_is_refused_while_another_live_one_exists() {
        let (_dir, mut conn) = test_db();
        seed_book(&conn, "b1");
        insert_annotation(&mut conn, &page_note("p-1", "b1", 3)).expect("first");
        soft_delete_annotation(&mut conn, "p-1", "2026-11-05T10:00:00Z").expect("delete");
        insert_annotation(&mut conn, &page_note("p-2", "b1", 3)).expect("replacement");

        assert!(matches!(
            restore_annotation(&mut conn, "p-1", "2026-11-05T11:00:00Z"),
            Err(StoreError::Conflict(_))
        ));
        let tomb = get_annotation(&conn, "p-1").expect("get").expect("row");
        assert_eq!(
            tomb.deleted_at.as_deref(),
            Some("2026-11-05T10:00:00Z"),
            "refused restore leaves the tombstone untouched"
        );
        assert_eq!(
            row_count(
                &conn,
                "SELECT COUNT(*) FROM annotations_fts WHERE id = 'p-1'"
            ),
            0
        );

        // Undo works again once the slot is free.
        soft_delete_annotation(&mut conn, "p-2", "2026-11-05T12:00:00Z").expect("delete p-2");
        restore_annotation(&mut conn, "p-1", "2026-11-05T13:00:00Z").expect("restore");
    }

    #[test]
    fn bulk_insert_and_search_stay_under_one_second() {
        let (_dir, mut conn) = test_db();
        for book in ["b1", "b2", "b3"] {
            seed_book(&conn, book);
        }
        let rows: Vec<NewAnnotation> = (0..10_000)
            .map(|index| {
                annotation(
                    &format!("bulk-{index:05}"),
                    &format!("b{}", index % 3 + 1),
                    &format!("Işık {index} numaralı alıntı"),
                    Some(&format!("Kâğıt üzerine {index}. not")),
                )
            })
            .collect();

        let insert_start = Instant::now();
        {
            let tx = conn.transaction().expect("begin");
            for row in &rows {
                insert_annotation_in_tx(&tx, row).expect("insert");
            }
            tx.commit().expect("commit");
        }
        let insert_elapsed = insert_start.elapsed();

        let search_start = Instant::now();
        let hits = search_annotations(&conn, "IŞIK").expect("search");
        let search_elapsed = search_start.elapsed();

        eprintln!(
            "10k insert: {} ms, search: {} ms, hits: {}",
            insert_elapsed.as_millis(),
            search_elapsed.as_millis(),
            hits.len()
        );
        assert_eq!(hits.len(), 10_000);
        assert!(
            search_elapsed < Duration::from_secs(1),
            "search took {search_elapsed:?}, budget 1 s"
        );
    }
}
