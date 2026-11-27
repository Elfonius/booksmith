//! The single HTTP client (HTTP lives only in this crate).
//!
//! Rationale: `reqwest` 0.13 (async, fits Tauri's runtime via `tokio`; already
//! in `Cargo.lock` through the Tauri chain), TLS **rustls** (`ring` provider; the Windows system
//! certificate store via `rustls-platform-verifier`). Disabled: redirect following
//! (`redirect::Policy::none`), the system proxy (`no_proxy`; the request goes only to the endpoint
//! the user chose), cookies, `Referer`. Identity: `User-Agent: BookSmith/<version>` (no machine/user/path;
//! the OpenCode Go session header is added only on that path via `provider.rs`). No telemetry.
//!
//! Error policy: the provider's error body is read **for diagnostics only**; the text is truncated,
//! and key and identity header values are stripped (`sanitize_error_text`). The `reqwest::Error`
//! text (which contains the URL) does not leave.

use std::sync::Once;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use booksmith_core::ai::AiErrorCode;
use reqwest::header::{ACCEPT, CONTENT_TYPE, HeaderName, HeaderValue};
use reqwest::{Client, Response, StatusCode, redirect};
use tokio_util::sync::CancellationToken;
use url::Url;

use crate::provider::AiFailure;

/// Generic identity: `BookSmith/<package version>`; no personal information (machine, user, path).
pub const USER_AGENT: &str = concat!("BookSmith/", env!("CARGO_PKG_VERSION"));
/// Upper bound on a full response body.
pub const MAX_BODY_BYTES: usize = 4 * 1024 * 1024;
/// Upper bound on the total bytes of a stream.
pub const MAX_STREAM_BYTES: usize = 8 * 1024 * 1024;
/// Connection setup time.
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

/// Request timeouts (connect 10 s, first token 30 s, between chunks 20 s).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Timeouts {
    /// Until the response headers (first byte).
    pub first_byte: Duration,
    /// Idle time between body chunks.
    pub idle: Duration,
}

impl Timeouts {
    /// From the profile's `timeout_secs`: first byte = profile, idle = `min(20 s, profile)`.
    pub fn for_profile(timeout_secs: u32) -> Self {
        let first = Duration::from_secs(u64::from(timeout_secs));
        Self {
            first_byte: first,
            idle: first.min(Duration::from_secs(20)),
        }
    }
}

/// A header value (e.g. an API key) is marked `sensitive`: `Debug` does not print it.
pub struct AuthHeader {
    name: HeaderName,
    value: HeaderValue,
}

impl AuthHeader {
    pub fn new(name: &'static str, value: &str) -> Result<Self, AiErrorCode> {
        let mut value = HeaderValue::from_str(value).map_err(|_| AiErrorCode::InvalidArgument)?;
        value.set_sensitive(true);
        Ok(Self {
            name: HeaderName::from_static(name),
            value,
        })
    }
}

impl std::fmt::Debug for AuthHeader {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "AuthHeader({}: ****)", self.name)
    }
}

/// Shared HTTP client. Built only by [`crate::AiRuntime::enabled`]; there is no instance
/// in the `Disabled` runtime.
pub struct HttpClient {
    client: Client,
    attempts: AtomicU64,
}

static INSTALL_PROVIDER: Once = Once::new();

impl HttpClient {
    pub(crate) fn new() -> Result<Self, AiErrorCode> {
        // `rustls-no-provider`: the crypto provider is installed once process-wide
        // (`ring`; `aws-lc` and extra build tools are not needed). Ignored if already installed.
        INSTALL_PROVIDER.call_once(|| {
            let _ = rustls::crypto::ring::default_provider().install_default();
        });
        let client = Client::builder()
            .user_agent(USER_AGENT)
            .redirect(redirect::Policy::none())
            .no_proxy()
            .referer(false)
            .connect_timeout(CONNECT_TIMEOUT)
            .build()
            .map_err(|_| AiErrorCode::Network)?;
        Ok(Self {
            client,
            attempts: AtomicU64::new(0),
        })
    }

    /// Number of requests started with this client (measurement/test; not exposed to the UI in the product build).
    pub fn attempts(&self) -> u64 {
        self.attempts.load(Ordering::Relaxed)
    }

    /// JSON `POST`. Once the response headers arrive the status code is classified; if it failed, the provider's
    /// short error text (key-free) is read for diagnostics. Cancellation and a first-byte timeout
    /// drop the connection.
    pub async fn post_json(
        &self,
        url: Url,
        headers: &[AuthHeader],
        body: Vec<u8>,
        stream: bool,
        timeouts: Timeouts,
        cancel: &CancellationToken,
    ) -> Result<Response, AiFailure> {
        let request = self
            .client
            .post(url)
            .header(CONTENT_TYPE, "application/json")
            .header(
                ACCEPT,
                if stream {
                    "text/event-stream"
                } else {
                    "application/json"
                },
            )
            .body(body);
        self.send(request, headers, timeouts, cancel).await
    }

    /// JSON `GET` (model list only). Same timeout, cancellation and error policy.
    pub async fn get_json(
        &self,
        url: Url,
        headers: &[AuthHeader],
        timeouts: Timeouts,
        cancel: &CancellationToken,
    ) -> Result<Response, AiFailure> {
        let request = self.client.get(url).header(ACCEPT, "application/json");
        self.send(request, headers, timeouts, cancel).await
    }

    async fn send(
        &self,
        mut request: reqwest::RequestBuilder,
        headers: &[AuthHeader],
        timeouts: Timeouts,
        cancel: &CancellationToken,
    ) -> Result<Response, AiFailure> {
        if cancel.is_cancelled() {
            return Err(AiFailure::new(AiErrorCode::Cancelled));
        }
        self.attempts.fetch_add(1, Ordering::Relaxed);
        for header in headers {
            request = request.header(header.name.clone(), header.value.clone());
        }
        let mut response = tokio::select! {
            biased;
            () = cancel.cancelled() => return Err(AiFailure::new(AiErrorCode::Cancelled)),
            result = tokio::time::timeout(timeouts.first_byte, request.send()) => match result {
                Err(_) => {
                    return Err(AiFailure::new(if cancel.is_cancelled() {
                        AiErrorCode::Cancelled
                    } else {
                        AiErrorCode::Timeout
                    }))
                }
                Ok(Err(error)) => {
                    return Err(AiFailure::new(if cancel.is_cancelled() {
                        AiErrorCode::Cancelled
                    } else {
                        map_transport_error(&error)
                    }))
                }
                Ok(Ok(response)) => response,
            },
        };
        if let Err(code) = map_status(response.status()) {
            let status = response.status().as_u16();
            let detail = read_error_detail(&mut response, timeouts.idle, cancel, headers).await;
            return Err(AiFailure::http(code, status, detail));
        }
        Ok(response)
    }
}

/// Upper bound on the error body: the provider text is a short diagnostic line.
pub const MAX_ERROR_BODY_BYTES: usize = 16 * 1024;
/// Maximum characters shown to the user.
pub const MAX_ERROR_DETAIL_CHARS: usize = 300;

/// If the status code is a failure, extracts a short, key-free text from the body. A read error, cancellation or
/// timeout drops the diagnostic; the main class is preserved.
async fn read_error_detail(
    response: &mut Response,
    idle: Duration,
    cancel: &CancellationToken,
    headers: &[AuthHeader],
) -> Option<String> {
    let mut body = Vec::new();
    loop {
        let chunk = tokio::select! {
            biased;
            () = cancel.cancelled() => return None,
            result = tokio::time::timeout(idle, response.chunk()) => match result {
                Err(_) => return None,
                Ok(Err(_)) => return None,
                Ok(Ok(chunk)) => chunk,
            },
        };
        let Some(chunk) = chunk else {
            break;
        };
        if body.len() + chunk.len() > MAX_ERROR_BODY_BYTES {
            let take = MAX_ERROR_BODY_BYTES.saturating_sub(body.len());
            body.extend_from_slice(&chunk[..take]);
            break;
        }
        body.extend_from_slice(&chunk);
    }
    let text = String::from_utf8_lossy(&body);
    let extracted = extract_error_message(&text).unwrap_or_else(|| text.into_owned());
    sanitize_error_text(&extracted, headers)
}

/// Extracts human text from OpenAI/Anthropic/Gemini error envelopes; takes plain text as is.
fn extract_error_message(text: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(text).ok()?;
    let error = value.get("error").unwrap_or(&value);
    for key in ["message", "detail", "error_description"] {
        if let Some(found) = error.get(key).and_then(serde_json::Value::as_str) {
            return Some(found.to_owned());
        }
    }
    error.as_str().map(str::to_owned).or_else(|| {
        value
            .get("message")
            .and_then(serde_json::Value::as_str)
            .map(str::to_owned)
    })
}

/// Collapses the text to one line, strips identity header values and `sk-` keys, and truncates it.
/// The key never enters the returned text under any condition.
fn sanitize_error_text(text: &str, headers: &[AuthHeader]) -> Option<String> {
    let mut cleaned = String::with_capacity(text.len().min(MAX_ERROR_DETAIL_CHARS));
    for ch in text.chars() {
        if ch.is_control() {
            if ch.is_whitespace() {
                cleaned.push(' ');
            }
        } else {
            cleaned.push(ch);
        }
    }
    let mut collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    for header in headers {
        let Ok(value) = header.value.to_str() else {
            continue;
        };
        if value.len() >= 8 {
            collapsed = collapsed.replace(value, "[redacted]");
        }
        if let Some(token) = value.strip_prefix("Bearer ")
            && token.len() >= 8
        {
            collapsed = collapsed.replace(token, "[redacted]");
        }
    }
    collapsed = redact_prefixed_secrets(&collapsed);
    let trimmed = collapsed.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut out: String = trimmed.chars().take(MAX_ERROR_DETAIL_CHARS).collect();
    if trimmed.chars().count() > MAX_ERROR_DETAIL_CHARS {
        out.push('…');
    }
    Some(out)
}

/// Strips long strings of the form `sk-...`, `key-...`, `token-...` (a defense layer).
fn redact_prefixed_secrets(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(index) = find_secret_prefix(rest) {
        out.push_str(&rest[..index]);
        let tail = &rest[index..];
        let mut end = 0;
        for (i, ch) in tail.char_indices() {
            if !(ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.')) {
                end = i;
                break;
            }
            end = i + ch.len_utf8();
        }
        out.push_str("[redacted]");
        rest = &tail[end..];
    }
    out.push_str(rest);
    out
}

fn find_secret_prefix(text: &str) -> Option<usize> {
    for prefix in ["sk-", "key-", "token-"] {
        if let Some(index) = text.find(prefix)
            && text[index + prefix.len()..]
                .chars()
                .take(8)
                .filter(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.'))
                .count()
                >= 8
        {
            return Some(index);
        }
    }
    None
}

/// Transport error -> class (the error text and URL do not leave).
fn map_transport_error(error: &reqwest::Error) -> AiErrorCode {
    if error.is_timeout() {
        AiErrorCode::Timeout
    } else if error.is_builder() {
        AiErrorCode::InvalidArgument
    } else if error.is_redirect() {
        AiErrorCode::PolicyBlocked
    } else {
        AiErrorCode::Network
    }
}

/// Status code -> class. 2xx is success; 3xx is `PolicyBlocked` per the no-redirect rule.
pub fn map_status(status: StatusCode) -> Result<(), AiErrorCode> {
    let code = status.as_u16();
    match code {
        200..=299 => Ok(()),
        300..=399 => Err(AiErrorCode::PolicyBlocked),
        401 | 403 => Err(AiErrorCode::Auth),
        402 => Err(AiErrorCode::Quota),
        408 => Err(AiErrorCode::Timeout),
        429 => Err(AiErrorCode::RateLimit),
        400 | 404 | 413 | 422 => Err(AiErrorCode::BadRequest),
        500..=599 => Err(AiErrorCode::Server),
        _ => Err(AiErrorCode::InvalidResponse),
    }
}

/// Reads a body chunk: cancellation and the idle timeout are observed. `None` = the body ended.
pub async fn recv_chunk(
    response: &mut Response,
    idle: Duration,
    cancel: &CancellationToken,
) -> Result<Option<bytes::Bytes>, AiErrorCode> {
    tokio::select! {
        biased;
        () = cancel.cancelled() => Err(AiErrorCode::Cancelled),
        result = tokio::time::timeout(idle, response.chunk()) => match result {
            Err(_) => Err(AiErrorCode::Timeout),
            Ok(Err(error)) => Err(map_transport_error(&error)),
            Ok(Ok(chunk)) => Ok(chunk),
        },
    }
}

/// Reads the full body; `InvalidResponse` if [`MAX_BODY_BYTES`] is exceeded.
pub async fn read_body(
    mut response: Response,
    idle: Duration,
    cancel: &CancellationToken,
) -> Result<Vec<u8>, AiErrorCode> {
    let mut body = Vec::new();
    while let Some(chunk) = recv_chunk(&mut response, idle, cancel).await? {
        if body.len() + chunk.len() > MAX_BODY_BYTES {
            return Err(AiErrorCode::InvalidResponse);
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_classes() {
        let class = |code: u16| map_status(StatusCode::from_u16(code).expect("status"));
        assert_eq!(class(200), Ok(()));
        assert_eq!(class(204), Ok(()));
        assert_eq!(class(301), Err(AiErrorCode::PolicyBlocked));
        assert_eq!(class(307), Err(AiErrorCode::PolicyBlocked));
        assert_eq!(class(401), Err(AiErrorCode::Auth));
        assert_eq!(class(403), Err(AiErrorCode::Auth));
        assert_eq!(class(402), Err(AiErrorCode::Quota));
        assert_eq!(class(408), Err(AiErrorCode::Timeout));
        assert_eq!(class(429), Err(AiErrorCode::RateLimit));
        for bad in [400, 404, 413, 422] {
            assert_eq!(class(bad), Err(AiErrorCode::BadRequest), "{bad}");
        }
        for server in [500, 502, 503, 529] {
            assert_eq!(class(server), Err(AiErrorCode::Server), "{server}");
        }
        assert_eq!(class(418), Err(AiErrorCode::InvalidResponse));
    }

    #[test]
    fn timeouts_follow_the_profile() {
        let short = Timeouts::for_profile(10);
        assert_eq!(short.first_byte, Duration::from_secs(10));
        assert_eq!(short.idle, Duration::from_secs(10));
        let long = Timeouts::for_profile(120);
        assert_eq!(long.first_byte, Duration::from_secs(120));
        assert_eq!(long.idle, Duration::from_secs(20));
    }

    #[test]
    fn auth_header_debug_hides_the_value() {
        let header = AuthHeader::new("authorization", "Bearer sk-synthetic-0000").expect("header");
        let printed = format!("{header:?}");
        assert!(!printed.contains("sk-synthetic"), "{printed}");
        assert!(AuthHeader::new("x-api-key", "bad\nvalue").is_err());
    }

    #[test]
    fn client_builds_with_the_ring_provider() {
        let client = HttpClient::new().expect("client builds");
        assert_eq!(client.attempts(), 0);
        assert_eq!(
            USER_AGENT,
            format!("BookSmith/{}", env!("CARGO_PKG_VERSION"))
        );
        assert!(USER_AGENT.starts_with("BookSmith/"));
    }

    #[test]
    fn error_details_drop_the_key_and_stay_short() {
        let header = AuthHeader::new("authorization", "Bearer sk-synthetic-TEST-0000").expect("h");
        let text = "Bad key sk-synthetic-TEST-0000 and Bearer sk-synthetic-TEST-0000 here";
        let detail = sanitize_error_text(text, &[header]).expect("detail");
        assert!(!detail.contains("sk-synthetic"), "{detail}");
        assert!(!detail.contains("Bearer"), "{detail}");
        assert!(detail.contains("[redacted]"), "{detail}");
        let long = "x".repeat(MAX_ERROR_DETAIL_CHARS + 50);
        let short = sanitize_error_text(&long, &[]).expect("detail");
        assert_eq!(short.chars().count(), MAX_ERROR_DETAIL_CHARS + 1);
    }

    #[test]
    fn error_message_is_extracted_from_the_three_shapes() {
        assert_eq!(
            extract_error_message(r#"{"error":{"message":"model not found"}}"#).as_deref(),
            Some("model not found")
        );
        assert_eq!(
            extract_error_message(r#"{"error":"quota exceeded"}"#).as_deref(),
            Some("quota exceeded")
        );
        assert_eq!(extract_error_message("plain failure").as_deref(), None);
    }
}
