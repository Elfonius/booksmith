//! `booksmith-adapters`: PDF/EPUB/comic opening, metadata, text, page/stream access.
//!
//! Persistent data and UI are not this crate's responsibility.
//!
//! Today: [`cbz`] and [`cbr`] (comic `BookSource`s; they serve page images one by
//! one; [`comic`] looks at the byte signature and picks the right one), [`text`] (TXT/MD; encoding
//! decoding, normalization and deterministic pagination), [`docx`] (Word -> Markdown pages;
//! wired to the `text` engine) and [`zip`] (a safe, read-only ZIP reader). For the pattern of adding a new format
//! see the "adding a format" section of the architecture notes.

pub mod cbr;
pub mod cbz;
pub mod comic;
pub mod docx;
pub mod epub;
mod error;
pub mod text;
pub mod xml;
pub mod zip;

/// Test helpers that build a ZIP in memory (`test-support` feature: other crates' tests use them too).
#[cfg(any(test, feature = "test-support"))]
pub mod testutil;

pub use error::AdapterError;
