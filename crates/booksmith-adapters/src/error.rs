//! Adapter errors. `code()` is the IPC error code (stable; carries no personal path).

use std::io;

/// Archive/page read error.
#[derive(Debug, thiserror::Error)]
pub enum AdapterError {
    /// File system error (open, read, seek).
    #[error("i/o error: {0}")]
    Io(#[from] io::Error),
    /// The file is not a valid archive or its structure is corrupt.
    #[error("invalid archive: {0}")]
    InvalidArchive(&'static str),
    /// A valid but unsupported archive feature (encrypted, ZIP64, unknown method).
    #[error("unsupported archive feature: {0}")]
    UnsupportedArchive(&'static str),
    /// A security limit was exceeded (entry count, size, compression ratio).
    #[error("archive limit exceeded: {0}")]
    LimitExceeded(&'static str),
    /// The archive has no pages (images) at all.
    #[error("the archive has no pages")]
    NoPages,
    /// The requested page index is out of range.
    #[error("page index out of range")]
    PageOutOfRange,
    /// The entry has an image extension but its bytes are not a recognized image.
    #[error("the page is not a supported image")]
    NotAnImage,
    /// The text file is larger than the security limit (32 MiB).
    #[error("the text file exceeds the size limit")]
    TextTooLarge,
    /// The text file is empty or only whitespace.
    #[error("the text file is empty")]
    EmptyText,
    /// The text file's encoding could not be decoded (undefined byte, NUL, corrupt UTF-16).
    #[error("the text encoding is not supported")]
    InvalidEncoding,
    /// The EPUB is marked with DRM/encryption (other than font obfuscation); reading is explicitly refused.
    #[error("the EPUB is encrypted")]
    EncryptedEpub,
    /// The EPUB spine has no readable chapter.
    #[error("the EPUB has no readable chapters")]
    NoChapters,
    /// An encrypted RAR archive (header or entry encrypted); no password is requested, an explicit error.
    #[error("the archive is password protected")]
    EncryptedArchive,
    /// A multi-part (split across several files) RAR archive; only a single file is supported.
    #[error("the archive is split across several volumes")]
    MultiVolumeArchive,
    /// The DOCX is not a valid Word document (not a ZIP, no `word/document.xml`, corrupt XML).
    #[error("the file is not a valid Word document")]
    InvalidDocument,
    /// A password-protected DOCX (OLE2 `EncryptedPackage`); cannot be opened.
    #[error("the Word document is password protected")]
    EncryptedDocument,
}

impl AdapterError {
    /// IPC error code (matches `src/ipc/errorKey.ts`).
    pub fn code(&self) -> &'static str {
        match self {
            Self::Io(error) if error.kind() == io::ErrorKind::NotFound => "missing-file",
            Self::Io(_) => "io-error",
            Self::InvalidArchive(_) => "invalid-archive",
            Self::UnsupportedArchive(_) => "unsupported-archive",
            Self::LimitExceeded(_) => "archive-limit",
            Self::NoPages => "no-pages",
            Self::PageOutOfRange => "not-found",
            Self::NotAnImage => "not-an-image",
            Self::TextTooLarge => "text-too-large",
            Self::EmptyText => "empty-text",
            Self::InvalidEncoding => "text-encoding",
            Self::EncryptedEpub => "encrypted-epub",
            Self::NoChapters => "no-chapters",
            Self::EncryptedArchive => "encrypted-archive",
            Self::MultiVolumeArchive => "multivolume-archive",
            Self::InvalidDocument => "invalid-document",
            Self::EncryptedDocument => "encrypted-document",
        }
    }
}
