//! Single-use, short-lived path tokens.
//!
//! The renderer **never sends a raw path**. A path comes only from these sources:
//! (a) the local file picker opened on the Rust side (`pickers`), (b) the "Open with"
//! argv (already in Rust), (c) registered library roots (book id/root
//! id). The picker keeps the validated path in [`Grants`] and returns to the renderer an
//! unguessable, single-use, 120-second token. Commands
//! do no file operation without consuming the token.
//!
//! `BOOKSMITH_TEST_ROOT` is read **only at process start** (the renderer
//! cannot change it); if set, `test_register_path` can mint a token only for paths
//! under that directory. This variable does not exist in production.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use uuid::Uuid;

use booksmith_core::pathguard::lexical_normalize;

/// Token lifetime: ample for the user flow after the picker, with a narrow leak window.
pub const GRANT_TTL: Duration = Duration::from_secs(120);
/// Maximum tokens open at once (memory/DoS limit).
pub const MAX_GRANTS: usize = 256;

/// What operation the token was issued for; it cannot be used for the wrong command.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GrantKind {
    /// Opening a book (picker or drop).
    OpenBook,
    /// Folder scan (folder picker).
    OpenFolder,
    /// JSON import source.
    ImportFile,
    /// Export target (save dialog).
    SaveExport,
    /// Test hook: book file.
    TestBook,
    /// Test hook: folder.
    TestFolder,
}

struct Grant {
    kind: GrantKind,
    path: PathBuf,
    expires: Instant,
}

/// Token store; held as a single instance in Tauri state.
pub struct Grants {
    inner: Mutex<HashMap<String, Grant>>,
    test_root: Option<PathBuf>,
}

impl Grants {
    /// Once at process start: `BOOKSMITH_TEST_ROOT` is read.
    pub fn from_env() -> Self {
        let test_root = std::env::var_os("BOOKSMITH_TEST_ROOT")
            .map(PathBuf::from)
            .filter(|root| valid_test_root(root));
        Self {
            inner: Mutex::new(HashMap::new()),
            test_root,
        }
    }

    /// Explicit root for tests (does not read the env).
    pub fn with_test_root(test_root: Option<PathBuf>) -> Self {
        Self {
            inner: Mutex::new(HashMap::new()),
            test_root: test_root.filter(|root| valid_test_root(root)),
        }
    }

    pub fn test_root(&self) -> Option<&Path> {
        self.test_root.as_deref()
    }

    /// Stores the path and returns the opaque token. `None` if the store is full.
    pub fn issue(&self, kind: GrantKind, path: PathBuf) -> Option<String> {
        self.issue_at(kind, path, Instant::now(), GRANT_TTL)
    }

    fn issue_at(
        &self,
        kind: GrantKind,
        path: PathBuf,
        now: Instant,
        ttl: Duration,
    ) -> Option<String> {
        let mut map = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        map.retain(|_, grant| grant.expires > now);
        if map.len() >= MAX_GRANTS {
            return None;
        }
        // UUIDv4: 122 random bits; leaks no time/identity.
        let token = Uuid::new_v4().simple().to_string();
        map.insert(
            token.clone(),
            Grant {
                kind,
                path,
                expires: now + ttl,
            },
        );
        Some(token)
    }

    /// Consumes the token **single-use**: returns the path if kind and lifetime match.
    /// The single-kind shortcut of [`Self::consume_any`].
    pub fn consume(&self, token: &str, kind: GrantKind) -> Option<PathBuf> {
        self.consume_any(token, &[kind])
    }

    /// Consumes a token matching one of `kinds` **single-use**.
    ///
    /// - If the kind does not match the token is **not deleted**: a second kind attempt
    ///   in the same flow (e.g. `OpenBook` -> `TestBook`) does not burn the token.
    /// - An expired token is **deleted** and `None` is returned.
    /// - A matching token is taken with `remove`; the same token does not work twice.
    /// - The kind restriction is kept: the wrong command path cannot consume it.
    pub fn consume_any(&self, token: &str, kinds: &[GrantKind]) -> Option<PathBuf> {
        self.consume_any_at(token, kinds, Instant::now())
    }

    fn consume_any_at(&self, token: &str, kinds: &[GrantKind], now: Instant) -> Option<PathBuf> {
        let mut map = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        let grant = map.get(token)?;
        if grant.expires <= now {
            map.remove(token);
            return None;
        }
        if !kinds.contains(&grant.kind) {
            // Wrong kind: leave the token, so it is still usable with the right kind.
            return None;
        }
        map.remove(token).map(|grant| grant.path)
    }

    /// Test hook: only if `path` is under `BOOKSMITH_TEST_ROOT`, returns the lexically
    /// normalized path. `None` if there is no root or the path is outside the root.
    pub fn checked_test_path(&self, path: &str) -> Option<PathBuf> {
        let root = self.test_root.as_deref()?;
        let checked = PathBuf::from(lexical_normalize(path));
        is_under(&checked, root).then_some(checked)
    }

    /// Test hook: mints a token only if `path` is under `BOOKSMITH_TEST_ROOT`.
    pub fn issue_test(&self, kind: GrantKind, path: &str) -> Option<String> {
        let checked = self.checked_test_path(path)?;
        self.issue(kind, checked)
    }
}

/// The test root must be an absolute, local folder that is not a device/UNC/ADS.
fn valid_test_root(root: &Path) -> bool {
    use booksmith_core::pathguard::{PathGate, PathKind, gate_path};
    match gate_path(&root.to_string_lossy(), PathKind::Folder) {
        PathGate::Ready(checked) => checked.is_dir(),
        PathGate::Network(_) | PathGate::Rejected(_) => false,
    }
}

/// Is `path` under `root`? Lexical normalization resolves `..` escapes;
/// on Windows and macOS the comparison is case-insensitive, on Linux case-sensitive.
fn is_under(path: &Path, root: &Path) -> bool {
    let normalize_case = |s: String| {
        if cfg!(any(windows, target_os = "macos")) {
            s.to_lowercase()
        } else {
            s
        }
    };
    let path = normalize_case(lexical_normalize(&path.to_string_lossy()));
    let mut root = normalize_case(lexical_normalize(&root.to_string_lossy()));
    let sep = std::path::MAIN_SEPARATOR;
    let min_root_len = if cfg!(windows) { 3 } else { 1 };
    while root.ends_with(sep) && root.len() > min_root_len {
        root.pop();
    }
    path.starts_with(&root)
        && path
            .get(root.len()..)
            .is_some_and(|rest| rest.starts_with(sep))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn grants(root: Option<PathBuf>) -> Grants {
        Grants::with_test_root(root)
    }

    #[test]
    fn grants_are_single_use_and_expire() {
        let store = grants(None);
        let now = Instant::now();
        let token = store
            .issue_at(
                GrantKind::OpenBook,
                PathBuf::from(r"C:\x\a.pdf"),
                now,
                GRANT_TTL,
            )
            .expect("issued");
        assert_eq!(token.len(), 32, "opaque 128-bit token");
        assert!(
            token.bytes().all(|byte| byte.is_ascii_hexdigit()),
            "{token}"
        );
        assert_eq!(
            store.consume_any_at(&token, &[GrantKind::OpenBook], now + Duration::from_secs(1)),
            Some(PathBuf::from(r"C:\x\a.pdf"))
        );
        assert_eq!(
            store.consume_any_at(&token, &[GrantKind::OpenBook], now + Duration::from_secs(1)),
            None,
            "a token is single-use"
        );

        let expired = store
            .issue_at(
                GrantKind::OpenBook,
                PathBuf::from(r"C:\x\b.pdf"),
                now,
                Duration::from_secs(1),
            )
            .expect("issued");
        assert_eq!(
            store.consume_any_at(
                &expired,
                &[GrantKind::OpenBook],
                now + Duration::from_secs(2)
            ),
            None,
            "expired tokens are refused"
        );
        // An expired token has been deleted: trying again at a time before expiry
        // still does not find it (not only an "expired" rejection).
        assert_eq!(
            store.consume_any_at(&expired, &[GrantKind::OpenBook], now),
            None,
            "an expired token is deleted"
        );
    }

    #[test]
    fn a_wrong_kind_attempt_does_not_burn_the_token() {
        let store = grants(None);
        let path = PathBuf::from(r"C:\x\a.pdf");
        let token = store
            .issue(GrantKind::OpenBook, path.clone())
            .expect("issued");
        // The wrong command path cannot consume it...
        assert_eq!(store.consume(&token, GrantKind::SaveExport), None);
        assert_eq!(store.consume_any(&token, &[GrantKind::ImportFile]), None);
        // ...but it does not burn the token either: it is still single-use with the right kind.
        assert_eq!(store.consume(&token, GrantKind::OpenBook), Some(path));
        assert_eq!(store.consume(&token, GrantKind::OpenBook), None);
    }

    #[test]
    fn consume_any_accepts_each_allowed_kind_once() {
        let store = grants(None);
        let book = store
            .issue(GrantKind::TestBook, PathBuf::from(r"C:\x\test.pdf"))
            .expect("issued");
        // A multi-kind call accepts matching any one of the kinds.
        assert_eq!(
            store.consume_any(&book, &[GrantKind::OpenBook, GrantKind::TestBook]),
            Some(PathBuf::from(r"C:\x\test.pdf"))
        );
        assert_eq!(
            store.consume_any(&book, &[GrantKind::OpenBook, GrantKind::TestBook]),
            None,
            "single use"
        );

        // Folder kinds follow the same contract: the wrong kind does not burn, TestFolder is accepted.
        let folder = store
            .issue(GrantKind::TestFolder, PathBuf::from(r"C:\x\Kitaplarim"))
            .expect("issued");
        assert_eq!(store.consume(&folder, GrantKind::OpenBook), None);
        assert_eq!(
            store.consume_any(&folder, &[GrantKind::OpenFolder, GrantKind::TestFolder]),
            Some(PathBuf::from(r"C:\x\Kitaplarim"))
        );
        assert_eq!(
            store.consume_any(&folder, &[GrantKind::OpenFolder, GrantKind::TestFolder]),
            None,
            "single use"
        );

        // OpenFolder is also consumed with the same multi-kind call.
        let open = store
            .issue(GrantKind::OpenFolder, PathBuf::from(r"C:\x\Baska"))
            .expect("issued");
        assert_eq!(
            store.consume_any(&open, &[GrantKind::OpenFolder, GrantKind::TestFolder]),
            Some(PathBuf::from(r"C:\x\Baska"))
        );
    }

    #[test]
    fn tokens_are_unpredictable() {
        let store = grants(None);
        let mut seen = std::collections::HashSet::new();
        for _ in 0..64 {
            let token = store
                .issue(GrantKind::OpenBook, PathBuf::from(r"C:\x\a.pdf"))
                .expect("issued");
            assert!(seen.insert(token), "no token may repeat");
        }
    }

    #[test]
    fn test_grants_only_cover_the_configured_root() {
        let root = std::env::temp_dir().join("booksmith-grant-root");
        std::fs::create_dir_all(&root).expect("root");
        let store = grants(Some(root.clone()));

        let inside = root.join("kitap.pdf").to_string_lossy().into_owned();
        assert!(store.issue_test(GrantKind::TestBook, &inside).is_some());

        let escaped = root
            .join("..")
            .join("gizli.pdf")
            .to_string_lossy()
            .into_owned();
        assert!(
            store.issue_test(GrantKind::TestBook, &escaped).is_none(),
            ".. may not escape the root"
        );
        let outside = std::env::temp_dir()
            .join("booksmith-grant-outside.pdf")
            .to_string_lossy()
            .into_owned();
        assert!(store.issue_test(GrantKind::TestBook, &outside).is_none());

        // If no root is set the test hook is fully off.
        let closed = grants(None);
        assert!(closed.issue_test(GrantKind::TestBook, &inside).is_none());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn test_paths_are_lexically_normalized_and_confined_to_the_root() {
        let root = std::env::temp_dir().join("booksmith-grant-paths");
        std::fs::create_dir_all(&root).expect("root");
        let store = grants(Some(root.clone()));

        let inside = root.join("kitap.pdf");
        let dotted = root
            .join("alt")
            .join("..")
            .join("kitap.pdf")
            .to_string_lossy()
            .into_owned();
        assert_eq!(
            store.checked_test_path(&dotted),
            Some(inside),
            ".. kök içinde çözülür"
        );
        let escaped = root
            .join("..")
            .join("gizli.pdf")
            .to_string_lossy()
            .into_owned();
        assert!(
            store.checked_test_path(&escaped).is_none(),
            ".. kök dışına çıkamaz"
        );
        // With no root the hook is fully off.
        assert!(grants(None).checked_test_path(&dotted).is_none());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn an_invalid_test_root_is_ignored() {
        for bad in [PathBuf::from(r"\\server\share"), PathBuf::from("relative")] {
            assert!(grants(Some(bad)).test_root().is_none());
        }
        #[cfg(windows)]
        assert!(
            grants(Some(PathBuf::from(r"C:\a\b:c")))
                .test_root()
                .is_none()
        );
    }
}
