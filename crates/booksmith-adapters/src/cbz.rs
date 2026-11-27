//! CBZ `BookSource` (fixed-page engine).
//!
//! The Rust side recognizes the file and **serves page bytes one at a time**; rendering is in TS
//! (`src/readers/comic`). Contract:
//!
//! - Page = an image entry in the archive (`jpg/jpeg/png/gif/webp/avif/bmp`; extension
//!   **and** byte signature). SVG and anything that could carry script are excluded.
//! - Order: **natural sort** including folder components, with `fold()` (`2 < 10`,
//!   `İ/I`, no accent difference). Nested folders are flattened.
//! - Unsafe names (`..`, absolute path, drive letter, NUL, hidden/`__MACOSX`)
//!   **do not count as pages**; no name is written to disk (see [`crate::zip`]).
//! - The whole archive is not loaded into memory: the index at open, a single entry per page request.
//! - If `ComicInfo.xml` exists, title/author/direction are read (a small, safe parser;
//!   no DTD/entity expansion, <= 1 MiB). If absent or corrupt it is ignored.
//!
//! Locator (the `comic` type): `{ "v":1, "type":"comic",
//! "page": <1-based page index>, "ratio"?: 0..1 }`.

use std::cmp::Ordering;
use std::fs::File;
use std::io::BufReader;
use std::path::{Path, PathBuf};

use booksmith_core::fold::fold;

use crate::AdapterError;
use crate::xml::parse as parse_xml;
use crate::zip::{MAX_ENTRY_BYTES, ZipIndex};

/// Page image extensions (lowercase).
pub const IMAGE_EXTENSIONS: &[&str] = &["jpg", "jpeg", "png", "gif", "webp", "avif", "bmp"];
/// Maximum bytes read for `ComicInfo.xml`.
pub const MAX_COMIC_INFO_BYTES: u64 = 1024 * 1024;
/// Metadata text field limit (characters).
const MAX_FIELD_CHARS: usize = 300;

/// Metadata read from `ComicInfo.xml`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ComicMeta {
    /// Title to display (Series/Number/Title combined); `None` if absent.
    pub title: Option<String>,
    /// Author (Writer, else Penciller); `None` if absent.
    pub author: Option<String>,
    /// `true` if `Manga=YesAndRightToLeft`.
    pub right_to_left: bool,
}

/// Bytes of a page and the MIME type found from the signature.
#[derive(Debug)]
pub struct PageImage {
    pub mime: &'static str,
    pub bytes: Vec<u8>,
}

/// Opened CBZ: index + sorted page list. The file is reopened on every page read.
#[derive(Debug)]
pub struct CbzSource {
    path: PathBuf,
    index: ZipIndex,
    /// Sorted page -> `index.entries()` index.
    pages: Vec<usize>,
    /// Normalized names of the sorted pages (for diagnostics/anchors).
    names: Vec<String>,
    meta: ComicMeta,
    skipped: usize,
}

impl CbzSource {
    /// Opens the archive: reads the index, filters and sorts the pages, reads `ComicInfo.xml`.
    ///
    /// Security limits are applied at this stage: if any image entry exceeds a limit
    /// (size/ratio/encrypted) the archive is **not opened**.
    pub fn open(path: &Path) -> Result<Self, AdapterError> {
        let mut reader = BufReader::new(File::open(path)?);
        let index = ZipIndex::read(&mut reader)?;

        let mut candidates: Vec<(Vec<Vec<Token>>, String, usize)> = Vec::new();
        let mut info_entry: Option<(usize, usize)> = None; // (depth, index)
        let mut skipped = 0usize;
        for (position, entry) in index.entries().iter().enumerate() {
            if entry.is_dir() {
                continue;
            }
            let Some(normalized) = normalize_entry_path(&entry.name) else {
                skipped += 1;
                continue;
            };
            let file_name = normalized.rsplit('/').next().unwrap_or(&normalized);
            if file_name.eq_ignore_ascii_case("comicinfo.xml") {
                let depth = normalized.matches('/').count();
                if info_entry.is_none_or(|(best, _)| depth < best) {
                    info_entry = Some((depth, position));
                }
                continue;
            }
            if !has_image_extension(file_name) {
                continue;
            }
            entry.check_limits(MAX_ENTRY_BYTES)?;
            candidates.push((sort_key(&normalized), normalized, position));
        }
        if candidates.is_empty() {
            return Err(AdapterError::NoPages);
        }
        candidates.sort_by(|a, b| {
            a.0.cmp(&b.0)
                .then_with(|| a.1.cmp(&b.1))
                .then(a.2.cmp(&b.2))
        });

        let meta = match info_entry {
            Some((_, position)) if index.entries()[position].size <= MAX_COMIC_INFO_BYTES => index
                .read_entry(&mut reader, position, MAX_COMIC_INFO_BYTES)
                .map(|bytes| parse_comic_info(&bytes))
                .unwrap_or_default(),
            _ => ComicMeta::default(),
        };

        Ok(Self {
            path: path.to_path_buf(),
            index,
            pages: candidates.iter().map(|candidate| candidate.2).collect(),
            names: candidates
                .into_iter()
                .map(|candidate| candidate.1)
                .collect(),
            meta,
            skipped,
        })
    }

    /// Page count (>= 1).
    pub fn page_count(&self) -> usize {
        self.pages.len()
    }

    /// Normalized archive name of the 0-based page.
    pub fn page_name(&self, page: usize) -> Option<&str> {
        self.names.get(page).map(String::as_str)
    }

    /// `ComicInfo.xml` metadata (default if absent).
    pub fn metadata(&self) -> &ComicMeta {
        &self.meta
    }

    /// Number of entries not counted as pages because of an unsafe name.
    pub fn skipped_unsafe_entries(&self) -> usize {
        self.skipped
    }

    /// Reads the image of the 0-based page (a single entry; limits and CRC are applied).
    pub fn read_page(&self, page: usize) -> Result<PageImage, AdapterError> {
        let entry = *self.pages.get(page).ok_or(AdapterError::PageOutOfRange)?;
        let mut reader = BufReader::new(File::open(&self.path)?);
        let bytes = self.index.read_entry(&mut reader, entry, MAX_ENTRY_BYTES)?;
        let mime = sniff_image(&bytes).ok_or(AdapterError::NotAnImage)?;
        Ok(PageImage { mime, bytes })
    }
}

pub(crate) fn has_image_extension(file_name: &str) -> bool {
    file_name.rsplit_once('.').is_some_and(|(stem, extension)| {
        !stem.is_empty()
            && IMAGE_EXTENSIONS
                .iter()
                .any(|known| known.eq_ignore_ascii_case(extension))
    })
}

/// Converts an archive name to a safe `/`-separated path; `None` if unsafe.
///
/// Rejected: NUL/control characters, absolute paths, drive letters (`C:`), `..`
/// components, components starting with `.` (hidden, including `._` AppleDouble) or `__MACOSX`.
/// `\` counts as a separator (Windows tools write it this way).
pub fn normalize_entry_path(name: &str) -> Option<String> {
    if name.is_empty() || name.chars().any(char::is_control) {
        return None;
    }
    let unified = name.replace('\\', "/");
    if unified.starts_with('/') {
        return None;
    }
    let bytes = unified.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return None;
    }
    let mut parts: Vec<&str> = Vec::new();
    for part in unified.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." || part.starts_with('.') || part.eq_ignore_ascii_case("__MACOSX") {
            return None;
        }
        parts.push(part);
    }
    if parts.is_empty() {
        return None;
    }
    Some(parts.join("/"))
}

/// Natural sort token: a number (leading zeros dropped) or folded text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Token {
    Number(String),
    Text(String),
}

impl Ord for Token {
    fn cmp(&self, other: &Self) -> Ordering {
        match (self, other) {
            (Self::Number(a), Self::Number(b)) => a.len().cmp(&b.len()).then_with(|| a.cmp(b)),
            (Self::Text(a), Self::Text(b)) => a.cmp(b),
            // A number comes before text (`2` < `a`).
            (Self::Number(_), Self::Text(_)) => Ordering::Less,
            (Self::Text(_), Self::Number(_)) => Ordering::Greater,
        }
    }
}

impl PartialOrd for Token {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

fn tokenize(component: &str) -> Vec<Token> {
    let folded = fold(component);
    let mut tokens = Vec::new();
    let mut digits = String::new();
    let mut text = String::new();
    for ch in folded.chars() {
        if ch.is_ascii_digit() {
            if !text.is_empty() {
                tokens.push(Token::Text(std::mem::take(&mut text)));
            }
            digits.push(ch);
        } else {
            if !digits.is_empty() {
                tokens.push(number_token(&std::mem::take(&mut digits)));
            }
            text.push(ch);
        }
    }
    if !digits.is_empty() {
        tokens.push(number_token(&digits));
    }
    if !text.is_empty() {
        tokens.push(Token::Text(text));
    }
    tokens
}

fn number_token(digits: &str) -> Token {
    let trimmed = digits.trim_start_matches('0');
    Token::Number(if trimmed.is_empty() { "0" } else { trimmed }.to_owned())
}

/// Component-by-component natural sort key (with `fold`).
pub(crate) fn sort_key(normalized: &str) -> Vec<Vec<Token>> {
    normalized.split('/').map(tokenize).collect()
}

/// Image MIME type from the byte signature; `None` if unrecognized.
pub fn sniff_image(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("image/jpeg");
    }
    if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        return Some("image/png");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    if bytes.starts_with(b"BM") && bytes.len() >= 26 {
        return Some("image/bmp");
    }
    if bytes.len() >= 12
        && &bytes[4..8] == b"ftyp"
        && (&bytes[8..12] == b"avif" || &bytes[8..12] == b"avis")
    {
        return Some("image/avif");
    }
    None
}

// ------------------------------------------------------------------ ComicInfo.xml

fn clean_field(value: &str) -> Option<String> {
    let collapsed: String = value
        .chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if collapsed.is_empty() {
        return None;
    }
    Some(collapsed.chars().take(MAX_FIELD_CHARS).collect())
}

/// Metadata from the `ComicInfo.xml` bytes; a corrupt/missing field stays `None` (no error).
pub fn parse_comic_info(bytes: &[u8]) -> ComicMeta {
    let Some(root) = parse_xml(bytes) else {
        return ComicMeta::default();
    };
    let value = |tag: &str| {
        root.find(tag)
            .map(crate::xml::XmlElement::text_content)
            .and_then(|text| clean_field(&text))
    };
    let title = value("Title");
    let series = value("Series");
    let number = value("Number");
    let combined = match (series, number, title) {
        (Some(series), Some(number), Some(title)) => Some(format!("{series} #{number}: {title}")),
        (Some(series), Some(number), None) => Some(format!("{series} #{number}")),
        (Some(series), None, Some(title)) => Some(format!("{series}: {title}")),
        (Some(series), None, None) => Some(series),
        (None, _, title) => title,
    };
    let author = value("Writer").or_else(|| value("Penciller"));
    let right_to_left =
        value("Manga").is_some_and(|value| value.eq_ignore_ascii_case("YesAndRightToLeft"));
    ComicMeta {
        title: combined.map(|text| text.chars().take(MAX_FIELD_CHARS).collect()),
        author,
        right_to_left,
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use super::*;
    use crate::testutil::{ZipBuilder, tiny_png};

    fn write_cbz(builder: &ZipBuilder) -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("kitap.cbz");
        let mut file = File::create(&path).expect("create");
        file.write_all(&builder.finish()).expect("write");
        (dir, path)
    }

    fn names(source: &CbzSource) -> Vec<String> {
        (0..source.page_count())
            .map(|page| source.page_name(page).expect("name").to_owned())
            .collect()
    }

    #[test]
    fn pages_are_sorted_naturally_across_nested_folders() {
        let png = tiny_png();
        let mut builder = ZipBuilder::new();
        for name in [
            "Chapter 10/002.png",
            "Chapter 10/001.png",
            "Chapter 2/page10.png",
            "Chapter 2/page2.png",
            "Chapter 2/page1.PNG",
            "cover.jpg.png",
        ] {
            builder.stored(name, &png);
        }
        let (_dir, path) = write_cbz(&builder);
        let source = CbzSource::open(&path).expect("open");
        assert_eq!(
            names(&source),
            [
                "Chapter 2/page1.PNG",
                "Chapter 2/page2.png",
                "Chapter 2/page10.png",
                "Chapter 10/001.png",
                "Chapter 10/002.png",
                "cover.jpg.png",
            ]
        );
    }

    #[test]
    fn natural_sort_folds_turkish_names() {
        let png = tiny_png();
        let mut builder = ZipBuilder::new();
        for name in ["Işık 2.png", "ışık 10.png", "İlk 1.png"] {
            builder.stored(name, &png);
        }
        let (_dir, path) = write_cbz(&builder);
        let source = CbzSource::open(&path).expect("open");
        // fold: Işık/ışık -> "isik", İlk -> "ilk"; "ilk" < "isik" (l < s).
        assert_eq!(names(&source), ["İlk 1.png", "Işık 2.png", "ışık 10.png"]);
    }

    #[test]
    fn non_images_directories_and_hostile_names_are_not_pages() {
        let png = tiny_png();
        let mut builder = ZipBuilder::new();
        builder.stored("good/001.png", &png);
        builder.stored("notes.txt", b"hello");
        builder.stored("script.svg", b"<svg onload='x()'/>");
        builder.stored("../evil.png", &png);
        builder.stored("..\\evil2.png", &png);
        builder.stored("/abs/evil3.png", &png);
        builder.stored("C:/win/evil4.png", &png);
        builder.stored("__MACOSX/good/._001.png", &png);
        builder.stored("good/.hidden.png", &png);
        builder.stored("dir/", b"");
        let (_dir, path) = write_cbz(&builder);
        let source = CbzSource::open(&path).expect("open");
        assert_eq!(names(&source), ["good/001.png"]);
        assert_eq!(source.skipped_unsafe_entries(), 6);
    }

    #[test]
    fn an_archive_without_images_has_no_pages() {
        let mut builder = ZipBuilder::new();
        builder.stored("readme.txt", b"no pictures here");
        let (_dir, path) = write_cbz(&builder);
        assert!(matches!(CbzSource::open(&path), Err(AdapterError::NoPages)));
    }

    #[test]
    fn a_non_zip_or_missing_file_is_a_clear_error() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("fake.cbz");
        std::fs::write(&path, b"this is not a zip").expect("write");
        assert_eq!(
            CbzSource::open(&path).unwrap_err().code(),
            "invalid-archive"
        );
        let missing = dir.path().join("yok.cbz");
        assert_eq!(
            CbzSource::open(&missing).unwrap_err().code(),
            "missing-file"
        );
    }

    #[test]
    fn reads_page_bytes_with_the_sniffed_mime_type() {
        let png = tiny_png();
        let mut builder = ZipBuilder::new();
        builder.stored("1.png", &png);
        builder.deflated("2.png", &png);
        let (_dir, path) = write_cbz(&builder);
        let source = CbzSource::open(&path).expect("open");
        for page in 0..2 {
            let image = source.read_page(page).expect("page");
            assert_eq!(image.mime, "image/png");
            assert_eq!(image.bytes, png);
        }
        assert!(matches!(
            source.read_page(2),
            Err(AdapterError::PageOutOfRange)
        ));
    }

    #[test]
    fn an_image_extension_with_non_image_bytes_is_rejected_on_read() {
        let mut builder = ZipBuilder::new();
        builder.stored("1.png", b"<html><script>alert(1)</script></html>");
        let (_dir, path) = write_cbz(&builder);
        let source = CbzSource::open(&path).expect("open");
        assert!(matches!(source.read_page(0), Err(AdapterError::NotAnImage)));
    }

    #[test]
    fn a_zip_bomb_page_refuses_to_open_the_archive() {
        let mut builder = ZipBuilder::new();
        builder.stored("1.png", &tiny_png());
        builder.deflated("2.png", &vec![0u8; 8 * 1024 * 1024]);
        let (_dir, path) = write_cbz(&builder);
        assert_eq!(CbzSource::open(&path).unwrap_err().code(), "archive-limit");
    }

    #[test]
    fn an_oversized_declared_page_refuses_to_open_the_archive() {
        let mut builder = ZipBuilder::new();
        builder.stored("1.png", &tiny_png());
        builder.forged_size("2.png", (MAX_ENTRY_BYTES + 1) as u32);
        let (_dir, path) = write_cbz(&builder);
        assert_eq!(CbzSource::open(&path).unwrap_err().code(), "archive-limit");
    }

    #[test]
    fn an_encrypted_page_is_unsupported() {
        let mut builder = ZipBuilder::new();
        builder.raw("1.png", 0x0001, 0, &tiny_png());
        let (_dir, path) = write_cbz(&builder);
        assert_eq!(
            CbzSource::open(&path).unwrap_err().code(),
            "unsupported-archive"
        );
    }

    #[test]
    fn comic_info_supplies_title_author_and_direction() {
        let xml = "\u{feff}<?xml version=\"1.0\"?><ComicInfo>\
            <!-- <Title>commented out</Title> -->\
            <Series>Kızıl Haritacı</Series><Number>3</Number>\
            <Title>A &amp; B &#x130;stanbul</Title>\
            <Writer><![CDATA[S. Dumas]]></Writer>\
            <Manga>YesAndRightToLeft</Manga></ComicInfo>";
        let png = tiny_png();
        let mut builder = ZipBuilder::new();
        builder.stored("ComicInfo.xml", xml.as_bytes());
        builder.stored("1.png", &png);
        let (_dir, path) = write_cbz(&builder);
        let source = CbzSource::open(&path).expect("open");
        let meta = source.metadata();
        assert_eq!(
            meta.title.as_deref(),
            Some("Kızıl Haritacı #3: A & B İstanbul")
        );
        assert_eq!(meta.author.as_deref(), Some("S. Dumas"));
        assert!(meta.right_to_left);
        // ComicInfo.xml is not a page.
        assert_eq!(source.page_count(), 1);
    }

    #[test]
    fn comic_info_is_best_effort_and_never_expands_entities() {
        let hostile = b"<!DOCTYPE x [<!ENTITY a \"aaaa\"><!ENTITY b \"&a;&a;&a;\">]>\
            <ComicInfo><Title>&b;</Title><Manga>No</Manga></ComicInfo>";
        let meta = parse_comic_info(hostile);
        assert_eq!(meta.title.as_deref(), Some("&b;"));
        assert!(!meta.right_to_left);
        assert_eq!(
            parse_comic_info(b"\x00\x01 not xml <Title"),
            ComicMeta::default()
        );
        assert_eq!(parse_comic_info(b""), ComicMeta::default());
    }

    #[test]
    fn utf16_comic_info_is_decoded() {
        let text = "<ComicInfo><Title>Başlık</Title></ComicInfo>";
        let mut bytes = vec![0xFF, 0xFE];
        for unit in text.encode_utf16() {
            bytes.extend_from_slice(&unit.to_le_bytes());
        }
        assert_eq!(parse_comic_info(&bytes).title.as_deref(), Some("Başlık"));
    }

    /// Synthetic corpus (`node scripts/corpus/generate-cbz.mjs --out <dir>`): skipped if `BS_CBZ_CORPUS`
    /// is not provided (CI does not generate a corpus).
    #[test]
    fn generated_corpus_profiles_behave_as_documented() {
        let Some(dir) = std::env::var_os("BS_CBZ_CORPUS") else {
            return;
        };
        let dir = PathBuf::from(dir);
        let open = |name: &str| CbzSource::open(&dir.join(format!("{name}.cbz")));
        assert_eq!(open("synthetic-cbz-12p").expect("12p").page_count(), 12);
        assert_eq!(
            names(&open("synthetic-cbz-nested").expect("nested")),
            [
                "Chapter 2/page1.png",
                "Chapter 2/page2.png",
                "Chapter 2/page10.png",
                "Chapter 10/page2.png",
                "Chapter 10/page10.png",
                "cover.png",
            ]
        );
        let manga = open("synthetic-cbz-manga-rtl").expect("manga");
        assert!(manga.metadata().right_to_left);
        assert_eq!(manga.metadata().author.as_deref(), Some("S. Dumas"));
        assert_eq!(manga.read_page(0).expect("page").mime, "image/png");
        let hostile = open("synthetic-cbz-hostile").expect("hostile");
        assert_eq!(names(&hostile), ["fake.png", "good/001.png"]);
        assert!(matches!(
            hostile.read_page(0),
            Err(AdapterError::NotAnImage)
        ));
        assert_eq!(
            open("synthetic-cbz-bomb").unwrap_err().code(),
            "archive-limit"
        );
    }

    #[test]
    fn sniffing_recognizes_the_supported_formats_and_nothing_else() {
        assert_eq!(sniff_image(&[0xFF, 0xD8, 0xFF, 0xE0]), Some("image/jpeg"));
        assert_eq!(sniff_image(&tiny_png()), Some("image/png"));
        assert_eq!(sniff_image(b"GIF89a....."), Some("image/gif"));
        assert_eq!(sniff_image(b"RIFF\0\0\0\0WEBPVP8 "), Some("image/webp"));
        assert_eq!(
            sniff_image(b"<svg xmlns='http://www.w3.org/2000/svg'/>"),
            None
        );
        assert_eq!(sniff_image(b"%PDF-1.7"), None);
        assert_eq!(sniff_image(b""), None);
    }
}
