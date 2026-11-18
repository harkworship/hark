use aho_corasick::{AhoCorasick, MatchKind};

use super::books::BOOKS;

/// A match of a Bible book name found in text.
#[derive(Debug, Clone)]
pub struct BookMatch {
    pub book_number: i32,
    pub book_name: String,
    pub start: usize,
    pub end: usize,
    /// Edit distance. 0 is an exact automaton match, anything higher came from
    /// the fuzzy fallback.
    pub distance: usize,
}

/// Aho-Corasick-based matcher for Bible book names, abbreviations, and aliases.
pub struct BookMatcher {
    automaton: AhoCorasick,
    /// Maps each pattern index to its (`book_number`, `canonical_name`).
    pattern_map: Vec<(i32, String)>,
}

impl Default for BookMatcher {
    fn default() -> Self {
        Self::new()
    }
}

impl BookMatcher {
    /// Build the automaton from all book names, abbreviations, and aliases.
    pub fn new() -> Self {
        let mut patterns: Vec<String> = Vec::new();
        let mut pattern_map: Vec<(i32, String)> = Vec::new();

        for book in BOOKS {
            patterns.push(book.name.to_lowercase());
            pattern_map.push((book.number, book.name.to_string()));

            let abbr_lower = book.abbreviation.to_lowercase();
            if abbr_lower != book.name.to_lowercase() {
                patterns.push(abbr_lower);
                pattern_map.push((book.number, book.name.to_string()));
            }

            for alias in book.aliases {
                let alias_lower = alias.to_lowercase();
                if alias_lower != book.name.to_lowercase()
                    && alias_lower != book.abbreviation.to_lowercase()
                {
                    patterns.push(alias_lower);
                    pattern_map.push((book.number, book.name.to_string()));
                }
            }
        }

        let automaton = AhoCorasick::builder()
            .ascii_case_insensitive(true)
            .match_kind(MatchKind::Standard)
            .build(&patterns)
            .expect("Failed to build Aho-Corasick automaton");

        BookMatcher {
            automaton,
            pattern_map,
        }
    }

    /// Find all Bible book name matches in the given text.
    ///
    /// Only matches at word boundaries are returned. Overlapping matches
    /// resolve to the longest one.
    pub fn find_books(&self, text: &str) -> Vec<BookMatch> {
        // Search the original text. The automaton is ASCII case-insensitive,
        // so it needs no lowercased copy. Offsets into such a copy could also
        // be wrong, because some chars change byte length when lowercased,
        // like 'ẞ' to 'ß'. Callers slice `text` with these offsets.
        let text_bytes = text.as_bytes();
        let mut raw_matches: Vec<BookMatch> = Vec::new();

        // The overlapping search returns every match, including longer
        // patterns that start where a shorter one does.
        let mut state = aho_corasick::automaton::OverlappingState::start();
        loop {
            self.automaton
                .find_overlapping(text, &mut state);
            let Some(mat) = state.get_match() else {
                break;
            };

            let idx = mat.pattern().as_usize();
            let (book_number, ref book_name) = self.pattern_map[idx];
            let start = mat.start();
            let end = mat.end();

            if start > 0 {
                let prev = text_bytes[start - 1];
                if prev.is_ascii_alphanumeric() {
                    continue;
                }
            }
            if end < text_bytes.len() {
                let next = text_bytes[end];
                if next.is_ascii_alphanumeric() {
                    continue;
                }
            }

            raw_matches.push(BookMatch {
                book_number,
                book_name: book_name.clone(),
                start,
                end,
                distance: 0,
            });
        }

        // Keep the longest of overlapping matches. Sort by start, then by
        // length descending.
        raw_matches.sort_by(|a, b| {
            a.start
                .cmp(&b.start)
                .then_with(|| (b.end - b.start).cmp(&(a.end - a.start)))
        });

        let mut result: Vec<BookMatch> = Vec::new();
        let mut last_end: usize = 0;

        for m in raw_matches {
            if m.start >= last_end {
                last_end = m.end;
                result.push(m);
            }
        }

        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_find_john() {
        let matcher = BookMatcher::new();
        let matches = matcher.find_books("Jesus said in John 3:16");
        assert_eq!(matches.len(), 1);
        assert_eq!(matches[0].book_name, "John");
        assert_eq!(matches[0].book_number, 43);
    }

    #[test]
    fn test_find_psalm() {
        let matcher = BookMatcher::new();
        let matches = matcher.find_books("David in Psalm thirty two");
        assert_eq!(matches.len(), 1);
        assert_eq!(matches[0].book_name, "Psalms");
    }

    #[test]
    fn test_find_numbered_book() {
        let matcher = BookMatcher::new();
        let matches = matcher.find_books("Paul wrote in 1 Corinthians 13");
        assert_eq!(matches.len(), 1);
        assert_eq!(matches[0].book_name, "1 Corinthians");
    }

    #[test]
    fn test_offsets_valid_for_original_text() {
        // 'ẞ' shrinks when lowercased. Offsets must index the original text
        // so callers can slice it.
        let matcher = BookMatcher::new();
        let text = "ẞẞẞ John 3:16";
        let matches = matcher.find_books(text);
        assert_eq!(matches.len(), 1);
        assert_eq!(&text[matches[0].start..matches[0].end], "John");
    }
}
