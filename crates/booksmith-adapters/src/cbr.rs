//! CBR (RAR comic archive) `BookSource`.
//!
//! The **same contract** as CBZ (see [`crate::cbz`]): page = image entry (extension + byte
//! signature), natural sorting (`fold()`), unsafe names do not count as pages, nothing is
//! extracted to disk, `ComicInfo.xml` is read. Parsing is done with the `unrar` crate (embedded UnRAR C++
//! source; **read/extract only**, there is no RAR creation; license notice in
//! `docs/legal/THIRD-PARTY-NOTICES.md`).
//!
//! - **Streaming:** on open only headers are listed (no data is decoded); on a page request the archive
//!   is reopened, headers are skipped to the target entry and **only that entry** is read
//!   into memory (≤ 64 MiB). A 500 MB archive is never loaded into memory as a whole.
//!   *In a solid archive* reaching the target requires decoding the earlier entries (UnRAR's
//!   own rule); so in a solid archive page access is proportional to its distance from the start of the archive,
//!   and `ComicInfo.xml` is read on open only if it is among the first entries (or the archive is not solid).
//! - **Memory ceiling:** UnRAR allocates its dictionary window per archive handle, and in a solid archive
//!   that window grows as the target is reached (RAR5 dictionaries can exceed 1 GiB). Concurrent page
//!   requests each opened their own archive, so that memory was multiplied by the request count. Decoding
//!   therefore goes through one process-wide gate (`DECODE_GATE`), decoded pages live in a byte-bounded
//!   LRU ([`PAGE_CACHE_MAX_BYTES`]), and in a solid archive a few following pages are read during the
//!   same pass ([`SOLID_READ_AHEAD_PAGES`]).
//! - **Limits:** ≤ 10 000 entries; ≤ 64 MiB per image entry; declared uncompressed total
//!   ≤ 4 GiB. The declared size is trusted: UnRAR does not produce more data than declared; still,
//!   the number of bytes read is compared with the declared size and the CRC is verified in UnRAR.
//! - **Clear errors:** encrypted archive `encrypted-archive`, multi-volume archive
//!   `multivolume-archive`, corrupt/truncated archive `invalid-archive`, archive without images `no-pages`.
//!   `multivolume-archive`, corrupt/truncated archive `invalid-archive`, image-less archive `no-pages`.

use std::collections::VecDeque;
use std::fs::File;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use unrar::error::{Code, UnrarError, When};
use unrar::{Archive, VolumeInfo};

use crate::AdapterError;
use crate::cbz::{
    ComicMeta, MAX_COMIC_INFO_BYTES, PageImage, has_image_extension, normalize_entry_path,
    parse_comic_info, sniff_image, sort_key,
};
use crate::zip::{MAX_ENTRIES, MAX_ENTRY_BYTES};

// UnRAR (C++) wants `advapi32` on Windows for registry/crypto/ACL functions; the embedded
// `unrar_sys` build script does not declare it and the Rust standard library no longer links it.
// The link directive is carried to every binary that depends on this crate (tests, Tauri shell).
#[cfg(windows)]
#[link(name = "advapi32")]
unsafe extern "C" {}

/// Upper bound on the total of declared uncompressed sizes (RAR bomb): 4 GiB.
pub const MAX_RAR_TOTAL_BYTES: u64 = 4 * 1024 * 1024 * 1024;
/// In a solid archive `ComicInfo.xml` is read on open only if it comes before this position.
const SOLID_COMIC_INFO_MAX_ORDINAL: usize = 8;

/// Byte ceiling of the decoded-page cache (per source): 64 MiB.
pub const PAGE_CACHE_MAX_BYTES: usize = 64 * 1024 * 1024;
/// Entry ceiling of the decoded-page cache (per source).
pub const PAGE_CACHE_MAX_ENTRIES: usize = 12;
/// Pages read after the target during the same pass in a solid archive (avoids O(n²) sequential reads).
pub const SOLID_READ_AHEAD_PAGES: usize = 2;
/// Only one RAR decode runs at a time process-wide, so UnRAR's window memory (which can be as large
/// as the dictionary) is not multiplied by concurrent requests.
static DECODE_GATE: Mutex<()> = Mutex::new(());

/// LRU bounded by bytes: the newest entry is at the back. A single entry over the ceiling is not kept.
#[derive(Debug, Default)]
struct PageCache {
    entries: VecDeque<(usize, Vec<u8>)>,
    total: usize,
}

impl PageCache {
    fn get(&mut self, page: usize) -> Option<Vec<u8>> {
        let index = self.entries.iter().position(|(p, _)| *p == page)?;
        let entry = self.entries.remove(index)?;
        let bytes = entry.1.clone();
        self.entries.push_back(entry);
        Some(bytes)
    }

    #[cfg(test)]
    fn contains(&self, page: usize) -> bool {
        self.entries.iter().any(|(p, _)| *p == page)
    }

    fn insert(&mut self, page: usize, bytes: Vec<u8>) {
        if bytes.len() > PAGE_CACHE_MAX_BYTES {
            return;
        }
        if let Some(index) = self.entries.iter().position(|(p, _)| *p == page)
            && let Some((_, old)) = self.entries.remove(index)
        {
            self.total -= old.len();
        }
        self.total += bytes.len();
        self.entries.push_back((page, bytes));
        while self.entries.len() > PAGE_CACHE_MAX_ENTRIES || self.total > PAGE_CACHE_MAX_BYTES {
            let Some((_, evicted)) = self.entries.pop_front() else {
                break;
            };
            self.total -= evicted.len();
        }
    }
}

/// One archive entry target (`read_entries`).
struct Target<'a> {
    ordinal: usize,
    name: Option<&'a str>,
    size: u64,
}

/// Is it the `Rar!\x1A\x07` signature (RAR4 `..\x00`, RAR5 `..\x01\x00`)?
pub fn has_rar_signature(head: &[u8]) -> bool {
    head.starts_with(b"Rar!\x1A\x07")
}

/// An opened CBR: header directory + ordered page list. The file is reopened for each decode pass.
#[derive(Debug)]
pub struct CbrSource {
    path: PathBuf,
    /// Ordered page → header order within the archive (directories are counted).
    pages: Vec<usize>,
    /// Declared uncompressed size of the ordered pages.
    sizes: Vec<u64>,
    /// Normalized names of the ordered pages.
    names: Vec<String>,
    meta: ComicMeta,
    skipped: usize,
    solid: bool,
    cache: Mutex<PageCache>,
    /// Number of passes in which the archive was reopened and decoded (cache hits do not count).
    decodes: AtomicUsize,
}

struct Candidate {
    key: Vec<Vec<crate::cbz::Token>>,
    name: String,
    ordinal: usize,
    size: u64,
}

impl CbrSource {
    /// Opens the archive: lists headers, filters and sorts pages, reads `ComicInfo.xml`.
    pub fn open(path: &Path) -> Result<Self, AdapterError> {
        // Report file access errors (missing, permission) with their own codes; UnRAR only says "could not open".
        drop(File::open(path)?);

        let archive = Archive::new(path)
            .open_for_listing()
            .map_err(|error| map_unrar(&error))?;
        if archive.volume_info() != VolumeInfo::None {
            return Err(AdapterError::MultiVolumeArchive);
        }
        let solid = archive.is_solid();

        let mut candidates: Vec<Candidate> = Vec::new();
        let mut info_entry: Option<(usize, usize, u64)> = None; // (depth, order, size)
        let mut skipped = 0usize;
        let mut total: u64 = 0;
        for (ordinal, header) in archive.enumerate() {
            if ordinal >= MAX_ENTRIES {
                return Err(AdapterError::LimitExceeded("too many entries"));
            }
            let header = header.map_err(|error| map_unrar(&error))?;
            if header.is_directory() {
                continue;
            }
            if header.is_encrypted() {
                return Err(AdapterError::EncryptedArchive);
            }
            if header.is_split() {
                return Err(AdapterError::MultiVolumeArchive);
            }
            total = total.saturating_add(header.unpacked_size);
            if total > MAX_RAR_TOTAL_BYTES {
                return Err(AdapterError::LimitExceeded("unpacked size"));
            }
            let Some(normalized) = normalize_entry_path(&header.filename.to_string_lossy()) else {
                skipped += 1;
                continue;
            };
            let file_name = normalized.rsplit('/').next().unwrap_or(&normalized);
            if file_name.eq_ignore_ascii_case("comicinfo.xml") {
                let depth = normalized.matches('/').count();
                if info_entry.is_none_or(|(best, _, _)| depth < best) {
                    info_entry = Some((depth, ordinal, header.unpacked_size));
                }
                continue;
            }
            if !has_image_extension(file_name) {
                continue;
            }
            if header.unpacked_size > MAX_ENTRY_BYTES {
                return Err(AdapterError::LimitExceeded("entry too large"));
            }
            candidates.push(Candidate {
                key: sort_key(&normalized),
                name: normalized,
                ordinal,
                size: header.unpacked_size,
            });
        }
        if candidates.is_empty() {
            return Err(AdapterError::NoPages);
        }
        candidates.sort_by(|a, b| {
            a.key
                .cmp(&b.key)
                .then_with(|| a.name.cmp(&b.name))
                .then(a.ordinal.cmp(&b.ordinal))
        });

        let meta = match info_entry {
            Some((_, ordinal, size))
                if size <= MAX_COMIC_INFO_BYTES
                    && (!solid || ordinal < SOLID_COMIC_INFO_MAX_ORDINAL) =>
            {
                read_entry(path, ordinal, None, size)
                    .map(|bytes| parse_comic_info(&bytes))
                    .unwrap_or_default()
            }
            _ => ComicMeta::default(),
        };

        Ok(Self {
            path: path.to_path_buf(),
            pages: candidates.iter().map(|c| c.ordinal).collect(),
            sizes: candidates.iter().map(|c| c.size).collect(),
            names: candidates.into_iter().map(|c| c.name).collect(),
            meta,
            skipped,
            solid,
            cache: Mutex::new(PageCache::default()),
            decodes: AtomicUsize::new(0),
        })
    }

    /// Page count (≥ 1).
    pub fn page_count(&self) -> usize {
        self.pages.len()
    }

    /// Normalized archive name of the 0-based page.
    pub fn page_name(&self, page: usize) -> Option<&str> {
        self.names.get(page).map(String::as_str)
    }

    /// `ComicInfo.xml` metadata (default if missing).
    pub fn metadata(&self) -> &ComicMeta {
        &self.meta
    }

    /// Number of entries not counted as pages due to an unsafe name.
    pub fn skipped_unsafe_entries(&self) -> usize {
        self.skipped
    }

    /// Reads the image of the 0-based page (size and CRC are checked; page data is cached).
    pub fn read_page(&self, page: usize) -> Result<PageImage, AdapterError> {
        let ordinal = *self.pages.get(page).ok_or(AdapterError::PageOutOfRange)?;
        if let Some(bytes) = self.cached(page) {
            return image_of(bytes);
        }
        let _gate = DECODE_GATE.lock().unwrap_or_else(|e| e.into_inner());
        // While waiting for the gate another request may have decoded the same page.
        if let Some(bytes) = self.cached(page) {
            return image_of(bytes);
        }
        // The target plus, in a solid archive only, the following pages in archive order.
        let mut wanted: Vec<(usize, usize)> = vec![(ordinal, page)];
        if self.solid {
            let mut budget = PAGE_CACHE_MAX_BYTES / 2;
            for next in (page + 1)..=(page + SOLID_READ_AHEAD_PAGES) {
                let (Some(&next_ordinal), Some(&size)) =
                    (self.pages.get(next), self.sizes.get(next))
                else {
                    break;
                };
                let size = usize::try_from(size).unwrap_or(usize::MAX);
                if next_ordinal <= ordinal || size > budget || self.cached(next).is_some() {
                    continue;
                }
                budget -= size;
                wanted.push((next_ordinal, next));
            }
            wanted.sort_unstable();
        }
        let targets: Vec<Target<'_>> = wanted
            .iter()
            .map(|&(o, p)| Target {
                ordinal: o,
                name: self.names.get(p).map(String::as_str),
                size: self.sizes.get(p).copied().unwrap_or(0),
            })
            .collect();
        self.decodes.fetch_add(1, Ordering::Relaxed);
        let decoded = read_entries(&self.path, &targets)?;
        let mut result = None;
        for (&(_, p), bytes) in wanted.iter().zip(decoded) {
            if p == page {
                result = Some(bytes.clone());
            }
            if sniff_image(&bytes).is_some()
                && let Ok(mut cache) = self.cache.lock()
            {
                cache.insert(p, bytes);
            }
        }
        image_of(result.ok_or(AdapterError::InvalidArchive("entry missing"))?)
    }

    /// Is the archive solid?
    pub fn is_solid(&self) -> bool {
        self.solid
    }

    /// Number of passes in which the archive was opened for decoding (cache hits do not count).
    pub fn decode_passes(&self) -> usize {
        self.decodes.load(Ordering::Relaxed)
    }

    fn cached(&self, page: usize) -> Option<Vec<u8>> {
        self.cache.lock().ok()?.get(page)
    }
}

fn image_of(bytes: Vec<u8>) -> Result<PageImage, AdapterError> {
    let mime = sniff_image(&bytes).ok_or(AdapterError::NotAnImage)?;
    Ok(PageImage { mime, bytes })
}

/// Opens the `ordinal`-th header (directories are counted) and reads the data in memory (one target).
fn read_entry(
    path: &Path,
    ordinal: usize,
    expected_name: Option<&str>,
    expected_size: u64,
) -> Result<Vec<u8>, AdapterError> {
    let target = Target {
        ordinal,
        name: expected_name,
        size: expected_size,
    };
    let _gate = DECODE_GATE.lock().unwrap_or_else(|e| e.into_inner());
    read_entries(path, &[target])?
        .pop()
        .ok_or(AdapterError::InvalidArchive("entry missing"))
}

/// Reads the given target headers in ascending order during one pass; entries in between are skipped
/// (their data is not loaded into memory). If a header name/size does not match the one at open, the
/// archive has changed: `invalid-archive`. The returned order follows `targets`.
fn read_entries(path: &Path, targets: &[Target<'_>]) -> Result<Vec<Vec<u8>>, AdapterError> {
    let mut cursor = Archive::new(path)
        .open_for_processing()
        .map_err(|error| map_unrar(&error))?;
    let mut out = Vec::with_capacity(targets.len());
    let mut index = 0usize;
    while out.len() < targets.len() {
        let Some(entry) = cursor.read_header().map_err(|error| map_unrar(&error))? else {
            return Err(AdapterError::InvalidArchive("entry missing"));
        };
        let target = &targets[out.len()];
        if index == target.ordinal {
            let header = entry.entry();
            if header.is_encrypted() {
                return Err(AdapterError::EncryptedArchive);
            }
            if header.is_split() {
                return Err(AdapterError::MultiVolumeArchive);
            }
            let name_matches = target.name.is_none_or(|expected| {
                normalize_entry_path(&header.filename.to_string_lossy()).as_deref()
                    == Some(expected)
            });
            if header.unpacked_size != target.size
                || header.unpacked_size > MAX_ENTRY_BYTES
                || !name_matches
            {
                return Err(AdapterError::InvalidArchive("entry changed"));
            }
            let (data, rest) = entry.read().map_err(|error| map_unrar(&error))?;
            if data.len() as u64 != target.size {
                return Err(AdapterError::InvalidArchive("entry size mismatch"));
            }
            out.push(data);
            cursor = rest;
        } else {
            cursor = entry.skip().map_err(|error| map_unrar(&error))?;
        }
        index += 1;
    }
    Ok(out)
}

/// Maps an UnRAR error to a stable adapter error (no raw message/path leaks).
fn map_unrar(error: &UnrarError) -> AdapterError {
    match (error.code, error.when) {
        (Code::MissingPassword | Code::BadPassword, _) => AdapterError::EncryptedArchive,
        (Code::NoMemory, _) => AdapterError::LimitExceeded("memory"),
        // The next volume could not be opened: the archive is multi-part.
        (Code::EOpen, When::Process) => AdapterError::MultiVolumeArchive,
        // An unknown format at open means "unknown encryption" in UnRAR.
        (Code::UnknownFormat, When::Open) => AdapterError::EncryptedArchive,
        (Code::UnknownFormat, _) => AdapterError::UnsupportedArchive("unknown rar format"),
        (Code::EOpen | Code::ERead | Code::EClose, _) => {
            AdapterError::Io(io::Error::other("rar read error"))
        }
        (Code::BadArchive, _) => AdapterError::InvalidArchive("not a rar archive"),
        (Code::BadData, _) => AdapterError::InvalidArchive("corrupt rar data"),
        _ => AdapterError::InvalidArchive("rar error"),
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use super::*;
    use crate::testutil::{RarBuilder, tiny_png};

    fn write(builder: &RarBuilder, version: RarVersion) -> (tempfile::TempDir, PathBuf) {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("kitap.cbr");
        let mut file = File::create(&path).expect("create");
        file.write_all(&builder.finish(version)).expect("write");
        (dir, path)
    }

    use crate::testutil::RarVersion;

    const BOTH: [RarVersion; 2] = [RarVersion::Rar4, RarVersion::Rar5];

    fn names(source: &CbrSource) -> Vec<String> {
        (0..source.page_count())
            .map(|page| source.page_name(page).expect("name").to_owned())
            .collect()
    }

    #[test]
    fn pages_are_sorted_naturally_and_served_one_by_one() {
        for version in BOTH {
            let png = tiny_png();
            let mut builder = RarBuilder::new();
            builder.file("Chapter 10/002.png", &png);
            builder.file("Chapter 10/001.png", &png);
            builder.file("Chapter 2/page10.png", &png);
            builder.file("Chapter 2/page2.png", &png);
            builder.file("Chapter 2/page1.PNG", &png);
            builder.file("notes.txt", b"hello");
            let (_dir, path) = write(&builder, version);
            let source = CbrSource::open(&path).expect("open");
            assert_eq!(
                names(&source),
                [
                    "Chapter 2/page1.PNG",
                    "Chapter 2/page2.png",
                    "Chapter 2/page10.png",
                    "Chapter 10/001.png",
                    "Chapter 10/002.png",
                ],
                "{version:?}"
            );
            for page in 0..source.page_count() {
                let image = source.read_page(page).expect("page");
                assert_eq!(image.mime, "image/png");
                assert_eq!(image.bytes, png);
            }
            assert!(matches!(
                source.read_page(99),
                Err(AdapterError::PageOutOfRange)
            ));
        }
    }

    #[test]
    fn hostile_names_directories_and_non_images_are_not_pages() {
        for version in BOTH {
            let png = tiny_png();
            let mut builder = RarBuilder::new();
            builder.file("good/001.png", &png);
            builder.file("../evil.png", &png);
            builder.file("__MACOSX/good/._001.png", &png);
            builder.file("good/.hidden.png", &png);
            builder.file("script.svg", b"<svg onload='x()'/>");
            builder.directory("dir");
            let (_dir, path) = write(&builder, version);
            let source = CbrSource::open(&path).expect("open");
            assert_eq!(names(&source), ["good/001.png"], "{version:?}");
            assert_eq!(source.skipped_unsafe_entries(), 3, "{version:?}");
            // A directory header shifts the sequence number; the page still reads the right entry.
            assert_eq!(source.read_page(0).expect("page").bytes, png);
        }
    }

    #[test]
    fn comic_info_is_read_for_title_author_and_direction() {
        for version in BOTH {
            let png = tiny_png();
            let mut builder = RarBuilder::new();
            builder.file(
                "ComicInfo.xml",
                "<ComicInfo><Series>Haritacı</Series><Number>2</Number><Writer>S. Dumas</Writer>\
                  <Manga>YesAndRightToLeft</Manga></ComicInfo>"
                    .as_bytes(),
            );
            builder.file("001.png", &png);
            let (_dir, path) = write(&builder, version);
            let source = CbrSource::open(&path).expect("open");
            let meta = source.metadata();
            assert_eq!(meta.title.as_deref(), Some("Haritacı #2"), "{version:?}");
            assert_eq!(meta.author.as_deref(), Some("S. Dumas"));
            assert!(meta.right_to_left);
        }
    }

    #[test]
    fn archives_without_images_have_no_pages() {
        for version in BOTH {
            let mut builder = RarBuilder::new();
            builder.file("readme.txt", b"no images");
            let (_dir, path) = write(&builder, version);
            assert!(matches!(CbrSource::open(&path), Err(AdapterError::NoPages)));
            let empty = RarBuilder::new();
            let (_dir2, path2) = write(&empty, version);
            assert!(matches!(
                CbrSource::open(&path2),
                Err(AdapterError::NoPages)
            ));
        }
    }

    #[test]
    fn encrypted_entries_are_rejected_with_a_clear_error() {
        for version in BOTH {
            let png = tiny_png();
            let mut builder = RarBuilder::new();
            builder.file("001.png", &png);
            builder.encrypted_file("002.png", &png);
            let (_dir, path) = write(&builder, version);
            let error = CbrSource::open(&path).expect_err("encrypted");
            assert!(
                matches!(error, AdapterError::EncryptedArchive),
                "{version:?}: {error:?}"
            );
            assert_eq!(error.code(), "encrypted-archive");
        }
    }

    #[test]
    fn multi_volume_archives_are_rejected_with_a_clear_error() {
        for version in BOTH {
            let png = tiny_png();
            let mut builder = RarBuilder::new();
            builder.file("001.png", &png);
            builder.volume();
            let (_dir, path) = write(&builder, version);
            let error = CbrSource::open(&path).expect_err("volume");
            assert!(
                matches!(error, AdapterError::MultiVolumeArchive),
                "{version:?}: {error:?}"
            );
            assert_eq!(error.code(), "multivolume-archive");
        }
    }

    #[test]
    fn corrupt_and_truncated_archives_are_invalid_not_panics() {
        for version in BOTH {
            let png = tiny_png();
            let mut builder = RarBuilder::new();
            builder.file("001.png", &png);
            builder.file("002.png", &png);
            let bytes = builder.finish(version);
            let dir = tempfile::tempdir().expect("temp dir");

            // Random bytes (no signature).
            let garbage = dir.path().join("cop.cbr");
            std::fs::write(&garbage, b"this is definitely not a rar archive at all").expect("w");
            let error = CbrSource::open(&garbage).expect_err("garbage");
            assert!(
                matches!(
                    error,
                    AdapterError::InvalidArchive(_) | AdapterError::UnsupportedArchive(_)
                ),
                "{version:?}: {error:?}"
            );

            // Truncated archive: signature and first header present, data cut off.
            let truncated = dir.path().join("kesik.cbr");
            std::fs::write(&truncated, &bytes[..bytes.len() * 2 / 3]).expect("w");
            // Either an explicit error at open or at page read; never a panic/infinite loop.
            match CbrSource::open(&truncated) {
                Err(error) => assert!(
                    matches!(error, AdapterError::InvalidArchive(_) | AdapterError::Io(_)),
                    "{version:?}: {error:?}"
                ),
                Ok(source) => {
                    for page in 0..source.page_count() {
                        let _ = source.read_page(page);
                    }
                }
            }

            // Corrupt data: the CRC does not match.
            let mut flipped = bytes.clone();
            let last = flipped.len() - 40;
            flipped[last] ^= 0xFF;
            let corrupt = dir.path().join("bozuk.cbr");
            std::fs::write(&corrupt, &flipped).expect("w");
            if let Ok(source) = CbrSource::open(&corrupt) {
                for page in 0..source.page_count() {
                    let _ = source.read_page(page);
                }
            }
        }
    }

    #[test]
    fn declared_sizes_over_the_limits_are_refused_before_any_decode() {
        let png = tiny_png();
        // A single image, declared size 65 MiB (> the 64 MiB entry limit): does not open.
        let mut builder = RarBuilder::new();
        builder.file("001.png", &png);
        builder.declare_size("001.png", 65 * 1024 * 1024);
        let (_dir, path) = write(&builder, RarVersion::Rar5);
        assert!(matches!(
            CbrSource::open(&path),
            Err(AdapterError::LimitExceeded(_))
        ));

        // The total declared size exceeds 4 GiB (each one reasonable on its own).
        let mut builder = RarBuilder::new();
        for index in 0..70 {
            let name = format!("{index:03}.png");
            builder.file(&name, &png);
            builder.declare_size(&name, 63 * 1024 * 1024);
        }
        let (_dir2, path2) = write(&builder, RarVersion::Rar5);
        assert!(matches!(
            CbrSource::open(&path2),
            Err(AdapterError::LimitExceeded(_))
        ));
    }

    #[test]
    fn repeated_page_requests_are_served_from_the_bounded_cache() {
        let mut builder = RarBuilder::new();
        for index in 0..40 {
            let mut png = tiny_png();
            png.extend_from_slice(&[index as u8; 64]);
            builder.file(&format!("{index:03}.png"), &png);
        }
        let (_dir, path) = write(&builder, RarVersion::Rar5);
        let source = CbrSource::open(&path).expect("open");
        let first = source.read_page(5).expect("page");
        let passes = source.decode_passes();
        assert_eq!(passes, 1);
        for _ in 0..10 {
            assert_eq!(source.read_page(5).expect("page").bytes, first.bytes);
        }
        assert_eq!(
            source.decode_passes(),
            passes,
            "cache hits must not reopen the archive"
        );
        // Ceiling: reading many pages still keeps the entry count and total bytes bounded.
        for page in 0..40 {
            source.read_page(page).expect("page");
        }
        let cache = source.cache.lock().expect("lock");
        assert!(cache.entries.len() <= PAGE_CACHE_MAX_ENTRIES);
        assert!(cache.total <= PAGE_CACHE_MAX_BYTES);
    }

    #[test]
    fn the_page_cache_evicts_by_bytes_and_drops_oversized_entries() {
        let mut cache = PageCache::default();
        let chunk = PAGE_CACHE_MAX_BYTES / 4 + 1;
        for page in 0..8 {
            cache.insert(page, vec![0u8; chunk]);
            assert!(cache.total <= PAGE_CACHE_MAX_BYTES);
        }
        assert_eq!(cache.entries.len(), 3);
        assert!(cache.get(7).is_some() && cache.get(0).is_none());
        cache.insert(99, vec![0u8; PAGE_CACHE_MAX_BYTES + 1]);
        assert!(!cache.contains(99));
    }

    #[test]
    fn concurrent_requests_for_one_page_decode_once() {
        let png = tiny_png();
        let mut builder = RarBuilder::new();
        for index in 0..6 {
            builder.file(&format!("{index:03}.png"), &png);
        }
        let (_dir, path) = write(&builder, RarVersion::Rar5);
        let source = std::sync::Arc::new(CbrSource::open(&path).expect("open"));
        let handles: Vec<_> = (0..8)
            .map(|_| {
                let source = std::sync::Arc::clone(&source);
                std::thread::spawn(move || source.read_page(3).expect("page").bytes.len())
            })
            .collect();
        for handle in handles {
            assert_eq!(handle.join().expect("join"), png.len());
        }
        assert_eq!(source.decode_passes(), 1);
    }

    #[test]
    fn a_missing_file_reports_the_io_error() {
        let dir = tempfile::tempdir().expect("temp dir");
        let error = CbrSource::open(&dir.path().join("yok.cbr")).expect_err("missing");
        assert_eq!(error.code(), "missing-file");
    }

    #[test]
    fn the_source_file_is_never_modified() {
        let png = tiny_png();
        let mut builder = RarBuilder::new();
        builder.file("001.png", &png);
        let (_dir, path) = write(&builder, RarVersion::Rar5);
        let before = std::fs::read(&path).expect("read");
        let source = CbrSource::open(&path).expect("open");
        source.read_page(0).expect("page");
        assert_eq!(std::fs::read(&path).expect("read"), before);
    }
}
