//! "Similar marks" (the Echo): similar highlights/notes in other books.
//!
//! Entirely local and AI-free: a `bm25`-ranked search over `annotations_fts` (FTS5, text folded with
//! `booksmith_core::fold()`). No network, no model, no new tables. Rules:
//!
//! - If the source text has fewer than [`MIN_TERMS`] meaningful words (>= 3 letters, not a stop word) nothing
//!   is returned (the "text too short" threshold).
//! - A candidate must share at least [`MIN_SHARED`] of the source's meaningful words (by word-start match; prefix
//!   for Turkish suffixes); a single-word overlap is noise and is filtered out.
//! - Excludes the same book and the source itself; excludes bookmarks, deleted ones, removed books and books outside the library;
//!   the best single result per book; at most [`MAX_ECHOES`] rows.
//! - Marking "unrelated" is a personal preference (the `settings` key [`DISMISSED_KEY`]); separate pairs
//!   are kept, not deleted, and dropped from results.

use std::collections::BTreeSet;

use booksmith_core::fold::fold;
use booksmith_core::ipc::NotebookEcho;
use rusqlite::{Connection, params};
use serde_json::Value;

use crate::StoreError;
use crate::settings::{setting_get, setting_set};

/// How many rows are returned at most.
pub const MAX_ECHOES: usize = 3;
/// How many meaningful words the source needs at minimum.
pub const MIN_TERMS: usize = 3;
/// How many meaningful words a candidate must share with the source at minimum.
pub const MIN_SHARED: usize = 2;
/// Maximum words entering the FTS5 query (the longest ones in long texts).
const MAX_QUERY_TERMS: usize = 14;
/// Number of candidates taken from FTS5 (before per-book deduplication and filtering).
const CANDIDATES: i64 = 60;
/// Snippet length (characters).
pub const SNIPPET_CHARS: usize = 80;
/// Settings key where "unrelated" pairs are stored (a JSON array, at most [`DISMISSED_MAX`] items).
pub const DISMISSED_KEY: &str = "echo.dismissed";
/// Most "unrelated" pairs stored; when exceeded the oldest drop off.
pub const DISMISSED_MAX: usize = 500;
/// Shortest word length for prefix matching (shorter words must match fully).
const PREFIX_MIN_CHARS: usize = 4;

/// Source: a saved mark or text still being written.
pub enum EchoSource<'a> {
    /// A saved mark; its text and book are read from the database, and it and its book are excluded.
    Annotation(&'a str),
    /// Text being written and the book it belongs to (the book is excluded).
    Text { book_id: &'a str, text: &'a str },
}

/// Folded stop words (TR + EN; only the most frequent function words). In `fold()` form.
const STOPWORDS: &[&str] = &[
    // Turkish
    "ama", "bana", "bazi", "ben", "beni", "benim", "bir", "biri", "biz", "bize", "bizim", "bu",
    "buna", "bunu", "bunun", "cok", "cunku", "da", "daha", "de", "diye", "en", "gibi", "hem",
    "hep", "her", "hic", "icin", "ile", "ise", "kadar", "kendi", "ki", "mi", "mu", "ne", "nasil",
    "ola", "olan", "olarak", "oldu", "oldugu", "olmak", "onu", "onun", "ona", "orada", "oysa",
    "sadece", "sen", "sey", "siz", "su", "sonra", "ta", "ve", "veya", "ya", "yani", "yok", "zaman",
    // English
    "about", "after", "all", "also", "and", "any", "are", "because", "been", "but", "can", "could",
    "did", "does", "for", "from", "had", "has", "have", "her", "him", "his", "how", "into", "its",
    "just", "more", "not", "now", "one", "only", "other", "our", "out", "she", "should", "some",
    "such", "than", "that", "the", "their", "them", "then", "there", "these", "they", "this",
    "was", "were", "what", "when", "where", "which", "while", "who", "will", "with", "would",
    "you", "your",
];

/// Extracts meaningful (folded, unique) words from text; ordered by decreasing length, then alphabetically.
pub fn meaningful_terms(text: &str) -> Vec<String> {
    let folded = fold(text);
    let mut seen: BTreeSet<String> = BTreeSet::new();
    for token in folded.split(|c: char| !c.is_alphanumeric()) {
        let length = token.chars().count();
        if length >= 3 && !STOPWORDS.contains(&token) && !token.chars().all(char::is_numeric) {
            seen.insert(token.to_owned());
        }
    }
    let mut terms: Vec<String> = seen.into_iter().collect();
    terms.sort_by(|left, right| {
        right
            .chars()
            .count()
            .cmp(&left.chars().count())
            .then_with(|| left.cmp(right))
    });
    terms
}

/// Word-start match: a short word matches fully, a long word by prefix (Turkish suffixes: "kitap" ~ "kitaplar").
fn term_matches(term: &str, token: &str) -> bool {
    if term.chars().count() >= PREFIX_MIN_CHARS {
        token.starts_with(term)
    } else {
        token == term
    }
}

/// How many source words are found in the folded candidate text?
fn shared_terms(terms: &[String], candidate_folded: &str) -> usize {
    let tokens: Vec<&str> = candidate_folded
        .split(|c: char| !c.is_alphanumeric())
        .filter(|token| !token.is_empty())
        .collect();
    terms
        .iter()
        .filter(|term| tokens.iter().any(|token| term_matches(term, token)))
        .count()
}

fn fts_query(terms: &[String]) -> String {
    terms
        .iter()
        .take(MAX_QUERY_TERMS)
        .map(|term| {
            let quoted = format!("\"{}\"", term.replace('"', "\"\""));
            if term.chars().count() >= PREFIX_MIN_CHARS {
                format!("{quoted}*")
            } else {
                quoted
            }
        })
        .collect::<Vec<_>>()
        .join(" OR ")
}

/// Snippet: a single span, at most [`SNIPPET_CHARS`] characters (`…` if truncated).
pub fn snippet_of(text: &str) -> String {
    let collapsed: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= SNIPPET_CHARS {
        return collapsed;
    }
    let cut: String = collapsed.chars().take(SNIPPET_CHARS - 1).collect();
    format!("{}…", cut.trim_end())
}

fn page_of(locator_json: &str) -> Option<u32> {
    let value: Value = serde_json::from_str(locator_json).ok()?;
    value
        .get("page")
        .and_then(Value::as_i64)
        .and_then(|page| u32::try_from(page).ok())
        .filter(|page| *page > 0)
}

fn dismissed_pairs(conn: &Connection) -> Result<Vec<String>, StoreError> {
    let Some(setting) = setting_get(conn, DISMISSED_KEY)? else {
        return Ok(Vec::new());
    };
    Ok(serde_json::from_str::<Vec<String>>(&setting.value_json).unwrap_or_default())
}

fn pair_key(source: Option<&str>, target: &str) -> String {
    format!("{}|{target}", source.unwrap_or("*"))
}

/// Marks a row "unrelated" (a personal preference). If `source` is unknown (a new note draft) the target is
/// hidden for every source. The same pair is not added twice; when the limit is exceeded the oldest drop off.
pub fn dismiss(
    conn: &Connection,
    source_id: Option<&str>,
    target_id: &str,
    now: &str,
) -> Result<(), StoreError> {
    if target_id.is_empty() || target_id.len() > 128 || source_id.is_some_and(|id| id.len() > 128) {
        return Err(StoreError::Conflict("echo ids are not valid".to_owned()));
    }
    let mut pairs = dismissed_pairs(conn)?;
    let key = pair_key(source_id, target_id);
    if !pairs.contains(&key) {
        pairs.push(key);
    }
    if pairs.len() > DISMISSED_MAX {
        let extra = pairs.len() - DISMISSED_MAX;
        pairs.drain(..extra);
    }
    let json =
        serde_json::to_string(&pairs).map_err(|_| StoreError::Conflict("json".to_owned()))?;
    setting_set(conn, DISMISSED_KEY, &json, now)?;
    Ok(())
}

/// Similar marks: at most [`MAX_ECHOES`] rows, best first. An empty list below the threshold (not an error).
pub fn annotation_echoes(
    conn: &Connection,
    source: &EchoSource<'_>,
) -> Result<Vec<NotebookEcho>, StoreError> {
    let (source_id, book_id, text): (Option<String>, String, String) = match source {
        EchoSource::Annotation(id) => {
            let row: Option<(String, Option<String>, Option<String>)> = conn
                .query_row(
                    "SELECT book_id, quote, note FROM annotations WHERE id = ?1 AND deleted_at IS NULL",
                    params![id],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .map(Some)
                .or_else(|error| match error {
                    rusqlite::Error::QueryReturnedNoRows => Ok(None),
                    other => Err(other),
                })?;
            let (book_id, quote, note) =
                row.ok_or_else(|| StoreError::NotFound(format!("annotation {id}")))?;
            let text = format!("{} {}", quote.unwrap_or_default(), note.unwrap_or_default());
            (Some((*id).to_owned()), book_id, text)
        }
        EchoSource::Text { book_id, text } => (None, (*book_id).to_owned(), (*text).to_owned()),
    };

    let terms = meaningful_terms(&text);
    if terms.len() < MIN_TERMS {
        return Ok(Vec::new());
    }
    let expression = fts_query(&terms);
    let query_terms: Vec<String> = terms.iter().take(MAX_QUERY_TERMS).cloned().collect();

    let mut stmt = conn.prepare(
        "SELECT a.id, a.book_id, b.title, a.kind, a.quote, a.note, a.locator_json,
                annotations_fts.quote_f, annotations_fts.note_f, bm25(annotations_fts) AS rank
           FROM annotations_fts
           JOIN annotations a ON a.id = annotations_fts.id
           JOIN books b ON b.id = a.book_id
          WHERE annotations_fts MATCH ?1
            AND a.deleted_at IS NULL AND a.kind <> 'bookmark'
            AND a.book_id <> ?2 AND a.id <> ?3
            AND b.origin = 'library' AND b.status <> 'removed'
          ORDER BY rank, a.id
          LIMIT ?4",
    )?;
    let dismissed = dismissed_pairs(conn)?;
    let source_for_pair = source_id.as_deref();
    let rows = stmt
        .query_map(
            params![
                expression,
                book_id,
                source_id.as_deref().unwrap_or(""),
                CANDIDATES
            ],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, Option<String>>(5)?,
                    row.get::<_, String>(6)?,
                    row.get::<_, String>(7)?,
                    row.get::<_, String>(8)?,
                ))
            },
        )?
        .collect::<Result<Vec<_>, _>>()?;

    let mut seen_books: BTreeSet<String> = BTreeSet::new();
    let mut out: Vec<NotebookEcho> = Vec::new();
    for (id, target_book, title, kind, quote, note, locator_json, quote_f, note_f) in rows {
        if out.len() >= MAX_ECHOES {
            break;
        }
        if seen_books.contains(&target_book) {
            continue;
        }
        if dismissed.contains(&pair_key(source_for_pair, &id))
            || dismissed.contains(&pair_key(None, &id))
        {
            continue;
        }
        if shared_terms(&query_terms, &format!("{quote_f} {note_f}")) < MIN_SHARED {
            continue;
        }
        let shown = quote
            .filter(|quote| !quote.trim().is_empty())
            .or(note)
            .unwrap_or_default();
        seen_books.insert(target_book.clone());
        out.push(NotebookEcho {
            annotation_id: id,
            book_id: target_book,
            book_title: title,
            kind,
            page: page_of(&locator_json),
            snippet: snippet_of(&shown),
            locator_json,
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::annotations::{NewAnnotation, insert_annotation, soft_delete_annotation};

    fn db() -> (tempfile::TempDir, Connection) {
        let dir = tempfile::tempdir().expect("temp dir");
        let mut conn = crate::open(&dir.path().join("booksmith.db")).expect("open");
        crate::migrate(&mut conn, None).expect("migrate");
        for (id, title) in [
            ("b1", "Işığın Peşinde"),
            ("b2", "İstanbul Geceleri"),
            ("b3", "Kuş Atlası"),
        ] {
            conn.execute(
                "INSERT INTO books (id, file_path, path_key, file_name, format, file_size, quick_hash,
                                    title, sort_title, added_at, updated_at)
                 VALUES (?1, ?1, ?1, ?1, 'pdf', 1, ?1, ?2, ?2, '2026-11-01T10:00:00Z', '2026-11-01T10:00:00Z')",
                params![id, title],
            )
            .expect("book");
        }
        (dir, conn)
    }

    fn add(
        conn: &mut Connection,
        id: &str,
        book: &str,
        page: i64,
        quote: &str,
        note: Option<&str>,
    ) {
        insert_annotation(
            conn,
            &NewAnnotation {
                id: id.to_owned(),
                book_id: book.to_owned(),
                kind: "highlight".to_owned(),
                locator_json: format!("{{\"v\":1,\"type\":\"pdf\",\"page\":{page}}}"),
                anchored_hash: "h".to_owned(),
                quote: Some(quote.to_owned()),
                note: note.map(str::to_owned),
                color: None,
                style: None,
                created_at: "2026-11-10T10:00:00Z".to_owned(),
                updated_at: "2026-11-10T10:00:00Z".to_owned(),
            },
        )
        .expect("annotation");
    }

    #[test]
    fn terms_drop_short_words_stopwords_and_fold_turkish_case() {
        assert_eq!(
            meaningful_terms("Işık ve gölge, bir İstanbul akşamı"),
            vec!["istanbul", "aksami", "golge", "isik"]
        );
        // The `I`/`İ`/`ı`/`i` trap: upper and lower case spellings fall on the same word.
        assert_eq!(meaningful_terms("IŞIK"), meaningful_terms("ışık"));
        assert_eq!(meaningful_terms("İSTANBUL"), meaningful_terms("istanbul"));
        assert!(meaningful_terms("bir de ve ile ama 123").is_empty());
    }

    #[test]
    fn turkish_shared_terms_match_across_case_variants_and_skip_unrelated_pairs() {
        let (_dir, mut conn) = db();
        add(
            &mut conn,
            "a1",
            "b1",
            12,
            "Işık gölge oyununu sabahın ilk saatlerinde pencereye düşürüyordu.",
            None,
        );
        add(
            &mut conn,
            "a2",
            "b2",
            88,
            "IŞIK ve GÖLGE İstanbul'un duvarlarında dans etti.",
            Some("not"),
        );
        add(
            &mut conn,
            "a3",
            "b3",
            5,
            "Kuşlar kışın güneye göç eder.",
            None,
        );
        // A single shared word ("isik") is noise: the threshold is 2.
        add(&mut conn, "a4", "b3", 7, "Küçük bir ışık yeter.", None);

        let echoes = annotation_echoes(&conn, &EchoSource::Annotation("a1")).expect("echoes");
        assert_eq!(
            echoes
                .iter()
                .map(|e| (e.annotation_id.as_str(), e.page))
                .collect::<Vec<_>>(),
            vec![("a2", Some(88))],
            "ışık+gölge ortak (I/İ katlaması); tek sözcük ve ilgisiz çift çıkmaz"
        );
        assert_eq!(echoes[0].book_title, "İstanbul Geceleri");

        // Reverse direction: searching with the uppercase İ/ı spelling gives the same match.
        let back = annotation_echoes(&conn, &EchoSource::Annotation("a2")).expect("echoes");
        assert_eq!(
            back.iter()
                .map(|e| e.annotation_id.as_str())
                .collect::<Vec<_>>(),
            vec!["a1"]
        );

        // An unrelated pair: the bird text does not match ışık/gölge.
        let none = annotation_echoes(&conn, &EchoSource::Annotation("a3")).expect("echoes");
        assert!(none.is_empty(), "ilgisiz çiftte hiçbir şey çıkmaz");
    }

    #[test]
    fn text_source_excludes_its_own_book_needs_enough_words_and_one_result_per_book() {
        let (_dir, mut conn) = db();
        add(&mut conn, "a1", "b1", 1, "Işık gölge sabah penceresi", None);
        add(&mut conn, "a2", "b2", 2, "Işık gölge akşam penceresi", None);
        add(&mut conn, "a3", "b2", 3, "Işık gölge pencere kenarı", None);
        let source = EchoSource::Text {
            book_id: "b3",
            text: "ışık gölge pencere",
        };
        let echoes = annotation_echoes(&conn, &source).expect("echoes");
        // One result per book.
        assert_eq!(echoes.len(), 2);
        assert_ne!(echoes[0].book_id, echoes[1].book_id);
        // The same book is excluded.
        let own = EchoSource::Text {
            book_id: "b1",
            text: "ışık gölge pencere",
        };
        assert!(
            annotation_echoes(&conn, &own)
                .expect("echoes")
                .iter()
                .all(|e| e.book_id != "b1")
        );
        // < 3 meaningful words: nothing.
        let short = EchoSource::Text {
            book_id: "b3",
            text: "ışık gölge",
        };
        assert!(annotation_echoes(&conn, &short).expect("echoes").is_empty());
        let stop = EchoSource::Text {
            book_id: "b3",
            text: "bir ve ile ama gibi",
        };
        assert!(annotation_echoes(&conn, &stop).expect("echoes").is_empty());
    }

    #[test]
    fn at_most_three_deleted_marks_vanish_and_dismissals_are_remembered() {
        let (_dir, mut conn) = db();
        for index in 0..5 {
            let book = format!("c{index}");
            conn.execute(
                "INSERT INTO books (id, file_path, path_key, file_name, format, file_size, quick_hash,
                                    title, sort_title, added_at, updated_at)
                 VALUES (?1, ?1, ?1, ?1, 'pdf', 1, ?1, ?1, ?1, '2026-11-01T10:00:00Z', '2026-11-01T10:00:00Z')",
                params![book],
            )
            .expect("book");
            add(
                &mut conn,
                &format!("x{index}"),
                &book,
                1,
                "Deniz feneri geceyi aydınlattı",
                None,
            );
        }
        add(
            &mut conn,
            "src",
            "b1",
            1,
            "deniz feneri gece aydınlatma",
            None,
        );
        let echoes = annotation_echoes(&conn, &EchoSource::Annotation("src")).expect("echoes");
        assert_eq!(echoes.len(), MAX_ECHOES);

        let hidden = echoes[0].annotation_id.clone();
        dismiss(&conn, Some("src"), &hidden, "2026-11-11T10:00:00Z").expect("dismiss");
        dismiss(&conn, Some("src"), &hidden, "2026-11-11T10:00:01Z").expect("again");
        let after = annotation_echoes(&conn, &EchoSource::Annotation("src")).expect("echoes");
        assert!(after.iter().all(|e| e.annotation_id != hidden));
        assert_eq!(
            after.len(),
            MAX_ECHOES,
            "boşalan yeri sıradaki aday doldurur"
        );
        // A saved pair is stored once.
        let stored = dismissed_pairs(&conn).expect("pairs");
        assert_eq!(stored, vec![format!("src|{hidden}")]);

        // A deleted note drops out of the similar list.
        soft_delete_annotation(&mut conn, &after[0].annotation_id, "2026-11-12T10:00:00Z")
            .expect("delete");
        let again = annotation_echoes(&conn, &EchoSource::Annotation("src")).expect("echoes");
        assert!(
            again
                .iter()
                .all(|e| e.annotation_id != after[0].annotation_id)
        );

        assert!(dismiss(&conn, None, "", "2026-11-11T10:00:00Z").is_err());
        assert!(matches!(
            annotation_echoes(&conn, &EchoSource::Annotation("yok")),
            Err(StoreError::NotFound(_))
        ));
    }

    #[test]
    fn snippet_collapses_whitespace_and_cuts_at_the_char_boundary() {
        assert_eq!(snippet_of("  a \n b  "), "a b");
        let long = "ışık ".repeat(40);
        let cut = snippet_of(&long);
        assert_eq!(cut.chars().count(), SNIPPET_CHARS);
        assert!(cut.ends_with('…'));
    }
}
