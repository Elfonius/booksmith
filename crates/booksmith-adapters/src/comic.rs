//! Comic archive `BookSource`: CBZ (ZIP) or CBR (RAR), **chosen by byte signature**.
//!
//! The extension is not trusted: in the wild many `.cbr` files are really ZIP and `.cbz` files are RAR.
//! If the first bytes are `Rar!\x1A\x07` it is RAR, otherwise the ZIP path is tried (if it is not
//! ZIP either: `invalid-archive`). This type carries the surface shared by both sources; the Tauri layer and
//! the `bsasset` cache know only this.

use std::fs::File;
use std::io::Read;
use std::path::Path;

use crate::AdapterError;
use crate::cbr::{CbrSource, has_rar_signature};
use crate::cbz::{CbzSource, ComicMeta, PageImage};

/// An opened comic archive.
#[derive(Debug)]
pub enum ComicSource {
    Cbz(CbzSource),
    Cbr(CbrSource),
}

impl ComicSource {
    /// Opens the archive according to its signature.
    pub fn open(path: &Path) -> Result<Self, AdapterError> {
        let mut head = [0u8; 8];
        let mut file = File::open(path)?;
        let mut filled = 0;
        while filled < head.len() {
            let count = file.read(&mut head[filled..])?;
            if count == 0 {
                break;
            }
            filled += count;
        }
        drop(file);
        if has_rar_signature(&head[..filled]) {
            CbrSource::open(path).map(Self::Cbr)
        } else {
            CbzSource::open(path).map(Self::Cbz)
        }
    }

    /// Page count (>= 1).
    pub fn page_count(&self) -> usize {
        match self {
            Self::Cbz(source) => source.page_count(),
            Self::Cbr(source) => source.page_count(),
        }
    }

    /// Normalized archive name of the 0-based page.
    pub fn page_name(&self, page: usize) -> Option<&str> {
        match self {
            Self::Cbz(source) => source.page_name(page),
            Self::Cbr(source) => source.page_name(page),
        }
    }

    /// `ComicInfo.xml` metadata.
    pub fn metadata(&self) -> &ComicMeta {
        match self {
            Self::Cbz(source) => source.metadata(),
            Self::Cbr(source) => source.metadata(),
        }
    }

    /// Number of entries not counted as pages because of an unsafe name.
    pub fn skipped_unsafe_entries(&self) -> usize {
        match self {
            Self::Cbz(source) => source.skipped_unsafe_entries(),
            Self::Cbr(source) => source.skipped_unsafe_entries(),
        }
    }

    /// Is this a solid RAR? Page access is then proportional to distance from the archive start
    /// (used for diagnostics).
    pub fn is_solid_rar(&self) -> bool {
        matches!(self, Self::Cbr(source) if source.is_solid())
    }

    /// Reads the image of the 0-based page.
    pub fn read_page(&self, page: usize) -> Result<PageImage, AdapterError> {
        match self {
            Self::Cbz(source) => source.read_page(page),
            Self::Cbr(source) => source.read_page(page),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use super::*;
    use crate::testutil::{RarBuilder, RarVersion, ZipBuilder, tiny_png};

    #[test]
    fn the_signature_decides_not_the_extension() {
        let png = tiny_png();
        let dir = tempfile::tempdir().expect("temp dir");

        let mut zip = ZipBuilder::new();
        zip.stored("001.png", &png);
        let zip_as_cbr = dir.path().join("zip-ama.cbr");
        File::create(&zip_as_cbr)
            .and_then(|mut f| f.write_all(&zip.finish()))
            .expect("write");
        assert!(matches!(
            ComicSource::open(&zip_as_cbr).expect("zip"),
            ComicSource::Cbz(_)
        ));

        let mut rar = RarBuilder::new();
        rar.file("001.png", &png);
        let rar_as_cbz = dir.path().join("rar-ama.cbz");
        File::create(&rar_as_cbz)
            .and_then(|mut f| f.write_all(&rar.finish(RarVersion::Rar5)))
            .expect("write");
        let source = ComicSource::open(&rar_as_cbz).expect("rar");
        assert!(matches!(source, ComicSource::Cbr(_)));
        assert_eq!(source.page_count(), 1);
        assert_eq!(source.read_page(0).expect("page").bytes, png);
    }

    #[test]
    fn unknown_bytes_are_an_invalid_archive() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("cop.cbr");
        std::fs::write(&path, b"not an archive").expect("write");
        let error = ComicSource::open(&path).expect_err("invalid");
        assert_eq!(error.code(), "invalid-archive");
    }
}
