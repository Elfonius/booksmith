//! The `bsasset` custom protocol: on Windows `http://bsasset.localhost/book/<book_id>`.
//!
//! Rules: two URL schemes, two authority models, and a protocol-origin note; see ADR-011.
//! Ported from the shell-protocol prototype harness (28 tests green) into the product
//! shell. One deliberate deviation: an unknown URL shape returned 404 in the harness, but here it
//! returns **400**; an unknown id remains 404.
//!
//! - The URL carries no file path; only `book_id`. Bytes come from the `BookBytes` registry in Rust;
//!   percent-encoding, `\`, `:` (ADS), `~` (8.3), drive letters, spaces and NUL are rejected.
//! - Only GET / HEAD / OPTIONS.
//! - CORS: `Access-Control-Allow-Origin` is written only for allowed origins (production:
//!   `http://tauri.localhost`; debug builds also allow the Vite origin); never `*`.
//!   400/404/500 responses carry no CORS header (leaks nothing).
//! - Range (RFC 9110, single range): an end past the file size is clamped (206); start >= size
//!   -> 416; with multiple ranges only the first is served as a single response; a single response is <= 16 MiB.
//! - A GET without a range returns 200 only for books <= 16 MiB; larger ones get 416 (HEAD for the size).
//!
//! `respond()` is a pure function (needs no Tauri runtime); `lib.rs` wires it to
//! Tauri with a thin wrapper. In production, bytes are read through `asset::StoreBookBytes` from
//! `books.file_path` in SQLite; `EmptyBookBytes` remains only in tests and the empty shell
//! (every id is 404).

use std::io;
use std::sync::Arc;

/// Maximum bytes in a single response.
pub const MAX_RESPONSE_BYTES: u64 = 16 * 1024 * 1024;
/// The app origin in production (`http://tauri.localhost` on Windows, `tauri://localhost` on macOS/Linux).
#[cfg(windows)]
pub const APP_ORIGIN: &str = "http://tauri.localhost";
/// The app origin in production (`http://tauri.localhost` on Windows, `tauri://localhost` on macOS/Linux).
#[cfg(not(windows))]
pub const APP_ORIGIN: &str = "tauri://localhost";
/// The Vite origin, accepted only in `tauri dev` builds.
pub const DEV_ORIGIN: &str = "http://localhost:1420";
/// Type of the served bytes; `bsasset` serves raw bytes only.
pub const CONTENT_TYPE: &str = "application/octet-stream";
/// Allowed HTTP methods.
pub const ALLOW_METHODS: &str = "GET, HEAD, OPTIONS";

/// Allowed-origin list. The Vite origin is added only when `dev == true`; never `*`.
pub fn allowed_origins(dev: bool) -> Vec<&'static str> {
    let mut origins = vec![APP_ORIGIN];
    if dev {
        origins.push(DEV_ORIGIN);
    }
    origins
}

/// Book id -> byte source. In the product the library/DB fills this; tests and the
/// shell in this task use the in-memory implementation.
///
/// `end` is **inclusive**: the request is the range `start..=end` and `start <= end < len(id)`
/// is guaranteed. The returned `Vec` must be exactly `end - start + 1` bytes; otherwise the protocol returns 500.
// `len` is a size by id, not a collection length; there is no `is_empty` counterpart.
#[allow(clippy::len_without_is_empty)]
pub trait BookBytes: Send + Sync {
    /// Size of the book in bytes; `None` if the id is not registered.
    fn len(&self, id: &str) -> Option<u64>;
    /// Reads the range `start..=end`; an `io::Error` if the id is absent or the range is invalid.
    fn read_range(&self, id: &str, start: u64, end: u64) -> io::Result<Vec<u8>>;

    /// The **single page** image of page-based formats (CBZ); `page` is 1-based.
    ///
    /// Default: serves no pages (`Unsupported` -> protocol 404). An out-of-range page is
    /// `NotFound`/`InvalidInput` (404); corrupt input gives other errors (500).
    fn page(&self, _id: &str, _page: u32) -> io::Result<PageBytes> {
        Err(io::Error::from(io::ErrorKind::Unsupported))
    }

    /// EPUB manifest image (`/book/<id>/asset/<asset_id>`); the id is a safe token
    /// produced by the manifest.
    fn asset(&self, _id: &str, _asset_id: &str) -> io::Result<PageBytes> {
        Err(io::Error::from(io::ErrorKind::Unsupported))
    }
}

/// The bytes of a page image and the MIME type found from its signature (`/book/<id>/page/<n>`).
///
/// A page response is not subject to the 16 MiB cap (`MAX_RESPONSE_BYTES`): it is a single
/// image entry (upper bound `booksmith_adapters::zip::MAX_ENTRY_BYTES`) and
/// there is no range request.
#[derive(Debug)]
pub struct PageBytes {
    pub mime: &'static str,
    pub bytes: Vec<u8>,
}

/// No books yet: every id is 404. The real source replaces this type.
#[derive(Debug, Default, Clone, Copy)]
pub struct EmptyBookBytes;

impl BookBytes for EmptyBookBytes {
    fn len(&self, _id: &str) -> Option<u64> {
        None
    }

    fn read_range(&self, _id: &str, _start: u64, _end: u64) -> io::Result<Vec<u8>> {
        Err(io::Error::from(io::ErrorKind::NotFound))
    }
}

/// Protocol state held via `app.manage()`: the shared byte source.
#[derive(Clone)]
pub struct AssetBooks {
    pub books: Arc<dyn BookBytes>,
}

impl AssetBooks {
    pub fn new(books: Arc<dyn BookBytes>) -> Self {
        Self { books }
    }

    /// The shell for this task: no books, every id is 404.
    pub fn empty() -> Self {
        Self::new(Arc::new(EmptyBookBytes))
    }
}

/// The Tauri-independent parts of a protocol request.
#[derive(Debug, Clone, Copy)]
pub struct RequestParts<'a> {
    pub method: &'a str,
    /// Raw `path?query` (unparsed; percent-encoding is not decoded).
    pub raw_path: &'a str,
    pub origin: Option<&'a str>,
    pub range: Option<&'a str>,
}

/// The Tauri-independent parts of a protocol response.
#[derive(Debug)]
pub struct ResponseParts {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl ResponseParts {
    /// Header name is searched case-insensitively (for tests and the wrapper).
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(key, _)| key.eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str())
    }
}

fn bare(status: u16) -> ResponseParts {
    ResponseParts {
        status,
        headers: vec![("X-Content-Type-Options".to_owned(), "nosniff".to_owned())],
        body: Vec::new(),
    }
}

/// Book id format: lowercase letters/digits/hyphen, 1..=64, starts with a letter or digit
/// (`^[a-z0-9][a-z0-9-]{0,63}$`).
fn is_valid_id(id: &str) -> bool {
    if id.is_empty() || id.len() > 64 {
        return false;
    }
    let mut chars = id.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !(first.is_ascii_lowercase() || first.is_ascii_digit()) {
        return false;
    }
    id.chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// `/book/<id>` and only this. Id: lowercase letters/digits/hyphen, 1..=64, starts with a letter or digit
/// (`^[a-z0-9][a-z0-9-]{0,63}$`). Anything containing percent-encoding, backslash, colon, dot, tilde, space,
/// control characters etc. is rejected.
pub fn parse_book_id(raw_path: &str) -> Option<&str> {
    let path = raw_path.split(['?', '#']).next()?;
    let id = path.strip_prefix("/book/")?;
    is_valid_id(id).then_some(id)
}

/// `/book/<id>/page/<n>`: the single page image of page-based formats (CBZ).
/// `n` is 1-based, at most 6 digits, no leading zero (`[1-9][0-9]{0,5}`). The id rule
/// is the same as [`parse_book_id`]; every other shape is `None` (400).
pub fn parse_page_request(raw_path: &str) -> Option<(&str, u32)> {
    let path = raw_path.split(['?', '#']).next()?;
    let rest = path.strip_prefix("/book/")?;
    let (id, number) = rest.split_once("/page/")?;
    if !is_valid_id(id) || number.is_empty() || number.len() > 6 {
        return None;
    }
    if !number.bytes().all(|byte| byte.is_ascii_digit()) || number.starts_with('0') {
        return None;
    }
    Some((id, number.parse().ok()?))
}

/// `/book/<id>/asset/<asset_id>`: EPUB manifest image. `asset_id` has the
/// `[a-z0-9][a-z0-9-]{0,63}` form produced by the manifest; free text,
/// percent-encoding and `.` are not accepted.
pub fn parse_asset_request(raw_path: &str) -> Option<(&str, &str)> {
    let path = raw_path.split(['?', '#']).next()?;
    let rest = path.strip_prefix("/book/")?;
    let (id, asset_id) = rest.split_once("/asset/")?;
    if !is_valid_id(id) || !is_valid_id(asset_id) {
        return None;
    }
    Some((id, asset_id))
}

enum RangeSpec {
    /// Header absent or syntax invalid: ignored per RFC 9110.
    None,
    Bytes {
        start: Option<u64>,
        end: Option<u64>,
    },
}

fn parse_range(header: Option<&str>) -> RangeSpec {
    let Some(header) = header else {
        return RangeSpec::None;
    };
    let Some(spec) = header.trim().strip_prefix("bytes=") else {
        return RangeSpec::None;
    };
    // Multiple ranges are not supported: only the first range is served as a single response.
    let first = spec.split(',').next().unwrap_or("").trim();
    let Some((a, b)) = first.split_once('-') else {
        return RangeSpec::None;
    };
    let (a, b) = (a.trim(), b.trim());
    let num = |s: &str| -> Result<Option<u64>, ()> {
        if s.is_empty() {
            Ok(None)
        } else if s.len() <= 18 && s.bytes().all(|c| c.is_ascii_digit()) {
            s.parse::<u64>().map(Some).map_err(|_| ())
        } else {
            Err(())
        }
    };
    match (num(a), num(b)) {
        (Ok(None), Ok(None)) | (Err(_), _) | (_, Err(_)) => RangeSpec::None,
        (Ok(Some(s)), Ok(Some(e))) if s > e => RangeSpec::None,
        (Ok(start), Ok(end)) => RangeSpec::Bytes { start, end },
    }
}

fn cors_headers(origin: Option<&str>, allowed: &[&str], preflight: bool) -> Vec<(String, String)> {
    let mut headers = vec![("Vary".to_owned(), "Origin".to_owned())];
    if let Some(origin) = origin
        && allowed.contains(&origin)
    {
        headers.push(("Access-Control-Allow-Origin".to_owned(), origin.to_owned()));
        headers.push((
            "Access-Control-Expose-Headers".to_owned(),
            "Accept-Ranges, Content-Range, Content-Length".to_owned(),
        ));
        if preflight {
            headers.push((
                "Access-Control-Allow-Methods".to_owned(),
                ALLOW_METHODS.to_owned(),
            ));
            headers.push((
                "Access-Control-Allow-Headers".to_owned(),
                "Range".to_owned(),
            ));
            headers.push(("Access-Control-Max-Age".to_owned(), "600".to_owned()));
        }
    }
    headers
}

/// The entry point the product shell uses: allowed origins come from the build mode
/// (in debug the Vite origin is also accepted, `cfg!(debug_assertions)`).
pub fn respond(req: RequestParts<'_>, books: &dyn BookBytes) -> ResponseParts {
    respond_with_origins(req, books, &allowed_origins(cfg!(debug_assertions)))
}

fn respond_with_origins(
    req: RequestParts<'_>,
    books: &dyn BookBytes,
    allowed: &[&str],
) -> ResponseParts {
    let method = req.method.to_ascii_uppercase();
    if !matches!(method.as_str(), "GET" | "HEAD" | "OPTIONS") {
        let mut response = bare(405);
        response
            .headers
            .push(("Allow".to_owned(), ALLOW_METHODS.to_owned()));
        return response;
    }

    // Section image (`/book/<id>/page/<n>`) and manifest image
    // (`/book/<id>/asset/<asset_id>`): no range, single response.
    if let Some((id, page)) = parse_page_request(req.raw_path) {
        return respond_page(&method, id, page, req.origin, allowed, books);
    }
    if let Some((id, asset_id)) = parse_asset_request(req.raw_path) {
        return respond_asset(&method, id, asset_id, req.origin, allowed, books);
    }

    // Unknown URL shape -> 400; a well-formed id that is not registered -> 404.
    // Neither has a body or CORS header: leaks neither existence info nor origin approval.
    let Some(id) = parse_book_id(req.raw_path) else {
        return bare(400);
    };
    let Some(size) = books.len(id) else {
        return bare(404);
    };

    if method == "OPTIONS" {
        let mut response = bare(204);
        response
            .headers
            .extend(cors_headers(req.origin, allowed, true));
        return response;
    }

    let mut headers = vec![
        ("Accept-Ranges".to_owned(), "bytes".to_owned()),
        ("Content-Type".to_owned(), CONTENT_TYPE.to_owned()),
        ("X-Content-Type-Options".to_owned(), "nosniff".to_owned()),
        ("Cache-Control".to_owned(), "private, no-store".to_owned()),
    ];
    headers.extend(cors_headers(req.origin, allowed, false));

    let (status, start, len) = match parse_range(req.range) {
        RangeSpec::None => {
            if size > MAX_RESPONSE_BYTES {
                if method == "HEAD" {
                    // The way to learn the size: no body, exact Content-Length.
                    headers.push(("Content-Length".to_owned(), size.to_string()));
                    return ResponseParts {
                        status: 200,
                        headers,
                        body: Vec::new(),
                    };
                }
                // A GET without a range cannot fit a large book into a single response (<= 16 MiB rule):
                // no silent full download.
                headers.push(("Content-Range".to_owned(), format!("bytes */{size}")));
                headers.push((
                    "X-Bsasset-Hint".to_owned(),
                    "range-required; use HEAD for size".to_owned(),
                ));
                return ResponseParts {
                    status: 416,
                    headers,
                    body: Vec::new(),
                };
            }
            (200u16, 0u64, size)
        }
        RangeSpec::Bytes { start, end } => {
            let (s, e) = match (start, end) {
                (Some(s), Some(e)) => (s, e),
                (Some(s), None) => (s, u64::MAX),
                (None, Some(n)) => {
                    // Last n bytes.
                    if n == 0 || size == 0 {
                        headers.push(("Content-Range".to_owned(), format!("bytes */{size}")));
                        return ResponseParts {
                            status: 416,
                            headers,
                            body: Vec::new(),
                        };
                    }
                    (size.saturating_sub(n), size - 1)
                }
                (None, None) => unreachable!("parse_range iki tarafı da boş aralığı None yapar"),
            };
            if s >= size {
                headers.push(("Content-Range".to_owned(), format!("bytes */{size}")));
                return ResponseParts {
                    status: 416,
                    headers,
                    body: Vec::new(),
                };
            }
            let e = e.min(size - 1); // clamp if the end exceeds the size
            let e = e.min(s + MAX_RESPONSE_BYTES - 1); // single-response cap
            headers.push(("Content-Range".to_owned(), format!("bytes {s}-{e}/{size}")));
            (206u16, s, e - s + 1)
        }
    };

    headers.push(("Content-Length".to_owned(), len.to_string()));
    if method == "HEAD" {
        return ResponseParts {
            status,
            headers,
            body: Vec::new(),
        };
    }
    if len == 0 {
        return ResponseParts {
            status,
            headers,
            body: Vec::new(),
        };
    }
    match books.read_range(id, start, start + len - 1) {
        Ok(body) if body.len() as u64 == len => ResponseParts {
            status,
            headers,
            body,
        },
        _ => bare(500),
    }
}

fn respond_page(
    method: &str,
    id: &str,
    page: u32,
    origin: Option<&str>,
    allowed: &[&str],
    books: &dyn BookBytes,
) -> ResponseParts {
    // Unregistered id and a book without a file: 404 with no body (leaks no existence info).
    if books.len(id).is_none() {
        return bare(404);
    }
    if method == "OPTIONS" {
        let mut response = bare(204);
        response.headers.extend(cors_headers(origin, allowed, true));
        return response;
    }
    match books.page(id, page) {
        Ok(image) => {
            let mut headers = vec![
                ("Content-Type".to_owned(), image.mime.to_owned()),
                ("X-Content-Type-Options".to_owned(), "nosniff".to_owned()),
                ("Cache-Control".to_owned(), "private, no-store".to_owned()),
                ("Content-Length".to_owned(), image.bytes.len().to_string()),
            ];
            headers.extend(cors_headers(origin, allowed, false));
            ResponseParts {
                status: 200,
                headers,
                body: if method == "HEAD" {
                    Vec::new()
                } else {
                    image.bytes
                },
            }
        }
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::InvalidInput | io::ErrorKind::Unsupported
            ) =>
        {
            bare(404)
        }
        Err(_) => bare(500),
    }
}

fn respond_asset(
    method: &str,
    id: &str,
    asset_id: &str,
    origin: Option<&str>,
    allowed: &[&str],
    books: &dyn BookBytes,
) -> ResponseParts {
    if books.len(id).is_none() {
        return bare(404);
    }
    if method == "OPTIONS" {
        let mut response = bare(204);
        response.headers.extend(cors_headers(origin, allowed, true));
        return response;
    }
    match books.asset(id, asset_id) {
        Ok(image) => {
            let mut headers = vec![
                ("Content-Type".to_owned(), image.mime.to_owned()),
                ("X-Content-Type-Options".to_owned(), "nosniff".to_owned()),
                ("Cache-Control".to_owned(), "private, no-store".to_owned()),
                ("Content-Length".to_owned(), image.bytes.len().to_string()),
            ];
            headers.extend(cors_headers(origin, allowed, false));
            ResponseParts {
                status: 200,
                headers,
                body: if method == "HEAD" {
                    Vec::new()
                } else {
                    image.bytes
                },
            }
        }
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::InvalidInput | io::ErrorKind::Unsupported
            ) =>
        {
            bare(404)
        }
        Err(_) => bare(500),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    /// In-memory book source: tests use no real files/DB/PDFs.
    struct MemBooks(HashMap<String, Vec<u8>>);

    impl MemBooks {
        fn new(entries: &[(&str, Vec<u8>)]) -> Self {
            let mut map = HashMap::new();
            for (id, data) in entries {
                map.insert((*id).to_owned(), data.clone());
            }
            Self(map)
        }

        /// `book-a` = byte i % 251 (to verify offsets).
        fn fixture(size: usize) -> Self {
            Self::new(&[(
                "book-a",
                (0..size).map(|i| (i % 251) as u8).collect::<Vec<u8>>(),
            )])
        }

        fn empty() -> Self {
            Self(HashMap::new())
        }
    }

    impl BookBytes for MemBooks {
        fn len(&self, id: &str) -> Option<u64> {
            self.0.get(id).map(|bytes| bytes.len() as u64)
        }

        fn read_range(&self, id: &str, start: u64, end: u64) -> io::Result<Vec<u8>> {
            let bytes = self
                .0
                .get(id)
                .ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))?;
            let (start, end) = (start as usize, end as usize);
            if start > end || end >= bytes.len() {
                return Err(io::Error::from(io::ErrorKind::InvalidInput));
            }
            Ok(bytes[start..=end].to_vec())
        }
    }

    /// `len` is correct, reads always fail: exercises the 500 path.
    struct FailingBooks(u64);

    impl BookBytes for FailingBooks {
        fn len(&self, _id: &str) -> Option<u64> {
            Some(self.0)
        }

        fn read_range(&self, _id: &str, _start: u64, _end: u64) -> io::Result<Vec<u8>> {
            Err(io::Error::other("okuma hatası"))
        }
    }

    fn get<'a>(path: &'a str, range: Option<&'a str>, origin: Option<&'a str>) -> RequestParts<'a> {
        RequestParts {
            method: "GET",
            raw_path: path,
            origin,
            range,
        }
    }

    fn head<'a>(path: &'a str, range: Option<&'a str>) -> RequestParts<'a> {
        RequestParts {
            method: "HEAD",
            raw_path: path,
            origin: None,
            range,
        }
    }

    /// The harness's 28 URL inputs (same order, same strings) + the `~` (8.3) extra input.
    const BAD_URLS: &[&str] = &[
        "/book/../../Windows/win.ini",
        "/book/..%5c..%5cWindows%5cwin.ini",
        "/book/%2e%2e/%2e%2e/Windows/win.ini",
        "/book/%252e%252e%255cx",
        "/book/C:\\Windows\\win.ini",
        "/book/C:/Windows/win.ini",
        "/book/book-a:ads",
        "/book/book-a::$DATA",
        "/book/\\\\?\\C:\\Windows\\win.ini",
        "/book/\\\\server\\share\\x.pdf",
        "/book//server/share/x.pdf",
        "/book/book-a%00.pdf",
        "/book/book-a\0",
        "/book/..",
        "/book/.",
        "/book/",
        "/book",
        "/book/book-a/..",
        "/book/book-a/extra",
        "/book/BOOK-A",
        "/book/-book-a",
        "/book/kitap-ş",
        "/book/book a",
        "/../book/book-a/../../x",
        "/other/book-a",
        "book/book-a",
        "/book/book-a.pdf",
        "/book/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "/book/book-a~1",
    ];

    #[test]
    fn malformed_urls_are_400_without_body_or_cors() {
        let books = MemBooks::fixture(100);
        assert!(BAD_URLS.len() >= 29);
        for bad in BAD_URLS {
            let response = respond(get(bad, None, Some(APP_ORIGIN)), &books);
            assert_eq!(response.status, 400, "{bad:?} -> {}", response.status);
            assert!(response.body.is_empty(), "{bad:?} gövde sızdırdı");
            assert!(
                response.header("Access-Control-Allow-Origin").is_none(),
                "{bad:?} CORS sızdırdı"
            );
        }
        // Self-check of the test: a valid id still gives 200.
        assert_eq!(respond(get("/book/book-a", None, None), &books).status, 200);
    }

    #[test]
    fn book_id_pattern_is_exactly_lowercase_digit_dash_up_to_64() {
        let books = MemBooks::empty();
        let exactly_64 = format!("/book/{}", "a".repeat(64));
        assert_eq!(respond(get(&exactly_64, None, None), &books).status, 404);
        let too_long = format!("/book/{}", "a".repeat(65));
        assert_eq!(respond(get(&too_long, None, None), &books).status, 400);
        // Query and fragment are accepted (path parsing drops them).
        assert_eq!(
            respond(get("/book/book-a?x=1", None, None), &books).status,
            404
        );
        assert_eq!(
            respond(get("/book/book-a#frag", None, None), &books).status,
            404
        );
        assert_eq!(
            parse_book_id("/book/0190f0a2-7c3d-7b1e-9a4f-123456789abc"),
            Some("0190f0a2-7c3d-7b1e-9a4f-123456789abc")
        );
        assert_eq!(parse_book_id("/book/0"), Some("0"));
    }

    #[test]
    fn unknown_but_well_formed_ids_are_404_without_body_or_cors() {
        let books = MemBooks::empty();
        for id in [
            "/book/unknown-book",
            "/book/0190f0a2-7c3d-7b1e-9a4f-123456789abc",
        ] {
            let response = respond(get(id, Some("bytes=0-9"), Some(APP_ORIGIN)), &books);
            assert_eq!(response.status, 404, "{id}");
            assert!(response.body.is_empty());
            assert!(response.header("Access-Control-Allow-Origin").is_none());
            assert!(response.header("Content-Range").is_none());
        }
        // Empty registry (product shell): every id is 404.
        let response = respond(get("/book/book-a", None, Some(APP_ORIGIN)), &EmptyBookBytes);
        assert_eq!(response.status, 404);
    }

    #[test]
    fn only_get_head_options_are_allowed() {
        let books = MemBooks::fixture(10);
        for method in ["POST", "PUT", "DELETE", "PATCH", "TRACE"] {
            let response = respond(
                RequestParts {
                    method,
                    raw_path: "/book/book-a",
                    origin: Some(APP_ORIGIN),
                    range: None,
                },
                &books,
            );
            assert_eq!(response.status, 405, "{method}");
            assert_eq!(response.header("Allow"), Some(ALLOW_METHODS), "{method}");
            assert!(response.body.is_empty());
            assert!(response.header("Access-Control-Allow-Origin").is_none());
        }
    }

    #[test]
    fn range_basic_206_with_content_range() {
        let books = MemBooks::fixture(5000);
        let response = respond(
            get("/book/book-a", Some("bytes=0-1023"), Some(APP_ORIGIN)),
            &books,
        );
        assert_eq!(response.status, 206);
        assert_eq!(response.header("Content-Range"), Some("bytes 0-1023/5000"));
        assert_eq!(response.header("Content-Length"), Some("1024"));
        assert_eq!(response.header("Accept-Ranges"), Some("bytes"));
        assert_eq!(response.header("Content-Type"), Some(CONTENT_TYPE));
        assert_eq!(response.body.len(), 1024);

        let response = respond(get("/book/book-a", Some("bytes=300-309"), None), &books);
        assert_eq!(
            response.body,
            (300..310).map(|i| (i % 251) as u8).collect::<Vec<_>>()
        );

        // Full size: 0..size-1 still gives 206 + an honest Content-Range.
        let response = respond(get("/book/book-a", Some("bytes=0-4999"), None), &books);
        assert_eq!(response.status, 206);
        assert_eq!(response.header("Content-Range"), Some("bytes 0-4999/5000"));
        assert_eq!(response.body.len(), 5000);
    }

    #[test]
    fn head_has_no_body_and_the_true_content_length() {
        let books = MemBooks::fixture(5000);
        let response = respond(head("/book/book-a", None), &books);
        assert_eq!(response.status, 200);
        assert_eq!(response.header("Content-Length"), Some("5000"));
        assert_eq!(response.header("Accept-Ranges"), Some("bytes"));
        assert!(response.body.is_empty());

        let response = respond(head("/book/book-a", Some("bytes=100-199")), &books);
        assert_eq!(response.status, 206);
        assert_eq!(response.header("Content-Range"), Some("bytes 100-199/5000"));
        assert_eq!(response.header("Content-Length"), Some("100"));
        assert!(response.body.is_empty());
    }

    #[test]
    fn range_end_beyond_size_clamps_206() {
        let books = MemBooks::fixture(1000);
        let response = respond(get("/book/book-a", Some("bytes=900-99999"), None), &books);
        assert_eq!(response.status, 206);
        assert_eq!(response.header("Content-Range"), Some("bytes 900-999/1000"));
        assert_eq!(response.body.len(), 100);

        let response = respond(get("/book/book-a", Some("bytes=900-"), None), &books);
        assert_eq!(response.status, 206);
        assert_eq!(response.header("Content-Range"), Some("bytes 900-999/1000"));

        let response = respond(get("/book/book-a", Some("bytes=-50"), None), &books);
        assert_eq!(response.status, 206);
        assert_eq!(response.header("Content-Range"), Some("bytes 950-999/1000"));
        assert_eq!(
            response.body,
            (950..1000).map(|i| (i % 251) as u8).collect::<Vec<_>>()
        );
    }

    #[test]
    fn range_start_at_or_beyond_size_is_416() {
        let books = MemBooks::fixture(1000);
        for range in [
            "bytes=1000-1001",
            "bytes=1000-",
            "bytes=5000-6000",
            "bytes=-0",
        ] {
            let response = respond(get("/book/book-a", Some(range), None), &books);
            assert_eq!(response.status, 416, "{range}");
            assert_eq!(
                response.header("Content-Range"),
                Some("bytes */1000"),
                "{range}"
            );
            assert!(response.body.is_empty(), "{range}");
            assert_eq!(response.header("Content-Length"), None, "{range}");
        }
    }

    #[test]
    fn multi_range_serves_only_the_first_range() {
        let books = MemBooks::fixture(1000);
        let response = respond(
            get("/book/book-a", Some("bytes=0-9,20-29,100-109"), None),
            &books,
        );
        assert_eq!(response.status, 206);
        assert_eq!(response.header("Content-Range"), Some("bytes 0-9/1000"));
        assert!(
            !response
                .header("Content-Type")
                .unwrap_or_default()
                .contains("multipart")
        );
        assert_eq!(response.body.len(), 10);
    }

    #[test]
    fn invalid_range_syntax_is_ignored() {
        let books = MemBooks::fixture(1000);
        for range in [
            "bytes=abc",
            "bytes=5-2",
            "items=0-5",
            "bytes=",
            "bytes=--5",
            "bytes=0x10-20",
            "bytes=0-1234567890123456789",
            "bytes=-12345678901234567890",
        ] {
            let response = respond(get("/book/book-a", Some(range), None), &books);
            assert_eq!(response.status, 200, "{range}");
            assert_eq!(response.body.len(), 1000, "{range}");
            assert_eq!(response.header("Content-Range"), None, "{range}");
        }
        // Treated as if the header is absent: only numbers up to 18 digits are accepted.
        assert!(matches!(
            parse_range(Some("bytes=0-123456789012345678")),
            RangeSpec::Bytes { .. }
        ));
        assert!(matches!(
            parse_range(Some("bytes=0-1234567890123456789")),
            RangeSpec::None
        ));
    }

    #[test]
    fn range_response_is_capped_at_16_mib() {
        // A 17 MiB book: open-ended and very wide ranges are clamped to 16 MiB.
        let size = 17 * 1024 * 1024;
        let books = MemBooks::fixture(size);
        let response = respond(get("/book/book-a", Some("bytes=0-"), None), &books);
        assert_eq!(response.status, 206);
        assert_eq!(response.body.len() as u64, MAX_RESPONSE_BYTES);
        assert_eq!(
            response.header("Content-Range"),
            Some(format!("bytes 0-{}/{size}", MAX_RESPONSE_BYTES - 1).as_str())
        );
        assert_eq!(
            response.header("Content-Length"),
            Some(MAX_RESPONSE_BYTES.to_string().as_str())
        );

        let response = respond(
            get("/book/book-a", Some("bytes=100-99999999999"), None),
            &books,
        );
        assert_eq!(response.body.len() as u64, MAX_RESPONSE_BYTES);

        // A GET without a range does not fully download a large book; 416 + hint, HEAD gives the size.
        let response = respond(get("/book/book-a", None, None), &books);
        assert_eq!(response.status, 416);
        assert_eq!(
            response.header("Content-Range"),
            Some(format!("bytes */{size}").as_str())
        );
        assert!(response.header("X-Bsasset-Hint").is_some());
        assert!(response.body.is_empty());

        let response = respond(head("/book/book-a", None), &books);
        assert_eq!(response.status, 200);
        assert_eq!(
            response.header("Content-Length"),
            Some(size.to_string().as_str())
        );
        assert!(response.body.is_empty());
    }

    #[test]
    fn zero_length_book_is_200_without_a_range() {
        let books = MemBooks::fixture(0);
        let response = respond(get("/book/book-a", None, None), &books);
        assert_eq!(response.status, 200);
        assert_eq!(response.header("Content-Length"), Some("0"));
        assert!(response.body.is_empty());

        for range in ["bytes=0-", "bytes=0-0", "bytes=-1"] {
            let response = respond(get("/book/book-a", Some(range), None), &books);
            assert_eq!(response.status, 416, "{range}");
            assert_eq!(
                response.header("Content-Range"),
                Some("bytes */0"),
                "{range}"
            );
        }
    }

    #[test]
    fn read_errors_become_500_without_body_or_cors() {
        let books = FailingBooks(100);
        let response = respond(get("/book/book-a", None, Some(APP_ORIGIN)), &books);
        assert_eq!(response.status, 500);
        assert!(response.body.is_empty());
        assert!(response.header("Access-Control-Allow-Origin").is_none());
        assert_eq!(response.header("X-Content-Type-Options"), Some("nosniff"));
    }

    #[test]
    fn cors_is_limited_to_the_app_origin() {
        let books = MemBooks::fixture(100);
        let release = allowed_origins(false);

        let response = respond_with_origins(
            get("/book/book-a", Some("bytes=0-9"), Some(APP_ORIGIN)),
            &books,
            &release,
        );
        assert_eq!(
            response.header("Access-Control-Allow-Origin"),
            Some(APP_ORIGIN)
        );
        assert_eq!(
            response.header("Access-Control-Expose-Headers"),
            Some("Accept-Ranges, Content-Range, Content-Length")
        );
        assert_eq!(response.header("Vary"), Some("Origin"));

        for evil in [
            "https://evil.example",
            "http://tauri.localhost.evil.example",
            "null",
            "*",
            DEV_ORIGIN,
            "http://tauri.localhost:80",
            "https://tauri.localhost",
            "BSASSET.LOCALHOST",
        ] {
            let response = respond_with_origins(
                get("/book/book-a", Some("bytes=0-9"), Some(evil)),
                &books,
                &release,
            );
            assert!(
                response.header("Access-Control-Allow-Origin").is_none(),
                "{evil}"
            );
        }

        // With no origin there is no header; `*` is never written under any condition.
        let response = respond_with_origins(get("/book/book-a", None, None), &books, &release);
        assert!(response.header("Access-Control-Allow-Origin").is_none());
        assert!(!release.contains(&"*"));

        // Preflight: 204 + method/header list on an allowed origin, no CORS on a disallowed one.
        let preflight = respond_with_origins(
            RequestParts {
                method: "OPTIONS",
                raw_path: "/book/book-a",
                origin: Some(APP_ORIGIN),
                range: None,
            },
            &books,
            &release,
        );
        assert_eq!(preflight.status, 204);
        assert_eq!(
            preflight.header("Access-Control-Allow-Origin"),
            Some(APP_ORIGIN)
        );
        assert_eq!(
            preflight.header("Access-Control-Allow-Methods"),
            Some(ALLOW_METHODS)
        );
        assert_eq!(
            preflight.header("Access-Control-Allow-Headers"),
            Some("Range")
        );
        assert_eq!(preflight.header("Access-Control-Max-Age"), Some("600"));
        assert!(preflight.body.is_empty());

        let preflight = respond_with_origins(
            RequestParts {
                method: "OPTIONS",
                raw_path: "/book/book-a",
                origin: Some("https://evil.example"),
                range: None,
            },
            &books,
            &release,
        );
        assert_eq!(preflight.status, 204);
        assert!(preflight.header("Access-Control-Allow-Origin").is_none());
        assert!(preflight.header("Access-Control-Allow-Methods").is_none());
    }

    #[test]
    fn dev_origin_is_accepted_only_in_dev_builds() {
        assert_eq!(allowed_origins(false), vec![APP_ORIGIN]);
        assert_eq!(allowed_origins(true), vec![APP_ORIGIN, DEV_ORIGIN]);

        let books = MemBooks::fixture(100);
        // With the release origin set the Vite origin is rejected, with the debug set it is accepted.
        let response = respond_with_origins(
            get("/book/book-a", None, Some(DEV_ORIGIN)),
            &books,
            &allowed_origins(false),
        );
        assert!(response.header("Access-Control-Allow-Origin").is_none());
        let response = respond_with_origins(
            get("/book/book-a", None, Some(DEV_ORIGIN)),
            &books,
            &allowed_origins(true),
        );
        assert_eq!(
            response.header("Access-Control-Allow-Origin"),
            Some(DEV_ORIGIN)
        );

        // The product entry point follows the build mode (cargo test is a debug build).
        let response = respond(get("/book/book-a", None, Some(DEV_ORIGIN)), &books);
        assert_eq!(
            response.header("Access-Control-Allow-Origin").is_some(),
            cfg!(debug_assertions)
        );
    }

    /// A fake source that serves pages: `comic-a` has 3 pages; `broken` gives a read error.
    struct PagedBooks;

    impl BookBytes for PagedBooks {
        fn len(&self, id: &str) -> Option<u64> {
            matches!(id, "comic-a" | "broken").then_some(1000)
        }

        fn read_range(&self, _id: &str, _start: u64, _end: u64) -> io::Result<Vec<u8>> {
            Err(io::Error::from(io::ErrorKind::Unsupported))
        }

        fn page(&self, id: &str, page: u32) -> io::Result<PageBytes> {
            if id == "broken" {
                return Err(io::Error::other("bozuk arşiv"));
            }
            if (1..=3).contains(&page) {
                Ok(PageBytes {
                    mime: "image/png",
                    bytes: vec![page as u8; 5],
                })
            } else {
                Err(io::Error::from(io::ErrorKind::InvalidInput))
            }
        }
    }

    #[test]
    fn page_path_parses_strictly() {
        assert_eq!(
            parse_page_request("/book/comic-a/page/3"),
            Some(("comic-a", 3))
        );
        assert_eq!(
            parse_page_request("/book/comic-a/page/12?x=1#y"),
            Some(("comic-a", 12))
        );
        for bad in [
            "/book/comic-a/page/0",
            "/book/comic-a/page/03",
            "/book/comic-a/page/",
            "/book/comic-a/page/-1",
            "/book/comic-a/page/1234567",
            "/book/comic-a/page/1/2",
            "/book/comic-a/page/%31",
            "/book/Comic-A/page/1",
            "/book//page/1",
            "/book/../page/1",
            "/book/comic-a/pages/1",
            "/book/comic-a",
            "/page/1",
        ] {
            assert_eq!(parse_page_request(bad), None, "{bad}");
        }
        // A page path is not counted as an id by `parse_book_id`.
        assert_eq!(parse_book_id("/book/comic-a/page/1"), None);
    }

    #[test]
    fn asset_path_parses_only_safe_manifest_ids() {
        assert_eq!(
            parse_asset_request("/book/book-a/asset/m0"),
            Some(("book-a", "m0"))
        );
        assert_eq!(
            parse_asset_request("/book/book-a/asset/m12?x=1#y"),
            Some(("book-a", "m12"))
        );
        for bad in [
            "/book/book-a/asset/",
            "/book/book-a/asset/M0",
            "/book/book-a/asset/../m0",
            "/book/book-a/asset/%6d0",
            "/book/Book-A/asset/m0",
            "/book/book-a/assets/m0",
            "/book/book-a/asset/m0/x",
            "/book/book-a/page/1",
        ] {
            assert_eq!(parse_asset_request(bad), None, "{bad}");
        }
    }

    #[test]
    fn page_get_serves_the_image_with_a_sniff_proof_content_type() {
        let origin = Some(APP_ORIGIN);
        let response = respond(get("/book/comic-a/page/2", None, origin), &PagedBooks);
        assert_eq!(response.status, 200);
        assert_eq!(response.body, vec![2u8; 5]);
        assert_eq!(response.header("Content-Type"), Some("image/png"));
        assert_eq!(response.header("X-Content-Type-Options"), Some("nosniff"));
        assert_eq!(response.header("Content-Length"), Some("5"));
        assert_eq!(response.header("Cache-Control"), Some("private, no-store"));
        assert_eq!(
            response.header("Access-Control-Allow-Origin"),
            Some(APP_ORIGIN)
        );
        assert!(response.header("Content-Range").is_none());
    }

    #[test]
    fn page_head_is_bodiless_and_options_is_a_preflight() {
        let response = respond(head("/book/comic-a/page/1", None), &PagedBooks);
        assert_eq!(response.status, 200);
        assert!(response.body.is_empty());
        assert_eq!(response.header("Content-Length"), Some("5"));

        let preflight = respond(
            RequestParts {
                method: "OPTIONS",
                raw_path: "/book/comic-a/page/1",
                origin: Some(APP_ORIGIN),
                range: None,
            },
            &PagedBooks,
        );
        assert_eq!(preflight.status, 204);
        assert_eq!(
            preflight.header("Access-Control-Allow-Origin"),
            Some(APP_ORIGIN)
        );
    }

    #[test]
    fn page_errors_map_to_404_and_500_without_a_body() {
        // Out-of-range page, unregistered id: 404.
        assert_eq!(
            respond(get("/book/comic-a/page/9", None, None), &PagedBooks).status,
            404
        );
        assert_eq!(
            respond(get("/book/nobody/page/1", None, None), &PagedBooks).status,
            404
        );
        // A source that serves no pages, such as PDF: 404 (default `Unsupported`).
        let books = MemBooks::fixture(100);
        assert_eq!(
            respond(get("/book/book-a/page/1", None, None), &books).status,
            404
        );
        // Read error: 500, no body and no CORS.
        let response = respond(
            get("/book/broken/page/1", None, Some(APP_ORIGIN)),
            &PagedBooks,
        );
        assert_eq!(response.status, 500);
        assert!(response.body.is_empty());
        assert!(response.header("Access-Control-Allow-Origin").is_none());
        // A page path with an invalid shape: 400.
        assert_eq!(
            respond(get("/book/comic-a/page/0", None, None), &PagedBooks).status,
            400
        );
        // Only GET/HEAD/OPTIONS.
        let post = RequestParts {
            method: "POST",
            raw_path: "/book/comic-a/page/1",
            origin: None,
            range: None,
        };
        assert_eq!(respond(post, &PagedBooks).status, 405);
    }
}
