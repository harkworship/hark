/// Splits transcript text into overlapping windows of 1 to `max_sentences`
/// sentences. Windows under `min_words` words are dropped because they are
/// too short to embed usefully.
pub struct Chunker {
    min_words: usize,
    max_sentences: usize,
}

impl Default for Chunker {
    fn default() -> Self {
        Self::new()
    }
}

impl Chunker {
    pub fn new() -> Self {
        Self {
            min_words: 5,
            max_sentences: 2, // keeps embed() calls per transcript down
        }
    }

    pub fn with_params(min_words: usize, max_sentences: usize) -> Self {
        Self {
            min_words,
            max_sentences,
        }
    }

    /// Splits `text` into overlapping sentence windows for embedding.
    ///
    /// Sentences end at `.`, `!`, `?` or a newline. With `max_sentences` of 2
    /// the windows are `[s1]`, `[s1, s2]`, `[s2]`, `[s2, s3]`, `[s3]` and so
    /// on. Windows under `min_words` words and repeats are skipped.
    pub fn chunk(&self, text: &str) -> Vec<String> {
        let sentences = self.split_sentences(text);
        if sentences.is_empty() {
            return vec![];
        }

        let mut windows: Vec<String> = Vec::new();
        let mut seen = std::collections::HashSet::new();

        for start in 0..sentences.len() {
            let max_end = (start + self.max_sentences).min(sentences.len());
            for end in (start + 1)..=max_end {
                let window = sentences[start..end].join(" ");
                let word_count = window.split_whitespace().count();
                if word_count >= self.min_words && seen.insert(window.clone()) {
                    windows.push(window);
                }
            }
        }

        windows
    }

    /// Returns trimmed, non-empty sentences.
    #[expect(clippy::unused_self, reason = "method kept on self for future extensibility")]
    fn split_sentences(&self, text: &str) -> Vec<String> {
        // Treat newlines as sentence ends.
        let normalized = text.replace('\n', ". ");

        let mut sentences = Vec::new();
        let mut current = String::new();

        for ch in normalized.chars() {
            if ch == '.' || ch == '!' || ch == '?' {
                let trimmed = current.trim().to_string();
                if !trimmed.is_empty() {
                    sentences.push(trimmed);
                }
                current.clear();
            } else {
                current.push(ch);
            }
        }

        let trimmed = current.trim().to_string();
        if !trimmed.is_empty() {
            sentences.push(trimmed);
        }

        sentences
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_simple_sentences() {
        let chunker = Chunker::new();
        let text = "God so loved the world. He gave his only son. Whoever believes shall not perish.";
        let chunks = chunker.chunk(text);

        assert!(!chunks.is_empty());

        assert!(chunks.iter().any(|c| c.contains("God so loved the world")));

        assert!(chunks
            .iter()
            .any(|c| c.contains("God so loved the world") && c.contains("He gave his only son")));
    }

    #[test]
    fn test_newline_boundaries() {
        let chunker = Chunker::new();
        let text = "The first sentence is right here\nThe second sentence is right here\nThe third sentence is right here";
        let chunks = chunker.chunk(text);

        assert!(!chunks.is_empty());
        assert!(chunks
            .iter()
            .any(|c| c == "The first sentence is right here"));
        assert!(chunks.iter().any(|c| {
            c.contains("The first sentence is right here")
                && c.contains("The second sentence is right here")
        }));
    }

    #[test]
    fn test_short_text_filtered() {
        let chunker = Chunker::new();
        let text = "Hi. Bye.";
        let chunks = chunker.chunk(text);

        // Even the combined window "Hi Bye" is under 5 words.
        assert!(chunks.is_empty());
    }

    #[test]
    fn test_no_boundary_single_chunk() {
        let chunker = Chunker::new();
        let text = "for God so loved the world that he gave his only begotten son";
        let chunks = chunker.chunk(text);

        assert_eq!(chunks.len(), 1);
        assert_eq!(chunks[0], text);
    }

    #[test]
    fn test_empty_text() {
        let chunker = Chunker::new();
        assert!(chunker.chunk("").is_empty());
    }

    #[test]
    fn test_max_window_size() {
        let chunker = Chunker::with_params(1, 2);
        let text = "One fish. Two fish. Red fish. Blue fish.";
        let chunks = chunker.chunk(text);

        for chunk in &chunks {
            let parts: Vec<&str> = chunk.split("fish").collect();
            // Each sentence has one "fish", so three sentences would split
            // into four parts.
            assert!(parts.len() <= 3, "Window too large: {}", chunk);
        }
    }
}
