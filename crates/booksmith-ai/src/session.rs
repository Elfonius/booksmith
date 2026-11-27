//! OpenCode Go session id.
//!
//! OpenCode Go wants a stable `x-opencode-session` id per conversation for efficient routing of requests
//! and prompt caching. The value is a **random UUIDv4**; it carries no book title,
//! user name, file path, machine name or other personal information. The id is added only to
//! requests going down the OpenCode Go path (`provider.rs`: OpenAI + Anthropic) and is not written to disk/logs.

/// The header name OpenCode Go expects.
pub const OPENCODE_SESSION_HEADER: &str = "x-opencode-session";

/// A new random session/conversation id (UUIDv4, canonical lowercase).
pub fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generated_ids_are_random_uuid_v4_values() {
        let first = new_id();
        let second = new_id();
        assert_ne!(first, second);
        for id in [&first, &second] {
            let parsed = uuid::Uuid::parse_str(id).expect("uuid");
            assert_eq!(parsed.get_version_num(), 4, "{id}");
            assert_eq!(id.len(), 36);
        }
        assert_eq!(OPENCODE_SESSION_HEADER, "x-opencode-session");
    }
}
