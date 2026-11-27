//! Apprentice notebook format: YAML front matter, line marker, citation footnote and
//! `[[wikilink]]` parsing/serialization.
//!
//! This module is **pure**: no file system, SQLite or network. The DB and file
//! mirror read/write the same format from here. This way "parse -> serialize"
//! gives the same result and untrusted text from a file goes through a single gate.
//!
//! Invariants:
//! - A line with a valid marker (`<!--bs a ...-->`) is an Apprentice line; if the marker digest
//!   does not match the text, the line becomes a **user line** and is locked.
//! - `s` is the automatic local statistics line; it also cannot be modified from the file.
//! - In Apprentice output, raw HTML, images, `http(s)` links, fake markers and
//!   text over 600 characters are rejected.
//! - A page path is never built from an externally supplied name: `slug()` produces it,
//!   `validate_rel_path()` rejects Windows reserved names and path traversal.
//! - Folding comes from a single source (`booksmith_core::fold`).

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::fold::fold;

pub mod recall;

/// Recommended upper bound for a page body (the hard read limit is 256 KiB).
pub const PAGE_SOFT_LIMIT: usize = 64 * 1024;
/// Hard limit for a page read from a file.
pub const PAGE_HARD_LIMIT: usize = 256 * 1024;
/// Maximum number of characters in an Apprentice line.
pub const APPRENTICE_LINE_MAX_CHARS: usize = 600;
/// Maximum number of characters in a slug.
pub const SLUG_MAX_CHARS: usize = 80;
/// Upper bound on the number of pages.
pub const PAGE_COUNT_LIMIT: usize = 5_000;
/// Upper bound on pending suggestions.
pub const PENDING_PROPOSAL_LIMIT: usize = 50;

/// Page kind.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PageKind {
    Book,
    Concept,
    Thread,
    Journal,
    Profile,
}

impl PageKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Book => "book",
            Self::Concept => "concept",
            Self::Thread => "thread",
            Self::Journal => "journal",
            Self::Profile => "profile",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "book" => Some(Self::Book),
            "concept" => Some(Self::Concept),
            "thread" => Some(Self::Thread),
            "journal" => Some(Self::Journal),
            "profile" => Some(Self::Profile),
            _ => None,
        }
    }

    /// Folder name.
    pub fn directory(self) -> &'static str {
        match self {
            Self::Book => "kitaplar",
            Self::Concept => "kavramlar",
            Self::Thread => "konular",
            Self::Journal => "gunluk",
            Self::Profile => "profil",
        }
    }

    /// Is `subkind` accepted for this kind? (concept only)
    pub fn allows_subkind(self) -> bool {
        matches!(self, Self::Concept)
    }
}

/// Line author. `user` is locked; an Apprentice line is born only from an
/// accepted suggestion.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LineAuthor {
    User,
    Apprentice,
    Stat,
}

impl LineAuthor {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Apprentice => "apprentice",
            Self::Stat => "stat",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "user" => Some(Self::User),
            "apprentice" => Some(Self::Apprentice),
            "stat" => Some(Self::Stat),
            _ => None,
        }
    }

    /// The single-letter marker in the file (`a`/`s`); a user line has no marker.
    pub fn marker(self) -> Option<&'static str> {
        match self {
            Self::User => None,
            Self::Apprentice => Some("a"),
            Self::Stat => Some("s"),
        }
    }
}

/// Citation kind.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CitationSource {
    Book {
        book_id: String,
        locator: String,
        quote_hash: String,
    },
    Annotation {
        annotation_id: String,
    },
    Stat {
        day: String,
    },
    User,
}

/// A citation attached to a line. `key` is the `[^c1]` token in the file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Citation {
    pub key: String,
    pub source: CitationSource,
    /// The full locator (`locator_json` in the DB).
    pub locator_json: Option<String>,
    /// The quote text is not written to the file; only a short digest/hash is carried.
    pub quote: Option<String>,
    pub quote_hash: Option<String>,
    pub anchored_hash: Option<String>,
    pub reveals_ord: Option<i64>,
    pub verified: bool,
}

impl Citation {
    pub fn ref_marker(&self) -> String {
        format!("[^{}]", self.key)
    }

    /// Footnote definition: `[s. 42](booksmith://book/...?loc=p42&q=8c1f)`.
    pub fn footnote(&self) -> String {
        let label = match &self.source {
            CitationSource::Book { .. } => "kitap",
            CitationSource::Annotation { .. } => "notum",
            CitationSource::Stat { .. } => "istatistik",
            CitationSource::User => "kendi cümlem",
        };
        format!("[^{}]: [{}]({})", self.key, label, self.link())
    }

    fn link(&self) -> String {
        match &self.source {
            CitationSource::Book {
                book_id,
                locator,
                quote_hash,
            } => {
                let mut link = format!("booksmith://book/{book_id}?loc={locator}");
                if !quote_hash.is_empty() {
                    link.push_str("&q=");
                    link.push_str(quote_hash);
                }
                link
            }
            CitationSource::Annotation { annotation_id } => {
                format!("booksmith://note/{annotation_id}")
            }
            CitationSource::Stat { day } => format!("booksmith://stat/{day}"),
            CitationSource::User => "booksmith://user".to_owned(),
        }
    }
}

/// A page line. `line_id` comes from the file marker; for a user line it is not
/// serialized and is derived from the text when parsing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MemoryLine {
    pub line_id: String,
    pub ord: i64,
    pub author: LineAuthor,
    /// The marker digest did not match the text: the line passed to the user.
    pub user_edited: bool,
    pub text: String,
    pub citations: Vec<Citation>,
}

impl MemoryLine {
    pub fn text_hash(&self) -> String {
        format!("h{}", short_hash(&self.text))
    }

    fn marker(&self) -> Option<String> {
        let marker = self.author.marker()?;
        Some(format!(
            " <!--bs {marker} {} {}-->",
            self.line_id,
            self.text_hash()
        ))
    }

    pub fn display_text(&self) -> String {
        self.text.clone()
    }
}

/// A parsed page. `frontmatter_unknown` does not preserve unknown fields;
/// the format is a closed contract and unknown fields are ignored.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PageDocument {
    pub bs_id: String,
    pub kind: PageKind,
    pub subkind: Option<String>,
    pub title: String,
    pub aliases: Vec<String>,
    pub book_ids: Vec<String>,
    pub rev: i64,
    pub updated: String,
    /// Producer info of the latest Apprentice revision (JSON text); `None` if absent.
    pub produced_by: Option<String>,
    pub lines: Vec<MemoryLine>,
    pub file_hash: Option<String>,
}

impl PageDocument {
    pub fn new(
        bs_id: impl Into<String>,
        kind: PageKind,
        title: impl Into<String>,
        updated: impl Into<String>,
    ) -> Self {
        Self {
            bs_id: bs_id.into(),
            kind,
            subkind: None,
            title: title.into(),
            aliases: Vec::new(),
            book_ids: Vec::new(),
            rev: 1,
            updated: updated.into(),
            produced_by: None,
            lines: Vec::new(),
            file_hash: None,
        }
    }

    /// Serializes the body Markdown (front matter + lines + footnotes).
    ///
    /// `file_hash` is not written to the file mirror; the frontend only
    /// produces `${body}`.
    pub fn to_markdown(&self) -> String {
        let mut out = String::new();
        out.push_str("---\n");
        out.push_str(&format!("bs_id: {}\n", yaml_scalar(&self.bs_id)));
        out.push_str(&format!("kind: {}\n", self.kind.as_str()));
        if let Some(subkind) = &self.subkind {
            out.push_str(&format!("subkind: {}\n", yaml_scalar(subkind)));
        }
        out.push_str(&format!("title: {}\n", yaml_scalar(&self.title)));
        out.push_str(&format!("aliases: [{}]\n", yaml_list(&self.aliases)));
        out.push_str(&format!("book_ids: [{}]\n", yaml_list(&self.book_ids)));
        out.push_str(&format!("rev: {}\n", self.rev));
        out.push_str(&format!("updated: {}\n", yaml_scalar(&self.updated)));
        if let Some(produced_by) = &self.produced_by {
            out.push_str(&format!(
                "produced_by: {}\n",
                yaml_scalar(produced_by.trim())
            ));
        }
        out.push_str("---\n");
        for line in &self.lines {
            let marker = line.marker().unwrap_or_default();
            out.push_str("- ");
            out.push_str(&line.text);
            out.push_str(&marker);
            out.push('\n');
        }
        let mut footnotes = Vec::new();
        for line in &self.lines {
            for citation in &line.citations {
                footnotes.push(citation.footnote());
            }
        }
        if !footnotes.is_empty() {
            out.push('\n');
            for footnote in footnotes {
                out.push_str(&footnote);
                out.push('\n');
            }
        }
        out
    }

    /// Returns, in order, the `[[wikilink]]` targets that occur in the raw text, including
    /// citations that carry a `booksmith://` link.
    pub fn wikilinks(&self) -> Vec<WikiLink> {
        let mut links = Vec::new();
        for line in &self.lines {
            links.extend(parse_wikilinks(&line.text));
        }
        links
    }

    /// Renumbers the page lines (`ord` is 0-based).
    pub fn renumber(&mut self) {
        for (index, line) in self.lines.iter_mut().enumerate() {
            line.ord = index as i64;
        }
    }

    /// Rewrites citation keys page-wide as `c1`, `c2`... and maps the `[^...]` tokens
    /// in line texts. It is the single canonicalization point that prevents key
    /// collisions in the database.
    pub fn renumber_citations(&mut self) {
        let mut next = 1usize;
        for line in &mut self.lines {
            for citation in &mut line.citations {
                let old = citation.key.clone();
                let new = format!("c{next}");
                if old != new {
                    line.text = replace_citation_ref(&line.text, &old, &new);
                    citation.key = new;
                }
                next += 1;
            }
        }
    }

    /// Produces the canonical body for a parsed page.
    pub fn canonical_body(&self) -> String {
        let mut copy = self.clone();
        copy.renumber();
        copy.to_markdown()
    }
}

/// `[[title]]` or `[[slug|text]]`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WikiLink {
    pub target: String,
    pub label: Option<String>,
}

/// Front matter parse error; not shown to the user, it turns into the `invalid`
/// state.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ParseError {
    #[error("missing YAML frontmatter")]
    MissingFrontmatter,
    #[error("unterminated YAML frontmatter")]
    UnterminatedFrontmatter,
    #[error("missing or invalid {0} field")]
    Field(&'static str),
    #[error("unknown page kind")]
    Kind,
    #[error("page id does not match the database")]
    PageId,
    #[error("page exceeds the hard size limit")]
    TooLarge,
    #[error("line marker is malformed")]
    Marker,
    #[error("citation footnote is malformed")]
    Citation,
    #[error("malformed body line")]
    Body,
}

/// Parses Markdown. The input is untrusted file content; the size limit is applied
/// before parsing.
pub fn parse_page(markdown: &str) -> Result<PageDocument, ParseError> {
    if markdown.len() > PAGE_HARD_LIMIT {
        return Err(ParseError::TooLarge);
    }
    let normalized = markdown.replace("\r\n", "\n").replace('\r', "\n");
    let mut lines = normalized.lines();
    if lines.next() != Some("---") {
        return Err(ParseError::MissingFrontmatter);
    }
    let mut frontmatter: BTreeMap<String, String> = BTreeMap::new();
    let mut closed = false;
    for line in lines.by_ref() {
        if line.trim_end() == "---" {
            closed = true;
            break;
        }
        let Some((key, value)) = split_yaml(line) else {
            return Err(ParseError::MissingFrontmatter);
        };
        if frontmatter
            .insert(key.to_owned(), value.to_owned())
            .is_some()
        {
            return Err(ParseError::Field("duplicate"));
        }
    }
    if !closed {
        return Err(ParseError::UnterminatedFrontmatter);
    }

    let bs_id = required(&frontmatter, "bs_id")?;
    if !valid_page_id(&bs_id) {
        return Err(ParseError::Field("bs_id"));
    }
    let kind = PageKind::parse(&required(&frontmatter, "kind")?).ok_or(ParseError::Kind)?;
    let title = required(&frontmatter, "title")?;
    if title.trim().is_empty() || title.chars().count() > 300 {
        return Err(ParseError::Field("title"));
    }
    let subkind = frontmatter
        .get("subkind")
        .map(|value| unquote(value))
        .filter(|value| !value.is_empty());
    if subkind.is_some() && !kind.allows_subkind() {
        return Err(ParseError::Field("subkind"));
    }
    let aliases = frontmatter
        .get("aliases")
        .map(|value| parse_yaml_list(value))
        .unwrap_or_default();
    let book_ids = frontmatter
        .get("book_ids")
        .map(|value| parse_yaml_list(value))
        .unwrap_or_default();
    let rev = frontmatter
        .get("rev")
        .map(|value| value.trim().parse::<i64>())
        .transpose()
        .map_err(|_| ParseError::Field("rev"))?
        .unwrap_or(1);
    if rev < 1 {
        return Err(ParseError::Field("rev"));
    }
    let updated = required(&frontmatter, "updated")?;
    let produced_by = frontmatter
        .get("produced_by")
        .map(|value| unquote(value))
        .filter(|value| !value.is_empty());

    // Body: footnote definitions are collected separately; the remaining non-empty lines
    // are memory. Blank lines are ignored by the format.
    let mut body_lines: Vec<String> = Vec::new();
    let mut footnote_defs: BTreeMap<String, String> = BTreeMap::new();
    for line in lines {
        let trimmed = line.trim_end();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(stripped) = trimmed.strip_prefix("[^") {
            let Some((key, rest)) = stripped.split_once("]:") else {
                return Err(ParseError::Citation);
            };
            if key.is_empty() || key.chars().any(|c| c.is_whitespace() || c == ']') {
                return Err(ParseError::Citation);
            }
            if footnote_defs
                .insert(key.to_owned(), rest.trim().to_owned())
                .is_some()
            {
                return Err(ParseError::Citation);
            }
            continue;
        }
        body_lines.push(trimmed.to_owned());
    }

    // First split the lines from the marker; temporarily stash the citation tokens.
    struct RawLine {
        line_id: String,
        author: LineAuthor,
        user_edited: bool,
        text: String,
        refs: Vec<String>,
    }
    let mut raw_lines = Vec::new();
    for (index, raw) in body_lines.iter().enumerate() {
        let (text_without_marker, marker) = split_marker(raw)?;
        let text = text_without_marker
            .strip_prefix("- ")
            .or_else(|| text_without_marker.strip_prefix("-"))
            .unwrap_or(&text_without_marker)
            .trim_end()
            .to_owned();
        if text.is_empty() {
            return Err(ParseError::Body);
        }
        let (author, line_id, user_edited) = match marker {
            Some((marker_author, line_id, expected_hash)) => {
                let actual = format!("h{}", short_hash(&text));
                if actual.eq_ignore_ascii_case(&expected_hash) {
                    if !valid_line_id(&line_id) {
                        return Err(ParseError::Marker);
                    }
                    (marker_author, line_id, false)
                } else {
                    // The marker digest did not match: the line passed to the user (locked).
                    (
                        LineAuthor::User,
                        derive_user_line_id(&bs_id, index, &text),
                        true,
                    )
                }
            }
            None => (
                LineAuthor::User,
                derive_user_line_id(&bs_id, index, &text),
                false,
            ),
        };
        let refs = citation_refs(&text);
        raw_lines.push(RawLine {
            line_id,
            author,
            user_edited,
            text,
            refs,
        });
    }

    // Re-key citations as c1, c2... in line order.
    let mut key_map: BTreeMap<String, String> = BTreeMap::new();
    let mut next_key = 0usize;
    for raw in &raw_lines {
        for key in &raw.refs {
            if !key_map.contains_key(key) {
                next_key += 1;
                key_map.insert(key.clone(), format!("c{next_key}"));
            }
        }
    }
    for key in footnote_defs.keys() {
        if !key_map.contains_key(key) {
            // An unused footnote: not a format error, it is dropped during canonicalization.
            next_key += 1;
            key_map.insert(key.clone(), format!("c{next_key}"));
        }
    }

    let mut parsed_lines = Vec::new();
    for (index, mut raw) in raw_lines.into_iter().enumerate() {
        let mut citations = Vec::new();
        let mut seen = Vec::new();
        for old_key in &raw.refs {
            let new_key = key_map.get(old_key).cloned().ok_or(ParseError::Citation)?;
            if !seen.contains(&new_key) {
                let definition = footnote_defs.get(old_key).ok_or(ParseError::Citation)?;
                citations.push(parse_footnote(&new_key, definition)?);
                seen.push(new_key.clone());
            }
            raw.text = replace_citation_ref(&raw.text, old_key, &new_key);
        }
        parsed_lines.push(MemoryLine {
            line_id: raw.line_id,
            ord: index as i64,
            author: raw.author,
            user_edited: raw.user_edited,
            text: raw.text,
            citations,
        });
    }

    Ok(PageDocument {
        bs_id,
        kind,
        subkind,
        title,
        aliases,
        book_ids,
        rev,
        updated,
        produced_by,
        lines: parsed_lines,
        file_hash: None,
    })
}

fn required(
    frontmatter: &BTreeMap<String, String>,
    key: &'static str,
) -> Result<String, ParseError> {
    frontmatter
        .get(key)
        .map(|value| unquote(value))
        .filter(|value| !value.is_empty())
        .ok_or(ParseError::Field(key))
}

fn split_yaml(line: &str) -> Option<(&str, &str)> {
    let (key, value) = line.split_once(':')?;
    let key = key.trim();
    if key.is_empty()
        || !key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return None;
    }
    Some((key, value.trim()))
}

fn unquote(value: &str) -> String {
    let value = value.trim();
    if value.len() >= 2
        && ((value.starts_with('"') && value.ends_with('"'))
            || (value.starts_with('\'') && value.ends_with('\'')))
    {
        let inner = &value[1..value.len() - 1];
        let mut out = String::with_capacity(inner.len());
        let mut chars = inner.chars();
        while let Some(ch) = chars.next() {
            if ch == '\\' {
                match chars.next() {
                    Some('"') => out.push('"'),
                    Some('\\') => out.push('\\'),
                    Some(other) => {
                        out.push('\\');
                        out.push(other);
                    }
                    None => out.push('\\'),
                }
            } else {
                out.push(ch);
            }
        }
        out
    } else {
        value.to_owned()
    }
}

fn yaml_scalar(value: &str) -> String {
    let cleaned = value.replace(['\n', '\r'], " ");
    if cleaned.is_empty()
        || cleaned.contains([':', '#', '[', ']', '{', '}', '"', '\'', ','])
        || cleaned.starts_with(' ')
        || cleaned.ends_with(' ')
    {
        format!("\"{}\"", cleaned.replace('\\', "\\\\").replace('"', "\\\""))
    } else {
        cleaned
    }
}

fn yaml_list(values: &[String]) -> String {
    values
        .iter()
        .map(|value| yaml_scalar(value))
        .collect::<Vec<_>>()
        .join(", ")
}

fn parse_yaml_list(value: &str) -> Vec<String> {
    let value = value.trim();
    let inner = value
        .strip_prefix('[')
        .and_then(|rest| rest.strip_suffix(']'))
        .unwrap_or(value);
    inner
        .split(',')
        .map(unquote)
        .filter(|item| !item.is_empty())
        .take(64)
        .collect()
}

/// The (text, marker) pair that comes out of the splitter.
type SplitMarker = (String, Option<(LineAuthor, String, String)>);

/// Splits the `<!--bs a ln_x h...-->` marker from the text. If another
/// `<!--bs` occurs inside the text it counts as a fake marker and parsing is rejected.
fn split_marker(raw: &str) -> Result<SplitMarker, ParseError> {
    let Some(start) = raw.rfind("<!--bs ") else {
        if raw.contains("<!--bs") {
            return Err(ParseError::Marker);
        }
        return Ok((raw.to_owned(), None));
    };
    if raw.contains("<!--bs ") && raw[..start].contains("<!--bs") {
        return Err(ParseError::Marker);
    }
    let Some(end) = raw[start..].find("-->") else {
        return Err(ParseError::Marker);
    };
    let marker = &raw[start + "<!--bs ".len()..start + end];
    let after = &raw[start + end + 3..];
    if !after.trim().is_empty() {
        return Err(ParseError::Marker);
    }
    let parts: Vec<&str> = marker.split_whitespace().collect();
    if parts.len() != 3 {
        return Err(ParseError::Marker);
    }
    let author = match parts[0] {
        "a" => LineAuthor::Apprentice,
        "s" => LineAuthor::Stat,
        _ => return Err(ParseError::Marker),
    };
    if !valid_line_id(parts[1]) {
        return Err(ParseError::Marker);
    }
    if !parts[2].starts_with('h') || parts[2].len() != 17 {
        return Err(ParseError::Marker);
    }
    Ok((
        raw[..start].to_owned(),
        Some((author, parts[1].to_owned(), parts[2].to_owned())),
    ))
}

fn citation_refs(text: &str) -> Vec<String> {
    let mut refs = Vec::new();
    let bytes = text.as_bytes();
    let mut index = 0;
    while index + 3 < bytes.len() {
        if &bytes[index..index + 2] == b"[^"
            && let Some(close) = text[index + 2..].find(']')
        {
            let key = &text[index + 2..index + 2 + close];
            if !key.is_empty()
                && key
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
                && !refs.contains(&key.to_owned())
            {
                refs.push(key.to_owned());
            }
            index += 2 + close + 1;
            continue;
        }
        index += 1;
    }
    refs
}

fn replace_citation_ref(text: &str, old: &str, new: &str) -> String {
    text.replace(&format!("[^{old}]"), &format!("[^{new}]"))
}

fn parse_footnote(key: &str, definition: &str) -> Result<Citation, ParseError> {
    let start = definition
        .find("(booksmith://")
        .ok_or(ParseError::Citation)?;
    let link_start = start + 1;
    let link_end = definition[link_start..]
        .find(')')
        .map(|offset| link_start + offset)
        .ok_or(ParseError::Citation)?;
    let link = &definition[link_start..link_end];
    let rest = &link["booksmith://".len()..];
    let (path, query) = rest.split_once('?').unwrap_or((rest, ""));
    let mut params = BTreeMap::new();
    for pair in query.split('&') {
        if let Some((name, value)) = pair.split_once('=') {
            params.insert(name.to_owned(), percent_decode(value));
        }
    }
    let (source, locator_json, quote, quote_hash, anchored_hash, reveals_ord) =
        if let Some(book_id) = path.strip_prefix("book/") {
            if book_id.is_empty() {
                return Err(ParseError::Citation);
            }
            let locator = params.get("loc").cloned().unwrap_or_default();
            let q = params.get("q").cloned().unwrap_or_default();
            (
                CitationSource::Book {
                    book_id: book_id.to_owned(),
                    locator: locator.clone(),
                    quote_hash: q.clone(),
                },
                Some(format!("{{\"short\":\"{}\"}}", json_escape(&locator))),
                None,
                (!q.is_empty()).then_some(q),
                None,
                None,
            )
        } else if let Some(annotation_id) = path.strip_prefix("note/") {
            if annotation_id.is_empty() {
                return Err(ParseError::Citation);
            }
            (
                CitationSource::Annotation {
                    annotation_id: annotation_id.to_owned(),
                },
                None,
                None,
                None,
                None,
                None,
            )
        } else if let Some(day) = path.strip_prefix("stat/") {
            if day.is_empty() {
                return Err(ParseError::Citation);
            }
            (
                CitationSource::Stat {
                    day: day.to_owned(),
                },
                None,
                None,
                None,
                None,
                None,
            )
        } else if path == "user" {
            (CitationSource::User, None, None, None, None, None)
        } else {
            return Err(ParseError::Citation);
        };
    Ok(Citation {
        key: key.to_owned(),
        source,
        locator_json,
        quote,
        quote_hash,
        anchored_hash,
        reveals_ord,
        verified: true,
    })
}

/// Returns the `[[target]]` and `[[target|label]]` links in order.
pub fn parse_wikilinks(text: &str) -> Vec<WikiLink> {
    let mut out = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find("[[") {
        let after = &rest[start + 2..];
        let Some(end) = after.find("]]") else {
            break;
        };
        let inner = after[..end].trim();
        if !inner.is_empty() {
            let (target, label) = match inner.split_once('|') {
                Some((target, label)) => (target.trim(), Some(label.trim().to_owned())),
                None => (inner, None),
            };
            if !target.is_empty() && !target.contains(['\n', '\r', '[', ']']) {
                out.push(WikiLink {
                    target: target.to_owned(),
                    label: label.filter(|value| !value.is_empty()),
                });
            }
        }
        rest = &after[end + 2..];
    }
    out
}

/// Apprentice line output cleanup. Not applied to a user
/// line; only for an `apprentice`/`stat` line born from a suggestion.
pub fn validate_apprentice_line(text: &str) -> Result<(), &'static str> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err("empty");
    }
    if trimmed.chars().count() > APPRENTICE_LINE_MAX_CHARS {
        return Err("too-long");
    }
    if trimmed.contains('\n') || trimmed.contains('\r') {
        return Err("multiline");
    }
    if trimmed.starts_with("# ") || trimmed.starts_with("## ") {
        return Err("heading");
    }
    let folded = fold(trimmed);
    if folded.contains("http://")
        || folded.contains("https://")
        || trimmed.contains("![")
        || folded.contains("<!--bs")
    {
        return Err("unsafe-markup");
    }
    if has_raw_html(trimmed) {
        return Err("raw-html");
    }
    if trimmed.contains("<script") || trimmed.contains("<iframe") {
        return Err("raw-html");
    }
    Ok(())
}

fn has_raw_html(text: &str) -> bool {
    let bytes = text.as_bytes();
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'<' {
            let rest = &text[index + 1..];
            let mut chars = rest.chars();
            if let Some(first) = chars.next()
                && (first.is_ascii_alphabetic() || first == '/' || first == '!')
            {
                return true;
            }
        }
        index += 1;
    }
    false
}

/// Produces a safe file slug from a title:
/// `fold()` -> ASCII lowercase + hyphen, at most 80 characters, no Windows reserved
/// names and no trailing dot/space.
pub fn slug(title: &str) -> String {
    let folded = fold(title);
    let mut out = String::new();
    let mut dash = false;
    for ch in folded.chars() {
        if ch.is_ascii_alphanumeric() {
            if dash && !out.is_empty() {
                out.push('-');
            }
            out.push(ch);
            dash = false;
        } else {
            dash = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    let mut out = out.chars().take(SLUG_MAX_CHARS).collect::<String>();
    while out.ends_with('-') || out.ends_with('.') || out.ends_with(' ') {
        out.pop();
    }
    if out.is_empty() {
        out = "sayfa".to_owned();
    }
    if is_reserved_component(&out) || is_reserved_component(&format!("{out}.md")) {
        out.push_str("-1");
    }
    out
}

/// Is it a Windows reserved device name? (the stem before the extension; case-
/// insensitive, trailing spaces are ignored)
pub fn is_reserved_component(component: &str) -> bool {
    let stem = component
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end_matches(' ');
    const RESERVED: &[&str] = &[
        "CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$", "COM1", "COM2", "COM3", "COM4", "COM5",
        "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7",
        "LPT8", "LPT9",
    ];
    RESERVED.iter().any(|name| name.eq_ignore_ascii_case(stem))
}

/// Is `rel_path` safe? Absolute paths, drives, `..`, backslashes, hidden segments,
/// reserved names and extensions other than `.md` are rejected.
pub fn validate_rel_path(rel_path: &str) -> Result<(), &'static str> {
    if rel_path.is_empty() || rel_path.len() > 240 {
        return Err("length");
    }
    if rel_path.starts_with('/')
        || rel_path.starts_with('\\')
        || rel_path.contains(':')
        || rel_path.contains('\\')
        || rel_path.contains('\0')
    {
        return Err("absolute");
    }
    let mut parts = rel_path.split('/');
    let mut count = 0;
    for part in parts.by_ref() {
        count += 1;
        if part.is_empty() || part == "." || part == ".." {
            return Err("traversal");
        }
        if part.starts_with('.') {
            return Err("hidden");
        }
        if part.ends_with('.') || part.ends_with(' ') {
            return Err("trailing");
        }
        if is_reserved_component(part) {
            return Err("reserved");
        }
        if part.chars().count() > 80 {
            return Err("length");
        }
    }
    if count > 4 {
        return Err("depth");
    }
    if !rel_path.ends_with(".md") {
        return Err("extension");
    }
    Ok(())
}

/// Default relative path from the kind (slug file name).
pub fn default_rel_path(kind: PageKind, slug: &str) -> String {
    match kind {
        PageKind::Profile => "profil.md".to_owned(),
        other => format!("{}/{slug}.md", other.directory()),
    }
}

/// Persistent page id format: `mp_` + 8..64 safe characters.
pub fn valid_page_id(id: &str) -> bool {
    let Some(rest) = id.strip_prefix("mp_") else {
        return false;
    };
    (8..=64).contains(&rest.len())
        && rest
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Line marker id: `ln_`/`ul_` + safe characters.
pub fn valid_line_id(id: &str) -> bool {
    let ok_prefix = id.starts_with("ln_") || id.starts_with("ul_") || id.starts_with("st_");
    ok_prefix
        && id.len() <= 48
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// Short content digest (16 hex).
pub fn short_hash(text: &str) -> String {
    sha256_hex(text.as_bytes())[..16].to_owned()
}

/// Full SHA-256 (lowercase hex); here to avoid adding a new dependency.
pub fn sha256_hex(bytes: &[u8]) -> String {
    let digest = sha256(bytes);
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// SHA-256 state machine (FIPS 180-4). Only as much as this crate needs.
fn sha256(bytes: &[u8]) -> [u8; 32] {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let bit_len = (bytes.len() as u64).wrapping_mul(8);
    let mut data = bytes.to_vec();
    data.push(0x80);
    while data.len() % 64 != 56 {
        data.push(0);
    }
    data.extend_from_slice(&bit_len.to_be_bytes());
    for chunk in data.as_chunks::<64>().0 {
        let mut w = [0u32; 64];
        for (index, word) in chunk.as_chunks::<4>().0.iter().enumerate() {
            w[index] = u32::from_be_bytes([word[0], word[1], word[2], word[3]]);
        }
        for index in 16..64 {
            let s0 = w[index - 15].rotate_right(7)
                ^ w[index - 15].rotate_right(18)
                ^ (w[index - 15] >> 3);
            let s1 = w[index - 2].rotate_right(17)
                ^ w[index - 2].rotate_right(19)
                ^ (w[index - 2] >> 10);
            w[index] = w[index - 16]
                .wrapping_add(s0)
                .wrapping_add(w[index - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for index in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[index])
                .wrapping_add(w[index]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        let values = [a, b, c, d, e, f, g, hh];
        for (slot, value) in h.iter_mut().zip(values) {
            *slot = slot.wrapping_add(value);
        }
    }
    let mut out = [0u8; 32];
    for (index, value) in h.iter().enumerate() {
        out[index * 4..index * 4 + 4].copy_from_slice(&value.to_be_bytes());
    }
    out
}

fn derive_user_line_id(page_id: &str, ord: usize, text: &str) -> String {
    format!(
        "ul_{}",
        &sha256_hex(format!("{page_id}\0{ord}\0{text}").as_bytes())[..16]
    )
}

fn json_escape(value: &str) -> String {
    value.replace('\\', "\\\\").replace('"', "\\\"")
}

fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[index + 1..index + 3]).ok();
            if let Some(byte) = hex.and_then(|hex| u8::from_str_radix(hex, 16).ok()) {
                out.push(byte);
                index += 3;
                continue;
            }
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Sync state of `mem_pages` for the DB and file mirror.
pub const SYNC_STATES: [&str; 6] = [
    "in_sync",
    "db_ahead",
    "file_ahead",
    "conflict",
    "invalid",
    "file_missing",
];

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> PageDocument {
        let mut page = PageDocument::new(
            "mp_0123456789abcdef",
            PageKind::Concept,
            "Ahab",
            "2026-11-11T14:02:00+03:00",
        );
        page.aliases = vec!["Kaptan Ahab".to_owned()];
        page.book_ids = vec!["bk_8f2a".to_owned()];
        page.rev = 7;
        page.produced_by = Some("{\"profile\":\"test\"}".to_owned());
        let mut line = MemoryLine {
            line_id: "ln_7f3a".to_owned(),
            ord: 0,
            author: LineAuthor::Apprentice,
            user_edited: false,
            text: "Takıntılı kaptan; [[Beyaz Balina]] peşindedir.[^c1]".to_owned(),
            citations: vec![Citation {
                key: "c1".to_owned(),
                source: CitationSource::Book {
                    book_id: "bk_8f2a".to_owned(),
                    locator: "p42".to_owned(),
                    quote_hash: "8c1f".to_owned(),
                },
                locator_json: Some("{\"short\":\"p42\"}".to_owned()),
                quote: None,
                quote_hash: Some("8c1f".to_owned()),
                anchored_hash: None,
                reveals_ord: Some(42),
                verified: true,
            }],
        };
        line.ord = 0;
        page.lines.push(line);
        page.lines.push(MemoryLine {
            line_id: "ul_0123456789abcdef".to_owned(),
            ord: 1,
            author: LineAuthor::User,
            user_edited: false,
            text: "Bunu \"intikam\" diye okuyorum.".to_owned(),
            citations: Vec::new(),
        });
        page
    }

    #[test]
    fn sha256_known_vectors() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn parse_serialize_round_trip_is_stable() {
        let page = sample();
        let markdown = page.to_markdown();
        let parsed = parse_page(&markdown).expect("parse");
        // A user line stays unmarked in serialization; the id derived
        // during parsing is not written to the file.
        assert_eq!(parsed.kind, page.kind);
        assert_eq!(parsed.title, page.title);
        assert_eq!(parsed.lines.len(), 2);
        assert_eq!(parsed.lines[0].author, LineAuthor::Apprentice);
        assert_eq!(parsed.lines[1].author, LineAuthor::User);
        assert_eq!(parsed.lines[0].citations.len(), 1);
        assert_eq!(parsed.to_markdown(), markdown, "canonical round-trip");
        assert_eq!(parse_page(&parsed.to_markdown()).expect("reparse"), parsed);
    }

    #[test]
    fn marker_hash_mismatch_demotes_to_locked_user_line() {
        let page = sample();
        let mut markdown = page.to_markdown();
        markdown = markdown.replace("peşindedir.", "değiştirildi.");
        let parsed = parse_page(&markdown).expect("parse edited");
        assert_eq!(parsed.lines[0].author, LineAuthor::User);
        assert!(parsed.lines[0].user_edited);
    }

    #[test]
    fn fake_or_malformed_marker_is_rejected() {
        let page = sample();
        let mut markdown = page.to_markdown();
        markdown = markdown.replace(&page.lines[0].text_hash(), "hdeadbeefdeadbeef");
        // The marker digest does not match: the line passes to the user, the marker text
        // is dropped from the body; a raw `<!--bs` does not remain in user text.
        let parsed = parse_page(&markdown).expect("mismatched marker demotes");
        assert_eq!(parsed.lines[0].author, LineAuthor::User);
        assert!(!parsed.to_markdown().contains("<!--bs a ln_7f3a"));
        assert!(parse_page("---\nbs_id: mp_12345678\nkind: concept\ntitle: x\nupdated: t\n---\n- a <!--bs a ln_x hzzz-->\n").is_err());
    }

    #[test]
    fn frontmatter_is_required_and_unknown_kind_rejected() {
        assert!(matches!(
            parse_page("no frontmatter"),
            Err(ParseError::MissingFrontmatter)
        ));
        let bad = "---\nbs_id: mp_12345678\nkind: spells\ntitle: x\nupdated: t\n---\n";
        assert!(matches!(parse_page(bad), Err(ParseError::Kind)));
        let no_id = "---\nkind: concept\ntitle: x\nupdated: t\n---\n";
        assert!(matches!(parse_page(no_id), Err(ParseError::Field("bs_id"))));
    }

    #[test]
    fn apprentice_output_cleaning() {
        assert!(validate_apprentice_line("Adil bir cümle.").is_ok());
        for bad in [
            "",
            "# Başlık",
            "![](https://x/y.png)",
            "http://example.com",
            "<b>x</b>",
            "<!--bs a ln_x hdeadbeefdeadbeef-->",
            &"x".repeat(601),
        ] {
            assert!(
                validate_apprentice_line(bad).is_err(),
                "{bad:?} must be rejected"
            );
        }
    }

    #[test]
    fn slug_is_ascii_safe_and_reserved_guard() {
        assert_eq!(slug("Kâğıt Üzerine Işık"), "kagit-uzerine-isik");
        assert_eq!(slug("CON"), "con-1");
        assert_eq!(slug("..."), "sayfa");
        assert!(slug(&"x".repeat(200)).len() <= SLUG_MAX_CHARS);
        assert_eq!(slug("A/B\\C"), "a-b-c");
    }

    #[test]
    fn rel_path_rejects_traversal_reserved_and_wrong_extension() {
        for bad in [
            "../x.md",
            "kavramlar/../../x.md",
            "C:/x.md",
            "kavramlar\\x.md",
            "/x.md",
            "kavramlar/CON.md",
            "kavramlar/x.txt",
            "kavramlar/.gizli.md",
        ] {
            assert!(validate_rel_path(bad).is_err(), "{bad:?}");
        }
        for good in ["kavramlar/ahab.md", "profil.md", "gunluk/2026-11.md"] {
            assert!(validate_rel_path(good).is_ok(), "{good:?}");
        }
        assert_eq!(
            default_rel_path(PageKind::Concept, "ahab"),
            "kavramlar/ahab.md"
        );
    }

    #[test]
    fn wikilinks_parse_both_forms() {
        let links = parse_wikilinks("[[Ahab]] ve [[beyaz-balina|Beyaz Balina]]");
        assert_eq!(links.len(), 2);
        assert_eq!(links[0].target, "Ahab");
        assert_eq!(links[1].target, "beyaz-balina");
        assert_eq!(links[1].label.as_deref(), Some("Beyaz Balina"));
    }

    #[test]
    fn page_over_hard_limit_rejected() {
        let huge = "x".repeat(PAGE_HARD_LIMIT + 1);
        assert!(matches!(parse_page(&huge), Err(ParseError::TooLarge)));
    }

    #[test]
    fn relative_paths_stay_within_the_supported_tree() {
        let page = "---\nbs_id: mp_0123456789abcdef\nkind: journal\ntitle: Günlük\nupdated: 2026-11-11T00:00:00Z\n---\n- satır\n";
        let parsed = parse_page(page).expect("parse");
        assert_eq!(
            default_rel_path(parsed.kind, &slug(&parsed.title)),
            "gunluk/gunluk.md"
        );
    }
}
