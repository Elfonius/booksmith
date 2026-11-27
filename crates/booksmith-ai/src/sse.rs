//! Server-Sent Events parser (OpenAI/Anthropic/Gemini streams).
//!
//! Lines are decoded once they arrive **complete**: a UTF-8 character split across two network chunks
//! is not corrupted (a byte buffer; only a complete line becomes a string). Comment lines (`:ping`), `id:` and `retry:`
//! are ignored; `\n`, `\r\n` and a lone `\r` are line endings; an event left half-finished at the end is dropped
//! (a truncated stream does not count as completed).

use std::time::Duration;

use booksmith_core::ai::AiErrorCode;
use reqwest::Response;
use tokio_util::sync::CancellationToken;

use crate::http::{MAX_STREAM_BYTES, recv_chunk};

/// Upper bound on a single event buffer (no unbounded growth).
const MAX_EVENT_BYTES: usize = 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SseEvent {
    /// The `event:` field; empty if absent.
    pub event: String,
    /// The `data:` lines joined with `\n`.
    pub data: String,
}

#[derive(Default)]
pub struct SseParser {
    buffer: Vec<u8>,
    event: String,
    data: Vec<String>,
    started: bool,
    /// The previous chunk ended with `\r`: the next `\n` is the same line ending.
    pending_cr: bool,
}

impl SseParser {
    pub fn new() -> Self {
        Self::default()
    }

    /// Processes bytes from the network and returns the completed events.
    pub fn push(&mut self, chunk: &[u8]) -> Result<Vec<SseEvent>, AiErrorCode> {
        let mut events = Vec::new();
        for &byte in chunk {
            if self.pending_cr {
                self.pending_cr = false;
                if byte == b'\n' {
                    continue;
                }
            }
            match byte {
                b'\n' => self.finish_line(&mut events)?,
                b'\r' => {
                    self.pending_cr = true;
                    self.finish_line(&mut events)?;
                }
                _ => {
                    self.buffer.push(byte);
                    if self.buffer.len() > MAX_EVENT_BYTES {
                        return Err(AiErrorCode::InvalidResponse);
                    }
                }
            }
        }
        Ok(events)
    }

    fn finish_line(&mut self, events: &mut Vec<SseEvent>) -> Result<(), AiErrorCode> {
        let mut raw = std::mem::take(&mut self.buffer);
        if !self.started {
            self.started = true;
            if raw.starts_with(&[0xEF, 0xBB, 0xBF]) {
                raw.drain(..3);
            }
        }
        if raw.is_empty() {
            // Blank line: event boundary.
            if !self.data.is_empty() || !self.event.is_empty() {
                events.push(SseEvent {
                    event: std::mem::take(&mut self.event),
                    data: std::mem::take(&mut self.data).join("\n"),
                });
            }
            return Ok(());
        }
        let line = String::from_utf8(raw).map_err(|_| AiErrorCode::InvalidResponse)?;
        if line.starts_with(':') {
            return Ok(());
        }
        let (field, value) = match line.split_once(':') {
            Some((field, value)) => (field, value.strip_prefix(' ').unwrap_or(value)),
            None => (line.as_str(), ""),
        };
        match field {
            "event" => self.event = value.to_owned(),
            "data" => {
                self.data.push(value.to_owned());
                if self.data.iter().map(String::len).sum::<usize>() > MAX_EVENT_BYTES {
                    return Err(AiErrorCode::InvalidResponse);
                }
            }
            _ => {}
        }
        Ok(())
    }
}

/// Runs until the stream ends: each event is passed to `handle`; `Ok(true)` ends the stream early
/// (e.g. `[DONE]`). Cancellation, idle timeout and the total byte limit are respected.
pub async fn drive_sse<F>(
    mut response: Response,
    idle: Duration,
    cancel: &CancellationToken,
    mut handle: F,
) -> Result<(), AiErrorCode>
where
    F: FnMut(SseEvent) -> Result<bool, AiErrorCode>,
{
    let mut parser = SseParser::new();
    let mut total = 0usize;
    while let Some(chunk) = recv_chunk(&mut response, idle, cancel).await? {
        total += chunk.len();
        if total > MAX_STREAM_BYTES {
            return Err(AiErrorCode::InvalidResponse);
        }
        for event in parser.push(&chunk)? {
            if handle(event)? {
                return Ok(());
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn collect(chunks: &[&[u8]]) -> Vec<SseEvent> {
        let mut parser = SseParser::new();
        chunks
            .iter()
            .flat_map(|chunk| parser.push(chunk).expect("push"))
            .collect()
    }

    #[test]
    fn parses_data_events_and_ignores_comments_ids_and_retry() {
        let events = collect(&[b": ping\n\nid: 7\nretry: 100\ndata: {\"a\":1}\n\ndata: two\n\n"]);
        assert_eq!(
            events,
            vec![
                SseEvent {
                    event: String::new(),
                    data: "{\"a\":1}".to_owned()
                },
                SseEvent {
                    event: String::new(),
                    data: "two".to_owned()
                },
            ]
        );
    }

    #[test]
    fn named_events_and_multiline_data() {
        let events = collect(&[b"event: content_block_delta\ndata: line1\ndata: line2\n\n"]);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].event, "content_block_delta");
        assert_eq!(events[0].data, "line1\nline2");
    }

    #[test]
    fn crlf_and_split_chunks_are_equivalent() {
        let whole = collect(&[b"data: x\r\n\r\ndata: y\r\n\r\n"]);
        let split = collect(&[b"data: x\r", b"\n\r", b"\ndata: y\r\n", b"\r\n"]);
        assert_eq!(whole, split);
        assert_eq!(whole.len(), 2);
    }

    #[test]
    fn utf8_split_across_chunks_survives() {
        // "ş" = C5 9F, "İ" = C4 B0: each is split into two parts.
        let text = "data: aşİb\n\n".as_bytes();
        let cut = text.iter().position(|&b| b == 0xC5).expect("lead byte") + 1;
        let cut2 = text.iter().position(|&b| b == 0xC4).expect("lead byte") + 1;
        let events = collect(&[&text[..cut], &text[cut..cut2], &text[cut2..]]);
        assert_eq!(events[0].data, "aşİb");
    }

    #[test]
    fn truncated_event_is_never_emitted() {
        assert!(collect(&[b"data: partial"]).is_empty());
        assert!(collect(&[b"data: partial\n"]).is_empty());
    }

    #[test]
    fn strips_a_leading_bom_and_one_space() {
        let events = collect(&[b"\xEF\xBB\xBFdata:  two spaces\n\n"]);
        assert_eq!(events[0].data, " two spaces");
    }

    #[test]
    fn invalid_utf8_and_oversized_events_are_invalid_responses() {
        let mut parser = SseParser::new();
        assert_eq!(
            parser.push(b"data: \xFF\xFE\n").err(),
            Some(AiErrorCode::InvalidResponse)
        );
        let mut parser = SseParser::new();
        let big = vec![b'a'; MAX_EVENT_BYTES + 1];
        assert_eq!(parser.push(&big).err(), Some(AiErrorCode::InvalidResponse));
    }
}
