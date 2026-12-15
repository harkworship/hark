//! Reads the server-sent event stream: joins the text deltas, picks up the
//! stop reason and usage, counts slides as they start, and spots stream errors.

use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::Value;

use crate::error::{from_event_type, DesignError};

/// The most often progress is sent to the webview.
pub const PROGRESS_EVERY: Duration = Duration::from_millis(250);

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub input_tokens: u64,
    pub output_tokens: u64,
}

#[derive(Default)]
pub struct SseParser {
    buf: Vec<u8>,
    text: String,
    stop_reason: Option<String>,
    usage: Usage,
    stopped: bool,
    error: Option<DesignError>,
    slides: usize,
    scanned: usize,
}

impl SseParser {
    /// Add bytes from the network. A chunk can end in the middle of a line,
    /// or in the middle of a multi-byte character, so only whole lines are read.
    pub fn feed(&mut self, chunk: &[u8]) {
        self.buf.extend_from_slice(chunk);
        while let Some(end) = self.buf.iter().position(|b| *b == b'\n') {
            let line: Vec<u8> = self.buf.drain(..=end).collect();
            self.line(&line);
        }
    }

    fn line(&mut self, raw: &[u8]) {
        let Ok(line) = std::str::from_utf8(raw) else {
            return;
        };
        let line = line.trim_end_matches(['\r', '\n']);
        let Some(data) = line.strip_prefix("data:") else {
            return;
        };
        let data = data.trim_start();
        if data.is_empty() {
            return;
        }
        let Ok(v) = serde_json::from_str::<Value>(data) else {
            return;
        };
        self.event(&v);
    }

    fn event(&mut self, v: &Value) {
        match v["type"].as_str() {
            Some("message_start") => {
                if let Some(n) = v["message"]["usage"]["input_tokens"].as_u64() {
                    self.usage.input_tokens = n;
                }
                if let Some(n) = v["message"]["usage"]["output_tokens"].as_u64() {
                    self.usage.output_tokens = n;
                }
            }
            Some("content_block_delta") => {
                if v["delta"]["type"] == "text_delta" {
                    if let Some(t) = v["delta"]["text"].as_str() {
                        self.text.push_str(t);
                        self.count_slides();
                    }
                }
            }
            Some("message_delta") => {
                if let Some(r) = v["delta"]["stop_reason"].as_str() {
                    self.stop_reason = Some(r.to_string());
                }
                // Both counts are totals so far, so the last one wins.
                if let Some(n) = v["usage"]["output_tokens"].as_u64() {
                    self.usage.output_tokens = n;
                }
                if let Some(n) = v["usage"]["input_tokens"].as_u64() {
                    self.usage.input_tokens = n;
                }
            }
            Some("message_stop") => self.stopped = true,
            Some("error") => {
                let kind = v["error"]["type"].as_str().unwrap_or("");
                self.error = Some(from_event_type(kind));
            }
            _ => {}
        }
    }

    /// Builder uses role and New look uses layout. Only visit new colons,
    /// since the key and its colon can arrive in separate deltas.
    fn count_slides(&mut self) {
        for (offset, _) in self.text[self.scanned..].match_indices(':') {
            let prefix = self.text[..self.scanned + offset].trim_end();
            if prefix.ends_with(r#""role""#) || prefix.ends_with(r#""layout""#) {
                self.slides += 1;
            }
        }
        self.scanned = self.text.len();
    }

    /// Slides started so far.
    pub fn slides(&self) -> usize {
        self.slides
    }

    /// A stream `error` event, if one came.
    pub fn error(&self) -> Option<&DesignError> {
        self.error.as_ref()
    }

    /// True once `message_stop` has been read.
    pub fn done(&self) -> bool {
        self.stopped
    }

    pub fn usage(&self) -> Usage {
        self.usage
    }

    /// The final text, or the reason there isn't one.
    pub fn finish(self) -> Result<(String, Usage), DesignError> {
        if let Some(e) = self.error {
            return Err(e);
        }
        match self.stop_reason.as_deref() {
            Some("refusal") => return Err(DesignError::Refused),
            Some("max_tokens") => return Err(DesignError::TooLong),
            _ => {}
        }
        if !self.stopped {
            // The connection closed before the reply was finished.
            return Err(DesignError::TimedOut);
        }
        if serde_json::from_str::<Value>(&self.text).is_err() {
            return Err(DesignError::BadReply);
        }
        Ok((self.text, self.usage))
    }
}

/// Lets progress through at most every `PROGRESS_EVERY`, and only when the
/// count changed.
#[derive(Default)]
pub struct Throttle {
    last: Option<Instant>,
    sent: usize,
}

impl Throttle {
    pub fn new() -> Self {
        Self::default()
    }

    /// Whether to send `count` now.
    pub fn offer(&mut self, now: Instant, count: usize) -> bool {
        if count == self.sent {
            return false;
        }
        if self
            .last
            .is_some_and(|t| now.duration_since(t) < PROGRESS_EVERY)
        {
            return false;
        }
        self.last = Some(now);
        self.sent = count;
        true
    }

    /// The count to send once the stream ends, if the last one never went.
    pub fn flush(&mut self, count: usize) -> bool {
        let due = count != self.sent;
        self.sent = count;
        due
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn delta(text: &str) -> String {
        let v = serde_json::json!({
            "type": "content_block_delta",
            "index": 0,
            "delta": { "type": "text_delta", "text": text }
        });
        format!("event: content_block_delta\ndata: {v}\n\n")
    }

    fn start() -> String {
        "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":120,\"output_tokens\":1}}}\n\n".into()
    }

    fn end(reason: &str) -> String {
        format!(
            "event: message_delta\ndata: {{\"type\":\"message_delta\",\"delta\":{{\"stop_reason\":\"{reason}\"}},\"usage\":{{\"output_tokens\":42}}}}\n\nevent: message_stop\ndata: {{\"type\":\"message_stop\"}}\n\n"
        )
    }

    fn run(stream: &str, step: usize) -> SseParser {
        let mut p = SseParser::default();
        for part in stream.as_bytes().chunks(step) {
            p.feed(part);
        }
        p
    }

    fn whole(parts: &[&str], reason: &str) -> String {
        let mut s = start();
        for t in parts {
            s.push_str(&delta(t));
        }
        s.push_str(": ping\n\nevent: ping\ndata: {\"type\":\"ping\"}\n\n");
        s.push_str(&end(reason));
        s
    }

    #[test]
    fn text_joins_across_deltas() {
        let s = whole(&["{\"look\":", "{\"a\":1},", "\"slides\":[]}"], "end_turn");
        let (text, usage) = run(&s, 4096).finish().unwrap();
        assert_eq!(text, "{\"look\":{\"a\":1},\"slides\":[]}");
        assert_eq!(
            usage,
            Usage {
                input_tokens: 120,
                output_tokens: 42
            }
        );
    }

    #[test]
    fn the_same_text_comes_out_however_the_network_splits_it() {
        let s = whole(&["{\"t\":\"caf\u{e9} \u{2014} \u{1F54A}\"}"], "end_turn");
        for step in [1, 2, 3, 5, 7, 64, 4096] {
            let (text, _) = run(&s, step).finish().unwrap();
            assert_eq!(
                text, "{\"t\":\"caf\u{e9} \u{2014} \u{1F54A}\"}",
                "step {step}"
            );
        }
    }

    #[test]
    fn crlf_line_ends_work() {
        let s = whole(&["{}"], "end_turn").replace('\n', "\r\n");
        let (text, _) = run(&s, 9).finish().unwrap();
        assert_eq!(text, "{}");
    }

    #[test]
    fn slides_are_counted_as_the_text_arrives() {
        let mut p = SseParser::default();
        p.feed(start().as_bytes());
        p.feed(delta("{\"look\":{},\"slides\":[{\"layout\":\"title\"},{\"lay").as_bytes());
        assert_eq!(p.slides(), 1);
        // The mark is split between two deltas.
        p.feed(delta("out\":\"bullets\"},{\"layout\"").as_bytes());
        assert_eq!(p.slides(), 2);
        p.feed(delta(":\"quote\"}]}").as_bytes());
        assert_eq!(p.slides(), 3);
    }

    #[test]
    fn counts_builder_roles_once_across_deltas_and_ignores_quoted_keys() {
        let mut p = SseParser::default();
        let first = r#"{"slides":[{"role":"title","title":"A \"role\": example"},{"ro"#;
        p.feed(delta(first).as_bytes());
        assert_eq!(p.slides(), 1);
        p.feed(delta("le\" ").as_bytes());
        assert_eq!(p.slides(), 1);
        p.feed(delta(": \"scripture\"}]}").as_bytes());
        assert_eq!(p.slides(), 2);
    }

    #[test]
    fn a_quoted_layout_key_inside_a_string_is_not_a_slide() {
        let mut p = SseParser::default();
        p.feed(delta("{\"body\":[\"he said \\\"layout\\\": big\"]}").as_bytes());
        assert_eq!(p.slides(), 0);
    }

    #[test]
    fn a_refusal_is_refused() {
        let s = whole(&[""], "refusal");
        assert_eq!(run(&s, 4096).finish().unwrap_err(), DesignError::Refused);
    }

    #[test]
    fn max_tokens_is_too_long() {
        let s = whole(&["{\"slides\":[{\"layout\":"], "max_tokens");
        assert_eq!(run(&s, 4096).finish().unwrap_err(), DesignError::TooLong);
    }

    #[test]
    fn text_that_is_not_json_is_a_bad_reply() {
        let s = whole(&["Sure! Here is your deck"], "end_turn");
        assert_eq!(run(&s, 4096).finish().unwrap_err(), DesignError::BadReply);
        let s = whole(&[""], "end_turn");
        assert_eq!(run(&s, 4096).finish().unwrap_err(), DesignError::BadReply);
    }

    #[test]
    fn a_stream_that_closes_early_is_a_stall() {
        let mut s = start();
        s.push_str(&delta("{\"look\":"));
        assert_eq!(run(&s, 4096).finish().unwrap_err(), DesignError::TimedOut);
    }

    #[test]
    fn an_error_event_wins() {
        let mut s = start();
        s.push_str(&delta("{\"look\":"));
        s.push_str("event: error\ndata: {\"type\":\"error\",\"error\":{\"type\":\"overloaded_error\",\"message\":\"Overloaded\"}}\n\n");
        let p = run(&s, 4096);
        assert_eq!(p.error(), Some(&DesignError::Unavailable));
        assert_eq!(p.finish().unwrap_err(), DesignError::Unavailable);
    }

    #[test]
    fn thinking_deltas_are_not_text() {
        let mut s = start();
        s.push_str("event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"hmm\"}}\n\n");
        s.push_str(&delta("{}"));
        s.push_str(&end("end_turn"));
        let (text, _) = run(&s, 4096).finish().unwrap();
        assert_eq!(text, "{}");
    }

    #[test]
    fn progress_is_sent_at_most_every_250_ms_and_only_on_change() {
        let t0 = Instant::now();
        let mut t = Throttle::new();
        assert!(!t.offer(t0, 0));
        assert!(t.offer(t0, 1));
        assert!(!t.offer(t0 + Duration::from_millis(100), 2));
        assert!(!t.offer(t0 + Duration::from_millis(249), 3));
        assert!(t.offer(t0 + Duration::from_millis(250), 3));
        assert!(!t.offer(t0 + Duration::from_millis(900), 3));
        // The last count is flushed when the stream ends.
        assert!(!t.offer(t0 + Duration::from_millis(300), 4));
        assert!(t.flush(4));
        assert!(!t.flush(4));
    }
}
