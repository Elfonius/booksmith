//! Google Gemini adapter: `POST {base}/v1beta/models/{model}:generateContent`
//! (streaming: `:streamGenerateContent?alt=sse`).
//!
//! The key goes **in a header** (`x-goog-api-key`), not in the query string: URLs can leak into logs and
//! error text, headers do not.

use booksmith_core::ai::{AiErrorCode, ChatRole, NetworkClass, TokenUsage};
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use crate::http::AuthHeader;
use crate::models::parse_model_ids;
use crate::provider::{
    AiFailure, BoxFuture, ChatEvent, ChatRequest, ChatResponse, ChatSink, Provider, Target, as_u32,
    classify_inband_error, push_bounded,
};
use crate::sse::drive_sse;

pub struct GeminiProvider {
    target: Target,
}

/// Model name safe as a path segment: `[A-Za-z0-9._-]`, with an optional leading `models/`.
fn path_model(model: &str) -> Result<&str, AiErrorCode> {
    let name = model.strip_prefix("models/").unwrap_or(model);
    let ok = !name.is_empty()
        && name.len() <= 100
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'));
    if ok {
        Ok(name)
    } else {
        Err(AiErrorCode::InvalidArgument)
    }
}

impl GeminiProvider {
    pub(crate) fn new(target: Target) -> Result<Self, AiErrorCode> {
        path_model(&target.model)?;
        Ok(Self { target })
    }

    fn path(&self, stream: bool) -> Result<String, AiErrorCode> {
        let model = path_model(&self.target.model)?;
        Ok(if stream {
            format!("v1beta/models/{model}:streamGenerateContent?alt=sse")
        } else {
            format!("v1beta/models/{model}:generateContent")
        })
    }

    fn headers(&self) -> Result<Vec<AuthHeader>, AiErrorCode> {
        let key = self.target.key.as_ref().ok_or(AiErrorCode::NoKey)?;
        Ok(vec![AuthHeader::new("x-goog-api-key", key.expose())?])
    }

    fn body(request: &ChatRequest) -> Value {
        let contents: Vec<Value> = request
            .messages
            .iter()
            .map(|m| {
                let role = match m.role {
                    ChatRole::User => "user",
                    ChatRole::Assistant => "model",
                };
                json!({"role": role, "parts": [{"text": m.content}]})
            })
            .collect();
        let mut generation = json!({"maxOutputTokens": request.max_tokens});
        if let Some(temperature) = request.temperature {
            generation["temperature"] = json!(temperature);
        }
        let mut body = json!({"contents": contents, "generationConfig": generation});
        if let Some(system) = &request.system {
            body["systemInstruction"] = json!({"parts": [{"text": system}]});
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
                &self.path(false)?,
                &self.headers()?,
                &Self::body(request),
                false,
                cancel,
            )
            .await?;
        let value = self.target.read_json(response, cancel).await?;
        let mut text = String::new();
        let usage = extract(&value, &mut text)?.0;
        Ok(ChatResponse {
            text,
            model: value
                .get("modelVersion")
                .and_then(Value::as_str)
                .unwrap_or(&self.target.model)
                .to_owned(),
            usage,
        })
    }

    async fn do_list_models(&self, cancel: &CancellationToken) -> Result<Vec<String>, AiFailure> {
        let response = self
            .target
            .get("v1beta/models", &self.headers()?, cancel)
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
                &self.path(true)?,
                &self.headers()?,
                &Self::body(request),
                true,
                cancel,
            )
            .await?;
        let mut text = String::new();
        let mut usage: Option<TokenUsage> = None;
        let mut model: Option<String> = None;
        let mut finished = false;
        drive_sse(response, self.target.timeouts.idle, cancel, |event| {
            let value: Value =
                serde_json::from_str(&event.data).map_err(|_| AiErrorCode::InvalidResponse)?;
            let before = text.len();
            let (found_usage, done) = extract(&value, &mut text)?;
            if text.len() > before {
                sink(ChatEvent::Delta(text[before..].to_owned()));
            }
            if let Some(found) = found_usage {
                usage = Some(found);
                sink(ChatEvent::Usage(found));
            }
            if let Some(name) = value.get("modelVersion").and_then(Value::as_str) {
                model = Some(name.to_owned());
            }
            finished |= done;
            Ok(false)
        })
        .await?;
        if !finished {
            return Err(AiFailure::new(AiErrorCode::InvalidResponse));
        }
        Ok(ChatResponse {
            text,
            model: model.unwrap_or_else(|| self.target.model.clone()),
            usage,
        })
    }
}

/// Appends the text from a response/stream object to `text`; returns `(usage, done)`.
/// Filter blocks and in-stream errors are classified.
fn extract(value: &Value, text: &mut String) -> Result<(Option<TokenUsage>, bool), AiErrorCode> {
    if let Some(error) = value.get("error").filter(|e| !e.is_null()) {
        return Err(classify_inband_error(error));
    }
    if value
        .get("promptFeedback")
        .and_then(|f| f.get("blockReason"))
        .is_some()
    {
        return Err(AiErrorCode::Filtered);
    }
    let mut done = false;
    if let Some(candidate) = value.get("candidates").and_then(|c| c.get(0)) {
        if let Some(parts) = candidate
            .get("content")
            .and_then(|c| c.get("parts"))
            .and_then(Value::as_array)
        {
            for part in parts {
                if let Some(piece) = part.get("text").and_then(Value::as_str) {
                    push_bounded(text, piece)?;
                }
            }
        }
        match candidate.get("finishReason").and_then(Value::as_str) {
            Some("SAFETY" | "BLOCKLIST" | "PROHIBITED_CONTENT" | "RECITATION") => {
                return Err(AiErrorCode::Filtered);
            }
            Some(_) => done = true,
            None => {}
        }
    } else if value.get("usageMetadata").is_none() {
        return Err(AiErrorCode::InvalidResponse);
    }
    let usage = value
        .get("usageMetadata")
        .filter(|u| u.is_object())
        .map(|u| TokenUsage {
            input_tokens: u.get("promptTokenCount").and_then(as_u32),
            output_tokens: u.get("candidatesTokenCount").and_then(as_u32),
        });
    Ok((usage, done))
}

impl Provider for GeminiProvider {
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
    fn model_names_are_path_safe() {
        assert_eq!(path_model("gemini-sample"), Ok("gemini-sample"));
        assert_eq!(path_model("models/sample-1.5"), Ok("sample-1.5"));
        for bad in ["", "a/b", "a b", "a?b=c", "a:b", "../x", "x#y"] {
            assert_eq!(
                path_model(bad),
                Err(AiErrorCode::InvalidArgument),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn extracts_text_usage_and_completion() {
        let value = json!({
            "candidates": [{"content": {"parts": [{"text": "Hello "}, {"text": "[1]."}]}, "finishReason": "STOP"}],
            "usageMetadata": {"promptTokenCount": 7, "candidatesTokenCount": 2}
        });
        let mut text = String::new();
        let (usage, done) = extract(&value, &mut text).expect("extract");
        assert_eq!(text, "Hello [1].");
        assert!(done);
        assert_eq!(
            usage,
            Some(TokenUsage {
                input_tokens: Some(7),
                output_tokens: Some(2)
            })
        );
    }

    #[test]
    fn blocked_and_malformed_payloads_are_classified() {
        let mut text = String::new();
        assert_eq!(
            extract(
                &json!({"promptFeedback": {"blockReason": "SAFETY"}}),
                &mut text
            )
            .err(),
            Some(AiErrorCode::Filtered)
        );
        assert_eq!(
            extract(
                &json!({"candidates": [{"finishReason": "SAFETY"}]}),
                &mut text
            )
            .err(),
            Some(AiErrorCode::Filtered)
        );
        assert_eq!(
            extract(&json!({}), &mut text).err(),
            Some(AiErrorCode::InvalidResponse)
        );
        assert_eq!(
            extract(
                &json!({"error": {"status": "RESOURCE_EXHAUSTED"}}),
                &mut text
            )
            .err(),
            Some(AiErrorCode::RateLimit)
        );
    }
}
