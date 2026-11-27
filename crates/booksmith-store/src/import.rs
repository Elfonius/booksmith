//! Merging an exported document into the database.
//!
//! Rules:
//! - **A single transaction**: if any row fails nothing is
//!   written; no half imports.
//! - **Matching:** a book is matched with a local book first by `id`, then by `content_hash`, then by
//!   `quick_hash` + `file_size`. Because the export carries no
//!   file path, **no new book row is added**; records tied to an unmatched
//!   book are skipped and counted in the report (hence `books_added` is 0
//!   for now; the file-picking flow comes later).
//! - **Removed book:** a hash match also finds a removed (`removed`)
//!   row (like an id match); notes/progress attach to that row, the row
//!   stays `removed`. A visible match comes first.
//! - **The same `id` is skipped (idempotent):** importing twice adds
//!   nothing the second time. The local tombstone always wins: an old export cannot
//!   bring back a note that was later deleted locally.
//! - **Tombstone preserved:** a note with `deleted_at` set is written as a row, the FTS
//!   row is not written.
//! - **Progress:** inserted if the row is missing, if present overwritten only when the exported `updated_at`
//!   is newer than the local one; `last_opened_at` does not change.
//!
//! Known deviation: the "same id → the newer `updated_at` wins"
//! rule is not applied yet; the same `id` is skipped unconditionally. Preservation of the local
//! tombstone is also ensured by this simplification; a note edited later on
//! another device coming back is to be evaluated later.

use std::collections::HashMap;

use booksmith_core::export::{ExportDoc, ImportReport};
use rusqlite::Connection;

use crate::StoreError;
use crate::annotations::{self, ImportedAnnotation};
use crate::books;
use crate::progress::{self, StoredProgress};

/// Merges the document into the database and returns the counts.
///
/// The caller will have validated the document with [`booksmith_core::export::from_json`];
/// this function focuses on writing rows. Still, a corrupt `locator` returns
/// `StoreError::Export` without reaching SQL and the transaction fails.
pub fn import_export_doc(
    conn: &mut Connection,
    doc: &ExportDoc,
) -> Result<ImportReport, StoreError> {
    let tx = conn.transaction()?;
    let mut report = ImportReport::default();
    let mut resolved: HashMap<String, String> = HashMap::new();

    for book in &doc.books {
        if let Some(local) = books::book_by_id(&tx, &book.id)? {
            resolved.insert(book.id.clone(), local.id);
            continue;
        }
        if let Some(hash) = book.content_hash.as_deref()
            && let Some(local) = books::book_by_content_hash_including_removed(&tx, hash)?
        {
            resolved.insert(book.id.clone(), local.id);
            continue;
        }
        if let Some(local) = books::book_by_quick_hash_and_size_including_removed(
            &tx,
            &book.quick_hash,
            book.file_size,
        )? {
            resolved.insert(book.id.clone(), local.id);
            continue;
        }
        // A book row cannot be written without a file path: skip, count.
        report.books_skipped += 1;
    }

    for annotation in &doc.annotations {
        let Some(book_id) = resolve_book(&tx, &resolved, &annotation.book_id)? else {
            report.annotations_skipped += 1;
            continue;
        };
        if annotations::get_annotation(&tx, &annotation.id)?.is_some() {
            report.annotations_skipped += 1;
            continue;
        }
        annotations::insert_imported_annotation(
            &tx,
            &ImportedAnnotation {
                id: annotation.id.clone(),
                book_id,
                kind: annotation.kind.clone(),
                locator_json: locator_json(&annotation.locator)?,
                anchored_hash: annotation.anchored_hash.clone(),
                quote: annotation.quote.clone(),
                note: annotation.note.clone(),
                color: annotation.color.clone(),
                style: annotation.style.clone(),
                anchor_state: annotation.anchor_state.clone(),
                created_at: annotation.created_at.clone(),
                updated_at: annotation.updated_at.clone(),
                deleted_at: annotation.deleted_at.clone(),
            },
        )?;
        report.annotations_added += 1;
        if annotation.deleted_at.is_some() {
            report.tombstones += 1;
        }
    }

    for progress in &doc.progress {
        let Some(book_id) = resolve_book(&tx, &resolved, &progress.book_id)? else {
            report.progress_skipped += 1;
            continue;
        };
        let row = StoredProgress {
            book_id: book_id.clone(),
            locator_json: locator_json(&progress.locator)?,
            anchored_hash: progress.anchored_hash.clone(),
            percent: progress.percent,
            page_label: progress.page_label.clone(),
            updated_at: progress.updated_at.clone(),
            // The export schema carries no `furthest_*`; the import keeps the existing bound.
            furthest_ord: None,
        };
        if progress::import_progress(&tx, &row)? {
            report.progress_updated += 1;
        } else {
            report.progress_skipped += 1;
        }
        // "Note for later" (export v2): whether or not the progress row is written or skipped
        // the user's note is not lost; the more recently left one wins.
        if let (Some(note), Some(at)) = (
            progress.next_note.as_deref(),
            progress.next_note_at.as_deref(),
        ) {
            progress::import_next_note(&tx, &book_id, note, at)?;
        }
    }

    tx.commit()?;
    Ok(report)
}

/// Resolves the export id to a local id: first a match in the document, then a local
/// book (an id that is not among the document's books but stands in the library).
fn resolve_book(
    conn: &Connection,
    resolved: &HashMap<String, String>,
    book_id: &str,
) -> Result<Option<String>, StoreError> {
    if let Some(local) = resolved.get(book_id) {
        return Ok(Some(local.clone()));
    }
    Ok(books::book_by_id(conn, book_id)?.map(|book| book.id))
}

fn locator_json(locator: &serde_json::Value) -> Result<String, StoreError> {
    serde_json::to_string(locator).map_err(|error| StoreError::Export(error.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::annotations::{
        all_annotations, get_annotation, list_annotations, search_annotations,
    };
    use crate::books::{NewBook, insert_book};
    use crate::progress::{get_progress, resume_context, save_resume_snippet, set_next_note};
    use booksmith_core::export::{
        EXPORT_SCHEMA, EXPORT_VERSION, ExportAnnotation, ExportBook, ExportProgress, from_json,
        to_json,
    };
    use std::time::Instant;

    const STAMP: &str = "2026-10-29T12:00:00Z";

    struct Fixture {
        _dir: tempfile::TempDir,
        conn: Connection,
    }

    fn fixture() -> Fixture {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("booksmith.db");
        let mut conn = crate::open(&path).expect("open");
        crate::migrate(&mut conn, None).expect("migrate");
        Fixture { _dir: dir, conn }
    }

    fn seed_book(
        conn: &Connection,
        id: &str,
        content_hash: Option<&str>,
        quick_hash: &str,
        file_size: i64,
    ) {
        insert_book(
            conn,
            &NewBook {
                id: id.to_owned(),
                file_path: format!("C:\\books\\{id}.pdf"),
                path_key: format!("c:\\books\\{id}.pdf"),
                file_name: format!("{id}.pdf"),
                format: "pdf".to_owned(),
                file_size,
                quick_hash: quick_hash.to_owned(),
                title: format!("Book {id}"),
                author: None,
                sort_title: format!("BOOK {id}"),
                origin: "opened".to_owned(),
                added_at: STAMP.to_owned(),
                updated_at: STAMP.to_owned(),
            },
        )
        .expect("seed book");
        if let Some(hash) = content_hash {
            conn.execute(
                "UPDATE books SET content_hash = ?2 WHERE id = ?1",
                rusqlite::params![id, hash],
            )
            .expect("set content hash");
        }
    }

    fn locator(page: i64) -> serde_json::Value {
        serde_json::json!({ "v": 1, "type": "pdf", "page": page })
    }

    fn export_book(id: &str) -> ExportBook {
        ExportBook {
            id: id.to_owned(),
            content_hash: Some(format!("hash-{id}")),
            quick_hash: format!("q-{id}"),
            file_name: format!("{id}.pdf"),
            file_size: 4096,
            format: "pdf".to_owned(),
            title: format!("Book {id}"),
            author: None,
            series: None,
            volume: None,
        }
    }

    fn export_annotation(id: &str, book_id: &str, deleted: bool) -> ExportAnnotation {
        ExportAnnotation {
            id: id.to_owned(),
            book_id: book_id.to_owned(),
            kind: "highlight".to_owned(),
            locator: locator(3),
            anchored_hash: "q-b1".to_owned(),
            quote: Some(format!("Işık {id}")),
            note: Some(format!("Not {id}")),
            color: Some("yellow".to_owned()),
            style: Some("marker".to_owned()),
            tags: Vec::new(),
            anchor_state: "ok".to_owned(),
            created_at: STAMP.to_owned(),
            updated_at: STAMP.to_owned(),
            deleted_at: deleted.then(|| "2026-10-29T13:00:00Z".to_owned()),
        }
    }

    fn doc(books: Vec<ExportBook>, annotations: Vec<ExportAnnotation>) -> ExportDoc {
        ExportDoc {
            schema: EXPORT_SCHEMA.to_owned(),
            version: EXPORT_VERSION,
            exported_at: STAMP.to_owned(),
            app_version: "0.1.0".to_owned(),
            books,
            progress: vec![ExportProgress {
                book_id: "b1".to_owned(),
                locator: locator(7),
                anchored_hash: "q-b1".to_owned(),
                percent: 0.7,
                page_label: Some("7".to_owned()),
                updated_at: STAMP.to_owned(),
                next_note: None,
                next_note_at: None,
            }],
            annotations,
        }
    }

    fn count(conn: &Connection, sql: &str) -> u32 {
        conn.query_row(sql, [], |row| row.get(0)).expect("count")
    }

    #[test]
    fn import_adds_annotations_and_progress_once_then_is_idempotent() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1", None, "q-b1", 4096);
        let doc = doc(
            vec![export_book("b1")],
            vec![
                export_annotation("a-live", "b1", false),
                export_annotation("a-dead", "b1", true),
            ],
        );

        let first = import_export_doc(&mut fixture.conn, &doc).expect("first import");
        assert_eq!(first.books_added, 0, "no file path, no book row");
        assert_eq!(first.books_skipped, 0);
        assert_eq!(first.annotations_added, 2);
        assert_eq!(first.annotations_skipped, 0);
        assert_eq!(first.tombstones, 1);
        assert_eq!(first.progress_updated, 1);
        assert_eq!(first.progress_skipped, 0);
        assert_eq!(count(&fixture.conn, "SELECT COUNT(*) FROM annotations"), 2);

        let second = import_export_doc(&mut fixture.conn, &doc).expect("second import");
        assert_eq!(second.annotations_added, 0, "idempotent");
        assert_eq!(second.annotations_skipped, 2);
        assert_eq!(second.tombstones, 0);
        assert_eq!(second.progress_updated, 0);
        assert_eq!(second.progress_skipped, 1);
        assert_eq!(count(&fixture.conn, "SELECT COUNT(*) FROM annotations"), 2);
    }

    #[test]
    fn tombstone_is_preserved_and_hidden_from_search() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1", None, "q-b1", 4096);
        let doc = doc(
            vec![export_book("b1")],
            vec![
                export_annotation("a-live", "b1", false),
                export_annotation("a-dead", "b1", true),
            ],
        );
        import_export_doc(&mut fixture.conn, &doc).expect("import");

        let tomb = get_annotation(&fixture.conn, "a-dead")
            .expect("get")
            .expect("tombstone row stays");
        assert_eq!(
            tomb.deleted_at.as_deref(),
            Some("2026-10-29T13:00:00Z"),
            "mezar taşı korunur"
        );
        let listed: Vec<String> = list_annotations(&fixture.conn, "b1")
            .expect("list")
            .into_iter()
            .map(|row| row.id)
            .collect();
        assert_eq!(listed, ["a-live"]);
        let hits: Vec<String> = search_annotations(&fixture.conn, "isik")
            .expect("search")
            .into_iter()
            .map(|hit| hit.id)
            .collect();
        assert_eq!(hits, ["a-live"], "tombstone must not be searchable");
    }

    #[test]
    fn unknown_book_is_skipped_and_reported() {
        let mut fixture = fixture();
        let doc = doc(
            vec![export_book("ghost")],
            vec![export_annotation("a-ghost", "ghost", false)],
        );
        let report = import_export_doc(&mut fixture.conn, &doc).expect("import");

        assert_eq!(report.books_skipped, 1);
        assert_eq!(report.annotations_added, 0);
        assert_eq!(report.annotations_skipped, 1);
        assert_eq!(report.progress_skipped, 1);
        assert_eq!(count(&fixture.conn, "SELECT COUNT(*) FROM annotations"), 0);
        assert_eq!(
            count(&fixture.conn, "SELECT COUNT(*) FROM reading_progress"),
            0
        );
    }

    #[test]
    fn content_hash_and_quick_hash_match_local_books_and_remap_ids() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "local-1", Some("hash-exported"), "q-x", 4096);
        seed_book(&fixture.conn, "local-2", None, "q-y", 8192);
        let mut exported = export_book("exported-1");
        exported.content_hash = Some("hash-exported".to_owned());
        exported.quick_hash = "q-x".to_owned();
        let mut quick = export_book("exported-2");
        quick.content_hash = None;
        quick.quick_hash = "q-y".to_owned();
        quick.file_size = 8192;
        let doc = doc(
            vec![exported, quick],
            vec![
                export_annotation("a-1", "exported-1", false),
                export_annotation("a-2", "exported-2", false),
            ],
        );

        let report = import_export_doc(&mut fixture.conn, &doc).expect("import");
        assert_eq!(report.books_skipped, 0);
        assert_eq!(report.annotations_added, 2);

        let books: Vec<String> = all_annotations(&fixture.conn, true)
            .expect("all")
            .into_iter()
            .map(|row| row.book_id)
            .collect();
        assert_eq!(
            books,
            ["local-1", "local-2"],
            "ids are remapped to local books"
        );
    }

    #[test]
    fn import_is_atomic_and_writes_nothing_on_failure() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1", None, "q-b1", 4096);
        let mut broken = export_annotation("a-broken", "b1", false);
        broken.kind = "scribble".to_owned();
        let doc = doc(
            vec![export_book("b1")],
            vec![export_annotation("a-ok", "b1", false), broken],
        );

        let error = import_export_doc(&mut fixture.conn, &doc).expect_err("CHECK must fail");
        assert!(matches!(error, StoreError::Sqlite(_)));
        assert_eq!(
            count(&fixture.conn, "SELECT COUNT(*) FROM annotations"),
            0,
            "failed import must roll back the first row too"
        );
        assert_eq!(
            count(&fixture.conn, "SELECT COUNT(*) FROM reading_progress"),
            0
        );
        assert_eq!(
            count(&fixture.conn, "SELECT COUNT(*) FROM annotations_fts"),
            0
        );
    }

    #[test]
    fn hash_match_against_a_removed_book_still_attaches_notes_and_progress() {
        // Export -> remove -> import: even if the export id differs from the local one
        // the content match attaches to the removed row (same as an id match);
        // the row stays `removed`, notes are preserved and remain in the export.
        for (content_hash, quick_hash) in [(Some("hash-b1"), "q-local"), (None, "q-b1")] {
            let mut fixture = fixture();
            seed_book(&fixture.conn, "local1", content_hash, quick_hash, 4096);
            crate::books::remove(&fixture.conn, "local1").expect("remove");
            let doc = doc(
                vec![export_book("b1")],
                vec![export_annotation("a-live", "b1", false)],
            );

            let report = import_export_doc(&mut fixture.conn, &doc).expect("import");
            assert_eq!(report.books_skipped, 0, "{content_hash:?}");
            assert_eq!(report.annotations_added, 1, "{content_hash:?}");
            assert_eq!(report.annotations_skipped, 0, "{content_hash:?}");
            assert_eq!(report.progress_updated, 1, "{content_hash:?}");
            let notes = list_annotations(&fixture.conn, "local1").expect("list");
            assert_eq!(notes.len(), 1, "notlar kaldırılmış satıra bağlandı");
            assert!(
                get_progress(&fixture.conn, "local1")
                    .expect("get")
                    .is_some()
            );
            let status: String = fixture
                .conn
                .query_row("SELECT status FROM books WHERE id = 'local1'", [], |row| {
                    row.get(0)
                })
                .expect("status");
            assert_eq!(status, "removed", "satır kaldırılmış kalır");
        }
    }

    #[test]
    fn hash_match_prefers_a_visible_book_over_a_removed_one() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "aaa-removed", Some("hash-b1"), "q-1", 4096);
        seed_book(&fixture.conn, "zzz-visible", Some("hash-b1"), "q-2", 4096);
        crate::books::remove(&fixture.conn, "aaa-removed").expect("remove");

        let doc = doc(
            vec![export_book("b1")],
            vec![export_annotation("a-live", "b1", false)],
        );
        import_export_doc(&mut fixture.conn, &doc).expect("import");
        assert_eq!(
            list_annotations(&fixture.conn, "zzz-visible")
                .expect("visible")
                .len(),
            1
        );
        assert!(
            list_annotations(&fixture.conn, "aaa-removed")
                .expect("removed")
                .is_empty()
        );
    }

    #[test]
    fn newer_local_progress_wins_and_last_opened_is_untouched() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1", None, "q-b1", 4096);
        fixture
            .conn
            .execute(
                "INSERT INTO reading_progress (book_id, locator_json, anchored_hash, percent, page_label, updated_at)
                 VALUES ('b1', '{\"v\":1,\"type\":\"pdf\",\"page\":9}', 'q-b1', 0.9, '9', '2026-10-30T00:00:00Z')",
                [],
            )
            .expect("seed progress");

        let report = import_export_doc(&mut fixture.conn, &doc(vec![export_book("b1")], vec![]))
            .expect("import");
        assert_eq!(report.progress_updated, 0);
        assert_eq!(report.progress_skipped, 1);
        let stored = get_progress(&fixture.conn, "b1")
            .expect("get")
            .expect("row");
        assert_eq!(stored.percent, 0.9, "newer local progress is kept");
        let last_opened: Option<String> = fixture
            .conn
            .query_row(
                "SELECT last_opened_at FROM books WHERE id = 'b1'",
                [],
                |row| row.get(0),
            )
            .expect("last_opened_at");
        assert_eq!(last_opened, None, "import must not touch last_opened_at");
    }

    #[test]
    fn round_trip_through_json_and_the_database_keeps_every_field() {
        let mut source = fixture();
        seed_book(&source.conn, "b1", Some("hash-b1"), "q-b1", 4096);
        let original = doc(
            vec![export_book("b1")],
            vec![
                export_annotation("a-live", "b1", false),
                export_annotation("a-dead", "b1", true),
            ],
        );
        import_export_doc(&mut source.conn, &original).expect("seed source");
        let exported = {
            let books = crate::books::all_books(&source.conn).expect("books");
            let progress = crate::progress::all_progress(&source.conn).expect("progress");
            let annotations = crate::annotations::all_annotations(&source.conn, true).expect("ann");
            ExportDoc {
                schema: EXPORT_SCHEMA.to_owned(),
                version: EXPORT_VERSION,
                exported_at: STAMP.to_owned(),
                app_version: "0.1.0".to_owned(),
                books: books.iter().map(book_to_export).collect(),
                progress: progress.iter().map(progress_to_export).collect(),
                annotations: annotations.iter().map(annotation_to_export).collect(),
            }
        };
        let json = to_json(&exported);
        let parsed = from_json(&json).expect("parse");

        let mut target = fixture();
        seed_book(&target.conn, "b1", Some("hash-b1"), "q-b1", 4096);
        let report = import_export_doc(&mut target.conn, &parsed).expect("import");
        assert_eq!(report.annotations_added, 2);
        assert_eq!(report.tombstones, 1);

        let mut reexport = exported.clone();
        let target_annotations =
            crate::annotations::all_annotations(&target.conn, true).expect("ann");
        reexport.annotations = target_annotations
            .iter()
            .map(annotation_to_export)
            .collect();
        let target_progress = crate::progress::all_progress(&target.conn).expect("prog");
        reexport.progress = target_progress.iter().map(progress_to_export).collect();
        let target_books = crate::books::all_books(&target.conn).expect("books");
        reexport.books = target_books.iter().map(book_to_export).collect();

        assert_eq!(reexport, exported, "DB round-trip must keep every field");
    }

    #[test]
    fn next_note_survives_a_v2_export_and_a_clean_library_import() {
        // Source library: progress + "Note for later" (resume_snippet exists too).
        let mut source = fixture();
        seed_book(&source.conn, "b1", Some("hash-b1"), "q-b1", 4096);
        import_export_doc(&mut source.conn, &doc(vec![export_book("b1")], vec![]))
            .expect("seed progress");
        set_next_note(
            &source.conn,
            "b1",
            Some("Üçüncü bölümden başla"),
            "2026-11-12T20:00:00Z",
        )
        .expect("next note");
        save_resume_snippet(&source.conn, "b1", Some("Kitaptan bir cümle.")).expect("snippet");

        let progress = crate::progress::all_progress(&source.conn).expect("progress");
        let notes = crate::progress::all_next_notes(&source.conn).expect("notes");
        let exported = ExportDoc {
            schema: EXPORT_SCHEMA.to_owned(),
            version: EXPORT_VERSION,
            exported_at: STAMP.to_owned(),
            app_version: "0.1.0".to_owned(),
            books: vec![export_book("b1")],
            progress: progress
                .iter()
                .map(|row| {
                    let mut export = progress_to_export(row);
                    if let Some((note, at)) = notes.get(&row.book_id) {
                        export.next_note = Some(note.clone());
                        export.next_note_at = Some(at.clone());
                    }
                    export
                })
                .collect(),
            annotations: vec![],
        };
        let json = to_json(&exported);
        assert_eq!(exported.version, 2);
        assert!(json.contains("Üçüncü bölümden başla"));
        assert!(
            !json.contains("Kitaptan bir cümle"),
            "resume_snippet must stay out of the export"
        );

        // Clean library (same book, no progress): importing brings the note back.
        let mut target = fixture();
        seed_book(&target.conn, "b1", Some("hash-b1"), "q-b1", 4096);
        let parsed = from_json(&json).expect("parse");
        import_export_doc(&mut target.conn, &parsed).expect("import");
        let context = resume_context(&target.conn, "b1").expect("context");
        assert_eq!(context.next_note.as_deref(), Some("Üçüncü bölümden başla"));
        assert_eq!(
            context.next_note_at.as_deref(),
            Some("2026-11-12T20:00:00Z")
        );
        assert_eq!(context.snippet, None, "snippet never travels");

        // The second import is idempotent; a newer local note is not overwritten.
        set_next_note(
            &target.conn,
            "b1",
            Some("Yerelde daha yeni"),
            "2026-11-13T08:00:00Z",
        )
        .expect("newer local note");
        import_export_doc(&mut target.conn, &parsed).expect("re-import");
        let context = resume_context(&target.conn, "b1").expect("context");
        assert_eq!(context.next_note.as_deref(), Some("Yerelde daha yeni"));
    }

    #[test]
    fn v1_export_files_still_import_and_leave_the_next_note_alone() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1", None, "q-b1", 4096);
        let v1 = r#"{
            "schema": "booksmith.export", "version": 1,
            "exported_at": "2026-10-29T12:00:00Z", "app_version": "0.1.0",
            "books": [],
            "progress": [{
                "book_id": "b1",
                "locator": { "v": 1, "type": "pdf", "page": 7 },
                "anchored_hash": "q-b1", "percent": 0.7, "page_label": "7",
                "updated_at": "2026-10-29T12:00:00Z"
            }],
            "annotations": []
        }"#;
        let parsed = from_json(v1).expect("v1 parses");
        let report = import_export_doc(&mut fixture.conn, &parsed).expect("import v1");
        assert_eq!(report.progress_updated, 1);
        let context = resume_context(&fixture.conn, "b1").expect("context");
        assert_eq!((context.next_note, context.next_note_at), (None, None));
    }

    fn book_to_export(book: &crate::books::Book) -> ExportBook {
        ExportBook {
            id: book.id.clone(),
            content_hash: book.content_hash.clone(),
            quick_hash: book.quick_hash.clone(),
            file_name: book.file_name.clone(),
            file_size: book.file_size,
            format: book.format.clone(),
            title: book.title.clone(),
            author: book.author.clone(),
            series: book.series.clone(),
            volume: book.volume.clone(),
        }
    }

    fn export_locator(json: &str) -> serde_json::Value {
        serde_json::from_str(json).expect("stored locator parses")
    }

    fn progress_to_export(row: &crate::progress::StoredProgress) -> ExportProgress {
        ExportProgress {
            book_id: row.book_id.clone(),
            locator: export_locator(&row.locator_json),
            anchored_hash: row.anchored_hash.clone(),
            percent: row.percent,
            page_label: row.page_label.clone(),
            updated_at: row.updated_at.clone(),
            next_note: None,
            next_note_at: None,
        }
    }

    fn annotation_to_export(row: &crate::annotations::StoredAnnotation) -> ExportAnnotation {
        ExportAnnotation {
            id: row.id.clone(),
            book_id: row.book_id.clone(),
            kind: row.kind.clone(),
            locator: export_locator(&row.locator_json),
            anchored_hash: row.anchored_hash.clone(),
            quote: row.quote.clone(),
            note: row.note.clone(),
            color: row.color.clone(),
            style: row.style.clone(),
            tags: Vec::new(),
            anchor_state: row.anchor_state.clone(),
            created_at: row.created_at.clone(),
            updated_at: row.updated_at.clone(),
            deleted_at: row.deleted_at.clone(),
        }
    }

    #[test]
    fn thousand_annotation_import_stays_within_budget() {
        let mut fixture = fixture();
        seed_book(&fixture.conn, "b1", Some("hash-b1"), "q-b1", 4096);
        let annotations: Vec<ExportAnnotation> = (0..1_000)
            .map(|index| {
                let mut row = export_annotation(&format!("a-{index:04}"), "b1", index % 20 == 19);
                row.locator = locator((index % 50) as i64 + 1);
                row
            })
            .collect();
        let doc = doc(vec![export_book("b1")], annotations);
        let json = to_json(&doc);

        let start = Instant::now();
        let report = import_export_doc(&mut fixture.conn, &doc).expect("import");
        let elapsed = start.elapsed();
        eprintln!(
            "1000 annotation import: {} ms, document {} bytes, added {}",
            elapsed.as_millis(),
            json.len(),
            report.annotations_added
        );
        assert_eq!(report.annotations_added, 1_000);
        assert!(
            elapsed < std::time::Duration::from_secs(5),
            "import took {elapsed:?}, budget 5 s"
        );
    }
}
