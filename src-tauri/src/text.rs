//! Text (TXT/MD) commands: `text_info` and `text_page` (the format-adding pattern).
//!
//! Rust recognizes the file once (encoding, normalization, deterministic pagination) and
//! provides the open info; page text arrives **one page at a time** over typed IPC. The whole
//! file is never sent to the front end at once. The file path is not carried to the UI.
//!
//! The opened source is kept in a single-entry cache (id + size + modification
//! time): search/page turning does not re-read the file on every page.
//!
//! Error codes are stable: `invalid-argument`, `not-found`, `unsupported-format`,
//! `missing-file`, `text-too-large`, `empty-text`, `text-encoding`, `invalid-document`,
//! `encrypted-document`, `invalid-archive`, `unsupported-archive`, `archive-limit`,
//! `io-error`, `internal`. DOCX also goes through these commands. Messages carry no path.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::SystemTime;

use booksmith_adapters::text::TextSource;
use booksmith_core::ipc::{IpcError, TextHeading, TextInfo, TextPage};
use booksmith_store::books::book_by_id;
use rusqlite::Connection;
use tauri::State;

use crate::library::{AppState, make_ipc_error, run_blocking, valid_book_id, with_db};
use crate::paths::long_path;

/// The opened text in the cache: reopened if the file changes (size/time).
struct CachedText {
    id: String,
    len: u64,
    modified: Option<SystemTime>,
    source: Arc<TextSource>,
}

/// Single-entry text source cache (same pattern as the CBZ reader).
/// `Arc` lets the Tauri state be moved into a blocking-pool job.
#[derive(Clone, Default)]
pub struct TextCache {
    entry: Arc<Mutex<Option<CachedText>>>,
}

impl TextCache {
    fn source(&self, id: &str, path: &str) -> Result<Arc<TextSource>, IpcError> {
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
        let source = Arc::new(TextSource::open(&resolved).map_err(|error| {
            let code = error.code();
            make_ipc_error(code, user_message(code))
        })?);
        let mut guard = self.entry.lock().unwrap_or_else(PoisonError::into_inner);
        *guard = Some(CachedText {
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
        "text-too-large" => "The text file exceeds the safety limit.",
        "empty-text" => "The text file is empty.",
        "text-encoding" => "The text encoding is not supported.",
        "invalid-document" => "The file is not a valid Word document.",
        "encrypted-document" => "The Word document is password protected.",
        "unsupported-archive" => "The Word document uses an unsupported feature.",
        "archive-limit" => "The Word document exceeds a safety limit.",
        "unsupported-format" => "The file format is not supported.",
        _ => "The file could not be read.",
    }
}

/// Reads the book's `file_path` and format from the DB; `unsupported-format` if it is not a text format
/// (TXT, MD and DOCX all carry the same `books.format = 'text'` value).
pub fn text_target_in(conn: &Connection, id: &str) -> Result<(String, String), IpcError> {
    if !valid_book_id(id) {
        return Err(make_ipc_error(
            "invalid-argument",
            "The book id is not valid.",
        ));
    }
    let book = book_by_id(conn, id)
        .map_err(|_| make_ipc_error("internal", "The library is unavailable."))?
        .ok_or_else(|| make_ipc_error("not-found", "The book is not in the library."))?;
    if book.format != "text" {
        return Err(make_ipc_error(
            "unsupported-format",
            user_message("unsupported-format"),
        ));
    }
    Ok((book.file_path, book.title))
}

/// Helper that returns only the file path (twin of CBZ `cbz_path_in`).
pub fn text_path_in(conn: &Connection, id: &str) -> Result<String, IpcError> {
    text_target_in(conn, id).map(|(path, _title)| path)
}

/// Produces the open info (file I/O; called outside the DB lock).
pub fn text_info_for_path(
    cache: &TextCache,
    id: &str,
    path: &str,
    fallback_title: &str,
) -> Result<TextInfo, IpcError> {
    let source = cache.source(id, path)?;
    let outline = source
        .headings()
        .iter()
        .map(|heading| TextHeading {
            level: heading.level,
            title: heading.title.clone(),
            page: heading.page,
        })
        .collect();
    let title = source
        .title()
        .map(str::to_owned)
        .or_else(|| (!fallback_title.is_empty()).then(|| fallback_title.to_owned()));
    Ok(TextInfo {
        page_count: u32::try_from(source.page_count()).unwrap_or(u32::MAX),
        title,
        markdown: source.is_markdown(),
        docx: source.is_docx(),
        font: source.font_name().map(str::to_owned),
        outline,
    })
}

/// Text of the 1-based page; `not-found` if out of range.
pub fn text_page_for_path(
    cache: &TextCache,
    id: &str,
    path: &str,
    page: u32,
) -> Result<TextPage, IpcError> {
    let source = cache.source(id, path)?;
    let index = usize::try_from(page)
        .ok()
        .and_then(|number| number.checked_sub(1))
        .ok_or_else(|| make_ipc_error("not-found", "The page is out of range."))?;
    let text = source
        .page(index)
        .ok_or_else(|| make_ipc_error("not-found", "The page is out of range."))?;
    Ok(TextPage {
        page,
        text: text.to_owned(),
    })
}

/// Pure core of the `text_info` command (for tests; DB read + source open).
pub fn text_info_in(cache: &TextCache, conn: &Connection, id: &str) -> Result<TextInfo, IpcError> {
    let (path, title) = text_target_in(conn, id)?;
    text_info_for_path(cache, id, &path, &title)
}

/// Pure core of the `text_page` command.
pub fn text_page_in(
    cache: &TextCache,
    conn: &Connection,
    id: &str,
    page: u32,
) -> Result<TextPage, IpcError> {
    let path = text_path_in(conn, id)?;
    text_page_for_path(cache, id, &path, page)
}

/// Open info of a text book (page count, title, Markdown headings).
#[tauri::command]
pub async fn text_info(
    state: State<'_, AppState>,
    cache: State<'_, TextCache>,
    book_id: String,
) -> Result<TextInfo, IpcError> {
    let id = book_id.clone();
    let (path, title) =
        with_db(Arc::clone(&state.db), move |conn| text_target_in(conn, &id)).await?;
    let cache = cache.inner().clone();
    run_blocking(move || text_info_for_path(&cache, &book_id, &path, &title)).await
}

/// A single text page.
#[tauri::command]
pub async fn text_page(
    state: State<'_, AppState>,
    cache: State<'_, TextCache>,
    book_id: String,
    page: u32,
) -> Result<TextPage, IpcError> {
    let id = book_id.clone();
    let path = with_db(Arc::clone(&state.db), move |conn| text_path_in(conn, &id)).await?;
    let cache = cache.inner().clone();
    run_blocking(move || text_page_for_path(&cache, &book_id, &path, page)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use booksmith_import::{Origin, register_file};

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
            "2026-11-11T09:00:00Z",
            false,
        )
        .expect("register");
        (dir, conn, book.id)
    }

    #[test]
    fn text_info_and_pages_are_served_one_by_one() {
        let (dir, conn, id) = fixture(
            "kitap.txt",
            "Başlık\n\nİkinci paragraf.\n\nÜçüncü paragraf.".as_bytes(),
        );
        let cache = TextCache::default();
        let info = text_info_in(&cache, &conn, &id).expect("info");
        assert_eq!(info.page_count, 1);
        assert!(!info.markdown);
        assert!(!info.docx);
        assert!(info.outline.is_empty());
        assert_eq!(info.title.as_deref(), Some("kitap"));
        let page = text_page_in(&cache, &conn, &id, 1).expect("page");
        assert_eq!(page.page, 1);
        assert!(page.text.contains("İkinci paragraf."));
        assert_eq!(
            text_page_in(&cache, &conn, &id, 2).unwrap_err().code,
            "not-found"
        );
        // The cache is refreshed when the file changes.
        std::fs::write(
            dir.path().join("kitap.txt"),
            "Yeni içerik.\n\nDaha uzun.".as_bytes(),
        )
        .expect("rewrite");
        let again = text_info_in(&cache, &conn, &id).expect("info again");
        assert_eq!(again.page_count, 1);
        assert!(
            text_page_in(&cache, &conn, &id, 1)
                .expect("new page")
                .text
                .contains("Yeni içerik.")
        );
    }

    #[test]
    fn markdown_title_and_outline_flow_through_ipc() {
        let (_dir, conn, id) = fixture(
            "makale.md",
            "# Kızıl Haritacı\n\nGiriş.\n\n## Bölüm\n\nMetin.".as_bytes(),
        );
        let cache = TextCache::default();
        let info = text_info_in(&cache, &conn, &id).expect("info");
        assert!(info.markdown);
        assert_eq!(info.title.as_deref(), Some("Kızıl Haritacı"));
        assert_eq!(info.outline.len(), 2);
        assert_eq!(info.outline[1].title, "Bölüm");
        assert_eq!(info.outline[1].page, 1);
    }

    #[test]
    fn docx_flows_through_the_text_commands_as_markdown() {
        use booksmith_adapters::testutil::docx_bytes;
        let styles = r#"<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:styleId="H1"><w:name w:val="heading 1"/></w:style><w:style w:styleId="H2"><w:name w:val="heading 2"/></w:style></w:styles>"#;
        let body = r#"<w:p><w:pPr><w:pStyle w:val="H1"/></w:pPr><w:r><w:t>Kızıl Haritacı</w:t></w:r></w:p><w:p><w:r><w:t xml:space="preserve">Önce </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>kalın</w:t></w:r></w:p><w:p><w:pPr><w:pStyle w:val="H2"/></w:pPr><w:r><w:t>Bölüm</w:t></w:r></w:p>"#;
        let bytes = docx_bytes(body, &[("word/styles.xml", styles)]);
        let (_dir, conn, id) = fixture("belge.docx", &bytes);
        let book = booksmith_store::books::book_by_id(&conn, &id)
            .expect("book")
            .expect("row");
        assert_eq!(book.format, "text", "DOCX `text` alt türüdür (ADR-051)");
        let cache = TextCache::default();
        let info = text_info_in(&cache, &conn, &id).expect("info");
        assert!(info.markdown);
        assert!(info.docx, "etiket için kaynak DOCX işaretli");
        assert_eq!(info.title.as_deref(), Some("Kızıl Haritacı"));
        assert_eq!(info.outline.len(), 2);
        assert_eq!(info.outline[1].title, "Bölüm");
        let page = text_page_in(&cache, &conn, &id, 1).expect("page");
        assert_eq!(
            page.text,
            "# Kızıl Haritacı

Önce **kalın**

## Bölüm"
        );
        assert_eq!(
            text_page_in(&cache, &conn, &id, 2).unwrap_err().code,
            "not-found"
        );
    }

    #[test]
    fn broken_and_protected_docx_have_stable_codes_without_paths() {
        let cache = TextCache::default();
        let (_d1, conn1, id1) = fixture("bozuk.docx", b"this is not a zip");
        let error = text_info_in(&cache, &conn1, &id1).unwrap_err();
        assert_eq!(error.code, "invalid-document");
        assert!(!error.message.contains("bozuk"));

        let mut ole = vec![0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
        ole.extend(vec![0u8; 600]);
        for unit in "EncryptedPackage".encode_utf16() {
            ole.extend_from_slice(&unit.to_le_bytes());
        }
        let (_d2, conn2, id2) = fixture("sifreli.docx", &ole);
        assert_eq!(
            text_info_in(&cache, &conn2, &id2).unwrap_err().code,
            "encrypted-document"
        );

        let empty = booksmith_adapters::testutil::docx_bytes("<w:p/>", &[]);
        let (_d3, conn3, id3) = fixture("bos.docx", &empty);
        assert_eq!(
            text_info_in(&cache, &conn3, &id3).unwrap_err().code,
            "empty-text"
        );
    }

    #[test]
    fn errors_are_stable_codes_without_paths() {
        let (dir, conn, id) = fixture("bos.txt", b"   ");
        let cache = TextCache::default();
        assert_eq!(
            text_info_in(&cache, &conn, &id).unwrap_err().code,
            "empty-text"
        );
        let (_, conn2, pdf_id) = fixture("kitap.pdf", b"%PDF-1.4\n");
        assert_eq!(
            text_info_in(&cache, &conn2, &pdf_id).unwrap_err().code,
            "unsupported-format"
        );
        assert_eq!(
            text_info_in(&cache, &conn, "../x").unwrap_err().code,
            "invalid-argument"
        );
        std::fs::remove_file(dir.path().join("bos.txt")).expect("remove");
        let error = text_info_in(&cache, &conn, &id).unwrap_err();
        assert_eq!(error.code, "missing-file");
        assert!(!error.message.contains("bos.txt"));
    }
}
