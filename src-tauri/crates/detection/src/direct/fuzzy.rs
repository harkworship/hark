use super::books::{BOOKS, FAMILY_NAMES};

/// A fuzzy match of a Bible book name found in text.
#[derive(Debug, Clone)]
pub struct FuzzyMatch {
    pub book_name: String,
    pub book_number: i32,
    pub start: usize,
    pub end: usize,
    pub distance: usize,
}

/// Compute the Levenshtein edit distance between two strings.
fn levenshtein(a: &str, b: &str) -> usize {
    let a_len = a.len();
    let b_len = b.len();

    if a_len == 0 {
        return b_len;
    }
    if b_len == 0 {
        return a_len;
    }

    // Use a single-row DP approach for efficiency
    let mut prev_row: Vec<usize> = (0..=b_len).collect();
    let mut curr_row: Vec<usize> = vec![0; b_len + 1];

    for (i, a_ch) in a.chars().enumerate() {
        curr_row[0] = i + 1;
        for (j, b_ch) in b.chars().enumerate() {
            let cost = usize::from(a_ch != b_ch);
            curr_row[j + 1] = (prev_row[j] + cost)
                .min(prev_row[j + 1] + 1)
                .min(curr_row[j] + 1);
        }
        std::mem::swap(&mut prev_row, &mut curr_row);
    }

    prev_row[b_len]
}

/// Determine the maximum allowed edit distance for a book name.
/// Short names (≤4 chars like "Mark", "Ruth", "Joel") only allow 1 edit
/// to prevent false positives like "Mara" → "Mark".
fn max_distance_for(name: &str) -> usize {
    if name.len() <= 4 {
        1  // "Mark", "Ruth", "Joel" — only 1 edit allowed
    } else if name.len() <= 8 {
        2
    } else {
        3  // "Philippians", "Deuteronomy" — allow 3 for very long names
    }
}

/// Find Bible book names in text using fuzzy (Levenshtein) matching.
///
/// `context_book` is the most recently confirmed book (if any). When several
/// books tie at the minimum distance for one span ("Jon" → Job/John), the
/// context book wins; with no context the span is dropped — a wrong guess on
/// a live screen is worse than no suggestion.
pub fn fuzzy_find_books(text: &str, context_book: Option<i32>) -> Vec<FuzzyMatch> {
    let mut matches: Vec<FuzzyMatch> = Vec::new();

    // Collect word spans (start_byte, end_byte) from the ORIGINAL text so
    // the returned spans stay valid for slicing it. Splitting on ASCII
    // whitespace bytes is UTF-8 safe: those bytes never occur inside a
    // multibyte sequence. (Spans into a lowercased copy can be invalid for
    // the original — some chars change byte length when lowercased.)
    let words: Vec<(usize, usize)> = {
        let mut v = Vec::new();
        let mut i = 0;
        let bytes = text.as_bytes();
        while i < bytes.len() {
            // Skip whitespace
            if bytes[i].is_ascii_whitespace() {
                i += 1;
                continue;
            }
            let start = i;
            while i < bytes.len() && !bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            v.push((start, i));
        }
        v
    };

    // Try single-word matches and multi-word windows (up to 4 tokens for
    // names like "Song of Solomon").
    for window_size in 1..=4 {
        for wi in 0..words.len() {
            if wi + window_size > words.len() {
                break;
            }
            let span_start = words[wi].0;
            let span_end = words[wi + window_size - 1].1;
            let candidate = text[span_start..span_end].to_lowercase();

            // Bare family names ("corinthians") must not fuzzy-resolve to
            // whichever numbered book sorts first — the detector handles them.
            if FAMILY_NAMES.iter().any(|(family, _)| *family == candidate) {
                continue;
            }

            for book in BOOKS {
                let book_lower = book.name.to_lowercase();
                let max_dist = max_distance_for(&book_lower);

                // Quick length filter: if lengths differ by more than max_dist, skip
                let len_diff = if candidate.len() > book_lower.len() {
                    candidate.len() - book_lower.len()
                } else {
                    book_lower.len() - candidate.len()
                };
                if len_diff > max_dist {
                    continue;
                }

                let dist = levenshtein(&candidate, &book_lower);
                if dist > 0 && dist <= max_dist {
                    // Drop only matches at the same span that a STRICTLY closer
                    // book already covers. Books tied at the same distance are
                    // all kept so the resolver below can see the tie ("Jon" →
                    // Job/John both at distance 1) and refuse to guess.
                    let dominated = matches.iter().any(|m| {
                        m.start == span_start && m.end == span_end && m.distance < dist
                    });
                    if !dominated {
                        matches.push(FuzzyMatch {
                            book_name: book.name.to_string(),
                            book_number: book.number,
                            start: span_start,
                            end: span_end,
                            distance: dist,
                        });
                    }
                }
            }
        }
    }

    // Resolve overlapping spans: keep the lowest distance; on a tie between
    // different books, prefer the context book, otherwise drop the span.
    matches.sort_by(|a, b| a.start.cmp(&b.start).then_with(|| a.distance.cmp(&b.distance)));
    let mut result: Vec<FuzzyMatch> = Vec::new();
    let mut i = 0;
    let mut last_end: usize = 0;
    while i < matches.len() {
        let span = (matches[i].start, matches[i].end);
        let min_dist = matches[i].distance;
        // All matches for this exact span at the minimum distance.
        let mut tied: Vec<&FuzzyMatch> = Vec::new();
        let mut j = i;
        while j < matches.len() && (matches[j].start, matches[j].end) == span {
            if matches[j].distance == min_dist {
                tied.push(&matches[j]);
            }
            j += 1;
        }
        if span.0 >= last_end {
            let all_same_book = tied.windows(2).all(|w| w[0].book_number == w[1].book_number);
            let chosen = if all_same_book {
                Some(tied[0])
            } else {
                context_book
                    .and_then(|cb| tied.iter().find(|m| m.book_number == cb).copied())
            };
            // Consume this span's width whether or not it is emitted. A tie we
            // refuse to resolve ("Jon" → Job/John) must still block a weaker
            // overlapping guess (e.g. the wider "Jon 3" → Jonah at distance 2),
            // exactly as the previous greedy-by-start dedup did.
            last_end = span.1;
            if let Some(chosen_match) = chosen {
                result.push(chosen_match.clone());
            }
        }
        i = j;
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_levenshtein_identical() {
        assert_eq!(levenshtein("hello", "hello"), 0);
    }

    #[test]
    fn test_levenshtein_empty() {
        assert_eq!(levenshtein("", "abc"), 3);
        assert_eq!(levenshtein("abc", ""), 3);
    }

    #[test]
    fn test_levenshtein_substitution() {
        // filipians vs philippians: f→ph (1 sub), i→i ok, l→l ok, i→i ok, p→p ok, i→i ok, a→a ok, n→n ok, s→s ok
        // Actually: "filipians" (9 chars) vs "philippians" (11 chars)
        let d = levenshtein("filipians", "philippians");
        assert!(d <= 3, "distance was {d}");
    }

    #[test]
    fn test_fuzzy_filipians() {
        let matches = fuzzy_find_books("in Filipians chapter 4", None);
        assert!(!matches.is_empty());
        assert_eq!(matches[0].book_name, "Philippians");
    }

    #[test]
    fn test_fuzzy_revelations() {
        // Common misspelling: "Revelations" (extra 's' but that's just 1 edit from "Revelation")
        let matches = fuzzy_find_books("Revelations 21:1", None);
        assert!(!matches.is_empty());
        assert_eq!(matches[0].book_name, "Revelation");
    }

    #[test]
    fn test_fuzzy_no_false_positive() {
        // A totally unrelated word should not match any book
        let matches = fuzzy_find_books("programming is fun", None);
        assert!(matches.is_empty());
    }

    #[test]
    fn test_fuzzy_hebrews_misspelled() {
        let matches = fuzzy_find_books("in Hebrws chapter 11", None);
        assert!(!matches.is_empty());
        assert_eq!(matches[0].book_name, "Hebrews");
    }

    #[test]
    fn test_fuzzy_offsets_valid_for_original_text() {
        // 'ẞ' shrinks when lowercased; match spans must refer to the
        // ORIGINAL text so callers can slice it safely.
        let text = "ẞẞẞ Filipians 4:13";
        let matches = fuzzy_find_books(text, None);
        assert!(!matches.is_empty());
        assert_eq!(matches[0].book_name, "Philippians");
        assert_eq!(&text[matches[0].start..matches[0].end], "Filipians");
    }

    #[test]
    fn test_fuzzy_tie_dropped_without_context() {
        // "jon" is distance 1 from both Job and John — never guess
        assert!(fuzzy_find_books("Jon 3 16", None).is_empty());
    }

    #[test]
    fn test_fuzzy_tie_resolved_by_context() {
        let matches = fuzzy_find_books("Jon 3 16", Some(43));
        assert_eq!(matches.len(), 1);
        assert_eq!(matches[0].book_name, "John");
    }

    #[test]
    fn test_fuzzy_skips_bare_family_names() {
        assert!(fuzzy_find_books("Corinthians 5 17", None).is_empty());
    }
}
