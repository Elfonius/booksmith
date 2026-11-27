//! `booksmith-import`: scanning, hashing, dedupe, metadata extraction, covers.
//!
//! Rendering and UI are not this crate's responsibility. Contents:
//!
//! - [`path_key`]: a normalized Windows path for identity;
//!   pure text, NO Unicode lowercase.
//! - [`quick_hash`]: SHA-256 of size + first/last 64 KB, `q:` + hex.
//! - [`detect_format`]: extension -> `books.format` CHECK value.
//! - [`scan`]: folder scan, duplicate/moved classification and bulk import;
//!   [`relink`]: finding a moved file by content hash and confirmed relinking.
//! - [`register_file`]: writes a single file to `books`; `path_key` dedupe,
//!   [`Origin`] (`library`/`opened`) and refreshing
//!   `last_opened_at` on re-registration.
//!
//! Dependency direction: `booksmith-import -> booksmith-store -> booksmith-core`.
//! This does not conflict with the crate layering: dedupe and row writing are import's job;
//! the reverse direction (store -> import) is forbidden and does not exist.

pub mod error;
pub mod format;
pub mod hash;
pub mod path_key;
pub mod register;
pub mod relink;
pub mod scan;
pub mod time;

pub use error::ImportError;
pub use format::{Format, detect_format};
pub use hash::{QUICK_HASH_CHUNK, content_hash, quick_hash};
pub use path_key::path_key;
pub use register::{Origin, register_file};
pub use relink::{
    PreparedRelink, RelinkCandidate, RelinkError, apply_relink, commit_relink,
    find_relink_candidates, prepare_relink,
};
pub use scan::{
    BOOK_EXTENSIONS, Classified, CorruptReason, FoundFile, ImportOutcome, SAMPLE_LIMIT, Sample,
    ScanLimits, WalkResult, classify, count_unknown_files, import_files, walk_folder,
};
pub use time::utc_now_rfc3339;

/// The registration result row type (the store model), so the caller has a single import site.
pub use booksmith_store::books::Book;
