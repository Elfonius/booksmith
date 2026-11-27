//! Format detection: extension -> `books.format` CHECK value.
//!
//! CHECK list: `pdf`, `epub`, `cbz`, `cbr`, `cbt`, `cb7`, `image`, `text`.
//! Comparison is ASCII case-insensitive; an unknown extension
//! returns `None` (the caller rejects it, it is not silently swallowed).
//!
//! DOCX is not a separate CHECK value: it is a `text` subtype, distinguished by extension.
//!
//! The image and text extension lists are not enumerated elsewhere, so they are
//! stated explicitly here; adding a new extension changes this table.

use std::path::Path;

/// `books.format` values (the CHECK list).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    Pdf,
    Epub,
    Cbz,
    Cbr,
    Cbt,
    Cb7,
    Image,
    Text,
}

impl Format {
    /// The value written to the database.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pdf => "pdf",
            Self::Epub => "epub",
            Self::Cbz => "cbz",
            Self::Cbr => "cbr",
            Self::Cbt => "cbt",
            Self::Cb7 => "cb7",
            Self::Image => "image",
            Self::Text => "text",
        }
    }
}

/// Format from the extension; `None` for an unsupported (or extensionless) path.
pub fn detect_format(path: &Path) -> Option<Format> {
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();
    Some(match extension.as_str() {
        "pdf" => Format::Pdf,
        "epub" => Format::Epub,
        "cbz" => Format::Cbz,
        "cbr" => Format::Cbr,
        "cbt" => Format::Cbt,
        "cb7" => Format::Cb7,
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "bmp" | "tif" | "tiff" | "avif" => Format::Image,
        "txt" | "text" | "md" | "markdown" | "docx" => Format::Text,
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn table_covers_every_check_value() {
        let cases: &[(&str, Format)] = &[
            ("a.pdf", Format::Pdf),
            ("a.PDF", Format::Pdf),
            ("a.Pdf", Format::Pdf),
            ("a.epub", Format::Epub),
            ("a.EPUB", Format::Epub),
            ("a.cbz", Format::Cbz),
            ("a.CBZ", Format::Cbz),
            ("a.CBR", Format::Cbr),
            ("a.cbt", Format::Cbt),
            ("a.CBT", Format::Cbt),
            ("a.cb7", Format::Cb7),
            ("a.Cb7", Format::Cb7),
            ("a.tar.pdf", Format::Pdf),
            ("a.png", Format::Image),
            ("a.JPG", Format::Image),
            ("a.jpeg", Format::Image),
            ("a.webp", Format::Image),
            ("a.gif", Format::Image),
            ("a.bmp", Format::Image),
            ("a.tif", Format::Image),
            ("a.tiff", Format::Image),
            ("a.TiFf", Format::Image),
            ("a.avif", Format::Image),
            ("a.txt", Format::Text),
            ("a.TxT", Format::Text),
            ("a.text", Format::Text),
            ("a.md", Format::Text),
            ("a.MD", Format::Text),
            ("a.markdown", Format::Text),
            ("a.Markdown", Format::Text),
            // DOCX is not a separate CHECK value: it is a `text` subtype.
            ("a.docx", Format::Text),
            ("a.DOCX", Format::Text),
            ("a.Docx", Format::Text),
        ];
        for (name, expected) in cases {
            assert_eq!(
                detect_format(Path::new(name)),
                Some(*expected),
                "dosya: {name}"
            );
        }
    }

    #[test]
    fn every_format_writes_its_check_value() {
        let values: Vec<&str> = [
            Format::Pdf,
            Format::Epub,
            Format::Cbz,
            Format::Cbr,
            Format::Cbt,
            Format::Cb7,
            Format::Image,
            Format::Text,
        ]
        .iter()
        .map(|format| format.as_str())
        .collect();
        assert_eq!(
            values,
            ["pdf", "epub", "cbz", "cbr", "cbt", "cb7", "image", "text"]
        );
    }

    #[test]
    fn unknown_and_missing_extensions_are_rejected() {
        for name in [
            "a.doc",
            "a.exe",
            "a.pdf.exe",
            "kitap",
            "kitap.",
            ".pdf",
            ".PDF",
            "a.PDF.",
            "a.pdf ",
            "C:\\a.b\\kitap",
            "a.json",
            "a.svg",
            "a.zip",
            "a.rar",
        ] {
            // `.pdf` has no extension (the file name starts with a dot), `a.pdf.exe`
            // has the extension `exe`: both are rejected.
            assert_eq!(detect_format(Path::new(name)), None, "dosya: {name}");
        }
    }
}
