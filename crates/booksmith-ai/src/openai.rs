//! OpenAI-compatible adapter: `POST {base}/chat/completions`.
//!
//! The base URL and model come from the user; Ollama `/v1`, OpenRouter, DeepSeek, LM Studio,
//! vLLM, Groq etc. all go through this path. The key is sent as `Authorization: Bearer`; on local/private
//! network endpoints the key is optional (Ollama works without one), in the cloud it is required.
//! `max_tokens` is used (the common name among compatible servers; newer OpenAI reasoning models
//! may want `max_completion_tokens`: to be verified).

use booksmith_core::ai::{AiErrorCode, NetworkClass, TokenUsage};
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use crate::http::AuthHeader;
use crate::models::parse_model_ids;
use crate::provider::{
    AiFailure, BoxFuture, ChatEvent, ChatRequest, ChatResponse, ChatSink, Provider, Target, as_u32,
    classify_inband_error, push_bounded, role_name,
};
use crate::sse::drive_sse;

pub struct OpenAiProvider {
    target: Target,
}

impl OpenAiProvider {
    pub(crate) fn new(target: Target) -> Self {
        Self { target }
    }

    /// Key (if any) + conversation/app session header, only on the OpenCode Go path.
    /// `conversation_id = None` is used only for conversation-less requests (`/models`) and
    /// falls back to the app session id. This header is not added for other providers.
    fn headers(&self, conversation_id: Option<&str>) -> Result<Vec<AuthHeader>, AiErrorCode> {
        let mut headers = Vec::with_capacity(2);
        if let Some(key) = &self.target.key {
            headers.push(AuthHeader::new(
                "authorization",
                &format!("Bearer {}", key.expose()),
            )?);
        }
        if let Some(session_header) = self.target.opencode_session_header(conversation_id)? {
            headers.push(session_header);
        }
        Ok(headers)
    }

    fn body(&self, request: &ChatRequest, stream: bool) -> Value {
        let mut messages = Vec::with_capacity(request.messages.len() + 1);
        if let Some(system) = &request.system {
            messages.push(json!({"role": "system", "content": system}));
        }
        for message in &request.messages {
            messages.push(json!({"role": role_name(message.role), "content": message.content}));
        }
        let mut body = json!({
            "model": self.target.model,
            "messages": messages,
            "max_tokens": request.max_tokens,
            "stream": stream,
        });
        if let Some(temperature) = request.temperature {
            body["temperature"] = json!(temperature);
        }
        if stream {
            body["stream_options"] = json!({"include_usage": true});
        }
        body
    }

    async fn do_complete(
        &self,
        request: &ChatRequest,
        cancel: &CancellationToken,
    ) -> Result<ChatResponse, AiFailure> {
        let response = self
            .target
            .post(
                "chat/completions",
                &self.headers(Some(&request.conversation_id))?,
                &self.body(request, false),
                false,
                cancel,
            )
            .await?;
        let value = self.target.read_json(response, cancel).await?;
        Ok(parse_complete(&value, &self.target.model)?)
    }

    async fn do_list_models(&self, cancel: &CancellationToken) -> Result<Vec<String>, AiFailure> {
        let response = self
            .target
            .get("models", &self.headers(None)?, cancel)
            .await?;
        let value = self.target.read_json(response, cancel).await?;
        Ok(parse_model_ids(&value)?)
    }

    async fn do_stream(
        &self,
        request: &ChatRequest,
        cancel: &CancellationToken,
        sink: ChatSink<'_>,
    ) -> Result<ChatResponse, AiFailure> {
        let response = self
            .target
            .post(
                "chat/completions",
                &self.headers(Some(&request.conversation_id))?,
                &self.body(request, true),
                true,
                cancel,
            )
            .await?;
        let mut text = String::new();
        let mut usage: Option<TokenUsage> = None;
        let mut model: Option<String> = None;
        let mut finished = false;
        drive_sse(response, self.target.timeouts.idle, cancel, |event| {
            if event.data.trim() == "[DONE]" {
                finished = true;
                return Ok(true);
            }
            let value: Value =
                serde_json::from_str(&event.data).map_err(|_| AiErrorCode::InvalidResponse)?;
            if let Some(error) = value.get("error").filter(|e| !e.is_null()) {
                return Err(classify_inband_error(error));
            }
            if model.is_none() {
                model = value
                    .get("model")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
            }
            if let Some(found) = parse_usage(&value) {
                usage = Some(found);
                sink(ChatEvent::Usage(found));
            }
            if let Some(choice) = value.get("choices").and_then(|c| c.get(0)) {
                if let Some(piece) = choice
                    .get("delta")
                    .and_then(|d| d.get("content"))
                    .and_then(Value::as_str)
                    .filter(|piece| !piece.is_empty())
                {
                    push_bounded(&mut text, piece)?;
                    sink(ChatEvent::Delta(piece.to_owned()));
                }
                match choice.get("finish_reason").and_then(Value::as_str) {
                    Some("content_filter") => return Err(AiErrorCode::Filtered),
                    Some(_) => finished = true,
                    None => {}
                }
            }
            Ok(false)
        })
        .await?;
        if !finished {
            // A stream that ends without a completion marker is truncated.
            return Err(AiFailure::new(AiErrorCode::InvalidResponse));
        }
        Ok(ChatResponse {
            text,
            model: model.unwrap_or_else(|| self.target.model.clone()),
            usage,
        })
    }
}

fn parse_usage(value: &Value) -> Option<TokenUsage> {
    let usage = value.get("usage").filter(|u| u.is_object())?;
    Some(TokenUsage {
        input_tokens: usage.get("prompt_tokens").and_then(as_u32),
        output_tokens: usage.get("completion_tokens").and_then(as_u32),
    })
}

fn parse_complete(value: &Value, fallback_model: &str) -> Result<ChatResponse, AiErrorCode> {
    if let Some(error) = value.get("error").filter(|e| !e.is_null()) {
        return Err(classify_inband_error(error));
    }
    let choice = value
        .get("choices")
        .and_then(|c| c.get(0))
        .ok_or(AiErrorCode::InvalidResponse)?;
    if choice.get("finish_reason").and_then(Value::as_str) == Some("content_filter") {
        return Err(AiErrorCode::Filtered);
    }
    let message = choice.get("message").ok_or(AiErrorCode::InvalidResponse)?;
    let text = match message.get("content").and_then(Value::as_str) {
        Some(text) => text,
        // Reasoning models (e.g. DeepSeek-R1/QwQ) can return `content: null` + `reasoning_content`/`reasoning`
        // when they spend the output tokens on thinking: this counts as an empty reply
        // (`NotFoundReason::Empty`), not an invalid-protocol error.
        None if message
            .get("reasoning_content")
            .or_else(|| message.get("reasoning"))
            .and_then(Value::as_str)
            .is_some() =>
        {
            ""
        }
        None => return Err(AiErrorCode::InvalidResponse),
    };
    let mut bounded = String::new();
    push_bounded(&mut bounded, text)?;
    Ok(ChatResponse {
        text: bounded,
        model: value
            .get("model")
            .and_then(Value::as_str)
            .unwrap_or(fallback_model)
            .to_owned(),
        usage: parse_usage(value),
    })
}

impl Provider for OpenAiProvider {
    fn complete<'a>(
        &'a self,
        request: &'a ChatRequest,
        cancel: &'a CancellationToken,
    ) -> BoxFuture<'a, Result<ChatResponse, AiErrorCode>> {
        Box::pin(async move {
            self.do_complete(request, cancel)
                .await
                .map_err(AiFailure::into_code)
        })
    }

    fn diagnose_complete<'a>(
        &'a self,
        request: &'a ChatRequest,
        cancel: &'a CancellationToken,
    ) -> BoxFuture<'a, Result<ChatResponse, AiFailure>> {
        Box::pin(self.do_complete(request, cancel))
    }

    fn stream<'a>(
        &'a self,
        request: &'a ChatRequest,
        cancel: &'a CancellationToken,
        sink: ChatSink<'a>,
    ) -> BoxFuture<'a, Result<ChatResponse, AiErrorCode>> {
        Box::pin(async move {
            self.do_stream(request, cancel, sink)
                .await
                .map_err(AiFailure::into_code)
        })
    }

    fn list_models<'a>(
        &'a self,
        cancel: &'a CancellationToken,
    ) -> BoxFuture<'a, Result<Vec<String>, AiFailure>> {
        Box::pin(self.do_list_models(cancel))
    }

    fn network_class(&self) -> NetworkClass {
        self.target.endpoint.class
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_a_complete_response_and_usage() {
        let value = json!({
            "model": "served-model",
            "choices": [{"message": {"role": "assistant", "content": "Hello [1]."}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 12, "completion_tokens": 4}
        });
        let response = parse_complete(&value, "fallback").expect("parse");
        assert_eq!(response.text, "Hello [1].");
        assert_eq!(response.model, "served-model");
        assert_eq!(
            response.usage,
            Some(TokenUsage {
                input_tokens: Some(12),
                output_tokens: Some(4)
            })
        );
    }

    #[test]
    fn malformed_and_filtered_responses_are_classified() {
        for bad in [
            json!({}),
            json!({"choices": []}),
            json!({"choices": [{"message": {"content": null}}]}),
        ] {
            assert_eq!(
                parse_complete(&bad, "m").err(),
                Some(AiErrorCode::InvalidResponse),
                "{bad}"
            );
        }
        let filtered =
            json!({"choices": [{"message": {"content": ""}, "finish_reason": "content_filter"}]});
        assert_eq!(
            parse_complete(&filtered, "m").err(),
            Some(AiErrorCode::Filtered)
        );
        let inband = json!({"error": {"type": "rate_limit_error", "message": "sk-leak"}});
        assert_eq!(
            parse_complete(&inband, "m").err(),
            Some(AiErrorCode::RateLimit)
        );
    }

    #[test]
    fn reasoning_only_null_content_returns_empty_text() {
        let reasoning_only = json!({
            "model": "reasoner",
            "choices": [{
                "message": {"role": "assistant", "content": null, "reasoning_content": "thinking..."},
                "finish_reason": "length"
            }]
        });
        let response = parse_complete(&reasoning_only, "m").expect("empty text");
        assert!(response.text.is_empty());
    }
}
