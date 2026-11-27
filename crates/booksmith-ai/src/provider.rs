//! Provider contract (`provider.rs`).
//!
//! Three implementations give the same interface: OpenAI-compatible (`openai.rs`), Anthropic Messages
//! (`anthropic.rs`), Google Gemini (`gemini.rs`). The contract offers a **full response** ([`Provider::complete`])
//! and a **stream** ([`Provider::stream`]); both are cancelled with a [`CancellationToken`]
//! (the connection is dropped). Errors are [`AiErrorCode`]: fieldless, carrying no raw body/key.
//!
//! Because `async fn in trait` and `dyn` cannot be used together, the methods return `BoxFuture`
//! (no extra dependency).

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use booksmith_core::ai::{AiErrorCode, ChatMessage, ChatRole, NetworkClass, TokenUsage};
use tokio_util::sync::CancellationToken;

use crate::http::{AuthHeader, HttpClient, Timeouts};
use crate::policy::Endpoint;
use crate::secrets::Secret;
use crate::session::OPENCODE_SESSION_HEADER;

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Provider error: stable code + optional HTTP status and **keyless, truncated**
/// provider text. The text is for diagnostics only (Settings > "Test connection" and the model list);
/// it is not used in chat responses, because the provider may reflect the prompt text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AiFailure {
    pub code: AiErrorCode,
    pub status: Option<u16>,
    pub detail: Option<String>,
}

impl AiFailure {
    pub fn new(code: AiErrorCode) -> Self {
        Self {
            code,
            status: None,
            detail: None,
        }
    }

    pub fn http(code: AiErrorCode, status: u16, detail: Option<String>) -> Self {
        Self {
            code,
            status: Some(status),
            detail,
        }
    }

    /// Class only (the chat path keeps the old contract).
    pub fn into_code(self) -> AiErrorCode {
        self.code
    }
}

impl From<AiErrorCode> for AiFailure {
    fn from(code: AiErrorCode) -> Self {
        Self::new(code)
    }
}

/// Provider-independent request (the model and key live in the provider object).
#[derive(Debug, Clone, PartialEq)]
pub struct ChatRequest {
    /// Stable random id per conversation (`x-opencode-session`; OpenCode Go only).
    pub conversation_id: String,
    pub system: Option<String>,
    /// `user`/`assistant` message sequence; the last one is `user`.
    pub messages: Vec<ChatMessage>,
    pub max_tokens: u32,
    pub temperature: Option<f32>,
}

/// Full response.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatResponse {
    pub text: String,
    /// The model reported by the provider; the profile's name if none.
    pub model: String,
    pub usage: Option<TokenUsage>,
}

/// Stream event.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ChatEvent {
    /// New text piece.
    Delta(String),
    /// Token usage (if any; may arrive several times, the last one counts).
    Usage(TokenUsage),
}

/// Stream receiver: called as events arrive.
pub type ChatSink<'a> = &'a mut (dyn FnMut(ChatEvent) + Send);

pub trait Provider: Send + Sync {
    /// Non-streaming full response.
    fn complete<'a>(
        &'a self,
        request: &'a ChatRequest,
        cancel: &'a CancellationToken,
    ) -> BoxFuture<'a, Result<ChatResponse, AiErrorCode>>;

    /// Streaming response: each piece is given to `sink`, and the collected response is returned when done. If the stream
    /// ends without a completion marker (truncated stream) `InvalidResponse`.
    fn stream<'a>(
        &'a self,
        request: &'a ChatRequest,
        cancel: &'a CancellationToken,
        sink: ChatSink<'a>,
    ) -> BoxFuture<'a, Result<ChatResponse, AiErrorCode>>;

    /// The same request for "Test connection", but the HTTP status and the provider's error text are kept.
    /// The default returns the class; adapters apply their own detailed path.
    fn diagnose_complete<'a>(
        &'a self,
        request: &'a ChatRequest,
        cancel: &'a CancellationToken,
    ) -> BoxFuture<'a, Result<ChatResponse, AiFailure>> {
        Box::pin(async move {
            self.complete(request, cancel)
                .await
                .map_err(AiFailure::from)
        })
    }

    /// The single user-initiated `GET {base}/models` (and the family equivalent). The network is touched only when this method
    /// is called by a user action; the result comes in the provider's order, without duplicates.
    fn list_models<'a>(
        &'a self,
        cancel: &'a CancellationToken,
    ) -> BoxFuture<'a, Result<Vec<String>, AiFailure>>;

    /// Locality class (badge).
    fn network_class(&self) -> NetworkClass;
}

/// Connection info shared by the three adapters.
pub(crate) struct Target {
    pub client: Arc<HttpClient>,
    pub endpoint: Endpoint,
    pub model: String,
    pub key: Option<Secret>,
    pub timeouts: Timeouts,
    /// App session id: for `/models` and "Test connection" (conversationless requests).
    pub app_session: Arc<str>,
}

impl Target {
    /// Produces the conversation/app session header only on the OpenCode Go path (single source
    /// for the OpenAI and Anthropic adapters). With `conversation_id = None`, for conversationless requests
    /// (`/models`) it falls back to the app session id. This header is not added for other providers.
    pub(crate) fn opencode_session_header(
        &self,
        conversation_id: Option<&str>,
    ) -> Result<Option<AuthHeader>, AiErrorCode> {
        if self.endpoint.is_opencode_go() {
            let session = conversation_id.unwrap_or(&self.app_session);
            Ok(Some(AuthHeader::new(OPENCODE_SESSION_HEADER, session)?))
        } else {
            Ok(None)
        }
    }

    /// Common send: the URL is derived from the base and verified at the same origin, the JSON body
    /// is serialized, the status code is classified.
    pub(crate) async fn post(
        &self,
        path: &str,
        headers: &[crate::http::AuthHeader],
        body: &serde_json::Value,
        stream: bool,
        cancel: &CancellationToken,
    ) -> Result<reqwest::Response, AiFailure> {
        let url = self.endpoint.url(path)?;
        let body = serde_json::to_vec(body).map_err(|_| AiErrorCode::InvalidArgument)?;
        self.client
            .post_json(url, headers, body, stream, self.timeouts, cancel)
            .await
    }

    /// Common GET (model list only): the URL is derived from the base and verified at the same origin.
    pub(crate) async fn get(
        &self,
        path: &str,
        headers: &[crate::http::AuthHeader],
        cancel: &CancellationToken,
    ) -> Result<reqwest::Response, AiFailure> {
        let url = self.endpoint.url(path)?;
        self.client
            .get_json(url, headers, self.timeouts, cancel)
            .await
    }

    /// Reads the full response body as JSON.
    pub(crate) async fn read_json(
        &self,
        response: reqwest::Response,
        cancel: &CancellationToken,
    ) -> Result<serde_json::Value, AiFailure> {
        let body = crate::http::read_body(response, self.timeouts.idle, cancel).await?;
        serde_json::from_slice(&body).map_err(|_| AiFailure::new(AiErrorCode::InvalidResponse))
    }
}

/// Total text upper bound (no unbounded growth).
pub(crate) const MAX_TEXT_BYTES: usize = 512 * 1024;

pub(crate) fn push_bounded(text: &mut String, piece: &str) -> Result<(), AiErrorCode> {
    if text.len() + piece.len() > MAX_TEXT_BYTES {
        return Err(AiErrorCode::InvalidResponse);
    }
    text.push_str(piece);
    Ok(())
}

pub(crate) fn role_name(role: ChatRole) -> &'static str {
    match role {
        ChatRole::User => "user",
        ChatRole::Assistant => "assistant",
    }
}

/// JSON number → `u32` (overflow/negative/decimal → `None`).
pub(crate) fn as_u32(value: &serde_json::Value) -> Option<u32> {
    value.as_u64().and_then(|n| u32::try_from(n).ok())
}

/// In-stream `error` object → class. The raw message is dropped; only the type/code string is classified.
pub(crate) fn classify_inband_error(value: &serde_json::Value) -> AiErrorCode {
    let mut hay = String::new();
    for key in ["type", "code", "status"] {
        if let Some(s) = value.get(key).and_then(serde_json::Value::as_str) {
            hay.push_str(&s.to_ascii_lowercase());
            hay.push(' ');
        }
    }
    if hay.contains("rate") || hay.contains("resource_exhausted") {
        AiErrorCode::RateLimit
    } else if hay.contains("auth") || hay.contains("permission") || hay.contains("api_key") {
        AiErrorCode::Auth
    } else if hay.contains("quota") || hay.contains("billing") || hay.contains("insufficient") {
        AiErrorCode::Quota
    } else if hay.contains("invalid_request")
        || hay.contains("not_found")
        || hay.contains("invalid_argument")
    {
        AiErrorCode::BadRequest
    } else {
        // `overloaded_error`, `api_error`, unknown: provider error.
        AiErrorCode::Server
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn inband_errors_are_classified_without_keeping_the_message() {
        let class = |value| classify_inband_error(&value);
        assert_eq!(
            class(json!({"type": "overloaded_error", "message": "sk-secret"})),
            AiErrorCode::Server
        );
        assert_eq!(
            class(json!({"type": "rate_limit_error"})),
            AiErrorCode::RateLimit
        );
        assert_eq!(
            class(json!({"type": "authentication_error"})),
            AiErrorCode::Auth
        );
        assert_eq!(
            class(json!({"code": "insufficient_quota"})),
            AiErrorCode::Quota
        );
        assert_eq!(
            class(json!({"type": "invalid_request_error"})),
            AiErrorCode::BadRequest
        );
        assert_eq!(
            class(json!({"status": "RESOURCE_EXHAUSTED"})),
            AiErrorCode::RateLimit
        );
        assert_eq!(class(json!({})), AiErrorCode::Server);
    }

    #[test]
    fn bounded_text_refuses_to_grow_past_the_limit() {
        let mut text = String::new();
        assert!(push_bounded(&mut text, "abc").is_ok());
        let huge = "x".repeat(MAX_TEXT_BYTES);
        assert_eq!(
            push_bounded(&mut text, &huge),
            Err(AiErrorCode::InvalidResponse)
        );
        assert_eq!(text, "abc");
    }

    #[test]
    fn as_u32_rejects_out_of_range_values() {
        assert_eq!(as_u32(&json!(12)), Some(12));
        assert_eq!(as_u32(&json!(-1)), None);
        assert_eq!(as_u32(&json!(1.5)), None);
        assert_eq!(as_u32(&json!(u64::MAX)), None);
    }
}
