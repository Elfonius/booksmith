//! API key store: no secrets leave the OS credential store.
//!
//! The key lives only in **Windows Credential Manager** (target name
//! `BookSmith/ai/<profile-id>`, persistence `Local`: does not roam in the domain). It does not enter SQLite,
//! the log, the export, an IPC response or an error message; the front end sees only
//! [`booksmith_core::ai::KeyStatus`].
//!
//! Crate choice: `keyring-core` (store-independent API) + `windows-native-keyring-store`
//! (the Credential Manager backend), both MIT OR Apache-2.0. The top-level `keyring` package
//! was not chosen: it pulls in every platform's store by default (zbus, apple, sqlite...);
//! only the Windows store is needed here.

use std::sync::Arc;

use booksmith_core::ai::AiErrorCode;
use zeroize::Zeroizing;

/// Key held in memory: zeroed on drop, `Debug` masks it, there is no `Display`/`Serialize`/`Clone`.
/// The value is reached only with [`Secret::expose`] (when building the HTTP header).
pub struct Secret(Zeroizing<String>);

impl Secret {
    pub fn new(value: String) -> Self {
        Self(Zeroizing::new(value))
    }

    /// Plain-text view. Do not put the result in a log, error or IPC response.
    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Debug for Secret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Secret(****)")
    }
}

/// Record read from Credential Manager: the key + the **origin** it is bound to.
///
/// If `origin` is `None` the value is an old (unbound) record. An old record is bound once, only
/// at the first-party `opencode.ai` origin; it is never
/// sent to another origin.
pub struct StoredSecret {
    pub origin: Option<String>,
    pub secret: Secret,
}

/// Format of a bound record: `bs1\n<origin>\n<key>`. A key cannot start with `bs1\n`
/// (`validate_key_shape` requires printable ASCII), so it does not
/// collide with old plain keys.
const BINDING_PREFIX: &str = "bs1\n";

fn encode(origin: Option<&str>, key: &str) -> String {
    match origin {
        Some(origin) => format!("{BINDING_PREFIX}{origin}\n{key}"),
        None => key.to_owned(),
    }
}

fn decode(raw: String) -> StoredSecret {
    if let Some(rest) = raw.strip_prefix(BINDING_PREFIX)
        && let Some((origin, key)) = rest.split_once('\n')
        && !origin.is_empty()
        && !key.is_empty()
    {
        return StoredSecret {
            origin: Some(origin.to_owned()),
            secret: Secret::new(key.to_owned()),
        };
    }
    StoredSecret {
        origin: None,
        secret: Secret::new(raw),
    }
}

/// Key store interface. Errors are classified ([`AiErrorCode::KeyStore`]); the platform
/// error text (which may contain the target name etc.) does not leave.
pub trait SecretStore: Send + Sync {
    /// Saved key and origin binding; `None` if absent.
    fn get_entry(&self, provider_id: &str) -> Result<Option<StoredSecret>, AiErrorCode>;
    /// Writes (overwriting if present). `origin` `None` is only for tests/old compatibility.
    fn set_entry(
        &self,
        provider_id: &str,
        origin: Option<&str>,
        key: &str,
    ) -> Result<(), AiErrorCode>;
    /// Deletes; succeeds silently if there is no record.
    fn delete(&self, provider_id: &str) -> Result<(), AiErrorCode>;

    /// Reads the key without a binding (tests/old calls).
    fn get(&self, provider_id: &str) -> Result<Option<Secret>, AiErrorCode> {
        Ok(self.get_entry(provider_id)?.map(|entry| entry.secret))
    }
    /// Writes without a binding: only tests and backward compatibility.
    fn set(&self, provider_id: &str, key: &str) -> Result<(), AiErrorCode> {
        self.set_entry(provider_id, None, key)
    }
}

/// Target name: `BookSmith/ai/<profile-id>`. The id character set is limited by `ProviderProfile::validate`;
/// it is validated a second time here (the target name is not built from outside).
pub fn target_name(provider_id: &str) -> Result<String, AiErrorCode> {
    let ok = !provider_id.is_empty()
        && provider_id.len() <= 40
        && provider_id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_'));
    if ok {
        Ok(format!("BookSmith/ai/{provider_id}"))
    } else {
        Err(AiErrorCode::InvalidArgument)
    }
}

/// The store used in production: Credential Manager on Windows, Keychain on macOS,
/// Secret Service on Linux; in unsupported or inaccessible environments
/// an [`UnavailableStore`] returning [`AiErrorCode::KeyStore`].
pub fn default_store() -> Arc<dyn SecretStore> {
    #[cfg(windows)]
    {
        match windows::WindowsCredentialStore::new() {
            Ok(store) => Arc::new(store),
            Err(_) => Arc::new(UnavailableStore),
        }
    }
    #[cfg(target_os = "macos")]
    {
        match macos::MacosKeychainStore::new() {
            Ok(store) => Arc::new(store),
            Err(_) => Arc::new(UnavailableStore),
        }
    }
    #[cfg(target_os = "linux")]
    {
        match linux::LinuxSecretServiceStore::new() {
            Ok(store) => Arc::new(store),
            Err(_) => Arc::new(UnavailableStore),
        }
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        Arc::new(UnavailableStore)
    }
}

/// When the store cannot be built: it stores nothing, every call returns `KeyStore`.
pub struct UnavailableStore;

impl SecretStore for UnavailableStore {
    fn get_entry(&self, _: &str) -> Result<Option<StoredSecret>, AiErrorCode> {
        Err(AiErrorCode::KeyStore)
    }
    fn set_entry(&self, _: &str, _: Option<&str>, _: &str) -> Result<(), AiErrorCode> {
        Err(AiErrorCode::KeyStore)
    }
    fn delete(&self, _: &str) -> Result<(), AiErrorCode> {
        Err(AiErrorCode::KeyStore)
    }
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
mod keyring_entry {
    use booksmith_core::ai::AiErrorCode;

    use super::{StoredSecret, decode, encode};

    pub(super) fn get(entry: &keyring_core::Entry) -> Result<Option<StoredSecret>, AiErrorCode> {
        match entry.get_password() {
            Ok(value) => Ok(Some(decode(value))),
            Err(keyring_core::Error::NoEntry) => Ok(None),
            Err(_) => Err(AiErrorCode::KeyStore),
        }
    }

    pub(super) fn set(
        entry: &keyring_core::Entry,
        origin: Option<&str>,
        key: &str,
    ) -> Result<(), AiErrorCode> {
        entry
            .set_password(&encode(origin, key))
            .map_err(|_| AiErrorCode::KeyStore)
    }

    pub(super) fn delete(entry: &keyring_core::Entry) -> Result<(), AiErrorCode> {
        match entry.delete_credential() {
            Ok(()) | Err(keyring_core::Error::NoEntry) => Ok(()),
            Err(_) => Err(AiErrorCode::KeyStore),
        }
    }
}

#[cfg(windows)]
mod windows {
    use std::collections::HashMap;
    use std::sync::Arc;

    use booksmith_core::ai::AiErrorCode;
    use keyring_core::api::CredentialStoreApi;

    use super::{SecretStore, StoredSecret, keyring_entry, target_name};

    /// Windows Credential Manager (generic credential, `Local` persistence).
    pub struct WindowsCredentialStore {
        store: Arc<windows_native_keyring_store::Store>,
    }

    impl WindowsCredentialStore {
        pub fn new() -> Result<Self, AiErrorCode> {
            let store =
                windows_native_keyring_store::Store::new().map_err(|_| AiErrorCode::KeyStore)?;
            Ok(Self { store })
        }

        fn entry(&self, provider_id: &str) -> Result<keyring_core::Entry, AiErrorCode> {
            let target = target_name(provider_id)?;
            let modifiers = HashMap::from([("target", target.as_str()), ("persistence", "Local")]);
            self.store
                .build("BookSmith/ai", provider_id, Some(&modifiers))
                .map_err(|_| AiErrorCode::KeyStore)
        }
    }

    impl SecretStore for WindowsCredentialStore {
        fn get_entry(&self, provider_id: &str) -> Result<Option<StoredSecret>, AiErrorCode> {
            keyring_entry::get(&self.entry(provider_id)?)
        }

        fn set_entry(
            &self,
            provider_id: &str,
            origin: Option<&str>,
            key: &str,
        ) -> Result<(), AiErrorCode> {
            keyring_entry::set(&self.entry(provider_id)?, origin, key)
        }

        fn delete(&self, provider_id: &str) -> Result<(), AiErrorCode> {
            keyring_entry::delete(&self.entry(provider_id)?)
        }
    }
}

#[cfg(windows)]
pub use windows::WindowsCredentialStore;

#[cfg(target_os = "macos")]
mod macos {
    use std::sync::Arc;

    use booksmith_core::ai::AiErrorCode;
    use keyring_core::api::CredentialStoreApi;

    use super::{SecretStore, StoredSecret, keyring_entry, target_name};

    /// macOS Keychain (User/login keychain generic password).
    pub struct MacosKeychainStore {
        store: Arc<apple_native_keyring_store::keychain::Store>,
    }

    impl MacosKeychainStore {
        pub fn new() -> Result<Self, AiErrorCode> {
            let store = apple_native_keyring_store::keychain::Store::new()
                .map_err(|_| AiErrorCode::KeyStore)?;
            Ok(Self { store })
        }

        fn entry(&self, provider_id: &str) -> Result<keyring_core::Entry, AiErrorCode> {
            let _ = target_name(provider_id)?;
            self.store
                .build("BookSmith/ai", provider_id, None)
                .map_err(|_| AiErrorCode::KeyStore)
        }
    }

    impl SecretStore for MacosKeychainStore {
        fn get_entry(&self, provider_id: &str) -> Result<Option<StoredSecret>, AiErrorCode> {
            keyring_entry::get(&self.entry(provider_id)?)
        }

        fn set_entry(
            &self,
            provider_id: &str,
            origin: Option<&str>,
            key: &str,
        ) -> Result<(), AiErrorCode> {
            keyring_entry::set(&self.entry(provider_id)?, origin, key)
        }

        fn delete(&self, provider_id: &str) -> Result<(), AiErrorCode> {
            keyring_entry::delete(&self.entry(provider_id)?)
        }
    }
}

#[cfg(target_os = "linux")]
mod linux {
    use std::collections::HashMap;
    use std::sync::Arc;

    use booksmith_core::ai::AiErrorCode;
    use keyring_core::api::CredentialStoreApi;

    use super::{SecretStore, StoredSecret, keyring_entry, target_name};

    /// Linux Secret Service (D-Bus / zbus).
    pub struct LinuxSecretServiceStore {
        store: Arc<zbus_secret_service_keyring_store::Store>,
    }

    impl LinuxSecretServiceStore {
        pub fn new() -> Result<Self, AiErrorCode> {
            let store = zbus_secret_service_keyring_store::Store::new()
                .map_err(|_| AiErrorCode::KeyStore)?;
            Ok(Self { store })
        }

        fn entry(&self, provider_id: &str) -> Result<keyring_core::Entry, AiErrorCode> {
            let target = target_name(provider_id)?;
            let modifiers = HashMap::from([("label", target.as_str())]);
            self.store
                .build("BookSmith/ai", provider_id, Some(&modifiers))
                .map_err(|_| AiErrorCode::KeyStore)
        }
    }

    impl SecretStore for LinuxSecretServiceStore {
        fn get_entry(&self, provider_id: &str) -> Result<Option<StoredSecret>, AiErrorCode> {
            keyring_entry::get(&self.entry(provider_id)?)
        }

        fn set_entry(
            &self,
            provider_id: &str,
            origin: Option<&str>,
            key: &str,
        ) -> Result<(), AiErrorCode> {
            keyring_entry::set(&self.entry(provider_id)?, origin, key)
        }

        fn delete(&self, provider_id: &str) -> Result<(), AiErrorCode> {
            keyring_entry::delete(&self.entry(provider_id)?)
        }
    }
}

/// In-memory store: for tests and `test-support` users (does not touch Credential Manager).
#[cfg(any(test, feature = "test-support"))]
#[derive(Default)]
pub struct MemorySecretStore {
    entries: std::sync::Mutex<std::collections::HashMap<String, String>>,
}

#[cfg(any(test, feature = "test-support"))]
impl MemorySecretStore {
    pub fn new() -> Self {
        Self::default()
    }

    /// In a test: scans the raw values in the store (for leak tests).
    pub fn raw_values(&self) -> Vec<String> {
        self.entries
            .lock()
            .map(|map| map.values().cloned().collect())
            .unwrap_or_default()
    }
}

#[cfg(any(test, feature = "test-support"))]
impl SecretStore for MemorySecretStore {
    fn get_entry(&self, provider_id: &str) -> Result<Option<StoredSecret>, AiErrorCode> {
        target_name(provider_id)?;
        let map = self.entries.lock().map_err(|_| AiErrorCode::KeyStore)?;
        Ok(map.get(provider_id).cloned().map(decode))
    }

    fn set_entry(
        &self,
        provider_id: &str,
        origin: Option<&str>,
        key: &str,
    ) -> Result<(), AiErrorCode> {
        target_name(provider_id)?;
        let mut map = self.entries.lock().map_err(|_| AiErrorCode::KeyStore)?;
        map.insert(provider_id.to_owned(), encode(origin, key));
        Ok(())
    }

    fn delete(&self, provider_id: &str) -> Result<(), AiErrorCode> {
        target_name(provider_id)?;
        let mut map = self.entries.lock().map_err(|_| AiErrorCode::KeyStore)?;
        map.remove(provider_id);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secret_never_prints_its_value() {
        let secret = Secret::new("sk-synthetic-value-0000".to_owned());
        assert_eq!(format!("{secret:?}"), "Secret(****)");
        assert_eq!(
            format!("{:#?}", Some(&secret)),
            "Some(\n    Secret(****),\n)"
        );
        assert_eq!(secret.expose(), "sk-synthetic-value-0000");
    }

    #[test]
    fn target_names_follow_the_documented_scheme() {
        assert_eq!(
            target_name("my-claude_1").as_deref(),
            Ok("BookSmith/ai/my-claude_1")
        );
        for bad in ["", "Upper", "has space", "a/b", "..", &"a".repeat(41)] {
            assert_eq!(
                target_name(bad),
                Err(AiErrorCode::InvalidArgument),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn memory_store_round_trip_and_idempotent_delete() {
        let store = MemorySecretStore::new();
        assert!(store.get("p1").expect("get").is_none());
        store.set("p1", "sk-synthetic-aaaa").expect("set");
        assert_eq!(
            store.get("p1").expect("get").expect("present").expose(),
            "sk-synthetic-aaaa"
        );
        store.delete("p1").expect("delete");
        store.delete("p1").expect("second delete is a no-op");
        assert!(store.get("p1").expect("get").is_none());
    }

    #[test]
    fn origin_binding_round_trips_and_legacy_values_stay_unbound() {
        let bound = decode(encode(Some("https://opencode.ai"), "sk-synthetic-aaaa"));
        assert_eq!(bound.origin.as_deref(), Some("https://opencode.ai"));
        assert_eq!(bound.secret.expose(), "sk-synthetic-aaaa");

        // Old plain key: no origin (can be bound once only by an explicit exception).
        let legacy = decode("sk-synthetic-bbbb".to_owned());
        assert_eq!(legacy.origin, None);
        assert_eq!(legacy.secret.expose(), "sk-synthetic-bbbb");

        // A line break in the key body cannot split the origin (the key format already forbids it).
        let odd = decode("bs1\nhttps://a.example\nsk-x".to_owned());
        assert_eq!(odd.origin.as_deref(), Some("https://a.example"));
        assert_eq!(odd.secret.expose(), "sk-x");
    }

    #[test]
    fn memory_store_keeps_the_origin_binding() {
        let store = MemorySecretStore::new();
        store
            .set_entry("p1", Some("https://opencode.ai"), "sk-synthetic-cccc")
            .expect("set");
        let entry = store.get_entry("p1").expect("get").expect("present");
        assert_eq!(entry.origin.as_deref(), Some("https://opencode.ai"));
        assert_eq!(entry.secret.expose(), "sk-synthetic-cccc");
        // In the raw store the key does not stand alone as plain text; still, in the test we verify only
        // the existence of the binding (no real secret).
        assert!(
            store
                .raw_values()
                .iter()
                .any(|value| value.contains("https://opencode.ai"))
        );
    }

    #[test]
    fn unavailable_store_refuses_everything() {
        let store = UnavailableStore;
        assert_eq!(store.get("p1").err(), Some(AiErrorCode::KeyStore));
        assert_eq!(store.set("p1", "k").err(), Some(AiErrorCode::KeyStore));
        assert_eq!(store.delete("p1").err(), Some(AiErrorCode::KeyStore));
    }

    /// A real Credential Manager round trip: a **synthetic** entry (`BookSmith/ai/selftest-...`),
    /// deleted at the end; no real key.
    #[cfg(windows)]
    #[test]
    fn windows_credential_manager_round_trip_with_a_synthetic_entry() {
        let id = format!("selftest-{}", std::process::id());
        let store = WindowsCredentialStore::new().expect("credential manager store");
        assert!(store.get(&id).expect("get before").is_none());
        store.set(&id, "sk-synthetic-selftest-0000").expect("set");
        let read = store.get(&id).expect("get").expect("present");
        assert_eq!(read.expose(), "sk-synthetic-selftest-0000");
        store
            .set(&id, "sk-synthetic-selftest-1111")
            .expect("overwrite");
        assert_eq!(
            store.get(&id).expect("get").expect("present").expose(),
            "sk-synthetic-selftest-1111"
        );
        store.delete(&id).expect("delete");
        store.delete(&id).expect("delete twice");
        assert!(store.get(&id).expect("get after").is_none());
    }
}
