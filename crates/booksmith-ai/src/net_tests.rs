//! Network-level tests: three adapters, error classes, cancellation, timeout, redirect ban and
//! "0 connections when disabled". **Only** the local loopback fake server (`testsupport`); no real network and
//! no real key.

use std::time::{Duration, Instant};

use booksmith_core::ai::{
    AiErrorCode, ChatMessage, ChatRole, CompletionRequest, ContextChunk, NetworkClass,
    ProviderFamily, ProviderProfile, TokenUsage,
};
use tokio_util::sync::CancellationToken;

use crate::answer::{list_models, run_completion, test_connection};
use crate::http::Timeouts;
use crate::prompt::build_chat_request;
use crate::provider::ChatEvent;
use crate::runtime::AiRuntime;
use crate::secrets::Secret;
use crate::testsupport::{Reply, TestServer};

const KEY: &str = "sk-synthetic-LOOPBACK-0000";
const LEAK_BODY: &str = r#"{"error":{"message":"your key sk-synthetic-LOOPBACK-0000 is bad"}}"#;

fn profile(family: ProviderFamily, origin: &str) -> ProviderProfile {
    let base_url = match family {
        ProviderFamily::OpenaiCompatible => format!("{origin}/v1"),
        _ => origin.to_owned(),
    };
    ProviderProfile {
        id: "loopback".to_owned(),
        label: "Loopback".to_owned(),
        family,
        base_url,
        model: "sample-model".to_owned(),
        timeout_secs: 30,
    }
}

fn opencode_profile(origin: &str, path: &str) -> ProviderProfile {
    ProviderProfile {
        base_url: format!("{origin}{path}"),
        ..profile(ProviderFamily::OpenaiCompatible, origin)
    }
}

fn conversation(id: &str) -> CompletionRequest {
    CompletionRequest {
        conversation_id: id.to_owned(),
        ..request()
    }
}

fn key() -> Option<Secret> {
    Some(Secret::new(KEY.to_owned()))
}

const CONVERSATION_A: &str = "0f5c8f1e-6d0d-4b2e-9b1a-7c3f2d4e5a6b";
const CONVERSATION_B: &str = "9a7b6c5d-4e3f-4a2b-8c1d-0e9f8a7b6c5d";

fn request() -> CompletionRequest {
    CompletionRequest {
        request_id: "req-1".to_owned(),
        conversation_id: CONVERSATION_A.to_owned(),
        provider_id: "loopback".to_owned(),
        system: None,
        messages: vec![ChatMessage {
            role: ChatRole::User,
            content: "Whom does Ahab hunt?".to_owned(),
        }],
        context: vec![ContextChunk {
            book_id: "b1".to_owned(),
            ord: 3,
            locator: "p. 3".to_owned(),
            text: "Kaptan Ahab bembeyaz balinanın peşindeydi.".to_owned(),
        }],
        memory: Vec::new(),
        max_tokens: Some(128),
        temperature: None,
    }
}

fn fast() -> AiRuntime {
    AiRuntime::enabled_with_timeouts(Timeouts {
        first_byte: Duration::from_millis(400),
        idle: Duration::from_millis(400),
    })
    .expect("runtime")
}

fn openai_json(text: &str) -> Reply {
    Reply::Json {
        status: 200,
        body: serde_json::json!({
            "model": "served-model",
            "choices": [{"message": {"role": "assistant", "content": text}, "finish_reason": "stop"}],
            "usage": {"prompt_tokens": 20, "completion_tokens": 5}
        })
        .to_string(),
    }
}

fn sse(events: &[&str]) -> Vec<Vec<u8>> {
    events.iter().map(|e| e.as_bytes().to_vec()).collect()
}

// ---------------------------------------------------------------- OpenAI-uyumlu

#[tokio::test]
async fn openai_complete_sends_a_minimal_request_and_verifies_citations() {
    let server =
        TestServer::start(|_| openai_json("Ahab hunts the white whale [1]. He also loved tea."))
            .await;
    let runtime = AiRuntime::enabled().expect("runtime");
    let profile = profile(ProviderFamily::OpenaiCompatible, &server.origin());

    let result = run_completion(
        &runtime,
        &profile,
        key(),
        &request(),
        &CancellationToken::new(),
    )
    .await
    .expect("completion");

    // Untagged (format-ignoring) model: a sourced sentence becomes text, an unsourced one becomes commentary; none is dropped.
    assert_eq!(
        result.text,
        "Ahab hunts the white whale [1].
He also loved tea."
    );
    assert_eq!(result.unverified_sentences, 0);
    assert_eq!(result.segments.len(), 2);
    assert_eq!(result.citations.len(), 1);
    assert_eq!(result.citations[0].book_id, "b1");
    assert_eq!(result.citations[0].locator, "p. 3");
    assert_eq!(result.model, "served-model");
    assert_eq!(
        result.usage,
        Some(TokenUsage {
            input_tokens: Some(20),
            output_tokens: Some(5)
        })
    );

    let seen = server.requests();
    assert_eq!(seen.len(), 1);
    let sent = &seen[0];
    assert_eq!(
        (sent.method.as_str(), sent.path.as_str()),
        ("POST", "/v1/chat/completions")
    );
    assert_eq!(
        sent.header("authorization"),
        Some(format!("Bearer {KEY}").as_str())
    );
    assert!(
        sent.header("user-agent")
            .is_some_and(|value| value.starts_with("BookSmith/")),
        "{:?}",
        sent.header("user-agent")
    );
    assert!(
        sent.header("x-opencode-session").is_none(),
        "the OpenCode header must not leak to other OpenAI-compatible endpoints"
    );
    assert!(sent.header("cookie").is_none() && sent.header("referer").is_none());
    let body: serde_json::Value = serde_json::from_slice(&sent.body).expect("json body");
    assert_eq!(body["model"], "sample-model");
    assert_eq!(body["stream"], false);
    assert_eq!(body["messages"][0]["role"], "system");
    assert!(
        !sent.body_text().contains(KEY),
        "the key never travels in the body"
    );
    assert!(!sent.body_text().contains("b1\""), "book id is not sent");
    assert_eq!(runtime.net_attempts(), 1);
}

#[tokio::test]
async fn openai_local_server_works_without_a_key() {
    let server = TestServer::start(|_| openai_json("ok")).await;
    let runtime = AiRuntime::enabled().expect("runtime");
    let profile = profile(ProviderFamily::OpenaiCompatible, &server.origin());
    let result = test_connection(&runtime, &profile, None, &CancellationToken::new())
        .await
        .expect("test connection");
    assert_eq!(result.model, "served-model");
    assert_eq!(result.network_class, NetworkClass::Local);
    assert!(server.requests()[0].header("authorization").is_none());
}

#[tokio::test]
async fn opencode_go_chat_keeps_one_session_per_conversation() {
    let server = TestServer::start(|_| openai_json("Ahab hunts the white whale [1].")).await;
    let runtime = AiRuntime::enabled().expect("runtime");
    let profile = opencode_profile(&server.origin(), "/inference/go/v1");
    let cancel = CancellationToken::new();

    // Two requests in the same conversation: the header stays the same (for prompt caching/routing).
    for _ in 0..2 {
        run_completion(
            &runtime,
            &profile,
            key(),
            &conversation(CONVERSATION_A),
            &cancel,
        )
        .await
        .expect("first conversation");
    }
    run_completion(
        &runtime,
        &profile,
        key(),
        &conversation(CONVERSATION_B),
        &cancel,
    )
    .await
    .expect("second conversation");

    let seen = server.requests();
    assert_eq!(seen.len(), 3);
    assert_eq!(seen[0].header("x-opencode-session"), Some(CONVERSATION_A));
    assert_eq!(seen[1].header("x-opencode-session"), Some(CONVERSATION_A));
    assert_eq!(seen[2].header("x-opencode-session"), Some(CONVERSATION_B));
    assert_ne!(
        seen[0].header("x-opencode-session"),
        seen[2].header("x-opencode-session"),
        "a different conversation gets a different session id"
    );
    for request in &seen {
        assert_eq!(
            (request.method.as_str(), request.path.as_str()),
            ("POST", "/inference/go/v1/chat/completions")
        );
        assert!(
            request
                .header("user-agent")
                .is_some_and(|value| value.starts_with("BookSmith/")),
            "{:?}",
            request.header("user-agent")
        );
    }
}

#[tokio::test]
async fn opencode_go_models_and_connection_test_share_the_app_session() {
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
            openai_json("ok")
        }
    })
    .await;
    let runtime = AiRuntime::enabled().expect("runtime");
    let profile = opencode_profile(&server.origin(), "/inference/go/v1");
    let cancel = CancellationToken::new();
    let app_session = runtime.app_session_id().expect("enabled").to_owned();

    test_connection(&runtime, &profile, key(), &cancel)
        .await
        .expect("test connection");
    let models = list_models(&runtime, &profile, key(), &cancel)
        .await
        .expect("models");
    assert_eq!(models, vec!["deepseek-v4-pro", "kimi-k3"]);
    test_connection(&runtime, &profile, key(), &cancel)
        .await
        .expect("second test connection");

    let seen = server.requests();
    assert_eq!(seen.len(), 3);
    for request in &seen {
        assert_eq!(
            request.header("x-opencode-session"),
            Some(app_session.as_str()),
            "{} {}",
            request.method,
            request.path
        );
    }
    assert_eq!(
        (seen[1].method.as_str(), seen[1].path.as_str()),
        ("GET", "/inference/go/v1/models")
    );
}

#[tokio::test]
async fn the_old_zen_go_path_is_still_recognized_as_opencode_go() {
    let server = TestServer::start(|_| openai_json("ok")).await;
    let runtime = AiRuntime::enabled().expect("runtime");
    let profile = opencode_profile(&server.origin(), "/zen/go/v1");
    run_completion(
        &runtime,
        &profile,
        key(),
        &conversation(CONVERSATION_A),
        &CancellationToken::new(),
    )
    .await
    .expect("legacy path");

    let sent = &server.requests()[0];
    assert_eq!(sent.path, "/zen/go/v1/chat/completions");
    assert_eq!(sent.header("x-opencode-session"), Some(CONVERSATION_A));
}

#[tokio::test]
async fn other_provider_paths_never_receive_the_opencode_session_header() {
    let server = TestServer::start(|request| {
        if request.path.ends_with("/models") {
            Reply::Json {
                status: 200,
                body: serde_json::json!({"data": [{"id": "sample-model"}]}).to_string(),
            }
        } else {
            openai_json("ok")
        }
    })
    .await;
    let runtime = AiRuntime::enabled().expect("runtime");
    let profile = profile(ProviderFamily::OpenaiCompatible, &server.origin());
    let cancel = CancellationToken::new();

    run_completion(&runtime, &profile, key(), &request(), &cancel)
        .await
        .expect("completion");
    test_connection(&runtime, &profile, key(), &cancel)
        .await
        .expect("test connection");
    list_models(&runtime, &profile, key(), &cancel)
        .await
        .expect("models");

    let seen = server.requests();
    assert_eq!(seen.len(), 3);
    for request in &seen {
        assert!(
            request.header("x-opencode-session").is_none(),
            "{} {} leaked the OpenCode header",
            request.method,
            request.path
        );
    }
}

#[tokio::test]
async fn openai_stream_handles_pings_split_utf8_usage_and_done() {
    // "ş" (C5 9F) and "İ" (C4 B0) are each split in two across network chunks.
    let first = "data: {\"model\":\"m\",\"choices\":[{\"delta\":{\"content\":\"Ka\u{15f}\"}}]}\n\n"
        .as_bytes();
    let cut = first.iter().position(|&b| b == 0xC5).expect("lead byte") + 1;
    let chunks = vec![
        b": keep-alive\n\n".to_vec(),
        first[..cut].to_vec(),
        first[cut..].to_vec(),
        b"data: {\"choices\":[{\"delta\":{\"content\":\"ptan [1].\"},\"finish_reason\":\"stop\"}]}\n\n".to_vec(),
        b"data: {\"choices\":[],\"usage\":{\"prompt_tokens\":11,\"completion_tokens\":3}}\n\n".to_vec(),
        b"data: [DONE]\n\n".to_vec(),
    ];
    let server = TestServer::start(move |_| Reply::Sse {
        status: 200,
        chunks: chunks.clone(),
        gap: Duration::from_millis(5),
    })
    .await;
    let runtime = AiRuntime::enabled().expect("runtime");
    let provider = runtime
        .provider(
            &profile(ProviderFamily::OpenaiCompatible, &server.origin()),
            key(),
        )
        .expect("provider");
    let chat = build_chat_request(&request());
    let mut events = Vec::new();
    let mut sink = |event: ChatEvent| events.push(event);
    let response = provider
        .stream(&chat, &CancellationToken::new(), &mut sink)
        .await
        .expect("stream");
    assert_eq!(response.text, "Kaşptan [1].");
    assert_eq!(
        response.usage,
        Some(TokenUsage {
            input_tokens: Some(11),
            output_tokens: Some(3)
        })
    );
    assert!(events.contains(&ChatEvent::Delta("Kaş".to_owned())));
    let body: serde_json::Value = serde_json::from_slice(&server.requests()[0].body).expect("json");
    assert_eq!(body["stream"], true);
    assert_eq!(body["stream_options"]["include_usage"], true);
}

#[tokio::test]
async fn openai_truncated_and_in_band_error_streams_are_classified() {
    let truncated = TestServer::start(|_| Reply::Sse {
        status: 200,
        chunks: sse(&["data: {\"choices\":[{\"delta\":{\"content\":\"half\"}}]}\n\n"]),
        gap: Duration::from_millis(1),
    })
    .await;
    let runtime = AiRuntime::enabled().expect("runtime");
    let chat = build_chat_request(&request());
    let provider = runtime
        .provider(
            &profile(ProviderFamily::OpenaiCompatible, &truncated.origin()),
            key(),
        )
        .expect("provider");
    let mut sink = |_: ChatEvent| {};
    let result = provider
        .stream(&chat, &CancellationToken::new(), &mut sink)
        .await;
    assert_eq!(
        result.err(),
        Some(AiErrorCode::InvalidResponse),
        "no completion marker"
    );

    let errored = TestServer::start(|_| Reply::Sse {
        status: 200,
        chunks: sse(&[
            "data: {\"choices\":[{\"delta\":{\"content\":\"x\"}}]}\n\n",
            "data: {\"error\":{\"type\":\"rate_limit_error\",\"message\":\"sk-synthetic-LOOPBACK-0000\"}}\n\n",
        ]),
        gap: Duration::from_millis(1),
    })
    .await;
    let provider = runtime
        .provider(
            &profile(ProviderFamily::OpenaiCompatible, &errored.origin()),
            key(),
        )
        .expect("provider");
    let result = provider
        .stream(&chat, &CancellationToken::new(), &mut sink)
        .await;
    assert_eq!(result.err(), Some(AiErrorCode::RateLimit));
}

// -------------------------------------------------------------------- Anthropic

#[tokio::test]
async fn anthropic_complete_uses_native_headers_and_body_shape() {
    let server = TestServer::start(|_| Reply::Json {
        status: 200,
        body: serde_json::json!({
            "type": "message", "model": "served-claude",
            "content": [{"type": "text", "text": "Ahab hunts the whale [1]."}],
            "usage": {"input_tokens": 30, "output_tokens": 6}
        })
        .to_string(),
    })
    .await;
    let runtime = AiRuntime::enabled().expect("runtime");
    let result = run_completion(
        &runtime,
        &profile(ProviderFamily::Anthropic, &server.origin()),
        key(),
        &request(),
        &CancellationToken::new(),
    )
    .await
    .expect("completion");
    assert_eq!(result.text, "Ahab hunts the whale [1].");
    assert_eq!(result.model, "served-claude");

    let sent = &server.requests()[0];
    assert_eq!(sent.path, "/v1/messages");
    assert_eq!(sent.header("x-api-key"), Some(KEY));
    assert_eq!(sent.header("anthropic-version"), Some("2023-06-01"));
    assert!(sent.header("authorization").is_none());
    assert!(sent.header("x-opencode-session").is_none());
    let body: serde_json::Value = serde_json::from_slice(&sent.body).expect("json");
    assert_eq!(body["max_tokens"], 128);
    assert!(
        body["system"]
            .as_str()
            .expect("system")
            .contains("NOT_FOUND")
    );
    assert_eq!(body["messages"][0]["role"], "user");
    assert!(!sent.body_text().contains(KEY));
}

#[tokio::test]
async fn anthropic_stream_follows_the_event_sequence_and_in_band_errors() {
    let ok_events = [
        "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"model\":\"m\",\"usage\":{\"input_tokens\":25}}}\n\n",
        "event: ping\ndata: {\"type\":\"ping\"}\n\n",
        "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n",
        "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"Hello \"}}\n\n",
        "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"[1].\"}}\n\n",
        "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":4}}\n\n",
        "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n",
    ];
    let server = TestServer::start(move |_| Reply::Sse {
        status: 200,
        chunks: sse(&ok_events),
        gap: Duration::from_millis(2),
    })
    .await;
    let runtime = AiRuntime::enabled().expect("runtime");
    let chat = build_chat_request(&request());
    let provider = runtime
        .provider(&profile(ProviderFamily::Anthropic, &server.origin()), key())
        .expect("provider");
    let mut sink = |_: ChatEvent| {};
    let response = provider
        .stream(&chat, &CancellationToken::new(), &mut sink)
        .await
        .expect("stream");
    assert_eq!(response.text, "Hello [1].");
    assert_eq!(
        response.usage,
        Some(TokenUsage {
            input_tokens: Some(25),
            output_tokens: Some(4)
        })
    );

    let overloaded = TestServer::start(|_| Reply::Sse {
        status: 200,
        chunks: sse(&[
            "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"a\"}}\n\n",
            "event: error\ndata: {\"type\":\"error\",\"error\":{\"type\":\"overloaded_error\",\"message\":\"Overloaded\"}}\n\n",
        ]),
        gap: Duration::from_millis(2),
    })
    .await;
    let provider = runtime
        .provider(
            &profile(ProviderFamily::Anthropic, &overloaded.origin()),
            key(),
        )
        .expect("provider");
    let result = provider
        .stream(&chat, &CancellationToken::new(), &mut sink)
        .await;
    assert_eq!(result.err(), Some(AiErrorCode::Server));
}

#[tokio::test]
async fn opencode_go_anthropic_sends_session_ua_and_single_v1_messages_path() {
    let server = TestServer::start(|request| {
        if request.path.ends_with("/models") {
            Reply::Json {
                status: 200,
                body: serde_json::json!({
                    "data": [{"id": "minimax-m2.5"}, {"id": "claude-haiku-5-5"}]
                })
                .to_string(),
            }
        } else {
            Reply::Json {
                status: 200,
                body: serde_json::json!({
                    "type": "message",
                    "model": "minimax-m2.5",
                    "content": [{"type": "text", "text": "Ahab hunts the whale [1]."}],
                    "usage": {"input_tokens": 18, "output_tokens": 6}
                })
                .to_string(),
            }
        }
    })
    .await;
    let runtime = AiRuntime::enabled().expect("runtime");
    let profile = ProviderProfile {
        base_url: format!("{}/inference/go/v1", server.origin()),
        ..profile(ProviderFamily::Anthropic, &server.origin())
    };
    let cancel = CancellationToken::new();
    let app_session = runtime.app_session_id().expect("enabled").to_owned();

    // Two requests in the same conversation: same x-opencode-session, no double v1, BookSmith/ UA.
    for _ in 0..2 {
        let result = run_completion(
            &runtime,
            &profile,
            key(),
            &conversation(CONVERSATION_A),
            &cancel,
        )
        .await
        .expect("completion A");
        assert_eq!(result.text, "Ahab hunts the whale [1].");
    }
    run_completion(
        &runtime,
        &profile,
        key(),
        &conversation(CONVERSATION_B),
        &cancel,
    )
    .await
    .expect("completion B");
    test_connection(&runtime, &profile, key(), &cancel)
        .await
        .expect("test connection");
    let models = list_models(&runtime, &profile, key(), &cancel)
        .await
        .expect("models");
    assert_eq!(models, vec!["minimax-m2.5", "claude-haiku-5-5"]);

    // The stream path also uses the same session header and the single `/v1/messages` path.
    let provider = runtime.provider(&profile, key()).expect("provider");
    let mut sink = |_: ChatEvent| {};
    let _ = provider
        .stream(
            &build_chat_request(&conversation(CONVERSATION_A)),
            &cancel,
            &mut sink,
        )
        .await;

    let seen = server.requests();
    assert_eq!(seen.len(), 6);
    assert_eq!(seen[0].path, "/inference/go/v1/messages");
    assert_eq!(seen[1].path, "/inference/go/v1/messages");
    assert_eq!(seen[2].path, "/inference/go/v1/messages");
    assert_eq!(seen[3].path, "/inference/go/v1/messages");
    assert_eq!(seen[4].path, "/inference/go/v1/models");
    assert_eq!(seen[5].path, "/inference/go/v1/messages");

    assert_eq!(seen[0].header("x-opencode-session"), Some(CONVERSATION_A));
    assert_eq!(seen[1].header("x-opencode-session"), Some(CONVERSATION_A));
    assert_eq!(seen[2].header("x-opencode-session"), Some(CONVERSATION_B));
    assert_eq!(
        seen[3].header("x-opencode-session"),
        Some(app_session.as_str())
    );
    assert_eq!(
        seen[4].header("x-opencode-session"),
        Some(app_session.as_str())
    );
    assert_eq!(seen[5].header("x-opencode-session"), Some(CONVERSATION_A));

    for req in &seen {
        assert!(!req.path.contains("/v1/v1"), "double v1 in {}", req.path);
        assert_eq!(req.header("x-api-key"), Some(KEY));
        assert_eq!(req.header("anthropic-version"), Some("2023-06-01"));
        assert!(
            req.header("user-agent")
                .is_some_and(|value| value.starts_with("BookSmith/")),
            "{:?}",
            req.header("user-agent")
        );
    }
}

#[tokio::test]
async fn anthropic_with_v1_base_never_produces_double_v1_or_leaks_opencode_header() {
    let server = TestServer::start(|_| Reply::Json {
        status: 200,
        body: serde_json::json!({
            "type": "message",
            "model": "served-claude",
            "content": [{"type": "text", "text": "Ahab hunts the whale [1]."}]
        })
        .to_string(),
    })
    .await;
    let runtime = AiRuntime::enabled().expect("runtime");
    let profile = ProviderProfile {
        base_url: format!("{}/v1", server.origin()),
        ..profile(ProviderFamily::Anthropic, &server.origin())
    };
    run_completion(
        &runtime,
        &profile,
        key(),
        &request(),
        &CancellationToken::new(),
    )
    .await
    .expect("completion");

    let sent = &server.requests()[0];
    assert_eq!(sent.path, "/v1/messages");
    assert!(sent.header("x-opencode-session").is_none());
}

// ----------------------------------------------------------------------- Gemini

#[tokio::test]
async fn gemini_keeps_the_key_in_a_header_not_in_the_url() {
    let server = TestServer::start(|_| Reply::Json {
        status: 200,
        body: serde_json::json!({
            "candidates": [{"content": {"parts": [{"text": "Ahab hunts the whale [1]."}]}, "finishReason": "STOP"}],
            "usageMetadata": {"promptTokenCount": 14, "candidatesTokenCount": 7},
            "modelVersion": "served-gemini"
        })
        .to_string(),
    })
    .await;
    let runtime = AiRuntime::enabled().expect("runtime");
    let result = run_completion(
        &runtime,
        &profile(ProviderFamily::Gemini, &server.origin()),
        key(),
        &request(),
        &CancellationToken::new(),
    )
    .await
    .expect("completion");
    assert_eq!(result.text, "Ahab hunts the whale [1].");
    assert_eq!(result.model, "served-gemini");

    let sent = &server.requests()[0];
    assert_eq!(sent.path, "/v1beta/models/sample-model:generateContent");
    assert_eq!(sent.header("x-goog-api-key"), Some(KEY));
    assert!(sent.header("x-opencode-session").is_none());
    assert!(!sent.path.contains(KEY) && !sent.path.contains("key="));
    let body: serde_json::Value = serde_json::from_slice(&sent.body).expect("json");
    assert_eq!(body["contents"][0]["role"], "user");
    assert!(
        body["systemInstruction"]["parts"][0]["text"]
            .as_str()
            .is_some()
    );
    assert_eq!(body["generationConfig"]["maxOutputTokens"], 128);
}

#[tokio::test]
async fn gemini_stream_collects_chunks_until_the_finish_reason() {
    let server = TestServer::start(|_| Reply::Sse {
        status: 200,
        chunks: sse(&[
            "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"Hello \"}]}}]}\n\n",
            "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"[1].\"}]},\"finishReason\":\"STOP\"}],\"usageMetadata\":{\"promptTokenCount\":3,\"candidatesTokenCount\":2}}\n\n",
        ]),
        gap: Duration::from_millis(2),
    })
    .await;
    let runtime = AiRuntime::enabled().expect("runtime");
    let provider = runtime
        .provider(&profile(ProviderFamily::Gemini, &server.origin()), key())
        .expect("provider");
    let mut sink = |_: ChatEvent| {};
    let response = provider
        .stream(
            &build_chat_request(&request()),
            &CancellationToken::new(),
            &mut sink,
        )
        .await
        .expect("stream");
    assert_eq!(response.text, "Hello [1].");
    assert_eq!(
        server.requests()[0].path,
        "/v1beta/models/sample-model:streamGenerateContent?alt=sse"
    );
}

// ------------------------------------------------------------------ hata modeli

#[tokio::test]
async fn http_statuses_map_to_classes_and_error_bodies_are_never_surfaced() {
    let cases = [
        (401, AiErrorCode::Auth),
        (403, AiErrorCode::Auth),
        (429, AiErrorCode::RateLimit),
        (402, AiErrorCode::Quota),
        (400, AiErrorCode::BadRequest),
        (404, AiErrorCode::BadRequest),
        (500, AiErrorCode::Server),
        (503, AiErrorCode::Server),
        (529, AiErrorCode::Server),
    ];
    let runtime = AiRuntime::enabled().expect("runtime");
    for (status, expected) in cases {
        let server = TestServer::start(move |_| Reply::Json {
            status,
            body: LEAK_BODY.to_owned(),
        })
        .await;
        let profile = profile(ProviderFamily::OpenaiCompatible, &server.origin());
        let error = run_completion(
            &runtime,
            &profile,
            key(),
            &request(),
            &CancellationToken::new(),
        )
        .await
        .expect_err("error");
        assert_eq!(error, expected, "status {status}");
        for printed in [
            format!("{error}"),
            format!("{error:?}"),
            error.message().to_owned(),
        ] {
            assert!(
                !printed.contains("sk-synthetic") && !printed.contains("127.0.0.1"),
                "{printed}"
            );
        }
    }
}

#[tokio::test]
async fn malformed_success_bodies_are_invalid_responses() {
    let runtime = AiRuntime::enabled().expect("runtime");
    for body in ["not json", "{}", "{\"choices\":[]}", "[]"] {
        let server = TestServer::start(move |_| Reply::Json {
            status: 200,
            body: body.to_owned(),
        })
        .await;
        let profile = profile(ProviderFamily::OpenaiCompatible, &server.origin());
        let error = run_completion(
            &runtime,
            &profile,
            key(),
            &request(),
            &CancellationToken::new(),
        )
        .await
        .err();
        assert_eq!(error, Some(AiErrorCode::InvalidResponse), "{body}");
    }
}

#[tokio::test]
async fn unreachable_endpoint_is_a_network_error() {
    // A port is taken and immediately released: nobody is listening.
    let port = {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        listener.local_addr().expect("addr").port()
    };
    let runtime = AiRuntime::enabled().expect("runtime");
    let profile = profile(
        ProviderFamily::OpenaiCompatible,
        &format!("http://127.0.0.1:{port}"),
    );
    let error = run_completion(
        &runtime,
        &profile,
        key(),
        &request(),
        &CancellationToken::new(),
    )
    .await
    .err();
    assert_eq!(error, Some(AiErrorCode::Network));
}

#[tokio::test]
async fn silent_server_times_out_and_stalled_streams_hit_the_idle_timeout() {
    let silent = TestServer::start(|_| Reply::Hang).await;
    let runtime = fast();
    let started = Instant::now();
    let error = run_completion(
        &runtime,
        &profile(ProviderFamily::OpenaiCompatible, &silent.origin()),
        key(),
        &request(),
        &CancellationToken::new(),
    )
    .await
    .err();
    assert_eq!(error, Some(AiErrorCode::Timeout));
    assert!(started.elapsed() < Duration::from_secs(3));

    // Headers and the first event arrive, then the stream stalls.
    let stalled = TestServer::start(|_| Reply::Sse {
        status: 200,
        chunks: sse(&[
            "data: {\"choices\":[{\"delta\":{\"content\":\"a\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"b\"}}]}\n\n",
        ]),
        gap: Duration::from_secs(5),
    })
    .await;
    let provider = runtime
        .provider(
            &profile(ProviderFamily::OpenaiCompatible, &stalled.origin()),
            key(),
        )
        .expect("provider");
    let mut sink = |_: ChatEvent| {};
    let result = provider
        .stream(
            &build_chat_request(&request()),
            &CancellationToken::new(),
            &mut sink,
        )
        .await;
    assert_eq!(result.err(), Some(AiErrorCode::Timeout));
}

#[tokio::test]
async fn cancellation_drops_the_request_within_300_ms() {
    let silent = TestServer::start(|_| Reply::Hang).await;
    let runtime = AiRuntime::enabled().expect("runtime");
    let cancel = CancellationToken::new();
    let trigger = cancel.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(50)).await;
        trigger.cancel();
    });
    let started = Instant::now();
    let error = run_completion(
        &runtime,
        &profile(ProviderFamily::OpenaiCompatible, &silent.origin()),
        key(),
        &request(),
        &cancel,
    )
    .await
    .err();
    assert_eq!(error, Some(AiErrorCode::Cancelled));
    let elapsed = started.elapsed();
    assert!(
        elapsed < Duration::from_millis(300),
        "cancel took {elapsed:?}"
    );

    // With an already-cancelled token the request never starts.
    let before = runtime.net_attempts();
    let cancelled = CancellationToken::new();
    cancelled.cancel();
    let error = run_completion(
        &runtime,
        &profile(ProviderFamily::OpenaiCompatible, &silent.origin()),
        key(),
        &request(),
        &cancelled,
    )
    .await
    .err();
    assert_eq!(error, Some(AiErrorCode::Cancelled));
    assert_eq!(runtime.net_attempts(), before);
}

#[tokio::test]
async fn cancellation_mid_stream_stops_the_stream() {
    let slow = TestServer::start(|_| Reply::Sse {
        status: 200,
        chunks: sse(&[
            "data: {\"choices\":[{\"delta\":{\"content\":\"a\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"b\"}}]}\n\n",
        ]),
        gap: Duration::from_secs(5),
    })
    .await;
    let runtime = AiRuntime::enabled().expect("runtime");
    let provider = runtime
        .provider(
            &profile(ProviderFamily::OpenaiCompatible, &slow.origin()),
            key(),
        )
        .expect("provider");
    let cancel = CancellationToken::new();
    let trigger = cancel.clone();
    let mut sink = move |event: ChatEvent| {
        if matches!(event, ChatEvent::Delta(_)) {
            trigger.cancel();
        }
    };
    let started = Instant::now();
    let result = provider
        .stream(&build_chat_request(&request()), &cancel, &mut sink)
        .await;
    assert_eq!(result.err(), Some(AiErrorCode::Cancelled));
    assert!(started.elapsed() < Duration::from_millis(500));
}

// ------------------------------------------------------------------- network gate

#[tokio::test]
async fn redirects_are_never_followed() {
    let target = TestServer::start(|_| openai_json("should never be reached")).await;
    let location = format!("{}/v1/chat/completions", target.origin());
    let redirector = TestServer::start(move |_| Reply::Redirect {
        status: 307,
        location: location.clone(),
    })
    .await;
    let runtime = AiRuntime::enabled().expect("runtime");
    let error = run_completion(
        &runtime,
        &profile(ProviderFamily::OpenaiCompatible, &redirector.origin()),
        key(),
        &request(),
        &CancellationToken::new(),
    )
    .await
    .err();
    assert_eq!(error, Some(AiErrorCode::PolicyBlocked));
    assert_eq!(target.connections(), 0, "no other host is contacted");
    assert_eq!(redirector.connections(), 1);
}

#[tokio::test]
async fn disabled_runtime_never_opens_a_connection() {
    let server = TestServer::start(|_| openai_json("never")).await;
    let runtime = AiRuntime::disabled();
    let cancel = CancellationToken::new();
    for family in [
        ProviderFamily::OpenaiCompatible,
        ProviderFamily::Anthropic,
        ProviderFamily::Gemini,
    ] {
        let profile = profile(family, &server.origin());
        let completion = run_completion(&runtime, &profile, key(), &request(), &cancel)
            .await
            .err();
        assert_eq!(completion, Some(AiErrorCode::Disabled), "{family:?}");
        let test = test_connection(&runtime, &profile, key(), &cancel)
            .await
            .err();
        assert_eq!(
            test.map(|failure| failure.code),
            Some(AiErrorCode::Disabled),
            "{family:?}"
        );
    }
    assert_eq!(
        server.connections(),
        0,
        "Disabled must not even open a TCP connection"
    );
    assert!(server.requests().is_empty());
    assert_eq!(runtime.net_attempts(), 0);
}

#[tokio::test]
async fn only_the_selected_endpoint_is_contacted() {
    let chosen = TestServer::start(|_| openai_json("ok")).await;
    let bystander = TestServer::start(|_| openai_json("ok")).await;
    let runtime = AiRuntime::enabled().expect("runtime");
    let profile = profile(ProviderFamily::OpenaiCompatible, &chosen.origin());
    test_connection(&runtime, &profile, None, &CancellationToken::new())
        .await
        .expect("test connection");
    assert_eq!(chosen.connections(), 1);
    assert_eq!(bystander.connections(), 0);
}

// ---------------------------------------------------------- model list (single GET)

#[tokio::test]
async fn list_models_makes_one_get_with_bearer_and_parses_the_openai_shape() {
    let server = TestServer::start(|_| Reply::Json {
        status: 200,
        body: serde_json::json!({
            "object": "list",
            "data": [{"id": "deepseek-v4-pro"}, {"id": "kimi-k3"}]
        })
        .to_string(),
    })
    .await;
    let runtime = AiRuntime::enabled().expect("runtime");
    let profile = profile(ProviderFamily::OpenaiCompatible, &server.origin());

    let models = list_models(&runtime, &profile, key(), &CancellationToken::new())
        .await
        .expect("models");
    assert_eq!(models, vec!["deepseek-v4-pro", "kimi-k3"]);

    let seen = server.requests();
    assert_eq!(seen.len(), 1, "exactly one GET");
    assert_eq!(
        (seen[0].method.as_str(), seen[0].path.as_str()),
        ("GET", "/v1/models")
    );
    assert_eq!(
        seen[0].header("authorization"),
        Some("Bearer sk-synthetic-LOOPBACK-0000")
    );
    assert_eq!(server.connections(), 1);
}

#[tokio::test]
async fn list_models_accepts_a_bare_array() {
    let server = TestServer::start(|_| Reply::Json {
        status: 200,
        body: r#"["alpha","beta"]"#.to_owned(),
    })
    .await;
    let runtime = AiRuntime::enabled().expect("runtime");
    let profile = profile(ProviderFamily::OpenaiCompatible, &server.origin());
    let models = list_models(&runtime, &profile, key(), &CancellationToken::new())
        .await
        .expect("models");
    assert_eq!(models, vec!["alpha", "beta"]);
}

#[tokio::test]
async fn list_models_error_keeps_the_status_and_redacts_the_key() {
    let server = TestServer::start(|_| Reply::Json {
        status: 404,
        body: LEAK_BODY.to_owned(),
    })
    .await;
    let runtime = AiRuntime::enabled().expect("runtime");
    let profile = profile(ProviderFamily::OpenaiCompatible, &server.origin());
    let failure = list_models(&runtime, &profile, key(), &CancellationToken::new())
        .await
        .expect_err("must fail");
    assert_eq!(failure.code, AiErrorCode::BadRequest);
    assert_eq!(failure.status, Some(404));
    let detail = failure.detail.expect("detail");
    assert!(detail.contains("is bad"), "{detail}");
    assert!(!detail.contains("sk-synthetic"), "{detail}");
}

#[tokio::test]
async fn test_connection_reports_the_provider_status_and_message() {
    let server = TestServer::start(|_| Reply::Json {
        status: 400,
        body: r#"{"error":{"message":"Unsupported parameter: max_tokens","type":"invalid_request_error"}}"#
            .to_owned(),
    })
    .await;
    let runtime = AiRuntime::enabled().expect("runtime");
    let profile = profile(ProviderFamily::OpenaiCompatible, &server.origin());
    let failure = test_connection(&runtime, &profile, key(), &CancellationToken::new())
        .await
        .expect_err("must fail");
    assert_eq!(failure.code, AiErrorCode::BadRequest);
    assert_eq!(failure.status, Some(400));
    assert_eq!(
        failure.detail.as_deref(),
        Some("Unsupported parameter: max_tokens")
    );
}

// ---------------------------------------------------------- dependency gate

/// The HTTP client and the key store live only in this crate.
/// No other workspace member may depend directly on these packages (red in CI).
#[test]
fn only_booksmith_ai_may_depend_on_http_clients_or_credential_stores() {
    const GATED: [&str; 10] = [
        "reqwest",
        "ureq",
        "hyper",
        "isahc",
        "surf",
        "attohttpc",
        "minreq",
        "keyring",
        "keyring-core",
        "windows-native-keyring-store",
    ];
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let mut manifests = vec![root.join("src-tauri").join("Cargo.toml")];
    for entry in std::fs::read_dir(root.join("crates")).expect("crates dir") {
        let dir = entry.expect("entry").path();
        if dir.file_name().is_some_and(|name| name != "booksmith-ai") {
            manifests.push(dir.join("Cargo.toml"));
        }
    }
    assert!(manifests.len() >= 5, "workspace members were not found");
    for manifest in manifests {
        let text = std::fs::read_to_string(&manifest).expect("manifest");
        for line in text.lines().map(str::trim) {
            for name in GATED {
                let declares = line.starts_with(&format!("{name} "))
                    || line.starts_with(&format!("{name}="))
                    || line.starts_with(&format!("{name}."))
                    || line == format!("[dependencies.{name}]")
                    || line == format!("[dev-dependencies.{name}]");
                assert!(
                    !declares,
                    "{} must not depend on {name}",
                    manifest.display()
                );
            }
        }
    }
}

// ------------------------------------------------------------- Chat mode

fn chat_request_with_memory() -> CompletionRequest {
    use booksmith_core::ai::{MemoryChunk, SourceKind};
    let mut req = request();
    req.messages = vec![
        ChatMessage {
            role: ChatRole::User,
            content: "Whom does Ahab hunt?".to_owned(),
        },
        ChatMessage {
            role: ChatRole::Assistant,
            content: "<text>Ahab hunts the whale [1].</text>".to_owned(),
        },
        ChatMessage {
            role: ChatRole::User,
            content: "Why does he do it, do you think?".to_owned(),
        },
    ];
    req.memory = vec![MemoryChunk {
        kind: SourceKind::OtherBook,
        book_id: "b2".to_owned(),
        ord: 4,
        locator: "5".to_owned(),
        label: "Othello".to_owned(),
        ref_id: Some("ann-77".to_owned()),
        text: "Jealousy poisons the mind.".to_owned(),
    }];
    req
}

const TAGGED_REPLY: &str = "<text>Ahab pursues the whale [1: \"bembeyaz balinanın peşindeydi\"].</text>\n\
<memory>In Othello you marked how jealousy poisons the mind [2].</memory>\n\
<view>I think obsession feeds on itself.</view>\n\
<ask>Do you see Ahab as wronged or as a tyrant?</ask>";

#[tokio::test]
async fn chat_mode_round_trip_works_on_both_provider_families_and_sends_labelled_memory() {
    let openai = TestServer::start(|_| openai_json(TAGGED_REPLY)).await;
    let anthropic = TestServer::start(|_| Reply::Json {
        status: 200,
        body: serde_json::json!({
            "type": "message", "model": "served-claude",
            "content": [{"type": "text", "text": TAGGED_REPLY}],
            "usage": {"input_tokens": 30, "output_tokens": 6}
        })
        .to_string(),
    })
    .await;
    for (family, server) in [
        (ProviderFamily::OpenaiCompatible, &openai),
        (ProviderFamily::Anthropic, &anthropic),
    ] {
        let runtime = AiRuntime::enabled().expect("runtime");
        let result = run_completion(
            &runtime,
            &profile(family, &server.origin()),
            key(),
            &chat_request_with_memory(),
            &CancellationToken::new(),
        )
        .await
        .expect("completion");
        let kinds: Vec<_> = result
            .segments
            .iter()
            .map(|s| (s.kind, s.verified))
            .collect();
        assert_eq!(
            kinds,
            vec![
                (booksmith_core::ai::AnswerKind::Text, true),
                (booksmith_core::ai::AnswerKind::Memory, true),
                (booksmith_core::ai::AnswerKind::Comment, true),
                (booksmith_core::ai::AnswerKind::Question, true),
            ]
        );
        assert_eq!(result.citations.len(), 2);
        assert_eq!(result.citations[1].label.as_deref(), Some("Othello"));
        assert_eq!(result.citations[1].ref_id.as_deref(), Some("ann-77"));
        assert!(!result.not_found);

        let sent = &server.requests()[0];
        let body = sent.body_text();
        assert!(body.contains("kind=\\\"other-book\\\""), "{body}");
        assert!(body.contains("label=\\\"Othello\\\""), "{body}");
        assert!(
            !body.contains("ann-77") && !body.contains("b2\\\""),
            "internal ids stay local"
        );
        assert!(
            !body.contains("hunts the whale [1]"),
            "old citation numbers are stripped from history"
        );
        assert!(
            body.contains("<text>Ahab hunts the whale.</text>"),
            "{body}"
        );
    }
}
