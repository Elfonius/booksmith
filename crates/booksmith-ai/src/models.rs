//! Model list parsing (a single `GET {base}/models`; network only on a user action).
//!
//! Accepted envelopes:
//! - OpenAI-compatible: `{"data":[{"id":"model"}]}` and a bare `["model"]`
//! - Anthropic: `{"data":[{"id":"model"}]}`
//! - Gemini: `{"models":[{"name":"models/model"}]}`
//!
//! Names must be printable ASCII, 1..=200 bytes; the `models/` prefix (Gemini) is dropped.
//! Duplicate names are deduplicated preserving order; an empty list is valid (the UI falls back
//! to free text), a corrupt envelope returns `InvalidResponse`.

use booksmith_core::ai::AiErrorCode;
use serde_json::Value;

/// Maximum model names in the list (a defensive limit; the response is already bounded by [`crate::http::MAX_BODY_BYTES`]).
pub const MAX_MODELS: usize = 500;

pub fn parse_model_ids(value: &Value) -> Result<Vec<String>, AiErrorCode> {
    let array = value
        .get("data")
        .and_then(Value::as_array)
        .or_else(|| value.get("models").and_then(Value::as_array))
        .or_else(|| value.as_array())
        .ok_or(AiErrorCode::InvalidResponse)?;
    let mut out: Vec<String> = Vec::new();
    for item in array.iter().take(MAX_MODELS) {
        let name = item
            .as_str()
            .or_else(|| item.get("id").and_then(Value::as_str))
            .or_else(|| item.get("name").and_then(Value::as_str));
        let Some(name) = name else { continue };
        let name = name.strip_prefix("models/").unwrap_or(name).trim();
        let valid = !name.is_empty()
            && name.len() <= 200
            && name.bytes().all(|b| b.is_ascii_graphic())
            && !out.iter().any(|seen| seen == name);
        if valid {
            out.push(name.to_owned());
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn openai_data_array_and_bare_array_are_accepted() {
        assert_eq!(
            parse_model_ids(&json!({"data":[{"id":"deepseek-v4-pro"},{"id":"kimi-k3"}]})),
            Ok(vec!["deepseek-v4-pro".to_owned(), "kimi-k3".to_owned()])
        );
        assert_eq!(
            parse_model_ids(&json!(["alpha", "beta"])),
            Ok(vec!["alpha".to_owned(), "beta".to_owned()])
        );
    }

    #[test]
    fn anthropic_and_gemini_shapes_are_accepted() {
        assert_eq!(
            parse_model_ids(&json!({"data":[{"id":"claude-haiku-5-5"}]})),
            Ok(vec!["claude-haiku-5-5".to_owned()])
        );
        assert_eq!(
            parse_model_ids(&json!({"models":[{"name":"models/gemini-2.5-flash"}]})),
            Ok(vec!["gemini-2.5-flash".to_owned()])
        );
    }

    #[test]
    fn duplicates_are_removed_and_empty_lists_are_valid() {
        assert_eq!(
            parse_model_ids(&json!({"data":[{"id":"a"},{"id":"a"},{"id":"b"}]})),
            Ok(vec!["a".to_owned(), "b".to_owned()])
        );
        assert_eq!(parse_model_ids(&json!([])), Ok(Vec::new()));
        assert_eq!(parse_model_ids(&json!({"data":[]})), Ok(Vec::new()));
    }

    #[test]
    fn malformed_shapes_and_unsafe_names_are_skipped_or_rejected() {
        assert_eq!(
            parse_model_ids(&json!({"nope":[]})),
            Err(AiErrorCode::InvalidResponse)
        );
        assert_eq!(
            parse_model_ids(&json!("text")),
            Err(AiErrorCode::InvalidResponse)
        );
        assert_eq!(
            parse_model_ids(&json!({"data":[{"id":"ok"},{"id":"bad name"},{"id":""},{"noid":1}]})),
            Ok(vec!["ok".to_owned()])
        );
        let long = "x".repeat(201);
        assert_eq!(
            parse_model_ids(&json!({"data":[{"id":long}]})),
            Ok(Vec::new())
        );
    }
}
