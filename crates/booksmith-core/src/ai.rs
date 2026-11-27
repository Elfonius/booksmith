//! Pure types and rules for the Apprentice provider layer (backend).
//!
//! There is no network, key store or file here: payload types (single source for TS,
//! ADR-011), error codes and validation rules live here. The HTTP client,
//! provider adapters and Credential Manager live in the `booksmith-ai` crate
//! (the single network gate).
//!
//! Invariants:
//! - **The API key appears in no payload type.** The front end sees only
//!   [`KeyStatus`] (present/absent + masked last four characters).
//! - **Error codes are fixed and textless** ([`AiErrorCode`]): the provider's raw
//!   body or the key cannot enter an error message.
//! - **Spoiler bound** ([`check_context_bound`]): book text entering a request
//!   cannot exceed the book's `furthest_read` value (`ord`); if there is no progress record, no book
//!   text is sent at all (closed by default).
//! - **Sources required** ([`Citation`], [`quote_in_text`]): an answer is not
//!   shown without sources; every quote carries book + position.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::fold::fold;

/// Master switch (`settings.value_json` = `true`/`false`). Default **off**:
/// if the row is missing or the value is not `true` the Apprentice is off and no network call is made.
pub const SETTING_ENABLED: &str = "apprentice.enabled";
/// Keyless provider profiles (`settings.value_json` = array of [`ProviderProfile`]).
pub const SETTING_PROVIDERS: &str = "apprentice.providers";
/// Most recently fetched model lists (`settings.value_json` = provider id → model cache).
/// **Not a secret**; written only by the user's "Fetch models" action.
pub const SETTING_MODEL_CACHE: &str = "apprentice.models";

/// Maximum number of saved profiles.
pub const MAX_PROVIDERS: usize = 8;
/// Maximum context parts in one request.
pub const MAX_CONTEXT_CHUNKS: usize = 24;
/// Maximum characters in a single context part.
pub const MAX_CHUNK_CHARS: usize = 8_000;
/// Maximum total characters across all context parts.
pub const MAX_CONTEXT_CHARS: usize = 60_000;
/// Maximum parts coming from memory (Notebook pages, highlights/notes, other books).
pub const MAX_MEMORY_CHUNKS: usize = 16;
/// Maximum characters in a single memory part (short preview; not book text).
pub const MAX_MEMORY_CHUNK_CHARS: usize = 600;
/// Maximum conversation messages in a request.
pub const MAX_MESSAGES: usize = 40;
/// Maximum characters in a single message.
pub const MAX_MESSAGE_CHARS: usize = 16_000;
/// Maximum characters in the system instruction.
pub const MAX_SYSTEM_CHARS: usize = 4_000;
/// Minimum/maximum byte length of an API key (below the Credential Manager blob limit).
pub const MIN_KEY_BYTES: usize = 8;
pub const MAX_KEY_BYTES: usize = 512;
/// Maximum token request in one response (upper bound; the provider also applies its own limit).
pub const MAX_OUTPUT_TOKENS: u32 = 8_192;

/// Error classes that can be shown to the user.
///
/// Fieldless: cannot carry a status code, raw body, URL or key. Over IPC the
/// `code()` string is returned; the text is translated in TS (`src/ipc/errorKey.ts`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, thiserror::Error)]
#[error("{}", self.code())]
pub enum AiErrorCode {
    /// `apprentice.enabled` is off: no network call is made.
    Disabled,
    /// No profile, or not registered.
    NoProvider,
    /// No key saved for the cloud provider.
    NoKey,
    /// Could not connect (DNS, refusal, TLS, no network).
    Network,
    /// 401/403: key invalid or unauthorized.
    Auth,
    /// 402: balance/quota exhausted.
    Quota,
    /// 429: rate limit.
    RateLimit,
    /// 5xx/529: provider error or overload.
    Server,
    /// Connection, first-byte or stream idle time exceeded.
    Timeout,
    /// The response is not in the expected format or exceeded the limit.
    InvalidResponse,
    /// The provider filtered the content (safety filter).
    Filtered,
    /// 400/404/422: model name or endpoint/request invalid.
    BadRequest,
    /// The user cancelled.
    Cancelled,
    /// Windows Credential Manager could not be reached or written.
    KeyStore,
    /// The network gate refused (non-HTTPS remote endpoint, redirect, host outside the allowlist).
    PolicyBlocked,
    /// The context part exceeds the `furthest_read` bound or there is no progress record.
    SpoilerBound,
    /// Request format/limit invalid (Rust validation).
    InvalidArgument,
}

impl AiErrorCode {
    /// The IPC `IpcError.code` string (stable).
    pub const fn code(self) -> &'static str {
        match self {
            Self::Disabled => "ai-disabled",
            Self::NoProvider => "ai-no-provider",
            Self::NoKey => "ai-no-key",
            Self::Network => "ai-network",
            Self::Auth => "ai-auth",
            Self::Quota => "ai-quota",
            Self::RateLimit => "ai-rate-limit",
            Self::Server => "ai-server",
            Self::Timeout => "ai-timeout",
            Self::InvalidResponse => "ai-invalid-response",
            Self::Filtered => "ai-filtered",
            Self::BadRequest => "ai-bad-request",
            Self::Cancelled => "ai-cancelled",
            Self::KeyStore => "ai-key-store",
            Self::PolicyBlocked => "ai-policy-blocked",
            Self::SpoilerBound => "ai-spoiler-bound",
            Self::InvalidArgument => "invalid-argument",
        }
    }

    /// Fixed, leak-free English message for each code (`IpcError.message`).
    pub const fn message(self) -> &'static str {
        match self {
            Self::Disabled => "The Apprentice is turned off.",
            Self::NoProvider => "The provider is not set up.",
            Self::NoKey => "No API key is saved for this provider.",
            Self::Network => "The provider could not be reached.",
            Self::Auth => "The provider rejected the API key.",
            Self::Quota => "The provider reports that the quota is used up.",
            Self::RateLimit => "The provider is rate limiting requests.",
            Self::Server => "The provider reported an error.",
            Self::Timeout => "The provider did not answer in time.",
            Self::InvalidResponse => "The provider sent an unexpected answer.",
            Self::Filtered => "The provider filtered the answer.",
            Self::BadRequest => "The provider rejected the request (check the model and address).",
            Self::Cancelled => "The request was cancelled.",
            Self::KeyStore => "The credential store is not available.",
            Self::PolicyBlocked => "The network gate blocked this request.",
            Self::SpoilerBound => "The context goes beyond what has been read.",
            Self::InvalidArgument => "The request is not valid.",
        }
    }

    /// All codes (for tests and i18n mapping).
    pub const ALL: [Self; 17] = [
        Self::Disabled,
        Self::NoProvider,
        Self::NoKey,
        Self::Network,
        Self::Auth,
        Self::Quota,
        Self::RateLimit,
        Self::Server,
        Self::Timeout,
        Self::InvalidResponse,
        Self::Filtered,
        Self::BadRequest,
        Self::Cancelled,
        Self::KeyStore,
        Self::PolicyBlocked,
        Self::SpoilerBound,
        Self::InvalidArgument,
    ];
}

/// Provider protocol family. The OpenAI-compatible family is also used for Ollama `/v1`, OpenRouter, DeepSeek,
/// the Gemini compatibility endpoint, etc. (base URL + model are configurable).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub enum ProviderFamily {
    OpenaiCompatible,
    Anthropic,
    Gemini,
}

impl ProviderFamily {
    /// Default used when the base URL is empty; the OpenAI-compatible family has no default
    /// (the endpoint is the user's choice).
    pub const fn default_base_url(self) -> Option<&'static str> {
        match self {
            Self::OpenaiCompatible => None,
            Self::Anthropic => Some("https://api.anthropic.com"),
            Self::Gemini => Some("https://generativelanguage.googleapis.com"),
        }
    }
}

/// Locality class of the endpoint (badge: Local / On your network / Cloud).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub enum NetworkClass {
    /// Loopback (`localhost`, `127.0.0.0/8`, `::1`).
    Local,
    /// Private network address (RFC 1918, link-local, ULA).
    Lan,
    /// Everything else.
    Cloud,
}

/// Keyless provider setting (stored in SQLite `settings`). **Holds no credentials**:
/// the key is in Credential Manager and never appears in payload types.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct ProviderProfile {
    /// Persistent id: lowercase letters, digits, `-`, `_`; at most 40 characters.
    pub id: String,
    /// Name shown to the user.
    pub label: String,
    pub family: ProviderFamily,
    /// Base URL; if empty, the family's default. HTTPS; HTTP only for loopback/private network.
    pub base_url: String,
    /// Model name (user input, no typed presets).
    pub model: String,
    /// First-byte timeout in seconds (5..=300).
    pub timeout_secs: u32,
}

impl ProviderProfile {
    /// Format validation (the URL policy lives in `booksmith-ai::policy`).
    pub fn validate(&self) -> Result<(), AiErrorCode> {
        let id_ok = !self.id.is_empty()
            && self.id.len() <= 40
            && self
                .id
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_'));
        let label_ok = !self.label.trim().is_empty()
            && self.label.chars().count() <= 60
            && !self.label.chars().any(char::is_control);
        let model_ok = !self.model.trim().is_empty()
            && self.model.len() <= 200
            && self.model.bytes().all(|b| b.is_ascii_graphic());
        let base_ok = self.base_url.len() <= 300 && !self.base_url.chars().any(char::is_control);
        let timeout_ok = (5..=300).contains(&self.timeout_secs);
        if id_ok && label_ok && model_ok && base_ok && timeout_ok {
            Ok(())
        } else {
            Err(AiErrorCode::InvalidArgument)
        }
    }
}

/// Key status: the **only** key information the front end sees.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct KeyStatus {
    pub present: bool,
    /// `••••` + the last four characters (if the key is 12+ characters); for a short key just `••••`.
    pub masked: Option<String>,
}

impl KeyStatus {
    pub const fn absent() -> Self {
        Self {
            present: false,
            masked: None,
        }
    }

    /// Produces a masked status from the key (the key itself is not carried).
    pub fn of(key: &str) -> Self {
        Self {
            present: true,
            masked: Some(mask_key(key)),
        }
    }
}

/// `••••` + the last four characters; for keys shorter than 12 characters no digits are shown.
pub fn mask_key(key: &str) -> String {
    let count = key.chars().count();
    if count >= 12 {
        let tail: String = key.chars().skip(count - 4).collect();
        format!("••••{tail}")
    } else {
        "••••".to_owned()
    }
}

/// Key format: 8..=512 bytes, printable ASCII only (no spaces/line breaks;
/// safe as an HTTP header value).
pub fn validate_key_shape(key: &str) -> Result<(), AiErrorCode> {
    if (MIN_KEY_BYTES..=MAX_KEY_BYTES).contains(&key.len())
        && key.bytes().all(|b| b.is_ascii_graphic())
    {
        Ok(())
    } else {
        Err(AiErrorCode::InvalidArgument)
    }
}

/// An `ai_provider_list` row: setting + key status + locality class.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct ProviderEntry {
    pub profile: ProviderProfile,
    pub key: KeyStatus,
    /// `None` if the base URL is invalid (cannot be saved, but the old record stays visible).
    pub network_class: Option<NetworkClass>,
    /// The saved key was deleted because the address's origin changed. The UI
    /// says "re-enter the key"; the key is never sent to the new origin.
    #[serde(default)]
    pub key_reset: bool,
}

/// Role of a conversation message (the system instruction is a separate field).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub enum ChatRole {
    User,
    Assistant,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct ChatMessage {
    pub role: ChatRole,
    pub content: String,
}

/// A numbered context part from the book. `ord` is the **0-based** position within the book
/// (the same axis as `reading_progress.furthest_ord`).
/// The axis depends on format: `pdf`/`comic`/`text` → page index (`page - 1`),
/// `epub` → spine (chapter) index (`spine - 1`). It is produced in one place:
/// [`crate::locator::furthest_ord_from_locator`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct ContextChunk {
    pub book_id: String,
    #[ts(type = "number")]
    pub ord: i64,
    /// Position shown to the user (e.g. `p. 42`); the source chip carries it.
    pub locator: String,
    pub text: String,
}

/// The `ai_complete` request. There is no key; Rust resolves it by provider id.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct CompletionRequest {
    /// Id chosen by the front end for cancellation (`ai_cancel`).
    pub request_id: String,
    /// Stable per conversation, random UUIDv4. Does not change during the same chat; carries no book title,
    /// user, path or machine information. For OpenCode Go it goes into the `x-opencode-session`
    /// header.
    pub conversation_id: String,
    pub provider_id: String,
    pub system: Option<String>,
    pub messages: Vec<ChatMessage>,
    /// Book text parts; each must be below `furthest_read`. `context` and `memory`
    /// together must contain at least one part (no sourceless request).
    pub context: Vec<ContextChunk>,
    /// Memory parts (Notebook, highlights/notes, other books); the user approves them in the preview.
    #[serde(default)]
    pub memory: Vec<MemoryChunk>,
    pub max_tokens: Option<u32>,
    pub temperature: Option<f32>,
}

/// A verified source attached to the answer: the resolution of the model's `[n]` marker.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct Citation {
    /// Part number in the prompt (1-based, `[n]`).
    pub marker: u32,
    pub book_id: String,
    #[ts(type = "number")]
    pub ord: i64,
    pub locator: String,
    /// Verified verbatim quote (`[n: "…"]`); `None` if there is none.
    pub quote: Option<String>,
    /// Kind of source: book text or memory (Notebook/highlight/other book).
    pub source: SourceKind,
    /// Display name of the memory source (the other book's title, the Notebook page's title);
    /// `None` for book text (the panel already knows the open book).
    pub label: Option<String>,
    /// Id of the memory source (Notebook page id or note id); `None` if there is none.
    pub ref_id: Option<String>,
}

/// Source kind of a context part/attribution.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub enum SourceKind {
    /// The text of the book being read (`context`).
    BookText,
    /// A Notebook page row (of this book or bookless).
    Notebook,
    /// The user's highlight/note in this book.
    Highlight,
    /// A short matching part from another book (highlight/note/Notebook row).
    OtherBook,
}

/// Memory part: a short, labeled source separate from `context`. It is not book text;
/// numbering continues after `context` (`[n]`). The spoiler bound applies to its own `book_id`
/// ([`check_memory_bound`]).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct MemoryChunk {
    pub kind: SourceKind,
    pub book_id: String,
    #[ts(type = "number")]
    pub ord: i64,
    /// Position shown to the user (e.g. `p. 42`).
    pub locator: String,
    /// The other book's title or the Notebook page's title (shown on the chip).
    pub label: String,
    /// Notebook page id or note id.
    pub ref_id: Option<String>,
    pub text: String,
}

impl MemoryChunk {
    pub fn validate(&self) -> Result<(), AiErrorCode> {
        let ok = self.kind != SourceKind::BookText
            && !self.book_id.is_empty()
            && self.book_id.len() <= 64
            && self.ord >= 0
            && !self.locator.is_empty()
            && chars_within(&self.locator, 200)
            && chars_within(&self.label, 200)
            && self.ref_id.as_deref().is_none_or(|r| r.len() <= 80)
            && !self.text.trim().is_empty()
            && chars_within(&self.text, MAX_MEMORY_CHUNK_CHARS);
        if ok {
            Ok(())
        } else {
            Err(AiErrorCode::InvalidArgument)
        }
    }
}

/// Spoiler bound for memory parts: each part cannot exceed its own book's `furthest_read`;
/// no part is sent from a book with no progress record.
pub fn check_memory_bound<F>(chunks: &[MemoryChunk], furthest_of: F) -> Result<(), AiErrorCode>
where
    F: Fn(&str) -> Option<i64>,
{
    for chunk in chunks {
        match furthest_of(&chunk.book_id) {
            Some(furthest) if chunk.ord >= 0 && chunk.ord <= furthest => {}
            _ => return Err(AiErrorCode::SpoilerBound),
        }
    }
    Ok(())
}

/// Kind of answer section. The model's label is checked against the source in the verifier.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub enum AnswerKind {
    /// A claim from the text being read (`[n]` required, verified against the book text source).
    Text,
    /// A claim from the user's own Notebook/highlight/note or other-book memory.
    Memory,
    /// The model's commentary/opinion/counterargument.
    Comment,
    /// General knowledge outside the text (author, era, theme, other works); contains no plot.
    Background,
    /// A question to the user.
    Question,
}

/// A piece of the answer: consecutive sentences of the same kind and the same verification state.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct AnswerSegment {
    pub kind: AnswerKind,
    /// Clean text; `[n]` markers are kept, invalid markers are dropped.
    pub text: String,
    /// Whether source verification passed for `Text`/`Memory`; `true` for commentary/general knowledge/questions.
    pub verified: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct TokenUsage {
    pub input_tokens: Option<u32>,
    pub output_tokens: Option<u32>,
}

/// The reason when `not_found == true`: the model said `NOT_FOUND` or returned an empty response
/// (e.g. reasoning tokens used up the output budget). `Unverified` is reserved
/// for old records; it is not produced because chat mode does not drop sentences.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub enum NotFoundReason {
    Model,
    Unverified,
    Empty,
}

/// The Apprentice's answer (chat mode). No sentence is silently deleted: a text claim
/// that cannot be verified stays visible with `verified == false`; commentary/general knowledge/questions are not dropped.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct CompletionResult {
    /// Plain concatenated text (with `[n]` markers); for chat history and accessibility.
    pub text: String,
    /// Sections separated by kind (the UI shows them with labels).
    pub segments: Vec<AnswerSegment>,
    pub citations: Vec<Citation>,
    /// Number of text claims marked "could not be verified" because their source could not be verified (local counter).
    pub unverified_sentences: u32,
    /// The model found no answer in the text being read (`NOT_FOUND`) or the answer is empty: the UI
    /// shows the "I couldn't find this in the text you're reading" note; if there are sections the chat continues.
    pub not_found: bool,
    /// The reason if `not_found == true`; `None` if there is a verified answer.
    #[serde(default)]
    pub not_found_reason: Option<NotFoundReason>,
    pub model: String,
    pub usage: Option<TokenUsage>,
}

/// Result of `ai_test_connection` (on error an `IpcError` is returned).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct ConnectionTestResult {
    pub model: String,
    pub latency_ms: u32,
    pub network_class: NetworkClass,
}

/// Result of "Fetch models": the last fetched list (from cache or fresh) and the fetch time.
/// If `fetched_at` is missing no list was ever fetched; if `models` is empty the UI falls back to free text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../../src/ipc/generated/")]
pub struct ProviderModelList {
    pub models: Vec<String>,
    pub fetched_at: Option<String>,
}

fn chars_within(text: &str, max: usize) -> bool {
    text.chars().count() <= max
}

/// Canonical UUIDv4 (lower/upper-case hex, 8-4-4-4-12): the conversation id format. The browser's
/// `crypto.randomUUID()` and Rust's `Uuid::new_v4()` produce this format; it contains no personal data.
pub fn is_conversation_id(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.len() != 36 {
        return false;
    }
    for (index, byte) in bytes.iter().enumerate() {
        match index {
            8 | 13 | 18 | 23 => {
                if *byte != b'-' {
                    return false;
                }
            }
            _ => {
                if !byte.is_ascii_hexdigit() {
                    return false;
                }
            }
        }
    }
    bytes[14] == b'4' && matches!(bytes[19], b'8' | b'9' | b'a' | b'b' | b'A' | b'B')
}

impl ContextChunk {
    /// Format and size limits; the spoiler bound lives in [`check_context_bound`].
    pub fn validate(&self) -> Result<(), AiErrorCode> {
        let ok = !self.book_id.is_empty()
            && self.book_id.len() <= 64
            && self.ord >= 0
            && !self.locator.is_empty()
            && chars_within(&self.locator, 200)
            && !self.text.trim().is_empty()
            && chars_within(&self.text, MAX_CHUNK_CHARS);
        if ok {
            Ok(())
        } else {
            Err(AiErrorCode::InvalidArgument)
        }
    }
}

impl CompletionRequest {
    /// Format/limit validation. Requires at least one context part and one user message;
    /// the conversation ends with `user` (the model produces the next answer).
    pub fn validate(&self) -> Result<(), AiErrorCode> {
        let id_ok = !self.request_id.is_empty()
            && self.request_id.len() <= 80
            && self
                .request_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'));
        let conversation_ok = is_conversation_id(&self.conversation_id);
        let system_ok = self
            .system
            .as_deref()
            .is_none_or(|s| chars_within(s, MAX_SYSTEM_CHARS));
        let messages_ok = !self.messages.is_empty()
            && self.messages.len() <= MAX_MESSAGES
            && self.messages.iter().all(|m| {
                !m.content.trim().is_empty() && chars_within(&m.content, MAX_MESSAGE_CHARS)
            })
            && self
                .messages
                .last()
                .is_some_and(|m| m.role == ChatRole::User);
        let context_ok = (!self.context.is_empty() || !self.memory.is_empty())
            && self.context.len() <= MAX_CONTEXT_CHUNKS
            && self.memory.len() <= MAX_MEMORY_CHUNKS
            && self
                .context
                .iter()
                .map(|c| c.text.chars().count())
                .chain(self.memory.iter().map(|c| c.text.chars().count()))
                .sum::<usize>()
                <= MAX_CONTEXT_CHARS;
        let tokens_ok = self
            .max_tokens
            .is_none_or(|t| (1..=MAX_OUTPUT_TOKENS).contains(&t));
        let temp_ok = self
            .temperature
            .is_none_or(|t| t.is_finite() && (0.0..=2.0).contains(&t));
        if !(id_ok
            && conversation_ok
            && system_ok
            && messages_ok
            && context_ok
            && tokens_ok
            && temp_ok)
        {
            return Err(AiErrorCode::InvalidArgument);
        }
        self.context.iter().try_for_each(ContextChunk::validate)?;
        self.memory.iter().try_for_each(MemoryChunk::validate)
    }
}

/// **Spoiler bound:** each part's `ord` cannot exceed its book's `furthest_read`.
/// `furthest_of(book_id)` gives the book's recorded `furthest_ord`;
/// if there is no record (`None`) that book's text is **never** sent (closed by default).
/// A single violation rejects the whole request: no partial send.
pub fn check_context_bound<F>(chunks: &[ContextChunk], furthest_of: F) -> Result<(), AiErrorCode>
where
    F: Fn(&str) -> Option<i64>,
{
    for chunk in chunks {
        match furthest_of(&chunk.book_id) {
            Some(furthest) if chunk.ord >= 0 && chunk.ord <= furthest => {}
            _ => return Err(AiErrorCode::SpoilerBound),
        }
    }
    Ok(())
}

/// Normalizes quotes, ellipsis, dashes and invisible separators for quote matching;
/// `fold.rs` behavior is not changed.
fn normalize_quote_punctuation(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '\u{00AD}' | '\u{200B}' | '\u{FEFF}' => {}
            '\u{201C}' | '\u{201D}' | '\u{201E}' | '\u{201F}' | '\u{00AB}' | '\u{00BB}' => {
                out.push('"');
            }
            '\u{2018}' | '\u{2019}' | '\u{201A}' | '\u{201B}' | '`' | '\u{00B4}' => {
                out.push('\'');
            }
            '\u{2026}' => out.push_str("..."),
            '\u{2010}' | '\u{2011}' | '\u{2012}' | '\u{2013}' | '\u{2014}' => {
                out.push('-');
            }
            other => out.push(other),
        }
    }
    out
}

/// Folds the PDF end-of-line hyphen split: `letter-\n[space]letter`.
/// With `drop_hyphen == true`, `balina-\nnın` → `balinanın`; with `false`, `well-\nknown` → `well-known`.
fn dehyphenate_line_breaks(text: &str, drop_hyphen: bool) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if (ch == '-' || ch == '\u{2010}')
            && i > 0
            && chars[i - 1].is_alphabetic()
            && i + 1 < chars.len()
            && matches!(chars[i + 1], '\n' | '\r')
        {
            let mut j = i + 1;
            if chars[j] == '\r' && j + 1 < chars.len() && chars[j + 1] == '\n' {
                j += 2;
            } else {
                j += 1;
            }
            while j < chars.len() && matches!(chars[j], ' ' | '\t') {
                j += 1;
            }
            if j < chars.len() && chars[j].is_alphabetic() {
                if !drop_hyphen {
                    out.push('-');
                }
                i = j;
                continue;
            }
        }
        out.push(ch);
        i += 1;
    }
    out
}

/// Is the quote a substring of the part text after folding and whitespace/punctuation normalization?
/// (`fold()`: the `İ`/`I` trap and whitespace differences do not affect the result; curly quotes, ellipsis,
/// dash variants and the PDF end-of-line hyphen split are folded.)
/// An empty quote is never counted as found in any text.
pub fn quote_in_text(quote: &str, text: &str) -> bool {
    let needle_joined = fold(&normalize_quote_punctuation(&dehyphenate_line_breaks(
        quote, true,
    )));
    if needle_joined.is_empty() {
        return false;
    }
    let hay_joined = fold(&normalize_quote_punctuation(&dehyphenate_line_breaks(
        text, true,
    )));
    if hay_joined.contains(&needle_joined) {
        return true;
    }
    let needle_kept = fold(&normalize_quote_punctuation(&dehyphenate_line_breaks(
        quote, false,
    )));
    let hay_kept = fold(&normalize_quote_punctuation(&dehyphenate_line_breaks(
        text, false,
    )));
    hay_kept.contains(&needle_kept)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile() -> ProviderProfile {
        ProviderProfile {
            id: "local-ollama".to_owned(),
            label: "Local model".to_owned(),
            family: ProviderFamily::OpenaiCompatible,
            base_url: "http://127.0.0.1:11434/v1".to_owned(),
            model: "sample-model".to_owned(),
            timeout_secs: 60,
        }
    }

    fn chunk(book: &str, ord: i64) -> ContextChunk {
        ContextChunk {
            book_id: book.to_owned(),
            ord,
            locator: "p. 3".to_owned(),
            text: "Sentence from the book.".to_owned(),
        }
    }

    #[test]
    fn every_error_code_is_unique_and_leaks_nothing() {
        let mut seen = std::collections::HashSet::new();
        for code in AiErrorCode::ALL {
            assert!(seen.insert(code.code()), "duplicate code {}", code.code());
            assert!(!code.message().is_empty());
            // Display = code; the message is fixed English, with no URL/key/body trace.
            assert_eq!(code.to_string(), code.code());
            let message = code.message();
            assert!(!message.contains("http") && !message.contains("sk-"));
        }
        assert_eq!(AiErrorCode::ALL.len(), 17);
    }

    #[test]
    fn profile_validation_rejects_bad_shapes() {
        assert!(profile().validate().is_ok());
        for broken in [
            ProviderProfile {
                id: String::new(),
                ..profile()
            },
            ProviderProfile {
                id: "Has Space".to_owned(),
                ..profile()
            },
            ProviderProfile {
                id: "a".repeat(41),
                ..profile()
            },
            ProviderProfile {
                label: "  ".to_owned(),
                ..profile()
            },
            ProviderProfile {
                model: String::new(),
                ..profile()
            },
            ProviderProfile {
                model: "has space".to_owned(),
                ..profile()
            },
            ProviderProfile {
                timeout_secs: 4,
                ..profile()
            },
            ProviderProfile {
                timeout_secs: 301,
                ..profile()
            },
            ProviderProfile {
                base_url: "x".repeat(301),
                ..profile()
            },
        ] {
            assert_eq!(
                broken.validate(),
                Err(AiErrorCode::InvalidArgument),
                "{broken:?}"
            );
        }
    }

    #[test]
    fn profile_json_has_no_key_field() {
        let json = serde_json::to_string(&profile()).expect("json");
        for forbidden in ["key", "secret", "token", "authorization"] {
            assert!(!json.contains(forbidden), "{forbidden} in {json}");
        }
    }

    #[test]
    fn key_masking_shows_only_the_last_four_of_long_keys() {
        assert_eq!(mask_key("sk-test-1234567890abcd"), "••••abcd");
        assert_eq!(mask_key("short-key-1"), "••••");
        let status = KeyStatus::of("sk-test-1234567890abcd");
        assert!(status.present);
        let json = serde_json::to_string(&status).expect("json");
        assert!(!json.contains("1234567890"), "{json}");
        assert_eq!(KeyStatus::absent().masked, None);
    }

    #[test]
    fn key_shape_rules() {
        assert!(validate_key_shape("sk-abcdefgh").is_ok());
        for bad in [
            "short",
            "has space in it",
            "new\nline-key",
            "türkçe-anahtar-1",
            &"k".repeat(513),
        ] {
            assert_eq!(
                validate_key_shape(bad),
                Err(AiErrorCode::InvalidArgument),
                "{bad:?}"
            );
        }
    }

    fn request() -> CompletionRequest {
        CompletionRequest {
            request_id: "req-1".to_owned(),
            conversation_id: "0f5c8f1e-6d0d-4b2e-9b1a-7c3f2d4e5a6b".to_owned(),
            provider_id: "local-ollama".to_owned(),
            system: None,
            messages: vec![ChatMessage {
                role: ChatRole::User,
                content: "Who is the narrator?".to_owned(),
            }],
            context: vec![chunk("b1", 3)],
            memory: vec![],
            max_tokens: Some(256),
            temperature: Some(0.2),
        }
    }

    #[test]
    fn request_validation() {
        assert!(request().validate().is_ok());
        let no_context = CompletionRequest {
            context: vec![],
            ..request()
        };
        assert_eq!(
            no_context.validate(),
            Err(AiErrorCode::InvalidArgument),
            "sourceless answers are refused"
        );
        let ends_with_assistant = CompletionRequest {
            messages: vec![ChatMessage {
                role: ChatRole::Assistant,
                content: "x".to_owned(),
            }],
            ..request()
        };
        assert!(ends_with_assistant.validate().is_err());
        let too_many = CompletionRequest {
            context: vec![chunk("b1", 1); MAX_CONTEXT_CHUNKS + 1],
            ..request()
        };
        assert!(too_many.validate().is_err());
        let huge_chunk = CompletionRequest {
            context: vec![ContextChunk {
                text: "a".repeat(MAX_CHUNK_CHARS + 1),
                ..chunk("b1", 1)
            }],
            ..request()
        };
        assert!(huge_chunk.validate().is_err());
        let negative_ord = CompletionRequest {
            context: vec![chunk("b1", -1)],
            ..request()
        };
        assert!(negative_ord.validate().is_err());
        for temp in [f32::NAN, -0.1, 2.1] {
            assert!(
                CompletionRequest {
                    temperature: Some(temp),
                    ..request()
                }
                .validate()
                .is_err()
            );
        }
        assert!(
            CompletionRequest {
                max_tokens: Some(0),
                ..request()
            }
            .validate()
            .is_err()
        );
        assert!(
            CompletionRequest {
                request_id: "bad id".to_owned(),
                ..request()
            }
            .validate()
            .is_err()
        );
    }

    #[test]
    fn conversation_ids_are_canonical_random_uuid_v4_values() {
        assert!(is_conversation_id("0f5c8f1e-6d0d-4b2e-9b1a-7c3f2d4e5a6b"));
        assert!(is_conversation_id("0F5C8F1E-6D0D-4B2E-9B1A-7C3F2D4E5A6B"));
        for bad in [
            "",
            "conversation-a",
            "0f5c8f1e6d0d4b2e9b1a7c3f2d4e5a6b",
            "0f5c8f1e-6d0d-3b2e-9b1a-7c3f2d4e5a6b",
            "0f5c8f1e-6d0d-4b2e-cb1a-7c3f2d4e5a6b",
            "0f5c8f1e-6d0d-4b2e-9b1a-7c3f2d4e5a6",
            "0f5c8f1e-6d0d-4b2e-9b1a-7c3f2d4e5a6z",
        ] {
            assert!(!is_conversation_id(bad), "{bad:?}");
        }
        assert!(
            CompletionRequest {
                conversation_id: "conversation-a".to_owned(),
                ..request()
            }
            .validate()
            .is_err()
        );
    }

    #[test]
    fn spoiler_bound_is_inclusive_and_fails_closed() {
        let furthest = |book: &str| match book {
            "b1" => Some(10),
            "b2" => None,
            _ => Some(0),
        };
        assert_eq!(
            check_context_bound(&[chunk("b1", 10), chunk("b1", 0)], furthest),
            Ok(())
        );
        // One ord ahead: the whole request is rejected, no partial send.
        assert_eq!(
            check_context_bound(&[chunk("b1", 10), chunk("b1", 11)], furthest),
            Err(AiErrorCode::SpoilerBound)
        );
        // If there is no progress record no book text is sent at all.
        assert_eq!(
            check_context_bound(&[chunk("b2", 0)], furthest),
            Err(AiErrorCode::SpoilerBound)
        );
        // Separate bound per book: b3's bound is 0.
        assert_eq!(
            check_context_bound(&[chunk("b3", 1)], furthest),
            Err(AiErrorCode::SpoilerBound)
        );
        assert_eq!(
            check_context_bound(&[chunk("b1", -1)], furthest),
            Err(AiErrorCode::SpoilerBound)
        );
    }

    #[test]
    fn quote_check_uses_fold_and_normalised_whitespace() {
        let text = "KAPTAN   Ahab,\n bembeyaz   balinanın PEŞİNDEYDİ.";
        assert!(quote_in_text(
            "kaptan ahab, bembeyaz balinanin pesindeydi",
            text
        ));
        assert!(quote_in_text("Ahab", text));
        assert!(!quote_in_text("Ishmael", text));
        assert!(!quote_in_text("", text));
        assert!(!quote_in_text("   ", text));
    }

    #[test]
    fn quote_check_folds_curly_quotes_ellipsis_and_pdf_hyphenation() {
        let pdf_text =
            "“Kaptan’ın” bembeyaz bali-\nnanın peşin-\r\n  deydi… Bu well-\nknown bir durumdu.";
        assert!(quote_in_text(
            "\"Kaptan'ın\" bembeyaz balinanın peşindeydi...",
            pdf_text
        ));
        assert!(quote_in_text("well-known bir durumdu", pdf_text));
        assert!(quote_in_text("balinanin", "ba\u{00AD}linanın"));
    }
}

#[cfg(test)]
mod binding_tests {
    use super::*;
    use ts_rs::Config;

    /// AI payload types are generated from a single source; including `key_reset`.
    #[test]
    fn ts_bindings_are_written_to_the_frontend() {
        let config = Config::from_env();
        ProviderFamily::export_all(&config).expect("ProviderFamily.ts");
        NetworkClass::export_all(&config).expect("NetworkClass.ts");
        ProviderProfile::export_all(&config).expect("ProviderProfile.ts");
        KeyStatus::export_all(&config).expect("KeyStatus.ts");
        ProviderEntry::export_all(&config).expect("ProviderEntry.ts");
        ChatRole::export_all(&config).expect("ChatRole.ts");
        ChatMessage::export_all(&config).expect("ChatMessage.ts");
        ContextChunk::export_all(&config).expect("ContextChunk.ts");
        SourceKind::export_all(&config).expect("SourceKind.ts");
        MemoryChunk::export_all(&config).expect("MemoryChunk.ts");
        AnswerKind::export_all(&config).expect("AnswerKind.ts");
        AnswerSegment::export_all(&config).expect("AnswerSegment.ts");
        crate::memory::recall::MemoryContext::export_all(&config).expect("MemoryContext.ts");
        CompletionRequest::export_all(&config).expect("CompletionRequest.ts");
        Citation::export_all(&config).expect("Citation.ts");
        TokenUsage::export_all(&config).expect("TokenUsage.ts");
        NotFoundReason::export_all(&config).expect("NotFoundReason.ts");
        CompletionResult::export_all(&config).expect("CompletionResult.ts");
        ConnectionTestResult::export_all(&config).expect("ConnectionTestResult.ts");
        ProviderModelList::export_all(&config).expect("ProviderModelList.ts");
    }
}
