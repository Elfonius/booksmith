//! Path helpers: the long-path (`\\?\`) prefix, command-line path validation.
//!
//! **The single security gate is in `booksmith_core::pathguard`**: UNC/device/ADS,
//! absoluteness, extension and the Windows drive type (`GetDriveTypeW`; `DRIVE_REMOTE` → network)
//! decisions are made there, **before** any file system access. This module only adds
//! the shell-specific CLI ordering and the `Fs` spy; classification/gate are
//! re-exported from here (there is no second source of truth).
//!
//! The order is binding: only string/drive checks first, the file
//! existence check (I/O) last. A mapped network drive (`Z:\…`) returns `Network` and
//! no I/O is done.
//!
//! "Open with" uses this validation; the `bsasset` protocol accepts no
//! path. `open_path`/export no longer take a raw path: the path comes only via a one-time
//! token from the Rust-side picker.

use std::path::{Path, PathBuf};

pub use booksmith_core::pathguard::{
    DriveKind, DriveProbe, MAX_PATH_BYTES, PathClass, PathGate, PathKind, RealDriveProbe,
    SUPPORTED_EXT, classify, gate_path, gate_path_with, lexical_normalize,
};

/// On Windows returns an absolute path of 240+ characters with the `\\?\` prefix.
/// Leaves it alone if it already has the prefix and on platforms other than Windows.
pub fn long_path(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        let s = path.to_string_lossy();
        if s.starts_with(r"\\?\") || s.starts_with(r"\\.\") {
            return path.to_path_buf();
        }
        if s.chars().count() >= 240 && path.is_absolute() {
            let normalized = lexical_normalize(&s);
            if let Some(unc) = normalized.strip_prefix(r"\\") {
                return PathBuf::from(format!(r"\\?\UNC\{unc}"));
            }
            return PathBuf::from(format!(r"\\?\{normalized}"));
        }
        path.to_path_buf()
    }
    #[cfg(not(windows))]
    {
        path.to_path_buf()
    }
}

/// The result of a command-line path that goes back to the user.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CliVerdict {
    /// Can be opened.
    Ok { path: String },
    /// Rejected; the user is shown "This file could not be opened".
    Rejected { path: String, reason: String },
    /// Network path: no I/O was done, confirmation is requested with the server name.
    NeedsNetworkConfirm { path: String, server: String },
}

/// File system access; tests prove with a spy implementation that no I/O was done.
pub trait Fs {
    fn is_file(&self, path: &Path) -> bool;
    fn is_dir(&self, path: &Path) -> bool;
}

pub struct RealFs;

impl Fs for RealFs {
    fn is_file(&self, path: &Path) -> bool {
        long_path(path).is_file()
    }
    fn is_dir(&self, path: &Path) -> bool {
        long_path(path).is_dir()
    }
}

pub const MAX_CLI_PATHS: usize = 32;
/// Upper bound of a single path in bytes (≤ 4 KB).
pub const MAX_CLI_PATH_BYTES: usize = MAX_PATH_BYTES;

/// The I/O-free decision for a single path. The command line (`validate_cli_paths`) and the picker
/// token (`library::open_path_in`) use the **same** gate.
pub fn validate_cli_paths(args: &[String], fs: &dyn Fs) -> Vec<CliVerdict> {
    validate_cli_paths_with(args, fs, &RealDriveProbe)
}

/// Testable form: the I/O order is proven with a fake drive type + spy `Fs`.
pub fn validate_cli_paths_with(
    args: &[String],
    fs: &dyn Fs,
    probe: &dyn DriveProbe,
) -> Vec<CliVerdict> {
    let mut out = Vec::new();
    for (index, arg) in args.iter().enumerate() {
        if index >= MAX_CLI_PATHS {
            out.push(CliVerdict::Rejected {
                path: arg.clone(),
                reason: "too-many-paths".to_owned(),
            });
            continue;
        }
        let verdict = match gate_path_with(arg, PathKind::Book, probe) {
            PathGate::Network(server) => CliVerdict::NeedsNetworkConfirm {
                path: arg.clone(),
                server,
            },
            PathGate::Rejected(reason) => CliVerdict::Rejected {
                path: arg.clone(),
                reason: reason.to_owned(),
            },
            PathGate::Ready(path) if !fs.is_file(&path) => CliVerdict::Rejected {
                path: arg.clone(),
                reason: "missing-file".to_owned(),
            },
            PathGate::Ready(_) => CliVerdict::Ok { path: arg.clone() },
        };
        out.push(verdict);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    struct SpyFs {
        calls: RefCell<Vec<String>>,
        exists: bool,
    }

    impl Fs for SpyFs {
        fn is_file(&self, path: &Path) -> bool {
            self.calls
                .borrow_mut()
                .push(path.to_string_lossy().into_owned());
            self.exists
        }
        fn is_dir(&self, path: &Path) -> bool {
            self.is_file(path)
        }
    }

    #[cfg(windows)]
    struct FixedDrive(DriveKind);

    #[cfg(windows)]
    impl DriveProbe for FixedDrive {
        fn drive_kind(&self, _: &Path) -> DriveKind {
            self.0
        }
    }

    fn spy(exists: bool) -> SpyFs {
        SpyFs {
            calls: RefCell::new(vec![]),
            exists,
        }
    }

    fn arguments(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| (*value).to_owned()).collect()
    }

    #[test]
    fn cli_path_unc_requires_confirm_before_any_io() {
        let fs = spy(true);
        let unc = [
            r"\\sunucu\paylaşım\kitap.pdf",
            // `\\?\UNC\…` (verbatim) counts as UNC only on Windows; there
            // `cli_path_unc_and_device_variants_never_reach_io` covers it.
            "//sunucu/paylaşım/kitap.pdf",
            r"\\sunucu@SSL\DavWWWRoot\kitap.pdf",
            r"\\sunucu@8080\DavWWWRoot\kitap.pdf",
        ];
        let verdicts = validate_cli_paths(&arguments(&unc), &fs);
        assert!(
            fs.calls.borrow().is_empty(),
            "UNC için G/Ç yapıldı: {:?}",
            fs.calls.borrow()
        );
        for (index, verdict) in verdicts.iter().enumerate() {
            match verdict {
                CliVerdict::NeedsNetworkConfirm { server, .. } => {
                    assert_eq!(server, "sunucu", "{}", unc[index]);
                }
                other => panic!("{}: {other:?}", unc[index]),
            }
        }
    }

    #[cfg(windows)]
    #[test]
    fn cli_path_unc_and_device_variants_never_reach_io() {
        let fs = spy(true);
        let unc = [
            r"\\?\unc\sunucu\p\a.pdf",
            r"\\?\UnC\sunucu\p\a.pdf",
            r"\\?\UNC\sunucu\p\a.pdf",
            r"\\.\unc\sunucu\p\a.pdf",
            r"\\.\UNC\sunucu\p\a.pdf",
            "//?/unc/sunucu/p/a.pdf",
            "  \\\\sunucu\\p\\a.pdf",
        ];
        assert_eq!(unc.len(), 7);
        for value in unc {
            let verdicts = validate_cli_paths(&[value.to_owned()], &fs);
            assert!(
                matches!(&verdicts[0], CliVerdict::NeedsNetworkConfirm { server, .. } if server == "sunucu"),
                "{value}: {verdicts:?}"
            );
        }
        let device = [
            r"\\?\GLOBALROOT\Device\Mup\sunucu\p\a.pdf",
            r"\\?\globalroot\device\mup\sunucu\p\a.pdf",
            r"\\?\Volume{01234567-89ab-cdef-0123-456789abcdef}\a.pdf",
            r"\\.\PhysicalDrive0",
            r"\\.\GLOBALROOT\Device\Mup\x\a.pdf",
            r"\??\UNC\sunucu\p\a.pdf",
            r"\??\unc\sunucu\p\a.pdf",
            r"\??\C:\a.pdf",
            r"\\?\C:a.pdf",
            r"\\?\UNCsunucu\a.pdf",
            r"\\?\",
        ];
        assert_eq!(device.len(), 11);
        for value in device {
            let verdicts = validate_cli_paths(&[value.to_owned()], &fs);
            assert!(
                matches!(&verdicts[0], CliVerdict::Rejected { reason, .. } if reason == "device-path"),
                "{value}: {verdicts:?}"
            );
        }
        assert!(
            fs.calls.borrow().is_empty(),
            "G/Ç yapıldı: {:?}",
            fs.calls.borrow()
        );
        for ok in [r"\\?\C:\a\ok.pdf", r"\\?\c:\a\ok.pdf", r"\\.\D:\a\ok.PDF"] {
            let verdicts = validate_cli_paths(&[ok.to_owned()], &spy(true));
            assert!(
                matches!(&verdicts[0], CliVerdict::Ok { .. }),
                "{ok}: {verdicts:?}"
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn mapped_remote_drive_requires_confirmation_before_any_io() {
        // `Z:\…` does not count as local. The drive type is queried before I/O; the spy `Fs`
        // is never called and confirmation is requested from the user.
        let fs = spy(true);
        let remote = FixedDrive(DriveKind::Remote);
        let verdicts =
            validate_cli_paths_with(&arguments(&[r"Z:\paylasim\kitap.pdf"]), &fs, &remote);
        assert!(
            matches!(&verdicts[0], CliVerdict::NeedsNetworkConfirm { .. }),
            "{verdicts:?}"
        );
        assert!(fs.calls.borrow().is_empty(), "uzak sürücüde G/Ç yok");

        // On a local drive I/O happens only last, once.
        let fs = spy(true);
        let local = FixedDrive(DriveKind::Local);
        let verdicts = validate_cli_paths_with(&arguments(&[r"C:\a\kitap.pdf"]), &fs, &local);
        assert!(matches!(&verdicts[0], CliVerdict::Ok { .. }));
        assert_eq!(fs.calls.borrow().len(), 1);
    }

    #[cfg(windows)]
    #[test]
    fn cli_path_rejects_relative_missing_unsupported_and_caps() {
        let fs = spy(false);
        let verdicts = validate_cli_paths(
            &arguments(&[r"kitap.pdf", r"C:kitap.pdf", r"..\x.pdf"]),
            &fs,
        );
        assert!(
            verdicts
                .iter()
                .all(|verdict| matches!(verdict, CliVerdict::Rejected { reason, .. } if reason == "not-absolute"))
        );
        assert!(fs.calls.borrow().is_empty());

        let verdicts = validate_cli_paths(&arguments(&[r"C:\a\kitap.mobi", r"C:\a\kitap"]), &fs);
        assert!(
            verdicts
                .iter()
                .all(|verdict| matches!(verdict, CliVerdict::Rejected { reason, .. } if reason == "unsupported-extension"))
        );
        assert!(fs.calls.borrow().is_empty(), "uzantı hatasında G/Ç yok");

        let verdicts = validate_cli_paths(&arguments(&[r"C:\a\yok.pdf"]), &fs);
        assert!(
            matches!(&verdicts[0], CliVerdict::Rejected { reason, .. } if reason == "missing-file")
        );

        let verdicts = validate_cli_paths(&arguments(&[r"\\.\PhysicalDrive0"]), &fs);
        assert!(
            matches!(&verdicts[0], CliVerdict::Rejected { reason, .. } if reason == "device-path")
        );

        let many: Vec<String> = (0..40).map(|index| format!(r"C:\a\{index}.pdf")).collect();
        let fs = spy(true);
        let verdicts = validate_cli_paths(&many, &fs);
        assert_eq!(
            verdicts
                .iter()
                .filter(|verdict| matches!(verdict, CliVerdict::Ok { .. }))
                .count(),
            32
        );
        assert_eq!(
            verdicts
                .iter()
                .filter(|verdict| matches!(verdict, CliVerdict::Rejected { reason, .. } if reason == "too-many-paths"))
                .count(),
            8
        );

        let verdicts = validate_cli_paths(&arguments(&[r"\\?\C:\a\ok.pdf"]), &spy(true));
        assert!(matches!(&verdicts[0], CliVerdict::Ok { .. }));
    }

    #[cfg(windows)]
    #[test]
    fn cli_path_rejects_alternate_streams_before_io() {
        let fs = spy(true);
        let ads = [
            r"C:\a\x.pdf:evil.pdf",
            r"C:\a\x.txt:evil.pdf",
            r"\\?\C:\a\x.pdf:evil.pdf",
        ];
        for value in ads {
            let verdicts = validate_cli_paths(&[value.to_owned()], &fs);
            assert!(
                matches!(&verdicts[0], CliVerdict::Rejected { reason, .. } if reason == "alternate-stream"),
                "{value}: {verdicts:?}"
            );
        }
        assert!(
            fs.calls.borrow().is_empty(),
            "akış adında G/Ç yapıldı: {:?}",
            fs.calls.borrow()
        );
    }

    #[test]
    fn cli_path_over_four_kilobytes_is_rejected_before_any_io() {
        #[cfg(windows)]
        let ok = format!(r"C:\{}.pdf", "a".repeat(MAX_CLI_PATH_BYTES - 7));
        #[cfg(not(windows))]
        let ok = format!("/{}.pdf", "a".repeat(MAX_CLI_PATH_BYTES - 5));
        assert_eq!(ok.len(), MAX_CLI_PATH_BYTES);
        let fs = spy(true);
        let verdicts = validate_cli_paths(&[ok], &fs);
        assert!(
            matches!(&verdicts[0], CliVerdict::Ok { .. }),
            "{verdicts:?}"
        );

        #[cfg(windows)]
        let long = format!(r"C:\{}.pdf", "a".repeat(MAX_CLI_PATH_BYTES - 6));
        #[cfg(not(windows))]
        let long = format!("/{}.pdf", "a".repeat(MAX_CLI_PATH_BYTES - 4));
        assert_eq!(long.len(), MAX_CLI_PATH_BYTES + 1);
        let fs = spy(true);
        let verdicts = validate_cli_paths(&[long], &fs);
        assert!(
            matches!(&verdicts[0], CliVerdict::Rejected { reason, .. } if reason == "too-long"),
            "{verdicts:?}"
        );
        assert!(fs.calls.borrow().is_empty(), "uzunluk rettinde G/Ç yok");
    }

    #[cfg(windows)]
    #[test]
    fn cli_path_reserved_device_names_never_reach_io() {
        let fs = spy(true);
        let device = [
            r"C:\a\CON.pdf",
            r"C:\a\nul.PDF",
            r"C:\a\com1.pdf",
            r"C:\a\LPT9.pdf",
            r"c:\NUL\a.pdf",
            r"C:\a\CONIN$.pdf",
            r"C:\a\con .pdf",
        ];
        for value in device {
            let verdicts = validate_cli_paths(&[value.to_owned()], &fs);
            assert!(
                matches!(&verdicts[0], CliVerdict::Rejected { reason, .. } if reason == "device-path"),
                "{value}: {verdicts:?}"
            );
        }
        assert!(
            fs.calls.borrow().is_empty(),
            "aygıt adında G/Ç yapıldı: {:?}",
            fs.calls.borrow()
        );
        for ok in [r"C:\a\CONSOLE.pdf", r"C:\a\com10.pdf", r"C:\a\nullable.pdf"] {
            let verdicts = validate_cli_paths(&[ok.to_owned()], &spy(true));
            assert!(
                matches!(&verdicts[0], CliVerdict::Ok { .. }),
                "{ok}: {verdicts:?}"
            );
        }
    }

    #[test]
    fn long_path_prefixes_only_long_absolute() {
        #[cfg(windows)]
        {
            let short = long_path(Path::new(r"C:\a\b.pdf"));
            assert_eq!(short, PathBuf::from(r"C:\a\b.pdf"));
            let long = format!(r"C:\{}\b.pdf", "ş".repeat(250));
            let prefixed = long_path(Path::new(&long));
            assert!(prefixed.to_string_lossy().starts_with(r"\\?\C:\"));
            let dots = format!("C:/x/../{}/./b.pdf", "ş".repeat(250));
            let prefixed = long_path(Path::new(&dots));
            assert_eq!(
                prefixed.to_string_lossy().as_ref(),
                format!(r"\\?\C:\{}\b.pdf", "ş".repeat(250))
            );
        }
        #[cfg(not(windows))]
        {
            let long = format!("/{}/b.pdf", "a".repeat(250));
            assert_eq!(long_path(Path::new(&long)), PathBuf::from(&long));
        }
    }
}
