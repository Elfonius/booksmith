//! The application data folder name.
//!
//! The Microsoft Store build runs from an MSIX package. Its AppData writes are redirected
//! by Windows, so it must not share a folder with the unpackaged NSIS build: a database
//! file created by the other copy would be modified in place while SQLite's `-wal`/`-shm`
//! files land in the package container. A separate folder keeps every database file in one
//! consistent location.

use std::sync::OnceLock;

/// Folder used by the unpackaged build (NSIS, development and tests).
pub const DIR_NAME: &str = "BookSmith";
/// Folder used when the process runs from an MSIX package (Microsoft Store).
pub const STORE_DIR_NAME: &str = "BookSmith-Store";

/// Pure mapping from the packaging state to the data folder name.
pub fn dir_name_for(packaged: bool) -> &'static str {
    if packaged { STORE_DIR_NAME } else { DIR_NAME }
}

/// The data folder for this process; the package check runs once and is cached.
pub fn dir_name() -> &'static str {
    static NAME: OnceLock<&'static str> = OnceLock::new();
    NAME.get_or_init(|| dir_name_for(is_packaged()))
}

#[cfg(windows)]
fn is_packaged() -> bool {
    use windows_sys::Win32::Foundation::{APPMODEL_ERROR_NO_PACKAGE, ERROR_INSUFFICIENT_BUFFER};
    use windows_sys::Win32::Storage::Packaging::Appx::GetCurrentPackageFullName;

    let mut length = 0u32;
    // SAFETY: this is the documented length query. `length` is a valid `u32` pointer and
    // the null package-name buffer is never read; the call only asks how many UTF-16 units
    // a full name would need. A packaged process answers 0 or ERROR_INSUFFICIENT_BUFFER;
    // an unpackaged process answers APPMODEL_ERROR_NO_PACKAGE. Every other result is
    // treated as unpackaged, which is the safe default (today's "BookSmith" folder).
    let result = unsafe { GetCurrentPackageFullName(&mut length, std::ptr::null_mut()) };
    if result == APPMODEL_ERROR_NO_PACKAGE {
        return false;
    }
    result == 0 || result == ERROR_INSUFFICIENT_BUFFER
}

#[cfg(not(windows))]
fn is_packaged() -> bool {
    // MSIX packaging is Windows-only; every other platform keeps the unpackaged folder.
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_store_build_uses_a_separate_folder() {
        assert_eq!(dir_name_for(true), "BookSmith-Store");
        assert_eq!(dir_name_for(false), "BookSmith");
    }

    #[test]
    fn this_test_process_is_unpackaged() {
        assert_eq!(dir_name(), DIR_NAME);
    }
}
