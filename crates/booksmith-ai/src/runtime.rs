//! `AiRuntime`: the open/closed state of the network gate.
//!
//! While `Disabled`, the HTTP client is **not built** and even creating a provider is rejected
//! ([`AiErrorCode::Disabled`]); so there is no way to reach the network while it is off. `Enabled`
//! is built only via [`AiRuntime::enabled`]. Even when on, each provider connects only to the
//! endpoint in the profile (`policy::Endpoint`).

use std::sync::Arc;

use booksmith_core::ai::{AiErrorCode, NetworkClass, ProviderFamily, ProviderProfile};

use crate::anthropic::AnthropicProvider;
use crate::gemini::GeminiProvider;
use crate::http::{HttpClient, Timeouts};
use crate::openai::OpenAiProvider;
use crate::policy::Endpoint;
use crate::provider::{Provider, Target};
use crate::secrets::Secret;

#[derive(Clone)]
pub enum AiRuntime {
    /// `apprentice.enabled = false`: no client, no provider, no network.
    Disabled,
    Enabled {
        client: Arc<HttpClient>,
        /// Timeout override for tests; `None` in production (the profile decides).
        timeouts: Option<Timeouts>,
        /// A random UUID per app session; for `/models` and the connection test.
        app_session: Arc<str>,
    },
}

impl AiRuntime {
    pub fn disabled() -> Self {
        Self::Disabled
    }

    /// Builds the HTTP client (called only when the Apprentice is on).
    pub fn enabled() -> Result<Self, AiErrorCode> {
        Ok(Self::Enabled {
            client: Arc::new(HttpClient::new()?),
            timeouts: None,
            app_session: Arc::from(crate::session::new_id()),
        })
    }

    /// An explicit runtime that pins the timeouts (for fast-timeout tests).
    pub fn enabled_with_timeouts(timeouts: Timeouts) -> Result<Self, AiErrorCode> {
        Ok(Self::Enabled {
            client: Arc::new(HttpClient::new()?),
            timeouts: Some(timeouts),
            app_session: Arc::from(crate::session::new_id()),
        })
    }

    pub fn is_enabled(&self) -> bool {
        matches!(self, Self::Enabled { .. })
    }

    /// App session id (a random UUIDv4; only when on). `/models` and the connection
    /// test use this id as `x-opencode-session`.
    pub fn app_session_id(&self) -> Option<&str> {
        match self {
            Self::Disabled => None,
            Self::Enabled { app_session, .. } => Some(app_session),
        }
    }

    /// Number of HTTP requests this runtime has started; always 0 for `Disabled`.
    pub fn net_attempts(&self) -> u64 {
        match self {
            Self::Disabled => 0,
            Self::Enabled { client, .. } => client.attempts(),
        }
    }

    /// Builds a provider from profile + key. Order: is it off -> profile format -> URL policy ->
    /// key requirement (required for cloud, optional on local/private networks).
    pub fn provider(
        &self,
        profile: &ProviderProfile,
        key: Option<Secret>,
    ) -> Result<Box<dyn Provider>, AiErrorCode> {
        let Self::Enabled {
            client,
            timeouts,
            app_session,
        } = self
        else {
            return Err(AiErrorCode::Disabled);
        };
        profile.validate()?;
        let endpoint = Endpoint::parse(profile)?;
        let needs_key = endpoint.class == NetworkClass::Cloud
            || matches!(
                profile.family,
                ProviderFamily::Anthropic | ProviderFamily::Gemini
            );
        if needs_key && key.is_none() {
            return Err(AiErrorCode::NoKey);
        }
        let target = Target {
            client: Arc::clone(client),
            endpoint,
            model: profile.model.clone(),
            key,
            timeouts: timeouts.unwrap_or_else(|| Timeouts::for_profile(profile.timeout_secs)),
            app_session: Arc::clone(app_session),
        };
        Ok(match profile.family {
            ProviderFamily::OpenaiCompatible => Box::new(OpenAiProvider::new(target)),
            ProviderFamily::Anthropic => Box::new(AnthropicProvider::new(target)),
            ProviderFamily::Gemini => Box::new(GeminiProvider::new(target)?),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile(family: ProviderFamily, base_url: &str) -> ProviderProfile {
        ProviderProfile {
            id: "p1".to_owned(),
            label: "Provider".to_owned(),
            family,
            base_url: base_url.to_owned(),
            model: "sample-model".to_owned(),
            timeout_secs: 30,
        }
    }

    #[test]
    fn disabled_runtime_refuses_to_build_any_provider() {
        let runtime = AiRuntime::disabled();
        assert!(!runtime.is_enabled());
        assert_eq!(runtime.net_attempts(), 0);
        for family in [
            ProviderFamily::OpenaiCompatible,
            ProviderFamily::Anthropic,
            ProviderFamily::Gemini,
        ] {
            let result = runtime.provider(
                &profile(family, "http://127.0.0.1:9/v1"),
                Some(Secret::new("sk-synthetic-0000".to_owned())),
            );
            assert_eq!(result.err(), Some(AiErrorCode::Disabled), "{family:?}");
        }
    }

    #[test]
    fn cloud_and_native_families_require_a_key_local_openai_does_not() {
        let runtime = AiRuntime::enabled().expect("runtime");
        assert_eq!(
            runtime
                .provider(
                    &profile(
                        ProviderFamily::OpenaiCompatible,
                        "https://api.example.com/v1"
                    ),
                    None
                )
                .err(),
            Some(AiErrorCode::NoKey)
        );
        assert_eq!(
            runtime
                .provider(&profile(ProviderFamily::Anthropic, ""), None)
                .err(),
            Some(AiErrorCode::NoKey)
        );
        assert_eq!(
            runtime
                .provider(&profile(ProviderFamily::Gemini, ""), None)
                .err(),
            Some(AiErrorCode::NoKey)
        );
        let local = runtime
            .provider(
                &profile(
                    ProviderFamily::OpenaiCompatible,
                    "http://127.0.0.1:11434/v1",
                ),
                None,
            )
            .expect("keyless local provider");
        assert_eq!(local.network_class(), NetworkClass::Local);
    }

    #[test]
    fn policy_violations_are_refused_before_any_request() {
        let runtime = AiRuntime::enabled().expect("runtime");
        let key = || Some(Secret::new("sk-synthetic-0000".to_owned()));
        assert_eq!(
            runtime
                .provider(
                    &profile(
                        ProviderFamily::OpenaiCompatible,
                        "http://api.example.com/v1"
                    ),
                    key()
                )
                .err(),
            Some(AiErrorCode::PolicyBlocked)
        );
        assert_eq!(
            runtime
                .provider(
                    &profile(
                        ProviderFamily::OpenaiCompatible,
                        "https://u:p@api.example.com/v1"
                    ),
                    key()
                )
                .err(),
            Some(AiErrorCode::InvalidArgument)
        );
        assert_eq!(runtime.net_attempts(), 0);
    }
}
