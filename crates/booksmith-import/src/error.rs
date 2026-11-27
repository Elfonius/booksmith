//! `booksmith-import` hata tipi.

/// The single error type of the import helpers.
#[derive(Debug, thiserror::Error)]
pub enum ImportError {
    /// The file could not be read (missing, locked, no permission).
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),

    /// The path exists but is not a regular file (directory, device, symlink).
    #[error("the path is not an existing regular file")]
    NotAFile,

    /// The extension does not resolve to a type in the `books.format` CHECK list.
    /// The carried value is the lowercase extension (not a personal path).
    #[error("unsupported book format: {0}")]
    UnsupportedFormat(String),

    /// SQLite error (including constraint violations).
    #[error("database error: {0}")]
    Store(#[from] booksmith_store::StoreError),
}

/// `Connection::transaction` and `Transaction::commit` return
/// `rusqlite::Error` directly; it is wrapped in the store's single error type.
impl From<rusqlite::Error> for ImportError {
    fn from(error: rusqlite::Error) -> Self {
        Self::Store(booksmith_store::StoreError::from(error))
    }
}
