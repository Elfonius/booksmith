//! Anthropic Messages adapter: `POST {base}/v1/messages`.
//!
//! Auth: `x-api-key` + `anthropic-version` headers (verified against a real call; the auth
//! header is a known inconsistency). `max_tokens` is required. Stream events: `message_start`
//! (input tokens), `content_block_delta` (`text_delta`), `message_delta` (output tokens,
//! `stop_reason`), `message_stop` (completed), `ping`, **in-stream `error`**.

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

/// Header value: API version (documented stable version string).
pub const ANTHROPIC_VERSION: &str = "2023-06-01";

pub struct AnthropicProvider {
    target: Target,
}

impl AnthropicProvider {
    pub(crate) fn new(target: Target) -> Self {
        Self { target }
    }

    /// Auth (`x-api-key`, `anthropic-version`) + a session header only on the OpenCode Go path.
    fn headers(&self, conversation_id: Option<&str>) -> Result<Vec<AuthHeader>, AiErrorCode> {
        let key = self.target.key.as_ref().ok_or(AiErrorCode::NoKey)?;
        let mut headers = Vec::with_capacity(3);
        headers.push(AuthHeader::new("x-api-key", key.expose())?);
        headers.push(AuthHeader::new("anthropic-version", ANTHROPIC_VERSION)?);
        if let Some(session_header) = self.target.opencode_session_header(conversation_id)? {
            headers.push(session_header);
        }
        Ok(headers)
    }

    fn body(&self, request: &ChatRequest, stream: bool) -> Value {
        let messages: Vec<Value> = request
            .messages
            .iter()
            .map(|m| json!({"role": role_name(m.role), "content": m.content}))
            .collect();
        let mut body = json!({
            "model": self.target.model,
            "max_tokens": request.max_tokens,
            "messages": messages,
            "stream": stream,
        });
        if let Some(system) = &request.system {
            body["system"] = json!(system);
        }
        if let Some(temperature) = request.temperature {
            body["temperature"] = json!(temperature);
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
                "v1/messages",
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
            .get("v1/models", &self.headers(None)?, cancel)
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
                "v1/messages",
                &self.headers(Some(&request.conversation_id))?,
                &self.body(request, true),
                true,
                cancel,
            )
            .await?;
        let mut text = String::new();
        let mut input_tokens: Option<u32> = None;
        let mut output_tokens: Option<u32> = None;
        let mut model: Option<String> = None;
        let mut finished = false;
        drive_sse(response, self.target.timeouts.idle, cancel, |event| {
            let value: Value =
                serde_json::from_str(&event.data).map_err(|_| AiErrorCode::InvalidResponse)?;
            let kind = value
                .get("type")
                .and_then(Value::as_str)
                .unwrap_or(event.event.as_str());
            match kind {
                "message_start" => {
                    let message = value.get("message");
                    model = message
                        .and_then(|m| m.get("model"))
                        .and_then(Value::as_str)
                        .map(str::to_owned);
                    input_tokens = message
                        .and_then(|m| m.get("usage"))
                        .and_then(|u| u.get("input_tokens"))
                        .and_then(as_u32);
                }
                "content_block_delta" => {
                    let delta = value.get("delta");
                    if delta.and_then(|d| d.get("type")).and_then(Value::as_str)
                        == Some("text_delta")
                        && let Some(piece) = delta
                            .and_then(|d| d.get("text"))
                            .and_then(Value::as_str)
                            .filter(|piece| !piece.is_empty())
                    {
                        push_bounded(&mut text, piece)?;
                        sink(ChatEvent::Delta(piece.to_owned()));
                    }
                }
                "message_delta" => {
                    if let Some(out) = value
                        .get("usage")
                        .and_then(|u| u.get("output_tokens"))
                        .and_then(as_u32)
                    {
                        output_tokens = Some(out);
                        sink(ChatEvent::Usage(TokenUsage {
                            input_tokens,
                            output_tokens,
                        }));
                    }
                    if value
                        .get("delta")
                        .and_then(|d| d.get("stop_reason"))
                        .and_then(Value::as_str)
                        == Some("refusal")
                    {
                        return Err(AiErrorCode::Filtered);
                    }
                }
                "message_stop" => {
                    finished = true;
                    return Ok(true);
                }
                "error" => {
                    return Err(classify_inband_error(
                        value.get("error").unwrap_or(&Value::Null),
                    ));
                }
                // `ping`, `content_block_start/stop` and unknown events are ignored.
                _ => {}
            }
            Ok(false)
        })
        .await?;
        if !finished {
            return Err(AiFailure::new(AiErrorCode::InvalidResponse));
        }
        let usage = (input_tokens.is_some() || output_tokens.is_some()).then_some(TokenUsage {
            input_tokens,
            output_tokens,
        });
        Ok(ChatResponse {
            text,
            model: model.unwrap_or_else(|| self.target.model.clone()),
            usage,
        })
    }
}

fn parse_complete(value: &Value, fallback_model: &str) -> Result<ChatResponse, AiErrorCode> {
    if value.get("type").and_then(Value::as_str) == Some("error") {
        return Err(classify_inband_error(
            value.get("error").unwrap_or(&Value::Null),
        ));
    }
    let blocks = value
        .get("content")
        .and_then(Value::as_array)
        .ok_or(AiErrorCode::InvalidResponse)?;
    if value.get("stop_reason").and_then(Value::as_str) == Some("refusal") {
        return Err(AiErrorCode::Filtered);
    }
    let mut text = String::new();
    for block in blocks {
        if block.get("type").and_then(Value::as_str) == Some("text")
            && let Some(piece) = block.get("text").and_then(Value::as_str)
        {
            push_bounded(&mut text, piece)?;
        }
    }
    let usage = value
        .get("usage")
        .filter(|u| u.is_object())
        .map(|u| TokenUsage {
            input_tokens: u.get("input_tokens").and_then(as_u32),
            output_tokens: u.get("output_tokens").and_then(as_u32),
        });
    Ok(ChatResponse {
        text,
        model: value
            .get("model")
            .and_then(Value::as_str)
            .unwrap_or(fallback_model)
            .to_owned(),
        usage,
    })
}

impl Provider for AnthropicProvider {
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
    fn parses_text_blocks_and_usage() {
        let value = json!({
            "type": "message", "model": "served",
            "content": [{"type": "text", "text": "Hi "}, {"type": "tool_use", "id": "x"}, {"type": "text", "text": "there [1]."}],
            "usage": {"input_tokens": 9, "output_tokens": 3}
        });
        let response = parse_complete(&value, "fallback").expect("parse");
        assert_eq!(response.text, "Hi there [1].");
        assert_eq!(response.model, "served");
        assert_eq!(
            response.usage,
            Some(TokenUsage {
                input_tokens: Some(9),
                output_tokens: Some(3)
            })
        );
    }

    #[test]
    fn error_and_refusal_payloads_are_classified() {
        assert_eq!(
            parse_complete(
                &json!({"type": "error", "error": {"type": "overloaded_error"}}),
                "m"
            )
            .err(),
            Some(AiErrorCode::Server)
        );
        assert_eq!(
            parse_complete(&json!({"content": [], "stop_reason": "refusal"}), "m").err(),
            Some(AiErrorCode::Filtered)
        );
        assert_eq!(
            parse_complete(&json!({}), "m").err(),
            Some(AiErrorCode::InvalidResponse)
        );
    }

    #[test]
    fn thinking_only_response_returns_empty_text() {
        let thinking_only = json!({
            "type": "message",
            "model": "claude-reasoner",
            "content": [{"type": "thinking", "thinking": "internal thoughts"}],
            "stop_reason": "max_tokens"
        });
        let response = parse_complete(&thinking_only, "m").expect("empty text");
        assert!(response.text.is_empty());
    }
}
