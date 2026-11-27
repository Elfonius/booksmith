//! Plain text (TXT) and Markdown (MD) `BookSource` (the format-addition pattern).
//!
//! The Rust side reads the file **once**, determines the encoding, normalizes line
//! endings and splits the text into deterministic pages. Page text is delivered one at a time over typed
//! IPC (`text_page`); the whole file is never sent to the front end.
//!
//! Limits:
//! - Source file <= 32 MiB; above that an explicit error (`text-too-large`).
//! - Encoding: UTF-8 BOM, UTF-16 LE/BE BOM; with no BOM, valid UTF-8, otherwise
//!   Windows-1254 (Turkish). Undefined/binary bytes give `text-encoding`.
//! - Empty or whitespace-only text is `empty-text`.
//! - Raw HTML is not interpreted: it is carried as text; rendering is in TS, which builds DOM
//!   nodes only with `createElement`/`textContent`.
//!
//! Pagination: target ~3000 characters, paragraph boundaries preferred; if a single paragraph
//! exceeds the target it is cut at a line/space boundary, and failing that at a character boundary.
//! The same file is split into the same pages on every open.

use std::fs::File;
use std::io::Read;
use std::path::Path;

use crate::AdapterError;

/// Largest source file read (32 MiB).
pub const MAX_TEXT_BYTES: u64 = 32 * 1024 * 1024;
/// Target character count of a page (at a paragraph boundary).
pub const TARGET_PAGE_CHARS: usize = 3000;

/// Markdown heading (the front end builds the table-of-contents tree from this).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Heading {
    /// 1..=6 (number of `#`).
    pub level: u8,
    /// Heading text (formatting marks stripped).
    pub title: String,
    /// 1-based page.
    pub page: u32,
}

/// Opened text: normalized pages + Markdown metadata.
#[derive(Debug)]
pub struct TextSource {
    pages: Vec<String>,
    markdown: bool,
    docx: bool,
    /// DOCX document font name; `None` for TXT/MD.
    font: Option<String>,
    title: Option<String>,
    headings: Vec<Heading>,
}

impl TextSource {
    /// Opens the file; encodes, normalizes and splits into pages. The `.docx` extension
    /// goes to the DOCX parser ([`crate::docx`]); the result is Markdown pages.
    pub fn open(path: &Path) -> Result<Self, AdapterError> {
        if is_docx_path(path) {
            return Self::open_docx(path);
        }
        let metadata = std::fs::metadata(path)?;
        if metadata.len() > MAX_TEXT_BYTES {
            return Err(AdapterError::TextTooLarge);
        }
        let mut file = File::open(path)?;
        let mut bytes = Vec::with_capacity(metadata.len() as usize);
        // A second line of defense with `take`: the limit is not exceeded even if the metadata lies.
        file.by_ref()
            .take(MAX_TEXT_BYTES + 1)
            .read_to_end(&mut bytes)?;
        if bytes.len() as u64 > MAX_TEXT_BYTES {
            return Err(AdapterError::TextTooLarge);
        }
        let decoded = decode(&bytes)?;
        let normalized = normalize(&decoded);
        if normalized.trim().is_empty() {
            return Err(AdapterError::EmptyText);
        }
        let pages = paginate(&normalized);
        let markdown = is_markdown_path(path);
        let headings = if markdown {
            headings(&pages)
        } else {
            Vec::new()
        };
        let title = headings
            .iter()
            .find(|heading| heading.level == 1)
            .map(|heading| heading.title.clone());
        Ok(Self {
            pages,
            markdown,
            docx: false,
            font: None,
            title,
            headings,
        })
    }

    /// DOCX: the document is converted to Markdown pages; title is the H1, otherwise the document properties.
    fn open_docx(path: &Path) -> Result<Self, AdapterError> {
        let document = crate::docx::read_docx(path)?;
        let headings = headings(&document.pages);
        let title = headings
            .iter()
            .find(|heading| heading.level == 1)
            .map(|heading| heading.title.clone())
            .or(document.core_title);
        Ok(Self {
            pages: document.pages,
            markdown: true,
            docx: true,
            font: document.font_name,
            title,
            headings,
        })
    }

    /// Page count (>= 1).
    pub fn page_count(&self) -> usize {
        self.pages.len()
    }

    /// 0-based page text.
    pub fn page(&self, index: usize) -> Option<&str> {
        self.pages.get(index).map(String::as_str)
    }

    /// Is the file Markdown (by extension)?
    pub fn is_markdown(&self) -> bool {
        self.markdown
    }

    /// Is the source DOCX (converted to Markdown; for the label only)?
    pub fn is_docx(&self) -> bool {
        self.docx
    }

    /// Default font name of the DOCX document; `None` if absent or for TXT/MD.
    pub fn font_name(&self) -> Option<&str> {
        self.font.as_deref()
    }

    /// The first H1 heading of the Markdown; `None` for TXT or if there is no H1.
    pub fn title(&self) -> Option<&str> {
        self.title.as_deref()
    }

    /// Markdown headings (empty for TXT).
    pub fn headings(&self) -> &[Heading] {
        &self.headings
    }
}

/// Is the extension DOCX? (`.docx`; case-insensitive)
pub fn is_docx_path(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("docx"))
}

/// Is the extension Markdown? (`.md`, `.markdown`; case-insensitive)
pub fn is_markdown_path(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
            extension.eq_ignore_ascii_case("md") || extension.eq_ignore_ascii_case("markdown")
        })
}

/// Text from bytes: BOM -> UTF-8/UTF-16; with no BOM, UTF-8 validation, otherwise CP1254.
fn decode(bytes: &[u8]) -> Result<String, AdapterError> {
    let text = if let Some(rest) = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        std::str::from_utf8(rest).map_err(|_| AdapterError::InvalidEncoding)?
    } else if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        return decode_utf16(rest, true);
    } else if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        return decode_utf16(rest, false);
    } else {
        match std::str::from_utf8(bytes) {
            Ok(text) => text,
            Err(_) => return finish_decoded(&decode_cp1254(bytes)),
        }
    };
    finish_decoded(text)
}

/// UTF-16 LE/BE; a stray single byte or an unpaired surrogate gives `text-encoding`.
fn decode_utf16(bytes: &[u8], little_endian: bool) -> Result<String, AdapterError> {
    if !bytes.len().is_multiple_of(2) {
        return Err(AdapterError::InvalidEncoding);
    }
    let units: Vec<u16> = bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| {
            if little_endian {
                u16::from_le_bytes(*pair)
            } else {
                u16::from_be_bytes(*pair)
            }
        })
        .collect();
    let decoded = String::from_utf16(&units).map_err(|_| AdapterError::InvalidEncoding)?;
    finish_decoded(&decoded)
}

/// Windows-1254 (Turkish). 0x80-0x9F a special table; 0xD0/DD/DE/F0/FD/FE are Turkish letters;
/// the other bytes are the same as Latin-1. Undefined bytes give `text-encoding`.
fn decode_cp1254(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len());
    for &byte in bytes {
        out.push(cp1254_char(byte));
    }
    out
}

fn cp1254_char(byte: u8) -> char {
    match byte {
        0x80 => '€',
        0x82 => '‚',
        0x83 => 'ƒ',
        0x84 => '„',
        0x85 => '…',
        0x86 => '†',
        0x87 => '‡',
        0x88 => 'ˆ',
        0x89 => '‰',
        0x8A => 'Š',
        0x8B => '‹',
        0x8C => 'Œ',
        0x8E => 'Ž',
        0x91 => '‘',
        0x92 => '’',
        0x93 => '“',
        0x94 => '”',
        0x95 => '•',
        0x96 => '–',
        0x97 => '—',
        0x98 => '˜',
        0x99 => '™',
        0x9A => 'š',
        0x9B => '›',
        0x9C => 'œ',
        0x9E => 'ž',
        0x9F => 'Ÿ',
        0xD0 => 'Ğ',
        0xDD => 'İ',
        0xDE => 'Ş',
        0xF0 => 'ğ',
        0xFD => 'ı',
        0xFE => 'ş',
        // Undefined bytes in Windows-1254: no characters are silently invented.
        0x81 | 0x8D | 0x8F | 0x90 | 0x9D => '\u{FFFD}',
        _ => char::from(byte),
    }
}

/// Common final check: the BOM character, NUL and the replacement character are rejected.
fn finish_decoded(text: &str) -> Result<String, AdapterError> {
    let text = text.strip_prefix('\u{FEFF}').unwrap_or(text);
    if text.contains('\0') || text.contains('\u{FFFD}') {
        return Err(AdapterError::InvalidEncoding);
    }
    Ok(text.to_owned())
}

/// Line endings fall to LF (CRLF and a lone CR).
fn normalize(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\r', "\n")
}

/// Deterministic pagination: paragraph boundary first, if needed line/space/character.
pub fn paginate(text: &str) -> Vec<String> {
    let mut pages: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut current_chars = 0usize;

    for paragraph in text.split("\n\n") {
        let paragraph = paragraph.trim_end_matches('\n');
        if paragraph.trim().is_empty() {
            continue;
        }
        let separator = if current.is_empty() { 0 } else { 2 };
        let paragraph_len = paragraph.chars().count();
        if !current.is_empty() && current_chars + separator + paragraph_len > TARGET_PAGE_CHARS {
            pages.push(std::mem::take(&mut current));
            current_chars = 0;
        }
        if paragraph_len > TARGET_PAGE_CHARS {
            if !current.is_empty() {
                pages.push(std::mem::take(&mut current));
                current_chars = 0;
            }
            split_long_paragraph(paragraph, &mut pages);
        } else {
            if !current.is_empty() {
                current.push_str("\n\n");
                current_chars += 2;
            }
            current.push_str(paragraph);
            current_chars += paragraph_len;
        }
    }
    if !current.is_empty() {
        pages.push(current);
    }
    pages
}

/// Splits a single paragraph over the target at a line/space boundary, otherwise at a character.
/// The remaining character count is counted once and updated in the loop: even a 32 MiB single
/// line stays O(n) (the whole tail is not recounted on every round).
pub(crate) fn split_long_paragraph(paragraph: &str, pages: &mut Vec<String>) {
    let mut rest = paragraph;
    let mut remaining = rest.chars().count();
    while remaining > TARGET_PAGE_CHARS {
        let mut boundary = 0usize;
        let mut scanned = 0usize;
        let mut last_space: Option<(usize, usize)> = None;
        for (index, ch) in rest.char_indices() {
            if scanned >= TARGET_PAGE_CHARS {
                break;
            }
            boundary = index + ch.len_utf8();
            scanned += 1;
            if ch.is_whitespace() {
                last_space = Some((boundary, scanned));
            }
        }
        // If the last space is very close to the target (after the first 60%) cut there; otherwise hard cut.
        let min = TARGET_PAGE_CHARS * 3 / 5;
        let (cut, cut_chars) = last_space
            .filter(|(_, chars)| *chars >= min)
            .unwrap_or((boundary, scanned));
        if cut == 0 {
            break;
        }
        let (head, tail) = rest.split_at(cut);
        let head = head.trim_end();
        if !head.is_empty() {
            pages.push(head.to_owned());
        }
        let trimmed_tail = tail.trim_start_matches('\n');
        // `trim_start_matches` drops only '\n' (a single byte): byte difference = character difference.
        remaining = remaining
            .saturating_sub(cut_chars)
            .saturating_sub(tail.len() - trimmed_tail.len());
        rest = trimmed_tail;
    }
    if !rest.is_empty() {
        pages.push(rest.to_owned());
    }
}

/// Markdown ATX headings; those inside code fences are not counted.
fn headings(pages: &[String]) -> Vec<Heading> {
    let mut out = Vec::new();
    let mut fence: Option<char> = None;
    for (index, page) in pages.iter().enumerate() {
        for line in page.lines() {
            let trimmed = line.trim_start();
            if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
                if fence.is_some() {
                    fence = None;
                } else {
                    fence = trimmed.chars().next();
                }
                continue;
            }
            if fence.is_some() {
                continue;
            }
            let hashes = trimmed.chars().take_while(|&ch| ch == '#').count();
            if !(1..=6).contains(&hashes) {
                continue;
            }
            let rest = &trimmed[hashes..];
            if !(rest.starts_with(' ') || rest.starts_with('\t')) {
                continue;
            }
            let title = clean_heading(rest);
            if title.is_empty() {
                continue;
            }
            out.push(Heading {
                level: u8::try_from(hashes).unwrap_or(6),
                title,
                page: u32::try_from(index + 1).unwrap_or(u32::MAX),
            });
        }
    }
    out
}

fn clean_heading(rest: &str) -> String {
    let trimmed = rest.trim().trim_end_matches('#').trim();
    let mut out = String::with_capacity(trimmed.len());
    let mut chars = trimmed.chars().peekable();
    while let Some(ch) = chars.next() {
        // Backslash + ASCII punctuation escape (DOCX output, real Markdown): the escaped character
        // is written; an escaped `*`/`` ` `` is already stripped from the heading.
        if ch == '\\'
            && chars.peek().is_some_and(char::is_ascii_punctuation)
            && let Some(next) = chars.next()
        {
            if next != '*' && next != '`' {
                out.push(next);
            }
            continue;
        }
        if ch != '*' && ch != '`' {
            out.push(ch);
        }
    }
    out.trim().chars().take(300).collect()
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use super::*;

    fn write(dir: &tempfile::TempDir, name: &str, bytes: &[u8]) -> std::path::PathBuf {
        let path = dir.path().join(name);
        let mut file = File::create(&path).expect("create");
        file.write_all(bytes).expect("write");
        path
    }

    fn utf16(text: &str, little_endian: bool) -> Vec<u8> {
        let mut bytes = if little_endian {
            vec![0xFF, 0xFE]
        } else {
            vec![0xFE, 0xFF]
        };
        for unit in text.encode_utf16() {
            let pair = if little_endian {
                unit.to_le_bytes()
            } else {
                unit.to_be_bytes()
            };
            bytes.extend_from_slice(&pair);
        }
        bytes
    }

    #[test]
    fn utf8_bom_is_stripped_and_text_is_kept() {
        let dir = tempfile::tempdir().expect("temp");
        let mut bytes = vec![0xEF, 0xBB, 0xBF];
        bytes.extend_from_slice("İlk paragraf.\n\nİkinci paragraf.".as_bytes());
        let path = write(&dir, "kitap.txt", &bytes);
        let source = TextSource::open(&path).expect("open");
        assert_eq!(source.page_count(), 1);
        assert_eq!(source.page(0), Some("İlk paragraf.\n\nİkinci paragraf."));
        assert!(!source.is_markdown());
    }

    #[test]
    fn utf16_le_and_be_are_decoded() {
        let dir = tempfile::tempdir().expect("temp");
        for (name, little) in [("le.txt", true), ("be.txt", false)] {
            let path = write(&dir, name, &utf16("Türkçe ışık İĞŞ", little));
            let source = TextSource::open(&path).expect("open");
            assert_eq!(source.page(0), Some("Türkçe ışık İĞŞ"), "{name}");
        }
    }

    #[test]
    fn cp1254_turkish_is_decoded_when_utf8_is_invalid() {
        let dir = tempfile::tempdir().expect("temp");
        // "Işık" in CP1254: I=0x49, ş=0xFE, ı=0xFD, k=0x6B. 0xFE is invalid in UTF-8.
        let path = write(
            &dir,
            "eski.txt",
            &[0x49, 0xFE, 0xFD, 0x6B, b' ', 0xD0, 0x61],
        );
        let source = TextSource::open(&path).expect("open");
        assert_eq!(source.page(0), Some("Işık Ğa"));
    }

    #[test]
    fn invalid_encodings_are_rejected() {
        let dir = tempfile::tempdir().expect("temp");
        let nul = write(&dir, "nul.txt", b"abc\0def");
        assert_eq!(TextSource::open(&nul).unwrap_err().code(), "text-encoding");
        let undefined = write(&dir, "tanimsiz.txt", &[0x81, 0x8D, 0x90]);
        assert_eq!(
            TextSource::open(&undefined).unwrap_err().code(),
            "text-encoding"
        );
        let odd_utf16 = write(&dir, "tek.bin", &[0xFF, 0xFE, 0x41]);
        assert_eq!(
            TextSource::open(&odd_utf16).unwrap_err().code(),
            "text-encoding"
        );
    }

    #[test]
    fn empty_and_whitespace_files_are_rejected() {
        let dir = tempfile::tempdir().expect("temp");
        for (name, bytes) in [("bos.txt", b"".as_slice()), ("bosluk.txt", b"  \n\n\t")] {
            let path = write(&dir, name, bytes);
            assert_eq!(TextSource::open(&path).unwrap_err().code(), "empty-text");
        }
    }

    #[test]
    fn a_file_over_the_limit_never_opens() {
        let dir = tempfile::tempdir().expect("temp");
        let path = dir.path().join("buyuk.txt");
        let file = File::create(&path).expect("create");
        file.set_len(MAX_TEXT_BYTES + 1).expect("set_len");
        assert_eq!(
            TextSource::open(&path).unwrap_err().code(),
            "text-too-large"
        );
    }

    #[test]
    fn a_single_huge_line_is_split_at_the_target() {
        let dir = tempfile::tempdir().expect("temp");
        let long = "a".repeat(TARGET_PAGE_CHARS * 400 + 17);
        let path = write(&dir, "tek-satir.txt", long.as_bytes());
        let source = TextSource::open(&path).expect("open");
        assert!(source.page_count() >= 400);
        for index in 0..source.page_count() {
            let page = source.page(index).expect("page");
            assert!(page.chars().count() <= TARGET_PAGE_CHARS, "sayfa {index}");
        }
        assert_eq!(
            (0..source.page_count())
                .filter_map(|index| source.page(index))
                .collect::<String>()
                .chars()
                .count(),
            long.chars().count()
        );
    }

    #[test]
    fn pagination_is_deterministic_and_prefers_paragraph_boundaries() {
        let text = (0..20)
            .map(|index| format!("Paragraf {index}. {}", "x".repeat(240)))
            .collect::<Vec<_>>()
            .join("\n\n");
        let first = paginate(&text);
        let second = paginate(&text);
        assert_eq!(first, second);
        assert!(first.len() > 1);
        for page in &first {
            assert!(page.chars().count() <= TARGET_PAGE_CHARS);
            assert!(page.starts_with("Paragraf "));
        }
        assert_eq!(first.join("\n\n"), text);
    }

    #[test]
    fn markdown_h1_becomes_title_and_outline() {
        let dir = tempfile::tempdir().expect("temp");
        let text = "# Kızıl Haritacı\n\nGiriş.\n\n## Bölüm\n\nMetin.\n\n```\n# kod başlık değil\n```\n\n### Alt";
        let path = write(&dir, "kitap.md", text.as_bytes());
        let source = TextSource::open(&path).expect("open");
        assert!(source.is_markdown());
        assert_eq!(source.title(), Some("Kızıl Haritacı"));
        assert_eq!(
            source
                .headings()
                .iter()
                .map(|heading| (heading.level, heading.title.as_str(), heading.page))
                .collect::<Vec<_>>(),
            [(1, "Kızıl Haritacı", 1), (2, "Bölüm", 1), (3, "Alt", 1)]
        );
    }

    #[test]
    fn txt_has_no_outline_and_no_markdown_title() {
        let dir = tempfile::tempdir().expect("temp");
        let path = write(&dir, "not.txt", b"# Bu bir baslik gibi gorunse de TXT");
        let source = TextSource::open(&path).expect("open");
        assert!(!source.is_markdown());
        assert!(source.title().is_none());
        assert!(source.headings().is_empty());
    }

    #[test]
    fn line_endings_are_normalized() {
        let dir = tempfile::tempdir().expect("temp");
        let path = write(&dir, "satir.txt", b"a\r\nb\rc\n");
        let source = TextSource::open(&path).expect("open");
        assert_eq!(source.page(0), Some("a\nb\nc"));
    }

    /// Synthetic corpus (`node scripts/corpus/generate-text.mjs --out <dir>`):
    /// skipped if `BS_TEXT_CORPUS` is not provided (CI does not generate a corpus).
    #[test]
    fn generated_corpus_profiles_behave_as_documented() {
        let Some(dir) = std::env::var_os("BS_TEXT_CORPUS") else {
            return;
        };
        let dir = std::path::PathBuf::from(dir);
        let open = |name: &str| TextSource::open(&dir.join(name));
        let utf8 = open("synthetic-text-tr.txt").expect("turkce");
        assert!(utf8.page(0).expect("page").contains("Işık"));
        let utf16 = open("synthetic-text-utf16.txt").expect("utf16");
        assert!(utf16.page(0).expect("page").contains("İstanbul"));
        let long = open("synthetic-text-long.txt").expect("uzun");
        assert!(long.page_count() > 100);
        let md = open("synthetic-text-hostile.md").expect("zararli md");
        assert!(md.is_markdown());
        assert!(md.page(0).expect("page").contains("<script>"));
        let titled = open("synthetic-text-headings.md").expect("baslikli md");
        assert_eq!(titled.title(), Some("Kızıl Haritacı"));
        assert!(titled.headings().len() >= 2);
    }
}
