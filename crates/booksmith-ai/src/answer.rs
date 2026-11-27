//! End-to-end answer generation: build the prompt, call the provider, parse the tagged answer, verify claims.
//!
//! `run_completion_with` takes a [`Provider`] (tested offline with a fake provider);
//! `run_completion` builds the provider from the runtime and, when `Disabled`, rejects **without
//! starting anything**. `test_connection` probes model + key + endpoint with a short request.

use std::time::Instant;

use booksmith_core::ai::{
    AiErrorCode, ChatMessage, ChatRole, CompletionRequest, CompletionResult, ConnectionTestResult,
    ProviderProfile,
};
use tokio_util::sync::CancellationToken;

use crate::cite::verify_reply;
use crate::prompt::{build_chat_request, sources_of};
use crate::provider::{AiFailure, ChatRequest, Provider};
use crate::runtime::AiRuntime;
use crate::secrets::Secret;

/// Sends the validated request to the provider and runs the answer through citation verification.
/// The caller must have validated the context's `furthest_read` bound beforehand
/// (`booksmith_core::ai::check_context_bound`); here only the shape is re-checked.
pub async fn run_completion_with(
    provider: &dyn Provider,
    request: &CompletionRequest,
    cancel: &CancellationToken,
) -> Result<CompletionResult, AiErrorCode> {
    request.validate()?;
    let chat = build_chat_request(request);
    let response = provider.complete(&chat, cancel).await?;
    let verified = verify_reply(&response.text, &sources_of(request));
    Ok(CompletionResult {
        text: verified.text,
        segments: verified.segments,
        citations: verified.citations,
        unverified_sentences: verified.unverified_sentences,
        not_found: verified.not_found,
        not_found_reason: verified.not_found_reason,
        model: response.model,
        usage: response.usage,
    })
}

/// [`run_completion_with`] + provider setup. A `Disabled` runtime rejects **at the first step**.
pub async fn run_completion(
    runtime: &AiRuntime,
    profile: &ProviderProfile,
    key: Option<Secret>,
    request: &CompletionRequest,
    cancel: &CancellationToken,
) -> Result<CompletionResult, AiErrorCode> {
    let provider = runtime.provider(profile, key)?;
    run_completion_with(provider.as_ref(), request, cancel).await
}

/// "Test": a very short request; model name, key and endpoint are tested together. Returns the error, HTTP
/// status and the provider's short text (key redacted).
pub async fn test_connection(
    runtime: &AiRuntime,
    profile: &ProviderProfile,
    key: Option<Secret>,
    cancel: &CancellationToken,
) -> Result<ConnectionTestResult, AiFailure> {
    let provider = runtime.provider(profile, key)?;
    let chat = ChatRequest {
        conversation_id: runtime
            .app_session_id()
            .ok_or(AiErrorCode::Disabled)?
            .to_owned(),
        system: None,
        messages: vec![ChatMessage {
            role: ChatRole::User,
            content: "Reply with the single word: ok".to_owned(),
        }],
        max_tokens: 16,
        temperature: None,
    };
    let started = Instant::now();
    let response = provider.diagnose_complete(&chat, cancel).await?;
    Ok(ConnectionTestResult {
        model: response.model,
        latency_ms: u32::try_from(started.elapsed().as_millis()).unwrap_or(u32::MAX),
        network_class: provider.network_class(),
    })
}

/// The user's "Fetch models" action: a **single** `GET {base}/models` to the provider (family
/// equivalent). If the list is empty the UI falls back to free text; the error comes back with diagnostics.
pub async fn list_models(
    runtime: &AiRuntime,
    profile: &ProviderProfile,
    key: Option<Secret>,
    cancel: &CancellationToken,
) -> Result<Vec<String>, AiFailure> {
    let provider = runtime.provider(profile, key)?;
    provider.list_models(cancel).await
}
