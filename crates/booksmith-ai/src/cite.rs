//! Answer parser and citation verifier.
//!
//! The model writes the answer as sections labeled at the start of a line: `<text>` (claim from the text being read),
//! `<memory>` (claim from Notebook/highlight/other-book memory), `<view>` (commentary), `<background>`
//! (general knowledge), `<ask>` (question). End-of-sentence markers are `[n]`, `[n, m]`, `[n][m]` or
//! `[n: "quote"]`; `n` is the 1-based source in the prompt (book text first, then memory).
//!
//! **Verification applies only to claim sections** and never deletes a sentence:
//! - A `<text>` sentence is verified if it carries at least one valid book-text source and contains no made-up/out-of-range
//!   `[n]`; otherwise it stays visible with `verified = false` ("could not be verified").
//! - A `<memory>` sentence is verified by the same rule against a non-book-text (memory) source.
//! - `<view>`, `<background>`, `<ask>` sentences pass as they are; invalid `[n]` in them
//!   are dropped, valid ones become chips.
//! - If a quote is not a substring of the source text after `fold()` + quote/dash/ellipsis normalization
//!   (≤ 300 characters), the sentence is not dropped; only the quote is dropped, the `[n]` chip stays.
//! - If only the last sentence of a paragraph has a valid `[n]`, it covers the preceding uncited
//!   claim sentences of the same paragraph.
//! - Untagged answer (the model did not apply the format): each sentence is classified by its marker; valid book
//!   source → `Text`, valid memory source → `Memory`, no marker → `Comment`.
//! - A `NOT_FOUND` line is dropped and `not_found` is set; the remaining sections are still shown.
//!
//! Sentence boundary: `.`, `!`, `?`, `…` outside `[..]` followed by whitespace/end of line; `[n]` markers coming
//! right after a terminator (with at most one space) belong to the **previous** sentence ("…happened. [1]").
//! Lines (paragraphs) are processed separately; blank lines are dropped.

use booksmith_core::ai::{
    AnswerKind, AnswerSegment, Citation, NotFoundReason, SourceKind, quote_in_text,
};

use crate::prompt::{NOT_FOUND_MARKER, SourceRef, strip_citation_markers};

const MAX_QUOTE_CHARS: usize = 300;

/// Verified answer (`answer.rs` converts it to the UI type).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VerifiedReply {
    pub text: String,
    pub segments: Vec<AnswerSegment>,
    pub citations: Vec<Citation>,
    pub unverified_sentences: u32,
    pub not_found: bool,
    pub not_found_reason: Option<NotFoundReason>,
}

#[derive(Debug, PartialEq, Eq)]
enum Marker {
    Valid { n: u32, quote: Option<String> },
    Invalid,
}

fn is_marker_number(part: &str) -> bool {
    !part.is_empty() && part.len() <= 3 && part.bytes().all(|b| b.is_ascii_digit())
}

/// Parses a raw sentence (markers included): clean text + markers.
fn parse_sentence(raw: &str, chunks: &[SourceRef]) -> (String, Vec<Marker>) {
    let mut clean = String::new();
    let mut markers = Vec::new();
    let mut rest = raw;
    while let Some(open) = rest.find('[') {
        let after = &rest[open + 1..];
        match after.find(']') {
            Some(close) => match parse_marker_group(&after[..close], chunks) {
                Some(group) => {
                    clean.push_str(&rest[..open]);
                    for marker in group {
                        if let Marker::Valid { n, .. } = &marker {
                            clean.push_str(&format!("[{n}]"));
                        }
                        markers.push(marker);
                    }
                    rest = &after[close + 1..];
                }
                None => {
                    // Square brackets not in citation form (`[sic]`) are text.
                    clean.push_str(&rest[..=open]);
                    rest = after;
                }
            },
            None => break,
        }
    }
    clean.push_str(rest);
    (clean, markers)
}

/// `n`, `n, m` or `n: "quote"` form; otherwise `None` (not a citation).
/// If the form is right the validity of `n` is checked; for a valid `n` a non-matching quote is dropped.
fn parse_marker_group(inner: &str, chunks: &[SourceRef]) -> Option<Vec<Marker>> {
    let inner = inner.trim();
    if let Some((number_part, quote_raw)) = inner.split_once(':') {
        let number_part = number_part.trim();
        if !is_marker_number(number_part) {
            return None;
        }
        let n: u32 = number_part.parse().ok()?;
        let chunk = usize::try_from(n)
            .ok()
            .and_then(|num| num.checked_sub(1))
            .and_then(|index| chunks.get(index));
        let Some(chunk) = chunk else {
            return Some(vec![Marker::Invalid]);
        };
        let quote = quote_raw.trim().trim_matches(|c: char| {
            matches!(c, '"' | '“' | '”' | '\'' | '‘' | '’' | '«' | '»') || c.is_whitespace()
        });
        // For a valid `[n]` whose quote does not match exactly the sentence is not dropped; the quote is dropped, `[n]` is kept.
        let verified_quote = (!quote.is_empty()
            && quote.chars().count() <= MAX_QUOTE_CHARS
            && quote_in_text(quote, &chunk.text))
        .then(|| quote.to_owned());
        return Some(vec![Marker::Valid {
            n,
            quote: verified_quote,
        }]);
    }

    let parts: Vec<&str> = inner.split(',').map(str::trim).collect();
    if parts.is_empty() || !parts.iter().all(|part| is_marker_number(part)) {
        return None;
    }
    let mut group = Vec::with_capacity(parts.len());
    for part in parts {
        let n: u32 = part.parse().ok()?;
        let exists = usize::try_from(n)
            .ok()
            .and_then(|num| num.checked_sub(1))
            .and_then(|index| chunks.get(index))
            .is_some();
        if exists {
            group.push(Marker::Valid { n, quote: None });
        } else {
            group.push(Marker::Invalid);
        }
    }
    Some(group)
}

/// Splits a line into sentences (punctuation inside `[..]` does not split a sentence; markers stay with the sentence).
fn split_sentences(line: &str) -> Vec<String> {
    let chars: Vec<char> = line.chars().collect();
    let mut sentences = Vec::new();
    let mut start = 0usize;
    let mut i = 0usize;
    let mut bracket_depth = 0usize;
    while i < chars.len() {
        if chars[i] == '[' && chars[i + 1..].contains(&']') {
            bracket_depth += 1;
            i += 1;
            continue;
        }
        if chars[i] == ']' && bracket_depth > 0 {
            bracket_depth -= 1;
            i += 1;
            continue;
        }
        if bracket_depth == 0 && matches!(chars[i], '.' | '!' | '?' | '…') {
            // Consume consecutive terminators and the markers attached to them or after one space.
            let mut j = i + 1;
            while j < chars.len() && matches!(chars[j], '.' | '!' | '?' | '…') {
                j += 1;
            }
            let mut k = j;
            loop {
                let mut probe = k;
                if probe < chars.len() && chars[probe] == ' ' {
                    probe += 1;
                }
                if probe < chars.len()
                    && chars[probe] == '['
                    && let Some(close) = chars[probe..].iter().position(|&c| c == ']')
                {
                    let inner: String = chars[probe + 1..probe + close].iter().collect();
                    if looks_like_marker(&inner) {
                        k = probe + close + 1;
                        continue;
                    }
                }
                break;
            }
            if k >= chars.len() || chars[k].is_whitespace() {
                sentences.push(chars[start..k].iter().collect());
                start = k;
                i = k;
                continue;
            }
            i = j;
            continue;
        }
        i += 1;
    }
    if start < chars.len() {
        sentences.push(chars[start..].iter().collect());
    }
    sentences
}

fn looks_like_marker(inner: &str) -> bool {
    let inner = inner.trim();
    if let Some((number, _)) = inner.split_once(':') {
        return is_marker_number(number.trim());
    }
    let mut any = false;
    for part in inner.split(',') {
        let part = part.trim();
        if !is_marker_number(part) {
            return false;
        }
        any = true;
    }
    any
}

/// Collects the "text ." gap left by a dropped invalid marker.
fn tidy_punctuation(text: &str) -> String {
    let mut out = text.to_owned();
    for punctuation in [".", ",", "!", "?", ";", ":", "…"] {
        out = out.replace(&format!(" {punctuation}"), punctuation);
    }
    out
}

/// Tag dictionary: name (lowercase) → section kind. A few natural aliases are accepted.
fn tag_kind(name: &str) -> Option<AnswerKind> {
    match name {
        "text" => Some(AnswerKind::Text),
        "memory" => Some(AnswerKind::Memory),
        "view" | "comment" | "opinion" => Some(AnswerKind::Comment),
        "background" | "general" => Some(AnswerKind::Background),
        "ask" | "question" => Some(AnswerKind::Question),
        _ => None,
    }
}

struct Block {
    /// `None`: untagged text (fallback classification).
    kind: Option<AnswerKind>,
    body: String,
}

/// Drops `<think>…</think>` (reasoning models) blocks.
fn strip_thinking(output: &str) -> String {
    let mut out = String::with_capacity(output.len());
    let mut rest = output;
    while let Some(open) = rest.find("<think>") {
        out.push_str(&rest[..open]);
        match rest[open..].find("</think>") {
            Some(close) => rest = &rest[open + close + "</think>".len()..],
            None => {
                rest = "";
                break;
            }
        }
    }
    out.push_str(rest);
    out
}

/// Splits the output into tagged blocks. An unknown `<…>` and a lone `<` count as plain text.
fn split_blocks(output: &str) -> Vec<Block> {
    let mut blocks = Vec::new();
    let mut current = Block {
        kind: None,
        body: String::new(),
    };
    let mut rest = output;
    while let Some(open) = rest.find('<') {
        current.body.push_str(&rest[..open]);
        let after = &rest[open + 1..];
        let (closing, name_start) = match after.strip_prefix('/') {
            Some(stripped) => (true, stripped),
            None => (false, after),
        };
        let name_len = name_start
            .find(|c: char| !c.is_ascii_alphabetic())
            .unwrap_or(name_start.len());
        let name = name_start[..name_len].to_ascii_lowercase();
        let is_tag = name_start[name_len..].starts_with('>') && tag_kind(&name).is_some();
        if is_tag {
            if !current.body.trim().is_empty() {
                blocks.push(current);
            }
            current = Block {
                kind: if closing { None } else { tag_kind(&name) },
                body: String::new(),
            };
            rest = &name_start[name_len + 1..];
        } else {
            current.body.push('<');
            rest = after;
        }
    }
    current.body.push_str(rest);
    if !current.body.trim().is_empty() {
        blocks.push(current);
    }
    blocks
}

fn source_at(sources: &[SourceRef], n: u32) -> Option<&SourceRef> {
    usize::try_from(n)
        .ok()
        .and_then(|num| num.checked_sub(1))
        .and_then(|index| sources.get(index))
}

fn markers_are_valid(markers: &[Marker]) -> bool {
    !markers.is_empty() && markers.iter().all(|m| matches!(m, Marker::Valid { .. }))
}

fn has_invalid(markers: &[Marker]) -> bool {
    markers.iter().any(|m| matches!(m, Marker::Invalid))
}

/// Is one of the valid markers in the requested source class (`book_text`: book text, otherwise memory)?
fn cites_kind(markers: &[Marker], sources: &[SourceRef], book_text: bool) -> bool {
    markers.iter().any(|marker| match marker {
        Marker::Valid { n, .. } => source_at(sources, *n)
            .is_some_and(|source| (source.kind == SourceKind::BookText) == book_text),
        Marker::Invalid => false,
    })
}

/// Was the claim-section sentence verified?
fn claim_is_verified(kind: AnswerKind, markers: &[Marker], sources: &[SourceRef]) -> bool {
    if markers.is_empty() || has_invalid(markers) {
        return false;
    }
    match kind {
        AnswerKind::Text => cites_kind(markers, sources, true),
        AnswerKind::Memory => cites_kind(markers, sources, false),
        _ => true,
    }
}

/// Class of an untagged sentence (fallback rule).
fn fallback_kind(markers: &[Marker], sources: &[SourceRef]) -> AnswerKind {
    if !has_invalid(markers) && cites_kind(markers, sources, true) {
        AnswerKind::Text
    } else if !has_invalid(markers) && cites_kind(markers, sources, false) {
        AnswerKind::Memory
    } else {
        AnswerKind::Comment
    }
}

struct Sentence {
    raw: String,
    clean: String,
    markers: Vec<Marker>,
}

fn push_citations(markers: &[Marker], sources: &[SourceRef], citations: &mut Vec<Citation>) {
    for marker in markers {
        if let Marker::Valid { n, quote } = marker
            && let Some(source) = source_at(sources, *n)
            && !citations
                .iter()
                .any(|c| c.marker == *n && c.quote == *quote)
        {
            citations.push(Citation {
                marker: *n,
                book_id: source.book_id.clone(),
                ord: source.ord,
                locator: source.locator.clone(),
                quote: quote.clone(),
                source: source.kind,
                label: source.label.clone(),
                ref_id: source.ref_id.clone(),
            });
        }
    }
}

type Run = Option<(AnswerKind, bool, Vec<String>)>;

fn flush_run(run: &mut Run, segments: &mut Vec<AnswerSegment>) {
    if let Some((kind, verified, parts)) = run.take() {
        let text = parts.join(" ");
        let text = text.trim();
        if !text.is_empty() {
            segments.push(AnswerSegment {
                kind,
                text: text.to_owned(),
                verified,
            });
        }
    }
}

/// Splits the model output into tags and verifies claim sections against the sources.
pub fn verify_reply(output: &str, sources: &[SourceRef]) -> VerifiedReply {
    let cleaned = strip_thinking(output);
    if cleaned.trim().is_empty() {
        return VerifiedReply {
            text: String::new(),
            segments: Vec::new(),
            citations: Vec::new(),
            unverified_sentences: 0,
            not_found: true,
            not_found_reason: Some(NotFoundReason::Empty),
        };
    }
    let mut segments: Vec<AnswerSegment> = Vec::new();
    let mut citations: Vec<Citation> = Vec::new();
    let mut unverified = 0u32;
    let mut not_found_flag = false;

    for block in split_blocks(&cleaned) {
        for line in block.body.lines().map(str::trim).filter(|l| !l.is_empty()) {
            if line.starts_with(NOT_FOUND_MARKER) {
                not_found_flag = true;
                continue;
            }
            let sentences: Vec<Sentence> = split_sentences(line)
                .into_iter()
                .filter_map(|raw| {
                    let raw = raw.trim().to_owned();
                    let (clean, markers) = parse_sentence(&raw, sources);
                    let clean = tidy_punctuation(clean.trim());
                    (!clean.is_empty()).then_some(Sentence {
                        raw,
                        clean,
                        markers,
                    })
                })
                .collect();
            if sentences.is_empty() {
                continue;
            }
            // If only the last sentence of a paragraph has a valid marker it covers the preceding uncited claim sentences.
            let trailing_covers = sentences.len() > 1
                && sentences
                    .last()
                    .is_some_and(|s| markers_are_valid(&s.markers))
                && sentences[..sentences.len() - 1]
                    .iter()
                    .all(|s| s.markers.is_empty());
            let mut run: Run = None;
            for sentence in &sentences {
                let (kind, verified) = match block.kind {
                    Some(kind @ (AnswerKind::Text | AnswerKind::Memory)) => {
                        let ok = claim_is_verified(kind, &sentence.markers, sources)
                            || (trailing_covers && sentence.markers.is_empty());
                        (kind, ok)
                    }
                    Some(kind) => (kind, true),
                    None => (fallback_kind(&sentence.markers, sources), true),
                };
                let text = if verified {
                    push_citations(&sentence.markers, sources, &mut citations);
                    sentence.clean.clone()
                } else {
                    unverified += 1;
                    // A source chip on an unverifiable claim would be misleading: the markers are dropped.
                    tidy_punctuation(strip_citation_markers(&sentence.raw).trim())
                };
                match &mut run {
                    Some((run_kind, run_verified, parts))
                        if *run_kind == kind && *run_verified == verified =>
                    {
                        parts.push(text);
                    }
                    _ => {
                        flush_run(&mut run, &mut segments);
                        run = Some((kind, verified, vec![text]));
                    }
                }
            }
            flush_run(&mut run, &mut segments);
        }
    }

    let text = segments
        .iter()
        .map(|s| s.text.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    let not_found = segments.is_empty() || not_found_flag;
    let not_found_reason = not_found.then_some(if not_found_flag {
        NotFoundReason::Model
    } else {
        NotFoundReason::Empty
    });
    VerifiedReply {
        text,
        segments,
        citations,
        unverified_sentences: unverified,
        not_found,
        not_found_reason,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn book(ord: i64, locator: &str, text: &str) -> SourceRef {
        SourceRef {
            kind: SourceKind::BookText,
            book_id: "b1".to_owned(),
            ord,
            locator: locator.to_owned(),
            label: None,
            ref_id: None,
            text: text.to_owned(),
        }
    }

    fn mem(kind: SourceKind, book: &str, label: &str, text: &str) -> SourceRef {
        SourceRef {
            kind,
            book_id: book.to_owned(),
            ord: 1,
            locator: "2".to_owned(),
            label: Some(label.to_owned()),
            ref_id: Some("ref-9".to_owned()),
            text: text.to_owned(),
        }
    }

    /// 1,2 = book text; 3 = Notebook row; 4 = other book.
    fn sources() -> Vec<SourceRef> {
        vec![
            book(
                3,
                "p. 3",
                "Kaptan Ahab bembeyaz balinanın peşindeydi. Gemi Pequod idi.",
            ),
            book(9, "p. 9", "The whale is white."),
            mem(
                SourceKind::Notebook,
                "b1",
                "Moby-Dick",
                "I find Ahab frightening.",
            ),
            mem(
                SourceKind::OtherBook,
                "b2",
                "Othello",
                "Jealousy poisons the mind.",
            ),
        ]
    }

    fn kinds(reply: &VerifiedReply) -> Vec<(AnswerKind, bool)> {
        reply
            .segments
            .iter()
            .map(|s| (s.kind, s.verified))
            .collect()
    }

    #[test]
    fn a_chat_answer_keeps_evidence_view_and_question_as_separate_labelled_segments() {
        let reply = verify_reply(
            "<text>Ahab hunts the whale [1: \"BEMBEYAZ balinanin pesindeydi\"]. The whale is white [2].</text>\n\
             <view>I think his obsession is the real tragedy here.</view>\n\
             <background>Melville wrote this in 1851.</background>\n\
             <ask>Do you read Ahab as a villain?</ask>",
            &sources(),
        );
        assert_eq!(
            kinds(&reply),
            vec![
                (AnswerKind::Text, true),
                (AnswerKind::Comment, true),
                (AnswerKind::Background, true),
                (AnswerKind::Question, true),
            ]
        );
        assert_eq!(
            reply.segments[0].text,
            "Ahab hunts the whale [1]. The whale is white [2]."
        );
        assert_eq!(reply.unverified_sentences, 0);
        assert!(!reply.not_found);
        assert_eq!(reply.citations.len(), 2);
        assert_eq!(
            reply.citations[0].quote.as_deref(),
            Some("BEMBEYAZ balinanin pesindeydi")
        );
        assert_eq!(reply.citations[0].source, SourceKind::BookText);
    }

    #[test]
    fn commentary_is_never_dropped_even_without_any_source() {
        let reply = verify_reply(
            "<view>Honestly, Ahab is both victim and tyrant.</view>\n<background>Moby-Dick was a commercial failure at first.</background>\n<ask>What did you make of the sermon?</ask>",
            &sources(),
        );
        assert_eq!(reply.segments.len(), 3);
        assert!(reply.segments.iter().all(|s| s.verified));
        assert_eq!(reply.unverified_sentences, 0);
        assert!(reply.citations.is_empty());
        assert!(
            !reply.not_found,
            "a purely conversational reply is not NOT_FOUND"
        );
    }

    #[test]
    fn unsourced_text_claims_are_flagged_unverified_not_deleted() {
        let reply = verify_reply(
            "<text>Ahab hunts the whale [1]. Ahab is secretly a ghost. The ship sank [7].</text>",
            &sources(),
        );
        assert_eq!(
            kinds(&reply),
            vec![(AnswerKind::Text, true), (AnswerKind::Text, false)]
        );
        assert_eq!(reply.segments[0].text, "Ahab hunts the whale [1].");
        // A sentence containing a made-up [7] also stays visible; the marker does not turn into a chip.
        assert_eq!(
            reply.segments[1].text,
            "Ahab is secretly a ghost. The ship sank."
        );
        assert_eq!(reply.unverified_sentences, 2);
        assert_eq!(reply.citations.len(), 1, "unverified claims carry no chips");
    }

    #[test]
    fn a_text_claim_citing_only_a_memory_source_is_not_verified_as_text() {
        let reply = verify_reply("<text>Ahab frightens the reader [3].</text>", &sources());
        assert_eq!(kinds(&reply), vec![(AnswerKind::Text, false)]);
        assert!(reply.citations.is_empty());
    }

    #[test]
    fn memory_claims_verify_against_notebook_and_other_books_with_labels() {
        let reply = verify_reply(
            "<memory>You wrote that Ahab frightens you [3]. In Othello you marked jealousy [4].</memory>",
            &sources(),
        );
        assert_eq!(kinds(&reply), vec![(AnswerKind::Memory, true)]);
        assert_eq!(reply.citations.len(), 2);
        assert_eq!(reply.citations[0].source, SourceKind::Notebook);
        assert_eq!(reply.citations[1].source, SourceKind::OtherBook);
        assert_eq!(reply.citations[1].label.as_deref(), Some("Othello"));
        assert_eq!(reply.citations[1].book_id, "b2");
        assert_eq!(reply.citations[1].ref_id.as_deref(), Some("ref-9"));

        let wrong = verify_reply("<memory>Ahab hunts the whale [1].</memory>", &sources());
        assert_eq!(kinds(&wrong), vec![(AnswerKind::Memory, false)]);
    }

    #[test]
    fn a_wrong_quote_with_a_valid_marker_keeps_the_sentence_and_drops_only_the_quote() {
        let reply = verify_reply(
            "<text>Ahab loved tea [1: \"Ahab loved tea\"].</text>",
            &sources(),
        );
        assert_eq!(kinds(&reply), vec![(AnswerKind::Text, true)]);
        assert_eq!(reply.segments[0].text, "Ahab loved tea [1].");
        assert_eq!(reply.citations[0].quote, None);
    }

    #[test]
    fn not_found_is_a_line_the_conversation_continues_after() {
        let reply = verify_reply(
            "NOT_FOUND\n<view>The passage never says why, but I suspect pride.</view>\n<ask>What do you think?</ask>",
            &sources(),
        );
        assert!(reply.not_found);
        assert_eq!(reply.not_found_reason, Some(NotFoundReason::Model));
        assert_eq!(reply.segments.len(), 2, "chat continues after NOT_FOUND");

        let alone = verify_reply("  NOT_FOUND\n", &sources());
        assert!(alone.not_found && alone.segments.is_empty());
        assert_eq!(alone.not_found_reason, Some(NotFoundReason::Model));

        let inside = verify_reply("<text>NOT_FOUND</text>", &sources());
        assert!(inside.not_found && inside.segments.is_empty());
    }

    #[test]
    fn empty_output_is_not_found_with_reason_empty() {
        for output in ["", "   ", "<think>hmm</think>"] {
            let reply = verify_reply(output, &sources());
            assert!(reply.not_found, "{output:?}");
            assert_eq!(reply.not_found_reason, Some(NotFoundReason::Empty));
        }
    }

    #[test]
    fn untagged_output_degrades_gracefully_by_markers() {
        let reply = verify_reply(
            "Ahab hunts the whale [1]. I think that is tragic. You wrote it [3].",
            &sources(),
        );
        assert_eq!(
            kinds(&reply),
            vec![
                (AnswerKind::Text, true),
                (AnswerKind::Comment, true),
                (AnswerKind::Memory, true)
            ]
        );
        assert_eq!(reply.unverified_sentences, 0);
    }

    #[test]
    fn tags_are_case_insensitive_unclosed_tags_end_at_the_next_tag_and_think_is_stripped() {
        let reply = verify_reply(
            "<think>secret reasoning [1]</think><TEXT>Ahab hunts the whale [1].\n<View>I think so.\n<ask>Agree?",
            &sources(),
        );
        assert_eq!(
            kinds(&reply),
            vec![
                (AnswerKind::Text, true),
                (AnswerKind::Comment, true),
                (AnswerKind::Question, true)
            ]
        );
        assert!(!reply.text.contains("secret"));
    }

    #[test]
    fn angle_brackets_that_are_not_tags_stay_text() {
        let reply = verify_reply(
            "<view>Note that 2 < 3 and <b>bold</b> stays.</view>",
            &sources(),
        );
        assert_eq!(
            reply.segments[0].text,
            "Note that 2 < 3 and <b>bold</b> stays."
        );
    }

    #[test]
    fn trailing_paragraph_citation_covers_earlier_uncited_claims() {
        let reply = verify_reply(
            "<text>Ahab is obsessed. His ship is named Pequod. He sails relentlessly [1].</text>",
            &sources(),
        );
        assert_eq!(kinds(&reply), vec![(AnswerKind::Text, true)]);
        assert_eq!(reply.unverified_sentences, 0);
    }

    #[test]
    fn multi_markers_and_punctuation_inside_brackets_work() {
        let reply = verify_reply(
            "<text>Ahab hunts the white whale [1, 2].</text>",
            &sources(),
        );
        assert_eq!(reply.segments[0].text, "Ahab hunts the white whale [1][2].");
        assert_eq!(reply.citations.len(), 2);

        let reply = verify_reply(
            "<text>Ahab pursued the whale [1: \"Kaptan Ahab bembeyaz balinanın peşindeydi. Gemi Pequod idi.\"].</text>",
            &sources(),
        );
        assert_eq!(kinds(&reply), vec![(AnswerKind::Text, true)]);
        assert_eq!(reply.segments[0].text, "Ahab pursued the whale [1].");
        assert!(reply.citations[0].quote.is_some());
    }

    #[test]
    fn quote_matching_tolerates_pdf_hyphenation_and_curly_quotes() {
        let pdf = vec![book(
            1,
            "p. 2",
            "“Kaptan’ın” bembeyaz bali-\nnanın peşindeydi…",
        )];
        let reply = verify_reply(
            "<text>He chased the whale [1: \"Kaptan'ın” bembeyaz balinanın peşindeydi...\"].</text>",
            &pdf,
        );
        assert!(reply.citations[0].quote.is_some());
    }

    #[test]
    fn invalid_markers_in_commentary_are_removed_without_dropping_the_sentence() {
        let reply = verify_reply("<view>I think this matters [9].</view>", &sources());
        assert_eq!(reply.segments[0].text, "I think this matters.");
        assert!(reply.segments[0].verified);
    }

    #[test]
    fn non_citation_brackets_stay_as_text() {
        let reply = verify_reply("<view>He said [sic] it was white.</view>", &sources());
        assert_eq!(reply.segments[0].text, "He said [sic] it was white.");
    }

    #[test]
    fn paragraphs_stay_separate_segments() {
        let reply = verify_reply(
            "<text>First point [1].\n\nSecond point [2].</text>",
            &sources(),
        );
        assert_eq!(reply.text, "First point [1].\nSecond point [2].");
        assert_eq!(reply.segments.len(), 2);
    }
}
