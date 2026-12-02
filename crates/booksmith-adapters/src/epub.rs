//! EPUB `BookSource` (the format-adding pattern).
//!
//! Rust recognizes the file, enforces the security limits and serves **chapter XHTML one at a time**
//! (`epub_info` + `epub_chapter`). The whole book is not sent to the front end; images
//! stream one by one by manifest id over `bsasset`. Rendering and cleaning of untrusted
//! XHTML/CSS is in TS (`src/readers/epub`).
//!
//! Security:
//! - ZIP limits are the same as [`crate::zip`] (entry count, size, ratio, CRC,
//!   rejection of encrypted/ZIP64/multi-part).
//! - The `mimetype`, `META-INF/container.xml`, OPF, nav/NCX and encryption.xml paths
//!   are normalized against the archive root; an href that escapes the root with `..`, is absolute or
//!   carries a scheme is **rejected**.
//! - There is no XML entity expansion (see [`crate::xml`]); the DOCTYPE internal subset
//!   is ignored.
//! - If `META-INF/encryption.xml` marks anything other than font obfuscation, the
//!   book is explicitly rejected with [`AdapterError::EncryptedEpub`]; if only font
//!   obfuscation is marked, the font is skipped and the book opens.
//! - An image is served only if it is registered in the manifest and has a safe image media type;
//!   if the byte signature is not an image, [`AdapterError::NotAnImage`].
//! - Fonts and CSS (publisher fonts by default): only files registered in the manifest and inside
//!   the archive (`ttf/otf/woff/woff2`, `text/css`) are listed and served over `bsasset`; fonts are verified by byte
//!   signature, files with font obfuscation are not listed, and files over the size/count limit are only
//!   skipped (the book still opens). CSS text is passed through an allowlist in TS (untrusted input).
//!
//! Table of contents: from the EPUB3 nav document (properties=nav) if present, otherwise from EPUB2
//! `toc.ncx`; nested headings are preserved and each entry is resolved to a spine order + fragment
//! id.

use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::BufReader;
use std::path::{Path, PathBuf};

use crate::AdapterError;
use crate::cbz::{normalize_entry_path, sniff_image};
use crate::xml::{XmlElement, decode_xml_bytes, parse as parse_xml};
use crate::zip::{MAX_ENTRY_BYTES, ZipIndex};

/// Required content of the EPUB `mimetype` entry.
pub const EPUB_MIMETYPE: &str = "application/epub+zip";
/// Maximum bytes for an OPF/nav/NCX document.
pub const MAX_XML_BYTES: u64 = 8 * 1024 * 1024;
/// Maximum bytes for container.xml/encryption.xml.
pub const MAX_META_BYTES: u64 = 1024 * 1024;
/// Metadata text field limit (characters).
const MAX_FIELD_CHARS: usize = 300;
/// Heading fragment limit.
const MAX_FRAGMENT_CHARS: usize = 256;
const FONT_OBFUSCATION: &str = "http://www.idpf.org/2008/embedding";
const FONT_OBFUSCATION_ADOBE: &str = "http://ns.adobe.com/pdf/enc#RC";

/// EPUB metadata.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct EpubMeta {
    pub title: Option<String>,
    pub author: Option<String>,
    pub language: Option<String>,
}

/// A safe image in the manifest; `asset_id` is the stable id used in the protocol.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EpubImageInfo {
    pub asset_id: String,
    pub href: String,
    pub media_type: String,
}

/// A font or CSS file in the manifest; `asset_id` is the stable id used in the protocol.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EpubAssetInfo {
    pub asset_id: String,
    pub href: String,
    pub media_type: String,
}

/// Opening info of one chapter (the content comes separately).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EpubChapterInfo {
    /// 1-based spine order.
    pub spine: u32,
    pub href: String,
    /// Uncompressed byte size declared in the archive (progress weight).
    pub byte_size: u64,
}

/// Table-of-contents entry: title + target spine + optional anchor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EpubHeading {
    pub level: u8,
    pub title: String,
    /// 1-based spine order.
    pub spine: u32,
    pub fragment: Option<String>,
}

/// Raw XHTML text of a single chapter (input of the TS sanitizer).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EpubChapterContent {
    pub spine: u32,
    pub href: String,
    pub html: String,
}

/// Image bytes to serve.
#[derive(Debug)]
pub struct EpubImageBytes {
    pub mime: &'static str,
    pub bytes: Vec<u8>,
}

/// A manifest asset served over `bsasset` (image, font or CSS); same bytes + type shape.
pub type EpubAssetBytes = EpubImageBytes;

/// Largest servable font file (uncompressed bytes); larger ones are not listed (the book still opens).
pub const MAX_FONT_BYTES: u64 = 16 * 1024 * 1024;
/// Largest servable CSS file (uncompressed bytes); larger ones are not listed.
pub const MAX_STYLE_BYTES: u64 = 1024 * 1024;
/// Maximum number of font files listed (the rest are skipped; guards against memory/IPC bloat).
const MAX_FONT_FILES: usize = 64;
/// Maximum number of CSS files listed.
const MAX_STYLE_FILES: usize = 64;
/// Total publisher CSS upper bound: 2 MiB; extra styles beyond it are not listed.
pub const MAX_STYLE_TOTAL_BYTES: u64 = 2 * 1024 * 1024;
/// Uncompressed byte upper bound for a single chapter: 4 MiB of text (protects the renderer DOM).
pub const MAX_CHAPTER_BYTES: u64 = 4 * 1024 * 1024;

/// Presentation class of a manifest asset.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AssetKind {
    Image,
    Font,
    Style,
}

#[derive(Debug, Clone)]
struct ManifestItem {
    id: String,
    href: String,
    media_type: String,
    properties: String,
    /// Protocol id if it is a servable asset (image, font, CSS).
    asset_id: Option<String>,
    /// The asset's class if there is an `asset_id`.
    kind: Option<AssetKind>,
    /// Marked with font obfuscation (not used, skipped).
    font_obfuscated: bool,
}

#[derive(Debug, Clone)]
struct EncryptionRef {
    path: String,
    font_obfuscation: bool,
}

/// An opened EPUB: directory + OPF resolution + spine + table of contents.
#[derive(Debug)]
pub struct EpubSource {
    path: PathBuf,
    index: ZipIndex,
    opf_path: String,
    manifest: Vec<ManifestItem>,
    by_path: HashMap<String, usize>,
    /// ZIP normalized name → central directory index.
    entry_positions: HashMap<String, usize>,
    /// Spine order → manifest index (linear=no skipped).
    spine: Vec<usize>,
    chapters: Vec<EpubChapterInfo>,
    outline: Vec<EpubHeading>,
    meta: EpubMeta,
    images: Vec<EpubImageInfo>,
    image_by_asset: HashMap<String, usize>,
    fonts: Vec<EpubAssetInfo>,
    styles: Vec<EpubAssetInfo>,
    /// Font/CSS `asset_id` → manifest index.
    other_by_asset: HashMap<String, usize>,
    skipped_fonts: usize,
}

impl EpubSource {
    /// Opens the archive, resolves OPF/spine/table of contents/images and applies the limits.
    pub fn open(path: &Path) -> Result<Self, AdapterError> {
        let mut reader = BufReader::new(File::open(path)?);
        let index = ZipIndex::read(&mut reader)?;
        let entries = zip_entries(&index);

        let mimetype_entry = *entries
            .get("mimetype")
            .ok_or(AdapterError::InvalidArchive("mimetype is missing"))?;
        let mimetype = index.read_entry(&mut reader, mimetype_entry, MAX_META_BYTES)?;
        let mimetype = std::str::from_utf8(&mimetype)
            .map_err(|_| AdapterError::InvalidArchive("mimetype is not UTF-8"))?;
        if mimetype.trim() != EPUB_MIMETYPE {
            return Err(AdapterError::InvalidArchive("mimetype is not an EPUB"));
        }

        let container_entry = *entries
            .get("META-INF/container.xml")
            .ok_or(AdapterError::InvalidArchive("container.xml is missing"))?;
        let container_bytes = index.read_entry(&mut reader, container_entry, MAX_META_BYTES)?;
        let container = parse_xml(&container_bytes)
            .ok_or(AdapterError::InvalidArchive("container.xml is not XML"))?;
        let rootfile = container
            .descendants("rootfile")
            .into_iter()
            .find(|rootfile| rootfile.attr("full-path").is_some())
            .ok_or(AdapterError::InvalidArchive(
                "container.xml has no rootfile",
            ))?;
        let full_path = rootfile
            .attr("full-path")
            .ok_or(AdapterError::InvalidArchive("rootfile has no full-path"))?;
        let (opf_path, _) = resolve_reference("", full_path)?;
        let opf_entry = *entries
            .get(&opf_path)
            .ok_or(AdapterError::InvalidArchive("OPF is missing"))?;
        let opf_bytes = index.read_entry(&mut reader, opf_entry, MAX_XML_BYTES)?;
        let opf = parse_xml(&opf_bytes).ok_or(AdapterError::InvalidArchive("OPF is not XML"))?;
        if opf.local_name() != "package" {
            return Err(AdapterError::InvalidArchive("OPF root is not package"));
        }
        let opf_dir = opf_path.rsplit_once('/').map_or("", |(dir, _)| dir);
        let meta = parse_metadata(&opf);

        let encryption = read_encryption(&mut reader, &index, &entries)?;
        let manifest = parse_manifest(&opf, opf_dir, &entries)?;
        let mut by_id = HashMap::new();
        let mut by_path = HashMap::new();
        for (position, item) in manifest.iter().enumerate() {
            by_id.entry(item.id.clone()).or_insert(position);
            by_path.entry(item.href.clone()).or_insert(position);
        }

        let mut skipped_fonts = 0usize;
        for reference in &encryption {
            let item = by_path.get(&reference.path).map(|index| &manifest[*index]);
            let is_font = item.is_some_and(|item| is_font_media(&item.media_type))
                || has_font_extension(&reference.path);
            if !reference.font_obfuscation || !is_font {
                return Err(AdapterError::EncryptedEpub);
            }
            skipped_fonts += 1;
        }
        let encrypted_fonts: HashSet<&str> = encryption
            .iter()
            .filter(|reference| reference.font_obfuscation)
            .map(|reference| reference.path.as_str())
            .collect();
        let manifest = manifest
            .into_iter()
            .map(|mut item| {
                if encrypted_fonts.contains(item.href.as_str()) {
                    item.font_obfuscated = true;
                }
                item
            })
            .collect::<Vec<_>>();

        let spine_element = opf
            .child("spine")
            .ok_or(AdapterError::InvalidArchive("OPF has no spine"))?;
        let toc_id = spine_element.attr("toc").map(str::to_owned);
        let mut spine = Vec::new();
        for itemref in spine_element.child_elements("itemref") {
            let linear = itemref.attr("linear");
            if linear.is_some_and(|value| value.eq_ignore_ascii_case("no")) {
                continue;
            }
            let idref = itemref
                .attr("idref")
                .ok_or(AdapterError::InvalidArchive("itemref has no idref"))?;
            let item_index = *by_id
                .get(idref)
                .ok_or(AdapterError::InvalidArchive("spine idref is missing"))?;
            let item = &manifest[item_index];
            if item.font_obfuscated {
                continue;
            }
            if !is_chapter_media(&item.media_type) {
                return Err(AdapterError::UnsupportedArchive("spine media type"));
            }
            let entry_index = *entries
                .get(&item.href)
                .ok_or(AdapterError::InvalidArchive("spine resource is missing"))?;
            index.entries()[entry_index].check_limits(MAX_ENTRY_BYTES)?;
            spine.push(item_index);
        }
        if spine.is_empty() {
            return Err(AdapterError::NoChapters);
        }
        let chapter_of_item: HashMap<usize, usize> = spine
            .iter()
            .enumerate()
            .map(|(chapter, item)| (*item, chapter + 1))
            .collect();
        let chapters = spine
            .iter()
            .enumerate()
            .map(|(chapter, item_index)| {
                let item = &manifest[*item_index];
                let entry_index = entries.get(&item.href).copied().unwrap_or(0);
                EpubChapterInfo {
                    spine: u32::try_from(chapter + 1).unwrap_or(u32::MAX),
                    href: item.href.clone(),
                    byte_size: index
                        .entries()
                        .get(entry_index)
                        .map_or(0, |entry| entry.size),
                }
            })
            .collect::<Vec<_>>();

        let outline = read_outline(
            &mut reader,
            &index,
            &entries,
            &manifest,
            &by_path,
            &chapter_of_item,
            toc_id.as_deref(),
        )?;

        let mut images = Vec::new();
        let mut image_by_asset = HashMap::new();
        let mut fonts = Vec::new();
        let mut styles = Vec::new();
        let mut style_total = 0u64;
        let mut other_by_asset = HashMap::new();
        for (position, item) in manifest.iter().enumerate() {
            if item.font_obfuscated || item.asset_id.is_none() {
                continue;
            }
            let Some(entry_index) = entries.get(&item.href).copied() else {
                continue;
            };
            let asset_id = item.asset_id.clone().unwrap_or_default();
            match item.kind {
                Some(AssetKind::Image) => {
                    index.entries()[entry_index].check_limits(MAX_ENTRY_BYTES)?;
                    image_by_asset.insert(asset_id.clone(), images.len());
                    images.push(EpubImageInfo {
                        asset_id,
                        href: item.href.clone(),
                        media_type: item.media_type.clone(),
                    });
                }
                // Fonts/CSS are optional decoration: a file over the limit or beyond the count does not
                // make the book unopenable, it just is not listed (the book is read with the app's typography).
                Some(AssetKind::Font) => {
                    let size = index.entries()[entry_index].size;
                    if fonts.len() < MAX_FONT_FILES && size <= MAX_FONT_BYTES {
                        other_by_asset.insert(asset_id.clone(), position);
                        fonts.push(EpubAssetInfo {
                            asset_id,
                            href: item.href.clone(),
                            media_type: item.media_type.clone(),
                        });
                    }
                }
                Some(AssetKind::Style) => {
                    let size = index.entries()[entry_index].size;
                    if styles.len() < MAX_STYLE_FILES
                        && size <= MAX_STYLE_BYTES
                        && style_total.saturating_add(size) <= MAX_STYLE_TOTAL_BYTES
                    {
                        style_total += size;
                        other_by_asset.insert(asset_id.clone(), position);
                        styles.push(EpubAssetInfo {
                            asset_id,
                            href: item.href.clone(),
                            media_type: item.media_type.clone(),
                        });
                    }
                }
                None => {}
            }
        }

        Ok(Self {
            path: path.to_path_buf(),
            index,
            opf_path,
            manifest,
            by_path,
            entry_positions: entries,
            spine,
            chapters,
            outline,
            meta,
            images,
            image_by_asset,
            fonts,
            styles,
            other_by_asset,
            skipped_fonts,
        })
    }

    /// Chapter count (≥ 1).
    pub fn chapter_count(&self) -> usize {
        self.chapters.len()
    }

    /// Metadata.
    pub fn metadata(&self) -> &EpubMeta {
        &self.meta
    }

    /// Chapter opening info (spine order).
    pub fn chapters(&self) -> &[EpubChapterInfo] {
        &self.chapters
    }

    /// Table of contents (nav or NCX).
    pub fn outline(&self) -> &[EpubHeading] {
        &self.outline
    }

    /// Safe images in the manifest.
    pub fn images(&self) -> &[EpubImageInfo] {
        &self.images
    }

    /// Font files in the manifest (ttf/otf/woff/woff2; no obfuscated ones).
    pub fn fonts(&self) -> &[EpubAssetInfo] {
        &self.fonts
    }

    /// CSS files in the manifest.
    pub fn styles(&self) -> &[EpubAssetInfo] {
        &self.styles
    }

    /// OPF path (for diagnostics; not given to the UI).
    pub fn opf_path(&self) -> &str {
        &self.opf_path
    }

    /// Number of entries skipped due to font obfuscation.
    pub fn skipped_fonts(&self) -> usize {
        self.skipped_fonts
    }

    /// Raw XHTML text of the 1-based spine order.
    pub fn read_chapter(&self, spine: u32) -> Result<EpubChapterContent, AdapterError> {
        if spine == 0 {
            return Err(AdapterError::PageOutOfRange);
        }
        let chapter = self
            .chapters
            .get((spine - 1) as usize)
            .ok_or(AdapterError::PageOutOfRange)?;
        let item_index = *self
            .spine
            .get((chapter.spine - 1) as usize)
            .ok_or(AdapterError::PageOutOfRange)?;
        let item = &self.manifest[item_index];
        let entry = *self
            .entry_index(&item.href)
            .ok_or(AdapterError::InvalidArchive("chapter is missing"))?;
        let mut reader = BufReader::new(File::open(&self.path)?);
        let bytes = self
            .index
            .read_entry(&mut reader, entry, MAX_CHAPTER_BYTES)?;
        Ok(EpubChapterContent {
            spine: chapter.spine,
            href: chapter.href.clone(),
            html: decode_xml_bytes(&bytes),
        })
    }

    /// Reads a manifest image; rejected if the byte signature is not recognized.
    pub fn read_image(&self, asset_id: &str) -> Result<EpubImageBytes, AdapterError> {
        let image_index = *self
            .image_by_asset
            .get(asset_id)
            .ok_or(AdapterError::PageOutOfRange)?;
        let image = &self.images[image_index];
        let item = *self
            .by_path
            .get(&image.href)
            .ok_or(AdapterError::PageOutOfRange)?;
        let item = &self.manifest[item];
        if item.font_obfuscated || !is_safe_image_media(&item.media_type) {
            return Err(AdapterError::NotAnImage);
        }
        let entry = *self
            .entry_index(&item.href)
            .ok_or(AdapterError::PageOutOfRange)?;
        let mut reader = BufReader::new(File::open(&self.path)?);
        let bytes = self.index.read_entry(&mut reader, entry, MAX_ENTRY_BYTES)?;
        let mime = sniff_image(&bytes).ok_or(AdapterError::NotAnImage)?;
        Ok(EpubImageBytes { mime, bytes })
    }

    /// Serves a manifest asset (`bsasset`): image, font or CSS. The type is verified by byte signature:
    /// bytes that carry a font media type but are not a font are rejected; CSS is converted to UTF-8.
    pub fn read_asset(&self, asset_id: &str) -> Result<EpubAssetBytes, AdapterError> {
        if self.image_by_asset.contains_key(asset_id) {
            return self.read_image(asset_id);
        }
        let position = *self
            .other_by_asset
            .get(asset_id)
            .ok_or(AdapterError::PageOutOfRange)?;
        let item = &self.manifest[position];
        if item.font_obfuscated {
            return Err(AdapterError::UnsupportedArchive("obfuscated font"));
        }
        let entry = *self
            .entry_index(&item.href)
            .ok_or(AdapterError::PageOutOfRange)?;
        let limit = match item.kind {
            Some(AssetKind::Font) => MAX_FONT_BYTES,
            _ => MAX_STYLE_BYTES,
        };
        let mut reader = BufReader::new(File::open(&self.path)?);
        let bytes = self
            .index
            .read_entry(&mut reader, entry, limit.min(MAX_ENTRY_BYTES))?;
        match item.kind {
            Some(AssetKind::Font) => {
                let mime =
                    sniff_font(&bytes).ok_or(AdapterError::UnsupportedArchive("font bytes"))?;
                Ok(EpubAssetBytes { mime, bytes })
            }
            Some(AssetKind::Style) => Ok(EpubAssetBytes {
                mime: "text/css; charset=utf-8",
                bytes: decode_xml_bytes(&bytes).into_bytes(),
            }),
            _ => Err(AdapterError::PageOutOfRange),
        }
    }

    fn entry_index(&self, path: &str) -> Option<&usize> {
        self.entry_positions.get(path)
    }
}

/// ZIP normalized name → central directory index.
fn zip_entries(index: &ZipIndex) -> HashMap<String, usize> {
    let mut out = HashMap::new();
    for (position, entry) in index.entries().iter().enumerate() {
        if entry.is_dir() {
            continue;
        }
        if let Some(normalized) = normalize_entry_path(&entry.name) {
            out.entry(normalized).or_insert(position);
        }
    }
    out
}

fn parse_metadata(opf: &XmlElement) -> EpubMeta {
    let Some(metadata) = opf.child("metadata") else {
        return EpubMeta::default();
    };
    let text = |name: &str| {
        metadata
            .child_elements(name)
            .map(XmlElement::text_content)
            .find(|value| !value.is_empty())
            .map(|value| value.chars().take(MAX_FIELD_CHARS).collect::<String>())
    };
    let creators: Vec<String> = metadata
        .child_elements("creator")
        .map(XmlElement::text_content)
        .filter(|value| !value.is_empty())
        .take(3)
        .collect();
    EpubMeta {
        title: text("title"),
        author: (!creators.is_empty()).then(|| {
            creators
                .join(", ")
                .chars()
                .take(MAX_FIELD_CHARS)
                .collect::<String>()
        }),
        language: text("language"),
    }
}

fn parse_manifest(
    opf: &XmlElement,
    opf_dir: &str,
    entries: &HashMap<String, usize>,
) -> Result<Vec<ManifestItem>, AdapterError> {
    let manifest = opf
        .child("manifest")
        .ok_or(AdapterError::InvalidArchive("OPF has no manifest"))?;
    let mut items = Vec::new();
    for (position, item) in manifest.child_elements("item").enumerate() {
        let id = item
            .attr("id")
            .filter(|id| !id.is_empty())
            .ok_or(AdapterError::InvalidArchive("manifest item has no id"))?;
        let href = item
            .attr("href")
            .ok_or(AdapterError::InvalidArchive("manifest item has no href"))?;
        let media_type = item
            .attr("media-type")
            .filter(|value| !value.is_empty())
            .ok_or(AdapterError::InvalidArchive(
                "manifest item has no media-type",
            ))?;
        let (resolved, _) = resolve_relative(opf_dir, href)?;
        // No external/remote resources: the manifest can only point to a path inside the archive.
        if resolved.is_empty() || !entries.contains_key(&resolved) {
            return Err(AdapterError::InvalidArchive("manifest href is missing"));
        }
        let properties = item.attr("properties").unwrap_or("").to_owned();
        let kind = if is_safe_image_media(media_type) {
            Some(AssetKind::Image)
        } else if is_servable_font(media_type, &resolved) {
            Some(AssetKind::Font)
        } else if is_style_media(media_type) {
            Some(AssetKind::Style)
        } else {
            None
        };
        let asset_id = kind.map(|_| format!("m{position}"));
        items.push(ManifestItem {
            id: id.to_owned(),
            href: resolved,
            media_type: media_type.to_owned(),
            properties,
            asset_id,
            kind,
            font_obfuscated: false,
        });
    }
    Ok(items)
}

fn read_encryption(
    reader: &mut BufReader<File>,
    index: &ZipIndex,
    entries: &HashMap<String, usize>,
) -> Result<Vec<EncryptionRef>, AdapterError> {
    let Some(entry) = entries.get("META-INF/encryption.xml").copied() else {
        return Ok(Vec::new());
    };
    let bytes = index.read_entry(reader, entry, MAX_META_BYTES)?;
    let root =
        parse_xml(&bytes).ok_or(AdapterError::InvalidArchive("encryption.xml is not XML"))?;
    let mut out = Vec::new();
    for encrypted in root.descendants("EncryptedData") {
        let reference = encrypted
            .descendants("CipherReference")
            .into_iter()
            .find_map(|node| node.attr("URI"))
            .ok_or(AdapterError::InvalidArchive("encrypted data has no URI"))?;
        let (path, _) = resolve_reference("", reference)?;
        let algorithm = encrypted
            .descendants("EncryptionMethod")
            .into_iter()
            .find_map(|node| node.attr("Algorithm"))
            .unwrap_or("");
        out.push(EncryptionRef {
            path,
            font_obfuscation: algorithm == FONT_OBFUSCATION || algorithm == FONT_OBFUSCATION_ADOBE,
        });
    }
    Ok(out)
}

fn read_outline(
    reader: &mut BufReader<File>,
    index: &ZipIndex,
    entries: &HashMap<String, usize>,
    manifest: &[ManifestItem],
    by_path: &HashMap<String, usize>,
    chapter_of_item: &HashMap<usize, usize>,
    toc_id: Option<&str>,
) -> Result<Vec<EpubHeading>, AdapterError> {
    let nav_item = manifest.iter().position(|item| {
        item.properties
            .split_whitespace()
            .any(|property| property.eq_ignore_ascii_case("nav"))
    });
    if let Some(item_index) = nav_item {
        let item = &manifest[item_index];
        if let Some(entry) = entries.get(&item.href).copied() {
            let bytes = index.read_entry(reader, entry, MAX_XML_BYTES)?;
            if let Some(root) = parse_xml(&bytes) {
                let outline = parse_nav(&root, &item.href, by_path, chapter_of_item);
                if !outline.is_empty() {
                    return Ok(outline);
                }
            }
        }
    }
    let ncx_item = manifest.iter().position(|item| {
        item.media_type
            .eq_ignore_ascii_case("application/x-dtbncx+xml")
            || toc_id.is_some_and(|id| id == item.id)
    });
    if let Some(item_index) = ncx_item {
        let item = &manifest[item_index];
        if let Some(entry) = entries.get(&item.href).copied() {
            let bytes = index.read_entry(reader, entry, MAX_XML_BYTES)?;
            if let Some(root) = parse_xml(&bytes) {
                return Ok(parse_ncx(&root, &item.href, by_path, chapter_of_item));
            }
        }
    }
    Ok(Vec::new())
}

fn parse_nav(
    root: &XmlElement,
    nav_path: &str,
    by_path: &HashMap<String, usize>,
    chapter_of_item: &HashMap<usize, usize>,
) -> Vec<EpubHeading> {
    let nav = root
        .descendants("nav")
        .into_iter()
        .find(|nav| {
            nav.attr("type").is_some_and(|value| {
                value
                    .split_whitespace()
                    .any(|part| part.eq_ignore_ascii_case("toc"))
            })
        })
        .or_else(|| root.find("nav"));
    let Some(nav) = nav else {
        return Vec::new();
    };
    let Some(list) = nav.find("ol") else {
        return Vec::new();
    };
    let mut out = Vec::new();
    walk_nav_list(list, 1, nav_path, by_path, chapter_of_item, &mut out);
    out
}

fn walk_nav_list(
    list: &XmlElement,
    level: u8,
    nav_path: &str,
    by_path: &HashMap<String, usize>,
    chapter_of_item: &HashMap<usize, usize>,
    out: &mut Vec<EpubHeading>,
) {
    for item in list.child_elements("li") {
        let label = item.child("a").or_else(|| item.child("span"));
        let title = label.map(XmlElement::text_content).unwrap_or_default();
        let href = label.and_then(|node| node.attr("href"));
        let target = href.and_then(|href| nav_target(nav_path, href, by_path, chapter_of_item));
        if let (Some((spine, fragment)), false) = (target, title.is_empty()) {
            out.push(EpubHeading {
                level: level.min(6),
                title: title.chars().take(MAX_FIELD_CHARS).collect(),
                spine,
                fragment,
            });
        }
        for child in item.child_elements("ol") {
            walk_nav_list(
                child,
                level.saturating_add(1),
                nav_path,
                by_path,
                chapter_of_item,
                out,
            );
        }
    }
}

fn parse_ncx(
    root: &XmlElement,
    ncx_path: &str,
    by_path: &HashMap<String, usize>,
    chapter_of_item: &HashMap<usize, usize>,
) -> Vec<EpubHeading> {
    let Some(nav_map) = root.find("navMap") else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for point in nav_map.child_elements("navPoint") {
        walk_nav_point(point, 1, ncx_path, by_path, chapter_of_item, &mut out);
    }
    out
}

fn walk_nav_point(
    point: &XmlElement,
    level: u8,
    ncx_path: &str,
    by_path: &HashMap<String, usize>,
    chapter_of_item: &HashMap<usize, usize>,
    out: &mut Vec<EpubHeading>,
) {
    let title = point
        .child("navLabel")
        .and_then(|label| label.child("text"))
        .map(XmlElement::text_content)
        .unwrap_or_default();
    let src = point
        .child("content")
        .and_then(|content| content.attr("src"));
    let target = src.and_then(|src| nav_target(ncx_path, src, by_path, chapter_of_item));
    if let (Some((spine, fragment)), false) = (target, title.is_empty()) {
        out.push(EpubHeading {
            level: level.min(6),
            title: title.chars().take(MAX_FIELD_CHARS).collect(),
            spine,
            fragment,
        });
    }
    for child in point.child_elements("navPoint") {
        walk_nav_point(
            child,
            level.saturating_add(1),
            ncx_path,
            by_path,
            chapter_of_item,
            out,
        );
    }
}

fn nav_target(
    base_path: &str,
    href: &str,
    by_path: &HashMap<String, usize>,
    chapter_of_item: &HashMap<usize, usize>,
) -> Option<(u32, Option<String>)> {
    let (path, fragment) = resolve_reference(base_path, href).ok()?;
    let item = *by_path.get(&path)?;
    let spine = *chapter_of_item.get(&item)?;
    Some((u32::try_from(spine).ok()?, fragment))
}

fn is_chapter_media(media_type: &str) -> bool {
    media_type.eq_ignore_ascii_case("application/xhtml+xml")
        || media_type.eq_ignore_ascii_case("text/html")
}

fn is_font_media(media_type: &str) -> bool {
    ["font/", "application/font", "application/vnd.ms-opentype"]
        .iter()
        .any(|prefix| media_type.to_ascii_lowercase().starts_with(prefix))
}

fn has_font_extension(path: &str) -> bool {
    path.rsplit_once('.').is_some_and(|(_, extension)| {
        ["ttf", "otf", "woff", "woff2"]
            .iter()
            .any(|known| extension.eq_ignore_ascii_case(known))
    })
}

/// A servable font: a known font media type or a font extension. SVG/EOT fonts
/// (`image/svg+xml`, `application/vnd.ms-fontobject`) are out of scope. The final word is the byte signature ([`sniff_font`]).
fn is_servable_font(media_type: &str, href: &str) -> bool {
    let lower = media_type.to_ascii_lowercase();
    if lower.contains("svg") || lower.contains("fontobject") {
        return false;
    }
    is_font_media(&lower) || lower.starts_with("application/x-font") || has_font_extension(href)
}

fn is_style_media(media_type: &str) -> bool {
    media_type.eq_ignore_ascii_case("text/css")
}

/// Byte signature of a font file: WOFF2, WOFF, OpenType (CFF), TrueType, TrueType collection.
fn sniff_font(bytes: &[u8]) -> Option<&'static str> {
    match bytes.get(..4)? {
        b"wOF2" => Some("font/woff2"),
        b"wOFF" => Some("font/woff"),
        b"OTTO" => Some("font/otf"),
        [0x00, 0x01, 0x00, 0x00] | b"true" => Some("font/ttf"),
        b"ttcf" => Some("font/collection"),
        _ => None,
    }
}

fn is_safe_image_media(media_type: &str) -> bool {
    matches!(
        media_type.to_ascii_lowercase().as_str(),
        "image/jpeg" | "image/png" | "image/gif" | "image/webp" | "image/bmp" | "image/avif"
    )
}

/// Resolves `base` (a file or empty) + `reference` against the archive root.
///
/// Absolute paths, drive/scheme, `..` that climbs above the root, control characters and
/// backslashes are rejected. The fragment is returned separately (for the anchor).
pub(crate) fn resolve_reference(
    base: &str,
    reference: &str,
) -> Result<(String, Option<String>), AdapterError> {
    let reference = reference.trim();
    if reference.is_empty() || reference.chars().any(char::is_control) {
        return Err(AdapterError::InvalidArchive("empty or unsafe reference"));
    }
    let (path_part, fragment) = match reference.split_once('#') {
        Some((path, fragment)) => (path, Some(fragment)),
        None => (reference, None),
    };
    let path_part = path_part
        .split_once('?')
        .map_or(path_part, |(path, _)| path);
    let trimmed = path_part.trim();
    if trimmed.starts_with('/') || trimmed.starts_with('\\') || trimmed.starts_with("//") {
        return Err(AdapterError::InvalidArchive("absolute reference"));
    }
    if let Some(colon) = trimmed.find(':') {
        let before = &trimmed[..colon];
        if !before.contains('/') {
            return Err(AdapterError::InvalidArchive("scheme in reference"));
        }
    }
    let decoded = percent_decode(trimmed)
        .map_err(|_| AdapterError::InvalidArchive("invalid percent escape"))?;
    if decoded.contains('\\')
        || decoded.contains(':')
        || decoded.starts_with('/')
        || decoded.starts_with("//")
        || decoded.chars().any(char::is_control)
    {
        return Err(AdapterError::InvalidArchive("unsafe reference"));
    }
    let base_dir = base.rsplit_once('/').map_or("", |(dir, _)| dir);
    let mut parts: Vec<&str> = Vec::new();
    if !base_dir.is_empty() {
        parts.extend(base_dir.split('/').filter(|part| !part.is_empty()));
    }
    if decoded.is_empty() {
        let Some(name) = base.rsplit('/').next().filter(|name| !name.is_empty()) else {
            return Err(AdapterError::InvalidArchive("empty archive path"));
        };
        parts.push(name);
    } else {
        for part in decoded.split('/') {
            if part.is_empty() || part == "." {
                continue;
            }
            if part == ".." {
                if parts.pop().is_none() {
                    return Err(AdapterError::InvalidArchive("reference escapes archive"));
                }
            } else {
                parts.push(part);
            }
        }
    }
    if parts.is_empty() {
        return Err(AdapterError::InvalidArchive("empty archive path"));
    }
    let fragment = fragment
        .filter(|fragment| !fragment.is_empty())
        .map(percent_decode)
        .transpose()
        .map_err(|_| AdapterError::InvalidArchive("invalid fragment"))?;
    if fragment
        .as_ref()
        .is_some_and(|fragment| fragment.chars().count() > MAX_FRAGMENT_CHARS)
    {
        return Err(AdapterError::InvalidArchive("fragment is too long"));
    }
    Ok((parts.join("/"), fragment))
}

/// Same as `resolve_reference`; the fragment in a manifest href is silently dropped.
fn resolve_relative(
    base_dir: &str,
    reference: &str,
) -> Result<(String, Option<String>), AdapterError> {
    // A manifest href is relative to the OPF directory; a base file name is made up.
    let base = if base_dir.is_empty() {
        "book.opf".to_owned()
    } else {
        format!("{base_dir}/book.opf")
    };
    resolve_reference(&base, reference)
}

fn percent_decode(value: &str) -> Result<String, ()> {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            if index + 2 >= bytes.len() {
                return Err(());
            }
            let hex = std::str::from_utf8(&bytes[index + 1..index + 3]).map_err(|_| ())?;
            let byte = u8::from_str_radix(hex, 16).map_err(|_| ())?;
            out.push(byte);
            index += 3;
        } else {
            out.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(out).map_err(|_| ())
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use super::*;
    use crate::testutil::{ZipBuilder, tiny_png};

    fn write_epub(builder: &ZipBuilder) -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("kitap.epub");
        let mut file = File::create(&path).expect("create");
        file.write_all(&builder.finish()).expect("write");
        (dir, path)
    }

    fn epub3() -> ZipBuilder {
        let mut builder = ZipBuilder::new();
        builder.stored("mimetype", EPUB_MIMETYPE.as_bytes());
        builder.stored(
            "META-INF/container.xml",
            br#"<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>"#,
        );
        builder.stored(
            "OEBPS/content.opf",
            br#"<?xml version="1.0"?><package version="3.0"><metadata><dc:title>I&#351;&#305;k</dc:title><dc:creator>A &amp; B</dc:creator><dc:language>tr</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="ch2.xhtml" media-type="application/xhtml+xml"/><item id="img" href="images/a.png" media-type="image/png"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>"#,
        );
        builder.stored(
            "OEBPS/nav.xhtml",
            r#"<html><body><nav epub:type="toc"><ol><li><a href="ch1.xhtml#bas">Bir</a><ol><li><a href="ch2.xhtml">İki</a></li></ol></li></ol></nav></body></html>"#
                .as_bytes(),
        );
        builder.stored(
            "OEBPS/ch1.xhtml",
            "<html><body><h1 id=\"bas\">Bir</h1><p>Işık.</p><img src=\"images/a.png\" alt=\"A\"/></body></html>"
                .as_bytes(),
        );
        builder.stored(
            "OEBPS/ch2.xhtml",
            b"<html><body><h1>Iki</h1><p>Metin.</p></body></html>",
        );
        builder.stored("OEBPS/images/a.png", &tiny_png());
        builder
    }

    /// EPUB 3 package whose `dcterms:modified` meta is written with a closing tag.
    fn epub3_with_closed_meta_property() -> ZipBuilder {
        let mut builder = ZipBuilder::new();
        builder.stored("mimetype", EPUB_MIMETYPE.as_bytes());
        builder.stored(
            "META-INF/container.xml",
            br#"<?xml version="1.0"?><container><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>"#,
        );
        let opf = r#"<?xml version="1.0"?><package version="3.0"><metadata><dc:title>Title</dc:title><meta property="dcterms:modified">2024-01-01T00:00:00Z</meta></metadata><manifest><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>"#;
        builder.stored("OEBPS/content.opf", opf.as_bytes());
        builder.stored(
            "OEBPS/ch1.xhtml",
            b"<html><body><h1>One</h1><p>Text.</p></body></html>",
        );
        builder
    }

    #[test]
    fn epub3_closed_meta_property_keeps_manifest_and_spine() {
        let (_dir, path) = write_epub(&epub3_with_closed_meta_property());
        let source = EpubSource::open(&path).expect("closed meta property opens");
        assert_eq!(source.metadata().title.as_deref(), Some("Title"));
        assert_eq!(source.chapter_count(), 1);
    }

    #[test]
    fn opens_epub3_metadata_spine_outline_and_image() {
        let (_dir, path) = write_epub(&epub3());
        let source = EpubSource::open(&path).expect("open");
        assert_eq!(source.chapter_count(), 2);
        assert_eq!(source.metadata().title.as_deref(), Some("Işık"));
        assert_eq!(source.metadata().author.as_deref(), Some("A & B"));
        assert_eq!(source.metadata().language.as_deref(), Some("tr"));
        assert_eq!(source.outline().len(), 2);
        assert_eq!(source.outline()[0].spine, 1);
        assert_eq!(source.outline()[0].fragment.as_deref(), Some("bas"));
        assert_eq!(source.outline()[1].spine, 2);
        assert_eq!(source.outline()[1].level, 2);
        assert_eq!(source.images().len(), 1);
        let chapter = source.read_chapter(1).expect("chapter");
        assert!(chapter.html.contains("Işık"));
        assert!(matches!(
            source.read_chapter(0),
            Err(AdapterError::PageOutOfRange)
        ));
        assert_eq!(
            source
                .read_image(&source.images()[0].asset_id)
                .expect("image")
                .mime,
            "image/png"
        );
    }

    #[test]
    fn oversized_chapter_is_rejected_before_reaching_the_renderer() {
        let mut builder = ZipBuilder::new();
        builder.stored("mimetype", EPUB_MIMETYPE.as_bytes());
        builder.stored(
            "META-INF/container.xml",
            br#"<container><rootfiles><rootfile full-path="c.opf"/></rootfiles></container>"#,
        );
        builder.stored(
            "c.opf",
            br#"<package><metadata><dc:title>T</dc:title></metadata><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>"#,
        );
        let mut huge = b"<html><body><p>".to_vec();
        huge.extend(std::iter::repeat_n(
            b'x',
            (MAX_CHAPTER_BYTES as usize) + 1 - huge.len(),
        ));
        builder.stored("c.xhtml", &huge);
        let (_dir, path) = write_epub(&builder);
        let source = EpubSource::open(&path).expect("open");
        assert!(matches!(
            source.read_chapter(1),
            Err(AdapterError::LimitExceeded(_))
        ));
    }

    #[test]
    fn leaves_out_non_linear_spine_items() {
        let mut builder = ZipBuilder::new();
        builder.stored("mimetype", EPUB_MIMETYPE.as_bytes());
        builder.stored(
            "META-INF/container.xml",
            br#"<container><rootfiles><rootfile full-path="c.opf"/></rootfiles></container>"#,
        );
        builder.stored(
            "c.opf",
            br#"<package><metadata><dc:title>T</dc:title></metadata><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="b.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/><itemref idref="b" linear="no"/></spine></package>"#,
        );
        builder.stored("a.xhtml", b"<html><body>A</body></html>");
        builder.stored("b.xhtml", b"<html><body>B</body></html>");
        let (_dir, path) = write_epub(&builder);
        let source = EpubSource::open(&path).expect("open");
        assert_eq!(source.chapter_count(), 1);
        assert_eq!(source.read_chapter(1).expect("chapter").href, "a.xhtml");
    }

    #[test]
    fn epub2_falls_back_to_ncx() {
        let mut builder = ZipBuilder::new();
        builder.stored("mimetype", EPUB_MIMETYPE.as_bytes());
        builder.stored(
            "META-INF/container.xml",
            br#"<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>"#,
        );
        builder.stored(
            "OPS/book.opf",
            br#"<package version="2.0"><metadata><dc:title>Eski</dc:title></metadata><manifest><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest><spine toc="ncx"><itemref idref="c"/></spine></package>"#,
        );
        builder.stored(
            "OPS/toc.ncx",
            r#"<ncx><navMap><navPoint><navLabel><text>Bölüm</text></navLabel><content src="c.xhtml#x"/><navPoint><navLabel><text>Alt</text></navLabel><content src="c.xhtml#y"/></navPoint></navPoint></navMap></ncx>"#
                .as_bytes(),
        );
        builder.stored("OPS/c.xhtml", b"<html><body>Metin</body></html>");
        let (_dir, path) = write_epub(&builder);
        let source = EpubSource::open(&path).expect("open");
        assert_eq!(source.outline().len(), 2);
        assert_eq!(source.outline()[1].level, 2);
        assert_eq!(source.outline()[1].fragment.as_deref(), Some("y"));
    }

    #[test]
    fn rejects_path_escape_and_external_manifest_hrefs() {
        for href in [
            "../../x.xhtml",
            "/abs.xhtml",
            "https://evil.example/x.xhtml",
        ] {
            let mut builder = ZipBuilder::new();
            builder.stored("mimetype", EPUB_MIMETYPE.as_bytes());
            builder.stored(
                "META-INF/container.xml",
                br#"<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>"#,
            );
            builder.stored(
                "OPS/book.opf",
                format!(
                    r#"<package><metadata><dc:title>T</dc:title></metadata><manifest><item id="c" href="{href}" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>"#
                )
                .as_bytes(),
            );
            let (_dir, path) = write_epub(&builder);
            assert_eq!(
                EpubSource::open(&path).unwrap_err().code(),
                "invalid-archive",
                "{href}"
            );
        }
    }

    #[test]
    fn drm_is_an_explicit_error_but_font_obfuscation_only_skips_the_font() {
        let mut drm = epub3();
        drm.stored(
            "META-INF/encryption.xml",
            br#"<encryption><EncryptedData><EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes256-cbc"/><CipherData><CipherReference URI="OEBPS/ch1.xhtml"/></CipherData></EncryptedData></encryption>"#,
        );
        let (_dir, path) = write_epub(&drm);
        assert_eq!(
            EpubSource::open(&path).unwrap_err().code(),
            "encrypted-epub"
        );

        let mut font = epub3();
        font.stored(
            "META-INF/encryption.xml",
            br#"<encryption><EncryptedData><EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/><CipherData><CipherReference URI="OEBPS/fonts/a.otf"/></CipherData></EncryptedData></encryption>"#,
        );
        font.stored("OEBPS/fonts/a.otf", b"font bytes");
        let (_dir, path) = write_epub(&font);
        let source = EpubSource::open(&path).expect("font obfuscation opens");
        assert_eq!(source.skipped_fonts(), 1);
        assert_eq!(source.chapter_count(), 2);
    }

    #[test]
    fn image_bytes_must_be_a_real_image() {
        let mut builder = ZipBuilder::new();
        builder.stored("mimetype", EPUB_MIMETYPE.as_bytes());
        builder.stored(
            "META-INF/container.xml",
            br#"<container><rootfiles><rootfile full-path="c.opf"/></rootfiles></container>"#,
        );
        builder.stored(
            "c.opf",
            br#"<package><metadata><dc:title>T</dc:title></metadata><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/><item id="i" href="a.png" media-type="image/png"/></manifest><spine><itemref idref="c"/></spine></package>"#,
        );
        builder.stored("c.xhtml", b"<html><body>x</body></html>");
        builder.stored("a.png", b"<html><script>x()</script></html>");
        let (_dir, path) = write_epub(&builder);
        let source = EpubSource::open(&path).expect("open");
        assert!(matches!(
            source.read_image(&source.images()[0].asset_id),
            Err(AdapterError::NotAnImage)
        ));
    }

    /// Synthetic corpus (`node scripts/corpus/generate-epub.mjs --out <dir>`):
    /// skipped if `BS_EPUB_CORPUS` is not set (CI does not generate a corpus).
    #[test]
    fn generated_corpus_profiles_behave_as_documented() {
        let Some(dir) = std::env::var_os("BS_EPUB_CORPUS") else {
            return;
        };
        let dir = std::path::PathBuf::from(dir);
        let open = |name: &str| EpubSource::open(&dir.join(name));

        let three = open("synthetic-epub3.epub").expect("epub3");
        assert_eq!(three.chapter_count(), 5);
        assert_eq!(three.metadata().title.as_deref(), Some("Kızıl Haritacı"));
        assert_eq!(three.metadata().author.as_deref(), Some("S. Dumas"));
        assert_eq!(three.outline().len(), 6);
        assert_eq!(three.images().len(), 1);
        assert_eq!(
            three
                .read_image(&three.images()[0].asset_id)
                .expect("image")
                .mime,
            "image/png"
        );

        // `style.css` is the publisher CSS: it is listed (TS passes it through the allowlist); no fonts.
        assert_eq!(three.styles().len(), 1);
        assert!(three.fonts().is_empty());

        let fonts = open("synthetic-epub-fonts.epub").expect("fonts");
        assert_eq!(fonts.chapter_count(), 2);
        assert_eq!(fonts.fonts().len(), 2);
        assert_eq!(fonts.styles().len(), 1);
        for font in fonts.fonts() {
            let served = fonts.read_asset(&font.asset_id).expect("font bytes");
            assert_eq!(served.mime, "font/woff2");
        }
        let css = fonts.read_asset(&fonts.styles()[0].asset_id).expect("css");
        assert!(
            String::from_utf8(css.bytes)
                .expect("utf-8")
                .contains("@font-face")
        );

        let two = open("synthetic-epub2.epub").expect("epub2");
        assert_eq!(two.chapter_count(), 3);
        assert_eq!(two.outline().len(), 4);
        assert_eq!(two.outline()[1].level, 2);

        let hostile = open("synthetic-epub-hostile.epub").expect("hostile");
        assert_eq!(hostile.chapter_count(), 3);
        let first = hostile.read_chapter(1).expect("first");
        assert!(first.html.contains("<script>"));
        let dev = hostile.read_chapter(2).expect("dev");
        assert!(dev.html.len() > 500 * 1024);

        assert_eq!(
            open("synthetic-epub-encrypted.epub").unwrap_err().code(),
            "encrypted-epub"
        );
    }

    #[test]
    fn safe_reference_rules_reject_escapes_and_schemes() {
        for bad in [
            "../../x",
            "/abs",
            "https://x/y",
            "javascript:alert(1)",
            "%6a%61%76%61%73%63%72%69%70%74%3aalert(1)",
            "%2f%2fevil.example/x",
            "C:/x",
            "..\\x",
            "a\nb",
        ] {
            assert!(resolve_reference("OPS/book.opf", bad).is_err(), "{bad}");
        }
        assert_eq!(
            resolve_reference("OPS/book.opf", "Text/../ch1.xhtml#a")
                .expect("inside")
                .0,
            "OPS/ch1.xhtml"
        );
    }
    /// Publisher font/CSS fixture: two fonts in the OPF (WOFF2 + a fake), one CSS, one obfuscated font.
    fn epub_with_fonts() -> ZipBuilder {
        let mut builder = ZipBuilder::new();
        builder.stored("mimetype", EPUB_MIMETYPE.as_bytes());
        builder.stored(
            "META-INF/container.xml",
            br#"<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>"#,
        );
        builder.stored(
            "OPS/book.opf",
            br#"<package><metadata><dc:title>T</dc:title></metadata><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/><item id="css" href="css/book.css" media-type="text/css"/><item id="f1" href="fonts/a.woff2" media-type="font/woff2"/><item id="f2" href="fonts/fake.ttf" media-type="font/ttf"/><item id="f3" href="fonts/svg.svg" media-type="image/svg+xml"/><item id="f4" href="fonts/hidden.otf" media-type="font/otf"/></manifest><spine><itemref idref="c"/></spine></package>"#,
        );
        builder.stored("OPS/c.xhtml", b"<html><body>x</body></html>");
        builder.stored(
            "OPS/css/book.css",
            "@font-face{font-family:\"Kitap\";src:url(../fonts/a.woff2)} p{text-indent:1em}"
                .as_bytes(),
        );
        builder.stored("OPS/fonts/a.woff2", b"wOF2\x00\x01\x00\x00rest");
        builder.stored("OPS/fonts/fake.ttf", b"<html>not a font</html>");
        builder.stored("OPS/fonts/svg.svg", b"<svg/>");
        builder.stored("OPS/fonts/hidden.otf", b"OTTOxxxx");
        builder.stored(
            "META-INF/encryption.xml",
            br#"<encryption><EncryptedData><EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/><CipherData><CipherReference URI="OPS/fonts/hidden.otf"/></CipherData></EncryptedData></encryption>"#,
        );
        builder
    }

    #[test]
    fn lists_and_serves_manifest_fonts_and_styles_only() {
        let (_dir, path) = write_epub(&epub_with_fonts());
        let source = EpubSource::open(&path).expect("open");
        // Fonts: WOFF2 and the (not yet verified) .ttf are listed; the SVG and the obfuscated one are not.
        let hrefs: Vec<&str> = source
            .fonts()
            .iter()
            .map(|font| font.href.as_str())
            .collect();
        assert_eq!(hrefs, ["OPS/fonts/a.woff2", "OPS/fonts/fake.ttf"]);
        assert_eq!(source.styles().len(), 1);
        assert_eq!(source.styles()[0].href, "OPS/css/book.css");
        assert!(source.images().is_empty());
        assert_eq!(source.skipped_fonts(), 1);

        let font = source
            .read_asset(&source.fonts()[0].asset_id)
            .expect("woff2");
        assert_eq!(font.mime, "font/woff2");
        assert!(font.bytes.starts_with(b"wOF2"));
        // The media type says font but the bytes are not a font: not served.
        assert!(source.read_asset(&source.fonts()[1].asset_id).is_err());
        let style = source
            .read_asset(&source.styles()[0].asset_id)
            .expect("css");
        assert_eq!(style.mime, "text/css; charset=utf-8");
        assert!(
            String::from_utf8(style.bytes)
                .expect("utf-8")
                .contains("text-indent")
        );
        // A chapter, a spine item and a nonexistent id are not served as assets.
        assert!(
            source.read_asset("m0").is_err(),
            "bölüm bir varlık değildir"
        );
        assert!(source.read_asset("no-such").is_err());
    }

    #[test]
    fn oversized_fonts_and_styles_are_left_out_without_failing_the_book() {
        let mut builder = ZipBuilder::new();
        builder.stored("mimetype", EPUB_MIMETYPE.as_bytes());
        builder.stored(
            "META-INF/container.xml",
            br#"<container><rootfiles><rootfile full-path="b.opf"/></rootfiles></container>"#,
        );
        builder.stored(
            "b.opf",
            br#"<package><metadata><dc:title>T</dc:title></metadata><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/><item id="css" href="big.css" media-type="text/css"/><item id="f" href="big.otf" media-type="font/otf"/></manifest><spine><itemref idref="c"/></spine></package>"#,
        );
        builder.stored("c.xhtml", b"<html><body>x</body></html>");
        builder.stored("big.css", &vec![b'a'; (MAX_STYLE_BYTES as usize) + 1]);
        builder.stored("big.otf", &vec![0u8; (MAX_FONT_BYTES as usize) + 1]);
        let (_dir, path) = write_epub(&builder);
        let source = EpubSource::open(&path).expect("the book still opens");
        assert!(source.fonts().is_empty());
        assert!(source.styles().is_empty());
        assert_eq!(source.chapter_count(), 1);
    }
}
