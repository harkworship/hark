use std::time::Instant;

/// Flush if no new text arrives for this long.
const DEFAULT_FLUSH_TIMEOUT_MS: u128 = 3000;

/// Joins transcript fragments into whole sentences before detection runs.
///
/// Deepgram sends many small `is_final` chunks per utterance, and detection
/// does worse on fragments than on full sentences. The buffer flushes when
/// the text ends in `.`, `!` or `?`, when Deepgram sends `speech_final`, or
/// after a timeout if no punctuation ever comes.
#[derive(Debug)]
pub struct SentenceBuffer {
    buffer: String,
    last_append: Option<Instant>,
    flush_timeout_ms: u128,
}

impl SentenceBuffer {
    pub fn new() -> Self {
        Self {
            buffer: String::new(),
            last_append: None,
            flush_timeout_ms: DEFAULT_FLUSH_TIMEOUT_MS,
        }
    }

    /// Adds a fragment. Returns the sentence if this fragment ended one.
    pub fn append(&mut self, text: &str) -> Option<String> {
        let text = text.trim();
        if text.is_empty() {
            return None;
        }

        if !self.buffer.is_empty() {
            self.buffer.push(' ');
        }
        self.buffer.push_str(text);
        self.last_append = Some(Instant::now());

        if text.ends_with(['.', '!', '?']) {
            return Some(self.flush());
        }

        None
    }

    /// Returns the buffered text if the timeout has passed since the last
    /// append. Call it on every event loop pass.
    pub fn check_timeout(&mut self) -> Option<String> {
        if self.buffer.is_empty() {
            return None;
        }
        if let Some(last) = self.last_append {
            if last.elapsed().as_millis() >= self.flush_timeout_ms {
                return Some(self.flush());
            }
        }
        None
    }

    /// Flushes now, for example on `speech_final`.
    pub fn force_flush(&mut self) -> Option<String> {
        if self.buffer.is_empty() {
            return None;
        }
        Some(self.flush())
    }

    /// The words since the last flush, so early quote cards can look at them.
    pub fn pending(&self) -> &str {
        &self.buffer
    }

    fn flush(&mut self) -> String {
        self.last_append = None;
        std::mem::take(&mut self.buffer)
    }
}

impl Default for SentenceBuffer {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_sentence_ending_flushes() {
        let mut buf = SentenceBuffer::new();
        assert!(buf.append("God so loved").is_none());
        assert!(buf.append("the world.").is_some());
    }

    #[test]
    fn test_accumulates_fragments() {
        let mut buf = SentenceBuffer::new();
        buf.append("God so");
        buf.append("loved the");
        let result = buf.append("world.");
        assert_eq!(result.unwrap(), "God so loved the world.");
    }

    #[test]
    fn pending_holds_the_words_not_yet_flushed() {
        let mut buf = SentenceBuffer::new();
        assert_eq!(buf.pending(), "");
        buf.append("draw nigh to God");
        buf.append("and he will");
        assert_eq!(buf.pending(), "draw nigh to God and he will");
        buf.append("draw nigh to you.");
        assert_eq!(buf.pending(), "");
    }

    #[test]
    fn test_force_flush() {
        let mut buf = SentenceBuffer::new();
        buf.append("God so loved the world");
        let result = buf.force_flush();
        assert_eq!(result.unwrap(), "God so loved the world");
        assert_eq!(buf.pending(), "");
    }

    #[test]
    fn test_empty_buffer() {
        let mut buf = SentenceBuffer::new();
        assert!(buf.force_flush().is_none());
        assert!(buf.check_timeout().is_none());
    }

    #[test]
    fn words_with_no_full_stop_go_out_once_the_wait_is_over() {
        let mut buf = SentenceBuffer { flush_timeout_ms: u128::MAX, ..SentenceBuffer::new() };
        buf.append("God so loved the world");
        assert_eq!(buf.check_timeout(), None);
        buf.flush_timeout_ms = 0;
        assert_eq!(buf.check_timeout().as_deref(), Some("God so loved the world"));
        assert_eq!(buf.check_timeout(), None, "they go out once");
    }

    #[test]
    fn whitespace_only_fragments_do_not_delay_or_pollute_the_sentence() {
        let mut buf = SentenceBuffer::new();
        assert_eq!(buf.append("   "), None);
        assert_eq!(buf.pending(), "");
        assert_eq!(buf.append(" God so loved  "), None);
        assert_eq!(buf.append("   the world.  ").as_deref(), Some("God so loved the world."));
    }

    #[test]
    fn test_question_mark_flushes() {
        let mut buf = SentenceBuffer::new();
        let result = buf.append("What does John 3:16 say?");
        assert!(result.is_some());
    }

    #[test]
    fn test_exclamation_flushes() {
        let mut buf = SentenceBuffer::new();
        buf.append("Praise the Lord");
        let result = buf.append("for He is good!");
        assert!(result.is_some());
    }

    #[test]
    fn test_speech_final_flush_mid_stream() {
        let mut buf = SentenceBuffer::new();
        assert!(buf.append("for God so loved").is_none());
        // speech_final flushes even without punctuation.
        let flushed = buf.force_flush().expect("speech_final must flush");
        assert_eq!(flushed, "for God so loved");
        assert_eq!(buf.pending(), "");
        assert!(buf.append("the world.").is_some());
    }
}
