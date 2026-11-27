//! Folder scan: finds supported book files in the folder the user points to,
//! compares them with the library, **classifies** them and (if the user confirms) imports them.
//!
//! Three stages, two I/O, one DB:
//! 1. [`walk_folder`]: file system only. Depth and file count are bounded; symbolic
//!    links/junctions are **not followed** (loop protection), hidden/system folders and files are skipped.
//!    Book files are looked at only via `metadata`; nothing is written.
//! 2. [`classify`]: a decision for each file (new / in library / duplicate / moved / corrupt). It only
//!    reads from the DB. The duplicate decision is made **by content hash** (the full hash if the quick hash matches).
//! 3. [`import_files`]: only "new" files, via `register_file` (files are not copied or moved).
//!
//! All of them check the `cancel` flag often and report progress via the `progress` callback;
//! the caller (src-tauri) runs them on a background thread. No full paths go
//! into logs/error messages; samples return only the file name.

use std::collections::{HashMap, VecDeque};
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, PoisonError};

use booksmith_store::books::{
    Book, book_by_path_key, books_by_quick_hash_and_size, set_content_hash,
};
use rusqlite::Connection;

use crate::error::ImportError;
use crate::format::detect_format;
use crate::hash::{content_hash, quick_hash};
use crate::path_key::path_key;
use crate::register::{Origin, register_file};

/// Extensions counted as books in a folder scan. Must be the same list as `src-tauri/src/paths.rs` `SUPPORTED_EXT` and
/// `src/ipc/index.ts` `BOOK_PICKER_EXTENSIONS` (a src-tauri test verifies the
/// equality). `detect_format`'s image/`cbt`/`cb7` extensions are NOT part of the folder scan: these are the
/// seven formats the single-file picker can open.
pub const BOOK_EXTENSIONS: &[&str] = &["pdf", "epub", "cbz", "cbr", "txt", "md", "docx"];

/// Scan limits.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScanLimits {
    /// At most this many subfolder levels deep (root = 0).
    pub max_depth: usize,
    /// At most this many files are examined (supported and unsupported); `truncated` if exceeded.
    pub max_files: usize,
}

impl Default for ScanLimits {
    fn default() -> Self {
        Self {
            max_depth: 12,
            max_files: 50_000,
        }
    }
}

/// Upper bound on sample lists (the summary dialog shows the "first N files").
pub const SAMPLE_LIMIT: usize = 20;

/// A supported file that was found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FoundFile {
    pub path: PathBuf,
    pub size: u64,
}

/// Result of [`walk_folder`].
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct WalkResult {
    pub files: Vec<FoundFile>,
    /// Total number of files examined.
    pub examined: u32,
    /// Number of files with an unsupported extension.
    pub unsupported: u32,
    /// Number of symbolic links/junctions not followed (loop protection).
    pub skipped_links: u32,
    /// Number of folders and files skipped because they are hidden/system.
    pub skipped_hidden: u32,
    /// Number of unreadable folders.
    pub unreadable_dirs: u32,
    /// The depth or file-count limit was exceeded: the list may be incomplete.
    pub truncated: bool,
    pub cancelled: bool,
}

fn is_book_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
            BOOK_EXTENSIONS
                .iter()
                .any(|supported| supported.eq_ignore_ascii_case(extension))
        })
}

/// Whether it is a hidden or system entry: the name starts with `.`, Windows system folders starting with `$`
/// (`$RECYCLE.BIN`), or on Windows the `HIDDEN`/`SYSTEM` attribute.
fn is_hidden(name: &str, metadata: Option<&std::fs::Metadata>) -> bool {
    if name.starts_with('.') || name.starts_with('$') {
        return true;
    }
    #[cfg(windows)]
    if let Some(metadata) = metadata {
        use std::os::windows::fs::MetadataExt;
        const HIDDEN: u32 = 0x2;
        const SYSTEM: u32 = 0x4;
        return metadata.file_attributes() & (HIDDEN | SYSTEM) != 0;
    }
    #[cfg(not(windows))]
    let _ = metadata;
    false
}

/// Finds supported files under `root`. `progress(examined, found)` is called once every 64 files.
/// An error if the root is unreadable; subfolder errors are counted but do not stop the scan.
pub fn walk_folder(
    root: &Path,
    limits: ScanLimits,
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(u32, u32),
) -> Result<WalkResult, ImportError> {
    if !std::fs::metadata(root)?.is_dir() {
        return Err(ImportError::NotAFile);
    }
    let mut result = WalkResult::default();
    let mut queue: VecDeque<(PathBuf, usize)> = VecDeque::new();
    queue.push_back((root.to_path_buf(), 0));

    'dirs: while let Some((dir, depth)) = queue.pop_front() {
        let entries = match std::fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(_) => {
                result.unreadable_dirs += 1;
                continue;
            }
        };
        for entry in entries {
            if cancel.load(Ordering::Relaxed) {
                result.cancelled = true;
                break 'dirs;
            }
            let Ok(entry) = entry else {
                result.unreadable_dirs += 1;
                continue;
            };
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            let name = entry.file_name();
            let name = name.to_string_lossy();
            let metadata = entry.metadata().ok();
            if is_hidden(&name, metadata.as_ref()) {
                result.skipped_hidden += 1;
                continue;
            }
            // Links are not followed: loops and escaping the folder are prevented.
            if file_type.is_symlink() {
                result.skipped_links += 1;
                continue;
            }
            let path = entry.path();
            if file_type.is_dir() {
                if depth >= limits.max_depth {
                    result.truncated = true;
                } else {
                    queue.push_back((path, depth + 1));
                }
                continue;
            }
            if !file_type.is_file() {
                continue;
            }
            if result.examined as usize >= limits.max_files {
                result.truncated = true;
                break 'dirs;
            }
            result.examined += 1;
            if is_book_extension(&path) {
                let size = metadata.map_or(0, |metadata| metadata.len());
                result.files.push(FoundFile { path, size });
            } else {
                result.unsupported += 1;
            }
            if result.examined.is_multiple_of(64) {
                progress(result.examined, result.files.len() as u32);
            }
        }
    }
    progress(result.examined, result.files.len() as u32);
    // Stable order: the same folder gives the same list on every scan.
    result
        .files
        .sort_by(|left, right| left.path.cmp(&right.path));
    Ok(result)
}

/// Reason a file is corrupt/unreadable (shown to the user as a localized explanation).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CorruptReason {
    /// 0 bytes.
    Empty,
    /// Could not be opened (locked, no permission, online-only file).
    Unreadable,
    /// The content does not match the extension's format (no PDF/ZIP/RAR signature).
    BadSignature,
}

impl CorruptReason {
    /// IPC/i18n code.
    pub fn code(self) -> &'static str {
        match self {
            Self::Empty => "empty",
            Self::Unreadable => "unreadable",
            Self::BadSignature => "bad-signature",
        }
    }
}

/// A cheap health check: size + header signature. Full validation is in the reader (this catches "definitely
/// corrupt" and lets "maybe fine" through).
fn check_readable(file: &FoundFile) -> Result<(), CorruptReason> {
    if file.size == 0 {
        return Err(CorruptReason::Empty);
    }
    let extension = file
        .path
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let mut head = [0u8; 1024];
    let read = File::open(&file.path)
        .and_then(|mut handle| handle.read(&mut head))
        .map_err(|_| CorruptReason::Unreadable)?;
    let head = &head[..read];
    let zip = head.starts_with(b"PK\x03\x04");
    let ok = match extension.as_str() {
        "pdf" => head.windows(4).any(|window| window == b"%PDF"),
        "epub" | "cbz" | "docx" => zip,
        "cbr" => zip || head.starts_with(b"Rar!"),
        _ => true,
    };
    if ok {
        Ok(())
    } else {
        Err(CorruptReason::BadSignature)
    }
}

/// A single file shown in the summary list (name only).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sample {
    pub file_name: String,
    /// For corrupt, the reason code ([`CorruptReason::code`]); for duplicate, the title of the book in the library;
    /// for moved, the title of the lost book; empty otherwise.
    pub detail: String,
}

/// Result of [`classify`].
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Classified {
    /// New files to be imported.
    pub new: Vec<FoundFile>,
    /// Number of files already in the library (same path).
    pub known: u32,
    /// A book with the same content is already in the library (or was seen earlier in this folder).
    pub duplicates: u32,
    pub duplicate_samples: Vec<Sample>,
    /// The same content may be the file of a **lost** book in the library (moved).
    pub moved: u32,
    pub moved_samples: Vec<Sample>,
    pub corrupt: u32,
    pub corrupt_samples: Vec<Sample>,
    pub cancelled: bool,
}

fn file_name_of(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn push_sample(samples: &mut Vec<Sample>, path: &Path, detail: impl Into<String>) {
    if samples.len() < SAMPLE_LIMIT {
        samples.push(Sample {
            file_name: file_name_of(path),
            detail: detail.into(),
        });
    }
}

/// Path-hash cache: the full hash is computed once per file.
struct FullHashes<'a> {
    cache: HashMap<PathBuf, Option<String>>,
    cancel: &'a AtomicBool,
}

impl FullHashes<'_> {
    /// `None`: could not be read or was cancelled.
    fn of(&mut self, path: &Path) -> Option<String> {
        if let Some(found) = self.cache.get(path) {
            return found.clone();
        }
        let computed = content_hash(path, self.cancel).ok().flatten();
        self.cache.insert(path.to_path_buf(), computed.clone());
        computed
    }
}

/// Classifies the found files against the library (read-only).
///
/// Order: corruption check -> is the same path registered -> quick hash + size match (against the library or
/// files seen earlier in this scan) -> if there is a match, a **full hash** comparison. If the matched
/// book's file is missing and the content is identical, the file is "moved" (no new record is opened; a
/// relink suggestion is made from the fingerprint). A book the user previously removed is not silently
/// brought back by the scan: if its path is registered it counts as "already in the library".
pub fn classify(
    conn: &Connection,
    files: &[FoundFile],
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(u32, u32),
) -> Result<Classified, ImportError> {
    let total = files.len() as u32;
    let mut out = Classified::default();
    let mut hashes = FullHashes {
        cache: HashMap::new(),
        cancel,
    };
    // Those counted as "new" in this scan: (quick hash, size) -> paths.
    let mut seen: HashMap<(String, u64), Vec<PathBuf>> = HashMap::new();

    for (index, file) in files.iter().enumerate() {
        if cancel.load(Ordering::Relaxed) {
            out.cancelled = true;
            break;
        }
        if index.is_multiple_of(16) {
            progress(index as u32, total);
        }
        if let Err(reason) = check_readable(file) {
            out.corrupt += 1;
            push_sample(&mut out.corrupt_samples, &file.path, reason.code());
            continue;
        }
        let key = path_key(&file.path.to_string_lossy());
        if let Some(existing) = book_by_path_key(conn, &key)? {
            // A record that came via "Open with" (`opened`) is promoted to the library: it counts as new.
            if existing.origin == Origin::Library.as_str() || existing.status == "removed" {
                out.known += 1;
            } else {
                out.new.push(file.clone());
            }
            continue;
        }
        let Ok(quick) = quick_hash(&file.path) else {
            out.corrupt += 1;
            push_sample(
                &mut out.corrupt_samples,
                &file.path,
                CorruptReason::Unreadable.code(),
            );
            continue;
        };
        let size = i64::try_from(file.size).unwrap_or(i64::MAX);
        let candidates = books_by_quick_hash_and_size(conn, &quick, size)?;
        match same_content(&candidates, file, &mut hashes) {
            Match::Duplicate(title) => {
                out.duplicates += 1;
                push_sample(&mut out.duplicate_samples, &file.path, title);
                continue;
            }
            Match::Moved(title) => {
                out.moved += 1;
                push_sample(&mut out.moved_samples, &file.path, title);
                continue;
            }
            Match::None => {}
        }
        // The same content seen earlier in this folder.
        let group = seen.entry((quick, file.size)).or_default();
        let mut twin = None;
        for earlier in group.iter() {
            let (Some(left), Some(right)) = (hashes.of(earlier), hashes.of(&file.path)) else {
                continue;
            };
            if left == right {
                twin = Some(file_name_of(earlier));
                break;
            }
        }
        if let Some(twin) = twin {
            out.duplicates += 1;
            push_sample(&mut out.duplicate_samples, &file.path, twin);
            continue;
        }
        group.push(file.path.clone());
        out.new.push(file.clone());
    }
    if cancel.load(Ordering::Relaxed) {
        out.cancelled = true;
    }
    progress(total, total);
    Ok(out)
}

enum Match {
    Duplicate(String),
    Moved(String),
    None,
}

/// Whether the book path in the DB exists if it is local/book class; otherwise no I/O is done at all.
fn local_book_present(path: &str) -> bool {
    use booksmith_core::pathguard::{PathGate, PathKind, gate_path};
    match gate_path(path, PathKind::Book) {
        PathGate::Ready(checked) => checked.is_file(),
        PathGate::Network(_) | PathGate::Rejected(_) => false,
    }
}

/// Among library books with the same quick hash + size, looks for the one with the same **content**.
fn same_content(candidates: &[Book], file: &FoundFile, hashes: &mut FullHashes<'_>) -> Match {
    let mut moved = None;
    for book in candidates {
        // A path from the DB is untrusted: no `stat` on UNC/device/ADS/mapped drives.
        let present = local_book_present(&book.file_path);
        // If a stored full hash exists the file is not needed; otherwise it is computed from the file (a missing file
        // cannot be compared: quick hash + size is taken as enough, see [`find_relink_candidates`]).
        let expected = match (&book.content_hash, present) {
            (Some(hash), _) => Some(hash.clone()),
            (None, true) => hashes.of(Path::new(&book.file_path)),
            (None, false) => None,
        };
        match expected {
            Some(expected) => {
                if hashes.of(&file.path).as_deref() == Some(expected.as_str()) {
                    return if present {
                        Match::Duplicate(book.title.clone())
                    } else {
                        Match::Moved(book.title.clone())
                    };
                }
            }
            None => {
                if !present && moved.is_none() {
                    moved = Some(book.title.clone());
                }
            }
        }
    }
    moved.map_or(Match::None, Match::Moved)
}

/// Result of [`import_files`].
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct ImportOutcome {
    pub added: u32,
    pub failed: u32,
    pub cancelled: bool,
}

/// Registers new files as `origin='library'` and writes their full hashes. Files are
/// not copied/moved. The DB lock is held only while writing a single file: reading/hashing
/// happens outside the lock (the UI does not freeze). Each record is atomic in its own transaction; on cancel
/// whatever was added up to that point stays (no half books).
pub fn import_files(
    db: &Mutex<Connection>,
    files: &[PathBuf],
    now: &str,
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(u32, u32),
) -> ImportOutcome {
    let total = files.len() as u32;
    let mut outcome = ImportOutcome::default();
    for (index, path) in files.iter().enumerate() {
        if cancel.load(Ordering::Relaxed) {
            outcome.cancelled = true;
            break;
        }
        progress(index as u32, total);
        let text = path.to_string_lossy().into_owned();
        // Warm-up outside the lock: a network/OneDrive file is hydrated here.
        let _ = quick_hash(path);
        let registered = {
            let mut conn = db.lock().unwrap_or_else(PoisonError::into_inner);
            register_file(&mut conn, &text, Origin::Library, now, false)
        };
        match registered {
            Ok(book) => {
                outcome.added += 1;
                if book.content_hash.is_none()
                    && let Ok(Some(hash)) = content_hash(path, cancel)
                {
                    let conn = db.lock().unwrap_or_else(PoisonError::into_inner);
                    let _ = set_content_hash(&conn, &book.id, &hash);
                }
            }
            Err(_) => outcome.failed += 1,
        }
    }
    progress(total, total);
    outcome
}

/// Counts book files in the root that have no record in the library (unknown path) **and are importable**:
/// for the "N new books found" suggestion. Corrupt/empty files and files with the same (quick hash + size)
/// content already in the library or in this folder are not counted; otherwise duplicates and corrupt files would be
/// suggested again on every open. The full hash is not computed (it is cheap); the exact duplicate distinction
/// is in the summary dialog. A book the user removed is not suggested again because its path stays registered.
pub fn count_unknown_files(
    conn: &Connection,
    root: &Path,
    limits: ScanLimits,
    cancel: &AtomicBool,
) -> Result<u32, ImportError> {
    let walked = walk_folder(root, limits, cancel, &mut |_, _| {})?;
    let mut unknown = 0u32;
    let mut seen: std::collections::HashSet<(String, u64)> = std::collections::HashSet::new();
    for file in &walked.files {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        let key = path_key(&file.path.to_string_lossy());
        if book_by_path_key(conn, &key)?.is_some() || check_readable(file).is_err() {
            continue;
        }
        let Ok(quick) = quick_hash(&file.path) else {
            continue;
        };
        let size = i64::try_from(file.size).unwrap_or(i64::MAX);
        if !books_by_quick_hash_and_size(conn, &quick, size)?.is_empty() {
            continue;
        }
        if seen.insert((quick, file.size)) {
            unknown += 1;
        }
    }
    Ok(unknown)
}

/// Format match: resolving the file extension to `books.format` when relinking.
pub fn format_of(path: &Path) -> Option<&'static str> {
    detect_format(path).map(|format| format.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;

    fn no_cancel() -> AtomicBool {
        AtomicBool::new(false)
    }

    fn test_db() -> (tempfile::TempDir, Mutex<Connection>) {
        let dir = tempfile::tempdir().expect("temp dir");
        let mut conn = booksmith_store::open(&dir.path().join("booksmith.db")).expect("open");
        booksmith_store::migrate(&mut conn, None).expect("migrate");
        (dir, Mutex::new(conn))
    }

    fn pdf_bytes(seed: u8, size: usize) -> Vec<u8> {
        let mut data = b"%PDF-1.4\n".to_vec();
        data.extend((0..size).map(|index| (index as u8).wrapping_mul(seed).wrapping_add(seed)));
        data
    }

    fn write(path: &Path, bytes: &[u8]) {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).expect("mkdir");
        }
        std::fs::write(path, bytes).expect("write");
    }

    fn names(files: &[FoundFile]) -> Vec<String> {
        files.iter().map(|file| file_name_of(&file.path)).collect()
    }

    fn walk(root: &Path) -> WalkResult {
        walk_folder(root, ScanLimits::default(), &no_cancel(), &mut |_, _| {}).expect("walk")
    }

    #[test]
    fn walk_finds_the_seven_formats_and_counts_the_rest() {
        let dir = tempfile::tempdir().expect("temp dir");
        for name in [
            "a.pdf",
            "b.EPUB",
            "c.cbz",
            "d.cbr",
            "e.txt",
            "f.md",
            "g.docx",
            "sub/h.pdf",
        ] {
            write(&dir.path().join(name), b"x");
        }
        for name in [
            "notlar.doc",
            "foto.jpg",
            "muzik.mp3",
            "kitap.mobi",
            "readme",
        ] {
            write(&dir.path().join(name), b"x");
        }
        let result = walk(dir.path());
        assert_eq!(result.files.len(), 8);
        assert_eq!(result.unsupported, 5);
        assert_eq!(result.examined, 13);
        assert!(!result.truncated && !result.cancelled);
        assert!(
            names(&result.files).contains(&"h.pdf".to_owned()),
            "alt klasörler taranır"
        );
        // detect_format's image/cbt extensions do not enter the folder scan.
        assert!(!names(&result.files).contains(&"foto.jpg".to_owned()));
    }

    #[test]
    fn walk_skips_hidden_dirs_and_files_and_never_follows_links() {
        let dir = tempfile::tempdir().expect("temp dir");
        write(&dir.path().join("a.pdf"), b"x");
        write(&dir.path().join(".gizli/b.pdf"), b"x");
        write(&dir.path().join("$RECYCLE.BIN/c.pdf"), b"x");
        write(&dir.path().join(".dosya.pdf"), b"x");
        let result = walk(dir.path());
        assert_eq!(names(&result.files), ["a.pdf"]);
        assert_eq!(result.skipped_hidden, 3);

        // Symlink loop (root points back to itself): not followed, the scan ends. In an environment without
        // link-creation permission (no developer mode on Windows) the test passes silently.
        let looped = dir.path().join("dongu");
        #[cfg(windows)]
        let linked = std::os::windows::fs::symlink_dir(dir.path(), &looped).is_ok();
        #[cfg(not(windows))]
        let linked = std::os::unix::fs::symlink(dir.path(), &looped).is_ok();
        if linked {
            let again = walk(dir.path());
            assert_eq!(names(&again.files), ["a.pdf"], "the loop adds nothing");
            assert_eq!(again.skipped_links, 1);
        }
    }

    #[test]
    fn walk_respects_the_depth_and_file_limits() {
        let dir = tempfile::tempdir().expect("temp dir");
        write(&dir.path().join("a.pdf"), b"x");
        write(&dir.path().join("l1/b.pdf"), b"x");
        write(&dir.path().join("l1/l2/c.pdf"), b"x");
        let shallow = walk_folder(
            dir.path(),
            ScanLimits {
                max_depth: 1,
                max_files: 100,
            },
            &no_cancel(),
            &mut |_, _| {},
        )
        .expect("walk");
        assert_eq!(names(&shallow.files), ["a.pdf", "b.pdf"]);
        assert!(shallow.truncated, "the cut is reported, not hidden");

        let few = walk_folder(
            dir.path(),
            ScanLimits {
                max_depth: 12,
                max_files: 2,
            },
            &no_cancel(),
            &mut |_, _| {},
        )
        .expect("walk");
        assert_eq!(few.examined, 2);
        assert!(few.truncated);
    }

    #[test]
    fn walk_can_be_cancelled_and_reports_progress() {
        let dir = tempfile::tempdir().expect("temp dir");
        for index in 0..130 {
            write(&dir.path().join(format!("k{index:03}.pdf")), b"x");
        }
        let mut ticks = Vec::new();
        let done = walk_folder(
            dir.path(),
            ScanLimits::default(),
            &no_cancel(),
            &mut |examined, _| ticks.push(examined),
        )
        .expect("walk");
        assert_eq!(done.files.len(), 130);
        assert!(
            ticks.len() >= 3,
            "progress is reported while walking: {ticks:?}"
        );

        let cancelled = AtomicBool::new(true);
        let stopped = walk_folder(
            dir.path(),
            ScanLimits::default(),
            &cancelled,
            &mut |_, _| {},
        )
        .expect("walk");
        assert!(stopped.cancelled);
        assert!(stopped.files.is_empty());
    }

    #[test]
    fn walk_rejects_a_file_and_a_missing_root() {
        let dir = tempfile::tempdir().expect("temp dir");
        write(&dir.path().join("a.pdf"), b"x");
        assert!(matches!(
            walk_folder(
                &dir.path().join("a.pdf"),
                ScanLimits::default(),
                &no_cancel(),
                &mut |_, _| {}
            ),
            Err(ImportError::NotAFile)
        ));
        assert!(
            walk_folder(
                &dir.path().join("yok"),
                ScanLimits::default(),
                &no_cancel(),
                &mut |_, _| {}
            )
            .is_err()
        );
    }

    #[test]
    fn classify_separates_new_known_duplicate_corrupt_and_the_summary_adds_up() {
        let (dbdir, db) = test_db();
        let lib = tempfile::tempdir().expect("library");
        let books = lib.path();
        write(&books.join("yeni1.pdf"), &pdf_bytes(3, 5000));
        write(&books.join("yeni2.pdf"), &pdf_bytes(5, 7000));
        write(&books.join("alt/yeni3.pdf"), &pdf_bytes(7, 9000));
        // Same content under a different name: a duplicate within the folder.
        write(&books.join("yeni1 (kopya).pdf"), &pdf_bytes(3, 5000));
        // Corrupt ones: empty, PDF without signature, EPUB without signature.
        write(&books.join("bos.pdf"), b"");
        write(&books.join("bozuk.pdf"), b"bu bir pdf degil");
        write(&books.join("bozuk.epub"), b"bu da epub degil");
        // Unsupported.
        write(&books.join("muzik.mp3"), b"x");
        // A file already in the library and its copy at a different path.
        let known = books.join("zaten.pdf");
        write(&known, &pdf_bytes(11, 6000));
        {
            let mut conn = db.lock().unwrap();
            register_file(
                &mut conn,
                &known.to_string_lossy(),
                Origin::Library,
                "2026-11-18T10:00:00Z",
                false,
            )
            .expect("register");
        }
        write(&books.join("zaten-kopyasi.pdf"), &pdf_bytes(11, 6000));

        let walked = walk(books);
        assert_eq!(walked.unsupported, 1);
        let classified = {
            let conn = db.lock().unwrap();
            classify(&conn, &walked.files, &no_cancel(), &mut |_, _| {}).expect("classify")
        };

        let mut new = names(&classified.new);
        new.sort();
        // Of the in-folder twins, the first in path order stays "new", the later one counts as a duplicate.
        assert_eq!(new, ["yeni1 (kopya).pdf", "yeni2.pdf", "yeni3.pdf"]);
        assert_eq!(classified.known, 1, "the registered path is not new");
        assert_eq!(
            classified.duplicates, 2,
            "the in-folder copy and the copy of a library book"
        );
        assert_eq!(classified.corrupt, 3);
        let mut reasons: Vec<(&str, &str)> = classified
            .corrupt_samples
            .iter()
            .map(|sample| (sample.file_name.as_str(), sample.detail.as_str()))
            .collect();
        reasons.sort();
        assert_eq!(
            reasons,
            [
                ("bos.pdf", "empty"),
                ("bozuk.epub", "bad-signature"),
                ("bozuk.pdf", "bad-signature")
            ]
        );
        assert_eq!(classified.moved, 0);
        assert!(!classified.cancelled);
        // Every supported file falls into exactly one class: the totals add up.
        let accounted = classified.new.len() as u32
            + classified.known
            + classified.duplicates
            + classified.moved
            + classified.corrupt;
        assert_eq!(accounted as usize, walked.files.len());
        drop(dbdir);
    }

    #[test]
    fn a_book_with_the_same_size_and_edges_but_different_middle_is_not_a_duplicate() {
        let (_dbdir, db) = test_db();
        let lib = tempfile::tempdir().expect("library");
        // 200 KB: first/last 64 KB identical, middle different (quick-hash collision).
        let mut one = pdf_bytes(3, 200_000);
        let mut two = one.clone();
        let middle = one.len() / 2;
        one[middle] ^= 0xFF;
        two[middle] ^= 0x0F;
        write(&lib.path().join("bir.pdf"), &one);
        write(&lib.path().join("iki.pdf"), &two);
        {
            let mut conn = db.lock().unwrap();
            register_file(
                &mut conn,
                &lib.path().join("bir.pdf").to_string_lossy(),
                Origin::Library,
                "2026-11-18T10:00:00Z",
                false,
            )
            .expect("register");
        }
        let walked = walk(lib.path());
        let conn = db.lock().unwrap();
        let classified =
            classify(&conn, &walked.files, &no_cancel(), &mut |_, _| {}).expect("classify");
        assert_eq!(
            names(&classified.new),
            ["iki.pdf"],
            "different content is new"
        );
        assert_eq!(classified.duplicates, 0);
        assert_eq!(classified.known, 1);
    }

    #[test]
    fn a_copy_of_a_missing_book_is_reported_as_moved_not_new() {
        let (_dbdir, db) = test_db();
        let lib = tempfile::tempdir().expect("library");
        let old = lib.path().join("eski/kitap.pdf");
        write(&old, &pdf_bytes(9, 4000));
        {
            let mut conn = db.lock().unwrap();
            register_file(
                &mut conn,
                &old.to_string_lossy(),
                Origin::Library,
                "2026-11-18T10:00:00Z",
                false,
            )
            .expect("register");
        }
        std::fs::remove_file(&old).expect("the file moves away");
        write(
            &lib.path().join("yeni/kitap-yeni-ad.pdf"),
            &pdf_bytes(9, 4000),
        );

        let walked = walk(&lib.path().join("yeni"));
        let conn = db.lock().unwrap();
        let classified =
            classify(&conn, &walked.files, &no_cancel(), &mut |_, _| {}).expect("classify");
        assert!(classified.new.is_empty(), "no silent second record");
        assert_eq!(classified.moved, 1);
        assert_eq!(classified.moved_samples[0].file_name, "kitap-yeni-ad.pdf");
        assert_eq!(classified.moved_samples[0].detail, "kitap");
    }

    #[test]
    fn a_removed_books_path_is_known_not_new_and_an_opened_one_becomes_new() {
        let (_dbdir, db) = test_db();
        let lib = tempfile::tempdir().expect("library");
        let removed = lib.path().join("kaldirilan.pdf");
        let opened = lib.path().join("acilan.pdf");
        write(&removed, &pdf_bytes(2, 3000));
        write(&opened, &pdf_bytes(4, 3000));
        let mut ids = Vec::new();
        {
            let mut conn = db.lock().unwrap();
            for (path, origin) in [(&removed, Origin::Library), (&opened, Origin::Opened)] {
                let book = register_file(
                    &mut conn,
                    &path.to_string_lossy(),
                    origin,
                    "2026-11-18T10:00:00Z",
                    false,
                )
                .expect("register");
                ids.push(book.id);
            }
            booksmith_store::books::remove(&conn, &ids[0]).expect("remove");
        }
        let walked = walk(lib.path());
        let conn = db.lock().unwrap();
        let classified =
            classify(&conn, &walked.files, &no_cancel(), &mut |_, _| {}).expect("classify");
        assert_eq!(
            classified.known, 1,
            "a removed book is not silently re-added"
        );
        assert_eq!(names(&classified.new), ["acilan.pdf"]);
    }

    #[test]
    fn import_adds_only_new_files_with_content_hash_and_never_touches_the_files() {
        let (_dbdir, db) = test_db();
        let lib = tempfile::tempdir().expect("library");
        let a = lib.path().join("a.pdf");
        let b = lib.path().join("b.pdf");
        write(&a, &pdf_bytes(3, 5000));
        write(&b, &pdf_bytes(5, 5000));
        let before: Vec<Vec<u8>> = [&a, &b]
            .iter()
            .map(|path| std::fs::read(path).expect("read"))
            .collect();
        let mut seen = Vec::new();

        let outcome = import_files(
            &db,
            &[a.clone(), b.clone()],
            "2026-11-18T10:00:00Z",
            &no_cancel(),
            &mut |done, total| seen.push((done, total)),
        );

        assert_eq!(
            (outcome.added, outcome.failed, outcome.cancelled),
            (2, 0, false)
        );
        assert_eq!(seen.last(), Some(&(2, 2)));
        let conn = db.lock().unwrap();
        let rows: Vec<(String, String, Option<String>)> = {
            let mut stmt = conn
                .prepare("SELECT file_name, origin, content_hash FROM books ORDER BY file_name")
                .expect("prepare");
            stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
                .expect("rows")
                .collect::<Result<Vec<_>, _>>()
                .expect("collect")
        };
        assert_eq!(rows.len(), 2);
        for (_, origin, hash) in &rows {
            assert_eq!(origin, "library");
            assert!(hash.as_deref().is_some_and(|hash| hash.starts_with("c:")));
        }
        let after: Vec<Vec<u8>> = [&a, &b]
            .iter()
            .map(|path| std::fs::read(path).expect("read"))
            .collect();
        assert_eq!(before, after, "library files are read-only");
    }

    #[test]
    fn import_counts_failures_and_stops_at_cancel_keeping_what_was_added() {
        let (_dbdir, db) = test_db();
        let lib = tempfile::tempdir().expect("library");
        let good = lib.path().join("iyi.pdf");
        write(&good, &pdf_bytes(3, 3000));
        let missing = lib.path().join("yok.pdf");
        let outcome = import_files(
            &db,
            &[missing, good.clone()],
            "2026-11-18T10:00:00Z",
            &no_cancel(),
            &mut |_, _| {},
        );
        assert_eq!(
            (outcome.added, outcome.failed),
            (1, 1),
            "one bad file never stops the rest"
        );

        let cancel = AtomicBool::new(true);
        let stopped = import_files(
            &db,
            &[lib.path().join("baska.pdf")],
            "2026-11-18T10:00:00Z",
            &cancel,
            &mut |_, _| {},
        );
        assert!(stopped.cancelled);
        assert_eq!(stopped.added, 0);
    }

    #[test]
    fn counting_unknown_files_ignores_registered_and_removed_paths() {
        let (_dbdir, db) = test_db();
        let lib = tempfile::tempdir().expect("library");
        write(&lib.path().join("a.pdf"), &pdf_bytes(3, 3000));
        write(&lib.path().join("b.pdf"), &pdf_bytes(5, 3000));
        write(&lib.path().join("c.pdf"), &pdf_bytes(7, 3000));
        write(&lib.path().join("bos.pdf"), b"");
        {
            let mut conn = db.lock().unwrap();
            let a = register_file(
                &mut conn,
                &lib.path().join("a.pdf").to_string_lossy(),
                Origin::Library,
                "2026-11-18T10:00:00Z",
                false,
            )
            .expect("register");
            booksmith_store::books::remove(&conn, &a.id).expect("remove");
            register_file(
                &mut conn,
                &lib.path().join("b.pdf").to_string_lossy(),
                Origin::Library,
                "2026-11-18T10:00:00Z",
                false,
            )
            .expect("register");
        }
        let conn = db.lock().unwrap();
        let count = count_unknown_files(&conn, lib.path(), ScanLimits::default(), &no_cancel())
            .expect("count");
        assert_eq!(count, 1, "only c.pdf is new to the library");
    }

    /// Measurement (not run in CI): scan + classification on a folder of 10,000 synthetic files, then import of 1000
    /// books. `cargo test -p booksmith-import --release -- --ignored --nocapture`.
    #[test]
    #[ignore = "measurement, run by hand"]
    fn ten_thousand_files_walk_and_classify_timing() {
        let (_dbdir, db) = test_db();
        let lib = tempfile::tempdir().expect("library");
        for folder in 0..100 {
            for file in 0..100 {
                let seed = ((folder * 100 + file) % 250) as u8 + 1;
                let mut bytes = pdf_bytes(seed, 2048);
                // Every file is unique: a counter is written into the body.
                bytes.extend(format!("{folder}-{file}").as_bytes());
                write(
                    &lib.path().join(format!("k{folder:03}/b{file:03}.pdf")),
                    &bytes,
                );
            }
        }
        let started = std::time::Instant::now();
        let walked = walk(lib.path());
        let walk_ms = started.elapsed().as_millis();
        let started = std::time::Instant::now();
        let classified = {
            let conn = db.lock().unwrap();
            classify(&conn, &walked.files, &no_cancel(), &mut |_, _| {}).expect("classify")
        };
        let classify_ms = started.elapsed().as_millis();
        assert_eq!(classified.new.len(), 10_000);
        let thousand: Vec<PathBuf> = classified
            .new
            .iter()
            .take(1000)
            .map(|file| file.path.clone())
            .collect();
        let started = std::time::Instant::now();
        let outcome = import_files(
            &db,
            &thousand,
            "2026-11-18T10:00:00Z",
            &no_cancel(),
            &mut |_, _| {},
        );
        let import_ms = started.elapsed().as_millis();
        assert_eq!(outcome.added, 1000);
        eprintln!(
            "PERF files=10000 walk_ms={walk_ms} classify_ms={classify_ms} import_1000_ms={import_ms}"
        );
    }
}
