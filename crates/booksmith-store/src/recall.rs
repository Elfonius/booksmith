//! Assistant chat memory: the candidate pool. Fully local; no network, no model, no new table.
//!
//! Three sources are read: the user's highlights/notes (`annotations`), Notebook page lines
//! (`mem_pages` bodies) and their counterparts in other books. The pool is filtered **before the spoiler
//! bound**: no candidate may exceed its own book's `furthest_ord`, nothing comes from a book with no
//! progress record; a line's book citations (`reveals_ord`) likewise cannot exceed their own books'
//! bound. Selection and budget live in `booksmith_core::memory::recall` (via `fold()`).

use std::collections::HashMap;

use booksmith_core::ai::{MemoryChunk, SourceKind};
use booksmith_core::locator::furthest_ord_from_locator;
use booksmith_core::memory::recall::{self, Candidate, MemoryContext};
use booksmith_core::memory::{CitationSource, LineAuthor, parse_page};
use rusqlite::{Connection, params};

use crate::StoreError;
use crate::memory::get_furthest_read;

/// Max highlights/notes and Notebook pages taken into the pool (newest first); a cost cap for large libraries.
const MAX_ANNOTATIONS: i64 = 800;
const MAX_PAGES: i64 = 300;

fn furthest_cache(conn: &Connection) -> impl Fn(&str) -> Option<i64> + '_ {
    let cache = std::cell::RefCell::new(HashMap::<String, Option<i64>>::new());
    move |book_id: &str| {
        if let Some(found) = cache.borrow().get(book_id) {
            return *found;
        }
        // A lookup error falls back to the closed default: no bound = no text.
        let value = get_furthest_read(conn, book_id)
            .ok()
            .flatten()
            .map(|(_, ord)| ord);
        cache.borrow_mut().insert(book_id.to_owned(), value);
        value
    }
}

fn live_titles(conn: &Connection) -> Result<HashMap<String, String>, StoreError> {
    let mut stmt = conn
        .prepare("SELECT id, title FROM books WHERE origin = 'library' AND status <> 'removed'")?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<Result<HashMap<_, _>, _>>()?;
    Ok(rows)
}

fn page_label(ord: i64) -> String {
    (ord + 1).to_string()
}

fn annotation_candidates(
    conn: &Connection,
    this_book: &str,
    titles: &HashMap<String, String>,
    out: &mut Vec<Candidate>,
) -> Result<(), StoreError> {
    let mut stmt = conn.prepare(
        "SELECT a.id, a.book_id, a.locator_json, a.quote, a.note
         FROM annotations a
         WHERE a.deleted_at IS NULL AND a.kind IN ('highlight','page_note')
         ORDER BY a.created_at DESC, a.id
         LIMIT ?1",
    )?;
    let rows = stmt
        .query_map(params![MAX_ANNOTATIONS], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, Option<String>>(4)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    for (recency, (id, book_id, locator_json, quote, note)) in rows.into_iter().enumerate() {
        let is_this = book_id == this_book;
        let Some(title) = titles.get(&book_id) else {
            // A removed or out-of-library book; only an open book yields its own notes.
            if !is_this {
                continue;
            }
            push_annotation(
                out,
                &id,
                &book_id,
                "",
                &locator_json,
                quote,
                note,
                true,
                recency,
            );
            continue;
        };
        push_annotation(
            out,
            &id,
            &book_id,
            title,
            &locator_json,
            quote,
            note,
            is_this,
            recency,
        );
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn push_annotation(
    out: &mut Vec<Candidate>,
    id: &str,
    book_id: &str,
    title: &str,
    locator_json: &str,
    quote: Option<String>,
    note: Option<String>,
    is_this: bool,
    recency: usize,
) {
    let Some(ord) = furthest_ord_from_locator(locator_json) else {
        return; // a chunk with an unknown position cannot be bounded: it is not sent
    };
    let quote = quote.map(|q| q.trim().to_owned()).filter(|q| !q.is_empty());
    let note = note.map(|n| n.trim().to_owned()).filter(|n| !n.is_empty());
    let text = match (&quote, &note) {
        (Some(q), Some(n)) => format!("\u{201C}{q}\u{201D} \u{2014} {n}"),
        (Some(q), None) => format!("\u{201C}{q}\u{201D}"),
        (None, Some(n)) => n.clone(),
        (None, None) => return,
    };
    out.push(Candidate {
        chunk: MemoryChunk {
            kind: if is_this {
                SourceKind::Highlight
            } else {
                SourceKind::OtherBook
            },
            book_id: book_id.to_owned(),
            ord,
            locator: page_label(ord),
            label: title.to_owned(),
            ref_id: Some(id.to_owned()),
            text,
        },
        recency,
    });
}

/// `mem_citations` book citations: key -> (`reveals_ord`, `locator_json`).
type StoredBounds = HashMap<String, (Option<i64>, Option<String>)>;

fn stored_citation_bounds(conn: &Connection, page_id: &str) -> Result<StoredBounds, StoreError> {
    let mut stmt = conn.prepare(
        "SELECT key, reveals_ord, locator_json FROM mem_citations
         WHERE page_id = ?1 AND source_kind = 'book'",
    )?;
    let rows = stmt
        .query_map(params![page_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                (
                    row.get::<_, Option<i64>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ),
            ))
        })?
        .collect::<Result<StoredBounds, _>>()?;
    Ok(rows)
}

/// Footnote short position `p42` (page 42 -> ord 41); any other form is unknown (`None`).
fn short_locator_ord(locator: &str) -> Option<i64> {
    let digits = locator.strip_prefix('p')?;
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    digits
        .parse::<i64>()
        .ok()?
        .checked_sub(1)
        .filter(|o| *o >= 0)
}

/// Strips the `[^c1]` footnote markers from the line text (so they do not go to the model or clash with `[n]`).
fn strip_footnote_markers(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(open) = rest.find("[^") {
        out.push_str(&rest[..open]);
        match rest[open..].find(']') {
            Some(close) => rest = &rest[open + close + 1..],
            None => {
                rest = &rest[open..];
                break;
            }
        }
    }
    out.push_str(rest);
    out.trim().to_owned()
}

fn page_candidates(
    conn: &Connection,
    this_book: &str,
    titles: &HashMap<String, String>,
    furthest: &dyn Fn(&str) -> Option<i64>,
    out: &mut Vec<Candidate>,
) -> Result<(), StoreError> {
    let mut stmt = conn.prepare(
        "SELECT id, title, body_md, book_id FROM mem_pages
         WHERE deleted_at IS NULL
         ORDER BY updated_at DESC, id
         LIMIT ?1",
    )?;
    let rows = stmt
        .query_map(params![MAX_PAGES], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<String>>(3)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    for (page_index, (page_id, page_title, body, page_book)) in rows.into_iter().enumerate() {
        let other_book = match &page_book {
            Some(book) if book != this_book => Some(book.clone()),
            _ => None,
        };
        let label = match &other_book {
            Some(book) => match titles.get(book) {
                Some(title) => title.clone(),
                None => continue, // a removed book's page does not enter the conversation
            },
            None => page_title.clone(),
        };
        let Ok(document) = parse_page(&body) else {
            continue; // a corrupt body is silently skipped; the Notebook screen already shows it
        };
        let stored_bounds = stored_citation_bounds(conn, &page_id)?;
        'lines: for (line_index, line) in document.lines.iter().enumerate() {
            if line.author == LineAuthor::Stat || line.text.trim().is_empty() {
                continue;
            }
            let mut ord = 0i64;
            for citation in &line.citations {
                let CitationSource::Book {
                    book_id, locator, ..
                } = &citation.source
                else {
                    continue;
                };
                // The file body carries no `reveals_ord`; the authority is the `mem_citations` row.
                let stored = stored_bounds.get(&citation.key);
                let reveals = citation
                    .reveals_ord
                    .or_else(|| stored.and_then(|(reveals, _)| *reveals))
                    .or_else(|| {
                        stored
                            .and_then(|(_, locator)| locator.as_deref())
                            .and_then(furthest_ord_from_locator)
                    })
                    .or_else(|| short_locator_ord(locator));
                let reveals = match reveals {
                    Some(reveals) => reveals,
                    // A citation with an unknown position: only the user's own line, and only if the book has been read.
                    None if line.author == LineAuthor::User => 0,
                    None => continue 'lines,
                };
                match furthest(book_id) {
                    Some(f) if reveals <= f => {}
                    _ => continue 'lines,
                }
                if page_book.as_deref().is_none_or(|b| b == book_id) {
                    ord = ord.max(reveals);
                }
            }
            let bound_book = other_book.clone().unwrap_or_else(|| this_book.to_owned());
            out.push(Candidate {
                chunk: MemoryChunk {
                    kind: if other_book.is_some() {
                        SourceKind::OtherBook
                    } else {
                        SourceKind::Notebook
                    },
                    book_id: bound_book,
                    ord,
                    locator: page_label(ord),
                    label: label.clone(),
                    ref_id: Some(page_id.clone()),
                    text: strip_footnote_markers(&line.text),
                },
                recency: page_index * 1000 + line_index,
            });
        }
    }
    Ok(())
}

/// The candidate pool that passed the spoiler bound (before selection). Used by tests and [`memory_context`].
pub fn candidates(conn: &Connection, this_book: &str) -> Result<Vec<Candidate>, StoreError> {
    let titles = live_titles(conn)?;
    let furthest = furthest_cache(conn);
    let mut out = Vec::new();
    annotation_candidates(conn, this_book, &titles, &mut out)?;
    page_candidates(conn, this_book, &titles, &furthest, &mut out)?;
    Ok(out)
}

/// `ai_memory_context`: the memory chunks most relevant to the question, budgeted and bounded.
pub fn memory_context(
    conn: &Connection,
    this_book: &str,
    question: &str,
) -> Result<MemoryContext, StoreError> {
    let pool = candidates(conn, this_book)?;
    let furthest = furthest_cache(conn);
    Ok(recall::select(&pool, question, furthest, this_book))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::annotations::{NewAnnotation, insert_annotation};
    use crate::memory::{NewMemoryLine, NewMemoryPage, add_user_line, create_page};
    use booksmith_core::memory::{Citation, CitationSource};

    fn db() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().expect("temp dir");
        let mut conn = crate::open(&dir.path().join("recall.db")).expect("open");
        crate::migrate(&mut conn, None).expect("migrate");
        (dir, conn)
    }

    fn book(conn: &Connection, id: &str, furthest: Option<i64>) {
        conn.execute(
            "INSERT INTO books (id, file_path, path_key, file_name, format, file_size, quick_hash,
                title, sort_title, added_at, updated_at)
             VALUES (?1, ?2, ?2, ?3, 'pdf', 1, ?4, ?5, ?5, 't', 't')",
            params![
                id,
                format!("c:/books/{id}.pdf"),
                format!("{id}.pdf"),
                format!("q-{id}"),
                format!("Title {id}")
            ],
        )
        .expect("book");
        if let Some(ord) = furthest {
            conn.execute(
                "INSERT INTO reading_progress (book_id, locator_json, anchored_hash, percent, updated_at,
                    furthest_locator_json, furthest_ord)
                 VALUES (?1, '{\"v\":1,\"type\":\"pdf\",\"page\":1}', 'h', 0, 't',
                    '{\"v\":1,\"type\":\"pdf\",\"page\":1}', ?2)",
                params![id, ord],
            )
            .expect("progress");
        }
    }

    fn highlight(conn: &mut Connection, id: &str, book_id: &str, page: i64, quote: &str) {
        insert_annotation(
            conn,
            &NewAnnotation {
                id: id.to_owned(),
                book_id: book_id.to_owned(),
                kind: "highlight".to_owned(),
                locator_json: format!("{{\"v\":1,\"type\":\"pdf\",\"page\":{page}}}"),
                anchored_hash: "h".to_owned(),
                quote: Some(quote.to_owned()),
                note: Some("benim notum".to_owned()),
                color: None,
                style: None,
                created_at: "2026-10-29T10:00:00Z".to_owned(),
                updated_at: "2026-10-29T10:00:00Z".to_owned(),
            },
        )
        .expect("annotation");
    }

    fn page_with_line(
        conn: &mut Connection,
        id: &str,
        title: &str,
        book_id: Option<&str>,
        text: &str,
        citations: Vec<Citation>,
    ) {
        create_page(
            conn,
            &NewMemoryPage {
                id: id.to_owned(),
                kind: "book".to_owned(),
                title: title.to_owned(),
                subkind: None,
                book_id: book_id.map(str::to_owned),
                aliases: Vec::new(),
                produced_by: None,
                created_at: "2026-11-11T10:00:00Z".to_owned(),
                updated_at: "2026-11-11T10:00:00Z".to_owned(),
            },
        )
        .expect("page");
        add_user_line(
            conn,
            id,
            &NewMemoryLine {
                text: text.to_owned(),
                citations,
            },
            "2026-11-11T10:01:00Z",
        )
        .expect("line");
    }

    #[test]
    fn highlights_split_into_this_book_and_other_books_with_titles() {
        let (_dir, mut conn) = db();
        book(&conn, "b1", Some(10));
        book(&conn, "b2", Some(5));
        highlight(&mut conn, "h1", "b1", 3, "Call me Ishmael");
        highlight(&mut conn, "h2", "b2", 2, "Revenge is a dish");
        let pool = candidates(&conn, "b1").expect("pool");
        let this = pool
            .iter()
            .find(|c| c.chunk.ref_id.as_deref() == Some("h1"))
            .unwrap();
        assert_eq!(this.chunk.kind, SourceKind::Highlight);
        assert_eq!(this.chunk.ord, 2);
        let other = pool
            .iter()
            .find(|c| c.chunk.ref_id.as_deref() == Some("h2"))
            .unwrap();
        assert_eq!(other.chunk.kind, SourceKind::OtherBook);
        assert_eq!(other.chunk.label, "Title b2");
        assert!(other.chunk.text.contains("benim notum"));
    }

    #[test]
    fn other_book_beyond_its_own_furthest_or_never_read_gives_nothing() {
        let (_dir, mut conn) = db();
        book(&conn, "b1", Some(10));
        book(&conn, "b2", Some(1));
        book(&conn, "b3", None);
        highlight(&mut conn, "ahead", "b2", 9, "past the line");
        highlight(&mut conn, "unread", "b3", 1, "never read");
        let context = memory_context(&conn, "b1", "past the line never read").expect("ctx");
        assert!(context.chunks.is_empty(), "{context:?}");
    }

    #[test]
    fn notebook_lines_respect_their_own_citation_reveal_bounds() {
        let (_dir, mut conn) = db();
        book(&conn, "b1", Some(4));
        let cite = |reveals: i64| Citation {
            key: "c1".to_owned(),
            source: CitationSource::Book {
                book_id: "b1".to_owned(),
                locator: format!("p{}", reveals + 1),
                quote_hash: "q".to_owned(),
            },
            locator_json: None,
            quote: None,
            quote_hash: None,
            anchored_hash: None,
            reveals_ord: Some(reveals),
            verified: true,
        };
        page_with_line(
            &mut conn,
            "mp_hamlet01",
            "Hamlet",
            Some("b1"),
            "tereddüt eder[^c1]",
            vec![cite(3)],
        );
        // Even if the bound drops later (it only moves forward), a line is excluded if it exceeds its own bound.
        conn.execute(
            "UPDATE reading_progress SET furthest_ord = 2 WHERE book_id = 'b1'",
            [],
        )
        .expect("shrink");
        let pool = candidates(&conn, "b1").expect("pool");
        assert!(
            pool.iter().all(|c| c.chunk.kind != SourceKind::Notebook),
            "{pool:?}"
        );
        conn.execute(
            "UPDATE reading_progress SET furthest_ord = 4 WHERE book_id = 'b1'",
            [],
        )
        .expect("restore");
        let pool = candidates(&conn, "b1").expect("pool");
        let line = pool
            .iter()
            .find(|c| c.chunk.kind == SourceKind::Notebook)
            .expect("line");
        assert_eq!(line.chunk.ord, 3);
        assert_eq!(line.chunk.label, "Hamlet");
        assert_eq!(
            line.chunk.text, "tereddüt eder",
            "footnote marker is stripped"
        );
    }

    #[test]
    fn other_books_notebook_page_becomes_an_other_book_part_labelled_with_the_book() {
        let (_dir, mut conn) = db();
        book(&conn, "b1", Some(4));
        book(&conn, "b2", Some(4));
        page_with_line(
            &mut conn,
            "mp_other0002",
            "Sayfam",
            Some("b2"),
            "intikam yemeği soğuk yenir",
            vec![],
        );
        let context = memory_context(&conn, "b1", "intikam").expect("ctx");
        assert_eq!(context.other_book_parts, 1);
        assert_eq!(context.chunks[0].label, "Title b2");
        assert_eq!(context.chunks[0].book_id, "b2");
    }
}
