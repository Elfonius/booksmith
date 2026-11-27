//! End to end through the public API: open -> migrate -> add book -> add note -> folded search.
//!
//! Unit tests live in the crate; this file checks the externally visible surface.

use booksmith_store::{
    NewAnnotation, StoreError, insert_annotation, migrate, open, search_annotations,
};

fn insert_book(conn: &rusqlite::Connection, id: &str) {
    conn.execute(
        "INSERT INTO books (
            id, file_path, path_key, file_name, format, file_size, quick_hash,
            title, sort_title, added_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, 'pdf', 2048, ?5, ?6, ?7, ?8, ?8)",
        rusqlite::params![
            id,
            format!("C:/books/{id}.pdf"),
            format!("c:/books/{id}.pdf"),
            format!("{id}.pdf"),
            format!("quick-{id}"),
            "Işık Kitabı",
            "isik kitabi",
            "2026-10-29T10:00:00Z",
        ],
    )
    .expect("insert book");
}

#[test]
fn open_migrate_insert_and_search_round_trip() {
    let dir = tempfile::tempdir().expect("temp dir");
    let path = dir.path().join("booksmith.db");

    let mut conn = open(&path).expect("open");
    assert_eq!(migrate(&mut conn, None).expect("migrate"), 7);
    insert_book(&conn, "b1");

    let annotation = NewAnnotation {
        id: "a1".to_owned(),
        book_id: "b1".to_owned(),
        kind: "highlight".to_owned(),
        locator_json: r#"{"v":1,"page":3}"#.to_owned(),
        anchored_hash: "quick-b1".to_owned(),
        quote: Some("IŞIK yayıldı".to_owned()),
        note: Some("Kâğıt üzerine yazıldı".to_owned()),
        color: Some("yellow".to_owned()),
        style: Some("marker".to_owned()),
        created_at: "2026-10-29T10:00:00Z".to_owned(),
        updated_at: "2026-10-29T10:00:00Z".to_owned(),
    };
    insert_annotation(&mut conn, &annotation).expect("insert annotation");

    let hits = search_annotations(&conn, "Işık").expect("search");
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].id, "a1");
    assert_eq!(hits[0].book_id, "b1");
    assert_eq!(hits[0].kind, "highlight");
    assert_eq!(hits[0].quote.as_deref(), Some("IŞIK yayıldı"));
    assert_eq!(hits[0].note.as_deref(), Some("Kâğıt üzerine yazıldı"));
    assert!(hits[0].rank.is_finite(), "bm25 rank must be a number");

    // The original text comes back, not the folded text.
    let note_hits = search_annotations(&conn, "kagit").expect("search");
    assert_eq!(note_hits.len(), 1);
    assert_eq!(note_hits[0].id, "a1");

    assert!(
        search_annotations(&conn, "bulunmayan")
            .expect("search")
            .is_empty()
    );
}

#[test]
fn newer_schema_version_surfaces_as_a_migration_error() {
    let dir = tempfile::tempdir().expect("temp dir");
    let path = dir.path().join("booksmith.db");
    let mut conn = open(&path).expect("open");
    migrate(&mut conn, None).expect("migrate");
    conn.pragma_update(None, "user_version", 42)
        .expect("bump version");

    match migrate(&mut conn, None) {
        Err(StoreError::Migration(message)) => assert!(message.contains("42")),
        other => panic!("expected Migration error, got {other:?}"),
    }
}
