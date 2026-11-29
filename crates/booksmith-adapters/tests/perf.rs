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

#[cfg(all(windows, feature = "test-support"))]
mod winmem {
    use std::mem::size_of;

    #[repr(C)]
    struct ProcessMemoryCounters {
        cb: u32,
        page_fault_count: u32,
        peak_working_set: usize,
        working_set: usize,
        quota_peak_paged: usize,
        quota_paged: usize,
        quota_peak_non_paged: usize,
        quota_non_paged: usize,
        pagefile: usize,
        peak_pagefile: usize,
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetCurrentProcess() -> isize;
        fn K32GetProcessMemoryInfo(
            process: isize,
            counters: *mut ProcessMemoryCounters,
            cb: u32,
        ) -> i32;
    }
    /// (peak working set, peak pagefile/commit) in bytes.
    pub fn peak() -> (usize, usize) {
        let mut counters = ProcessMemoryCounters {
            cb: size_of::<ProcessMemoryCounters>() as u32,
            page_fault_count: 0,
            peak_working_set: 0,
            working_set: 0,
            quota_peak_paged: 0,
            quota_paged: 0,
            quota_peak_non_paged: 0,
            quota_non_paged: 0,
            pagefile: 0,
            peak_pagefile: 0,
        };
        // SAFETY: valid pseudo-handle and a correctly sized, zero-initialized structure.
        unsafe { K32GetProcessMemoryInfo(GetCurrentProcess(), &mut counters, counters.cb) };
        (counters.peak_working_set, counters.peak_pagefile)
    }
}

/// Synthetic 200-page (3 MiB) CBR with 12 threads requesting mixed pages: the Rust side of the
/// "continue reading" plus thumbnail strip plus page cache load. Prints peak memory and elapsed time;
/// the bound is peak working set < 400 MiB. RAR compression cannot be produced here (UnRAR licensing),
/// so this is a STORE archive and does not measure a solid archive's window memory.
#[cfg(feature = "test-support")]
#[test]
#[ignore = "manual measurement (--features test-support)"]
fn cbr_concurrent_page_requests_peak_memory() {
    use booksmith_adapters::testutil::{RarBuilder, RarVersion, tiny_png};
    use std::io::Write;
    let pages: usize = std::env::var("BS_PERF_PAGES")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(200);
    const PAGE_BYTES: usize = 3 * 1024 * 1024;
    const THREADS: usize = 12;
    const ROUNDS: usize = 40;
    let dir = std::env::var_os("BS_PERF_DIR").map_or_else(std::env::temp_dir, PathBuf::from);
    let path = dir.join("bs-perf-cbr.cbr");
    if !path.exists() {
        // Building the archive needs ~1 GiB of temporary memory; exit here so the measurement runs
        // in a clean process.
        let mut builder = RarBuilder::new();
        for index in 0..pages {
            let mut page = tiny_png();
            let mut state = index as u32 + 1;
            while page.len() < PAGE_BYTES {
                state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                page.push((state >> 24) as u8);
            }
            builder.file(&format!("{index:03}.png"), &page);
        }
        std::fs::File::create(&path)
            .and_then(|mut f| f.write_all(&builder.finish(RarVersion::Rar5)))
            .expect("write");
        println!("archive created; run the test again to measure");
        return;
    }
    let source = std::sync::Arc::new(ComicSource::open(&path).expect("open"));
    let started = Instant::now();
    let handles: Vec<_> = (0..THREADS)
        .map(|t| {
            let source = std::sync::Arc::clone(&source);
            std::thread::spawn(move || {
                for round in 0..ROUNDS {
                    // Mostly local access: neighbouring pages plus an occasional distant jump.
                    let page = if round % 5 == 4 {
                        (t * 37 + round * 11) % pages
                    } else {
                        (t * 3 + round / 5) % pages
                    };
                    source.read_page(page).expect("page");
                }
            })
        })
        .collect();
    for handle in handles {
        handle.join().expect("join");
    }
    let elapsed = started.elapsed();
    #[cfg(windows)]
    {
        let (ws, commit) = winmem::peak();
        println!(
            "CBR 200x3MiB, {THREADS} threads x {ROUNDS} requests: {elapsed:?}; peak working set {} MiB, peak commit {} MiB",
            ws / (1024 * 1024),
            commit / (1024 * 1024)
        );
        assert!(ws < 400 * 1024 * 1024, "peak working set is too high");
    }
}

/// Read-only archive header inspection (no extraction; names and content are not printed).
/// Set `BS_PERF_REAL` to the archive path.
#[test]
#[ignore = "manual diagnosis (BS_PERF_REAL)"]
fn inspect_real_cbr_headers() {
    use unrar::{Archive, VolumeInfo};
    let Some(path) = env_path("BS_PERF_REAL") else {
        return;
    };
    let archive = Archive::new(&path).open_for_listing().expect("list");
    let solid = archive.is_solid();
    let volume = archive.volume_info() != VolumeInfo::None;
    let (mut count, mut dirs, mut total, mut max, mut enc) = (0usize, 0usize, 0u64, 0u64, 0usize);
    let mut methods = std::collections::BTreeMap::<u32, usize>::new();
    let mut sizes = Vec::new();
    for header in archive {
        let header = header.expect("header");
        if header.is_directory() {
            dirs += 1;
            continue;
        }
        count += 1;
        total += header.unpacked_size;
        max = max.max(header.unpacked_size);
        enc += usize::from(header.is_encrypted());
        *methods.entry(header.method).or_default() += 1;
        sizes.push(header.unpacked_size);
    }
    let file = std::fs::metadata(&path).expect("meta").len();
    println!(
        "solid={solid} volume={volume} files={count} dirs={dirs} encrypted={enc} unpacked_total={} MiB max_entry={} MiB file={} MiB methods={methods:?}",
        total >> 20,
        max >> 20,
        file >> 20
    );
    sizes.sort_unstable();
    println!(
        "entry size MiB: min {} median {} max {}",
        sizes[0] >> 20,
        sizes[sizes.len() / 2] >> 20,
        sizes[sizes.len() - 1] >> 20
    );
    let source = ComicSource::open(&path).expect("open");
    println!("pages={}", source.page_count());
}

/// Read-only timings + memory: first/60th/last page and 5 concurrent requests. Set `BS_PERF_REAL`.
#[cfg(all(windows, feature = "test-support"))]
#[test]
#[ignore = "manual diagnosis (BS_PERF_REAL)"]
fn real_cbr_page_timings() {
    let Some(path) = env_path("BS_PERF_REAL") else {
        return;
    };
    let t = Instant::now();
    let source = std::sync::Arc::new(ComicSource::open(&path).expect("open"));
    println!("open {:?} ws {:?}", t.elapsed(), winmem::peak());
    let last = source.page_count() - 1;
    for page in [0usize, 59, last] {
        let t = Instant::now();
        let image = source.read_page(page).expect("page");
        println!(
            "page {} -> {} KiB in {:?}; peak ws {} MiB",
            page + 1,
            image.bytes.len() >> 10,
            t.elapsed(),
            winmem::peak().0 >> 20
        );
    }
    let t = Instant::now();
    let handles: Vec<_> = [100usize, 200, 300, 400, 500]
        .into_iter()
        .map(|page| {
            let source = std::sync::Arc::clone(&source);
            std::thread::spawn(move || {
                let t = Instant::now();
                source.read_page(page).expect("page");
                t.elapsed()
            })
        })
        .collect();
    let each: Vec<_> = handles
        .into_iter()
        .map(|h| h.join().expect("join"))
        .collect();
    println!(
        "5 concurrent total {:?} each {each:?}; peak ws {} MiB",
        t.elapsed(),
        winmem::peak().0 >> 20
    );
}
