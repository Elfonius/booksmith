//! IPC commands of the Apprentice provider layer and chat memory (`ai_memory_context`).
//!
//! Commands: `ai_provider_list/save/delete` (keyless profile settings), `ai_key_set/clear/status`
//! (Credential Manager; the front end sees only present/absent + masked last four characters), `ai_test_connection`,
//! `ai_complete`, `ai_cancel`, `ai_memory_context` (local memory selection; no network).
//!
//! Invariants:
//! - **Off by default:** if `apprentice.enabled` is missing from `settings` or is not `true`, `ai_test_connection`
//!   and `ai_complete` are rejected with `ai-disabled` **in the first step**; no HTTP client is built, no key
//!   is read, no socket is opened.
//! - **The key** enters only via `ai_key_set`; no response/error/setting carries it.
//! - **Spoiler bound:** `ai_complete` compares each context part with the book's `furthest_read`
//!   value in the DB (`ord ≤ furthest`); if there is no progress record, no book text is
//!   sent (closed by default). The `ord` sent by the front end is not trusted; the bound is in Rust.
//!   Memory parts (Notebook, highlights/notes, **other books**) are bound by their own book's bound.
//! - No network call is made while holding the DB lock: preparation first under the lock (setting, profile, bound,
//!   key), then the network without the lock.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};

use booksmith_ai::policy::{Endpoint, is_opencode_origin, network_class_of, origins_equivalent};
use booksmith_ai::secrets::{SecretStore, StoredSecret, default_store};
use booksmith_ai::{AiFailure, AiRuntime, CancellationToken, Secret};
use booksmith_core::ai::{
    AiErrorCode, CompletionRequest, CompletionResult, ConnectionTestResult, KeyStatus,
    MAX_PROVIDERS, ProviderEntry, ProviderModelList, ProviderProfile, SETTING_ENABLED,
    SETTING_MODEL_CACHE, SETTING_PROVIDERS, check_context_bound, check_memory_bound,
    validate_key_shape,
};
use booksmith_core::ipc::IpcError;
use booksmith_core::memory::recall::MemoryContext;
use booksmith_store::StoreError;
use booksmith_store::memory::get_furthest_read;
use booksmith_store::settings::{setting_get, setting_set};
use rusqlite::Connection;
use tauri::State;

use crate::library::{AppState, make_ipc_error, with_db};

/// Apprentice state: key store, runtime (built when on), in-flight requests.
pub struct AiState {
    secrets: Arc<dyn SecretStore>,
    /// Cached **enabled** runtime; never built while the Apprentice is off.
    runtime: Mutex<Option<AiRuntime>>,
    /// `request_id` → cancellation token (`ai_cancel`).
    cancels: Mutex<HashMap<String, CancellationToken>>,
}

impl AiState {
    pub fn new(secrets: Arc<dyn SecretStore>) -> Self {
        Self {
            secrets,
            runtime: Mutex::new(None),
            cancels: Mutex::new(HashMap::new()),
        }
    }

    /// Production: Windows Credential Manager.
    pub fn production() -> Self {
        Self::new(default_store())
    }

    /// The enabled runtime (built on the first call). Called only when the setting is on.
    fn enabled_runtime(&self) -> Result<AiRuntime, AiErrorCode> {
        let mut guard = self.runtime.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(runtime) = guard.as_ref() {
            return Ok(runtime.clone());
        }
        let runtime = AiRuntime::enabled()?;
        *guard = Some(runtime.clone());
        Ok(runtime)
    }

    /// Number of in-flight requests (test).
    #[cfg(test)]
    fn in_flight(&self) -> usize {
        self.cancels
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .len()
    }

    fn register(&self, request_id: &str) -> Result<CancelGuard<'_>, AiErrorCode> {
        let token = CancellationToken::new();
        let mut map = self.cancels.lock().unwrap_or_else(PoisonError::into_inner);
        if map.contains_key(request_id) {
            return Err(AiErrorCode::InvalidArgument);
        }
        map.insert(request_id.to_owned(), token.clone());
        Ok(CancelGuard {
            state: self,
            id: request_id.to_owned(),
            token,
        })
    }

    /// Cancels the in-flight request; an unknown id is silently ignored (idempotent).
    pub fn cancel(&self, request_id: &str) {
        let token = self
            .cancels
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(request_id)
            .cloned();
        if let Some(token) = token {
            token.cancel();
        }
    }
}

/// Removes the record when the request finishes (or is dropped).
struct CancelGuard<'a> {
    state: &'a AiState,
    id: String,
    token: CancellationToken,
}

impl Drop for CancelGuard<'_> {
    fn drop(&mut self) {
        self.state
            .cancels
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&self.id);
    }
}

fn ipc(code: AiErrorCode) -> IpcError {
    make_ipc_error(code.code(), code.message())
}

/// Provider error with diagnostics: code + fixed message; `detail` is only the HTTP status and the truncated
/// provider text (the key is stripped in the `booksmith-ai` layer).
fn ipc_failure(failure: AiFailure) -> IpcError {
    let mut error = ipc(failure.code);
    error.detail = match (failure.status, failure.detail) {
        (Some(status), Some(detail)) => Some(format!("HTTP {status}: {detail}")),
        (Some(status), None) => Some(format!("HTTP {status}")),
        (None, detail) => detail,
    };
    error
}

fn store_error(_: StoreError) -> IpcError {
    make_ipc_error("internal", "The library is unavailable.")
}

/// `apprentice.enabled`: only JSON `true` is on; missing row/corrupt/other value = off.
pub fn is_enabled(conn: &Connection) -> Result<bool, IpcError> {
    Ok(setting_get(conn, SETTING_ENABLED)
        .map_err(store_error)?
        .is_some_and(|row| {
            serde_json::from_str::<serde_json::Value>(&row.value_json)
                .ok()
                .and_then(|value| value.as_bool())
                == Some(true)
        }))
}

fn load_profiles(conn: &Connection) -> Result<Vec<ProviderProfile>, IpcError> {
    match setting_get(conn, SETTING_PROVIDERS).map_err(store_error)? {
        None => Ok(Vec::new()),
        Some(row) => serde_json::from_str(&row.value_json)
            .map_err(|_| make_ipc_error("internal", "The provider settings are unreadable.")),
    }
}

fn store_profiles(conn: &Connection, profiles: &[ProviderProfile]) -> Result<(), IpcError> {
    let json = serde_json::to_string(profiles)
        .map_err(|_| make_ipc_error("internal", "The provider settings could not be saved."))?;
    setting_set(
        conn,
        SETTING_PROVIDERS,
        &json,
        &booksmith_import::utc_now_rfc3339(),
    )
    .map(|_| ())
    .map_err(store_error)
}

/// Most recently fetched model list (not a secret): names per provider id + fetch time.
#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
struct CachedModels {
    #[serde(default)]
    models: Vec<String>,
    #[serde(default)]
    fetched_at: Option<String>,
}

type ModelCache = HashMap<String, CachedModels>;

fn load_model_cache(conn: &Connection) -> ModelCache {
    setting_get(conn, SETTING_MODEL_CACHE)
        .ok()
        .flatten()
        .and_then(|row| serde_json::from_str::<ModelCache>(&row.value_json).ok())
        .unwrap_or_default()
}

fn store_model_cache(conn: &Connection, cache: &ModelCache) -> Result<(), IpcError> {
    let json = serde_json::to_string(cache)
        .map_err(|_| make_ipc_error("internal", "The model list could not be saved."))?;
    setting_set(
        conn,
        SETTING_MODEL_CACHE,
        &json,
        &booksmith_import::utc_now_rfc3339(),
    )
    .map(|_| ())
    .map_err(store_error)
}

fn find_profile(conn: &Connection, id: &str) -> Result<ProviderProfile, IpcError> {
    load_profiles(conn)?
        .into_iter()
        .find(|profile| profile.id == id)
        .ok_or_else(|| ipc(AiErrorCode::NoProvider))
}

/// Returns the key **only at the origin it is bound to**.
///
/// - If the origin matches the key is used (exception: opencode.ai → opencode.ai).
/// - If the origin changed the key is **not sent**; the record is not deleted so that it
///   can be used if the old server is returned to (profile save deletes it separately, see `provider_save_in`).
/// - An old (unbound plain) record is bound once only at the first-party `opencode.ai` origin;
///   it is never used at any other origin.
fn bound_key(
    secrets: &dyn SecretStore,
    id: &str,
    origin: &str,
) -> Result<Option<Secret>, AiErrorCode> {
    let Some(StoredSecret {
        origin: saved,
        secret,
    }) = secrets.get_entry(id)?
    else {
        return Ok(None);
    };
    match saved.as_deref() {
        Some(saved) if origins_equivalent(saved, origin) => Ok(Some(secret)),
        Some(_) => Ok(None),
        None if is_opencode_origin(origin) => {
            // One-time migration: the key stays at the same origin, the binding is written.
            secrets.set_entry(id, Some(origin), secret.expose())?;
            Ok(Some(secret))
        }
        None => Ok(None),
    }
}

/// Key status; an error if the store is unreachable (the list view counts this as "absent").
fn key_status_of(
    secrets: &dyn SecretStore,
    id: &str,
    origin: &str,
) -> Result<KeyStatus, AiErrorCode> {
    Ok(match bound_key(secrets, id, origin)? {
        Some(secret) => KeyStatus::of(secret.expose()),
        None => KeyStatus::absent(),
    })
}

fn origin_of(profile: &ProviderProfile) -> Option<String> {
    Endpoint::parse(profile)
        .ok()
        .map(|endpoint| endpoint.origin())
}

fn entry_of(secrets: &dyn SecretStore, profile: ProviderProfile) -> ProviderEntry {
    let key = origin_of(&profile)
        .and_then(|origin| key_status_of(secrets, &profile.id, &origin).ok())
        .unwrap_or_else(KeyStatus::absent);
    let network_class = network_class_of(&profile);
    ProviderEntry {
        profile,
        key,
        network_class,
        key_reset: false,
    }
}

pub fn provider_list_in(
    conn: &Connection,
    secrets: &dyn SecretStore,
) -> Result<Vec<ProviderEntry>, IpcError> {
    Ok(load_profiles(conn)?
        .into_iter()
        .map(|profile| entry_of(secrets, profile))
        .collect())
}

/// Validates the profile (format + URL policy) and inserts/updates it.
pub fn provider_save_in(
    conn: &Connection,
    secrets: &dyn SecretStore,
    profile: ProviderProfile,
) -> Result<ProviderEntry, IpcError> {
    let profile = ProviderProfile {
        label: profile.label.trim().to_owned(),
        model: profile.model.trim().to_owned(),
        base_url: profile.base_url.trim().to_owned(),
        ..profile
    };
    profile.validate().map_err(ipc)?;
    let endpoint = Endpoint::parse(&profile).map_err(ipc)?;
    let new_origin = endpoint.origin();
    let mut profiles = load_profiles(conn)?;
    // If the origin changes the saved key is DELETED. A path change on the same server
    // (opencode.ai `/zen` → `/inference`) does not change the origin; the key is kept.
    let mut key_reset = false;
    if let Some(existing) = profiles.iter().find(|p| p.id == profile.id) {
        // If the old address cannot be read, fail closed too: the key is not kept.
        let same = origin_of(existing)
            .is_some_and(|old_origin| origins_equivalent(&old_origin, &new_origin));
        if !same {
            secrets.delete(&profile.id).map_err(ipc)?;
            key_reset = true;
        }
    }
    match profiles.iter_mut().find(|p| p.id == profile.id) {
        Some(existing) => *existing = profile.clone(),
        None => {
            if profiles.len() >= MAX_PROVIDERS {
                return Err(ipc(AiErrorCode::InvalidArgument));
            }
            profiles.push(profile.clone());
        }
    }
    store_profiles(conn, &profiles)?;
    let mut entry = entry_of(secrets, profile);
    entry.key_reset = key_reset;
    Ok(entry)
}

/// Deletes the profile and its key (key first: no orphan key is left on a store error).
pub fn provider_delete_in(
    conn: &Connection,
    secrets: &dyn SecretStore,
    id: &str,
) -> Result<(), IpcError> {
    let mut profiles = load_profiles(conn)?;
    let before = profiles.len();
    profiles.retain(|p| p.id != id);
    if profiles.len() == before {
        return Err(ipc(AiErrorCode::NoProvider));
    }
    secrets.delete(id).map_err(ipc)?;
    store_profiles(conn, &profiles)
}

pub fn key_set_in(
    conn: &Connection,
    secrets: &dyn SecretStore,
    id: &str,
    key: &str,
) -> Result<KeyStatus, IpcError> {
    let profile = find_profile(conn, id)?;
    validate_key_shape(key).map_err(ipc)?;
    let origin = origin_of(&profile).ok_or_else(|| ipc(AiErrorCode::InvalidArgument))?;
    secrets.set_entry(id, Some(&origin), key).map_err(ipc)?;
    Ok(KeyStatus::of(key))
}

pub fn key_clear_in(
    conn: &Connection,
    secrets: &dyn SecretStore,
    id: &str,
) -> Result<KeyStatus, IpcError> {
    find_profile(conn, id)?;
    secrets.delete(id).map_err(ipc)?;
    Ok(KeyStatus::absent())
}

pub fn key_status_in(
    conn: &Connection,
    secrets: &dyn SecretStore,
    id: &str,
) -> Result<KeyStatus, IpcError> {
    let profile = find_profile(conn, id)?;
    let origin = origin_of(&profile).ok_or_else(|| ipc(AiErrorCode::InvalidArgument))?;
    key_status_of(secrets, id, &origin).map_err(ipc)
}

/// Common preparation for jobs that need the network. **The first step is the setting check**: if off, `ai-disabled`,
/// and nothing else (profile, key, socket) is done.
fn prepare_network(
    conn: &Connection,
    secrets: &dyn SecretStore,
    id: &str,
) -> Result<(ProviderProfile, Option<Secret>), IpcError> {
    if !is_enabled(conn)? {
        return Err(ipc(AiErrorCode::Disabled));
    }
    let profile = find_profile(conn, id)?;
    let origin = origin_of(&profile).ok_or_else(|| ipc(AiErrorCode::InvalidArgument))?;
    let key = bound_key(secrets, id, &origin).map_err(ipc)?;
    Ok((profile, key))
}

/// `ai_complete` preparation: is it on → format → **spoiler bound (DB)** → profile + key.
fn prepare_completion(
    conn: &Connection,
    secrets: &dyn SecretStore,
    request: &CompletionRequest,
) -> Result<(ProviderProfile, Option<Secret>), IpcError> {
    if !is_enabled(conn)? {
        return Err(ipc(AiErrorCode::Disabled));
    }
    request.validate().map_err(ipc)?;
    // A lookup error also falls to closed by default (`None` = no bound = no text sent).
    check_context_bound(&request.context, |book_id| {
        get_furthest_read(conn, book_id)
            .ok()
            .flatten()
            .map(|(_, ord)| ord)
    })
    .map_err(ipc)?;
    // Memory parts are bound by their own book's bound too (other books included).
    check_memory_bound(&request.memory, |book_id| {
        get_furthest_read(conn, book_id)
            .ok()
            .flatten()
            .map(|(_, ord)| ord)
    })
    .map_err(ipc)?;
    let profile = find_profile(conn, &request.provider_id)?;
    let origin = origin_of(&profile).ok_or_else(|| ipc(AiErrorCode::InvalidArgument))?;
    let key = bound_key(secrets, &request.provider_id, &origin).map_err(ipc)?;
    Ok((profile, key))
}

pub async fn ai_test_connection_core(
    db: Arc<Mutex<Connection>>,
    ai: &AiState,
    provider_id: String,
) -> Result<ConnectionTestResult, IpcError> {
    let secrets = Arc::clone(&ai.secrets);
    let (profile, key) = with_db(db, move |conn| {
        prepare_network(conn, secrets.as_ref(), &provider_id)
    })
    .await?;
    // If preparation passed the setting is on; the runtime is built only now.
    let runtime = ai.enabled_runtime().map_err(ipc)?;
    booksmith_ai::answer::test_connection(&runtime, &profile, key, &CancellationToken::new())
        .await
        .map_err(ipc_failure)
}

/// "Fetch models": `refresh=false` only reads the last fetched list (no network); `refresh=true`
/// does a **single** `GET {base}/models` and writes a successful list to the cache. While the Apprentice is off
/// `refresh=true` returns `ai-disabled` in the first step; no client is built, no key is read.
pub async fn ai_models_list_core(
    db: Arc<Mutex<Connection>>,
    ai: &AiState,
    provider_id: String,
    refresh: bool,
) -> Result<ProviderModelList, IpcError> {
    if !refresh {
        return with_db(db, move |conn| {
            find_profile(conn, &provider_id)?;
            let cached = load_model_cache(conn)
                .remove(&provider_id)
                .unwrap_or_default();
            Ok(ProviderModelList {
                models: cached.models,
                fetched_at: cached.fetched_at,
            })
        })
        .await;
    }
    let secrets = Arc::clone(&ai.secrets);
    let id = provider_id.clone();
    let (profile, key) = with_db(Arc::clone(&db), move |conn| {
        prepare_network(conn, secrets.as_ref(), &id)
    })
    .await?;
    let runtime = ai.enabled_runtime().map_err(ipc)?;
    let models =
        booksmith_ai::answer::list_models(&runtime, &profile, key, &CancellationToken::new())
            .await
            .map_err(ipc_failure)?;
    let fetched_at = booksmith_import::utc_now_rfc3339();
    let entry = CachedModels {
        models: models.clone(),
        fetched_at: Some(fetched_at.clone()),
    };
    // Even if the cache write fails the user sees the list; it refreshes on the next open.
    let cache_id = provider_id.clone();
    let _ = with_db(db, move |conn| {
        let mut cache = load_model_cache(conn);
        cache.insert(cache_id, entry);
        store_model_cache(conn, &cache)
    })
    .await;
    Ok(ProviderModelList {
        models,
        fetched_at: Some(fetched_at),
    })
}

pub async fn ai_complete_core(
    db: Arc<Mutex<Connection>>,
    ai: &AiState,
    request: CompletionRequest,
) -> Result<CompletionResult, IpcError> {
    let secrets = Arc::clone(&ai.secrets);
    let checked = request.clone();
    let (profile, key) = with_db(db, move |conn| {
        prepare_completion(conn, secrets.as_ref(), &checked)
    })
    .await?;
    let runtime = ai.enabled_runtime().map_err(ipc)?;
    let guard = ai.register(&request.request_id).map_err(ipc)?;
    booksmith_ai::answer::run_completion(&runtime, &profile, key, &request, &guard.token)
        .await
        .map_err(ipc)
}

/// `ai_memory_context`: the memory parts most relevant to the question (Notebook, highlights/notes, other books).
/// Runs locally (no network); `ai-disabled` while the Apprentice is off. The result is shown to the user and
/// the parts they approve go to `ai_complete` (what is sent = what is approved).
pub fn memory_context_in(
    conn: &Connection,
    book_id: &str,
    question: &str,
) -> Result<MemoryContext, IpcError> {
    if !is_enabled(conn)? {
        return Err(ipc(AiErrorCode::Disabled));
    }
    if book_id.is_empty() || book_id.len() > 64 || question.chars().count() > 4_000 {
        return Err(ipc(AiErrorCode::InvalidArgument));
    }
    booksmith_store::recall::memory_context(conn, book_id, question).map_err(store_error)
}

#[tauri::command]
pub async fn ai_memory_context(
    state: State<'_, AppState>,
    book_id: String,
    question: String,
) -> Result<MemoryContext, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        memory_context_in(conn, &book_id, &question)
    })
    .await
}

#[tauri::command]
pub async fn ai_provider_list(
    state: State<'_, AppState>,
    ai: State<'_, AiState>,
) -> Result<Vec<ProviderEntry>, IpcError> {
    let secrets = Arc::clone(&ai.secrets);
    with_db(Arc::clone(&state.db), move |conn| {
        provider_list_in(conn, secrets.as_ref())
    })
    .await
}

#[tauri::command]
pub async fn ai_provider_save(
    state: State<'_, AppState>,
    ai: State<'_, AiState>,
    profile: ProviderProfile,
) -> Result<ProviderEntry, IpcError> {
    let secrets = Arc::clone(&ai.secrets);
    with_db(Arc::clone(&state.db), move |conn| {
        provider_save_in(conn, secrets.as_ref(), profile)
    })
    .await
}

#[tauri::command]
pub async fn ai_provider_delete(
    state: State<'_, AppState>,
    ai: State<'_, AiState>,
    provider_id: String,
) -> Result<(), IpcError> {
    let secrets = Arc::clone(&ai.secrets);
    with_db(Arc::clone(&state.db), move |conn| {
        provider_delete_in(conn, secrets.as_ref(), &provider_id)
    })
    .await
}

#[tauri::command]
pub async fn ai_key_set(
    state: State<'_, AppState>,
    ai: State<'_, AiState>,
    provider_id: String,
    key: String,
) -> Result<KeyStatus, IpcError> {
    let secrets = Arc::clone(&ai.secrets);
    with_db(Arc::clone(&state.db), move |conn| {
        key_set_in(conn, secrets.as_ref(), &provider_id, &key)
    })
    .await
}

#[tauri::command]
pub async fn ai_key_clear(
    state: State<'_, AppState>,
    ai: State<'_, AiState>,
    provider_id: String,
) -> Result<KeyStatus, IpcError> {
    let secrets = Arc::clone(&ai.secrets);
    with_db(Arc::clone(&state.db), move |conn| {
        key_clear_in(conn, secrets.as_ref(), &provider_id)
    })
    .await
}

#[tauri::command]
pub async fn ai_key_status(
    state: State<'_, AppState>,
    ai: State<'_, AiState>,
    provider_id: String,
) -> Result<KeyStatus, IpcError> {
    let secrets = Arc::clone(&ai.secrets);
    with_db(Arc::clone(&state.db), move |conn| {
        key_status_in(conn, secrets.as_ref(), &provider_id)
    })
    .await
}

/// Turns the Apprentice on/off. `apprentice.enabled` is written only by this validated command;
/// the generic `setting_set` rejects this key.
#[tauri::command]
pub async fn ai_enabled_set(state: State<'_, AppState>, enabled: bool) -> Result<bool, IpcError> {
    with_db(Arc::clone(&state.db), move |conn| {
        setting_set(
            conn,
            SETTING_ENABLED,
            if enabled { "true" } else { "false" },
            &booksmith_import::utc_now_rfc3339(),
        )
        .map(|_| enabled)
        .map_err(store_error)
    })
    .await
}

/// "Test": called only when the user presses the button; `ai-disabled` if the Apprentice is off.
#[tauri::command]
pub async fn ai_test_connection(
    state: State<'_, AppState>,
    ai: State<'_, AiState>,
    provider_id: String,
) -> Result<ConnectionTestResult, IpcError> {
    ai_test_connection_core(Arc::clone(&state.db), &ai, provider_id).await
}

/// "Fetch models": `refresh=true` a single GET; `refresh=false` cache only (no network).
#[tauri::command]
pub async fn ai_models_list(
    state: State<'_, AppState>,
    ai: State<'_, AiState>,
    provider_id: String,
    refresh: bool,
) -> Result<ProviderModelList, IpcError> {
    ai_models_list_core(Arc::clone(&state.db), &ai, provider_id, refresh).await
}

/// Core answer generation (the chat UI is a later task): `ai-disabled` if the Apprentice is off.
#[tauri::command]
pub async fn ai_complete(
    state: State<'_, AppState>,
    ai: State<'_, AiState>,
    request: CompletionRequest,
) -> Result<CompletionResult, IpcError> {
    ai_complete_core(Arc::clone(&state.db), &ai, request).await
}

/// Cancels the in-flight request (the connection is dropped); an unknown id is ignored.
#[tauri::command]
pub async fn ai_cancel(ai: State<'_, AiState>, request_id: String) -> Result<(), IpcError> {
    ai.cancel(&request_id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use booksmith_ai::secrets::MemorySecretStore;
    use booksmith_ai::testsupport::{Reply, TestServer};
    use booksmith_core::ai::{ChatMessage, ChatRole, ContextChunk, NetworkClass, ProviderFamily};
    use std::time::{Duration, Instant};

    const KEY: &str = "sk-synthetic-IPC-0000-abcd";

    struct Fixture {
        _dir: tempfile::TempDir,
        db: Arc<Mutex<Connection>>,
        secrets: Arc<MemorySecretStore>,
        ai: AiState,
    }

    fn fixture() -> Fixture {
        let dir = tempfile::tempdir().expect("temp dir");
        let db_path = dir.path().join("BookSmith").join("booksmith.db");
        std::fs::create_dir_all(db_path.parent().expect("parent")).expect("data dir");
        let mut conn = booksmith_store::open(&db_path).expect("open");
        booksmith_store::migrate(&mut conn, None).expect("migrate");
        let secrets = Arc::new(MemorySecretStore::new());
        let ai = AiState::new(Arc::clone(&secrets) as Arc<dyn SecretStore>);
        Fixture {
            _dir: dir,
            db: Arc::new(Mutex::new(conn)),
            secrets,
            ai,
        }
    }

    fn profile(id: &str, base_url: &str) -> ProviderProfile {
        ProviderProfile {
            id: id.to_owned(),
            label: "Local model".to_owned(),
            family: ProviderFamily::OpenaiCompatible,
            base_url: base_url.to_owned(),
            model: "sample-model".to_owned(),
            timeout_secs: 30,
        }
    }

    fn set_enabled(conn: &Connection, on: bool) {
        setting_set(
            conn,
            SETTING_ENABLED,
            if on { "true" } else { "false" },
            "2026-11-11T10:00:00Z",
        )
        .expect("setting");
    }

    /// Adds a book + progress + `furthest_read` (synthetic; no personal path).
    fn seed_book(conn: &mut Connection, book_id: &str, furthest: Option<i64>) {
        booksmith_store::books::insert_book(
            conn,
            &booksmith_store::books::NewBook {
                id: book_id.to_owned(),
                file_path: format!("C:/synthetic/{book_id}.pdf"),
                path_key: format!("c:/synthetic/{book_id}.pdf"),
                file_name: format!("{book_id}.pdf"),
                format: "pdf".to_owned(),
                file_size: 1,
                quick_hash: format!("hash-{book_id}"),
                title: "Synthetic".to_owned(),
                author: None,
                sort_title: "synthetic".to_owned(),
                origin: "library".to_owned(),
                added_at: "2026-11-11T00:00:00Z".to_owned(),
                updated_at: "2026-11-11T00:00:00Z".to_owned(),
            },
        )
        .expect("book");
        booksmith_store::upsert_progress(
            conn,
            &booksmith_store::NewProgress {
                book_id: book_id.to_owned(),
                locator_json: "{}".to_owned(),
                anchored_hash: format!("hash-{book_id}"),
                percent: 0.1,
                page_label: None,
                updated_at: "2026-11-11T00:00:00Z".to_owned(),
            },
        )
        .expect("progress");
        if let Some(ord) = furthest {
            booksmith_store::memory::update_furthest_read(conn, book_id, "{}", ord)
                .expect("furthest");
        }
    }

    fn completion_request(book_id: &str, ord: i64) -> CompletionRequest {
        CompletionRequest {
            request_id: "req-1".to_owned(),
            conversation_id: "0f5c8f1e-6d0d-4b2e-9b1a-7c3f2d4e5a6b".to_owned(),
            provider_id: "local".to_owned(),
            system: None,
            messages: vec![ChatMessage {
                role: ChatRole::User,
                content: "Who hunts the whale?".to_owned(),
            }],
            context: vec![ContextChunk {
                book_id: book_id.to_owned(),
                ord,
                locator: "p. 3".to_owned(),
                text: "Captain Ahab hunts the white whale.".to_owned(),
            }],
            memory: Vec::new(),
            max_tokens: Some(64),
            temperature: None,
        }
    }

    fn json_reply(text: &str) -> Reply {
        Reply::Json {
            status: 200,
            body: serde_json::json!({
                "model": "served",
                "choices": [{"message": {"content": text}, "finish_reason": "stop"}]
            })
            .to_string(),
        }
    }

    // ------------------------------------------------------------------- profile

    #[test]
    fn profiles_round_trip_without_any_key_material() {
        let fx = fixture();
        let conn = fx.db.lock().expect("lock");
        let entry = provider_save_in(
            &conn,
            fx.secrets.as_ref(),
            profile("local", "http://127.0.0.1:11434/v1"),
        )
        .expect("save");
        assert_eq!(entry.network_class, Some(NetworkClass::Local));
        assert_eq!(entry.key, KeyStatus::absent());

        let stored = setting_get(&conn, SETTING_PROVIDERS)
            .expect("get")
            .expect("row");
        assert!(
            !stored.value_json.to_lowercase().contains("key"),
            "{}",
            stored.value_json
        );

        let list = provider_list_in(&conn, fx.secrets.as_ref()).expect("list");
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].profile.id, "local");

        // An update overwrites the same id, it does not duplicate.
        let mut changed = profile("local", "http://127.0.0.1:11434/v1");
        changed.model = "another-model".to_owned();
        provider_save_in(&conn, fx.secrets.as_ref(), changed).expect("update");
        let list = provider_list_in(&conn, fx.secrets.as_ref()).expect("list");
        assert_eq!(
            (list.len(), list[0].profile.model.as_str()),
            (1, "another-model")
        );
    }

    #[test]
    fn saving_rejects_policy_violations_and_too_many_profiles() {
        let fx = fixture();
        let conn = fx.db.lock().expect("lock");
        for (url, code) in [
            ("http://api.example.com/v1", "ai-policy-blocked"),
            ("https://u:p@api.example.com/v1", "invalid-argument"),
            ("not a url", "invalid-argument"),
            ("", "invalid-argument"),
        ] {
            let error =
                provider_save_in(&conn, fx.secrets.as_ref(), profile("p", url)).expect_err(url);
            assert_eq!(error.code, code, "{url}");
        }
        for index in 0..MAX_PROVIDERS {
            provider_save_in(
                &conn,
                fx.secrets.as_ref(),
                profile(&format!("p{index}"), "https://api.example.com/v1"),
            )
            .expect("save");
        }
        let error = provider_save_in(
            &conn,
            fx.secrets.as_ref(),
            profile("extra", "https://api.example.com/v1"),
        )
        .expect_err("limit");
        assert_eq!(error.code, "invalid-argument");
    }

    // ------------------------------------------------------------------- key

    #[test]
    fn key_lifecycle_exposes_only_presence_and_a_masked_tail() {
        let fx = fixture();
        let conn = fx.db.lock().expect("lock");
        provider_save_in(
            &conn,
            fx.secrets.as_ref(),
            profile("local", "https://api.example.com/v1"),
        )
        .expect("save");
        assert_eq!(
            key_status_in(&conn, fx.secrets.as_ref(), "local").expect("status"),
            KeyStatus::absent()
        );

        let status = key_set_in(&conn, fx.secrets.as_ref(), "local", KEY).expect("set");
        assert!(status.present);
        assert_eq!(status.masked.as_deref(), Some("••••abcd"));
        let json = serde_json::to_string(&status).expect("json");
        assert!(!json.contains("synthetic"), "{json}");
        assert_eq!(
            key_status_in(&conn, fx.secrets.as_ref(), "local").expect("status"),
            status
        );

        // The list gives the same masked status too; the key itself is in no response.
        let list = provider_list_in(&conn, fx.secrets.as_ref()).expect("list");
        let list_json = serde_json::to_string(&list).expect("json");
        assert!(!list_json.contains("synthetic") && list[0].key == status);

        assert_eq!(
            key_clear_in(&conn, fx.secrets.as_ref(), "local").expect("clear"),
            KeyStatus::absent()
        );
        assert!(fx.secrets.raw_values().is_empty());
        // The deleted profile's key goes too.
        key_set_in(&conn, fx.secrets.as_ref(), "local", KEY).expect("set again");
        provider_delete_in(&conn, fx.secrets.as_ref(), "local").expect("delete");
        assert!(
            fx.secrets.raw_values().is_empty(),
            "no orphan key after profile deletion"
        );
        assert_eq!(
            provider_delete_in(&conn, fx.secrets.as_ref(), "local")
                .expect_err("gone")
                .code,
            "ai-no-provider"
        );
    }

    #[test]
    fn invalid_keys_and_unknown_profiles_are_refused_and_never_echoed() {
        let fx = fixture();
        let conn = fx.db.lock().expect("lock");
        provider_save_in(
            &conn,
            fx.secrets.as_ref(),
            profile("local", "https://api.example.com/v1"),
        )
        .expect("save");
        for bad in ["short", "has space in key", "line\nbreak-key-1"] {
            let error = key_set_in(&conn, fx.secrets.as_ref(), "local", bad).expect_err(bad);
            assert_eq!(error.code, "invalid-argument");
            assert!(!error.message.contains(bad.trim()) || bad.len() < 6);
        }
        assert!(fx.secrets.raw_values().is_empty());
        let error = key_set_in(&conn, fx.secrets.as_ref(), "missing", KEY).expect_err("no profile");
        assert_eq!(error.code, "ai-no-provider");
        assert!(!error.message.contains("synthetic"));
    }

    #[test]
    fn key_never_reaches_the_database() {
        let fx = fixture();
        let conn = fx.db.lock().expect("lock");
        provider_save_in(
            &conn,
            fx.secrets.as_ref(),
            profile("local", "https://api.example.com/v1"),
        )
        .expect("save");
        key_set_in(&conn, fx.secrets.as_ref(), "local", KEY).expect("set");
        set_enabled(&conn, true);
        // The key string is in no text column of any table.
        let tables: Vec<String> = conn
            .prepare(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
            )
            .expect("prepare")
            .query_map([], |row| row.get(0))
            .expect("query")
            .collect::<Result<_, _>>()
            .expect("rows");
        for table in tables {
            let columns: Vec<String> = conn
                .prepare(&format!("PRAGMA table_info({table})"))
                .expect("pragma")
                .query_map([], |row| row.get::<_, String>(1))
                .expect("cols")
                .collect::<Result<_, _>>()
                .expect("rows");
            for column in columns {
                let hits: i64 = conn
                    .query_row(
                        &format!("SELECT COUNT(*) FROM \"{table}\" WHERE CAST(\"{column}\" AS TEXT) LIKE '%synthetic-IPC%'"),
                        [],
                        |row| row.get(0),
                    )
                    .unwrap_or(0);
                assert_eq!(hits, 0, "{table}.{column} contains key material");
            }
        }
    }

    // --------------------------------------------------------- off by default

    #[test]
    fn enabled_flag_defaults_to_off_and_only_json_true_turns_it_on() {
        let fx = fixture();
        let conn = fx.db.lock().expect("lock");
        assert!(!is_enabled(&conn).expect("default"));
        for (value, expected) in [
            ("false", false),
            ("true", true),
            ("1", false),
            ("\"true\"", false),
            ("null", false),
        ] {
            setting_set(&conn, SETTING_ENABLED, value, "2026-11-11T10:00:00Z").expect("set");
            assert_eq!(is_enabled(&conn).expect("read"), expected, "{value}");
        }
    }

    #[test]
    fn disabled_means_zero_network_calls_for_every_networked_command() {
        tauri::async_runtime::block_on(async {
            let server = TestServer::start(|_| json_reply("never")).await;
            let fx = fixture();
            {
                let mut conn = fx.db.lock().expect("lock");
                provider_save_in(
                    &conn,
                    fx.secrets.as_ref(),
                    profile("local", &format!("{}/v1", server.origin())),
                )
                .expect("save");
                key_set_in(&conn, fx.secrets.as_ref(), "local", KEY).expect("key");
                seed_book(&mut conn, "b1", Some(10));
                // No settings row at all (the default) and an explicit `false`: both are off.
            }
            for explicit_off in [false, true] {
                if explicit_off {
                    set_enabled(&fx.db.lock().expect("lock"), false);
                }
                let test =
                    ai_test_connection_core(Arc::clone(&fx.db), &fx.ai, "local".to_owned()).await;
                assert_eq!(test.expect_err("disabled").code, "ai-disabled");
                let complete =
                    ai_complete_core(Arc::clone(&fx.db), &fx.ai, completion_request("b1", 3)).await;
                assert_eq!(complete.expect_err("disabled").code, "ai-disabled");
                let models =
                    ai_models_list_core(Arc::clone(&fx.db), &fx.ai, "local".to_owned(), true).await;
                assert_eq!(models.expect_err("disabled").code, "ai-disabled");
            }
            assert_eq!(
                server.connections(),
                0,
                "Disabled must not open a TCP connection"
            );
            assert!(
                fx.ai.runtime.lock().expect("lock").is_none(),
                "the HTTP runtime is never even built while disabled"
            );
        });
    }

    #[test]
    fn disabled_check_comes_before_profile_key_and_validation() {
        let fx = fixture();
        let conn = fx.db.lock().expect("lock");
        // No profile, invalid request: the first error is still `ai-disabled`.
        let mut bad = completion_request("b1", 3);
        bad.context.clear();
        assert_eq!(
            prepare_completion(&conn, fx.secrets.as_ref(), &bad)
                .expect_err("off")
                .code,
            "ai-disabled"
        );
        assert_eq!(
            prepare_network(&conn, fx.secrets.as_ref(), "nope")
                .expect_err("off")
                .code,
            "ai-disabled"
        );
    }

    // ----------------------------------------------------- when on: only the selected endpoint

    #[test]
    fn test_connection_contacts_only_the_selected_endpoint_when_enabled() {
        tauri::async_runtime::block_on(async {
            let chosen = TestServer::start(|_| json_reply("ok")).await;
            let bystander = TestServer::start(|_| json_reply("ok")).await;
            let fx = fixture();
            {
                let conn = fx.db.lock().expect("lock");
                provider_save_in(
                    &conn,
                    fx.secrets.as_ref(),
                    profile("local", &format!("{}/v1", chosen.origin())),
                )
                .expect("save");
                set_enabled(&conn, true);
            }
            let result = ai_test_connection_core(Arc::clone(&fx.db), &fx.ai, "local".to_owned())
                .await
                .expect("test connection");
            assert_eq!(result.model, "served");
            assert_eq!(result.network_class, NetworkClass::Local);
            assert_eq!(chosen.connections(), 1);
            assert_eq!(bystander.connections(), 0);
            assert!(
                chosen.requests()[0]
                    .header("user-agent")
                    .is_some_and(|value| value.starts_with("BookSmith/")),
                "{:?}",
                chosen.requests()[0].header("user-agent")
            );
        });
    }

    #[test]
    fn model_list_fetches_once_caches_and_redacts_the_key_on_error() {
        tauri::async_runtime::block_on(async {
            let server = TestServer::start(|request| {
                if request.path.ends_with("/models") {
                    Reply::Json {
                        status: 200,
                        body: serde_json::json!({
                            "data": [{"id": "deepseek-v4-pro"}, {"id": "kimi-k3"}]
                        })
                        .to_string(),
                    }
                } else {
                    json_reply("ok")
                }
            })
            .await;
            let fx = fixture();
            {
                let conn = fx.db.lock().expect("lock");
                provider_save_in(
                    &conn,
                    fx.secrets.as_ref(),
                    profile("local", &format!("{}/v1", server.origin())),
                )
                .expect("save");
                key_set_in(&conn, fx.secrets.as_ref(), "local", KEY).expect("key");
                set_enabled(&conn, true);
            }
            let fetched = ai_models_list_core(Arc::clone(&fx.db), &fx.ai, "local".to_owned(), true)
                .await
                .expect("models");
            assert_eq!(fetched.models, vec!["deepseek-v4-pro", "kimi-k3"]);
            assert!(fetched.fetched_at.is_some());
            let requests = server.requests();
            assert_eq!(requests.len(), 1, "exactly one GET");
            assert_eq!(
                (requests[0].method.as_str(), requests[0].path.as_str()),
                ("GET", "/v1/models")
            );
            assert_eq!(
                requests[0].header("authorization"),
                Some(format!("Bearer {KEY}").as_str())
            );

            let cached = ai_models_list_core(Arc::clone(&fx.db), &fx.ai, "local".to_owned(), false)
                .await
                .expect("cache");
            assert_eq!(cached, fetched);
            assert_eq!(
                server.requests().len(),
                1,
                "cache read must not touch the network"
            );
        });
    }

    #[test]
    fn model_list_errors_carry_status_and_provider_text_but_never_the_key() {
        tauri::async_runtime::block_on(async {
            let server = TestServer::start(|_| Reply::Json {
                status: 404,
                body: format!(r#"{{"error":{{"message":"model not found for key {KEY}"}}}}"#),
            })
            .await;
            let fx = fixture();
            {
                let conn = fx.db.lock().expect("lock");
                provider_save_in(
                    &conn,
                    fx.secrets.as_ref(),
                    profile("local", &format!("{}/v1", server.origin())),
                )
                .expect("save");
                key_set_in(&conn, fx.secrets.as_ref(), "local", KEY).expect("key");
                set_enabled(&conn, true);
            }
            let error = ai_models_list_core(Arc::clone(&fx.db), &fx.ai, "local".to_owned(), true)
                .await
                .expect_err("must fail");
            assert_eq!(error.code, "ai-bad-request");
            let detail = error.detail.expect("detail");
            assert!(detail.starts_with("HTTP 404:"), "{detail}");
            assert!(detail.contains("model not found"), "{detail}");
            assert!(!detail.contains("sk-synthetic"), "{detail}");
            assert!(!detail.contains(KEY), "{detail}");
        });
    }

    // ------------------------------------------------------------ spoiler bound

    #[test]
    fn complete_enforces_furthest_read_from_the_database() {
        tauri::async_runtime::block_on(async {
            let server = TestServer::start(|_| json_reply("Ahab hunts the whale [1].")).await;
            let fx = fixture();
            {
                let mut conn = fx.db.lock().expect("lock");
                provider_save_in(
                    &conn,
                    fx.secrets.as_ref(),
                    profile("local", &format!("{}/v1", server.origin())),
                )
                .expect("save");
                set_enabled(&conn, true);
                seed_book(&mut conn, "b1", Some(10));
                seed_book(&mut conn, "no-progress", None);
            }
            // Within the bound (ord = furthest included): the answer comes back with citations.
            let ok = ai_complete_core(Arc::clone(&fx.db), &fx.ai, completion_request("b1", 10))
                .await
                .expect("completion");
            assert_eq!(ok.text, "Ahab hunts the whale [1].");
            assert_eq!(ok.citations[0].book_id, "b1");
            assert_eq!(server.requests().len(), 1);

            // One ord ahead, a book with no progress record, and an unknown book: all are rejected,
            // not a single byte goes to the provider.
            for (book, ord) in [("b1", 11), ("no-progress", 0), ("unknown-book", 0)] {
                let error =
                    ai_complete_core(Arc::clone(&fx.db), &fx.ai, completion_request(book, ord))
                        .await
                        .expect_err(book);
                assert_eq!(error.code, "ai-spoiler-bound", "{book}/{ord}");
            }
            assert_eq!(
                server.requests().len(),
                1,
                "no request left the machine for blocked contexts"
            );
        });
    }

    #[test]
    fn complete_rejects_sourceless_requests_before_any_network() {
        tauri::async_runtime::block_on(async {
            let server = TestServer::start(|_| json_reply("x")).await;
            let fx = fixture();
            {
                let conn = fx.db.lock().expect("lock");
                provider_save_in(
                    &conn,
                    fx.secrets.as_ref(),
                    profile("local", &format!("{}/v1", server.origin())),
                )
                .expect("save");
                set_enabled(&conn, true);
            }
            let mut empty = completion_request("b1", 0);
            empty.context.clear();
            let error = ai_complete_core(Arc::clone(&fx.db), &fx.ai, empty)
                .await
                .expect_err("no context");
            assert_eq!(error.code, "invalid-argument");
            assert_eq!(server.connections(), 0);
        });
    }

    fn memory_chunk(book_id: &str, ord: i64) -> booksmith_core::ai::MemoryChunk {
        booksmith_core::ai::MemoryChunk {
            kind: booksmith_core::ai::SourceKind::OtherBook,
            book_id: book_id.to_owned(),
            ord,
            locator: (ord + 1).to_string(),
            label: "Other title".to_owned(),
            ref_id: Some("ann-1".to_owned()),
            text: "A short remembered line.".to_owned(),
        }
    }

    #[test]
    fn memory_chunks_from_other_books_obey_their_own_furthest_read() {
        tauri::async_runtime::block_on(async {
            let server = TestServer::start(|_| {
                json_reply(
                    "<memory>You marked this before [2].</memory>
<ask>Still agree?</ask>",
                )
            })
            .await;
            let fx = fixture();
            {
                let mut conn = fx.db.lock().expect("lock");
                provider_save_in(
                    &conn,
                    fx.secrets.as_ref(),
                    profile("local", &format!("{}/v1", server.origin())),
                )
                .expect("save");
                set_enabled(&conn, true);
                seed_book(&mut conn, "b1", Some(10));
                seed_book(&mut conn, "b2", Some(4));
                seed_book(&mut conn, "unread", None);
            }
            let mut ok = completion_request("b1", 10);
            ok.memory = vec![memory_chunk("b2", 4)];
            let done = ai_complete_core(Arc::clone(&fx.db), &fx.ai, ok)
                .await
                .expect("completion");
            assert_eq!(done.citations[0].label.as_deref(), Some("Other title"));
            assert_eq!(server.requests().len(), 1);

            for (book, ord) in [("b2", 5), ("unread", 0), ("ghost", 0)] {
                let mut bad = completion_request("b1", 10);
                bad.memory = vec![memory_chunk(book, ord)];
                let error = ai_complete_core(Arc::clone(&fx.db), &fx.ai, bad)
                    .await
                    .expect_err(book);
                assert_eq!(error.code, "ai-spoiler-bound", "{book}/{ord}");
            }
            assert_eq!(server.requests().len(), 1, "blocked memory sent nothing");
        });
    }

    #[test]
    fn memory_context_is_local_gated_by_the_toggle_and_bounded() {
        let fx = fixture();
        let mut conn = fx.db.lock().expect("lock");
        let disabled = memory_context_in(&conn, "b1", "anything").expect_err("disabled");
        assert_eq!(disabled.code, "ai-disabled");
        set_enabled(&conn, true);
        seed_book(&mut conn, "b1", Some(5));
        seed_book(&mut conn, "b2", Some(2));
        for (id, book, page) in [("h-near", "b2", 2), ("h-far", "b2", 9)] {
            booksmith_store::insert_annotation(
                &mut conn,
                &booksmith_store::NewAnnotation {
                    id: id.to_owned(),
                    book_id: book.to_owned(),
                    kind: "highlight".to_owned(),
                    locator_json: format!("{{\"v\":1,\"type\":\"pdf\",\"page\":{page}}}"),
                    anchored_hash: "h".to_owned(),
                    quote: Some("revenge is a dish best served cold".to_owned()),
                    note: None,
                    color: None,
                    style: None,
                    created_at: "2026-11-11T00:00:00Z".to_owned(),
                    updated_at: "2026-11-11T00:00:00Z".to_owned(),
                },
            )
            .expect("annotation");
        }
        let context = memory_context_in(&conn, "b1", "what about revenge").expect("context");
        assert_eq!(
            context.other_book_parts, 1,
            "only the highlight within its own bound"
        );
        assert_eq!(context.chunks[0].ref_id.as_deref(), Some("h-near"));
        assert_eq!(
            memory_context_in(&conn, "", "x")
                .expect_err("empty id")
                .code,
            "invalid-argument"
        );
    }

    // ---------------------------------------------------------------- error/cancel

    #[test]
    fn provider_errors_surface_as_codes_without_bodies_or_keys() {
        tauri::async_runtime::block_on(async {
            let server = TestServer::start(|_| Reply::Json {
                status: 401,
                body: format!("{{\"error\":\"bad key {KEY}\"}}"),
            })
            .await;
            let fx = fixture();
            {
                let mut conn = fx.db.lock().expect("lock");
                provider_save_in(
                    &conn,
                    fx.secrets.as_ref(),
                    profile("local", &format!("{}/v1", server.origin())),
                )
                .expect("save");
                key_set_in(&conn, fx.secrets.as_ref(), "local", KEY).expect("key");
                set_enabled(&conn, true);
                seed_book(&mut conn, "b1", Some(5));
            }
            let error = ai_complete_core(Arc::clone(&fx.db), &fx.ai, completion_request("b1", 1))
                .await
                .expect_err("401");
            assert_eq!(error.code, "ai-auth");
            let printed = format!("{error:?} {error}");
            assert!(
                !printed.contains("synthetic") && !printed.contains("127.0.0.1"),
                "{printed}"
            );
            // The key went to the provider only in the Authorization header.
            let sent = &server.requests()[0];
            assert_eq!(
                sent.header("authorization"),
                Some(format!("Bearer {KEY}").as_str())
            );
            assert!(!sent.body_text().contains("synthetic"));
        });
    }

    #[test]
    fn ai_cancel_stops_an_in_flight_request_quickly() {
        tauri::async_runtime::block_on(async {
            let server = TestServer::start(|_| Reply::Hang).await;
            let fx = Arc::new(fixture());
            {
                let mut conn = fx.db.lock().expect("lock");
                provider_save_in(
                    &conn,
                    fx.secrets.as_ref(),
                    profile("local", &format!("{}/v1", server.origin())),
                )
                .expect("save");
                set_enabled(&conn, true);
                seed_book(&mut conn, "b1", Some(5));
            }
            let canceller = Arc::clone(&fx);
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(200));
                canceller.ai.cancel("req-1");
            });
            let started = Instant::now();
            let error = ai_complete_core(Arc::clone(&fx.db), &fx.ai, completion_request("b1", 1))
                .await
                .expect_err("cancelled");
            assert_eq!(error.code, "ai-cancelled");
            assert!(
                started.elapsed() < Duration::from_secs(2),
                "{:?}",
                started.elapsed()
            );
            assert_eq!(fx.ai.in_flight(), 0, "the cancel registry is cleaned up");
            // An unknown id is silently ignored.
            fx.ai.cancel("unknown");
        });
    }

    #[test]
    fn duplicate_request_ids_are_refused_while_one_is_in_flight() {
        let fx = fixture();
        let first = fx.ai.register("same").expect("first");
        assert_eq!(
            fx.ai.register("same").err(),
            Some(AiErrorCode::InvalidArgument)
        );
        drop(first);
        assert!(
            fx.ai.register("same").is_ok(),
            "id is free again after the request ends"
        );
    }

    #[test]
    fn changing_provider_base_url_requires_the_key_again() {
        let fx = fixture();
        let conn = fx.db.lock().expect("lock");
        provider_save_in(
            &conn,
            fx.secrets.as_ref(),
            profile("local", "https://api.example.com/v1"),
        )
        .expect("save");
        key_set_in(&conn, fx.secrets.as_ref(), "local", KEY).expect("key");
        assert_eq!(fx.secrets.raw_values().len(), 1);

        // The origin changed: the key is deleted, not sent to the new endpoint.
        let entry = provider_save_in(
            &conn,
            fx.secrets.as_ref(),
            profile("local", "https://attacker.example/v1"),
        )
        .expect("save");
        assert!(entry.key_reset, "the UI must say the key was reset");
        assert!(!entry.key.present);
        assert!(
            fx.secrets.raw_values().is_empty(),
            "the credential is deleted, not merely hidden"
        );

        set_enabled(&conn, true);
        let (_, key) = prepare_network(&conn, fx.secrets.as_ref(), "local").expect("prepared");
        assert!(key.is_none(), "an old key must never reach the new origin");
    }

    #[test]
    fn the_opencode_zen_to_inference_path_change_keeps_the_key() {
        let fx = fixture();
        let conn = fx.db.lock().expect("lock");
        provider_save_in(
            &conn,
            fx.secrets.as_ref(),
            profile("go", "https://opencode.ai/zen/go/v1"),
        )
        .expect("save");
        key_set_in(&conn, fx.secrets.as_ref(), "go", KEY).expect("key");

        let entry = provider_save_in(
            &conn,
            fx.secrets.as_ref(),
            profile("go", "https://opencode.ai/inference/go/v1"),
        )
        .expect("save");
        assert!(
            !entry.key_reset,
            "same origin: /zen → /inference keeps the key"
        );
        assert!(entry.key.present);
        set_enabled(&conn, true);
        let (_, key) = prepare_network(&conn, fx.secrets.as_ref(), "go").expect("prepared");
        assert_eq!(
            key.expect("key kept").expose(),
            KEY,
            "the explicit opencode.ai origin exception applies"
        );
    }

    #[test]
    fn a_legacy_unbound_key_is_only_migrated_for_the_first_party_opencode_origin() {
        let fx = fixture();
        let conn = fx.db.lock().expect("lock");
        // A plain record left over from an older version: no origin binding.
        provider_save_in(
            &conn,
            fx.secrets.as_ref(),
            profile("local", "https://api.example.com/v1"),
        )
        .expect("save");
        fx.secrets.set("local", KEY).expect("legacy key");
        set_enabled(&conn, true);
        let (_, key) = prepare_network(&conn, fx.secrets.as_ref(), "local").expect("prepared");
        assert!(
            key.is_none(),
            "an unbound legacy key must not be sent to an arbitrary origin"
        );

        // First-party OpenCode: the old plain record is bound once and used.
        provider_save_in(
            &conn,
            fx.secrets.as_ref(),
            profile("go", "https://opencode.ai/zen/go/v1"),
        )
        .expect("save");
        fx.secrets.set("go", KEY).expect("legacy key");
        let (_, key) = prepare_network(&conn, fx.secrets.as_ref(), "go").expect("prepared");
        assert_eq!(key.expect("migrated").expose(), KEY);
        let entry = fx.secrets.get_entry("go").expect("get").expect("present");
        assert_eq!(
            entry.origin.as_deref(),
            Some("https://opencode.ai"),
            "the legacy key is rebound explicitly"
        );
    }

    #[test]
    fn the_generic_setting_command_cannot_enable_the_apprentice() {
        let fx = fixture();
        let conn = fx.db.lock().expect("lock");
        for key in [
            "apprentice.enabled",
            "apprentice.providers",
            "apprentice.models",
        ] {
            let error = crate::settings::setting_set_in(&conn, key, "true").expect_err(key);
            assert_eq!(error.code, "forbidden", "{key}");
            assert_eq!(
                crate::settings::setting_delete_in(&conn, key)
                    .expect_err(key)
                    .code,
                "forbidden",
                "{key}"
            );
        }
        assert!(!is_enabled(&conn).expect("still off"));
    }

    #[test]
    fn switching_opencode_go_family_preserves_the_origin_bound_key() {
        let fx = fixture();
        let conn = fx.db.lock().expect("lock");
        set_enabled(&conn, true);
        let openai = profile("go", "https://opencode.ai/inference/go/v1");
        provider_save_in(&conn, fx.secrets.as_ref(), openai.clone()).expect("save openai");
        key_set_in(&conn, fx.secrets.as_ref(), "go", KEY).expect("set key");

        let anthropic = ProviderProfile {
            family: ProviderFamily::Anthropic,
            model: "minimax-m2.5".to_owned(),
            ..openai
        };
        let updated =
            provider_save_in(&conn, fx.secrets.as_ref(), anthropic).expect("save anthropic");
        assert!(
            !updated.key_reset,
            "same origin must not reset the key when switching API family"
        );
        assert!(updated.key.present);
        let (_, key) = prepare_network(&conn, fx.secrets.as_ref(), "go").expect("prepared");
        assert_eq!(key.expect("bound key").expose(), KEY);
    }

    #[test]
    fn endpoint_policy_module_is_reachable_from_the_shell() {
        // The shell knows the policy only via `booksmith-ai`; it has no HTTP client dependency.
        assert!(Endpoint::parse(&profile("p", "https://api.example.com/v1")).is_ok());
    }
}
