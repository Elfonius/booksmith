//! Path security gate: single source of truth.
//!
//! The renderer is untrusted; the knowledge that a path was **chosen by the user**
//! comes only from the Rust-side token (grant). This module decides only
//! **format and drive class**; the authorization decision belongs to the caller.
//!
//! The order is binding: first string-only checks (size, UNC, device, absoluteness,
//! ADS), then the Windows drive type (`GetDriveTypeW`; `DRIVE_REMOTE` → network), and the extension
//! last. File system access (`is_file`/`is_dir`/`metadata`) is **never**
//! done in this module; the caller does it only after `Ready`. Because `is_file` on a mapped network
//! drive can open an SMB connection and leak NTLM, the drive
//! type is queried before any I/O.
//!
//! `GetDriveTypeW` is a local Win32 call; it does not touch the path itself.

use std::path::{Path, PathBuf};

/// Verbatim (`\\?\`) paths are not normalized by Win32; `.`/`..` components
/// and separators are resolved beforehand.
pub fn lexical_normalize(s: &str) -> String {
    #[cfg(windows)]
    {
        let s = s.replace('/', "\\");
        let (prefix, rest) = match s.strip_prefix(r"\\") {
            Some(rest) => (r"\\", rest.to_owned()),
            None => ("", s.clone()),
        };
        let mut out: Vec<&str> = Vec::new();
        for part in rest.split('\\') {
            match part {
                "" | "." => {}
                ".." => {
                    if out.len() > 1 {
                        out.pop();
                    }
                }
                other => out.push(other),
            }
        }
        format!("{prefix}{}", out.join("\\"))
    }
    #[cfg(not(windows))]
    {
        let (prefix, rest) = match s.strip_prefix('/') {
            Some(rest) => ("/", rest),
            None => ("", s),
        };
        let mut out: Vec<&str> = Vec::new();
        for part in rest.split('/') {
            match part {
                "" | "." => {}
                ".." => {
                    out.pop();
                }
                other => out.push(other),
            }
        }
        format!("{prefix}{}", out.join("/"))
    }
}

/// Path class: UNC / device / other. The input is classified as a string only, without I/O.
#[derive(Debug, PartialEq, Eq)]
pub enum PathClass {
    /// Network path (server name): `\\server\…`, `\\?\UNC\…`, `//server/…`, WebDAV `\\server@SSL\…`.
    Unc(String),
    /// Verbatim forms that are not `X:\`, such as device / NT / GLOBALROOT / `Volume{…}`.
    Device,
    /// Everything else (including drive-letter verbatim `\\?\X:\…`).
    Other,
}

/// The path kind the gate accepts. `Book` applies the extension list; `Folder` is only
/// a folder path; `AnyFile` (like a JSON import) imposes no extension.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PathKind {
    Book,
    AnyFile,
    Folder,
}

/// Drive type: only local drives are accepted; `Remote` is rejected without any I/O.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DriveKind {
    Local,
    Remote,
    Unknown,
}

/// Testable drive probe. In production [`RealDriveProbe`].
pub trait DriveProbe {
    fn drive_kind(&self, path: &Path) -> DriveKind;
}

pub struct RealDriveProbe;

impl DriveProbe for RealDriveProbe {
    fn drive_kind(&self, path: &Path) -> DriveKind {
        drive_kind_real(path)
    }
}

#[cfg(windows)]
fn drive_kind_real(path: &Path) -> DriveKind {
    use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
    use windows_sys::Win32::System::WindowsProgramming::DRIVE_REMOTE;

    let Some(root) = drive_root(path) else {
        return DriveKind::Unknown;
    };
    let wide: Vec<u16> = root.encode_utf16().chain(std::iter::once(0)).collect();
    let kind = unsafe { GetDriveTypeW(wide.as_ptr()) };
    if kind == DRIVE_REMOTE {
        DriveKind::Remote
    } else {
        DriveKind::Local
    }
}

#[cfg(not(windows))]
fn drive_kind_real(_: &Path) -> DriveKind {
    DriveKind::Local
}

/// The `X:\` drive root; the verbatim prefix is stripped. `None` if there is no drive letter.
fn drive_root(path: &Path) -> Option<String> {
    let text = path.to_string_lossy().replace('/', "\\");
    let body = text
        .strip_prefix(r"\\?\")
        .or_else(|| text.strip_prefix(r"\\.\"))
        .unwrap_or(&text);
    let bytes = body.as_bytes();
    (bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':')
        .then(|| format!("{}:\\", &body[..1]))
}

/// Prefix comparison is case-insensitive (Windows path prefixes are).
fn strip_prefix_ci<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    let head = s.get(..prefix.len())?;
    head.eq_ignore_ascii_case(prefix)
        .then(|| &s[prefix.len()..])
}

fn host_of(rest: &str) -> String {
    let host = rest.split('\\').next().unwrap_or("");
    // WebDAV: server@SSL, server@8080, server@SSL@8080
    host.split('@').next().unwrap_or("").to_owned()
}

/// Names that Win32 resolves to a device even with an extension (`C:\a\CON.pdf` = the CON device).
pub const RESERVED_DEVICE_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$", "COM1", "COM2", "COM3", "COM4", "COM5",
    "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8",
    "LPT9",
];

fn has_reserved_component(s: &str) -> bool {
    s.split('\\').any(|component| {
        let stem = component.split('.').next().unwrap_or("");
        let stem = stem.trim_end_matches(' ');
        RESERVED_DEVICE_NAMES
            .iter()
            .any(|name| name.eq_ignore_ascii_case(stem))
    })
}

/// Classifies without I/O. With the `\\?\` and `\\.\` prefixes only the `X:\` drive form counts
/// as local; `GLOBALROOT`, `Volume{…}`, `\??\…` (including `\??\UNC\…`), components containing a device name and
/// other device paths become `Device`.
pub fn classify(raw: &str) -> PathClass {
    let s = raw.trim().replace('/', "\\");
    if s.starts_with(r"\??\") {
        return PathClass::Device;
    }
    for prefix in [r"\\?\", r"\\.\"] {
        if let Some(rest) = strip_prefix_ci(&s, prefix) {
            if let Some(unc) = strip_prefix_ci(rest, r"UNC\") {
                return PathClass::Unc(host_of(unc));
            }
            let bytes = rest.as_bytes();
            let drive = bytes.len() >= 3
                && bytes[0].is_ascii_alphabetic()
                && bytes[1] == b':'
                && bytes[2] == b'\\';
            return if drive {
                PathClass::Other
            } else {
                PathClass::Device
            };
        }
    }
    match s.strip_prefix(r"\\") {
        Some(rest) => PathClass::Unc(host_of(rest)),
        None if has_reserved_component(&s) => PathClass::Device,
        None => PathClass::Other,
    }
}

/// Upper bound of a single path in bytes (≤ 4 KB).
pub const MAX_PATH_BYTES: usize = 4096;

/// Extensions of the formats that can be opened. Adding a format changes this list
/// **and** `BOOK_PICKER_EXTENSIONS` in `src/ipc/index.ts` together.
pub const SUPPORTED_EXT: &[&str] = &["pdf", "epub", "cbz", "cbr", "txt", "md", "docx"];

/// The I/O-free decision for a single path.
#[derive(Debug, PartialEq, Eq)]
pub enum PathGate {
    /// String checks and drive type passed; the file existence check (I/O) is left to the caller.
    Ready(PathBuf),
    /// Network path (UNC or `DRIVE_REMOTE`): no I/O is done.
    Network(String),
    /// Rejected; the reason code (`unsupported-extension`, `alternate-stream`, …).
    Rejected(&'static str),
}

/// Every `:` after the drive letter is an NTFS stream name (`file.pdf:stream`); rejected.
#[cfg(windows)]
fn has_alternate_stream(normalized: &str) -> bool {
    let body = normalized
        .strip_prefix(r"\\?\")
        .or_else(|| normalized.strip_prefix(r"\\.\"))
        .unwrap_or(normalized);
    let rest = match body.as_bytes() {
        [drive, b':', ..] if drive.is_ascii_alphabetic() => &body[2..],
        _ => body,
    };
    rest.contains(':')
}

/// Decides on the path before any I/O. The order is binding: size (≤ 4 KB), UNC class,
/// device path, absoluteness, stream name (ADS), **drive type** (remote → network), extension.
pub fn gate_path_with(raw: &str, kind: PathKind, probe: &dyn DriveProbe) -> PathGate {
    if raw.len() > MAX_PATH_BYTES {
        return PathGate::Rejected("too-long");
    }
    #[cfg(windows)]
    let normalized = {
        match classify(raw) {
            PathClass::Unc(server) => return PathGate::Network(server),
            PathClass::Device => return PathGate::Rejected("device-path"),
            PathClass::Other => {}
        }
        raw.trim().replace('/', "\\")
    };
    #[cfg(not(windows))]
    let normalized = {
        let trimmed = raw.trim();
        if trimmed.contains('\0') {
            return PathGate::Rejected("device-path");
        }
        if let Some(rest) = trimmed
            .strip_prefix("//")
            .or_else(|| trimmed.strip_prefix(r"\\"))
        {
            let server = rest
                .split(['/', '\\'])
                .next()
                .unwrap_or("")
                .split('@')
                .next()
                .unwrap_or("")
                .to_owned();
            return PathGate::Network(server);
        }
        trimmed.to_owned()
    };
    let path = Path::new(&normalized);
    if !path.is_absolute() {
        return PathGate::Rejected("not-absolute");
    }
    #[cfg(windows)]
    if has_alternate_stream(&normalized) {
        return PathGate::Rejected("alternate-stream");
    }
    if probe.drive_kind(path) == DriveKind::Remote {
        return PathGate::Network(drive_root(path).unwrap_or_else(|| "remote".to_owned()));
    }
    if kind == PathKind::Book {
        let extension_ok = path
            .extension()
            .and_then(|extension| extension.to_str())
            .is_some_and(|extension| {
                SUPPORTED_EXT
                    .iter()
                    .any(|supported| supported.eq_ignore_ascii_case(extension))
            });
        if !extension_ok {
            return PathGate::Rejected("unsupported-extension");
        }
    }
    PathGate::Ready(path.to_path_buf())
}

/// Production gate: the real drive-type probe.
pub fn gate_path(raw: &str, kind: PathKind) -> PathGate {
    gate_path_with(raw, kind, &RealDriveProbe)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct FixedDrive(DriveKind);

    impl DriveProbe for FixedDrive {
        fn drive_kind(&self, _: &Path) -> DriveKind {
            self.0
        }
    }

    #[test]
    fn classify_separates_network_device_and_local_forms() {
        assert_eq!(classify(r"C:\a\b.pdf"), PathClass::Other);
        assert_eq!(classify("kitap.pdf"), PathClass::Other);
        assert_eq!(classify(r"\\?\C:\a\b.pdf"), PathClass::Other);
        assert_eq!(classify(r"\\?\c:\a\b.pdf"), PathClass::Other);
        assert_eq!(
            classify(r"\\?\unc\sunucu\p"),
            PathClass::Unc("sunucu".into())
        );
        assert_eq!(classify(r"\\sunucu@SSL\p"), PathClass::Unc("sunucu".into()));
        assert_eq!(classify(r"\??\C:\a.pdf"), PathClass::Device);
        assert_eq!(classify(r"\\?\GLOBALROOT\x"), PathClass::Device);
        assert_eq!(classify(r"\\?\Volume{0}\x"), PathClass::Device);
        assert_eq!(classify(r"C:\a\CON.pdf"), PathClass::Device);
        assert_eq!(classify(r"C:\NUL\a.pdf"), PathClass::Device);
        assert_eq!(classify(r"C:\a\CONSOLE.pdf"), PathClass::Other);
    }

    #[test]
    fn classify_covers_bare_device_and_verbatim_variants() {
        for raw in [
            r"\\.\C:",
            r"\\?\C:",
            r"\\?\GLOBALROOT",
            r"\\.\Volume{01234567-89ab-cdef-0123-456789abcdef}\a.pdf",
            r"\\.\PhysicalDrive1",
        ] {
            assert_eq!(classify(raw), PathClass::Device, "{raw}");
        }
        for (raw, host) in [
            (r"\\sunucu", "sunucu"),
            (r"\\?\UNC\sunucu", "sunucu"),
            (r"\\.\unc\sunucu\pay", "sunucu"),
            (r"\\sunucu@SSL", "sunucu"),
        ] {
            assert_eq!(classify(raw), PathClass::Unc(host.into()), "{raw}");
        }
        for raw in [r"\\.\C:\a\b.pdf", r"\\?\C:\a\CON.pdf", r"C:\a\COM0.pdf"] {
            assert_eq!(classify(raw), PathClass::Other, "{raw}");
        }
    }

    #[test]
    fn gate_accepts_every_supported_extension_case_insensitively() {
        let local = FixedDrive(DriveKind::Local);
        #[cfg(windows)]
        let prefix = r"C:\a\x.";
        #[cfg(not(windows))]
        let prefix = "/a/x.";
        for ext in [
            "pdf", "PDF", "cbz", "CBZ", "cbr", "CBR", "docx", "DOCX", "epub", "EPUB", "txt", "TXT",
            "md", "MD",
        ] {
            let name = format!("{prefix}{ext}");
            assert!(
                matches!(
                    gate_path_with(&name, PathKind::Book, &local),
                    PathGate::Ready(_)
                ),
                "{name}"
            );
        }
        for ext in ["rar", "doc", "markdown"] {
            let name = format!("{prefix}{ext}");
            assert_eq!(
                gate_path_with(&name, PathKind::Book, &local),
                PathGate::Rejected("unsupported-extension"),
                "{name}"
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn gate_returns_the_normalized_path_that_is_used() {
        let local = FixedDrive(DriveKind::Local);
        assert_eq!(
            gate_path_with("C:/x/a.pdf", PathKind::Book, &local),
            PathGate::Ready(PathBuf::from(r"C:\x\a.pdf"))
        );
        assert_eq!(
            gate_path_with("  C:\\x\\a.pdf  ", PathKind::Book, &local),
            PathGate::Ready(PathBuf::from(r"C:\x\a.pdf"))
        );
        // A folder path needs no extension; neither does any file.
        assert!(matches!(
            gate_path_with(r"C:\x\Kitaplar", PathKind::Folder, &local),
            PathGate::Ready(_)
        ));
        assert!(matches!(
            gate_path_with(r"C:\x\notlar.json", PathKind::AnyFile, &local),
            PathGate::Ready(_)
        ));
    }

    #[cfg(not(windows))]
    #[test]
    fn unix_gate_accepts_posix_paths_and_colons() {
        let local = FixedDrive(DriveKind::Local);
        assert_eq!(
            gate_path_with("  /home/user/Book: Vol 1.pdf  ", PathKind::Book, &local),
            PathGate::Ready(PathBuf::from("/home/user/Book: Vol 1.pdf"))
        );
        assert_eq!(
            gate_path_with("relative/book.pdf", PathKind::Book, &local),
            PathGate::Rejected("not-absolute")
        );
        assert_eq!(
            gate_path_with("//server/share/book.pdf", PathKind::Book, &local),
            PathGate::Network("server".to_owned())
        );
    }

    #[cfg(windows)]
    #[test]
    fn mapped_remote_drive_requires_confirmation_before_any_io() {
        // Drive type is remote: even if the path format is valid there is no I/O, `Network` is returned.
        let remote = FixedDrive(DriveKind::Remote);
        for kind in [PathKind::Book, PathKind::Folder, PathKind::AnyFile] {
            assert_eq!(
                gate_path_with(r"Z:\paylasim\kitap.pdf", kind, &remote),
                PathGate::Network(r"Z:\".to_owned())
            );
        }
        // UNC/device/ADS are rejected without querying the drive type or fall into the network class.
        assert_eq!(
            gate_path_with(r"\\sunucu\paylasim\kitap.pdf", PathKind::Book, &remote),
            PathGate::Network("sunucu".to_owned())
        );
        assert_eq!(
            gate_path_with(r"C:\a\CON.pdf", PathKind::Book, &remote),
            PathGate::Rejected("device-path")
        );
        assert_eq!(
            gate_path_with(r"C:\a\x.pdf:stream", PathKind::Book, &remote),
            PathGate::Rejected("alternate-stream")
        );
        // A local drive is accepted normally.
        assert!(matches!(
            gate_path_with(r"C:\a\x.pdf", PathKind::Book, &FixedDrive(DriveKind::Local)),
            PathGate::Ready(_)
        ));
    }

    #[cfg(windows)]
    #[test]
    fn folder_paths_reject_network_device_and_streams() {
        let local = FixedDrive(DriveKind::Local);
        assert_eq!(
            gate_path_with(r"\\sunucu\pay", PathKind::Folder, &local),
            PathGate::Network("sunucu".to_owned())
        );
        assert_eq!(
            gate_path_with(r"\\?\GLOBALROOT\Device", PathKind::Folder, &local),
            PathGate::Rejected("device-path")
        );
        assert_eq!(
            gate_path_with(r"C:\a\b:c", PathKind::Folder, &local),
            PathGate::Rejected("alternate-stream")
        );
        assert_eq!(
            gate_path_with(r"kitaplar", PathKind::Folder, &local),
            PathGate::Rejected("not-absolute")
        );
    }

    #[test]
    fn over_four_kilobytes_is_rejected_before_the_drive_probe() {
        let never = FixedDrive(DriveKind::Remote);
        #[cfg(windows)]
        let long = format!(r"C:\{}.pdf", "a".repeat(MAX_PATH_BYTES));
        #[cfg(not(windows))]
        let long = format!("/{}.pdf", "a".repeat(MAX_PATH_BYTES));
        assert_eq!(
            gate_path_with(&long, PathKind::Book, &never),
            PathGate::Rejected("too-long")
        );
    }

    #[test]
    fn drive_root_handles_verbatim_and_normal_forms() {
        assert_eq!(
            drive_root(Path::new(r"C:\a\b.pdf")).as_deref(),
            Some("C:\\")
        );
        assert_eq!(
            drive_root(Path::new(r"\\?\D:\a\b.pdf")).as_deref(),
            Some("D:\\")
        );
        assert_eq!(drive_root(Path::new(r"\\sunucu\p")).as_deref(), None);
    }

    #[test]
    fn lexical_normalization_resolves_dots_and_slashes() {
        #[cfg(windows)]
        assert_eq!(lexical_normalize("C:/x/../y/./z.pdf"), r"C:\y\z.pdf");
        #[cfg(not(windows))]
        assert_eq!(lexical_normalize("/x/../y/./z.pdf"), "/y/z.pdf");
    }
}
