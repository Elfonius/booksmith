//! Network gate policy (layer 2): only the endpoint the user selected
//! is called; there is no other host.
//!
//! - The base URL must be **`https`**; `http` is accepted only for **loopback** (local model:
//!   `127.0.0.0/8`, `::1`, exactly `localhost`). Private networks
//!   (10/8, 172.16/12, 192.168/16, 100.64/10, fc00::/7), link-local
//!   (169.254/16, fe80::/10) and `0.0.0.0` are rejected: SSRF/metadata and LAN
//!   discovery are closed. No name resolution is done (`localhost.evil.com` is cloud).
//! - A URL containing user info (`user:pass@`), a query or a fragment is rejected.
//! - Every request URL is derived from the base and, before sending, is verified to be the **same**
//!   as the base in scheme + host + port; redirect following is
//!   disabled in the HTTP client (`http.rs`), so there is no hop to another host.

use std::net::{Ipv4Addr, Ipv6Addr};

use booksmith_core::ai::{AiErrorCode, NetworkClass, ProviderProfile};
use url::{Host, Url};

/// OpenCode Go's documented path; the old `/zen/go/v1` (and roots without `/v1`) map to the same family.
const OPENCODE_GO_PATH: &str = "/inference/go/v1";
const OPENCODE_GO_ROOT_PATH: &str = "/inference/go";
const OPENCODE_GO_LEGACY_PATH: &str = "/zen/go/v1";
const OPENCODE_GO_LEGACY_ROOT_PATH: &str = "/zen/go";
const OPENCODE_HOST: &str = "opencode.ai";

/// Validated endpoint: base URL + locality class.
#[derive(Debug, Clone)]
pub struct Endpoint {
    base: Url,
    pub class: NetworkClass,
}

impl Endpoint {
    /// Resolves the profile's base URL per the policy. An empty base falls back to the family's default
    /// (the OpenAI-compatible family has no default: `InvalidArgument`).
    pub fn parse(profile: &ProviderProfile) -> Result<Self, AiErrorCode> {
        let raw = profile.base_url.trim();
        let raw = if raw.is_empty() {
            profile
                .family
                .default_base_url()
                .ok_or(AiErrorCode::InvalidArgument)?
        } else {
            raw
        };
        let mut base = Url::parse(raw).map_err(|_| AiErrorCode::InvalidArgument)?;
        if !matches!(base.scheme(), "http" | "https") {
            return Err(AiErrorCode::InvalidArgument);
        }
        if !base.username().is_empty()
            || base.password().is_some()
            || base.query().is_some()
            || base.fragment().is_some()
        {
            return Err(AiErrorCode::InvalidArgument);
        }
        let class = classify_host(base.host().ok_or(AiErrorCode::InvalidArgument)?)?;
        // Plain HTTP is only for a local model (loopback); private/network addresses are already
        // rejected in classification.
        if base.scheme() == "http" && class != NetworkClass::Local {
            return Err(AiErrorCode::PolicyBlocked);
        }
        canonicalize_opencode_go(&mut base);
        Ok(Self { base, class })
    }

    /// Is it the OpenCode Go path? The new `/inference/go[/v1]` and old `/zen/go[/v1]` are the same family; other
    /// providers' paths (`/v1`) do not match. Path matching is not restricted to the host:
    /// so it can be tested with a 127.0.0.1 fake server (the header value carries no personal data).
    pub fn is_opencode_go(&self) -> bool {
        matches!(
            self.base.path().trim_end_matches('/'),
            OPENCODE_GO_PATH
                | OPENCODE_GO_ROOT_PATH
                | OPENCODE_GO_LEGACY_PATH
                | OPENCODE_GO_LEGACY_ROOT_PATH
        )
    }

    /// Builds the request URL by appending `path` to the base (with or without a leading `/`; may include a query)
    /// and verifies that it stays at the same scheme/host/port as the base.
    ///
    /// A single join rule (OpenAI-compatible + Anthropic): if the base ends with `/v1` and the endpoint path
    /// starts with `v1/...` (or is exactly `v1`) the duplicate `v1` is dropped; `/v1/v1/...` does not occur.
    pub fn url(&self, path: &str) -> Result<Url, AiErrorCode> {
        let base = self.base.as_str().trim_end_matches('/');
        let mut rel = path.trim_start_matches('/');
        if base.ends_with("/v1") {
            if let Some(stripped) = rel.strip_prefix("v1/") {
                rel = stripped;
            } else if rel == "v1" {
                rel = "";
            }
        }
        let joined = if rel.is_empty() {
            base.to_owned()
        } else {
            format!("{base}/{rel}")
        };
        let url = Url::parse(&joined).map_err(|_| AiErrorCode::InvalidArgument)?;
        self.ensure_same_origin(&url)?;
        Ok(url)
    }

    /// Allowlist check: the URL must have the same scheme, host and port as the base.
    pub fn ensure_same_origin(&self, url: &Url) -> Result<(), AiErrorCode> {
        let same = url.scheme() == self.base.scheme()
            && url.host() == self.base.host()
            && url.port_or_known_default() == self.base.port_or_known_default()
            && url.username().is_empty()
            && url.password().is_none();
        if same {
            Ok(())
        } else {
            Err(AiErrorCode::PolicyBlocked)
        }
    }

    /// `host:port` for logs/UI (contains no path, query or key).
    pub fn host_label(&self) -> String {
        let host = self.base.host_str().unwrap_or_default();
        match self.base.port() {
            Some(port) => format!("{host}:{port}"),
            None => host.to_owned(),
        }
    }

    /// Origin (scheme + host + port): the anchor the API key is bound to.
    /// The path is **not included**: moving from `/zen/go/v1` → `/inference/go/v1`
    /// on the same server keeps the key (the opencode.ai exception).
    pub fn origin(&self) -> String {
        self.base.origin().ascii_serialization()
    }
}

/// Are two origins equivalent? The single explicit exception: `opencode.ai` → `opencode.ai`
/// (same scheme/host/port; moving from the old `/zen` path to the new `/inference` path).
pub fn origins_equivalent(saved: &str, current: &str) -> bool {
    if saved.eq_ignore_ascii_case(current) {
        return true;
    }
    is_opencode_origin(saved) && is_opencode_origin(current)
}

/// First-party OpenCode origin only (`https://opencode.ai[:443]`).
pub fn is_opencode_origin(origin: &str) -> bool {
    origin.eq_ignore_ascii_case("https://opencode.ai")
        || origin.eq_ignore_ascii_case("https://opencode.ai:443")
}

/// Maps the old saved base `https://opencode.ai/zen/go[/v1]` to the documented
/// address `https://opencode.ai/inference/go[/v1]` **without changing** the saved setting.
fn canonicalize_opencode_go(base: &mut Url) {
    let official_host = base
        .host_str()
        .is_some_and(|host| host.eq_ignore_ascii_case(OPENCODE_HOST));
    if !official_host {
        return;
    }
    match base.path().trim_end_matches('/') {
        OPENCODE_GO_LEGACY_PATH => base.set_path(OPENCODE_GO_PATH),
        OPENCODE_GO_LEGACY_ROOT_PATH => base.set_path(OPENCODE_GO_ROOT_PATH),
        _ => {}
    }
}

/// Class only: for the UI badge (`None` for an invalid base).
pub fn network_class_of(profile: &ProviderProfile) -> Option<NetworkClass> {
    Endpoint::parse(profile).ok().map(|endpoint| endpoint.class)
}

fn classify_host(host: Host<&str>) -> Result<NetworkClass, AiErrorCode> {
    match host {
        Host::Domain(name) => {
            let name = name.trim_end_matches('.').to_ascii_lowercase();
            // Only exactly `localhost`: `*.localhost` and the like are cloud.
            if name == "localhost" {
                Ok(NetworkClass::Local)
            } else {
                Ok(NetworkClass::Cloud)
            }
        }
        Host::Ipv4(ip) => classify_v4(ip),
        Host::Ipv6(ip) => classify_v6(ip),
    }
}

fn classify_v4(ip: Ipv4Addr) -> Result<NetworkClass, AiErrorCode> {
    if ip.is_unspecified() || ip.is_broadcast() || ip.is_multicast() {
        return Err(AiErrorCode::PolicyBlocked);
    }
    if ip.is_loopback() {
        return Ok(NetworkClass::Local);
    }
    let [a, b, ..] = ip.octets();
    let cgnat = a == 100 && (64..=127).contains(&b);
    // Private network, link-local (169.254/16 metadata included), CGNAT: no network egress at all.
    if ip.is_private() || ip.is_link_local() || cgnat {
        return Err(AiErrorCode::PolicyBlocked);
    }
    Ok(NetworkClass::Cloud)
}

fn classify_v6(ip: Ipv6Addr) -> Result<NetworkClass, AiErrorCode> {
    if let Some(mapped) = ip.to_ipv4_mapped() {
        return classify_v4(mapped);
    }
    if ip.is_unspecified() || ip.is_multicast() {
        return Err(AiErrorCode::PolicyBlocked);
    }
    if ip.is_loopback() {
        return Ok(NetworkClass::Local);
    }
    let first = ip.segments()[0];
    let unique_local = (first & 0xfe00) == 0xfc00;
    let link_local = (first & 0xffc0) == 0xfe80;
    if unique_local || link_local {
        return Err(AiErrorCode::PolicyBlocked);
    }
    Ok(NetworkClass::Cloud)
}

#[cfg(test)]
mod tests {
    use super::*;
    use booksmith_core::ai::ProviderFamily;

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

    fn class(base_url: &str) -> Result<NetworkClass, AiErrorCode> {
        Endpoint::parse(&profile(ProviderFamily::OpenaiCompatible, base_url)).map(|e| e.class)
    }

    #[test]
    fn classifies_hosts() {
        assert_eq!(class("http://127.0.0.1:11434/v1"), Ok(NetworkClass::Local));
        assert_eq!(class("http://localhost:1234/v1"), Ok(NetworkClass::Local));
        assert_eq!(class("http://[::1]:8080/v1"), Ok(NetworkClass::Local));
        // Private networks are no longer accepted at all (LAN discovery/SSRF closed).
        for private in [
            "http://192.168.1.20:8000/v1",
            "http://10.0.0.5/v1",
            "http://172.16.4.4/v1",
            "http://169.254.1.1/v1",
            "http://[fd00::1]/v1",
            "http://[fe80::1]/v1",
            "http://[::ffff:192.168.0.9]/v1",
            "https://192.168.1.20/v1",
            "https://10.0.0.5/v1",
            "https://169.254.169.254/latest/meta-data",
        ] {
            assert_eq!(class(private), Err(AiErrorCode::PolicyBlocked), "{private}");
        }
        assert_eq!(class("https://api.example.com/v1"), Ok(NetworkClass::Cloud));
        assert_eq!(class("https://8.8.8.8/v1"), Ok(NetworkClass::Cloud));
        assert_eq!(class("https://172.32.0.1/v1"), Ok(NetworkClass::Cloud));
        // Lookalike domain names do not count as local.
        assert_eq!(
            class("https://localhost.evil.com/v1"),
            Ok(NetworkClass::Cloud)
        );
        assert_eq!(
            class("https://127.0.0.1.evil.com/v1"),
            Ok(NetworkClass::Cloud)
        );
    }

    #[test]
    fn plain_http_is_only_for_the_local_model_loopback() {
        assert_eq!(
            class("http://api.example.com/v1"),
            Err(AiErrorCode::PolicyBlocked)
        );
        assert_eq!(
            class("http://localhost.evil.com/v1"),
            Err(AiErrorCode::PolicyBlocked)
        );
        assert_eq!(class("http://8.8.8.8/v1"), Err(AiErrorCode::PolicyBlocked));
        assert_eq!(class("http://0.0.0.0/v1"), Err(AiErrorCode::PolicyBlocked));
        assert_eq!(class("http://[::]/v1"), Err(AiErrorCode::PolicyBlocked));
        assert_eq!(
            class("http://[fe80::1]/v1"),
            Err(AiErrorCode::PolicyBlocked)
        );
        assert_eq!(
            class("http://127.0.0.1:9/v1"),
            Ok(NetworkClass::Local),
            "yerel model loopback ile çalışır"
        );
    }

    #[test]
    fn link_local_and_metadata_addresses_are_rejected() {
        for url in [
            "http://169.254.169.254/latest/meta-data",
            "https://169.254.169.254/v1",
            "http://[fe80::1]/v1",
            "https://[fd12:3456::1]/v1",
            "http://0.0.0.0:8080/v1",
            "http://100.64.0.1/v1",
        ] {
            assert_eq!(class(url), Err(AiErrorCode::PolicyBlocked), "{url}");
        }
        // The scheme gate (file:/data:) rejects earlier; none of them reaches the network.
        for url in ["file:///C:/gizli.txt", "data:text/plain,hi"] {
            assert_eq!(class(url), Err(AiErrorCode::InvalidArgument), "{url}");
        }
    }

    #[test]
    fn origins_are_scheme_host_port_and_the_opencode_exception_is_explicit() {
        let endpoint = Endpoint::parse(&profile(
            ProviderFamily::OpenaiCompatible,
            "https://opencode.ai/zen/go/v1",
        ))
        .expect("endpoint");
        assert_eq!(endpoint.origin(), "https://opencode.ai");
        assert!(origins_equivalent(
            "https://opencode.ai",
            "https://opencode.ai"
        ));
        assert!(!origins_equivalent(
            "https://opencode.ai",
            "https://attacker.example"
        ));
        assert!(!origins_equivalent(
            "http://opencode.ai",
            "https://opencode.ai"
        ));
        let other = Endpoint::parse(&profile(
            ProviderFamily::OpenaiCompatible,
            "https://opencode.ai:8443/v1",
        ))
        .expect("endpoint");
        assert_eq!(other.origin(), "https://opencode.ai:8443");
        assert!(!origins_equivalent(
            "https://opencode.ai",
            "https://opencode.ai:8443"
        ));
    }

    #[test]
    fn rejects_malformed_or_credentialed_urls() {
        for bad in [
            "",
            "not a url",
            "ftp://example.com/v1",
            "file:///c:/x",
            "https://user:pass@example.com/v1",
            "https://user@example.com/v1",
            "https://example.com/v1?key=abc",
            "https://example.com/v1#frag",
        ] {
            assert_eq!(class(bad), Err(AiErrorCode::InvalidArgument), "{bad:?}");
        }
    }

    #[test]
    fn empty_base_falls_back_to_the_family_default_only_where_one_exists() {
        let anthropic =
            Endpoint::parse(&profile(ProviderFamily::Anthropic, "")).expect("anthropic");
        assert_eq!(anthropic.class, NetworkClass::Cloud);
        assert_eq!(anthropic.host_label(), "api.anthropic.com");
        let gemini = Endpoint::parse(&profile(ProviderFamily::Gemini, "  ")).expect("gemini");
        assert_eq!(gemini.host_label(), "generativelanguage.googleapis.com");
        assert_eq!(
            Endpoint::parse(&profile(ProviderFamily::OpenaiCompatible, "")).err(),
            Some(AiErrorCode::InvalidArgument)
        );
    }

    #[test]
    fn urls_are_derived_from_the_base_and_stay_on_its_origin() {
        let endpoint = Endpoint::parse(&profile(
            ProviderFamily::OpenaiCompatible,
            "https://api.example.com/v1/",
        ))
        .expect("endpoint");
        let url = endpoint.url("/chat/completions").expect("url");
        assert_eq!(url.as_str(), "https://api.example.com/v1/chat/completions");
        assert_eq!(endpoint.url("models").expect("url").path(), "/v1/models");

        // If the base has no `/v1` the client does not add it by itself: the path is appended to the base as is.
        let bare = Endpoint::parse(&profile(
            ProviderFamily::OpenaiCompatible,
            "https://api.example.com",
        ))
        .expect("bare endpoint");
        assert_eq!(
            bare.url("chat/completions").expect("url").as_str(),
            "https://api.example.com/chat/completions"
        );

        // OpenCode Go: the documented base is `/inference/go/v1`; a trailing `/` and Anthropic `v1/...` do not produce a double `v1`.
        for base in [
            "https://opencode.ai/inference/go/v1",
            "https://opencode.ai/inference/go/v1/",
        ] {
            let endpoint = Endpoint::parse(&profile(ProviderFamily::OpenaiCompatible, base))
                .expect("opencode endpoint");
            assert_eq!(
                endpoint.url("chat/completions").expect("url").as_str(),
                "https://opencode.ai/inference/go/v1/chat/completions",
                "{base}"
            );
            assert_eq!(
                endpoint.url("/models").expect("url").as_str(),
                "https://opencode.ai/inference/go/v1/models",
                "{base}"
            );
            let anthropic = Endpoint::parse(&profile(ProviderFamily::Anthropic, base))
                .expect("opencode anthropic endpoint");
            assert_eq!(
                anthropic.url("v1/messages").expect("url").as_str(),
                "https://opencode.ai/inference/go/v1/messages",
                "{base}"
            );
            assert_eq!(
                anthropic.url("v1/models").expect("url").as_str(),
                "https://opencode.ai/inference/go/v1/models",
                "{base}"
            );
        }

        // Any base ending in `/v1` + a `v1/...` endpoint path does not produce a double `/v1/v1`;
        // different version segments such as `/v10` are not broken.
        let v1_anthropic = Endpoint::parse(&profile(
            ProviderFamily::Anthropic,
            "https://api.anthropic.com/v1",
        ))
        .expect("v1 anthropic");
        assert_eq!(
            v1_anthropic.url("v1/messages").expect("url").as_str(),
            "https://api.anthropic.com/v1/messages"
        );
        let root_go = Endpoint::parse(&profile(
            ProviderFamily::Anthropic,
            "https://opencode.ai/inference/go",
        ))
        .expect("root go");
        assert!(root_go.is_opencode_go());
        assert_eq!(
            root_go.url("v1/messages").expect("url").as_str(),
            "https://opencode.ai/inference/go/v1/messages"
        );
        let v10 = Endpoint::parse(&profile(
            ProviderFamily::Anthropic,
            "https://api.example.com/v10",
        ))
        .expect("v10");
        assert_eq!(
            v10.url("v1/messages").expect("url").as_str(),
            "https://api.example.com/v10/v1/messages"
        );

        let other_host = Url::parse("https://evil.example.net/v1/chat/completions").expect("url");
        assert_eq!(
            endpoint.ensure_same_origin(&other_host),
            Err(AiErrorCode::PolicyBlocked)
        );
        let other_port = Url::parse("https://api.example.com:8443/v1").expect("url");
        assert_eq!(
            endpoint.ensure_same_origin(&other_port),
            Err(AiErrorCode::PolicyBlocked)
        );
        let downgraded = Url::parse("http://api.example.com/v1").expect("url");
        assert_eq!(
            endpoint.ensure_same_origin(&downgraded),
            Err(AiErrorCode::PolicyBlocked)
        );
        // An attempt to smuggle `@host` into the path comes after the base; the origin does not change.
        assert!(endpoint.url("/@evil.example.net/x").is_ok());
    }

    #[test]
    fn opencode_go_is_recognized_and_the_old_zen_base_maps_to_inference() {
        let current = Endpoint::parse(&profile(
            ProviderFamily::OpenaiCompatible,
            "https://opencode.ai/inference/go/v1",
        ))
        .expect("current");
        assert!(current.is_opencode_go());

        // Even if the saved setting has the old address the request goes to the documented address (the setting is not changed).
        for base in [
            "https://opencode.ai/zen/go/v1",
            "https://opencode.ai/zen/go/v1/",
        ] {
            let legacy =
                Endpoint::parse(&profile(ProviderFamily::OpenaiCompatible, base)).expect("legacy");
            assert!(legacy.is_opencode_go(), "{base}");
            assert_eq!(legacy.base.as_str(), "https://opencode.ai/inference/go/v1");
            assert_eq!(
                legacy.url("models").expect("url").as_str(),
                "https://opencode.ai/inference/go/v1/models"
            );
        }

        // Fake-server test: path matching is not restricted to the host; it is not `/v1`.
        for base in [
            "http://127.0.0.1:9/inference/go/v1",
            "http://127.0.0.1:9/zen/go/v1/",
        ] {
            assert!(
                Endpoint::parse(&profile(ProviderFamily::OpenaiCompatible, base))
                    .expect("loopback")
                    .is_opencode_go(),
                "{base}"
            );
        }
        for base in [
            "http://127.0.0.1:9/v1",
            "https://opencode.ai/v1",
            "https://api.example.com/v1",
        ] {
            assert!(
                !Endpoint::parse(&profile(ProviderFamily::OpenaiCompatible, base))
                    .expect("other")
                    .is_opencode_go(),
                "{base}"
            );
        }
    }

    #[test]
    fn host_label_carries_no_path_or_secret() {
        let endpoint = Endpoint::parse(&profile(
            ProviderFamily::OpenaiCompatible,
            "http://127.0.0.1:11434/v1",
        ))
        .expect("endpoint");
        assert_eq!(endpoint.host_label(), "127.0.0.1:11434");
    }
}
