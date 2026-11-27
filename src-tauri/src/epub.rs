//! EPUB commands: `epub_info` and `epub_chapter` (the format-adding pattern).
//!
//! Rust recognizes the archive once (OPF, spine, nav/NCX, manifest images) and
//! supplies the open-time info; chapter XHTML arrives **one at a time** over typed IPC. The whole
//! book is not sent to the frontend. Images flow through `bsasset` by manifest id
//! (`/book/<id>/asset/<asset_id>`). The file path is not carried to the UI.
//!
//! The opened source is held in a single-entry cache (id + size + modification
//! time); turning chapters does not re-parse the archive at every step.
//!
//! Error codes are stable: `invalid-argument`, `not-found`, `unsupported-format`,
//! `missing-file`, `invalid-archive`, `unsupported-archive`, `archive-limit`,
//! `encrypted-epub`, `no-chapters`, `io-error`, `internal`. Messages carry no path.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::SystemTime;

use booksmith_adapters::epub::EpubSource;
use booksmith_core::ipc::{
    EpubAsset, EpubChapter, EpubChapterSummary, EpubHeading, EpubImage, EpubInfo, IpcError,
};
use booksmith_store::books::book_by_id;
use rusqlite::Connection;
use tauri::State;

use crate::library::{AppState, make_ipc_error, run_blocking, valid_book_id, with_db};
use crate::paths::long_path;

/// The opened EPUB in the cache: reopened if the file changes.
struct CachedEpub {
    id: String,
    len: u64,
    modified: Option<SystemTime>,
    source: Arc<EpubSource>,
}

/// Single-entry EPUB source cache (same as the `TextCache` pattern).
#[derive(Clone, Default)]
pub struct EpubCache {
    entry: Arc<Mutex<Option<CachedEpub>>>,
}

impl EpubCache {
    fn source(&self, id: &str, path: &str) -> Result<Arc<EpubSource>, IpcError> {
        let resolved: PathBuf = long_path(Path::new(path));
        let metadata = std::fs::metadata(&resolved).map_err(|error| {
            let code = if error.kind() == std::io::ErrorKind::NotFound {
                "missing-file"
            } else {
                "io-error"
            };
            make_ipc_error(code, user_message(code))
        })?;
        let (len, modified) = (metadata.len(), metadata.modified().ok());
        if let Ok(guard) = self.entry.lock()
            && let Some(cached) = guard.as_ref()
            && cached.id == id
            && cached.len == len
            && cached.modified == modified
        {
            return Ok(Arc::clone(&cached.source));
        }
        let source = Arc::new(EpubSource::open(&resolved).map_err(|error| {
            let code = error.code();
            make_ipc_error(code, user_message(code))
        })?);
        let mut guard = self.entry.lock().unwrap_or_else(PoisonError::into_inner);
        *guard = Some(CachedEpub {
            id: id.to_owned(),
            len,
            modified,
            source: Arc::clone(&source),
        });
        Ok(source)
    }
}

fn user_message(code: &str) -> &'static str {
    match code {
        "missing-file" => "The file does not exist or cannot be read.",
        "invalid-archive" => "The EPUB file is damaged or is not a valid EPUB.",
        "unsupported-archive" => "The EPUB uses an unsupported feature.",
        "archive-limit" => "The EPUB exceeds a safety limit.",
        "encrypted-epub" => "This EPUB is encrypted (DRM) and cannot be opened.",
        "no-chapters" => "The EPUB has no readable chapters.",
        "unsupported-format" => "The file format is not supported.",
        _ => "The EPUB could not be read.",
    }
}

/// Reads the book's `file_path` and format from the DB; `unsupported-format` if it is not an EPUB.
pub fn epub_path_in(conn: &Connection, id: &str) -> Result<String, IpcError> {
    if !valid_book_id(id) {
        return Err(make_ipc_error(
            "invalid-argument",
            "The book id is not valid.",
        ));
    }
    let book = book_by_id(conn, id)
        .map_err(|_| make_ipc_error("internal", "The library is unavailable."))?
        .ok_or_else(|| make_ipc_error("not-found", "The book is not in the library."))?;
    if book.format != "epub" {
        return Err(make_ipc_error(
            "unsupported-format",
            user_message("unsupported-format"),
        ));
    }
    Ok(book.file_path)
}

/// Produces the open-time info (file I/O; called outside the DB lock).
pub fn epub_info_for_path(cache: &EpubCache, id: &str, path: &str) -> Result<EpubInfo, IpcError> {
    let source = cache.source(id, path)?;
    let meta = source.metadata();
    Ok(EpubInfo {
        chapter_count: u32::try_from(source.chapter_count()).unwrap_or(u32::MAX),
        title: meta.title.clone(),
        author: meta.author.clone(),
        language: meta.language.clone(),
        chapters: source
            .chapters()
            .iter()
            .map(|chapter| EpubChapterSummary {
                spine: chapter.spine,
                href: chapter.href.clone(),
                byte_size: chapter.byte_size,
            })
            .collect(),
        outline: source
            .outline()
            .iter()
            .map(|heading| EpubHeading {
                level: heading.level,
                title: heading.title.clone(),
                spine: heading.spine,
                fragment: heading.fragment.clone(),
            })
            .collect(),
        images: source
            .images()
            .iter()
            .map(|image| EpubImage {
                asset_id: image.asset_id.clone(),
                href: image.href.clone(),
                media_type: image.media_type.clone(),
            })
            .collect(),
        fonts: source.fonts().iter().map(asset_summary).collect(),
        styles: source.styles().iter().map(asset_summary).collect(),
    })
}

fn asset_summary(asset: &booksmith_adapters::epub::EpubAssetInfo) -> EpubAsset {
    EpubAsset {
        asset_id: asset.asset_id.clone(),
        href: asset.href.clone(),
        media_type: asset.media_type.clone(),
    }
}

/// The raw XHTML of a 1-based chapter; `not-found` if out of range.
pub fn epub_chapter_for_path(
    cache: &EpubCache,
    id: &str,
    path: &str,
    spine: u32,
) -> Result<EpubChapter, IpcError> {
    let source = cache.source(id, path)?;
    if spine == 0 {
        return Err(make_ipc_error("not-found", "The chapter is out of range."));
    }
    let chapter = source.read_chapter(spine).map_err(|error| {
        let code = match error {
            booksmith_adapters::AdapterError::PageOutOfRange => "not-found",
            other => other.code(),
        };
        make_ipc_error(code, user_message(code))
    })?;
    Ok(EpubChapter {
        spine: chapter.spine,
        href: chapter.href,
        html: chapter.html,
    })
}

/// The pure core of the `epub_info` command.
pub fn epub_info_in(cache: &EpubCache, conn: &Connection, id: &str) -> Result<EpubInfo, IpcError> {
    let path = epub_path_in(conn, id)?;
    epub_info_for_path(cache, id, &path)
}

/// The pure core of the `epub_chapter` command.
pub fn epub_chapter_in(
    cache: &EpubCache,
    conn: &Connection,
    id: &str,
    spine: u32,
) -> Result<EpubChapter, IpcError> {
    let path = epub_path_in(conn, id)?;
    epub_chapter_for_path(cache, id, &path, spine)
}

/// Open-time info for an EPUB book.
#[tauri::command]
pub async fn epub_info(
    state: State<'_, AppState>,
    cache: State<'_, EpubCache>,
    book_id: String,
) -> Result<EpubInfo, IpcError> {
    let id = book_id.clone();
    let path = with_db(Arc::clone(&state.db), move |conn| epub_path_in(conn, &id)).await?;
    let cache = cache.inner().clone();
    run_blocking(move || epub_info_for_path(&cache, &book_id, &path)).await
}

/// A single EPUB chapter (raw XHTML).
#[tauri::command]
pub async fn epub_chapter(
    state: State<'_, AppState>,
    cache: State<'_, EpubCache>,
    book_id: String,
    spine: u32,
) -> Result<EpubChapter, IpcError> {
    let id = book_id.clone();
    let path = with_db(Arc::clone(&state.db), move |conn| epub_path_in(conn, &id)).await?;
    let cache = cache.inner().clone();
    run_blocking(move || epub_chapter_for_path(&cache, &book_id, &path, spine)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use booksmith_adapters::epub::EPUB_MIMETYPE;
    use booksmith_adapters::testutil::{ZipBuilder, tiny_png};
    use booksmith_import::{Origin, register_file};

    fn builder() -> ZipBuilder {
        let mut builder = ZipBuilder::new();
        builder.stored("mimetype", EPUB_MIMETYPE.as_bytes());
        builder.stored(
            "META-INF/container.xml",
            br#"<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>"#,
        );
        builder.stored(
            "OPS/book.opf",
            r#"<package><metadata><dc:title>Kızıl Haritacı</dc:title><dc:creator>S. Dumas</dc:creator><dc:language>tr</dc:language></metadata><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="c2.xhtml" media-type="application/xhtml+xml"/><item id="img" href="a.png" media-type="image/png"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>"#
                .as_bytes(),
        );
        builder.stored("OPS/c1.xhtml", b"<html><body>Bir</body></html>");
        builder.stored("OPS/c2.xhtml", b"<html><body>Iki</body></html>");
        builder.stored("OPS/a.png", &tiny_png());
        builder
    }

    fn fixture(name: &str, bytes: &[u8]) -> (tempfile::TempDir, Connection, String) {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join(name);
        std::fs::write(&path, bytes).expect("write file");
        let mut conn = booksmith_store::open(&dir.path().join("booksmith.db")).expect("open");
        booksmith_store::migrate(&mut conn, None).expect("migrate");
        let book = register_file(
            &mut conn,
            &path.to_string_lossy(),
            Origin::Opened,
            "2026-11-12T09:00:00Z",
            false,
        )
        .expect("register");
        (dir, conn, book.id)
    }

    #[test]
    fn info_and_chapters_are_served_one_by_one() {
        let (_dir, conn, id) = fixture("kitap.epub", &builder().finish());
        let cache = EpubCache::default();
        let info = epub_info_in(&cache, &conn, &id).expect("info");
        assert_eq!(info.chapter_count, 2);
        assert_eq!(info.title.as_deref(), Some("Kızıl Haritacı"));
        assert_eq!(info.author.as_deref(), Some("S. Dumas"));
        assert_eq!(info.language.as_deref(), Some("tr"));
        assert_eq!(info.chapters[1].spine, 2);
        assert_eq!(info.images.len(), 1);
        assert!(info.fonts.is_empty() && info.styles.is_empty());
        let chapter = epub_chapter_in(&cache, &conn, &id, 2).expect("chapter");
        assert_eq!(chapter.spine, 2);
        assert!(chapter.html.contains("Iki"));
        assert_eq!(
            epub_chapter_in(&cache, &conn, &id, 3).unwrap_err().code,
            "not-found"
        );
    }

    #[test]
    fn errors_are_stable_codes_without_paths() {
        let (dir, conn, id) = fixture("bozuk.epub", b"not a zip");
        let cache = EpubCache::default();
        assert_eq!(
            epub_info_in(&cache, &conn, &id).unwrap_err().code,
            "invalid-archive"
        );
        assert_eq!(
            epub_info_in(&cache, &conn, "no-such-book")
                .unwrap_err()
                .code,
            "not-found"
        );
        assert_eq!(
            epub_info_in(&cache, &conn, "../x").unwrap_err().code,
            "invalid-argument"
        );
        let (_dir2, conn2, pdf_id) = fixture("kitap.pdf", b"%PDF-1.4\n");
        assert_eq!(
            epub_info_in(&cache, &conn2, &pdf_id).unwrap_err().code,
            "unsupported-format"
        );
        std::fs::remove_file(dir.path().join("bozuk.epub")).expect("remove");
        let error = epub_info_in(&cache, &conn, &id).unwrap_err();
        assert_eq!(error.code, "missing-file");
        assert!(!error.message.contains("bozuk.epub"));
    }
}
