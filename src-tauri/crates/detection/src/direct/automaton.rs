use aho_corasick::{AhoCorasick, MatchKind};
use std::sync::OnceLock;

use super::books::BOOKS;

/// A match of a Bible book name found in text.
#[derive(Debug, Clone)]
pub struct BookMatch {
    pub book_number: i32,
    pub book_name: &'static str,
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
    pattern_map: Vec<(i32, &'static str)>,
}

impl Default for BookMatcher {
    fn default() -> Self {
        Self::new()
    }
}

impl BookMatcher {
    pub(crate) fn shared() -> &'static Self {
        static MATCHER: OnceLock<BookMatcher> = OnceLock::new();
        MATCHER.get_or_init(Self::new)
    }

    /// Build the automaton from all book names, abbreviations, and aliases.
    pub fn new() -> Self {
        let mut patterns: Vec<String> = Vec::new();
        let mut pattern_map = Vec::new();

        for book in BOOKS {
            for name in [book.name, book.abbreviation].into_iter().chain(book.aliases.iter().copied()) {
                patterns.push(name.to_owned());
                pattern_map.push((book.number, book.name));
                if matches!(name.split_once(' '), Some((prefix, _)) if super::parser::ordinal(prefix).is_some() || prefix.bytes().all(|byte| byte.is_ascii_digit())) {
                    patterns.push(name.replacen(' ', "-", 1));
                    pattern_map.push((book.number, book.name));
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
            let (book_number, book_name) = self.pattern_map[idx];
            let start = mat.start();
            let end = mat.end();

            if text[..start].chars().next_back().is_some_and(char::is_alphanumeric)
                || text[end..].chars().next().is_some_and(char::is_alphanumeric)
            {
                continue;
            }

            raw_matches.push(BookMatch {
                book_number,
                book_name,
                start,
                end,
                distance: 0,
            });
        }

        // Keep the longest of overlapping matches. Sort by start, then by
        // length descending.
        raw_matches.sort_unstable_by(|a, b| {
            a.start
                .cmp(&b.start)
                .then_with(|| (b.end - b.start).cmp(&(a.end - a.start)))
        });

        let mut last_end: usize = 0;
        raw_matches.retain(|matched| {
            if matched.start < last_end {
                return false;
            }
            last_end = matched.end;
            true
        });
        raw_matches
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_find_john() {
        let matcher = BookMatcher::new();
        let found = matcher.find_books("Jesus said in John 3:16");
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].book_name, "John");
        assert_eq!(found[0].book_number, 43);
    }

    #[test]
    fn test_find_psalm() {
        let matcher = BookMatcher::new();
        let found = matcher.find_books("David in Psalm thirty two");
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].book_name, "Psalms");
    }

    #[test]
    fn test_find_numbered_book() {
        let matcher = BookMatcher::new();
        let found = matcher.find_books("Paul wrote in 1 Corinthians 13");
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].book_name, "1 Corinthians");
    }

    #[test]
    fn every_name_a_book_goes_by_finds_that_book_and_no_other() {
        let matcher = BookMatcher::new();
        assert_eq!(BOOKS.len(), 66);
        for (book, number) in BOOKS.iter().zip(1..) {
            assert_eq!(book.number, number, "{} is out of order", book.name);
            for name in [book.name, book.abbreviation].iter().chain(book.aliases) {
                let found = matcher.find_books(&format!("turn to {name} 1"));
                let found: Vec<_> = found.iter().map(|found| found.book_name).collect();
                assert_eq!(found, [book.name], "{name}");
            }
        }
    }

    #[test]
    fn a_numbered_book_is_the_one_its_number_says() {
        let matcher = BookMatcher::new();
        let ways = [
            ["1 ", "1-", "First ", "First-", "1st ", "1st-", "One ", "I "],
            ["2 ", "2-", "Second ", "Second-", "2nd ", "2nd-", "Two ", "II "],
            ["3 ", "3-", "Third ", "Third-", "3rd ", "3rd-", "Three ", "III "],
        ];
        for (name, first, count) in [
            ("Samuel", 9, 2),
            ("Kings", 11, 2),
            ("Chronicles", 13, 2),
            ("Corinthians", 46, 2),
            ("Thessalonians", 52, 2),
            ("Timothy", 54, 2),
            ("Peter", 60, 2),
            ("John", 62, 3),
        ] {
            for (number, said) in (first..).zip(&ways[..count]) {
                for text in said.map(|way| format!("{way}{name}")) {
                    let found = matcher.find_books(&text);
                    assert_eq!(found.len(), 1, "{text}");
                    assert_eq!(found[0].book_number, number, "{text}");
                }
            }
        }
    }

    #[test]
    fn test_offsets_valid_for_original_text() {
        // 'ẞ' shrinks when lowercased. Offsets must index the original text
        // so callers can slice it.
        let matcher = BookMatcher::new();
        let text = "ẞẞẞ John 3:16";
        let found = matcher.find_books(text);
        assert_eq!(found.len(), 1);
        assert_eq!(&text[found[0].start..found[0].end], "John");
    }
}
