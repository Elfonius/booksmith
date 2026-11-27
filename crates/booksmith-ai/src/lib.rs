//! `booksmith-ai`: the Assistant's **single network gate**.
//!
//! The HTTP client and the API-key store live only in this crate; no other crate pulls in an HTTP
//! client. Layout:
//!
//! - [`runtime::AiRuntime`]: while `Disabled` no client is built and provider creation is rejected.
//! - [`policy`]: URL policy (HTTPS, loopback/private-network exception, no redirects, single host).
//! - [`http`], [`sse`]: the single `reqwest` client (rustls), SSE parser.
//! - [`provider`] + [`openai`], [`anthropic`], [`gemini`]: the contract and three adapters (full response,
//!   streaming, cancellation, model list).
//! - [`secrets`]: Windows Credential Manager (`BookSmith/ai/<profile-id>`), `Secret` wrapper.
//! - [`prompt`], [`cite`], [`context`], [`answer`]: prompt builder, citation verifier, spoiler-bounded
//!   context interface and end-to-end answer generation.
//!
//! The error type is [`AiFailure`](provider::AiFailure): a stable code + optional HTTP status and a
//! short **key-free** provider text (diagnostic paths only). The chat path still returns the field-less
//! [`AiErrorCode`](booksmith_core::ai::AiErrorCode).

pub mod answer;
pub mod anthropic;
pub mod cite;
pub mod context;
pub mod gemini;
pub mod http;
pub mod models;
pub mod openai;
pub mod policy;
pub mod prompt;
pub mod provider;
pub mod runtime;
pub mod secrets;
pub mod session;
pub mod sse;

#[cfg(any(test, feature = "test-support"))]
pub mod testsupport;

#[cfg(test)]
mod net_tests;

pub use provider::AiFailure;
pub use runtime::AiRuntime;
pub use secrets::{Secret, SecretStore};
pub use tokio_util::sync::CancellationToken;
