//! Manually run measurements (`#[ignore]`): a large CBR and a large DOCX.
//!
//! The files are synthetic and not kept in this repository; they are supplied via environment variables:
//! - `BS_PERF_CBR`: a large (~500 MB) RAR5 STORE archive (with image signatures, 5 MiB pages).
//! - `BS_PERF_DOCX`: a large DOCX (a multi-paragraph `word/document.xml`).
//!
//! Run with: `cargo test -p booksmith-adapters --release --test perf -- --ignored --nocapture`.
//! Timings are written to stdout; peak memory is measured externally (`PeakWorkingSet64`).

use std::path::PathBuf;
use std::time::Instant;

use booksmith_adapters::comic::ComicSource;
use booksmith_adapters::text::TextSource;

fn env_path(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).map(PathBuf::from)
}

#[test]
#[ignore = "needs a large file (BS_PERF_CBR)"]
fn big_cbr_open_and_first_pages() {
    let Some(path) = env_path("BS_PERF_CBR") else {
        return;
    };
    let size = std::fs::metadata(&path).expect("size").len();
    let started = Instant::now();
    let source = ComicSource::open(&path).expect("open");
    let opened = started.elapsed();
    let first = Instant::now();
    let page = source.read_page(0).expect("first page");
    let first_ms = first.elapsed();
    let middle = Instant::now();
    let mid = source.page_count() / 2;
    source.read_page(mid).expect("middle page");
    let middle_ms = middle.elapsed();
    let last = Instant::now();
    source
        .read_page(source.page_count() - 1)
        .expect("last page");
    let last_ms = last.elapsed();
    println!(
        "CBR {} MiB, {} sayfa: open {:?}, ilk sayfa {:?} ({} bayt), orta sayfa {:?}, son sayfa {:?}, ilk sayfaya kadar toplam {:?}",
        size / (1024 * 1024),
        source.page_count(),
        opened,
        first_ms,
        page.bytes.len(),
        middle_ms,
        last_ms,
        opened + first_ms
    );
}

#[test]
#[ignore = "needs a large file (BS_PERF_DOCX)"]
fn big_docx_open() {
    let Some(path) = env_path("BS_PERF_DOCX") else {
        return;
    };
    let size = std::fs::metadata(&path).expect("size").len();
    let started = Instant::now();
    let source = TextSource::open(&path).expect("open");
    println!(
        "DOCX {} MiB: {} sayfa, {} başlık, açılış {:?}",
        size / (1024 * 1024),
        source.page_count(),
        source.headings().len(),
        started.elapsed()
    );
}
