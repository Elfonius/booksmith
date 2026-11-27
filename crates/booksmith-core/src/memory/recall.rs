//! Assistant chat memory: selection rules **locally**. Pure code: no DB and no network.
//!
//! Notebook pages, the user's highlights/notes and short matching chunks from other books
//! are picked from a candidate pool. Matching goes only through `fold()` (`toLowerCase()`
//! is forbidden: the `İ`/`I` trap). The budget is fixed: at most [`NOTEBOOK_LINES_MAX`] Notebook lines,
//! [`HIGHLIGHTS_MAX`] highlights/notes, [`OTHER_BOOKS_MAX`] other-book chunks; each chunk
//! is truncated to [`crate::ai::MAX_MEMORY_CHUNK_CHARS`] characters. The side producing candidates
//! (the store) enforces the spoiler bound; the selector checks once more with [`respects_bounds`].

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::ai::{MAX_MEMORY_CHUNK_CHARS, MemoryChunk, SourceKind};
use crate::fold::fold;

/// Max lines from this book's (or bookless) Notebook pages.
pub const NOTEBOOK_LINES_MAX: usize = 6;
/// Max chunks from this book's highlights/notes.
pub const HIGHLIGHTS_MAX: usize = 6;
/// Max chunks from other books (only those that match).
pub const OTHER_BOOKS_MAX: usize = 4;
/// When nothing matches, how many of the most recently added items (personal context) are taken for this book.
pub const RECENT_FALLBACK: usize = 3;

/// Result of memory selection: the chunks to send and preview counters. The chunks are shown to the user
/// in the context row/Details; what is sent = what is approved.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct MemoryContext {
    pub chunks: Vec<MemoryChunk>,
    /// Number of selected Notebook lines ("From memory: n lines").
    pub notebook_lines: u32,
    /// Number of selected this-book highlights/notes.
    pub highlights: u32,
    /// Number of selected other-book chunks ("From other books: n chunks").
    pub other_book_parts: u32,
}

impl MemoryContext {
    pub fn empty() -> Self {
        Self {
            chunks: Vec::new(),
            notebook_lines: 0,
            highlights: 0,
            other_book_parts: 0,
        }
    }
}

/// Pool candidate: `chunk` + recency rank for ordering (0 = newest).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Candidate {
    pub chunk: MemoryChunk,
    pub recency: usize,
}

const STOPWORDS: &[&str] = &[
    "the", "and", "for", "that", "with", "this", "from", "what", "who", "where", "when", "how",
    "why", "are", "was", "were", "have", "has", "had", "not", "but", "you", "your", "bir", "ve",
    "bu", "ile", "icin", "nedir", "kim", "nerede", "nasil", "neden", "mi", "mu", "da", "de", "ki",
    "ne", "olarak", "gibi", "daha", "cok", "ama", "sence", "peki", "ben", "sen", "usta", "think",
    "does", "did", "your", "about",
];

/// Folded search terms; stop words are dropped (if all are stop words, all are kept).
pub fn query_terms(question: &str) -> Vec<String> {
    let folded = fold(question);
    let all: Vec<&str> = folded
        .split(|c: char| !c.is_alphanumeric())
        .filter(|token| token.chars().count() >= 2)
        .collect();
    let filtered: Vec<&str> = all
        .iter()
        .copied()
        .filter(|token| !STOPWORDS.contains(token))
        .collect();
    let chosen = if filtered.is_empty() { all } else { filtered };
    let mut seen = HashSet::new();
    chosen
        .into_iter()
        .filter(|token| seen.insert(*token))
        .map(str::to_owned)
        .collect()
}

/// Folded word match score: whole word 3, prefix 2 (for Turkish suffixes); 0 if no match.
pub fn score(terms: &[String], text: &str) -> f64 {
    if terms.is_empty() {
        return 0.0;
    }
    let folded = fold(text);
    let tokens: Vec<&str> = folded
        .split(|c: char| !c.is_alphanumeric())
        .filter(|token| !token.is_empty())
        .collect();
    let mut total = 0.0;
    for term in terms {
        let exact = tokens
            .iter()
            .filter(|token| **token == term.as_str())
            .count();
        let prefix = tokens
            .iter()
            .filter(|token| **token != term.as_str() && token.starts_with(term.as_str()))
            .count();
        if exact > 0 {
            total += 3.0 + (exact.min(4) as f64 - 1.0) * 0.5;
        } else if prefix > 0 {
            total += 2.0 + (prefix.min(4) as f64 - 1.0) * 0.35;
        }
    }
    total
}

/// Truncates at a character boundary (code point); appends `…` if cut. Consecutive whitespace is collapsed.
pub fn clip(text: &str, max_chars: usize) -> String {
    let single = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if single.chars().count() <= max_chars {
        return single;
    }
    let mut out: String = single.chars().take(max_chars.saturating_sub(1)).collect();
    while out.ends_with(' ') {
        out.pop();
    }
    out.push('…');
    out
}

/// Whether the chunk respects its own book's bound: `false` if there is no `furthest_of(book)` or `ord` exceeds it
/// (closed by default).
pub fn respects_bounds<F>(chunk: &MemoryChunk, furthest_of: &F) -> bool
where
    F: Fn(&str) -> Option<i64>,
{
    matches!(furthest_of(&chunk.book_id), Some(f) if chunk.ord >= 0 && chunk.ord <= f)
}

fn pick(
    pool: &[&Candidate],
    terms: &[String],
    cap: usize,
    recent_fallback: usize,
) -> Vec<MemoryChunk> {
    let mut scored: Vec<(f64, &Candidate)> = pool
        .iter()
        .map(|candidate| (score(terms, &candidate.chunk.text), *candidate))
        .collect();
    let any_match = scored.iter().any(|(s, _)| *s > 0.0);
    let take = if any_match {
        scored.retain(|(s, _)| *s > 0.0);
        cap
    } else {
        cap.min(recent_fallback)
    };
    scored.sort_by(|a, b| {
        b.0.partial_cmp(&a.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(a.1.recency.cmp(&b.1.recency))
    });
    scored
        .into_iter()
        .take(take)
        .map(|(_, candidate)| candidate.chunk.clone())
        .collect()
}

/// Selects chunks from the pool that fit the budget. No chunk is selected from a book beyond its
/// bound or whose bound is unknown. The kinds belonging to this book yield a few of the most recently added
/// even without a match (personal context); from other books only those matching the question are sent.
pub fn select<F>(
    candidates: &[Candidate],
    question: &str,
    furthest_of: F,
    this_book_id: &str,
) -> MemoryContext
where
    F: Fn(&str) -> Option<i64>,
{
    let terms = query_terms(question);
    // Truncation happens BEFORE validation: a long note is cut to the preview length, not dropped.
    let clipped: Vec<Candidate> = candidates
        .iter()
        .map(|candidate| {
            let mut candidate = candidate.clone();
            candidate.chunk.text = clip(&candidate.chunk.text, MAX_MEMORY_CHUNK_CHARS);
            candidate
        })
        .collect();
    let allowed: Vec<&Candidate> = clipped
        .iter()
        .filter(|candidate| respects_bounds(&candidate.chunk, &furthest_of))
        .filter(|candidate| candidate.chunk.validate().is_ok())
        .collect();
    let by = |kind: SourceKind| -> Vec<&Candidate> {
        allowed
            .iter()
            .copied()
            .filter(|candidate| candidate.chunk.kind == kind)
            .collect()
    };
    let notebook = pick(&by(SourceKind::Notebook), &terms, NOTEBOOK_LINES_MAX, 2);
    let highlights = pick(
        &by(SourceKind::Highlight),
        &terms,
        HIGHLIGHTS_MAX,
        RECENT_FALLBACK,
    );
    // Other books: a match is required (no fallback) and this book itself does not count.
    let others: Vec<&Candidate> = by(SourceKind::OtherBook)
        .into_iter()
        .filter(|candidate| candidate.chunk.book_id != this_book_id)
        .collect();
    let other_parts = pick(&others, &terms, OTHER_BOOKS_MAX, 0);

    let context = MemoryContext {
        notebook_lines: u32::try_from(notebook.len()).unwrap_or(u32::MAX),
        highlights: u32::try_from(highlights.len()).unwrap_or(u32::MAX),
        other_book_parts: u32::try_from(other_parts.len()).unwrap_or(u32::MAX),
        chunks: notebook
            .into_iter()
            .chain(highlights)
            .chain(other_parts)
            .collect(),
    };
    debug_assert!(context.chunks.len() <= crate::ai::MAX_MEMORY_CHUNKS);
    context
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cand(kind: SourceKind, book: &str, ord: i64, text: &str, recency: usize) -> Candidate {
        Candidate {
            chunk: MemoryChunk {
                kind,
                book_id: book.to_owned(),
                ord,
                locator: (ord + 1).to_string(),
                label: format!("Title of {book}"),
                ref_id: Some(format!("ref-{recency}")),
                text: text.to_owned(),
            },
            recency,
        }
    }

    fn furthest(book: &str) -> Option<i64> {
        match book {
            "b1" => Some(10),
            "b2" => Some(5),
            _ => None,
        }
    }

    #[test]
    fn terms_are_folded_so_the_turkish_dotted_capital_matches() {
        let terms = query_terms("İSTANBUL nedir?");
        assert_eq!(terms, vec!["istanbul".to_owned()]);
        assert!(score(&terms, "Ben istanbul'da yaşıyorum") > 0.0);
        assert!(score(&terms, "ISTANBUL güzeldir") > 0.0);
        assert_eq!(score(&terms, "ankara"), 0.0);
    }

    #[test]
    fn prefix_matches_cover_turkish_suffixes_but_rank_below_exact() {
        let terms = query_terms("tereddüt");
        let exact = score(&terms, "Hamlet tereddüt eder");
        let prefix = score(&terms, "Hamlet tereddütlerle dolu");
        assert!(prefix > 0.0 && exact > prefix);
    }

    #[test]
    fn clip_is_char_safe_and_marks_the_cut() {
        assert_eq!(clip("a  b\n c", 10), "a b c");
        let long = "çğıöşü".repeat(200);
        let clipped = clip(&long, 50);
        assert_eq!(clipped.chars().count(), 50);
        assert!(clipped.ends_with('…'));
    }

    #[test]
    fn other_books_need_a_match_and_this_book_falls_back_to_recent_items() {
        let pool = vec![
            cand(SourceKind::Highlight, "b1", 2, "Ahab hates the whale", 0),
            cand(SourceKind::Highlight, "b1", 3, "Call me Ishmael", 1),
            cand(SourceKind::Highlight, "b1", 4, "Queequeg is kind", 2),
            cand(SourceKind::Highlight, "b1", 5, "Starbuck doubts", 3),
            cand(
                SourceKind::OtherBook,
                "b2",
                1,
                "Revenge consumes the hero",
                4,
            ),
            cand(SourceKind::OtherBook, "b2", 2, "A quiet garden scene", 5),
        ];
        let none = select(&pool, "revenge", furthest, "b1");
        assert_eq!(
            none.other_book_parts, 1,
            "only the matching other-book part"
        );
        assert_eq!(
            none.highlights, 3,
            "no highlight matches: recent fallback of 3"
        );
        let off_topic = select(&pool, "zzzz", furthest, "b1");
        assert_eq!(
            off_topic.other_book_parts, 0,
            "no match, no other-book text"
        );
    }

    #[test]
    fn spoiler_bound_applies_to_every_book_including_other_books() {
        let pool = vec![
            cand(
                SourceKind::Highlight,
                "b1",
                11,
                "beyond furthest of this book",
                0,
            ),
            cand(
                SourceKind::OtherBook,
                "b2",
                6,
                "revenge past the other bound",
                1,
            ),
            cand(
                SourceKind::OtherBook,
                "b2",
                5,
                "revenge exactly at the bound",
                2,
            ),
            cand(
                SourceKind::OtherBook,
                "b9",
                0,
                "revenge in a never-read book",
                3,
            ),
        ];
        let context = select(&pool, "revenge", furthest, "b1");
        let texts: Vec<&str> = context.chunks.iter().map(|c| c.text.as_str()).collect();
        assert_eq!(texts, vec!["revenge exactly at the bound"]);
    }

    #[test]
    fn budget_is_capped_per_kind_and_parts_are_short() {
        let mut pool = Vec::new();
        for i in 0..20 {
            pool.push(cand(
                SourceKind::OtherBook,
                "b2",
                1,
                &format!("revenge note number {i} {}", "x".repeat(900)),
                i,
            ));
            pool.push(cand(
                SourceKind::Notebook,
                "b1",
                0,
                &format!("revenge line {i}"),
                i,
            ));
        }
        let context = select(&pool, "revenge", furthest, "b1");
        assert_eq!(context.other_book_parts as usize, OTHER_BOOKS_MAX);
        assert_eq!(context.notebook_lines as usize, NOTEBOOK_LINES_MAX);
        assert!(
            context
                .chunks
                .iter()
                .all(|c| c.text.chars().count() <= MAX_MEMORY_CHUNK_CHARS)
        );
        assert!(context.chunks.len() <= crate::ai::MAX_MEMORY_CHUNKS);
    }

    #[test]
    fn this_book_never_counts_as_an_other_book() {
        let pool = vec![cand(SourceKind::OtherBook, "b1", 1, "revenge here", 0)];
        assert!(select(&pool, "revenge", furthest, "b1").chunks.is_empty());
    }
}
