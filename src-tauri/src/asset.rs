//! The real byte source of the `bsasset` protocol: `book_id` → the DB's
//! `file_path` → range read from the file.
//!
//! Rules:
//! - There is no path in the URL; only `book_id` comes. The file path is resolved
//!   from the DB; byte serving uses the display path (`file_path`).
//! - Library files are opened **read-only** (`File::open` + `seek`/`read`);
//!   the app never modifies a user file under any condition.
//! - The read connection is opened with the `query_only` pragma (single writer,
//!   read connections are read-only); the protocol runs only `SELECT`.
//! - If the file is not on disk `len` returns `None` → protocol 404. If the range read
//!   fails, `io::Error` → protocol 500.
//!
//! `long_path()` is used to open paths longer than 260 characters with the `\\?\`
//! prefix; `read_range` limits the request to the protocol's 16 MiB ceiling.

use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use booksmith_adapters::AdapterError;
use booksmith_adapters::comic::ComicSource;
use booksmith_adapters::epub::EpubSource;
use booksmith_store::StoreError;
use booksmith_store::books::book_by_id;
use booksmith_store::store::open_trusted as open_store;
use rusqlite::Connection;

use crate::diagnostics;
use crate::paths::{PathGate, PathKind, gate_path, long_path};
use crate::protocol::{BookBytes, MAX_RESPONSE_BYTES, PageBytes};

/// A comic page read slower than this is written to the diagnostics log.
const SLOW_PAGE_LOG_AFTER: Duration = Duration::from_millis(1500);

/// Passes the DB path through the same gate before any I/O. A
/// UNC/device/ADS/mapped-drive path coming from a malicious backup never reaches the byte source.
fn checked_path(path: &str) -> Option<PathBuf> {
    match gate_path(path, PathKind::Book) {
        PathGate::Ready(checked) => Some(checked),
        PathGate::Network(_) | PathGate::Rejected(_) => None,
    }
}

/// Cache of the opened comic (CBZ/CBR) directory: so that consecutive page requests for the same book do not re-parse
/// the central directory every time. The key is identity + size + modification time
/// (if the file changes the cache is invalid).
struct CachedComic {
    id: String,
    len: u64,
    modified: Option<SystemTime>,
    source: Arc<ComicSource>,
}

/// Cache of the opened EPUB directory (for manifest image reads).
struct CachedEpub {
    id: String,
    len: u64,
    modified: Option<SystemTime>,
    source: Arc<EpubSource>,
}

/// Serves file bytes via the `books.id` in the DB.
pub struct StoreBookBytes {
    db: Mutex<Connection>,
    db_path: PathBuf,
    /// The most recently opened CBZ (single-entry cache; page reads do not hold the lock).
    comic: Mutex<Option<CachedComic>>,
    /// Deduplicates directory parsing: on "continue reading", concurrent first page and thumbnail
    /// requests must not open the same archive N times.
    comic_open: Mutex<()>,
    /// The most recently opened EPUB (single-entry cache; image reads do not hold the lock).
    epub: Mutex<Option<CachedEpub>>,
}

impl StoreBookBytes {
    /// Opened with a read-only connection; the schema must be ready (the migration
    /// runs at app startup). The integrity check (`quick_check`) was already
    /// done when the writer connection was opened: skipped here.
    pub fn open(db_path: &Path) -> Result<Self, StoreError> {
        let conn = open_store(db_path)?;
        conn.pragma_update(None, "query_only", true)?;
        Ok(Self {
            db: Mutex::new(conn),
            db_path: db_path.to_path_buf(),
            comic: Mutex::new(None),
            comic_open: Mutex::new(()),
            epub: Mutex::new(None),
        })
    }

    /// The opened database path (for test verification).
    pub fn db_path(&self) -> &Path {
        &self.db_path
    }

    /// The book's display path in the DB; `None` if there is no id.
    ///
    /// The lock is held only for the duration of the query; file I/O is done after the lock,
    /// on a separate `String`.
    fn file_path(&self, id: &str) -> Option<String> {
        self.location(id).map(|(path, _format)| path)
    }

    /// The book's display path and `books.format` value.
    fn location(&self, id: &str) -> Option<(String, String)> {
        let conn = self.db.lock().ok()?;
        book_by_id(&conn, id)
            .ok()
            .flatten()
            .map(|book| (book.file_path, book.format))
    }

    /// The open CBZ source (from the cache or newly opened). The lock is held only for the cache
    /// check/placement; directory parsing is outside the lock.
    fn comic_source(&self, id: &str, path: &str) -> io::Result<Arc<ComicSource>> {
        let checked = checked_path(path).ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))?;
        let resolved = long_path(&checked);
        let metadata = std::fs::metadata(&resolved)?;
        let (len, modified) = (metadata.len(), metadata.modified().ok());
        let cached = |this: &Self| {
            if let Ok(guard) = this.comic.lock()
                && let Some(cached) = guard.as_ref()
                && cached.id == id
                && cached.len == len
                && cached.modified == modified
            {
                return Some(Arc::clone(&cached.source));
            }
            None
        };
        if let Some(source) = cached(self) {
            return Ok(source);
        }
        let _open = self.comic_open.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(source) = cached(self) {
            return Ok(source);
        }
        let source = Arc::new(ComicSource::open(&resolved).map_err(adapter_io_error)?);
        if let Ok(mut guard) = self.comic.lock() {
            *guard = Some(CachedComic {
                id: id.to_owned(),
                len,
                modified,
                source: Arc::clone(&source),
            });
        }
        Ok(source)
    }

    /// The open EPUB source (from the cache or newly opened).
    fn epub_source(&self, id: &str, path: &str) -> io::Result<Arc<EpubSource>> {
        let checked = checked_path(path).ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))?;
        let resolved = long_path(&checked);
        let metadata = std::fs::metadata(&resolved)?;
        let (len, modified) = (metadata.len(), metadata.modified().ok());
        if let Ok(guard) = self.epub.lock()
            && let Some(cached) = guard.as_ref()
            && cached.id == id
            && cached.len == len
            && cached.modified == modified
        {
            return Ok(Arc::clone(&cached.source));
        }
        let source = Arc::new(EpubSource::open(&resolved).map_err(adapter_io_error)?);
        if let Ok(mut guard) = self.epub.lock() {
            *guard = Some(CachedEpub {
                id: id.to_owned(),
                len,
                modified,
                source: Arc::clone(&source),
            });
        }
        Ok(source)
    }
}

/// Maps an adapter error to the protocol's error classes: out of range/missing = 404,
/// corrupt/unsafe input = 500 (`protocol::respond_page`).
fn adapter_io_error(error: AdapterError) -> io::Error {
    match error {
        AdapterError::Io(io_error) => io_error,
        AdapterError::PageOutOfRange => io::Error::from(io::ErrorKind::InvalidInput),
        other => io::Error::new(io::ErrorKind::InvalidData, other.code()),
    }
}

impl BookBytes for StoreBookBytes {
    fn len(&self, id: &str) -> Option<u64> {
        let path = checked_path(&self.file_path(id)?)?;
        // The size is read from disk: 404 if the file was deleted, the real size if it changed.
        let metadata = std::fs::metadata(long_path(&path)).ok()?;
        metadata.is_file().then_some(metadata.len())
    }

    fn read_range(&self, id: &str, start: u64, end: u64) -> io::Result<Vec<u8>> {
        let path = self
            .file_path(id)
            .and_then(|path| checked_path(&path))
            .ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))?;
        let length = end
            .checked_sub(start)
            .and_then(|length| length.checked_add(1))
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "invalid byte range"))?;
        if length > MAX_RESPONSE_BYTES {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "range exceeds the single-response limit",
            ));
        }
        let mut file = File::open(long_path(&path))?;
        file.seek(SeekFrom::Start(start))?;
        // Because of the protocol ceiling `length` is at most 16 MiB: the allocation is safe.
        let mut buffer = vec![0u8; length as usize];
        file.read_exact(&mut buffer)?;
        Ok(buffer)
    }

    fn page(&self, id: &str, page: u32) -> io::Result<PageBytes> {
        let (path, format) = self
            .location(id)
            .ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))?;
        // Only comics (CBZ/CBR) serve pages; for another format the page path is treated as "missing" (404).
        if !matches!(format.as_str(), "cbz" | "cbr") {
            return Err(io::Error::from(io::ErrorKind::Unsupported));
        }
        if page == 0 {
            return Err(io::Error::from(io::ErrorKind::InvalidInput));
        }
        let started = Instant::now();
        let source = self.comic_source(id, &path)?;
        let image = source
            .read_page((page - 1) as usize)
            .map_err(adapter_io_error)?;
        let elapsed = started.elapsed();
        if elapsed >= SLOW_PAGE_LOG_AFTER {
            // A slow page usually means re-decoding from the start of a solid RAR. No path or name.
            diagnostics::warn(&format!(
                "slow comic page: page {page}, {} bytes, {} ms, solid rar {}",
                image.bytes.len(),
                elapsed.as_millis(),
                source.is_solid_rar()
            ));
        }
        Ok(PageBytes {
            mime: image.mime,
            bytes: image.bytes,
        })
    }

    fn asset(&self, id: &str, asset_id: &str) -> io::Result<PageBytes> {
        let (path, format) = self
            .location(id)
            .ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))?;
        if format != "epub" {
            return Err(io::Error::from(io::ErrorKind::Unsupported));
        }
        let source = self.epub_source(id, &path)?;
        // Manifest image, font or CSS; the type is verified by byte signature in the adapter.
        let image = source.read_asset(asset_id).map_err(adapter_io_error)?;
        Ok(PageBytes {
            mime: image.mime,
            bytes: image.bytes,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{RequestParts, ResponseParts, respond};

    struct Fixture {
        _dir: tempfile::TempDir,
        books: StoreBookBytes,
        id: String,
        pdf_path: PathBuf,
        data: Vec<u8>,
    }

    /// Real file + real SQLite: a fake PDF is recorded and the byte source
    /// the protocol will read is opened from the same DB.
    fn fixture() -> Fixture {
        let dir = tempfile::tempdir().expect("temp dir");
        let pdf_path = dir.path().join("kitap.pdf");
        let mut data = b"%PDF-1.4\n".to_vec();
        data.extend((0..4000).map(|index| (index % 251) as u8));
        std::fs::write(&pdf_path, &data).expect("write pdf");

        let db_path = dir.path().join("booksmith.db");
        let mut conn = booksmith_store::open(&db_path).expect("open store");
        booksmith_store::migrate(&mut conn, None).expect("migrate");
        let book = booksmith_import::register_file(
            &mut conn,
            &pdf_path.to_string_lossy(),
            booksmith_import::Origin::Opened,
            "2026-11-03T09:00:00Z",
            false,
        )
        .expect("register book");
        drop(conn);

        let books = StoreBookBytes::open(&db_path).expect("open asset source");
        Fixture {
            _dir: dir,
            books,
            id: book.id,
            pdf_path,
            data,
        }
    }

    fn response(fixture: &Fixture, method: &str, range: Option<&str>) -> ResponseParts {
        let raw_path = format!("/book/{}", fixture.id);
        respond(
            RequestParts {
                method,
                raw_path: &raw_path,
                origin: None,
                range,
            },
            &fixture.books,
        )
    }

    fn content_length(response: &ResponseParts) -> u64 {
        response
            .header("Content-Length")
            .expect("Content-Length")
            .parse()
            .expect("numeric Content-Length")
    }

    #[test]
    fn full_get_serves_the_real_file_bytes() {
        let fixture = fixture();
        let response = response(&fixture, "GET", None);

        assert_eq!(response.status, 200);
        assert_eq!(response.body, fixture.data, "baytlar dosyayla birebir");
        assert_eq!(content_length(&response), fixture.data.len() as u64);
        assert_eq!(
            response.header("Content-Type"),
            Some("application/octet-stream")
        );
    }

    #[test]
    fn range_request_returns_206_with_the_requested_slice() {
        let fixture = fixture();
        let response = response(&fixture, "GET", Some("bytes=0-99"));

        assert_eq!(response.status, 206);
        assert_eq!(response.body, fixture.data[..100], "ilk 100 bayt");
        let expected = format!("bytes 0-99/{}", fixture.data.len());
        assert_eq!(
            response.header("Content-Range"),
            Some(expected.as_str()),
            "Content-Range doğru"
        );
        assert_eq!(content_length(&response), 100);
    }

    #[test]
    fn a_tail_range_reads_the_end_of_the_file() {
        let fixture = fixture();
        let size = fixture.data.len() as u64;
        let range = format!("bytes={}-{}", size - 10, size - 1);
        let response = response(&fixture, "GET", Some(&range));

        assert_eq!(response.status, 206);
        assert_eq!(response.body, fixture.data[fixture.data.len() - 10..]);
    }

    #[test]
    fn head_reports_the_length_without_a_body() {
        let fixture = fixture();
        let response = response(&fixture, "HEAD", None);

        assert_eq!(response.status, 200);
        assert!(response.body.is_empty(), "HEAD gövdesiz");
        assert_eq!(content_length(&response), fixture.data.len() as u64);
    }

    #[test]
    fn head_with_a_range_is_206_and_bodiless() {
        let fixture = fixture();
        let response = response(&fixture, "HEAD", Some("bytes=10-19"));

        assert_eq!(response.status, 206);
        assert!(response.body.is_empty());
        assert_eq!(content_length(&response), 10);
    }

    #[test]
    fn unknown_book_id_is_404() {
        let fixture = fixture();
        let response = respond(
            RequestParts {
                method: "GET",
                raw_path: "/book/00000000-0000-7000-8000-000000000000",
                origin: None,
                range: None,
            },
            &fixture.books,
        );
        assert_eq!(response.status, 404);
        assert!(response.body.is_empty());
    }

    #[test]
    fn a_deleted_file_is_404_for_get_and_head() {
        let fixture = fixture();
        std::fs::remove_file(&fixture.pdf_path).expect("delete pdf");

        assert_eq!(response(&fixture, "GET", None).status, 404);
        assert_eq!(response(&fixture, "HEAD", None).status, 404);
        assert!(
            fixture.books.read_range(&fixture.id, 0, 0).is_err(),
            "silinmiş dosyada aralık okuması hata verir (protokolde 500)"
        );
    }

    #[test]
    fn len_and_read_range_work_through_the_public_trait() {
        let fixture = fixture();
        assert_eq!(
            fixture.books.len(&fixture.id),
            Some(fixture.data.len() as u64)
        );
        assert_eq!(
            fixture.books.read_range(&fixture.id, 0, 9).expect("range"),
            fixture.data[..10]
        );
        assert!(fixture.books.len("no-such-book").is_none());
    }

    #[test]
    fn the_asset_connection_is_query_only() {
        let fixture = fixture();
        let conn = fixture.books.db.lock().expect("lock");
        let write = conn.execute("UPDATE books SET title = 'x'", []);
        assert!(write.is_err(), "protokol bağlantısı yazamaz (query_only)");
    }

    /// Real CBZ file + real SQLite: the page path serves a single page from the archive.
    struct ComicFixture {
        _dir: tempfile::TempDir,
        books: StoreBookBytes,
        id: String,
        pdf_id: String,
        png: Vec<u8>,
    }

    fn comic_fixture() -> ComicFixture {
        use booksmith_adapters::testutil::{ZipBuilder, tiny_png};

        let dir = tempfile::tempdir().expect("temp dir");
        let png = tiny_png();
        let mut builder = ZipBuilder::new();
        builder.stored("10.png", &png);
        builder.deflated("2.png", &png);
        builder.stored("notes.txt", b"hello");
        builder.stored("bad.png", b"<html>not an image</html>");
        let cbz_path = dir.path().join("seri.cbz");
        std::fs::write(&cbz_path, builder.finish()).expect("write cbz");
        let pdf_path = dir.path().join("kitap.pdf");
        std::fs::write(
            &pdf_path,
            b"%PDF-1.4
....",
        )
        .expect("write pdf");

        let db_path = dir.path().join("booksmith.db");
        let mut conn = booksmith_store::open(&db_path).expect("open store");
        booksmith_store::migrate(&mut conn, None).expect("migrate");
        let register = |conn: &mut Connection, path: &Path| {
            booksmith_import::register_file(
                conn,
                &path.to_string_lossy(),
                booksmith_import::Origin::Opened,
                "2026-11-11T09:00:00Z",
                false,
            )
            .expect("register book")
        };
        let cbz = register(&mut conn, &cbz_path);
        let pdf = register(&mut conn, &pdf_path);
        assert_eq!(cbz.format, "cbz");
        drop(conn);

        ComicFixture {
            books: StoreBookBytes::open(&db_path).expect("open asset source"),
            _dir: dir,
            id: cbz.id,
            pdf_id: pdf.id,
            png,
        }
    }

    fn page_response(books: &StoreBookBytes, id: &str, page: u32) -> ResponseParts {
        let raw_path = format!("/book/{id}/page/{page}");
        respond(
            RequestParts {
                method: "GET",
                raw_path: &raw_path,
                origin: None,
                range: None,
            },
            books,
        )
    }

    #[test]
    fn cbz_pages_are_served_one_at_a_time_in_natural_order() {
        let fixture = comic_fixture();
        // Natural order: 2.png (deflate) then 10.png (stored); `bad.png` is a page but is corrupt.
        for page in [1, 2] {
            let response = page_response(&fixture.books, &fixture.id, page);
            assert_eq!(response.status, 200, "page {page}");
            assert_eq!(response.body, fixture.png);
            assert_eq!(response.header("Content-Type"), Some("image/png"));
            assert_eq!(response.header("X-Content-Type-Options"), Some("nosniff"));
        }
        // The third page (`bad.png`) is not image bytes: sniff rejection -> 500, no body.
        let bad = page_response(&fixture.books, &fixture.id, 3);
        assert_eq!(bad.status, 500);
        assert!(bad.body.is_empty());
        // Out of range: 404.
        assert_eq!(page_response(&fixture.books, &fixture.id, 4).status, 404);
    }

    #[test]
    fn cbr_pages_are_served_one_at_a_time_and_the_file_stays_byte_identical() {
        use booksmith_adapters::testutil::{RarBuilder, RarVersion, tiny_png};
        let dir = tempfile::tempdir().expect("temp dir");
        let png = tiny_png();
        let mut rar = RarBuilder::new();
        rar.file("10.png", &png);
        rar.file("2.png", &png);
        rar.file("notes.txt", b"hello");
        rar.file("bad.png", b"<html>not an image</html>");
        let path = dir.path().join("seri.cbr");
        let bytes = rar.finish(RarVersion::Rar5);
        std::fs::write(&path, &bytes).expect("write cbr");
        let db_path = dir.path().join("booksmith.db");
        let mut conn = booksmith_store::open(&db_path).expect("open store");
        booksmith_store::migrate(&mut conn, None).expect("migrate");
        let book = booksmith_import::register_file(
            &mut conn,
            &path.to_string_lossy(),
            booksmith_import::Origin::Opened,
            "2026-11-13T09:00:00Z",
            false,
        )
        .expect("register");
        assert_eq!(book.format, "cbr");
        drop(conn);
        let books = StoreBookBytes::open(&db_path).expect("open asset source");

        // Natural order: 2.png, 10.png, bad.png (not image bytes -> 500); 4 -> 404.
        for page in [1, 2] {
            let response = page_response(&books, &book.id, page);
            assert_eq!(response.status, 200, "page {page}");
            assert_eq!(response.body, png);
            assert_eq!(response.header("Content-Type"), Some("image/png"));
        }
        assert_eq!(page_response(&books, &book.id, 3).status, 500);
        assert_eq!(page_response(&books, &book.id, 4).status, 404);
        assert_eq!(
            std::fs::read(&path).expect("read back"),
            bytes,
            "kütüphane dosyası değişmez"
        );
    }

    #[test]
    fn page_requests_on_non_comic_or_missing_books_are_404() {
        let fixture = comic_fixture();
        assert_eq!(
            page_response(&fixture.books, &fixture.pdf_id, 1).status,
            404
        );
        assert_eq!(page_response(&fixture.books, "no-such-book", 1).status, 404);
        // The whole-file path (PDF path) works for CBZ too: the byte stream did not change.
        let raw_path = format!("/book/{}", fixture.id);
        let whole = respond(
            RequestParts {
                method: "GET",
                raw_path: &raw_path,
                origin: None,
                range: None,
            },
            &fixture.books,
        );
        assert_eq!(whole.status, 200);
        assert!(whole.body.starts_with(b"PK"));
    }

    #[test]
    fn epub_manifest_images_are_served_one_at_a_time() {
        use booksmith_adapters::epub::EPUB_MIMETYPE;
        use booksmith_adapters::testutil::{ZipBuilder, tiny_png};

        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("kitap.epub");
        let mut builder = ZipBuilder::new();
        builder.stored("mimetype", EPUB_MIMETYPE.as_bytes());
        builder.stored(
            "META-INF/container.xml",
            br#"<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>"#,
        );
        builder.stored(
            "OPS/book.opf",
            br#"<package><metadata><dc:title>T</dc:title></metadata><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/><item id="i" href="i.png" media-type="image/png"/></manifest><spine><itemref idref="c"/></spine></package>"#,
        );
        builder.stored("OPS/c.xhtml", b"<html><body>x</body></html>");
        builder.stored("OPS/i.png", &tiny_png());
        std::fs::write(&path, builder.finish()).expect("write epub");

        let db_path = dir.path().join("booksmith.db");
        let mut conn = booksmith_store::open(&db_path).expect("open store");
        booksmith_store::migrate(&mut conn, None).expect("migrate");
        let book = booksmith_import::register_file(
            &mut conn,
            &path.to_string_lossy(),
            booksmith_import::Origin::Library,
            "2026-11-12T09:00:00Z",
            false,
        )
        .expect("register");
        drop(conn);
        let books = StoreBookBytes::open(&db_path).expect("asset source");

        let raw_path = format!("/book/{}/asset/m1", book.id);
        let response = respond(
            RequestParts {
                method: "GET",
                raw_path: &raw_path,
                origin: None,
                range: None,
            },
            &books,
        );
        assert_eq!(response.status, 200);
        assert_eq!(response.body, tiny_png());
        assert_eq!(response.header("Content-Type"), Some("image/png"));
        assert_eq!(response.header("X-Content-Type-Options"), Some("nosniff"));

        for asset in ["m9", "no-such"] {
            let path = format!("/book/{}/asset/{asset}", book.id);
            let response = respond(
                RequestParts {
                    method: "GET",
                    raw_path: &path,
                    origin: None,
                    range: None,
                },
                &books,
            );
            assert_eq!(response.status, 404, "{asset}");
        }
        // Path traversal breaks the URL form: 400 (does not leak existence information).
        let path = format!("/book/{}/asset/../m1", book.id);
        let response = respond(
            RequestParts {
                method: "GET",
                raw_path: &path,
                origin: None,
                range: None,
            },
            &books,
        );
        assert_eq!(response.status, 400);
    }

    #[test]
    fn epub_fonts_and_styles_are_served_with_their_own_types() {
        use booksmith_adapters::epub::EPUB_MIMETYPE;
        use booksmith_adapters::testutil::ZipBuilder;

        let dir = tempfile::tempdir().expect("temp dir");
        let path = dir.path().join("kitap.epub");
        let mut builder = ZipBuilder::new();
        builder.stored("mimetype", EPUB_MIMETYPE.as_bytes());
        builder.stored(
            "META-INF/container.xml",
            br#"<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>"#,
        );
        builder.stored(
            "OPS/book.opf",
            br#"<package><metadata><dc:title>T</dc:title></metadata><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/><item id="s" href="s.css" media-type="text/css"/><item id="f" href="f.woff2" media-type="font/woff2"/><item id="g" href="g.ttf" media-type="font/ttf"/></manifest><spine><itemref idref="c"/></spine></package>"#,
        );
        builder.stored("OPS/c.xhtml", b"<html><body>x</body></html>");
        builder.stored("OPS/s.css", b"p { text-indent: 1em }");
        builder.stored("OPS/f.woff2", b"wOF2\x00\x01\x00\x00abc");
        builder.stored("OPS/g.ttf", b"<html>not a font</html>");
        std::fs::write(&path, builder.finish()).expect("write epub");

        let db_path = dir.path().join("booksmith.db");
        let mut conn = booksmith_store::open(&db_path).expect("open store");
        booksmith_store::migrate(&mut conn, None).expect("migrate");
        let book = booksmith_import::register_file(
            &mut conn,
            &path.to_string_lossy(),
            booksmith_import::Origin::Library,
            "2026-11-14T09:00:00Z",
            false,
        )
        .expect("register");
        drop(conn);
        let books = StoreBookBytes::open(&db_path).expect("asset source");
        let get = |asset: &str| {
            let raw_path = format!("/book/{}/asset/{asset}", book.id);
            respond(
                RequestParts {
                    method: "GET",
                    raw_path: &raw_path,
                    origin: None,
                    range: None,
                },
                &books,
            )
        };

        // Manifest order: c=m0, s=m1, f=m2, g=m3.
        let css = get("m1");
        assert_eq!(css.status, 200);
        assert_eq!(css.header("Content-Type"), Some("text/css; charset=utf-8"));
        assert_eq!(css.header("X-Content-Type-Options"), Some("nosniff"));
        assert_eq!(css.body, b"p { text-indent: 1em }");
        let font = get("m2");
        assert_eq!(font.status, 200);
        assert_eq!(font.header("Content-Type"), Some("font/woff2"));
        assert!(font.body.starts_with(b"wOF2"));
        // A font media type but no byte signature: not served (500, no body); a chapter is not an asset (404).
        let fake = get("m3");
        assert_eq!(fake.status, 500);
        assert!(fake.body.is_empty());
        assert_eq!(get("m0").status, 404);
    }

    #[test]
    fn a_replaced_cbz_invalidates_the_cached_index() {
        use booksmith_adapters::testutil::{ZipBuilder, tiny_png};

        let fixture = comic_fixture();
        assert_eq!(page_response(&fixture.books, &fixture.id, 1).status, 200);
        // The file is replaced with a new single-page archive: the cache drops by size/time.
        let path = fixture.books.file_path(&fixture.id).expect("file path");
        let mut builder = ZipBuilder::new();
        builder.stored("only.png", &tiny_png());
        std::fs::write(&path, builder.finish()).expect("replace cbz");
        assert_eq!(page_response(&fixture.books, &fixture.id, 1).status, 200);
        assert_eq!(page_response(&fixture.books, &fixture.id, 2).status, 404);
    }
}
