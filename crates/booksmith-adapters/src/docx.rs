//! DOCX (Word) `BookSource`: document -> safe Markdown -> text engine.
//!
//! The Rust side parses the DOCX **once** and converts it to a Markdown subset; pagination,
//! highlights, notes, search and progress go through the same `text` contract as TXT/MD
//! (`crate::text::TextSource`). Rendering is in TS (`src/readers/text`); there is no raw HTML.
//!
//! Supported: headings (`Heading N`, `Title`, outline level), paragraphs,
//! bold/italic, bulleted/numbered lists, tables (each row is read as an `a | b | c` line),
//! quote styles, footnotes/endnotes (`[n]` in the body, "---" and `[n] text` at the end),
//! the text of accepted insertions in tracked changes.
//!
//! **Skipped (not silently):** images are marked with `[image: alt]` (the file
//! is not opened, no bytes are decoded as an image); text boxes, floating objects, equation
//! layout, page/column layout, headers/footers and comments are not reproduced.
//!
//! Security (DOCX is untrusted input; all of this is tested):
//! - Nothing is extracted to disk; only a few XML parts, known by name, are read in memory.
//! - `TargetMode="External"` relationships are never resolved; links reduce to the visible text
//!   (the address is not shown). Macros (`vbaProject.bin`), OLE (`embeddings/*`), `altChunk`
//!   and field codes (`INCLUDETEXT`, `HYPERLINK`...) are not read/executed/updated.
//! - Limits: file <= 64 MiB, a single XML part <= 32 MiB (a ratio above 250:1 is rejected),
//!   declared unpacked total <= 200 MiB, <= 10,000 entries; no XML DTD/entity expansion.
//!   Generated Markdown <= 32 MiB (`text-too-large`).
//! - Bidi and invisible control characters are stripped.
//! - A password-protected DOCX (OLE2 `EncryptedPackage`) yields `encrypted-document`.

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufReader, Read};
use std::path::Path;

use crate::AdapterError;
use crate::text::{MAX_TEXT_BYTES, TARGET_PAGE_CHARS, split_long_paragraph};
use crate::xml::{XmlElement, XmlNode, parse_strict};
use crate::zip::{MAX_ENTRIES, ZipIndex};

/// Largest DOCX file read (including images).
pub const MAX_DOCX_BYTES: u64 = 64 * 1024 * 1024;
/// Unpacked upper bound of a single XML part (document body, styles, footnotes).
pub const MAX_PART_BYTES: u64 = 32 * 1024 * 1024;
/// Upper bound on the total of the unpacked sizes declared in the central directory (zip bomb).
pub const MAX_UNPACKED_TOTAL: u64 = 200 * 1024 * 1024;
/// Maximum footnote count (against recursive inflation).
const MAX_NOTES: usize = 5_000;
/// Title/metadata field limit (characters).
const MAX_TITLE_CHARS: usize = 300;
/// Image alt text limit (characters).
const MAX_ALT_CHARS: usize = 120;

const OLE_SIGNATURE: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];

/// Parsed document: pages (Markdown), metadata and the skipped-image count.
#[derive(Debug)]
pub struct DocxDocument {
    /// Deterministic pages (each a Markdown subset).
    pub pages: Vec<String>,
    /// `docProps/core.xml` title (`None` if absent); the text engine prefers the H1.
    pub core_title: Option<String>,
    /// Number of images marked with the `[image]` marker.
    pub images: usize,
    /// Default font name of the document: applied in TS as a local system font, no download.
    /// `None` if unsafe or not found.
    pub font_name: Option<String>,
}

/// Reads the DOCX file and converts it to Markdown pages.
pub fn read_docx(path: &Path) -> Result<DocxDocument, AdapterError> {
    let metadata = std::fs::metadata(path)?;
    if metadata.len() > MAX_DOCX_BYTES {
        return Err(AdapterError::LimitExceeded("document too large"));
    }
    let mut file = File::open(path)?;
    let mut signature = [0u8; 8];
    let read = read_up_to(&mut file, &mut signature)?;
    if read >= 8 && signature == OLE_SIGNATURE {
        // A password-protected file comes in an OOXML OLE2 container; an old `.doc` carries the same signature.
        return Err(if contains_encrypted_package(path)? {
            AdapterError::EncryptedDocument
        } else {
            AdapterError::InvalidDocument
        });
    }
    if read < 4 || &signature[..2] != b"PK" {
        return Err(AdapterError::InvalidDocument);
    }

    let mut reader = BufReader::new(File::open(path)?);
    let index = ZipIndex::read(&mut reader).map_err(zip_to_document_error)?;
    if index.entries().len() > MAX_ENTRIES {
        return Err(AdapterError::LimitExceeded("too many entries"));
    }
    let declared: u64 = index.entries().iter().map(|entry| entry.size).sum();
    if declared > MAX_UNPACKED_TOTAL {
        return Err(AdapterError::LimitExceeded("unpacked size"));
    }

    // Name (ASCII lowercase) -> index. Unsafe names (`..`, absolute, drive) are never mapped.
    let mut names: HashMap<String, usize> = HashMap::new();
    for (position, entry) in index.entries().iter().enumerate() {
        if entry.is_dir() {
            continue;
        }
        if let Some(normalized) = normalize_part_name(&entry.name) {
            names
                .entry(normalized.to_ascii_lowercase())
                .or_insert(position);
        }
    }
    let mut read_part = |name: &str| -> Result<Option<XmlElement>, AdapterError> {
        let Some(position) = names.get(&name.to_ascii_lowercase()).copied() else {
            return Ok(None);
        };
        let bytes = index
            .read_entry(&mut reader, position, MAX_PART_BYTES)
            .map_err(zip_to_document_error)?;
        parse_strict(&bytes)
            .map(Some)
            .ok_or(AdapterError::InvalidDocument)
    };

    let main_part = match read_part("_rels/.rels")? {
        Some(rels) => main_document_target(&rels),
        None => None,
    }
    .unwrap_or_else(|| "word/document.xml".to_owned());
    let document = read_part(&main_part)?.ok_or(AdapterError::InvalidDocument)?;
    let directory = main_part
        .rsplit_once('/')
        .map_or(String::new(), |(dir, _)| format!("{dir}/"));
    let styles_part = read_part(&format!("{directory}styles.xml"))?;
    // For theme font references (`asciiTheme`); an unreadable theme does not break the document (only the font name is lost).
    let theme_part = read_part(&format!("{directory}theme/theme1.xml"))
        .ok()
        .flatten();
    let font_name = default_font_name(styles_part.as_ref(), theme_part.as_ref());
    let styles = Styles::from_part(styles_part.as_ref());
    let numbering = Numbering::from_part(read_part(&format!("{directory}numbering.xml"))?.as_ref());
    let footnotes = notes_by_id(read_part(&format!("{directory}footnotes.xml"))?.as_ref());
    let endnotes = notes_by_id(read_part(&format!("{directory}endnotes.xml"))?.as_ref());
    let core_title = read_part("docProps/core.xml")?
        .as_ref()
        .and_then(|core| core.find("title"))
        .map(XmlElement::text_content)
        .and_then(|title| clean_title(&title));

    let mut ctx = Context {
        styles,
        numbering,
        note_refs: Vec::new(),
        images: 0,
        in_note: false,
        in_cell: false,
        produced: 0,
    };
    let body = document.find("body").ok_or(AdapterError::InvalidDocument)?;
    let mut blocks: Vec<Block> = Vec::new();
    walk_blocks(&mut ctx, body, &mut blocks)?;

    // Footnotes: numbered in body order; their text comes from the footnote part.
    let refs = std::mem::take(&mut ctx.note_refs);
    if !refs.is_empty() {
        ctx.in_note = true;
        let mut notes: Vec<Block> = Vec::new();
        for (number, (is_endnote, id)) in refs.iter().enumerate() {
            let source = if *is_endnote { &endnotes } else { &footnotes };
            let Some(note) = source.get(id) else { continue };
            let mut text = String::new();
            for paragraph in note.child_elements("p") {
                let line = inline_text(&mut ctx, paragraph, Mode::Plain)?;
                if !line.is_empty() {
                    if !text.is_empty() {
                        text.push(' ');
                    }
                    text.push_str(&line);
                }
            }
            if text.is_empty() {
                continue;
            }
            notes.push(Block::Para(format!("\\[{}\\] {text}", number + 1)));
        }
        if !notes.is_empty() {
            blocks.push(Block::Rule);
            blocks.extend(notes);
        }
    }

    let units = blocks_to_units(&blocks);
    if units.is_empty() {
        return Err(AdapterError::EmptyText);
    }
    Ok(DocxDocument {
        pages: paginate_units(units),
        core_title,
        images: ctx.images,
        font_name,
    })
}

fn zip_to_document_error(error: AdapterError) -> AdapterError {
    match error {
        AdapterError::InvalidArchive(_) => AdapterError::InvalidDocument,
        other => other,
    }
}

fn read_up_to(file: &mut File, buffer: &mut [u8]) -> Result<usize, AdapterError> {
    let mut total = 0;
    while total < buffer.len() {
        let count = file.read(&mut buffer[total..])?;
        if count == 0 {
            break;
        }
        total += count;
    }
    Ok(total)
}

/// Is there an `EncryptedPackage` stream in the OLE2 container? Directory names are UTF-16LE; the file
/// is scanned chunk by chunk (limit: `MAX_DOCX_BYTES`, checked by the caller).
fn contains_encrypted_package(path: &Path) -> Result<bool, AdapterError> {
    let needle: Vec<u8> = "EncryptedPackage"
        .encode_utf16()
        .flat_map(u16::to_le_bytes)
        .collect();
    let mut file = File::open(path)?;
    let mut carry: Vec<u8> = Vec::new();
    let mut chunk = vec![0u8; 256 * 1024];
    loop {
        let count = file.read(&mut chunk)?;
        if count == 0 {
            return Ok(false);
        }
        carry.extend_from_slice(&chunk[..count]);
        if carry.windows(needle.len()).any(|window| window == needle) {
            return Ok(true);
        }
        let keep = needle.len() - 1;
        if carry.len() > keep {
            carry.drain(..carry.len() - keep);
        }
    }
}

/// OPC part name -> safe `/`-separated path; `None` if unsafe. Like the CBZ rule it rejects `..`,
/// absolute paths, drive letters and control characters; but it accepts legitimate OPC names
/// that start with a dot such as `_rels/.rels`.
fn normalize_part_name(name: &str) -> Option<String> {
    if name.is_empty() || name.chars().any(char::is_control) {
        return None;
    }
    let unified = name.replace('\\', "/");
    let bytes = unified.as_bytes();
    if unified.starts_with('/')
        || (bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':')
    {
        return None;
    }
    let mut parts: Vec<&str> = Vec::new();
    for part in unified.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            return None;
        }
        parts.push(part);
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

/// Target (non-external) of the `officeDocument` relationship in `_rels/.rels`.
fn main_document_target(rels: &XmlElement) -> Option<String> {
    rels.descendants("Relationship")
        .into_iter()
        .find_map(|rel| {
            let kind = rel.attr("Type")?;
            if !kind.ends_with("/officeDocument") || rel.attr("TargetMode") == Some("External") {
                return None;
            }
            let target = rel.attr("Target")?.trim_start_matches('/');
            normalize_part_name(target)
        })
}

// ------------------------------------------------------------------ styles and numbering

#[derive(Debug, Default, Clone)]
struct Style {
    name: String,
    based_on: Option<String>,
    bold: Option<bool>,
    italic: Option<bool>,
    outline: Option<u8>,
    num: Option<(String, u8)>,
}

#[derive(Debug, Default)]
struct Styles {
    by_id: HashMap<String, Style>,
}

/// A toggle property such as `w:b`/`w:i`; `val="0|false|off"` turns it off.
fn toggle(properties: &XmlElement, name: &str) -> Option<bool> {
    let element = properties.child(name)?;
    Some(!matches!(
        element.attr("val").map(str::to_ascii_lowercase).as_deref(),
        Some("0" | "false" | "off" | "none")
    ))
}

fn num_pr(properties: &XmlElement) -> Option<(String, u8)> {
    let num = properties.child("numPr")?;
    let id = num.child("numId")?.attr("val")?.to_owned();
    let level = num
        .child("ilvl")
        .and_then(|ilvl| ilvl.attr("val"))
        .and_then(|value| value.parse::<u8>().ok())
        .unwrap_or(0)
        .min(8);
    Some((id, level))
}

impl Styles {
    fn from_part(part: Option<&XmlElement>) -> Self {
        let mut by_id = HashMap::new();
        let Some(root) = part else {
            return Self { by_id };
        };
        for style in root.child_elements("style") {
            let Some(id) = style.attr("styleId") else {
                continue;
            };
            let mut parsed = Style {
                name: style
                    .child("name")
                    .and_then(|name| name.attr("val"))
                    .unwrap_or_default()
                    .to_ascii_lowercase(),
                based_on: style
                    .child("basedOn")
                    .and_then(|based| based.attr("val"))
                    .map(str::to_owned),
                ..Style::default()
            };
            if let Some(paragraph) = style.child("pPr") {
                parsed.outline = paragraph
                    .child("outlineLvl")
                    .and_then(|level| level.attr("val"))
                    .and_then(|value| value.parse::<u8>().ok());
                parsed.num = num_pr(paragraph);
            }
            if let Some(run) = style.child("rPr") {
                parsed.bold = toggle(run, "b");
                parsed.italic = toggle(run, "i");
            }
            by_id.insert(id.to_owned(), parsed);
        }
        Self { by_id }
    }

    /// Style chain (itself first; at most 8 links, loop-guarded).
    fn chain(&self, id: &str) -> Vec<&Style> {
        let mut out = Vec::new();
        let mut current = self.by_id.get(id);
        while let Some(style) = current {
            if out.len() >= 8 {
                break;
            }
            out.push(style);
            current = style
                .based_on
                .as_deref()
                .and_then(|parent| self.by_id.get(parent));
        }
        out
    }

    /// Heading level (1..=6): style name `heading N`/`title`, or the outline level.
    fn heading_level(&self, id: &str) -> Option<u8> {
        let chain = self.chain(id);
        if chain.is_empty() {
            return heading_from_id(id);
        }
        for style in chain {
            if let Some(level) = heading_from_name(&style.name) {
                return Some(level);
            }
            if let Some(outline) = style.outline.filter(|level| *level < 9) {
                return Some(outline.saturating_add(1).min(6));
            }
        }
        None
    }

    fn is_quote(&self, id: &str) -> bool {
        self.chain(id).iter().any(|style| {
            matches!(
                style.name.as_str(),
                "quote" | "intense quote" | "block text" | "block quotation"
            )
        })
    }

    fn list(&self, id: &str) -> Option<(String, u8)> {
        self.chain(id).iter().find_map(|style| style.num.clone())
    }

    fn list_name_is_ordered(&self, id: &str) -> bool {
        self.chain(id)
            .iter()
            .any(|style| style.name.starts_with("list number"))
    }

    fn format(&self, id: &str) -> (Option<bool>, Option<bool>) {
        let mut bold = None;
        let mut italic = None;
        for style in self.chain(id).into_iter().rev() {
            bold = style.bold.or(bold);
            italic = style.italic.or(italic);
        }
        (bold, italic)
    }
}

fn heading_from_name(name: &str) -> Option<u8> {
    if name == "title" {
        return Some(1);
    }
    let digits = name.strip_prefix("heading ")?;
    let level: u8 = digits.trim().parse().ok()?;
    (1..=9).contains(&level).then_some(level.min(6))
}

/// Heuristic from the id such as `Heading1` when there is no `styles.xml`.
fn heading_from_id(id: &str) -> Option<u8> {
    let lower = id.to_ascii_lowercase();
    let digits = lower.strip_prefix("heading")?.trim();
    let level: u8 = digits.parse().ok()?;
    (1..=9).contains(&level).then_some(level.min(6))
}

#[derive(Debug, Default)]
struct Numbering {
    /// numId -> abstractNumId.
    nums: HashMap<String, String>,
    /// abstractNumId -> (ilvl -> is it ordered).
    levels: HashMap<String, HashMap<u8, bool>>,
}

impl Numbering {
    fn from_part(part: Option<&XmlElement>) -> Self {
        let mut out = Self::default();
        let Some(root) = part else {
            return out;
        };
        for abstract_num in root.child_elements("abstractNum") {
            let Some(id) = abstract_num.attr("abstractNumId") else {
                continue;
            };
            let mut levels = HashMap::new();
            for level in abstract_num.child_elements("lvl") {
                let index = level
                    .attr("ilvl")
                    .and_then(|value| value.parse::<u8>().ok())
                    .unwrap_or(0);
                let ordered = level
                    .child("numFmt")
                    .and_then(|format| format.attr("val"))
                    .is_some_and(|value| !matches!(value, "bullet" | "none"));
                levels.insert(index, ordered);
            }
            out.levels.insert(id.to_owned(), levels);
        }
        for num in root.child_elements("num") {
            let (Some(id), Some(abstract_id)) = (
                num.attr("numId"),
                num.child("abstractNumId").and_then(|a| a.attr("val")),
            ) else {
                continue;
            };
            out.nums.insert(id.to_owned(), abstract_id.to_owned());
        }
        out
    }

    /// `Some(is it ordered)`; `None` if `numId` is 0 or unknown.
    fn ordered(&self, num_id: &str, level: u8) -> Option<bool> {
        if num_id == "0" {
            return None;
        }
        let abstract_id = self.nums.get(num_id)?;
        self.levels.get(abstract_id)?.get(&level).copied()
    }

    fn knows(&self, num_id: &str) -> bool {
        num_id != "0" && self.nums.contains_key(num_id)
    }
}

/// Footnote/endnote part: `id` -> item (separators and continuation notes are skipped).
fn notes_by_id(part: Option<&XmlElement>) -> HashMap<String, XmlElement> {
    let mut out = HashMap::new();
    let Some(root) = part else {
        return out;
    };
    for note in root.children.iter().filter_map(|node| match node {
        XmlNode::Element(element) if matches!(element.local_name(), "footnote" | "endnote") => {
            Some(element)
        }
        _ => None,
    }) {
        if matches!(
            note.attr("type"),
            Some("separator" | "continuationSeparator" | "continuationNotice")
        ) {
            continue;
        }
        if let Some(id) = note.attr("id") {
            if out.len() >= MAX_NOTES {
                break;
            }
            out.insert(id.to_owned(), note.clone());
        }
    }
    out
}

// ------------------------------------------------------------------ body -> blocks

#[derive(Debug)]
enum Block {
    Heading(u8, String),
    Item {
        ordered: bool,
        level: u8,
        text: String,
    },
    Quote(String),
    Para(String),
    Table(Vec<String>),
    Rule,
}

struct Context {
    styles: Styles,
    numbering: Numbering,
    note_refs: Vec<(bool, String)>,
    images: usize,
    in_note: bool,
    /// Inside a table cell (line-start escaping is done at the line level).
    in_cell: bool,
    /// Bytes of text produced so far (limit check).
    produced: u64,
}

impl Context {
    fn account(&mut self, text: &str) -> Result<(), AdapterError> {
        self.produced += text.len() as u64;
        if self.produced > MAX_TEXT_BYTES {
            return Err(AdapterError::TextTooLarge);
        }
        Ok(())
    }
}

/// Block-level children: paragraph, table, content control (`sdt`).
fn walk_blocks(
    ctx: &mut Context,
    parent: &XmlElement,
    out: &mut Vec<Block>,
) -> Result<(), AdapterError> {
    for node in &parent.children {
        let XmlNode::Element(child) = node else {
            continue;
        };
        match child.local_name() {
            "p" => {
                if let Some(block) = paragraph_block(ctx, child)? {
                    out.push(block);
                }
            }
            "tbl" => {
                let rows = table_rows(ctx, child)?;
                if !rows.is_empty() {
                    out.push(Block::Table(rows));
                }
            }
            "sdt" => {
                if let Some(content) = child.child("sdtContent") {
                    walk_blocks(ctx, content, out)?;
                }
            }
            // `altChunk` (external content), `sectPr`, bookmarks...: ignored, never resolved.
            _ => {}
        }
    }
    Ok(())
}

fn paragraph_block(
    ctx: &mut Context,
    paragraph: &XmlElement,
) -> Result<Option<Block>, AdapterError> {
    let properties = paragraph.child("pPr");
    let style_id = properties
        .and_then(|props| props.child("pStyle"))
        .and_then(|style| style.attr("val"))
        .unwrap_or_default()
        .to_owned();

    // Heading: style name or a direct outline level.
    let direct_outline = properties
        .and_then(|props| props.child("outlineLvl"))
        .and_then(|level| level.attr("val"))
        .and_then(|value| value.parse::<u8>().ok())
        .filter(|level| *level < 9);
    let heading = direct_outline
        .map(|level| level.saturating_add(1).min(6))
        .or_else(|| ctx.styles.heading_level(&style_id));
    if let Some(level) = heading {
        let text = inline_text(ctx, paragraph, Mode::Heading)?;
        return Ok((!text.is_empty()).then_some(Block::Heading(level, text)));
    }

    // List: direct numPr, otherwise the style's numPr.
    let list = properties
        .and_then(num_pr)
        .or_else(|| ctx.styles.list(&style_id));
    if let Some((num_id, level)) = list.filter(|(id, _)| id != "0") {
        let ordered = ctx.numbering.ordered(&num_id, level).unwrap_or_else(|| {
            !ctx.numbering.knows(&num_id) && ctx.styles.list_name_is_ordered(&style_id)
        });
        let text = inline_text(ctx, paragraph, Mode::Item)?;
        return Ok((!text.is_empty()).then_some(Block::Item {
            ordered,
            level,
            text,
        }));
    }

    let quote = ctx.styles.is_quote(&style_id);
    let text = inline_text(ctx, paragraph, Mode::Paragraph)?;
    if text.is_empty() {
        return Ok(None);
    }
    Ok(Some(if quote {
        Block::Quote(text)
    } else {
        Block::Para(text)
    }))
}

/// Table -> rows (`cell | cell`); nested tables flatten into the cell text.
fn table_rows(ctx: &mut Context, table: &XmlElement) -> Result<Vec<String>, AdapterError> {
    let mut rows = Vec::new();
    for row in table.child_elements("tr") {
        let mut cells: Vec<String> = Vec::new();
        for cell in row.child_elements("tc") {
            let mut parts: Vec<String> = Vec::new();
            let mut nested: Vec<Block> = Vec::new();
            let was_in_cell = std::mem::replace(&mut ctx.in_cell, true);
            let walked = walk_blocks(ctx, cell, &mut nested);
            ctx.in_cell = was_in_cell;
            walked?;
            for block in nested {
                match block {
                    Block::Heading(_, text)
                    | Block::Item { text, .. }
                    | Block::Quote(text)
                    | Block::Para(text) => parts.push(text.replace('\n', " ")),
                    Block::Table(inner) => parts.push(inner.join(" / ")),
                    Block::Rule => {}
                }
            }
            cells.push(parts.join(" "));
        }
        if cells.iter().all(String::is_empty) {
            continue;
        }
        let mut row_text = cells.join(" | ");
        // The first cell of the row is a line start: it must not be read as a Markdown marker.
        if row_text.chars().next().is_some_and(|ch| {
            matches!(ch, '#' | '>' | '-' | '+' | '~' | '=') || ch.is_ascii_digit()
        }) {
            row_text.insert(0, '\\');
        }
        rows.push(row_text);
    }
    Ok(rows)
}

// ------------------------------------------------------------------ inline

#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode {
    /// Body paragraph: bold/italic marks, `\n` is preserved.
    Paragraph,
    /// List item: with formatting marks, a single line.
    Item,
    /// Heading: no formatting marks, a single line.
    Heading,
    /// Footnote text: no formatting marks, a single line.
    Plain,
}

#[derive(Clone, Copy, PartialEq, Eq, Default)]
struct Format {
    bold: bool,
    italic: bool,
}

struct Segment {
    text: String,
    format: Format,
    /// `true`: the text is already Markdown (the image marker); it is not escaped or merged.
    raw: bool,
}

fn inline_text(
    ctx: &mut Context,
    paragraph: &XmlElement,
    mode: Mode,
) -> Result<String, AdapterError> {
    let mut base = Format::default();
    if let Some(style) = paragraph
        .child("pPr")
        .and_then(|props| props.child("pStyle"))
        .and_then(|style| style.attr("val"))
    {
        let (bold, italic) = ctx.styles.format(style);
        base.bold = bold.unwrap_or(false);
        base.italic = italic.unwrap_or(false);
    }
    let mut segments: Vec<Segment> = Vec::new();
    collect_inline(ctx, paragraph, base, &mut segments, 0);

    let marked = matches!(mode, Mode::Paragraph | Mode::Item);
    let single_line = mode != Mode::Paragraph;
    let mut out = String::new();
    // Line-start escaping is needed only in a body paragraph: after a heading/list marker
    // or inside a cell the text is not at line start.
    let mut line_start = mode == Mode::Paragraph && !ctx.in_cell;
    let mut merged: Vec<Segment> = Vec::new();
    for segment in segments {
        match merged.last_mut() {
            Some(last) if !last.raw && !segment.raw && last.format == segment.format => {
                last.text.push_str(&segment.text);
            }
            _ => merged.push(segment),
        }
    }
    for segment in merged {
        if segment.raw {
            out.push_str(&segment.text);
            line_start = false;
            continue;
        }
        let styled = marked && (segment.format.bold || segment.format.italic);
        if !styled {
            push_text(&mut out, &segment.text, &mut line_start, single_line);
            continue;
        }
        let trimmed_start = segment.text.trim_start();
        let lead = &segment.text[..segment.text.len() - trimmed_start.len()];
        let core = trimmed_start.trim_end();
        let trail = &trimmed_start[core.len()..];
        push_text(&mut out, lead, &mut line_start, single_line);
        if core.is_empty() {
            push_text(&mut out, trail, &mut line_start, single_line);
            continue;
        }
        let (open, close) = match (segment.format.bold, segment.format.italic) {
            (true, true) => ("__*", "*__"),
            (true, false) => ("**", "**"),
            _ => ("*", "*"),
        };
        out.push_str(open);
        line_start = false;
        // The core carries no leading/trailing `\n` (trimmed); inner line breaks are preserved.
        push_text(&mut out, core, &mut line_start, single_line);
        out.push_str(close);
        push_text(&mut out, trail, &mut line_start, single_line);
    }
    let cleaned = out.trim().to_owned();
    ctx.account(&cleaned)?;
    Ok(cleaned)
}

/// Writes the text escaped for Markdown. `line_start`: no visible character yet on the line
/// (leading whitespace is dropped; `#`, `>`, `-`, `+`, `~`, digits are escaped). No empty line is produced.
fn push_text(out: &mut String, text: &str, line_start: &mut bool, single_line: bool) {
    for ch in text.chars() {
        let ch = if single_line && ch == '\n' { ' ' } else { ch };
        if ch == '\n' {
            if !*line_start {
                while out.ends_with(' ') {
                    out.pop();
                }
                out.push('\n');
                *line_start = true;
            }
            continue;
        }
        let ch = if ch == '\t' { ' ' } else { ch };
        if ch.is_whitespace() {
            if !*line_start {
                // Consecutive spaces collapse into a single space (Word's tab/space grid).
                if !out.ends_with(' ') {
                    out.push(' ');
                }
            }
            continue;
        }
        if *line_start {
            if matches!(ch, '#' | '>' | '-' | '+' | '~' | '=') || ch.is_ascii_digit() {
                out.push('\\');
            }
            *line_start = false;
        }
        if matches!(ch, '\\' | '*' | '_' | '`' | '[' | ']') {
            out.push('\\');
        }
        out.push(ch);
    }
}

fn collect_inline(
    ctx: &mut Context,
    parent: &XmlElement,
    base: Format,
    out: &mut Vec<Segment>,
    depth: usize,
) {
    if depth > 64 {
        return;
    }
    for node in &parent.children {
        let XmlNode::Element(child) = node else {
            continue;
        };
        match child.local_name() {
            "r" => run(ctx, child, base, out),
            // Link: only the visible text (the address is NEVER resolved/written); tracked
            // insertions are included, deletions (`del`, `moveFrom`) are left out.
            "hyperlink" | "ins" | "moveTo" | "smartTag" | "fldSimple" | "customXml" | "dir"
            | "bdo" => collect_inline(ctx, child, base, out, depth + 1),
            "sdt" => {
                if let Some(content) = child.child("sdtContent") {
                    collect_inline(ctx, content, base, out, depth + 1);
                }
            }
            "oMath" | "oMathPara" => {
                let text = child
                    .descendants("t")
                    .into_iter()
                    .map(XmlElement::text_content)
                    .collect::<Vec<_>>()
                    .join(" ");
                push_segment(out, text, base);
            }
            _ => {}
        }
    }
}

fn push_segment(out: &mut Vec<Segment>, text: String, format: Format) {
    let text: String = text.chars().filter(|ch| !is_dropped(*ch)).collect();
    if !text.is_empty() {
        out.push(Segment {
            text,
            format,
            raw: false,
        });
    }
}

fn run(ctx: &mut Context, run: &XmlElement, base: Format, out: &mut Vec<Segment>) {
    let mut format = base;
    if let Some(properties) = run.child("rPr") {
        if let Some(style) = properties.child("rStyle").and_then(|s| s.attr("val")) {
            let (bold, italic) = ctx.styles.format(style);
            if let Some(bold) = bold {
                format.bold = bold;
            }
            if let Some(italic) = italic {
                format.italic = italic;
            }
        }
        if let Some(bold) = toggle(properties, "b") {
            format.bold = bold;
        }
        if let Some(italic) = toggle(properties, "i") {
            format.italic = italic;
        }
    }
    for node in &run.children {
        let XmlNode::Element(child) = node else {
            continue;
        };
        match child.local_name() {
            "t" => {
                let text: String = child
                    .children
                    .iter()
                    .filter_map(|node| match node {
                        XmlNode::Text(text) => Some(text.as_str()),
                        XmlNode::Element(_) => None,
                    })
                    .collect();
                push_segment(out, text, format);
            }
            "tab" | "ptab" => push_segment(out, " ".to_owned(), format),
            "br" => {
                if !matches!(child.attr("type"), Some("page" | "column")) {
                    out.push(Segment {
                        text: "\n".to_owned(),
                        format,
                        raw: false,
                    });
                }
            }
            "cr" => out.push(Segment {
                text: "\n".to_owned(),
                format,
                raw: false,
            }),
            "noBreakHyphen" => push_segment(out, "-".to_owned(), format),
            "footnoteReference" | "endnoteReference" => {
                if ctx.in_note {
                    continue;
                }
                let Some(id) = child.attr("id") else { continue };
                if ctx.note_refs.len() >= MAX_NOTES {
                    continue;
                }
                let is_endnote = child.local_name() == "endnoteReference";
                ctx.note_refs.push((is_endnote, id.to_owned()));
                push_segment(out, format!("[{}]", ctx.note_refs.len()), Format::default());
            }
            "drawing" | "pict" | "object" => image(ctx, child, out),
            "AlternateContent"
                if child.find("drawing").is_some() || child.find("pict").is_some() =>
            {
                image(ctx, child, out);
            }
            // `delText`, `instrText` (field code), `fldChar`, `sym`...: not written.
            _ => {}
        }
    }
}

/// `![alt](x)` in place of an image: the engine writes `[image: alt]`; the file/URL is never opened.
fn image(ctx: &mut Context, element: &XmlElement, out: &mut Vec<Segment>) {
    ctx.images += 1;
    let alt = element
        .descendants("docPr")
        .first()
        .and_then(|doc_pr| doc_pr.attr("descr"))
        .unwrap_or_default();
    let alt: String = alt
        .chars()
        .filter(|ch| !is_dropped(*ch) && !matches!(ch, '[' | ']' | '(' | ')' | '\n' | '\\'))
        .take(MAX_ALT_CHARS)
        .collect();
    out.push(Segment {
        text: format!("![{}](x)", alt.trim()),
        format: Format::default(),
        raw: true,
    });
}

/// Characters stripped: control, bidi, zero-width, soft hyphen, BOM.
fn is_dropped(ch: char) -> bool {
    ch.is_control() && ch != '\n'
        || matches!(
            ch,
            '\u{202A}'..='\u{202E}'
                | '\u{2066}'..='\u{2069}'
                | '\u{200B}'
                | '\u{200E}'
                | '\u{200F}'
                | '\u{061C}'
                | '\u{FEFF}'
                | '\u{00AD}'
        )
}

/// Is the font name safe? Letters/digits/space/`.`/`_`/`-`, at most 64 characters (same rule as TS `bookFontFamily`):
/// it goes into a CSS `font-family` string; a name carrying quotes/parentheses/`;` is rejected.
fn clean_font_name(raw: &str) -> Option<String> {
    let name = raw.trim();
    let valid = !name.is_empty()
        && name.chars().count() <= 64
        && name
            .chars()
            .all(|ch| ch.is_alphanumeric() || matches!(ch, ' ' | '.' | '_' | '-'));
    valid.then(|| name.to_owned())
}

/// Theme font reference (`majorHAnsi`, `minorAscii`...) -> `theme1.xml` `<a:latin typeface>`.
fn theme_font(theme: Option<&XmlElement>, reference: &str) -> Option<String> {
    let group = if reference.starts_with("major") {
        "majorFont"
    } else {
        "minorFont"
    };
    theme?
        .find(group)?
        .child("latin")?
        .attr("typeface")
        .and_then(clean_font_name)
}

fn font_from_rfonts(fonts: &XmlElement, theme: Option<&XmlElement>) -> Option<String> {
    ["ascii", "hAnsi"]
        .into_iter()
        .find_map(|key| fonts.attr(key).and_then(clean_font_name))
        .or_else(|| {
            ["asciiTheme", "hAnsiTheme"]
                .into_iter()
                .find_map(|key| fonts.attr(key).and_then(|name| theme_font(theme, name)))
        })
}

/// Default font of the document: the `rFonts` of the default paragraph style ("Normal"), otherwise
/// `docDefaults`. Only the name is read; the font file is not opened/embedded/downloaded.
fn default_font_name(styles: Option<&XmlElement>, theme: Option<&XmlElement>) -> Option<String> {
    let root = styles?;
    let normal = root
        .child_elements("style")
        .find(|style| style.attr("default") == Some("1") && style.attr("type") == Some("paragraph"))
        .and_then(|style| style.child("rPr"))
        .and_then(|run| run.child("rFonts"));
    let defaults = root
        .child("docDefaults")
        .and_then(|defaults| defaults.child("rPrDefault"))
        .and_then(|defaults| defaults.child("rPr"))
        .and_then(|run| run.child("rFonts"));
    [normal, defaults]
        .into_iter()
        .flatten()
        .find_map(|fonts| font_from_rfonts(fonts, theme))
}

fn clean_title(value: &str) -> Option<String> {
    let cleaned: String = value
        .chars()
        .filter(|ch| !is_dropped(*ch))
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if cleaned.is_empty() {
        return None;
    }
    Some(cleaned.chars().take(MAX_TITLE_CHARS).collect())
}

// ------------------------------------------------------------------ blocks -> pages

/// Blocks -> units (pieces to be separated by `\n\n`). Consecutive list items form a single unit.
fn blocks_to_units(blocks: &[Block]) -> Vec<String> {
    let mut units: Vec<String> = Vec::new();
    let mut list: Vec<String> = Vec::new();
    // Type of the open list: a bullet <-> numbered switch opens a new list (a new block); the engine
    // takes the list type from the first item.
    let mut list_ordered = false;
    let flush = |list: &mut Vec<String>, units: &mut Vec<String>| {
        if !list.is_empty() {
            units.push(list.join("\n"));
            list.clear();
        }
    };
    for block in blocks {
        if let Block::Item {
            ordered,
            level,
            text,
        } = block
        {
            if !list.is_empty() && list_ordered != *ordered {
                flush(&mut list, &mut units);
            }
            list_ordered = *ordered;
            let indent = "  ".repeat(usize::from(*level));
            let marker = if *ordered { "1." } else { "-" };
            list.push(format!("{indent}{marker} {text}"));
            continue;
        }
        flush(&mut list, &mut units);
        match block {
            Block::Heading(level, text) => {
                units.push(format!("{} {text}", "#".repeat(usize::from(*level))));
            }
            Block::Quote(text) => {
                units.push(
                    text.lines()
                        .map(|line| format!("> {line}"))
                        .collect::<Vec<_>>()
                        .join("\n"),
                );
            }
            Block::Para(text) => units.push(text.clone()),
            Block::Table(rows) => units.push(rows.join("\n")),
            Block::Rule => units.push("---".to_owned()),
            Block::Item { .. } => {}
        }
    }
    flush(&mut list, &mut units);
    units
}

/// Packs units into pages of ~3000 characters. A unit exceeding the target is split first at a line
/// boundary (list/table), and if a single line is still too big, at a word/character boundary.
fn paginate_units(units: Vec<String>) -> Vec<String> {
    let mut pieces: Vec<String> = Vec::new();
    for unit in units {
        if unit.chars().count() <= TARGET_PAGE_CHARS {
            pieces.push(unit);
            continue;
        }
        let mut group = String::new();
        let mut group_chars = 0usize;
        for line in unit.split('\n') {
            let line_chars = line.chars().count();
            if line_chars > TARGET_PAGE_CHARS {
                if !group.is_empty() {
                    pieces.push(std::mem::take(&mut group));
                    group_chars = 0;
                }
                split_long_paragraph(line, &mut pieces);
                continue;
            }
            if !group.is_empty() && group_chars + 1 + line_chars > TARGET_PAGE_CHARS {
                pieces.push(std::mem::take(&mut group));
                group_chars = 0;
            }
            if !group.is_empty() {
                group.push('\n');
                group_chars += 1;
            }
            group.push_str(line);
            group_chars += line_chars;
        }
        if !group.is_empty() {
            pieces.push(group);
        }
    }
    let mut pages: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut current_chars = 0usize;
    for piece in pieces {
        if piece.trim().is_empty() {
            continue;
        }
        let piece_chars = piece.chars().count();
        let separator = if current.is_empty() { 0 } else { 2 };
        if !current.is_empty() && current_chars + separator + piece_chars > TARGET_PAGE_CHARS {
            pages.push(std::mem::take(&mut current));
            current_chars = 0;
        }
        if !current.is_empty() {
            current.push_str("\n\n");
            current_chars += 2;
        }
        current.push_str(&piece);
        current_chars += piece_chars;
    }
    if !current.is_empty() {
        pages.push(current);
    }
    pages
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use super::*;
    use crate::testutil::{ZipBuilder, docx_bytes};

    fn write_file(name: &str, bytes: &[u8]) -> (tempfile::TempDir, std::path::PathBuf) {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join(name);
        File::create(&path)
            .and_then(|mut file| file.write_all(bytes))
            .expect("write");
        (dir, path)
    }

    fn convert_with(body: &str, extra: &[(&str, &str)]) -> DocxDocument {
        let (_dir, path) = write_file("belge.docx", &docx_bytes(body, extra));
        read_docx(&path).expect("read docx")
    }

    fn convert(body: &str) -> String {
        convert_with(body, &[]).pages.join("\n\n--page--\n\n")
    }

    fn para(text: &str) -> String {
        format!(r#"<w:p><w:r><w:t xml:space="preserve">{text}</w:t></w:r></w:p>"#)
    }

    const STYLES: &str = r#"<?xml version="1.0"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:style w:type="paragraph" w:styleId="Baslik1"><w:name w:val="heading 1"/></w:style>
      <w:style w:type="paragraph" w:styleId="Baslik2"><w:name w:val="heading 2"/></w:style>
      <w:style w:type="paragraph" w:styleId="OzelBaslik"><w:name w:val="My Heading"/><w:basedOn w:val="Baslik2"/></w:style>
      <w:style w:type="paragraph" w:styleId="Alinti"><w:name w:val="Quote"/></w:style>
      <w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/></w:style>
    </w:styles>"#;

    const NUMBERING: &str = r#"<?xml version="1.0"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>
      <w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>
      <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
      <w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
    </w:numbering>"#;

    #[test]
    fn headings_paragraphs_emphasis_and_run_spacing() {
        let body = format!(
            r#"<w:p><w:pPr><w:pStyle w:val="Baslik1"/></w:pPr><w:r><w:t>Işık ve Gölge</w:t></w:r></w:p>
            <w:p><w:pPr><w:pStyle w:val="OzelBaslik"/></w:pPr><w:r><w:t>Alt başlık</w:t></w:r></w:p>
            <w:p><w:r><w:t xml:space="preserve">Önce </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>kalın</w:t></w:r><w:r><w:t xml:space="preserve"> sonra </w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t xml:space="preserve">italik </w:t></w:r><w:r><w:rPr><w:b/><w:i/></w:rPr><w:t>ikisi</w:t></w:r><w:r><w:t xml:space="preserve"> </w:t></w:r><w:r><w:t>bitti.</w:t></w:r></w:p>
            {}"#,
            para("İkinci paragraf.")
        );
        let document = convert_with(&body, &[("word/styles.xml", STYLES)]);
        assert_eq!(document.pages.len(), 1);
        assert_eq!(
            document.pages[0],
            "# Işık ve Gölge\n\n## Alt başlık\n\nÖnce **kalın** sonra *italik* __*ikisi*__ bitti.\n\nİkinci paragraf."
        );
        assert_eq!(document.images, 0);
    }

    #[test]
    fn title_prefers_the_first_h1_then_core_properties() {
        let core = r#"<?xml version="1.0"?><cp:coreProperties xmlns:cp="x" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>  Özellik   Başlığı </dc:title></cp:coreProperties>"#;
        let (_dir, path) = write_file(
            "a.docx",
            &docx_bytes(&para("Düz paragraf."), &[("docProps/core.xml", core)]),
        );
        let source = crate::text::TextSource::open(&path).expect("open");
        assert!(source.is_markdown());
        assert_eq!(source.title(), Some("Özellik Başlığı"));

        let body = r#"<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr><w:r><w:t>Gerçek Başlık</w:t></w:r></w:p>"#;
        let (_dir2, path2) = write_file(
            "b.docx",
            &docx_bytes(
                body,
                &[("word/styles.xml", STYLES), ("docProps/core.xml", core)],
            ),
        );
        let source = crate::text::TextSource::open(&path2).expect("open");
        assert_eq!(source.title(), Some("Gerçek Başlık"));
        assert_eq!(source.headings().len(), 1);
    }

    #[test]
    fn lists_become_markdown_items_without_blank_lines_between_them() {
        let item = |num: u32, level: u32, text: &str| {
            format!(
                r#"<w:p><w:pPr><w:numPr><w:ilvl w:val="{level}"/><w:numId w:val="{num}"/></w:numPr></w:pPr><w:r><w:t>{text}</w:t></w:r></w:p>"#
            )
        };
        let body = format!(
            "{}{}{}{}{}{}{}",
            para("Giriş"),
            item(1, 0, "elma"),
            item(1, 1, "kırmızı"),
            item(1, 0, "armut"),
            para("Arası"),
            item(2, 0, "bir"),
            item(2, 0, "iki"),
        );
        let text = convert_with(&body, &[("word/numbering.xml", NUMBERING)]).pages[0].clone();
        assert_eq!(
            text,
            "Giriş\n\n- elma\n  - kırmızı\n- armut\n\nArası\n\n1. bir\n1. iki"
        );
    }

    #[test]
    fn adjacent_bullet_and_numbered_lists_stay_separate_blocks() {
        let item = |num: u32, text: &str| {
            format!(
                r#"<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="{num}"/></w:numPr></w:pPr><w:r><w:t>{text}</w:t></w:r></w:p>"#
            )
        };
        let body = format!("{}{}{}", item(1, "a"), item(2, "b"), item(2, "c"));
        let text = convert_with(&body, &[("word/numbering.xml", NUMBERING)]).pages[0].clone();
        assert_eq!(
            text,
            "- a

1. b
1. c"
        );
    }

    #[test]
    fn tables_become_readable_rows_and_nested_tables_flatten() {
        let cell = |text: &str| format!("<w:tc>{}</w:tc>", para(text));
        let row = |cells: &[&str]| {
            format!(
                "<w:tr>{}</w:tr>",
                cells.iter().map(|c| cell(c)).collect::<String>()
            )
        };
        let nested = format!("<w:tbl>{}</w:tbl>", row(&["x", "y"]));
        let body = format!(
            "{}<w:tbl>{}{}<w:tr><w:tc>{}</w:tc><w:tc>{}</w:tc></w:tr><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>",
            para("Önce"),
            row(&["Ad", "Yaş"]),
            row(&["Işıl", "7"]),
            nested,
            para("son"),
        );
        let text = convert(&body);
        assert_eq!(text, "Önce\n\nAd | Yaş\nIşıl | 7\nx | y | son");
    }

    #[test]
    fn footnotes_are_numbered_in_reading_order_and_listed_at_the_end() {
        let body = r#"<w:p><w:r><w:t>Bir</w:t></w:r><w:r><w:footnoteReference w:id="2"/></w:r><w:r><w:t xml:space="preserve"> iki</w:t></w:r><w:r><w:endnoteReference w:id="1"/></w:r></w:p>"#;
        let footnotes = r#"<?xml version="1.0"?><w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:footnote w:type="separator" w:id="0"><w:p><w:r><w:t>---</w:t></w:r></w:p></w:footnote>
          <w:footnote w:id="2"><w:p><w:r><w:t>Dipnot metni.</w:t></w:r></w:p></w:footnote></w:footnotes>"#;
        let endnotes = r#"<?xml version="1.0"?><w:endnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:endnote w:id="1"><w:p><w:r><w:t>Son not.</w:t></w:r></w:p></w:endnote></w:endnotes>"#;
        let text = convert_with(
            body,
            &[
                ("word/footnotes.xml", footnotes),
                ("word/endnotes.xml", endnotes),
            ],
        )
        .pages[0]
            .clone();
        assert_eq!(
            text,
            "Bir\\[1\\] iki\\[2\\]\n\n---\n\n\\[1\\] Dipnot metni.\n\n\\[2\\] Son not."
        );
    }

    #[test]
    fn images_are_marked_and_counted_not_loaded() {
        let body = r#"<w:p><w:r><w:t>Şekil:</w:t></w:r><w:r><w:drawing><wp:inline><wp:docPr id="1" name="Resim 1" descr="Bir [kedi] (resmi)"/><a:graphic xmlns:a="x"><a:blip r:embed="rId9"/></a:graphic></wp:inline></w:drawing></w:r></w:p>
            <w:p><w:r><w:drawing><wp:inline><wp:docPr id="2" name="Resim 2"/></wp:inline></w:drawing></w:r></w:p>"#;
        let document = convert_with(body, &[]);
        assert_eq!(document.images, 2);
        assert_eq!(document.pages[0], "Şekil:![Bir kedi resmi](x)\n\n![](x)");
    }

    #[test]
    fn markdown_syntax_in_the_text_is_escaped_so_it_stays_text() {
        let body = [
            "# not a heading",
            "- not a list",
            "1. not numbered",
            "> not a quote",
            "~~~ not a fence",
            "2024 yılı",
            "a *star* and _under_ and `tick` [x](y) ![i](j)",
            "back\\slash",
        ]
        .iter()
        .map(|text| para(text))
        .collect::<String>();
        let text = convert(&body);
        assert_eq!(
            text,
            "\\# not a heading\n\n\\- not a list\n\n\\1. not numbered\n\n\\> not a quote\n\n\\~~~ not a fence\n\n\\2024 yılı\n\n\
             a \\*star\\* and \\_under\\_ and \\`tick\\` \\[x\\](y) !\\[i\\](j)\n\nback\\\\slash"
        );
    }

    #[test]
    fn line_breaks_stay_inside_one_paragraph_and_never_make_blank_lines() {
        let body = r#"<w:p><w:r><w:t>satır bir</w:t><w:br/><w:br/><w:t>- satır iki</w:t><w:cr/><w:t>üç</w:t><w:br w:type="page"/><w:t>dört</w:t></w:r></w:p>"#;
        assert_eq!(convert(body), "satır bir\n\\- satır iki\nüçdört");
    }

    #[test]
    fn quote_style_becomes_a_blockquote() {
        let body = r#"<w:p><w:pPr><w:pStyle w:val="Alinti"/></w:pPr><w:r><w:t>Söz uçar.</w:t></w:r></w:p>"#;
        let document = convert_with(body, &[("word/styles.xml", STYLES)]);
        assert_eq!(document.pages[0], "> Söz uçar.");
    }

    #[test]
    fn external_links_and_instruction_fields_never_leak_addresses() {
        let body = r#"<w:p><w:hyperlink r:id="rId5"><w:r><w:t>site</w:t></w:r></w:hyperlink><w:r><w:t xml:space="preserve"> ve </w:t></w:r>
            <w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> INCLUDETEXT "file:///c:/gizli.txt" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>sonuç</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>
            <w:r><w:t xml:space="preserve"> </w:t></w:r><w:r><w:delText>silindi</w:delText></w:r><w:del><w:r><w:t>silinen</w:t></w:r></w:del><w:ins><w:r><w:t>eklenen</w:t></w:r></w:ins></w:p>
            <w:altChunk r:id="rId7"/>"#;
        let rels = r#"<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="http://evil.example/x" TargetMode="External"/></Relationships>"#;
        let document = convert_with(
            body,
            &[
                ("word/_rels/document.xml.rels", rels),
                ("word/vbaProject.bin", "MACRO"),
                ("word/embeddings/oleObject1.bin", "OLE"),
                ("word/afchunk.htm", "<script>alert(1)</script>ALTCHUNK"),
            ],
        );
        let text = document.pages.join("");
        assert_eq!(text, "site ve sonuç eklenen");
        for secret in [
            "evil", "gizli", "MACRO", "OLE", "ALTCHUNK", "script", "silin",
        ] {
            assert!(!text.contains(secret), "{secret}");
        }
    }

    #[test]
    fn dtd_entities_are_not_expanded() {
        let xml = r#"<?xml version="1.0"?><!DOCTYPE d [<!ENTITY a "AAAAAAAAAA"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;"><!ENTITY x SYSTEM "file:///c:/windows/win.ini">]><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>&b; &x; ok</w:t></w:r></w:p></w:body></w:document>"#;
        let mut builder = ZipBuilder::new();
        builder.deflated("word/document.xml", xml.as_bytes());
        let (_dir, path) = write_file("e.docx", &builder.finish());
        let document = read_docx(&path).expect("read");
        assert_eq!(document.pages[0], "&b; &x; ok");
    }

    #[test]
    fn bidi_and_invisible_controls_are_stripped() {
        let body = para("a\u{202E}b\u{2066}c\u{200B}d\u{FEFF}e\u{00AD}f\u{0007}g");
        assert_eq!(convert(&body), "abcdefg");
    }

    #[test]
    fn pretty_printed_xml_does_not_leak_indentation_into_text() {
        let body = "\n  <w:p>\n    <w:r>\n      <w:t>bir</w:t>\n    </w:r>\n    <w:r>\n      <w:t xml:space=\"preserve\"> iki</w:t>\n    </w:r>\n  </w:p>\n";
        assert_eq!(convert(body), "bir iki");
    }

    #[test]
    fn the_main_part_is_found_through_the_package_relationships() {
        let mut builder = ZipBuilder::new();
        builder.deflated(
            "_rels/.rels",
            br#"<Relationships xmlns="r"><Relationship Id="a" Type="http://x/hyperlink" Target="http://evil.example" TargetMode="External"/><Relationship Id="b" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="/custom/main.xml"/></Relationships>"#,
        );
        builder.deflated(
            "custom/main.xml",
            r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>özel yol</w:t></w:r></w:p></w:body></w:document>"#.as_bytes(),
        );
        let (_dir, path) = write_file("c.docx", &builder.finish());
        assert_eq!(read_docx(&path).expect("read").pages[0], "özel yol");
    }

    #[test]
    fn hostile_entry_names_are_never_used() {
        let mut builder = ZipBuilder::new();
        builder.deflated(
            "../word/document.xml",
            r#"<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>kaçak</w:t></w:r></w:p></w:body></w:document>"#.as_bytes(),
        );
        let (_dir, path) = write_file("h.docx", &builder.finish());
        assert!(matches!(
            read_docx(&path),
            Err(AdapterError::InvalidDocument)
        ));
    }

    #[test]
    fn long_paragraphs_lists_and_tables_paginate_deterministically_without_losing_text() {
        let long = "kelime ".repeat(1200); // ~8400-character single paragraph
        let item = |n: usize| {
            format!(
                r#"<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>madde numara {n} {}</w:t></w:r></w:p>"#,
                "x".repeat(200)
            )
        };
        let items: String = (0..40).map(item).collect();
        let body = format!("{}{}{}", para(&long), items, para("son"));
        let first = convert_with(&body, &[("word/numbering.xml", NUMBERING)]);
        let second = convert_with(&body, &[("word/numbering.xml", NUMBERING)]);
        assert_eq!(first.pages, second.pages, "aynı belge aynı sayfalar");
        assert!(first.pages.len() >= 4);
        for page in &first.pages {
            assert!(
                page.chars().count() <= TARGET_PAGE_CHARS,
                "sayfa hedefi aşıldı"
            );
        }
        // List lines are not split at a page boundary: each `- item` line stays whole.
        let joined = first.pages.join("\n");
        for n in 0..40 {
            assert!(
                joined.contains(&format!("- madde numara {n} {}", "x".repeat(200))),
                "madde {n}"
            );
        }
        let words = joined.matches("kelime").count();
        assert_eq!(words, 1200, "paragraf metni kaybolmadı");
    }

    #[test]
    fn not_a_zip_not_a_document_and_empty_documents_have_clear_errors() {
        let (_d1, text_file) = write_file("a.docx", b"just some text, not a zip at all");
        assert!(matches!(
            read_docx(&text_file),
            Err(AdapterError::InvalidDocument)
        ));

        let (_d2, empty_file) = write_file("b.docx", b"");
        assert!(matches!(
            read_docx(&empty_file),
            Err(AdapterError::InvalidDocument)
        ));

        // A ZIP but not a Word document.
        let mut builder = ZipBuilder::new();
        builder.stored("hello.txt", b"hi");
        let (_d3, not_word) = write_file("c.docx", &builder.finish());
        assert!(matches!(
            read_docx(&not_word),
            Err(AdapterError::InvalidDocument)
        ));

        // Corrupt XML (unclosed tag): the body cannot be found.
        let mut broken = ZipBuilder::new();
        broken.deflated("word/document.xml", b"<w:document><w:body><w:p");
        let (_d4, broken_file) = write_file("d.docx", &broken.finish());
        assert!(matches!(
            read_docx(&broken_file),
            Err(AdapterError::InvalidDocument)
        ));

        // Empty document: only an empty paragraph.
        let (_d5, empty_doc) = write_file(
            "e.docx",
            &docx_bytes("<w:p/><w:p><w:r><w:t> </w:t></w:r></w:p>", &[]),
        );
        assert!(matches!(
            read_docx(&empty_doc),
            Err(AdapterError::EmptyText)
        ));
        let error = read_docx(&empty_doc).expect_err("empty");
        assert_eq!(error.code(), "empty-text");
    }

    #[test]
    fn password_protected_documents_are_reported_as_encrypted() {
        // OLE2 signature + UTF-16LE "EncryptedPackage" directory name.
        let mut bytes = OLE_SIGNATURE.to_vec();
        bytes.extend(vec![0u8; 700]);
        for unit in "EncryptedPackage".encode_utf16() {
            bytes.extend_from_slice(&unit.to_le_bytes());
        }
        bytes.extend(vec![0u8; 300]);
        let (_d, path) = write_file("sifreli.docx", &bytes);
        let error = read_docx(&path).expect_err("encrypted");
        assert!(matches!(error, AdapterError::EncryptedDocument));
        assert_eq!(error.code(), "encrypted-document");

        // The same container but no encrypted package: like an old `.doc` -> invalid document.
        let mut legacy = OLE_SIGNATURE.to_vec();
        legacy.extend(vec![0u8; 1000]);
        let (_d2, path2) = write_file("eski.docx", &legacy);
        assert!(matches!(
            read_docx(&path2),
            Err(AdapterError::InvalidDocument)
        ));
    }

    #[test]
    fn zip_bombs_and_oversized_parts_are_refused_before_decompression() {
        // The central directory declares a 250 MB unpacked size (total limit 200 MiB).
        let mut declared = ZipBuilder::new();
        declared.forged_size("word/document.xml", 250 * 1024 * 1024);
        let (_d1, path1) = write_file("a.docx", &declared.finish());
        assert!(matches!(
            read_docx(&path1),
            Err(AdapterError::LimitExceeded(_))
        ));

        // A real high-ratio bomb: 40 MiB of zeros -> deflate ~40 KB (ratio > 250).
        let mut bomb = ZipBuilder::new();
        bomb.deflated("word/document.xml", &vec![0u8; 40 * 1024 * 1024]);
        let (_d2, path2) = write_file("b.docx", &bomb.finish());
        assert!(matches!(
            read_docx(&path2),
            Err(AdapterError::LimitExceeded(_))
        ));

        // A lying size: the declared one is small, the real stream is large.
        let mut lying = ZipBuilder::new();
        lying.lying_deflate("word/document.xml", &vec![b'a'; 4 * 1024 * 1024], 1000);
        let (_d3, path3) = write_file("c.docx", &lying.finish());
        assert!(read_docx(&path3).is_err());
    }

    #[test]
    fn deeply_nested_xml_is_rejected_not_a_stack_overflow() {
        let mut body = String::new();
        for _ in 0..600 {
            body.push_str("<w:sdt><w:sdtContent>");
        }
        body.push_str(&para("gizli"));
        for _ in 0..600 {
            body.push_str("</w:sdtContent></w:sdt>");
        }
        let (_d, path) = write_file("derin.docx", &docx_bytes(&body, &[]));
        assert!(matches!(
            read_docx(&path),
            Err(AdapterError::InvalidDocument)
        ));
    }

    #[test]
    fn the_source_file_is_never_modified() {
        let (_dir, path) = write_file("x.docx", &docx_bytes(&para("değişmez"), &[]));
        let before = std::fs::read(&path).expect("read");
        read_docx(&path).expect("read docx");
        assert_eq!(std::fs::read(&path).expect("read"), before);
    }

    #[test]
    fn text_source_pages_headings_and_clean_titles_for_docx() {
        let body = format!(
            r#"<w:p><w:pPr><w:pStyle w:val="Baslik1"/></w:pPr><w:r><w:t>1. Bölüm_adı *x*</w:t></w:r></w:p>{}"#,
            para("metin")
        );
        let (_dir, path) = write_file("t.docx", &docx_bytes(&body, &[("word/styles.xml", STYLES)]));
        let source = crate::text::TextSource::open(&path).expect("open");
        assert_eq!(source.page_count(), 1);
        assert_eq!(source.headings().len(), 1);
        assert_eq!(source.headings()[0].title, "1. Bölüm_adı x");
        assert_eq!(source.title(), Some("1. Bölüm_adı x"));
    }
    const W: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

    fn font_of(styles: &str, theme: Option<&str>) -> Option<String> {
        let mut extra = vec![("word/styles.xml", styles)];
        if let Some(theme) = theme {
            extra.push(("word/theme/theme1.xml", theme));
        }
        convert_with(&para("metin"), &extra).font_name
    }

    #[test]
    fn document_font_comes_from_normal_style_then_doc_defaults_then_theme() {
        // The "Normal" style takes precedence over docDefaults.
        let styles = format!(
            r#"<w:styles xmlns:w="{W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Cambria" w:hAnsi="Cambria"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/></w:rPr></w:style></w:styles>"#
        );
        assert_eq!(font_of(&styles, None).as_deref(), Some("Times New Roman"));
        // Only docDefaults.
        let styles = format!(
            r#"<w:styles xmlns:w="{W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Cambria"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>"#
        );
        assert_eq!(font_of(&styles, None).as_deref(), Some("Cambria"));
        // Theme reference: the minor (body) font.
        let styles = format!(
            r#"<w:styles xmlns:w="{W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:asciiTheme="minorHAnsi" w:hAnsiTheme="minorHAnsi"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>"#
        );
        let theme = r#"<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:fontScheme name="x"><a:majorFont><a:latin typeface="Calibri Light"/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>"#;
        assert_eq!(font_of(&styles, Some(theme)).as_deref(), Some("Calibri"));
        // No theme or no style means no name; the document still opens.
        assert_eq!(font_of(&styles, None), None);
        assert_eq!(convert_with(&para("metin"), &[]).font_name, None);
    }

    #[test]
    fn hostile_font_names_are_dropped_and_a_broken_theme_does_not_break_the_document() {
        for name in [
            r#"Evil&quot;;} body{display:none"#,
            "Calibri;x",
            "url(x)",
            r"A\B",
            &"A".repeat(65),
            "",
        ] {
            let styles = format!(
                r#"<w:styles xmlns:w="{W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="{name}"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>"#
            );
            assert_eq!(font_of(&styles, None), None, "{name}");
        }
        let styles = format!(
            r#"<w:styles xmlns:w="{W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Georgia"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>"#
        );
        let document = convert_with(
            &para("metin"),
            &[
                ("word/styles.xml", styles.as_str()),
                ("word/theme/theme1.xml", "<a:theme><broken"),
            ],
        );
        assert_eq!(document.font_name.as_deref(), Some("Georgia"));
        assert!(document.pages[0].contains("metin"));
    }
}
