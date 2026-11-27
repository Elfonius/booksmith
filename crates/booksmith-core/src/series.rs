//! Series extraction and grouping: recognizes volumes from the file name/title, gathers
//! books of the same series into one group in natural order, and finds the "next volume".
//!
//! **Derived data, not stored.** The series is recomputed from the book rows on every call
//! (`booksmith-store::series`); the only thing persisted is the user's manual correction (`books.series`,
//! `books.volume`, `books.series_off`). So when a file name changes or a volume is removed the grouping
//! updates itself and there is no second source of truth. React holds no business rules: extraction,
//! grouping, ordering and the "next volume" decision are here, unit-tested.
//!
//! **Extraction rules (summary):**
//!
//! 1. `series_off` (manual "remove from series") -> never grouped.
//! 2. A hand-written series name (`books.series`) -> that is the name; the volume number comes from `books.volume`, otherwise from the marker
//!    in the title/file name.
//! 3. Otherwise the name and volume are extracted from the title first, then the file name. **Explicit markers are recognized in every format**:
//!    `Vol. 3`, `Volume 3`, `v03`, `Cilt 3`, `#03`, `Bölüm 12`, `Chapter 12`, `Ep 4`, `Tome 2`,
//!    `Sayı 5`. Generic words (`Book 3`, `Part 2`, `No. 7`) are deliberately ABSENT: ordinary titles like "Smoke Book 01" would produce a wrong stack. A **bare trailing number** (`Berserk 12`) is accepted only in comic formats
//!    (`cbz`, `cbr`) (to avoid wrong stacks from names like "Rapor 2" in PDF/EPUB);
//!    a four-digit number that looks like a year (1900-2100) does not count as a volume.
//! 4. Grouping is on the name folded with `fold()` (`BERSERK` = `Berserk` = `berserk -`); a stack needs at least
//!    **two** books (a single book does not make a stack).
//!
//! Out of scope: Roman numerals, ranges (`01-03`), ComicInfo `Series/Number` (in background reading it enters the title
//! as `Seri #N` and is caught by this rule).

use std::cmp::Ordering;
use std::collections::HashMap;

use crate::fold::fold;
use crate::ipc::{SeriesGroup, SeriesMember};

/// Maximum length of the series name (characters).
pub const MAX_SERIES_NAME_CHARS: usize = 200;

/// Upper bound on the volume number (rejects absurd values).
pub const MAX_VOLUME: f64 = 100_000.0;

/// Extraction input for a single book. Carries no file path.
#[derive(Debug, Clone, PartialEq)]
pub struct SeriesBook {
    pub book_id: String,
    pub title: String,
    /// File name (may have an extension); extracted from here if the title carries no marker.
    pub file_name: String,
    /// `books.format` (`pdf`, `epub`, `cbz`, `cbr`, `text`).
    pub format: String,
    /// Hand-written series name (`books.series`); `None` if absent.
    pub series: Option<String>,
    /// Hand-written volume (`books.volume`, text); `None` if absent.
    pub volume: Option<String>,
    /// The user said "remove from series".
    pub opted_out: bool,
    /// Saved progress ratio 0..1; `None` if absent.
    pub progress: Option<f64>,
    /// `books.last_opened_at` (RFC 3339 UTC); `None` if absent.
    pub last_opened_at: Option<String>,
}

/// The effective series of a book.
#[derive(Debug, Clone, PartialEq)]
pub struct SeriesRef {
    /// Display name.
    pub name: String,
    /// Folded, punctuation-free grouping key.
    pub key: String,
    /// Volume number; `None` if unknown.
    pub volume: Option<f64>,
    /// Did the name come from the user (manual) or from extraction?
    pub manual: bool,
}

/// Name + volume found in `text`.
#[derive(Debug, Clone, PartialEq)]
pub struct Parsed {
    pub name: String,
    pub volume: f64,
}

/// Marker words (folded); a number follows (`Vol 3`, `Cilt 3`).
const KEYWORDS: &[&str] = &[
    "vol", "volume", "cilt", "bolum", "chapter", "chap", "ch", "tome", "tom", "band", "episode",
    "ep", "issue", "kisim", "sayi",
];

/// Prefixes that may be written attached to the number (`vol3`, `v03`, `cilt3`, `ch12`).
const FUSED_PREFIXES: &[&str] = &[
    "vol", "volume", "cilt", "bolum", "chapter", "chap", "ch", "tome", "ep", "episode", "issue",
    "sayi", "v",
];

/// Formats that accept a bare trailing number.
fn allows_bare_number(format: &str) -> bool {
    matches!(format, "cbz" | "cbr")
}

/// A number like `3`, `03`, `3.5`; at most 6 digits, finite, 0..=[`MAX_VOLUME`].
pub fn parse_volume_number(raw: &str) -> Option<f64> {
    let text = raw.trim();
    if text.is_empty() || text.len() > 9 {
        return None;
    }
    let mut dots = 0;
    for (index, ch) in text.char_indices() {
        match ch {
            '0'..='9' => {}
            '.' if index > 0 && index + 1 < text.len() => dots += 1,
            _ => return None,
        }
    }
    if dots > 1 {
        return None;
    }
    let value: f64 = text.parse().ok()?;
    (value.is_finite() && (0.0..=MAX_VOLUME).contains(&value)).then_some(value)
}

/// Drops the file name's extension (a short, letter/digit extension); other dots are left alone.
fn strip_extension(name: &str) -> &str {
    match name.rfind('.') {
        Some(at) if at > 0 => {
            let ext = &name[at + 1..];
            if (1..=5).contains(&ext.len()) && ext.chars().all(|ch| ch.is_ascii_alphanumeric()) {
                &name[..at]
            } else {
                name
            }
        }
        _ => name,
    }
}

fn is_separator_token(token: &str) -> bool {
    !token.is_empty()
        && token.chars().all(|ch| {
            matches!(
                ch,
                '-' | '–' | '—' | ':' | ',' | ';' | '|' | '~' | '.' | '_'
            )
        })
}

/// Does the content start with a marker? (`(Vol. 3)` in parentheses is kept, `(2019)`/`[Digital]` are dropped.)
fn starts_with_marker(content: &str) -> bool {
    let folded = fold(content);
    let first = folded.split(' ').next().unwrap_or("");
    if first.starts_with('#') {
        return first.len() > 1;
    }
    let letters: String = first.chars().take_while(|ch| ch.is_alphabetic()).collect();
    let rest = &first[letters.len()..];
    let digit = |text: &str| text.chars().next().is_some_and(|ch| ch.is_ascii_digit());
    if rest.is_empty() {
        return KEYWORDS.contains(&letters.as_str()) && folded.split(' ').nth(1).is_some_and(digit);
    }
    FUSED_PREFIXES.contains(&letters.as_str()) && digit(rest)
}

/// Handles parenthesis/bracket/brace groups: the content of one carrying a marker is kept, the others are dropped.
fn flatten_brackets(text: &str) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut index = 0;
    while index < chars.len() {
        let close = match chars[index] {
            '[' => Some(']'),
            '(' => Some(')'),
            '{' => Some('}'),
            _ => None,
        };
        let Some(close) = close else {
            out.push(chars[index]);
            index += 1;
            continue;
        };
        let end = chars[index + 1..]
            .iter()
            .position(|ch| *ch == close)
            .map(|offset| index + 1 + offset);
        match end {
            Some(end) => {
                let inner: String = chars[index + 1..end].iter().collect();
                out.push(' ');
                if starts_with_marker(&inner) {
                    out.push_str(&inner);
                    out.push(' ');
                }
                index = end + 1;
            }
            // Unclosed parenthesis: just drop the character, process the rest as is.
            None => {
                out.push(' ');
                index += 1;
            }
        }
    }
    out
}

/// Word list ready for name extraction: bracket groups processed, `_` and word-final `.` turned into spaces.
fn tokens_of(text: &str) -> Vec<String> {
    let flat = flatten_brackets(text);
    let chars: Vec<char> = flat.chars().collect();
    let mut spaced = String::with_capacity(flat.len());
    for (index, ch) in chars.iter().enumerate() {
        match ch {
            '_' => spaced.push(' '),
            // The `3.5` decimal is kept; other dots (`Vol.3`, `Dr.`) are separators.
            '.' => {
                let before = index > 0 && chars[index - 1].is_ascii_digit();
                let after = chars.get(index + 1).is_some_and(char::is_ascii_digit);
                spaced.push(if before && after { '.' } else { ' ' });
            }
            other => spaced.push(*other),
        }
    }
    spaced.split_whitespace().map(str::to_owned).collect()
}

/// Drops separator punctuation at the end of a word (`#3:` -> `#3`).
fn trim_marker_punct(token: &str) -> &str {
    token.trim_end_matches([':', ',', ';', ')', ']', '}'])
}

/// If a word alone is a number marker (`#12`, `v03`, `vol3`), returns the volume.
fn fused_marker(token: &str) -> Option<f64> {
    let folded = fold(trim_marker_punct(token));
    if let Some(rest) = folded.strip_prefix('#') {
        return parse_volume_number(rest);
    }
    let letters: String = folded.chars().take_while(|ch| ch.is_alphabetic()).collect();
    if letters.is_empty() || !FUSED_PREFIXES.contains(&letters.as_str()) {
        return None;
    }
    parse_volume_number(&folded[letters.len()..])
}

/// Is it a bare four-digit number that looks like a year? (`Batman 2016`)
fn looks_like_year(token: &str) -> bool {
    token.len() == 4
        && token.chars().all(|ch| ch.is_ascii_digit())
        && token
            .parse::<u32>()
            .is_ok_and(|year| (1900..=2100).contains(&year))
}

/// Builds the display name from the name words; `None` if invalid (too few letters).
fn name_from(tokens: &[String]) -> Option<String> {
    let mut parts: Vec<&str> = tokens.iter().map(String::as_str).collect();
    while parts.last().is_some_and(|token| is_separator_token(token)) {
        parts.pop();
    }
    while parts.first().is_some_and(|token| is_separator_token(token)) {
        parts.remove(0);
    }
    let joined = parts.join(" ");
    let name = joined
        .trim_matches(|ch: char| matches!(ch, '-' | '–' | '—' | ':' | ',' | ';' | '|' | '~'))
        .trim();
    let letters = name.chars().filter(|ch| ch.is_alphabetic()).count();
    (letters >= 2 && name.chars().count() <= MAX_SERIES_NAME_CHARS).then(|| name.to_owned())
}

/// Extracts name + volume from text. `strip_ext`: the text is a file name. `bare`: a bare trailing number is accepted.
///
/// The first valid marker wins; if the marker is in the first word (`Vol 3 Berserk`) it is skipped because the name would be empty.
pub fn parse_name_and_volume(text: &str, strip_ext: bool, bare: bool) -> Option<Parsed> {
    let text = if strip_ext {
        strip_extension(text)
    } else {
        text
    };
    let tokens = tokens_of(text);
    let mut index = 0;
    while index < tokens.len() {
        let token = &tokens[index];
        let folded_word = fold(trim_marker_punct(token));
        let volume = if let Some(volume) = fused_marker(token) {
            Some(volume)
        } else if KEYWORDS.contains(&folded_word.as_str()) {
            tokens
                .get(index + 1)
                .and_then(|next| parse_volume_number(trim_marker_punct(next)))
        } else {
            None
        };
        if let Some(volume) = volume
            && index >= 1
            && let Some(name) = name_from(&tokens[..index])
        {
            return Some(Parsed { name, volume });
        }
        index += 1;
    }
    if bare {
        let mut end = tokens.len();
        while end > 0 && is_separator_token(&tokens[end - 1]) {
            end -= 1;
        }
        if end >= 2 {
            let last = trim_marker_punct(&tokens[end - 1]);
            if !looks_like_year(last)
                && let Some(volume) = parse_volume_number(last)
                && let Some(name) = name_from(&tokens[..end - 1])
            {
                return Some(Parsed { name, volume });
            }
        }
    }
    None
}

/// Grouping key: the folded name, everything that is not a letter/digit becomes a single space.
pub fn series_key(name: &str) -> String {
    let folded = fold(name);
    let mut key = String::with_capacity(folded.len());
    let mut pending = false;
    for ch in folded.chars() {
        if ch.is_alphanumeric() {
            if pending && !key.is_empty() {
                key.push(' ');
            }
            pending = false;
            key.push(ch);
        } else {
            pending = true;
        }
    }
    key
}

/// Cleans a hand-written name: control characters/whitespace to a single space, ends trimmed, at most
/// [`MAX_SERIES_NAME_CHARS`] characters. `None` if it ends up empty.
pub fn clean_series_name(raw: &str) -> Option<String> {
    let collapsed = raw
        .chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .collect::<String>();
    let collapsed = collapsed.split_whitespace().collect::<Vec<_>>().join(" ");
    let name: String = collapsed.chars().take(MAX_SERIES_NAME_CHARS).collect();
    let name = name.trim().to_owned();
    (!name.is_empty() && !series_key(&name).is_empty()).then_some(name)
}

/// The effective series of a book (see the module docs). `None` if there is no series.
pub fn effective_series(book: &SeriesBook) -> Option<SeriesRef> {
    if book.opted_out {
        return None;
    }
    let bare = allows_bare_number(&book.format);
    let from_text = |bare_allowed: bool| {
        parse_name_and_volume(&book.title, false, bare_allowed)
            .or_else(|| parse_name_and_volume(&book.file_name, true, bare_allowed))
    };
    if let Some(name) = book.series.as_deref().and_then(clean_series_name) {
        let key = series_key(&name);
        let volume = book
            .volume
            .as_deref()
            .and_then(parse_volume_number)
            .or_else(|| from_text(bare).map(|parsed| parsed.volume));
        return Some(SeriesRef {
            name,
            key,
            volume,
            manual: true,
        });
    }
    let parsed = from_text(bare)?;
    let key = series_key(&parsed.name);
    (!key.is_empty()).then_some(SeriesRef {
        name: parsed.name,
        key,
        volume: Some(parsed.volume),
        manual: false,
    })
}

/// Natural comparison: digit runs as numbers (`2` < `10`); inputs must already be folded.
pub fn natural_cmp(a: &str, b: &str) -> Ordering {
    let mut left = a.chars().peekable();
    let mut right = b.chars().peekable();
    loop {
        match (left.peek().copied(), right.peek().copied()) {
            (None, None) => return Ordering::Equal,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(x), Some(y)) if x.is_ascii_digit() && y.is_ascii_digit() => {
                let mut run_a = String::new();
                while let Some(ch) = left.next_if(char::is_ascii_digit) {
                    run_a.push(ch);
                }
                let mut run_b = String::new();
                while let Some(ch) = right.next_if(char::is_ascii_digit) {
                    run_b.push(ch);
                }
                let trimmed_a = run_a.trim_start_matches('0');
                let trimmed_b = run_b.trim_start_matches('0');
                let order = trimmed_a
                    .len()
                    .cmp(&trimmed_b.len())
                    .then_with(|| trimmed_a.cmp(trimmed_b));
                if order != Ordering::Equal {
                    return order;
                }
            }
            (Some(x), Some(y)) => {
                if x != y {
                    return x.cmp(&y);
                }
                left.next();
                right.next();
            }
        }
    }
}

fn is_finished(progress: Option<f64>) -> bool {
    progress.is_some_and(|value| value >= 1.0 - 1e-9)
}

fn has_progress(progress: Option<f64>) -> bool {
    progress.is_some_and(|value| value > 0.0)
}

/// Gathers books into series: groups with **at least two** members, in natural order by name; each group's volumes
/// by volume number (unnumbered last, in natural order by title). The "next volume" rule:
/// cursor = the most recently opened volume in the group that has progress; if the cursor is finished, the first unfinished volume AFTER it.
pub fn group_series(books: &[SeriesBook]) -> Vec<SeriesGroup> {
    struct Member<'a> {
        book: &'a SeriesBook,
        volume: Option<f64>,
        sort_title: String,
    }
    /// Members of a key and spelling counters (name -> (seen, manual)).
    type Bucket<'a> = (Vec<Member<'a>>, HashMap<String, (u32, bool)>);
    let mut buckets: HashMap<String, Bucket<'_>> = HashMap::new();
    for book in books {
        let Some(series) = effective_series(book) else {
            continue;
        };
        let (members, names) = buckets.entry(series.key.clone()).or_default();
        let entry = names
            .entry(series.name.clone())
            .or_insert((0, series.manual));
        entry.0 += 1;
        entry.1 |= series.manual;
        members.push(Member {
            book,
            volume: series.volume,
            sort_title: fold(&book.title),
        });
    }
    let mut groups = Vec::new();
    for (key, (mut members, names)) in buckets {
        if members.len() < 2 {
            continue;
        }
        members.sort_by(|a, b| {
            match (a.volume, b.volume) {
                (Some(x), Some(y)) => x.partial_cmp(&y).unwrap_or(Ordering::Equal),
                (Some(_), None) => Ordering::Less,
                (None, Some(_)) => Ordering::Greater,
                (None, None) => Ordering::Equal,
            }
            .then_with(|| natural_cmp(&a.sort_title, &b.sort_title))
            .then_with(|| a.book.book_id.cmp(&b.book.book_id))
        });
        // Display name: the most frequent spelling; on ties the hand-written one, then alphabetical (stable).
        let mut ranked: Vec<(&String, &(u32, bool))> = names.iter().collect();
        ranked.sort_by(|a, b| {
            b.1.0
                .cmp(&a.1.0)
                .then_with(|| b.1.1.cmp(&a.1.1))
                .then_with(|| a.0.cmp(b.0))
        });
        let name = ranked
            .first()
            .map_or_else(|| key.clone(), |(name, _)| (*name).clone());
        let manual = names.values().any(|(_, manual)| *manual);
        let finished = u32::try_from(
            members
                .iter()
                .filter(|member| is_finished(member.book.progress))
                .count(),
        )
        .unwrap_or(u32::MAX);
        let cursor = members
            .iter()
            .enumerate()
            .filter(|(_, member)| has_progress(member.book.progress))
            .filter_map(|(index, member)| {
                member
                    .book
                    .last_opened_at
                    .as_deref()
                    .map(|opened| (index, opened))
            })
            .max_by(|a, b| a.1.cmp(b.1).then_with(|| b.0.cmp(&a.0)));
        let (next_book_id, last_read_at, last_read_book_id) = match cursor {
            None => (None, None, None),
            Some((index, opened)) => {
                let next = if is_finished(members[index].book.progress) {
                    members[index + 1..]
                        .iter()
                        .find(|member| !is_finished(member.book.progress))
                        .map(|member| member.book.book_id.clone())
                } else {
                    None
                };
                (
                    next,
                    Some(opened.to_owned()),
                    Some(members[index].book.book_id.clone()),
                )
            }
        };
        groups.push(SeriesGroup {
            key,
            name,
            manual,
            finished,
            next_book_id,
            last_read_at,
            last_read_book_id,
            members: members
                .iter()
                .map(|member| SeriesMember {
                    book_id: member.book.book_id.clone(),
                    volume: member.volume,
                })
                .collect(),
        });
    }
    groups.sort_by(|a, b| natural_cmp(&a.key, &b.key));
    groups
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(text: &str) -> Option<(String, f64)> {
        parse_name_and_volume(text, true, true).map(|parsed| (parsed.name, parsed.volume))
    }

    fn parse_strict(text: &str) -> Option<(String, f64)> {
        parse_name_and_volume(text, true, false).map(|parsed| (parsed.name, parsed.volume))
    }

    fn book(id: &str, file: &str) -> SeriesBook {
        SeriesBook {
            book_id: id.to_owned(),
            title: file.trim_end_matches(".cbz").to_owned(),
            file_name: file.to_owned(),
            format: "cbz".to_owned(),
            series: None,
            volume: None,
            opted_out: false,
            progress: None,
            last_opened_at: None,
        }
    }

    #[test]
    fn recognises_the_common_volume_markers() {
        for (file, name, volume) in [
            ("Berserk Vol. 3.cbz", "Berserk", 3.0),
            ("Berserk Vol.3.cbz", "Berserk", 3.0),
            ("Berserk Volume 12.cbz", "Berserk", 12.0),
            ("Berserk - Cilt 03 (Digital).cbz", "Berserk", 3.0),
            ("Berserk Cilt3.cbz", "Berserk", 3.0),
            ("One Piece #012.cbz", "One Piece", 12.0),
            ("Naruto v07 [Group].cbz", "Naruto", 7.0),
            ("Naruto_v07.cbz", "Naruto", 7.0),
            ("[Grup] Monster v01 (2019).cbz", "Monster", 1.0),
            ("Attack_on_Titan_Bölüm_12.cbz", "Attack on Titan", 12.0),
            ("Kızıl Haritacı BÖLÜM 4.cbz", "Kızıl Haritacı", 4.0),
            ("Kızıl Haritacı CİLT 2.cbz", "Kızıl Haritacı", 2.0),
            ("Kızıl Haritacı (Cilt 5).cbz", "Kızıl Haritacı", 5.0),
            ("Berserk Vol 3.5.cbz", "Berserk", 3.5),
            ("Tintin Tome 2 - Le Lotus Bleu.cbz", "Tintin", 2.0),
            ("Saga Issue 9.cbz", "Saga", 9.0),
            ("Kızıl Haritacı #3: Sis.cbz", "Kızıl Haritacı", 3.0),
        ] {
            assert_eq!(parse(file), Some((name.to_owned(), volume)), "{file}");
        }
    }

    #[test]
    fn bare_trailing_numbers_need_a_comic_format_and_skip_years() {
        assert_eq!(parse("Sandman 10.cbz"), Some(("Sandman".to_owned(), 10.0)));
        assert_eq!(parse("Sandman - 07.cbz"), Some(("Sandman".to_owned(), 7.0)));
        assert_eq!(parse_strict("Sandman 10.cbz"), None);
        assert_eq!(parse("Batman 2016.cbz"), None);
        assert_eq!(parse("1984.cbz"), None);
        assert_eq!(parse("Berserk.cbz"), None);
    }

    #[test]
    fn generic_words_are_not_markers_for_non_comic_formats() {
        for file in [
            "Smoke Book 01.pdf",
            "Learn Rust Part 2.pdf",
            "Memo No. 7.pdf",
            "Notebook 3.epub",
        ] {
            assert_eq!(parse_strict(file), None, "{file}");
        }
    }

    #[test]
    fn a_marker_in_front_of_the_name_is_not_a_series() {
        assert_eq!(parse("Vol 3 Berserk.cbz"), None);
        assert_eq!(parse("#12 Batman.cbz"), None);
    }

    #[test]
    fn keys_ignore_case_diacritics_and_punctuation() {
        assert_eq!(series_key("Berserk - "), "berserk");
        assert_eq!(series_key("BERSERK"), series_key("berserk"));
        assert_eq!(series_key("Kızıl Haritacı"), series_key("KIZIL HARİTACI"));
        assert_eq!(series_key("Attack on Titan!"), "attack on titan");
    }

    #[test]
    fn natural_order_puts_ten_after_two() {
        let mut names = vec!["v10", "v2", "v1", "v02a"];
        names.sort_by(|a, b| natural_cmp(a, b));
        assert_eq!(names, vec!["v1", "v2", "v02a", "v10"]);
        assert_eq!(natural_cmp("a", "a"), Ordering::Equal);
        assert_eq!(natural_cmp("a1", "a"), Ordering::Greater);
    }

    #[test]
    fn groups_need_two_books_and_sort_volumes_numerically() {
        let books = vec![
            book("b10", "Berserk Vol. 10.cbz"),
            book("b02", "Berserk Vol. 2.cbz"),
            book("b01", "Berserk Vol. 1.cbz"),
            book("solo", "Fahrenheit 451.cbz"),
            book("other", "Monster v01.cbz"),
        ];
        let groups = group_series(&books);
        assert_eq!(groups.len(), 1, "yalnız iki ve üzeri üyeli seri yığın olur");
        let group = &groups[0];
        assert_eq!(group.name, "Berserk");
        assert_eq!(group.key, "berserk");
        let ids: Vec<&str> = group.members.iter().map(|m| m.book_id.as_str()).collect();
        assert_eq!(ids, vec!["b01", "b02", "b10"]);
        assert_eq!(group.members[2].volume, Some(10.0));
        assert_eq!(group.finished, 0);
        assert_eq!(group.next_book_id, None);
        assert_eq!(group.last_read_at, None);
    }

    #[test]
    fn manual_series_name_and_opt_out_override_the_inference() {
        let mut manual = book("m1", "Yanlis Ad 01.pdf");
        manual.format = "pdf".to_owned();
        manual.series = Some("  Doğru   Seri ".to_owned());
        manual.volume = Some("7".to_owned());
        let mut second = book("m2", "Başka.pdf");
        second.format = "pdf".to_owned();
        second.series = Some("doğru seri".to_owned());
        second.volume = Some("8".to_owned());
        let mut out = book("o1", "Berserk Vol. 1.cbz");
        out.opted_out = true;
        let groups = group_series(&[manual, second, out, book("o2", "Berserk Vol. 2.cbz")]);
        assert_eq!(groups.len(), 1, "opt-out olan Berserk tek üyeye düştü");
        assert_eq!(groups[0].key, "dogru seri");
        assert!(groups[0].manual);
        assert_eq!(
            groups[0]
                .members
                .iter()
                .map(|m| m.volume)
                .collect::<Vec<_>>(),
            vec![Some(7.0), Some(8.0)]
        );
    }

    #[test]
    fn next_volume_follows_the_latest_finished_cursor() {
        let mut v1 = book("v1", "Seri Vol. 1.cbz");
        v1.progress = Some(1.0);
        v1.last_opened_at = Some("2026-11-01T10:00:00Z".to_owned());
        let mut v2 = book("v2", "Seri Vol. 2.cbz");
        v2.progress = Some(1.0);
        v2.last_opened_at = Some("2026-11-05T10:00:00Z".to_owned());
        let v3 = book("v3", "Seri Vol. 3.cbz");
        let mut v4 = book("v4", "Seri Vol. 4.cbz");
        v4.progress = Some(0.4);
        v4.last_opened_at = Some("2026-11-02T10:00:00Z".to_owned());
        let groups = group_series(&[v3, v4, v2, v1]);
        let group = &groups[0];
        assert_eq!(group.finished, 2);
        assert_eq!(group.next_book_id.as_deref(), Some("v3"));
        assert_eq!(group.last_read_at.as_deref(), Some("2026-11-05T10:00:00Z"));
        assert_eq!(group.last_read_book_id.as_deref(), Some("v2"));
    }

    #[test]
    fn an_unfinished_cursor_offers_no_next_volume_and_the_last_volume_none() {
        let mut v1 = book("v1", "Seri Vol. 1.cbz");
        v1.progress = Some(0.5);
        v1.last_opened_at = Some("2026-11-05T10:00:00Z".to_owned());
        let v2 = book("v2", "Seri Vol. 2.cbz");
        let groups = group_series(&[v1.clone(), v2]);
        assert_eq!(
            groups[0].next_book_id, None,
            "yarım cilt: Devam et kartı işi görür"
        );
        assert_eq!(
            groups[0].last_read_at.as_deref(),
            Some("2026-11-05T10:00:00Z")
        );

        let mut a = book("a", "Son Vol. 1.cbz");
        a.progress = Some(1.0);
        a.last_opened_at = Some("2026-11-01T10:00:00Z".to_owned());
        let mut b = book("b", "Son Vol. 2.cbz");
        b.progress = Some(1.0);
        b.last_opened_at = Some("2026-11-02T10:00:00Z".to_owned());
        assert_eq!(
            group_series(&[a, b])[0].next_book_id,
            None,
            "bütün seri bitti"
        );
    }

    #[test]
    fn clean_series_name_trims_collapses_and_rejects_empty() {
        assert_eq!(clean_series_name("  A \t B  ").as_deref(), Some("A B"));
        assert_eq!(clean_series_name("   "), None);
        assert_eq!(clean_series_name("---"), None);
        assert_eq!(
            clean_series_name(&"x".repeat(500)).map(|n| n.len()),
            Some(200)
        );
    }

    #[test]
    fn volume_numbers_are_validated() {
        assert_eq!(parse_volume_number("03"), Some(3.0));
        assert_eq!(parse_volume_number("3.5"), Some(3.5));
        assert_eq!(parse_volume_number("3."), None);
        assert_eq!(parse_volume_number(".5"), None);
        assert_eq!(parse_volume_number("1e9"), None);
        assert_eq!(parse_volume_number("-1"), None);
        assert_eq!(parse_volume_number("99999999"), None);
        assert_eq!(parse_volume_number(""), None);
    }
}
