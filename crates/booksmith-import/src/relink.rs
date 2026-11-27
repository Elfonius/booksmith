//! Finding a moved/renamed file by its content and relinking it.
//!
//! The new location of a missing book (its file is not at the recorded path) is found by searching the library folders for a file with **the same
//! content**: first size (cheap), then the quick hash, and the full hash if the book's full hash
//! is recorded. What is found is only a **suggestion**; relinking is done with user confirmation
//! ([`apply_relink`]), there is no automatic or silent move. Relinking keeps the book id:
//! notes, progress, shelves and title stay as they are (all keyed to `books.id`).
//! If the same content is registered as another book at another path it is **not merged** ([`RelinkError::Taken`]).
//! Files are only read.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use booksmith_store::StoreError;
use booksmith_store::books::{
    Book, RelinkTarget, book_by_id, book_by_path_key, relink_book, set_content_hash,
};
use rusqlite::Connection;

use crate::error::ImportError;
use crate::hash::{content_hash, quick_hash};
use crate::path_key::path_key;
use crate::scan::{ScanLimits, format_of, walk_folder};

/// A candidate file found for a missing book.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RelinkCandidate {
    pub book_id: String,
    pub path: PathBuf,
}

/// Is it a missing (file absent), non-removed book?
///
/// The path from the DB first goes through the security gate: on a UNC/device/ADS/mapped network
/// drive `is_file` does not go out to SMB, and the book counts as "missing".
fn is_missing(book: &Book) -> bool {
    if book.status == "removed" {
        return false;
    }
    use booksmith_core::pathguard::{PathGate, PathKind, gate_path};
    match gate_path(&book.file_path, PathKind::Book) {
        PathGate::Ready(checked) => !checked.is_file(),
        PathGate::Network(_) | PathGate::Rejected(_) => true,
    }
}

/// Under `roots`, searches for files with the same content as the **missing** books in `book_ids`. At most one
/// candidate per book is returned (the first match in path order). Paths belonging to another book record
/// are not candidates (the link would collide). If a root cannot be read, that root is skipped.
pub fn find_relink_candidates(
    conn: &Connection,
    roots: &[PathBuf],
    book_ids: &[String],
    limits: ScanLimits,
    cancel: &AtomicBool,
) -> Result<Vec<RelinkCandidate>, ImportError> {
    let mut wanted: HashMap<u64, Vec<Book>> = HashMap::new();
    for id in book_ids {
        if let Some(book) = book_by_id(conn, id)?
            && is_missing(&book)
        {
            wanted
                .entry(u64::try_from(book.file_size).unwrap_or(0))
                .or_default()
                .push(book);
        }
    }
    if wanted.is_empty() {
        return Ok(Vec::new());
    }
    let mut found: HashMap<String, PathBuf> = HashMap::new();
    'roots: for root in roots {
        let Ok(walked) = walk_folder(root, limits, cancel, &mut |_, _| {}) else {
            continue;
        };
        for file in walked.files {
            if cancel.load(Ordering::Relaxed) {
                break 'roots;
            }
            let Some(books) = wanted.get(&file.size) else {
                continue;
            };
            let candidates: Vec<&Book> = books
                .iter()
                .filter(|book| !found.contains_key(&book.id))
                .filter(|book| format_of(&file.path) == Some(book.format.as_str()))
                .collect();
            if candidates.is_empty() {
                continue;
            }
            let key = path_key(&file.path.to_string_lossy());
            if book_by_path_key(conn, &key)?.is_some() {
                continue;
            }
            let Ok(quick) = quick_hash(&file.path) else {
                continue;
            };
            let mut full: Option<Option<String>> = None;
            for book in candidates {
                if quick != book.quick_hash {
                    continue;
                }
                let same = match &book.content_hash {
                    None => true,
                    Some(expected) => {
                        let computed = full
                            .get_or_insert_with(|| content_hash(&file.path, cancel).ok().flatten());
                        computed.as_deref() == Some(expected.as_str())
                    }
                };
                if same {
                    found.insert(book.id.clone(), file.path.clone());
                }
            }
        }
    }
    let mut out: Vec<RelinkCandidate> = found
        .into_iter()
        .map(|(book_id, path)| RelinkCandidate { book_id, path })
        .collect();
    out.sort_by(|left, right| left.book_id.cmp(&right.book_id));
    Ok(out)
}

/// Reason a relink was rejected; nothing has been written.
#[derive(Debug)]
pub enum RelinkError {
    /// The book does not exist or was removed from the library.
    NotFound,
    /// The book's recorded file is in place: a non-missing book is not moved.
    NotMissing,
    /// The file could not be read or is not a regular file.
    Unreadable,
    /// The file's format, size or content does not match the book (notes are tied to this content).
    Mismatch,
    /// This file is registered in the library as another book; no merging.
    Taken,
    Store(StoreError),
}

/// A verified relink ready to be written ([`prepare_relink`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreparedRelink {
    pub book_id: String,
    target: RelinkTarget,
    full_hash: String,
    had_full_hash: bool,
}

/// Verifies the candidate file against the book (format, size, quick hash, and the full hash if recorded).
/// **Does not touch the DB**: a full hash can take seconds on a large file; the caller runs it outside the DB
/// lock and does the write separately with [`commit_relink`].
pub fn prepare_relink(
    book: &Book,
    new_path: &Path,
    cancel: &AtomicBool,
) -> Result<PreparedRelink, RelinkError> {
    let metadata = std::fs::metadata(new_path).map_err(|_| RelinkError::Unreadable)?;
    if !metadata.is_file() {
        return Err(RelinkError::Unreadable);
    }
    if format_of(new_path) != Some(book.format.as_str()) {
        return Err(RelinkError::Mismatch);
    }
    let size = i64::try_from(metadata.len()).unwrap_or(i64::MAX);
    if size != book.file_size {
        return Err(RelinkError::Mismatch);
    }
    let quick = quick_hash(new_path).map_err(|_| RelinkError::Unreadable)?;
    if quick != book.quick_hash {
        return Err(RelinkError::Mismatch);
    }
    let full = content_hash(new_path, cancel)
        .map_err(|_| RelinkError::Unreadable)?
        .ok_or(RelinkError::Unreadable)?;
    if let Some(expected) = &book.content_hash
        && *expected != full
    {
        return Err(RelinkError::Mismatch);
    }
    let text = new_path.to_string_lossy().into_owned();
    let file_name = new_path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|name| !name.is_empty())
        .ok_or(RelinkError::Unreadable)?;
    Ok(PreparedRelink {
        book_id: book.id.clone(),
        target: RelinkTarget {
            path_key: path_key(&text),
            file_path: text,
            file_name,
            file_size: size,
            quick_hash: quick,
        },
        full_hash: full,
        had_full_hash: book.content_hash.is_some(),
    })
}

/// Writes the prepared link. The book must still exist, not be removed and still be missing (the state may have
/// changed between verification and the write). The book row is updated with a single `UPDATE`; notes
/// and progress are untouched. If the book has no full hash it is written (identity strengthens).
pub fn commit_relink(
    conn: &Connection,
    prepared: &PreparedRelink,
    now: &str,
) -> Result<Book, RelinkError> {
    let book = book_by_id(conn, &prepared.book_id)
        .map_err(RelinkError::Store)?
        .filter(|book| book.status != "removed")
        .ok_or(RelinkError::NotFound)?;
    if !is_missing(&book) {
        return Err(RelinkError::NotMissing);
    }
    relink_book(conn, &prepared.book_id, &prepared.target, now).map_err(|error| match error {
        StoreError::Conflict(_) => RelinkError::Taken,
        StoreError::NotFound(_) => RelinkError::NotFound,
        other => RelinkError::Store(other),
    })?;
    if !prepared.had_full_hash {
        let _ = set_content_hash(conn, &prepared.book_id, &prepared.full_hash);
    }
    book_by_id(conn, &prepared.book_id)
        .map_err(RelinkError::Store)?
        .ok_or(RelinkError::NotFound)
}

/// Relinks with user confirmation: [`prepare_relink`] + [`commit_relink`] in a single call (for callers that
/// cannot split the lock, and for tests). A non-missing book is not moved.
pub fn apply_relink(
    conn: &Connection,
    book_id: &str,
    new_path: &Path,
    now: &str,
    cancel: &AtomicBool,
) -> Result<Book, RelinkError> {
    let book = book_by_id(conn, book_id)
        .map_err(RelinkError::Store)?
        .filter(|book| book.status != "removed")
        .ok_or(RelinkError::NotFound)?;
    if !is_missing(&book) {
        return Err(RelinkError::NotMissing);
    }
    let prepared = prepare_relink(&book, new_path, cancel)?;
    commit_relink(conn, &prepared, now)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::register::{Origin, register_file};
    use booksmith_store::annotations::{NewAnnotation, insert_annotation, list_annotations};
    use booksmith_store::progress::{NewProgress, get_progress, upsert_progress};

    const NOW: &str = "2026-11-18T10:00:00Z";

    fn no_cancel() -> AtomicBool {
        AtomicBool::new(false)
    }

    fn test_db() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().expect("temp dir");
        let mut conn = booksmith_store::open(&dir.path().join("booksmith.db")).expect("open");
        booksmith_store::migrate(&mut conn, None).expect("migrate");
        (dir, conn)
    }

    fn pdf_bytes(seed: u8, size: usize) -> Vec<u8> {
        let mut data = b"%PDF-1.4\n".to_vec();
        data.extend((0..size).map(|index| (index as u8).wrapping_mul(seed).wrapping_add(seed)));
        data
    }

    fn write(path: &Path, bytes: &[u8]) {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).expect("mkdir");
        }
        std::fs::write(path, bytes).expect("write");
    }

    fn register(conn: &mut Connection, path: &Path) -> Book {
        register_file(conn, &path.to_string_lossy(), Origin::Library, NOW, false).expect("register")
    }

    fn annotate(conn: &mut Connection, book_id: &str) {
        insert_annotation(
            conn,
            &NewAnnotation {
                id: "n1".to_owned(),
                book_id: book_id.to_owned(),
                kind: "highlight".to_owned(),
                locator_json: r#"{"v":1,"type":"pdf","page":2}"#.to_owned(),
                anchored_hash: "q:1".to_owned(),
                quote: Some("Işık".to_owned()),
                note: Some("not".to_owned()),
                color: None,
                style: None,
                created_at: NOW.to_owned(),
                updated_at: NOW.to_owned(),
            },
        )
        .expect("note");
        upsert_progress(
            conn,
            &NewProgress {
                book_id: book_id.to_owned(),
                locator_json: r#"{"v":1,"type":"pdf","page":7}"#.to_owned(),
                anchored_hash: "q:1".to_owned(),
                percent: 0.7,
                page_label: Some("7".to_owned()),
                updated_at: NOW.to_owned(),
            },
        )
        .expect("progress");
    }

    /// Registers a book, notes, then moves the file to a different folder/name.
    fn moved_book(conn: &mut Connection, base: &Path, with_hash: bool) -> (Book, PathBuf) {
        let old = base.join("eski/kitap.pdf");
        write(&old, &pdf_bytes(9, 4000));
        let book = register(conn, &old);
        if with_hash {
            let hash = content_hash(&old, &no_cancel())
                .expect("hash")
                .expect("some");
            set_content_hash(conn, &book.id, &hash).expect("set");
        }
        annotate(conn, &book.id);
        let new = base.join("yeni/alt/yeniden-adlandirilmis.pdf");
        write(&new, &pdf_bytes(9, 4000));
        std::fs::remove_file(&old).expect("the file moves away");
        (book, new)
    }

    #[test]
    fn a_moved_and_renamed_file_is_found_by_content_in_the_roots() {
        for with_hash in [false, true] {
            let (_dbdir, mut conn) = test_db();
            let lib = tempfile::tempdir().expect("library");
            let (book, new) = moved_book(&mut conn, lib.path(), with_hash);
            // A foreign file of the same size but different content is not a candidate.
            write(&lib.path().join("yeni/yabanci.pdf"), &pdf_bytes(5, 4000));

            let found = find_relink_candidates(
                &conn,
                &[lib.path().join("yeni")],
                std::slice::from_ref(&book.id),
                ScanLimits::default(),
                &no_cancel(),
            )
            .expect("find");

            assert_eq!(
                found,
                [RelinkCandidate {
                    book_id: book.id.clone(),
                    path: new
                }],
                "with_hash={with_hash}"
            );
        }
    }

    #[test]
    fn nothing_is_suggested_for_present_books_or_when_no_file_matches() {
        let (_dbdir, mut conn) = test_db();
        let lib = tempfile::tempdir().expect("library");
        let present = lib.path().join("durur.pdf");
        write(&present, &pdf_bytes(3, 3000));
        let present_book = register(&mut conn, &present);
        let (missing_book, new) = moved_book(&mut conn, lib.path(), false);
        std::fs::remove_file(&new).expect("no copy anywhere");

        let found = find_relink_candidates(
            &conn,
            &[lib.path().to_path_buf()],
            &[present_book.id, missing_book.id],
            ScanLimits::default(),
            &no_cancel(),
        )
        .expect("find");
        assert!(found.is_empty());
    }

    #[test]
    fn a_file_already_registered_as_another_book_is_not_a_candidate() {
        let (_dbdir, mut conn) = test_db();
        let lib = tempfile::tempdir().expect("library");
        let (book, new) = moved_book(&mut conn, lib.path(), false);
        let other = register(&mut conn, &new);
        assert_ne!(other.id, book.id);

        let found = find_relink_candidates(
            &conn,
            &[lib.path().to_path_buf()],
            std::slice::from_ref(&book.id),
            ScanLimits::default(),
            &no_cancel(),
        )
        .expect("find");
        assert!(found.is_empty(), "linking would merge two records");
    }

    #[test]
    fn applying_a_relink_keeps_identity_notes_and_progress_round_trip() {
        let (_dbdir, mut conn) = test_db();
        let lib = tempfile::tempdir().expect("library");
        let (book, new) = moved_book(&mut conn, lib.path(), false);

        let linked = apply_relink(&conn, &book.id, &new, "2026-11-19T09:00:00Z", &no_cancel())
            .expect("relink");

        assert_eq!(linked.id, book.id, "same record, not a new one");
        assert_eq!(linked.file_name, "yeniden-adlandirilmis.pdf");
        assert_eq!(Path::new(&linked.file_path), new);
        assert!(
            linked
                .content_hash
                .as_deref()
                .is_some_and(|hash| hash.starts_with("c:")),
            "identity is strengthened with the full hash"
        );
        let notes = list_annotations(&conn, &book.id).expect("notes");
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].note.as_deref(), Some("not"));
        let progress = get_progress(&conn, &book.id)
            .expect("progress")
            .expect("row");
        assert_eq!(progress.percent, 0.7);
        let books: i64 = conn
            .query_row("SELECT COUNT(*) FROM books", [], |row| row.get(0))
            .expect("count");
        assert_eq!(books, 1, "nothing was merged or duplicated");
    }

    #[test]
    fn applying_refuses_different_content_a_present_book_and_a_taken_path() {
        let (_dbdir, mut conn) = test_db();
        let lib = tempfile::tempdir().expect("library");
        let (book, new) = moved_book(&mut conn, lib.path(), true);

        // Same size, different content.
        let other = lib.path().join("baska.pdf");
        write(&other, &pdf_bytes(5, 4000));
        assert!(matches!(
            apply_relink(&conn, &book.id, &other, NOW, &no_cancel()),
            Err(RelinkError::Mismatch)
        ));
        // A different format.
        let renamed = lib.path().join("kitap.epub");
        write(&renamed, &pdf_bytes(9, 4000));
        assert!(matches!(
            apply_relink(&conn, &book.id, &renamed, NOW, &no_cancel()),
            Err(RelinkError::Mismatch)
        ));
        // No path.
        assert!(matches!(
            apply_relink(
                &conn,
                &book.id,
                &lib.path().join("yok.pdf"),
                NOW,
                &no_cancel()
            ),
            Err(RelinkError::Unreadable)
        ));
        // Unknown book.
        assert!(matches!(
            apply_relink(&conn, "yok", &new, NOW, &no_cancel()),
            Err(RelinkError::NotFound)
        ));
        // The target path belongs to another book: no merging.
        let taken = register(&mut conn, &new);
        assert!(matches!(
            apply_relink(&conn, &book.id, &new, NOW, &no_cancel()),
            Err(RelinkError::Taken)
        ));
        // A book whose file is in place is not moved.
        assert!(matches!(
            apply_relink(&conn, &taken.id, &new, NOW, &no_cancel()),
            Err(RelinkError::NotMissing)
        ));
        // No rejected call changed the record.
        let unchanged = book_by_id(&conn, &book.id).expect("read").expect("book");
        assert_eq!(unchanged.file_path, book.file_path);
    }
}
